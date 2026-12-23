import fs from 'node:fs';
import path from 'node:path';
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

const dataDir = path.dirname(process.env.RAID_TRACKER_DB_PATH!);
const stateFile = path.join(dataDir, 'maintenance-state.json');
const leaseFile = path.join(dataDir, 'maintenance-cleanup.lease');
const snapshotDir = path.join(dataDir, 'maintenance-snapshots');

beforeEach(() => {
    // Each test starts as a Tracker that has never seen maintenance.
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(leaseFile, { force: true });
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    resetTestDb();
    // Whatever the shell running the suite has set, each test states its own knobs.
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_QUIESCE_GRACE_MS', undefined);
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
    // Also drops any worker still waiting: its next check is one of these timers.
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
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
