import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/test-fixtures';
import { upsertPlayer } from '../src/lib/db/queries';
import { seedPlayer } from '../tests/helpers/seed';
import { drivePlayerSearch, recordSearchTimes, type PlayerSearchDriver } from './support/player-search';
import { boxOf, expectNoElementOverflow, expectNoOverflow } from './support/viewport';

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
/** Somebody only Bungie knows, with the same Base Name again. */
const SHARED_UNTRACKED = { membershipId: id(9), name: SHARED, code: 9414 };

/** One Tracked Player nobody shares a Base Name with. */
const TARGET = { membershipId: id(10), name: 'Target94', code: 9401 };
const TARGET_NAME = 'Target94#9401';

/** Two Tracked Players whose names part ways after `Narrow94`. */
const NARROW_ONE = { membershipId: id(11), name: 'Narrow94One', code: 9421 };
const NARROW_TWO = { membershipId: id(12), name: 'Narrow94Two', code: 9422 };

/** More players than the list shows at once; the search returns ten. */
const SCROLL = 'Scroll94';

/** As long as a Base Name gets, in the widest letter, and a longer Platform Name. */
const WIDE = 'W'.repeat(24) + '94';
const WIDE_PLATFORM = 'W'.repeat(60);

test.beforeAll(async () => {
    SHARED_CODES.forEach((code, i) => seedPlayer(id(1 + i), SHARED, code));
    for (const { membershipId, name, code } of [TARGET, NARROW_ONE, NARROW_TWO]) seedPlayer(membershipId, name, code);
    for (let i = 0; i < 12; i++) seedPlayer(id(20 + i), `${SCROLL}${String.fromCharCode(65 + i)}`, 9440 + i);
    upsertPlayer({
        membershipId: id(40), membershipType: 3, displayName: WIDE_PLATFORM,
        bungieGlobalDisplayName: WIDE, bungieGlobalDisplayNameCode: 9460,
    });
});

const START = '/leaderboard';
const profileOf = (membershipId: string) => new RegExp(`/player/3/${membershipId}$`);

function expectStillAtStart(page: Page): void {
    expect(new URL(page.url()).pathname).toBe(START);
}

