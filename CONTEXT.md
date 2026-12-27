# Destiny Farm Finder

Tracks Destiny 2 raid activity in near real time: which players are raiding right now, and who
has completed what. A set of background crawlers observes the Bungie API and writes to SQLite;
the web app only reads.

## Language

**Tracker**:
The live system: `data/raid-tracker.db`, the crawlers that fill it, and the leaderboards and
active sessions read off it. Always changing. Every unqualified term below is a Tracker term.
_Avoid_: the database, the app, production data

**Archive**:
A frozen, complete, read-only historical dataset served alongside the Tracker but never joined to
it. Complete means the crawl that produced it finished and will not run again; frozen means the
file is an artifact, built once and copied into place, never written by the app. The **GoS 10k**
(`data/gos-10k.db`) is the first and today the only one. An Archive has its own connection, its
own query module and its own senses of the terms below — where they differ, the entry says so.
_Avoid_: snapshot, historical database, the second DB

**Fireteam**:
A group of players playing a Destiny activity together. The unit users care about — every card on
the active-sessions page is one fireteam.
_Avoid_: party, group, team, squad, lobby

**Active Session**:
A fireteam observed to be inside a raid right now. The observer is the crawler, from its own Bungie
calls. Ceases to be active when the crawler confirms the raid ended, or when the observation goes
stale. What a viewer's browser sees of one player on a profile page is not an Active Session until
the crawler observes it (ADR 0010).
_Avoid_: live session, current activity, in-progress raid

**Session Snapshot**:
A count of the fireteams one Active Session poll found, per Raid, at one moment, recorded each
time the crawler polls. Fireteams the poll found in a non-raid activity are counted too, in one
unlabelled `unknown` bucket, so its total is not a raid count; only the per-Raid figures are. Only
as wide as that poll: it counts the fireteams of the players polled that cycle, not every fireteam
raiding.
_Avoid_: session history, active session count, population

**Raids in Progress**:
How many raid instances were under way at a given moment, reconstructed from their PGCRs once
those raids have ended. The measure of raid activity over time. Unlike a Session Snapshot it does
not depend on who was polled, but a step is counted only once its end is two hours old, when nearly
all of its raids have ended and the rest are added as their PGCRs arrive; anything more recent is
Provisional, down to 15 minutes old; nothing is shown for a newer moment. Counted under a **Scope**:
All Attempts unless the reader picks another, so "raids in progress" under Full Clears means Full
Clears that were under way — known only once they ended, like everything else here.
_Avoid_: concurrent raids, active raids, population, active sessions

**Provisional**:
A Raids in Progress figure for a moment so recent that some of its raids have not ended yet, so it
is an estimate scaled up from the raids that have, not a count. Runs from where counted steps end,
two to three hours back on a 1-hour step, down to 15 minutes old; nothing is shown for a newer
moment. Stops being provisional once its step is counted. A single raid's figure is estimated the same
way from that raid's own runs, if it has a minimum number of runs in the past week; a raid with fewer
is shown counted and not estimated. Both the estimate and that minimum are taken from runs in the
reader's **Scope** alone: Full Clears last far longer than the average run, so scaling them by every
run's pace would understate them.
_Avoid_: live, real-time, projected

**Roster**:
The players making up a fireteam, as reported by Bungie. May be incomplete — Bungie does not
always disclose every member — so a roster of one usually means limited visibility rather than a
genuine solo run.
_Avoid_: party members, participants, players in session (but see **Participant** (Archive))

**Fireteam Leader**:
The Roster member Bungie flags as the party leader — the one whose status carries the PartyLeader
bit (8). A Roster normally has exactly one; a Roster Bungie disclosed nothing about has none.
_Avoid_: owner, host, party leader

**Join Command**:
The text `/join Name#Code` a PC player types in game to join a Fireteam. It works with any Roster
member's full Bungie Name, not only the Fireteam Leader's. Called **join code** wherever a user
sees it, because that is the community's word; Join Command everywhere else, because "code"
already means the `#1234` half of a Bungie Name.
_Avoid_: join link, invite code (and "join code" outside user-facing copy)

