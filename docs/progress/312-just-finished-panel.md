# #312 — Just Finished: the homepage panel lists the latest raid finishes

Parent: #311. Follow-ups on the same panel: #313 (refreshing), #314 (messages).

### Run state — #312
Path full · UI yes · base main @ c20fa19 · models: defaults · pass: implement (in progress)
Suite: not run · Mutation: not run
Decisions:
- API approved: `GET /api/recent-finishes` → `{ finishes: [{ instanceId, raidName, difficulty, checkpoint, durationSeconds, endedAt, kills, deaths, finishers: [{ membershipId, membershipType, displayName }] }] }`, at most 10 rows. Until #314: 503 when the database is closed for cleanup, 500 for other errors, neither cached.
- Cloudflare: the owner adds a cache rule like live-stats' at deploy; record it as pending in `docs/cloudflare.md`.
- Headers as live-stats (`s-maxage=15, stale-while-revalidate=30`); the panel fetches with `cache: 'no-store'`.
- Until #314, the whole panel is hidden when the list can't be loaded.
- Seams approved: route tests on real SQLite, unit tests for the age text, one Playwright homepage spec.
- "Ended … ago" is worked out when the list loads; ticking is #313.
Open findings: none
Follow-up candidates:
- Leaderboard profile links may use the `pgcr_players` platform type, which is 0 for about 0.5% of finishers · a separate bug, to be confirmed
Waiting on: nothing

## Files
