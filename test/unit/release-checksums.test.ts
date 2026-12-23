import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");

const RELEASE_BINARIES = [
  "boci-linux-x64",
  "boci-linux-arm64",
  "boci-linux-x64-musl",
  "boci-linux-arm64-musl",
  "boci-darwin-x64",
  "boci-darwin-arm64",
  "boci-windows-x64.exe",
];

function currentLinuxOrDarwinAsset(): string {
  const os = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  let asset = `boci-${os}-${arch}`;
  if (os === "linux" && existsSync("/etc/alpine-release")) {
    asset += "-musl";
  }
  return asset;
}

describe("release workflow SHA256SUMS", () => {
  test("generates SHA256SUMS for all release binaries and uploads it", () => {
    const workflow = readFileSync(
      join(ROOT, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(workflow).toContain("SHA256SUMS");
    expect(workflow).toContain("sha256sum");
    expect(workflow).toContain("dist/SHA256SUMS");
    for (const bin of RELEASE_BINARIES) {
      expect(workflow).toContain(`dist/${bin}`);
    }
  });
});

describe.skipIf(process.platform === "win32")(
  "site/install.sh checksum verification",
  () => {
    const servers: Array<ReturnType<typeof Bun.serve>> = [];
    const tempDirs: string[] = [];

    afterEach(() => {
      for (const s of servers.splice(0)) s.stop(true);
      for (const d of tempDirs.splice(0))
        rmSync(d, { recursive: true, force: true });
    });

    function startMockReleaseServer(
      routes: Record<string, { status?: number; body: string | Uint8Array }>,
    ) {
      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          const hit = routes[path];
          if (!hit) return new Response("Not Found", { status: 404 });
          return new Response(hit.body, { status: hit.status ?? 200 });
        },
      });
      servers.push(server);
      return `http://127.0.0.1:${server.port}`;
    }

    function makeTempDir() {
      const dir = mkdtempSync(join(tmpdir(), "boci-install-test-"));
      tempDirs.push(dir);
      return dir;
    }

    async function runInstallSh(
      installDir: string,
      baseUrl: string,
      envOverrides: Record<string, string | undefined> = {},
    ) {
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries({
        ...process.env,
        BOCI_INSTALL_DIR: installDir,
        BOCI_RELEASE_BASE_URL: baseUrl,
        ...envOverrides,
      })) {
        if (value !== undefined) env[key] = value;
      }
      const proc = Bun.spawn(["sh", join(ROOT, "site/install.sh")], {
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    }

    function startValidReleaseServer() {
      const asset = currentLinuxOrDarwinAsset();
      const payload = "#!/usr/bin/env sh\necho boci-test\n";
      const digest = createHash("sha256").update(payload).digest("hex");
      const sums = `${digest}  ${asset}\n${"0".repeat(64)}  other-binary\n`;
      return startMockReleaseServer({
        [`/${asset}`]: { body: payload },
        "/SHA256SUMS": { body: sums },
      });
    }

    test("installs binary when SHA256SUMS matches", async () => {
      const asset = currentLinuxOrDarwinAsset();
      const payload = "#!/usr/bin/env sh\necho boci-test\n";
      const digest = createHash("sha256").update(payload).digest("hex");
      const sums = `${digest}  ${asset}\n${"0".repeat(64)}  other-binary\n`;

      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: payload },
        "/SHA256SUMS": { body: sums },
      });
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl);

      expect(proc.exitCode).toBe(0);
      const installedPath = join(installDir, "boci");
      expect(existsSync(installedPath)).toBe(true);
      expect(readFileSync(installedPath, "utf8")).toBe(payload);
      expect(statSync(installedPath).mode & 0o111).not.toBe(0);
    });

    test("aborts without installing when SHA256SUMS mismatches", async () => {
      const asset = currentLinuxOrDarwinAsset();
      const payload = "#!/usr/bin/env sh\necho tampered\n";
      const wrongDigest = "a".repeat(64);
      const sums = `${wrongDigest}  ${asset}\n`;

      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: payload },
        "/SHA256SUMS": { body: sums },
      });
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl);

      expect(proc.exitCode).not.toBe(0);
      expect(proc.stderr.toLowerCase()).toContain("checksum");
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });

    test("aborts without installing when asset is missing from SHA256SUMS", async () => {
      const asset = currentLinuxOrDarwinAsset();
      const payload = "#!/usr/bin/env sh\necho boci-test\n";
      const sums = `${"b".repeat(64)}  unrelated-asset\n`;

      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: payload },
        "/SHA256SUMS": { body: sums },
      });
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl);

      expect(proc.exitCode).not.toBe(0);
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });

    test("aborts without installing when SHA256SUMS download fails", async () => {
      const asset = currentLinuxOrDarwinAsset();
      const payload = "#!/usr/bin/env sh\necho boci-test\n";

      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: payload },
      });
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl);

      expect(proc.exitCode).not.toBe(0);
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });

    test("prints zsh PATH hint and next steps when INSTALL_DIR is not in PATH", async () => {
      const baseUrl = startValidReleaseServer();
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl, {
        SHELL: "/bin/zsh",
      });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout).toContain("is not in your PATH");
      expect(proc.stdout).toContain("~/.zshrc");
      expect(proc.stdout).toContain(`export PATH="${installDir}:$PATH"`);
      expect(proc.stdout).toContain("boci --version");
      expect(proc.stdout).toContain("boci setup config");
    });

    test("prints bash PATH hint and next steps when INSTALL_DIR is not in PATH", async () => {
      const baseUrl = startValidReleaseServer();
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl, {
        SHELL: "/bin/bash",
      });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout).toContain("is not in your PATH");
      expect(proc.stdout).toContain("~/.bashrc");
      expect(proc.stdout).toContain(`export PATH="${installDir}:$PATH"`);
      expect(proc.stdout).toContain("boci --version");
      expect(proc.stdout).toContain("boci setup config");
    });

    test("prints fish PATH hint and next steps when INSTALL_DIR is not in PATH", async () => {
      const baseUrl = startValidReleaseServer();
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl, {
        SHELL: "/usr/bin/fish",
      });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout).toContain("is not in your PATH");
      expect(proc.stdout).toContain("~/.config/fish/config.fish");
      expect(proc.stdout).toContain(`set -gx PATH "${installDir}" $PATH`);
      expect(proc.stdout).toContain("boci --version");
      expect(proc.stdout).toContain("boci setup config");
    });

    test("handles unset SHELL with POSIX profile hint under set -eu", async () => {
      const baseUrl = startValidReleaseServer();
      const installDir = makeTempDir();

      const proc = await runInstallSh(installDir, baseUrl, {
        SHELL: undefined,
      });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout).toContain("is not in your PATH");
      expect(proc.stdout).toContain("~/.profile");
      expect(proc.stdout).toContain(`export PATH="${installDir}:$PATH"`);
      expect(proc.stdout).toContain("boci --version");
      expect(proc.stdout).toContain("boci setup config");
    });

    test("omits PATH warning when INSTALL_DIR is already on PATH (including trailing slash)", async () => {
      const baseUrl = startValidReleaseServer();
      const installDir = makeTempDir();

      const proc = await runInstallSh(`${installDir}/`, baseUrl, {
        PATH: `${installDir}:${process.env.PATH ?? ""}`,
        SHELL: "/bin/zsh",
      });

      expect(proc.exitCode).toBe(0);
      expect(proc.stdout).not.toContain("is not in your PATH");
      expect(proc.stdout).not.toContain("~/.zshrc");
      expect(proc.stdout).toContain("boci --version");
      expect(proc.stdout).toContain("boci setup config");
    });
  },
);

