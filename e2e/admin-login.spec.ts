import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME } from './support/server';
import { expect, test } from './support/test-fixtures';

/**
 * The admin page's login, on the built app. tests/middleware.test.ts has the rules, by calling the
 * middleware; only a running server shows that the page is behind it and that the count of failed
 * logins lasts from one request to the next.
 *
 * The server keeps that count for the whole run, so a wrong login is only ever sent from an address
 * that no other test uses.
 */

const PAGE = '/admin/stats';

test.describe('in a browser', () => {
    // Not the default address: if the login below ever stopped matching the server's, it would count as wrong.
    test.use({ extraHTTPHeaders: { 'x-forwarded-for': '203.0.113.40' } });

    test('the admin page refuses a visit without the login', async ({ page }) => {
        const response = await page.goto(PAGE);
        expect(response?.status()).toBe(401);
        await expect(page.getByText('Authentication required')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Admin Stats' })).toHaveCount(0);
    });

    test.describe('with the right login', () => {
        test.use({ httpCredentials: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD } });

        test('the admin page opens', async ({ page }) => {
            const response = await page.goto(PAGE);
            expect(response?.status()).toBe(200);
            await expect(page.getByRole('heading', { name: 'Admin Stats' })).toBeVisible();
        });
    });
});

test('ten wrong logins from one address close the admin page to it', async ({ request }, testInfo) => {
    // A retry needs an address of its own: the first try used up this one's ten.
    const address = `203.0.113.${30 + testInfo.retry}`;
    const visit = async (password: string) => {
        const login = Buffer.from(`${E2E_ADMIN_USERNAME}:${password}`).toString('base64');
        const headers = { 'x-forwarded-for': address, authorization: `Basic ${login}` };
        return (await request.get(PAGE, { headers })).status();
    };

    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push(await visit('not-the-password'));
    expect(statuses).toEqual(Array<number>(10).fill(401));

    expect(await visit(E2E_ADMIN_PASSWORD)).toBe(429);
});
