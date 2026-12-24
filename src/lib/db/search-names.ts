/**
 * Keeps the two `players` columns the local search reads (#309). No other code writes them:
 *
 *   search_name           the Base Name's search key, or the Platform Name's if there is no Base Name
 *   search_platform_name  the Platform Name's search key, only when it differs from search_name
 *
 * The keys are made in JavaScript, never by an SQL function or a trigger, because the SQLite CLI
 * and one-off scripts write to this database too.
 */
import type Database from 'better-sqlite3';
import { toSearchKey } from '../bungie/search-mapping';

/** A player's names and search columns, as they are stored. */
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

/**
 * The upsert of whoever finds players in raids: the scanner, bulk discovery and the backward scan.
 * A name or code that is missing leaves the stored one. Parameters: membership id, membership type,
 * Platform Name, Base Name, code.
 */
export function prepareDiscoveredPlayerUpsert(db: Database.Database): (...params: unknown[]) => void {
    return prepareNameWrite(db, `
    INSERT INTO players (membership_id, membership_type, display_name, bungie_global_display_name, bungie_global_display_name_code, discovered_at, is_active)
    VALUES (?, ?, ?, ?, ?, unixepoch(), 1)
    ON CONFLICT(membership_id) DO UPDATE SET
      display_name = COALESCE(excluded.display_name, players.display_name),
      bungie_global_display_name = COALESCE(excluded.bungie_global_display_name, players.bungie_global_display_name),
      bungie_global_display_name_code = COALESCE(excluded.bungie_global_display_name_code, players.bungie_global_display_name_code)
  `);
}

export interface FillProgress {
    /** Players looked at so far. */
    checked: number;
    /** Of those, how many had to change. */
    updated: number;
}

/**
 * Fills the search columns of every player, and returns how many had to change. Each batch is its
 * own transaction, so a stopped run keeps what it did and a second one does the rest. It compares
 * every row rather than looking for empty ones, so it also corrects a player renamed by a version
 * of the app that did not know the columns.
 */
export function fillSearchNames(
    db: Database.Database,
    { batchSize, onBatch }: { batchSize: number; onBatch?: (progress: FillProgress) => void }
): number {
    const nextRows = db.prepare(`SELECT ${NAMED_ROW_COLUMNS} FROM players WHERE rowid > ? ORDER BY rowid LIMIT ?`);
    const sync = prepareSearchNameSync(db);
    const progress: FillProgress = { checked: 0, updated: 0 };

    const fillBatch = db.transaction((afterRowid: number): NamedRow | undefined => {
        const rows = nextRows.all(afterRowid, batchSize) as NamedRow[];
        progress.checked += rows.length;
        progress.updated += rows.filter(sync).length;
        return rows.at(-1);
    });

    // Immediate: a batch that read first could not write if another process wrote in between.
    let last = fillBatch.immediate(0);
    while (last) {
        onBatch?.({ ...progress });
        last = fillBatch.immediate(last.rowid);
    }
    return progress.updated;
}

/** Players who have a name but can't be found by it yet. */
export function countPlayersLeftToFill(db: Database.Database): number {
    return db.prepare(`
      SELECT COUNT(*) FROM players
      WHERE search_name IS NULL AND (bungie_global_display_name <> '' OR display_name <> '')
    `).pluck().get() as number;
}
