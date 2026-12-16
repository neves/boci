# 17: Align agent verification instructions with actual behavior

**What to build:** An agent can choose the cheapest correct verification command and accurately report which cases and execution modes it exercised.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Starting context

Compare the agent guide, contributor instructions and README with planVerification, forceFull, spawnsProcess, package scripts and CI triggers. Inspect the shared CLAUDE.md link before editing.

## First failing check

Build a truth table from the implementation. Run the existing verify planner tests and show which current sentence fails for a docs-only change or a scoped change. Add a focused executable contract check for any uncovered planner or script behavior.

## How to implement

1. Document default offline discovery, generated opt-in, local selection including escalation, full verification on CI and explicit --full, and the all-process test:dist path. Distinguish selecting every case from spawning every case. Describe build skipping and lint as implemented at execution time.

2. Keep a single authoritative command summary and concise cross-references. Preserve the Bun skill requirement, platform coverage, credential limits, Reference CLI pin and the obligation to run full verification before a Ladder commit.

3. Check the instructions against scenarios for one command edit, core edit, no cached results, CI, a generated-only reproduction and a binary-only investigation. Validate flags in the actual parser or scripts. Preserve the shared guide link.

## Scope limits

Avoid hard-coding changing case counts or duplicating the complete workflow. Do not execute a live command.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Record the initial mismatch and the corrected result for each scenario. Use the actual project commands as the source of truth.
2. Run `bun test test/unit/verify.test.ts` and compare its planner expectations with each documented command. Use a dry walkthrough for scenarios that would build or publish artifacts.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [ ] All six scenarios map to supported commands and make no false coverage claims.
- [ ] Planner tests pass and the agent entry points agree on offline versus live execution.
- [ ] The patch changes guidance or its regression checks only, with no change to verification selection.
- [ ] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
