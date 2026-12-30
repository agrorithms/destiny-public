import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSessionHeartbeatStale } from './session-heartbeat';

/** What /api/status and the admin page's Sessions dot both go by. The env values are tests/routes/status-body.test.ts's. */

const NOW = Date.UTC(2026, 11, 28, 14, 0, 0);
const LONG_AGO = 5000;

function stale(secondsSinceSessionHeartbeat: number | null, pauseEndedSecondsAgo: number | null = null): boolean {
    return isSessionHeartbeatStale({
        secondsSinceSessionHeartbeat,
        bungieMaintenanceUntil: pauseEndedSecondsAgo === null ? null : NOW - pauseEndedSecondsAgo * 1000,
    });
}

beforeEach(() => {
    vi.stubEnv('SESSION_HEARTBEAT_STALE_SEC', undefined);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('isSessionHeartbeatStale', () => {
    it('goes stale one second past 15 minutes, with no pause recorded', () => {
        expect(stale(900)).toBe(false);
        expect(stale(901)).toBe(true);
    });

    it('is not stale during a pause, however old the last poll is', () => {
        expect(stale(LONG_AGO, -60)).toBe(false);
    });

    it('counts from the end of a pause that ended after the last poll', () => {
        expect(stale(LONG_AGO, 900)).toBe(false);
        expect(stale(LONG_AGO, 901)).toBe(true);
    });

    it('counts from the last poll when the pause ended before it', () => {
        expect(stale(100, LONG_AGO)).toBe(false);
        expect(stale(901, LONG_AGO)).toBe(true);
    });

    it('is not stale when no poll has ever completed', () => {
        expect(stale(null)).toBe(false);
        expect(stale(null, LONG_AGO)).toBe(false);
    });

    it('takes its threshold from SESSION_HEARTBEAT_STALE_SEC', () => {
        vi.stubEnv('SESSION_HEARTBEAT_STALE_SEC', '120');
        expect(stale(120)).toBe(false);
        expect(stale(121)).toBe(true);
    });
});
