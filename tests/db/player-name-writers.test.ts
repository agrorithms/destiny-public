import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bulkUpsertPlayers, searchPlayersByName, upsertPlayer } from '@/lib/db/queries';
import { prepareNameWrite } from '@/lib/db/search-names';
import type { PlayerInfo } from '@/lib/bungie/types';
import { bungieEnvelope, bungieError } from '../helpers/bungie-profile-builder';
import { resetTestDb, testDb } from '../helpers/db';
import { buildEntry, buildPGCR, buildRaidActivity, hoursAgo, NON_RAID_HASH } from '../helpers/pgcr-builder';
import { readScannerPosition, writeScannerPosition } from '../helpers/scanner-position';
import { runScript } from '../scripts/run-script';

/**
 * Every writer of a player's names has to leave the player searchable by them (#309): a writer that
 * forgot would store players nobody can find, with nothing failing. So each one is run for real, on
 * an answer from Bungie where it asks Bungie, and what is checked is what the search returns.
 */
const PLAYER = '4611686018490900001';
const SEED = '4611686018490900002';

/** The names Bungie sends. One left out is missing from the answer. */
interface Names { base?: string; code?: number; platform?: string; membershipType?: number }

const found = (name: string) => searchPlayersByName(name).map((row) => row.membershipId);

let nextInstance = 17_000_000_000;

/** A raid with the player in it, as Bungie reports it. */
function raidWith({ base, code, platform, membershipType }: Names, instanceId: string) {
    const entry = buildEntry({ membershipId: PLAYER, membershipType, bungieGlobalDisplayName: base ?? null, bungieGlobalDisplayNameCode: code ?? null, displayName: platform });
    if (platform === undefined) delete (entry.player.destinyUserInfo as { displayName?: string }).displayName;
    return buildPGCR({ instanceId, entries: [entry] });
}

/** `profile` answers GetProfile; any other PGCR than the ones given is a non-raid up to `lastId`. */
function stubBungie({ raids = {}, lastId = 0, userInfo = {}, characterIds = [], activities = [] }: {
    raids?: Record<string, unknown>;
    lastId?: number;
    userInfo?: object;
    characterIds?: string[];
    activities?: unknown[];
}): void {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        const instanceId = /\/PostGameCarnageReport\/(\d+)\//.exec(url)?.[1];
        if (instanceId) {
            if (raids[instanceId]) return Response.json(bungieEnvelope(raids[instanceId]));
            return Number(instanceId) <= lastId
                ? Response.json(bungieEnvelope(buildPGCR({ instanceId, activityHash: NON_RAID_HASH })))
                : bungieError(1653, 'DestinyPGCRNotFound');
        }
        if (url.includes('/Stats/Activities/')) return Response.json(bungieEnvelope({ activities }));
        if (url.includes('/Manifest/')) return Response.json(bungieEnvelope({}));
        if (/\/Profile\/\d+\//.test(url)) return Response.json(bungieEnvelope({ profile: { data: { userInfo, characterIds } } }));
        throw new Error(`Unexpected Bungie request in test: ${url}`);
    });
}

const WAIT = { timeout: 5000 };

const asPlayer = ({ base, code, platform }: Names) => ({
    membershipId: PLAYER, membershipType: 3, displayName: platform,
    bungieGlobalDisplayName: base, bungieGlobalDisplayNameCode: code,
}) as PlayerInfo;

async function scan(names: Names): Promise<void> {
    const position = nextInstance += 10_000;
    writeScannerPosition(BigInt(position));
    stubBungie({ raids: { [position + 1]: raidWith(names, String(position + 1)) }, lastId: position + 1 });
    vi.resetModules();
    const scanner = await import('@/lib/scanner');
    await scanner.startScanner({
        apiKeys: ['test-scanner-key'], requestsPerSecond: 10_000, batchSize: 2, workers: 1, pauseOnCatchupMs: 5, maxConsecutiveMisses: 2,
    });
    // The position moves on once the batch is stored, players included.
    await vi.waitFor(() => expect(readScannerPosition()).toBe(BigInt(position + 1)), WAIT);
    scanner.stopScanner();
    await vi.waitFor(() => expect(scanner.isScannerRunning()).toBe(false), WAIT);
}

async function discoverInBulk(names: Names): Promise<void> {
    const instanceId = String(nextInstance += 10_000);
    stubBungie({
        raids: { [instanceId]: raidWith(names, instanceId) },
        characterIds: ['1'],
        activities: [buildRaidActivity(instanceId, hoursAgo(2))],
    });
    const { runConcurrentDiscovery } = await import('@/lib/discovery/snowball-concurrent');
    await runConcurrentDiscovery([{ membershipId: SEED, membershipType: 3 }], { maxDepth: 1, maxPlayers: 10, hoursBack: 48, concurrency: 1 });
}

