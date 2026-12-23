import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BungieClient } from '@/lib/bungie/client';
import {
    executeMaintenanceCleanup,
    getBungieMaintenanceStatus,
    isBungieSystemDisabledError,
    recordBungieMaintenancePause,
    waitForBungieMaintenancePause,
} from '@/lib/bungie/maintenance';
import { getDb } from '@/lib/db';
import { resetMaintenanceState } from '../helpers/bungie-maintenance';
import { resetTestDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { stubBungieProfiles } from './bungie-stub';

/**
 * The Downtime Cleanup closes the database to every process and VACUUMs it, and a kill during
 * it leaves the database shut until someone resets it by hand. So whether a Maintenance Pause
 * starts one is the operator's choice (BUNGIE_MAINTENANCE_CLEANUP_ENABLED), off by default.
 *
 * Driven through the wait every worker sits in during a pause, against the real state file and
 * the real database. Only `fetch` is stubbed (ADR 0004); setTimeout and Date are faked together
 * so a five-minute pause runs in milliseconds.
 */

const PLAYER_ID = '4611686018488990001';
const SECOND = 1_000;
const PAUSE_SECONDS = 300;
const GRACE_SECONDS = 120;

const dataDir = path.dirname(process.env.RAID_TRACKER_DB_PATH!);
const leaseFile = path.join(dataDir, 'maintenance-cleanup.lease');
const snapshotDir = path.join(dataDir, 'maintenance-snapshots');

beforeEach(() => {
    // Each test starts as a Tracker that has never seen maintenance.
    resetMaintenanceState();
    fs.rmSync(leaseFile, { force: true });
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    resetTestDb();
    // Whatever the shell running the suite has set, each test states its own knobs.
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_QUIESCE_GRACE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_RETRY_WINDOW_MS', undefined);
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
    // Also drops any worker still waiting: its next check is one of these timers.
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

/** Asks Bungie for a profile, gets its maintenance answer, and pauses as each worker's catch does. */
async function meetMaintenance(): Promise<void> {
    stubBungieProfiles({ [PLAYER_ID]: 'maintenance' });
    // A client of its own: the shared one's rate limiter remembers the previous test's faked clock,
    // and would wait on a timer nobody advances.
    const error = await new BungieClient('test-key').getProfile(3, PLAYER_ID, [100]).catch((e: unknown) => e);
    expect(isBungieSystemDisabledError(error)).toBe(true);
    recordBungieMaintenancePause('test');
}

/** Starts a worker's wait and reports whether it has returned. */
function startWaiting(): { returned: () => boolean } {
    let returned = false;
    void waitForBungieMaintenancePause('test').then(() => { returned = true; });
    return { returned: () => returned };
}

const cleanupStatus = () => getBungieMaintenanceStatus().cleanupStatus;

describe('a Maintenance Pause with the cleanup switch unset', () => {
    it('leaves the cleanup idle and the database open from start to end', async () => {
        const db = getDb();
        await meetMaintenance();
        const wait = startWaiting();

        for (let second = 0; second < PAUSE_SECONDS; second++) {
            expect(cleanupStatus()).toBe('idle');
            // The same handle, still open: nothing closed it and reopened it in between.
            expect(getDb()).toBe(db);
            expect(db.open).toBe(true);
            expect(wait.returned()).toBe(false);
            await vi.advanceTimersByTimeAsync(SECOND);
        }

        // The pause itself is unchanged: it holds for its five minutes, then lets the worker go.
        await vi.advanceTimersByTimeAsync(SECOND);
        expect(wait.returned()).toBe(true);
        expect(cleanupStatus()).toBe('idle');
        expect(fs.existsSync(snapshotDir)).toBe(false);
    });
});

/**
 * Workers have to ask Bungie again before anyone can know it is back, and for those seconds the
 * site used to say maintenance was over, every five minutes of a long outage. So the workers are
 * let go at the end of the fixed period, and everyone else reads maintenance until the grace ends.
 */
describe('the grace after the fixed period of a Maintenance Pause', () => {
    const active = () => getBungieMaintenanceStatus().active;

    it('lets the workers go while maintenance is still reported, until its bound', async () => {
        await meetMaintenance();
        const wait = startWaiting();

        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS - 1) * SECOND);
        expect(wait.returned()).toBe(false);

        await vi.advanceTimersByTimeAsync(SECOND);
        expect(wait.returned()).toBe(true);
        expect(active()).toBe(true);

        // A worker that comes back for its next cycle isn't held either.
        const nextCycle = startWaiting();
        await vi.advanceTimersByTimeAsync((GRACE_SECONDS - 1) * SECOND);
        expect(nextCycle.returned()).toBe(true);
        expect(active()).toBe(true);

        await vi.advanceTimersByTimeAsync(SECOND);
        expect(active()).toBe(false);
    });

    it.each([
        ['45000', 45],
        // No grace at all: the pause is over when the fixed period is.
        ['0', 0],
        // A value that means nothing falls back to the default rather than to no grace.
        ['-1', GRACE_SECONDS],
        ['soon', GRACE_SECONDS],
    ])('lasts as long as BUNGIE_MAINTENANCE_GRACE_MS=%s says, without holding the workers longer', async (configured, seconds) => {
        vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', configured);
        await meetMaintenance();
        const wait = startWaiting();

        await vi.advanceTimersByTimeAsync(PAUSE_SECONDS * SECOND);
        expect(wait.returned()).toBe(true);

        await vi.advanceTimersByTimeAsync(Math.max(0, seconds * SECOND - 1));
        expect(active()).toBe(seconds > 0);
        await vi.advanceTimersByTimeAsync(1);
        expect(active()).toBe(false);
    });

    it('says how long the workers stay away, not how long maintenance is reported', async () => {
        // The operator reads these lines to know when Bungie will next be asked.
        const warn = vi.spyOn(console, 'warn');
        const log = vi.spyOn(console, 'log');
        await meetMaintenance();
        startWaiting();
        await vi.advanceTimersByTimeAsync(0);

        // Who and how many seconds, not the wording: 420s would be the pause with its grace.
        const heldForThePause = /\btest\b.*\b300(\.0)?s\b/;
        expect(warn.mock.calls.flat().join()).toMatch(heldForThePause);
        expect(log.mock.calls.flat().join()).toMatch(heldForThePause);
    });
});

describe('a Maintenance Pause with the cleanup switched on', () => {
    beforeEach(() => {
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', 'true');
    });

    it('runs the cleanup once, from 60 seconds in, inside a pause no second answer extends', async () => {
        // With the delay as long as the pause, the cleanup was eligible only for the moment a
        // second worker's answer extended the pause by. One answer must be enough.
        await meetMaintenance();
        const wait = startWaiting();

        await vi.advanceTimersByTimeAsync(59 * SECOND);
        expect(cleanupStatus()).toBe('pending');

        await vi.advanceTimersByTimeAsync(2 * SECOND);
        const seen = [cleanupStatus()];
        for (let second = 61; second < PAUSE_SECONDS - 1; second++) {
            await vi.advanceTimersByTimeAsync(SECOND);
            if (seen.at(-1) !== cleanupStatus()) seen.push(cleanupStatus());
        }

        // Finished while the pause still holds, and not started again in what was left of it.
        expect(getBungieMaintenanceStatus().active).toBe(true);
        expect(wait.returned()).toBe(false);
        expect(seen).toEqual(['quiescing', 'succeeded']);
        expect(getDb().open).toBe(true);
    });

    it('is not started again when another maintenance answer renews the pause', async () => {
        // The cleanup now finishes minutes before the pause does, and several workers meet
        // maintenance in one outage, so a renewal after a finished cleanup is the usual case.
        await meetMaintenance();
        startWaiting();
        await vi.advanceTimersByTimeAsync(70 * SECOND);
        expect(cleanupStatus()).toBe('succeeded');
        const { cleanupFinishedAt } = getBungieMaintenanceStatus();

        await meetMaintenance();
        expect(cleanupStatus()).toBe('succeeded');

        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS - 1) * SECOND);
        expect(getBungieMaintenanceStatus()).toMatchObject({ active: true, cleanupStatus: 'succeeded', cleanupFinishedAt });
    });

    it('is not started again when maintenance answered in the grace renews the pause', async () => {
        // To the operator a long outage is one event, so it gets one cleanup. The grace is what
        // keeps it one: without it, each renewal came after the pause had lapsed.
        await meetMaintenance();
        startWaiting();
        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS + 1) * SECOND);
        const { cleanupFinishedAt } = getBungieMaintenanceStatus();
        expect(cleanupFinishedAt).not.toBeNull();

        await meetMaintenance();
        startWaiting();
        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS - 1) * SECOND);
        expect(getBungieMaintenanceStatus()).toMatchObject({ active: true, cleanupStatus: 'succeeded', cleanupFinishedAt });
    });

    it('does not start in the grace, and can again once maintenance renews the pause', async () => {
        // In the grace the workers are calling Bungie. Closing the database on a scanner with
        // requests on their way loses the raids they bring back, for good. This delay is past the
        // fixed period, so the grace is the first time the cleanup would otherwise be allowed.
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', String((PAUSE_SECONDS + 10) * SECOND));
        await meetMaintenance();
        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS + 20) * SECOND);

        const inGrace = startWaiting();
        await vi.advanceTimersByTimeAsync(0);
        expect(getBungieMaintenanceStatus().active).toBe(true);
        expect(inGrace.returned()).toBe(true);
        expect(cleanupStatus()).toBe('pending');

        // Still the same event, whose one cleanup hasn't been tried yet.
        await meetMaintenance();
        startWaiting();
        await vi.advanceTimersByTimeAsync(5 * SECOND);
        expect(cleanupStatus()).toBe('succeeded');
    });

    it('waits for an explicitly set delay instead of the default', async () => {
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', '120000');
        await meetMaintenance();
        startWaiting();

        await vi.advanceTimersByTimeAsync(119 * SECOND);
        expect(cleanupStatus()).toBe('pending');

        await vi.advanceTimersByTimeAsync(2 * SECOND);
        expect(cleanupStatus()).toBe('quiescing');

        // Started late, it still runs to the end.
        await vi.advanceTimersByTimeAsync(5 * SECOND);
        expect(cleanupStatus()).toBe('succeeded');
    });
});

