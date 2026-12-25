import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { RecentFinishesAnswer } from '../src/app/api/recent-finishes/route';
import { recordBungieMaintenancePause } from '../src/lib/bungie/maintenance';
import { resetMaintenanceState } from '../tests/helpers/bungie-maintenance';
import { withDbQuiesced } from '../tests/helpers/db-quiesce';
import { pauseClock } from './support/clock';
import { RECENT_FINISHES, RECENT_FINISH_STATS, recentFinisher, removeRecentFinishes } from './support/seed-world';
import { seedListedRecentFinishes } from './support/recent-finishes';
import { expect, test } from './support/test-fixtures';
import { boxOf, expectNoElementOverflow, expectNoOverflow } from './support/viewport';

/**
 * The homepage's Just Finished panel (#312, #313, #314): what a row shows, where its links go, five rows
 * on a phone, a homepage that still works when the list can't be loaded, a list that refreshes itself but
 * holds still while it is being used, and the message above it that says why nothing new is showing.
 *
 * Which runs are listed, in what order, who is named, and which message applies are
 * tests/routes/recent-finishes.test.ts's.
 *
 * Fixture namespace `95`: ten finishes, removed again afterwards, because finished runs count on the
 * leaderboards that later specs read.
 */
let seededAt: number;

test.beforeAll(async ({ request }) => {
    seededAt = await seedListedRecentFinishes(request);
});

// Every later spec reads the same state file, so a failed test must not leave the site paused.
test.afterEach(() => {
    resetMaintenanceState();
});

test.afterAll(() => {
    removeRecentFinishes();
});

const QUIET = 'No finished raids found in the last 30 minutes.';
const MAINTENANCE = "Bungie's API is down for maintenance. Showing the latest finishes found.";
const UNAVAILABLE = 'Recent finishes are unavailable right now';

function panel(page: Page): Locator {
    return page.getByRole('region', { name: 'Just Finished' });
}

/** The panel's rows. A finisher's list item sits inside one, so only the outer list's own count. */
function rows(page: Page): Locator {
    return panel(page).getByRole('list', { name: 'Just Finished' }).locator('> li');
}

/** Exactly this message and no other, between the heading and the rows. Null for none. */
async function expectMessage(page: Page, message: string | null): Promise<void> {
    for (const text of [QUIET, MAINTENANCE, UNAVAILABLE]) {
        await expect(panel(page).getByText(text, { exact: true })).toHaveCount(text === message ? 1 : 0);
    }
    if (message === null) return;
    const box = await boxOf(panel(page).getByText(message, { exact: true }));
    const heading = await boxOf(panel(page).getByRole('heading', { name: 'Just Finished' }));
    expect(box.y).toBeGreaterThanOrEqual(heading.y + heading.height);
    if (await rows(page).count() > 0) {
        expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(rows(page).nth(0))).y);
    }
}

/** Nothing in the panel is read out as it changes. */
async function expectNoLiveRegion(page: Page): Promise<void> {
    await expect(panel(page).locator('[aria-live], [role="status"], [role="alert"], [role="log"]')).toHaveCount(0);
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

test.describe('when the list cannot be loaded', () => {
    type Visit = () => Promise<void>;
    const failures: [string, (page: Page, visit: Visit) => Promise<void>][] = [
        ['an error answer', async (page, visit) => {
            await page.route('**/api/recent-finishes', (route) => route.fulfill({ status: 500, json: { error: 'x' } }));
            await visit();
        }],
        ['a lost request', async (page, visit) => {
            await page.route('**/api/recent-finishes', (route) => route.abort());
            await visit();
        }],
        ['a closed database', (_page, visit) => withDbQuiesced(visit)],
    ];
    for (const [failure, during] of failures) {
        test(`${failure} leaves the unavailable message and the rest of the homepage working`, async ({ page }) => {
            const errors: Error[] = [];
            page.on('pageerror', (error) => errors.push(error));
            // The server keeps a board it has answered, and one asked for now would hold this file's
            // runs after they are removed.
            await page.route('**/api/leaderboard*', (route) => route.abort());

            await during(page, async () => {
                await page.goto('/');
                await expectMessage(page, UNAVAILABLE);
                await expect(rows(page)).toHaveCount(0);
                await expect(page.getByRole('heading', { name: 'Destiny Farm Finder' })).toBeVisible();
                const main = page.getByRole('main');
                await expect(main.getByRole('link', { name: /^Active Sessions/ })).toHaveAttribute('href', '/active-sessions');
                await main.getByRole('link', { name: /^Leaderboard/ }).click();
                await expect(page).toHaveURL(/\/leaderboard/);
            });
            expect(errors).toEqual([]);
        });
    }

    test('rows already on screen stay under the message when the database closes, until it opens again', async ({ page }) => {
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);
        await expectMessage(page, null);

        await withDbQuiesced(async () => {
            await refresh(page);
            await expectMessage(page, UNAVAILABLE);
            await expect(rows(page)).toHaveCount(10);
        });

        await refresh(page);
        await expectMessage(page, null);
        await expect(rows(page)).toHaveCount(10);
    });
});

