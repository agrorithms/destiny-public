import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFullClearTotals, fullClearEntries, type NamedFullClearTotals, type TotalsRaidKey } from '@/lib/cache/full-clear-totals';
import { runLeaderboardRows, type LeaderboardResponseEntry } from '@/lib/cache/leaderboard-cache';
import { getAllRaidDefinitions } from '@/lib/bungie/manifest';
import type { RaidFilters } from '@/lib/db/queries';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { turn } from '../helpers/event-loop';
import { NON_RAID_HASH, RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../helpers/pgcr-builder';
import { hoursAgo, seedPlayer, seedRun, seedRunEndingAt } from '../helpers/seed';

/**
 * The site's Full Clears boards are added up from cached per-raid totals. They must be the boards
 * `runLeaderboardRows` gives when it queries the whole selection at once: same players, order, ranks,
 * names and membership types. The adding up alone is src/lib/cache/full-clear-totals.test.ts.
 */

const HOURS = 24;
const RAIDS = Object.keys(getAllRaidDefinitions());
/** Every raid, and the runs stored with no raid key, which the all-raids board counts. */
const ALL: TotalsRaidKey[] = [...RAIDS, null];

beforeEach(() => {
    resetTestDb();
});

/** The board added up from the totals. `namedRows` is how many places of each standard board the build names. */
async function added(
    raidKeys: TotalsRaidKey[],
    { filters, limit = 10, namedRows = 100 }: { filters?: RaidFilters; limit?: number; namedRows?: number } = {},
): Promise<LeaderboardResponseEntry[]> {
    return fullClearEntries(await buildFullClearTotals(HOURS, RAIDS, namedRows, filters), raidKeys, limit);
}

/** Each entry as "rank name completions type". */
function lines(entries: LeaderboardResponseEntry[]): string[] {
    return entries.map((e) => `${e.rank} ${e.displayName} ${e.completions} ${e.membershipType}`);
}

describe('against the leaderboard query', () => {
    /**
     * 400 runs over every raid and both its Difficulties, 1 to 6 players each, with runs nobody may be
     * counted for among them. A player's membership type changes from run to run, so an entry named
     * from the wrong run shows. The numbers come from a fixed sequence: every run of this is the same.
     */
    function seedManyRuns(): void {
        let state = 7;
        const pick = (n: number): number => {
            state = (state * 1103515245 + 12345) % 2147483648;
            return Math.floor((state / 2147483648) * n);
        };
        const hashes = Object.values(getAllRaidDefinitions()).map((raid) => Object.keys(raid.hashes).map(Number));

        for (let run = 0; run < 400; run++) {
            const raidHashes = hashes[pick(hashes.length)];
            const size = 1 + pick(6);
            const members = [...new Set(Array.from({ length: size }, () => `${100 + pick(40)}`))]
                .map((membershipId) => ({ membershipId, membershipType: 1 + pick(3) }));
            const unfinished = pick(8) === 0 ? members.splice(0, 1) : [];
            seedRunEndingAt(hoursAgo(0) - 60 * (1 + pick(1_400)) - run % 60, {
                instanceId: `${5_000 + run}`,
                activityHash: pick(40) === 0 ? NON_RAID_HASH : raidHashes[pick(raidHashes.length)],
                completedBy: members,
                incompleteBy: unfinished,
                uniquePlayerCount: members.length + unfinished.length,
                startedFromBeginning: pick(10) !== 0,
            });
        }
        // Outside the window.
        seedRun({ instanceId: '9000', period: hoursAgo(HOURS + 2), completedBy: ['100', '101', '102'] });
        for (let id = 100; id < 120; id++) seedPlayer(String(id), `Known${id}`, id);
    }

    describe.each<[string, RaidFilters | undefined]>([
        ['no filter', undefined],
        ['Normal', { difficulty: 'normal' }],
        ['Master', { difficulty: 'master' }],
        ['Epic', { difficulty: 'epic' }],
        ['trios', { exactPlayers: 3 }],
        ['any lowman', { maxPlayers: 3 }],
        ['Master duos', { difficulty: 'master', exactPlayers: 2 }],
        ['Normal lowman', { difficulty: 'normal', maxPlayers: 3 }],
    ])('with %s', (_label, filters) => {
        // With 1 row named per board, most names are looked up when a board is asked for.
        it.each([100, 1])('gives the same boards for 1, 2, 12 and 13 raids, with %i rows of each named by the build', async (namedRows) => {
            seedManyRuns();
            const totals = await buildFullClearTotals(HOURS, RAIDS, namedRows, filters);
            const selections: [TotalsRaidKey[], string[]][] = [
                [['the_desert_perpetual'], ['the_desert_perpetual']],
                [['vault_of_glass'], ['vault_of_glass']],
                [['vault_of_glass', 'salvations_edge'], ['vault_of_glass', 'salvations_edge']],
                [RAIDS.slice(1), RAIDS.slice(1)],
                [RAIDS, RAIDS],
                [ALL, []],
            ];

            for (const [raidKeys, queried] of selections) {
                for (const limit of [1, 3, 100]) {
                    expect(fullClearEntries(totals, raidKeys, limit)).toEqual(runLeaderboardRows(HOURS, queried, limit, filters));
                }
            }
            // The control: there was something to compare, and enough of it to share a rank.
            const all = fullClearEntries(totals, ALL, 100);
            expect(all.length).toBeGreaterThan(3);
            expect(new Set(all.map((e) => e.rank)).size).toBeLessThan(all.length);
        });
    });

    it('a tie that crosses the limit keeps the earlier achievers', async () => {
        seedRunEndingAt(hoursAgo(3), { instanceId: '1', activityHash: VOG_NORMAL, completedBy: ['late'] });
        seedRunEndingAt(hoursAgo(5), { instanceId: '2', completedBy: ['zed', 'abe'] });
        seedRunEndingAt(hoursAgo(9), { instanceId: '3', completedBy: ['first'] });
        seedRunEndingAt(hoursAgo(8), { instanceId: '4', activityHash: VOG_NORMAL, completedBy: ['first'] });

        expect(lines(await added(ALL, { limit: 3 }))).toEqual(['1 Guardian-first 2 3', '2 Guardian-abe 1 3', '2 Guardian-zed 1 3']);
        expect(await added(ALL, { limit: 3 })).toEqual(runLeaderboardRows(HOURS, [], 3));
    });

    it('a run with no raid key counts for the all-raids board only', async () => {
        seedRun({ instanceId: '1', activityHash: NON_RAID_HASH, completedBy: ['p1'] });
        seedRun({ instanceId: '2', completedBy: ['p1'] });

        expect(lines(await added(ALL))).toEqual(['1 Guardian-p1 2 3']);
        expect(lines(await added(RAIDS))).toEqual(['1 Guardian-p1 1 3']);
    });
});

/** Looked up while building (the site's standard boards), and when a board is asked for (the rest). */
describe.each([['by the build', 100], ['when the board is asked for', 0]])('names, looked up %s', (_label, namedRows) => {
    const ON_XBOX = 1;
    const ON_STEAM = 3;
    /** Read once, so two runs seeded the same number of hours ago end in the same second. */
    const NOW = hoursAgo(0);

    /** One run of `raid` with p1 in it, under the name p1 had then. */
    function clearAs(name: string | null, options: { id: string; hours: number; type: number; hash?: number; size?: number; finished?: boolean }): void {
        const { id, hours, type, hash = RAID_HASH, size = 6, finished = true } = options;
        const p1 = [{ membershipId: 'p1', membershipType: type }];
        seedRunEndingAt(NOW - hours * 3600, {
            instanceId: id,
            activityHash: hash,
            uniquePlayerCount: size,
            completedBy: finished ? p1 : ['other'],
            incompleteBy: finished ? [] : p1,
        });
        testDb().prepare('UPDATE pgcr_players SET display_name = ? WHERE instance_id = ? AND membership_id = ?').run(name, id, 'p1');
    }

    /** p1's line on the board, having checked the board against the query. */
    async function p1(raidKeys: string[], filters?: RaidFilters): Promise<string | undefined> {
        const entries = await added(raidKeys, { filters, namedRows });
        expect(entries).toEqual(runLeaderboardRows(HOURS, raidKeys, 10, filters));
        return lines(entries.filter((e) => e.membershipId === 'p1'))[0];
    }

    it('are the name and membership type on the player\'s latest run when the Tracker has no row for them', async () => {
        clearAs('Newer', { id: '1', hours: 2, type: ON_STEAM });
        clearAs('Older', { id: '2', hours: 5, type: ON_XBOX, hash: VOG_NORMAL });

        expect(await p1(['salvations_edge', 'vault_of_glass'])).toBe('1 Newer 2 3');
    });

    it('are the Tracker\'s Name#Code when it has one, with the run\'s membership type', async () => {
        seedPlayer('p1', 'Guardian', 42);
        clearAs('OnTheRun', { id: '1', hours: 2, type: ON_XBOX });

        expect(await p1(['salvations_edge'])).toBe('1 Guardian#0042 1 1');
    });

    it('are the run\'s when the Tracker knows the player without a Bungie name', async () => {
        seedPlayer('p1');
        clearAs('OnTheRun', { id: '1', hours: 2, type: ON_XBOX });

        expect(await p1(['salvations_edge'])).toBe('1 OnTheRun 1 1');
    });

    it('are the membership id when neither has a name', async () => {
        seedPlayer('p1');
        clearAs(null, { id: '1', hours: 2, type: ON_XBOX });

        expect(await p1(['salvations_edge'])).toBe('1 p1 1 1');
    });

    it('come from the latest run of the raids asked for, not of any raid', async () => {
        clearAs('Newer', { id: '1', hours: 2, type: ON_STEAM });
        clearAs('Older', { id: '2', hours: 5, type: ON_XBOX, hash: VOG_NORMAL });

        expect(await p1(['vault_of_glass'])).toBe('1 Older 1 1');
    });

    it('come from the latest run the filters count, not another that ended with it', async () => {
        clearAs('Six', { id: '1', hours: 2, type: ON_STEAM });
        clearAs('Trio', { id: '2', hours: 2, type: ON_XBOX, size: 3 });
        clearAs('Older', { id: '3', hours: 5, type: 2, size: 3 });

        expect(await p1(['salvations_edge'], { exactPlayers: 3 })).toBe('1 Trio 2 1');
    });

    it('come from a run the player finished, not one they left in the same second', async () => {
        clearAs('Left', { id: '1', hours: 2, type: ON_STEAM, finished: false });
        clearAs('Finished', { id: '2', hours: 2, type: ON_XBOX });

        expect(await p1(['salvations_edge'])).toBe('1 Finished 1 1');
    });

    it('come from the run stored first when two ended in the same second', async () => {
        clearAs('First', { id: '9', hours: 2, type: ON_XBOX });
        clearAs('Second', { id: '1', hours: 2, type: ON_STEAM });

        expect(await p1(['salvations_edge'])).toBe('1 First 2 1');
    });

    it('come from a run with no raid key on the all-raids board', async () => {
        clearAs('Unlisted', { id: '1', hours: 2, type: ON_XBOX, hash: NON_RAID_HASH });
        clearAs('Listed', { id: '2', hours: 5, type: ON_STEAM });

        expect(lines(await added(ALL, { namedRows }))).toEqual(['1 Unlisted 2 1']);
    });
});

describe('a latest run deleted before its name was looked up', () => {
    /** Builds totals with no names, then deletes every run, as the cleanup of old runs would. */
    async function boardAfterCleanup(): Promise<LeaderboardResponseEntry[]> {
        seedRun({ instanceId: '1', completedBy: ['p1', 'p2', 'p3'] });
        seedRun({ instanceId: '2', completedBy: ['p1', 'p2'], activityHash: VOG_MASTER });
        seedRun({ instanceId: '3', completedBy: ['p1'] });
        const totals = await buildFullClearTotals(HOURS, RAIDS, 0);
        testDb().exec('DELETE FROM pgcr_players; DELETE FROM pgcrs;');
        return fullClearEntries(totals, ['salvations_edge', 'vault_of_glass'], 10);
    }

    it('leaves the Tracker\'s own name and membership type for the player', async () => {
        for (const id of ['p2', 'p3']) seedPlayer(id);
        seedPlayer('p1', 'Guardian', 42);

        expect(lines(await boardAfterCleanup())).toEqual(['1 Guardian#0042 3 3', '2 Guardian-p2 2 3', '3 Guardian-p3 1 3']);
    });

    it('leaves out a player the Tracker has no row for, and the others keep their ranks', async () => {
        for (const id of ['p1', 'p3']) seedPlayer(id);

        expect(lines(await boardAfterCleanup())).toEqual(['1 Guardian-p1 3 3', '3 Guardian-p3 1 3']);
    });
});

/**
 * A build's queries pause for other requests, but builds of different windows or filters are separate
 * cache entries, and side by side they would each run a query before anything else got a turn.
 */
describe('builds asked for together', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** How many statements ran in each event-loop turn until everything `start` started has finished. */
    async function statementsPerTurn(start: () => Promise<unknown>[]): Promise<number[]> {
        const prepare = vi.spyOn(testDb(), 'prepare');
        let finished = false;
        const perTurn: number[] = [];
        const counting = (async () => {
            while (!finished) {
                const before = prepare.mock.calls.length;
                await turn();
                perTurn.push(prepare.mock.calls.length - before);
            }
        })();
        await Promise.all(start());
        finished = true;
        await counting;
        return perTurn;
    }

    it('never run two queries in one turn, and each build is right', async () => {
        seedRunEndingAt(hoursAgo(2), { instanceId: '1', completedBy: ['recent'] });
        seedRunEndingAt(hoursAgo(30), { instanceId: '2', completedBy: ['older'] });
        const builds: Promise<NamedFullClearTotals>[] = [];

        const perTurn = await statementsPerTurn(() => {
            for (const hours of [HOURS, 48]) builds.push(buildFullClearTotals(hours, RAIDS, 100));
            return builds;
        });

        expect(Math.max(...perTurn)).toBe(1);
        const [day, twoDays] = await Promise.all(builds);
        expect(lines(fullClearEntries(day, ALL, 10))).toEqual(['1 Guardian-recent 1 3']);
        expect(lines(fullClearEntries(twoDays, ALL, 10))).toEqual(['1 Guardian-older 1 3', '1 Guardian-recent 1 3']);
    });

    // Next loads its own copy of a module for each server entrypoint: the route's, the warmer's.
    it('take turns even when they come from two copies of the module', async () => {
        vi.resetModules();
        const copy = await import('@/lib/cache/full-clear-totals');
        expect(copy.buildFullClearTotals).not.toBe(buildFullClearTotals);

        const perTurn = await statementsPerTurn(() => [
            buildFullClearTotals(HOURS, RAIDS, 100),
            copy.buildFullClearTotals(48, RAIDS, 100),
        ]);

        expect(Math.max(...perTurn)).toBe(1);
    });

    it('go on to the next one when one fails', async () => {
        seedRun({ instanceId: '1', completedBy: ['p1'] });
        let next: Promise<NamedFullClearTotals> | undefined;

        await withDbQuiesced(async () => {
            const failing = buildFullClearTotals(HOURS, RAIDS, 100);
            next = buildFullClearTotals(48, RAIDS, 100);
            await expect(failing).rejects.toThrow('Database maintenance is in progress');
        });

        expect(lines(fullClearEntries(await next!, ALL, 10))).toEqual(['1 Guardian-p1 1 3']);
    });

    it('take their window from when they start, not from when they were asked for', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        seedRunEndingAt(hoursAgo(HOURS) + 600, { instanceId: '1', completedBy: ['leaving'] });
        seedRunEndingAt(hoursAgo(2), { instanceId: '2', completedBy: ['staying'] });

        const first = buildFullClearTotals(48, RAIDS, 100);
        const waiting = buildFullClearTotals(HOURS, RAIDS, 100);
        vi.advanceTimersByTime(3_600_000);
        await first;

        expect(lines(fullClearEntries(await waiting, ALL, 10))).toEqual(['1 Guardian-staying 1 3']);
    });
});
