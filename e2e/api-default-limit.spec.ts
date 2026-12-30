import { expect, test } from './support/test-fixtures';

/**
 * The API's default rate limit and the retired routes, over real HTTP against the built app.
 *
 * tests/middleware.test.ts covers the limits by calling the middleware, and the matcher apart from
 * it. Only a running server shows that the build applies one to the other.
 *
 * Every request goes through APIRequestContext. The server keeps its counts between tests, so each
 * test sends an address of its own, and the one that spends an allowance takes a new address on
 * each retry.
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
