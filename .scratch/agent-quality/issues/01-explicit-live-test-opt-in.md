# 01: Require explicit opt-in for live tests

**What to build:** A developer setting BOCI_LIVE to 0 or false can run ordinary tests without enabling either live scenario. The only accepted string is 1.

**Blocked by:** None (can start immediately)

**Status:** done — exact `BOCI_LIVE=1` gate (`test/harness/live-opt-in.ts`) on both live registrations; 0/false/profile-alone skip both, missing profile errors before I/O.

## Starting context

Find both live registrations by BOCI_LIVE and the parity:live package script. Keep the profile requirement separate from the opt-in.

## First failing check

Table-test the current gate with absent, empty, 0, false, true, 01, padded 1 and exact 1. Show that 0 currently enables registration. Use a pure predicate and a fake callback, never the real runner.

## How to implement

1. Extract one predicate in test support with no registration side effects. Compare the raw string exactly. Use it to skip both live tests before any profile, config or network operation.

2. Check the package script still sets the exact token and targets only the live suite. Verify the profile alone cannot enable either scenario. Preserve the missing-profile error after explicit opt-in.

3. Prove wiring with an inert registration spy or a structural test covering both scenarios. Never set the parent test process to live mode.

## Scope limits

Leave resource eligibility and production CLI flags unchanged.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `live opt-in` in the new unit test names. Run `bun test test/unit -t 'live opt-in'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run the two registrations against the fake gate with a fake profile. Expect disabled counts of two for every negative input and zero for the one accepted token.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] Only the exact token enables the fake callback, with or without an inherited profile.
- [x] Both registrations use the same gate and a missing profile still stops execution before I/O.
- [x] The default test process never reads real OCI files or runs the Reference CLI.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
