import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { GET as activeSessions } from '@/app/api/active-sessions/route';
import { GET as leaderboard } from '@/app/api/leaderboard/route';
import { GET as liveStats } from '@/app/api/live-stats/route';
import { GET as recentFinishes } from '@/app/api/recent-finishes/route';
import { GET as status } from '@/app/api/status/route';
import { generateMaintenanceSnapshots } from '@/lib/maintenance/snapshots';
import { getSnapshotPath, updateMaintenanceState } from '@/lib/maintenance/state';
import { removeMaintenanceSnapshots, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { resetTestDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';

/**
 * Why a Downtime Cleanup failed is for the admin page alone. It is whatever message the failure
 * carried, so it can name files on the server. No public answer has it, and neither do the snapshots
 * some of them are drawn from while the database is closed.
 */

const ERROR = 'cleanup-error-marker: unable to open /srv/app/data/raid-tracker.db';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Every public route that reads the maintenance state or a snapshot; a new one belongs here. The last
 * column is what tells its closed-database answer from one kept in memory.
 */
const ROUTES: Array<[string, () => Promise<Response>, Record<string, unknown>]> = [
    ['/api/status', () => status(), { maintenanceSnapshot: true }],
    ['/api/live-stats', () => liveStats(), { maintenance: true }],
    ['/api/recent-finishes', () => recentFinishes(), { notice: 'unavailable' }],
    ['/api/active-sessions', () => activeSessions(new NextRequest('http://localhost/api/active-sessions')), { maintenance: true }],
    ['/api/leaderboard', () => leaderboard(new NextRequest('http://localhost/api/leaderboard')), { maintenance: true, snapshotGeneratedAt: expect.any(Number) }],
];

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'failed', cleanupError: ERROR }));
    generateMaintenanceSnapshots();
});

afterEach(() => {
    vi.useRealTimers();
    resetMaintenanceState();
    removeMaintenanceSnapshots();
});

function expectNoError(text: string): void {
    expect(text).not.toContain('cleanup-error-marker');
    expect(text).not.toContain('cleanupError');
}

describe.each(ROUTES)('%s', (_path, get, closedAnswer) => {
    it('leaves out why the last cleanup failed', async () => {
        const response = await get();
        expect(response.status).not.toBe(500);
        expectNoError(await response.text());
    });

    it('leaves it out while the database is closed', async () => {
        // Some routes keep their last answer in memory, and the test above filled it. A day on, none is usable.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + DAY);

        const response = await withDbQuiesced(get);
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(JSON.parse(text)).toMatchObject(closedAnswer);
        expectNoError(text);
    });
});

it.each(['status', 'admin-stats', 'leaderboard'])('the %s snapshot leaves it out', (name) => {
    expectNoError(fs.readFileSync(getSnapshotPath(name), 'utf8'));
});
