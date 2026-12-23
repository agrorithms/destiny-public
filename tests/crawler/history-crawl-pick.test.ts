import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrawlerConfig } from '@/lib/crawler';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { deleteExpiredPGCRBatch, enqueueCrawl, requestHistoryCrawl } from '@/lib/db/queries';
import { PAUSE_FIXED_SECONDS, PAUSE_GRACE_SECONDS, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { bungieEnvelope, buildActiveProfile, buildInactiveProfile } from '../helpers/bungie-profile-builder';
import { resetTestDb, testDb } from '../helpers/db';
import { buildEntry, buildPGCR, buildRaidActivity } from '../helpers/pgcr-builder';
import { hoursAgo, nowSec, seedActiveSession, seedPlayer, seedRaider, seedRunEndingAt } from '../helpers/seed';

/**
 * Whose raid history the crawl loop asks Bungie for (ADR 0011): recent raiders in turn, with the
 * recency window counted back from the newest raid the scanner stored, so that a stopped scanner
 * doesn't empty it. And how many of them: the full rate only while Scanner Lag is over its threshold
 * or the scanner has stored nothing, a trickle otherwise.
 *
 * Driven through startCrawler with only `fetch` stubbed; what is asserted is the requests Bungie
 * got. setTimeout and Date are faked together because Bungie's rate limiter waits on both. The
 * crawler reads its knobs when it loads and keeps run state at module level, so every test imports
 * a fresh copy.
 */

const CYCLE_MS = 10_000;
const HISTORY_URL = /\/Account\/(\d+)\/Character\/\d+\/Stats\/Activities\/\?(.*)$/;
const PROFILE_URL = /\/Profile\/(\d+)\//;

const A = '4611686018480000001';
const B = '4611686018480000002';
const C = '4611686018480000003';
const D = '4611686018480000004';
const E = '4611686018480000005';
const EVERYONE = [A, B, C, D, E];

let stopCrawler: (() => void) | undefined;
let historyRequests: Array<{ membershipId: string; count: string | null }>;

/** A raid Bungie has and the Tracker doesn't: it shows in the history of every player in it. */
interface UnstoredRaid { instanceId: string; startedAt: number; players: string[] }

/** Bungie knows every player, offline unless in `raiding`, and has no raid the Tracker is missing unless one is passed. */
function stubBungie(unstored?: UnstoredRaid, raiding: string[] = []): void {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        const history = HISTORY_URL.exec(url);
        if (history) {
            historyRequests.push({ membershipId: history[1], count: new URLSearchParams(history[2]).get('count') });
            const activities = unstored?.players.includes(history[1])
                ? [buildRaidActivity(unstored.instanceId, unstored.startedAt)]
                : [];
            return Response.json(bungieEnvelope({ activities }));
        }
        if (unstored && url.includes(`/PostGameCarnageReport/${unstored.instanceId}/`)) {
            const period = new Date(unstored.startedAt * 1000).toISOString();
            const entries = unstored.players.map((membershipId) => buildEntry({ membershipId }));
            return Response.json(bungieEnvelope(buildPGCR({ instanceId: unstored.instanceId, period, entries })));
        }
        const profile = PROFILE_URL.exec(url);
        if (profile) {
            const build = raiding.includes(profile[1]) ? buildActiveProfile : buildInactiveProfile;
            return Response.json(bungieEnvelope(build({ membershipId: profile[1] })));
        }
        throw new Error(`Unexpected Bungie request in test: ${url}`);
    });
}

/** Starts the crawler and lets it finish `cycles` crawl cycles, one player at a time. */
async function runCycles(cycles: number, config: Partial<CrawlerConfig> = {}): Promise<void> {
    vi.resetModules();
    const crawler = await import('@/lib/crawler');
    stopCrawler = crawler.stopCrawler;
    await crawler.startCrawler({ intervalMs: CYCLE_MS, crawlConcurrency: 1, enableActiveSessionPolling: false, ...config });
    await vi.advanceTimersByTimeAsync(cycles * CYCLE_MS - 1);
}

const askedFor = () => historyRequests.map((r) => r.membershipId);

/** The newest raid the scanner stored, ended `hours` ago, with nobody in it the Tracker follows. */
function seedNewestScannerRaid(hours: number): void {
    seedRunEndingAt(hoursAgo(hours), { instanceId: '17000000001', source: 'scanner', completedBy: ['1'] });
}

