# 16: Introduce a ratcheted code comment policy

**What to build:** New TypeScript implementation comments must point to checkable evidence for a compatibility constraint or upstream issue. Existing prose can be retired gradually.

**Blocked by:** None (can start immediately)

**Status:** done — ratcheted comment-evidence policy in scripts/comment-policy.ts (verify step + 641-entry legacy baseline (649 occurrences), prune-only shrink); failing fixtures first (narrative/invalid ADR/unknown Parity fail, URL string ignored), then 8/8 'comment evidence' tests pass offline, policy run twice identical, no HTTP needed; Reference CLI/live checks unavailable and not used (offline/synthetic only).

## Starting context

Sample parser references to Click and ADR 0003, operation-level compatibility notes and existing Parity identifiers. Identify documentation comments, shebangs and tool directives separately.

## First failing check

Create fixtures for a narrative workaround, an invalid ADR number, an unknown Parity ID and a string containing a URL. Ensure invalid comments fail and the string is ignored.

## How to implement

1. Define an objective policy for new implementation comments. Accept a resolvable ADR or Parity reference, a precise versioned upstream symbol tied to reference behavior, or an external issue URL with host and path. Check local IDs offline and URL syntax without fetching. Reject vague mentions and bare placeholder URLs.

2. Use comment tokens and group adjacent lines. Distinguish API documentation, license headers, required directives and generated files with explicit narrow rules. Treat ordinary block comments as implementation comments. Test URL-like strings, regex literals, multiline blocks and an explanatory note with a real reference.

3. Inventory pre-existing nonconforming comments by normalized file, content and multiplicity. Reject additions and stale entries. Report location and allowed evidence. Prove deleting old prose reduces the baseline without rewriting untouched sources.

## Scope limits

Keep this rule out of human-facing Markdown, CLI help and generated artifacts. Do not require an external URL when a local compatibility test or ADR is stronger evidence.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `comment evidence` in the new unit test names. Run `bun test test/unit -t 'comment evidence'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run the policy twice on the same checkout. Compare normalized findings and verify no HTTP request was needed to validate references.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] New unsupported prose and broken local references fail. Valid references pass offline.
- [x] No existing explanations are deleted mechanically and the baseline cannot expand during checks.
- [x] The scanner ignores strings and does not grant exemptions to compiler suppressions.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
