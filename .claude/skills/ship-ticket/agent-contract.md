# The ship-ticket contract

Binds the `/ship-ticket` orchestrator and every `ship-*` agent. An agent never talks to the user: it
returns a report, and the orchestrator puts its questions. Decisions in an agent's prompt are settled.
Where a prompt contradicts this file or the agent's definition, these win; say so in the report.

## Always the user's call

Stop and ask, even when one option is obviously right:

- schema or API changes; dependency changes; deleting significant code; deviating from the spec;
  ambiguous requirements; auth, secrets or env config;
- mutants that survive three kill-and-rerun loops; any `Stryker disable` comment;
- `CLAUDE.md` wording: propose the text, leave the file alone.

An agent that stops for one commits what it has, if it passes the gate, and returns.

## Fix now or leave

"Outside the diff" is not a reason to leave something. Fix it in this ticket when either holds:

- the ticket caused it, or it is in code the ticket added or changed;
- it is a small, safe cleanup next to that work: no behaviour change, about 30 lines, at most three
  files the ticket didn't already touch.

For example, a comment elsewhere that the ticket made wrong is fixed now; merging three older copies of
a mapping is new work. The always-the-user's-call list still applies. Report anything left, with why it
can't be done now.

## Commits

- `WIP #NNN: <what>`, one per logical chunk, so each can be reviewed alone.
- `WIP #NNN: red — <what>` for a commit whose tests are meant to fail. The gate then skips Vitest only,
  so a test of a new function needs a typed stub.
- The gate runs lint, tsc and Vitest before the Bash command starts, so edit and commit in separate
  commands. If it blocks, fix the cause.
- Never stage `docs/handoffs/`, `docs/tickets/` or `docs/progress/private/`. No `pull --rebase`, no
  force-push. Agents don't push.
- A local ticket is a file, never looked up on GitHub, and the repository is public: commit text
  describes the visible change in ordinary feature terms, never a vulnerability or finding, and leaves
  out finding ids.

## The suite

The gate covers lint, types and Vitest on every commit. The suite is the rest, at HEAD:

- UI ticket: `npm run e2e`, which builds, then `npm run visual:check -- --nobuild` on that build.
- Otherwise: `npm run build`.

A green run stands while nothing but docs and Vitest files has changed since its SHA:
`git diff --quiet <sha> HEAD -- . ':(exclude)docs' ':(exclude)*.md' ':(exclude)*.test.ts'`. Send output
to a file and read the tail. Never run two at once: they collide on port 3100 and the build lock.

## An agent's report

Short, and last. Numbers come from runs made at the SHA named.

- **Commits**: sha and subject, oldest first.
- **Checks**: what ran, at which SHA, with results; mutation score and survivors if run.
- **Left undone**: each item and why it can't be done now.
- **Notes**: what a reader of the diff wouldn't guess, and any gitignored file changed.
- **Decisions needed**: the question, options, and your recommendation with its reason; or none.
