# #312 — Just Finished: the homepage panel lists the latest raid finishes

Parent: #311. Follow-ups on the same panel: #313 (refreshing), #314 (messages).

### Run state — #312
Path full · UI yes · base main @ c20fa19 · models: defaults · pass: finish (waiting for approval)
Suite: pass @ 99e8215 · Mutation: 100% overall (58/58) @ 99e8215
Decisions:
- API approved: `GET /api/recent-finishes` → `{ finishes: [{ instanceId, raidName, difficulty, checkpoint, durationSeconds, endedAt, kills, deaths, finishers: [{ membershipId, membershipType, displayName }] }] }`, at most 10 rows. Until #314: 503 when the database is closed for cleanup, 500 for other errors, neither cached.
- Cloudflare: the owner adds a cache rule like live-stats' at deploy; record it as pending in `docs/cloudflare.md`.
- Headers as live-stats (`s-maxage=15, stale-while-revalidate=30`); the panel fetches with `cache: 'no-store'`.
- Until #314, the whole panel is hidden when the list can't be loaded.
- Seams approved: route tests on real SQLite, unit tests for the age text, one Playwright homepage spec.
- "Ended … ago" is worked out when the list loads; ticking is #313.
- Findings: Morgeth runs keep the Checkpoint badge. Full Clear is a strict criterion: a run the data can't show to be one counts as a Checkpoint Run. Note it in a code comment.
- Findings: the three candidates below stay follow-ups.
Open findings:
- S1 · `queries.ts` `checkpoint` · every Morgeth Pantheon finish gets a Checkpoint badge, because Bungie never reports a fresh start for that raid (0 of 19,090 finishes in 7 days) · declined: the owner keeps the badge; comment added in 36854c6
- C1 · `e2e/just-finished.spec.ts` · the failure specs open the real leaderboard while the extra runs are seeded, so its cached copy can outlive them; stub `/api/leaderboard` there · fixed in 99e8215
- S3 · `raid-stats-view.ts` · imports `plural` through the Archive page's re-export · fixed in 36854c6
- C2/S2 · `queries.ts` `getRecentFinishes` comment · correct as written (the local Tracker's plan is `idx_pgcrs_raid_ended (ANY(raid_key) AND ended_at>?)`, a bounded skip-scan) but two reviewers misread it; reword, and add that plan below · fixed in 36854c6
Follow-up candidates:
- Leaderboard profile links, and perhaps the profile page's teammate links, use the `pgcr_players` platform type, which is 0 for some finishers (175 of 14,578 in a day) · confirmed; a separate bug
- The 15-second in-process copy in live-stats and this route could share one helper · touches both routes and the boundary differs
- `/player/{type}/{id}` links are hand-built in six places · older code; comment on #167
Waiting on: Finish — follow-ups, then push and PR

## Files

Commit 1: the shared age text
- [x] `src/lib/utils/helpers.ts`, `helpers.test.ts`
- [x] `src/app/player/[membershipType]/[membershipId]/PlayerProfileClient.tsx`

Commits 2 to 5: the query and the route, one red commit each (which runs and what a row says; order; names and totals; caching)
- [x] `tests/helpers/seed.ts` (found time)
- [x] `tests/routes/recent-finishes.test.ts`
- [x] `src/lib/db/queries.ts`
- [x] `src/app/api/recent-finishes/route.ts`

Commit 6: the panel
- [x] `e2e/support/seed-world.ts`, `e2e/just-finished.spec.ts`
- [x] `src/components/JustFinished.tsx`, `src/app/page.tsx`
- [x] `src/lib/bungie/difficulty.ts`, `src/app/leaderboard/page.tsx` (shared Difficulty labels)
- [x] `src/lib/utils/helpers.ts`, `src/components/LeaderboardTable.tsx` (shared raid.report run link)
- [x] `e2e/visual.spec.ts`

Commit 7: docs
- [x] `CONTEXT.md`, `docs/e2e-coverage.md`, `docs/cloudflare.md`

Simplify pass:
- [x] `queries.ts` labels a Checkpoint Run through the shared `FRESH_RUN`
- [x] `plural` moved from `src/app/gos10k/plural-copy.ts` (now a re-export) to `helpers.ts`, and the panel uses it
- [x] `e2e/support/recent-finishes.ts`: the seed-and-wait step both specs had; unread fixture fields removed

Review fixes:
- [x] C2, S1, S2, S3: `src/lib/db/queries.ts` (comments), `src/app/activity/raid-stats-view.ts`
- [x] C1: `e2e/just-finished.spec.ts`

Also touched: `tests/helpers/seed.ts` gained a per-member `membershipType`.

## Red runs and bite proofs

| Chunk | Red |
|---|---|
| Age text | 3 of 3 failed on a stub |
| Which runs count, what a row says | 5 of 5 failed on an empty list |
| Order and older runs | 4 of 7 failed on end-time order. The other three (an old run found just now, filling in underneath, older runs alone) failed on found order with no 30-minute rule |
| Who finished, kills and deaths | 4 of 4 failed |
| Caching and errors | 3 of 3 failed |
| Playwright | 6 of 6 failed without the panel; two deliberate breaks for the failure specs and the phone width are in `docs/e2e-coverage.md` |

Mutation (`mutate:diff -- c20fa19...HEAD --typecheck`): 100% overall at 99e8215, 58 killed, 0 survived,
0 uncovered, 25 compile errors, 4 static mutants ignored. One kill loop, before the simplify pass: the first run left 3 survivors and 1 uncovered,
killed by three assertions and by moving the found-order sort into the function.

## Query plan and time

Measured by calling `getRecentFinishes()` itself through better-sqlite3 (SQLite 3.51.2), x86, on scratch
copies of the 2026-12-23 backup: 1.5 GB, 1,184,366 runs. Three reads: recent runs, older runs, and one
members read for each run listed.

| Case | Statistics | First call | Median of 200 | 95th |
|---|---|---|---|---|
| Busy half hour, all 10 recent | as stored (old) | 35.7 ms | 0.82 ms | 1.47 ms |
| Busy half hour, all 10 recent | fresh `ANALYZE` | 61.3 ms | 0.85 ms | 1.38 ms |
| Nothing recent, all 10 older | as stored (old) | 6.7 ms | 0.47 ms | 0.56 ms |
| Nothing recent, all 10 older | fresh `ANALYZE` | 5.1 ms | 0.50 ms | 0.94 ms |

First calls include reading pages from disk, so they vary.

| Read | Plan, old statistics | Plan, fresh `ANALYZE` |
|---|---|---|
| Recent | `idx_pgcrs_ended_period_raid_clear (ended_at>?)`, sorted | the same |
| Older | `idx_pgcrs_ended (ended_at<?)`, ties sorted | `idx_pgcrs_ended_period_raid_clear (ended_at<?)`, ties sorted |
| Members | `pgcr_players` primary key `(instance_id=?)`, then `players` primary key | the same |

On the local `data/raid-tracker.db` (1,184,444 runs, its own stored statistics) the recent read's plan is
`SEARCH p USING INDEX idx_pgcrs_raid_ended (ANY(raid_key) AND ended_at>?)`, sorted: a skip-scan, which reads
the `ended_at` range within each raid in turn, not the whole index. The older read there uses
`idx_pgcrs_ended_period_raid_clear (ended_at<?)`, ties sorted.

Every plan is bounded by `ended_at`, whether the index starts with it or with the raid, so nothing is pinned
with `INDEXED BY`. A database with no statistics uses `idx_pgcrs_ended` for both run reads.
