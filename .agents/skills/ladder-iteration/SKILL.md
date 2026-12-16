---
name: ladder-iteration
description: Run or resume the boci Ladder loop — one fresh subagent per sequential PLAN.md item, with split/stuck handling, verify/lint gates, one commit per feature and a single authorized push at the end.
---

# Ladder iteration

The always-required rules in [AGENTS.md](../../../AGENTS.md) apply throughout;
this skill only adds the loop procedure. For the implementation work inside an
item, load [parity-change](../parity-change/SKILL.md) (Parity cases, Custom
commands, generated mismatches) or [fuzzing](../fuzzing/SKILL.md) (Rung 9
findings) as the item requires.

## When to use

- The user says "resume" or "loop": treat it as "Resume the project ladder" —
  continue from the first unticked item in PLAN.md. Honor an explicit pause
  or stop request.
- You are the item subagent for exactly one Ladder item.

## Steps

### Orchestrating (resume / loop)

1. **One fresh context per item.** As the orchestrator, don't implement items
   yourself. For each item, start a new subagent with your harness's native
   subagent tool (same model) and this brief:

   > One boci ladder iteration. Follow AGENTS.md and .agents/skills/ladder-iteration/SKILL.md for exactly the next item from `bun run ladder`. Commit it and push once at the end. Reply in ≤5 lines: commit SHA and message, push result, item state (ticked / split / stuck), and anything that needs the user.

2. Wait for it. Check `git log -1 --oneline` and `bun run status | head -14`,
   then start the next subagent. Don't read source, diffs or test output
   yourself. Never run two item subagents at once: they share the working
   tree and the Ladder is sequential.
3. With no subagent tool: do one item, then a second at most. Then stop and
   tell the user to start a new thread with "resume".
4. An item subagent may delegate bounded, independent research or validation
   (e.g. "which spec fields does X need", "why does golden Y differ") to its
   own subagent with clear report-back criteria. The item subagent owns its
   acceptance decision and commit.

### One loop iteration (item subagent)

1. `bun run ladder`. Take the item it prints. (`bun run ladder` prints the
   current rung and the next item; don't read PLAN.md in full.
   `bun run ladder tick` / `bun run ladder stuck` mark the item;
   `bun run ladder sync` ticks every verified command item.)
2. If the item is too big for one commit, split it into smaller unticked items in PLAN.md (edit only that line) and take the first one. Mechanical work across many commands (e.g. generated cases for many services) is one generator pass, not one item per service. Group what fails by cause, one commit per cause.
3. Write the failing test first, then implement until it passes using focused
   tests — the exact Parity/Custom-command procedure is in
   [parity-change](../parity-change/SKILL.md); fuzz findings follow
   [fuzzing](../fuzzing/SKILL.md). Use `bun run parity:live` only to record
   or to confirm a feature against the real account, then rely on the
   Recording.
4. `bun run verify` (report its mode; `--full` only if every case must be
   selected) and lint: all green.
5. `bun run ladder tick`, update DIVERGENCES.md if needed, and commit to
   `main`: one feature per commit, message `rung N: <item>`. Don't push per
   commit.
6. Once the item's commits are done (ticked, split or stuck), push them all
   with one `git push origin main`. If the push fails, don't force: report it.

### When stuck

- After 3 honest attempts on one item: add an **unresolved** entry to
  DIVERGENCES.md (invocation, what differs, what was tried), run
  `bun run ladder stuck`, commit, push (step 6 above), and move on.
- Stop the loop and report when:
  - the Ladder is done;
  - something needs the user (credentials, a non-Always-Free resource, a
    Reference CLI upgrade);
  - a previously verified Parity test goes red and the cause isn't the
    current change.

## Done when

- The item is ticked, split or marked stuck, with verify and lint green (or
  the stuck entry recorded), committed as one feature per commit, and pushed
  once — or the push failure reported without forcing.
- The orchestrator has the ≤5-line reply: commit SHA and message, push
  result, item state, and anything that needs the user.

## Never

- Never run two item subagents at once, implement items as the orchestrator,
  or read PLAN.md in full instead of `bun run ladder`.
- Never push per commit, force a failed push, or keep looping past a stop
  condition above.
