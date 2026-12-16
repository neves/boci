# 07: Validate Parity case JSON at runtime

**What to build:** A malformed Parity case is rejected at load time with a usable file, index or ID and field location before it can influence selection or execution.

**Blocked by:** None (can start immediately)

**Status:** done — Parity case JSON is structurally validated at load (file/index/ID/field diagnostics, closed schemas, legacy `expected` retained); corpus IDs unchanged (1517 default / 11603 generated).

## Starting context

Find loadCasesWithFiles and the definitions of ParityCase, Reply, MetadataServiceOptions, sandbox options and CaseExpectations. Inventory actual valid variants via the loader.

## First failing check

Feed synthetic JSON into the real loader through temporary inputs or an injected reader. Start with argv containing a non-string and verify a field-specific failure rather than a downstream exception.

## How to implement

1. Treat parsed JSON as unknown. Validate an array of objects, required id, key and argv, supported optional flags, nested maps, file modes, reply alternatives and expectation values. Reject unknown closed-schema fields while retaining arbitrary payloads and dynamic map keys.

2. Preserve existing duplicate-ID, filename safety, generated filtering and sorting behavior. Report syntax failures with source file, and structural errors with index, ID if valid and field path. Avoid logging whole payloads.

3. Test null, arrays in place of records, wrong primitive types, bad nested entries, misspelled fields, empty valid strings, false and zero. Exercise representative fixture variants and load the full corpus once via a focused explicit audit.

## Scope limits

Limit this ticket to structural validity. Semantic requirements for golden exceptions belong to 08.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `parity case schema` in the new unit test names. Run `bun test test/unit -t 'parity case schema'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Compare the sorted case IDs from default and generated-enabled loading before and after. Compare each mode to its own baseline. Use `bun run verify --full` as the final check.
3. After the single full verification run, execute `mise exec -- bun lint`. Require a successful exit and zero lint warnings. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Every invalid fixture fails before CLI execution with a precise diagnostic.
- [x] Handwritten and generated cases accepted before the change still load with the same IDs and ordering.
- [x] Default discovery continues to skip generated cases. No runtime dependency or duplicate schema package is added.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
