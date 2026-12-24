/**
 * Fills `players.search_name` and `players.search_platform_name`, which the local player search
 * reads (#309), for players stored before the writers kept them. Adds the columns and their indexes
 * first if they are missing.
 *
 * Run it with the crawler, the scanner and discovery stopped; `web` can keep running. The runbook
 * is in docs/decisions.md, 2026-12-24. It is safe to stop and run again, and running it again also
 * corrects players renamed by a version that did not know the columns. Run it again after any
 * change to `toSearchKey` in src/lib/bungie/search-mapping.ts.
 *
 *   npm run backfill-search-names
 *   npm run backfill-search-names -- --batch 5000
 */
import 'dotenv/config';
import { openMaintenanceDb, DB_PATH } from '../src/lib/db';
import { initializeSchema } from '../src/lib/db/schema';
import { countPlayersLeftToFill, fillSearchNames } from '../src/lib/db/search-names';

const DEFAULT_BATCH = 10_000;
const REPORT_EVERY = 100_000;

function log(message: string): void {
    console.log(`[backfill-search-names] ${message}`);
}

function batchSizeFromArgs(): number {
    const index = process.argv.indexOf('--batch');
    const parsed = index === -1 ? NaN : parseInt(process.argv[index + 1], 10);
    return parsed > 0 ? parsed : DEFAULT_BATCH;
}

function main(): void {
    const started = Date.now();
    const seconds = () => ((Date.now() - started) / 1000).toFixed(1);
    const db = openMaintenanceDb();
    try {
        initializeSchema(db);
        const total = db.prepare('SELECT COUNT(*) FROM players').pluck().get() as number;
        log(`DB: ${DB_PATH}`);
        log(`columns and indexes ready after ${seconds()}s; players: ${total}, left to fill: ${countPlayersLeftToFill(db)}`);

        let nextReport = REPORT_EVERY;
        const updated = fillSearchNames(db, {
            batchSize: batchSizeFromArgs(),
            onBatch: ({ checked, updated }) => {
                if (checked < nextReport) return;
                nextReport += REPORT_EVERY;
                // Keeps the WAL from growing by the size of the whole fill.
                db.pragma('wal_checkpoint(PASSIVE)');
                log(`${checked}/${total} players checked, ${updated} updated, ${seconds()}s`);
            },
        });

        log(`players updated: ${updated} in ${seconds()}s`);
        log(`players left to fill: ${countPlayersLeftToFill(db)}`);
    } finally {
        db.close();
    }
}

main();
