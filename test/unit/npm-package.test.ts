import { expect, test } from "bun:test";
import { copyFile, mkdtemp, rm, stat, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json";
import { stageNpm } from "../../scripts/package-npm.ts";

const targets = [
  ["linux-x64", "linux", "x64", "glibc"],
  ["linux-arm64", "linux", "arm64", "glibc"],
  ["linux-x64-musl", "linux", "x64", "musl"],
  ["linux-arm64-musl", "linux", "arm64", "musl"],
  ["darwin-x64", "darwin", "x64"],
  ["darwin-arm64", "darwin", "arm64"],
  ["windows-x64.exe", "win32", "x64"],
] as const;

test("npm packages ship each release binary and a Node launcher with exact optional versions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-npm-"));
  try {
    for (const [suffix] of targets)
      await Bun.write(join(dir, "boci-" + suffix), suffix);
    await expect(stageNpm(dir, "v9.99.999")).rejects.toThrow("version");
    await stageNpm(dir, "v" + pkg.version);
    const output = join(dir, "npm");
    const main = await Bun.file(join(output, "boci-cli/package.json")).json();
    expect(main.name).toBe(pkg.name);
    expect(main.version).toBe(pkg.version);
    expect(main.dependencies).toBeUndefined();
    expect(main.scripts).toEqual({ preinstall: "node boci.cjs" });
    expect(main.private).toBeUndefined();
    const launcher = Bun.file(join(output, "boci-cli", main.bin.boci));
    expect(await launcher.text()).toStartWith("#!/usr/bin/env node");
    expect(Object.keys(main.optionalDependencies)).toHaveLength(targets.length);
    for (const [suffix, os, cpu, libc] of targets) {
      const folder = join(output, "boci-" + suffix.replace(".exe", ""));
      const manifest = await Bun.file(join(folder, "package.json")).json();
      expect(manifest.os).toEqual([os]);
      expect(manifest.cpu).toEqual([cpu]);
      expect(manifest.libc).toEqual(libc ? [libc] : undefined);
      expect(manifest.version).toBe(pkg.version);
      expect(main.optionalDependencies[manifest.name]).toBe(pkg.version);
      expect(manifest.main).toBe(os === "win32" ? "boci.exe" : "boci");
      const path = join(folder, manifest.main);
      expect(await Bun.file(path).text()).toBe(suffix);
      if (process.platform !== "win32")
        expect((await stat(path)).mode & 0o111).toBe(0o111);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const node = Bun.which("node");
test.skipIf(!node)(
  "npm installs a direct executable and falls back to Node when hooks are skipped",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "boci-launcher-"));
    try {
      for (const [suffix] of targets)
        await Bun.write(join(dir, "boci-" + suffix), suffix);
      await stageNpm(dir, "v" + pkg.version);
      const app = join(dir, "npm", pkg.name);
      const launcher = join(app, "boci.exe");
      const [os, cpu] = JSON.parse(
        Bun.spawnSync([
          node!,
          "-p",
          "JSON.stringify([process.platform,process.arch])",
        ]).stdout.toString(),
      );
      const name = "@test/native";
      const manifest = await Bun.file(join(app, "package.json")).json();
      // The runtime must not depend on a package naming convention.
      manifest.optionalDependencies = {
        "@test/other": pkg.version,
        [name]: pkg.version,
      };
      await Bun.write(join(app, "package.json"), JSON.stringify(manifest));
      const run = () =>
        Bun.spawnSync(
          [
            node!,
            launcher,
            "-e",
            "process.stdin.pipe(process.stdout); console.error(process.argv[1]); process.exitCode=37",
            "one argument & more",
          ],
          {
            cwd: dir,
            env: { ...process.env, PATH: "" },
            stdin: Buffer.from("hello"),
          },
        );
      const missing = run();
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr.toString()).toContain("--include=optional");
      const native = join(app, "node_modules", name);
      await Bun.write(
        join(native, "package.json"),
        JSON.stringify({
          name,
          version: pkg.version,
          os: [os],
          cpu: [cpu],
          main: "tool.exe",
        }),
      );
      // Bun is relocatable. Moving a Homebrew Node executable on macOS can break its dylib lookup.
      const executable = join(native, "tool.exe");
      try {
        await link(process.execPath, executable);
      } catch {
        await copyFile(process.execPath, executable);
      }
      if (os === "linux") {
        // Some clients install both variants. Put the wrong one first.
        const libc = Bun.spawnSync([
          node!,
          "-p",
          "process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'",
        ])
          .stdout.toString()
          .trim();
        const other = join(app, "node_modules/@test/other");
        const common = {
          version: pkg.version,
          os: [os],
          cpu: [cpu],
          main: "tool.exe",
        };
        await Bun.write(
          join(other, "package.json"),
          JSON.stringify({
            ...common,
            libc: [libc === "glibc" ? "musl" : "glibc"],
          }),
        );
        await Bun.write(join(other, "tool.exe"), "wrong libc");
        await Bun.write(
          join(native, "package.json"),
          JSON.stringify({ ...common, libc: [libc] }),
        );
      }
      const result = run();
      expect(result.exitCode, result.stderr.toString()).toBe(37);
      expect(result.stdout.toString()).toBe("hello");
      expect(result.stderr.toString().trim()).toBe("one argument & more");
      const install = (agent = "npm/11.0.0") =>
        Bun.spawnSync([node!, join(app, "boci.cjs")], {
          cwd: dir,
          env: { ...process.env, npm_config_user_agent: agent },
        });
      expect(install("pnpm/10").exitCode).toBe(0);
      expect(await Bun.file(launcher).text()).toStartWith(
        "#!/usr/bin/env node",
      );
      const fallback = await Bun.file(launcher).text();
      // Bun provides its own node shim for trusted lifecycle scripts.
      const trusted = Bun.spawnSync([process.execPath, join(app, "boci.cjs")], {
        cwd: dir,
        env: {
          ...process.env,
          PATH: "",
          npm_config_user_agent: "bun/1.4.5 npm/?",
        },
      });
      expect(trusted.exitCode).toBe(0);
      if (os === "win32")
        expect(await Bun.file(launcher).text()).toBe(fallback);
      else
        expect((await stat(launcher)).size).toBe((await stat(executable)).size);
      await rm(launcher);
      await Bun.write(launcher, fallback);
      expect(install().exitCode).toBe(0);
      // npm rebuild may invoke the hook again on an existing native install.
      expect(install().exitCode).toBe(0);
      expect((await stat(launcher)).size).toBe((await stat(executable)).size);
      const direct = Bun.spawnSync([launcher, "-e", "console.log('native')"], {
        cwd: dir,
        env: { ...process.env, PATH: "" },
      });
      expect(direct.exitCode).toBe(0);
      expect(direct.stdout.toString().trim()).toBe("native");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
