# 08: Reject assertion-free Golden exceptions

**What to build:** A case opting out of Golden comparison must execute at least one meaningful expectation. Empty collections and vacuous substring checks cannot silently produce a pass.

**Blocked by:** 07 — Validate Parity case JSON at runtime

**Status:** done — loader rejects assertion-free Golden exceptions (effectiveExpectationCount mirrors the extracted assertion loop); failing example first: `{golden:false}`-only case loaded, then failed naming its ID; rerun `bun test test/unit -t 'golden exception'` 7 pass; audited 22 committed exceptions, 0 assertion-free; verify helper VERIFY_EXIT=0 (after parity 5s-timeout retries, also present on clean HEAD) and canary lint 0 problems (mise unavailable here: age-encrypted NPM_TOKEN, no key).

## Starting context

Use the validated CaseExpectations from 07 and follow the assertion loop through the golden-false early return. Inventory current exceptions without modifying them.

## First failing check

Load a structurally valid case with only golden set to false. Expect a diagnostic naming its ID and explaining that at least one effective assertion is required.

## How to implement

1. Derive the rule from what the runner actually checks. Count defined exitCode, requests and exact stdout even for zero or an empty string. Require entries for checked maps and nonempty operands for substring and regex checks. Reject invalid patterns with useful field locations.

2. Test empty objects, empty arrays, empty substring, empty regex and unrelated options such as requestOnly. Include file absence via null, zero requests, exit zero and exact empty stdout as positive examples.

3. Run a valid exception against a synthetic wrong observation and prove the assertion fails. Audit every existing exception via the normal loader, keeping ordinary comparison enabled when the flag is omitted.

## Scope limits

Do not require new Goldens, restore signature checking for intentionally excluded cases or attempt to prove arbitrary regex semantics.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `golden exception` in the new unit test names. Run `bun test test/unit -t 'golden exception'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run the filtered tests and `bun run verify --full`. Report the number of exceptions audited and how many had no effective check. The latter must be zero.
3. After the single full verification run, execute `mise exec -- bun lint`. Require a successful exit and zero lint warnings. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Zero effective checks cause load failure only when comparison is disabled.
- [x] Each supported positive form reaches its assertion and rejects a mismatched observation.
- [x] Current valid exceptions pass unchanged and diagnostics explain how to repair invalid ones.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