describe("site/install.ps1 checksum verification", () => {
  test("downloads SHA256SUMS, verifies SHA256 hash, and throws on mismatch before installing", () => {
    const ps1 = readFileSync(join(ROOT, "site/install.ps1"), "utf8");
    expect(ps1).toContain("SHA256SUMS");
    expect(ps1).toContain("Get-FileHash");
    expect(ps1).toContain("SHA256");
    expect(ps1).toContain("throw");
    // Verify it downloads to a temporary path and moves to $OutFile only after verification
    const verifyIdx = ps1.indexOf("Get-FileHash");
    const moveIdx = ps1.indexOf("Move-Item");
    expect(verifyIdx).toBeGreaterThan(-1);
    expect(moveIdx).toBeGreaterThan(verifyIdx);
  });

  test("checks User PATH case-insensitively, supports BOCI_NO_MODIFY_PATH, updates PATH, and prints next steps", () => {
    const ps1 = readFileSync(join(ROOT, "site/install.ps1"), "utf8");
    expect(ps1).toContain(
      '[Environment]::GetEnvironmentVariable("Path", "User")',
    );
    expect(ps1).toContain("OrdinalIgnoreCase");
    expect(ps1).toContain("BOCI_NO_MODIFY_PATH");
    expect(ps1).toContain(
      '[Environment]::SetEnvironmentVariable("Path", $NewUserPath, "User")',
    );
    expect(ps1).toContain("$env:Path");
    expect(ps1).toContain("IsNullOrWhiteSpace($UserPath)");
    expect(ps1).toContain("catch");
    expect(ps1).toContain("boci --version");
    expect(ps1).toContain("boci setup config");
  });
});
