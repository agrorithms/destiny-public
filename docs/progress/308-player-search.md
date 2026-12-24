# #308 Player search: suggestions match the typed text

Spec: [#308](https://github.com/agrorithms/destiny-public/issues/308). Out of scope: #309.

### Run state — #308
Path full · UI yes · base main @ 14ad04c · models: defaults · pass: done; fix done @ 1ad0493; review done; simplify done @ 23c2e5e
Suite: pass @ 827861f (e2e 283, visual:check 86) · Mutation: 100% overall (232/232) @ 827861f
Decisions:
- Start (2026-12-24): seams approved, with the eight gap decisions and the defaults below. `CONTEXT.md` glossary entries are the first commit. `AGENTS.md` is left alone.
- Findings (2026-12-24): fix I2, C1/S1, C2, C3/S2, S3; keep I1; replace the glossary example (S5). The unpushed branch was rewritten for S5, so SHAs here are the new ones.
- C1/S1 is fixed by not asking Bungie when five or more digits follow the `#`: every code has exactly four, so nobody can match. This adds a case to the spec's skip rule.
- I2 adds to the spec: an arrow key cancels a remembered Enter.
- #307: tick off this component's two warnings only after the PR merges.
Open findings:
- I1 · eslint.config.mjs · `docs/handoffs/**` ignored, outside the approved seams · kept
- I2 · player-search.ts · an arrow key doesn't cancel a remembered Enter · fixed
- C1/S1 · player-search.ts · the typed-code filter skips Bungie's rows, so with five or more digits Enter could open another code · fixed
- C2 · PlayerSearch.tsx · focus stays in the box after a player is opened; a phone keyboard may stay up (inferred) · fixed
- C3/S2 · PlayerSearch.tsx · a scrolling listbox is probably a stray tab stop (inferred) · fixed
- S3 · PlayerSearch.tsx · error text lacks the light-theme red used elsewhere · fixed
- S5 · CONTEXT.md · the glossary's example name · fixed
- S4 · client-api.ts docblock · safe polish · fixed
- S6 · e2e-coverage.md stale to-do · safe polish · fixed
- S7 · player-search.spec.ts `expectStillAtStart` is async for nothing · safe polish · fixed
- C4 · player-search.spec.ts · "Bungie isn't asked" is checked before the 700 ms timer could fire, so it can't fail (test only) · fixed
- C5 · player-search.test.ts · one `shouldAskBungie` case has a Base Name too short to reach the rule it is about (test only) · fixed
Follow-up candidates: none
Waiting on: nothing; push and PR approved 2026-12-24

## Approved seams

- Pure module `src/components/player-search.ts`, unit tests beside it. It derives the list, messages and Enter behaviour. The component keeps timers, requests and rendering, and no effect sets state.
- `parseQuery` returns the normalised text; the search route and the browser both use it. The route's response shape doesn't change.
- `searchBungiePlayerClient` returns `{ players, hasMore }`.
- `e2e/player-search.spec.ts` drives the real box, with helpers in `e2e/support/player-search.ts`. The local endpoint is held by a gate and then continued to the real server; only Bungie is stubbed. No sleeps.
- The spec seeds its own players (namespace 94). `seedStaticWorld` doesn't change.
- Roles land first, so the behaviour reds fail for the right reason.
- Cases already green before the fix get a deliberate break, batched into one build.

## Decisions on gaps in the spec

1. When 1-4 digits of a code are typed, fetched rows with another code are not shown.
2. One listed result doesn't count as a clear answer while Bungie reports more pages (departs from the spec's wording).
3. Two memberships with the same full Bungie Name: Enter opens the first listed, local before Bungie.
4. While narrowing, "still matches" means contains. #309 changes it to starts with.
5. Hover is styling only. It never sets the highlight.
6. Clicking or tabbing out of the search also cancels a remembered Enter.
7. Extra message states:
   - rows shown, local pending: "Searching…" under them
   - local results, Bungie failed: results plus the Bungie error
   - local failed, Bungie found nothing or was skipped: the search error, not "No players found"
   - more Bungie pages but no rows: "No players found" plus the "More players on Bungie" line
8. The "Multiple players can share the same base name" hint and its condition stay, computed from the current text.

Defaults:
- Escape clears the highlight. The first down arrow after it reopens the list, the next highlights the first row.
- Focusing the box reopens the list, except after Escape. Clicking outside closes it.
- Enter after Escape applies the rule but doesn't reopen the list.
- A row kept from the previous list can be opened by Enter only if it is highlighted or is an exact match for the new text.

## Files

0. Commit gate
   - [x] `eslint.config.mjs`: skip the gitignored `docs/handoffs/`; a script there failed lint and blocked every commit

1. Combobox roles, red then green
   - [x] `e2e/support/player-search.ts` (new): both searches held and released by the spec
   - [x] `e2e/player-search.spec.ts` (new): the two screen reader specs
   - [x] `src/components/PlayerSearch.tsx`: combobox, listbox, options, status region
