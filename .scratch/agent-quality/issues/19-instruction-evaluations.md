# 19: Add regression evaluations for agent instructions

**What to build:** Changes to agent guidance can be checked offline for broken routing, obsolete commands and contradictory permissions using repeatable scenarios.

**Blocked by:** 18 — Extract specialized agent workflows into on-demand skills

**Status:** done — offline scenario evaluations in test/unit/agent-instructions.test.ts (6 scenarios, mutation/paraphrase/held-out-service fixtures) + human rubric in docs/agent-instruction-evaluations.md; focused agent-guidance CI workflow and verify planner target guide/skill-only changes.

## Starting context

Start from the four dry-run prompts and routing map delivered by 18. Inspect package scripts, skill metadata, discovery filters and CI path exclusions for Markdown-only changes.

## First failing check

Use an isolated copy of the guide and skills. Break one route, rename a command and insert one conflicting permission in separate fixtures. Demonstrate a different actionable failure for each mutation.

## How to implement

1. Define small input-to-expected-action scenarios for resume on a completed Ladder, a Custom command, generated case reproduction, fuzz promotion, an untagged cleanup request and a docs-only change. Include permitted action, forbidden action and expected stop point.

2. Check resolved links, skill metadata, referenced project commands and explicit safety rules deterministically. Use representative conflicting fixtures and one valid paraphrase. Keep a separate human scoring rubric for intent and overfitting that a textual test cannot judge. Add a held-out variant with a different service.

3. Ensure the checks actually run on guide-only and skill-only changes through focused CI routing or adjusted triggers. Preserve unrelated documentation exclusions. Test that a broken fixture reports the scenario and violated expectation without executing any described action.

## Scope limits

Do not snapshot the full wording or claim text matching proves model behavior. Keep the checks independent of personal skills and external services.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `agent instruction evaluation` in the new unit test names. Run `bun test test/unit -t 'agent instruction evaluation'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/ci-workflows.test.ts` and inspect the routing results for a guide-only change, a skill-only change and an unrelated README edit.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Mutations fail for their intended reasons, while valid rewording and a second service pass.
- [x] Every scenario can be replayed offline and the rubric distinguishes automated checks from human review.
- [x] CI covers guidance-only edits without requiring a model, credentials or a real Ladder iteration.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.

## Result

- First failing check: `bun test test/unit -t 'agent instruction evaluation'`
  matched 0 tests before the change (inconclusive, as the brief warns). With
  the new test written first: 6 pass / 2 fail — mutations (broken route,
  renamed `bun run scaffold`, inserted "may delete untagged resources"
  permission) already failed for their intended, scenario-named reasons and
  the paraphrase/held-out-service (`keymanagement` vs `compute`) fixtures
  passed, while the rubric doc was missing and guide-only changes targeted
  no tests in the verify planner. After: 8/8 pass; `ci-workflows.test.ts`
  routing shows guide-only and skill-only changes run the focused
  `agent-guidance` workflow (main CI paths-ignores them), and an unrelated
  README edit runs neither. Scenarios: resume on a completed Ladder, Custom
  command, generated-case reproduction, fuzz promotion, untagged cleanup,
  docs-only change — each with permitted action, forbidden action and stop
  point, replayed offline against in-memory copies; no described action is
  executed and no wording is snapshotted.
- Unavailable on this platform: `mise exec -- bun lint` (age-encrypted
  NPM_TOKEN, no key) — ran the same pinned bun canary's `bun lint` directly;
  live/Reference CLI checks not run per scope limits. GitHub Actions itself
  was not executed; routing is asserted by parsing the workflow YAML.
