# #314 — Just Finished: the panel says why nothing new is showing

Parent: #311. Built on #313, whose branch is the base.

### Run state — #314
Path full · UI yes · base feat/313-just-finished-refresh @ a585320 · models: defaults · pass: finish (waiting)
Suite: pass @ 9554420 (e2e 309, visual:check 92) · Mutation: 100% overall (13/13) @ 60088bf
Decisions:
- API approved: `GET /api/recent-finishes` gains `notice`: `null`, `'quiet'`, `'maintenance'` or `'unavailable'`, worked out on every request, outside the 15-second copy. A closed database answers 200 `{ finishes: [], notice: 'unavailable' }` instead of 503. Unexpected errors stay 500. Maintenance and unavailable are `no-store`.
- Unavailable beats maintenance, which beats quiet.
- A message change waits with the rows while the panel is held; with no rows showing, updates apply at once.
- A failed first load shows the heading and the unavailable message (replaces #312 and #313's hidden panel). An empty list shows the quiet message.
- `home-maintenance` becomes a lasting `visual:check` page.
- Seams approved: route tests on real SQLite, the homepage Playwright spec.
- Added by the owner, own commit: while the panel is held and new finishes wait, the right-hand end of the heading line says "3 new finishes waiting" ("10+" when all ten are new). Plain muted text, not a button, not a live region. Counts only rows visible at that width. Nothing in the panel moves when it appears or goes.
- Findings: fix C1; keep the panel's maintenance message beside the site-wide banner; leave the age wrap below, no ticket.
Open findings:
- C1/O1 · `JustFinished.tsx` · a mouse already on the panel while it loads doesn't hold the rows, because the loading and loaded panels are now one element; key the loading panel, with a spec · fixed in 585e488
- S1 · `docs/cloudflare.md`, `route.ts` comments claim quiet is never cached · fixed in 9554420
- S2 · `e2e/support/recent-finishes.ts` comment: the route keeps rows, not its answer · fixed in 9554420
- S3 · `tests/helpers/db-quiesce.ts` comment: "503 path" · fixed in 9554420
- S4 · `e2e/visual.spec.ts` comment, `docs/e2e-coverage.md` wrapping · fixed in 9554420
Follow-up candidates:
- In a narrow window a held row can still grow a line when its age reaches "10m" (from #313) · declined by the owner
Waiting on: the yes to push and open the PR into #313's branch

## Files

Commits 1 and 2 (red, code): the route says which message applies
- [x] `tests/routes/recent-finishes.test.ts`
- [x] `src/app/api/recent-finishes/route.ts`, `src/lib/db/queries.ts` (the 30-minute constant)

Commits 3 and 4 (red, code): the panel shows it
- [x] `e2e/just-finished.spec.ts`
- [x] `src/components/JustFinished.tsx`

Commits 5 and 6 (red, code): new finishes waiting
- [x] `e2e/just-finished.spec.ts`
- [x] `src/components/JustFinished.tsx`

Commit 7: the maintenance screenshot
- [x] `e2e/visual.spec.ts`, `e2e/maintenance-banner.spec.ts` (comment)

Commit 8: docs
- [x] `docs/e2e-coverage.md`, `docs/cloudflare.md`

Simplify pass
- [x] `src/app/api/recent-finishes/route.ts`, `src/components/JustFinished.tsx`
- [x] `tests/routes/recent-finishes.test.ts`, `e2e/just-finished.spec.ts`, `e2e/visual.spec.ts` (no assertion changed)

Review fixes (S1 to S4 in 9554420; e2e 309 and visual:check 92 pass there)
- [x] C1: `e2e/just-finished.spec.ts` (red 2123f9f), `src/components/JustFinished.tsx` (585e488)
- [x] S1: `docs/cloudflare.md`, `src/app/api/recent-finishes/route.ts` (comment)
- [x] S2: `e2e/support/recent-finishes.ts` (comment)
- [x] S3: `tests/helpers/db-quiesce.ts` (comment)
- [x] S4: `e2e/visual.spec.ts` (comment), `docs/e2e-coverage.md`

## Red runs and bite proofs

| Chunk | Red |
|---|---|
| Which message applies (route) | 10 of 10 new tests failed at 1d67393; the other 19 passed |
| The panel's messages | 10 failed at c3e6009, on the missing message; the other 11 passed |
| New finishes waiting | 3 of 3 failed at effe703 |
| C1, a mouse already on the panel while it loads | 1 of 1 failed at 2123f9f, on the missing "1 new finish waiting"; passes with 585e488 |

- Playwright: seven deliberate breaks in one build, each caught: `docs/e2e-coverage.md`.
- Mutation (`mutate:diff -- a585320...HEAD --typecheck`) at a7df2ef: 100% overall, 13 killed, 0 survived,
  0 uncovered, 8 compile errors. No kill loop needed. `JustFinished.tsx` is Playwright's.
