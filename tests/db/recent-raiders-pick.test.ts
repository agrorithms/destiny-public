import { beforeEach, describe, expect, it } from 'vitest';
import { bulkUpsertPlayers, getRecentRaidersToCrawl, upsertPlayer } from '@/lib/db/queries';
import type { PlayerInfo } from '@/lib/bungie/types';
import { resetTestDb, testDb } from '../helpers/db';
import { nowSec, seedPlayer, seedRaider, seedRunEndingAt } from '../helpers/seed';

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

/**
 * A raid is stored before the players it introduces get a row, so storing it can't set their
 * last_seen_at. Without the fill here a new player stays out of the pick until their next raid.
 */
describe.each<[string, (player: PlayerInfo) => void]>([
    ['bulkUpsertPlayers', (player) => bulkUpsertPlayers([player])],
    ['upsertPlayer', upsertPlayer],
])('last_seen_at after %s', (_name, addPlayer) => {
    const player = (membershipId: string) => ({ membershipId, membershipType: 3, displayName: membershipId });
    const lastSeen = (membershipId: string) =>
        (testDb().prepare('SELECT last_seen_at FROM players WHERE membership_id = ?').get(membershipId) as { last_seen_at: number | null }).last_seen_at;

    it('is the end of the newest stored raid a new player was in', () => {
        seedRunEndingAt(WINDOW_START + 100, { instanceId: '1', completedBy: ['new'] });
        seedRunEndingAt(WINDOW_START + 300, { instanceId: '2', completedBy: ['new', 'other'] });
        seedRunEndingAt(WINDOW_START + 200, { instanceId: '3', completedBy: ['new'] });
        seedRunEndingAt(WINDOW_START + 400, { instanceId: '4', completedBy: ['other'] });
        addPlayer(player('new'));
        expect(lastSeen('new')).toBe(WINDOW_START + 300);
    });

    it('stays as it was for a player who already has one, even when no stored raid is as new', () => {
        seedRaider('known', { lastSeenAt: WINDOW_START });
        // The raid that set it has since expired out of the Tracker.
        testDb().prepare('UPDATE players SET last_seen_at = ? WHERE membership_id = ?').run(WINDOW_START + 500, 'known');
        addPlayer(player('known'));
        expect(lastSeen('known')).toBe(WINDOW_START + 500);
    });

    it('stays empty for a new player with no stored raid', () => {
        addPlayer(player('new'));
        expect(lastSeen('new')).toBeNull();
    });
});
