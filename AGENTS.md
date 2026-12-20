# boci

A Bun drop-in for Oracle's `oci` CLI (9,406 of 9,406 (100%) leaf commands verified against `oci-cli==3.99.0`; Ladder complete). Read [GLOSSARY.md](GLOSSARY.md) for vocabulary and [docs/adr/](docs/adr/) for the decisions that must not be "fixed". [PLAN.md](PLAN.md) is the Ladder.

This guide holds only the always-required rules. Specialized procedures are
repository-local skills under `.agents/skills/` — load only the one the task
needs (agents without skill discovery: follow the relative link):

- Resume/loop, one Ladder iteration, split/stuck, push:
  [ladder-iteration](.agents/skills/ladder-iteration/SKILL.md)
- Parity cases/goldens, Custom (Tier C) commands, generated mismatches:
  [parity-change](.agents/skills/parity-change/SKILL.md)
- Differential fuzzing, promoting a finding:
  [fuzzing](.agents/skills/fuzzing/SKILL.md)

Guidance edits are regression-checked offline (routing, referenced commands,
conflicting permissions) per
[agent instruction evaluations](docs/agent-instruction-evaluations.md).

## Ground rules

- The Reference CLI is `oci-cli==3.99.0` on Python 3.12, installed with `uv tool install --python 3.12 oci-cli==3.99.0`. Its behavior defines correct. Never "improve" on it.
- Bun-native code (use the `bun` skill). No runtime dependencies except a JMESPath library. No OCI SDK.
- Put reusable code specific to boci in `src/lib/`. Put generic helpers that can be reused outside boci in `src/utils/`.
- **Verification** (authoritative summary; README/CONTRIBUTING cross-reference this). Report the scope `verify` prints (`[mode: reason]`); never call a `none`/`scoped`/`sample` run "full":
  - `bun test` (default, offline, ~10 s): unit tests + hand-written Parity cases from source, in-process; live tests skip without exact `BOCI_LIVE=1`, and generated cases (`test/parity/cases/generated-*.json`) are excluded unless `BOCI_PARITY_ALL=1`. Never let it touch the network or the real `~/.oci`.
  - `bun run verify` (local): change-aware. Always `bun fmt --check`, `bun check`, and the ratchet checks (runtime deps, import boundaries, unsafe assertions, suppressions, comment policy); build and tests only as the plan selects from uncommitted + untracked files (clean tree: the last commit). Docs-only ⇒ mode `none`, build skipped, possibly no test step. One command/registry/case edit ⇒ `scoped` (that service/key closure, a generated sample, previously failing keys, targeted unit tests). Core/lib/utils/harness or an unrecognized file ⇒ `sample` (hand-written cases + one generated case per kind per service; unrecognized also runs all unit tests). It escalates to full for spec/extractor, `package.json`/`bun.lock`/`tsconfig.json`/`bunfig.toml`/`scripts/build.ts`, a registry engine-rule change, no diff, or a missing `test/parity/results.json` when Parity would run.
  - Full selection: `bun run verify --full` (or `BOCI_VERIFY_FULL=1`). CI's plain `bun run verify` is full via the `CI`/`GITHUB_ACTIONS` env on Linux, macOS, and Windows (docs-only paths may not trigger CI at all). Full builds `dist/boci`, runs all unit tests, and selects every Parity case including generated — but selecting is not spawning: hand-written cases plus one generated case per kind per service spawn the binary, the rest run in-process (`sample` spawns fewer still).
  - Binary-only investigation: `bun run test:dist` builds, then runs Parity only (no unit tests) with `BOCI_PARITY_SPAWN=all`, so every runnable case spawns `dist/boci`. Use it only when spawn/binary behavior is the question.
  - Lint is separate, not part of `verify`: `mise exec -- bun lint --max-warnings=0` (Bun 1.5.0 pinned in `mise.toml`; plain `bun lint` exits 0 on warnings, so keep 0 and make them fail). CI's lint job runs on Linux only.
- Live calls only through `bun run parity:live`, which reads `.env.test` (`BOCI_TEST_PROFILE=<your profile>`). Live tests may:
  - run any read-only command;
  - create only Always-Free resources in the root compartment, named `boci-parity-*` and tagged `boci-parity=true`, and delete only resources carrying that tag.
  - Never touch IAM policies, users, groups, tenancy settings, or any untagged resource. Commands in those areas are request-only.
- Never commit unscrubbed Recordings (tenancy/user OCIDs, namespace, fingerprints) or anything from `~/.oci`.

## Token budget

Every byte read stays in context and is re-sent on every later turn. Keep
context small: run only the tests you touch while iterating, read line ranges
of large files, cap searches, and load only the one skill above that the task
needs. The per-workflow commands (ladder, triage, spec, scaffold, golden,
fuzz) live in those skills, not here.

## Resume requests

- Treat requests to "resume" or "loop" as "Resume the project ladder":
  continue from the first unticked item in PLAN.md, following
  [ladder-iteration](.agents/skills/ladder-iteration/SKILL.md). Honor an
  explicit pause or stop request.
- **One fresh context per item — one fresh subagent per item**, same model,
  sequential. Never run two item subagents at once (they share the
  working tree). The orchestrator does not implement items itself. With no subagent
  tool: one item, then a second at most, then stop. Full routing, the
  subagent brief, split/stuck behavior and push semantics are in the skill.

## Stop conditions

Stop and report when: the Ladder is done; something needs the user
(credentials, a non-Always-Free resource, a Reference CLI upgrade); or a
previously verified Parity test goes red and the cause isn't the current
change. After 3 honest attempts on one item, follow the stuck procedure in
[ladder-iteration](.agents/skills/ladder-iteration/SKILL.md) instead of
retrying.
