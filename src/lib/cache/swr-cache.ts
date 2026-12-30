/**
 * Generic in-process stale-while-revalidate cache with single-flight,
 * serve-stale-on-error and short negative caching.
 *
 * Built generic (not leaderboard-specific) so other endpoints can adopt it.
 * The store lives on `globalThis` so it survives Next.js dev HMR module
 * re-evaluation and is shared across Next's per-entrypoint module copies
 * within one process. Under PM2 cluster mode each web worker is its own
 * process with its own independent store — cache warmth is per-worker.
 *
 * Note: `compute` may be synchronous (e.g. better-sqlite3). When it runs it
 * still blocks the event loop for its duration — the value here is that the
 * heavy compute runs at most once per stale-interval per key and never while a
 * specific user awaits (stale/warmed paths run it in the background).
 *
 * Background refreshes go through one queue per process and run one at a time, with
 * an event-loop turn between them. One request can find many entries stale (a
 * Fastest Clears answer reads one per raid), and their synchronous queries run
 * back to back would block the process for the sum of them.
 */

export interface SwrOptions {
    freshMs: number;
    staleMs: number;
    /**
     * How long an entry waits after its compute fails before it is computed again, whether or not
     * it still has a stale value to serve. Each failure starts the wait again. 0 or unset: no wait.
     */
    negativeMs?: number;
}

export type CacheState = 'hit' | 'stale' | 'stale-error' | 'miss' | 'negative';

interface Entry<T> {
    value: T;
    storedAt: number;
}

interface NegativeMarker {
    error: unknown;
    failedAt: number;
}

type Compute = () => unknown;

interface Store {
    values: Map<string, Entry<unknown>>;
    /** Computes running now, for a request or for the queue. */
    inflight: Map<string, Promise<unknown>>;
    negatives: Map<string, NegativeMarker>;
    /** Refreshes waiting to run, oldest first. A key leaves when its compute starts. */
    refreshQueue: Map<string, Compute>;
    /** Whether something is working through `refreshQueue`. */
    refreshing: boolean;
}

const GLOBAL_KEY = '__destinyFarmFinderSwrCache__';
const MAX_ENTRIES = 2000;

function getStore(): Store {
    const g = globalThis as unknown as Record<string, Store | undefined>;
    if (!g[GLOBAL_KEY]) {
        g[GLOBAL_KEY] = {
            values: new Map(),
            inflight: new Map(),
            negatives: new Map(),
            refreshQueue: new Map(),
            refreshing: false,
        };
    }
    return g[GLOBAL_KEY]!;
}

function storeValue<T>(store: Store, key: string, value: T): void {
    store.values.set(key, { value, storedAt: Date.now() });
    store.negatives.delete(key);
    evictIfNeeded(store);
}

/** Simple bounded eviction: past MAX_ENTRIES, the entry stored longest ago goes. The limit fits
 *  every valid leaderboard key: about 1,300 for Fastest Clears, 13 of which one request can add,
 *  and at most 160 for the Full Clears totals. */
function evictIfNeeded(store: Store): void {
    if (store.values.size <= MAX_ENTRIES) {
        return;
    }
    let oldestKey: string | undefined;
    let oldestAt = Infinity;
    for (const [k, entry] of store.values) {
        if (entry.storedAt < oldestAt) {
            oldestAt = entry.storedAt;
            oldestKey = k;
        }
    }
    if (oldestKey !== undefined) {
        store.values.delete(oldestKey);
    }
}

/** Runs `compute` for `key` and records how it went. In `inflight` while it runs. */
async function computeAndStore<T>(store: Store, key: string, compute: () => T | Promise<T>): Promise<T> {
    const promise = (async () => compute())();
    store.inflight.set(key, promise);
    try {
        const value = await promise;
        storeValue(store, key, value);
        return value;
    } catch (error) {
        store.negatives.set(key, { error, failedAt: Date.now() });
        throw error;
    } finally {
        store.inflight.delete(key);
    }
}

