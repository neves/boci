# 04: Guarantee offline test isolation

**What to build:** Default unit and Parity runs keep credentials, home directories and network traffic inside the test sandbox, even with hostile inherited environment settings.

**Blocked by:** 01 — Require explicit opt-in for live tests

**Status:** done — sandbox env scrubbed (POSIX+Windows home/XDG/temp roots, dead ALL_PROXY/FTP_PROXY, inherited OCI/credential/CA/browser/code-injection vars stripped), runner rejects escaped case env before launch/fetch, and a bunfig preload guard checks fetch/socket destinations in the default test process; protected paths: spawned `runCli`, in-process `runInProcess`, and direct `run()` under default `bun test`, with live only on exact `BOCI_LIVE=1`.

## Starting context

Trace createSandbox, PROXY_ENV, runCli, runInProcess, spawnLauncher and the default test discovery path. Check the live gate delivered in 01 and ADR 0004.

## First failing check

Set up a temporary decoy home and synthetic OCI config with a unique sentinel. Supply fake inherited config, profile, proxy and metadata settings to an isolated child. Capture attempted destinations with fakes that throw before external I/O.

## How to implement

1. Audit both launch paths and test setup. Explicitly supply sandbox home and config, clear inherited credentials and external proxy overrides, and preserve case-specific synthetic settings. Cover Windows home variables as well as POSIX.

2. Guard offline transports at the point of connection, including subprocess tests through controlled endpoints or an isolated transport. Test an external target and redirect with interception before DNS or connection. Allow local fake endpoints, proxy and metadata fixtures. Account for commands that print remote URLs without fetching them.

3. Assert a default discovery run cannot enter live bodies without opt-in. Cover success and failure cleanup, restoration of process state and absence of sentinel reads or writes. Use mocks for the Reference CLI and avoid global environment mutations leaking across tests.

## Scope limits

Keep restrictions in test infrastructure. Preserve real boci network behavior and the explicit live workflow.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `offline isolation` in the new unit test names. Run `bun test test/unit -t 'offline isolation'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun test test/unit/sandbox.test.ts test/unit/runner.test.ts` and then `bun test` with live opt-in unset. Check the two live scenarios are skipped.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Spawned and in-process regressions both reject escaped destinations and ignore the decoy identity.
- [x] Local fake HTTP, HTTPS proxy and metadata cases still work. Temporary files and environment changes are cleaned up.
- [x] Default discovery stays offline with BOCI_LIVE absent, 0 or false. Report the precise paths protected by the tests.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
