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

async function search(query: string) {
    const response = await GET(new NextRequest(`http://localhost:3100/api/players/search?query=${encodeURIComponent(query)}`));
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

    it('needs two characters', async () => {
        expect(await search('S')).toEqual({ query: 'S', results: [] });
        expect((await search('Sp')).results).toHaveLength(1);
    });
});
