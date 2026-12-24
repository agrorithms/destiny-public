import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type Database from 'better-sqlite3';
import { searchPlayersByName } from '@/lib/db/queries';
import { resetTestDb, testDb } from '../helpers/db';
import { seedPlayer } from '../helpers/seed';

/**
 * The local search must never read the whole of `players`: that took about a second of the web
 * process on 1.5M players (#309). A slow plan returns the same rows, so the plan is the spec.
 *
 * It also must not read the row of every player who matches: one letter with a digit of a code
 * (`s#9`) matches thousands, and took 300 ms that way. So the rows are chosen from an index that
 * covers the choice, and only the chosen ones are read.
 *
 * Like leaderboard-join-order.test.ts, this EXPLAINs the statements the search really prepares.
 */
let prepareSpy: MockInstance<Database.Database['prepare']>;

beforeEach(() => {
    resetTestDb();
    seedPlayer('1', 'Skylark', 1234);
    // Record-only: the real SQL still runs (tests/README.md).
    prepareSpy = vi.spyOn(testDb(), 'prepare');
});

afterEach(() => { prepareSpy.mockRestore(); });

/** The plan of each statement `query` runs, without the lines that name no table. */
function plansOf(query: string, limit?: number): string[][] {
    prepareSpy.mockClear();
    searchPlayersByName(query, limit);
    const statements = prepareSpy.mock.calls.map(([sql]) => sql);
    return statements.map((sql) => {
        const statement = testDb().prepare(`EXPLAIN QUERY PLAN ${sql}`);
        // EXPLAIN needs a value for every parameter, and does not read them.
        const values = Array<number>((sql.match(/\?/g) ?? []).length).fill(1);
        return (statement.all(...values) as { detail: string }[])
            .map(({ detail }) => detail)
            .filter((detail) => /^(SCAN|SEARCH)/.test(detail));
    });
}

/**
 * What `ANALYZE` recorded, which the planner chooses by. Prod's is old: it has no line for the two
 * indexes. The fresh one is from a copy of the Tracker with 1.5M players.
 */
const STATISTICS: Record<string, [index: string, stat: string][]> = {
    'no statistics': [],
    'statistics older than the indexes': [
        ['idx_players_session_poll', '1178910 2 2'],
        ['idx_players_last_seen_attempt', '1178910 2 1'],
        ['idx_players_last_seen', '1178910 2 1'],
        ['idx_players_last_crawled', '1178910 2'],
        ['sqlite_autoindex_players_1', '1178910 1'],
    ],
    'fresh statistics': [
        ['idx_players_search_platform_name', '616017 1 1'],
        ['idx_players_search_name', '1510130 2 1 1'],
        ['idx_players_session_poll', '1510130 2 2'],
        ['idx_players_last_seen_attempt', '1510130 2 1'],
        ['idx_players_last_seen', '1510130 2 1'],
        ['idx_players_last_crawled', '1510130 2'],
        ['sqlite_autoindex_players_1', '1510130 1'],
    ],
};

function useStatistics(lines: [index: string, stat: string][]): void {
    const db = testDb();
    // Creates sqlite_stat1 if it isn't there.
    db.exec('ANALYZE players; DELETE FROM sqlite_stat1;');
    for (const [index, stat] of lines) db.prepare('INSERT INTO sqlite_stat1 VALUES (?, ?, ?)').run('players', index, stat);
    // Makes the open connection read them.
    db.exec('ANALYZE sqlite_schema');
}

it('leaves out of the Platform Name index the players it could never find', () => {
    const indexes = testDb().prepare('PRAGMA index_list(players)').all() as { name: string; partial: number }[];
    expect(indexes).toContainEqual(expect.objectContaining({ name: 'idx_players_search_platform_name', partial: 1 }));
    expect(indexes).toContainEqual(expect.objectContaining({ name: 'idx_players_search_name', partial: 0 }));
});

describe.each(Object.keys(STATISTICS))('the plan of a local player search, with %s', (statistics) => {
    beforeEach(() => { useStatistics(STATISTICS[statistics]); });

    it.each([
        // Too few matches to stop early, so every statement the search has is run.
        ['a name', 'sky', ['idx_players_search_name', 'idx_players_search_platform_name', 'idx_players_search_name', 'idx_players_search_platform_name']],
        ['a name with part of a code', 'sky#1', ['idx_players_search_name', 'idx_players_search_name']],
        ['a full Bungie Name', 'skylark#1234', ['idx_players_search_name', 'idx_players_search_name']],
    ])('chooses the players from an index alone: %s', (_, query, indexes) => {
        const plans = plansOf(query);
        expect(plans).toHaveLength(indexes.length);
        plans.forEach((plan, i) => {
            expect(plan).toHaveLength(2);
            expect(plan).toContainEqual(expect.stringMatching(new RegExp(`^SEARCH players USING COVERING INDEX ${indexes[i]} \\(`)));
            expect(plan).toContainEqual('SEARCH players USING INTEGER PRIMARY KEY (rowid=?)');
        });
    });

    it('stops once it has enough players, without reading the longer names', () => {
        expect(plansOf('skylark', 1)).toHaveLength(1);
        expect(plansOf('skylark', 2)).toHaveLength(4);
    });
});
