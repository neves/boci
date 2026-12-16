# 12: Enforce generic utility import boundaries

**What to build:** A new dependency from a generic utility into boci logic fails an offline architecture test and identifies the edge to move.

**Blocked by:** 11 — Isolate generic permission helpers from boci-specific behavior

**Status:** done — added scripts/generic-utility-boundaries.ts (reusing the runtime-dependencies module-load scanner) as an always-on verify step plus verify-lib selection of its unit test on src/utils edits; failing example first: sibling barrel re-exporting ../lib/posixMode.ts (module missing, then edge diagnostic), rerun 6/6 generic utility boundary tests pass and real tree clean; Windows separators covered synthetically on Linux (no Windows host here), mise lint unavailable so the pinned bun canary lint was used (0 problems).

## Starting context

After 11, enumerate generic helper imports and re-exports. Inspect existing source scanning tools and reuse an adequate one if available.

## First failing check

Build a tiny graph with a utility importing a boci library through a sibling barrel. Expect the failing edge with normalized source and destination. Include a passing path through two generic helpers.

## How to implement

1. Define generic utilities as a closed internal layer. Permit sibling helpers, built-ins and permitted general-purpose packages. Reject dependencies on commands, engine modules, boci libraries, embedded service data, tests and tooling.

2. Resolve actual relative paths, parent segments, directory indexes and extension variants. Cover type-only dependencies, re-exports, literal dynamic imports and require. Test forward slashes and Windows separators on all hosts. Avoid matching examples in comments or strings.

3. Apply the check to all tracked generic source modules independently of CLI reachability. Return sorted diagnostics that identify the import and suggest relocating boci-specific behavior. Prove that verification discovers the test.

## Scope limits

Do not enforce a project-wide dependency direction outside this layer or require ticket 10 to be completed.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `generic utility boundary` in the new unit test names. Run `bun test test/unit -t 'generic utility boundary'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Exercise the real scan after the fixture tests. Confirm a synthetic dependency on the permission sidecar would fail and all actual generic sources pass.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Fixtures for each disallowed layer fail, including the previous permission dependency.
- [x] Allowed utilities, built-ins and package imports pass. Path normalization cannot evade the test.
- [x] The full generic tree passes without per-file exceptions.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
