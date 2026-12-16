# 11: Isolate generic permission helpers from boci-specific behavior

**What to build:** Setup still creates private files and directories across platforms, while generic helpers no longer depend on boci Windows permission bookkeeping.

**Blocked by:** None (can start immediately)

**Status:** done — moved applyUserOnlyPermissions/ensureDirectory from src/utils to src/lib (setup aliases preserved), added permission-helper-boundary regression tests; Windows sidecar assertions retained in posix-mode tests for Windows CI (unavailable on this Linux platform, simulated-platform cases pass).

## Starting context

Trace applyUserOnlyPermissions, ensureDirectory, setPosixMode, getPosixMode and setup callers. Review the completed Windows permission sidecar decision and existing permission tests.

## First failing check

Add a narrow dependency regression for the permission helper chain. Capture file mode 0600, directory mode 0700, missing-target diagnostics and the behavior of an already-existing directory before moving code.

## How to implement

1. Keep the boci Windows sidecar implementation in the boci-specific library. Move the permission-aware wrapper and any directory wrapper that requires it into that layer, or pass the behavior from that layer to a genuinely generic helper.

2. Update every affected import in one change. Follow indirect callers of ensureDirectory and verify no reverse re-export remains in generic utilities. Preserve setup aliases, visible messages, native chmod and Windows file-identity invalidation.

3. Use temporary files and existing platform-aware mode readers. Exercise replacement at the same path and the relevant setup command tests. Check that no duplicate mode store or fallback was introduced.

## Scope limits

Do not move the sidecar back into generic utilities, rewrite unrelated filesystem helpers or access the real user configuration.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `permission helper boundary` in the new unit test names. Run `bun test test/unit -t 'permission helper boundary'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/posix-mode.test.ts test/unit/setup-repair-file-permissions.test.ts test/unit/setup-config.test.ts`. Trace both setup aliases to the relocated implementation.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] The permission chain has no generic-to-boci import, including indirect wrapper dependencies.
- [x] Creation, existing-directory and missing-target behavior match the baseline, including diagnostics.
- [x] POSIX mode tests pass locally. Windows-specific assertions are retained for Windows CI.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
