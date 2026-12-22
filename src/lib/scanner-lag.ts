import { type StatusStats } from './system-stats';

export interface ScannerLag {
    seconds: number | null;
    thresholdSec: number;
    overThreshold: boolean;
}

export function getScannerLag(_stats?: StatusStats): ScannerLag {
    throw new Error('not implemented');
}
