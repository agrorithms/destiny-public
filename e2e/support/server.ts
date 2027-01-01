/**
 * Where the app under test listens. One definition, because two things have to
 * agree on it: playwright.config.ts (the `next start` port and `baseURL`) and
 * e2e/support/write-request.ts (the Origin the same-origin guard must accept).
 * A port change that reached only one of them would surface as a 403 in
 * players-api-guard.spec.ts, which reads like a guard bug rather than a config
 * drift.
 *
 * The `localhost:3100` literals in tests/helpers/ and src/lib/http/ are
 * unrelated: nothing there opens a socket, so those only have to be internally
 * consistent and do not need to track this value.
 *
 * 3100 keeps the suite clear of the dev server on 3000. Imports nothing — this
 * module is loaded at config load, before the fixture database is minted.
 */
export const E2E_PORT = 3100;
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;

/**
 * The admin page's login on the e2e server. playwright.config.ts gives it to the server, because
 * `next start` loads .env and a developer's own login would otherwise reach the test server.
 *
 * The server counts wrong logins per address for the whole run, and ten close the page to that
 * address. Send one only from an address no other test uses, never the default one, which most
 * specs and visual:check share. An IPv6 address needs a /64 no other test uses: the server counts
 * all of a /64 as one address.
 */
export const E2E_ADMIN_USERNAME = 'e2e-admin';
export const E2E_ADMIN_PASSWORD = 'e2e-admin-password-not-a-real-credential';
