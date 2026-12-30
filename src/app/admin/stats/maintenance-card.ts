import { getPauseRemainingMs } from '@/lib/maintenance/pause';
import type { MaintenanceState } from '@/lib/maintenance/state';
import { formatUtc } from './format';

export interface MaintenanceLine {
    label: string;
    value: string;
}

/** From the pause's end time: the stored `bungieMaintenanceActive` stays true after a pause is over. */
function describePause(state: MaintenanceState): string {
    if (state.bungieMaintenanceUntil === null) return 'none recorded';
    const end = formatUtc(state.bungieMaintenanceUntil, 'at an unknown time');
    return getPauseRemainingMs(state) > 0 ? `active until ${end}` : `ended ${end}`;
}

/** What the admin page's Maintenance card says, line by line. A new pause clears the cleanup's times, so either can be missing. */
export function describeMaintenance(state: MaintenanceState): MaintenanceLine[] {
    const lines = [
        { label: 'Maintenance Pause', value: describePause(state) },
        { label: 'Downtime Cleanup', value: state.cleanupStatus },
        { label: 'Cleanup started', value: formatUtc(state.cleanupStartedAt, 'not recorded') },
        { label: 'Cleanup finished', value: formatUtc(state.cleanupFinishedAt, 'not recorded') },
        { label: 'Last vacuum', value: formatUtc(state.lastVacuumCompletedAt, 'never') },
    ];
    if (state.cleanupStatus === 'failed' && state.cleanupError) {
        lines.push({ label: 'Cleanup error', value: state.cleanupError });
    }
    return lines;
}
