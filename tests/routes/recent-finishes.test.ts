import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/recent-finishes/route';
import type { RecentFinish } from '@/lib/db/queries';
import { resetTestDb } from '../helpers/db';
import { DP_EPIC, NON_RAID_HASH, VOG_MASTER, VOG_NORMAL } from '../helpers/pgcr-builder';
import { seedRun, seedRunEndingAt, type SeedRunOptions } from '../helpers/seed';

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
});
