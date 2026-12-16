# 02: Enforce tagged-resource deletion safeguards

**What to build:** Live bucket cleanup can issue a deletion only after a successful tag lookup for the same namespace and bucket. A failed check leaves the resource untouched.

**Blocked by:** None (can start immediately)

**Status:** done — cleanup moved to side-effect-free `test/harness/bucket-cleanup.ts` with injected recorder; 14 offline `bucket cleanup` unit tests cover every rejected lookup (zero deletes), the exact-true get→delete trace, and failed-delete rejection; live caller uses the same operation. Failing example first: suite failed with missing harness module; rerun passes 14/14. No live/OCI contact; verify via boci-verify.sh, lint via bun canary (mise unavailable here).

## Starting context

Trace taggedBucket, deleteTaggedBucket and the finally block in the live bucket scenario. Inspect the current tag constant and request construction.

## First failing check

Create an injected recorder returning a queue of synthetic CLI results. Start with a missing tag and verify the exact trace contains one lookup and zero deletes. Exercise the real cleanup decision through this seam.

## How to implement

1. Move the smallest reusable cleanup operation into side-effect-free test support. Pass the recorder explicitly. Keep the live caller connected to the same operation.

2. Require a successful lookup and the exact string true under freeform-tags for boci-parity. Cover missing data, unrelated tag, boolean true, false, invalid JSON, thrown lookup and nonzero exit. Errors may propagate, but must prevent deletion.

3. For a matching tag assert lookup precedes exactly one delete, preserving namespace, name, profile and existing flags. Simulate a failed delete and ensure the test reports failure. Verify the creation path retains its name prefix and tag.

## Scope limits

No live resource creation, changes to general CLI deletion semantics or additional privileges.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `bucket cleanup` in the new unit test names. Run `bun test test/unit -t 'bucket cleanup'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Inspect the recorded argv trace in the test. An authorized run has exactly two operations in order, get then delete. Every rejected run stops at get.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Every rejected lookup gives zero delete calls, even for a matching name prefix.
- [x] A valid lookup permits one delete of the checked target only. Failed deletion is observable.
- [x] The real cleanup path uses the tested operation and all tests use synthetic data.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
