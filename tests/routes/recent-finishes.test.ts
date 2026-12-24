import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/recent-finishes/route';
import type { RecentFinish } from '@/lib/db/queries';
import { resetTestDb, testDb } from '../helpers/db';
import { withDbQuiesced } from '../helpers/db-quiesce';
import { DP_EPIC, NON_RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../helpers/pgcr-builder';
import { seedPlayer, seedRun, seedRunEndingAt, type SeedRunOptions } from '../helpers/seed';

/**
 * GET /api/recent-finishes, the list behind the homepage's Just Finished panel (#312): which runs
 * are on it, in what order, and what each row says.
 *
 * The clock is faked (`Date` only) so both sides of the 30-minute line can be tested exactly, and
 * each test starts an hour after the last: the route keeps its answer for 15 seconds, so a test on
 * the same clock would be given the previous test's list.
 */

const MINUTE = 60;
let clock = Math.floor(Date.now() / 1000);
/** The current time of the running test, Unix seconds. */
let now = clock;

beforeEach(() => {
    resetTestDb();
    clock += 60 * MINUTE;
    now = clock;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now * 1000);
});

afterEach(() => {
    vi.useRealTimers();
});

/** A run that ended `endedAgo` seconds ago, stored `foundAgo` seconds ago, finished by one player. */
function seedFinish(
    instanceId: string,
    { endedAgo, foundAgo = endedAgo, ...run }: { endedAgo: number; foundAgo?: number } & Partial<SeedRunOptions>
): void {
    seedRunEndingAt(now - endedAgo, { instanceId, completedBy: ['p1'], foundAt: now - foundAgo, ...run });
}

async function finishes(): Promise<RecentFinish[]> {
    const response = await GET();
    expect(response.status).toBe(200);
    return (await response.json()).finishes;
}

async function listedIds(): Promise<string[]> {
    return (await finishes()).map((finish) => finish.instanceId);
}

describe('which runs are listed', () => {
    it('lists a Full Clear and a finished Checkpoint Run once each, told apart', async () => {
        const fireteam = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
        seedFinish('100', { endedAgo: 2 * MINUTE, completedBy: fireteam });
        seedFinish('101', { endedAgo: 5 * MINUTE, completedBy: fireteam, startedFromBeginning: false });

        expect((await finishes()).map(({ instanceId, checkpoint }) => [instanceId, checkpoint])).toEqual([
            ['100', false],
            ['101', true],
        ]);
    });

    it('leaves out a run nobody finished, a non-raid and a run with no known end time', async () => {
        const recent = { endedAgo: 2 * MINUTE };
        const old = { endedAgo: 90 * MINUTE };
        for (const [suffix, when] of [['1', recent], ['2', old]] as const) {
            seedFinish(`10${suffix}`, when);
            seedFinish(`20${suffix}`, { ...when, completedBy: [], incompleteBy: ['p1'] });
            seedFinish(`30${suffix}`, { ...when, activityHash: NON_RAID_HASH });
        }
        seedRun({ instanceId: '400', completedBy: ['p1'], activityDurationSeconds: null, timePlayedSeconds: 0 });

        expect(await listedIds()).toEqual(['101', '102']);
    });

    // CONTEXT.md, `Clear Time`: suspicious runs are ranked like any other, not filtered or marked.
    it('lists a two-minute solo clear like any other', async () => {
        seedRun({ instanceId: '100', completedBy: ['p1'], period: now - 180, activityDurationSeconds: 120 });

        expect(await finishes()).toMatchObject([{ instanceId: '100', checkpoint: false, durationSeconds: 120 }]);
    });
});

