# #314 — Just Finished: the panel says why nothing new is showing

Parent: #311. Built on #313, whose branch is the base.

### Run state — #314
Path full · UI yes · base feat/313-just-finished-refresh @ a585320 · models: defaults · pass: implement (in progress)
Suite: not run · Mutation: not run
Decisions:
- API approved: `GET /api/recent-finishes` gains `notice`: `null`, `'quiet'`, `'maintenance'` or `'unavailable'`, worked out on every request, outside the 15-second copy. A closed database answers 200 `{ finishes: [], notice: 'unavailable' }` instead of 503. Unexpected errors stay 500. Maintenance and unavailable are `no-store`.
- Unavailable beats maintenance, which beats quiet.
- A message change waits with the rows while the panel is held; with no rows showing, updates apply at once.
- A failed first load shows the heading and the unavailable message (replaces #312 and #313's hidden panel). An empty list shows the quiet message.
- `home-maintenance` becomes a lasting `visual:check` page.
- Seams approved: route tests on real SQLite, the homepage Playwright spec.
- Added by the owner, own commit: while the panel is held and new finishes wait, the right-hand end of the heading line says "3 new finishes waiting" ("10+" when all ten are new). Plain muted text, not a button, not a live region. Counts only rows visible at that width. Nothing in the panel moves when it appears or goes.
Open findings: none
Follow-up candidates: none
Waiting on: nothing

## Files

Commits 1 and 2 (red, code): the route says which message applies
- [ ] `tests/routes/recent-finishes.test.ts`
- [ ] `src/app/api/recent-finishes/route.ts`, `src/lib/db/queries.ts` (the 30-minute constant)

Commits 3 and 4 (red, code): the panel shows it
- [ ] `e2e/just-finished.spec.ts`
- [ ] `src/components/JustFinished.tsx`

Commits 5 and 6 (red, code): new finishes waiting
- [ ] `e2e/just-finished.spec.ts`
- [ ] `src/components/JustFinished.tsx`

Commit 7: the maintenance screenshot
- [ ] `e2e/visual.spec.ts`, `e2e/maintenance-banner.spec.ts` (comment)

Commit 8: docs
- [ ] `docs/e2e-coverage.md`, `docs/cloudflare.md`

## Red runs and bite proofs
