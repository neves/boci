# 06: Validate Golden Reference CLI versions

**What to build:** Parity rejects a Golden recorded with a missing or different Reference CLI version before running boci, including request-only cases and cases with custom assertions.

**Blocked by:** None (can start immediately)

**Status:** done — Parity validates each Golden's Reference CLI version (exact REFERENCE_VERSION) before launch via launchWithValidGolden, incl. requestOnly/golden-disabled; raw loadGolden unchanged for generator repair, Recordings untouched.

## Starting context

Trace loadGolden, caseHash, REFERENCE_VERSION and the existing missing/stale checks in the Parity runner. Distinguish Goldens from historical Recordings.

## First failing check

Construct a Golden with a valid input hash and a synthetic wrong version. Assert a failure containing case ID, expected version, observed version and the targeted regeneration command. Verify the launcher spy was never called.

## How to implement

1. Use the shared reference version constant. Validate exact equality after the presence check and before launch or early returns. Keep existing stale-hash and missing-file diagnostics identifiable.

2. Exercise exact version, missing version, malformed value, older and newer versions. Include requestOnly and golden disabled in the failing matrix. Keep the raw loader usable by the generator to repair outdated artifacts.

3. Run the complete offline Parity suite with generated cases enabled through full verification. Compare the number inspected with the loaded case count, without freezing that count in source.

## Scope limits

Do not apply this version check to Recordings or share a rejecting read path with the repair tool.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `golden reference version` in the new unit test names. Run `bun test test/unit -t 'golden reference version'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Use `bun run verify --full` as the final check. Confirm that generated cases were included and there are no version failures or rewritten Goldens.
3. After the single full verification run, execute `mise exec -- bun lint`. Require a successful exit and zero lint warnings. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Only matching versions reach execution. Missing or mismatched versions identify the affected case.
- [x] All current Goldens pass without regeneration. Existing hash mismatch and missing Golden tests still fail as expected.
- [x] No installed OCI binary is needed to validate committed artifacts.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
