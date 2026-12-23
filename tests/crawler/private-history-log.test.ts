import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { crawlPlayer, getRecentRaidActivities } from '@/lib/crawler/players';
import { updateCharacterIds } from '@/lib/db/queries';
import { resetTestDb } from '../helpers/db';
import { bungieEnvelope } from '../helpers/bungie-profile-builder';
import { seedPlayer } from '../helpers/seed';

/**
 * What the crawler logs for a player whose activity history is private. Private players are
 * routine, so the line should be Bungie's one sentence. A non-2xx error's message is the HTTP
 * status plus the whole JSON body, and that must not be what gets printed.
 */

const PLAYER_ID = '4611686018488995002';
const CHARACTER_ID = '2305843009300000001';
const SENTENCE = 'The user has chosen for this data to be private. No peeking!';

/** A field overridden with undefined is left out of the body. */
function stubPrivateHistory(status: number, overrides: { ErrorStatus?: string; Message?: string }): void {
    const body = {
        ...bungieEnvelope(null, { ErrorCode: 1665, ErrorStatus: 'DestinyPrivacyRestriction' }),
        ...overrides,
    };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
}

/** The lines logged for a private player, which all start with a lock. */
function privacyLines(log: { mock: { calls: unknown[][] } }): string[] {
    return log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('🔒'));
}

beforeEach(() => {
    resetTestDb();
    seedPlayer(PLAYER_ID, 'Private', 1);
    // Cached ids, so the only Bungie call a crawl makes is the activity history.
    updateCharacterIds(PLAYER_ID, [CHARACTER_ID]);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('a private activity history', () => {
    const readers = [
        {
            reader: 'the crawl',
            read: () => crawlPlayer({ membershipType: 3, membershipId: PLAYER_ID, displayName: 'Private#0001' }),
            fallback: 'Private activity history.',
        },
        {
            reader: 'discovery',
            read: () => getRecentRaidActivities(3, PLAYER_ID, CHARACTER_ID),
            fallback: SENTENCE,
        },
    ];

    it.each(readers.flatMap((r) => [500, 200].map((status) => ({ ...r, status }))))(
        'is logged by $reader as Bungie\'s sentence alone when it arrives on HTTP $status',
        async ({ read, status }) => {
            // Not the wording of either fallback, so the line can only have come from Bungie.
            stubPrivateHistory(status, { Message: 'No peeking at this one.' });
            const log = vi.spyOn(console, 'log').mockImplementation(() => {});

            await read();

            expect(privacyLines(log)).toEqual([`🔒 ${PLAYER_ID} : Bungie API Error - No peeking at this one.`]);
        }
    );

    it.each(readers.flatMap((r) => [500, 200].flatMap((status) => ['', undefined].map((message) => ({ ...r, status, message })))))(
        'is logged by $reader with our own wording when Bungie\'s sentence is $message on HTTP $status',
        async ({ read, fallback, status, message }) => {
            stubPrivateHistory(status, { Message: message });
            const log = vi.spyOn(console, 'log').mockImplementation(() => {});

            await read();

            expect(privacyLines(log)).toEqual([`🔒 ${PLAYER_ID} : Bungie API Error - ${fallback}`]);
        }
    );

    // Without ErrorStatus, the only sign of privacy is the code in the body.
    it.each(readers)('is logged by $reader the same way when the body has no ErrorStatus', async ({ read, fallback }) => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});

        stubPrivateHistory(500, { ErrorStatus: undefined, Message: 'No peeking at this one.' });
        await read();
        stubPrivateHistory(500, { ErrorStatus: undefined, Message: '' });
        await read();

        expect(privacyLines(log)).toEqual([
            `🔒 ${PLAYER_ID} : Bungie API Error - No peeking at this one.`,
            `🔒 ${PLAYER_ID} : Bungie API Error - ${fallback}`,
        ]);
    });
});
