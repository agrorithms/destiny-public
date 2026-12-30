import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAdminStats } from '@/app/admin/stats/read-stats';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { generateMaintenanceSnapshots, readAdminStatsSnapshot } from '@/lib/maintenance/snapshots';
import { updateMaintenanceState, writeSnapshot } from '@/lib/maintenance/state';
import { removeMaintenanceSnapshots, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { setCrawlerSignal } from '../helpers/crawler-state';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { seedPlayer } from '../helpers/seed';

/** What the admin page is drawn from: the live figures, or the last snapshot while the database is closed. */

const closed = () => withDbQuiesced(async () => readAdminStats());

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
    removeMaintenanceSnapshots();
    setCrawlerSignal('heartbeat', new Date(Date.now() - 10_000));
    seedPlayer('4611000000000001');
});

afterEach(() => {
    resetMaintenanceState();
    removeMaintenanceSnapshots();
});

it('reads the live figures and the current maintenance state while the database is open', () => {
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'failed', cleanupError: 'database is locked' }));

    const { stats, snapshotGeneratedAt, maintenance } = readAdminStats();
    expect(stats?.database.totalPlayers).toBe(1);
    expect(snapshotGeneratedAt).toBeNull();
    expect(maintenance).toMatchObject({ cleanupStatus: 'failed', cleanupError: 'database is locked' });
});

describe('while a cleanup has the database closed', () => {
    it("shows the snapshot's figures with the current maintenance state", async () => {
        const before = Date.now();
        generateMaintenanceSnapshots();
        // Everything after this point is newer than the snapshot.
        seedPlayer('4611000000000002');
        const { until } = recordBungieMaintenancePause('test');
        updateMaintenanceState((state) => ({
            ...state,
            isVacuuming: true,
            cleanupStatus: 'running',
            cleanupStartedAt: 1_000,
            lastVacuumCompletedAt: 2_000,
        }));

        const { stats, snapshotGeneratedAt, maintenance } = await closed();
        expect(stats?.database.totalPlayers).toBe(1);
        expect(stats?.crawlerRunning).toBe(true);
        expect(snapshotGeneratedAt).toBeGreaterThanOrEqual(before);
        expect(maintenance).toMatchObject({ bungieMaintenanceUntil: until, cleanupStatus: 'running', cleanupStartedAt: 1_000 });
        expect(stats).toMatchObject({
            bungieMaintenanceActive: true,
            bungieMaintenanceUntil: until,
            isVacuuming: true,
            dbQuiesceActive: true,
            cleanupStatus: 'running',
            cleanupStartedAt: 1_000,
            cleanupFinishedAt: null,
            lastVacuumCompletedAt: 2_000,
        });
        expect(stats?.bungieMaintenanceRemainingMs).toBeGreaterThan(0);
    });

    it("reads the newest scanned raid's age as missing from a snapshot saved before it was kept", async () => {
        generateMaintenanceSnapshots();
        const saved = readAdminStatsSnapshot()!;
        writeSnapshot('admin-stats', { ...saved, data: { ...saved.data, secondsSinceScannerRaid: undefined } });

        expect((await closed()).stats?.secondsSinceScannerRaid).toBeNull();
    });

    it('reads a snapshot file with no figures in it as no snapshot', async () => {
        writeSnapshot('admin-stats', { maintenanceSnapshot: true, snapshotGeneratedAt: 1_000 });

        const { stats, snapshotGeneratedAt, maintenance } = await closed();
        expect(stats).toBeNull();
        expect(snapshotGeneratedAt).toBeNull();
        expect(maintenance.dbQuiesceActive).toBe(true);
    });

    it('still has the maintenance state when no snapshot was taken', async () => {
        updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'running' }));

        const { stats, snapshotGeneratedAt, maintenance } = await closed();
        expect(stats).toBeNull();
        expect(snapshotGeneratedAt).toBeNull();
        expect(maintenance.cleanupStatus).toBe('running');
    });
});

it('does not pass any other database failure off as maintenance', () => {
    generateMaintenanceSnapshots();
    const db = testDb();
    db.exec('ALTER TABLE pgcr_players RENAME TO pgcr_players_away');
    try {
        expect(() => readAdminStats()).toThrow('no such table: pgcr_players');
    } finally {
        db.exec('ALTER TABLE pgcr_players_away RENAME TO pgcr_players');
    }
});
