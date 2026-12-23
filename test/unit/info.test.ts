import { describe, expect, test } from "bun:test";
import { run } from "../../src/core/cli.ts";
import {
  BOCI_VERSION,
  REFERENCE_SDK_VERSION,
  REFERENCE_VERSION,
} from "../../src/core/version.ts";
import { Exit, type Invocation } from "../../src/lib/io.ts";
import { type BociInfo, runInfo } from "../../src/commands/info.ts";

function captureInvocation(argv: string[]): {
  io: Invocation;
  out: () => string;
  err: () => string;
} {
  let stdout = "";
  let stderr = "";
  const io: Invocation = {
    argv,
    env: { OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True" },
    cwd: process.cwd(),
    out: (t) => {
      stdout += t;
    },
    err: (t) => {
      stderr += t;
    },
    isTTY: () => false,
    columns: () => undefined,
  };
  return { io, out: () => stdout, err: () => stderr };
}

async function runInfoCatchingExit(
  args: string[],
  deps: Parameters<typeof runInfo>[3],
) {
  const cap = captureInvocation(["info", ...args]);
  let code = 0;
  try {
    await runInfo(cap.io, args, false, deps);
  } catch (err) {
    if (err instanceof Exit) code = err.code;
    else throw err;
  }
  return { code, out: cap.out(), err: cap.err() };
}

describe("boci info CLI & help", () => {
  test("root --help lists info and update in trailing boci Extensions section", async () => {
    const cap = captureInvocation(["--help"]);
    const code = await run(cap.io);
    expect(code).toBe(0);
    const out = cap.out();
    const idx = out.indexOf("\nboci Extensions\n\n");
    expect(idx).toBeGreaterThan(0);
    expect(idx).toBeGreaterThan(out.indexOf("\nStorage\n"));
    const tail = out.slice(idx);
    expect(tail).toContain("info");
    expect(tail).toContain("Show boci version and environment details.");
    expect(tail).toContain("update");
    expect(tail).toContain("Update boci to the latest release.");
  });

  test("boci info --help prints usage and exits 0", async () => {
    const cap = captureInvocation(["info", "--help"]);
    const code = await run(cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain("Usage: oci info [OPTIONS]");
    expect(cap.out()).toContain("--json");
    expect(cap.err()).toBe("");
  });

  test("boci info rejects unknown options with exit code 2", async () => {
    const cap = captureInvocation(["info", "--bogus"]);
    const code = await run(cap.io);
    expect(code).toBe(2);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("Usage: oci info [OPTIONS]");
    expect(cap.err()).toContain("No such option/argument: --bogus");
  });
});

describe("boci info offline output", () => {
  test("runs completely offline and prints text identity fields via CLI", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = Object.assign(
      async () => {
        fetchCalled = true;
        return new Response("unexpected", { status: 500 });
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const cap = captureInvocation(["info"]);
      const code = await run(cap.io);
      expect(code).toBe(0);
      expect(cap.err()).toBe("");
      const out = cap.out();
      expect(out).toContain(BOCI_VERSION);
      expect(out).toContain(REFERENCE_VERSION);
      expect(out).toContain(REFERENCE_SDK_VERSION);
      expect(out).toContain(process.platform);
      expect(out).toContain(process.arch);
      expect(out).toContain("Package manager:");
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(fetchCalled).toBe(false);
  });

  test("boci info --json outputs valid JSON offline via CLI", async () => {
    const cap = captureInvocation(["info", "--json"]);
    const code = await run(cap.io);
    expect(code).toBe(0);
    expect(cap.err()).toBe("");
    const parsed = JSON.parse(cap.out()) as BociInfo;
    expect(parsed.bociVersion).toBe(BOCI_VERSION);
    expect(parsed.referenceVersion).toBe(REFERENCE_VERSION);
    expect(parsed.referenceSdkVersion).toBe(REFERENCE_SDK_VERSION);
    expect(parsed.platform).toBe(process.platform);
    expect(parsed.arch).toBe(process.arch);
    expect(
      parsed.packageManager === null ||
        typeof parsed.packageManager === "string",
    ).toBe(true);
  });

  test("reports detected package manager in text and JSON modes", async () => {
    const deps = {
      bociVersion: "v0.0.4",
      referenceVersion: "3.99.0",
      referenceSdkVersion: "2.195.0",
      platform: "darwin" as const,
      arch: "arm64",
      execPath: "/opt/homebrew/Cellar/boci/0.0.4/bin/boci",
      scriptPath: "/opt/homebrew/Cellar/boci/0.0.4/bin/boci",
      existsSync: () => false,
    };

    const textRes = await runInfoCatchingExit([], deps);
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("0.0.4");
    expect(textRes.out).toContain("3.99.0");
    expect(textRes.out).toContain("2.195.0");
    expect(textRes.out).toContain("darwin");
    expect(textRes.out).toContain("arm64");
    expect(textRes.out).toContain("Homebrew");

    const jsonRes = await runInfoCatchingExit(["--json"], deps);
    expect(jsonRes.code).toBe(0);
    expect(JSON.parse(jsonRes.out)).toEqual({
      bociVersion: "0.0.4",
      referenceVersion: "3.99.0",
      referenceSdkVersion: "2.195.0",
      platform: "darwin",
      arch: "arm64",
      packageManager: "Homebrew",
    });
  });

  test("reports none in text and null in JSON when no package manager is detected", async () => {
    const deps = {
      bociVersion: "0.0.4",
      referenceVersion: "3.99.0",
      referenceSdkVersion: "2.195.0",
      platform: "linux" as const,
      arch: "x64",
      execPath: "/usr/local/bin/boci",
      scriptPath: "/usr/local/bin/boci",
      existsSync: () => false,
    };

    const textRes = await runInfoCatchingExit([], deps);
    expect(textRes.code).toBe(0);
    expect(textRes.out).toContain("Package manager:");
    expect(textRes.out).toContain("none");

    const jsonRes = await runInfoCatchingExit(["--json"], deps);
    expect(jsonRes.code).toBe(0);
    expect(JSON.parse(jsonRes.out)).toEqual({
      bociVersion: "0.0.4",
      referenceVersion: "3.99.0",
      referenceSdkVersion: "2.195.0",
      platform: "linux",
      arch: "x64",
      packageManager: null,
    });
  });
});
