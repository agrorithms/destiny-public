import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/leaderboard/route';
import { __resetSwrCacheForTests } from '@/lib/cache/swr-cache';
import { generateMaintenanceSnapshots } from '@/lib/maintenance/snapshots';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { backgroundWorkDone, turn } from '../helpers/event-loop';
import { seedPlayer, seedRun } from '../helpers/seed';
import { DP_EPIC, DP_NORMAL, NON_RAID_HASH, RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../helpers/pgcr-builder';

/**
 * `GET /api/leaderboard?difficulty=` (#41), driven through the route handler against the test
 * database. Difficulty comes from the activity hash; `difficulty_tier` records Feats and is read
 * by no filter, so the seeds cross the two.
 *
 * The route is tested here, not only the runners under it, for two things the runners can't
 * show: which `difficulty` values the route accepts, and that a raid with no version at the
 * requested Difficulty has no board at all, while one that has a version but no clears keeps an
 * empty board (decision 6). The SWR cache is per process, so it is emptied before every test.
 *
 * The `hours`, `limit`, player filter and `raids` values the route accepts are covered after that,
 * and then how a Fastest Clears answer for several raids, and any Full Clears answer, is put together
 * from the cache.
 */

/** Every raid with a Master version, written out from the manifest labels. */
const RAIDS_WITH_MASTER = [
    'crotas_end',
    'kings_fall',
    'root_of_nightmares',
    'salvations_edge',
    'vault_of_glass',
    'vow_of_the_disciple',
];

type Board = 'fullClears' | 'fastest';

interface Entry {
    membershipId: string;
}

interface Body {
    raidKeys: string[];
    entries?: Entry[];
    leaderboards?: Record<string, { raidKey: string; entries: Entry[] }>;
}

beforeEach(() => {
    resetTestDb();
    __resetSwrCacheForTests();
});

function request(query: Record<string, string>): Promise<Response> {
    return GET(new NextRequest(`http://localhost:3100/api/leaderboard?${new URLSearchParams(query)}`));
}

async function respond(query: Record<string, string>): Promise<Response> {
    const response = await request(query);
    expect(response.status).toBe(200);
    return response;
}

async function get(query: Record<string, string>): Promise<Body> {
    return (await respond(query)).json();
}

/** The per-raid request for a board: Full Clears' Per Raid view, or Fastest Clears. */
function perRaid(board: Board, query: Record<string, string> = {}): Record<string, string> {
    return board === 'fastest' ? { board: 'fastest', ...query } : { mode: 'individual', ...query };
}

/** Everyone on any of the body's boards, sorted, whichever shape it has. */
function playersOn(body: Body): string[] {
    const entries = body.entries ?? Object.values(body.leaderboards ?? {}).flatMap((lb) => lb.entries);
    return [...new Set(entries.map((e) => e.membershipId))].sort();
}

const xCache = (response: Response) => response.headers.get('X-Cache');

function seedOneRunPerDifficulty(): void {
    seedRun({ instanceId: '1', completedBy: ['master'], activityHash: VOG_MASTER, difficultyTier: 0 });
    seedRun({ instanceId: '2', completedBy: ['feats'], activityHash: DP_NORMAL, difficultyTier: 2 });
    seedRun({ instanceId: '3', completedBy: ['epic'], activityHash: DP_EPIC });
}

describe('GET /api/leaderboard?difficulty=', () => {
    describe.each<[Board, Record<string, string>]>([
        ['fullClears', { mode: 'aggregate' }],
        ['fastest', { board: 'fastest' }],
    ])('on the %s board', (_board, boardQuery) => {
        it.each([
            ['master', ['master']],
            ['normal', ['feats']],
            ['epic', ['epic']],
        ])('difficulty=%s counts only runs whose activity hash has that Difficulty', async (difficulty, players) => {
            seedOneRunPerDifficulty();

            expect(playersOn(await get({ ...boardQuery, difficulty }))).toEqual(players);
        });

        it('an unknown difficulty is ignored, so every run counts', async () => {
            seedOneRunPerDifficulty();

            expect(playersOn(await get({ ...boardQuery, difficulty: 'hard' }))).toEqual(['epic', 'feats', 'master']);
        });
    });

    it('difficulty=normal on Total Clears counts a run on a hash in no raid definition', async () => {
        seedRun({ instanceId: '1', completedBy: ['unknown'], activityHash: NON_RAID_HASH });
        seedRun({ instanceId: '2', completedBy: ['master'], activityHash: VOG_MASTER });

        expect(playersOn(await get({ mode: 'aggregate', difficulty: 'normal' }))).toEqual(['unknown']);
    });

    it('with no filter, a raid\'s Normal and Master runs share its one board', async () => {
        seedRun({ instanceId: '1', completedBy: ['normal'], activityHash: VOG_NORMAL });
        seedRun({ instanceId: '2', completedBy: ['master'], activityHash: VOG_MASTER });

        const body = await get(perRaid('fullClears'));

        expect(body.leaderboards!.vault_of_glass.entries.map((e) => e.membershipId).sort()).toEqual(['master', 'normal']);
    });
});

describe.each<Board>(['fullClears', 'fastest'])('which boards the %s response holds', (board) => {
    it('Master leaves out every raid with no Master version, and keeps an empty board for one with no clears', async () => {
        seedRun({ instanceId: '1', completedBy: ['master'], activityHash: VOG_MASTER });

        const body = await get(perRaid(board, { difficulty: 'master' }));

        expect(Object.keys(body.leaderboards!).sort()).toEqual(RAIDS_WITH_MASTER);
        expect(body.raidKeys.sort()).toEqual(RAIDS_WITH_MASTER);
        expect(body.leaderboards!.vault_of_glass.entries.map((e) => e.membershipId)).toEqual(['master']);
        expect(body.leaderboards!.root_of_nightmares.entries).toEqual([]);
    });

    it('Epic leaves The Desert Perpetual as the only board', async () => {
        const body = await get(perRaid(board, { difficulty: 'epic' }));

        expect(Object.keys(body.leaderboards!)).toEqual(['the_desert_perpetual']);
        expect(body.raidKeys).toEqual(['the_desert_perpetual']);
    });

    it('a selected raid with no version at the Difficulty has no board, and nothing is cached for it', async () => {
        const response = await respond(perRaid(board, { difficulty: 'master', raids: 'deep_stone_crypt' }));
        const body: Body = await response.json();

        expect(body.leaderboards).toEqual({});
        expect(body.raidKeys).toEqual([]);
        expect(response.headers.get('X-Cache')).toBe('BYPASS');
    });

    it('a selection keeps only its raids with a version at the Difficulty', async () => {
        const body = await get(perRaid(board, { difficulty: 'master', raids: 'deep_stone_crypt,vault_of_glass,last_wish' }));

        expect(Object.keys(body.leaderboards!)).toEqual(['vault_of_glass']);
        expect(body.raidKeys).toEqual(['vault_of_glass']);
    });

    it('with no Difficulty, every raid keeps its board', async () => {
        const unfiltered = await get(perRaid(board));
        const normal = await get(perRaid(board, { difficulty: 'normal' }));

        // Every raid has a Normal version, so Normal hides nothing either.
        expect(Object.keys(unfiltered.leaderboards!)).toHaveLength(13);
        expect(Object.keys(normal.leaderboards!).sort()).toEqual(Object.keys(unfiltered.leaderboards!).sort());
    });
});

describe('Total Clears under a Difficulty', () => {
    it('a selection of raids with no version at the Difficulty is an empty board', async () => {
        seedRun({ instanceId: '1', completedBy: ['normal'], activityHash: VOG_NORMAL });

        const body = await get({ mode: 'aggregate', difficulty: 'epic', raids: 'vault_of_glass' });

        expect(body.entries).toEqual([]);
        expect(body.raidKeys).toEqual([]);
    });

    it('echoes only the raids with a version at the Difficulty', async () => {
        const body = await get({ mode: 'aggregate', difficulty: 'epic' });

        expect(body.raidKeys).toEqual(['the_desert_perpetual']);
    });
});

/**
 * The route answers for the time slider's windows and no others. The eight are written out here
 * rather than imported, so changing the site's list has to be a deliberate change to this test.
 */
describe.each<Board>(['fullClears', 'fastest'])('GET /api/leaderboard?hours= on the %s board', (board) => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([1, 2, 6, 12, 24, 48, 168, 720])('answers for the offered window of %i hours', async (hours) => {
        expect(await get(perRaid(board, { hours: String(hours) }))).toMatchObject({ hours });
    });

    it.each(['0', '3', '4', '167', '721', 'abc', '24abc', '24.5'])(
        'refuses hours=%s, naming the windows it accepts, and computes nothing',
        async (hours) => {
            const prepare = vi.spyOn(testDb(), 'prepare');

            const response = await request(perRaid(board, { hours }));

            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error: 'hours must be one of 1, 2, 6, 12, 24, 48, 168, 720' });
            // The cache only ever stores what a query returned, so no query means nothing cached.
            expect(prepare).not.toHaveBeenCalled();

            // The control: an offered window does reach the database through the same spy.
            await respond(perRaid(board, { hours: '24' }));
            expect(prepare).toHaveBeenCalled();
        },
    );

    it.each<[string, Record<string, string>]>([
        ['no hours', {}],
        ['an empty hours', { hours: '' }],
    ])('with %s, answers for the site\'s default of 24', async (_label, query) => {
        expect(await get(perRaid(board, query))).toMatchObject({ hours: 24 });
    });
});