beforeEach(() => {
    resetMaintenanceState();
    resetTestDb();
    historyRequests = [];
    stubBungie();
    vi.stubEnv('CRAWLER_HISTORY_WINDOW_HOURS', undefined);
    vi.stubEnv('CRAWLER_HOT_RECRAWL_COUNT', undefined);
    vi.stubEnv('CRAWLER_HISTORY_TRICKLE_PER_CYCLE', undefined);
    vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', undefined);
    vi.stubEnv('CRAWLER_ACTIVE_SESSION_INITIAL_DELAY_MS', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
    stopCrawler?.();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('the players a crawl cycle asks Bungie about', () => {
    it('are recent raiders only: nobody who last raided before the window, is backing off or is inactive', async () => {
        seedNewestScannerRaid(0);
        seedRaider(A, { lastSeenAt: hoursAgo(47) });
        seedRaider(B, { lastSeenAt: hoursAgo(49) });
        seedRaider(C, { lastSeenAt: hoursAgo(1), nextEligibleAt: nowSec() + 86_400 });
        seedRaider(D, { lastSeenAt: hoursAgo(1), active: false });
        seedPlayer(E);

        await runCycles(1);
        expect(askedFor()).toEqual([A]);
    });

    it('rotate over successive cycles, the one attempted longest ago first', async () => {
        seedNewestScannerRaid(0);
        seedRaider(A, { lastSeenAt: hoursAgo(1), lastAttemptAt: 300 });
        seedRaider(B, { lastSeenAt: hoursAgo(20), lastAttemptAt: 100 });
        seedRaider(C, { lastSeenAt: hoursAgo(40), lastAttemptAt: 200 });

        await runCycles(3, { maxPlayersPerCycle: 1 });
        expect(askedFor()).toEqual([B, C, A]);
    });

    it('fill the cycle up to its player limit, 15 activities a page', async () => {
        seedNewestScannerRaid(1);
        seedRaider(A, { lastSeenAt: hoursAgo(1), lastAttemptAt: 1 });
        seedRaider(B, { lastSeenAt: hoursAgo(30), lastAttemptAt: 2 });
        seedRaider(C, { lastSeenAt: hoursAgo(40), lastAttemptAt: 3 });

        await runCycles(1, { maxPlayersPerCycle: 2 });
        expect(historyRequests).toEqual([{ membershipId: A, count: '15' }, { membershipId: B, count: '15' }]);
    });
});

describe('the recency window', () => {
    it('is counted from the newest scanner raid, so 52 hours into an outage it still holds who was raiding when it began', async () => {
        seedNewestScannerRaid(52);
        seedRaider(A, { lastSeenAt: hoursAgo(53), lastAttemptAt: 1 });
        seedRaider(B, { lastSeenAt: hoursAgo(99), lastAttemptAt: 2 });
        // Found by the crawl since the scanner stopped.
        seedRaider(C, { lastSeenAt: hoursAgo(2), lastAttemptAt: 3 });
        seedRaider(D, { lastSeenAt: hoursAgo(101), lastAttemptAt: 4 });

        await runCycles(1);
        expect(askedFor()).toEqual([A, B, C]);
    });

    it('takes in a player the Tracker first meets in a raid the crawl found during the outage', async () => {
        seedNewestScannerRaid(52);
        seedRaider(A, { lastSeenAt: hoursAgo(53) });
        stubBungie({ instanceId: '17000000002', startedAt: hoursAgo(5), players: [A, B] });

        await runCycles(2);
        expect(askedFor()).toEqual([A, B, A]);
    });

    it('is counted from now when the scanner has stored no raid', async () => {
        seedRaider(A, { lastSeenAt: hoursAgo(47) });
        seedRaider(B, { lastSeenAt: hoursAgo(49) });

        await runCycles(1);
        expect(askedFor()).toEqual([A]);
    });

    it('is as long as CRAWLER_HISTORY_WINDOW_HOURS says', async () => {
        vi.stubEnv('CRAWLER_HISTORY_WINDOW_HOURS', '10');
        seedNewestScannerRaid(0);
        seedRaider(A, { lastSeenAt: hoursAgo(9) });
        seedRaider(B, { lastSeenAt: hoursAgo(11) });

        await runCycles(1);
        expect(askedFor()).toEqual([A]);
    });
});

describe('how many recent raiders a cycle takes', () => {
    /** Five recent raiders, more than the trickle, attempted longest ago first in id order. */
    function seedEveryone(): void {
        EVERYONE.forEach((id, i) => seedRaider(id, { lastSeenAt: hoursAgo(2), lastAttemptAt: i + 1 }));
    }

    /** How many players the next cycle asks about. */
    async function nextCycleTakes(intervalMs: number): Promise<number> {
        historyRequests = [];
        await vi.advanceTimersByTimeAsync(intervalMs);
        return historyRequests.length;
    }

    it('is the full rate while the scanner is over the lag threshold', async () => {
        seedEveryone();
        seedNewestScannerRaid(901 / 3600);

        await runCycles(1);
        expect(askedFor()).toEqual(EVERYONE);
    });

    it('is a trickle of 3 while the scanner keeps up', async () => {
        seedEveryone();
        seedNewestScannerRaid(800 / 3600);

        await runCycles(1);
        expect(askedFor()).toEqual([A, B, C]);
    });

    it('is the full rate when the scanner has stored no raid', async () => {
        seedEveryone();

        await runCycles(1);
        expect(askedFor()).toEqual(EVERYONE);
    });

    it('follows the lag across the threshold in either direction from the next cycle, and logs each switch once with the lag', async () => {
        const intervalMs = 600_000;
        const switches = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('Scanner Lag'));
        seedEveryone();
        seedNewestScannerRaid(0);
        const log = vi.spyOn(console, 'log');

        // Lag 0, then 600 seconds, then 1200.
        await runCycles(1, { intervalMs });
        expect(historyRequests).toHaveLength(3);
        expect(await nextCycleTakes(intervalMs)).toBe(3);
        expect(switches()).toEqual([]);
        expect(await nextCycleTakes(intervalMs)).toBe(5);
        expect(switches()).toEqual([expect.stringMatching(/full rate.*\b1200s/)]);
        expect(await nextCycleTakes(intervalMs)).toBe(5);
        expect(switches()).toHaveLength(1);

        // The scanner stores a raid ending now, 590 seconds before the next cycle.
        seedRunEndingAt(nowSec(), { instanceId: '17000000009', source: 'scanner', completedBy: ['1'] });
        expect(await nextCycleTakes(intervalMs)).toBe(3);
        expect(switches()).toHaveLength(2);
        expect(switches()[1]).toMatch(/trickle.*\b590s/);
    });

    it('is the trickle just after a Maintenance Pause, with the window still counted from the scanner raid before it', async () => {
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
        vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
        seedNewestScannerRaid(5);
        // Within 48 hours of that raid, but not of the pause's end.
        EVERYONE.forEach((id, i) => seedRaider(id, { lastSeenAt: hoursAgo(50), lastAttemptAt: i + 1 }));
        recordBungieMaintenancePause('test');
        vi.setSystemTime(Date.now() + (PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + 60) * 1000);

        await runCycles(1);
        expect(askedFor()).toEqual([A, B, C]);
    });

    // Cleanup deletes old raids, so a scanner stopped for the whole retention time ends up here.
    it('goes to the full rate when the last scanner raid is deleted, and the log says there is none', async () => {
        seedEveryone();
        seedNewestScannerRaid(0);
        await runCycles(1);

        const log = vi.spyOn(console, 'log');
        deleteExpiredPGCRBatch(nowSec(), 500);
        expect(await nextCycleTakes(CYCLE_MS)).toBe(5);
        expect(log).toHaveBeenCalledWith(expect.stringMatching(/full rate.*no scanner raid/));
    });

    // The first cycle after a restart logs no switch, so this line is what says the mode then.
    it.each([['full rate', 1], ['trickle', 0]])('is named in every cycle\'s log line: %s', async (mode, hours) => {
        seedNewestScannerRaid(hours);
        const log = vi.spyOn(console, 'log');

        await runCycles(1);
        expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`picked 0 .*${mode}`)));
    });

    it('is decided by a restarted crawler from the lag alone, whatever it was doing before', async () => {
        seedEveryone();
        seedNewestScannerRaid(1);
        await runCycles(1);
        expect(historyRequests).toHaveLength(5);

        stopCrawler?.();
        historyRequests = [];
        seedRunEndingAt(nowSec(), { instanceId: '17000000009', source: 'scanner', completedBy: ['1'] });
        await runCycles(1);
        expect(historyRequests).toHaveLength(3);
    });

    it.each([['2', 2], ['0', 3]])('trickles by CRAWLER_HISTORY_TRICKLE_PER_CYCLE: %s takes %i', async (value, taken) => {
        vi.stubEnv('CRAWLER_HISTORY_TRICKLE_PER_CYCLE', value);
        seedEveryone();
        seedNewestScannerRaid(0);

        await runCycles(1);
        expect(historyRequests).toHaveLength(taken);
    });

    it.each([0, 1])('never trickles more than the full rate: %i', async (maxPlayersPerCycle) => {
        seedEveryone();
        seedNewestScannerRaid(0);

        await runCycles(1, { maxPlayersPerCycle });
        expect(historyRequests).toHaveLength(maxPlayersPerCycle);
    });

    it.each([['behind', 1], ['keeping up', 0]])('leaves out nobody whose profile was viewed, with the scanner %s', async (_, hours) => {
        seedNewestScannerRaid(hours);
        EVERYONE.forEach((id) => {
            seedPlayer(id);
            requestHistoryCrawl(id, 3);
        });

        await runCycles(1);
        expect(askedFor().sort()).toEqual(EVERYONE);
    });
});

