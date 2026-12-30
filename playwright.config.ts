import { defineConfig, devices } from '@playwright/test';
import { E2E_PAGE_TOKEN_SECRET, FIXTURE_DB_ENV_KEYS, mintFixtureDbPath } from './e2e/support/fixture-db';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME, E2E_BASE_URL, E2E_PORT } from './e2e/support/server';

/**
 * Browser tests. Vitest owns `.test.ts`; this owns `.spec.ts` under e2e/, and
 * the two cannot see each other's files — `testDir` + `testMatch` here,
 * `include` + `exclude` in vitest.config.ts.
 *
 * Runs against a production build on port 3100, never `next dev`: React
 * StrictMode double-invokes effects in development, and both pages under test
 * fetch from `useEffect`, so a dev server would double every request and make
 * the leaderboard refetch assertion meaningless.
 */

// Mint before anything else. This sets RAID_TRACKER_DB_PATH, which src/lib/db
// freezes at import time, and it must therefore happen at config load — the
// earliest point this run controls. Idempotent: config is re-loaded in every
// worker, and workers inherit the runner's env.
mintFixtureDbPath();

// Also at config load, and in every worker: specs mint page tokens in the
// runner process and they have to be signed with the same secret the server is
// started with (set in webServer.env below). Unconditional — a developer's own
// PAGE_TOKEN_SECRET would otherwise survive into the worker and mint tokens the
// server rejects. See E2E_PAGE_TOKEN_SECRET.
process.env.PAGE_TOKEN_SECRET = E2E_PAGE_TOKEN_SECRET;

// Fail-fast, layer 2 of the fixture-database guard. If any of these is missing
// the `next start` child would fall back to the live database, and
// assertDbPathAllowed() cannot help because it is opt-in by env.
for (const key of FIXTURE_DB_ENV_KEYS) {
    if (!process.env[key]) {
        throw new Error(
            `Refusing to run e2e: ${key} was not set by mintFixtureDbPath(). ` +
            'Without it the app under test would open the live database.'
        );
    }
}

/**
 * The viewport matrix for `npm run visual:check`: 360 / 768 / 1280px, light and dark, each
 * running only e2e/visual.spec.ts. Defined only when scripts/visual-check.ts sets
 * VISUAL_CHECK, so `npm run e2e` and CI (`npx playwright test`) never run the matrix: it
 * adds 48 screenshots to a serial, single-worker run, and its screenshots are for a human.
 *
 * The dark theme comes from `colorScheme`, i.e. the OS preference a first-time visitor
 * brings; the stored-preference path is theme.spec.ts's. Heights are a phone, a tablet
 * and a laptop; screenshots are full-page, so height only decides what loads above the
 * fold.
 */
function visualProjects() {
    if (!process.env.VISUAL_CHECK) return [];
    const sizes = [
        { width: 360, height: 780 },
        { width: 768, height: 1024 },
        { width: 1280, height: 800 },
    ];
    return sizes.flatMap((viewport) =>
        (['light', 'dark'] as const).map((colorScheme) => ({
            name: `visual-${viewport.width}-${colorScheme}`,
            testMatch: /visual\.spec\.ts$/,
            use: { ...devices['Desktop Chrome'], viewport, colorScheme },
            dependencies: ['canary'],
        }))
    );
}