/**
 * Queue a background refresh, unless one for this key is already waiting or running.
 * The queue starts on the next event-loop turn, after the current response is flushed.
 */
function scheduleRefresh(key: string, compute: Compute): void {
    const store = getStore();
    if (store.inflight.has(key) || store.refreshQueue.has(key)) {
        return;
    }
    store.refreshQueue.set(key, compute);
    if (!store.refreshing) {
        store.refreshing = true;
        setImmediate(() => void runNextRefresh(store));
    }
}

/**
 * Runs the oldest waiting refresh, then comes back for the next one on a later turn. On
 * success it updates the value; on failure it keeps the existing (stale) value and leaves a
 * negative marker, which makes reads report `stale-error` (serve-stale-on-error) until a
 * refresh succeeds. No read queues another for `negativeMs` after the failure.
 */
async function runNextRefresh(store: Store): Promise<void> {
    const next = store.refreshQueue.entries().next();
    if (next.done) {
        store.refreshing = false;
        return;
    }
    const [key, compute] = next.value;
    store.refreshQueue.delete(key);
    // The failure is recorded already, and nobody is waiting for this one.
    await computeAndStore(store, key, compute).catch(() => undefined);
    setImmediate(() => void runNextRefresh(store));
}

/**
 * Blocking compute for the miss path, deduped via single-flight. If a compute is
 * already running for this key, this waits for that one and shares its outcome, value
 * or error. It never falls back to the stored value, which is too old to serve, and a
 * failed compute isn't run again for each request that waited on it. A refresh still
 * waiting its turn is dropped: this compute replaces it.
 */
async function computeBlocking<T>(key: string, compute: () => T | Promise<T>): Promise<T> {
    const store = getStore();
    store.refreshQueue.delete(key);

    const running = store.inflight.get(key) as Promise<T> | undefined;
    return running ?? computeAndStore(store, key, compute);
}

/** Whether a failure was too recent to try again. `<`, so no wait means none, even in the millisecond of the failure. */
function isWaiting(negative: NegativeMarker | undefined, now: number, opts: SwrOptions): negative is NegativeMarker {
    return negative !== undefined && now - negative.failedAt < (opts.negativeMs ?? 0);
}

/** Whether a read of `key` would be answered at once, fresh or stale, rather than computing it. */
export function hasUsableEntry(key: string, opts: SwrOptions): boolean {
    const entry = getStore().values.get(key);
    return entry !== undefined && Date.now() - entry.storedAt <= opts.staleMs;
}

export async function getOrCompute<T>(
    key: string,
    opts: SwrOptions,
    compute: () => T | Promise<T>,
): Promise<{ value: T; state: CacheState }> {
    const store = getStore();
    const now = Date.now();
    const entry = store.values.get(key) as Entry<T> | undefined;
    const age = entry ? now - entry.storedAt : Infinity;
    const negative = store.negatives.get(key);
    const waiting = isWaiting(negative, now, opts);

    // 1. Fresh
    if (entry && age <= opts.freshMs) {
        return { value: entry.value, state: 'hit' };
    }

    // 2. Stale — serve now, refresh in the background (single-flight) unless one just failed
    if (entry && age <= opts.staleMs) {
        if (!waiting) scheduleRefresh(key, compute);
        return { value: entry.value, state: negative ? 'stale-error' : 'stale' };
    }

    // 3. Miss (no value, or older than the stale window)
    if (waiting) {
        // Skip the (likely still-failing, blocking) compute and re-throw the
        // original error so callers' existing error handling kicks in.
        throw negative.error;
    }

    const value = await computeBlocking(key, compute);
    return { value, state: 'miss' };
}

/** Test-only: clear the entire cache store. */
export function __resetSwrCacheForTests(): void {
    const store = getStore();
    store.values.clear();
    store.inflight.clear();
    store.negatives.clear();
    store.refreshQueue.clear();
}
