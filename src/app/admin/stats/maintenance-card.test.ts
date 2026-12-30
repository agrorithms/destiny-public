import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MaintenanceState } from '@/lib/maintenance/state';
import { describeMaintenance } from './maintenance-card';

const NOW = Date.UTC(2026, 11, 28, 14, 0, 0);
const at = (time: string) => Date.parse(`2026-12-28T${time}Z`);

/** Nothing has ever happened: what the state file reads as before the first pause. */
const NOTHING_YET: MaintenanceState = {
    version: 1,
    bungieMaintenanceActive: false,
    bungieMaintenanceUntil: null,
    maintenanceEventStartedAt: null,
    cleanupEligibleAt: null,
    isVacuuming: false,
    dbQuiesceActive: false,
    cleanupStatus: 'idle',
    cleanupStartedAt: null,
    cleanupFinishedAt: null,
    cleanupError: null,
    lastVacuumCompletedAt: null,
    lastCleanupAttemptedEventId: null,
    lastCleanupEventId: null,
    snapshotGeneratedAt: null,
};

/** The card as `{ label: value }`. */
function card(state: Partial<MaintenanceState>): Record<string, string> {
    return Object.fromEntries(describeMaintenance({ ...NOTHING_YET, ...state }).map(({ label, value }) => [label, value]));
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});

afterEach(() => {
    vi.useRealTimers();
});

describe('describeMaintenance', () => {
    it('says so when nothing is recorded', () => {
        expect(describeMaintenance(NOTHING_YET)).toEqual([
            { label: 'Maintenance Pause', value: 'none recorded' },
            { label: 'Downtime Cleanup', value: 'idle' },
            { label: 'Cleanup started', value: 'not recorded' },
            { label: 'Cleanup finished', value: 'not recorded' },
            { label: 'Last vacuum', value: 'never' },
        ]);
    });

    it('says until when a pause is active', () => {
        expect(card({ bungieMaintenanceActive: true, bungieMaintenanceUntil: at('14:05:30') })).toMatchObject({
            'Maintenance Pause': 'active until 2026-12-28 14:05:30 UTC',
        });
    });

    // The state file goes on saying `bungieMaintenanceActive` after a pause; only its end time tells.
    it('says when the last pause ended', () => {
        expect(card({ bungieMaintenanceActive: true, bungieMaintenanceUntil: at('13:20:00') })).toMatchObject({
            'Maintenance Pause': 'ended 2026-12-28 13:20:00 UTC',
        });
    });

    it('gives a finished cleanup its times', () => {
        expect(card({
            cleanupStatus: 'succeeded',
            cleanupStartedAt: at('13:01:00'),
            cleanupFinishedAt: at('13:04:10'),
            lastVacuumCompletedAt: at('13:04:09'),
        })).toEqual({
            'Maintenance Pause': 'none recorded',
            'Downtime Cleanup': 'succeeded',
            'Cleanup started': '2026-12-28 13:01:00 UTC',
            'Cleanup finished': '2026-12-28 13:04:10 UTC',
            'Last vacuum': '2026-12-28 13:04:09 UTC',
        });
    });

    it('has no finishing time while a cleanup is running', () => {
        expect(card({ cleanupStatus: 'running', cleanupStartedAt: at('13:01:00') })).toMatchObject({
            'Downtime Cleanup': 'running',
            'Cleanup started': '2026-12-28 13:01:00 UTC',
            'Cleanup finished': 'not recorded',
        });
    });

    it('says why the last cleanup failed', () => {
        expect(card({
            cleanupStatus: 'failed',
            cleanupStartedAt: at('13:01:00'),
            cleanupFinishedAt: at('13:02:00'),
            cleanupError: 'database is locked',
        })).toMatchObject({
            'Downtime Cleanup': 'failed',
            'Cleanup finished': '2026-12-28 13:02:00 UTC',
            'Cleanup error': 'database is locked',
        });
    });

    it('leaves the error out unless the last cleanup failed', () => {
        expect(card({ cleanupStatus: 'running', cleanupError: 'database is locked' })).not.toHaveProperty('Cleanup error');
    });

    it('leaves the error out when a failure recorded none', () => {
        expect(card({ cleanupStatus: 'failed', cleanupError: null })).not.toHaveProperty('Cleanup error');
    });
});
