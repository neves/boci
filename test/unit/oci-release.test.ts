import { describe, expect, test } from "bun:test";
import { run } from "../../src/core/cli.ts";
import { REFERENCE_VERSION } from "../../src/core/version.ts";
import { Exit, type Invocation } from "../../src/lib/io.ts";
import {
  OCI_CLI_CHANGELOG_URL,
  OCI_CLI_LATEST_RELEASE_URL,
  extractNewerChangelog,
  runLatestVersion,
  runReleaseInfo,
} from "../../src/lib/oci-release.ts";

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

async function catchExit(fn: () => Promise<never>): Promise<number> {
  try {
    await fn();
    return 0;
  } catch (err) {
    if (err instanceof Exit) return err.code;
    throw err;
  }
}

async function withStubbedFetch<T>(
  stub: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = stub as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const SAMPLE_CHANGELOG = `==========
Change Log
==========

All notable changes to this project will be documented in this file.

3.101.0 - 2026-12-22
--------------------
* Support for new widget service

3.100.0 - 2026-12-18
--------------------
* Added foo option to bar command

3.99.0 - 2026-12-10
-------------------
* Current baseline release

3.98.0 - 2026-12-01
-------------------
* Older release
`;

describe("--version offline compatibility", () => {
  test("--version and -v print REFERENCE_VERSION without calling fetch", async () => {
    let fetchCalled = false;
    await withStubbedFetch(
      async () => {
        fetchCalled = true;
        return new Response("unexpected", { status: 500 });
      },
      async () => {
        for (const flag of ["--version", "-v"]) {
          const cap = captureInvocation([flag]);
          const code = await run(cap.io);
          expect(code).toBe(0);
          expect(cap.out()).toBe(`${REFERENCE_VERSION}\n`);
          expect(cap.err()).toBe("");
        }
      },
    );
    expect(fetchCalled).toBe(false);
  });
});

describe("--latest-version", () => {
  test("fetches upstream oracle/oci-cli latest tag and prints normalized version via CLI", async () => {
    const requested: { url: string; hasSignal: boolean }[] = [];
    const cap = captureInvocation(["--latest-version"]);
    const code = await withStubbedFetch(
      async (input, init) => {
        requested.push({
          url: String(input),
          hasSignal: init?.signal !== undefined,
        });
        return Response.json({ tag_name: "v3.101.0" });
      },
      () => run(cap.io),
    );
    expect(code).toBe(0);
    expect(cap.out()).toBe("3.101.0\n");
    expect(cap.err()).toBe("");
    expect(requested).toEqual([
      { url: OCI_CLI_LATEST_RELEASE_URL, hasSignal: true },
    ]);
  });

  test("writes error to stderr and exits 1 on HTTP error", async () => {
    const cap = captureInvocation(["--latest-version"]);
    const code = await catchExit(() =>
      runLatestVersion(cap.io, {
        fetch: async () => new Response("rate limited", { status: 403 }),
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("HTTP 403");
  });

  test("writes error to stderr and exits 1 on network failure", async () => {
    const cap = captureInvocation(["--latest-version"]);
    const code = await catchExit(() =>
      runLatestVersion(cap.io, {
        fetch: async () => {
          throw new Error("network unreachable");
        },
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("network unreachable");
  });

  test("writes error to stderr and exits 1 on request timeout", async () => {
    const cap = captureInvocation(["--latest-version"]);
    const code = await catchExit(() =>
      runLatestVersion(cap.io, {
        timeoutMs: 25,
        fetch: (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("timed out");
              err.name = "TimeoutError";
              reject(err);
            });
          }),
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("timed out");
  });

  test("writes error to stderr and exits 1 when tag_name is missing", async () => {
    const cap = captureInvocation(["--latest-version"]);
    const code = await catchExit(() =>
      runLatestVersion(cap.io, {
        fetch: async () => Response.json({}),
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("tag_name");
  });
});

describe("--release-info", () => {
  test("extractNewerChangelog returns only sections newer than currentVersion", () => {
    const extracted = extractNewerChangelog(SAMPLE_CHANGELOG, "3.99.0");
    expect(extracted.sectionsFound).toBe(4);
    expect(extracted.newerText).toContain("3.101.0 - 2026-12-22");
    expect(extracted.newerText).toContain("Support for new widget service");
    expect(extracted.newerText).toContain("3.100.0 - 2026-12-18");
    expect(extracted.newerText).toContain("Added foo option to bar command");
    expect(extracted.newerText).not.toContain("3.99.0");
    expect(extracted.newerText).not.toContain("3.98.0");
  });

  test("fetches upstream CHANGELOG.rst and prints newer entries via CLI", async () => {
    const requested: string[] = [];
    const cap = captureInvocation(["--release-info"]);
    const code = await withStubbedFetch(
      async (input) => {
        requested.push(String(input));
        return new Response(SAMPLE_CHANGELOG);
      },
      () => run(cap.io),
    );
    expect(code).toBe(0);
    expect(requested).toEqual([OCI_CLI_CHANGELOG_URL]);
    expect(cap.out()).toContain("3.101.0 - 2026-12-22");
    expect(cap.out()).toContain("3.100.0 - 2026-12-18");
    expect(cap.out()).not.toContain("3.99.0");
    expect(cap.err()).toBe("");
  });

  test("reports current version when no newer upstream releases exist", async () => {
    const cap = captureInvocation(["--release-info"]);
    const code = await catchExit(() =>
      runReleaseInfo(cap.io, {
        currentVersion: "3.101.0",
        fetch: async () => new Response(SAMPLE_CHANGELOG),
      }),
    );
    expect(code).toBe(0);
    expect(cap.out()).toContain("3.101.0");
    expect(cap.out()).toContain("current");
    expect(cap.err()).toBe("");
  });

  test("writes error to stderr and exits 1 on HTTP error", async () => {
    const cap = captureInvocation(["--release-info"]);
    const code = await catchExit(() =>
      runReleaseInfo(cap.io, {
        fetch: async () => new Response("server error", { status: 502 }),
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("HTTP 502");
  });

  test("writes error to stderr and exits 1 on network failure", async () => {
    const cap = captureInvocation(["--release-info"]);
    const code = await catchExit(() =>
      runReleaseInfo(cap.io, {
        fetch: async () => {
          throw new Error("offline");
        },
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("offline");
  });

  test("writes error to stderr and exits 1 when changelog has no release sections", async () => {
    const cap = captureInvocation(["--release-info"]);
    const code = await catchExit(() =>
      runReleaseInfo(cap.io, {
        fetch: async () => new Response("<html>not a changelog</html>"),
      }),
    );
    expect(code).toBe(1);
    expect(cap.out()).toBe("");
    expect(cap.err()).toContain("no release sections");
  });
});
