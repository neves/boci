# 21: Property-test pagination state transitions

**What to build:** Generated page sequences verify that listing commands request the right tokens and return exactly the items the Reference CLI would produce.

**Blocked by:** None (can start immediately)

**Status:** done — trace oracle + seeded offline matrix in test/unit/pagination.test.ts (24 seeds × modes/limits/shapes, explicit empty/duplicate/boundary chains, error pages, sentinel cap, replay) plus callOperation empty-intermediate and --all/--limit cases in test/unit/operation.test.ts; before: `-t pagination properties` matched 0 tests, after: 7 pass; Reference CLI not installed and mise lint unavailable on this platform (age-encrypted NPM_TOKEN), ran pinned bun canary lint directly (0 problems), all checks offline/synthetic.

## Starting context

Read paginateSdkList, the all and limit modes, collection attribute mapping and the existing callOperation pagination cases. Identify the exact query and aggregation rules for each supported mode.

## First failing check

Build a bounded page oracle with a known two-page sequence. Inject a missing page, duplicate request and wrong next token into synthetic traces and show each is rejected.

## How to implement

1. Generate finite chains covering a single page, empty middle page with a token, final page without a token, varying sizes, duplicate item values and boundary limits below, at and above the total. Use stable item identities and recorded expected ordering.

2. Drive the real paginator via fake replies or a local endpoint. Check the initial and subsequent query parameters, page size, returned collection and termination. Include one supported wrapped collection and an error page. Keep --all with positive --limit and the zero-limit edge consistent with existing evidence.

3. Cap the fake transport by expected chain length plus a sentinel failure. Include the mode, seed and query trace in diagnostics. Repeat using the same seed to verify deterministic execution.

## Scope limits

Keep this a finite offline test. Do not impose new repeated-token handling, sorting or deduplication semantics.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `pagination properties` in the new unit test names. Run `bun test test/unit -t 'pagination properties'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/operation.test.ts` and replay an empty intermediate page followed by a nonempty final page. Verify the entire expected token sequence.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Negative controls detect each missing, duplicate or misdirected page request.
- [x] Reported items and request order agree with the model for all selected limits and collection shapes.
- [x] Invalid combinations fail before requests where specified. An extra fetch fails immediately without hanging.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