**Bungie Name**:
A player's full cross-platform name, `Name#Code`, for example `ExampleGuardian#0042`. It names one player,
where either half alone does not.
_Avoid_: full name, display name, username

**Base Name**:
The part of a Bungie Name before the `#`. Not unique: hundreds of players can share one, so it never
identifies a player by itself.
_Avoid_: name only, short name, global display name

**Platform Name**:
The name a player goes by on Steam, Xbox, PlayStation or Epic. Often different from their Base Name,
and it has no code.
_Avoid_: secondary name, display name

**Tracked Player**:
A player the system knows about and will poll for activity. Identified by `Name#Code`; a player
becomes tracked by being discovered in a raid alongside someone already tracked, or confirmed by
the crawler after a profile view.
_Avoid_: user, account, member

**Raid**:
Destiny's six-player endgame activity, and the only activity type the leaderboards and the
active-sessions list cover. Other activities are observed but never displayed.
_Avoid_: activity (too broad), instance

**Difficulty**:
Which version of a Raid was played: Normal, Master or Epic. A Raid's versions are one Raid, not
several, so they share its leaderboard card and its active-sessions section; Difficulty only ever
narrows what is shown, never splits it. Every version Bungie labels neither Master nor Epic —
Standard, Contest, Legend, Challenge Mode and the rest — is Normal. Epic exists for The Desert
Perpetual alone, which has no Master.
_Avoid_: tier, difficulty tier, mode, hard mode

**Feats**:
Optional modifiers a fireteam opts into in newer raids and the Pantheons. Not a Difficulty: a run
with Feats on is still a Normal, Master or Epic run of its Raid, and Bungie's own
`activityDifficultyTier` field records Feats, not Difficulty, despite its name.
_Avoid_: difficulty, difficulty tier

**Full Clear**:
A raid that began at the first encounter, as opposed to at a checkpoint, and reached the final
boss. Both halves are required, and each has its own signal: only Bungie's own report that the
activity began at the start establishes the first — no other signal is authoritative, and the
derived one that looked like it was had been wrong ever since Bungie stopped publishing the field
it read. The second means **at least one** player finished, not all of them, so a Full Clear can
contain players who did not finish it themselves. That is what separates it from a Completion,
which is about one particular player.

**In the Archive the first half cannot be established the same way**, because Bungie did not
populate its start-of-activity report for the whole of the history the GoS 10k covers. Zero runs
at or before **2022-02-21** carry the flag, so the Archive names two Full Clear rules and reports
which one it used:

- **Pinned Full Clear** — the flag after 2022-02-21, `starting_phase_index = 0` at or before it.
  Reconciles to exactly **10,000**, which is why it is the Archive's default. The pin instant is
  instance `10141395454`, the subject's *own last clear before a 40-day gap with no full clears* under
  either rule (one unfinished Run falls inside it, on 2022-02-24) — it
  is where the evidence runs out, not a boundary Bungie chose, and the id means nothing else.
  It is what the Archive's page means by an unqualified **Full Clear**: "Pinned" is the model's
  word for telling the two rules apart, not the reader's.
- **Disjunctive Full Clear** — flag set **or** phase index 0, anywhere in the history. **10,020.**
  Comparable to the Tracker, generous by 20 runs — all *after* the pin, phase 0 with the flag unset,
  the shape the pin stops trusting.

Both carry the second half — that the subject himself finished — inside the named rule rather than
leaving it to the caller. Dropping it returns 10,040 / 13,412: plausible-looking numbers that are
wrong. The pinned rule reads a stored column that already folds in "someone finished it", so its
gap is only 40 runs — the fireteam cleared them from the start without him. A 40-run error is
harder to notice than a 3,400-run one, not less wrong. See `src/lib/db/archive/queries.ts`.
_Avoid_: complete run, fresh clear

**Fresh Run**:
A raid entered at the first encounter rather than at a checkpoint — the opposite of a Checkpoint
Run, and a statement about how the run **began** and nothing else. A Fresh Run may be finished by
everyone, by part of the fireteam, or by nobody; "fresh" never implies it was cleared. A Full Clear
is a Fresh Run that reached the final boss.

