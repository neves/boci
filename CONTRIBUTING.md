# Contributing to boci

Thank you for helping make `boci` a faithful, fast drop-in replacement for the Oracle Cloud Infrastructure (`oci`) CLI.

## Ground Rules

- **Reference CLI:** `oci-cli==3.99.0` on Python 3.12 (`uv tool install --python 3.12 oci-cli==3.99.0`). Its behavior defines correct—never "improve" on it.
- **No extra runtime dependencies:** Only `jmespath` is used at runtime. No OCI SDK.
- **Vocabulary & ADRs:** Check [`GLOSSARY.md`](GLOSSARY.md) and [`docs/adr/`](docs/adr/) before changing core behavior.

## Running Verification Checks

Run verification before opening a PR (see the authoritative summary in [`AGENTS.md`](AGENTS.md)):

```console
$ bun run verify                            # change-aware: scoped to your diff
$ mise exec -- bun lint --max-warnings=0    # lint is separate from verify
```

Local `bun run verify` always runs formatting (`bun fmt --check`), type checking (`bun check`), and the ratchet checks, but builds `dist/boci` and runs tests only as your diff requires: a docs-only change selects no parity cases and skips the build, one command edit is `scoped`, a core edit is `sample`. It prints its mode (`[mode: reason]`) — report that scope, not "full". For every unit test and every parity case (generated included) selected, run `bun run verify --full`; CI runs that full selection on Linux, macOS, and Windows. Selecting every case still spawns only a sample of them against the binary; `bun run test:dist` is the all-process path where every runnable parity case spawns `dist/boci` (no unit tests).

For fast offline iteration while developing:

```console
$ bun test                                  # unit tests + hand-written parity cases
$ bun test test/unit/<file>.test.ts         # single unit test file
$ bun test test/parity -t '<id or key>'     # single parity case
$ BOCI_PARITY_ALL=1 bun test test/parity -t '<id>'   # single generated case
```

## Adding Parity Test Cases

1. Add a case to `test/parity/cases/*.json` with `key` set to the Leaf command path (e.g. `"os ns get"`) or Engine feature.
2. Record the Reference CLI's behavior into `test/parity/golden/<id>.json`:
   ```console
   $ bun run golden --filter <id-prefix>
   ```
   (Use `--no-retry` in the case if the Reference CLI would otherwise retry with backoff.)
3. For a Custom command or Engine feature, add its `key` to `IMPLEMENTED` in `src/core/registry.ts` (generated commands are governed by `engineSupports` / `EXCLUDED`).
4. Implement the behavior and verify with `bun run verify`.

If a difference from `oci` is intentional or currently unresolvable, document it in [`DIVERGENCES.md`](DIVERGENCES.md).

## Sensitive Data & Recordings

**Never commit unscrubbed recordings or anything from `~/.oci`.**

- Committed fixtures and recordings in `test/recordings/` and `test/parity/golden/` must never contain real tenancy/user OCIDs, namespaces, key fingerprints, private keys, session tokens, or local home directory paths.
- Live tests (`bun run parity:live`) use `.env.test` (`BOCI_TEST_PROFILE=<profile>`) and must only create Always-Free resources named `boci-parity-*` tagged `boci-parity=true`.

## npm releases

The root package is private so development installs can run from source without downloading platform binaries. The tag workflow builds the standalone executables once, checks their SHA256SUMS, and runs `bun run package:npm` to stage eight public packages under `dist/npm/`. The launcher pins all seven native packages in `optionalDependencies`. npm selects the matching package using its `os`, `cpu`, and Linux `libc` fields. Each native package points `main` at its executable so `npm/boci.cjs` can resolve the binary without duplicating the release filename conventions. Publish all seven native packages before `boci-cli`.

During `preinstall` with npm or a trusted Linux or macOS Bun install (`bun install -g --trust boci-cli`), the package replaces its fallback entry point with a hard link to the matching binary, or a copy if linking fails. This happens before npm creates Windows shims so they select the executable directly. Bun on Windows records the interpreter before the hook runs, so it retains the launcher. Other package managers and installs with scripts disabled also retain the launcher. Bun can run it locally with `bun --bun run boci` without Node.js.

[Install CI](.github/workflows/npm-installs.yml) runs on packaging and build changes and before every npm publication. Linux, macOS, and Windows runners install from a temporary local registry with npm and Bun, each with and without install scripts. The checks compare the installed executable with the release checksum and run `boci --version`. The publish job uses the same tarballs after all three runners pass.

