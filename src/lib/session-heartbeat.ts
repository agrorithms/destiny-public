import type { StatusStats } from './system-stats';

export function isSessionHeartbeatStale(
    stats: Pick<StatusStats, 'secondsSinceSessionHeartbeat' | 'bungieMaintenanceUntil'>
): boolean {
    throw new Error(`not written yet: ${Object.keys(stats).length}`);
}
