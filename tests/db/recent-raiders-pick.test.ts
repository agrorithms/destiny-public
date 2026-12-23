import { beforeEach, describe, expect, it } from 'vitest';
import { getRecentRaidersToCrawl } from '@/lib/db/queries';
import { resetTestDb } from '../helpers/db';
import { nowSec, seedPlayer, seedRaider } from '../helpers/seed';

/**
 * Who the History Crawl reads next (ADR 0011): recent raiders, the one attempted longest ago first.
 * The crawl loop decides where the window starts; tests/crawler/history-crawl-pick.test.ts covers that.
 */

const WINDOW_START = 1_700_000_000;

const pick = (limit = 10, excludeIds: string[] = []) =>
    getRecentRaidersToCrawl(WINDOW_START, limit, excludeIds).map((p) => p.membershipId);

beforeEach(() => {
    resetTestDb();
});

describe('getRecentRaidersToCrawl', () => {
    it('takes a player last seen at the window start or any time after it, and nobody seen earlier', () => {
        seedRaider('before', { lastSeenAt: WINDOW_START - 1, lastAttemptAt: 1 });
        seedRaider('at-start', { lastSeenAt: WINDOW_START, lastAttemptAt: 2 });
        seedRaider('long-after', { lastSeenAt: WINDOW_START + 5_000_000, lastAttemptAt: 3 });
        expect(pick()).toEqual(['at-start', 'long-after']);
    });

    it('leaves out a player with no stored raid', () => {
        seedPlayer('never-seen');
        expect(pick()).toEqual([]);
    });

    it('returns the player attempted longest ago first, whatever order they last raided in', () => {
        seedRaider('second', { lastSeenAt: WINDOW_START + 30, lastAttemptAt: 200 });
        seedRaider('third', { lastSeenAt: WINDOW_START + 10, lastAttemptAt: 300 });
        seedRaider('first', { lastSeenAt: WINDOW_START + 20, lastAttemptAt: 100 });
        expect(pick()).toEqual(['first', 'second', 'third']);
    });

    it('leaves out an inactive player and one still backing off, and takes one whose backoff is over', () => {
        const lastSeenAt = WINDOW_START;
        seedRaider('inactive', { lastSeenAt, active: false });
        seedRaider('backing-off', { lastSeenAt, nextEligibleAt: nowSec() + 3600 });
        seedRaider('backoff-over', { lastSeenAt, nextEligibleAt: nowSec() - 3600 });
        expect(pick()).toEqual(['backoff-over']);
    });

    it('leaves out the excluded players and still fills the limit', () => {
        for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) {
            seedRaider(id, { lastSeenAt: WINDOW_START, lastAttemptAt: i + 1 });
        }
        expect(pick(2, ['a', 'c'])).toEqual(['b', 'd']);
    });

    it.each([0, -1])('returns nobody for a limit of %i', (limit) => {
        seedRaider('a', { lastSeenAt: WINDOW_START });
        expect(pick(limit)).toEqual([]);
    });

    it('returns what a crawl needs: who the player is and when they were last crawled', () => {
        seedRaider('a', { lastSeenAt: WINDOW_START });
        expect(getRecentRaidersToCrawl(WINDOW_START, 1, [])).toEqual([{
            membershipId: 'a',
            membershipType: 3,
            displayName: 'Guardian-a',
            bungieGlobalDisplayName: null,
            lastCrawledAt: 0,
        }]);
    });
});
