import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type Database from 'better-sqlite3';
import { runLeaderboardRows } from '@/lib/cache/leaderboard-cache';
import { getFullClearTotals } from '@/lib/db/queries';
import { resetTestDb, testDb } from '../helpers/db';

/**
 * The all-raids leaderboard must read `pgcrs` before `pgcr_players`. A join order changes no
 * result, so no leaderboard test can see it: the plan is the spec. With accurate statistics
 * (after `ANALYZE`) the planner would rather walk `pgcr_players` in member order, which made
 * the 720h board slower on a copy of prod. `runLeaderboardRows` pins the order with
 * `CROSS JOIN`. See docs/decisions.md, 2026-11-24 ("The cleanup keeps `ANALYZE`…").
 *
 * Unlike the index tests (raids-in-progress-index, players-index), this one EXPLAINs the
 * statement `runLeaderboardRows` really prepares rather than a copy of its SQL, so reverting
 * `CROSS JOIN` to `JOIN` turns it red. A database with no statistics, like this one, already
 * plans the unpinned statement `SCAN pp` first.
 *
 * The per-raid totals the site's Full Clears boards are added up from are pinned the same way. With no
 * statistics their raid key alone puts `pgcrs` first, so for that statement only the case with invented
 * statistics fails without the pin.
 */

/** The first plan row that reads table alias `alias`, by its position in the plan. */
function readPosition(details: string[], alias: string): number {
    return details.findIndex((detail) => new RegExp(`^(SCAN|SEARCH) ${alias}( |$)`).test(detail));
}

let prepareSpy: MockInstance<Database.Database['prepare']>;

beforeEach(() => {
    // resetTestDb() opens the connection (the first getDb() also runs the schema setup) and
    // clears the tables. The spy goes on only after it, so none of those statements are recorded.
    resetTestDb();
    const db = testDb();
    // Record-only: no mockImplementation, so every call passes through to the real prepare and
    // the real SQL still runs against the real database. ADR 0004's reason for not mocking our
    // own modules (a mock erases the SQL under test) doesn't apply to a spy that replaces nothing.
    prepareSpy = vi.spyOn(db, 'prepare');
});

afterEach(() => {
    // The connection is shared by the whole file; a leftover spy would record every statement after.
    prepareSpy.mockRestore();
});

/** EXPLAINs the one statement recorded so far with `params`, and expects pgcrs to be read first. */
function expectPgcrsReadFirst(params: (string | number)[]): void {
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    const sql = prepareSpy.mock.calls[0][0];

    // A new parameter makes this throw a parameter-count error rather than pass silently.
    const details = (testDb().prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
        .map((row) => row.detail);

    const pgcrs = readPosition(details, 'p');
    const pgcrPlayers = readPosition(details, 'pp');
    const plan = details.join('\n');
    expect(pgcrs, plan).toBeGreaterThanOrEqual(0);
    expect(pgcrPlayers, plan).toBeGreaterThan(pgcrs);
}

describe('the all-raids leaderboard join order', () => {
    it('reads pgcrs before pgcr_players at 720h', () => {
        runLeaderboardRows(720, [], 100);

        // The cutoff and the limit.
        expectPgcrsReadFirst([0, 100]);
    });
});

describe('the per-raid Full Clears totals join order', () => {
    it.each([
        ['with no filter', undefined, []],
        ['with a player count', { exactPlayers: 3 }, [3]],
    ])('reads pgcrs before pgcr_players %s', (_label, filters, filterParams) => {
        getFullClearTotals(0, 'salvations_edge', filters);

        // The raid, the cutoff, and the filter's own.
        expectPgcrsReadFirst(['salvations_edge', 0, ...filterParams]);
    });

    // These invented statistics make pgcr_players look tiny: only `CROSS JOIN` keeps the order here.
    it('reads pgcrs before pgcr_players even when the statistics favour pgcr_players', () => {
        const db = testDb();
        db.exec('ANALYZE');
        try {
            db.exec(`
                DELETE FROM sqlite_stat1;
                INSERT INTO sqlite_stat1 VALUES
                  ('pgcrs', 'idx_pgcrs_raid_ended', '1000000 300000 1'),
                  ('pgcrs', 'sqlite_autoindex_pgcrs_1', '1000000 1'),
                  ('pgcr_players', 'idx_pgcr_players_member_completed_instance', '10 3 2 1');
                ANALYZE sqlite_schema;
            `);

            getFullClearTotals(0, 'salvations_edge');

            expectPgcrsReadFirst(['salvations_edge', 0]);
        } finally {
            // The connection is shared by the whole file, and the other tests need no statistics.
            db.exec('DELETE FROM sqlite_stat1; ANALYZE sqlite_schema;');
        }
    });
});
