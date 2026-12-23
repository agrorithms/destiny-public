/** The parts of a live-stats answer that say what kind of maintenance is under way. */
interface MaintenanceFlags {
    bungieMaintenanceActive?: boolean;
    dbQuiesceActive?: boolean;
    /** The route found the database closed. */
    maintenance?: boolean;
}

/**
 * What the site-wide banner says, or null for no banner. A Downtime Cleanup wins over Bungie's
 * maintenance when both are under way, because it is what limits the site.
 */
export function maintenanceBannerText(stats: MaintenanceFlags | null): string | null {
    if (stats?.dbQuiesceActive || stats?.maintenance) {
        return 'The site is briefly unavailable in places while the Tracker tidies its database.';
    }
    if (stats?.bungieMaintenanceActive) {
        return "Bungie's API is down for maintenance. No new data is being recorded until it's back.";
    }
    return null;
}