describe('queued players', () => {
    it('are asked about before the pick, and only once when the pick would take them too', async () => {
        seedNewestScannerRaid(0);
        seedRaider(A, { lastSeenAt: hoursAgo(1), lastAttemptAt: 1 });
        seedRaider(B, { lastSeenAt: hoursAgo(1), lastAttemptAt: 2 });
        seedPlayer(C);
        seedRaider(D, { lastSeenAt: hoursAgo(1), lastAttemptAt: 3 });
        requestHistoryCrawl(C, 3);
        enqueueCrawl([{ membershipId: B, membershipType: 3 }], 'session_end', 100);

        const log = vi.spyOn(console, 'log');
        await runCycles(1, { maxPlayersPerCycle: 2 });
        expect(askedFor()).toEqual([B, C, A, D]);
        // The verify skill tells people to look for this line.
        expect(log).toHaveBeenCalledWith(expect.stringContaining('Draining 2 players from crawl_queue'));
    });

    it('leave the queue once asked about, so the next cycle does not ask again', async () => {
        seedPlayer(A);
        requestHistoryCrawl(A, 3);

        await runCycles(2);
        expect(askedFor()).toEqual([A]);
    });
});

describe('players whose raid session ended', () => {
    // The session poll runs 30 seconds in, between the first two crawl cycles. A player limit of 0
    // turns the pick off, so everyone asked about came from the queue.
    const config = { intervalMs: 60_000, enableActiveSessionPolling: true, maxPlayersPerCycle: 0 };

    /** A Fireteam of two that stopped being seen. */
    beforeEach(() => {
        seedPlayer(A);
        seedPlayer(B);
        seedActiveSession(A, { roster: [A, B], ageSeconds: 400 });
    });

    const sessionsLeft = () => testDb().prepare('SELECT membership_id AS id FROM active_sessions').all();

    it('are asked about on the next cycle while the scanner is behind', async () => {
        seedNewestScannerRaid(1);

        await runCycles(1, config);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(askedFor()).toEqual([A, B]);
    });

    it('are asked about when the scanner has stored no raid', async () => {
        await runCycles(1, config);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(askedFor()).toEqual([A, B]);
    });

    it('are left to the scanner while it keeps up, and their session still goes', async () => {
        seedNewestScannerRaid(0);

        await runCycles(1, config);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(askedFor()).toEqual([]);
        expect(sessionsLeft()).toEqual([]);
    });

    it.each([['behind', 1, [A, B]], ['keeping up', 0, []]])(
        'who left a Fireteam still raiding are queued with it by the same rule, with the scanner %s',
        async (_, hours, asked) => {
            seedNewestScannerRaid(hours);
            stubBungie(undefined, [B]);

            await runCycles(1, config);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(askedFor()).toEqual(asked);
            expect(sessionsLeft()).toEqual([{ id: B }]);
        }
    );

    it('are still asked about when the scanner catches up after they were queued', async () => {
        seedNewestScannerRaid(1);

        await runCycles(1, config);
        await vi.advanceTimersByTimeAsync(35_000);
        expect(sessionsLeft()).toEqual([]);
        expect(askedFor()).toEqual([]);

        seedRunEndingAt(nowSec(), { instanceId: '17000000009', source: 'scanner', completedBy: ['1'] });
        await vi.advanceTimersByTimeAsync(25_000);
        expect(askedFor()).toEqual([A, B]);
    });
});

describe('a cycle with nobody to ask about', () => {
    const saidNobody = (log: { mock: { calls: unknown[][] } }) =>
        log.mock.calls.some(([line]) => String(line).includes('No players to crawl'));

    it('says so, and the next one picks up a player who has raided since', async () => {
        seedNewestScannerRaid(0);
        seedPlayer(A);
        const log = vi.spyOn(console, 'log');

        await runCycles(1);
        expect(askedFor()).toEqual([]);
        expect(saidNobody(log)).toBe(true);

        log.mockClear();
        seedRaider(A, { lastSeenAt: hoursAgo(0) });
        await vi.advanceTimersByTimeAsync(CYCLE_MS);
        expect(askedFor()).toEqual([A]);
        expect(saidNobody(log)).toBe(false);
    });
});