/** What `/api/recent-finishes` answers from now on, or an error when `fails`, and how often it was asked. */
interface Feed extends RecentFinishesAnswer {
    fails: boolean;
    requests: number;
}

/**
 * Stands in for the route, starting with its real answer. The server keeps its rows for 15 seconds,
 * so a run seeded mid-spec would not be listed by the next refresh.
 */
async function stubFeed(page: Page, request: APIRequestContext): Promise<Feed> {
    const answer = await (await request.get('/api/recent-finishes')).json() as RecentFinishesAnswer;
    const feed: Feed = { ...answer, fails: false, requests: 0 };
    await page.route('**/api/recent-finishes', (route) => {
        feed.requests++;
        const { finishes, notice } = feed;
        return route.fulfill(feed.fails ? { status: 500, json: { error: 'x' } } : { json: { finishes, notice } });
    });
    return feed;
}

/** Keeps the panel loading: the stub's first answer waits until the returned function is called. */
async function holdFirstAnswer(page: Page): Promise<() => void> {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/recent-finishes', async (route) => {
        await released;
        await route.fallback();
    }, { times: 1 });
    return release;
}

/** Opens the homepage with its clock paused just after the seeding, so only the spec moves time on. */
async function openPaused(page: Page): Promise<void> {
    await page.clock.install({ time: seededAt * 1000 });
    await page.goto('/');
    await pauseClock(page);
}

/** Moves the clock past the next refresh, and on a little, so an answer that is going to show has. */
async function refresh(page: Page): Promise<void> {
    const answered = page.waitForResponse('**/api/recent-finishes');
    await page.clock.runFor(30_000);
    await (await answered).finished();
    await page.clock.runFor(1000);
}

/** Puts a new finish in the list, fourth unless told otherwise, pushing the last one out. */
function addFinish(feed: Feed, raidName: string, instanceId = '95099', index = 3): void {
    const { finishes } = feed;
    feed.finishes = [...finishes.slice(0, index), { ...finishes[index], instanceId, raidName }, ...finishes.slice(index)].slice(0, 10);
}

/** Makes every finish in the list a new one. */
function replaceAllFinishes(feed: Feed): void {
    feed.finishes = feed.finishes.map((finish, i) => ({ ...finish, instanceId: `9508${i}` }));
}

