# Decisions

Running log of decisions that aren't big enough for an ADR, or that live partly outside the
codebase (infrastructure, Cloudflare config) where a code comment can't reach them.

---

## Backups: Tracker snapshots and the Archive

> Moved from `CLAUDE.md` on 2026-11-21.

There is **no continuous replication.** Backups are manual snapshots: `npx tsx scripts/backup-db.ts` checkpoints the WAL and `VACUUM INTO`s a dated copy alongside the live DB (`data/raid-tracker.backup-YYYY-MM-DD.db`). It needs ~1 DB size of free disk. Restoring is a file move: stop the processes, swap the snapshot into `data/raid-tracker.db` (remove stale `-wal`/`-shm` files), restart. Crawled data is re-crawlable, which is why this is tolerable.

**That reasoning does not transfer to an Archive.** Re-deriving the GoS 10k master means re-crawling
13,420 PGCRs from Bungie, and its history is not guaranteed to stay fetchable. Both the master
(`gos10k/destiny_pgcrs.db`) and the serving copy are copied to the Oracle box by hand — runbook in
the 2026-09-04 entry below ("Copy runbook: two files, by hand, no CI check").

---

## 2026-07-26 — HTTP caching for the real-time API routes

### Symptom

After deploying the fireteam-denominated display cap (`f760d58`), the browser stopped showing
live numbers:

- `/api/live-stats` and `/api/active-sessions?limit=600` both served as `200 OK (from disk cache)`.
- The StatsBar's full-clear count and active-fireteam count sat unchanged for roughly an hour.
- `/api/active-sessions?limit=600` fired **twice** per poll — one from disk cache, one a real
  200 or 304.

### The display-cap change was not the cause

Confirmed, not assumed:

```
git show f760d58 -- src/app/api/active-sessions/route.ts \
                    src/app/api/live-stats/route.ts \
                    src/lib/http/cache.ts
  | grep -E '^[-+].*(withCache|withNoStore|Cache|max-age|dynamic)'
→ no matches
```

`src/lib/http/cache.ts` had not been touched since 2026-05-29 (`51414df`). The
`withCache(…, 10, 30)` on active-sessions and `withCache(…, 15, 30)` on live-stats predate that
work by two months. The change altered *which* numbers those endpoints return, never how they are
cached.

The origin was also verified healthy — three cache-busted fetches 18s apart returned 408, 412 and
411 fireteams with an advancing `timestamp`. Nothing was frozen server-side.

### Root cause

`cacheControl()` emits `public, max-age=0, s-maxage=N, stale-while-revalidate=M`. Nothing in the
repo has ever emitted a non-zero `max-age`. The value reaching the browser was being rewritten by
Cloudflare, and the three endpoints differed in a way that pinned it exactly:

| endpoint | Cloudflare cache rule | `max-age` at the browser | `cf-cache-status` |
|---|---|---|---|
| `/api/status` | none | `0` — origin value, untouched | `DYNAMIC` |
| `/api/active-sessions` | Browser TTL: override, 1s | `1` | `HIT` / `EXPIRED` |
| `/api/live-stats` | Browser TTL: **unset** | `14400` | `HIT` / `EXPIRED` |

Leaving Browser TTL unset in a cache rule does **not** pass the origin header through. It falls
back to the zone-level Browser Cache TTL (Caching → Configuration), whose default is 4 hours —
hence `max-age=14400`, hence a browser entitled to serve the stat bar from disk for four hours
without asking. `/api/status`, which has no cache rule and is therefore not eligible for cache,
proves the contrast: its `max-age=0` arrives unmodified.

### Decision: fix it at Cloudflare, not at the origin

~15s of caching is wanted, not merely tolerated — it shields the SQLite dedupe pass from repeated
polling across two PM2 workers. Cloudflare is the correct layer to express "cache 15s at the edge,
never in the browser", because it can separate edge TTL from browser TTL. The origin header cannot.

**Applied:** Browser TTL → *override origin, 1 second* on the `/api/live-stats` cache rule,
mirroring the rule already on `/api/active-sessions`. Verified afterwards:

```
/api/live-stats     cache-control: public, max-age=1, s-maxage=15, stale-while-revalidate=30
/api/active-sessions  cache-control: public, max-age=1, s-maxage=10, stale-while-revalidate=30
```

The four-hour freeze is gone.

### Trap: do not "fix" this with `withNoStore`

The obvious-looking origin fix — switching both routes to `withNoStore` — was written, tested
against this analysis, and **reverted deliberately**. The `/api/live-stats` rule uses Edge TTL
*"use cache-control header if present, bypass cache if not"*. A `no-store` response makes
Cloudflare **bypass the edge cache entirely**, destroying the 15s edge caching the rule exists to
provide. The origin header and the cache rule have to be designed together; changing one in
isolation fights the other.

**2026-12-23:** `/api/live-stats` now sends `no-store`, but only while a maintenance flag is set, so
that no cached copy keeps the maintenance banner up after it ends. Healthy answers keep
`s-maxage=15`, so the edge still caches them, and the 15s in-process memo still limits database
reads in both cases.

`export const dynamic = 'force-dynamic'` was reverted for a different reason: it was never the
problem. Next.js 15+ does not cache GET route handlers by default, and prod was measurably dynamic
already. Harmless, but it would have been misleading documentation of a cause that wasn't real.

### Still outstanding: the double fetch

Cloudflare's Browser TTL override rewrites `max-age` but passes `stale-while-revalidate` through
untouched:

```
cache-control: public, max-age=1, s-maxage=10, stale-while-revalidate=30
                       ^^^^^^^^^ Cloudflare      ^^^^^^^^^^^^^^^^^^^^^^ origin, unmodified
```

Chrome implements SWR. Past `max-age=1` the copy is stale, so each 30s poll hands the page the
stale disk copy *immediately* and fires a background revalidation — the two network rows, and data
rendered up to ~31s old. This is the origin's `stale-while-revalidate=30` doing exactly what it
says; the directive is simply wrong for an endpoint that is polled on a fixed interval.

**Recommended origin change (not yet made):** keep `withCache`, drop the
`stale-while-revalidate` term for the two real-time endpoints. Resulting behaviour:

- Browser: `max-age` pinned to 1s by the cache rule, no SWR → every poll is a real conditional
  request. One network row.
- Cloudflare edge: absorbs those polls at its configured TTL, one origin query per ~15s.
- Origin: unchanged cost.

Open question before doing it: whether to drop SWR globally from `cacheControl()` or only for
these two. SWR is defensible on the slower-moving endpoints, so a second helper
(`withCacheNoStale`, or an optional third argument) is probably better than changing the shared
one.

### Latent exposure elsewhere

These still send `public` to the browser and would freeze the same way if a cache rule without a
Browser TTL were ever added for them:

- `src/app/api/leaderboard/route.ts:41`
- `src/app/api/players/[membershipType]/[membershipId]/route.ts:176`
- `src/app/api/raids/route.ts:14`
- `src/app/api/status/route.ts:36` (healthy path only)

Slower-moving data, so a stale read is less visible — but a player page stuck for four hours is the
same failure. **Durable mitigation:** set the zone-level Browser Cache TTL to *Respect Existing
Headers*. While it stays at the 4-hour default, every future cache rule written without an explicit
Browser TTL inherits this bug.

### Consequences

- Cloudflare cache rules are load-bearing configuration for this app, and they are not in the repo.
  A rule added or edited without a Browser TTL reintroduces a multi-hour client-side freeze that
  looks exactly like an origin bug and cannot be reproduced locally.
- When a "stale data" report arrives, check `cf-cache-status` and the `cache-control` actually
  received before reading any application code. `curl -sS -D - -o /dev/null <url>` against prod
  settles origin-vs-edge-vs-browser in one request; a cache-busted fetch confirms the origin
  independently.
- `s-maxage` in `cacheControl()` is only honoured where a cache rule makes the path eligible.
  Endpoints with no rule (`/api/status`) are `DYNAMIC` and their `s-maxage` is inert.

---

## 2026-07-26 — Testing framework: what got built, and what the brief got wrong

