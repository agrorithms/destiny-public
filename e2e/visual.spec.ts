import fs from 'node:fs';
import path from 'node:path';
import type { Page, Request } from '@playwright/test';
import { recordBungieMaintenancePause } from '../src/lib/bungie/maintenance';
import { updateMaintenanceState } from '../src/lib/maintenance/state';
import { resetMaintenanceState } from '../tests/helpers/bungie-maintenance';
import { clearCrawlerSignals, setCrawlerSignal } from '../tests/helpers/crawler-state';
import { expect, test } from './support/test-fixtures';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from './support/server';
import { LEADERBOARD_PLAYERS, removeRecentFinishes } from './support/seed-world';
import { seedListedRecentFinishes } from './support/recent-finishes';
import { VISUAL_CHECK_DIR } from './support/visual-check-dir';
import { expectNoOverflow } from './support/viewport';

/**
 * The viewport matrix: every page under src/app, at 360 / 768 / 1280px in light and dark.
 * Runs only under the six `visual-*` projects, which playwright.config.ts defines only when
 * VISUAL_CHECK is set (`npm run visual:check` sets it) — so `npm run e2e` never sees this file.
 *
 * Two outputs with different jobs. The screenshot is for a human to review and asserts
 * nothing. The overflow check is the gate: a page with something clipped or pushed past
 * the edge fails, and it is taken after the screenshot so the evidence exists either way.
 *
 * This measures pages as they load. Overflow that only appears after an interaction (#160's
 * copy bubble appeared on click) belongs in that interaction's spec, which calls
 * expectNoOverflow() itself.
 */

// The Raid Activity chart labels itself in the reader's zone (#197): pinned, so a screenshot
// does not depend on the machine it was taken on.
test.use({ timezoneId: 'UTC' });

// For /admin/stats. Playwright sends it only to a page that asks for a login.
test.use({ httpCredentials: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD } });

const APP = path.join('src', 'app');
const VISUAL_DIR = path.join(process.cwd(), VISUAL_CHECK_DIR);

/** Where a dynamic route points in the e2e seed world. */
const DYNAMIC_ROUTE_FIXTURES: Record<string, string> = {
    // membershipType 3 is what the fixture seeds. The top of the leaderboard, so the page
    // has clears to show.
    '/player/[membershipType]/[membershipId]': `/player/3/${LEADERBOARD_PLAYERS[0].membershipId}`,
};

/**
 * Pages screenshotted again in a state the bare route doesn't show, chosen by URL or, for
 * `home-maintenance`, by the server's state.
 * The Raid Activity chart's 24-hour and 30-day presets (#195) put different ticks and
 * shades on the axis, and only a human looking at them can say whether 30 days of labels
 * reads well at 360px. The Full Clears scope (#204) draws a sparser line, different default
 * raids and the no-estimate note. The Raid Stats tab (#200) is a second page under the same
 * route: its cards at 7 days, and at 30 days with the line that replaces the scope links.
 *
 * `home-maintenance` is the homepage again, during a Maintenance Pause (#314): the site-wide banner and the
 * Just Finished panel's message say similar things, and only a human can say whether both should.
 *
 * `admin-stats-failed-cleanup` is the admin page with every line of its Maintenance card: a pause in force and a
 * cleanup that failed, with its error. A Heartbeat too, because its age and time are the longest text in the status bar.
 */
const EXTRA_ROUTES: Route[] = [
    { slug: 'admin-stats-failed-cleanup', path: '/admin/stats', during: (_page, run) => withFailedCleanup(run) },
    { slug: 'home-maintenance', path: '/', during: (page, run) => withMaintenancePause(() => withRecentFinishes(page, run)) },
    { slug: 'activity-24h', path: '/activity?range=24h' },
    { slug: 'activity-30d', path: '/activity?range=30d' },
    { slug: 'activity-full', path: '/activity?scope=full' },
    { slug: 'activity-stats', path: '/activity?view=stats' },
    { slug: 'activity-stats-30d', path: '/activity?range=30d&view=stats' },
];

interface Route {
    /** Folder- and filename-safe name: `home`, `active-sessions`, `player`. */
    slug: string;
    path: string;
    /** Sets up what the page needs, calls `run` to open it, and puts everything back. */
    during?: (page: Page, run: () => Promise<void>) => Promise<void>;
}