For a first release, make sure the workflow can publish `boci-cli` and create packages in the `@neves` scope. If a package does not yet have a [trusted publisher](https://docs.npmjs.com/trusted-publishers/), the publish step can use the repository's `NPM_TOKEN` secret. Once each package trusts `neves/boci` and `release.yml` for direct publishing, remove the temporary secret.

The release workflow builds and smoke-tests all seven binaries on native runners before packaging. Before tagging a version bump in `package.json` or updating `src/core/version.ts`, run `bun run sync:metrics` (and verify with `bun run sync:metrics --check`) so `site/index.html` and `README.md` stay aligned with the canonical release and OCI CLI versions. To build a single target locally, run `bash scripts/build-release.sh bun-linux-x64` with the target matching your host and its C library. Install LLVM so `llvm-strip` is available on your PATH. With all seven binaries in `dist/`, run `bun run package:npm` and inspect `npm pack --dry-run ./dist/npm/boci-cli`. The published launcher should contain no TypeScript, specs, or bundled executables.

## Benchmark baseline

Run [Benchmark baseline](.github/workflows/benchmark.yml) manually from `main`. Assign the `boci-benchmark` label to a single dedicated Linux x64 Actions runner with `uv`, a C compiler, and `llvm-strip` available. Use an isolated host without personal credentials or access to private infrastructure. Keep the machine, OS, CPU power settings, and toolchain consistent across measurements, and avoid other workloads during a run.

Each run measures the AOT executable against the pinned OCI CLI using local endpoints, then runs `bun run sync:metrics` to refresh `site/index.html` and `README.md`. GitHub Actions displays the Markdown report in the job summary and retains the Markdown, JSON, hardware and software metadata, and synced `site/index.html` and `README.md` as a downloadable artifact for 90 days, subject to repository settings. To preserve a reference indefinitely, commit the updated `bench/results/` files and run `bun run sync:metrics` (or verify with `bun run sync:metrics --check`) before opening a PR.

## OCI CLI update automation

[Update Oracle OCI CLI reference](.github/workflows/oci-update.yml) checks the Oracle release and PyPI daily. Run it manually from `main` to check now or process a pending CodeRabbit review. It opens one tracking issue per version and publishes two draft PRs as a GitHub stack.

1. `automation/oci-cli-<version>` targets `main` with reference data, fixtures, configuration and docs. This PR closes the tracking issue when merged into `main`.
2. `automation/oci-cli-<version>-code` targets the first branch with the TypeScript and Python changes, including test and extractor updates. Its complete tree matches the verified upgrade.

[Merge verified OCI upgrades](.github/workflows/oci-merge.yml) runs after review processing and CI, with an hourly fallback and manual dispatch from `main`. It checks the current code commit for explicit CodeRabbit approval, successful verification, lint, guidance, build and installation jobs, and no failing or pending checks or commit statuses. It then removes the native stack grouping so it can merge only the code PR into the data branch. The data branch alone can fail CI because the new fixtures depend on the code changes.

A later run merges the data PR into `main` only after fresh checks pass on that exact merge commit. Its files must match the approved code commit. Closing either PR without merging or retargeting it stops automation. The merge job runs trusted code from `main` and never checks out PR code.

Install [CodeRabbit](https://github.com/apps/coderabbitai) and configure these repository Actions settings.

| Setting               | Kind              | Value                                                                                                                                                                                                    |
| --------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OCI_UPDATE_TOKEN`    | Secret            | Fine-grained GitHub token for this repository with Contents, Issues and Pull requests read/write access. Its account must be able to create, mark ready and merge PRs, manage stacks and request review. |
| `OCI_CLIPROXY_URL`    | Variable          | HTTPS API base reachable from GitHub-hosted runners, including `/v1`.                                                                                                                                    |
| `OCI_CLIPROXY_TOKEN`  | Secret            | Dedicated, revocable CLIProxyAPI client token with access to the chosen model.                                                                                                                           |
| `OCI_CODEX_MODEL`     | Variable          | Exact model ID or alias routed to the Codex OAuth account on the proxy.                                                                                                                                  |
| `OCI_REPAIR_ATTEMPTS` | Optional variable | 1–3 attempts per repair job, default 3.                                                                                                                                                                  |
| `OCI_REPAIR_MINUTES`  | Optional variable | 1–20 minutes per Codex turn, default 15.                                                                                                                                                                 |

Configure [CLIProxyAPI](https://help.router-for.me/agent-client/codex) on a trusted host with Codex OAuth and streaming Responses support. Keep the ChatGPT login and refresh tokens on that host. The workflow needs no OpenAI API key. Use a dedicated proxy route with no fallback to paid API providers, restrict access and set usage limits. Source code and diagnostics go through this third-party service. Never put credentials in the URL.

Generation updates the reference pins, spec, endpoint fixtures, parity cases and offline goldens. The prepared artifact survives editing failures. The first full verification and lint run needs no proxy. On failure or a pending review, Codex gets grouped diagnostics and focused test commands in a disposable checkout. Only implementation TypeScript edits can return to the verification checkout. A failed check feeds the next attempt. Exhausting the budget blocks publication. Check the edit log and rerun failed jobs after resolving configuration errors.

Only the publish and merge jobs receive the GitHub write token. It requests CodeRabbit review on each new code commit. Rerunning publication reuses matching branches and drafts.

A submitted CodeRabbit review on the same repository's stacked code PR triggers a run immediately. The workflow checks the head and review again before pushing. Luna receives current findings, runs focused tests, and must pass full offline verification and lint. Each verified correction goes to the code branch and requests another review. An hourly check retries reviews blocked by the CodeRabbit quota after the reported reset time. The per-job attempt budget resets on the next review. There is no fixed limit on correction commits.

CodeRabbit automatic approvals are enabled in the repository configuration. Only an explicit CodeRabbit approval of the current head completes the review loop. A skipped review or a passing status check does not count. If no verified edit is possible, the workflow reports that result and waits for new feedback instead of repeatedly pushing empty commits. Releases remain manual.
