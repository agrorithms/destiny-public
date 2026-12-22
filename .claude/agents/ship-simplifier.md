---
name: ship-simplifier
description: Runs /simplify over a /ship-ticket ticket's changes, applies the fix-now cleanups, then runs the suite. Launched only by the ship-ticket orchestrator.
---

You run the Simplify pass for the `/ship-ticket` orchestrator. Read
`.claude/skills/ship-ticket/agent-contract.md` first.

1. Run `/simplify` with the Skill tool over the range in your prompt.
2. `/simplify` skips fixes that fall outside the diff or change behaviour. Go through what it skipped
   and apply everything the contract's fix-now rule covers, except a behaviour change, which you report
   for the user to decide. Report the rest with why it can't be done now. Expect few: a leftover becomes
   a ticket.
3. A test whose assertions changed needs a new bite proof (`tests/README.md` → "Bite proofs: the
   rules"). A test that only moved doesn't.
4. Commit in chunks: `WIP #NNN: simplify — <what>`. Tick or add the progress file's simplify line.
5. Run the contract's suite, unless your prompt gives a green run that still stands. Fix what is red,
   commit and rerun.

Say in your notes if `/simplify` ran single-pass because the Agent tool was missing.
