# 03: Enforce recording sanitization invariants

**What to build:** A Recording containing recognizable private identifiers fails validation before persistence or when reviewed by the offline suite. Diagnostics identify the field without echoing its value.

**Blocked by:** None (can start immediately)

**Status:** done — persistRecording scrubs, validates (known secrets at write time, recognizable fake forms offline) and only then writes; both Recording writers use it and every committed Recording is scanned offline.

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

- [x] Each injected leak is caught and never printed, and sanitized counterparts pass.
- [x] Every committed Recording passes the offline scan and curated replay remains green.
- [x] Validation is on the actual persistence path and does not depend on workstation credentials.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.

## Completion notes

- Failing example first: `bun test test/unit -t 'recording sanitization'` failed with `Export named 'persistRecording' not found` (0 pass, 1 error); after the change the same command passes (11 tests: synthetic leak cases in `test/unit/scrub.test.ts` plus the committed-Recording scan in `test/unit/recordings.test.ts`), and `bun test test/unit/scrub.test.ts test/unit/recordings.test.ts` passes with curated replay green. All offline, synthetic identities only, live opt-in disabled; no OCI contact.
- Leaks rejected before any write (fake sink asserts zero writes, error names only Recording id + field): percent-encoded OCID, unicode-escaped OCID in nested response text, upper-case fingerprint, namespace embedded in other text, percent-encoded namespace in the URL path, a signature scrub cannot rewrite, identifiers in a base64 body; offline scan also rejects unknown namespace/fingerprint/signature/region-OCID values in identity fields, argv and URL. Sanitized counterparts persist once, preserving unrelated text, structure and deterministic fake IDs for repeated references.
- Which checks need the original secrets is documented in `test/harness/record.ts`: raw namespace/fingerprint/tenancy/user OCIDs anywhere (including embedded) are checked only while recording; offline, recognizable fake forms in identity-bearing fields are enforced, and an arbitrary unknown namespace in prose cannot be inferred reliably.
- Gates: `~/workspace/boci-verify.sh` ended `VERIFY_EXIT=0` (4/4; verify selected sample scope — 8 unit files, 2,335 tests across 9 files — after its parity-timeout retry; two unrelated artifacts parity cases timed out at 5s on earlier attempts and passed on retry). Lint via the pinned bun canary: 0 problems.
- Unavailable on this platform: `mise exec -- bun lint` (age-encrypted NPM_TOKEN, no key) — ran the same bun canary line mise pins directly, 0 problems. Live recording was not run (never live); the live writer is type-checked and shares `persistRecording` with the tested path. `.live-parity/` output is gitignored real-account output by design, not a committed Recording, and is out of scope.
