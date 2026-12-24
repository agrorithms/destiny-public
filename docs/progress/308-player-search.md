# #308 Player search: suggestions match the typed text

Spec: [#308](https://github.com/agrorithms/destiny-public/issues/308). Out of scope: #309.

### Run state — #308
Path full · UI yes · base main @ 14ad04c · models: defaults · pass: implement (in progress)
Suite: not run · Mutation: not run
Decisions:
- Start (2026-12-24): seams approved, with the eight gap decisions and the defaults below. `CONTEXT.md` glossary entries are the first commit. `AGENTS.md` is left alone.
Open findings: none
Follow-up candidates: none
Waiting on: nothing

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

1. Combobox roles, red then green
   - [ ] `e2e/support/player-search.ts` (new): both searches held and released by the spec
   - [ ] `e2e/player-search.spec.ts` (new): the two screen reader specs
   - [ ] `src/components/PlayerSearch.tsx`: combobox, listbox, options, status region
2. Normalised search text, red then green
   - [ ] `src/lib/bungie/search-mapping.test.ts` (new)
   - [ ] `tests/routes/player-search.test.ts` (new)
   - [ ] `src/lib/bungie/search-mapping.ts`
   - [ ] `src/app/api/players/search/route.ts`
3. Bungie's "more pages", red then green
   - [ ] `src/lib/bungie/client-api.test.ts` (new)
   - [ ] `src/lib/bungie/types.ts`, `src/lib/bungie/client-api.ts`
4. The pure module, red then green per group (list, Enter, messages)
   - [ ] `src/components/player-search.test.ts` (new)
   - [ ] `src/components/player-search.ts` (new)
5. Behaviour specs, red then green
   - [ ] `e2e/player-search.spec.ts`
   - [ ] `src/components/PlayerSearch.tsx`: rewrite over the pure module
6. Proofs and docs
   - [ ] deliberate breaks, `mutate:diff`
   - [ ] `docs/e2e-coverage.md`

## Red runs and bite proofs
