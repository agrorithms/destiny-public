import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordBungieMaintenancePause } from '@/lib/bungie/maintenance';
import { getNewestScannerRaidEndedAt } from '@/lib/db/queries';
import { getScannerLag } from '@/lib/scanner-lag';
import { getStatusStats } from '@/lib/system-stats';
import { PAUSE_FIXED_SECONDS, PAUSE_GRACE_SECONDS, resetMaintenanceState } from '../helpers/bungie-maintenance';
import { resetTestDb } from '../helpers/db';
import { nowSec, seedRun } from '../helpers/seed';

/**
 * Scanner Lag (CONTEXT.md, ADR 0011): how long ago the newest raid the *scanner* stored ended.
 * The read has to ignore every other source, because after an outage the History Crawl keeps
 * storing newer raids and would otherwise make a stopped scanner look healthy.
 *
 * seedRun derives ended_at = period + activityDurationSeconds, so each run's end time is
 * period + DURATION here.
 */

const DURATION = 1800;
const endedAt = (period: number) => period + DURATION;

/** Raids seeded so far in this file; gives each one a distinct instance id and player. */
let seededRuns = 0;

/** One raid stored by `source` that ended at endedAt(period). */
function seedEndingAt(source: string, period: number): void {
    seededRuns += 1;
    seedRun({
        instanceId: `${9000 + seededRuns}`,
        source,
        period,
        activityDurationSeconds: DURATION,
        completedBy: [`46110000000000${seededRuns}`],
    });
}

beforeEach(() => {
    resetTestDb();
    resetMaintenanceState();
});

describe('getNewestScannerRaidEndedAt', () => {
    it('returns the newest ended_at among scanner-stored raids', () => {
        seedEndingAt('scanner', 1_000_000);
        seedEndingAt('scanner', 3_000_000);
        seedEndingAt('scanner', 2_000_000);
        expect(getNewestScannerRaidEndedAt()).toBe(endedAt(3_000_000));
    });

    it('ignores crawler, discovery and verify rows newer than the newest scanner row', () => {
        seedEndingAt('scanner', 1_000_000);
        seedEndingAt('crawler', 5_000_000);
        seedEndingAt('discover', 6_000_000); // npm run discover, its bulk half (src/lib/discovery/snowball-concurrent.ts)
        seedEndingAt('discover backscan', 6_500_000); // npm run discover, its backward scan (scripts/discover.ts)
        seedEndingAt('verify', 7_000_000);
        expect(getNewestScannerRaidEndedAt()).toBe(endedAt(1_000_000));
    });

    it('returns null when only other sources have stored raids', () => {
        seedEndingAt('crawler', 5_000_000);
        expect(getNewestScannerRaidEndedAt()).toBeNull();
    });

    it('returns null for an empty Tracker', () => {
        expect(getNewestScannerRaidEndedAt()).toBeNull();
    });
});

describe('getStatusStats().secondsSinceScannerRaid', () => {
    it('is the age in whole seconds of the newest scanner-stored raid', () => {
        seedEndingAt('scanner', nowSec() - 1000 - DURATION);
        const lag = getStatusStats().secondsSinceScannerRaid;
        expect(lag).toBeGreaterThanOrEqual(1000);
        expect(lag).toBeLessThanOrEqual(1002);
    });

    it('measures from the scanner row, not a newer crawler row', () => {
        seedEndingAt('scanner', nowSec() - 5000 - DURATION);
        seedEndingAt('crawler', nowSec() - 10 - DURATION);
        expect(getStatusStats().secondsSinceScannerRaid).toBeGreaterThanOrEqual(5000);
    });

    it('is null when the scanner has stored nothing', () => {
        expect(getStatusStats().secondsSinceScannerRaid).toBeNull();
    });
});

/**
 * The one reading of "is the scanner behind". `/api/status` uses it today, and the History Crawl
 * switch (ADR 0011, not built yet) will use the same one. No raids end during a Maintenance Pause,
 * so without the pause it would call every outage a stopped scanner.
 */
describe('getScannerLag', () => {
    const advance = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

    beforeEach(() => {
        vi.stubEnv('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', undefined);
        vi.stubEnv('BUNGIE_MAINTENANCE_GRACE_MS', undefined);
        vi.stubEnv('SCANNER_LAG_THRESHOLD_SEC', undefined);
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-22T17:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
    });

    it('is the age of the newest scanner-stored raid when there has been no pause', () => {
        seedEndingAt('scanner', nowSec() - 1000 - DURATION);
        expect(getScannerLag()).toEqual({ seconds: 1000, thresholdSec: 900, overThreshold: true });
    });

    it('is zero while a pause is in force, its grace included', () => {
        seedEndingAt('scanner', nowSec() - 5000 - DURATION);
        recordBungieMaintenancePause('test');
        expect(getScannerLag()).toMatchObject({ seconds: 0, overThreshold: false });

        // The crawl loop runs again in the grace: an API that may still be down must not get full rate.
        advance(PAUSE_FIXED_SECONDS + 10);
        expect(getScannerLag()).toMatchObject({ seconds: 0, overThreshold: false });
    });

    it('counts from the end of the pause once it is over, and leaves the raw age alone', () => {
        seedEndingAt('scanner', nowSec() - 5000 - DURATION);
        recordBungieMaintenancePause('test');
        advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + 30);
        expect(getScannerLag()).toMatchObject({ seconds: 30, overThreshold: false });
        expect(getStatusStats().secondsSinceScannerRaid).toBe(5000 + PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + 30);
    });

    it('counts from the newest raid when that ended after the pause', () => {
        recordBungieMaintenancePause('test');
        advance(PAUSE_FIXED_SECONDS + PAUSE_GRACE_SECONDS + 5000);
        seedEndingAt('scanner', nowSec() - 40 - DURATION);
        expect(getScannerLag().seconds).toBe(40);
    });

    // /api/status doesn't treat "never stored a raid" as behind, and the History Crawl switch will,
    // so a pause must not turn it into a number.
    it('is null when the scanner has stored nothing, pause or not', () => {
        expect(getScannerLag()).toMatchObject({ seconds: null, overThreshold: false });
        recordBungieMaintenancePause('test');
        expect(getScannerLag()).toMatchObject({ seconds: null, overThreshold: false });
    });
});