describe('the order, and older runs filling in', () => {
    // Full Clears are stored later after they end than short runs, so end-time order would let them miss the list.
    it('puts the most recently found run first, even when it ended earlier', async () => {
        seedFinish('100', { endedAgo: 3 * MINUTE, foundAgo: 2 * MINUTE });
        seedFinish('101', { endedAgo: 20 * MINUTE, foundAgo: 1 * MINUTE });
        seedFinish('102', { endedAgo: 10 * MINUTE, foundAgo: 9 * MINUTE });

        expect(await listedIds()).toEqual(['101', '100', '102']);
    });

    it('keeps an old run found just now out when ten recent runs are listed', async () => {
        seedFinish('900', { endedAgo: 3 * 60 * MINUTE, foundAgo: 1 });
        const recent = Array.from({ length: 11 }, (_, i) => `${100 + i}`);
        recent.forEach((instanceId, i) => seedFinish(instanceId, { endedAgo: (2 + i) * MINUTE }));

        expect(await listedIds()).toEqual(recent.slice(0, 10));
    });

    it('fills in underneath with the most recently ended older runs, up to ten', async () => {
        seedFinish('100', { endedAgo: 25 * MINUTE });
        // Found in the opposite order to the one they ended in, which must not count.
        const older = Array.from({ length: 11 }, (_, i) => `${200 + i}`);
        older.forEach((instanceId, i) => seedFinish(instanceId, { endedAgo: (60 + i) * MINUTE, foundAgo: 30 - i }));

        expect(await listedIds()).toEqual(['100', ...older.slice(0, 9)]);
    });

    it('lists older runs alone when none are recent, however old', async () => {
        seedFinish('200', { endedAgo: 20 * 24 * 60 * MINUTE, foundAgo: 1 });
        seedFinish('201', { endedAgo: 2 * 60 * MINUTE });

        expect(await listedIds()).toEqual(['201', '200']);
    });

    // Recent runs go by found time and older ones sit underneath, so where '100' lands says which it is.
    it('counts a run that ended exactly 30 minutes ago as recent, and one second more as older', async () => {
        seedFinish('100', { endedAgo: 30 * MINUTE, foundAgo: 1 });
        seedFinish('101', { endedAgo: 5 * MINUTE });
        expect(await listedIds()).toEqual(['100', '101']);

        resetTestDb();
        now += MINUTE; // past the route's kept answer
        vi.setSystemTime(now * 1000);
        seedFinish('100', { endedAgo: 30 * MINUTE + 1, foundAgo: 1 });
        seedFinish('101', { endedAgo: 5 * MINUTE });
        expect(await listedIds()).toEqual(['101', '100']);
    });

    // The writer keeps an end time up to an hour ahead of its clock.
    it('counts a run whose end time is slightly in the future as recent', async () => {
        seedFinish('100', { endedAgo: -2 * MINUTE, foundAgo: 5 });
        seedFinish('101', { endedAgo: 5 * MINUTE, foundAgo: 1 });

        expect(await finishes()).toMatchObject([{ instanceId: '101' }, { instanceId: '100', endedAt: now + 2 * MINUTE }]);
    });

    it('gives runs with equal timestamps the same order whatever order they were stored in', async () => {
        const sameFound = { foundAgo: 1 * MINUTE };
        const seeds: Array<[string, { endedAgo: number; foundAgo?: number }]> = [
            // Found together: the later end first, then the higher instance id.
            ['102', { endedAgo: 5 * MINUTE, ...sameFound }],
            ['101', { endedAgo: 5 * MINUTE, ...sameFound }],
            ['100', { endedAgo: 4 * MINUTE, ...sameFound }],
            // Older, ended together: the higher instance id.
            ['202', { endedAgo: 90 * MINUTE }],
            ['201', { endedAgo: 90 * MINUTE }],
        ];
        for (const order of [seeds, [...seeds].reverse()]) {
            resetTestDb();
            now += MINUTE;
            vi.setSystemTime(now * 1000);
            for (const [instanceId, when] of order) seedFinish(instanceId, when);
            expect(await listedIds()).toEqual(['100', '102', '101', '202', '201']);
        }
    });
});

