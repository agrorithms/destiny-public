import { envMs } from '../env';
import { readMaintenanceState, writeMaintenanceState, type MaintenanceState } from './state';

/**
 * How long a Maintenance Pause lasts. It has two parts: a fixed period in which nothing calls
 * Bungie, then a grace in which the workers ask again while everyone else still reads maintenance.
 *
 * `bungieMaintenanceUntil` is the end of both, and stays in the state file as the end of the last
 * pause. It is written when maintenance is answered, so the grace runs out on time even if no
 * process is left to notice.
 *
 * Imports nothing of the Bungie client's, which needs this file.
 */

const DEFAULT_FIXED_PERIOD_MS = 300000;
// Has to outlast the slowest first answer: a request's timeout plus the rest of the session poll it
// belongs to, which records maintenance only once all its checks are done (docs/env-vars.md).
const DEFAULT_GRACE_MS = 120000;
const STATE_CACHE_MS = 1000;

let cached: { state: MaintenanceState; readAt: number } | null = null;

function getFixedPeriodMs(): number {
    return envMs('BUNGIE_SYSTEM_DISABLED_PAUSE_MS', DEFAULT_FIXED_PERIOD_MS);
}

function getGraceMs(): number {
    return envMs('BUNGIE_MAINTENANCE_GRACE_MS', DEFAULT_GRACE_MS, 0);
}

/** When a pause that starts or is renewed at `now` ends, grace included. */
export function getNewPauseEnd(now: number): number {
    return now + getFixedPeriodMs() + getGraceMs();
}

/** What is left of the pause, grace included. Above zero, maintenance is active. */
export function getPauseRemainingMs(state: MaintenanceState): number {
    return Math.max(0, (state.bungieMaintenanceUntil || 0) - Date.now());
}

/** What is left of the fixed period. For the workers' wait and the Downtime Cleanup; everyone else asks for the pause. */
export function getRequestsHeldMs(state: MaintenanceState): number {
    return Math.max(0, getPauseRemainingMs(state) - getGraceMs());
}

/**
 * The age of a Heartbeat or of the newest scanned raid for judging whether it is stale: counted
 * from the end of the last pause when that is later, since nothing could be observed during it.
 * Zero while a pause is in force. Null, for a signal that has never been seen, stays null.
 */
export function getSecondsSinceOrPauseEnd(ageSeconds: number | null, pauseUntil: number | null): number | null {
    if (ageSeconds === null || pauseUntil === null) return ageSeconds;
    const sincePauseEnd = Math.floor(Date.now() / 1000) - Math.floor(pauseUntil / 1000);
    return Math.min(ageSeconds, Math.max(0, sincePauseEnd));
}

function isInGrace(state: MaintenanceState): boolean {
    return getPauseRemainingMs(state) > 0 && getRequestsHeldMs(state) === 0;
}

function readFresh(): MaintenanceState {
    const state = readMaintenanceState();
    cached = { state, readAt: Date.now() };
    return state;
}

/** Absolute, so a clock set back can't keep an old read alive. */
function readCached(): MaintenanceState {
    return cached && Math.abs(Date.now() - cached.readAt) < STATE_CACHE_MS ? cached.state : readFresh();
}

/**
 * Bungie answered with something other than maintenance: if the pause is in its grace, it ends
 * now. In the fixed period such an answer is to a request already on its way when maintenance was
 * met, and says nothing about whether Bungie is back.
 *
 * Called for every proper answer, so it reads the file at most once a second and writes only to
 * end a grace. It never throws: the caller has a good answer in hand.
 */
export function endGraceOnProperAnswer(): void {
    try {
        if (!isInGrace(readCached())) return;

        // Another process may have renewed or ended the pause within the last second.
        const state = readFresh();
        if (!isInGrace(state)) return;

        writeMaintenanceState({ ...state, bungieMaintenanceUntil: Date.now() });
        console.log('[BUNGIE] Bungie is answering again. Maintenance pause over.');
    } catch (error) {
        console.error('[BUNGIE] Could not record the end of the maintenance pause:', error);
    }
}
