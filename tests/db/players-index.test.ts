import { describe, expect, it } from 'vitest';
import { closeDb } from '@/lib/db';
import { testDb } from '../helpers/db';

/**
 * Indexes the Tracker used to have on `players` and nothing reads now. They change no result, only
 * the cost of every write to the table, so a Tracker that still carries one looks healthy: that
 * opening it drops them is the spec.
 */
const RETIRED = ['idx_players_last_attempt', 'idx_players_priority'];

const retiredPresent = () =>
    (testDb().prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'players'").all() as { name: string }[])
        .map((row) => row.name)
        .filter((name) => RETIRED.includes(name))
        .sort();

describe('the retired players indexes', () => {
    it('are absent from a fresh Tracker', () => {
        expect(retiredPresent()).toEqual([]);
    });

    it('are dropped when a Tracker that has them is opened', () => {
        testDb().exec(`
            CREATE INDEX IF NOT EXISTS idx_players_last_attempt ON players(last_attempt_at);
            CREATE INDEX IF NOT EXISTS idx_players_priority ON players(priority DESC, last_crawled_at ASC);
        `);
        expect(retiredPresent()).toEqual(RETIRED);

        closeDb();
        expect(retiredPresent()).toEqual([]);
    });
});
