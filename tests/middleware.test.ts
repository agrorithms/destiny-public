import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '../middleware';

/** The middleware's rate limits, through the middleware itself. Its counts last as long as the module. */
function search(address: string): Response {
    return middleware(new NextRequest('http://localhost:3100/api/players/search?query=sky', {
        headers: { 'x-forwarded-for': address },
    }));
}

afterEach(() => { vi.useRealTimers(); });

describe('the rate limit of the local player search', () => {
    // With 150 ms between a keystroke and its search, a visitor can send one for nearly every letter (#309).
    it('lets an address search 90 times in a minute, and refuses the 91st until the minute is over', () => {
        vi.useFakeTimers();
        const statuses = Array.from({ length: 90 }, () => search('198.51.100.1').status);
        expect(statuses.filter((status) => status !== 200)).toEqual([]);

        expect(search('198.51.100.1').status).toBe(429);
        expect(search('198.51.100.2').status).toBe(200);

        vi.advanceTimersByTime(60_000);
        expect(search('198.51.100.1').status).toBe(200);
    });
});
