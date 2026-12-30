import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { recordBungieMaintenancePause } from '../src/lib/bungie/maintenance';
import { generateMaintenanceSnapshots } from '../src/lib/maintenance/snapshots';
import { getSnapshotDir, updateMaintenanceState } from '../src/lib/maintenance/state';
import { resetMaintenanceState } from '../tests/helpers/bungie-maintenance';
import { clearCrawlerSignals, setCrawlerSignal } from '../tests/helpers/crawler-state';
import { withDbQuiesced } from '../tests/helpers/db-quiesce';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from './support/server';
import { expect, test } from './support/test-fixtures';
import { expectNoOverflow } from './support/viewport';

/**
 * The admin page's Maintenance card, the Heartbeat's exact time and the Sessions dot, on the built
 * app at phone width. What the card says in each state is
 * src/app/admin/stats/maintenance-card.test.ts's, and the dot's rule src/lib/session-heartbeat.test.ts's.
 *
 * Nothing is stubbed: the maintenance state is a file beside the e2e Tracker, and the Heartbeats are
 * rows in it, which no other spec has.
 */

const UTC_TIME = /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/;

test.use({
    viewport: { width: 360, height: 780 },
    httpCredentials: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
});

// Every later spec reads the same state file and the same Tracker.
test.afterEach(() => {
    resetMaintenanceState();
    fs.rmSync(getSnapshotDir(), { recursive: true, force: true });
    clearCrawlerSignals('heartbeat', 'session_heartbeat');
});

async function openAdminPage(page: Page) {
    await page.goto('/admin/stats');
    await expect(page.getByRole('heading', { name: 'Admin Stats' })).toBeVisible();
    return page.getByRole('region', { name: 'Maintenance' });
}

/** The coloured dot beside a worker's name in the status bar. It has no text or role to find it by. */
function dot(page: Page, worker: string) {
    return page.locator('div', { has: page.getByText(worker, { exact: true }) }).last().locator('.rounded-full');
}

test('during a Maintenance Pause the card says until when, and an old session Heartbeat is no fault', async ({ page }) => {
    setCrawlerSignal('heartbeat', new Date('2026-12-28T14:03:22Z'));
    setCrawlerSignal('session_heartbeat', new Date('2026-12-28T14:03:22Z'));
    recordBungieMaintenancePause('e2e');

    const card = await openAdminPage(page);
    await expect(card).toContainText(new RegExp(`Maintenance Pause: active until ${UTC_TIME.source}`));
    await expect(card).toContainText('Last vacuum: never');
    await expect(page.getByText(/^\(\d+h ago · 2026-12-28 14:03:22 UTC\)$/)).toBeVisible();
    await expect(dot(page, 'Sessions')).toHaveClass(/bg-green-500/);
    await expect(page.getByText(/(Oldest|Newest) PGCR: /).filter({ hasText: UTC_TIME })).toHaveCount(2);
    await expectNoOverflow(page);

    // The same Heartbeat with no pause to excuse it.
    resetMaintenanceState();
    await openAdminPage(page);
    await expect(card).toContainText('Maintenance Pause: none recorded');
    await expect(dot(page, 'Sessions')).toHaveClass(/bg-red-500/);
});

test('a failed cleanup shows its error, whole at phone width', async ({ page }) => {
    const error = `unable to open database file /srv/${'longfoldernamewithoutabreak'.repeat(4)}/raid-tracker.db`;
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'failed', cleanupError: error }));

    const card = await openAdminPage(page);
    await expect(card).toContainText('Downtime Cleanup: failed');
    await expect(card).toContainText(`Cleanup error: ${error}`);
    await expectNoOverflow(page);
});

test('the card is there while the database is closed and no snapshot was taken', async ({ page }) => {
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'running' }));

    await withDbQuiesced(async () => {
        const card = await openAdminPage(page);
        await expect(card).toContainText('Downtime Cleanup: running');
        await expect(page.getByText('Live admin stats are temporarily unavailable.')).toBeVisible();
        await expectNoOverflow(page);
    });
});

test('with the database closed the page says when its figures are from, in UTC', async ({ page }) => {
    generateMaintenanceSnapshots();
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'running' }));

    await withDbQuiesced(async () => {
        const card = await openAdminPage(page);
        await expect(page.getByText(new RegExp(`Showing the last known admin stats snapshot from ${UTC_TIME.source}\\.$`))).toBeVisible();
        await expect(page.getByText(/^PGCRs: /)).toBeVisible();
        await expect(card).toContainText('Downtime Cleanup: running');
        await expectNoOverflow(page);
    });
});
