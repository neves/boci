# boci

A Bun drop-in for Oracle's `oci` CLI (all 9,397 leaf commands verified against `oci-cli==3.98.0`; Ladder complete). Read [GLOSSARY.md](GLOSSARY.md) for vocabulary and [docs/adr/](docs/adr/) for the decisions that must not be "fixed". [PLAN.md](PLAN.md) is the Ladder.

## Ground rules

- The Reference CLI is `oci-cli==3.98.0` on Python 3.12, installed with `uv tool install --python 3.12 oci-cli==3.98.0`. Its behavior defines correct. Never "improve" on it.
- Bun-native code (use the `bun` skill). No runtime dependencies except a JMESPath library. No OCI SDK.
- Put reusable code specific to boci in `src/lib/`. Put generic helpers that can be reused outside boci in `src/utils/`.
- **Verification** (authoritative summary; README/CONTRIBUTING cross-reference this). Report the scope `verify` prints (`[mode: reason]`); never call a `none`/`scoped`/`sample` run "full":
  - `bun test` (default, offline, ~10 s): unit tests + hand-written Parity cases from source, in-process; live tests skip without exact `BOCI_LIVE=1`, and generated cases (`test/parity/cases/generated-*.json`) are excluded unless `BOCI_PARITY_ALL=1`. Never let it touch the network or the real `~/.oci`.
  - `bun run verify` (local): change-aware. Always `bun fmt --check`, `bun check`, and the ratchet checks (runtime deps, import boundaries, unsafe assertions, suppressions, comment policy); build and tests only as the plan selects from uncommitted + untracked files (clean tree: the last commit). Docs-only ⇒ mode `none`, build skipped, possibly no test step. One command/registry/case edit ⇒ `scoped` (that service/key closure, a generated sample, previously failing keys, targeted unit tests). Core/lib/utils/harness or an unrecognized file ⇒ `sample` (hand-written cases + one generated case per kind per service; unrecognized also runs all unit tests). It escalates to full for spec/extractor, `package.json`/`bun.lock`/`tsconfig.json`/`bunfig.toml`/`scripts/build.ts`, a registry engine-rule change, no diff, or a missing `test/parity/results.json` when Parity would run.
  - Full selection: `bun run verify --full` (or `BOCI_VERIFY_FULL=1`). CI's plain `bun run verify` is full via the `CI`/`GITHUB_ACTIONS` env on Linux, macOS, and Windows (docs-only paths may not trigger CI at all). Full builds `dist/boci`, runs all unit tests, and selects every Parity case including generated — but selecting is not spawning: hand-written cases plus one generated case per kind per service spawn the binary, the rest run in-process (`sample` spawns fewer still).
  - Binary-only investigation: `bun run test:dist` builds, then runs Parity only (no unit tests) with `BOCI_PARITY_SPAWN=all`, so every runnable case spawns `dist/boci`. Use it only when spawn/binary behavior is the question.
  - Lint is separate, not part of `verify`: `mise exec -- bun lint --max-warnings=0` (Bun canary pinned in `mise.toml`; plain `bun lint` exits 0 on warnings, so keep 0 and make them fail). CI's lint job runs on Linux only.
- Live calls only through `bun run parity:live`, which reads `.env.test` (`BOCI_TEST_PROFILE=<your profile>`). Live tests may:
  - run any read-only command;
  - create only Always-Free resources in the root compartment, named `boci-parity-*` and tagged `boci-parity=true`, and delete only resources carrying that tag.
  - Never touch IAM policies, users, groups, tenancy settings, or any untagged resource. Commands in those areas are request-only.
- Never commit unscrubbed Recordings (tenancy/user OCIDs, namespace, fingerprints) or anything from `~/.oci`.

## Token budget

Every byte read stays in context and is re-sent on every later turn. Keep context small.

