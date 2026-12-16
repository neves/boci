# 20: Property-test retry state transitions

**What to build:** A reproducible offline suite catches extra attempts, retries after terminal responses and incorrect handling of retry limits.

**Blocked by:** None (can start immediately)

**Status:** done — independent trace oracle + bounded offline matrix in test/unit/operation.test.ts (399 HTTP sequences length≤3 at --max-retries 3, transport sequences via injected fetch, flag limits, replay); exact backoff schedule not reference-verified so waits are checked for count/placement/positivity/monotonicity only, and 501 remains uncovered; mise lint unavailable on this platform (age-encrypted NPM_TOKEN), ran the pinned bun canary lint directly (0 problems).

## Starting context

Review callOperation, maxAttempts, retryableResponse, transport error handling, the fake endpoint and the existing retry tests with intercepted sleeps. Use the verified attempt-count semantics.

## First failing check

Create a small independent trace oracle and prove it rejects a synthetic extra attempt after success and a one-attempt overflow. Keep these negative controls independent from production logic.

## How to implement

1. Enumerate bounded response sequences using success, 429, retryable 5xx, a permanent 4xx and retryable versus ordinary 409 codes. Include a retryable transport failure through an injected fake where supported. Derive expectations from existing reference evidence, never by calling the production classifier.

2. Compare expected and observed attempt count, final response or error, waits between attempts and stable request identity. Cover --no-retry, server success before exhaustion and max-retries 2 yielding at most two attempts for the documented case.

3. Use fake time or the existing sleep spy with guaranteed restoration. Bound the number and length of sequences. Emit the seed or sequence, flags and first differing transition on failure. Replay twice and compare the trace.

## Scope limits

No retry-policy redesign or live failure injection. If reference behavior is uncertain, document the uncovered case instead of guessing.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `retry properties` in the new unit test names. Run `bun test test/unit -t 'retry properties'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/operation.test.ts` and replay one exhausted and one recovered trace. Confirm the same number of attempts and simulated waits on both runs.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] The oracle catches both negative controls and the implementation matches the bounded matrix.
- [x] No attempt follows success or a terminal response. Disabled retries send once and do not sleep.
- [x] Tests use local fakes, deterministic ordering and no real backoff. Existing retry examples still pass.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
