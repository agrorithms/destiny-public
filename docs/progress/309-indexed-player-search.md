# #309: fast indexed local player search

Spec: [#309](https://github.com/agrorithms/destiny-public/issues/309). Builds on #308 (merged).

### Run state — #309
Path full · UI yes · base main @ 9a4209f · models: defaults · pass: implement (in progress)
Suite: not run · Mutation: not run
Decisions:
- Start (2026-12-24): branch, path and seams approved, with the decisions below.
Open findings: none
Follow-up candidates:
- `scripts/discover.ts` always passes a null code, so a renamed player keeps the old one · existing bug
- a session check on a requested player stores the Base Name as the Platform Name (`active-sessions.ts:162`) · existing bug
- the scanner and bulk discovery use `code || null`, which would drop code `0000` · existing bug, no stored player has it
Waiting on: nothing

## Decisions

1. A typed code filters names that start with the text before `#`; the Base Name need not be complete.
   Exact names first. Platform Names are ignored once a code is typed. To keep this fast the code is a
   third column of the first index: `(search_name, last_seen_at, bungie_global_display_name_code)`.
   This is an approved change to the ticket's schema. The second index is
   `(search_platform_name, last_seen_at)`.
2. The shared helper does more than ignore case: it also applies `parseQuery`'s trimming and `#` spacing
   to stored names, treats final sigma `ς` as `σ`, and lowercases `İ` to plain `i`. `ı` stays separate.
   Displayed names don't change.
3. Five or more digits after `#`: no results. Other text after `#`, such as `C#dev`: the whole text is
   searched as a name. A Platform Name that looks like `Name#1234` is read as a Bungie Name when typed.
4. The fill runs with the indexes in place, and compares every row, so a re-run repairs stale rows.
5. A writer may use two statements in one transaction: the upsert returning the row's final names, then
   an update of the search columns if they differ.
6. The name backfill never inserts, so its "new player" test is that a player it gives a Base Name is
   searchable by it straight away.
7. A player with no Base Name ranks as a Bungie Name match, through their Platform Name.
8. Enter, after a full four-digit code, opens only an exact match or a highlighted row, never a lone
   partial match. Narrowing while typing changes from "contains" to "starts with", and ignores Platform
   Names once a code is typed. The browser compares names with the same shared helper.

## Index timings behind decision 1

Scratch copy of a 1.5M-player Tracker, x86, SQLite 3.51.2, medians. The code column costs 4.6 MB.

| Search | Without the code | With the code |
|---|---|---|
| `s#9` | 291 ms | 8.7 ms |
| `th#9` | 66 ms | 2.0 ms |
| `s` | 16.1 ms | 18.1 ms |
| `th` | 3.7 ms | 3.7 ms |
| `shadow` | 0.8 ms | 0.7 ms |

## Files

1. The name rules, red then green
   - [x] `src/lib/bungie/search-mapping.test.ts`
   - [x] `src/lib/bungie/search-mapping.ts`: `toSearchKey`, `parseNameSearch`
2. The search, red then green
   - [x] `tests/db/player-search.test.ts` (new), `tests/db/player-search-index.test.ts` (new)
   - [x] `src/lib/db/schema.ts`: two columns, two indexes
   - [x] `src/lib/db/search-names.ts` (new): the one place that writes the two columns
   - [x] `src/lib/db/queries.ts`: the search, and the crawler's upsert
   - [x] `src/app/api/players/search/route.ts`, `tests/routes/player-search.test.ts`
3. The other four writers, red then green
   - [x] `tests/db/player-name-writers.test.ts` (new)
   - [x] `src/lib/scanner/index.ts`, `src/lib/discovery/snowball-concurrent.ts`
   - [x] `scripts/discover.ts`, `scripts/cleanup/backfill-player-names.ts`
4. The fill, red then green
   - [ ] `tests/scripts/backfill-search-names.test.ts` (new)
   - [ ] `src/lib/db/search-names.ts`, `scripts/backfill-search-names.ts` (new), `package.json`
5. The browser's rules, red then green
   - [ ] `src/components/player-search.test.ts`
   - [ ] `src/components/player-search.ts`
6. The local delay, red then green
   - [ ] `e2e/player-search.spec.ts`, `e2e/support/player-search.ts`
   - [ ] `src/components/PlayerSearch.tsx`
7. Proofs and docs
   - [ ] `mutate:diff`
   - [ ] measured criteria, on a scratch copy
   - [ ] `docs/decisions.md`: the runbook
   - [ ] `docs/e2e-coverage.md`