In the Archive, "entered at the first encounter" is the Pinned rule's reading, exactly as for
Checkpoint Runs, so every Run is one or the other: 13,420 Runs are 483 Checkpoint Runs and
**12,937** Fresh Runs — 10,000 Full Clears, 2,897 Resets, and 40 his fireteam cleared without him.
_Avoid_: full run, clean run, fresh clear (it conflates how a run began with how it ended)

**Checkpoint Run**:
A raid entered partway through, at a saved encounter. Observed and stored like any other run, but
never counted toward a leaderboard. The majority of raids we see.

**In the Archive, "started from the beginning" is the Pinned rule's reading**: `starting_phase_index
= 0` up to the pin, Bungie's own flag after it. So there are **483** Checkpoint Runs — 8 before the
pin with a later phase index, and 475 after it with the flag unset, even though every post-pin Run
carries phase 0. raid.report independently shows the seven from early April 2022 as checkpoint
runs. He finished 23 of the 483 and others finished 11 without him. #81's figure of 8 read the
phase index alone, anywhere in the history.
_Avoid_: partial run, CP run

**Completion**:
One full clear finished by a particular player, counted once per raid instance however many
characters they brought to it. The unit the Full Clears leaderboard counts, and the only clears
the Fastest Clears leaderboard draws a Clear Time from. A player being present for a cleared raid
is not enough — they must have finished it themselves.
_Avoid_: clear, kill, run

**Recent Finish**:
One of the latest raid instances that at least one player finished, whether a Full Clear or a
Checkpoint Run. One per instance, naming only the players who finished it. Usually minutes old, but
older when nothing newer has been found.
_Avoid_: recent clear, recent completion, match

**Clear Time**:
How long a Full Clear took, from the instance starting to the instance ending — the run's
duration, not any one player's time in it. Every player with a Completion in that run is credited
with the same Clear Time, including one who joined at the final encounter, so a fireteam's members
tie. Some Full Clears carry a Clear Time no legitimate run could reach — two-minute clears of
raids that take far longer, believed cheated — and they are ranked like any other rather than
filtered; Last Wish is the exception that looks like one, since it has a legitimate route to a
full completion in a few minutes. A Clear Time exists only for a Full Clear — the duration of a
run nobody finished is how long someone stayed, not a Clear Time — so every statistic over Clear
Times describes Full Clears whatever scope the reader has chosen.
_Avoid_: speedrun, run time, duration

**Heartbeat**:
The crawler's periodic signal that it is still observing. Its age is the Data Freshness; once it
lapses, the site reports itself as no longer live. A Maintenance Pause doesn't count against it: its
age is measured from the end of the last one when that is later.
_Avoid_: ping, health check, status

**Data Freshness**:
How long ago the crawler last confirmed it was working — the age of what the site knows. Says the
crawler is alive, not that new raids are arriving: a stopped scanner leaves it fresh, which is what
Scanner Lag is for.
_Avoid_: last updated, uptime

**Page Freshness**:
How long ago a browser tab last fetched — the age of what is on screen. Says nothing about whether
the data behind it is current: a tab can be seconds old and still be displaying hours-old data.
_Avoid_: last updated, refresh time

**Scanner Position**:
The highest instance id confirmed to exist that the scanner has reached, and where it resumes after
a restart. It only moves forward and only onto an id confirmed to exist. The scanner moves it by
getting the id back from Bungie or finding it already stored. When an Id Hole stops the scanner,
the position moves to the lowest stored id past the hole. Discovery can move it ahead to Bungie's
newest id when the scanner has fallen far behind. The ids skipped that way aren't guaranteed to be
scanned.
_Avoid_: scanner cursor, current instance id, present

**Leading Edge**:
The newest instance id Bungie has issued. It isn't stored anywhere, and "not found" alone doesn't
prove the scanner has reached it, since an Id Hole gives the same answer. The Scanner Position
trails it and can never pass it.
_Avoid_: present, head, now, caught up

**Id Hole**:
A run of instance ids Bungie skipped and won't issue, with the Leading Edge somewhere beyond it.
Asking for ids inside one looks exactly like asking past the Leading Edge; only an id known to
exist further on tells them apart.
_Avoid_: gap, id gap, skip

**Missed Id**:
An instance id below the Scanner Position that Bungie didn't return when the scanner first asked,
usually because the activity is still in progress. It stays queued until Bungie returns it or it
turns up stored, so an id Bungie never returns stays queued until a restart. A restart forgets every
Missed Id. Ids a crossing skips never become Missed Ids.
_Avoid_: gap, missed queue entry

**Retry Pass**:
One run through the Missed Ids after a catch-up pause. A pass can be cut short, and any Missed Id it
didn't reach simply stays queued.
_Avoid_: retry loop, retry cycle

**Scanner Lag**:
How long ago the newest raid the scanner stored ended. The Tracker's measure of whether the scanner
is keeping up with the Leading Edge; it grows the same way whether the scanner is slow or stopped.
No raids end during a Maintenance Pause, so the lag is counted from the end of the last one when that
is later: maintenance never reads as a slow scanner. Once it passes its threshold the site reports
itself degraded, as a stale Heartbeat does.
_Avoid_: scanner delay, behind by N ids, backlog

**History Crawl**:
Reading one Tracked Player's recent activity history from Bungie to find raids the Tracker hasn't
stored. Yields many raids per call, but only for players already known, so it backs the scanner up
rather than replacing it: it runs at full rate only while Scanner Lag is high. Otherwise it runs
only for a player whose profile is viewed, plus a small trickle that keeps it working.
_Avoid_: player crawl, bucket crawl, hot/warm/cold crawl, recrawl

**Maintenance Pause**:
A period in which the Tracker makes no Bungie calls, because Bungie answered that its API is down for
maintenance. After a fixed time the Tracker asks again, and the pause holds until Bungie answers
properly or a short grace runs out; another maintenance answer renews it. Nothing observed during it
is true of the game: sessions aren't shown as live, and neither the Heartbeat nor Scanner Lag counts it.
_Avoid_: maintenance mode, SystemDisabled pause, Bungie outage, maintenance (alone)

**Downtime Cleanup**:
The Tracker's own database upkeep (integrity check, compaction, statistics refresh), run during a
Maintenance Pause because nobody is relying on the site then. The database is closed to every process
while it runs. Not Bungie's maintenance, though the two happen together.
_Avoid_: maintenance (alone), vacuum (for the whole job), DB maintenance

**Farm**:
Repeatedly replaying a single raid encounter or checkpoint for rewards, rather than progressing
through the raid. The activity the site is named for.
_Avoid_: grind, rerun

**Run**:
In the Archive, one raid instance the subject entered — **not necessarily one he finished**. The
`completed` column says whether he did; `source` says which crawl found it
(`get_activity_history` was completions-only, `get_activity_history_unfiltered` added the 3,397 he
started and abandoned). A count of Runs is a count of attempts, and any question about *clears*
must say so with one of the Full Clear rules above.
_Avoid_: clear, raid, activity

**Reset** (Archive):
A Fresh Run that nobody completed — neither the subject nor anyone else
in it. Overwhelmingly a restart after a bad start rather than a fireteam collapsing an hour in, and
reported with its duration for that reason: a bare count of Resets invites the worse reading. Not
the negation of a Full Clear — a Run his fireteam cleared without him and a Checkpoint Run are each
their own population, and neither is a Reset. "Started from the first encounter" is the Pinned
rule's reading, which gives **2,897**. #81's 3,352 used the disjunctive reading and so also counted
455 post-pin Runs with Bungie's flag unset — 9 of them finished by other players, which a Reset by
definition cannot be. They are Checkpoint Runs.
_Avoid_: wipe, failed run, abandoned clear, DNF

**Clear Number**:
The ordinal of a Pinned Full Clear within an Archive, by `period` ascending: 1 for the first,
10,000 for the last. **Undefined for every other Run** — a Checkpoint Run, a Run nobody finished,
a Run the fireteam cleared without him, and a clear the Disjunctive rule counts but the Pinned
rule rejects all carry no Clear Number. It is a stored, indexed column written by the Archive build script
rather than something a query re-derives, because every panel on the analytics page inherits the
ranking and an ordinal eight call sites re-derive is one they can re-derive differently. See
ADR 0008.
_Avoid_: clear index, run number, rank

**Range** (Archive):
The window every panel on an Archive's page counts over, expressed either as dates or as Clear
Numbers. The two are **modes of one control, never combined**: Clear Number is defined by `period`
ascending, so a Clear Number range *is* a date range and ANDing them could only produce an empty
intersection. Both modes resolve to one pair of `period` bounds, which is what makes the two
expressions the same window rather than two filters kept in agreement. A Clear Number range
resolves to the exact instants of its first and last clear; a date range to whole UTC days, so
the dates a Clear Number range is displayed as are the days it *spans* and can hold a clear or
two either side of it.
_Avoid_: filter, window, date filter

**Degraded** (Archive range):
A range the URL asked for that selected no Runs at all — malformed, reversed, asking for both
modes, or naming clears or dates the Archive does not contain — and was therefore replaced by
the whole Archive, with the page saying so. Distinct from **clamping**, which is what happens to
a range that merely overruns the Archive: `clears 340–9999` against a 346-clear Archive is
trimmed to 340–346 and is *not* degraded, because it has a real answer. The distinction exists
because a page filtered to nothing reads as broken rather than as an answer.
_Avoid_: invalid, rejected, reset

**Milestone Preset**:
A named link into an Archive range — "the final thousand", "the first year" — from a committed
constant list, writing exactly the URL parameters manual selection writes. Every preset is
anchored to the Archive's own first and last Run, never to the current date: on a frozen dataset
a now-relative boundary drifts daily and eventually selects nothing, which renders as a broken
filter rather than as an error.
_Avoid_: shortcut, quick filter, season

**Helper**:
Anyone other than the Archive's subject who appears in one of his Runs, identified by `Name#Code`
like any other player. Named for what the dataset is about — the people who got him to 10,000 —
and deliberately not "teammate": a Helper is a fact about one player's history, not a symmetric
relationship, and someone who joined a checkpoint run he abandoned is still a Helper.
_Avoid_: teammate, fireteam member, participant (but see **Participant** (Archive))

