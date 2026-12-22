import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { resetTestDb, testDb } from '../helpers/db';
import { MAINTENANCE_STATUSES, maintenanceResponse } from '../helpers/bungie-maintenance';
import { buildInactiveProfile, bungieEnvelope } from '../helpers/bungie-profile-builder';
import { buildPGCR, RAID_HASH } from '../helpers/pgcr-builder';
import { seedPlayer } from '../helpers/seed';

/**
 * What Bungie's maintenance does to a player the crawl loop is reading. On 2026-11-19 each of
 * 5,199 failed crawls counted as that player's own failure, and enough of those in a row
 * deactivate a player for good. Maintenance says nothing about the player, so it must count
 * as nothing; an ordinary failure still has to count.
 *
 * Driven through startCrawler with only `fetch` stubbed. setTimeout and Date are faked together,
 * so the five-minute pause runs in milliseconds. The crawler and its Bungie client keep run
 * state at module level, so every test imports a fresh copy.
 */

const PLAYER_ID = '4611686018488995001';
const INSTANCE_ID = '17000000001';
const SECOND = 1_000;
const PAUSE_SECONDS = 300;

const stateFile = path.join(path.dirname(process.env.RAID_TRACKER_DB_PATH!), 'maintenance-state.json');

/** The three Bungie calls one crawl makes, in order. */
type Call = 'character ids' | 'activity history' | 'PGCR';

let crawler: typeof import('@/lib/crawler');
let calls: Call[];

/** Answers a crawl that finds one raid, except that the first call of kind `failing` gets `failure`. */
function stubCrawl(failing: Call, failure: () => Response): void {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const url = String(input);
        const call: Call = url.includes('/PostGameCarnageReport/') ? 'PGCR'
            : url.includes('/Stats/Activities/') ? 'activity history'
                : 'character ids';
        calls.push(call);
        if (call === failing && calls.filter((c) => c === call).length === 1) return failure();
        return new Response(JSON.stringify(bungieEnvelope(answerFor(call))), { status: 200 });
    });
}

function answerFor(call: Call): unknown {
    if (call === 'character ids') return buildInactiveProfile({ membershipId: PLAYER_ID });
    if (call === 'PGCR') return buildPGCR({ instanceId: INSTANCE_ID, activityHash: RAID_HASH });
    return {
        activities: [{
            period: new Date(Date.now() - 3_600_000).toISOString(),
            activityDetails: { instanceId: INSTANCE_ID, referenceId: RAID_HASH, directorActivityHash: RAID_HASH },
            values: {},
        }],
    };
}

function player() {
    return testDb()
        .prepare('SELECT consecutive_failures, next_eligible_at, last_crawled_at, is_active FROM players WHERE membership_id = ?')
        .get(PLAYER_ID) as { consecutive_failures: number; next_eligible_at: number | null; last_crawled_at: number | null; is_active: number };
}

function startCrawlLoop(): Promise<void> {
    return crawler.startCrawler({ intervalMs: SECOND, maxPlayersPerCycle: 1, enableActiveSessionPolling: false });
}

beforeEach(async () => {
    fs.rmSync(stateFile, { force: true });
    resetTestDb();
    seedPlayer(PLAYER_ID, 'Crawled', 1);
    calls = [];
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.resetModules();
    crawler = await import('@/lib/crawler');
});

afterEach(() => {
    crawler.stopCrawler();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('a crawled player when Bungie answers maintenance', () => {
    const cases = MAINTENANCE_STATUSES.flatMap((status) =>
        (['character ids', 'activity history', 'PGCR'] as const).map((call) => ({ status, call })));

    it.each(cases)('has no failure recorded for a $call call answered on HTTP $status, and is crawled after the pause', async ({ status, call }) => {
        const before = player();
        stubCrawl(call, () => maintenanceResponse(status));

        await startCrawlLoop();
        await vi.advanceTimersByTimeAsync(SECOND);

        expect(getBungieMaintenanceStatus().active).toBe(true);
        expect(calls.at(-1)).toBe(call);
        expect(player()).toEqual(before);

        const askedBeforePause = calls.length;
        await vi.advanceTimersByTimeAsync((PAUSE_SECONDS - 2) * SECOND);
        expect(calls.length).toBe(askedBeforePause);
        expect(player()).toEqual(before);

        await vi.advanceTimersByTimeAsync(10 * SECOND);
        expect(calls.length).toBeGreaterThan(askedBeforePause);
        expect(player()).toMatchObject({ consecutive_failures: 0, next_eligible_at: null });
        expect(player().last_crawled_at).toBeGreaterThan(0);
    });
});

describe('a crawled player when Bungie fails in any other way', () => {
    const failures: Array<[string, () => Response]> = [
        ['an HTML 500', () => new Response('<html>Internal Server Error</html>', { status: 500 })],
        ['a timeout', () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }],
        ['a 500 with an unfamiliar Bungie error', () => new Response(
            JSON.stringify(bungieEnvelope(null, { ErrorCode: 1651, ErrorStatus: 'DestinyDirectBabelClientTimeout' })),
            { status: 500 }
        )],
    ];
    const cases = (['character ids', 'activity history'] as const).flatMap((call) =>
        failures.map(([name, failure]) => ({ call, name, failure })));

    // The PGCR call is left out: a PGCR that fails is skipped, and the crawl still counts as done.
    it.each(cases)('has one transient failure recorded for $name on the $call call, and nothing pauses', async ({ call, failure }) => {
        stubCrawl(call, failure);

        await startCrawlLoop();
        await vi.advanceTimersByTimeAsync(SECOND / 2);

        expect(player()).toMatchObject({ consecutive_failures: 1, is_active: 1 });
        expect(player().next_eligible_at).not.toBeNull();
        expect(getBungieMaintenanceStatus().active).toBe(false);
    });
});