/**
 * The knobs a cleanup reads as it runs. A value that means nothing falls back to the default, so a
 * typo can't start a cleanup at once or leave the other processes no time to close the database.
 */
describe('how long each step of a cleanup takes', () => {
    it.each(['0', 'soon'])('starts at the default delay when BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS=%s', async (configured) => {
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', 'true');
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', configured);
        await meetMaintenance();
        startWaiting();

        await vi.advanceTimersByTimeAsync(59 * SECOND);
        expect(cleanupStatus()).toBe('pending');
        await vi.advanceTimersByTimeAsync(2 * SECOND);
        expect(cleanupStatus()).toBe('quiescing');
    });

    it.each([
        [undefined, 3],
        ['10000', 10],
        // No wait at all, which is allowed here.
        ['0', 0],
        ['-1', 3],
    ])('gives the other processes BUNGIE_MAINTENANCE_QUIESCE_GRACE_MS=%s to close the database', async (configured, seconds) => {
        vi.stubEnv('BUNGIE_MAINTENANCE_QUIESCE_GRACE_MS', configured);
        const cleanup = executeMaintenanceCleanup('manual', 'manual-1');

        if (seconds > 0) {
            await vi.advanceTimersByTimeAsync(seconds * SECOND - 1);
            expect(cleanupStatus()).toBe('quiescing');
        }
        await vi.advanceTimersByTimeAsync(1);
        expect(cleanupStatus()).toBe('succeeded');
        expect(await cleanup).toBe(true);
    });

    it.each([
        [undefined, 30],
        ['5000', 5],
        ['0', 30],
    ])('keeps trying a locked database for as long as BUNGIE_MAINTENANCE_CLEANUP_RETRY_WINDOW_MS=%s says', async (configured, seconds) => {
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_RETRY_WINDOW_MS', configured);
        vi.stubEnv('BUNGIE_MAINTENANCE_QUIESCE_GRACE_MS', '0');
        // SQLite waits for a lock in real time, which the faked clock can't shorten.
        vi.stubEnv('SQLITE_BUSY_TIMEOUT_MS', '1');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const other = new Database(process.env.RAID_TRACKER_DB_PATH!);
        try {
            other.exec('BEGIN IMMEDIATE');
            const cleanup = executeMaintenanceCleanup('manual', 'manual-1');

            await vi.advanceTimersByTimeAsync((seconds - 1) * SECOND);
            expect(cleanupStatus()).toBe('running');
            await vi.advanceTimersByTimeAsync(2 * SECOND);
            expect(cleanupStatus()).toBe('failed');
            expect(await cleanup).toBe(false);
        } finally {
            other.close();
        }
    });
});

describe('a cleanup run by hand with the switch unset', () => {
    it('still runs: the switch governs pauses, not the operator', async () => {
        // scripts/run-db-maintenance.ts calls this directly, and the first VACUUM on prod is
        // meant to be done that way while the switch stays off.
        const cleanup = executeMaintenanceCleanup('manual', 'manual-1');
        await vi.advanceTimersByTimeAsync(5 * SECOND);

        expect(await cleanup).toBe(true);
        expect(cleanupStatus()).toBe('succeeded');
        expect(getDb().open).toBe(true);
    });

    it('still gets the database from a waiting worker', async () => {
        const db = getDb();

        await withDbQuiesced(async () => {
            startWaiting();
            await vi.advanceTimersByTimeAsync(SECOND);
            expect(db.open).toBe(false);
        });
    });
});
