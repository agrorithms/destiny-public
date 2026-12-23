import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/status/route';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { PAUSE_FIXED_SECONDS, PAUSE_GRACE_SECONDS, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { resetTestDb, testDb } from '../helpers/db';
import { nowSec, seedRun } from '../helpers/seed';

/**
 * GET /api/status's health verdict: the crawl heartbeat, the session heartbeat, and (ADR 0011)
 * Scanner Lag. Each per-signal test sets one signal stale or fresh and leaves the others healthy, so
 * the verdict can only have come from the signal under test. The cases that set every signal stale
 * during a pause or its grace are the exception, because an outage does that. Real SQLite, no mocks.
 */

function setState(key: string, ageSec: number): void {
    testDb()
        .prepare(
            `INSERT INTO crawler_state (key, value, updated_at) VALUES (?, 'x', ?)
             ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at`
        )
        .run(key, nowSec() - ageSec);
}

/** seedRun derives ended_at = period + activityDurationSeconds. */
const DURATION = 1800;

/** One scanner-stored raid that ended `lagSec` ago. */
function seedScannerRaid(lagSec: number): void {
    seedRun({
        instanceId: '9001',
        source: 'scanner',
        period: nowSec() - lagSec - DURATION,
        activityDurationSeconds: DURATION,
        completedBy: ['4611000000000001'],
    });
}

async function verdict() {
    const response = await GET();
    return {
        http: response.status,
        cacheControl: response.headers.get('Cache-Control'),
        body: await response.json(),
    };
}

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
    setState('heartbeat', 10);
    setState('session_heartbeat', 10);
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('Scanner Lag', () => {
    it('is degraded when the newest scanner raid ended longer ago than the default 900s', async () => {
        seedScannerRaid(1000);
        const { http, body } = await verdict();
        expect(http).toBe(503);
        expect(body.status).toBe('degraded');
        expect(body.scannerLagStale).toBe(true);
        expect(body.secondsSinceScannerRaid).toBeGreaterThanOrEqual(1000);
    });

    it('is ok when the newest scanner raid ended inside the threshold', async () => {
        seedScannerRaid(100);
        const { http, body } = await verdict();
        expect(http).toBe(200);
        expect(body.status).toBe('ok');
        expect(body.scannerLagStale).toBe(false);
    });

    it('is ok when the scanner has stored nothing (a fresh start)', async () => {
        const { http, body } = await verdict();
        expect(http).toBe(200);
        expect(body.status).toBe('ok');
        expect(body.secondsSinceScannerRaid).toBeNull();
        expect(body.scannerLagStale).toBe(false);
    });

    it('is not rescued by newer crawler rows', async () => {
        seedScannerRaid(1000);
        // A crawler raid that ended 100s ago, newer than the scanner's.
        seedRun({
            instanceId: '9002',
            source: 'crawler',
            period: nowSec() - 100 - DURATION,
            activityDurationSeconds: DURATION,
            completedBy: ['4611000000000002'],
        });
        expect((await verdict()).body.status).toBe('degraded');
    });

    it('treats a lag exactly at the threshold as ok and one second more as degraded', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
            setState('heartbeat', 10);
            setState('session_heartbeat', 10);
            seedScannerRaid(900);
            expect((await verdict()).body.status).toBe('ok');
            vi.setSystemTime(new Date('2026-11-24T12:00:01Z'));
            setState('heartbeat', 10);
            setState('session_heartbeat', 10);
            expect((await verdict()).body.status).toBe('degraded');
        } finally {
            vi.useRealTimers();
        }
    });

    it('honours SCANNER_LAG_THRESHOLD_SEC', async () => {
        seedScannerRaid(200);
        vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', '120');
        expect((await verdict()).body.status).toBe('degraded');
        vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', '5000');
        expect((await verdict()).body.status).toBe('ok');
    });

    // docs/env-vars.md says the threshold is floored at 60: a 45s lag under a configured 30s
    // threshold is still ok, because the check uses 60.
    it('floors SCANNER_LAG_THRESHOLD_SEC at 60', async () => {
        seedScannerRaid(45);
        vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', '30');
        expect((await verdict()).body.status).toBe('ok');
    });
});

describe('session heartbeat (unchanged by Scanner Lag)', () => {
    it('is degraded when the session heartbeat is older than 900s', async () => {
        setState('session_heartbeat', 1000);
        const { http, body } = await verdict();
        expect(http).toBe(503);
        expect(body.sessionHeartbeatStale).toBe(true);
    });

    it('is ok when the session heartbeat is fresh', async () => {
        const { http, body } = await verdict();
        expect(http).toBe(200);
        expect(body.sessionHeartbeatStale).toBe(false);
    });

    it('is ok when no poll has ever completed', async () => {
        testDb().prepare("DELETE FROM crawler_state WHERE key = 'session_heartbeat'").run();
        const { http, body } = await verdict();
        expect(http).toBe(200);
        expect(body.secondsSinceSessionHeartbeat).toBeNull();
    });
});

