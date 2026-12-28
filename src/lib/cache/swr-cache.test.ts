import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetSwrCacheForTests, getOrCompute } from './swr-cache';

beforeEach(() => { __resetSwrCacheForTests(); });

// The leaderboard and Raid Activity read through this cache. When the Tracker can't answer, they
// keep showing the last answer they had.
describe('a background refresh that fails', () => {
    // A value is stale as soon as it is older than freshMs, so -1 makes every read a stale one.
    const alwaysStale = { freshMs: -1, staleMs: 60_000 };
    const refreshed = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    const read = (compute: () => string) => getOrCompute('board', alwaysStale, compute);
    const failing = () => { throw new Error('the database is closed'); };

    it('leaves the last value being served, marked stale-error until a refresh succeeds', async () => {
        await read(() => 'first');

        expect(await read(failing)).toEqual({ value: 'first', state: 'stale' });
        await refreshed();
        expect(await read(failing)).toEqual({ value: 'first', state: 'stale-error' });
        await refreshed();

        // Served before its own refresh has run, so the answer is still the old one.
        expect(await read(() => 'second')).toEqual({ value: 'first', state: 'stale-error' });
        await refreshed();
        expect(await read(() => 'second')).toEqual({ value: 'second', state: 'stale' });
    });
});

/** One event-loop turn. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

// Many entries can go stale together: a leaderboard of every raid reads one entry per raid.
describe('background refreshes of several stale entries', () => {
    const alwaysStale = { freshMs: -1, staleMs: 60_000 };
    const keys = ['a', 'b', 'c'];
    let log: string[];

    beforeEach(async () => {
        log = [];
        for (const key of keys) await getOrCompute(key, alwaysStale, () => 'old');
    });

    /** Reads `key` as stale; its refresh logs the key. */
    const read = (key: string) => getOrCompute(key, alwaysStale, () => { log.push(key); return 'new'; });

    async function turns(count: number): Promise<void> {
        for (let i = 0; i < count; i++) {
            await turn();
            log.push('turn');
        }
    }

    it('serves every entry before any refresh, then lets other work run between one refresh and the next', async () => {
        for (const key of keys) expect(await read(key)).toEqual({ value: 'old', state: 'stale' });
        expect(log).toEqual([]);

        await turns(6);

        const refreshing = log.slice(0, log.indexOf('c') + 1);
        expect(refreshing).toEqual(['a', 'turn', 'b', 'turn', 'c']);
        expect((await read('c')).value).toBe('new');
    });

    it('starts the next refresh only once the one before it has finished', async () => {
        await getOrCompute('a', alwaysStale, async () => {
            log.push('a starts');
            await turn();
            await turn();
            log.push('a ends');
            return 'new';
        });
        await read('b');

        await turns(8);

        expect(log.filter((entry) => entry !== 'turn')).toEqual(['a starts', 'a ends', 'b']);
    });

    it('refreshes an entry once, however often it is read while its refresh is waiting or running', async () => {
        const slow = () => getOrCompute('b', alwaysStale, async () => {
            log.push('b starts');
            await turn();
            await slow();
            log.push('b ends');
            return 'new';
        });
        await read('a');
        await slow();
        await slow();

        await turns(12);

        expect(log.filter((entry) => entry !== 'turn')).toEqual(['a', 'b starts', 'b ends']);
    });

    it('refreshes the entries behind one whose refresh failed', async () => {
        await getOrCompute('a', alwaysStale, () => { throw new Error('the database is closed'); });
        await read('b');

        await turns(6);

        expect(await read('a')).toEqual({ value: 'old', state: 'stale-error' });
        expect(await read('b')).toEqual({ value: 'new', state: 'stale' });
    });

    it('starts again for an entry that goes stale after the queue has emptied', async () => {
        await read('a');
        await turns(4);
        await read('b');
        await turns(4);

        expect(log.filter((entry) => entry !== 'turn')).toEqual(['a', 'b']);
    });
});

describe('an entry that gets too old to serve while its refresh is waiting', () => {
    const opts = { freshMs: 1_000, staleMs: 10_000 };

    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('is computed at once for the request that needs it, and not again by the queue', async () => {
        const log: string[] = [];
        const read = (key: string) => getOrCompute(key, opts, () => { log.push(key); return `${key} new`; });
        for (const key of ['ahead', 'late']) await getOrCompute(key, opts, () => `${key} old`);

        vi.advanceTimersByTime(5_000);
        await read('ahead');
        await read('late');
        vi.advanceTimersByTime(6_000);

        expect(await read('late')).toEqual({ value: 'late new', state: 'miss' });
        expect(log).toEqual(['late']);

        for (let i = 0; i < 6; i++) await turn();
        expect(log).toEqual(['late', 'ahead']);
    });
});

describe('how many entries are kept', () => {
    const opts = { freshMs: 60_000, staleMs: 60_000 };
    const read = (n: number) => getOrCompute(`entry ${n}`, opts, () => n);

    it('keeps 2,000, and drops the oldest for the next one', async () => {
        for (let n = 1; n <= 2_000; n++) await read(n);
        expect((await read(1)).state).toBe('hit');

        await read(2_001);

        expect((await read(2)).state).toBe('hit');
        expect((await read(1)).state).toBe('miss');
    });
});
