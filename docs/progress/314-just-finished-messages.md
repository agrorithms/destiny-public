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
