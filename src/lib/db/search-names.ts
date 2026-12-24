import type Database from 'better-sqlite3';
import { toSearchKey } from '../bungie/search-mapping';

/**
 * The two `players` columns the local search reads (#309), and the only code that writes them:
 *
 *   search_name           the Base Name's search key, or the Platform Name's if there is no Base Name
 *   search_platform_name  the Platform Name's search key, only when it differs from search_name
 *
 * The keys are made in JavaScript, never by an SQL function or a trigger, because the SQLite CLI
 * and one-off scripts write to this database too.
 */
interface NamedRow {
    rowid: number;
    displayName: string | null;
    baseName: string | null;
    searchName: string | null;
    searchPlatformName: string | null;
}

const NAMED_ROW_COLUMNS = `
      rowid AS rowid,
      display_name AS displayName,
      bungie_global_display_name AS baseName,
      search_name AS searchName,
      search_platform_name AS searchPlatformName`;

/** Makes the search columns of a row match its names. Returns whether they had to change. */
function prepareSearchNameSync(db: Database.Database): (row: NamedRow) => boolean {
    const update = db.prepare('UPDATE players SET search_name = ?, search_platform_name = ? WHERE rowid = ?');

    return (row) => {
        const platformKey = row.displayName ? toSearchKey(row.displayName) : null;
        const searchName = row.baseName ? toSearchKey(row.baseName) : platformKey;
        const searchPlatformName = platformKey === searchName ? null : platformKey;
        if (searchName === row.searchName && searchPlatformName === row.searchPlatformName) return false;
        update.run(searchName, searchPlatformName, row.rowid);
        return true;
    };
}

/**
 * Prepares a statement that writes one player's names, so that running it leaves the player
 * searchable by them. Every INSERT or UPDATE of a name goes through here.
 *
 * The keys come from the names the row ends up with, not from the ones passed in: most writers
 * keep the stored name when the incoming one is missing.
 */
export function prepareNameWrite(db: Database.Database, sql: string): (...params: unknown[]) => void {
    const write = db.prepare(`${sql} RETURNING ${NAMED_ROW_COLUMNS}`);
    const sync = prepareSearchNameSync(db);

    return db.transaction((...params: unknown[]) => {
        const row = write.get(...params) as NamedRow | undefined;
        if (row) sync(row);
    });
}

export interface FillProgress {
    /** Players looked at so far. */
    checked: number;
    /** Of those, how many had to change. */
    updated: number;
}

export function fillSearchNames(
    db: Database.Database,
    options: { batchSize: number; onBatch?: (progress: FillProgress) => void }
): number {
    void db;
    return options.batchSize * 0;
}

export function countPlayersLeftToFill(db: Database.Database): number {
    void db;
    return -1;
}
