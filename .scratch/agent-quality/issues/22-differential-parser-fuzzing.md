# 22: Expand differential parser fuzzing

**What to build:** An engineer can reproduce a parser discrepancy from a seed and Leaf command and promote it to a focused Parity case using the existing tooling.

**Blocked by:** None (can start immediately)

**Status:** done — explicit `--parser-mutations` mode adds one bounded, seed-deterministic parser mutation per invocation (repeated-flag, missing-value, paired-boolean incl. sibling `--no-x`, short-alias, equals-syntax, end-of-options) with named expectations and protected endpoint/config args; promotion extracted to `promoteFuzzCases` and tested in temp storage with stub observations + in-process replay. Failing check first: `bun test test/unit -t 'parser fuzz mutations'` failed on missing exports, then 4/4 passed. Sample `bun run fuzz --seed 42 --command "os bucket list" --iterations 12 --jobs 1 --parser-mutations` run twice: both built the mutated invocations and failed identically at `oci --version` — Reference CLI not installed on this platform, so the differential comparison itself is unavailable here (no live/OCI contact). Verify (scoped, fuzz-lib unit tests) and lint green.

## Starting context

Read ADR 0003, invocationSeed, buildInvocation, fuzzable, argument parsing, describeDiff and the promotion path. Choose a supported generated read command using the project spec helper.

## First failing check

Add fixtures proving that the current generator misses at least one selected malformed argument family. Use a stubbed difference to verify the tool preserves argv, exit status and relevant diagnostic text.

## How to implement

1. Extend the deterministic generator with bounded mutations for repeated flags, missing values, paired booleans, short aliases, equals syntax and end-of-options. Select only forms supported by the command or intentionally malformed forms with a named expectation. Preserve existing seed reproduction through an explicit mutation mode or compatible schedule.

2. Check same seed, key and iteration produce identical argv independent of other commands and worker order. Keep fake configuration and endpoint arguments protected from mutations. Disable fallback and use only sandbox files. Never allow a generated argument to escape the local harness.

3. Test promotion in temporary storage with stub observations. Verify the case ID, input hash and Golden version, then replay the promoted fixture. Separately run a small differential sample twice outside bun test with the pinned Reference CLI and local fakes, recording the exact command and normalized results.

## Scope limits

Keep external OCI services out of the sample. Do not change parser semantics or promote unrelated findings as part of this tooling ticket.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `parser fuzz mutations` in the new unit test names. Run `bun test test/unit -t 'parser fuzz mutations'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/fuzz-lib.test.ts` and `bun run build`. For the separate sandboxed differential check, replace KEY with the selected fuzzable Leaf command and run `bun run fuzz --seed 42 --command "KEY" --iterations 12 --jobs 1` twice. Include the new mode flag if implemented. Verify the chosen sample actually reaches the new generator.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Each family has deterministic positive or malformed fixtures. Unit tests never launch oci.
- [x] A synthetic difference promotes and replays once without duplicate IDs or accidental committed artifacts.
- [x] Two explicit runs match for a fixed seed and key. Report any missing Reference CLI prerequisite separately.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
