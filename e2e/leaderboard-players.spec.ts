import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/test-fixtures';

/**
 * The leaderboard's Players dropdown: that each choice asks the server for its fireteam size, and gets
 * a board back rather than an error. The API refuses a value the page doesn't offer
 * (tests/routes/leaderboard.test.ts), so an option that sent the wrong one would break the page.
 */

/** Each option, and the player filter its request must carry. Written out, not read from the page's list. */
const OPTIONS = [
    { label: 'Solo', exactPlayers: '1', maxPlayers: null },
    { label: 'Duo', exactPlayers: '2', maxPlayers: null },
    { label: 'Trio', exactPlayers: '3', maxPlayers: null },
    { label: 'Any Lowman', exactPlayers: null, maxPlayers: '3' },
    { label: 'All', exactPlayers: null, maxPlayers: null },
];

function playersSelect(page: Page): Locator {
    return page.getByRole('combobox', { name: 'Players', exact: true });
}

/** The leaderboard answer to a request with exactly these player filters. */
function answerFor(page: Page, { exactPlayers, maxPlayers }: (typeof OPTIONS)[number]) {
    return page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === '/api/leaderboard'
            && url.searchParams.get('exactPlayers') === exactPlayers
            && url.searchParams.get('maxPlayers') === maxPlayers;
    });
}

test.describe('the Players dropdown', () => {
    for (const path of ['/leaderboard', '/leaderboard?board=fastest']) {
        test(`sends each choice's fireteam size and shows the answer, on ${path}`, async ({ page }) => {
            await page.goto(path);
            const select = playersSelect(page);
            await expect(select.locator('option')).toHaveText(['All', 'Solo', 'Duo', 'Trio', 'Any Lowman']);

            for (const option of OPTIONS) {
                const answer = answerFor(page, option);
                await select.selectOption({ label: option.label });
                expect((await answer).status(), option.label).toBe(200);
                await expect(page.getByText('Error loading leaderboard')).toHaveCount(0);
                await expect(page.getByRole('heading', { level: 3, name: 'Vault of Glass' })).toBeVisible();
            }
        });
    }

    test('keeps the choice across a reload', async ({ page }) => {
        await page.goto('/leaderboard');
        // Answered before the reload, so the wait below can only match the reloaded page's own request.
        const beforeReload = answerFor(page, OPTIONS[3]);
        await playersSelect(page).selectOption({ label: 'Any Lowman' });
        await beforeReload;

        const afterReload = answerFor(page, OPTIONS[3]);
        await page.reload();

        expect((await afterReload).status()).toBe(200);
        await expect(playersSelect(page).locator('option:checked')).toHaveText('Any Lowman');
    });
});
