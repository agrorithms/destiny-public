import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { startCrawler, stopCrawler } from '@/lib/crawler';
import { claimSessionPollRequests, requestSessionPoll } from '@/lib/db/queries';
import { resetTestDb, testDb } from '../helpers/db';
import { MAINTENANCE_STATUSES } from '../helpers/bungie-maintenance';
import { buildActiveProfile, buildInactiveProfile } from '../helpers/bungie-profile-builder';
import { askedAbout, stubBungieProfiles } from './bungie-stub';

/**
 * Poll requests are handled inside the active-session loop's existing guards (ADR 0005), not
 * beside them (#9002). The loop is driven for real: startCrawler with only setTimeout faked,
 * so its 30s initial delay, the watchdog race and the `finally` reschedule all run as written.
 * A completion-anchored session_heartbeat after a cycle that consumed a request is the proof
 * that the request work ran inside the watchdog-guarded poll and finished within budget.
 */

const REQUESTED_ID = '4611686018488980001';

function sessionHeartbeat(): string | undefined {
    return (testDb().prepare("SELECT value FROM crawler_state WHERE key = 'session_heartbeat'").get() as
        | { value: string }
        | undefined)?.value;
}

afterEach(() => {
    stopCrawler();
    vi.clearAllTimers();
    vi.useRealTimers();
});

describe('the active-session loop with a poll request pending', () => {
    it('handles the request in a cycle that completes inside the watchdog and writes its heartbeat', async () => {
        resetTestDb();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        stubBungieProfiles({
            [REQUESTED_ID]: buildActiveProfile({ membershipId: REQUESTED_ID, partyMembers: [{ membershipId: REQUESTED_ID }] }),
        });
        requestSessionPoll(REQUESTED_ID, 3);

        await startCrawler({ intervalMs: 3_600_000 });
        expect(sessionHeartbeat()).toBeUndefined();

        // The loop's first poll waits CRAWLER_ACTIVE_SESSION_INITIAL_DELAY_MS (30s by default).
        await vi.advanceTimersByTimeAsync(30_000);
        await vi.waitFor(() => expect(sessionHeartbeat()).toBeDefined());

        expect(claimSessionPollRequests(10)).toEqual([]);
        expect(testDb().prepare('SELECT membership_id FROM active_sessions').all()).toEqual([{ membership_id: REQUESTED_ID }]);
        expect(testDb().prepare("SELECT value FROM crawler_state WHERE key = 'session_watchdog_trips'").get()).toBeUndefined();
    });
});

/**
 * During the maintenance of 2026-11-19 the loop kept its normal pace for 54 minutes: every check
 * errored, every poll still completed, and the Heartbeat stayed fresh over sessions that weren't
 * real. Maintenance is met through a poll request, with no player in the Tracker, so the crawl
 * loop has nobody to ask about and can't be the one that notices.
 */
describe('the active-session loop when Bungie answers maintenance', () => {
    const WAITING_ID = '4611686018488980002';
    const SECOND = 1_000;
    const stateFile = path.join(path.dirname(process.env.RAID_TRACKER_DB_PATH!), 'maintenance-state.json');
    let crawler: typeof import('@/lib/crawler');

    beforeEach(async () => {
        fs.rmSync(stateFile, { force: true });
        resetTestDb();
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
        vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
        // Date as well: the pause ends at a clock time, not after a count of timers.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        // The crawler and its Bungie client keep run state at module level.
        vi.resetModules();
        crawler = await import('@/lib/crawler');
    });

    afterEach(() => {
        crawler.stopCrawler();
        vi.unstubAllEnvs();
    });

    it.each(MAINTENANCE_STATUSES)('on HTTP %i pauses, and asks nothing and writes no Heartbeat until the pause ends', async (maintenanceStatus) => {
        const calls = stubBungieProfiles({
            [REQUESTED_ID]: 'maintenance',
            [WAITING_ID]: buildInactiveProfile({ membershipId: WAITING_ID }),
        }, { maintenanceStatus });
        requestSessionPoll(REQUESTED_ID, 3);

        await crawler.startCrawler({ intervalMs: 3_600_000 });
        await vi.advanceTimersByTimeAsync(31 * SECOND);
        expect(askedAbout(calls)).toEqual([REQUESTED_ID]);
        expect(getBungieMaintenanceStatus().active).toBe(true);

        // Work the loop would do at its next poll, two minutes in, if it weren't paused.
        requestSessionPoll(WAITING_ID, 3);
        await vi.advanceTimersByTimeAsync(295 * SECOND);
        expect(getBungieMaintenanceStatus().active).toBe(true);
        expect(askedAbout(calls)).toEqual([REQUESTED_ID]);
        expect(sessionHeartbeat()).toBeUndefined();

        await vi.advanceTimersByTimeAsync(10 * SECOND);
        expect(getBungieMaintenanceStatus().active).toBe(false);
        expect(askedAbout(calls)).toEqual([REQUESTED_ID, WAITING_ID]);
        expect(sessionHeartbeat()).toBeDefined();
    });
});
