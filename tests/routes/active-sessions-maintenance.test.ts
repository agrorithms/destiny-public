import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/active-sessions/route';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import {
    PAUSE_FIXED_SECONDS,
    PAUSE_GRACE_SECONDS,
    maintenanceStateFile,
    resetMaintenanceState,
} from '../helpers/bungie-maintenance';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { seedActiveSession, seedPlayer } from '../helpers/seed';

/**
 * GET /api/active-sessions during a Maintenance Pause. Polling stops, so the stored sessions are
 * frozen: on 2026-11-19 the page went on listing about 120 fireteams that weren't real. The list
 * is empty until Bungie is back, but the rows stay (ADR 0005), so fireteams still raiding then
 * aren't lost.
 */

const PLAYER_ID = '4611686018488960001';
const BUNGIE_MESSAGE =
    "Bungie's API is down for maintenance, so live fireteams can't be checked. They'll be listed here again once it's back.";
const DATABASE_MESSAGE = 'Database maintenance is in progress. Active sessions are temporarily unavailable.';

const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

async function list(query = '') {
    const response = await GET(new NextRequest(`http://localhost:3100/api/active-sessions${query}`));
    return {
        http: response.status,
        cacheControl: response.headers.get('Cache-Control'),
        body: await response.json(),
    };
}

function storedRows() {
    return testDb().prepare('SELECT * FROM active_sessions').all();
}

beforeEach(() => {
    vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
    vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T17:00:00Z'));
    resetMaintenanceState();
    resetTestDb();
    seedPlayer(PLAYER_ID, 'Raider', 1234);
    // An age, because without one the row is stamped by SQLite's clock, which isn't faked.
    seedActiveSession(PLAYER_ID, { ageSeconds: 60 });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetMaintenanceState();
});

describe('GET /api/active-sessions during a Maintenance Pause', () => {
    it.each([
        ['the pause', 10],
        ['its grace', PAUSE_FIXED_SECONDS + 10],
    ])('lists nothing and says Bungie is down during %s, leaving the stored rows alone', async (_name, secondsIn) => {
        const before = storedRows();
        recordBungieMaintenancePause('test');
        advance(secondsIn);

        const { http, cacheControl, body } = await list();
        expect(http).toBe(200);
        // A cached copy would go on saying Bungie is down after it is back.
        expect(cacheControl).toBe('no-store');
        expect(body).toEqual({
            raidKey: 'all',
            count: 0,
            total: 0,
            shown: 0,
            sessions: [],
            maintenance: true,
            message: BUNGIE_MESSAGE,
        });
        expect(storedRows()).toEqual(before);
    });

    it('lists the stored sessions again once the pause has ended', async () => {
        recordBungieMaintenancePause('test');
        advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS);

        const { body } = await list();
        expect(body.maintenance).toBeUndefined();
        expect(body.sessions).toMatchObject([{ membershipId: PLAYER_ID, displayName: 'Raider#1234' }]);
    });

    it('answers for the raid that was asked for', async () => {
        recordBungieMaintenancePause('test');
        expect((await list('?raid=last_wish')).body).toMatchObject({ raidKey: 'last_wish', maintenance: true });
    });

    // The database is what limits the site then, whatever Bungie is doing.
    it('gives the database message when a Downtime Cleanup runs during the pause', async () => {
        recordBungieMaintenancePause('test');
        await withDbQuiesced(async () => {
            const { http, cacheControl, body } = await list();
            expect(http).toBe(200);
            expect(cacheControl).toBe('no-store');
            expect(body).toMatchObject({ sessions: [], maintenance: true, message: DATABASE_MESSAGE });
        });
    });

    it.each(['?raid=not_a_raid', '?limit=0'])('still refuses a bad request (%s)', async (query) => {
        recordBungieMaintenancePause('test');
        expect((await list(query)).http).toBe(400);
    });

    // A damaged state file reads as no pause, so the failure is the data directory itself: a file
    // stands where it should be.
    it('answers with its JSON error when the maintenance state cannot be read', async () => {
        const dataDir = path.dirname(maintenanceStateFile());
        const movedAside = `${dataDir}-aside`;
        vi.spyOn(console, 'error').mockImplementation(() => {});

        fs.renameSync(dataDir, movedAside);
        try {
            fs.writeFileSync(dataDir, '');
            const { http, cacheControl, body } = await list();
            expect(http).toBe(500);
            expect(cacheControl).toBe('no-store');
            expect(body).toEqual({ error: 'Internal server error' });
        } finally {
            fs.rmSync(dataDir, { force: true });
            fs.renameSync(movedAside, dataDir);
            vi.restoreAllMocks();
        }
    });
});