2. Normalised search text, red then green
   - [x] `src/lib/bungie/search-mapping.test.ts` (new)
   - [x] `tests/routes/player-search.test.ts` (new)
   - [x] `src/lib/bungie/search-mapping.ts`
   - [x] `src/app/api/players/search/route.ts`
3. Bungie's "more pages", red then green
   - [x] `src/lib/bungie/client-api.test.ts` (new)
   - [x] `src/lib/bungie/types.ts`, `src/lib/bungie/client-api.ts`
4. The pure module, red then green per group (list, Enter, messages)
   - [x] `src/components/player-search.test.ts` (new)
   - [x] `src/components/player-search.ts` (new)
5. Behaviour specs, red then green
   - [x] `e2e/player-search.spec.ts`
   - [x] `src/components/PlayerSearch.tsx`: rewrite over the pure module
6. Proofs and docs
   - [x] deliberate breaks, `mutate:diff`
   - [x] `docs/e2e-coverage.md`
7. Simplify
   - [x] `search-mapping.ts` holds the row mapping, the two search minimums and Bungie's `hasMore`; the route, the browser client and the pure module use them
   - [x] `PlayerSearch.tsx`: every state change goes through `update` or `submit`
   - [x] spec helpers: `nextPaint`, one `release`

8. Review fixes
   - [x] C1/S1, I2: `player-search.ts`
   - [x] C2, C3/S2, S3: `PlayerSearch.tsx`
   - [x] S4: `client-api.ts` comment; S6: `docs/e2e-coverage.md`; S7: `player-search.spec.ts`

## Red runs and bite proofs

Red runs:

| What | Red | Commit |
| --- | --- | --- |
| Screen reader specs (Playwright) | 2 of 2: no combobox role | `2bf7a48` |
| `parseQuery` and the route | 8 of 11 | `eb23384` |
| Bungie's more pages | 2 of 6 | `f154b1c` |
| Pure module: list, highlight, closing | 27 of 31 (typed stub) | `b44cc88` |
| Pure module: Enter | 11 of 19 | `e18feb2` |
| Pure module: messages | 11 of 15 | `c5b4e26` |
| Behaviour specs (Playwright) | 20 of 22, against the old component with the roles added | `131c52f` |
| Review fixes, unit: codes of five digits or more, an arrow key after Enter | 5 of 78; the leading-zero tests were green, as pins | `55a9b0a` |
| Review fixes (Playwright): the same two, focus after opening, the list as a Tab stop, the error's contrast | 5 of 5 | `55a9b0a` |

C2 and C3 were inferred from the code; both are real in Chromium. After the click the box was still
focused, and the second Tab from the box went to the scrolling list instead of leaving the search.

What the behaviour specs showed on the old component:

- Tracked Player hidden when Bungie answers first: 0 rows, 1 expected.
- Finished name, Bungie first: 2 rows, 1 expected. **Local first passed**, so it needs a break.
- Rows that still match while loading: gone.
- Earlier exact match: Bungie never asked for the next text.
- "No players found" while Bungie was still pending.
- Early Enter: opened the first player of the previous list.
- Enter on a shared Base Name: opened one of them.
- Early Enter and early Search button on a full Bungie Name: opened nobody.
- First row highlighted by itself. List reopened after Escape. Box not cleared after opening.

Red for a reason other than the one the spec is about, or green, so each needed a break: local answering
first; `Name #1234` (fixed by the earlier parser commit); one search failing; an Enter cancelled by typing,
Escape, clicking elsewhere and tabbing out; scrolling to the highlight; the phone layout.

Breaks, two builds, all reverted: every spec above failed on its own break. The table is in
`docs/e2e-coverage.md` (2026-12-24). At `9307619` on a fresh build: 24 of 24 specs, twice each.

Mutation at `9307619`, full run with `--typecheck`: 100% (220 of 220 scored; 94 compile errors, 5
static). The first run had 15 survivors; one kill loop. No disable comments.

Mutation at `954922a`, after the review fixes, full run with `--typecheck`: 100% (232 of 232 scored; 98
compile errors, 5 static). The run before it had 3 survivors; one kill loop. No disable comments.

C4 and C5, tests only, each proved by one break, reverted: without the component's `shouldAskBungie` check
the browser spec shows "More players on Bungie…"; with the digit rule read from the first `#`, the unit
case fails.

## Local check steps (for the PR)

1. `npm run dev`, open http://localhost:3000. Type part of a Tracked Player's name: rows appear, none
   highlighted. Finish the name: rows that don't match go at once.
2. Type a shared name and press Enter: nothing opens. Type a full `Name #1234` and press Enter at once:
   that player opens and the box clears.
3. Escape closes the list and it stays closed; the down arrow reopens it.
4. Bungie's half can't be tried on localhost: Bungie refuses the public key there, so the list ends with
   "Bungie request failed." After deploying, on prod: type part of a Tracked Player's name and wait about
   3 seconds (the player must stay listed), then the whole Base Name of somebody untracked (they appear
   below the tracked rows).
