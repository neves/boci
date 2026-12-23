# boci

**A fast, drop-in replacement for Oracle’s [OCI CLI](https://github.com/oracle/oci-cli).**

<!-- sync:metrics:readme-intro:start -->

Use your existing OCI profiles, commands, and scripts. The standalone binary starts in **37 ms** for `--version`, **45.6× faster** than the Python CLI in our [benchmarks](#benchmarks). It runs on Linux, macOS, and Windows without Python or a separate Bun installation.
<!-- sync:metrics:readme-intro:end -->

[Website](https://boci.pages.dev) · [Mirror](https://neves.github.io/boci/) · [Releases](https://github.com/neves/boci/releases) · [npm](https://www.npmjs.com/package/boci-cli) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

## Contents

- [Installation](#installation) · [npm](#npm) · [Bun](#bun) · [mise](#mise) · [Other options](#other-installation-options)
- [Quick start](#quick-start)
- [Compatibility](#compatibility)
- [Benchmarks](#benchmarks)
- [How it works](#how-it-works)
- [Development](#development)
- [FAQ](#faq)

## Installation

Choose one installation method. For a standalone binary, use [mise with GitHub Releases](#mise) or [download a release](https://github.com/neves/boci/releases/latest). To use the code on the main branch, [build from source](#build-from-source).

### npm

Starting with **boci-cli 0.0.3**, install with **Node.js 18+ and npm**. The [npm package](https://www.npmjs.com/package/boci-cli) selects the compiled binary for your platform. With install scripts enabled, `boci` runs that binary directly, without starting Node.js or requiring a separate Bun installation.

If the npm registry still lists `0.0.1`, use the [standalone binary](https://github.com/neves/boci/releases/latest) for the current release.

```sh
npm install -g boci-cli
boci --version
```

If you install with `--ignore-scripts` or your package manager blocks install scripts, a small Node.js launcher runs the same binary. Keep Node.js on your `PATH` in that case.

Supported targets include Linux x64 and arm64 (glibc or musl), macOS x64 and arm64, and Windows x64. Keep optional dependencies enabled. If your npm configuration omits them, run `npm install -g --include=optional boci-cli`.

### Bun

Starting with **boci-cli 0.0.3**, Bun can install the native command without Node.js. The `--trust` flag lets the install script link the executable directly on Linux and macOS. On Windows, keep Bun on your `PATH` so its command shim can run the launcher.

```sh
bun install -g --trust boci-cli
boci --version
```

Bun blocks the install script by default. To skip it and run the launcher with Bun, install locally and use `bun --bun run boci`.

```sh
bun add boci-cli
bun --bun run boci --version
```

### mise

For direct execution without Node.js, install the standalone binary from GitHub Releases with [mise](https://mise.jdx.dev).

```sh
mise use -g github:neves/boci
```

The mise npm backend may skip install scripts and use the [Node.js fallback](#npm). Keep Node.js 18+ on your `PATH` for this method.

```sh
mise use -g npm:boci-cli
```

If mise’s built-in installer rejects a newly published package because of its age, you can review the [npm release](https://www.npmjs.com/package/boci-cli?activeTab=versions) and explicitly select the npm CLI for this installation.

```sh
MISE_NPM_PACKAGE_MANAGER=npm mise use -g npm:boci-cli
```

### Other installation options

| Method                     | Command                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| Homebrew (macOS and Linux) | `brew install neves/tap/boci`                                                            |
| Scoop (Windows)            | `scoop bucket add neves https://github.com/neves/scoop-bucket` then `scoop install boci` |
| Nix (run directly)         | `nix run github:neves/boci`                                                              |

**Shell installer for Linux and macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/neves/boci/main/site/install.sh | sh
```

**PowerShell installer for Windows**

```powershell
irm https://raw.githubusercontent.com/neves/boci/main/site/install.ps1 | iex
```

## Quick start

Check the installed CLI without making an API call. The version is the matching **Oracle CLI version**, which can vary by release.

```sh
boci --version
boci --help
```

With a profile in `~/.oci/config`, replace `my-profile` with its name to look up your Object Storage namespace.

```sh
boci os ns get --profile my-profile
```

To use boci as `oci` in your current shell, set an alias. If you also have Oracle’s CLI installed, you can enable fallback for unsupported cases.

```sh
alias oci=boci
export BOCI_FALLBACK=oci
```

## Compatibility

<!-- sync:metrics:readme-compatibility:start -->

The current source targets **OCI CLI 3.99.0**. Published packages may target an earlier version. boci reads `~/.oci/config`, `oci_cli_rc`, and `OCI_CLI_*` environment variables. The parity suite compares requests, standard output, errors, and exit codes against Oracle’s CLI.

| Coverage                                 |                    Result |
| ---------------------------------------- | ------------------------: |
| Commands verified                        |     9,406 of 9,406 (100%) |
| OCI services                             |                       175 |
| Generated commands                       |                     8,213 |
| Hand-written commands                    |                     1,193 |
| [Documented divergences](DIVERGENCES.md) | 17 accepted, 0 unresolved |

<!-- sync:metrics:readme-compatibility:end -->

See [development](#development) for commands to inspect coverage by service.

## Benchmarks

<!-- sync:metrics:readme-benchmarks:start -->

These measurements use the stripped Linux x64 glibc binary built with Bun 1.5.0 AOT and runtime trimming. The npm install runs the same binary directly when install scripts are enabled. The fallback launcher adds Node.js startup time.

|                           |                  boci |                   oci |
| ------------------------- | --------------------: | --------------------: |
| Start-up (`--version`)    |             **37 ms** |              1,685 ms |
| Peak memory (`--version`) |            **29 MiB** |                67 MiB |
| Install size              | **59 MiB** (one file) | 340 MiB (Python venv) |

| Command                                |      oci |   boci | Speedup |
| -------------------------------------- | -------: | -----: | ------: |
| `oci --version`                        | 1,685 ms |  37 ms |   45.6× |
| `oci os --help`                        | 1,825 ms |  47 ms |   38.8× |
| `oci compute instance launch --help`   | 2,926 ms |  63 ms |   46.2× |
| Usage error (unknown flag)             | 1,846 ms |  48 ms |   38.7× |
| `oci os ns get`                        | 2,035 ms |  55 ms |   37.2× |
| `oci iam region list`                  | 1,939 ms |  66 ms |   29.3× |
| `oci os bucket list --all` (20 pages)  | 2,425 ms | 195 ms |   12.4× |
| `oci compute instance list` (5k items) | 5,855 ms | 650 ms |    9.0× |
| … `--query` (5k items)                 | 5,211 ms | 340 ms |   15.3× |
| … `--output table` (5k items)          | 5,440 ms | 342 ms |   15.9× |

Measured by the Benchmark baseline workflow on an Intel Celeron N3350 (2 threads) with Ubuntu 24.04 in a rootless container, using oci-cli 3.98.0 on Python 3.12 (2026-12-19; current source targets OCI CLI 3.99.0). Timings are medians after the first of 10 runs. API scenarios use a local fake endpoint. Peak memory is measured with a C launcher. Earlier benchmarks used a different machine and different CLI versions. [Full results](bench/results/latest.md) · [Benchmark environment](bench/results/environment.txt)
<!-- sync:metrics:readme-benchmarks:end -->

### Run the benchmark

On Linux, install Bun 1.5.0, `uv`, a C compiler, and LLVM with `llvm-strip` on your `PATH`. From the repository root, run these commands:

```sh
uv tool install --python 3.12 oci-cli==3.99.0
bun install --frozen-lockfile
PATH="$(uv tool dir)/oci-cli/bin:$PATH" bun run bench --runs 10
```

The benchmark builds the AOT executable, uses local fake API endpoints, and saves the Markdown and JSON reports in `bench/results/`. For a quick check, add `--only 'os --help'`. Filtered runs print their results without replacing the saved reports.

For comparable baseline results, bring the dedicated `boci-benchmark` runner online, then open **Actions → Benchmark baseline → Run workflow** and select `main`. The run summary shows the report, and the downloadable artifact contains the Markdown, JSON, and environment metadata. [Runner setup](CONTRIBUTING.md#benchmark-baseline)

## How it works

boci extracts command definitions from Oracle’s CLI at build time. At runtime, it signs requests and calls OCI APIs directly.

<!-- sync:metrics:readme-how-it-works:start -->

1. **Extract.** An extractor loads the pinned `oci` CLI and records every service, command, flag, default and HTTP operation as data. That's 9,406 commands across 175 services.
2. **Execute.** One generic engine handles config, request signing, pagination, `--query` and output for every generated command. Hand-written code covers the rest, like multipart uploads. That's 8,213 generated commands and 1,193 hand-written ones.

<!-- sync:metrics:readme-how-it-works:end -->

3. **Verify.** The offline suite compares requests, output, errors, and exit codes against recorded behavior from Oracle’s CLI.

Decisions are recorded in [`docs/adr/`](docs/adr/), and the vocabulary is in [`GLOSSARY.md`](GLOSSARY.md).

## Development

### Build from source

Install [Bun](https://bun.sh) 1.5.0 or newer, then build the executable at `dist/boci`. On Linux, install LLVM so `llvm-strip` is available on your PATH. Native builds use Bun’s ahead-of-time compiler and trim unused runtime features. Linux native builds also strip native symbols. Cross-target builds use Bun’s standard executable bundler.

```sh
git clone https://github.com/neves/boci
cd boci
bun install
bun run build
./dist/boci --version
```

### Tests and tooling

| Command                 | What it does                                                |
| ----------------------- | ----------------------------------------------------------- |
| `bun run extract`       | Regenerate `spec/` from the pinned oci-cli (needs `uv`)     |
| `bun run status`        | Parity progress per service and ladder rung                 |
| `bun test`              | Offline unit + hand-written parity (generated cases opt-in) |
| `bun run verify`        | Checks scoped to your diff; `--full` selects every case     |
| `bun run verify --full` | All unit tests + every parity case selected (sample spawns) |
| `bun run test:dist`     | Every runnable parity case spawned against `dist/boci`      |
| `mise exec -- bun lint` | Lint with Bun 1.5.0 (`mise.toml`); separate from `verify`   |
| `bun run fuzz`          | Differential fuzzing against the reference `oci` CLI        |
| `bun run parity:live`   | Record or confirm parity against the profile in `.env.test` |
| `bun run bench`         | oci vs boci benchmark (`bench:live` adds real API calls)    |
| `bun run sync:metrics`  | Sync `site/index.html` and `README.md` (`--check` in CI)    |
| `bun run build`         | Compile `dist/boci`                                         |

The reference CLI is `oci-cli==3.99.0`. Install it with `uv tool install --python 3.12 oci-cli==3.99.0`.

Inspect the [implementation plan](PLAN.md) and check verification status for all services or a single service.

```sh
bun run status
bun run status --service os
```

<details>
<summary>Implementation milestones</summary>

| Rung                                            |    Done |
| ----------------------------------------------- | ------: |
| Rung -1 — Foundations (measure before building) |   13/13 |
| Rung 0 — Offline behavior                       |   15/15 |
| Rung 1 — First signed request                   |   18/18 |
| Rung 2 — Generated GETs                         |     9/9 |
| Rung 3 — Lists and output                       |     5/5 |
| Rung 4 — Request bodies                         |   10/10 |
| Rung 5 — Waiters                                |     3/3 |
| Rung 6 — Other auth methods                     |     4/4 |
| Rung 7 — Custom commands (hardest last)         |   18/18 |
| Rung 8 — Remaining commands and Engine features | 211/211 |
| Rung 9 — Differential fuzzing                   |   34/34 |

</details>

## FAQ

### Is this an official Oracle project?

No. boci is an independent open-source project and isn't affiliated with or endorsed by Oracle. It talks to the same public OCI APIs the official CLI uses.

### Will my scripts break?

Check the [known differences](DIVERGENCES.md) before switching production scripts. With `BOCI_FALLBACK=oci` set, any unsupported edge case is handed to the real `oci`.

### Why Bun?

Bun compiles TypeScript into one self-contained executable that starts in milliseconds, with fast built-in crypto, HTTP and JSON. boci also skips the OCI SDK and signs requests itself, so there's very little to load.

### What accounts for the binary size?

<!-- sync:metrics:readme-faq-binary-size:start -->

The Linux x64 glibc executable is about 59 MiB. Bun 1.5.0 compiles its code ahead of time, trims unused parts of the runtime, and embeds the command data for all 9,406 commands in about 3.3 MiB. Every release target uses AOT and runtime trimming on a native runner. The workflow strips native symbols and runs each binary before publication.
<!-- sync:metrics:readme-faq-binary-size:end -->

### Which OCI CLI version does boci match?

<!-- sync:metrics:readme-faq-version:start -->

boci 0.0.4 targets OCI CLI 3.99.0. For compatibility with scripts that check the OCI CLI version, `boci --version` prints `3.99.0`. See [CHANGELOG.md](CHANGELOG.md) for release notes.
<!-- sync:metrics:readme-faq-version:end -->