/** Its first half is bulk discovery, which finds nobody here; its own upsert is the backward scan's. */
async function runDiscoverScript(names: Names): Promise<void> {
    const position = nextInstance += 10_000;
    writeScannerPosition(BigInt(position));
    // It steps ahead by 1000, takes that for the present, and scans back from there.
    const present = position + 1000;
    stubBungie({ raids: { [present - 1]: raidWith(names, String(present - 1)) }, lastId: present });
    for (const [name, value] of Object.entries({
        SEED_PLAYERS: `${SEED}:3`, BUNGIE_DISCOVERY_API_KEY: 'test-discovery-key', DISCOVERY_REQUESTS_PER_SECOND: '10000',
        DISCOVERY_MAX_DEPTH: '1', DISCOVERY_MAX_PLAYERS: '10', DISCOVERY_CONCURRENCY: '1', DISCOVERY_HOURS_BACK: '48',
        DISCOVERY_BACKWARD_SCAN: 'true', DISCOVERY_BACKWARD_SCAN_MAX: '3', DISCOVERY_BACKWARD_SCAN_MAX_MISSES: '3',
    })) vi.stubEnv(name, value);
    const log = vi.spyOn(console, 'log');
    await runScript(() => import('../../scripts/discover'));
    // The last thing it does.
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('📂 SQLite database closed'), WAIT);
    log.mockRestore();
}

