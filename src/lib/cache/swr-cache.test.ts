import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { turn } from '../../../tests/helpers/event-loop';
import { __resetSwrCacheForTests, getOrCompute, type SwrOptions } from './swr-cache';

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

async function turns(count: number): Promise<void> {
    for (let i = 0; i < count; i++) await turn();
}

// A failing refresh can be slow, and it blocks the process while it runs. So after a failure an
// entry is left alone for negativeMs, rather than tried again by every read.
describe('the wait after a failure', () => {
    const NEGATIVE_MS = 20_000;
    const opts = { freshMs: 1_000, staleMs: 600_000, negativeMs: NEGATIVE_MS };
    let computes: number;

    beforeEach(() => {
        computes = 0;
        vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => { vi.useRealTimers(); });

    const failing = () => { computes += 1; throw new Error('the database is closed'); };
    const working = () => { computes += 1; return 'new'; };

    /** One read, then time for any refresh it queued to run. */
    async function read(compute: () => string, options: SwrOptions = opts) {
        const answer = await getOrCompute('board', options, compute);
        await turns(4);
        return answer;
    }

    /** Leaves 'old' stale, with one refresh that has just failed. */
    async function failOneRefresh(options: SwrOptions = opts) {
        await getOrCompute('board', options, () => 'old');
        vi.advanceTimersByTime(5_000);
        expect(await read(failing, options)).toEqual({ value: 'old', state: 'stale' });
        expect(computes).toBe(1);
    }

    const oldValue = { value: 'old', state: 'stale-error' };

    it('serves the old value and runs nothing until it is over, then refreshes once', async () => {
        await failOneRefresh();

        expect(await read(working)).toEqual(oldValue);
        vi.advanceTimersByTime(NEGATIVE_MS - 1);
        expect(await read(working)).toEqual(oldValue);
        expect(computes).toBe(1);

        vi.advanceTimersByTime(1);
        const together = await Promise.all([1, 2, 3].map(() => getOrCompute('board', opts, working)));
        expect(together).toEqual([oldValue, oldValue, oldValue]);
        await turns(4);
        expect(computes).toBe(2);
        expect(await read(working)).toEqual({ value: 'new', state: 'hit' });
    });

    it('starts again from the second failure when the next refresh fails too', async () => {
        await failOneRefresh();
        vi.advanceTimersByTime(NEGATIVE_MS + 7_000);
        expect(await read(failing)).toEqual(oldValue);
        expect(computes).toBe(2);

        vi.advanceTimersByTime(NEGATIVE_MS - 1);
        expect(await read(working)).toEqual(oldValue);
        expect(computes).toBe(2);

        vi.advanceTimersByTime(1);
        expect(await read(working)).toEqual(oldValue);
        expect(computes).toBe(3);
    });

    it('holds off a read with nothing cached for just as long', async () => {
        await expect(read(failing)).rejects.toThrow('the database is closed');
        vi.advanceTimersByTime(NEGATIVE_MS - 1);
        await expect(read(working)).rejects.toThrow('the database is closed');
        expect(computes).toBe(1);

        vi.advanceTimersByTime(1);
        expect(await read(working)).toEqual({ value: 'new', state: 'miss' });
    });

    // The clock doesn't move after the failure here: "no wait" includes that same millisecond.
    describe.each([
        ['0', { ...opts, negativeMs: 0 }],
        ['unset', { freshMs: opts.freshMs, staleMs: opts.staleMs }],
    ])('with negativeMs %s, there is none', (_label, options: SwrOptions) => {
        it('for a stale entry: the next read queues a refresh', async () => {
            await failOneRefresh(options);

            expect(await read(working, options)).toEqual(oldValue);
            expect(await read(working, options)).toEqual({ value: 'new', state: 'hit' });
        });

        it('with nothing cached: the next read computes', async () => {
            await expect(read(failing, options)).rejects.toThrow('the database is closed');

            expect(await read(working, options)).toEqual({ value: 'new', state: 'miss' });
        });
    });
});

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

    it('serves every entry before any refresh, then lets other work run between one refresh and the next', async () => {
        for (const key of keys) expect(await read(key)).toEqual({ value: 'old', state: 'stale' });
        expect(log).toEqual([]);

        for (let i = 0; i < 6; i++) {
            await turn();
            log.push('turn');
        }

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

        expect(log).toEqual(['a starts', 'a ends', 'b']);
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

        expect(log).toEqual(['a', 'b starts', 'b ends']);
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

        expect(log).toEqual(['a', 'b']);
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

        await turns(6);
        expect(log).toEqual(['late', 'ahead']);
    });
});

describe('requests that arrive while the value they need is being computed', () => {
    const opts = { freshMs: 1_000, staleMs: 10_000 };
    let computes: number;

    beforeEach(() => {
        computes = 0;
        vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(() => { vi.useRealTimers(); });

    /** Three requests for one entry at once. The compute takes a turn, then ends as `finish` says. */
    function threeAtOnce(finish: () => string) {
        const compute = async () => {
            computes += 1;
            await turn();
            return finish();
        };
        return Promise.allSettled([1, 2, 3].map(() => getOrCompute('board', opts, compute)));
    }
    const failing = () => { throw new Error('the database is closed'); };
    const failed = { status: 'rejected', reason: new Error('the database is closed') };

    it('share the value of the one compute', async () => {
        const answered = { status: 'fulfilled', value: { value: 'new', state: 'miss' } };

        expect(await threeAtOnce(() => 'new')).toEqual([answered, answered, answered]);
        expect(computes).toBe(1);
    });

    it('all get its error when it fails, and none of them computes again', async () => {
        expect(await threeAtOnce(failing)).toEqual([failed, failed, failed]);
        expect(computes).toBe(1);
    });

    it('all get its error when it fails, not the old value that was too old to serve', async () => {
        await getOrCompute('board', opts, () => 'old');
        vi.advanceTimersByTime(opts.staleMs + 1);

        expect(await threeAtOnce(failing)).toEqual([failed, failed, failed]);
        expect(computes).toBe(1);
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
