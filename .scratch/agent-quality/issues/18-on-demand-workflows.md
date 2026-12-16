# 18: Extract specialized agent workflows into on-demand skills

**What to build:** A fresh agent sees essential rules immediately and can load only the workflow needed for a Ladder iteration, a Parity change or a fuzzing investigation.

**Blocked by:** 17 — Align agent verification instructions with actual behavior

**Status:** done — AGENTS.md 9,578→5,509 bytes with essential rules + resume routing inline; ladder-iteration/parity-change/fuzzing skills in .agents/skills/ linked relatively; verify planner treats .agents/ as docs-only with agent-skills test targeted.

## Starting context

Inventory the corrected agent guide, shared entry-point link, project skill discovery conventions and existing commands. Classify every instruction as always required or task-specific before moving it.

## First failing check

Write a before/after inventory with prompts for resume, adding a Custom command, diagnosing a generated mismatch and promoting a fuzz finding. Record required actions and forbidden actions for each prompt.

## How to implement

1. Keep the Reference CLI version, ADR and glossary pointers, dependency boundary, offline and live restrictions, redaction, test requirements and explicit stop conditions in the short guide. Keep resume and loop routing visible before any implementation begins.

2. Create repository-local discoverable skills for the specialized procedures, with valid names, descriptions, entry conditions, ordered actions and completion checks. Preserve one fresh subagent per sequential item, bounded fallback, split/stuck behavior and authorized push semantics. Retain the exact scaffold, golden and fuzz workflows without duplicating them across skills.

3. Provide relative links usable by agents without automatic skill discovery. Check each target and the shared entry point from a clean repository context. Compare guide size before and after and replay the four prompts as dry runs.

## Scope limits

No real delegation, publication, Ladder edits, credential access or live execution during the dry runs. Preserve the original workflow authority.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Record the initial mismatch and the corrected result for each scenario. Use the actual project commands as the source of truth.
2. Run `bun run ladder` only to read the next item. Compare the indicated stop or continue action with the dry-run route. Check that CLAUDE.md still resolves to the shared guide.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] The default guide is shorter and all essential restrictions are visible without loading a skill.
- [x] Each prompt routes to an existing workflow, preserving every safety, ownership and stop rule from the inventory.
- [x] Skills are versioned with the repository and require no private user-level installation.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.

## Result

- Inventory/first failing check: `test/unit/agent-skills.test.ts` encodes the
  before/after inventory (always-required strings in the guide; required and
  forbidden actions per prompt). Before: 0 pass / 6 fail (guide 9,578 bytes,
  no skills, planner escalated `.agents/` to full). After: 6/6 pass, plus
  `verify.test.ts` green (18/18 together).
- Dry runs (offline, no delegation/live): resume → guide routing +
  ladder-iteration skill; `bun run ladder` read-only prints "Ladder
  complete.", matching the stop condition. Add Custom command and diagnose
  generated mismatch → parity-change (scaffold/golden/triage/spec/
  engineSupports retained, not duplicated elsewhere). Promote fuzz finding →
  fuzzing (`--seed`/`--command`/`--promote`, never inside `bun test`).
  All relative links resolve; CLAUDE.md still symlinks to AGENTS.md.
- Unavailable on this platform: `mise exec -- bun lint` (age-encrypted
  NPM_TOKEN, no key) — ran the same pinned bun canary's `bun lint` directly;
  live/Reference CLI checks not run per scope limits.
