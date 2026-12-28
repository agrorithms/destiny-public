/**
 * Background warmer for the leaderboard cache.
 *
 * A single interval in the long-lived `web` process that proactively refreshes
 * the 7d & 30d Full Clears totals (the slowest) so users never trigger their
 * computation. One request per window is enough: every Full Clears board of a
 * window is added up from the same totals. It goes through the same
 * `getLeaderboardResponse` path as the route, so it shares the single-flight cache
 * and benefits from serve-stale-on-error for free.
 *
 * Refreshes run sequentially with a short stagger, and the totals pause between
 * raids, so the synchronous SQLite queries don't stall the event loop in one burst.
 */
import { getLeaderboardResponse, MAX_LEADERBOARD_ROWS, WARM_WINDOWS } from './leaderboard-cache';

const GLOBAL_KEY = '__destinyFarmFinderLeaderboardWarmer__';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function staggerMs(): number {
    const parsed = parseInt(process.env.WARMER_STAGGER_MS || '', 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 250;
}

async function warmOne(hours: number): Promise<void> {
    try {
        await getLeaderboardResponse({ mode: 'aggregate', hours, raidKeys: [], limit: MAX_LEADERBOARD_ROWS });
    } catch (error) {
        // Maintenance / transient errors are expected; serve-stale-on-error keeps
        // the previous value live. Log lightly and move on.
        console.warn(`[warmer] refresh failed (${hours}h):`, (error as Error).message);
    }
    await sleep(staggerMs());
}

async function warmAll(): Promise<void> {
    for (const hours of WARM_WINDOWS) {
        await warmOne(hours);
    }
}

/**
 * Start the warmer interval. Safe to call multiple times — a `globalThis`
 * singleton guard prevents stacking intervals across Next.js dev HMR re-evals.
 */
export function startLeaderboardWarmer(): void {
    if (process.env.WARMER_ENABLED === 'false') {
        return;
    }

    // Under PM2 cluster mode each worker has its own in-process cache, so every
    // worker running a warmer just duplicates the heavy 7d/30d queries with no
    // shared benefit. Only instance 0 warms; the other workers fill their caches
    // on demand. NODE_APP_INSTANCE is set by PM2 — unset (dev, plain `npm run
    // start`) means single process, so the warmer runs.
    const instance = process.env.NODE_APP_INSTANCE;
    if (instance !== undefined && instance !== '0') {
        console.log(`[warmer] skipped on cluster instance ${instance} (instance 0 owns warming)`);
        return;
    }

    const g = globalThis as unknown as Record<string, NodeJS.Timeout | undefined>;
    if (g[GLOBAL_KEY]) {
        return;
    }

    const intervalRaw = parseInt(process.env.WARMER_INTERVAL_MS || '', 10);
    const intervalMs = Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 420_000;

    const handle = setInterval(() => {
        void warmAll();
    }, intervalMs);
    if (typeof handle.unref === 'function') {
        handle.unref();
    }
    g[GLOBAL_KEY] = handle;

    // Warm shortly after startup so the cache is hot before traffic arrives,
    // but not synchronously during boot.
    setTimeout(() => {
        void warmAll();
    }, 5_000).unref?.();

    console.log(`[warmer] leaderboard warmer started (interval ${intervalMs}ms)`);
}
