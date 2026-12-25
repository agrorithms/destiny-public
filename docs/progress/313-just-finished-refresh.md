# #313 — Just Finished: the panel keeps itself up to date

Parent: #311. Built on #312, whose branch is the base.

### Run state — #313
Path light · UI yes · base feat/312-just-finished-panel @ de579ff · models: defaults · pass: finish (waiting for the go-ahead)
Suite: pass @ f5a8ca6 (e2e 299, visual:check 86, vitest 1658) · Mutation: no mutants to score (comments only) @ f5a8ca6
Decisions:
- Start approved: light path, seams all in `e2e/just-finished.spec.ts`, the fade checked by eye.
- Only a mouse, or keyboard focus that shows (`:focus-visible`), holds the rows. A tap, or a click that leaves focus on a link, doesn't.
- Back on the tab with keyboard focus still in the panel: fetch at once, rows held until focus leaves.
- A first load that fails leaves the panel out, as in #312, until a refresh succeeds.
Open findings:
- C1 · `JustFinished.tsx` `useHold` · focus restored to a clicked link on return to the tab might count as keyboard focus and hold the rows · proposed decline: Chromium restores it without `:focus-visible` (`docs/e2e-coverage.md`)
- C2 · `JustFinished.tsx` `useHold` comment was wrong about taps · fixed
- S1 · `pointer.ts` `isMouse` comment named only two callers · fixed
Follow-up candidates: none
Waiting on: decline C1, push, and open the PR into #312's branch?

## Files

Commit 1 (red): the refresh specs
- [x] `e2e/just-finished.spec.ts`

Commit 2: the panel
- [x] `src/components/JustFinished.tsx`, `src/app/globals.css`

Commit 3: docs
- [x] `docs/e2e-coverage.md`

Review fixes (comments only)
- [x] `src/components/JustFinished.tsx`, `src/lib/chart/pointer.ts`

## Red runs and bite proofs

- Red: 9 of 9 new specs failed at 6475c57 (the 8 others passed); 17 of 17 pass at 79027c9.
- Six deliberate breaks in one build, each caught: `docs/e2e-coverage.md`.
- Fade checked by eye, light and dark, from frames at 0, 250, 600 and 999 ms; it ran to the end by itself.
- The only `.ts` change under `src/` is a comment in `pointer.ts`.
