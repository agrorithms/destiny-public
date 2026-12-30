import type { MaintenanceState } from '@/lib/maintenance/state';

export interface MaintenanceLine {
    label: string;
    value: string;
}

export function describeMaintenance(state: MaintenanceState): MaintenanceLine[] {
    return [{ label: 'not written yet', value: String(state.version) }];
}