**Player-Run**:
One player in one raid instance — the datum every population statistic is counted in. Distinct
from a Completion, which requires the run to be a finished Full Clear: a Player-Run counts whether
they cleared, joined at a checkpoint, or dropped out. A player with several **Entries** in the
same instance is still one Player-Run: they finished it if any of their Entries did, its kills,
deaths, assists and time played are summed over those Entries, and its class and light level are
those of the Entry they played longest. *(Rows the Tracker wrote before the fold in ADR 0006's
2026-11-23 amendment kept only the first-observed Entry, which can record a finisher as not
finishing. They are not repaired; they age out within the retention window.)*
_Avoid_: participant, entry, appearance (but see **Participant** (Archive))

**Entry**:
One character's line in a PGCR, carrying that character's own finished flag and stats. A player
who swaps character mid-raid has several, and their order says nothing about which came first.
A Player-Run is folded from all of one player's Entries; the Archive keeps Entries as they are.
_Avoid_: character (for this), appearance, player row

**Participant** (Archive):
One of the distinct people who *entered* a given Run — the Archive's unit for "who was in this
raid", and deliberately not its Roster. A Run has as many Participants as there were distinct
memberships in it, so 430 of the 10,000 Pinned Full Clears have seven or more because people left
and were replaced; there is no way to recover a maximum-concurrent figure from this data and
inventing one was rejected. Always counted on `membership_id`, never on player rows: one person
who brought three characters is one Participant (hazard 1). Labelled in the UI as **people who
entered**, never as fireteam size.

