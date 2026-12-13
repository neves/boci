# Contributing to boci

Thank you for helping make `boci` a faithful, fast drop-in replacement for the Oracle Cloud Infrastructure (`oci`) CLI.

## Ground Rules

- **Reference CLI:** `oci-cli==3.98.0` on Python 3.12 (`uv tool install --python 3.12 oci-cli==3.98.0`). Its behavior defines correct—never "improve" on it.
- **No extra runtime dependencies:** Only `jmespath` is used at runtime. No OCI SDK.
- **Vocabulary & ADRs:** Check [`GLOSSARY.md`](GLOSSARY.md) and [`docs/adr/`](docs/adr/) before changing core behavior.

## Running Verification Checks

Run the full verification suite before opening a PR:

```console
$ bun run verify
```

This runs formatting checks (`bun fmt --check`), TypeScript type checking (`bun check`), compiles `dist/boci`, and executes all unit and parity tests (including generated cases) against `dist/boci`.

For fast offline iteration while developing:

```console
$ bun test                                  # unit tests + hand-written parity cases
$ bun test test/unit/<file>.test.ts         # single unit test file
$ bun test test/parity -t '<id or key>'     # single parity case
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

To check the tarballs locally, run `bash scripts/build-release.sh` to build all seven targets into `dist/`, run `bun run package:npm`, and inspect `npm pack --dry-run ./dist/npm/boci-cli`. The published launcher should contain no TypeScript, specs, or bundled executables.
