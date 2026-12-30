import { getDbStats, getCrawlerStatus, getNewestScannerRaidEndedAt } from './db/queries';
import { getDb } from './db';
import { getBungieMaintenanceStatus } from './bungie/maintenance';

export interface ScannerStats {
    isRunning: boolean;
    currentInstanceId: string;
    totalScanned: number;
    totalRaidsFound: number;
    raidHitRate: string;
    uptimeSeconds: number;
    secondsSinceUpdate: number;
}

export interface SystemStats {
    crawlerRunning: boolean;
    crawlerStatus: string;
    lastHeartbeat: string | null;
    secondsSinceHeartbeat: number | null;
    secondsSinceSessionHeartbeat: number | null;
    sessionWatchdogTrips: number;
    /** The plain age of the newest scanner-stored raid, null when there is none. For whether the scanner is behind, use `getScannerLag()`. */
    secondsSinceScannerRaid: number | null;
    bungieMaintenanceActive: boolean;
    bungieMaintenanceUntil: number | null;
    bungieMaintenanceRemainingMs: number;
    isVacuuming: boolean;
    dbQuiesceActive: boolean;
    cleanupStatus: string;
    cleanupStartedAt: number | null;
    cleanupFinishedAt: number | null;
    snapshotGeneratedAt: number | null;
    lastVacuumCompletedAt: number | null;
    scanner: ScannerStats | null;
    database: {
        totalPlayers: number;
        totalPGCRs: number;
        totalPGCRPlayers: number;
        activeSessions: number;
        oldestPGCR: string | null;
        newestPGCR: string | null;
    };
}

/**
 * Status fields without the database totals. `getDbStats()` runs four unfiltered
 * COUNT(*) scans over the (large) DB and synchronously blocks the event loop; the
 * public `/api/status` hot path never uses the totals, so it reads this leaner
 * shape instead. See getStatusStats below.
 */
export type StatusStats = Omit<SystemStats, 'database'>;

type MaintenanceFields = Pick<
    SystemStats,
    | 'bungieMaintenanceActive'
    | 'bungieMaintenanceUntil'
    | 'bungieMaintenanceRemainingMs'
    | 'isVacuuming'
    | 'dbQuiesceActive'
    | 'cleanupStatus'
    | 'cleanupStartedAt'
    | 'cleanupFinishedAt'
    | 'snapshotGeneratedAt'
    | 'lastVacuumCompletedAt'
>;

/**
 * The maintenance half of the stats, as it is now. It needs no database, so it can also bring a snapshot up to date.
 * `cleanupError` is left out on purpose: these fields feed public answers. The admin page reads it from the state file.
 */
export function getMaintenanceFields(): MaintenanceFields {
    const status = getBungieMaintenanceStatus();
    return {
        bungieMaintenanceActive: status.active,
        bungieMaintenanceUntil: status.until,
        bungieMaintenanceRemainingMs: status.remainingMs,
        isVacuuming: status.isVacuuming,
        dbQuiesceActive: status.dbQuiesceActive,
        cleanupStatus: status.cleanupStatus,
        cleanupStartedAt: status.cleanupStartedAt,
        cleanupFinishedAt: status.cleanupFinishedAt,
        snapshotGeneratedAt: status.snapshotGeneratedAt,
        lastVacuumCompletedAt: status.lastVacuumCompletedAt,
    };
}

export function getStatusStats(): StatusStats {
    const crawlerStatus = getCrawlerStatus();
    const maintenanceFields = getMaintenanceFields();

    const newestScannerRaid = getNewestScannerRaidEndedAt();
    const db = getDb();
    const scannerStatsRow = db.prepare(
        "SELECT value, updated_at FROM crawler_state WHERE key = 'scanner_stats'"
    ).get() as { value: string; updated_at: number } | undefined;

    let scannerStats: ScannerStats | null = null;
    if (scannerStatsRow) {
        try {
            const parsed = JSON.parse(scannerStatsRow.value) as Omit<ScannerStats, 'isRunning' | 'secondsSinceUpdate'>;
            const secondsSinceUpdate = Math.floor(Date.now() / 1000) - scannerStatsRow.updated_at;
            scannerStats = {
                ...parsed,
                isRunning: secondsSinceUpdate < 60,
                secondsSinceUpdate,
            };
        } catch {
            scannerStats = null;
        }
    }

    return {
        crawlerRunning: crawlerStatus.isRunning,
        crawlerStatus: crawlerStatus.status,
        lastHeartbeat: crawlerStatus.lastHeartbeat,
        secondsSinceHeartbeat: crawlerStatus.secondsSinceHeartbeat,
        secondsSinceSessionHeartbeat: crawlerStatus.secondsSinceSessionHeartbeat,
        sessionWatchdogTrips: crawlerStatus.sessionWatchdogTrips,
        secondsSinceScannerRaid:
            newestScannerRaid === null ? null : Math.floor(Date.now() / 1000) - newestScannerRaid,
        ...maintenanceFields,
        scanner: scannerStats,
    };
}

export function getSystemStats(): SystemStats {
    return {
        ...getStatusStats(),
        database: getDbStats(),
    };
}