describe('crawl heartbeat (unchanged by Scanner Lag)', () => {
    it('is degraded when the crawl heartbeat is older than 5 minutes', async () => {
        setState('heartbeat', 400);
        expect((await verdict()).http).toBe(503);
    });
});

/**
 * An outage makes all three signals stale at once: no raids end, no poll completes, and the crawl
 * loop waits. None of that is a fault, so a Maintenance Pause must read as maintenance while it
 * lasts, and must not leave the site degraded the moment it ends. A worker that really hung still
 * has to show, one threshold after the pause.
 */
describe('Bungie maintenance', () => {
    const LONG_AGO = 5000;
    const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

    beforeEach(() => {
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
        vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
        vi.stubEnv('SESSION_HEARTBEAT_STALE_SEC', undefined);
        vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', undefined);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-22T17:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        ['the pause', 10],
        ['its grace', PAUSE_FIXED_SECONDS + 10],
    ])('reads maintenance, not degraded, during %s with every signal stale', async (_name, secondsIn) => {
        setState('heartbeat', LONG_AGO);
        setState('session_heartbeat', LONG_AGO);
        seedScannerRaid(LONG_AGO);
        recordBungieMaintenancePause('test');
        advance(secondsIn);

        const { http, cacheControl, body } = await verdict();
        expect(http).toBe(200);
        // A browser must not go on showing maintenance after the pause has ended.
        expect(cacheControl).toContain('no-store');
        expect(body).toMatchObject({
            status: 'maintenance',
            sessionHeartbeatStale: false,
            scannerLagStale: false,
            // The ages stay the real ones, for whoever is looking into the outage.
            secondsSinceHeartbeat: LONG_AGO + secondsIn,
            secondsSinceSessionHeartbeat: LONG_AGO + secondsIn,
            secondsSinceScannerRaid: LONG_AGO + secondsIn,
        });
    });

    // The one stale signal a pause can't reset: it has no age to count from the end of one.
    it('reads maintenance during a pause when the crawler has never started', async () => {
        testDb().prepare("DELETE FROM crawler_state WHERE key = 'heartbeat'").run();
        recordBungieMaintenancePause('test');
        const { http, body } = await verdict();
        expect(http).toBe(200);
        expect(body.status).toBe('maintenance');
    });

    describe.each([
        ['crawl heartbeat', 300, null, (ageSec: number) => setState('heartbeat', ageSec)],
        ['session heartbeat', 900, 'sessionHeartbeatStale', (ageSec: number) => setState('session_heartbeat', ageSec)],
        ['Scanner Lag', 900, 'scannerLagStale', seedScannerRaid],
    ] as const)('after a pause, the %s', (_name, threshold, flag, setLastSeen) => {
        async function verdictAfterPauseEnd(secondsSinceEnd: number) {
            recordBungieMaintenancePause('test');
            advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + secondsSinceEnd);
            setState('heartbeat', 10);
            setState('session_heartbeat', 10);
            setLastSeen(LONG_AGO);
            return verdict();
        }

        it(`is not degraded when the pause ended ${threshold}s ago`, async () => {
            const { http, cacheControl, body } = await verdictAfterPauseEnd(threshold);
            expect(http).toBe(200);
            // Back to the short cache healthy answers have always had.
            expect(cacheControl).toContain('s-maxage=');
            expect(body.status).toBe('ok');
            if (flag) expect(body[flag]).toBe(false);
        });

        it('is degraded when the pause ended a second longer ago than that', async () => {
            const { http, body } = await verdictAfterPauseEnd(threshold + 1);
            expect(http).toBe(503);
            expect(body.status).toBe('degraded');
            if (flag) expect(body[flag]).toBe(true);
        });
    });

    // A signal never seen has no age for the pause to shorten, so these read as they always have.
    it('leaves a crawler that never started degraded after a pause', async () => {
        testDb().prepare("DELETE FROM crawler_state WHERE key = 'heartbeat'").run();
        recordBungieMaintenancePause('test');
        advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + 10);
        setState('session_heartbeat', 10);
        expect((await verdict()).body.status).toBe('degraded');
    });

    it('leaves a missing session heartbeat and an unused scanner ok after a pause', async () => {
        testDb().prepare("DELETE FROM crawler_state WHERE key = 'session_heartbeat'").run();
        recordBungieMaintenancePause('test');
        advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + LONG_AGO);
        setState('heartbeat', 10);
        expect((await verdict()).body).toMatchObject({
            status: 'ok',
            secondsSinceSessionHeartbeat: null,
            secondsSinceScannerRaid: null,
        });
    });
});
