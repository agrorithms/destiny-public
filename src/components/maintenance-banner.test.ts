import { describe, expect, it } from 'vitest';
import { maintenanceBannerText } from './maintenance-banner';

/**
 * The site-wide banner blamed Bungie for both kinds of maintenance, though Bungie may be fine
 * while the Tracker tidies its own database. These pin which message shows when; that it shows
 * at all is e2e/maintenance-banner.spec.ts's.
 */

const BUNGIE = "Bungie's API is down for maintenance. No new data is being recorded until it's back.";
const CLEANUP = 'The site is briefly unavailable in places while the Tracker tidies its database.';

describe('maintenanceBannerText', () => {
    it('blames Bungie during a Maintenance Pause', () => {
        expect(maintenanceBannerText({ bungieMaintenanceActive: true, dbQuiesceActive: false })).toBe(BUNGIE);
    });

    it('does not blame Bungie during a Downtime Cleanup', () => {
        expect(maintenanceBannerText({ bungieMaintenanceActive: false, dbQuiesceActive: true })).toBe(CLEANUP);
    });

    // The Downtime Cleanup is what limits the site, so it is the one worth explaining.
    it('gives the Downtime Cleanup when both hold', () => {
        expect(maintenanceBannerText({ bungieMaintenanceActive: true, dbQuiesceActive: true })).toBe(CLEANUP);
    });

    // The route found the database closed, then the cleanup ended before it read the flags.
    it('gives the Downtime Cleanup when only the database answer says so', () => {
        expect(
            maintenanceBannerText({ bungieMaintenanceActive: true, dbQuiesceActive: false, maintenance: true })
        ).toBe(CLEANUP);
    });

    it('says nothing when all is well, or before the first answer', () => {
        expect(maintenanceBannerText({ bungieMaintenanceActive: false, dbQuiesceActive: false })).toBeNull();
        expect(maintenanceBannerText(null)).toBeNull();
    });
});
