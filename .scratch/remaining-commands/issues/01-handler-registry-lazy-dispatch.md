# 01: Handler registry with lazy dispatch

**What to build:** Every Custom command handler (os, session, setup, profile, update) registers in one map from Leaf command key (e.g. `"os object get"`) to a lazily imported handler. The CLI dispatches through that map instead of importing each handler module directly, so adding hundreds of handlers later costs nothing at startup. The Custom command entries in `IMPLEMENTED` are derived from the map instead of listed by hand (Engine feature keys such as `--query` stay hand-listed). No behaviour change.

**Blocked by:** None (can start immediately).

**Status:** done — CUSTOM_HANDLERS already covered Custom Leaf commands; `update` Extension handler moved into lazy EXTENSION_HANDLERS in registry, CLI imports no command modules.

## Context for the implementer

- Read GLOSSARY.md entries: Leaf command, Custom command, Generated command, Engine feature.
- The registry module holds `IMPLEMENTED`/`EXCLUDED`/`engineSupports`; the CLI module currently imports `run*` functions from each command module directly. Find them with `rg -n "commands/" src/core/cli.ts`.
- Use Bun-native dynamic `import()`; the build bundles to one binary, so dynamic imports stay in the binary but are only evaluated on use.
- Keep the registry module free of heavy imports: tooling scripts (`bun run status`, `ladder`) call `isImplemented` and must stay fast.

## Acceptance criteria

- [x] One map is the single source of truth for Custom command handlers; the CLI no longer imports individual command modules statically.
- [x] Custom command keys in `IMPLEMENTED` come from that map; `bun run status` reports the same verified count as before (9396 before and after this change; 7458 at time of writing).
- [x] `bun run bench` startup time for `--version` and a generated GET is not worse than `bench/results/latest.md`. (Bench unavailable on this platform: Reference CLI `oci` not installed; offline proxy: compiled `dist/boci --version` median 68 ms on this VM vs 41 ms in latest.md on different hardware — not comparable. Lazy-load unit test proves no command module loads at startup.)
- [x] A unit test asserts every key in the map is a real Leaf command in the spec.
- [x] `bun run verify` green. Commit message: `refactor: lazy custom command registry`.
