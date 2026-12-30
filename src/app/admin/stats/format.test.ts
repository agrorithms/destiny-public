import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatHeartbeat, formatSecondsAgo, formatUtc } from './format';

describe('formatUtc', () => {
    // A server that isn't on UTC, five hours behind it in December.
    beforeEach(() => vi.stubEnv('TZ', 'America/New_York'));
    afterEach(() => vi.unstubAllEnvs());

    it('gives UTC whatever timezone the server is in', () => {
        expect(new Date(0).getTimezoneOffset()).toBe(300);
        expect(formatUtc('2026-12-28T14:03:22.987Z', 'N/A')).toBe('2026-12-28 14:03:22 UTC');
        expect(formatUtc(Date.UTC(2026, 11, 29, 2, 0, 5), 'N/A')).toBe('2026-12-29 02:00:05 UTC');
    });

    it('converts a time given in another zone', () => {
        expect(formatUtc('2026-12-28T20:00:00-05:00', 'N/A')).toBe('2026-12-29 01:00:00 UTC');
    });

    it('says what the caller asks when there is no time', () => {
        expect(formatUtc(null, 'never')).toBe('never');
    });

    it('treats a time it cannot read as missing', () => {
        expect(formatUtc('x', 'N/A')).toBe('N/A');
    });
});

describe('formatSecondsAgo', () => {
    it.each([
        [null, 'never'],
        [0, '0s ago'],
        [59, '59s ago'],
        [60, '1m ago'],
        [3599, '59m ago'],
        [3600, '1h ago'],
        [90000, '25h ago'],
    ])('%s seconds reads %s', (seconds, text) => {
        expect(formatSecondsAgo(seconds)).toBe(text);
    });
});

describe('formatHeartbeat', () => {
    it('puts the exact time beside the age', () => {
        expect(formatHeartbeat(12, '2026-12-28T14:03:22.000Z')).toBe('12s ago · 2026-12-28 14:03:22 UTC');
    });

    it('says never when there has been none', () => {
        expect(formatHeartbeat(null, null)).toBe('never');
    });

    it('gives the age alone when the stored time cannot be read', () => {
        expect(formatHeartbeat(12, 'x')).toBe('12s ago');
    });
});
