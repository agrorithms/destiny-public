import type { MaintenanceState } from '@/lib/maintenance/state';
import type { SystemStats } from '@/lib/system-stats';

export interface AdminStats {
    stats: SystemStats | null;
    snapshotGeneratedAt: number | null;
    maintenance: MaintenanceState;
}

export function readAdminStats(): AdminStats {
    throw new Error('not written yet');
}
