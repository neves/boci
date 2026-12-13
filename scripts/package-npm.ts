// Stage npm packages separately so a source install never fetches release binaries.
import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };

const root = join(import.meta.dir, "..");
const targets = [
  ["linux", "x64", "glibc"],
  ["linux", "arm64", "glibc"],
  ["linux", "x64", "musl"],
  ["linux", "arm64", "musl"],
  ["darwin", "x64"],
  ["darwin", "arm64"],
  ["win32", "x64"],
] as const;

async function writePackage(dir: string, manifest: Record<string, unknown>) {
  const { version, license, repository, homepage, bugs } = pkg;
  await Bun.write(
    join(dir, "package.json"),
    JSON.stringify(
      { version, license, repository, homepage, bugs, ...manifest },
      null,
      2,
    ) + "\n",
  );
  await Bun.write(join(dir, "LICENSE"), Bun.file(join(root, "LICENSE")));
}

export async function stageNpm(dist: string, tag: string) {
  if (tag !== "v" + pkg.version)
    throw new Error(
      `Release tag ${tag} does not match package version ${pkg.version}`,
    );
  const out = join(dist, "npm");
  await rm(out, { recursive: true, force: true });
  const optionalDependencies: Record<string, string> = {};
  for (const [os, cpu, libc] of targets) {
    const base = `boci-${os === "win32" ? "windows" : os}-${cpu}${libc === "musl" ? "-musl" : ""}`;
    const name = `@neves/${base}`;
    const dir = join(out, base);
    const ext = os === "win32" ? ".exe" : "";
    const file = "boci" + ext;
    const asset = Bun.file(join(dist, base + ext));
    if (!asset.size)
      throw new Error(`Missing or empty release asset: ${base + ext}`);
    await mkdir(dir, { recursive: true });
    await Bun.write(join(dir, file), asset);
    await chmod(join(dir, file), 0o755);
    await writePackage(dir, {
      name,
      description: `Native binary for boci-cli on ${base.slice(5)}`,
      os: [os],
      cpu: [cpu],
      libc: libc ? [libc] : undefined,
      main: file,
      files: [file],
    });
    optionalDependencies[name] = pkg.version;
  }
  const main = join(out, pkg.name);
  await mkdir(main, { recursive: true });
  // npm's Windows shims need an .exe target when the native binary replaces the script.
  const bin = "boci.exe";
  await Bun.write(join(main, "boci.cjs"), Bun.file(join(root, "npm/boci.cjs")));
  await Bun.write(
    join(main, bin),
    '#!/usr/bin/env node\nrequire("./boci.cjs").run();\n',
  );
  await chmod(join(main, bin), 0o755);
  await Bun.write(join(main, "README.md"), Bun.file(join(root, "README.md")));
  await writePackage(main, {
    name: pkg.name,
    description: pkg.description,
    keywords: pkg.keywords,
    engines: { node: ">=18" },
    bin: { boci: bin },
    scripts: { preinstall: "node boci.cjs" },
    files: [bin, "boci.cjs"],
    optionalDependencies,
  });
}
if (import.meta.main)
  await stageNpm(join(root, "dist"), Bun.argv[2] ?? "v" + pkg.version);
