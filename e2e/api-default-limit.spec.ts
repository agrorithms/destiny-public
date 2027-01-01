import { expect, test } from './support/test-fixtures';

/**
 * The API's default rate limit and the retired routes, over real HTTP against the built app.
 *
 * tests/middleware.test.ts covers the limits by calling the middleware, and the matcher apart from
 * it. Only a running server shows that the build applies one to the other.
 *
 * Every request goes through APIRequestContext. The server keeps its counts between tests, so each
 * test sends an address of its own, and one that spends an allowance takes a new address (a new
 * /64, for IPv6) on each retry.
 */

test('the raid stats and session history API routes are gone', async ({ request }) => {
    const headers = { 'x-forwarded-for': '203.0.113.1' };
    for (const path of ['/api/analytics/raid-stats', '/api/analytics/sessions']) {
        expect((await request.get(path, { headers })).status(), path).toBe(404);
    }
});

// Asked with and without a login: a check left behind for a route that is gone would answer first.
test('the discovery and stats API routes are gone, with or without a login', async ({ request }) => {
    const logins: Record<string, string>[] = [
        {},
        { authorization: `Basic ${Buffer.from('admin:not-the-password').toString('base64')}` },
        { authorization: 'Bearer not-the-token' },
    ];
    for (const login of logins) {
        const headers = { 'x-forwarded-for': '203.0.113.20', ...login };
        const sentWith = login.authorization ?? 'no login';
        expect.soft((await request.get('/api/stats', { headers })).status(), `GET stats, ${sentWith}`).toBe(404);
        expect.soft((await request.get('/api/discovery', { headers })).status(), `GET discovery, ${sentWith}`).toBe(404);
        expect.soft((await request.post('/api/discovery', { headers, data: {} })).status(), `POST discovery, ${sentWith}`).toBe(404);
    }
});

test('an API path with no rule of its own answers 60 requests a minute from one address', async ({ request }, testInfo) => {
    const headers = { 'x-forwarded-for': `203.0.113.${2 + testInfo.retry}` };
    const statuses: number[] = [];
    for (let i = 0; i < 60; i++) {
        statuses.push((await request.get('/api/not-listed', { headers })).status());
    }
    expect(statuses.filter((status) => status !== 404)).toEqual([]);

    const refused = await request.get('/api/not-listed', { headers });
    expect(refused.status()).toBe(429);
    expect(await refused.json()).toEqual({ error: 'Too many requests. Please try again shortly.' });
});

// The middleware has a runtime of its own in the built app, so this also shows that it can read an IPv6 address there.
test('an IPv6 connection has one allowance, whichever of its addresses a request comes from', async ({ request }, testInfo) => {
    const group = testInfo.retry + 1;
    const ask = async (address: string) =>
        (await request.get('/api/not-listed', { headers: { 'x-forwarded-for': address } })).status();

    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
        statuses.push(await ask(`2001:db8:0:${group}::1`));
        statuses.push(await ask(`2001:0DB8:0000:000${group}:A::2`));
    }
    expect(statuses.filter((status) => status !== 404)).toEqual([]);

    expect(await ask(`2001:db8:0:${group}::3`)).toBe(429);
    expect(await ask(`2001:db8:1:${group}::1`)).toBe(404);
});
