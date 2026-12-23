# Environment variables: tuning knobs

> Moved from `CLAUDE.md` on 2026-11-21. `CLAUDE.md` keeps the core, Archive and Web variables;
> this file holds the tuning knobs whose *value* matters for a reason the code doesn't explain.
> The scripts named at the bottom list every knob and its default.

## Tuning

- `SQLITE_BUSY_TIMEOUT_MS` (30000) — how long any process waits on a competing write lock before SQLITE_BUSY. The wait blocks that process's event loop.
- `CRAWLER_MEMBER_RESOLVE_CONCURRENCY` (4) — member resolution runs concurrently rather than one-at-a-time; sequential resolution of the full `CRAWLER_MEMBER_RESOLVE_LIMIT` could run ~25 × fetch-timeout ≈ 12.5 min and trip the poll watchdog on its own.
- `BUNGIE_GAME_SERVER_BACKOFF_SEC` (2) — self-imposed per-key pause when Bungie returns ErrorCode 1672 `DestinyThrottledByGameServer`, which arrives with `ThrottleSeconds: 0`.
- `CRAWLER_CLEANUP_BATCH_SIZE` (500) — expired PGCRs deleted per cleanup transaction, sized to keep each write-lock hold sub-second; one whole-backlog DELETE would hold the write lock for minutes and freeze the crawler's event loop. `CRAWLER_CLEANUP_YIELD_MS` (25) pauses between batches so the session/crawl loops and the scanner interleave.
- `SCANNER_HOLE_EMPTY_BATCHES` (5) — empty batches in a row (every id `not_found`, nothing else) before the scanner crosses an Id Hole onto the lowest stored id past the Scanner Position; about 60s at prod's timing. Too low and a quiet spell at the Leading Edge crosses on the crawler's newest row, skipping ids about to appear; too high and each hole stalls the scanner longer. Read only in `DEFAULT_SCANNER_CONFIG`, as `workers` is.
- `SCANNER_LAG_THRESHOLD_SEC` (900) — how long ago the newest scanner-stored raid may have ended before `/api/status` reports degraded ([ADR 0011](adr/0011-the-scanner-is-the-primary-pgcr-source.md)). Read only in `src/app/api/status/route.ts`. 900 sits above the scanner's normal catch-up: in the week to 2026-11-21, 296,415 of its 300,677 PGCRs were stored within 15 minutes of the raid ending. Too low and a quiet spell flips the site degraded for nothing; too high and a stopped scanner stays hidden, as in the 52-hour outage of 2026-11-03. Floored at 60. No maintenance exemption: no raids end during Bungie maintenance, so the check reads degraded then. The read walks `idx_pgcrs_ended` newest-first, about 38 ms median on the x86 dev machine against a copy whose newest 135k rows are crawler-sourced; prod's ARM box runs about 2x slower, so expect about 75–80 ms per `/api/status` during a scanner outage, on every request: Cloudflare bypasses its cache for `/api/status` in every state ([`cloudflare.md`](cloudflare.md) Cache Rule 1), so each one reaches origin, and while degraded the response is also no-store, so browsers don't cache it either.

## Maintenance Pause

- `BUNGIE_MAINTENANCE_GRACE_MS` (120000) — how long a Maintenance Pause (`CONTEXT.md`) is still reported after its fixed period (`BUNGIE_SYSTEM_DISABLED_PAUSE_MS`, 300000), while the crawler and the scanner ask Bungie again. The first proper answer ends it early and another maintenance answer renews the pause, so the full length is only reached when no answer comes. It must be longer than the slowest first answer, which is `BUNGIE_FETCH_TIMEOUT_MS` (30000) plus the rest of the session poll that request belongs to, because a poll records maintenance only once all its checks are done. Shorter than that, a long outage reads as over for a moment every five minutes, and each of those gaps starts a new event, with a new chance for a Downtime Cleanup. Longer, a crawler and scanner that hang or stop during maintenance keep the site saying Bungie is down for that much longer. `0` turns the grace off; a negative or unreadable value means the default. The crawler and the scanner read it at run time from their own environment, so give both the same value and restart both after changing it. The recorded end of the pause, `bungieMaintenanceUntil`, includes it.

## Downtime Cleanup

The Downtime Cleanup (`CONTEXT.md`) runs an integrity check, `VACUUM` and `ANALYZE` during a Maintenance Pause, with the database closed to every process. The crawler and the scanner read both variables at run time from their own environment, so restart both after changing either.

