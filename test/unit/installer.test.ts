import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const INSTALL_SH = join(ROOT, "site/install.sh");
const INSTALL_PS1 = join(ROOT, "site/install.ps1");
const TEST_INSTALLS_WORKFLOW = join(
  ROOT,
  ".github/workflows/test-installs.yml",
);

function currentPosixAsset(): string {
  const os = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  let asset = `boci-${os}-${arch}`;
  if (os === "linux" && existsSync("/etc/alpine-release")) {
    asset += "-musl";
  }
  return asset;
}

describe.skipIf(process.platform === "win32")(
  "site/install.sh PATH detection and recovery guidance",
  () => {
    const servers: Array<ReturnType<typeof Bun.serve>> = [];
    const tempDirs: string[] = [];

    afterEach(() => {
      for (const s of servers.splice(0)) s.stop(true);
      for (const d of tempDirs.splice(0)) {
        rmSync(d, { recursive: true, force: true });
      }
    });

    function makeTempDir(prefix = "boci-installer-test-") {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    }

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

    function startValidReleaseServer() {
      const asset = currentPosixAsset();
      const payload = "#!/usr/bin/env sh\necho 3.99.0\n";
      const digest = createHash("sha256").update(payload).digest("hex");
      const sums = `${digest}  ${asset}\n`;
      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: payload },
        "/SHA256SUMS": { body: sums },
      });
      return { asset, payload, baseUrl };
    }

    const shPath = Bun.which("sh") ?? "/bin/sh";

    async function runInstallSh(
      envOverrides: Record<string, string | undefined>,
    ) {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v;
      }
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) {
          delete env[k];
        } else {
          env[k] = v;
        }
      }
      const proc = Bun.spawn([shPath, INSTALL_SH], {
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

    function buildRestrictedBinDir(excludeCommands: string[]): string {
      const binDir = makeTempDir("boci-restricted-bin-");
      const required = [
        "uname",
        "tr",
        "mktemp",
        "rm",
        "curl",
        "awk",
        "mkdir",
        "mv",
        "chmod",
        "cat",
        "grep",
        "ldd",
        "sha256sum",
        "shasum",
      ];
      const exclude = new Set(excludeCommands);
      for (const cmd of required) {
        if (exclude.has(cmd)) continue;
        const resolved = Bun.which(cmd);
        if (resolved) {
          symlinkSync(resolved, join(binDir, cmd));
        }
      }
      return binDir;
    }

    test("prints shell-specific PATH instructions without modifying profile files", async () => {
      const { baseUrl } = startValidReleaseServer();
      const expectedBashProfile =
        process.platform === "darwin" ? "~/.bash_profile" : "~/.bashrc";

      const cases = [
        {
          shell: "/bin/zsh",
          sessionSnippet: 'export PATH="',
          profileSnippet: ">> ~/.zshrc",
        },
        {
          shell: "/bin/bash",
          sessionSnippet: 'export PATH="',
          profileSnippet: `>> ${expectedBashProfile}`,
        },
        {
          shell: "/usr/bin/fish",
          sessionSnippet: 'set -gx PATH "',
          profileSnippet: ">> ~/.config/fish/config.fish",
        },
        {
          shell: "/bin/sh",
          sessionSnippet: 'export PATH="',
          profileSnippet: ">> ~/.profile",
        },
        {
          shell: undefined,
          sessionSnippet: 'export PATH="',
          profileSnippet: ">> ~/.profile",
        },
      ];

      for (const testCase of cases) {
        const fakeHome = makeTempDir("boci-home-");
        const installDir = join(fakeHome, ".local", "bin");
        const result = await runInstallSh({
          HOME: fakeHome,
          BOCI_INSTALL_DIR: installDir,
          BOCI_RELEASE_BASE_URL: baseUrl,
          SHELL: testCase.shell,
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(`Installed boci to ${installDir}/boci`);
        expect(result.stdout).toContain(
          `Note: ${installDir} is not in your PATH.`,
        );
        expect(result.stdout).toContain(testCase.sessionSnippet);
        expect(result.stdout).toContain(testCase.profileSnippet);
        expect(existsSync(join(fakeHome, ".zshrc"))).toBe(false);
        expect(existsSync(join(fakeHome, ".bashrc"))).toBe(false);
        expect(existsSync(join(fakeHome, ".bash_profile"))).toBe(false);
        expect(existsSync(join(fakeHome, ".profile"))).toBe(false);
        expect(existsSync(join(fakeHome, ".config/fish/config.fish"))).toBe(
          false,
        );
      }
    });

    test("omits PATH warnings when INSTALL_DIR is already on PATH", async () => {
      const { baseUrl } = startValidReleaseServer();
      const installDir = makeTempDir("boci-on-path-");

      const result = await runInstallSh({
        BOCI_INSTALL_DIR: installDir,
        BOCI_RELEASE_BASE_URL: baseUrl,
        PATH: `${installDir}/:${process.env.PATH ?? ""}`,
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`Installed boci to ${installDir}/boci`);
      expect(result.stdout).toContain("boci --version");
      expect(result.stdout).not.toContain("not in your PATH");
      expect(result.stdout).not.toContain("export PATH=");
    });

    test("reports missing curl with recovery guidance and alternatives", async () => {
      const binDir = buildRestrictedBinDir(["curl"]);
      const installDir = makeTempDir();

      const result = await runInstallSh({
        PATH: binDir,
        BOCI_INSTALL_DIR: installDir,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("curl");
      expect(result.stderr).toContain("Recovery:");
      expect(result.stderr).toContain("npm install -g boci-cli");
      expect(result.stderr).toContain("brew install neves/tap/boci");
      expect(result.stderr).toContain("mise use -g github:neves/boci");
    });

    test("reports unsupported OS with supported platforms and alternatives", async () => {
      const shimDir = makeTempDir("boci-uname-os-");
      const unamePath = join(shimDir, "uname");
      writeFileSync(
        unamePath,
        '#!/usr/bin/env sh\nif [ "${1:-}" = "-s" ]; then echo "FreeBSD"; else echo "x86_64"; fi\n',
      );
      chmodSync(unamePath, 0o755);

      const result = await runInstallSh({
        PATH: `${shimDir}:${process.env.PATH ?? ""}`,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Unsupported OS: freebsd");
      expect(result.stderr).toContain("Linux and macOS");
      expect(result.stderr).toContain("Recovery:");
      expect(result.stderr).toContain("npm install -g boci-cli");
    });

    test("reports unsupported architecture with supported targets and alternatives", async () => {
      const shimDir = makeTempDir("boci-uname-arch-");
      const unamePath = join(shimDir, "uname");
      writeFileSync(
        unamePath,
        '#!/usr/bin/env sh\nif [ "${1:-}" = "-s" ]; then echo "Linux"; else echo "riscv64"; fi\n',
      );
      chmodSync(unamePath, 0o755);

      const result = await runInstallSh({
        PATH: `${shimDir}:${process.env.PATH ?? ""}`,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Unsupported architecture: riscv64");
      expect(result.stderr).toContain("Linux x64/arm64");
      expect(result.stderr).toContain("Recovery:");
      expect(result.stderr).toContain(
        "https://github.com/neves/boci/releases/latest",
      );
    });

    test("reports missing sha256sum and shasum with recovery guidance", async () => {
      const { baseUrl } = startValidReleaseServer();
      const binDir = buildRestrictedBinDir(["sha256sum", "shasum"]);
      const installDir = makeTempDir();

      const result = await runInstallSh({
        PATH: binDir,
        BOCI_INSTALL_DIR: installDir,
        BOCI_RELEASE_BASE_URL: baseUrl,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("sha256sum");
      expect(result.stderr).toContain("shasum");
      expect(result.stderr).toContain("Recovery:");
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });

    test("reports download failures with recovery guidance", async () => {
      const baseUrl = startMockReleaseServer({});
      const installDir = makeTempDir();

      const result = await runInstallSh({
        BOCI_INSTALL_DIR: installDir,
        BOCI_RELEASE_BASE_URL: baseUrl,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Failed to download");
      expect(result.stderr).toContain("Recovery:");
      expect(result.stderr).toContain("Alternative installation methods:");
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });

    test("reports checksum mismatch with recovery guidance", async () => {
      const asset = currentPosixAsset();
      const baseUrl = startMockReleaseServer({
        [`/${asset}`]: { body: "tampered-binary" },
        "/SHA256SUMS": { body: `${"f".repeat(64)}  ${asset}\n` },
      });
      const installDir = makeTempDir();

      const result = await runInstallSh({
        BOCI_INSTALL_DIR: installDir,
        BOCI_RELEASE_BASE_URL: baseUrl,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("Checksum verification failed");
      expect(result.stderr).toContain("Recovery:");
      expect(result.stderr).toContain("Alternative installation methods:");
      expect(existsSync(join(installDir, "boci"))).toBe(false);
    });
  },
);

describe("site/install.ps1 hardening", () => {
  test("includes architecture detection, PS 5.1 safeguards, retries, lock handling, and PATH guidance without mutating user PATH", () => {
    const ps1 = readFileSync(INSTALL_PS1, "utf8");

    expect(ps1).toContain("BOCI_INSTALL_DIR");
    expect(ps1).toContain("BOCI_RELEASE_BASE_URL");
    expect(ps1).toContain("PROCESSOR_ARCHITEW6432");
    expect(ps1).toContain("PROCESSOR_ARCHITECTURE");
    expect(ps1).toContain("boci-windows-x64.exe");
    expect(ps1).toContain("Unsupported Windows architecture");

    expect(ps1).toContain("PSVersion.Major -lt 6");
    expect(ps1).toContain("SecurityProtocolType]::Tls12");
    expect(ps1).toContain('$ProgressPreference = "SilentlyContinue"');
    expect(ps1).toContain('ContainsKey("UseBasicParsing")');
    expect(ps1).toContain("$MaxAttempts = 3");
    expect(ps1).toContain("Start-Sleep");

    expect(ps1).toContain("[System.IO.IOException]");
    expect(ps1).toContain("[System.UnauthorizedAccessException]");
    expect(ps1).toContain("Stop-Process -Name boci");

    expect(ps1).toContain("Test-InstallDirInPath");
    expect(ps1).toContain("not in your PATH");
    expect(ps1).toContain("$env:PATH =");
    expect(ps1).toContain("SetEnvironmentVariable");

    const setEnvLines = ps1
      .split("\n")
      .filter((line) => line.includes("SetEnvironmentVariable"));
    expect(setEnvLines.length).toBeGreaterThan(0);
    for (const line of setEnvLines) {
      expect(line.trim().startsWith("Write-Output")).toBe(true);
    }
  });
});

describe.skipIf(process.platform !== "win32")(
  "site/install.ps1 Windows runtime verification",
  () => {
    const servers: Array<ReturnType<typeof Bun.serve>> = [];
    const tempDirs: string[] = [];

    afterEach(() => {
      for (const s of servers.splice(0)) s.stop(true);
      for (const d of tempDirs.splice(0)) {
        rmSync(d, { recursive: true, force: true });
      }
    });

    function makeTempDir(prefix = "boci-ps1-test-") {
      const dir = mkdtempSync(join(tmpdir(), prefix));
      tempDirs.push(dir);
      return dir;
    }

    async function runInstallPs1(
      shellExe: "powershell" | "pwsh",
      envOverrides: Record<string, string | undefined>,
    ) {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v;
      }
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v === undefined) {
          delete env[k];
        } else {
          env[k] = v;
        }
      }
      const proc = Bun.spawn(
        [
          shellExe,
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          INSTALL_PS1,
        ],
        {
          env,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    }

    for (const shellExe of ["powershell", "pwsh"] as const) {
      test(`${shellExe}: retries transient errors and prints PATH guidance when missing`, async () => {
        if (!Bun.which(shellExe)) return;

        const payload = "fake-windows-binary";
        const digest = createHash("sha256").update(payload).digest("hex");
        let binaryRequests = 0;

        const server = Bun.serve({
          port: 0,
          fetch(req) {
            const path = new URL(req.url).pathname;
            if (path === "/boci-windows-x64.exe") {
              binaryRequests += 1;
              if (binaryRequests === 1) {
                return new Response("Temporary failure", { status: 503 });
              }
              return new Response(payload, { status: 200 });
            }
            if (path === "/SHA256SUMS") {
              return new Response(`${digest}  boci-windows-x64.exe\n`, {
                status: 200,
              });
            }
            return new Response("Not Found", { status: 404 });
          },
        });
        servers.push(server);

        const installDir = makeTempDir();
        const result = await runInstallPs1(shellExe, {
          BOCI_INSTALL_DIR: installDir,
          BOCI_RELEASE_BASE_URL: `http://127.0.0.1:${server.port}`,
        });

        if (result.exitCode !== 0) {
          throw new Error(
            `${shellExe} exited with ${result.exitCode}: ${result.stderr || result.stdout}`,
          );
        }
        expect(result.exitCode).toBe(0);
        expect(binaryRequests).toBe(2);
        expect(result.stdout).toContain("not in your PATH");
        expect(result.stdout).toContain("$env:PATH =");
        expect(result.stdout).toContain("SetEnvironmentVariable");
        expect(existsSync(join(installDir, "boci.exe"))).toBe(true);
      }, 20000);
    }

    test("reports unsupported architecture with recovery guidance", async () => {
      const shellExe = Bun.which("pwsh") ? "pwsh" : "powershell";
      const installDir = makeTempDir();

      const result = await runInstallPs1(shellExe, {
        BOCI_INSTALL_DIR: installDir,
        PROCESSOR_ARCHITECTURE: "ARM64",
        PROCESSOR_ARCHITEW6432: "",
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain(
        "Unsupported Windows architecture: ARM64",
      );
      expect(result.stderr).toContain("Scoop:");
    });

    test("reports locked boci.exe with Stop-Process recovery guidance", async () => {
      const shellExe = Bun.which("pwsh") ? "pwsh" : "powershell";
      const payload = "updated-windows-binary";
      const digest = createHash("sha256").update(payload).digest("hex");

      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          if (path === "/boci-windows-x64.exe") {
            return new Response(payload, { status: 200 });
          }
          if (path === "/SHA256SUMS") {
            return new Response(`${digest}  boci-windows-x64.exe\n`, {
              status: 200,
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      });
      servers.push(server);

      const installDir = makeTempDir();
      mkdirSync(installDir, { recursive: true });
      const targetExe = join(installDir, "boci.exe");
      writeFileSync(targetExe, "existing-locked-binary");

      const lockCommand = [
        `$fs = [System.IO.File]::Open('${targetExe.replace(/'/g, "''")}', 'Open', 'ReadWrite', 'None')`,
        "try {",
        `  & '${INSTALL_PS1.replace(/'/g, "''")}'`,
        "} finally {",
        "  $fs.Close()",
        "}",
      ].join("; ");

      const proc = Bun.spawn(
        [
          shellExe,
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          lockCommand,
        ],
        {
          env: {
            ...process.env,
            BOCI_INSTALL_DIR: installDir,
            BOCI_RELEASE_BASE_URL: `http://127.0.0.1:${server.port}`,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [exitCode, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stderr).text(),
      ]);

      expect(exitCode).not.toBe(0);
      expect(stderr).toContain("Stop-Process -Name boci");
    });
  },
);

describe("test-installs workflow coverage", () => {
  test("verifies PATH guidance on Linux, macOS, and Windows (both PowerShell 5.1 and pwsh)", () => {
    const raw = readFileSync(TEST_INSTALLS_WORKFLOW, "utf8");
    expect(raw).toContain("shell: powershell");
    expect(raw).toContain("shell: pwsh");

    const yamlParser = Reflect.get(Bun, "YAML") as
      { parse: (input: string) => unknown } | undefined;
    if (!yamlParser) {
      expect(raw).toContain("not in your PATH");
      expect(raw).toContain("export PATH=");
      expect(raw).toContain("SetEnvironmentVariable");
      return;
    }

    const workflow = yamlParser.parse(raw) as {
      jobs?: Record<
        string,
        {
          steps?: Array<{ name?: string; shell?: string; run?: string }>;
        }
      >;
    };

    const linuxRun = (workflow.jobs?.linux?.steps ?? [])
      .map((s) => s.run ?? "")
      .join("\n");
    expect(linuxRun).toContain("not in your PATH");
    expect(linuxRun).toContain("export PATH=");

    const macosRun = (workflow.jobs?.macos?.steps ?? [])
      .map((s) => s.run ?? "")
      .join("\n");
    expect(macosRun).toContain("not in your PATH");
    expect(macosRun).toContain("export PATH=");

    const windowsSteps = workflow.jobs?.windows?.steps ?? [];
    const ps51Step = windowsSteps.find(
      (s) => s.shell === "powershell" && s.run?.includes("install.ps1"),
    );
    const pwshStep = windowsSteps.find(
      (s) => s.shell === "pwsh" && s.run?.includes("install.ps1"),
    );

    expect(ps51Step).toBeDefined();
    expect(ps51Step?.run).toContain("not in your PATH");
    expect(ps51Step?.run).toContain("SetEnvironmentVariable");

    expect(pwshStep).toBeDefined();
    expect(pwshStep?.run).toContain("not in your PATH");
    expect(pwshStep?.run).toContain("SetEnvironmentVariable");
  });
});
