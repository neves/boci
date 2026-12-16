---
name: fuzzing
description: Investigate a boci differential-fuzzing finding — reproduce it by seed and command, then promote its mismatches into Parity cases with goldens.
---

# Fuzzing

The always-required rules in [AGENTS.md](../../../AGENTS.md) apply throughout
(Reference CLI defines correct; offline by default; never commit unscrubbed
Recordings or anything from `~/.oci`). This skill adds the fuzz workflow;
promoted cases then follow [parity-change](../parity-change/SKILL.md).

## When to use

- Reproducing a Rung 9 differential-fuzzing finding.
- Promoting a fuzz finding's mismatches into permanent Parity coverage.

## Steps

1. Reproduce: `bun run fuzz --seed <n> --command "<key>"` reproduces a
   Rung 9 finding for that Leaf command key.
2. Confirm the mismatch is real Reference CLI behavior, not a recording
   artifact: the fuzzer runs the Reference CLI (`oci-cli==3.98.0`), so its
   output defines correct — never "improve" on it.
3. Promote: re-run with `--promote` to turn its mismatches into Parity cases
   with goldens, then fix the cause and validate the promoted cases as in
   [parity-change](../parity-change/SKILL.md) (focused tests first, then
   `bun run verify` plus lint, reporting the verify mode accurately).
4. Check promoted goldens are scrubbed (no tenancy/user OCIDs, namespace or
   fingerprints) before committing.

## Done when

- The finding reproduces from its seed/command, or is shown not to.
- Promoted mismatches exist as Parity cases with goldens that failed before
  the fix and pass after, with verify and lint green.

## Never

- Fuzzing runs the Reference CLI, so it never runs inside `bun test`; don't
  wire it into the offline suite or let it touch a real profile beyond what
  the Reference CLI invocation itself needs.
- Never commit unscrubbed fuzz output or anything from `~/.oci`.
