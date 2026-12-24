import { beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/players/search/route';
import { resetTestDb } from '../helpers/db';
import { seedPlayer } from '../helpers/seed';

/**
 * `GET /api/players/search`: spaces around `#` are ignored (#308), and the answer keeps the shape
 * other callers rely on. Which players match, and in what order, is tests/db/player-search.test.ts's.
 */
const PLAYER_ID = '4611686018489490001';

async function search(query: string, more = '') {
    const response = await GET(new NextRequest(`http://localhost:3100/api/players/search?query=${encodeURIComponent(query)}${more}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response.json();
}

beforeEach(() => {
    resetTestDb();
    seedPlayer(PLAYER_ID, 'SpacedOut', 7);
});

describe('GET /api/players/search', () => {
    it.each(['SpacedOut#0007', 'SpacedOut #0007', 'SpacedOut# 0007'])('finds the player named by %j as an exact match', async (query) => {
        expect(await search(query)).toEqual({
            query,
            results: [{
                membershipId: PLAYER_ID,
                membershipType: 3,
                displayName: 'SpacedOut#0007',
                baseName: 'SpacedOut',
                secondaryDisplayName: 'SpacedOut',
                isExactFullMatch: true,
                isExactNameMatch: true,
            }],
        });
    });

    it('says when a player matches only by name, or by neither name nor code', async () => {
        expect((await search('spacedout#00')).results).toMatchObject([{ isExactFullMatch: false, isExactNameMatch: true }]);
        expect((await search('Spaced')).results).toMatchObject([{ isExactFullMatch: false, isExactNameMatch: false }]);
    });

    it('compares names the way the search does', async () => {
        seedPlayer('4611686018489490002', 'C#ΟΔΟΣ', 8);
        expect((await search('c#οδοσ')).results).toMatchObject([{ isExactFullMatch: false, isExactNameMatch: true }]);
        expect((await search('c#οδοσ#0008')).results).toMatchObject([{ isExactFullMatch: true, isExactNameMatch: true }]);
    });

    it('takes a name with a # of its own for an exact match, whatever the spaces around the code', async () => {
        seedPlayer('4611686018489490003', 'a # b', 12);
        for (const query of ['a # b # 0012', 'a # b#0012', 'A#B #0012']) {
            expect((await search(query)).results, query).toMatchObject([{ displayName: 'a # b#0012', isExactFullMatch: true, isExactNameMatch: true }]);
        }
    });

    it('returns eight players unless told how many, up to twenty', async () => {
        for (let i = 0; i < 25; i++) seedPlayer(`46116860184894910${10 + i}`, 'Crowd', 1000 + i);
        const count = async (more: string) => (await search('Crowd', more)).results.length;
        expect(await count('')).toBe(8);
        expect(await count('&limit=3')).toBe(3);
        expect(await count('&limit=0')).toBe(1);
        expect(await count('&limit=50')).toBe(20);
        for (const notANumber of ['abc', '', 'NaN']) expect(await count(`&limit=${notANumber}`), notANumber).toBe(8);
    });

    it('needs two characters', async () => {
        expect(await search('S')).toEqual({ query: 'S', results: [] });
        expect((await search('Sp')).results).toHaveLength(1);
    });
});
