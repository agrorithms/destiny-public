import type { Locator, Page } from '@playwright/test';
import { RECENT_FINISHES, RECENT_FINISH_STATS, recentFinisher, removeRecentFinishes, seedRecentFinishes } from './support/seed-world';
import { expect, test } from './support/test-fixtures';
import { expectNoElementOverflow, expectNoOverflow } from './support/viewport';

/**
 * The homepage's Just Finished panel (#312): what a row shows, where its links go, five rows on a
 * phone, and a homepage that still works when the list can't be loaded.
 *
 * Which runs are listed, in what order, and who is named are tests/routes/recent-finishes.test.ts's.
 * The list loads once per visit here; refreshing is #313's and the messages #314's.
 *
 * Fixture namespace `95`: ten finishes, removed again afterwards, because finished runs count on the
 * leaderboards that later specs read.
 */
let seededAt: number;

test.beforeAll(async ({ request }) => {
    seededAt = seedRecentFinishes();
    // The server keeps its answer for 15 seconds, so one it gave before the seeding may still stand.
    await expect
        .poll(async () => (await (await request.get('/api/recent-finishes')).json()).finishes?.[0]?.instanceId, { timeout: 20_000 })
        .toBe(RECENT_FINISHES[0].instanceId);
});

test.afterAll(() => {
    removeRecentFinishes();
});

function panel(page: Page): Locator {
    return page.getByRole('region', { name: 'Just Finished' });
}

/** The panel's rows. A finisher's list item sits inside one, so only the outer list's own count. */
function rows(page: Page): Locator {
    return panel(page).getByRole('list', { name: 'Just Finished' }).locator('> li');
}

/** Opens the homepage with the browser's clock `seconds` after the seeding, so ages are exact. */
async function openHome(page: Page, seconds = 0): Promise<void> {
    await page.clock.setFixedTime((seededAt + seconds) * 1000);
    await page.goto('/');
}

test('a row says what was run, how long it took, when it ended and who finished it', async ({ page }) => {
    await openHome(page);
    await expect(rows(page)).toHaveCount(10);

    // A Master Full Clear, with a third member who left: not named, but in the totals.
    const master = rows(page).nth(0);
    await expect(master).toContainText('Vault of Glass');
    await expect(master.getByText('Master', { exact: true })).toBeVisible();
    await expect(master.getByText('Checkpoint', { exact: true })).toHaveCount(0);
    await expect(master).toContainText('Took 1:02:05');
    await expect(master).toContainText('ended 4m ago');
    await expect(master).toContainText(`${3 * RECENT_FINISH_STATS.kills} kills`);
    await expect(master).toContainText(`${3 * RECENT_FINISH_STATS.deaths} deaths`);
    await expect(master.getByRole('list', { name: 'Finished by' }).getByRole('listitem'))
        .toHaveText(['Recent95P1#9501', 'Recent95P2#0095']);

    // A Normal Checkpoint Run: the badge, and no Difficulty.
    const checkpoint = rows(page).nth(1);
    await expect(checkpoint).toContainText("Crota's End");
    await expect(checkpoint.getByText('Checkpoint', { exact: true })).toBeVisible();
    await expect(checkpoint.getByText(/Normal|Master|Epic/)).toHaveCount(0);
    await expect(checkpoint).toContainText('Took 12:34');

    await expect(rows(page).nth(2).getByText('Epic', { exact: true })).toBeVisible();
});

test('the age is worked out on the browser clock, and an end time still to come reads "just now"', async ({ page }) => {
    await openHome(page, 3600);
    await expect(rows(page).nth(0)).toContainText('ended 1h 4m ago');

    await openHome(page, -600);
    await expect(rows(page).nth(0)).toContainText('ended just now');
});

test('names link to profiles and the icon to raid.report, and nothing else is clickable', async ({ page }) => {
    await openHome(page);
    const row = rows(page).nth(0);
    const { membershipId, displayName } = recentFinisher(1);

    const report = row.getByRole('link', { name: 'Open this run on raid.report, opens in a new tab' });
    await expect(report).toHaveAttribute('href', `https://raid.report/pgcr/${RECENT_FINISHES[0].instanceId}`);
    await expect(report).toHaveAttribute('target', '_blank');
    await expect(report).toHaveAttribute('rel', 'noopener noreferrer');
    // Two finishers and the icon.
    await expect(row.getByRole('link')).toHaveCount(3);
    await expect(row.getByRole('button')).toHaveCount(0);

    await row.getByText('Vault of Glass', { exact: true }).click();
    await expect(page).toHaveURL('/');

    await row.getByRole('link', { name: displayName, exact: true }).click();
    await expect(page).toHaveURL(`/player/3/${membershipId}`);
});

test.describe('at phone width', () => {
    test.use({ viewport: { width: 360, height: 780 } });

    test('shows five rows, with full-length names whole and nothing overflowing', async ({ page }) => {
        await openHome(page);
        await expect(rows(page).filter({ visible: true })).toHaveCount(5);

        const names = rows(page).nth(4).getByRole('list', { name: 'Finished by' }).getByRole('listitem');
        await expect(names).toHaveText(RECENT_FINISHES[4].finishedBy.map((player) => recentFinisher(player).displayName));
        for (const name of await names.all()) await expectNoElementOverflow(name, 'a finisher\'s name');
        await expectNoOverflow(page);
    });
});

// Until #314 gives it a message, a panel with nothing to show is left out.
test.describe('when the list cannot be loaded', () => {
    for (const [failure, fail] of [
        ['an error answer', (page: Page) => page.route('**/api/recent-finishes', (route) => route.fulfill({ status: 500, json: { error: 'x' } }))],
        ['a lost request', (page: Page) => page.route('**/api/recent-finishes', (route) => route.abort())],
    ] as const) {
        test(`${failure} leaves the panel out and the rest of the homepage working`, async ({ page }) => {
            const errors: Error[] = [];
            page.on('pageerror', (error) => errors.push(error));
            await fail(page);
            const asked = page.waitForRequest('**/api/recent-finishes');
            await page.goto('/');
            await asked;

            await expect(page.getByText('Just Finished')).toHaveCount(0);
            await expect(page.getByRole('heading', { name: 'Destiny Farm Finder' })).toBeVisible();
            const main = page.getByRole('main');
            await expect(main.getByRole('link', { name: /^Active Sessions/ })).toHaveAttribute('href', '/active-sessions');
            await main.getByRole('link', { name: /^Leaderboard/ }).click();
            await expect(page).toHaveURL(/\/leaderboard/);
            expect(errors).toEqual([]);
        });
    }
});
