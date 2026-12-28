import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/leaderboard/route';
import { __resetSwrCacheForTests } from '@/lib/cache/swr-cache';
import { resetTestDb, testDb } from '../helpers/db';
import { seedRun } from '../helpers/seed';
import { DP_EPIC, DP_NORMAL, NON_RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../helpers/pgcr-builder';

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
 * The `hours`, `limit`, player filter and `raids` values the route accepts are covered after that.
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