describe('GET /api/leaderboard?limit=', () => {
    it.each(['xyz', '1.5', '50abc', '0', '101', '500'])('refuses limit=%s', async (limit) => {
        const response = await request({ limit });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'limit must be between 1 and 100' });
    });

    it.each(['1', '100'])('accepts limit=%s', async (limit) => {
        expect((await request({ limit })).status).toBe(200);
    });
});

describe.each<[string, Record<string, string>]>([
    ['Total Clears for all raids', { mode: 'aggregate' }],
    ['Total Clears for one raid', { mode: 'aggregate', raids: 'salvations_edge' }],
    ['Per Raid for all raids', { mode: 'individual' }],
    ['Per Raid for one raid', { mode: 'individual', raids: 'salvations_edge' }],
])('%s', (_label, query) => {
    it('holds at most `limit` players, and a bigger limit still finds the rest', async () => {
        seedRun({ instanceId: '1', completedBy: ['ann', 'bob', 'cat'] });

        expect(playersOn(await get({ ...query, limit: '2' }))).toEqual(['ann', 'bob']);
        expect(playersOn(await get({ ...query, limit: '3' }))).toEqual(['ann', 'bob', 'cat']);
    });
});

/** The route answers for the page's Players choices and no others. The values are written out here, not imported. */
describe.each<Board>(['fullClears', 'fastest'])('the player filters on the %s board', (board) => {
    const EXACT_ERROR = 'exactPlayers must be one of 1, 2, 3';
    const MAX_ERROR = 'maxPlayers must be 3';

    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** One run per fireteam size, 1 to 4, each cleared by a player named after it. */
    function seedOneRunPerSize(): void {
        ['solo', 'duo', 'trio', 'four'].forEach((player, index) => {
            seedRun({ instanceId: String(index + 1), completedBy: [player], uniquePlayerCount: index + 1 });
        });
    }

    it.each<[Record<string, string>, string]>([
        ...['0', '4', '6', 'abc', '2abc', '2.5', '   '].map((exactPlayers): [Record<string, string>, string] => [{ exactPlayers }, EXACT_ERROR]),
        ...['1', '2', '4', 'abc', '   '].map((maxPlayers): [Record<string, string>, string] => [{ maxPlayers }, MAX_ERROR]),
        // A valid value beside it doesn't excuse an invalid one.
        [{ exactPlayers: '2', maxPlayers: '4' }, MAX_ERROR],
        [{ exactPlayers: '4', maxPlayers: '3' }, EXACT_ERROR],
    ])('refuses %j, naming the values it accepts, and computes nothing', async (query, error) => {
        const prepare = vi.spyOn(testDb(), 'prepare');

        const response = await request(perRaid(board, query));

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error });
        // The cache only ever stores what a query returned, so no query means nothing cached.
        expect(prepare).not.toHaveBeenCalled();

        // The control: the same board with no player filter does reach the database.
        await respond(perRaid(board));
        expect(prepare).toHaveBeenCalled();
    });

    it.each<[Record<string, string>, string[]]>([
        [{ exactPlayers: '1' }, ['solo']],
        [{ exactPlayers: '2' }, ['duo']],
        [{ exactPlayers: '3' }, ['trio']],
        [{ maxPlayers: '3' }, ['duo', 'solo', 'trio']],
        // Both valid: the exact size wins.
        [{ exactPlayers: '2', maxPlayers: '3' }, ['duo']],
        // An empty value is a missing one.
        [{ exactPlayers: '' }, ['duo', 'four', 'solo', 'trio']],
        [{ maxPlayers: '' }, ['duo', 'four', 'solo', 'trio']],
        [{ exactPlayers: '', maxPlayers: '3' }, ['duo', 'solo', 'trio']],
    ])('%j counts the runs of that fireteam size', async (query, players) => {
        seedOneRunPerSize();

        expect(playersOn(await get(perRaid(board, query)))).toEqual(players);
    });
});

