import { beforeEach, describe, expect, it } from 'vitest';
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
