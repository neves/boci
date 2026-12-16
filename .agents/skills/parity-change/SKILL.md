---
name: parity-change
description: Add or fix boci Parity coverage — scaffold a hand-written Tier C Custom command, add Parity cases and goldens, or diagnose a generated-case mismatch via triage, spec lookup and the engineSupports rule.
---

# Parity change

The always-required rules in [AGENTS.md](../../../AGENTS.md) apply throughout
(Reference CLI defines correct; offline by default; live only through
`bun run parity:live`; never commit unscrubbed Recordings or anything from
`~/.oci`). This skill adds the Parity/Custom-command procedure.

## When to use

- Adding a hand-written Tier C (Custom) command.
- Adding or changing Parity cases or goldens for a Leaf command or Engine
  feature.
- Diagnosing a generated-case mismatch (`test/parity/cases/generated-*.json`)
  or a missing command blocked in triage.

## Steps

1. **Write the failing test first.**
   - Custom (Tier C) command: `bun run scaffold <key>` generates
     `src/commands/<service>/<path>.ts` (with extracted `OperationSpec`
     constants and `src/lib/custom-command.ts` helpers), registers it in
     `src/core/registry.ts`, and creates a starter Parity case. Preview with
     `bun run scaffold [--dry-run] <key>`.
   - Otherwise, add Parity cases to `test/parity/cases/*.json` (key = Leaf
     command path or Engine feature), run `bun run golden --filter <id-prefix>`
     to record what the Reference CLI does, and add Custom/Engine keys to
     `src/core/registry.ts` so the case runs (and fails).
   - Generated commands are implemented by rule (`engineSupports`); widen the
     rule or use `IMPLEMENTED`/`EXCLUDED` for exceptions.
   - For tooling: a unit test.
2. **Diagnose by cause.** Use `bun run triage [--service <name>] [key]` to see
   why missing commands are blocked and the greedy unlock order (implement by
   cause in `tools/extract/program.py` + `src/core/program.ts` when a single
   capability unlocks many commands).
3. **Look up, don't dump.** never `cat`/`grep` `spec/*.json` (up to 2 MB each). Use `bun run spec <service> <command…>` for one Leaf command, or
   `bun run spec <service> [group]` to list commands. Help text comes from
   `bun src/main.ts <command> --help`. For Reference CLI behavior, read the
   golden (`test/parity/golden/<id>.json`); don't run `oci` by hand when a
   case can capture the behavior. No web search for anything this repo
   already records (spec, goldens, recordings, DIVERGENCES.md).
4. **Implement until it passes**, running only what you touch:
   `bun test test/parity -t '<id or key>'` (prefix `BOCI_PARITY_ALL=1` for a
   `generated-*` case) or `bun test test/unit/<file>.test.ts`. Read line
   ranges of large files (`src/core/cli.ts` ~2,900 lines,
   `src/core/operation.ts` ~2,200 lines, `src/core/program.ts` ~4,400
   lines); cap searches with `rg -n -m 20 …` and long output with
   `| head -50`. Read GLOSSARY.md or an ADR only when the item touches that
   vocabulary or decision.
5. **Goldens:** `bun run golden --filter <id-prefix>`. Never pass `--force` without a reason. If a golden hangs, the Reference CLI is probably
   retrying with backoff (timeouts, 5xx, 429), so add `--no-retry` to the
   case unless retries are what it tests.
6. Before the commit, run `bun run verify` once (plus lint) and report its
   selected mode accurately; add `--full` only when the claim needs every
   case selected. Fix every error it reports before you re-run it.

## Done when

- The new/changed case failed before the change and passes after, on focused
  tests, with `bun run verify` and lint green and the verify mode reported
  accurately.
- Any golden recorded is scrubbed (no tenancy/user OCIDs, namespace or
  fingerprints) and nothing from `~/.oci` is staged.

## Never

- Never "improve" on the Reference CLI, run `oci` by hand when a case can
  capture the behavior, or pass `--force` to the golden recorder without a
  reason.
- Never let `bun test` touch the network or the real `~/.oci`; live recording
  only through `bun run parity:live` under the AGENTS.md restrictions.