function allRoutes(): Route[] {
    const pages = fs.readdirSync(APP, { recursive: true }).map(String).filter((f) => path.basename(f) === 'page.tsx');
    const routes: Route[] = [];
    for (const page of pages) {
        const pattern = '/' + path.dirname(page).split(path.sep).filter((s) => s && s !== '.').join('/');

        let url = pattern;
        if (pattern.includes('[')) {
            url = DYNAMIC_ROUTE_FIXTURES[pattern];
            if (!url) throw new Error(`No fixture URL for ${pattern}; add one to DYNAMIC_ROUTE_FIXTURES.`);
        }
        const isHome = pattern === '/';
        const slug = isHome ? 'home' : pattern.split('/').filter((s) => s && !s.startsWith('[')).join('-');
        routes.push({ slug, path: url, during: isHome ? withRecentFinishes : undefined });
    }
    return [...routes, ...EXTRA_ROUTES].sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * The homepage's Just Finished panel (#312) with a Checkpoint badge, Difficulties and full-length
 * names, which the static world has none of. Only while the homepage is open: on the leaderboards
 * and Raid Stats these runs would change what the other screenshots show.
 */
async function withRecentFinishes(page: Page, run: () => Promise<void>): Promise<void> {
    try {
        await seedListedRecentFinishes(page.request);
        await run();
    } finally {
        removeRecentFinishes();
    }
}

/** A real Maintenance Pause, which the server reads from the state file, for as long as `run` takes. */
async function withMaintenancePause(run: () => Promise<void>): Promise<void> {
    recordBungieMaintenancePause('visual check');
    try {
        await run();
    } finally {
        resetMaintenanceState();
    }
}

/** A Maintenance Pause whose Downtime Cleanup failed, and a crawler that has given a Heartbeat, for as long as `run` takes. */
async function withFailedCleanup(run: () => Promise<void>): Promise<void> {
    await withMaintenancePause(async () => {
        updateMaintenanceState((state) => ({
            ...state,
            cleanupStatus: 'failed',
            cleanupStartedAt: Date.now() - 60_000,
            cleanupFinishedAt: Date.now() - 30_000,
            cleanupError: 'unable to open database file /srv/destiny-farm-finder/data/raid-tracker.db',
        }));
        setCrawlerSignal('heartbeat', new Date());
        try {
            await run();
        } finally {
            clearCrawlerSignals('heartbeat');
        }
    });
}

/** How long no request may be awaiting its response before the page counts as drawn. */
const QUIET_MS = 500;

/**
 * Navigates, then waits until no request has been awaiting its response for QUIET_MS:
 * client pages fetch their data after load, and a screenshot taken before it arrives
 * shows a spinner.
 *
 * Not `waitUntil: 'networkidle'`, which also waits for every response *body* to be read.
 * The player page's profile-viewed POST is fire-and-forget (askCrawlerToLook in
 * PlayerProfileClient.tsx never reads the reply), so Chromium never counts it finished
 * and networkidle never comes, though the 202 arrives in milliseconds. A response
 * arriving is what this wait needs; the body is the page's business.
 */
async function gotoAndSettle(page: Page, url: string): Promise<void> {
    const pending = new Set<Request>();
    page.on('request', (request) => pending.add(request));
    page.on('response', (response) => pending.delete(response.request()));
    page.on('requestfailed', (request) => pending.delete(request));
    page.on('requestfinished', (request) => pending.delete(request));

    await page.goto(url, { waitUntil: 'load' });
    let quietSince = Date.now();
    while (Date.now() - quietSince < QUIET_MS) {
        if (pending.size > 0) quietSince = Date.now();
        await page.waitForTimeout(50);
    }
}

for (const route of allRoutes()) {
    test(`${route.slug} (${route.path})`, async ({ page }, testInfo) => {
        const width = page.viewportSize()?.width;
        const theme = testInfo.project.use.colorScheme === 'dark' ? 'dark' : 'light';

        const open = () => gotoAndSettle(page, route.path);
        await (route.during ? route.during(page, open) : open());
        await page.evaluate(() => document.fonts.ready);

        // The pre-paint script in layout.tsx sets `.dark` from the OS preference when
        // nothing is stored, which is what colorScheme emulates. Asserted so a dark
        // screenshot can never silently be a light one.
        if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
        else await expect(page.locator('html')).not.toHaveClass(/dark/);

        // route, width and theme in the folder *and* the filename, so a file copied out of
        // its folder still says what it is.
        await page.screenshot({
            path: path.join(VISUAL_DIR, route.slug, `${route.slug}--${width}--${theme}.png`),
            fullPage: true,
            animations: 'disabled',
        });

        await expectNoOverflow(page);
    });
}
