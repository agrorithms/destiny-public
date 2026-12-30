import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, middleware } from '../middleware';

/**
 * The middleware's rate limits and the admin page's login, through the middleware itself. Its counts last as long as the
 * module and are kept per address, so every test sends from an address of its own.
 */

let lastAddress = 0;
function newAddress(): string {
    lastAddress += 1;
    return `198.51.100.${lastAddress}`;
}

function status(address: string, path: string, headers: Record<string, string> = {}): number {
    return middleware(new NextRequest(`http://localhost:3100${path}`, {
        headers: { 'x-forwarded-for': address, ...headers },
    })).status;
}

/** How many of `count` requests in a row were refused for being over a limit. */
function refused(count: number, address: string, path: string, headers?: Record<string, string>): number {
    return Array.from({ length: count }, () => status(address, path, headers)).filter((code) => code === 429).length;
}

beforeEach(() => { vi.useFakeTimers(); });

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('the rate limit of the local player search', () => {
    // With 150 ms between a keystroke and its search, a visitor can send one for nearly every letter (#309).
    it('lets an address search 90 times in a minute, and refuses the 91st until the minute is over', () => {
        const search = '/api/players/search?query=sky';
        const address = newAddress();
        expect(refused(90, address, search)).toBe(0);

        expect(status(address, search)).toBe(429);
        expect(status(newAddress(), search)).toBe(200);

        vi.advanceTimersByTime(60_000);
        expect(status(address, search)).toBe(200);
    });
});

describe("the admin page's login", () => {
    const basic = (login: string) => ({ authorization: `Basic ${btoa(login)}` });

    beforeEach(() => {
        vi.stubEnv('ADMIN_STATS_USERNAME', 'keeper');
        vi.stubEnv('ADMIN_STATS_PASSWORD', 'a-test-password');
    });

    it.each(['/admin/stats', '/admin/stats/below'])('%s asks for a login and opens with the right one', (path) => {
        const address = newAddress();
        const asked = middleware(new NextRequest(`http://localhost:3100${path}`));
        expect(asked.status).toBe(401);
        // What makes a browser show its login box.
        expect(asked.headers.get('www-authenticate')).toBe('Basic realm="Admin Stats"');

        expect(status(address, path, basic('keeper:not-the-password'))).toBe(401);
        expect(status(address, path, basic('somebody:a-test-password'))).toBe(401);
        expect(status(address, path, basic('keeper:a-test-password'))).toBe(200);
    });

    it('stays shut when no password is set', () => {
        vi.stubEnv('ADMIN_STATS_PASSWORD', '');
        expect(status(newAddress(), '/admin/stats', basic('keeper:'))).toBe(503);
    });
});

// Calling middleware() skips the matcher, which decides whether Next calls it at all.
describe('which paths the middleware runs on', () => {
    const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url, nextConfig: {} });

    it.each(['/api/not-listed', '/api/not-listed/below'])('covers %s, an API path middleware.ts does not name', (url) => {
        expect(matches(url)).toBe(true);
    });

    it.each(['/admin/stats', '/gos10k', '/gos10k/opengraph-image'])('covers the page %s', (url) => {
        expect(matches(url)).toBe(true);
    });

    it.each(['/', '/activity', '/player/3/1'])('leaves out the page %s', (url) => {
        expect(matches(url)).toBe(false);
    });
});

describe('the default allowance, for an API route with no rule of its own', () => {
    it('lets an address send 60 requests in a minute, and refuses the 61st until the minute is over', () => {
        const address = newAddress();
        expect(refused(60, address, '/api/not-listed')).toBe(0);

        expect(status(address, '/api/not-listed')).toBe(429);
        expect(status(newAddress(), '/api/not-listed')).toBe(200);

        vi.advanceTimersByTime(60_000);
        expect(status(address, '/api/not-listed')).toBe(200);
    });

    it('is shared by every such route', () => {
        const address = newAddress();
        expect(refused(30, address, '/api/not-listed')).toBe(0);
        expect(refused(30, address, '/api/another/not-listed')).toBe(0);

        expect(status(address, '/api/not-listed')).toBe(429);
        expect(status(address, '/api/another/not-listed')).toBe(429);
    });

    it('is not spent by a route with a rule of its own', () => {
        const address = newAddress();
        expect(refused(60, address, '/api/leaderboard')).toBe(0);
        expect(refused(60, address, '/api/not-listed')).toBe(0);
    });

    it('does not apply to a page', () => {
        expect(refused(61, newAddress(), '/gos10k')).toBe(0);
    });
});

describe('the routes with no limit', () => {
    it.each(['/api/live-stats', '/api/recent-finishes', '/api/raids'])('%s answers a 61st request in a minute', (path) => {
        expect(refused(61, newAddress(), path)).toBe(0);
    });

    it('are those paths exactly: one beneath them has the default allowance', () => {
        const address = newAddress();
        expect(refused(60, address, '/api/raids/below')).toBe(0);
        expect(status(address, '/api/raids/below')).toBe(429);
    });
});

describe('the routes with a rule of their own', () => {
    it.each([
        ['/api/players/3/1', 60],
        ['/api/players/3/1?part=active&verify=1', 45],
        ['/api/players/3/1?refresh=1', 10],
        ['/api/leaderboard', 60],
        ['/api/active-sessions', 60],
        ['/api/status', 120],
        ['/api/gos10k/runs', 120],
    ])('%s takes %i requests a minute', (path, limit) => {
        const address = newAddress();
        expect(refused(limit, address, path)).toBe(0);
        expect(status(address, path)).toBe(429);

        vi.advanceTimersByTime(60_000);
        expect(status(address, path)).toBe(200);
    });

    it('a player refresh also stops at 100 an hour', () => {
        const address = newAddress();
        for (let minute = 0; minute < 10; minute++) {
            expect(refused(10, address, '/api/players/3/1?refresh=1')).toBe(0);
            vi.advanceTimersByTime(60_000);
        }
        expect(status(address, '/api/players/3/1?refresh=1')).toBe(429);

        vi.advanceTimersByTime(50 * 60_000);
        expect(status(address, '/api/players/3/1?refresh=1')).toBe(200);
    });

    it('discovery takes 3 requests every 15 minutes', () => {
        vi.stubEnv('DISCOVERY_API_TOKEN', 'a-test-token');
        const headers = { authorization: 'Bearer a-test-token' };
        const address = newAddress();
        expect(refused(3, address, '/api/discovery', headers)).toBe(0);
        expect(status(address, '/api/discovery', headers)).toBe(429);

        vi.advanceTimersByTime(15 * 60_000);
        expect(status(address, '/api/discovery', headers)).toBe(200);
    });
});
