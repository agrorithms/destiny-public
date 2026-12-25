import type { Page } from '@playwright/test';
import { recordBungieMaintenancePause } from '../src/lib/bungie/maintenance';
import { resetMaintenanceState } from '../tests/helpers/bungie-maintenance';
import { withDbQuiesced } from '../tests/helpers/db-quiesce';
import { refreshSessions } from './support/active-sessions-page';
import { fireteamRow } from './support/fireteam-rows';
import { RAID_A, endFireteams, fireteamMemberName, seedFireteams } from './support/seed-world';
import { expect, test } from './support/test-fixtures';
import { expectNoOverflow } from './support/viewport';

/**
 * What a visitor sees while Bungie's API is down, and while the Tracker tidies its own database:
 * two different banners, and Active Sessions without the fireteams it can no longer check.
 *
 * Nothing is stubbed. The maintenance state is a file beside the e2e Tracker, which the server
 * reads and this process writes through the code the crawler uses. Which message wins when both
 * hold is src/components/maintenance-banner.test.ts's; the routes are tests/routes/'s.
 *
 * At phone width, because `npm run visual:check` sees only the Bungie banner, and only on the homepage.
 *
 * Fixture namespace `93`: one fireteam, ended again afterwards.
 */
const PREFIX = '93';
const LEADER = fireteamMemberName(PREFIX, 0, 0);

const BUNGIE_BANNER = "Bungie's API is down for maintenance. No new data is being recorded until it's back.";
const CLEANUP_BANNER = 'The site is briefly unavailable in places while the Tracker tidies its database.';
const SESSIONS_MESSAGE =
    "Bungie's API is down for maintenance, so live fireteams can't be checked. They'll be listed here again once it's back.";

test.use({ viewport: { width: 360, height: 780 } });

test.beforeAll(() => {
    seedFireteams({ count: 1, prefix: PREFIX, leaderSeat: 0 });
});

// Every later spec reads the same state file, so a failed test must not leave the site paused.
test.afterEach(() => {
    resetMaintenanceState();
});

test.afterAll(() => {
    endFireteams({ count: 1, prefix: PREFIX });
});

function fireteam(page: Page) {
    return fireteamRow(page.getByRole('region', { name: RAID_A.name }), LEADER);
}

test('during Bungie maintenance the banner says so and Active Sessions lists no fireteams, until it ends', async ({ page }) => {
    recordBungieMaintenancePause('e2e');
    await page.goto('/active-sessions');

    await expect(page.getByText(BUNGIE_BANNER, { exact: true })).toBeVisible();
    await expect(page.getByText(SESSIONS_MESSAGE, { exact: true })).toBeVisible();
    await expect(fireteam(page)).toHaveCount(0);
    await expect(page.getByText('No active raid sessions found')).toHaveCount(0);
    await expectNoOverflow(page);

    resetMaintenanceState();
    // The same fetch as the page's 30-second poll.
    await refreshSessions(page);
    await expect(fireteam(page)).toBeVisible();
    await expect(page.getByText(SESSIONS_MESSAGE, { exact: true })).toHaveCount(0);

    // The banner has its own poll; a reload asks at once. The nav strip draws from the same answer,
    // so wait for it, or a banner that is still to come would pass as one that is gone.
    await page.reload();
    await expect(page.getByTitle('View the leaderboard')).toBeVisible();
    await expect(fireteam(page)).toBeVisible();
    await expect(page.getByText(BUNGIE_BANNER, { exact: true })).toHaveCount(0);
});

test('during a Downtime Cleanup the banner blames the Tracker, not Bungie', async ({ page }) => {
    await withDbQuiesced(async () => {
        await page.goto('/active-sessions');

        await expect(page.getByText(CLEANUP_BANNER, { exact: true })).toBeVisible();
        await expect(page.getByText(/Bungie.*maintenance/)).toHaveCount(0);
        await expectNoOverflow(page);
    });
});
