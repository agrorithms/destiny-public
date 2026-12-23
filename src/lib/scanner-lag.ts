import { envSeconds } from './env';
import { getSecondsSinceOrPauseEnd } from './maintenance/pause';
import { getStatusStats, type StatusStats } from './system-stats';

const DEFAULT_THRESHOLD_SEC = 900;
const MIN_THRESHOLD_SEC = 60;

export interface ScannerLag {
    /** Counted from the end of the last Maintenance Pause when that is later; null when the scanner has stored nothing. */
    seconds: number | null;
    thresholdSec: number;
    /** False when `seconds` is null. For a caller that reads "never stored a raid" as behind, use `isScannerBehind()`. */
    overThreshold: boolean;
}

/**
 * Scanner Lag (ADR 0011) and whether it is over its threshold: the one definition of a scanner that
 * is behind. Pass `stats` when they are already read, because finding the newest raid is slow while
 * the scanner is stopped.
 */
export function getScannerLag(
    stats: Pick<StatusStats, 'secondsSinceScannerRaid' | 'bungieMaintenanceUntil'> = getStatusStats()
): ScannerLag {
    const seconds = getSecondsSinceOrPauseEnd(stats.secondsSinceScannerRaid, stats.bungieMaintenanceUntil);
    const thresholdSec = Math.max(MIN_THRESHOLD_SEC, envSeconds('SCANNER_LAG_THRESHOLD_SEC', DEFAULT_THRESHOLD_SEC));

    return { seconds, thresholdSec, overThreshold: seconds !== null && seconds > thresholdSec };
}

/**
 * Whether the History Crawl has to cover for the scanner: at full rate and on every session end when
 * true, a trickle when false. Unlike `/api/status`, a scanner that has stored nothing counts as
 * behind, so a Tracker that has no scanner still gets crawled.
 */
export function isScannerBehind(lag: ScannerLag): boolean {
    return lag.seconds === null || lag.overThreshold;
}
