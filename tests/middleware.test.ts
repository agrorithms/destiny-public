import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config, middleware } from '../middleware';

/**
 * The middleware's rate limits and the admin page's login, through the middleware itself. Its
 * counts last as long as the module and are kept per visitor, so every test sends from an address
 * of its own. An IPv6 test needs a /64 of its own: the whole of one counts as one visitor.
 */

let lastAddress = 0;
function newAddress(): string {
    lastAddress += 1;
    return `198.51.100.${lastAddress}`;
}

function send(address: string, path: string, headers: Record<string, string> = {}) {
    return middleware(new NextRequest(`http://localhost:3100${path}`, {
        headers: { 'x-forwarded-for': address, ...headers },
    }));
}

function status(address: string, path: string, headers: Record<string, string> = {}): number {
    return send(address, path, headers).status;
}

/** How many of `count` requests in a row were refused for being over a limit. */
function refused(count: number, address: string, path: string): number {
    return Array.from({ length: count }, () => status(address, path)).filter((code) => code === 429).length;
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

    describe('after failed logins', () => {
        const right = basic('keeper:a-test-password');
        const wrong = basic('keeper:not-the-password');
        const minutes = (count: number) => count * 60_000;

        /** The statuses of `count` requests in a row for the page, each sent with `headers`. */
        const visits = (count: number, address: string, headers: Record<string, string> = {}) =>
            Array.from({ length: count }, () => status(address, '/admin/stats', headers));
        const all = (count: number, code: number) => Array<number>(count).fill(code);

        it('refuses everything from an address after 10 of them, the right login included', () => {
            const address = newAddress();
            expect(visits(10, address, wrong)).toEqual(all(10, 401));

            for (const path of ['/admin/stats', '/admin/stats/below']) {
                expect(status(address, path, wrong)).toBe(429);
                expect(status(address, path, right)).toBe(429);
                expect(status(address, path)).toBe(429);
            }
            expect(status(newAddress(), '/admin/stats', right)).toBe(200);
        });

        it('opens again 15 minutes after the first failure, however late the others came', () => {
            const address = newAddress();
            expect(visits(1, address, wrong)).toEqual([401]);
            vi.advanceTimersByTime(minutes(14));
            expect(visits(9, address, wrong)).toEqual(all(9, 401));

            // Being refused doesn't make the wait any longer.
            expect(visits(20, address, wrong)).toEqual(all(20, 429));
            vi.advanceTimersByTime(minutes(1) - 1);
            expect(status(address, '/admin/stats', right)).toBe(429);

            vi.advanceTimersByTime(1);
            expect(status(address, '/admin/stats', right)).toBe(200);
        });

        it('says how long to wait, and that the answer must not be stored', () => {
            const address = newAddress();
            visits(10, address, wrong);
            vi.advanceTimersByTime(minutes(5));

            const response = send(address, '/admin/stats', right);
            expect(response.status).toBe(429);
            expect(response.headers.get('retry-after')).toBe('600');
            expect(response.headers.get('cache-control')).toBe('no-store');
        });

        // Every browser's first request for the page is like this.
        it('does not count a request that sent no login', () => {
            const address = newAddress();
            expect(visits(30, address)).toEqual(all(30, 401));
            expect(status(address, '/admin/stats', right)).toBe(200);
        });

        it.each([
            ['of another scheme', 'Bearer not-a-login'],
            ['with nothing after the scheme', 'Basic'],
            ['that is not base64', 'Basic %%%'],
            ['with no colon in it', `Basic ${btoa('keeper')}`],
            ['that is empty', ''],
        ])('counts a login %s', (_what, authorization) => {
            const address = newAddress();
            expect(visits(10, address, { authorization })).toEqual(all(10, 401));
            expect(status(address, '/admin/stats', right)).toBe(429);
        });

        it('adds up the ones from every address in one /64', () => {
            expect(visits(5, '2001:db8:0:10::1', wrong)).toEqual(all(5, 401));
            expect(visits(5, '2001:db8:0:10::2', wrong)).toEqual(all(5, 401));

            expect(status('2001:db8:0:10::3', '/admin/stats', right)).toBe(429);
            expect(status('2001:db8:0:11::1', '/admin/stats', right)).toBe(200);
        });

        it('does not count a correct login', () => {
            expect(visits(11, newAddress(), right)).toEqual(all(11, 200));
        });

        it('keeps counting from where it was after a correct login', () => {
            const address = newAddress();
            expect(visits(9, address, wrong)).toEqual(all(9, 401));
            expect(status(address, '/admin/stats', right)).toBe(200);
            expect(status(address, '/admin/stats', wrong)).toBe(401);
            expect(status(address, '/admin/stats', right)).toBe(429);
        });

        it('counts nothing while no password is set', () => {
            const address = newAddress();
            vi.stubEnv('ADMIN_STATS_PASSWORD', '');
            expect(visits(11, address, wrong)).toEqual(all(11, 503));

            vi.stubEnv('ADMIN_STATS_PASSWORD', 'a-test-password');
            expect(status(address, '/admin/stats', right)).toBe(200);
        });

        it('says that no password is set even to an address over the limit', () => {
            const address = newAddress();
            visits(10, address, wrong);
            expect(status(address, '/admin/stats', wrong)).toBe(429);

            vi.stubEnv('ADMIN_STATS_PASSWORD', '');
            expect(status(address, '/admin/stats', wrong)).toBe(503);
        });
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

// src/lib/http/visitor-address.test.ts has every way of writing an address.
describe('who shares an allowance', () => {
    const path = '/api/not-listed';

    it.each([
        ['two addresses in one /64', ['2001:db8:0:1::1', '2001:db8:0:1:ffff::2'], '2001:db8:0:2::1'],
        ['two spellings of one IPv6 address', ['2001:db8:0:3::a', '2001:0DB8:0000:0003:0:0:0:000A'], '2001:db8:0:4::a'],
        ['an IPv4 address and both ways to write it as IPv6', ['203.0.113.7', '::ffff:203.0.113.7', '::ffff:cb00:7107'], '::ffff:203.0.113.8'],
    ])('%s do, and another visitor does not', (_who, addresses, another) => {
        for (const address of addresses) expect(refused(60 / addresses.length, address, path)).toBe(0);

        for (const address of addresses) expect(status(address, path)).toBe(429);
        expect(status(another, path)).toBe(200);
    });

    it.each([
        ['two IPv4 addresses', ['203.0.113.20', '203.0.113.21']],
        ['an IPv6 address and text that only starts like it', ['2001:db8:0:5::1', '2001:db8:0:5::1]/x', '2001:db8:0:5::1%eth0']],
        ['two values that are not addresses', ['fe80::1%eth0', 'fe80::1%eth1']],
    ])('%s do not', (_who, addresses) => {
        for (const address of addresses) {
            expect(refused(60, address, path)).toBe(0);
            expect(status(address, path)).toBe(429);
        }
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
});
