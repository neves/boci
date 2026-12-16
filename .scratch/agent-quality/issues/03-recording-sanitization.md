# 03: Enforce recording sanitization invariants

**What to build:** A Recording containing recognizable private identifiers fails validation before persistence or when reviewed by the offline suite. Diagnostics identify the field without echoing its value.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Starting context

Locate scrub, scrubOcid, Secrets, FAKE_NAMESPACE, FAKE_FINGERPRINT, RECORDINGS_DIR and all Recording writers. Review ADR 0004 and existing scrub and replay tests.

## First failing check

Use an in-memory exchange with synthetic tenancy and user OCIDs, namespace, fingerprint and signature in URL, headers and nested response text. Introduce one leak at a time. Assert rejection and zero writes via a fake sink.

## How to implement

1. Inspect existing placeholder formats. Scrub the complete serialized exchange, then validate prior to writing. Check known raw secrets while available and enforce recognizable safe forms in identity-bearing fields offline. Include escaped JSON and encoded URL values where the harness emits them.

2. Exercise the same offline validator on every committed Recording. Include repeated references, region-specific OCIDs, namespace boundaries, fingerprints and signature headers. Preserve unrelated text, response structure and deterministic fake IDs.

3. Test that errors mention only the recording identifier and field, including when a nested value fails. Document which checks need the original synthetic secrets. An arbitrary unknown namespace in prose cannot be inferred reliably.

## Scope limits

Use synthetic fixtures only. Do not regenerate Recordings, change their historical reference versions or assume repeated hashing is idempotent.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `recording sanitization` in the new unit test names. Run `bun test test/unit -t 'recording sanitization'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/scrub.test.ts test/unit/recordings.test.ts`. Expect every scrub and offline replay test to pass.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [ ] Each injected leak is caught and never printed, and sanitized counterparts pass.
- [ ] Every committed Recording passes the offline scan and curated replay remains green.
- [ ] Validation is on the actual persistence path and does not depend on workstation credentials.
- [ ] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
