interface MaintenanceFlags {
    bungieMaintenanceActive?: boolean;
    dbQuiesceActive?: boolean;
    maintenance?: boolean;
}

export function maintenanceBannerText(stats: MaintenanceFlags | null): string | null {
    void stats;
    return null;
}
