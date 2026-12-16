# 10: Enforce runtime dependency allowlist

**What to build:** An accidental new runtime package or OCI SDK import makes offline verification fail with the offending package and source location.

**Blocked by:** None (can start immediately)

**Status:** done — scripts/runtime-dependencies.ts enforces jmespath as the sole runtime package across manifest declarations (dependencies/optional/peer/bundled, alias specs, imports mapping) and every literal/computed load in src/; wired as an always-run `runtime-deps` verify step, validated by syntax-fixture unit tests. Failing example first: synthetic second dependency and `oci-common/lib/region` import (SDK in devDependencies) each failed independently; rerun green. `mise exec -- bun lint` unavailable here (age-encrypted token, no key) — same pinned Bun canary run directly, 0 problems.

## Starting context

Review ADR 0002, the runtime manifest, the public CLI entry and current JMESPath imports. Find existing manifest tests and the source import graph utilities.

## First failing check

Test a synthetic manifest with a second dependency and a source fixture importing an OCI SDK subpackage. Check both fail independently, even if the SDK is available as a development dependency.

## How to implement

1. Enforce the existing JMESPath package as the sole permitted runtime package. Include optional, peer and bundled package declarations that can introduce runtime code. Allow unrelated development tooling in its own scope.

2. Check production imports, re-exports, literal dynamic imports and require calls. Resolve scoped package roots and subpaths, local spec assets, Bun APIs and built-ins including bare Node built-ins. Validate the scanner against syntax fixtures before trusting its output.

3. Check the actual manifest and production tree, even on clean checkouts. Keep fixtures in memory or disposable directories. Test comments, string examples and a legitimate JMESPath import. Identify unsupported computed loading explicitly in the report.

## Scope limits

Keep manifest and package policy independent of internal layer restrictions. Do not change the signing implementation.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `runtime dependencies` in the new unit test names. Run `bun test test/unit -t 'runtime dependencies'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/skeleton.test.ts` and `bun run build`. Confirm the dependency manifest and lockfile have no unexplained changes.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] An extra runtime dependency and a direct SDK import each fail with actionable diagnostics.
- [x] Allowed built-ins, local modules, JMESPath and development-only tooling pass.
- [x] The current production tree passes with no new runtime dependency.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
