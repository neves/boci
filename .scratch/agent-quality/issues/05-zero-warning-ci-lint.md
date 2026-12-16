# 05: Enforce zero-warning Bun lint in CI

**What to build:** Pull requests and main pushes that currently run code checks also fail on a single Bun lint warning, even if lint exits successfully by default.

**Blocked by:** None (can start immediately)

**Status:** done — one `ubuntu-latest` lint job in ci.yml installs Bun canary via `oven-sh/setup-bun@v2` (`bun-version: canary`, no mise tools/credentials) and runs blocking `bun lint --max-warnings=0`; parsed-workflow tests pin tool selection, triggers, single execution, no ignored failure, and the intact three-OS verify matrix.

## Starting context

Read the CI matrix, its workflow tests, the project Bun canary tool definition and lint configuration. Inspect mise exec -- bun lint --help locally for supported warning controls.

## First failing check

Extend the parsed-workflow tests to demand one Linux lint job using the project lint toolchain and a blocking step. Demonstrate failure against the current verify-only workflow.

## How to implement

1. Choose a canary installation compatible with the repository and the Linux runner. Avoid loading unrelated tools or release credentials. Keep the existing three-OS verification matrix, path filters and frozen install intact.

2. Prefer a supported zero-warning flag. If unavailable, test a small Bun wrapper using structured results, propagating failures and rejecting malformed results. Do not rely on a successful exit alone or invent a flag.

3. Use disposable fixtures with a known enabled warning, a lint error and clean input. Run the exact job command for each and assert nonzero, nonzero and zero. Check existing workflow tests for assumptions about the number of jobs.

## Scope limits

Do not change the runtime Bun baseline or weaken lint rules to turn the baseline green. Local fixture results do not establish hosted CI success.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `CI lint gate` in the new unit test names. Run `bun test test/unit -t 'CI lint gate'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/ci-workflows.test.ts` and `mise exec -- bun lint`. Verify zero warnings and check the CI command separately against the disposable warning fixture.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Workflow tests verify tool selection, trigger coverage and no ignored failure.
- [x] One warning alone fails the job command, a clean tree passes and tool failure is propagated.
- [x] The existing three verify jobs still run and lint is executed once per CI run.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.

## Result

- Failing example first: `bun test test/unit -t 'CI lint gate'` ran 1 test and failed (`jobs` was `["verify"]`, no lint job); after the change it passes (1 pass, 16 expects), and `bun test test/unit/ci-workflows.test.ts` passes 5/5.
- Disposable fixtures with the exact job command (`bun lint --max-warnings=0`, canary 1.5.0): one warning (`@typescript-eslint/no-unused-vars`, which exits 0 without the flag) → exit 1; one error (`no-debugger`) → exit 1; clean file → exit 0; broken lint config (unknown rule) → exit 2, propagated. Clean repo tree: 0 problems in 231 files, exit 0.
- Gates: `~/workspace/boci-verify.sh` ended `VERIFY_EXIT=0` (verify selected subset scope: fmt + check + 20 tests across 4 unit files); lint via the pinned bun canary: 0 problems (mise unavailable here). `git diff --check` clean.
- Unavailable here: hosted GitHub Actions run (local fixture results do not establish hosted CI success); `mise exec -- bun lint` (age-encrypted env, no key) — same canary line used directly. No live/OCI contact; synthetic fixtures only, deleted after use.
