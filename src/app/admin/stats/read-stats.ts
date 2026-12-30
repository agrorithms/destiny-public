import { getBungieMaintenanceStatus } from '@/lib/bungie/maintenance';
import { isDatabaseMaintenanceError } from '@/lib/db';
import { readAdminStatsSnapshot } from '@/lib/maintenance/snapshots';
import { readMaintenanceState, type MaintenanceState } from '@/lib/maintenance/state';
import { getSystemStats, type SystemStats } from '@/lib/system-stats';

export interface AdminStats {
    /** Null while the database is closed and no snapshot was taken. */
    stats: SystemStats | null;
    /** When `stats` were read, if they come from a snapshot; null when they are live. */
    snapshotGeneratedAt: number | null;
    /**
     * The state file as it is now, never the snapshot's. Kept apart from `stats`: it has the last
     * cleanup's error, which this page alone may show, and `SystemStats` feeds public answers.
     */
    maintenance: MaintenanceState;
}

/** The snapshot's figures, with its maintenance fields brought up to date: it was taken before the cleanup it is shown during. */
function withCurrentMaintenance(snapshot: SystemStats): SystemStats {
    const current = getBungieMaintenanceStatus();
    return {
        ...snapshot,
        bungieMaintenanceActive: current.active,
        bungieMaintenanceUntil: current.until,
        bungieMaintenanceRemainingMs: current.remainingMs,
        isVacuuming: current.isVacuuming,
        dbQuiesceActive: current.dbQuiesceActive,
        cleanupStatus: current.cleanupStatus,
        cleanupStartedAt: current.cleanupStartedAt,
        cleanupFinishedAt: current.cleanupFinishedAt,
        snapshotGeneratedAt: current.snapshotGeneratedAt,
        lastVacuumCompletedAt: current.lastVacuumCompletedAt,
    };
}

export function readAdminStats(): AdminStats {
    try {
        return { stats: getSystemStats(), snapshotGeneratedAt: null, maintenance: readMaintenanceState() };
    } catch (error) {
        if (!isDatabaseMaintenanceError(error)) throw error;

        const snapshot = readAdminStatsSnapshot();
        return {
            stats: snapshot && withCurrentMaintenance(snapshot.data),
            snapshotGeneratedAt: snapshot && snapshot.snapshotGeneratedAt,
            maintenance: readMaintenanceState(),
        };
    }
}
