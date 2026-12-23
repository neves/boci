import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveContainedSessionDir } from "../../src/commands/session/profile.ts";
import { run } from "../../src/core/cli.ts";

async function runCliInHome(
  argv: string[],
  home: string,
  env: Record<string, string> = {},
) {
  let stdout = "";
  let stderr = "";
  const exitCode = await run({
    argv,
    env: {
      HOME: home,
      LC_ALL: "C.UTF-8",
      OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True",
      SUPPRESS_LABEL_WARNING: "True",
      ...env,
    },
    cwd: home,
    out: (s) => {
      stdout += s;
    },
    err: (s) => {
      stderr += s;
    },
    isTTY: () => false,
    columns: () => undefined,
  });
  return { stdout, stderr, exitCode };
}

describe("resolveContainedSessionDir", () => {
  const root = resolve("/tmp/example-home/.oci/sessions");

  test("allows direct child profile names", () => {
    expect(resolveContainedSessionDir(root, "Lab")).toBe(resolve(root, "Lab"));
    expect(resolveContainedSessionDir(root, "user@example.com")).toBe(
      resolve(root, "user@example.com"),
    );
    expect(resolveContainedSessionDir(root, "..foo")).toBe(
      resolve(root, "..foo"),
    );
  });

  test("rejects traversal, dot segments, separators, and absolute paths", () => {
    for (const bad of [
      "",
      ".",
      "..",
      "../outside",
      "..\\outside",
      "a/b",
      "a\\b",
      "/tmp/outside",
      "C:\\Windows\\System32",
    ]) {
      expect(resolveContainedSessionDir(root, bad)).toBeNull();
    }
  });
});

describe("session terminate", () => {
  test("terminates a valid session profile and removes its session directory", async () => {
    const home = await mkdtemp(join(tmpdir(), "boci-sess-term-ok-"));
    try {
      const ociDir = join(home, ".oci");
      const sessionDir = join(ociDir, "sessions", "Lab_1.0@dev");
      const otherSessionDir = join(ociDir, "sessions", "Other");
      await mkdir(sessionDir, { recursive: true });
      await mkdir(otherSessionDir, { recursive: true });
      await writeFile(join(sessionDir, "token"), "fake-token");
      await writeFile(join(otherSessionDir, "token"), "other-token");
      const configFile = join(ociDir, "config");
      await writeFile(
        configFile,
        [
          "[DEFAULT]",
          "region=us-ashburn-1",
          "[Lab_1.0@dev]",
          `security_token_file=${join(sessionDir, "token")}`,
          "[Other]",
          "region=us-phoenix-1",
          "",
        ].join("\n"),
      );

      const res = await runCliInHome(
        [
          "session",
          "terminate",
          "--config-file",
          configFile,
          "--profile",
          "Lab_1.0@dev",
        ],
        home,
      );
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toContain("Successfully removed profile: Lab_1.0@dev");
      expect(existsSync(sessionDir)).toBe(false);
      expect(existsSync(join(otherSessionDir, "token"))).toBe(true);
      const updatedConfig = await readFile(configFile, "utf8");
      expect(updatedConfig).not.toContain("[Lab_1.0@dev]");
      expect(updatedConfig).toContain("[Other]");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("rejects traversal and invalid profile names without modifying config or deleting directories", async () => {
    const home = await mkdtemp(join(tmpdir(), "boci-sess-term-bad-"));
    const absCanary = await mkdtemp(join(tmpdir(), "boci-sess-abs-canary-"));
    try {
      const ociDir = join(home, ".oci");
      const sessionsDir = join(ociDir, "sessions");
      const outsideCanary = join(ociDir, "canary-outside-sessions");
      const nestedDir = join(sessionsDir, "a", "b");
      const keepSessionDir = join(sessionsDir, "keep");

      await mkdir(outsideCanary, { recursive: true });
      await mkdir(nestedDir, { recursive: true });
      await mkdir(keepSessionDir, { recursive: true });
      await writeFile(join(outsideCanary, "marker.txt"), "inert-canary\n");
      await writeFile(join(absCanary, "marker.txt"), "abs-canary\n");
      await writeFile(join(nestedDir, "marker.txt"), "nested-canary\n");
      await writeFile(join(keepSessionDir, "token"), "keep-token\n");

      const badProfiles = [
        "../canary-outside-sessions",
        "..",
        ".",
        "a/b",
        "a\\b",
        absCanary,
      ];

      const configFile = join(ociDir, "config");
      const originalConfig = `${badProfiles
        .map(
          (p) =>
            `[${p}]\nsecurity_token_file=${join(keepSessionDir, "token")}\n`,
        )
        .join("\n")}\n`;
      await writeFile(configFile, originalConfig);

      for (const badProfile of badProfiles) {
        const res = await runCliInHome(
          [
            "session",
            "terminate",
            "--config-file",
            configFile,
            "--profile",
            badProfile,
          ],
          home,
        );
        expect(res.exitCode).toBe(1);
        expect(res.stderr).toContain("UsageError: Invalid profile name");
      }

      expect(await readFile(configFile, "utf8")).toBe(originalConfig);

      expect(existsSync(join(outsideCanary, "marker.txt"))).toBe(true);
      expect(existsSync(join(absCanary, "marker.txt"))).toBe(true);
      expect(existsSync(join(nestedDir, "marker.txt"))).toBe(true);
      expect(existsSync(join(keepSessionDir, "token"))).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(absCanary, { recursive: true, force: true });
    }
  });
});