The repo had no unit test framework. Vitest is now wired up with tests covering `processPGCR`,
the leaderboard query, `ended_at` derivation, Bungie error handling, and the rate limiter. Full
plan of record: `docs/handoffs/testing-framework-handoff.md`. Strategy decisions: ADR 0003 (real SQLite files,
not `:memory:`) and ADR 0004 (mock only at the network boundary).

Recorded here are the findings that changed the shape of the work, and the defects found along the
way that were **not** fixed.

### `ProcessedPGCR.isFullClear` was dead code, and would have been wrong if used

`src/lib/crawler/pgcr.ts` derived `isFullClear` from a three-way `||`. Nothing read it.
`fetchAndStorePGCR` persists Bungie's raw `activityWasStartedFromBeginning`, and every leaderboard
filters on that column — since issue #70, through the `FULL_CLEAR` and `COMPLETION` constants in
`queries.ts` rather than a dozen inline copies.

It was also incorrect, for the reason recorded below under `startingPhaseIndex` is sent, and is
always `0`: Bungie reports it as `0` on every PGCR — verified against live API captures,
including confirmed checkpoint runs where `activityWasStartedFromBeginning` is
`false`. The field is present but inert, so the `startingPhaseIndex === 0` branch fired
unconditionally and `isFullClear` was `true` for 100% of runs. Of those, 568,648 have
`activity_was_started_from_beginning = 0`, i.e. they are checkpoint runs. Wiring this field into
the writer would inflate every full-clear leaderboard by roughly 2.2×.

**Action taken:** the field was deleted as part of issue #70 (consolidating the full-clear
predicates). It was deliberately left untested — pinning dead behaviour would only have made
removal harder. This section stays because the 2.2× finding is why the guarding tests in
`tests/db/full-clear-flag.test.ts` exist: they pin the *writer* against ever adopting a derivation
like it.

### `formatDisplayName` drops the `#Code` when the code is zero

`src/lib/cache/leaderboard-cache.ts:135` guards with
`if (entry.bungieGlobalDisplayName && entry.bungieGlobalDisplayNameCode)`. A code of `0` is falsy,
so the branch is skipped and the player renders as a bare name. CLAUDE.md calls the full
`Name#Code` form load-bearing and notes partial names were a real bug before.

Pinned as current behaviour in `tests/db/leaderboard.test.ts`, labelled `BUG:` — not endorsed. Not
fixed here because the brief said to report defects rather than fix them, and because whether a
`#0000` code is reachable in Bungie's namespace was not established.

### `getDb()` hits the filesystem on every call

`isDbQuiesceActive()` reads `data/maintenance-state.json` from disk on **every** `getDb()`
invocation, not just on open. Not a correctness bug — but it is why test isolation has to relocate
`DATA_DIR` and not merely the database file, since a suite running during a maintenance vacuum
would otherwise fail every test with `DatabaseMaintenanceError`.

### CLAUDE.md's raid-detection description is inaccurate — fixed 2026-07-29

CLAUDE.md states raid detection "matches `activityHash` against the manifest cache
(`data/manifest-cache.json`)". Nothing reads that file. `RAID_DEFINITIONS` is a hardcoded literal
in `src/lib/bungie/manifest.ts:16`; `setup-manifest` only *writes* the cache, for human review
before hand-editing the literal. Convenient for tests — raid detection is fully hermetic — but the
documentation implies a runtime dependency that does not exist.

Corrected in CLAUDE.md on 2026-07-29. The same-day CLAUDE.md trim then removed the redundant
"Raid Detection" section and the code-layout line entirely, so the single conventions bullet is
now the only statement of it: the table is static source, and `setup-manifest` alone changes
nothing about detection.

### The `ended_at` cutover was already complete

The brief described it as in-flight and asked for a parity safety net across ~10 SQL sites. It
shipped in `610408e`; zero `run_durations` references remain in `src/`. That phase was retargeted
to testing `computeActivityDurationSeconds` — the tiered derivation that replaced the CTE — which
is where a wrong row set would now come from.

### Zero-completion runs are the dominant shape

456,009 of 827,076 stored PGCRs (55%) have no player with `completed = 1`. Not a defect, but worth
knowing before reasoning about any query that joins through completions: the "no completions" case
is the common path, not an edge case.

### Addendum, same day — what capturing real fixtures corrected

Three claims above were inferred from the database and turned out to be wrong at the source. The
conclusions held; the mechanisms did not.

**`startingPhaseIndex` is sent, and is always `0`.** Not absent, as first written. It is present on
every captured PGCR including three confirmed checkpoint runs
(`activityWasStartedFromBeginning: false`). The database showed `0` everywhere because the writer
coerces with `|| 0`, which had flattened the evidence. So `isFullClear`'s `=== 0` branch fires
rather than its `=== undefined` branch — the field is still `true` for 100% of runs, so nothing
about the defect changes.

**A player can appear several times in one report.** `pgcr-multi-character-garden.json` has six
entries belonging to **two** people, three characters each. `pgcr_players` is keyed
`(instance_id, membership_id)` with `INSERT OR IGNORE`, so only each player's *first* entry is
stored: that player's `time_played_seconds` records 981s when their longest character played 1494s.
`kills`, `deaths`, `assists` and `time_played_seconds` are written but **read nowhere in `src/`**,
so this is latent rather than user-visible. Duration derivation is unaffected — it runs on the
in-memory entries before the dedupe.

**Bungie can withhold identity entirely.** `pgcr-missing-bungie-name.json` has nineteen entries,
every one arriving as `isPublic: false`, `membershipType: 0`, with **no `displayName` and no
`bungieGlobalDisplayName`**. This is not "the global name is missing so fall back to the platform
name" — there is no fallback left, and `formatDisplayName` ends up rendering a raw membership id.
Ingestion handles it correctly: all nineteen rows store with NULL names rather than being rejected,
which is right, since the run itself is real.

Note also that `types.ts` declares `UserInfoCard.displayName` and
`DestinyPostGameCarnageReportData.startingPhaseIndex` as required, and both are optional in
practice. The type is more confident than the API.

## 2026-07-29 — Guarding the test suite against opening the real database

`DB_PATH` (`src/lib/db/index.ts:7`) is a module-level const resolved at import time, so the test
suite lands on its throwaway database only because `tests/setup/test-db-path.ts` runs as the first
`setupFile`. Break that ordering and the failure is *silent*: `DB_PATH` becomes the real path and
`resetTestDb()`'s five `DELETE FROM`s, plus every seeded write, hit live data without erroring.

The tell was an asymmetry. The suite guards the *network* with a real thrower
(`tests/setup/no-network.ts`) and guarded the *database* with nothing but import ordering and a
comment.

**Decision.** `assertDbPathAllowed()` in `getDb()`: while `VITEST` is set, `DFF_TEST_DB_SENTINEL`
(published by the setup file) must exist and match `DB_PATH` exactly, or the call throws. Recorded
against ADR 0003, whose mechanism this hardens, with a line in ADR 0004 stating that a configuration
guard is not a mock — deliberately, so nobody deletes the `VITEST` branch as a smell.

### Scope, and what was rejected

- **`getDb()` only.** `openMaintenanceDb()` opens a second raw connection and its callers `VACUUM`
  through it, but nothing in the suite reaches it; left unguarded with a comment saying so.
- **Not the eager-import fix.** Having the setup file `await import('@/lib/db')` to pin `DB_PATH`
  removes the hazard rather than detecting it and needs no `src/` change — but it only works as a
  *dynamic* import, since a static one hoists above the env assignment. A routine tidy-up reverts it
  silently, which is exactly what made the original hazard dangerous.
- **Not sentinel-only keying.** Reads as a general invariant and keeps `src/` innocent of tests, but
  goes inert when the sentinel is unset — i.e. when the setup file never ran, the case where
  everything else has already failed.
- **Not a guard in `tests/helpers/db.ts`.** `tests/helpers/seed.ts` and
  `tests/db/ended-at-derivation.test.ts` import `getDb` directly, so a helper-level check would have
  covered the deletes and left the writes open: a partial guard that reads as complete.
