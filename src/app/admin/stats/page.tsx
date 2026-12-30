import { getScannerLag, isScannerBehind } from '@/lib/scanner-lag';
import { isSessionHeartbeatStale } from '@/lib/session-heartbeat';
import type { MaintenanceState } from '@/lib/maintenance/state';
import { formatSecondsAgo } from '@/lib/utils/helpers';
import { formatHeartbeat, formatUtc } from './format';
import { describeMaintenance } from './maintenance-card';
import { readAdminStats } from './read-stats';

export const dynamic = 'force-dynamic';

function formatDuration(seconds: number): string {
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${hours}h ${minutes}m`;
}

function MaintenanceCard({ maintenance }: { maintenance: MaintenanceState }) {
    return (
        <section aria-labelledby="maintenance-heading" className="ui-card p-4">
            <h2 id="maintenance-heading" className="text-lg font-semibold ui-text-primary mb-3">Maintenance</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                {/* A cleanup error can hold a long path, which has nowhere to wrap by itself. */}
                {describeMaintenance(maintenance).map(({ label, value }) => (
                    <div key={label} className="ui-text-secondary wrap-anywhere">{label}: <span className="ui-text-primary">{value}</span></div>
                ))}
            </div>
        </section>
    );
}

export default async function AdminStatsPage() {
    const { stats, snapshotGeneratedAt, maintenance } = readAdminStats();

    if (!stats) {
        return (
            <div className="max-w-5xl mx-auto px-4 py-8 space-y-6">
                <h1 className="text-3xl font-bold ui-text-primary">Admin Stats</h1>
                <div className="ui-card p-4 text-sm text-red-700 dark:text-red-400">
                    Database maintenance is in progress. Live admin stats are temporarily unavailable.
                </div>
                <MaintenanceCard maintenance={maintenance} />
            </div>
        );
    }

    // The same number and rule the crawler switches on, so the lag and the mode beside it always
    // agree: counted from the end of a Maintenance Pause when that is later, unlike the raw age.
    // The age is absent from snapshots saved before the field existed, hence the ?? null.
    const scannerLag = getScannerLag({ ...stats, secondsSinceScannerRaid: stats.secondsSinceScannerRaid ?? null });

    return (
        <div className="max-w-5xl mx-auto px-4 py-8 space-y-6">
            <h1 className="text-3xl font-bold ui-text-primary">Admin Stats</h1>

            {snapshotGeneratedAt !== null && (
                <div className="ui-card px-4 py-3 text-sm text-red-700 dark:text-red-400">
                    Database maintenance is in progress. Showing the last known admin stats snapshot
                    from {formatUtc(snapshotGeneratedAt, 'an unknown time')}.
                </div>
            )}

            <div className="ui-card px-4 py-3 text-sm ui-text-secondary">
                <div className="flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-2">
                        <span>Scanner</span>
                        <div
                            className={`w-2 h-2 shrink-0 rounded-full ${stats.scanner?.isRunning ? 'bg-blue-500 animate-pulse' : 'bg-red-500'
                                }`}
                        />
                        <span>{stats.scanner?.isRunning ? 'Running' : 'Stopped'}</span>
                    </div>
                    <span className="ui-text-subtle">|</span>
                    <div className="flex items-center gap-2">
                        <span>Crawler</span>
                        <div
                            className={`w-2 h-2 shrink-0 rounded-full ${stats.crawlerRunning ? 'bg-green-500 animate-pulse' : 'bg-red-500'
                                }`}
                        />
                        <span>
                            {stats.crawlerRunning
                                ? 'Running'
                                : stats.crawlerStatus === 'never_started'
                                    ? 'Never Started'
                                    : 'Stopped'}
                        </span>
                        <span className="ui-text-muted">({formatHeartbeat(stats.secondsSinceHeartbeat, stats.lastHeartbeat)})</span>
                    </div>
                    <span className="ui-text-subtle">|</span>
                    <div className="flex items-center gap-2">
                        <span>Sessions</span>
                        <div
                            className={`w-2 h-2 shrink-0 rounded-full ${isSessionHeartbeatStale(stats)
                                ? 'bg-red-500'
                                : 'bg-green-500 animate-pulse'
                                }`}
                        />
                        <span className="ui-text-muted">({formatSecondsAgo(stats.secondsSinceSessionHeartbeat)})</span>
                        {stats.sessionWatchdogTrips > 0 && (
                            <span className="ui-text-muted" title="Active-session poll watchdog trips (a poll abandoned for exceeding its time budget)">
                                ⚠️ {stats.sessionWatchdogTrips} watchdog {stats.sessionWatchdogTrips === 1 ? 'trip' : 'trips'}
                            </span>
                        )}
                    </div>
                </div>
            </div>

            <MaintenanceCard maintenance={maintenance} />

            <section className="ui-card p-4">
                <h2 className="text-lg font-semibold ui-text-primary mb-3">Database</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div className="ui-text-secondary">Players: <span className="ui-text-primary">{stats.database.totalPlayers.toLocaleString()}</span></div>
                    <div className="ui-text-secondary">PGCRs: <span className="ui-text-primary">{stats.database.totalPGCRs.toLocaleString()}</span></div>
                    <div className="ui-text-secondary">PGCR Entries: <span className="ui-text-primary">{stats.database.totalPGCRPlayers.toLocaleString()}</span></div>
                    <div className="ui-text-secondary">Active Sessions: <span className="ui-text-primary">{stats.database.activeSessions.toLocaleString()}</span></div>
                    <div className="ui-text-secondary">Oldest PGCR: <span className="ui-text-primary">{formatUtc(stats.database.oldestPGCR, 'N/A')}</span></div>
                    <div className="ui-text-secondary">Newest PGCR: <span className="ui-text-primary">{formatUtc(stats.database.newestPGCR, 'N/A')}</span></div>
                </div>
            </section>

            <section className="ui-card p-4">
                <h2 className="text-lg font-semibold ui-text-primary mb-3">Scanner</h2>
                <div className="text-sm ui-text-secondary mb-3">
                    Scanner Lag: <span className="ui-text-primary">{scannerLag.seconds === null ? 'none stored yet' : formatDuration(scannerLag.seconds)}</span>
                    {' · '}History Crawl: <span className="ui-text-primary">{isScannerBehind(scannerLag) ? 'full rate' : 'trickle'}</span>
                </div>
                {stats.scanner ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div className="ui-text-secondary">Status: <span className="ui-text-primary">{stats.scanner.isRunning ? 'Running' : 'Stopped'}</span></div>
                        <div className="ui-text-secondary">Position: <span className="ui-text-primary">{stats.scanner.currentInstanceId}</span></div>
                        <div className="ui-text-secondary">Total Scanned: <span className="ui-text-primary">{stats.scanner.totalScanned.toLocaleString()}</span></div>
                        <div className="ui-text-secondary">Raids Found: <span className="ui-text-primary">{stats.scanner.totalRaidsFound.toLocaleString()}</span></div>
                        <div className="ui-text-secondary">Hit Rate: <span className="ui-text-primary">{stats.scanner.raidHitRate}</span></div>
                        <div className="ui-text-secondary">Uptime: <span className="ui-text-primary">{formatDuration(stats.scanner.uptimeSeconds)}</span></div>
                        <div className="ui-text-secondary">Last Update: <span className="ui-text-primary">{formatSecondsAgo(stats.scanner.secondsSinceUpdate)}</span></div>
                    </div>
                ) : (
                    <p className="text-sm ui-text-secondary">Scanner stats not available yet.</p>
                )}
            </section>
        </div>
    );
}
