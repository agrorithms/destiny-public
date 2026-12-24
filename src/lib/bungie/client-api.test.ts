import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bungieEnvelope } from '../../../tests/helpers/bungie-profile-builder';
import { searchBungiePlayerClient } from './client-api';

/**
 * What the browser's Bungie search hands the search box: the players on Bungie's first page, and
 * whether Bungie has more (#308). Only `fetch` is stubbed.
 */
function bungieAnswers(response: unknown): void {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(bungieEnvelope(response)))));
}

const member = (membershipId: string, code: number) => ({
    membershipId,
    membershipType: 3,
    displayName: 'Skylark',
    bungieGlobalDisplayName: 'Skylark',
    bungieGlobalDisplayNameCode: code,
});

const found = (membershipId: string, code: number) => ({
    bungieGlobalDisplayName: 'Skylark',
    bungieGlobalDisplayNameCode: code,
    destinyMemberships: [member(membershipId, code)],
});

beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_BUNGIE_PUBLIC_API_KEY', 'test-key');
});

describe('searchBungiePlayerClient', () => {
    it('returns the players and says when Bungie has more pages', async () => {
        bungieAnswers({ searchResults: [found('1', 1234)], page: 0, hasMore: true });
        const answer = await searchBungiePlayerClient('Skylark');
        expect(answer.players.map((player) => player.membershipId)).toEqual(['1']);
        expect(answer.hasMore).toBe(true);
    });

    it.each([{ hasMore: false }, {}])('has no more pages when Bungie answers %j', async (more) => {
        bungieAnswers({ searchResults: [found('1', 1234)], ...more });
        expect((await searchBungiePlayerClient('Skylark')).hasMore).toBe(false);
    });

    it('still says there are more pages when a partial code matched nobody on the first', async () => {
        bungieAnswers({ searchResults: [found('1', 1234)], hasMore: true });
        expect(await searchBungiePlayerClient('Skylark#99')).toEqual({ players: [], hasMore: true });
    });

    it('has one answer and no more pages for a full Bungie Name', async () => {
        bungieAnswers([member('1', 1234)]);
        const answer = await searchBungiePlayerClient('Skylark #1234');
        expect(answer.players.map((player) => player.membershipId)).toEqual(['1']);
        expect(answer.hasMore).toBe(false);
    });

    it('matches a partial code from its leading zeros', async () => {
        bungieAnswers({ searchResults: [found('1', 1234), found('2', 12)] });
        const { players } = await searchBungiePlayerClient('Skylark#00');
        expect(players.map((player) => player.membershipId)).toEqual(['2']);
    });

    it('asks for a full code with leading zeros as the number Bungie stores', async () => {
        bungieAnswers([member('2', 12)]);
        await searchBungiePlayerClient('Skylark#0012');
        const [, request] = vi.mocked(fetch).mock.calls[0];
        expect(JSON.parse(String(request?.body))).toEqual({ displayName: 'Skylark', displayNameCode: 12 });
    });

    it('answers nothing for a Base Name too short for Bungie', async () => {
        bungieAnswers({ searchResults: [found('1', 1234)], hasMore: true });
        expect(await searchBungiePlayerClient('Sk')).toEqual({ players: [], hasMore: false });
        expect((await searchBungiePlayerClient('Sky')).players).toHaveLength(1);
    });

    it('has no players and no more pages when Bungie answers with nothing in it', async () => {
        bungieAnswers(undefined);
        expect(await searchBungiePlayerClient('Skylark')).toEqual({ players: [], hasMore: false });
    });
});
