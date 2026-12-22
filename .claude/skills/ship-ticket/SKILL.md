---
name: ship-ticket
description: Deliver one ready-for-agent ticket (GitHub issue or local file) on a light or full path, from seams to PR, resumable after a usage limit or /clear.
disable-model-invocation: true
argument-hint: "#NNN [path=light|full] [implementer=<model>] [simplifier=<model>] [reviewer=<model>] [fixer=<model>]"
---

# Ship a ticket

Carry one ticket to a PR. Invoking this is the user's go-ahead for the ticket, not for anything a
**stop** covers. At a stop you ask, record the question in the progress file (once Start has created
it), and end your turn.

Read [agent-contract.md](agent-contract.md) first: the always-the-user's-call list and the rules
on fixing, commits and the suite bind you as well as the agents.

**Arguments.** `#NNN`, then `path=` and `role=model` pairs. Models: `sonnet`, `opus`, `haiku`, `fable`,
`inherit` (the default). Stop on a value outside these. Any other text is a note to you.

## Tickets

- **GitHub ticket**: an open issue labelled `ready-for-agent`. Use `gh api
  repos/agrorithms/destiny-public/issues/NNN` (and `/comments`): `gh issue` and `gh pr` fail in cloud
  sessions, `gh api` works everywhere.
- **Local ticket**: a gitignored file `docs/tickets/**/NNN-*.md` with `**Status:** ready-for-agent`.
  Look here first; more than one match is a stop. It is local because the repository is public, so
  nothing about it reaches GitHub: no issue calls, no link or quote in the PR, and branch, commit and PR
  text describes the visible change in ordinary feature terms, never a vulnerability or finding.

Either needs an "Acceptance criteria" or "Done when" section. If it isn't ready, say what's missing and
stop.

## Paths

| | light | full |
|---|---|---|
| Implements and fixes | you | `ship-implementer`; a fresh `ship-fixer` |
| Simplify pass | no | `ship-simplifier` |
| Review | one `ship-reviewer`, `axis: all` | two in parallel, `correctness` and `standards`, plus your own read |
| Stops | Start, Finish | Start, Findings, Finish |

**Light** needs both: about 75 lines or fewer expected in `src/` and `scripts/`, tests excluded; and no
schema (indexes included), API, auth, dependency or client-write change. If a light run's finished diff
passes 150 such lines or touches one of those areas, switch to full before review and say so. A path the
user chose against this rule stands.

## Records

**Progress file**: `docs/progress/NNN-<slug>.md`, or a `## #NNN` section in the parent spec's existing
file. A local ticket's goes under `docs/progress/private/`, which is gitignored: never stage it. It
holds the file checklist, the red runs and bite proofs, and a **Run state** section only you write:

```
### Run state — #NNN
Path full · UI no · base main @ <sha> · models: defaults · pass: review (in progress)
Suite: pass @ <sha> · Mutation: 100% overall (13/13) @ <sha>
Decisions: <one line per answered stop>
Open findings: <id · where · what · open | picked | follow-up | declined: why>
Follow-up candidates: <what · why not now>
Waiting on: <the question, or nothing>
```

Update it at every stop and at the end of every pass, and commit it (`WIP #NNN: progress — <what>`;
Markdown skips the gate). It is public: a security finding goes in the handoff doc, with a neutral
pointer here.

**Cloud** (`CLAUDE_CODE_REMOTE=true`): the container is temporary, so for a GitHub ticket push the
branch at the end of every pass and at every stop after Start. Everywhere else, and for every local
ticket, push only after Finish approves it.

**Status reports**: take commits and tree state from `git log` and `git status` at that moment, never
from memory. Say what changed, what was checked and at which SHA, and what you need from the user.

## Start or resume

Look for a `feat/NNN-*` branch, on `origin` too. If one exists with a Run state section, **resume**:
switch to it, then compare the section with `git log` and `git status`. Repeat a pending question. With
a dirty tree, ask whether to continue from it (recommended) or stash it. Otherwise continue from the last
completed pass, with a fresh agent if the pass needs one. If git contradicts the section, show both and
ask.

Otherwise **start**:

1. Read the ticket, its parent and what blocks it. The base is `main`, or the blocker's branch if that
   is unmerged. Reuse an existing `feat/NNN-*` branch, whose commits then count as part of the ticket;
   otherwise name `feat/NNN-<slug>`.
2. Choose a path from the ticket and a look at the code it touches.
3. Get the seams: where each test drives the code, which criterion it proves, and any ADR it bears on.
   On light, work them out yourself. On full, launch `ship-implementer` for its seam proposal; it
   writes nothing yet.
4. **Stop: Start.** Branch and base, path and why, seams, and whether it is a UI ticket (`.tsx` or
   `e2e/`).
5. On the yes, create or switch to the branch and write the progress file.

## Agents

A prompt carries pointers and decisions, not summaries: ticket number and source (with the file path if
local), branch, base SHA, range, progress file, UI flag, and the decisions so far. Pass `model` only
when it isn't `inherit`. When an agent returns a question, stop, then relay the answer with
`SendMessage`, or to a fresh agent if that one is gone. Check that the commits it reports exist.

## 1. Implement

Follow steps 1–4 of [ship-implementer](../../agents/ship-implementer.md)'s Build section: on full, send
that agent the approved seams; on light, do them yourself.

## 2. Simplify (full only)

Launch `ship-simplifier` over `<base>..HEAD`. It also runs the suite that review relies on.

## 3. Review

1. The contract's suite must be green and still stand. Run it if not.
2. Launch the reviewers over `<base>..HEAD`. On full, read the `src/` and `e2e/` diff yourself while
   they run; your findings are `O1`, `O2`, ….
3. Sort everything found so far, agents' leftovers included, by the contract's fix-now rule:
   - **safe polish**: fix now, and no change to behaviour or test assertions. It goes to the fix pass
     without asking.
   - **to decide**: every other finding, with your recommendation.
   - **follow-up candidates**: each with why it can't be done now.
4. **Full: stop: Findings.** List the safe polish; ask about the rest, any `CLAUDE.md` wording, and
   each candidate: do it now, or propose it as a follow-up. Skip the stop only when there is nothing but
   safe polish. **Light:** fix the safe polish and go to Finish, which asks all of this.

## 4. Fix

One pass: `ship-fixer` on full, you on light. If code changed, the suite runs again.

A fix that changes behaviour or a test assertion gets a re-review: one `ship-reviewer`, `axis: all`, on
the fix commits only. Safe polish it finds is fixed without another review. Anything else still open is
a stop: another fix pass, a follow-up, or decline.

## 5. Finish

1. If `.ts` under `src/` changed, run `npm run mutate:diff -- <base>...HEAD --typecheck` after the last
   code change. This is the reported score. Survivors count against the same three-loop limit; what is
   left after the third is the user's decision.
2. Write the handoff doc, every ticket: `docs/handoffs/YYMMDD-issue-NNN-<slug>.md`, gitignored.
   Four sections: **Status and what's left**; **Decisions and why**; **Local check steps** (the user
   tests by deploying to prod, so give steps to run first); **Risks and notes for the next session**.
   Point to git, the PR and the progress file for the rest, but list any gitignored files you changed. In
   the cloud, send it with `SendUserFile`.
3. Draft the follow-ups. Propose every leftover, cosmetic ones included: small cleanups together in
   one, each bug or piece of new work on its own. Search open issues first and propose a comment where
   one already covers it. For a local ticket they are files beside it, `**Status:** needs-triage`,
   numbered from the next free number.
4. **Stop: Finish.** The follow-ups, then push and PR; on light, also the findings, candidates and
   `CLAUDE.md` wording. If the user picks fixes, do step 4 and repeat 1–2 before pushing. For a local
   ticket, remind them that the branch name, commits and PR text become public.
5. On the yes: file what was approved, labelled `needs-triage`; commit approved `CLAUDE.md` wording;
   mark the Run state done; push; open the PR with `gh api repos/agrorithms/destiny-public/pulls`. The
   body is never empty: what changed and why, how it was verified, and the local check steps, with
   `Closes #NNN` for a GitHub ticket. Merging is the user's.