describe.each<Board>(['fullClears', 'fastest'])('a raid named more than once on the %s board', (board) => {
    const raids = (count: number) => ({ raids: Array(count).fill('vault_of_glass').join(',') });

    // 13 is how many raids there are, so counting repeats would read it as all of them.
    it.each([2, 13])('named %i times, answers as if named once', async (count) => {
        seedRun({ instanceId: '1', completedBy: ['glass'], activityHash: VOG_NORMAL });
        seedRun({ instanceId: '2', completedBy: ['edge'] });
        const once = await get(perRaid(board, raids(1)));
        expect(playersOn(once)).toEqual(['glass']);

        const repeated = await respond(perRaid(board, raids(count)));

        expect(await repeated.json()).toEqual(once);
        expect(repeated.headers.get('X-Cache')).toBe('HIT');
    });
});

/**
 * Fastest Clears for several raids is put together from one cached board per raid. The clock is faked
 * so entries can age: a 24-hour board is fresh for 3 minutes and may be served for 15.
 */
describe('Fastest Clears for several raids', () => {
    const FRESH_MS = 180_000;
    /** Past fresh, still served. */
    const STALE_MS = FRESH_MS + 20_000;
    const SERVED_FOR_MS = 900_000;

    const HASHES = {
        vault_of_glass: VOG_NORMAL,
        salvations_edge: RAID_HASH,
        the_desert_perpetual: DP_NORMAL,
    };
    type Raid = keyof typeof HASHES;
    const [A, B, C]: Raid[] = ['vault_of_glass', 'salvations_edge', 'the_desert_perpetual'];

    interface FastestBody {
        raidKeys: string[];
        leaderboards: Record<string, { raidName: string; entries: { membershipId: string; clearTimeSeconds: number; rank: number }[] }>;
    }

    let runs = 0;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function clear(raid: Raid, seconds: number, ...players: string[]): void {
        runs += 1;
        seedRun({ instanceId: `${9_000 + runs}`, activityHash: HASHES[raid], activityDurationSeconds: seconds, completedBy: players });
    }

    const fastest = (query: Record<string, string> = {}) => respond({ board: 'fastest', ...query });
    const several = (...raids: string[]) => fastest({ raids: raids.join(',') });

    /** Each board's rows as "rank player seconds". */
    async function rows(response: Response): Promise<Record<string, string[]>> {
        const body: FastestBody = await response.json();
        return Object.fromEntries(Object.entries(body.leaderboards).map(([raid, { entries }]) => [
            raid,
            entries.map((e) => `${e.rank} ${e.membershipId} ${e.clearTimeSeconds}`),
        ]));
    }

    /** Caches a board for each raid and lets it go stale. */
    async function cacheThenAge(...raids: Raid[]): Promise<void> {
        for (const raid of raids) await several(raid);
        vi.advanceTimersByTime(STALE_MS);
    }

    /** Makes a stale raid's refresh fail, by closing the database under it. */
    async function failRefresh(raid: Raid): Promise<void> {
        await withDbQuiesced(async () => {
            expect(xCache(await several(raid))).toBe('STALE');
            await backgroundWorkDone();
        });
    }

    describe('the boards', () => {
        beforeEach(() => {
            clear(A, 1_500, 'ann', 'bob');
            clear(A, 1_600, 'cat');
            clear(A, 1_900, 'ann');
            clear(B, 2_000, 'dan');
        });

        it('are each raid\'s own, in the order asked for, with tied players sharing a rank', async () => {
            const response = await several(B, C, A);
            const body: FastestBody = await response.clone().json();

            expect(body).toMatchObject({ board: 'fastest', mode: 'individual', hours: 24 });
            expect(body.raidKeys).toEqual([B, C, A]);
            expect(Object.keys(body.leaderboards)).toEqual([B, C, A]);
            expect(body.leaderboards[B].raidName).toBe("Salvation's Edge");
            expect(await rows(response)).toEqual({
                [B]: ['1 dan 2000'],
                [C]: [],
                [A]: ['1 ann 1500', '1 bob 1500', '3 cat 1600'],
            });
        });

        it('hold at most `limit` rows each, and a bigger limit still finds the rest', async () => {
            expect(await rows(await fastest({ raids: `${A},${B}`, limit: '2' }))).toEqual({
                [A]: ['1 ann 1500', '1 bob 1500'],
                [B]: ['1 dan 2000'],
            });
            expect((await rows(await fastest({ raids: `${A},${B}`, limit: '3' })))[A]).toHaveLength(3);
        });

        it('are in the site\'s raid order when every raid is asked for, whatever order they are named in', async () => {
            const everyRaid: FastestBody = await (await fastest()).json();
            expect(Object.keys(everyRaid.leaderboards)).toEqual([
                'pantheon_insurrection_prime_revolutionary',
                'pantheon_calus_resplendent',
                'the_desert_perpetual',
                'salvations_edge',
                'crotas_end',
                'root_of_nightmares',
                'kings_fall',
                'vow_of_the_disciple',
                'vault_of_glass',
                'deep_stone_crypt',
                'garden_of_salvation',
                'last_wish',
                'pantheon_morgeth_surpassing',
            ]);

            const named: FastestBody = await (await several(...[...everyRaid.raidKeys].reverse())).json();
            expect(named).toEqual(everyRaid);
        });

        it('leave out only the raids with no version at the Difficulty', async () => {
            const response = await fastest({ raids: 'vault_of_glass,deep_stone_crypt,kings_fall', difficulty: 'master' });

            expect(await rows(response)).toEqual({ vault_of_glass: [], kings_fall: [] });
        });
    });

    it('uses a board one raid already has, and answers a repeat from the cache', async () => {
        clear(A, 1_800, 'slow');
        await several(A);
        clear(A, 1_200, 'quick');
        clear(B, 1_300, 'other');

        const first = await several(A, B);
        // A's board is the one cached before the quicker run was stored, so A wasn't queried again.
        expect(await rows(first)).toEqual({ [A]: ['1 slow 1800'], [B]: ['1 other 1300'] });

        clear(B, 1_100, 'later');
        const repeat = await several(A, B);
        expect(xCache(repeat)).toBe('HIT');
        expect(await rows(repeat)).toEqual({ [A]: ['1 slow 1800'], [B]: ['1 other 1300'] });
        expect(xCache(await several(B))).toBe('HIT');
    });

    describe('X-Cache', () => {
        it('is MISS when a raid had to be computed, even beside one whose refresh failed', async () => {
            await cacheThenAge(A);
            await failRefresh(A);

            expect(xCache(await several(A, B))).toBe('MISS');
        });

        it('is STALE-ERROR when a refresh failed, even beside one that is only stale', async () => {
            await cacheThenAge(A, B);
            await failRefresh(A);

            expect(xCache(await several(B, A))).toBe('STALE-ERROR');
        });

        it('is STALE when a raid is stale, even beside a fresh one, and HIT once it has refreshed', async () => {
            await cacheThenAge(A);
            await several(B);

            expect(xCache(await several(B, A))).toBe('STALE');
            await backgroundWorkDone();
            expect(xCache(await several(B, A))).toBe('HIT');
        });
    });

    it.each([
        ['just past fresh', STALE_MS],
        ['as old as may be served', SERVED_FOR_MS],
    ])('with every raid stale, %s, answers before refreshing any of them', async (_label, age) => {
        clear(A, 1_800, 'slow');
        await fastest();
        vi.advanceTimersByTime(age);
        clear(A, 1_200, 'quick');
        const prepare = vi.spyOn(testDb(), 'prepare');

        const response = await fastest();

        expect(prepare).not.toHaveBeenCalled();
        expect(xCache(response)).toBe('STALE');
        expect((await rows(response))[A]).toEqual(['1 slow 1800']);

        await backgroundWorkDone();
        const refreshed = await fastest();
        expect(xCache(refreshed)).toBe('HIT');
        expect((await rows(refreshed))[A]).toEqual(['1 quick 1200', '2 slow 1800']);
    });

    it('with some raids stale and others missing, queries only the missing ones before answering', async () => {
        clear(A, 1_800, 'slow');
        await cacheThenAge(A);
        clear(A, 1_200, 'quick');
        clear(B, 1_300, 'other');
        const prepare = vi.spyOn(testDb(), 'prepare');

        const response = await several(A, B, C);

        // One statement per missing raid: B and C.
        expect(prepare).toHaveBeenCalledTimes(2);
        expect(xCache(response)).toBe('MISS');
        const boards = await rows(response);
        expect(boards).toEqual({ [A]: ['1 slow 1800'], [B]: ['1 other 1300'], [C]: [] });
        expect(Object.keys(boards)).toEqual([A, B, C]);
    });

    it.each([
        ['nothing cached', async () => {}],
        ['every board too old to serve', async () => {
            await several(A, B, C);
            vi.advanceTimersByTime(SERVED_FOR_MS + 1);
        }],
    ])('with %s, lets other requests run between one raid\'s query and the next', async (_label, prepareCache) => {
        await prepareCache();
        const prepare = vi.spyOn(testDb(), 'prepare');
        const statementsAtEachTurn: number[] = [];

        const answer = several(A, B, C);
        for (let i = 0; i < 3; i++) {
            await turn();
            statementsAtEachTurn.push(prepare.mock.calls.length);
        }
        await answer;

        expect(statementsAtEachTurn).toEqual([1, 2, 3]);
    });

    it('with one raid and nothing cached, answers without waiting for a refresh another request queued', async () => {
        await cacheThenAge(A);
        expect(xCache(await several(A))).toBe('STALE');

        expect(xCache(await several(B))).toBe('MISS');

        // Still stale: A's refresh, queued first, hadn't run by the time B was answered.
        expect(xCache(await several(A))).toBe('STALE');
    });

    /** Makes the `nth` query from now take `ms`, by moving the clock on as it starts. */
    function slowQuery(nth: number, ms: number) {
        const db = testDb();
        const realPrepare = db.prepare.bind(db);
        const prepare = vi.spyOn(db, 'prepare');
        prepare.mockImplementation((sql: string) => {
            if (prepare.mock.calls.length === nth) vi.advanceTimersByTime(ms);
            return realPrepare(sql);
        });
        return prepare;
    }

    it('with boards that get too old to serve during another raid\'s query, lets other requests run before each of theirs', async () => {
        await several(A, C);
        vi.advanceTimersByTime(SERVED_FOR_MS);
        const prepare = slowQuery(1, 1);
        const statementsAtEachTurn: number[] = [];

        const answer = several(A, B, C);
        for (let i = 0; i < 3; i++) {
            await turn();
            statementsAtEachTurn.push(prepare.mock.calls.length);
        }

        expect(statementsAtEachTurn).toEqual([1, 2, 3]);
        expect(Object.keys(await rows(await answer))).toEqual([A, B, C]);
    });

    it('queries each raid once, even when the first board gets too old to serve before the last is read', async () => {
        const prepare = slowQuery(2, SERVED_FOR_MS + 1);

        await several(A, B, C);

        expect(prepare).toHaveBeenCalledTimes(3);
    });

    it.each<[string, string[]]>([
        ['one raid', [A]],
        ['several raids', [A, B]],
        ['all raids', []],
    ])('for %s, answers with no boards when the database is closed and nothing is cached', async (_label, raids) => {
        const response = await withDbQuiesced(() => several(...raids));

        expect(await response.json()).toEqual({
            board: 'fastest',
            mode: 'individual',
            hours: 24,
            raidKeys: raids,
            leaderboards: {},
            maintenance: true,
        });
    });
});