- `BUNGIE_MAINTENANCE_CLEANUP_ENABLED` (unset, which is off) — whether a Maintenance Pause may start a Downtime Cleanup. Only the exact string `true` turns it on; `1`, `TRUE` or a typo leave it off. Off, a pause takes no snapshot, closes nothing and runs no `VACUUM`; the pause itself is unchanged. It defaults off because a process killed during the cleanup (a deploy, a reboot) leaves the database shut to every process until someone resets it by hand: the steps are in [`decisions.md`](decisions.md), 2026-12-21. Before turning it on, make that interruption recover by itself, and confirm #9044 is deployed, since the cleanup ends with `ANALYZE`. `npm run db-maintenance` ignores the switch: it is the operator's own decision to run.
- `BUNGIE_MAINTENANCE_CLEANUP_DELAY_MS` (60000) — how long after a Maintenance Pause starts the cleanup may begin. It must be shorter than the pause's fixed period (`BUNGIE_SYSTEM_DISABLED_PAUSE_MS`, 300000), because a cleanup never starts in the grace: the workers are calling Bungie by then, and closing the database on a scanner mid-request can lose the raids it was fetching for good. With a longer delay, a cleanup runs only if another maintenance answer renews the pause. The default used to be 300000, equal to the pause, so the cleanup was eligible only for as long as a second maintenance answer extended the pause: 1.6 seconds when measured, and never when only one worker met maintenance. At 60000 one answer leaves about four minutes to start in. A cleanup still runs at most once per pause, however often maintenance answers renew it, and once per 48 hours.

## Active sessions

Active-session display (`/active-sessions` + the StatsBar/OG count): `ACTIVE_SESSION_DISPLAY_LIMIT` (default 600 — max **fireteams** rendered; counted in fireteams, never rows) and `ACTIVE_SESSION_ROW_SCAN_LIMIT` (default 3000 — max raw per-player rows scanned before dedupe). These are two different units and must stay separate: `active_sessions` is keyed by `membership_id`, so one fireteam yields up to 6 rows, and capping rows silently drops the longest-running raids. See `docs/adr/0001-fireteam-denominated-display-cap.md`. Verify with `npx tsx scripts/verify-active-session-limit.ts` (needs the crawler running — 900s freshness window).

Active-session poll backoff (players found offline/private are snoozed instead of re-polled every cycle; maintained by `recordSessionCheck` on `players.next_session_eligible_at`): `SESSION_OFFLINE_BACKOFF_BASE_SEC` (default 120), `SESSION_OFFLINE_BACKOFF_CAP_SEC` (default 960 ≈ 16 min), `SESSION_PRIVACY_BACKOFF_SEC` (default 21600 = 6h).

Active-session poll requests (a player the crawler checks on its next cycle; the profile page sends them through `profile-viewed`): `ACTIVE_SESSION_POLL_REQUEST_MAX_PER_CYCLE` (default 20 — requested players with no session row polled per cycle, one GetProfile each, on top of `CRAWLER_SESSION_POLLING_LIMIT`) and `ACTIVE_SESSION_POLL_REQUEST_QUEUE_MAX` (default 200 — pending no-row requests; an enqueue beyond it is refused). A request on a player who already has a row only marks it due for re-verify, inside `ACTIVE_SESSION_STALE_REVERIFY_LIMIT`; a player in session privacy backoff is declined.

`ACTIVE_SESSION_POLL_REQUEST_GLOBAL_PER_MIN` (default 60) and `ACTIVE_SESSION_POLL_REQUEST_COOLDOWN_SEC` (default 300) — web-side limits on `POST /api/players/profile-viewed`: one limiter across all callers and a per-player cooldown started only by an accepted request. In memory and per web process, so up to twice the value under PM2 cluster x2; neither is keyed on the caller's address.

## History-crawl requests

History-crawl requests (`profile-viewed`, the viewed player only): `HISTORY_CRAWL_REQUEST_GLOBAL_PER_MIN` (default 60) and `HISTORY_CRAWL_REQUEST_QUEUE_MAX` (default 200 — profile-view rows in `crawl_queue`; the crawler's own session-end enqueues are not counted or capped). The limiter is web-side and in memory per process, so up to twice the value under PM2 cluster x2; the queue cap is enforced in SQLite and holds across processes. Neither is keyed on the caller's address; the per-player cooldown is a fixed 120s.

## Full list

`scripts/start-crawler.ts`, `scripts/start-scanner.ts`, `scripts/discover.ts`.
