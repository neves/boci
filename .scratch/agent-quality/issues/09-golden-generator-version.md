# 09: Prevent Golden generation with the wrong Reference CLI

**What to build:** Golden generation stops before any case execution or file write when the installed Reference CLI cannot prove it matches the project version.

**Blocked by:** None (can start immediately)

**Status:** done — generation logic moved to scripts/golden-lib.ts behind an exact REFERENCE_VERSION probe gate (missing/failed/empty/mismatch distinguished, --force cannot bypass); entry exits 1 with install guidance; offline stub/injected-probe tests in test/unit/golden-generator-version.test.ts.

## Starting context

Locate the Golden command entry point, its initial version probe, CLIS.oci, REFERENCE_VERSION, filter and force handling. Follow the first write and worker startup.

## First failing check

Inject a fake version probe returning a different version. Spy on case execution, workers and writes. Assert nonzero failure and zero calls beyond the probe.

## How to implement

1. Validate the trimmed successful probe output against the shared constant before selecting or recording work. Distinguish missing executable, failed probe, empty output and version mismatch. Include expected and observed version plus correct installation guidance.

2. Check ordinary, filtered and forced paths with fakes. Force may refresh eligible files but must never bypass the version gate. Verify surrounding whitespace is accepted and prefixes or additional version text fail.

3. Run the success path against an isolated temporary destination with stub observations. Show an old-version artifact remains repairable and an up-to-date case is skipped without force.

## Scope limits

Do not run the real generator with --force, upgrade the reference, or make the normal test suite invoke oci.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `golden generator version` in the new unit test names. Run `bun test test/unit -t 'golden generator version'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run the probe matrix twice with a new temporary destination each time. Compare file hashes before and after every rejected invocation.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Every invalid probe stops without launching a case or altering the temporary destination.
- [x] An exact match permits normal filter, skip and refresh decisions.
- [x] Failure is visible to shell callers and the offline test uses only a stub executable or injected probe.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
