# boci

**A fast, drop-in replacement for Oracle’s [OCI CLI](https://github.com/oracle/oci-cli).**

Use your existing OCI profiles, commands, and scripts. The standalone binary starts in **41 ms** for `--version`, about **10× faster** than the Python CLI in our [benchmarks](#benchmarks). It runs on Linux, macOS, and Windows without Python or a separate Bun installation.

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

The current source targets **OCI CLI 3.98.0**. Published packages may target an earlier version. boci reads `~/.oci/config`, `oci_cli_rc`, and `OCI_CLI_*` environment variables. The parity suite compares requests, standard output, errors, and exit codes against Oracle’s CLI.

| Coverage                                 |                    Result |
| ---------------------------------------- | ------------------------: |
| Commands verified                        |     9,397 of 9,397 (100%) |
| OCI services                             |                       175 |
| Generated commands                       |                     8,209 |
| Hand-written commands                    |                     1,188 |
| [Documented divergences](DIVERGENCES.md) | 17 accepted, 0 unresolved |

See [development](#development) for commands to inspect coverage by service.

## Benchmarks

These measurements use the standalone binary. The npm install runs the same binary directly when install scripts are enabled. The fallback launcher adds Node.js startup time.

|                           |                  boci |                  oci |              |
| ------------------------- | --------------------: | -------------------: | ------------ |
| Start-up (`--version`)    |             **41 ms** |               413 ms | 10.1× faster |
| Peak memory (`--version`) |             **57 MB** |                66 MB | 14% less     |
| Install size              | **108 MB** (one file) | 575 MB (Python venv) | 5.3× smaller |

The following timings are medians of 10 runs. Offline rows use a local fake endpoint to measure CLI overhead.

| Command                                |     oci | of which start-up | boci              |
| -------------------------------------- | ------: | ----------------: | ----------------- |
| `oci --version`                        |  413 ms |              100% | **41 ms** (10.1×) |
| `oci os --help`                        |  451 ms |               91% | **47 ms** (9.5×)  |
| `oci compute instance launch --help`   |  716 ms |               58% | **59 ms** (12.2×) |
| usage error (unknown flag)             |  455 ms |               91% | **48 ms** (9.6×)  |
| `oci os ns get`                        |  492 ms |               84% | **53 ms** (9.3×)  |
| `oci iam region list`                  |  474 ms |               87% | **56 ms** (8.4×)  |
| `oci os bucket list --all` (20 pages)  |  594 ms |               69% | **113 ms** (5.3×) |
| `oci compute instance list` (5k items) | 1482 ms |               28% | **307 ms** (4.8×) |
| … `--query` (5k items)                 | 1283 ms |               32% | **177 ms** (7.2×) |
| … `--output table` (5k items)          | 1320 ms |               31% | **189 ms** (7.0×) |

Start-up share = oci's import floor (412 ms) divided by the command's total. Measured on an Intel Core i3-7100 (4 threads), Linux, oci-cli 3.96.3 on Python 3.12, Bun 1.4.5. Peak memory is taken through a tiny C launcher so the parent process doesn't inflate it. Reproduce with `bun run bench`, or `bun run bench:live` to add real API calls. Results are written to [`bench/results/latest.md`](bench/results/latest.md).

## How it works

boci extracts command definitions from Oracle’s CLI at build time. At runtime, it signs requests and calls OCI APIs directly.

1. **Extract.** An extractor loads the pinned `oci` CLI and records every service, command, flag, default and HTTP operation as data. That's 9,397 commands across 175 services.
2. **Execute.** One generic engine handles config, request signing, pagination, `--query` and output for every generated command. Hand-written code covers the rest, like multipart uploads. That's 8,209 generated commands and 1,188 hand-written ones.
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
| `bun run build`         | Compile `dist/boci`                                         |

The reference CLI is `oci-cli==3.98.0`. Install it with `uv tool install --python 3.12 oci-cli==3.98.0`.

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

The Linux x64 glibc executable is about 59 MiB. Bun compiles its code ahead of time, trims unused parts of the runtime, and embeds the command data for all 9,397 commands in about 3.3 MiB. Every release target uses AOT and runtime trimming on a native runner. The workflow strips native symbols and runs each binary before publication.

### Which OCI CLI version does boci match?

boci 0.0.4 matches OCI CLI 3.98.0. For compatibility with scripts that check the OCI CLI version, `boci --version` prints `3.98.0`. See the [0.0.3 changelog](CHANGELOG.md#003---2026-12-19) for new commands and removed flags.
