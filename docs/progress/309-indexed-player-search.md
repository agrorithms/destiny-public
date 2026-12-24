# #309: fast indexed local player search

Spec: [#309](https://github.com/agrorithms/destiny-public/issues/309). Builds on #308 (merged).

### Run state — #309
Path full · UI yes · base main @ 9a4209f · models: defaults · pass: finish (in progress)
Suite: pass @ 7d5ca09 (e2e 284, visual:check 86, no overflow) · Mutation: 97.5% overall (154/158) @ 768bad8
Decisions:
- Start (2026-12-24): branch, path and seams approved, with the decisions below.
- After implement: a first search over 50 ms, when its part of the index isn't in the OS file cache, is accepted.
- After implement: the name backfill script moves from the gitignored `scripts/cleanup/` to `scripts/`, tracked.
- After implement: the prod order is fill, build, restart `web` at once, fill again.
- Findings: fix O1 (90 a minute), C1, C2, C3, S1, S2, Q1 (partial index) and Q2. Q3, Q4 and the three existing bugs below become follow-ups. The `CLAUDE.md` wording is approved.
Open findings:
- O1 · middleware.ts · 30 searches a minute per address is easier to reach with the 150 ms delay; raise to 90? · fixed
- C1 · search route · `limit=abc` now answers 500, was 200 with no results · fixed
- C2 · search-mapping.ts · spaces around the last `#` count when the name itself has a `#` · fixed
- C3 · player-search.ts · `Skate#99` cut to `#99` keeps rows until the server answers · fixed
- S1 · player-search.test.ts · no test that a player with no Base Name ranks as a Bungie Name match · fixed
- S2 · backfill-player-names.ts · bad `--limit` or `--concurrency` values fail quietly · fixed
- Q1 · schema.ts · make `idx_players_search_platform_name` partial (not NULL)? 894,113 of 1,510,130 rows are NULL; 37.2 MB against 15.3 MB, same plan and speed on 3.51.2 · fixed
- Q2 · search-mapping.ts `filterByPartialCode` · still compares with `toLowerCase`, not `toSearchKey` · fixed
- Q3 · search route · returns `isExactFullMatch` and `isExactNameMatch`, which nothing reads · follow-up
- Q4 · the local and Bungie searches split `C#dev` differently, so Bungie is never asked · follow-up
- S6 · `CLAUDE.md` wording for the name-write rule · approved as proposed, added at Finish
- S3, S4, S5 · runbook and comment wording · safe polish, fixed
- C4 · backfill-player-names.ts · a bad `--limit` now processes every candidate, with no message · open
- S7 · the partial index isn't applied where an earlier commit of this branch already made the full one · checked: the local Tracker has neither, no action
- S8 · tests/README.md · the new middleware test wasn't in the layout · fixed
Follow-up candidates:
- `scripts/discover.ts` always passes a null code, so a renamed player keeps the old one · existing bug
- a session check on a requested player stores the Base Name as the Platform Name (`active-sessions.ts:162`) · existing bug
- the scanner and bulk discovery use `code || null`, which would drop code `0000` · existing bug, no stored player has it
Waiting on: Finish — C4, the four mutants, the five follow-ups, push and PR

## Decisions

1. A typed code filters names that start with the text before `#`; the Base Name need not be complete.
   Exact names first. Platform Names are ignored once a code is typed. To keep this fast the code is a
   third column of the first index: `(search_name, last_seen_at, bungie_global_display_name_code)`.
   This is an approved change to the ticket's schema. The second index is
   `(search_platform_name, last_seen_at) WHERE search_platform_name IS NOT NULL`: 894,113 of 1,510,130
   players have NULL there, and no search asks for them (approved after the review).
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
   - [x] `scripts/discover.ts`, `scripts/backfill-player-names.ts` (moved from the gitignored
     `scripts/cleanup/` after the pass, so git shows it as new; only its name write and imports changed)
4. The fill, red then green
   - [x] `tests/scripts/backfill-search-names.test.ts` (new)
   - [x] `src/lib/db/search-names.ts`, `scripts/backfill-search-names.ts` (new), `package.json`
5. The browser's rules, red then green
   - [x] `src/components/player-search.test.ts`
   - [x] `src/components/player-search.ts`
6. The local delay, red then green
   - [x] `e2e/player-search.spec.ts`, `e2e/support/player-search.ts`
   - [x] `src/components/PlayerSearch.tsx`
7. Proofs and docs
   - [x] `mutate:diff`
   - [x] measured criteria, on a scratch copy
   - [x] `docs/decisions.md`: the runbook
   - [x] `docs/e2e-coverage.md`
8. Simplify pass
   - [x] `src/lib/db/search-names.ts`: `prepareDiscoveredPlayerUpsert`, for the scanner, bulk discovery and
     `scripts/discover.ts`, which each had the same SQL
   - [x] `src/lib/bungie/search-mapping.ts`: `CODE_LENGTH`, for the server and the browser
   - [x] `src/components/player-search.ts`: the server's answer is no longer filtered by code again
   - [x] `scripts/lib/args.ts` (new), `e2e/support/clock.ts` (new), `tests/helpers/scanner-position.ts` (new):
     helpers that were written out more than once
9. Review fixes
   - [x] O1 `middleware.ts`, `tests/middleware.test.ts` (new)
   - [x] C1, C2, C3, Q2 `src/app/api/players/search/route.ts`, `src/lib/bungie/search-mapping.ts`,
     `src/components/player-search.ts`, and their tests
   - [x] Q1 `src/lib/db/schema.ts`, `tests/db/player-search-index.test.ts`; fill time and size measured again
   - [x] S1 `tests/db/player-search.test.ts`; S2 `scripts/backfill-player-names.ts`, `tests/db/player-name-writers.test.ts`
   - [x] S3 `docs/decisions.md`; S4 `src/lib/db/search-names.ts`; S5 `src/components/player-search.ts` and its test

## Red runs

| What | Red | Commit |
| --- | --- | --- |
| `toSearchKey`, `parseNameSearch` | 16 of 16 new (typed stubs) | `8571481` |
| The search, its plan and the route | 23 of 35, against the old search | `8bec8fd` |
| The five writers | 21 of 21, with the search on the new columns and no writer filling them; 28 of the 35 above too | `f433548` |
| The fill | 5 of 5 (typed stubs) | `bf82ee6` |
| The browser's rules | 6 of 84: starts with, no Platform Names after a code, the shared helper in three places, Enter after a full code | `4b71172` |
| The delay (Playwright) | 1 of 31: the Tracker asked 100 ms late | `371471e` |
| O1: 90 searches a minute | 1 of 1: refused from the 31st | `226944b` |
| C1, C2, C3, Q2 | 7 of 209, one or more for each | `946554f` |
| Q1, S2 | 6 of 49: the index is not partial; five of the eight bad values | `026c5fe` |

Simplify moved the browser's code tests from the server's answer to the rows kept while it is awaited. Bite
proof: without the code check in `matchesText`, 4 of 73 fail; without the limit in `isTypedCodeTooLong`, 3.

Review fixes, bite proof for S1 (the app was already right): with a player who has no Base Name stored under
their Platform Name only, both of its cases fail. The plan tests now run with no statistics, with ones older
than the indexes, as on prod, and with fresh ones; they passed before the index became partial and after.

Tests added after the code, to kill mutants or pin what stays: stopping once the limit is reached, the stored
columns, a write that matches no player, and the scanner's and bulk discovery's code and platform checks.

## Measured

Copies of the 2026-12-23 backup (1,510,130 players), x86, SQLite 3.51.2, limit 10, nothing else running,
7 calls each. "Before" is the base commit's source, "after" is `5cf38d5`. Milliseconds.

| Search | Before, median | After, median |
|---|---|---|
| `s` | 308 | 0.1 (ten players are named exactly that, so it stops there) |
| `s`, limit 300, so that the longer names are read | | 10 |
| `th` | 279 | 1.7 |
| `shadow` | 256 | 0.1 |
| `shadow#9912` | 497 | 0.3 |
| `s#9` | 490 | 7.1 |
| `th#9` | 487 | 1.4 |
| `zzqqxx`, no match | 1,045 | 0.1 |
| a full Bungie Name | 1,289 | 0.1 |

Every letter and digit alone, with `#9` and with `#1234`, at limit 20: the slowest median is `s#9`, 7.4 ms.

**The first search of a prefix after its part of the index has left the OS file cache is slower.** With the
file evicted before each run:

| Search | Before | After |
|---|---|---|
| `th` | 417 | **60** |
| `s#9` | 651 | **219** |
| `s`, limit 300 | | **312** |
| `zzqqxx` | 1,253 | 4 |

The next search of the same prefix is back to the table above. This is over the 50 ms rule, and
the user accepted it.

Plans: every statement picks its rows from a covering index and reads only those, with the backup's own
`sqlite_stat1`, with none, and after a fresh `ANALYZE` of the copy.

Fill, with the partial index of the review fixes: 28, 28 and 34 s, about 1.5 s of it columns and indexes;
second run 1.6 s with 0 changes; +90.2 MB. The two indexes are 45.0 and 16.8 MB just after the fill. Before
the index was partial: 37 s, +110.6 MB. The searches of the first table, run again with it, are the same to
within 0.8 ms.

The base commit's build, serving a filled copy: a full Bungie Name finds its player, the player's page names
them, and `/` and `/leaderboard` load with every asset. Building the new version under it: see the runbook in
`docs/decisions.md`. **That changes the ticket's order: fill, then build, then restart.**

## Mutation

`768bad8` (code as at `7d5ca09`), full run with `--typecheck`: 97.5% overall (154 of 158 scored; 45 compile errors), PASS.
Two kill loops used, both before the review.

## Surviving mutants

- `src/lib/scanner/index.ts:268`, condition to `true`: prepares the statements again on every call. Equivalent.
- `src/app/api/players/search/route.ts:33`, `''` to other text: neither is a number. Equivalent.
- `src/lib/bungie/search-mapping.ts:221`, the `undefined` check to `false`: `"undefined"` never starts with a digit. Equivalent.
- `src/lib/bungie/search-mapping.ts:219`, `''` to other text: the fallback is redundant, `displayName` is always set. Can go.

## Local check steps (for the PR)

1. Stop any local crawler and scanner, then `npm run backfill-search-names`. It ends with
   `players left to fill: 0`, after about a minute, and adds about 90 MB to `data/raid-tracker.db`.
2. `npm run dev`, open http://localhost:3000. Type the start of a Tracked Player's name: they appear almost
   as soon as you stop. Type a middle part of the name: they don't.
3. Type a name with `#` and one digit of the code: only codes that start with it are listed.
4. Type the start of a name with somebody's whole code and press Enter: nothing opens. Finish the name and
   press Enter: their page opens.