beforeEach(() => {
    resetTestDb();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe.each([
    ["the crawler's upsert", async (names: Names) => upsertPlayer(asPlayer(names))],
    ["the crawler's bulk upsert", async (names: Names) => bulkUpsertPlayers([asPlayer(names)])],
    ["the scanner's upsert", scan],
    ['bulk discovery', discoverInBulk],
    ['the discover script', runDiscoverScript],
])('%s', (_, write) => {
    it('leaves a new player searchable by both names', async () => {
        await write({ base: 'Skylark', code: 1234, platform: 'steamy' });
        expect(found('skylark')).toEqual([PLAYER]);
        expect(found('steamy')).toEqual([PLAYER]);
    });

    it('leaves a renamed player searchable by the new names and not the old ones', async () => {
        await write({ base: 'Skylark', code: 1234, platform: 'steamy' });
        await write({ base: 'Nightjar', code: 1234, platform: 'boxy' });
        expect(found('nightjar')).toEqual([PLAYER]);
        expect(found('boxy')).toEqual([PLAYER]);
        expect(found('skylark')).toEqual([]);
        expect(found('steamy')).toEqual([]);
    });

    it('leaves a player searchable by the Base Name they have, when an update comes without one', async () => {
        await write({ base: 'Skylark', code: 1234, platform: 'steamy' });
        await write({ platform: 'boxy' });
        expect(found('skylark')).toEqual([PLAYER]);
        expect(found('boxy')).toEqual([PLAYER]);
        expect(found('steamy')).toEqual([]);
    });
});

// The crawler's upsert is not among these: it stores the Platform Name it is given, missing or not.
describe.each([
    ["the scanner's upsert", scan],
    ['bulk discovery', discoverInBulk],
    ['the discover script', runDiscoverScript],
])('%s', (_, write) => {
    it('leaves a player searchable by both names they have, when an update comes with neither', async () => {
        await write({ base: 'Skylark', code: 1234, platform: 'steamy' });
        await write({});
        expect(found('skylark')).toEqual([PLAYER]);
        expect(found('steamy')).toEqual([PLAYER]);
    });
});

describe.each([
    ["the scanner's upsert", scan],
    ['bulk discovery', discoverInBulk],
])('%s', (_, write) => {
    it('stores the code, so the player is found by their full Bungie Name', async () => {
        await write({ base: 'Skylark', code: 1234, platform: 'steamy' });
        expect(found('skylark#1234')).toEqual([PLAYER]);
    });

    it('stores nobody from a platform the Tracker does not know', async () => {
        await write({ base: 'Skylark', code: 1234, membershipType: 254 });
        expect(found('skylark')).toEqual([]);
    });
});

describe('the search columns', () => {
    const stored = () => testDb().prepare('SELECT search_name, search_platform_name FROM players').all();

    it('hold the Platform Name only when it differs from the Base Name, ignoring case', () => {
        upsertPlayer(asPlayer({ base: 'Skylark', platform: 'SKYLARK' }));
        expect(stored()).toEqual([{ search_name: 'skylark', search_platform_name: null }]);
        upsertPlayer(asPlayer({ platform: 'Steamy' }));
        expect(stored()).toEqual([{ search_name: 'skylark', search_platform_name: 'steamy' }]);
    });

    it('are left alone when the player whose names are written is gone', () => {
        const rename = prepareNameWrite(testDb(), 'UPDATE players SET bungie_global_display_name = ? WHERE membership_id = ?');
        expect(() => rename('Skylark', PLAYER)).not.toThrow();
        expect(stored()).toEqual([]);
    });
});

/** It only updates players who have no code yet, so it has no new player to store. */
describe('the player-name backfill script', () => {
    async function runBackfill(userInfo: object, args?: string[]): Promise<void> {
        stubBungie({ userInfo });
        const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
        await runScript(() => import('../../scripts/backfill-player-names'), args);
        await vi.waitFor(() => expect(exit).toHaveBeenCalled(), WAIT);
        expect(exit.mock.calls).toEqual([[0]]);
    }

    it('leaves a player it gives a Base Name searchable by it straight away', async () => {
        upsertPlayer(asPlayer({ platform: 'steamy' }));
        await runBackfill({ displayName: 'steamy', bungieGlobalDisplayName: 'Skylark', bungieGlobalDisplayNameCode: 1234 });
        expect(found('skylark#1234')).toEqual([PLAYER]);
        expect(found('steamy')).toEqual([PLAYER]);
    });

    it('leaves a renamed player searchable by the new name and not the old one', async () => {
        upsertPlayer(asPlayer({ base: 'Skylark', platform: 'steamy' }));
        await runBackfill({ displayName: 'steamy', bungieGlobalDisplayName: 'Nightjar', bungieGlobalDisplayNameCode: 1234 });
        expect(found('nightjar')).toEqual([PLAYER]);
        expect(found('skylark')).toEqual([]);
        expect(found('steamy')).toEqual([PLAYER]);
    });

    it('leaves a player searchable by the name they have, when Bungie sends none', async () => {
        upsertPlayer(asPlayer({ base: 'Skylark', platform: 'steamy' }));
        await runBackfill({ displayName: 'steamy' });
        expect(found('skylark')).toEqual([PLAYER]);
        expect(found('steamy')).toEqual([PLAYER]);
    });

    describe('its two numbers', () => {
        const nameless = [PLAYER, '4611686018490900003', '4611686018490900004'];
        const storeNameless = () => {
            for (const membershipId of nameless) upsertPlayer({ ...asPlayer({ platform: 'steamy' }), membershipId });
        };
        const named = async (args: string[]) => {
            storeNameless();
            await runBackfill({ bungieGlobalDisplayName: 'Skylark', bungieGlobalDisplayNameCode: 1234 }, args);
            return found('skylark').length;
        };

        it('stop it after --limit players', async () => {
            expect(await named(['--limit', '2', '--concurrency', '1'])).toBe(2);
        });

        it('let it do everybody when neither is given', async () => {
            expect(await named([])).toBe(3);
        });

        // A typing mistake must not turn a small trial into a run over everybody.
        it.each([
            ['--limit', '0'], ['--limit', '-1'], ['--limit', 'abc'], ['--limit', '12abc'], ['--limit', '1.5'], ['--limit', ''],
            ['--limit', '--dry-run'], ['--limit'],
        ])('stop it before it does anything when --limit is no positive whole number: %s %s', async (...args) => {
            storeNameless();
            const players = () => testDb().prepare('SELECT * FROM players ORDER BY membership_id').all();
            const before = players();
            stubBungie({ userInfo: { bungieGlobalDisplayName: 'Skylark', bungieGlobalDisplayNameCode: 1234 } });
            const request = vi.fn(globalThis.fetch);
            vi.stubGlobal('fetch', request);
            const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
            const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

            await runScript(() => import('../../scripts/backfill-player-names'), args);
            await vi.waitFor(() => expect(exit).toHaveBeenCalled(), WAIT);

            expect(exit.mock.calls).toEqual([[1]]);
            expect(error).toHaveBeenCalledWith(expect.stringContaining('--limit'));
            expect(request).not.toHaveBeenCalled();
            expect(players()).toEqual(before);
        });

        it.each([
            ['--concurrency', 'abc'], ['--concurrency', '-1'], ['--concurrency', '0'], ['--concurrency'],
        ])('fall back to the default when --concurrency is no positive number: %s %s', async (...args) => {
            expect(await named(args)).toBe(3);
        });
    });
});
