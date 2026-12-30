import { describe, expect, it } from 'vitest';
import { formatRelativeTime, formatRunDuration, formatSecondsAgo, raidReportRunUrl } from './helpers';

/**
 * The one run-duration formatter (#109).
 *
 * It lives here rather than beside either page because both databases render this
 * column: the Archive's fastest-clears list and median speed board, and the Tracker's
 * player profile. Two implementations of `m:ss` is how the same number ends up reading
 * `7:33` on one surface and `453` — or `7:3` — on another.
 *
 * The Archive's rendering rules are already covered by
 * `src/app/gos10k/duration-copy.test.ts`, which now exercises this function through the
 * re-export. What is new here is the nullish branch, which is the Tracker's: before the
 * extraction its `formatDuration` was private and untested, and `'N/A'` for a missing
 * average is a rendering decision a passing suite should notice being changed.
 */

describe('formatting a run duration', () => {
    it('renders a sub-hour duration as unpadded minutes and padded seconds', () => {
        // One anchor per rule rather than the full table: duration-copy.test.ts walks the
        // Archive's worked examples through the re-export, and two copies of the same
        // expectations is the duplication this extraction exists to remove.
        expect(formatRunDuration(453)).toBe('7:33');
        // Without the pad this reads '7:3', which is not a time.
        expect(formatRunDuration(423)).toBe('7:03');
    });

    it('grows an hours field rather than counting past sixty minutes', () => {
        expect(formatRunDuration(3600)).toBe('1:00:00');
    });

    it('floors a fractional duration and clamps a negative one', () => {
        // The Tracker's avgCompletionSeconds is a SQL AVG() and arrives fractional; the
        // Archive's duration_seconds is an integer column. Flooring is what both sides
        // did before the extraction, so neither rendering moves.
        expect(formatRunDuration(453.9)).toBe('7:33');
        // A formatter that can emit '-1:-1' for a bad row is worse than one reading 0:00.
        expect(formatRunDuration(-5)).toBe('0:00');
        expect(formatRunDuration(0)).toBe('0:00');
    });

    it("renders a missing duration as 'N/A' by default", () => {
        // The Tracker's profile page renders these three columns from LEFT JOINs that
        // can legitimately return no rows. 'N/A' is what it printed before #109 and what
        // it must keep printing.
        expect(formatRunDuration(null)).toBe('N/A');
        expect(formatRunDuration(undefined)).toBe('N/A');
    });

    it('lets a caller choose its own text for a missing duration', () => {
        // The fallback is a parameter rather than a second function so that there is
        // still exactly one place the digits are assembled.
        expect(formatRunDuration(null, '—')).toBe('—');
    });
});

/** How long ago something ended: a profile's recent raids, and the homepage's Just Finished panel (#312). */
describe('formatting how long ago something was', () => {
    const NOW_MS = Date.UTC(2026, 11, 24, 12, 0, 0);
    const secondsAgo = (seconds: number) => formatRelativeTime(NOW_MS / 1000 - seconds, NOW_MS);

    it('reads "just now" under a minute', () => {
        expect(secondsAgo(0)).toBe('just now');
        expect(secondsAgo(59)).toBe('just now');
    });

    // The Tracker keeps an end time up to an hour ahead of its own clock.
    it('reads "just now" for a time in the future', () => {
        expect(secondsAgo(-1)).toBe('just now');
        expect(secondsAgo(-3600)).toBe('just now');
    });

    it('counts whole minutes, then hours and minutes, then days and hours', () => {
        expect(secondsAgo(60)).toBe('1m ago');
        expect(secondsAgo(3599)).toBe('59m ago');
        expect(secondsAgo(3600)).toBe('1h 0m ago');
        expect(secondsAgo(2 * 3600 + 5 * 60 + 59)).toBe('2h 5m ago');
        expect(secondsAgo(86_399)).toBe('23h 59m ago');
        expect(secondsAgo(86_400)).toBe('1d 0h ago');
        expect(secondsAgo(3 * 86_400 + 4 * 3600)).toBe('3d 4h ago');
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

describe("a run's raid.report link", () => {
    it('opens the run by its instance id', () => {
        expect(raidReportRunUrl('17091392013')).toBe('https://raid.report/pgcr/17091392013');
    });
});
