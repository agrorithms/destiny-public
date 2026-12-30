import { getDb } from '../../src/lib/db';

/** Records one of the crawler's signals (`heartbeat`, `session_heartbeat`) as last given at `at`, the way the crawler writes it. */
export function setCrawlerSignal(key: string, at: Date): void {
    getDb()
        .prepare(
            `INSERT INTO crawler_state (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .run(key, at.toISOString(), Math.floor(at.getTime() / 1000));
}

export function clearCrawlerSignals(...keys: string[]): void {
    for (const key of keys) getDb().prepare('DELETE FROM crawler_state WHERE key = ?').run(key);
}