The Tracker's **Roster**, **Helper** and **Player-Run** entries each list "participant" as a term
to avoid, and that still holds *for the Tracker* — a Roster is what Bungie reported a fireteam to
be, which is a different and weaker claim than who demonstrably entered. This term is the Archive's
alone, and it exists because the two databases genuinely mean different things here.

**Class Split** (Archive):
The share of each character class across every **Run** in the active **Range** — finished or not,
not only the Pinned Full Clears. Counted per *character*, which is the one population count
through the players table where hazard 1's extra rows are the right unit: class belongs to a
character, and 206 of the 217 (Run, person) pairs with two characters brought two different
classes, so counting one class per **Player-Run** would have to drop one of them. Its total is
therefore the player-row count (79,168), not the Player-Run count (78,948), and the panel says
"characters" for that reason. A NULL class is **unknown** and stays in the split.
_Avoid_: player-runs (for this count), class distribution by player

**Fastest Clear** (Archive):
A record in the Archive's fastest-clears list: a **Run**, ranked by `duration_seconds` ascending
within the active **Range**, scoped to Pinned Full Clears. Deliberately a Run rather than a player —
a board of players ranked by personal best puts the six people in the fastest Run into the top six
rows with identical times, a tie that says nothing, so the fireteam is the object being ranked.
Ties break on period ascending, then instance id, so two databases cannot order the same records
differently. A record renders its rank, duration, date and its **Clear Number** — the last is a
fourth field beyond what #91 asked for, kept on purpose so a row ties back to the **Range**
control in that control's own denomination, and confirmed by the user rather than left pending.

