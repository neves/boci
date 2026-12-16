# 23: Model and verify multipart upload lifecycle

**What to build:** An executable bounded model catches premature multipart commits, repeated completion and inconsistent resume or abort behavior without uploading to OCI.

**Blocked by:** None (can start immediately)

**Status:** done — bounded trace model + real-handler fake-endpoint traces in test/unit/os-multipart-lifecycle.test.ts: negative controls reject premature commit (create, ok1, ok3, commit), second logical completion, invalid/mismatched resume, re-upload of a valid prior part, unordered commit payload and abort on resume, each at its shortest prefix; all 6 completion orders of 3 parts accept with ordered commit payload; deterministic exploration of 37,449 traces per mode (put-file, put-stdin; 3 parts, 8-event alphabet, depth 5 after create, run twice with identical summaries); real traces cover out-of-order file put, failed part retaining upload (file and resume, no commit/abort), stdin part failure aborting, paginated resume uploading only the missing part, mismatched prior part size rejected before upload, and a commit HTTP 500 retry as one logical completion; before: `-t 'multipart lifecycle'` matched 0 tests, after: 10 pass, and put+resume-put+lifecycle suites 19 pass on two consecutive runs; bound cannot prove behavior beyond 3 parts/depth 5, in-flight start/cancellation interleavings, crash between server commit success and client acknowledgement, or server-side state — TLA+ no-go for now: the remaining exactly-once-under-crash property depends on OCI server semantics this repo cannot observe offline, and maintaining a spec/toolchain costs more than the bounded model until a concrete concurrency or crash-recovery change is proposed; Reference CLI not installed and mise lint unavailable on this platform (age-encrypted NPM_TOKEN), ran pinned bun canary lint directly, all checks offline/synthetic.

## Starting context

Trace the multipart branches of os object put and resume-put, the abort request, part listings and existing fake endpoint tests. Establish which failure paths abort, retain an upload or simply return an error.

## First failing check

Construct a trace missing one part followed by commit, a trace with two successful completions and an invalid resume trace. Make the model reject all three before connecting it to production traces.

## How to implement

1. Represent an upload by expected part numbers, acknowledged parts and terminal state. Model create, listed prior parts, success, failure, cancellation or abort where supported, resume and commit. Separate completion order from ordered commit payload. Use a bounded two- or three-part space.

2. Generate small interleavings deterministically. Feed selected traces through real handlers with synthetic binary input, paginated part listings and controlled fake responses. Verify no premature logical commit, no re-upload of valid prior parts, ordered completed parts, and failure handling consistent with the reference. Distinguish HTTP retries from a second logical completion.

3. Exercise a failed part, mismatched part size, out-of-order success and an existing abort path. Report the shortest failing trace. Record the explored bound and unmodeled concurrency. Give a brief TLA+ go/no-go assessment tied to a concrete remaining property and maintenance cost in the completion report.

## Scope limits

No new cancellation API, live upload, TLA+ toolchain or claim of exhaustive proof. Preserve existing single-part and stdin behavior.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `multipart lifecycle` in the new unit test names. Run `bun test test/unit -t 'multipart lifecycle'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/os-object-put.test.ts test/unit/os-object-resume-put.test.ts`. Compare ordered commit payloads and the number of explored traces on two consecutive runs.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] The model rejects all negative traces and accepts valid sequential and out-of-order completions.
- [x] Real put and resume-put fake traces agree with the model, including missing parts and supported abort behavior.
- [x] The suite terminates deterministically without external tools. The assessment states what bounded execution cannot prove.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