async function setTabHidden(page: Page, hidden: boolean): Promise<void> {
    await page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { value, configurable: true });
        Object.defineProperty(document, 'visibilityState', { value: value ? 'hidden' : 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
}

/** The CSS animation on each row, top to bottom: `none` for a row that doesn't fade. */
function fades(page: Page): Promise<string[]> {
    return rows(page).evaluateAll((items) => items.map((item) => getComputedStyle(item).animationName));
}

const NO_FADES = Array<string>(10).fill('none');

test.describe('refreshing', () => {
    test('a new row fades in where it belongs, and the rows around it are left alone', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);
        expect(await fades(page)).toEqual(NO_FADES);
        await rows(page).evaluateAll((items) => items.forEach((item, i) => item.setAttribute('data-was', String(i))));

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('New Raid');
        // The same elements as before, moved down one, with a new one among them.
        expect(await rows(page).evaluateAll((items) => items.map((item) => item.getAttribute('data-was'))))
            .toEqual(['0', '1', '2', null, '3', '4', '5', '6', '7', '8']);
        expect(await fades(page)).toEqual(NO_FADES.with(3, 'row-fade-in'));
        // Read out every 30 seconds otherwise.
        await expectNoLiveRegion(page);

        // It is only new once.
        await refresh(page);
        expect(await fades(page)).toEqual(NO_FADES);
    });

    test('nothing fades for a visitor who prefers reduced motion', async ({ page, request }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('New Raid');
        expect(await fades(page)).toEqual(NO_FADES);
    });

    test('the rows hold still under the mouse or keyboard focus, and catch up once neither is there', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);
        const elsewhere = page.getByRole('main').getByRole('link', { name: /^Leaderboard/ });

        await rows(page).nth(0).hover();
        addFinish(feed, 'Found while hovered');
        await refresh(page);
        await expect(panel(page)).not.toContainText('Found while hovered');
        await page.mouse.move(0, 0);
        await expect(rows(page).nth(3)).toContainText('Found while hovered');

        // Tab moves the focus from one link to the next, which mustn't let go of the rows.
        await rows(page).nth(0).getByRole('link').first().focus();
        await page.keyboard.press('Tab');
        await expect(rows(page).nth(0).getByRole('link').nth(1)).toBeFocused();
        addFinish(feed, 'Found while focused', '95098');
        await refresh(page);
        await expect(panel(page)).not.toContainText('Found while focused');

        // The mouse coming and going doesn't let go of them either, nor focus leaving under the mouse.
        await rows(page).nth(0).hover();
        await page.mouse.move(0, 0);
        await expect(panel(page)).not.toContainText('Found while focused');
        await rows(page).nth(0).hover();
        await elsewhere.focus();
        await expect(panel(page)).not.toContainText('Found while focused');
        await page.mouse.move(0, 0);
        await expect(rows(page).nth(3)).toContainText('Found while focused');
    });

    test('a click that leaves focus on the raid.report icon doesn\'t hold the rows', async ({ page, request, context }) => {
        await context.route('https://raid.report/**', (route) => route.fulfill({ body: 'raid.report' }));
        const feed = await stubFeed(page, request);
        await openPaused(page);
        const icon = rows(page).nth(0).getByRole('link', { name: /raid\.report/ });
        const opened = page.waitForEvent('popup');
        await icon.click();
        await (await opened).close();
        await expect(icon).toBeFocused();
        await page.mouse.move(0, 0);

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('New Raid');
    });

    test('ages stay right between refreshes and while the rows are held', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        feed.finishes[0].endedAt = seededAt - 285;
        await openPaused(page);
        await expect(rows(page).nth(0)).toContainText('ended 4m ago');
        await page.clock.runFor(20_000);
        await expect(rows(page).nth(0)).toContainText('ended 5m ago');
        expect(feed.requests).toBe(1);

        await rows(page).nth(0).hover();
        await page.clock.runFor(60_000);
        await expect(rows(page).nth(0)).toContainText('ended 6m ago');
    });

    test('a hidden tab asks for nothing, and coming back brings the list and its ages up to date at once', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await expect(rows(page).nth(0)).toContainText('ended 4m ago');

        await setTabHidden(page, true);
        addFinish(feed, 'New Raid');
        await page.clock.runFor(120_000);
        expect(feed.requests).toBe(1);

        // The clock is stopped, so only the return itself can have done this.
        await setTabHidden(page, false);
        await expect(rows(page).nth(3)).toContainText('New Raid');
        await expect(rows(page).nth(0)).toContainText('ended 6m ago');
        expect(feed.requests).toBe(2);

        await refresh(page);
        expect(feed.requests).toBe(3);
    });

    test('a failed refresh keeps the rows under a message, and the next one that works updates them', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);

        feed.fails = true;
        await refresh(page);
        expect(feed.requests).toBe(2);
        await expectMessage(page, UNAVAILABLE);
        await expect(rows(page)).toHaveCount(10);

        feed.fails = false;
        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('New Raid');
        await expectMessage(page, null);
    });

    test('a first load that failed is made good by the next refresh, even under the mouse, with no fade', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        feed.fails = true;
        await openPaused(page);
        await expectMessage(page, UNAVAILABLE);
        // With no rows there is nothing to hold still.
        await panel(page).getByText(UNAVAILABLE).hover();

        feed.fails = false;
        await refresh(page);
        await expect(rows(page)).toHaveCount(10);
        await expectMessage(page, null);
        expect(await fades(page)).toEqual(NO_FADES);
    });
});