- **Not a new ADR.** Cheap to reverse (six deletable lines), so two of the three ADR criteria fail.

### Blast radius, for the record

Smaller than it first looks, and it sizes the whole decision. Tests run on dev, where `DB_PATH`
defaults to the 2.5 GB `data/raid-tracker.db` with a live crawler attached. Production is a separate
host that never runs `npm test`; CI has no database at all. Worst case was "wipe the dev DB,
re-crawl", cushioned by the dated snapshots in `data/`. Cheap insurance against an annoying loss,
not disaster prevention.

Verified by running `getDb()` under `tsx` with `VITEST=true` across four cases — sentinel missing,
sentinel mismatched, sentinel matching, and `VITEST` unset — each against a scratch path so a broken
guard could not touch the real database. First two throw, last two proceed.

---

## 2026-07-31 — Enforcement hooks for environment debris (`.claude/hooks/`)

Not an ADR. Checked against ADRs 0001–0005 first, per standing preference: this contradicts and
hardens none of them. All five are application/data-behaviour decisions — display caps, session
counts, test isolation, network mocking, loop resilience — and none touches tooling. This file's
own header covers decisions that "live partly outside the codebase … where a code comment can't
reach them", which describes `.claude/` exactly.

### Why hooks rather than more documentation

A usage-insights report over 24 sessions produced one finding worth acting on: **process problems
were being fixed with documentation instead of automation.** The repo already had a `verify` skill,
five ADRs, this file, and an unusually thorough CLAUDE.md — and zero hooks.

That matters because the two friction categories are of different kinds:

- **Documentation is advisory.** It works only if the model reads and honours it. Fine for domain
  conventions (`player identity is Name#Code`) where the model has no competing instinct.
- **Hooks are enforcement.** They run whether or not the model remembers, and can refuse a tool
  call outright.

The environment-debris friction is the second kind, and had recurred for five weeks *despite being
well understood* — because its failures surface after the session ends, when no instruction is in
context. An orphaned `next dev` holding port 3000 blocks the user's own `npm run dev` days later.
Concurrent `next build` runs collide on the build lock, which requires knowing about a process
started in a different tool call. `npm uninstall sqlite3` when only the `package.json` entry was
wanted needs a *stop*, not a reminder.

The workflow friction — Claude treating discussion as an implementation cue — is the *first* kind:
a standing preference, not an invisible failure. That became CLAUDE.md §Workflow, not a hook.

### No hook may kill anything

The insights report recommended a SessionStart hook running `lsof -ti:3000 | xargs kill -9`.
Rejected: **the process holding port 3000 is as likely to be the user's deliberately-started server
as it is debris.** Every hook detects and reports. The entire snapshot/diff mechanism exists for no
other purpose than letting the report distinguish "yours" from "this session's".

This is the constraint to check first against any future change here.

### False positives cost more than bypasses

The matching helper `invokes()` is a best-effort backstop against a *forgetful* Claude, not an
evasion-proof gate — the model it guards against writes `npm run dev`, not an obfuscated form. That
ordering decided four separate choices: heredoc bodies and quoted spans are stripped before
matching; `sh -c` is left as a documented, test-pinned bypass; the Stop hook exits silently rather
than report without a baseline; single-file `rm -f` is not gated. A bypass means the guard is
silent. A false positive blocks real work — and a false *orphan report* hands the user a `kill`
aimed at their own server, which is the one outcome the paragraph above forbids.

### Environment facts, established by testing

The reusable part. All three were found by running against real processes, and each had already
produced a wrong design before it was caught:

- **`lsof` cannot see network sockets under WSL2.** `lsof -ti:3000` exits 1 against a plainly
  listening server. The insights report's suggested hook would have silently no-opped forever.
  `ss` is the primary, `fuser` the fallback.
- **`pgrep -f "next dev"` self-matches** the hook's own shell wrapper — the whole command string
  lands in its cmdline — so it false-positives on every invocation. Port-based detection instead,
  and `[n]ode_modules/.bin/next build` with the bracket trick where pgrep is unavoidable.
- **A real build's decisive cmdline is `node <repo>/node_modules/.bin/next build`**, not
  `npm run build`.

### Rejected: narrowing the SessionStart matcher

Worth recording because it looks correct and is not. A review found that the unmatched SessionStart
hook re-baselines and clears the warned set on `/clear`, `/compact` and resume, and proposed
restricting the matcher to `startup`. That breaks the mechanism: `clear` and `resume` are also
SessionEnd *reasons*, so `/clear` deletes the state and then re-enters SessionStart. A hook ignoring
`clear` leaves the Stop hook with no baseline at all, and every port holder is reported as debris —
the exact failure the snapshot exists to prevent. The real defect was that the write was
unconditional. Fixed by writing only when absent; the matcher is unchanged.

Requirements and accepted limitations: `docs/specs/260730-claude-hooks-spec.md`.

## 2026-08-03 — Orphan detection by process age; the snapshot mechanism is gone

Supersedes the two sections above it on baselines. The write-only-when-absent fix did not hold:
`/clear` and `resume` are SessionEnd *reasons*, so SessionEnd deleted the state and SessionStart
then found nothing to preserve. Reproduced — `/clear` took snapshot `[12345] -> []`, warned
`[99999] -> []`. `fork` was never covered at all.

**The baseline file was the wrong primitive.** A port holder younger than the `claude` process is
one this session started; that needs no state, so there is nothing to establish, nothing to lose on
re-entry, and nothing to clean up. The SessionStart and SessionEnd hooks are deleted and the hook
surface drops from six to four. Three review findings dissolved rather than being patched.

### The fact that nearly shipped a dead check

**A hook's `$PPID` is not the `claude` process** — it is a per-invocation `/bin/sh -c` wrapper whose
own `etimes` is always 0. The obvious one-liner (`ps -o etimes= -p $PPID`) would have read 0,
classified every port holder as older than the session, reported nothing ever, and passed every
test. Caught by instrumenting a live hook rather than reasoning about it:

```
10987  1464  0     /bin/sh -c ".../guard-build.sh"
 1464    10  2778  claude
```

Session age must be found by walking up to the nearest `comm=claude`, not at a fixed depth. Note a
Bash *tool call*'s `$PPID` **is** `claude` directly — only hooks get the extra layer, so measuring
one and generalising to the other is precisely how this bug is reintroduced.

### False positives cost more than bypasses — except where they don't

The 2026-07-31 rule was derived from the dev-server and build guards, which emit `deny`, and then
applied to the destructive guard, which emits `ask`. There a false positive costs one keystroke
while a miss costs `node_modules`, `data/` or `.env`. The destructive guard now matches with a
stricter variant that sees inside `sh -c "..."`; the two `deny` guards keep the lenient one, and
not merely by preference — they blank quotes first, so the wrapper would have nothing to match.

### `git clean` was the biggest hole, and nothing was watching it

`rm -rf` was gated; `git clean -fdx` was not. Here it removes `data/` (9.0G), `.env`,
`.claude/plans/`, `certificates/` and `docs/handoffs/` — none of it recoverable from git. Also
newly gated: `git reset --hard`, `git checkout --`, `git restore`, and **any `rm` naming a
gitignored path**, which is what finally covers `rm data/raid-tracker.db` — a file, so no recursive
flag was ever involved.

That last rule uses `git check-ignore` rather than a hardcoded list of precious paths. Of 20
gitignored entries only ~5 are regenerable; a hand-drafted list was already missing five real ones
when written. Consequence accepted: CLAUDE.md's restore step `rm data/raid-tracker.db-wal` now
prompts.

### Two more things testing settled

- **The build guard's detection path had never been executed** — every assertion checked only
  "allow when nothing is running". Confirmed against a real build: `next_build_pids()` matches the
  `node .../node_modules/.bin/next build` process only, not the two `sh -c` wrappers, the npm
  wrapper, or the webpack/postcss workers.
- **The test suite was deleting the live hook state directory**, silently disabling the orphan check
  of any running session. The state path is now overridable and the suite points at a throwaway.

