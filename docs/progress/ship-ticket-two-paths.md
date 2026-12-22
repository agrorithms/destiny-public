# `/ship-ticket`: light and full paths

Rewrites the skill on `wf/ship-ticket-two-paths`, from a grilling session on 2026-12-22 (Q1–Q25). Goals,
in order: fewer total tokens, a smaller main session, fewer interruptions, less elapsed time.

## What changed and why

- **Two paths.** Of 11 recent tickets, the review fixes on the five smallest (9–70 lines of app code)
  changed only tests, docs, comments and names. The larger ones had real bugs caught in review.
- **Reviewers split by correctness and standards**, so bugs get a dedicated reader. Naming, wording and
  smells are still reviewed; safe polish is fixed without a stop or a re-review.
- **Fix now is wider.** "Outside the diff" no longer defers an item. Leftovers are still all proposed.
- **One suite run before review**, another only if fixes change code. Mutation: kill loops in Implement,
  one full `--typecheck` run at the end.
- **The state JSON is gone.** Resume state lives in the progress file; git is the record of commits.
- **Runs in cloud sessions**: `gh api` instead of `gh issue`/`gh pr`, and no skills from outside the repo.

## Files

- [x] `.claude/hooks/guard-commit.sh`: a red-first commit is recognised in a C locale too
- [x] `.claude/skills/ship-ticket/SKILL.md`, `agent-contract.md`
- [x] `.claude/agents/ship-implementer.md`, `ship-simplifier.md`, `ship-reviewer.md`, `ship-fixer.md`
- [x] Deleted: `state.md`, `report.sh`, `.claude/hooks/ship-state.sh`, `.claude/hooks/stop-ship-state.sh`
- [x] `.claude/settings.json`: the state-check Stop hook removed
- [x] `.claude/hooks/test-hooks.sh`: sections J–J3 removed with what they tested; runs from any checkout
- [x] `CLAUDE.md`: the ticket and worktree paragraphs, wording approved by the user

## Before merging

- [ ] One small ticket on the light path
- [ ] One large ticket on the full path
- [ ] Judge both on tokens, interruptions, and bugs found after review. Revisit the 75-line limit, and
      drop the orchestrator's own diff read if the correctness reviewer finds the same things

A ticket mid-run under the old skill must finish there: the new one doesn't read `NNN-state.json`.