**Median Clear Duration** (Archive):
A **Helper**'s middle Pinned Full Clear time within the active **Range** — the statistic the
median speed board ranks on, and the answer to "who is reliably quick" as distinct from the
**Fastest Clear** list's "who set records". A median rather than a mean because this dataset
contains AFK runs of several hours, any one of which moves a mean by minutes and a median not at
all. Counted on distinct Runs, so a Helper who brought three characters to one raid contributes one
duration (hazard 1); an even clear count yields the mean of the two middle Runs and is therefore
legitimately fractional, rounded only when it is rendered.

A Helper appears on that board only above the **Clear Floor**: 15 Pinned Full Clears inside the
active Range, fixed rather than user-adjustable — this page is URL-driven server rendering, so a
slider is a full render per drag tick. Fifteen was measured, not picked: within clears 9,001–10,000
only 51 of the 725 Helpers present reach it and only 32 reach twenty-five, so a higher floor empties
the board on exactly the narrow filters it is most interesting on. The floor is stated in the
panel's own copy, because a floor a reader cannot see is indistinguishable from a missing Helper.
_Avoid_: average clear time, minimum runs, cutoff

**Presence** (Archive):
How much of the Archive someone was actually there for. For a **Helper** it is measured in two
ways the Helper board renders side by side. **Runs present** is every **Run** in the active **Range** they
entered; **clears present** is how many of those are Pinned Full Clears. The two are different
numbers on purpose — presence and success are different things, and a board that collapsed them
into one column would hide the gap it exists to show. The board ranks on clears present, with
Runs present and then membership id breaking ties.
For the subject it is his share of the Pinned Full Clears' time: his own interval in each clear —
the same entry-to-exit envelope **Time Alongside** collapses him to — summed, over those clears'
summed duration. Time weighted as time, never the mean of each clear's own ratio, which counts a
five-hour AFK Run no more than a seven-minute clear.
_Avoid_: appearances, attendance, runs together

**Late Join** (Archive):
A Pinned Full Clear the subject was present for under five minutes of — the sceptical reading of
"10,000 clears", counted rather than argued with. Measured on the same entry-to-exit interval as his
**Presence**, so two characters in one Run cannot make a late join look longer.
_Avoid_: carry, leech, joined late (for Helpers — the term is about the subject only)

**Time Alongside** (Archive):
The third reading of **Presence**: for each Pinned Full Clear, the overlap between a **Helper**'s
interval in that Run and the subject's, summed over the **Range** and rendered in hours. An
interval is derived per (Run, membership) from `start_seconds` and `time_played_seconds`, and both
sides are collapsed to a single envelope — earliest entry to latest exit — before the overlap is
taken. That collapse is hazard 1 wearing a third face: without it a player who brought two
characters to one raid has two overlapping intervals, the shared stretch is counted twice, and the
sum can exceed the total time either of them was in the Run at all. Its alternative reading,
**time in Run**, is that same envelope's own length summed over the same clears, whether or not he
was there for it — entry to exit, so for the few who brought two characters it includes the gap
between them, and the panel's copy says "entry to exit" rather than "total time played" for that
reason; the board offers both because the two barely differ across its top rows, which is
what makes the first one worth trusting. Both are computed in the query module, never in the page.
_Avoid_: time together, shared time, playtime

