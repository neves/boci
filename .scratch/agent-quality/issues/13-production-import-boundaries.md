# 13: Enforce production and tooling import boundaries

**What to build:** Production code cannot acquire dependencies on test harnesses, development scripts, benchmarks or extraction tools, even through a local re-export.

**Blocked by:** None (can start immediately)

**Status:** done — scripts/production-import-boundaries.ts scans all 107 src/ modules in verify, rejecting test/scripts/tools/bench edges (direct, re-export, type-only, require, literal dynamic, self-reference, # imports) while spec/, package.json and inverse tooling imports pass; failing barrel fixture reproduced first, then 6/6 boundary tests, build, scoped verify (VERIFY_EXIT=0) and lint (0 problems) green.

## Starting context

Find the production source root, build entry, embedded spec assets, package metadata import and any reverse-import graph used by verification.

## First failing check

Create synthetic production and tooling modules. Reproduce an accidental import of a test fixture from a production barrel and expect both endpoints in the error.

## How to implement

1. Scan all production modules. Resolve relative imports against the importer, normalize path segments and classify resolved destinations by directory boundaries. Include static, type-only, re-export, require and literal dynamic forms.

2. Reject internal edges to test, scripts, tools and bench. Preserve the embedded spec and version metadata imports. Test production-to-production and tooling-to-production edges, similar directory prefixes, URLs in strings and Windows paths.

3. Run the rule in ordinary offline unit discovery. Verify an added prohibited fixture fails and removal restores a clean result. Reuse an existing checker if present, without assuming a sibling ticket has landed.

## Scope limits

Do not bundle development tools, scan generated specification contents or restrict the tools that intentionally import production code.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `production import boundary` in the new unit test names. Run `bun test test/unit -t 'production import boundary'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun run build` and inspect the boundary test summary. It must include at least one production module and reject every forbidden fixture.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Each prohibited destination is caught via direct and re-exported imports.
- [x] Valid assets and inverse tooling imports pass, and diagnostics identify the source and target.
- [x] Production build and current source scan succeed without a blanket exception.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
