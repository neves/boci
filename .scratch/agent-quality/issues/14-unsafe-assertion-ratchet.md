# 14: Prevent new unsafe TypeScript assertions

**What to build:** A newly introduced assertion to any or never fails verification while existing reviewed occurrences can be removed incrementally.

**Blocked by:** None (can start immediately)

**Status:** done — syntax-aware unsafe-assertion budget wired into verify: scripts/unsafe-assertions.ts + reviewed baseline inventory (12 existing `as never` occurrences, keyed by path/rule/local syntax with multiplicity; stale entries fail, `--prune-baseline` only shrinks). Failing check first: `bun test test/unit -t 'unsafe assertion budget'` failed (module missing), then 9/9 pass incl. same-count relocation, duplicate-reuse, stale-entry and quoted-string cases; verify 7/7 (scoped, 36 tests) and canary `bun lint` 0 problems (`mise exec` unavailable here: age-encrypted NPM_TOKEN, no key — same pinned canary run directly).

## Starting context

Inventory TypeScript production, tooling and test sources. Compare real casts with the phrase “as any” in CLI text and the existing Parity comparison casts. Inspect available Bun lint or syntax tooling.

## First failing check

Test a clean in-memory baseline against an added cast and against a quoted example. Add a same-count replacement in another expression to catch a total-count-only implementation.

## How to implement

1. Prefer an available syntax-aware check. Cover multiline and chained casts, type assertions with angle brackets where legal and nested casts. Ignore declaration types, comments, strings, templates outside expressions and generated output.

2. Check in a deterministic inventory of existing violations only. Key records by normalized source, rule and stable local syntax with occurrence multiplicity. Avoid line-number identity. Fail on new occurrences and stale entries, so removing a violation requires removing its exemption.

3. Wire the check into ordinary verification without relying on a local Git base. Test insertion, removal, duplication and unrelated line movement. Document how to remove an entry and require review of baseline diffs. Never regenerate it during normal checks.

## Scope limits

Avoid mass cast rewrites or broad file exemptions. Do not assume other policy tickets have landed.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `unsafe assertion budget` in the new unit test names. Run `bun test test/unit -t 'unsafe assertion budget'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Compare the inventory with a second scan from the same files. Require identical output and prove a newly added duplicate cannot reuse an existing exemption.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] An extra or relocated unsafe cast fails even when total counts stay flat.
- [x] Deleting a legacy cast and its baseline entry passes. A stale entry fails.
- [x] Current code passes and display strings do not produce violations.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
