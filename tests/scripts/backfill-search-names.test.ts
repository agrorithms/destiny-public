import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchPlayersByName, upsertPlayer } from '@/lib/db/queries';
import { countPlayersLeftToFill, fillSearchNames } from '@/lib/db/search-names';
import { resetTestDb, testDb } from '../helpers/db';
import { seedPlayer } from '../helpers/seed';
import { runScript } from './run-script';

/**
 * The one-time fill of the search columns (#309), for players stored before any writer knew of
 * them. It runs while the old version still serves the site, so it has to add the columns itself.
 */
const found = (name: string) => searchPlayersByName(name).map((row) => row.membershipId);

const forget = () => testDb().exec('UPDATE players SET search_name = NULL, search_platform_name = NULL');

/** Runs the script and returns what it printed. */
async function backfill(...args: string[]): Promise<string> {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await runScript(() => import('../../scripts/backfill-search-names'), args);
    const printed = log.mock.calls.map(([line]) => String(line)).join('\n');
    log.mockRestore();
    return printed;
}

beforeEach(() => {
    resetTestDb();
    upsertPlayer({ membershipId: '1', membershipType: 3, displayName: 'steamy', bungieGlobalDisplayName: 'Фёдор', bungieGlobalDisplayNameCode: 1 });
    for (const id of ['2', '3', '4', '5']) seedPlayer(id, `Sky${id}`, 1000);
});

afterEach(() => { vi.restoreAllMocks(); });

describe('backfill-search-names', () => {
    it('adds the columns to a Tracker that lacks them, and its players become searchable', async () => {
        testDb().exec(`
            DROP INDEX idx_players_search_name;
            DROP INDEX idx_players_search_platform_name;
            ALTER TABLE players DROP COLUMN search_name;
            ALTER TABLE players DROP COLUMN search_platform_name;
        `);

        await backfill();

        expect(found('фёдор')).toEqual(['1']);
        expect(found('steamy')).toEqual(['1']);
        expect(found('sky').sort()).toEqual(['2', '3', '4', '5']);
    });

    it('says how many players it updated and how many are left, and changes nothing when run again', async () => {
        forget();
        const first = await backfill('--batch', '2');
        expect(first).toContain('players updated: 5');
        expect(first).toContain('players left to fill: 0');
        expect(await backfill()).toContain('players updated: 0');
    });

    it('brings back in line a player renamed by a version that does not know the columns', async () => {
        testDb().prepare("UPDATE players SET bungie_global_display_name = 'Nightjar' WHERE membership_id = '1'").run();
        expect(await backfill()).toContain('players updated: 1');
        expect(found('nightjar')).toEqual(['1']);
        expect(found('фёдор')).toEqual([]);
    });
});

describe('the fill, stopped partway', () => {
    it('keeps the batches it finished, and does the rest when run again', () => {
        forget();
        const progress: number[] = [];
        expect(() => fillSearchNames(testDb(), {
            batchSize: 3,
            onBatch: ({ checked }) => {
                progress.push(checked);
                if (progress.length === 1) throw new Error('stopped');
            },
        })).toThrow('stopped');
        expect(progress).toEqual([3]);
        expect(countPlayersLeftToFill(testDb())).toBe(2);

        expect(fillSearchNames(testDb(), { batchSize: 3, onBatch: ({ checked }) => progress.push(checked) })).toBe(2);
        expect(progress).toEqual([3, 3, 5]);
        expect(countPlayersLeftToFill(testDb())).toBe(0);
        expect(found('sky').sort()).toEqual(['2', '3', '4', '5']);
        expect(fillSearchNames(testDb(), { batchSize: 2 })).toBe(0);
    });

    it('does not count a player with no name at all as left', () => {
        testDb().prepare("INSERT INTO players (membership_id, membership_type) VALUES ('6', 3)").run();
        expect(fillSearchNames(testDb(), { batchSize: 10 })).toBe(0);
        expect(countPlayersLeftToFill(testDb())).toBe(0);
    });
});