/**
 * Every Full Clears board of one window and filter set is added up from one cached set of totals. As
 * above, the clock is faked so it can age: 24-hour totals are fresh for 3 minutes, served for 15.
 */
describe('Full Clears boards share one set of totals', () => {
    const STALE_MS = 200_000;
    const TOO_OLD_MS = 900_001;
    /** One statement per raid, one for the runs with no raid key, one for the names. */
    const BUILD_STATEMENTS = 15;

    const TWELVE = [...RAIDS_WITH_MASTER, 'the_desert_perpetual', 'deep_stone_crypt', 'garden_of_salvation', 'last_wish',
        'pantheon_calus_resplendent', 'pantheon_morgeth_surpassing'].join(',');
    /** Every shape the page asks for: all raids, one, two, twelve, together and per raid. */
    const SHAPES: Record<string, string>[] = ['', 'vault_of_glass', 'salvations_edge,vault_of_glass', TWELVE].flatMap(
        (raids) => ['aggregate', 'individual'].map((mode) => ({ mode, raids })),
    );

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        seedRun({ instanceId: '1', completedBy: ['ann', 'bob'] });
        seedRun({ instanceId: '2', completedBy: ['bob'], activityHash: VOG_NORMAL });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** Each board as "rank player completions", keyed by raid, or by `all` for a Total Clears one. */
    async function boards(response: Response): Promise<Record<string, string[]>> {
        interface Row { rank: number; membershipId: string; completions: number }
        const body: { entries?: Row[]; leaderboards?: Record<string, { entries: Row[] }> } = await response.json();
        const list = (entries: Row[]) => entries.map((e) => `${e.rank} ${e.membershipId} ${e.completions}`);
        if (body.entries) return { all: list(body.entries) };
        return Object.fromEntries(Object.entries(body.leaderboards!).map(([raid, board]) => [raid, list(board.entries)]));
    }

    /** The boards of each of SHAPES, in its order. */
    const everyShape = () => Promise.all(SHAPES.map(async (shape) => boards(await respond(shape))));

    it.each(SHAPES)('after one request for %j, every other shape and limit is a HIT', async (first) => {
        expect(xCache(await respond(first))).toBe('MISS');
        seedRun({ instanceId: '3', completedBy: ['new'] });

        for (const shape of SHAPES) {
            for (const limit of ['1', '100']) {
                const response = await respond({ ...shape, limit });
                expect(xCache(response)).toBe('HIT');
                // The run stored since isn't on any board, so none of them was queried again.
                expect(playersOn(await response.json())).not.toContain('new');
            }
        }
    });

    it.each<Record<string, string>>([{ hours: '48' }, { difficulty: 'normal' }, { exactPlayers: '1' }, { maxPlayers: '3' }])(
        'another window or filter set has totals of its own: %j',
        async (query) => {
            await respond({});

            expect(xCache(await respond(query))).toBe('MISS');
            expect(xCache(await respond({ ...query, raids: 'vault_of_glass,salvations_edge' }))).toBe('HIT');
            expect(xCache(await respond({}))).toBe('HIT');
        },
    );

    it('a combination is added up from its raids, in the order asked for', async () => {
        const raids = 'vault_of_glass,salvations_edge';
        const together = await respond({ raids });
        const perRaidBoards = await respond({ mode: 'individual', raids });

        expect(await together.clone().json()).toMatchObject({
            mode: 'aggregate', hours: 24, fullClearsOnly: true, raidKeys: ['vault_of_glass', 'salvations_edge'],
        });
        expect(await boards(together)).toEqual({ all: ['1 bob 2', '2 ann 1'] });
        expect(await perRaidBoards.clone().json()).toMatchObject({
            mode: 'individual', hours: 24, fullClearsOnly: true, raidKeys: ['vault_of_glass', 'salvations_edge'],
            leaderboards: { salvations_edge: { raidKey: 'salvations_edge', raidName: "Salvation's Edge" } },
        });
        const byRaid = await boards(perRaidBoards);
        expect(byRaid).toEqual({ vault_of_glass: ['1 bob 1'], salvations_edge: ['1 ann 1', '1 bob 1'] });
        expect(Object.keys(byRaid)).toEqual(['vault_of_glass', 'salvations_edge']);
    });

    it('simultaneous requests for different combinations build the totals once', async () => {
        const prepare = vi.spyOn(testDb(), 'prepare');

        const responses = await Promise.all(SHAPES.map((shape) => respond(shape)));

        expect(prepare).toHaveBeenCalledTimes(BUILD_STATEMENTS);
        expect(await boards(responses[0])).toEqual({ all: ['1 bob 2', '2 ann 1'] });
        expect(await boards(responses[2])).toEqual({ all: ['1 bob 1'] });
    });

    it('lets other requests run between one raid\'s query and the next', async () => {
        const prepare = vi.spyOn(testDb(), 'prepare');
        const statementsAtEachTurn: number[] = [];

        const answer = respond({});
        for (let i = 0; i < 4; i++) {
            await turn();
            statementsAtEachTurn.push(prepare.mock.calls.length);
        }
        await answer;

        const [first] = statementsAtEachTurn;
        expect(statementsAtEachTurn).toEqual([first, first + 1, first + 2, first + 3]);
    });

    describe('while the database is closed', () => {
        it('every board already cached is served as it was', async () => {
            const before = await everyShape();

            await withDbQuiesced(async () => {
                for (const [i, shape] of SHAPES.entries()) {
                    const response = await respond(shape);
                    expect(xCache(response)).toBe('HIT');
                    expect(await boards(response)).toEqual(before[i]);
                }
            });
        });

        it('a refresh that fails leaves the previous boards, and they refresh once it is open again', async () => {
            const before = await everyShape();
            vi.advanceTimersByTime(STALE_MS);
            seedRun({ instanceId: '3', completedBy: ['new'] });

            await withDbQuiesced(async () => {
                expect(xCache(await respond({}))).toBe('STALE');
                await backgroundWorkDone();
                for (const [i, shape] of SHAPES.entries()) {
                    const response = await respond(shape);
                    expect(xCache(response)).toBe('STALE-ERROR');
                    expect(await boards(response)).toEqual(before[i]);
                }
            });

            // A failed refresh isn't tried again for 20 s (CACHE_NEGATIVE_MS), open or not.
            vi.advanceTimersByTime(20_000);
            expect(xCache(await respond({}))).toBe('STALE-ERROR');
            await backgroundWorkDone();
            const refreshed = await respond({});
            expect(xCache(refreshed)).toBe('HIT');
            expect(playersOn(await refreshed.json())).toContain('new');
        });

        it.each([
            ['nothing cached', async () => {}],
            ['only totals too old to serve', async () => {
                await respond({});
                vi.advanceTimersByTime(TOO_OLD_MS);
            }],
        ])('with %s, every shape answers with the snapshot', async (_label, prepareCache) => {
            generateMaintenanceSnapshots();
            await prepareCache();

            await withDbQuiesced(async () => {
                for (const shape of SHAPES) {
                    const response = await respond(shape);
                    expect(xCache(response)).toBeNull();
                    expect(await response.json()).toMatchObject({
                        maintenance: true,
                        requestedMode: shape.mode,
                        requestedHours: 24,
                        entries: [{ membershipId: 'bob', completions: 2, rank: 1 }, { membershipId: 'ann', completions: 1, rank: 2 }],
                    });
                }
            });
        });

        it('if it closes partway through adding up, every request waiting gets the snapshot, not boards too old to serve', async () => {
            generateMaintenanceSnapshots();
            await respond({});
            vi.advanceTimersByTime(TOO_OLD_MS);
            const prepare = vi.spyOn(testDb(), 'prepare');

            const waiting = [respond({}), respond({ raids: 'vault_of_glass,salvations_edge' })];
            await turn();
            // The control: some raids were read, and some are left.
            expect(prepare.mock.calls.length).toBeGreaterThan(0);
            expect(prepare.mock.calls.length).toBeLessThan(BUILD_STATEMENTS);

            const responses = await withDbQuiesced(() => Promise.all(waiting));
            for (const response of responses) {
                expect(xCache(response)).toBeNull();
                expect(await response.json()).toMatchObject({ maintenance: true, requestedHours: 24 });
            }
        });

        /**
         * Two hundred players with 5 clears each keep `traveler`, with 4, off the all-raids board, and 100
         * of them with 3 keep `traveler`, with 2, off each raid's own. Over those two raids `traveler` leads.
         */
        function seedLeaderOfTwoRaidsOnly(): void {
            const hundred = (name: string) => Array.from({ length: 100 }, (_, i) => `${name}${i}`);
            let id = 100;
            const clears = (count: number, activityHash: number, completedBy: string[]) => {
                for (let i = 0; i < count; i++) seedRun({ instanceId: `${id++}`, activityHash, completedBy });
            };
            clears(3, VOG_NORMAL, hundred('glass'));
            clears(3, RAID_HASH, hundred('edge'));
            clears(2, DP_NORMAL, [...hundred('glass'), ...hundred('edge')]);
            clears(2, VOG_NORMAL, ['traveler']);
            clears(2, RAID_HASH, ['traveler']);
            seedPlayer('traveler', 'Traveler', 42);
        }

        it('a combination with a player no cached board names gets the snapshot, and its own board once it is open', async () => {
            seedLeaderOfTwoRaidsOnly();
            generateMaintenanceSnapshots();
            const combination = { raids: 'vault_of_glass,salvations_edge' };
            await respond({});

            await withDbQuiesced(async () => {
                // The control: the totals are there, and the boards named with them are served.
                expect(xCache(await respond({}))).toBe('HIT');
                const response = await respond(combination);
                expect(xCache(response)).toBeNull();
                expect(await response.json()).toMatchObject({ maintenance: true, requestedMode: 'aggregate' });
            });

            const response = await respond(combination);
            expect(xCache(response)).toBe('HIT');
            expect((await response.json()).entries[0]).toMatchObject({
                membershipId: 'traveler', displayName: 'Traveler#0042', completions: 4, rank: 1,
            });
        });
    });
});