test.describe('the message above the rows', () => {
    // The server's side of quiet is the route test's: here the static world would have to be 30 minutes old.
    test('says when nothing recent was found, over the rows, and goes when something is', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        feed.notice = 'quiet';
        await openPaused(page);
        await expect(rows(page)).toHaveCount(10);
        await expectMessage(page, QUIET);

        feed.notice = null;
        await refresh(page);
        await expectMessage(page, null);
        await expect(rows(page)).toHaveCount(10);
    });

    test('says so when there is nothing to list at all', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        Object.assign(feed, { finishes: [], notice: 'quiet' });
        await openPaused(page);
        await expectMessage(page, QUIET);
        await expect(rows(page)).toHaveCount(0);
    });

    test('waits with the rows while the panel is held', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await rows(page).nth(0).hover();

        feed.notice = 'maintenance';
        await refresh(page);
        await expectMessage(page, null);
        feed.fails = true;
        await refresh(page);
        await expectMessage(page, null);

        await page.mouse.move(0, 0);
        await expectMessage(page, UNAVAILABLE);
        await expect(rows(page)).toHaveCount(10);
    });

    test.describe('at phone width', () => {
        test.use({ viewport: { width: 360, height: 780 } });

        test('says when Bungie is down, over the latest finishes and below the site-wide banner', async ({ page }) => {
            recordBungieMaintenancePause('e2e');
            await openPaused(page);
            await expectMessage(page, MAINTENANCE);
            await expect(rows(page).filter({ visible: true })).toHaveCount(5);
            await expect(page.getByText("Bungie's API is down for maintenance. No new data is being recorded until it's back.", { exact: true })).toBeVisible();
            await expectNoOverflow(page);

            resetMaintenanceState();
            await refresh(page);
            await expectMessage(page, null);
        });
    });
});

/** How many finishes are waiting, as shown at this width. */
function waiting(page: Page): Locator {
    return panel(page).getByText(/waiting/).filter({ visible: true });
}

/** Where the heading and every row on screen start. Not their sizes: an age reaching "10m" can wrap its line. */
async function positions(page: Page): Promise<object[]> {
    const things = [panel(page).getByRole('heading'), ...await rows(page).filter({ visible: true }).all()];
    return Promise.all(things.map(async (thing) => {
        const { x, y } = await boxOf(thing);
        return { x, y };
    }));
}