describe('what a row says', () => {
    it('names the raid and sends its duration and its end time', async () => {
        seedRun({
            instanceId: '100',
            activityHash: VOG_NORMAL,
            completedBy: ['p1'],
            period: now - 4000,
            activityDurationSeconds: 3700,
        });

        expect(await finishes()).toMatchObject([
            { raidName: 'Vault of Glass', durationSeconds: 3700, endedAt: now - 300 },
        ]);
    });

    // `difficulty_tier` records Feats, so each tier here contradicts the hash on purpose (#41).
    it('takes the Difficulty from the activity hash, not the stored tier', async () => {
        seedFinish('100', { endedAgo: 1 * MINUTE, activityHash: VOG_NORMAL, difficultyTier: 2 });
        seedFinish('101', { endedAgo: 2 * MINUTE, activityHash: VOG_MASTER, difficultyTier: 0 });
        seedFinish('102', { endedAgo: 3 * MINUTE, activityHash: DP_EPIC, difficultyTier: 0 });

        expect((await finishes()).map((finish) => finish.difficulty)).toEqual(['normal', 'master', 'epic']);
    });

    // As in every Difficulty filter: a stored run whose hash has left the raid table still counts as Normal.
    it('calls a stored raid with an unlisted hash Normal', async () => {
        seedFinish('100', { endedAgo: MINUTE, activityHash: NON_RAID_HASH, raidKey: 'vault_of_glass' });

        expect(await finishes()).toMatchObject([{ instanceId: '100', difficulty: 'normal' }]);
    });

    it('names only the players who finished, by their full Name#Code', async () => {
        seedPlayer('p1', 'Alpha', 4242);
        seedPlayer('p2', 'Bravo', 7);
        seedPlayer('p3', 'Leaver', 1234);
        seedFinish('100', { endedAgo: MINUTE, completedBy: ['p2', 'p1'], incompleteBy: ['p3'] });
        seedFinish('101', { endedAgo: 2 * MINUTE, completedBy: ['p3'] });

        expect((await finishes()).map((finish) => finish.finishers)).toEqual([
            [
                { membershipId: 'p1', membershipType: 3, displayName: 'Alpha#4242' },
                { membershipId: 'p2', membershipType: 3, displayName: 'Bravo#0007' },
            ],
            [{ membershipId: 'p3', membershipType: 3, displayName: 'Leaver#1234' }],
        ]);
    });

    it('totals the kills and deaths of everyone who took part, finishers or not', async () => {
        seedFinish('100', {
            endedAgo: MINUTE,
            completedBy: [{ membershipId: 'p1', kills: 100, deaths: 3 }, { membershipId: 'p2', kills: 20, deaths: 0 }],
            incompleteBy: [{ membershipId: 'p3', kills: 5, deaths: 11 }],
        });

        expect(await finishes()).toMatchObject([{ kills: 125, deaths: 14 }]);
    });

    // Bungie's report gives about one finisher in 200 the type 0, which no profile page accepts.
    it("sends the player's own membership type when the report's is 0", async () => {
        seedPlayer('p1', 'Alpha', 4242); // type 3
        seedFinish('100', { endedAgo: MINUTE, completedBy: [{ membershipId: 'p1', membershipType: 0 }] });

        expect((await finishes())[0].finishers).toMatchObject([{ membershipId: 'p1', membershipType: 3 }]);
    });

    // A run is stored just before the players it introduces, and its report holds no code.
    it('names a finisher the Tracker has no player for from the report, without a code', async () => {
        seedFinish('100', { endedAgo: MINUTE, completedBy: [{ membershipId: 'p9', membershipType: 2 }] });

        expect((await finishes())[0].finishers).toEqual([
            { membershipId: 'p9', membershipType: 2, displayName: 'Guardian-p9' },
        ]);
    });
});

describe('caching', () => {
    function secondsLater(seconds: number): void {
        vi.setSystemTime((now + seconds) * 1000);
    }

    it('keeps its answer for 15 seconds, and lets the shared cache do the same', async () => {
        seedFinish('100', { endedAgo: 5 * MINUTE });
        const response = await GET();
        expect(response.headers.get('Cache-Control')).toBe('public, max-age=0, s-maxage=15, stale-while-revalidate=30');
        expect((await response.json()).finishes).toMatchObject([{ instanceId: '100' }]);

        seedFinish('101', { endedAgo: MINUTE });
        secondsLater(14);
        expect(await listedIds()).toEqual(['100']);
        secondsLater(15);
        expect(await listedIds()).toEqual(['101', '100']);
    });

    // The Tracker's own Downtime Cleanup closes the database to the site.
    it('answers 503 while the database is closed, cached nowhere', async () => {
        seedFinish('100', { endedAgo: MINUTE });
        await withDbQuiesced(async () => {
            const response = await GET();
            expect(response.status).toBe(503);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(await response.json()).toEqual({ error: 'Database maintenance is in progress' });
        });

        expect(await listedIds()).toEqual(['100']);
    });

    it('answers 500 when the list cannot be read, cached nowhere', async () => {
        const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
        seedFinish('100', { endedAgo: MINUTE });
        testDb().exec('ALTER TABLE pgcr_players RENAME TO pgcr_players_gone');
        try {
            const response = await GET();
            expect(response.status).toBe(500);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(await response.json()).toEqual({ error: 'Internal server error' });
            // Whoever reads the server log can tell which list failed.
            expect(logged.mock.calls[0][0]).toMatch(/recent finishes/i);
        } finally {
            testDb().exec('ALTER TABLE pgcr_players_gone RENAME TO pgcr_players');
            logged.mockRestore();
        }

        expect(await listedIds()).toEqual(['100']);
    });
});
