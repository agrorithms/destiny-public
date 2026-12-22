import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBungieClient } from '@/lib/bungie/client';
import {
    getBungieMaintenanceStatus,
    isBungieSystemDisabledError,
    recordBungieMaintenancePause,
    waitForBungieMaintenancePause,
} from '@/lib/bungie/maintenance';
import { getDb } from '@/lib/db';
import { resetTestDb } from '../helpers/db';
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
const snapshotDir = path.join(dataDir, 'maintenance-snapshots');

let stopWaiting = false;

beforeEach(() => {
    // Each test starts as a Tracker that has never seen maintenance.
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(snapshotDir, { recursive: true, force: true });
    resetTestDb();
    stopWaiting = false;
    // Whatever the shell running the suite has set, each test states its own knobs.
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS', undefined);
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
    stopWaiting = true;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

/** Asks Bungie for a profile, gets its maintenance answer, and pauses as each worker's catch does. */
async function meetMaintenance(): Promise<void> {
    stubBungieProfiles({ [PLAYER_ID]: 'maintenance' });
    const error = await getBungieClient().getProfile(3, PLAYER_ID, [100]).catch((e: unknown) => e);
    expect(isBungieSystemDisabledError(error)).toBe(true);
    recordBungieMaintenancePause('test');
}

/** Starts a worker's wait and reports whether it has returned. */
function startWaiting(): { returned: () => boolean } {
    let returned = false;
    void waitForBungieMaintenancePause('test', () => stopWaiting).then(() => { returned = true; });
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
});