**Month Bucket** (Archive):
One calendar month of the Archive's history on the timeline, in UTC, holding that month's Pinned
Full Clears and the running total through the end of it. **Every month between the first Run and
the last is a bucket, including the ones holding nothing** — 8 of the production Archive's 75, and
48 of the fixture's 68. Omitting an empty month is the mistake the term exists to name: a `GROUP BY`
over the period returns only the months that hold a Run, and a chart drawn straight off it renders a
two-year pause as the gap between two adjacent bars, on an x-axis that is no longer proportional to
time and that looks entirely correct. Monthly rather than weekly (300+ unreadable bars) or yearly
(7 bars, which hide everything). That is the whole-Archive timeline and, under a **Range**, the
overview strip. The chart zoomed to a Range sizes its buckets to the Range's length instead —
months over about two years, Monday-start weeks over about three months, days below that (#113) —
and keeps the same rule: every bucket in the Range is drawn, empty or not.
_Avoid_: month, bar, bin

**Shaded Band** (Archive):
The part of the timeline's whole-Archive overview strip covering the active **Range**. Under a
Range the timeline zooms to it (#113), and the strip beneath — every Month Bucket of the Archive —
carries the band, because a narrow filter with no context is how a reader loses the six-year arc the
page is about. (#88 had instead kept the whole timeline unfiltered and shaded the Range across both
of its charts; #113 reversed that, and the strip is where the context now lives.) Positioned within
a month rather than snapped to one, and widened to a whole month when the Range is narrower than
that — a single day is a third of a pixel on a phone, and a band nobody can see is
indistinguishable from a filter that failed to apply.
_Avoid_: highlight, selection, overlay

**All Attempts**:
Every raid instance observed in a window, whatever became of it — Full Clears, Checkpoint Runs and
runs nobody finished. The broadest of the three **Scopes**.
_Avoid_: all runs, everything, unfiltered

**Scope**:
Which raid instances a figure counts: **All Attempts**, **Fresh Runs** or **Full Clears**, each a
subset of the one before. One choice the reader makes for a whole page, and the population figures on
it follow it. Instance-level throughout: a Full Clear in scope brings every player who was in it,
finished or not, which is what separates the Full Clears scope from a **Completion**. A **Clear Time**
is never scoped — it exists only for a Full Clear. A raid Bungie never reports a fresh start for
(the Morgeth Pantheon) has nothing in the two narrower scopes, and that zero is the true reading,
not a gap.
_Avoid_: filter, mode, run type

**KDA Quartiles**:
The spread of KDA across a raid's Player-Runs: the 25th, 50th and 75th percentile of
`(kills + assists) / max(deaths, 1)`, each one a score some player actually achieved. Answers what
a typical player does in this raid, and how widely players differ. Every Player-Run counts once,
however active it was.
_Avoid_: average KDA, median KDA, KDA

**Aggregate KDA**:
A raid's or a player's combined kill economy: `(sum of kills + sum of assists) / sum of deaths`
across every Player-Run in scope. Weighted by activity — the busiest runs move it most — so it
answers what the population as a whole did, not what any one player is likely to do. Routinely
disagrees with the KDA Quartiles, and the disagreement is the point.
_Avoid_: average KDA, total KDA, KDA

**Clear Time Quartiles**:
The spread of Clear Time across a raid's Full Clears: the 25th, 50th and 75th percentile, each one
a Clear Time some run actually had. The unit is the **instance**, not the Player-Run — every
player in a run shares one Clear Time, so counting players would weight a run by its fireteam
size. Answers how long a typical clear of this raid takes, where the **Fastest Clear** answers
how long the quickest took. Reported beside **KDA Quartiles** but never narrowed by the scope that
narrows them.
_Avoid_: average clear time, median time, typical time
