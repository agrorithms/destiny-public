import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBungieMaintenanceStatus, recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { maintenanceResponse, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { bungieEnvelope } from '../helpers/bungie-profile-builder';

/**
 * Which Bungie answers end a Maintenance Pause. Every request the Tracker makes goes through the
 * client, so the client is what notices Bungie is back, and it has to do it without costing
 * ordinary traffic anything.
 *
 * The crawler and the scanner are separate processes that share only the state file. Here the
 * client under test is a fresh copy of the module, and the pause is recorded by another copy, so
 * the two see each other's work only through that file, as they do on prod.
 */

const SECOND = 1_000;
const FIXED = 300 * SECOND;
const GRACE = 120 * SECOND;

const stateFile = path.join(path.dirname(process.env.RAID_TRACKER_DB_PATH!), 'maintenance-state.json');

let client: InstanceType<typeof import('@/lib/bungie/client').BungieClient>;

beforeEach(async () => {
    resetMaintenanceState();
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_CLEANUP_ENABLED', undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.resetModules();
    const { BungieClient } = await import('@/lib/bungie/client');
    client = new BungieClient('test-key', 1000);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

/** One request, answered with `answer`. Whether it succeeds is not what these tests are about. */
async function ask(answer: () => Response): Promise<void> {
    vi.stubGlobal('fetch', async () => answer());
    await client.getPGCR('17000000001').catch(() => undefined);
}

function envelope(ErrorCode: number, ErrorStatus: string, status = 200): Response {
    return new Response(JSON.stringify(bungieEnvelope({}, { ErrorCode, ErrorStatus })), { status });
}

const success = () => envelope(1, 'Success');
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const status = () => getBungieMaintenanceStatus();

/** Changes whenever the file is written, even with the same content: a write replaces the file. */
function stateFileIdentity(): unknown {
    const { ino, mtimeMs } = fs.statSync(stateFile);
    return { ino, mtimeMs, content: fs.readFileSync(stateFile, 'utf8') };
}

describe('an answer from Bungie in the grace', () => {
    beforeEach(() => {
        recordBungieMaintenancePause('another process');
        advance(FIXED + 10 * SECOND);
        expect(status().active).toBe(true);
    });

    it.each([
        ['a success', success],
        ['a PGCR not found', () => envelope(1653, 'DestinyPGCRNotFound')],
        ['a private player', () => envelope(1665, 'DestinyPrivacyRestriction')],
        ['a private player on a 500', () => envelope(1665, 'DestinyPrivacyRestriction', 500)],
        ['an unknown account', () => envelope(1601, 'DestinyAccountNotFound')],
        ['a game-server throttle on a 503', () => envelope(1672, 'DestinyThrottledByGameServer', 503)],
    ])('ends the pause at that moment when it is %s', async (_name, answer) => {
        const answeredAt = Date.now();
        const log = vi.spyOn(console, 'log');
        await ask(answer);

        expect(status()).toMatchObject({ active: false, until: answeredAt });

        // The end is when Bungie came back, so later answers must not move it.
        advance(5 * SECOND);
        await ask(success);
        expect(status().until).toBe(answeredAt);

        // The operator dates the end of an outage from this line in the worker's log.
        expect(log.mock.calls.flat().filter((line) => /maintenance pause over/i.test(String(line)))).toHaveLength(1);
    });

    // None of these is Bungie saying anything, good or bad: a gateway or the network is.
    it.each([
        ['an HTML 503', () => new Response('<html>Service Unavailable</html>', { status: 503 })],
        ['an HTML page on a 200', () => new Response('<html>Just a moment</html>', { status: 200 })],
        ['JSON with no Bungie code on a 502', () => new Response('{"error":"upstream"}', { status: 502 })],
        ['JSON with no Bungie code on a 200', () => new Response('{"error":"upstream"}', { status: 200 })],
        ['a timeout', () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }],
    ])('neither ends nor renews it when it is %s', async (_name, answer) => {
        const before = stateFileIdentity();
        await ask(answer);
        expect(stateFileIdentity()).toEqual(before);
        expect(status().active).toBe(true);
    });

    it.each([503, 200])('does not end it when it is maintenance again on HTTP %i', async (httpStatus) => {
        await ask(() => maintenanceResponse(httpStatus));
        expect(status().active).toBe(true);
    });

    it('still reaches the caller when the end cannot be written', async () => {
        // Both processes may write at the same moment as the grace begins, and one can lose. That
        // must not turn a good answer into a failed request.
        fs.mkdirSync(`${stateFile}.tmp`);
        try {
            const logged = vi.spyOn(console, 'error');
            vi.stubGlobal('fetch', async () => success());
            await expect(client.getPGCR('17000000001')).resolves.toMatchObject({ ErrorCode: 1 });
            expect(logged.mock.calls.flat().join()).toMatch(/could not record the end of the maintenance pause/i);
        } finally {
            fs.rmSync(`${stateFile}.tmp`, { recursive: true });
        }

        // Nor is the end lost for good: the next answer records it.
        advance(2 * SECOND);
        await ask(success);
        expect(status().active).toBe(false);
    });
});

describe('a proper answer outside the grace', () => {
    it('does not end the pause in its fixed period', async () => {
        // Requests already on their way when maintenance is met can still come back fine. One of
        // those must not cancel the pause that has just started.
        recordBungieMaintenancePause('another process');
        const before = stateFileIdentity();
        await ask(success);
        advance(FIXED - 1);
        await ask(success);

        expect(stateFileIdentity()).toEqual(before);
        expect(status()).toMatchObject({ active: true });
    });

    it('does not end a pause that another process renewed a moment ago', async () => {
        recordBungieMaintenancePause('another process');
        advance(FIXED - SECOND / 2);
        await ask(success);

        advance(SECOND / 2 + 100);
        recordBungieMaintenancePause('another process');
        const renewed = status().until;
        await ask(success);

        expect(status()).toMatchObject({ active: true, until: renewed });
    });

    it('notices a pause another process started within a second, and not on every request', async () => {
        // The scanner makes dozens of requests a second and the pause is in a file, so the client
        // looks once a second. A fixed period this short is what lets the test see the difference.
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', '100');
        await ask(success);
        recordBungieMaintenancePause('another process');

        advance(SECOND - 1);
        await ask(success);
        expect(status().active).toBe(true);

        advance(1);
        await ask(success);
        expect(status()).toMatchObject({ active: false, until: Date.now() });
    });

    it('writes nothing when there has never been a pause', async () => {
        for (let i = 0; i < 5; i++) {
            await ask(success);
            advance(SECOND);
        }
        expect(fs.existsSync(stateFile)).toBe(false);
    });

    it('writes nothing after a pause that ran out by itself, whose end stays its bound', async () => {
        recordBungieMaintenancePause('another process');
        const bound = Date.now() + FIXED + GRACE;
        advance(FIXED + GRACE);
        const before = stateFileIdentity();

        for (let i = 0; i < 5; i++) {
            await ask(success);
            advance(SECOND);
        }
        expect(stateFileIdentity()).toEqual(before);
        expect(status()).toMatchObject({ active: false, until: bound });
    });
});
