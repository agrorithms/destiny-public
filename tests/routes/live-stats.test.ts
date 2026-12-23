import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/live-stats/route';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { resetMaintenanceState } from '../helpers/bungie-maintenance';
import { resetTestDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';

/**
 * The maintenance flags of GET /api/live-stats, which the site-wide banner is drawn from. The
 * route keeps its counts for 15 seconds; the flags must not be kept with them, or the banner
 * arrives late, and stays on after the maintenance is over. So every test here asks twice in a
 * row, with the maintenance starting or ending in between.
 */

async function stats() {
    const response = await GET();
    expect(response.status).toBe(200);
    return { cacheControl: response.headers.get('Cache-Control'), body: await response.json() };
}

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
});

afterEach(() => {
    resetMaintenanceState();
});

describe('GET /api/live-stats maintenance flags', () => {
    it('reports a Maintenance Pause as soon as it starts, and its end as soon as it ends', async () => {
        const healthy = await stats();
        expect(healthy.body).toMatchObject({ bungieMaintenanceActive: false, dbQuiesceActive: false });
        // The edge cache shields the database from polling, so healthy answers stay cacheable.
        expect(healthy.cacheControl).toContain('s-maxage=15');

        recordBungieMaintenancePause('test');
        const paused = await stats();
        expect(paused.body).toMatchObject({ bungieMaintenanceActive: true, dbQuiesceActive: false });
        expect(paused.cacheControl).toBe('no-store');

        resetMaintenanceState();
        const after = await stats();
        expect(after.body).toMatchObject({ bungieMaintenanceActive: false, dbQuiesceActive: false });
        expect(after.cacheControl).toContain('s-maxage=15');
    });

    it('reports a Downtime Cleanup as soon as it starts, and its end as soon as it ends', async () => {
        await stats();
        await withDbQuiesced(async () => {
            const { body, cacheControl } = await stats();
            expect(body).toMatchObject({ bungieMaintenanceActive: false, dbQuiesceActive: true });
            expect(cacheControl).toBe('no-store');
        });
        expect((await stats()).body.dbQuiesceActive).toBe(false);
    });

    // Past the 15 seconds there are no counts to answer with, and none can be read.
    it('still reports a Downtime Cleanup once the kept counts have expired', async () => {
        await stats();
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(Date.now() + 16_000);
            await withDbQuiesced(async () => {
                const { body, cacheControl } = await stats();
                expect(body).toMatchObject({ bungieMaintenanceActive: false, dbQuiesceActive: true, maintenance: true });
                expect(cacheControl).toBe('no-store');
            });
        } finally {
            vi.useRealTimers();
        }
    });
});
