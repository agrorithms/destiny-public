import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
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

const ROUTES: Array<[string, () => Promise<Response>]> = [
    ['/api/status', () => status()],
    ['/api/live-stats', () => liveStats()],
    ['/api/recent-finishes', () => recentFinishes()],
    ['/api/active-sessions', () => activeSessions(new NextRequest('http://localhost/api/active-sessions'))],
    ['/api/leaderboard', () => leaderboard(new NextRequest('http://localhost/api/leaderboard'))],
];

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
    updateMaintenanceState((state) => ({ ...state, cleanupStatus: 'failed', cleanupError: ERROR }));
    generateMaintenanceSnapshots();
});

afterEach(() => {
    resetMaintenanceState();
    removeMaintenanceSnapshots();
});

function expectNoError(text: string): void {
    expect(text).not.toContain('cleanup-error-marker');
    expect(text).not.toContain('cleanupError');
}

describe.each(ROUTES)('%s', (_path, get) => {
    it('leaves out why the last cleanup failed', async () => {
        const response = await get();
        expect(response.status).not.toBe(500);
        expectNoError(await response.text());
    });

    it('leaves it out while the database is closed', async () => {
        const response = await withDbQuiesced(get);
        expect(response.status).not.toBe(500);
        expectNoError(await response.text());
    });
});

// The case above is answered from memory, which the open-database one filled. A window nobody has
// asked for yet is answered from the snapshot.
it('/api/leaderboard drawn from its snapshot leaves it out', async () => {
    const request = new NextRequest('http://localhost/api/leaderboard?hours=168');
    const text = await withDbQuiesced(async () => (await leaderboard(request)).text());
    expect(JSON.parse(text)).toMatchObject({ maintenance: true, requestedHours: 168 });
    expectNoError(text);
});

it.each(['status', 'admin-stats', 'leaderboard'])('the %s snapshot leaves it out', (name) => {
    expectNoError(fs.readFileSync(getSnapshotPath(name), 'utf8'));
});