/** Long enough for React to have shown an answer that has just arrived. */
async function nextPaint(page: Page): Promise<void> {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

/** The text's contrast with the background behind it, painted first because colours may be oklch. */
async function contrastOf(text: Locator): Promise<number> {
    return text.evaluate((element) => {
        const luminance = (color: string) => {
            const context = document.createElement('canvas').getContext('2d')!;
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((byte) => {
                const channel = byte / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        let behind: Element = element;
        while (getComputedStyle(behind).backgroundColor === 'rgba(0, 0, 0, 0)' && behind.parentElement) behind = behind.parentElement;
        const [dark, light] = [
            luminance(getComputedStyle(element).color),
            luminance(getComputedStyle(behind).backgroundColor),
        ].sort((a, b) => a - b);
        return (light + 0.05) / (dark + 0.05);
    });
}

test.describe('for a screen reader', () => {
    test('the box is a combobox, the players are its options and the highlighted one is its active descendant', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        await search.open(START);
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
        await search.open(START);

        await search.box.fill('Nobody94');
        await expect(search.status).toHaveText('Searching…');

        await search.local.release('Nobody94');
        await expect(search.status).toHaveText('No players found');
    });
});

test.describe('the suggestions', () => {
    test('a Tracked Player is found by the start of their name, though Bungie answers first and knows nobody', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold('Narrow94O');
        search.bungie.hold('Narrow94O');
        await search.open(START);

        await search.box.fill('Narrow94O');
        await search.bungie.release('Narrow94O');
        await search.local.release('Narrow94O');
        await expect(search.rows).toHaveCount(1);
        await expect(search.row('Narrow94One#9421')).toBeVisible();
    });

    for (const first of ['local', 'bungie'] as const) {
        test(`finishing a name leaves only the players who match it, with ${first} answering first`, async ({ page }) => {
            const search = await drivePlayerSearch(page);
            search.bungie.answer('Narrow94One', { players: [NARROW_ONE] });
            search.local.hold('Narrow94One');
            search.bungie.hold('Narrow94One');
            search.bungie.hold('Narrow94');
            await search.open(START);

            await search.box.fill('Narrow94');
            await search.bungie.release('Narrow94');
            await expect(search.rows).toHaveCount(2);

            await search.box.fill('Narrow94One');
            await expect.poll(() => search.bungie.asked).toContain('Narrow94One');
            await search[first].release('Narrow94One');
            await search[first === 'local' ? 'bungie' : 'local'].release('Narrow94One');
            await expect(search.rows).toHaveCount(1);
            await expect(search.row('Narrow94One#9421')).toBeVisible();
        });
    }

    test('rows that no longer match go at once, before either search answers', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        for (const text of ['Narrow94Two', 'Narrow94Twofold']) {
            search.local.hold(text);
            search.bungie.hold(text);
        }
        await search.open(START);
        await search.box.fill('Narrow94');
        await expect(search.rows).toHaveCount(2);

        await search.box.fill('Narrow94Two');
        await expect.poll(() => search.local.asked).toContain('Narrow94Two');
        await expect(search.rows).toHaveCount(1);
        await expect(search.row('Narrow94Two#9422')).toBeVisible();

        await search.box.fill('Narrow94Twofold');
        await expect(search.rows).toHaveCount(0);
        await expect(search.status).toHaveText('Searching…');
    });

    test('an exact match for earlier text does not stop the next text from asking Bungie', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold('Target94');
        await search.open(START);
        await search.box.fill(TARGET_NAME);
        await expect(search.row(TARGET_NAME)).toBeVisible();

        await search.box.fill('Target94');
        await expect.poll(() => search.bungie.asked).toContain('Target94');
    });

    test('the list ends by saying Bungie has more players, only when it has', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(SHARED, { players: [SHARED_UNTRACKED], hasMore: true });
        search.bungie.answer('Narrow94', { players: [], hasMore: false });
        await search.open(START);

        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(4);
        await expect(search.status).toHaveText('More players on Bungie. Keep typing or add the #code.');

        await search.box.fill('Narrow94');
        await expect(search.rows).toHaveCount(2);
        await expect(search.status).toHaveText('');
    });

    test('nobody is said to be found only once Bungie has answered too', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold('Nobody94');
        search.bungie.hold('Nobody94');
        await search.open(START);

        await search.box.fill('Nobody94');
        await search.local.release('Nobody94');
        await expect.poll(() => search.bungie.asked).toContain('Nobody94');
        await expect(search.status).toHaveText('Searching…');

        await search.bungie.release('Nobody94');
        await expect(search.status).toHaveText('No players found');
    });

    test('one search failing leaves the other one usable', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(TARGET.name, { fails: true });
        search.local.fail(SHARED);
        search.bungie.answer(SHARED, { players: [SHARED_UNTRACKED] });
        await search.open(START);

        await search.box.fill(TARGET.name);
        await expect(search.row(TARGET_NAME)).toBeVisible();
        await expect(search.status).toHaveText('Bungie API is under maintenance.');

        await search.box.fill(SHARED);
        await expect(search.row('Shared94#9414')).toBeVisible();
        await expect(search.status).toHaveText('');
    });

    test('the Tracker is asked 150 ms after the last keystroke, and Bungie after 700 ms', async ({ page }) => {
        await page.clock.install();
        const sentAt = await recordSearchTimes(page);
        const search = await drivePlayerSearch(page);
        await search.open(START);

        // From here the page's clock moves only when it is told to.
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
        await search.box.pressSequentially('Narrow9');
        await page.clock.runFor(100);
        await search.box.press('4');
        const lastKeystroke = await page.evaluate(() => Date.now());
        await page.clock.runFor(1000);

        await expect.poll(sentAt).toHaveLength(2);
        expect(await sentAt()).toEqual([
            { to: 'tracker', at: lastKeystroke + 150 },
            { to: 'bungie', at: lastKeystroke + 700 },
        ]);
    });

    test('a code of five digits or more finds nobody, without asking Bungie', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(TARGET.name, { players: [TARGET], hasMore: true });
        await page.clock.install();
        await search.open(START);
        await search.box.fill('Target94#94011');
        await expect(search.status).toHaveText('No players found');

        // Past the pause after which Bungie would have been asked.
        await page.clock.runFor(1000);
        await nextPaint(page);
        await expect(search.status).toHaveText('No players found');
        expect(search.bungie.asked).toEqual([]);
    });
});

