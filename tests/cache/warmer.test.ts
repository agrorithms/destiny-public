import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getLeaderboardResponse, type LeaderboardRequest } from '@/lib/cache/leaderboard-cache';
import { __resetSwrCacheForTests } from '@/lib/cache/swr-cache';
import { startLeaderboardWarmer } from '@/lib/cache/warmer';
import { resetTestDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';

/**
 * The warmer computes the two slowest windows before anyone asks for them. One request per window is
 * enough, because every Full Clears board of a window is added up from the same totals.
 *
 * Its own timers are faked: it waits 5 s after the server starts, then 250 ms after each request.
 * `setImmediate` stays real, because the totals pause on it between raids.
 */

beforeEach(() => {
    resetTestDb();
    __resetSwrCacheForTests();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    // The warmer starts once per process, and the interval it started went with the fake timers.
    delete (globalThis as Record<string, unknown>).__destinyFarmFinderLeaderboardWarmer__;
});

/** Lets the work already started run to its next timer: more event-loop turns than there are raids. */
async function workDone(): Promise<void> {
    for (let i = 0; i < 40; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

const stateOf = async (request: Partial<LeaderboardRequest>) =>
    (await getLeaderboardResponse({ mode: 'aggregate', hours: 168, raidKeys: [], limit: 100, ...request })).state;

/** Starts the warmer and runs its first round: a request for each of the two windows. */
async function firstRound(): Promise<void> {
    startLeaderboardWarmer();
    await vi.advanceTimersByTimeAsync(5_000);
    await workDone();
    await vi.advanceTimersByTimeAsync(250);
    await workDone();
}

it('has every 7-day and 30-day Full Clears board ready after one request for each, and no Fastest Clears board', async () => {
    await firstRound();

    for (const hours of [168, 720]) {
        for (const raidKeys of [[], ['vault_of_glass'], ['vault_of_glass', 'salvations_edge']]) {
            expect(await stateOf({ hours, raidKeys })).toBe('hit');
            expect(await stateOf({ hours, raidKeys, mode: 'individual' })).toBe('hit');
        }
        expect(await stateOf({ hours, board: 'fastest', raidKeys: ['vault_of_glass'] })).toBe('miss');
    }
    expect(await stateOf({ hours: 48 })).toBe('miss');
});

it('says which window it could not refresh while the database is closed, and tries again next round', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await withDbQuiesced(firstRound);

    const warnings = warn.mock.calls.map((args) => args.join(' '));
    expect(warnings).toEqual([expect.stringContaining('168h'), expect.stringContaining('720h')]);

    await vi.advanceTimersByTimeAsync(420_000);
    await workDone();
    expect(await stateOf({ hours: 168 })).toBe('hit');
});