test.describe('new finishes waiting while the panel is held', () => {
    test('are counted at the end of the heading line under the mouse, moving nothing, until it leaves', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await rows(page).nth(0).hover();
        const before = await positions(page);
        await refresh(page);
        await expect(waiting(page)).toHaveCount(0);

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(waiting(page)).toHaveText('1 new finish waiting');
        expect(await positions(page)).toEqual(before);

        addFinish(feed, 'New Raid', '95098');
        addFinish(feed, 'New Raid', '95097');
        // A message is held back too, and isn't a finish.
        feed.notice = 'maintenance';
        await refresh(page);
        await expect(waiting(page)).toHaveText('3 new finishes waiting');
        await expectMessage(page, null);
        expect(await positions(page)).toEqual(before);

        const count = await boxOf(waiting(page));
        const heading = await boxOf(panel(page).getByRole('heading', { name: 'Just Finished', exact: true }));
        const list = await boxOf(panel(page).getByRole('list', { name: 'Just Finished', exact: true }));
        expect(count.x + count.width).toBeCloseTo(list.x + list.width, 0);
        expect(count.y).toBeGreaterThanOrEqual(heading.y);
        expect(count.y + count.height).toBeLessThanOrEqual(heading.y + heading.height);
        // Plain text: not read out, not something to press, and no part of the panel's name.
        await expectNoLiveRegion(page);
        await expect(panel(page).getByRole('link', { name: /waiting/ })).toHaveCount(0);
        await expect(panel(page).getByRole('button')).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Just Finished', exact: true })).toHaveCount(1);

        replaceAllFinishes(feed);
        await refresh(page);
        await expect(waiting(page)).toHaveText('10+ new finishes waiting');
        expect(await positions(page)).toEqual(before);

        await page.mouse.move(0, 0);
        await expect(waiting(page)).toHaveCount(0);
        await expectMessage(page, MAINTENANCE);
        await expect(rows(page).filter({ hasText: 'New Raid' })).toHaveCount(3);

        // Nothing is waiting when nothing is held.
        addFinish(feed, 'Another Raid');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('Another Raid');
        await expect(waiting(page)).toHaveCount(0);
    });

    test('are counted while keyboard focus is inside, moving nothing, until it leaves', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        await openPaused(page);
        await rows(page).nth(0).getByRole('link').first().focus();
        await page.keyboard.press('Tab');
        const before = await positions(page);
        await expect(waiting(page)).toHaveCount(0);

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(waiting(page)).toHaveText('1 new finish waiting');
        expect(await positions(page)).toEqual(before);

        await page.getByRole('main').getByRole('link', { name: /^Leaderboard/ }).focus();
        await expect(waiting(page)).toHaveCount(0);
        await expect(rows(page).nth(3)).toContainText('New Raid');
    });

    test('are counted for a mouse that was already on the panel while it loaded', async ({ page, request }) => {
        const feed = await stubFeed(page, request);
        const release = await holdFirstAnswer(page);
        await openPaused(page);
        await panel(page).getByRole('heading').hover();
        await expect(rows(page)).toHaveCount(0);
        release();
        await expect(rows(page)).toHaveCount(10);
        // Still inside the panel, so the mouse never enters it from outside.
        await rows(page).nth(0).hover();

        addFinish(feed, 'New Raid');
        await refresh(page);
        await expect(waiting(page)).toHaveText('1 new finish waiting');
        await expect(rows(page).filter({ hasText: 'New Raid' })).toHaveCount(0);

        await page.mouse.move(0, 0);
        await expect(waiting(page)).toHaveCount(0);
        await expect(rows(page).nth(3)).toContainText('New Raid');
    });

    test.describe('in a narrow window', () => {
        test.use({ viewport: { width: 360, height: 780 } });

        test('are counted only if they would be among the five rows shown', async ({ page, request }) => {
            const feed = await stubFeed(page, request);
            await openPaused(page);
            await rows(page).nth(0).hover();
            const before = await positions(page);

            addFinish(feed, 'Sixth', '95099', 5);
            await refresh(page);
            await expect(waiting(page)).toHaveCount(0);

            addFinish(feed, 'Fifth', '95098', 4);
            await refresh(page);
            await expect(waiting(page)).toHaveText('1 new finish waiting');
            expect(await positions(page)).toEqual(before);

            replaceAllFinishes(feed);
            await refresh(page);
            await expect(waiting(page)).toHaveText('5 new finishes waiting');
            expect(await positions(page)).toEqual(before);
            await expectNoElementOverflow(waiting(page), 'the waiting count');
            await expectNoOverflow(page);
        });
    });
});

test.describe('on a touchscreen', () => {
    test.use({ hasTouch: true });

    test('a tap doesn\'t hold the rows, on a row or on the raid.report icon', async ({ page, request, context }) => {
        await context.route('https://raid.report/**', (route) => route.fulfill({ body: 'raid.report' }));
        const feed = await stubFeed(page, request);
        await openPaused(page);

        await rows(page).nth(0).getByText('Vault of Glass', { exact: true }).tap();
        addFinish(feed, 'Found after a tap');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('Found after a tap');

        const opened = page.waitForEvent('popup');
        await rows(page).nth(0).getByRole('link', { name: /raid\.report/ }).tap();
        await (await opened).close();
        addFinish(feed, 'Found after the icon', '95098');
        await refresh(page);
        await expect(rows(page).nth(3)).toContainText('Found after the icon');
    });
});
