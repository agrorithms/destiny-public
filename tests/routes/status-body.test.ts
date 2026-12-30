import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/status/route';
import { generateMaintenanceSnapshots } from '@/lib/maintenance/snapshots';
import { updateMaintenanceState } from '@/lib/maintenance/state';
import { maintenanceStateFile, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { clearCrawlerSignals, setCrawlerSignal } from '../helpers/crawler-state';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { seedRunEndingAt } from '../helpers/seed';

/**
 * GET /api/status word for word: every field, its order, the HTTP status and the caching. Monitoring
 * outside this repo reads it, so a field added, dropped or renamed by accident should fail here.
 * What makes the verdict ok, degraded or maintenance is status.test.ts's.
 */

const NOW = Date.UTC(2026, 11, 28, 14, 3, 22);
const MINUTE = 60_000;
const ago = (seconds: number) => new Date(NOW - seconds * 1000);

const SHARED_CACHE = 'public, max-age=0, s-maxage=5, stale-while-revalidate=15';

/** The body while the database is open, every signal healthy and nothing recorded about maintenance. */
const HEALTHY = {
    crawlerRunning: true,
    crawlerStatus: 'running',
    secondsSinceHeartbeat: 12,
    secondsSinceSessionHeartbeat: 34,
    sessionWatchdogTrips: 0,
    sessionHeartbeatStale: false,
    secondsSinceScannerRaid: 56,
    scannerLagStale: false,
    scannerRunning: true,
    scannerStatus: 'available',
    bungieMaintenanceActive: false,
    bungieMaintenanceUntil: null as number | null,
    bungieMaintenanceRemainingMs: 0,
    isVacuuming: false,
    dbQuiesceActive: false,
    cleanupStatus: 'idle',
    cleanupStartedAt: null as number | null,
    cleanupFinishedAt: null as number | null,
    snapshotGeneratedAt: null as number | null,
    lastVacuumCompletedAt: null as number | null,
    status: 'ok',
    timestamp: NOW,
};

async function answer() {
    const response = await GET();
    return { http: response.status, cacheControl: response.headers.get('Cache-Control'), text: await response.text() };
}

function removeSnapshots(): void {
    fs.rmSync(path.join(path.dirname(maintenanceStateFile()), 'maintenance-snapshots'), { recursive: true, force: true });
}

beforeEach(() => {
    vi.stubEnv('SESSION_HEARTBEAT_STALE_SEC', undefined);
    vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    resetTestDb();
    resetMaintenanceState();
    removeSnapshots();
    setCrawlerSignal('heartbeat', ago(12));
    setCrawlerSignal('session_heartbeat', ago(34));
    testDb()
        .prepare("INSERT INTO crawler_state (key, value, updated_at) VALUES ('scanner_stats', ?, ?)")
        .run(
            JSON.stringify({ currentInstanceId: '77', totalScanned: 9, totalRaidsFound: 3, raidHitRate: '33%', uptimeSeconds: 60 }),
            ago(5).getTime() / 1000
        );
    seedRunEndingAt(ago(56).getTime() / 1000, { instanceId: '9001', source: 'scanner', completedBy: ['4611000000000001'] });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetMaintenanceState();
    removeSnapshots();
});

describe('with the database open', () => {
    it('answers ok, with the last pause and cleanup', async () => {
        updateMaintenanceState((state) => ({
            ...state,
            bungieMaintenanceUntil: NOW - 60 * MINUTE,
            cleanupStatus: 'succeeded',
            cleanupStartedAt: NOW - 66 * MINUTE,
            cleanupFinishedAt: NOW - 64 * MINUTE,
            snapshotGeneratedAt: NOW - 65 * MINUTE,
            lastVacuumCompletedAt: NOW - 64 * MINUTE,
        }));
        expect(await answer()).toEqual({
            http: 200,
            cacheControl: SHARED_CACHE,
            text: JSON.stringify({
                ...HEALTHY,
                bungieMaintenanceUntil: NOW - 60 * MINUTE,
                cleanupStatus: 'succeeded',
                cleanupStartedAt: NOW - 66 * MINUTE,
                cleanupFinishedAt: NOW - 64 * MINUTE,
                snapshotGeneratedAt: NOW - 65 * MINUTE,
                lastVacuumCompletedAt: NOW - 64 * MINUTE,
            }),
        });
    });

    it('answers degraded when the session loop is stale', async () => {
        setCrawlerSignal('session_heartbeat', ago(901));
        expect(await answer()).toEqual({
            http: 503,
            cacheControl: 'no-store',
            text: JSON.stringify({ ...HEALTHY, secondsSinceSessionHeartbeat: 901, sessionHeartbeatStale: true, status: 'degraded' }),
        });
    });

    it('answers maintenance during a pause', async () => {
        updateMaintenanceState((state) => ({ ...state, bungieMaintenanceUntil: NOW + 5 * MINUTE }));
        setCrawlerSignal('session_heartbeat', ago(5000));
        expect(await answer()).toEqual({
            http: 200,
            cacheControl: 'no-store',
            text: JSON.stringify({
                ...HEALTHY,
                secondsSinceSessionHeartbeat: 5000,
                bungieMaintenanceActive: true,
                bungieMaintenanceUntil: NOW + 5 * MINUTE,
                bungieMaintenanceRemainingMs: 5 * MINUTE,
                status: 'maintenance',
            }),
        });
    });
});

describe('with the database closed', () => {
    /** The maintenance half of the body, which is the current state and never the snapshot's. */
    const closing = {
        bungieMaintenanceActive: true,
        bungieMaintenanceUntil: NOW + 3 * MINUTE,
        bungieMaintenanceRemainingMs: 3 * MINUTE,
        isVacuuming: true,
        dbQuiesceActive: true,
        cleanupStatus: 'running',
        cleanupStartedAt: NOW - MINUTE,
        cleanupFinishedAt: null,
    };

    function startCleanup(): void {
        updateMaintenanceState((state) => ({
            ...state,
            bungieMaintenanceUntil: NOW + 3 * MINUTE,
            isVacuuming: true,
            cleanupStatus: 'running',
            cleanupStartedAt: NOW - MINUTE,
            snapshotGeneratedAt: NOW - 30_000,
            lastVacuumCompletedAt: NOW - 5000 * MINUTE,
        }));
    }

    it('answers from the snapshot, with the current maintenance state', async () => {
        generateMaintenanceSnapshots();
        startCleanup();
        expect(await withDbQuiesced(answer)).toEqual({
            http: 200,
            cacheControl: 'no-store',
            text: JSON.stringify({
                crawlerRunning: true,
                crawlerStatus: 'running',
                secondsSinceHeartbeat: 12,
                secondsSinceSessionHeartbeat: 34,
                sessionWatchdogTrips: 0,
                scannerRunning: true,
                scannerStatus: 'snapshot',
                ...closing,
                snapshotGeneratedAt: NOW,
                lastVacuumCompletedAt: NOW - 5000 * MINUTE,
                maintenanceSnapshot: true,
                status: 'maintenance',
                timestamp: NOW,
            }),
        });
    });

    it('answers without one when no snapshot was taken', async () => {
        startCleanup();
        expect(await withDbQuiesced(answer)).toEqual({
            http: 200,
            cacheControl: 'no-store',
            text: JSON.stringify({
                crawlerRunning: false,
                crawlerStatus: 'maintenance',
                secondsSinceHeartbeat: null,
                secondsSinceSessionHeartbeat: null,
                sessionWatchdogTrips: 0,
                scannerRunning: false,
                scannerStatus: 'maintenance',
                ...closing,
                snapshotGeneratedAt: NOW - 30_000,
                lastVacuumCompletedAt: NOW - 5000 * MINUTE,
                maintenanceSnapshot: true,
                status: 'maintenance',
                timestamp: NOW,
            }),
        });
    });
});

describe('SESSION_HEARTBEAT_STALE_SEC', () => {
    async function staleAt(setting: string | undefined, ageSeconds: number): Promise<boolean> {
        vi.stubEnv('SESSION_HEARTBEAT_STALE_SEC', setting);
        setCrawlerSignal('session_heartbeat', ago(ageSeconds));
        return JSON.parse((await answer()).text).sessionHeartbeatStale;
    }

    it.each([
        ['unset', undefined, 900],
        ['empty', '', 900],
        ['120', '120', 120],
        ['30, under the minimum', '30', 60],
        ['0', '0', 60],
        ['negative', '-5', 60],
    ])('%s: stale one second past the threshold, not at it', async (_name, setting, threshold) => {
        expect(await staleAt(setting, threshold)).toBe(false);
        expect(await staleAt(setting, threshold + 1)).toBe(true);
    });

    // BUG: a setting that isn't a number turns the check off, instead of falling back to 900.
    it('is never stale when the setting is not a number', async () => {
        expect(await staleAt('abc', 1_000_000)).toBe(false);
    });

    it('is not stale when no poll has ever completed', async () => {
        clearCrawlerSignals('session_heartbeat');
        expect(JSON.parse((await answer()).text).sessionHeartbeatStale).toBe(false);
    });
});
