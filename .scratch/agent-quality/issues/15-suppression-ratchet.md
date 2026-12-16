# 15: Prevent unchecked compiler and lint suppressions

**What to build:** New compiler and linter bypass directives fail checks without blocking gradual removal of legacy directives or legitimate negative type tests.

**Blocked by:** None (can start immediately)

**Status:** done — suppression ratchet in scripts/suppressions.ts (verify step + reviewed baseline of the 5 legacy eslint-disable-next-line directives; justified expected errors only in test/type-fixtures/). Failing example first: `bun test test/unit -t 'suppression policy'` failed (module missing), rerun 8 pass incl. isolated stale-fixture TS2578; bun check clean; mise lint unavailable here (age-encrypted token), same pinned bun canary lint run directly, 0 problems.

## Starting context

Inventory actual TypeScript directives and suppression spellings recognized by the configured linter. Review existing negative type tests and available comment token tooling.

## First failing check

Seed a test with a real ts-ignore directive and identical text inside a string. Expect only the directive to fail. Add a file-wide bypass and a lint-disable-next-line variant.

## How to implement

1. Classify actual line and block comment tokens, including leading whitespace and multiline forms. Reject new ts-ignore, ts-nocheck and recognized lint disables, including file-wide directives. Permit ts-expect-error only in negative type fixtures with an explanatory reason and a checked diagnostic.

2. Record any legacy directives with stable file, directive and local context identity. Fail on new, duplicate or obsolete entries. Use no baseline file when no exceptions exist. Keep policy independent from other ratchets.

3. Verify the compiler rejects a stale expected error using an isolated negative fixture. Test quoted examples, regular comments, blank reasons, a valid negative test and a bypass introduced next to an exempt line. Run in ordinary offline verification.

## Scope limits

Do not disable compiler checks to test the rule or introduce a new runtime package.

## Self-validation

Run from the repository root with live opt-in and OCI fallback disabled. Never use a real profile or contact OCI.

1. Include `suppression policy` in the new unit test names. Run `bun test test/unit -t 'suppression policy'` before and after the change. Confirm the intended tests ran. A zero-match run is inconclusive.
2. Run `bun check` after removing any disposable negative fixtures. Verify a clean result and inspect the failure captured from the isolated stale directive test.
3. Run `bun run verify` and `mise exec -- bun lint`. Require a successful exit and zero lint warnings. If verification selects a subset, report that scope accurately. Check `git diff --check` and review `git status --short` for accidental artifacts.

## Acceptance criteria

- [x] New broad or inline suppressions are rejected with location and directive.
- [x] A justified negative test passes while a stale expected error fails. Text literals are unaffected.
- [x] Existing exceptions cannot silently expand and removal is reflected in the reviewed inventory.
- [x] Report the failing example, the successful rerun and any checks unavailable on this platform. Keep all tests offline and use synthetic identities only.
