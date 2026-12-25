# #313 — Just Finished: the panel keeps itself up to date

Parent: #311. Built on #312, whose branch is the base.

### Run state — #313
Path light · UI yes · base feat/312-just-finished-panel @ de579ff · models: defaults · pass: implement (in progress)
Suite: not run · Mutation: not needed unless `.ts` under `src/` changes
Decisions:
- Start approved: light path, seams all in `e2e/just-finished.spec.ts`, the fade checked by eye.
- Only a mouse, or keyboard focus that shows (`:focus-visible`), holds the rows. A tap, or a click that leaves focus on a link, doesn't.
- Back on the tab with keyboard focus still in the panel: fetch at once, rows held until focus leaves.
- A first load that fails leaves the panel out, as in #312, until a refresh succeeds.
Open findings: none
Follow-up candidates: none
Waiting on: nothing

## Files

Commit 1 (red): the refresh specs
- [x] `e2e/just-finished.spec.ts`

Commit 2: the panel
- [ ] `src/components/JustFinished.tsx`, `src/app/globals.css`

Commit 3: docs
- [ ] `docs/e2e-coverage.md`

## Red runs and bite proofs