export default defineConfig({
    testDir: './e2e',
    // Vitest files are `.test.ts`. Restricting to `.spec.ts` means neither runner
    // can pick up the other's files even if a directory boundary is later moved.
    testMatch: '**/*.spec.ts',

    // Serial and single-worker on purpose. The client-write rate limiters in
    // src/lib/http/rate-limit.ts are per-process singletons in the server, so
    // parallel specs would see each other's cooldowns through state that no
    // database isolation can reach. Seconds of wall-clock for a whole class of
    // order-dependent flake. See the plan's D2.
    fullyParallel: false,
    workers: 1,

    // Two retries in CI, none locally. `trace: 'on-first-retry'` below means the
    // retry is what *produces* the diagnostic, so this and the artifact upload in
    // .github/workflows/e2e.yml are one decision. Known cost: a genuinely flaky
    // test goes green on retry and is silent unless you read the run summary.
    // Note this covers the `canary` project below as well, so a failure of the
    // fixture-database guard is also retried twice before it reports. That is
    // survivable — the canary is deterministic, so retries cannot turn a real
    // failure green — but it is not purely diagnostic the way a spec retry is.
    retries: process.env.CI ? 2 : 0,
    forbidOnly: !!process.env.CI,

    // `@live` tests reach the real Bungie API (see issue #25). Excluded from every
    // invocation by default — here rather than in the CI command, so landing the
    // first @live spec cannot start making network calls from a GitHub runner and
    // does not require touching the workflow. Run them with
    // `npx playwright test --grep @live`.
    grepInvert: /@live/,

    reporter: 'list',

    globalSetup: './e2e/support/global-setup.ts',

    use: {
        baseURL: E2E_BASE_URL,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'off',
    },

    projects: [
        {
            // Proves the running server is on this run's fixture databases —
            // both of them — before any spec asserts anything. A project
            // dependency rather than a step inside globalSetup, so the ordering
            // is guaranteed by Playwright rather than by an assumption about
            // when webServer boots.
            //
            // The pattern is a suffix match, so ./support/archive-canary.setup.ts
            // joins this project by being named for it.
            name: 'canary',
            testMatch: /canary\.setup\.ts$/,
            use: { ...devices['Desktop Chrome'] },
        },
        {
            name: 'chromium',
            use: { ...devices['Desktop Chrome'] },
            dependencies: ['canary'],
            // The viewport matrix has its own projects below; it is not a flow spec.
            testIgnore: /visual\.spec\.ts$/,
        },
        ...visualProjects(),
    ],

    webServer: {
        // The build is NOT here — `npm run e2e` runs it first, in the shell, so
        // a build failure reads as a build failure rather than as a server that
        // failed to start, and so it stays under .claude/hooks/guard-build.sh.
        command: `npm run start -- -p ${E2E_PORT}`,
        url: E2E_BASE_URL,
        // Never reuse. A server left from an earlier run points at that run's
        // fixture database; the canary would then be checking the wrong one.
        // The canary's per-run nonce catches it anyway, but not starting a stale
        // server is simpler than detecting one.
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
            // Every fixture variable mintFixtureDbPath() sets, forwarded from the one
            // list that owns them. Hand-repeating the keys here is how the two lists
            // drift: a database added to FIXTURE_DB_ENV_KEYS would pass the fail-fast
            // above in the runner and then silently never reach `next start`.
            //
            // Belt-and-braces either way: `webServer.env` is merged into the child's
            // environment rather than replacing it, so the child would inherit these
            // from the runner anyway. Stated here so the server's database
            // configuration is readable in one place, and so a future `env` that stops
            // inheriting cannot silently repoint it. The non-null assertion is safe
            // because the loop above has already refused to run without each key.
            ...Object.fromEntries(FIXTURE_DB_ENV_KEYS.map((key) => [key, process.env[key]!])),

            // NEXT_PUBLIC_BUNGIE_PUBLIC_API_KEY is deliberately NOT set here, and
            // cannot usefully be: Next inlines NEXT_PUBLIC_* at *build* time, so a
            // value supplied to `next start` never reaches the client bundle. The
            // browser gets whatever was in .env when `next build` ran.
            //
            // That is NOT harmless: getPublicApiKey() (src/lib/bungie/client-api.ts)
            // throws on a missing key before fetch, so the client-write specs fail
            // before the bungie.net stub can fire — which is what happens on a fresh
            // clone or in CI, where there is no .env. The key is therefore pinned
            // where it can actually reach the bundle: an env prefix on `npm run e2e`
            // in package.json, and `env:` on the build step in
            // .github/workflows/e2e.yml. `e2e:nobuild` does not rebuild and so
            // inherits whatever the last build baked in.

            // ACTIVE_SESSION_DISPLAY_LIMIT is deliberately NOT overridden here.
            // src/app/active-sessions/page.tsx requests `?limit=600` as a
            // hardcoded literal, and the route 400s when limit exceeds the
            // configured cap — so lowering it empties the page instead of
            // trimming it. active-sessions-cap.spec.ts proves the cap through the
            // API's own `limit` parameter instead. See the handoff.

            // How many runs a raid needs in the training week to get its own Raid Activity
            // estimate (#199). Production's default is 5,000, which a seeded world cannot
            // hold without lifting the chart's peaks. 6 sits between the seed's raids:
            // Salvation's Edge (RAID_A) has 9 or 10 runs in that week and King's Fall 4, so
            // the first has an estimate and the second does not, with margin on both sides
            // (e2e/support/seed-world.ts, ACTIVITY_OTHER_RAIDS).
            ACTIVITY_MIN_RAID_RUNS: '6',

            // Keeps e2e telemetry out of the production Sentry bucket. The DSN is
            // hardcoded in sentry.server.config.ts so it cannot be unset from
            // here; this makes what still ships filterable. Browser-side traffic
            // is stopped outright in e2e/support/test-fixtures.ts.
            SENTRY_ENVIRONMENT: 'e2e',

            // The server half of the pin. Explicit here because `next start`
            // loads .env, and only a value set in webServer.env overrides it for
            // the child. See E2E_PAGE_TOKEN_SECRET.
            PAGE_TOKEN_SECRET: E2E_PAGE_TOKEN_SECRET,

            // The admin page's login, explicit for the same reason. See E2E_ADMIN_USERNAME.
            ADMIN_STATS_USERNAME: E2E_ADMIN_USERNAME,
            ADMIN_STATS_PASSWORD: E2E_ADMIN_PASSWORD,
        },
    },
});
