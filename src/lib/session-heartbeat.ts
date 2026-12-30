import { getSecondsSinceOrPauseEnd } from './maintenance/pause';
import type { StatusStats } from './system-stats';

/**
 * Whether the active-session loop has gone too long without completing a poll (ADR 0005): the one
 * rule for `/api/status` and the admin page's Sessions dot. Counted from the end of the last
 * Maintenance Pause when that is later, since no poll completes during one.
 *
 * The default of 15 min sits above one 10-min watchdog cycle, so a single trip doesn't flip the
 * verdict but a persistent hang does. Null (no poll has ever completed, e.g. a fresh start) is not
 * stale, to avoid false alarms during warm-up.
 */
export function isSessionHeartbeatStale(
    stats: Pick<StatusStats, 'secondsSinceSessionHeartbeat' | 'bungieMaintenanceUntil'>
): boolean {
    const thresholdSec = Math.max(60, parseInt(process.env.SESSION_HEARTBEAT_STALE_SEC || '900', 10));
    const seconds = getSecondsSinceOrPauseEnd(stats.secondsSinceSessionHeartbeat, stats.bungieMaintenanceUntil);
    return (seconds ?? 0) > thresholdSec;
}