- **Ladder:** `bun run ladder` prints the current rung and the next item. Don't read PLAN.md in full. `bun run ladder tick` / `bun run ladder stuck` mark the item; `bun run ladder sync` ticks every verified command item.
- **Spec:** never `cat`/`grep` `spec/*.json` (up to 2 MB each). Use `bun run spec <service> <command…>` for one Leaf command, or `bun run spec <service> [group]` to list commands. Help text comes from `bun src/main.ts <command> --help`.
- **Triage & scaffolding:** use `bun run triage [--service <name>] [key]` to see why missing commands are blocked and the greedy unlock order (implement by cause in `tools/extract/program.py` + `src/core/program.ts` when a single capability unlocks many commands). For hand-written Tier C commands, run `bun run scaffold [--dry-run] <key>` to generate `src/commands/<service>/<path>.ts` (with extracted `OperationSpec` constants and `src/lib/custom-command.ts` helpers), register it in `src/core/registry.ts`, and create a starter Parity case.
- **Reference CLI behavior:** read the golden (`test/parity/golden/<id>.json`). Don't run `oci` by hand when a case can capture the behavior.
- **Tests while iterating:** run only what you touch: `bun test test/parity -t '<id or key>'` (prefix `BOCI_PARITY_ALL=1` for a `generated-*` case) or `bun test test/unit/<file>.test.ts`. Before the commit, run `bun run verify` once (plus lint) and report its selected mode accurately; add `--full` only when the claim needs every case selected. Fix every error it reports before you re-run it.
- **Fuzzing:** `bun run fuzz --seed <n> --command "<key>"` reproduces a Rung 9 finding; `--promote` turns its mismatches into Parity cases with goldens. It runs the Reference CLI, so it never runs inside `bun test`.
- **Goldens:** `bun run golden --filter <id-prefix>`. Never pass `--force` without a reason. If a golden hangs, the Reference CLI is probably retrying with backoff (timeouts, 5xx, 429), so add `--no-retry` to the case unless retries are what it tests.
- **Reading:** read line ranges of large files (`src/core/cli.ts` ~2,900 lines, `src/core/operation.ts` ~2,200 lines, `src/core/program.ts` ~4,400 lines). Cap searches with `rg -n -m 20 …` and long output with `| head -50`. Read GLOSSARY.md or an ADR only when the item touches that vocabulary or decision.
- **No web search** for anything this repo already records (spec, goldens, recordings, DIVERGENCES.md).

## Resume requests

- Treat requests to "resume" or "loop" as "Resume the project ladder": continue from the first unticked item in PLAN.md. Honor an explicit pause or stop request.
- **One fresh context per item.** As the orchestrator, don't implement items yourself. For each item, start a new subagent with your harness's native subagent tool (same model) and this brief:

  > One boci ladder iteration. Follow AGENTS.md ("Token budget", "One loop iteration") for exactly the next item from `bun run ladder`. Commit it and push once at the end. Reply in ≤5 lines: commit SHA and message, push result, item state (ticked / split / stuck), and anything that needs the user.

  Wait for it. Check `git log -1 --oneline` and `bun run status | head -14`, then start the next subagent. Don't read source, diffs or test output yourself. Never run two item subagents at once: they share the working tree and the Ladder is sequential.

- With no subagent tool: do one item, then a second at most. Then stop and tell the user to start a new thread with "resume".

## Subagents (within an item)

- An item subagent may delegate bounded, independent research or validation (e.g. "which spec fields does X need", "why does golden Y differ") to its own subagent with clear report-back criteria. The item subagent owns its acceptance decision and commit.

## One loop iteration

1. `bun run ladder`. Take the item it prints.
2. If the item is too big for one commit, split it into smaller unticked items in PLAN.md (edit only that line) and take the first one. Mechanical work across many commands (e.g. generated cases for many services) is one generator pass, not one item per service. Group what fails by cause, one commit per cause.
3. Write the failing test first. For a Custom (Tier C) command, `bun run scaffold <key>` creates the command stub (with extracted `OperationSpec`s using `src/lib/custom-command.ts`), registers it in `src/core/registry.ts`, and writes a starter Parity case in `test/parity/cases/<id>.json`. Otherwise, add Parity cases to `test/parity/cases/*.json` (key = Leaf command path or Engine feature), run `bun run golden --filter <id-prefix>` to record what the Reference CLI does, and add Custom/Engine keys to `src/core/registry.ts` so the case runs (and fails). Generated commands are implemented by rule (`engineSupports`); widen the rule or use `IMPLEMENTED`/`EXCLUDED` for exceptions. For tooling: a unit test.
4. Implement until it passes, using focused tests (see Token budget). Use `bun run parity:live` only to record or to confirm a feature against the real account, then rely on the Recording.
5. `bun run verify` (report its mode; `--full` only if every case must be selected) and lint: all green.
6. `bun run ladder tick`, update DIVERGENCES.md if needed, and commit to `main`: one feature per commit, message `rung N: <item>`. Don't push per commit.
7. Once the item's commits are done (ticked, split or stuck), push them all with one `git push origin main`. If the push fails, don't force: report it.

## When stuck

- After 3 honest attempts on one item: add an **unresolved** entry to DIVERGENCES.md (invocation, what differs, what was tried), run `bun run ladder stuck`, commit, push (step 7), and move on.
- Stop the loop and report when:
  - the Ladder is done;
  - something needs the user (credentials, a non-Always-Free resource, a Reference CLI upgrade);
  - a previously verified Parity test goes red and the cause isn't the current change.
