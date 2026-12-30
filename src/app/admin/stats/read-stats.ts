import { isDatabaseMaintenanceError } from '@/lib/db';
import { readAdminStatsSnapshot } from '@/lib/maintenance/snapshots';
import { readMaintenanceState, type MaintenanceState } from '@/lib/maintenance/state';
import { getMaintenanceFields, getSystemStats, type SystemStats } from '@/lib/system-stats';

export interface AdminStats {
    /** Null while the database is closed and there is no snapshot with figures in it. */
    stats: SystemStats | null;
    /** When `stats` were read, if they come from a snapshot; null when they are live. */
    snapshotGeneratedAt: number | null;
    /**
     * The state file as it is now, never the snapshot's. Kept apart from `stats`: it has the last
     * cleanup's error, which this page alone may show, and `SystemStats` feeds public answers.
     */
    maintenance: MaintenanceState;
}

/**
 * The snapshot's figures, with its maintenance fields brought up to date: it was taken before the
 * cleanup it is shown during. Snapshots saved before `secondsSinceScannerRaid` existed lack it.
 */
function fromSnapshot(snapshot: SystemStats): SystemStats {
    return {
        ...snapshot,
        ...getMaintenanceFields(),
        secondsSinceScannerRaid: snapshot.secondsSinceScannerRaid ?? null,
    };
}

export function readAdminStats(): AdminStats {
    try {
        return { stats: getSystemStats(), snapshotGeneratedAt: null, maintenance: readMaintenanceState() };
    } catch (error) {
        if (!isDatabaseMaintenanceError(error)) throw error;

        const snapshot = readAdminStatsSnapshot();
        const maintenance = readMaintenanceState();
        // A file can parse and still hold no figures, which is as good as no snapshot.
        if (!snapshot?.data) return { stats: null, snapshotGeneratedAt: null, maintenance };

        return { stats: fromSnapshot(snapshot.data), snapshotGeneratedAt: snapshot.snapshotGeneratedAt, maintenance };
    }
}