Requirements and accepted limitations: `docs/specs/260730-claude-hooks-spec.md`.
Behavioural suite: `bash .claude/hooks/test-hooks.sh` (87 assertions).

---

## 2026-09-04 — Shipping the GoS 10k Archive: cache headers and the copy runbook

*Cache behaviour verified against prod on 2026-09-05; the observed values are below.*

Two halves of the Archive (ADR 0007) live partly outside this repo: the Cloudflare rule that
decides what a browser actually caches for `/gos10k`, and the manual copy that puts the database
on the box. Neither can be enforced by a code comment, so both are here.

### Cache headers: the one page where a stale response is correct

Every other route on this site fights staleness. `/gos10k` is the opposite — it serves a frozen,
complete dataset whose last row was written on 2026-08-09 and will never gain another. There is no
such thing as stale data here, so the route sets a long `max-age` plus `immutable` via
`archiveCacheControl()` in `src/lib/http/cache.ts`, rather than the
`max-age=0, s-maxage=N, stale-while-revalidate=M` shape the live API routes use.

**The origin header is not the answer, and reading this file's 2026-07-26 entry is not optional.**
Cloudflare cache rules — which are not in this repo — rewrite what reaches the browser, and a rule
whose Browser TTL is left *unset* does not pass the origin value through: it falls back to the
zone-level default of **4 hours**. That is how `/api/live-stats` ended up serving `max-age=14400`
while the repo had never emitted a non-zero `max-age` anywhere.

For `/gos10k` a 4h browser TTL would be harmless — it is less than what the origin asks for. The
failure that matters here is the opposite one: a rule that *shortens* it, or a Bypass rule matching
`/gos10k` because it looked dynamic.

**Verified on prod, 2026-09-05.** Run from the Oracle box over `ssh`, not from the dev laptop —
see the ISP note at the end of this section:

```bash
curl -sSI https://destinyfarmfinder.qzz.io/gos10k | grep -iE 'cache-control|cf-cache-status|age|vary'
```

```
cache-control: public, max-age=86400, s-maxage=86400, immutable
vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding
cf-cache-status: DYNAMIC
```

**The origin header survived byte-identical**, which is the half of the question this entry was
written to ask. Neither named failure occurred: no rule shortened the TTL, and no unset Browser TTL
fell back to the 4h zone default. **Do not "fix" `src/lib/http/cache.ts`** — it emits exactly what
reaches the wire. (Locally, against `next start` with no Cloudflare in front, the same header
appears, which separately settles that Next does not overwrite the middleware header with the
`private, no-cache, no-store` it emits for dynamic routes.)

**`DYNAMIC` is the accepted answer, not a gap to close.** It costs less than it looks: `immutable`
is a *browser* directive and it arrives intact, so repeat visitors do not re-request. Only the edge
is uncached, so each first visit plus crawler read hits SQLite on the box — noise at ~5 visitors/day
against a read-only file.

**Why no cache rule was added.** The `vary` header above is Next's app-router RSC negotiation, and
**Cloudflare ignores `Vary` on non-image responses for anything but `Accept-Encoding`**. A naive
`/gos10k*` rule with an Edge TTL therefore risks the edge caching one representation and serving it
to requests wanting the other — an RSC flight payload returned to a document request, or the
reverse. The symptom is a broken page for *some* visitors, cached, which is strictly worse than an
uncached page. Next does append `?_rsc=<hash>` to RSC requests precisely so CDNs key them apart, and
Cloudflare's default cache key includes the query string, which would largely defuse this — but that
was **not verified**, and it is an interaction between two systems neither of which is in this repo.
A future session that wants edge caching must verify it rather than assume it. Until traffic makes
origin reads actually hurt, the cheap correct answer is no rule.

**`/gos10k/opengraph-image` verified on prod, 2026-09-19**, from the box, after Phase 1 shipped.
It was the one route this entry left open — separate dynamic route, a ~124 KB PNG rather than HTML,
hit by crawlers rather than browsers, so it could have landed in a different rule. It does not:

```
HTTP/2 200
content-type: image/png
cache-control: public, max-age=86400, s-maxage=86400, immutable
cf-cache-status: DYNAMIC
vary: rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch
```

Byte-identical `cache-control` to the page above, same `DYNAMIC`, and the `vary` list is one
shorter — no `Accept-Encoding`, a PNG being incompressible. Neither named failure occurred here
either: nothing shortened the TTL and no Bypass rule matched the path for looking dynamic.

**There is no `content-length` on a HEAD of this route, and that is not a fault.** Cloudflare serves
it over HTTP/2 with a streamed body (`ImageResponse` streams the PNG), so there is nothing to
declare. It does mean the cheap way to tell a real card from #95's figureless degrade path is gone —
**both return `200 image/png`** — so size it with a GET instead:

```bash
curl -sS -o /tmp/og.png -w '%{size_download} bytes\n' \
  https://destinyfarmfinder.qzz.io/gos10k/opengraph-image
```

**~125 KB on 2026-09-19**, which is the card *with* its figures: the Archive read succeeded on the
box and the PNG carries 10,000 full clears and 5,455 guardians who helped. Substantially smaller —
under ~100 KB — would mean the read threw and `brandedCard()` omitted the stat block, which would in
turn mean the serving copy failed verify-on-open and `/gos10k` itself was 500ing. That is the check
worth repeating after any `scp`; the headers alone cannot distinguish the two.

**The dev laptop cannot reach the site.** `curl` to the domain fails with
`error:1408F10B ... wrong version number` — Charter/Spectrum's CUJO filter, which cannot serve a
redirect on :443 and kills the handshake instead (plain HTTP to the same host 302s to
`block.charter-prod.hosted.cujo.io`). Isolated to the hostname: the same Cloudflare IP with
`cloudflare.com` as SNI works, bare `qzz.io` fails, and proxy env, `~/.curlrc`, `/etc/hosts` and DNS
were all ruled out. **A `curl` failure from the dev machine is the ISP filter, not a regression.**
Any prod check runs from the box, over cellular, or after allowlisting the domain in the My Spectrum
app. Not blanket-Spectrum: the site is reachable from other Spectrum connections, so this is one
account with the filter enabled rather than a subscriber-wide block.

### Copy runbook: two files, by hand, no CI check

Nothing in CI or `npm run build` touches either database, deliberately (ADR 0007). Both copies are
manual and both matter for different reasons.

```bash
# 1. Rebuild the serving copy and its committed manifest from the master.
npm run build-gos10k

# 2. The serving copy — what the app reads. ~71 MB.
scp data/gos-10k.db oracle:~/destiny-farm-finder/data/gos-10k.db

# 3. The master — the off-machine backup. ~119 MB. NOT read by the app.
scp gos10k/destiny_pgcrs.db oracle:~/gos10k-master/destiny_pgcrs.db

# 4. Restart the web processes so the new file is opened and re-verified.
pm2 restart web
```

Step 3 is the part that is easy to skip and expensive to have skipped. `CLAUDE.md` tolerates having
no continuous replication because crawled Tracker data is re-crawlable; the master is not, in any
cheap sense — re-deriving it means re-crawling 13,420 PGCRs, and Bungie's activity history is not
guaranteed to stay fetchable indefinitely. Until step 3 runs, the master exists on exactly one
laptop.

Cloud object storage (R2) is better in principle and was rejected for now: it adds credentials and
a process for a file that will never change again.

**Step 1 is not optional if the master changed.** `getArchiveDb()` verifies the serving copy's row
counts against the committed manifest on first open and throws if they disagree. That check is what
stands in for the build-time failure the dynamic rendering choice gave up — a truncated or stale
`scp` is a loud 500 on `/gos10k`, not a plausible wrong number.

---

## 2026-09-08 — The Archive's cache lifetime is temporarily short, and the share card stops guessing

Issue **#95**, under spec **#81** (the GoS 10k Phase 1 UI). Two operational changes, both narrow,
one of which is explicitly a setting to undo later.

### The browser lifetime is 60, and goes back to 86400

The 2026-09-04 entry above establishes that a long `max-age` plus `immutable` is the *correct*
header for a frozen dataset, and that the origin emits it byte-identical on the wire — Cloudflare
is not rewriting it. None of that has changed and none of it was touched here.