test.describe('Enter', () => {
    test('opens a player named with a space before the #', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        await search.open(START);
        await search.box.fill('Target94 #9401');
        await expect(search.row(TARGET_NAME)).toBeVisible();
        await search.box.press('Enter');
        await expect(page).toHaveURL(profileOf(TARGET.membershipId));
    });

    test('pressed soon after changing the text opens the player typed, not one from the previous list', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold(TARGET.name);
        await search.open(START);
        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(3);

        await search.box.fill(TARGET.name);
        await search.box.press('Enter');
        await search.local.release(TARGET.name);
        await expect(page).toHaveURL(/\/player\//);
        await expect(page).toHaveURL(profileOf(TARGET.membershipId));
    });

    test('opens nobody for a Base Name several players share, even with the pointer on one', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.hold(SHARED);
        await search.open(START);
        await search.box.fill(SHARED);
        await search.bungie.release(SHARED);
        await expect(search.rows).toHaveCount(3);
        await search.rows.nth(1).hover();

        await search.box.press('Enter');
        // The down arrow still works on the open list, so Enter left everything where it was.
        await search.box.press('ArrowDown');
        await expect(search.rows).toHaveCount(3);
        await expect.poll(search.highlighted).toContain('Shared94#');
        expectStillAtStart(page);
    });

    for (const [how, press] of [
        ['Enter', (search: PlayerSearchDriver) => search.box.press('Enter')],
        ['the Search button', (search: PlayerSearchDriver) => search.button.click()],
    ] as const) {
        test(`${how} before the results arrive opens the player named, once found`, async ({ page }) => {
            const search = await drivePlayerSearch(page);
            search.local.hold(TARGET_NAME);
            search.bungie.hold(TARGET_NAME);
            await search.open(START);
            await search.box.fill(TARGET_NAME);
            await press(search);
            await expect.poll(() => search.local.asked).toContain(TARGET_NAME);
            expectStillAtStart(page);

            await search.local.release(TARGET_NAME);
            await expect(page).toHaveURL(profileOf(TARGET.membershipId));
        });
    }

    test('is cancelled by typing', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.local.hold(TARGET_NAME);
        search.bungie.hold(TARGET.name);
        await search.open(START);
        await search.box.fill(TARGET_NAME);
        await search.box.press('Enter');
        await expect.poll(() => search.local.asked).toContain(TARGET_NAME);

        // One result from both searches: an Enter still remembered would open it.
        await search.box.fill('Target94#940');
        await search.bungie.release(TARGET.name);
        await expect(search.row(TARGET_NAME)).toBeVisible();
        await expect(search.status).toHaveText('');
        await expect(search.box).toHaveValue('Target94#940');
        expectStillAtStart(page);
    });

    for (const [how, leave] of [
        ['Escape', async (page: Page) => page.keyboard.press('Escape')],
        ['clicking elsewhere', async (page: Page) => page.getByRole('heading', { level: 1 }).click()],
        ['tabbing out', async (page: Page) => { await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); }],
    ] as const) {
        test(`is cancelled by ${how}`, async ({ page }) => {
            const search = await drivePlayerSearch(page);
            search.local.hold(TARGET_NAME);
            await search.open(START);
            await search.box.fill(TARGET_NAME);
            await search.box.press('Enter');
            await expect.poll(() => search.local.asked).toContain(TARGET_NAME);
            await leave(page);
            await expect(search.box).toHaveAttribute('aria-expanded', 'false');
            await expect(search.status).toHaveText('');

            await search.local.release(TARGET_NAME);
            await search.box.focus();
            await search.box.press('ArrowDown');
            await expect(search.row(TARGET_NAME)).toBeVisible();
            expectStillAtStart(page);
        });
    }

    test('is cancelled by an arrow key: the row arrowed to opens on a new Enter, not on the next answer', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.hold(SHARED);
        await search.open(START);
        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(3);
        await expect.poll(() => search.bungie.asked).toContain(SHARED);

        await search.box.press('Enter');
        await search.box.press('ArrowDown');
        await expect.poll(search.highlighted).toContain('Shared94#');
        await search.bungie.release(SHARED);
        await nextPaint(page);
        await expect(search.status).toHaveText('');
        await expect(search.box).toHaveValue(SHARED);
        await expect(search.rows).toHaveCount(3);

        await search.box.press('Enter');
        await expect(page).toHaveURL(/\/player\//);
    });
});

