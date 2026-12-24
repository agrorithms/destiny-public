import { expect, test } from './support/test-fixtures';
import { seedPlayer } from '../tests/helpers/seed';
import { drivePlayerSearch } from './support/player-search';

/**
 * The nav's player search (#308): the suggestions belong to the text in the box, whichever of
 * its two searches answers first, and Enter opens a player only when the choice is clear.
 *
 * The local search is the real endpoint over the seeded Tracker, held back by the spec; Bungie
 * is stubbed at the network. See support/player-search.ts.
 *
 * Fixture namespace 94: players only, no runs and no sessions, so no board, chart or
 * active-sessions spec can see them.
 */
const id = (n: number) => `46116860184894${String(n).padStart(5, '0')}`;

/** Three Tracked Players with one Base Name, so nothing but the code tells them apart. */
const SHARED = 'Shared94';
const SHARED_CODES = [9411, 9412, 9413];

test.beforeAll(async () => {
    SHARED_CODES.forEach((code, i) => seedPlayer(id(1 + i), SHARED, code));
});

test.describe('for a screen reader', () => {
    test('the box is a combobox, the players are its options and the highlighted one is its active descendant', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        await page.goto('/leaderboard');
        await expect(search.box).toHaveAttribute('aria-expanded', 'false');

        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(3);
        await expect(search.box).toHaveAttribute('aria-expanded', 'true');
        await expect(search.box).toHaveAttribute('aria-controls', await search.list.getAttribute('id') ?? 'no id');

        await search.box.press('ArrowDown');
        const selected = search.list.getByRole('option', { selected: true });
        await expect(selected).toHaveCount(1);
        expect(await search.highlighted()).toBe(await selected.textContent());

        await search.box.press('Escape');
        await expect(search.list).toHaveCount(0);
        await expect(search.box).toHaveAttribute('aria-expanded', 'false');
        expect(await search.highlighted()).toBeNull();
    });

    test('messages are in a status region', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold('Nobody94');
        await page.goto('/leaderboard');

        await search.box.fill('Nobody94');
        await expect(search.status).toHaveText('Searching…');

        await search.local.release('Nobody94');
        await expect(search.status).toHaveText('No players found');
    });
});