What changed is that `/gos10k`'s **markup** is now under active development several times a week,
and a day-long browser cache means a maintainer ships a panel and then reviews yesterday's page.
So the **browser** lifetime in `src/lib/http/cache.ts` drops from 86400 to **60** for the duration
of Phase 1.

- **The lifetime is the only lever.** Dropping `immutable` instead would change nothing: a browser
  will not revalidate inside `max-age` whether or not the response says `immutable`. `immutable` is
  retained.
- **`max-age` and `s-maxage` are now two constants, not one.** They previously shared a single
  `ARCHIVE_MAX_AGE_SECONDS`, so shortening "the lifetime" moved the shared-cache value too — which
  #81 does not ask for ("the only lever is the max-age value", and story 41 is about the browser)
  and which #95 forbids ("nothing else about the emitted cache header changes").
  `ARCHIVE_SHARED_MAX_AGE_SECONDS` stays at 86400; `ARCHIVE_BROWSER_MAX_AGE_SECONDS` is the
  temporary 60, and restoring collapses them back into one. This was caught on review, not on the
  way in: the first cut moved both and claimed only that the header's *shape* was unchanged, which
  sidesteps the value question rather than answering it.
- **The emitted header's shape is unchanged** — still `public, max-age=N, s-maxage=M, immutable`,
  still set in exactly one place (`archiveCacheControl()`, called once from `middleware.ts`). No
  call site was touched and **no Cloudflare cache rule was added**; the route stays `DYNAMIC` at
  the edge, which is the accepted decision recorded above — and is why the `s-maxage` value is
  inert today either way.
- **The share card gets the same header.** `middleware.ts` matches `/gos10k/*`, so
  `/gos10k/opengraph-image` is covered too and its browser TTL drops to 60 as well. Harmless, and
  arguably wanted while the card is changing, but worth naming rather than discovering.
- **Restoring 86400 is a real outstanding action**, not a nice-to-have. It is the closing action on
  **#80**, is a checkbox in `docs/progress/gos10k-phase1.md`, and the constant's own comment says
  so. Nothing else will remind anyone.
  **Done 2026-09-16, closing #80.** The two constants are one `ARCHIVE_MAX_AGE_SECONDS = 86400`
  again and the emitted header is back to `public, max-age=86400, s-maxage=86400, immutable` —
  byte-identical to what the 2026-09-04 entry verified on prod, so that verification stands again
  rather than needing a re-run. The three reminders all fired, which is the point worth keeping:
  the expiry was written down in three places and none of them had to be remembered.

At ~5 visitors/day the cache buys the site almost nothing either way; this is a developer-ergonomics
setting, which is exactly why it needs a written expiry rather than living only in a diff.

### The share card renders no figures rather than published ones

`src/app/gos10k/opengraph-image.tsx` read the Archive for its two stats and, on a throw, fell back
to the literals `10000` and `5455`. That is the failure the Archive's verify-on-open design exists
to prevent — a plausible, confident, unverified number — reproduced in the single artifact that
travels beyond the site. A pasted link is `/gos10k`'s entire distribution channel.

It now builds the stat array only inside the `try`. On failure the array stays `undefined` and
`brandedCard()` omits the stat block, so the card still renders: wordmark, title, subtitle, no
numbers. **The unfurl never fails outright** — a card missing a number beats no card, and the page
itself already 500s loudly, so the failure is never silent overall.

### Deliberately left alone: the static metadata that also names the figures

`src/app/gos10k/layout.tsx`'s OpenGraph `description` and the route's `alt` string both contain
"10,000" and "5,455" as prose. This was noticed and left, as a scope call rather than an oversight:

- They are **static strings that never read the Archive**, so no Archive failure can make them
  disagree with what was read — there is no fallback here to be wrong, only published copy.
- Making them dynamic would add a per-request Archive read to a metadata path that currently
  cannot fail, i.e. it would *introduce* the failure mode #95 exists to remove.
- The figures are constants of a dataset that will never gain a row, and are the reference figures
  #81 itself quotes.

If they are ever wrong it is because the Archive was rebuilt wrongly, and the answer to that is the
manifest invariants (ADR 0008), not templating the marketing copy.

**The residual, recorded as a known limitation rather than argued away.** #81's story 42 asks that
"the social unfurl … stop asserting numbers it did not read from the database", and an unfurl is
the card *plus* the title, description and alt text around it. So with a broken Archive, Discord
shows a figureless card beside prose that still says "10,000 … 5,455". #95's own criterion is
narrower — it asks only that the card not *fall back* to hardcoded numbers, and `layout.tsx` has no
fallback to remove — so this closes #95 while leaving story 42 partly open, by choice. Anyone
reopening it should weigh removing the figures from the prose (cheap, no new read, weaker unfurl
copy) against making it dynamic (rejected above).

### No test

#95 touches neither of Phase 1's agreed test seams (the Archive query module, the shared derivation,
connection-open verification). The cache change is one constant, verifiable only against a running
server; the card's no-figures branch has no seam today and inventing one to reach a `catch` would be
application code changed to be testable, which `CLAUDE.md` forbids without questioning first.
`docs/e2e-coverage.md` continues to list the OG route as uncovered.

---

## 2026-09-19 — Phase 1's Archive copy is on the box; the outstanding `scp` is closed

The 2026-09-04 copy runbook above is unchanged. This entry records only that it was **run**, so the
"re-`scp` is outstanding" note carried through every Phase 1 handoff since #84 stops being true.

**Both files on the Oracle box are current as of 2026-09-19**, after the whole of Phase 1 (#84–#96,
#80). The rebuild mattered more than usual this time, for two reasons that are easy to conflate:

- **#84 made the serving copy carry derived analytics** (`clear_number`, plus the invariant
  assertions `getArchiveDb()` re-checks at open — ADR 0008). Before that, a stale copy meant stale
  *counts*; since #84 it can mean wrong *analytics*.
- **#93's 483 split changed what the numbers are**, not just the file's checksum. The Runs now
  partition as 10,000 Pinned Full Clears + 2,897 Resets + 40 cleared without him + 483 Checkpoint
  Runs = 13,420, under the pinned reading of "started from the first encounter". A box still serving
  the pre-#93 build would have shown 3,352 / 8 / 20, which are the figures #81 was originally
  written against and which have now been restated on that issue.

Neither of those would have been silent — the manifest check is the loud 500 the runbook describes —
but "loud" is only useful if someone re-copies. The re-copy has happened.

**The copy was confirmed from the outside, not just from the sending end.** The share card at
`/gos10k/opengraph-image` came back ~125 KB on the same day — the card *with* its figures, which it
can only be if `getArchiveOverview()` succeeded against the box's copy. See the size check added to
the 2026-09-04 entry above; it is the cheapest end-to-end proof that an `scp` landed, because
verify-on-open runs on the file the app actually opened.

**Nothing about this is automated and nothing should read it as automated.** The next master change
still needs `npm run build-gos10k`, both `scp`s and a `pm2 restart web`, by hand, in that order.

---

## 2026-10-08 — Fastest Clears: a tied Clear Time does not flash

Recorded from #141's "minor behaviour note"; agreed, not a cleanup.

On the Fastest Clears tab, live movement compares the board's value, the Clear Time. If a player
sets a new run with **exactly the same Clear Time** as their current best, nothing flashes: the rank
and value are unchanged, so there is no arrow, no NEW badge and no highlight. The row's raid.report
link and date tooltip do change, because they follow the run that now holds the best time, and they
change silently.

This is intended. The board ranks Clear Time, and a tie says nothing new about it. Don't "fix" it by
flashing on a changed `instanceId`; that would make the tab's movement mean something different
from the Full Clears tab's.

---

## 2026-11-24 — The cleanup keeps `ANALYZE`; the 30-day leaderboard is pinned before it runs on prod (#9039, #9044)

