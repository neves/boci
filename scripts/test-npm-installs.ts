// Serve only this build's tarballs. Let each package manager resolve the
// optional dependencies itself, without credentials or a public registry.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { REFERENCE_VERSION } from "../src/core/version.ts";
import pkg from "../package.json";

const artifacts = resolve("dist/tarballs");
const windows = process.platform === "win32";
const target = `boci-${windows ? "windows" : process.platform}-${process.arch}`;
const asset = windows ? target + ".exe" : target;
const checksums = await Bun.file(join(artifacts, "SHA256SUMS")).text();
const expected = checksums
  .split("\n")
  .find((line) => line.endsWith("  " + asset))
  ?.split(" ")[0];
assert(expected, `Missing checksum for ${asset}`);

const manifests = new Map<
  string,
  { manifest: Record<string, unknown>; file: string }
>();
const tarballs = new Map<string, Bun.BunFile>();
for await (const file of new Bun.Glob("*.tgz").scan(artifacts)) {
  const manifest = await Bun.file(join(artifacts, file + ".json")).json();
  assert.equal(manifest.version, pkg.version);
  manifests.set(manifest.name, { manifest, file });
  tarballs.set(file, Bun.file(join(artifacts, file)));
}
assert.equal(manifests.size, 8);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request): Response {
    const key = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const tarball = tarballs.get(key);
    if (tarball) return new Response(tarball);
    const entry = manifests.get(key);
    if (!entry) return new Response(null, { status: 404 });
    const { manifest, file } = entry;
    return Response.json({
      name: key,
      "dist-tags": { latest: pkg.version },
      versions: {
        [pkg.version]: {
          ...manifest,
          dist: { tarball: server.url.href + file },
        },
      },
    });
  },
});

const root = await mkdtemp(join(tmpdir(), "boci-installs-"));
// Windows runners may export Path instead of PATH. Avoid passing both spellings.
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"),
);
const cmd = (command: string, ...args: string[]) =>
  windows
    ? [process.env.ComSpec ?? "cmd.exe", "/d", "/c", command, ...args]
    : [command, ...args];

async function check(manager: "npm" | "bun", native: boolean) {
  const bun = manager === "bun";
  const cwd = join(root, manager + (native ? "-native" : "-fallback"));
  console.log(
    `Testing ${manager} ${native ? "native install" : "fallback"} (${target})`,
  );
  await Bun.write(
    join(cwd, "package.json"),
    '{"name":"install-check","private":true}',
  );
  const prefix = join(cwd, "prefix");
  const env = {
    ...inherited,
    HOME: cwd,
    USERPROFILE: cwd,
    BUN_INSTALL: prefix,
    BUN_INSTALL_CACHE_DIR: join(cwd, "bun-cache"),
    npm_config_cache: join(cwd, "npm-cache"),
    npm_config_prefix: prefix,
    PATH: bun ? dirname(process.execPath) : process.env.PATH,
  };
  if (bun)
    assert(
      !Bun.which("node", { PATH: env.PATH }),
      "Bun must install without Node.js",
    );
  const install = bun
    ? [
        process.execPath,
        "install",
        ...(native ? ["-g", "--trust"] : []),
        pkg.name,
      ]
    : cmd(
        windows ? "npm.cmd" : "npm",
        "install",
        "-g",
        "--no-audit",
        "--no-fund",
        ...(native ? ["--ignore-scripts=false"] : ["--ignore-scripts"]),
        pkg.name,
      );
  const proc = Bun.spawn([...install, "--registry", server.url.href], {
    cwd,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(await proc.exited, 0, "install failed");

  const base = bun
    ? native
      ? join(prefix, "install/global")
      : cwd
    : windows
      ? prefix
      : join(prefix, "lib");
  const modules = join(base, "node_modules");
  const launcher = join(modules, pkg.name, "boci.exe");
  const binary = windows ? "boci.exe" : "boci";
  const selected = createRequire(launcher).resolve("@neves/" + target);
  const digest = async (path: string) =>
    new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).arrayBuffer())
      .digest("hex");
  assert.equal(await digest(selected), expected, "wrong platform binary");
  if (native)
    assert.equal(await digest(launcher), expected, "launcher was not replaced");
  else
    assert((await Bun.file(launcher).text()).startsWith("#!/usr/bin/env node"));

  const bin = windows && !bun ? prefix : join(prefix, "bin");
  const path = native ? bin : bin + delimiter + env.PATH;
  if (native || bun)
    assert(!Bun.which("node", { PATH: path }), "unexpected Node.js on PATH");
  const command =
    bun && !native
      ? [process.execPath, "--bun", "run", "boci", "--version"]
      : windows && !bun
        ? cmd("boci.cmd", "--version")
        : [join(bin, binary), "--version"];
  const result = Bun.spawnSync(command, {
    cwd,
    env: {
      ...env,
      PATH: path,
    },
  });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stdout.toString().trim(), REFERENCE_VERSION);
}

try {
  for (const manager of ["npm", "bun"] as const) {
    await check(manager, true);
    await check(manager, false);
  }
} finally {
  server.stop(true);
  await rm(root, { recursive: true, force: true });
}