test.describe('the list', () => {
    test('highlights nobody by itself, and keeps the highlight on the same player as results arrive', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(SHARED, { players: [SHARED_UNTRACKED] });
        search.bungie.hold(SHARED);
        await search.open(START);
        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(3);
        expect(await search.highlighted()).toBeNull();
        await expect(search.list.getByRole('option', { selected: true })).toHaveCount(0);

        await search.box.press('ArrowDown');
        await search.box.press('ArrowDown');
        await expect.poll(search.highlighted).toContain('Shared94#');
        const chosen = await search.highlighted();

        await search.bungie.release(SHARED);
        await expect(search.rows).toHaveCount(4);
        await expect(search.rows.nth(3)).toContainText('Shared94#9414');
        expect(await search.highlighted()).toBe(chosen);
    });

    test('stays closed after Escape until the down arrow or typing', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(SHARED, { players: [SHARED_UNTRACKED] });
        search.bungie.hold(SHARED);
        await search.open(START);
        await search.box.fill(SHARED);
        await expect(search.rows).toHaveCount(3);
        await expect.poll(() => search.bungie.asked).toContain(SHARED);

        await search.box.press('Escape');
        await expect(search.list).toHaveCount(0);
        await search.bungie.release(SHARED);
        await nextPaint(page);
        await expect(search.list).toHaveCount(0);

        // Bungie's row is in the reopened list, so its answer had arrived while it was closed.
        await search.box.press('ArrowDown');
        await expect(search.rows).toHaveCount(4);

        await search.box.press('Escape');
        await expect(search.list).toHaveCount(0);
        await search.box.fill('Shared94#941');
        await expect(search.rows).toHaveCount(4);
    });

    test('opening a player clears the box and closes the list, and a late answer changes nothing', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        search.bungie.answer(TARGET.name, { players: [TARGET] });
        search.bungie.hold(TARGET.name);
        await search.open(START);
        await search.box.fill(TARGET.name);
        await expect.poll(() => search.bungie.asked).toContain(TARGET.name);
        await search.row(TARGET_NAME).click();
        await expect(page).toHaveURL(profileOf(TARGET.membershipId));
        await expect(search.box).toHaveValue('');
        await expect(search.list).toHaveCount(0);
        // A focused box keeps a phone's keyboard up over the page just opened.
        await expect(search.box).not.toBeFocused();

        await search.bungie.release(TARGET.name);
        await nextPaint(page);
        await expect(search.box).toHaveValue('');
        await expect(search.list).toHaveCount(0);
        await expect(search.status).toHaveText('');
    });

    test('scrolls to keep the highlighted row in view', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        await search.open(START);
        await search.box.fill(SCROLL);
        await expect(search.rows).toHaveCount(10);

        for (let i = 0; i < 10; i++) await search.box.press('ArrowDown');
        const last = search.rows.last();
        await expect(last).toHaveAttribute('aria-selected', 'true');
        await expect.poll(async () => {
            const [row, list] = [await boxOf(last), await boxOf(search.list)];
            return row.y >= list.y && row.y + row.height <= list.y + list.height;
        }).toBe(true);
    });

    test('is not a Tab stop when it scrolls, so tabbing past the button closes it', async ({ page }) => {
        const search = await drivePlayerSearch(page);
        await search.open(START);
        await search.box.fill(SCROLL);
        await expect(search.rows).toHaveCount(10);
        expect(await search.list.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);

        await page.keyboard.press('Tab');
        await expect(search.button).toBeFocused();
        await expect(search.rows).toHaveCount(10);
        await page.keyboard.press('Tab');
        await expect(search.list).toHaveCount(0);
        await expect(search.box).toHaveAttribute('aria-expanded', 'false');
    });

    test('says what went wrong in a colour that can be read in the light theme', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        const search = await drivePlayerSearch(page);
        search.bungie.answer(TARGET.name, { fails: true });
        await search.open(START);
        await search.box.fill(TARGET.name);
        // WCAG AA for text this small.
        expect(await contrastOf(search.status.getByText('Bungie API is under maintenance.'))).toBeGreaterThanOrEqual(4.5);
    });

    test('fits a phone, with the longest names', async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 780 });
        const search = await drivePlayerSearch(page);
        search.bungie.answer(WIDE, { players: [], hasMore: true });
        await search.open(START);
        await search.box.fill(WIDE);
        await expect(search.row(`${WIDE}#9460`)).toBeVisible();
        await expect(search.status).toContainText('More players on Bungie');

        await expectNoOverflow(page);
        // The list scrolls, so the page-wide check skips the rows inside it.
        await expectNoElementOverflow(search.list, 'the search list');
    });
});