The Downtime Cleanup and `scripts/run-db-maintenance.ts` both run `wal_checkpoint → VACUUM →
ANALYZE`. #227 chose `INDEXED BY` over `ANALYZE` so as not to re-plan the site, but the first manual
VACUUM (#9038's runbook) would re-plan it anyway. #9039 measured what that does on a copy of prod.

**Verdict: keep `ANALYZE`, on one condition: #9044 is deployed first.** A fresh `ANALYZE` makes the
all-raids 30-day leaderboard about 70% slower. Every other measured query is unchanged or faster.
#9044 pins that one statement's join order, so it no longer depends on the statistics. Until #9044
is on prod, **do not run `ANALYZE` there by any route**: not the first manual VACUUM, not
`run-db-maintenance.ts`, and not the cleanup switch (`BUNGIE_MAINTENANCE_CLEANUP_ENABLED`, #9038).

Removing `ANALYZE` instead was rejected. It would protect this one query only for as long as prod's
statistics stay out of date. It would also give up the gains below, and need a third change to put
`ANALYZE` back once the pin landed.

**ADR 0006.** Its second 2026-11-07 amendment (#227) forced raid stats onto the widened index with
`INDEXED BY`. It rejected `ANALYZE`, "which would re-plan every query on the site from statistics
nothing tests". This entry keeps that decision: the `INDEXED BY` pins held under a fresh `ANALYZE`.
What it accepts is the site-wide re-plan that the cleanup already performs, now measured for the
statements below. #9044 extends the same approach to one more statement.

### Prod's statistics are already out of date, and wrong in the other direction

The copy is `data/raid-tracker.backup-2026-11-21.db`. A `VACUUM INTO` backup carries prod's
`sqlite_stat1` and `sqlite_stat4`, so it plans as prod does today. Prod has been analysed before,
probably by a manual `run-db-maintenance.ts` run, and before 2026-11-05: ADR 0006's #227 amendment
already found 2.66M `pgcrs` in the statistics of the 2026-11-05 backup, against 1.87M rows held.
The statistics were taken when the tables were larger than they have been since:

| Table | Rows in prod's statistics | Rows actually in the copy |
|---|---|---|
| pgcrs | 2,664,160 | 1,593,265 |
| pgcr_players | 7,824,720 | 4,492,749 |
| players | 1,178,910 | 1,454,471 |
| session_snapshots | 13 | 140,457 |

`idx_pgcrs_ended_period_raid_clear` has no statistics on prod at all: it was created after that
`ANALYZE`. A figure read from `sqlite_stat1` is not a row count. #9037's "2,664,160 pgcrs" for the
same backup is the statistics figure.

`ANALYZE` took 3.9 s and then 6.6 s on x86 (WSL2). Assume roughly 8–14 s on the ARM box until the
first real run is timed.

### What changed

Method: two copies of the backup, both brought to the current schema first, because the backup
predates #9025's index change. `ANALYZE` was run on one of them. A survey of about 26 statements with
bound parameters ran twice on each copy, alternating between copies, with "now" pinned to the
backup's newest PGCR. The app's own `runLeaderboardRows`, `getRaidStatsFrame` and
`getRaidScopeStats` were run the same way. Everything ran through better-sqlite3 / SQLite 3.51.2,
which is built with `ENABLE_STAT4`. Plans were identical across passes within each copy. Timings are
warm, in ms.

| Statement | Before → after plan | Before | After |
|---|---|---|---|
| **Leaderboard, all raids, 720h** | `SEARCH p` (`idx_pgcrs_raid_ended`), then pp by instance → **`SCAN pp`** (`idx_pgcr_players_member_completed_instance`), then p by instance | 5313–6029 | **9434–10555** |
| Leaderboard, all raids, 168h | `idx_pgcrs_raid_ended` → `idx_pgcrs_ended` | 857–918 | 751–816 |
| Leaderboard, all raids, 24h | `idx_pgcrs_raid_ended` → `idx_pgcrs_ended_period_raid_clear` | 129–146 | 110–116 |
| Full Clear count, 24h | `idx_pgcrs_raid_ended` → covering `idx_pgcrs_ended_period_raid_clear` | 14–17 | 3–4 |
| Cleanup's expiry select | `SCAN pgcrs` → `SEARCH idx_pgcrs_period` | 88–118 | 0 |
| Raid-stats, unpinned scopes, 168h | `idx_pgcrs_raid_ended` → `idx_pgcrs_ended` | within noise (±7%) | |
| Active sessions, one raid | `idx_active_sessions_checked_at` → `idx_active_sessions_raid` | about 1 | about 0 |

The following were unchanged within noise: per-raid 720h leaderboards (Last Wish, Vault of Glass),
player stats, session polls, crawler bucket picks, and search. The same was true of every statement
pinned by `INDEXED BY` (raid-stats frame and Full Clears, at 168h and 720h).

**Why the 30-day board flips.** Prod keeps PGCRs for 720h; this copy spans 30.3 days. With accurate
statistics the planner sees that the window covers the whole table. Starting from `pgcrs` then
looks no cheaper than walking `pgcr_players` in member order, which saves the GROUP BY sort. The
planner underestimates the millions of lookups back into `pgcrs` that this walk costs. The plan is
correct for the statistics and still slower, so no refresh of the statistics fixes it. 720h is in
`WARM_WINDOWS`, so the cache warmer runs this query about every 10 minutes whether or not anyone
visits. better-sqlite3 is synchronous, so at about 2× on ARM that would block a web worker for about
20 s each time.

**Fastest Clears:** the board's query (`leaderboard-cache.ts`, `runFastestClearRows`) has the same
shape and is unpinned. #9044 measured it and left it unpinned; see "Pinned by #9044" below.

### Pinned by #9044

`runLeaderboardRows` now reads `FROM pgcrs p CROSS JOIN pgcr_players pp`. In SQLite, `CROSS JOIN`
fixes the outer table and leaves the index choice to the planner. Measured on both copies, twice
each, alternating, with the method above. Warm ms:

| Statement | `before.db`, unpinned | `before.db`, pinned | `after.db`, unpinned | `after.db`, pinned |
|---|---|---|---|---|
| **All raids, 720h** | 5452–6042 | 5831–6208 | 9392–11280 (`SCAN pp`) | **4525–4739** (`SCAN p`) |
| All raids, trio, 720h | 1128–1339 | 1158–1416 | 6065–6522 (`SCAN pp`) | 313–426 (`SCAN p`) |
| All raids, 168h | 932–1147 | 874–915 | 740–790 | 771–872 |
| All raids, trio, 168h | 164–182 | 178–227 | 106–117 | 112–321 |
| All raids, 24h | 125–132 | 131–162 | 106–126 | 109–126 |

The pin doesn't change `before.db`'s plans: they already read `pgcrs` first. Its pinned and unpinned
columns are the same plan, so their differences, 720h's included, are run-to-run noise. On
`after.db` the pin turns both 720h all-raids statements into a full read of `pgcrs` (`SCAN p`), then
`pgcr_players` by instance. That is faster than either copy's unpinned plan. The trio filter had the
same flip under `ANALYZE`, about 5× slower, which #9039 didn't measure. At 24h and 168h the pinned
plans are the plans `ANALYZE` chose, and they keep its gains. The trio 168h case's 321 ms on
`after.db` is noise too: that copy plans it through `idx_pgcrs_ended` pinned or not, and the 321 and
197 ms came from the first pass; the second took 112–116 ms. Per-raid 720h boards (Last Wish, Vault
of Glass) kept the same plan on both copies, pinned or not.

**Fastest Clears is checked, not pinned.** `runFastestClearRows` reads `pgcrs` first through
`idx_pgcrs_raid_ended` on both copies (Vault of Glass and Salvation's Edge, 168h and 720h), and its
timings didn't move: Vault of Glass 720h took 866–1014 ms before and 902–985 ms after.

`tests/db/leaderboard-join-order.test.ts` EXPLAINs the statement the function really prepares. A
database with no statistics already plans the unpinned statement `SCAN pp` first, so reverting to
`JOIN` turns the test red.

Evidence (outside the repo, in `~/r07-analyze`): `stat1-{before,after}.txt`,
`survey-{before,after}-{1,2}.txt`, `survey.js`, `live-{before,after}.txt`, `live-plans.ts`. #9044's
runs: `live-plans-9044.ts` and `live9044-{unpinned,pinned}-{before,after}-{1,2}.txt`.

## 2026-12-21 — The Downtime Cleanup is off by default; the first `VACUUM` is run by hand (#9038)

A Maintenance Pause used to start a Downtime Cleanup by itself. It now does so only when
`BUNGIE_MAINTENANCE_CLEANUP_ENABLED` is `true` ([`env-vars.md`](env-vars.md)), and the default is off.
The cleanup blocks its process for a minute or more, and a kill in that time leaves the database shut
to every process until it is reset by hand. The first run on prod should therefore happen at a chosen
time, with somebody watching. The delay before a cleanup may start also drops from 5 minutes to 60
seconds, so that it fits inside a single pause once the switch is on.

`ANALYZE` stays in the cleanup: that was checked on 2026-11-24 (#9039, the entry above).

### Runbook: the first `VACUUM`, by hand

Run everything from the app's directory on the box. The site stays up but serves saved snapshots or a
maintenance message while the database is closed. Between steps 5 and 6, don't deploy, reboot or press
Ctrl+C: each is the kill described above. A dropped SSH connection is one too, so run step 5 inside
`tmux` or `screen`, where the script outlives the connection.

1. **Confirm #9044 is deployed.** The script ends with `ANALYZE`, and without #9044 that makes the
   30-day leaderboard about 70% slower. The build the web app serves must contain the pinned join, and
   `web` must have been restarted since that build:

   ```bash
   grep -rl "CROSS JOIN pgcr_players" .next/server --include=*.js | head -1   # must print a file
   ls -l --time-style=full-iso .next/BUILD_ID                                 # when it was built
   pm2 describe web | grep -E "created at|uptime"                             # must be later
   ```

   If either check fails, stop here.
2. **Stop the workers**, and any `npm run discover` that is running: `pm2 stop crawler scanner`
3. **Take a backup** and note how long it takes. The script names the file after today's date in UTC
   and fails if that file already has data in it, so move an earlier backup from today aside first:

   ```bash
   f=data/raid-tracker.backup-$(date -u +%F).db
   [ -e "$f" ] && mv -n "$f" "${f%.db}-earlier.db"
   time npx tsx scripts/backup-db.ts      # must print "Backup written:"
   ```

4. **Record the size and the free pages**, and check the disk. `VACUUM` can need up to twice the
   database's size in free space, on top of the backup.

   ```bash
   ls -la data/raid-tracker.db*; df -h data
   node -e "const D=require('better-sqlite3');const d=new D('data/raid-tracker.db',{readonly:true});for(const p of ['page_count','freelist_count','page_size'])console.log(p,d.pragma(p,{simple:true}))"
   ```

5. **Run the maintenance script and time it,** inside `tmux` or `screen`. `--force` is needed
   whenever Bungie is not in maintenance. The script refuses to run within 48 hours of the last
   completed cleanup.

   ```bash
   time npm run db-maintenance -- --force
   ```

   It must end with `DB cleanup completed successfully.` On an x86 dev machine the whole cleanup took
   between 18 and 90 seconds on a 2 GB file with few free pages. Expect longer on the ARM box, and
   longer again if the file holds many free pages.

   If it prints `Cleanup failed: ...` instead, the script has already reopened the database and
   released its lease, so the recovery steps below don't apply. What to do next depends on the error.

   **If the error says `quick_check failed`, `malformed` or `file is not a database`, the database is
   damaged.** Leave the workers stopped and restore a backup that passes the check in recovery step 5
   below. Check step 3's backup too before using it: it was copied from this file and may carry the
   same damage. Go on to step 6 only after the restore.

   **For any other error,** confirm the reset with the commands here: the first should print `false`,
   the second `No such file or directory`. Then restart the workers (step 6) and investigate the error
   before trying again.

   ```bash
   node -p "JSON.parse(require('fs').readFileSync('data/maintenance-state.json')).dbQuiesceActive"
   ls data/maintenance-cleanup.lease
   ```

   If either check says otherwise, the gate wasn't fully reset: use the recovery steps.
6. **Restart the workers:** `pm2 start crawler scanner`. The script restarts only workers that it
   stopped itself, so after step 2 it leaves them stopped.
7. **Check.** Repeat step 4's commands: `freelist_count` should be near 0. `pm2 ls` shows both workers
   online, and `/api/status` returns to `ok`. Record here the sizes, the free pages and the time taken:
   that time is how long a kill would be dangerous once the switch is on.

**Before first setting `BUNGIE_MAINTENANCE_CLEANUP_ENABLED=true`,** repeat step 1, because the
automatic cleanup runs the same `ANALYZE`. An interrupted cleanup should also recover by itself by
then; today it needs the steps below.

### Recovery: a cleanup was interrupted and the database stays shut

Signs: every page shows the maintenance state long after Bungie is back, the workers log
`Database maintenance is in progress`, and PM2 shows the crawler or the scanner as `errored`. PM2 gives
up on them because each opens the database as it starts. A restart alone doesn't help: the gate is two
files next to the database, `data/maintenance-state.json` and `data/maintenance-cleanup.lease`.

1. **Make sure no cleanup is still running.** The lease names its owner as `<worker>-<pid>`. If that
   process is alive and is the crawler, the scanner or the maintenance script, wait for it instead.

   ```bash
   cat data/maintenance-cleanup.lease
   ps -p <pid> -o pid,etime,args
   ```

2. **Stop the workers**, so nothing else writes the state file: `pm2 stop crawler scanner`
3. **Reset the three fields that hold the gate shut.** `dbQuiesceActive` stops every process from
   opening the database, `isVacuuming` keeps the workers waiting, and an unfinished `cleanupStatus`
   makes the maintenance script refuse to run. Leave the other fields as they are.

   ```bash
   node -e "const fs=require('fs'),f='data/maintenance-state.json',s=JSON.parse(fs.readFileSync(f));Object.assign(s,{dbQuiesceActive:false,isVacuuming:false,cleanupStatus:'failed'});fs.writeFileSync(f,JSON.stringify(s,null,2))"
   ```

4. **Delete the lease**, or no later cleanup can start: `rm data/maintenance-cleanup.lease`
5. **Check the database.** SQLite rolls back an interrupted `VACUUM`, so this should print `ok`. If it
   doesn't, leave the workers stopped and restore the latest backup that does ("Backups" at the top of
   this file). Stop `web` too for the swap, and start it again afterwards. To check a backup, put its
   path in the same command.

   ```bash
   node -e "const D=require('better-sqlite3');console.log(new D('data/raid-tracker.db',{fileMustExist:true}).pragma('quick_check',{simple:true}))"
   ```

6. **Start the workers again,** including any that PM2 marked `errored`:
   `pm2 restart crawler scanner`, then `pm2 ls`. The web app needs no restart: it checks the state file
   on every database access.

---

## 2026-12-24 — Player search reads two filled columns; how to fill them on prod (#309)

The local player search used to scan all of `players` up to three times per request. It now reads
`search_name` and `search_platform_name`, which every writer of a name keeps up to date
(`src/lib/db/search-names.ts`). The columns and their indexes are added when the database is first
opened, but players already stored have to be filled once, by `npm run backfill-search-names`.

**Until a player is filled, the new version can't find them.** So the fill comes before `web` restarts.
The old `web` ignores the new columns, and keeps its own search working while the fill runs.

### Building while the old `web` runs is not quite safe

Tested with `next start` serving the version before #309 while the new one was built in the same
directory. During the build nothing failed. Once it finished, the old server still answered every page,
the search and a player's page, but 2 of the 12 or 13 scripts and styles each page asks for were gone
(404), because `next build` replaces `.next` in place. That lasts until `web` restarts. So fill
**first**, which needs only the new source, then build, then restart at once.

A build also opens the Tracker and applies the new schema, to render the share cards. That is one more
reason to have the workers stopped: creating the two indexes takes the write lock for a few seconds.

### Runbook

Run everything from the app's directory on the box. The site stays up during the fill. Step 5 is the
exception: from the end of the build until `web` has restarted, pages may miss some scripts and styles,
and the restart itself is a short break.

1. **Stop everything that writes names:** `pm2 stop crawler scanner`, and any `npm run discover` that is
   running (`pgrep -af discover`). Don't call `POST /api/discovery` until step 6 is done: the old `web`
   would store players without the new columns.
2. **Take a backup:** `npx tsx scripts/backup-db.ts`. If today's file already exists, move it aside first.
3. **Get the new source,** without building: `git pull`. The running `web` doesn't read it.
4. **Fill,** inside `tmux` or `screen`:

   ```bash
   time npm run backfill-search-names
   ```

   It must end with `players left to fill: 0`. If it stops for any reason, run it again: it keeps what it
   did. Do not go on while any are left. Expect the database to grow by about 90 MB.
5. **Build, then restart `web` straight away:** `npm run build && pm2 restart web`
6. **Fill once more:** `npm run backfill-search-names`. It takes seconds, and picks up anybody the old
   `web` stored in between. It must again end with `players left to fill: 0`.
7. **Start the workers:** `pm2 start crawler scanner`, then `pm2 ls`.
8. **Check:** search the site for the start of a name, and for a full `Name#1234`.

Don't run `ANALYZE` for this. The search uses its indexes with prod's old statistics, with none, and with
fresh ones.

**Going back to the old version** needs nothing done to the database. It renames players without touching
the new columns, so when going forward again, start from step 1. The name backfill is now
`scripts/backfill-player-names.ts`. A machine may still have an older copy in `scripts/cleanup/`, which is
not in git and doesn't write the new columns: delete it, or run the fill after using it.

### Measured

On a copy of the 2026-12-23 backup: 1,510,130 players, x86, SQLite 3.51.2. **Not a prod estimate:** time
step 4 on the box and record it here.

- The fill took 28, 28 and 34 s with nothing else running, about 1.5 s of it adding the columns and indexes.
  With the disk still busy writing another file it took 65 and 99 s. A second run, with nothing to change,
  took 1.6 s.
- The file grew from 1,528 MB to 1,619 MB.
- Search times, before and after, are in `docs/progress/309-indexed-player-search.md`.

## 2026-12-28 — Every Full Clears board of a window is added up from one cached set of totals (#9047)

Full Clears used to cache a board for each raid, one for all raids together, and one Per Raid answer.
Any other selection of raids ran its query on every request. Now there is one cache entry per window
and filter set, holding every player's Completions of each raid and when the latest one ended. Every
board is added up from it: one raid, any combination, all raids, together or Per Raid.

**Why adding up is exact.** A run belongs to one raid, so counts add and the latest end time is the
maximum. Ranking is as before: most Completions, then the earlier latest clear, then membership id.
`tests/db/full-clear-totals.test.ts` holds the boards to `runLeaderboardRows`, which queries a whole
selection at once. Page requests no longer run that function; the maintenance snapshot and
`scripts/db-stats.ts` still do.

**Rejected:**

- *Caching each combination.* There are over 8,000 per window, so most requests would still miss.
- *One entry per raid.* A cold single-raid board would be faster, but the raids' ages would differ,
  players couldn't share one numbering, and there would be many more entries.
- *A map of player objects.* It took 215-285 ms to add up 12 or 13 raids at 720h, on every request.
  Players are numbered once per entry instead, and the totals are typed arrays.

### Requests that wait

Requests that arrive while the totals they need are being added up all get that one result. If it fails
they all get the error, so the maintenance snapshot while the database is closed: none of them gets boards
too old to serve, and none starts the work again. This is how the shared cache works, so it holds for
Fastest Clears and raid stats too. Totals of different windows or filters are added up one at a time in
each web worker, so a request with nothing cached also waits for those ahead of it.

### Names

A board shows the player's Bungie name, or the name on their latest counted run in the selected raids,
and always that run's membership type. Which run that is depends on the selection, and it matters: of
109,988 players in one 720h window, 1,959 had more than one membership type and 403 more than one name.

- The build looks up the names on the first 100 places of the all-raids board and of each raid's own.
  Those boards then need no database, so they are still served while it is closed.
- Another combination's names are looked up when it is first asked for, and kept with the entry. While
  the database is closed, a combination with a name missing gets the maintenance snapshot, as before.
- Cleanup can delete a run between the build and that lookup. It goes by when a run started, and the
  boards by when it ended, so at 720h a player's only run can be deleted while cached totals still count
  it. The player's own row is used then. If there is none, the player is left out and the other ranks stay.

The all-raids board also counts runs stored with no raid key, as it always has, so the totals keep those
as a group of their own. A key that is set but is in no raid definition is not counted: a backup of 1.18M
runs held neither kind. Renaming a raid key therefore needs its stored runs updated too.

### Measurements

A copy of the 2026-12-23 backup, better-sqlite3, x86 under WSL2, warm, no filters, with the window ending
at the backup's newest run. "Whole query" is `runLeaderboardRows`. Prod's ARM box was not measured; earlier
entries assume about twice these times.

| 720h | Added up from the totals | Whole query |
|---|---|---|
| 1 raid (Last Wish) | 1.5-1.7 ms | 267-292 ms |
| 2 raids | 3.1-5.3 ms | 936-1,017 ms |
| 12 raids | 4.0-6.3 ms | 2.7-2.8 s |
| 13 raids | 4.4-7.1 ms | 2.9 s |

| | 168h | 720h |
|---|---|---|
| Building the totals, names included | 215-263 ms | 1.17-1.21 s |
| Longest the build held the event loop | 47 ms | 242 ms |
| Players / player-and-raid rows | 40,349 / 70,596 | 109,988 / 258,748 |
| Memory per entry | 3.2 MB | 8.8 MB |
| Per Raid answer for all 13 raids, cached | 5-7 ms | 14-19 ms |

All 160 possible entries together, every window with every filter set, held about 47 MB per web worker.

Players, order, ranks, names and membership types were identical in every case compared: 1, 2, 12 and 13
raids unfiltered at both windows, and 2, 12 and 13 raids at 720h under Master, Normal, trio, any lowman,
and Normal with any lowman. With a filter, the 720h build took 0.6-1.2 s.

**Accepted cost:** a single-raid 720h board with nothing cached now waits for all 13 raids, about 1.2 s
where its own query takes about 0.3 s. Every other board of that window is then ready. The warmer keeps
7 and 30 days ready with one request each, on the one web worker that runs it.

The per-raid query pins `pgcrs` as the outer table with `CROSS JOIN`, as `runLeaderboardRows` does
(2026-11-24). With no statistics the raid key alone already gives that order, so
`tests/db/leaderboard-join-order.test.ts` also checks it under statistics that favour `pgcr_players`.

---

## 2026-12-29 — A cache entry waits after a failed query before trying again (#9050)

When a stale leaderboard or `/activity` entry failed to refresh, the next read queued another try, and an
`/activity` entry with nothing cached ran its failing query on every visit. Both now wait
`CACHE_NEGATIVE_MS` (20 s) from the failure. A stale entry serves its old value meanwhile. The wait is
fixed and per entry, another failure starts it again, and a success ends it.

This is a safeguard, found by reading the code and not seen on prod. The usual failure, a closed
database, throws at once. A query that fails slowly blocks the web worker and holds up the refresh queue.

**Accepted:**

- An entry can take up to 20 s longer to recover, for example after a Downtime Cleanup reopens the
  database. The leaderboard's `stale-error` responses already carry an `s-maxage` of 60 to 600 s.
- A visitor to `/activity` with nothing cached can see the error or the maintenance message for up to 20 s
  after the cause is gone. The leaderboard already worked this way.
- The warmer gets no exception. If a read failed just before its turn, that window waits for the next
  turn, 7 minutes later by default, or for any read after the wait.
- 13 stale Fastest Clears entries can still make 13 failing tries per wait.

**Rejected:**

- *A wait that grows with each failure.* Recovery would be slower, for a case nobody has seen.
- *One wait shared by all entries.* One raid's failing query would stop healthy boards refreshing.
- *A separate setting for stale entries.* One is easier to understand.
