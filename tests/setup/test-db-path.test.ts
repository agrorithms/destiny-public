import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB_PATH, openMaintenanceDb } from '@/lib/db';
import { ARCHIVE_DB_PATH } from '@/lib/db/archive';

// Tests the invariant that ./test-db-path.ts exists to establish: this process
// is pointed at a throwaway database, not the real one. Both assertions target
// the failure mode that *hides* — a guard that is silently inert. The opposite
// case needs no test: a guard that wrongly refuses breaks every other test file
// at once, loudly.
describe('the test database path', () => {
    it('is pointed at a throwaway database, not the real one', () => {
        expect(DB_PATH).toBe(path.resolve(process.env.DFF_TEST_DB_SENTINEL!));
    });

    it('points the Archive at a throwaway database too', () => {
        // The guard is per-database: a second connection added without its own
        // sentinel would read the real file while every Tracker assertion above
        // still passed. See docs/adr/0003's 2026-09-04 amendment.
        expect(ARCHIVE_DB_PATH).toBe(path.resolve(process.env.DFF_TEST_GOS10K_DB_SENTINEL!));
    });

    it('has the condition set that arms the guard in getDb()', () => {
        // assertDbPathAllowed() is a no-op when VITEST is unset. If some future
        // runner stops setting it, the guard disappears without a sound — so
        // assert the trigger itself, not just the path it protects.
        expect(process.env.VITEST).toBeTruthy();
    });

    describe('when the open path is not the minted one', () => {
        afterEach(() => { vi.unstubAllEnvs(); });

        it('refuses the maintenance connection, which VACUUMs whatever it opens', () => {
            // Moving the sentinel gives the mismatch a broken setup order would, without
            // pointing DB_PATH at anything real.
            vi.stubEnv('DFF_TEST_DB_SENTINEL', '/somewhere/else/test.db');

            expect(() => openMaintenanceDb()).toThrow(/Refusing to open the Tracker database/);
        });
    });
});
