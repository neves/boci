import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import {
  buildIcaclsSetArgs,
  getPosixMode,
  icaclsEntriesToPosixMode,
  parseIcaclsOutput,
  parseWhoamiUserCsv,
  setPosixMode,
  setWindowsAclRunnerForTest,
  setWindowsFsOpsForTest,
} from "../../src/lib/posixMode.ts";

const originalPlatform = process.platform;
let root: string;

const FAKE_USER = {
  accountName: "WORKSTATION\\alice",
  sid: "S-1-5-21-100-200-300-1001",
};

afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform });
  setWindowsAclRunnerForTest(undefined);
  setWindowsFsOpsForTest(undefined);
  if (root) {
    try {
      chmodSync(join(root, "mode-directory"), 0o700);
    } catch {
      // The file-mode case has no restricted directory.
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseWhoamiUserCsv extracts Windows account name and SID", () => {
  expect(
    parseWhoamiUserCsv(`"${FAKE_USER.accountName}","${FAKE_USER.sid}"\r\n`),
  ).toEqual(FAKE_USER);
});

test("Windows setPosixMode enforces user-only NTFS ACL via icacls and strips inherited/broad grants", () => {
  root = mkdtempSync(join(tmpdir(), "boci-posix-mode-"));
  const filePath = join(root, "secret.pem");
  writeFileSync(filePath, "synthetic");
  Object.defineProperty(process, "platform", { value: "win32" });

  const calls: string[][] = [];
  let currentAcl = [
    `${filePath} NT AUTHORITY\\SYSTEM:(I)(F)`,
    "                  BUILTIN\\Administrators:(I)(F)",
    "                  BUILTIN\\Users:(I)(RX)",
    `                  ${FAKE_USER.accountName}:(I)(F)`,
    "",
    "Successfully processed 1 files; Failed processing 0 files",
  ].join("\r\n");

  setWindowsAclRunnerForTest((cmd) => {
    calls.push(cmd);
    if (cmd[0] === "whoami") {
      return {
        exitCode: 0,
        stdout: `"${FAKE_USER.accountName}","${FAKE_USER.sid}"\r\n`,
        stderr: "",
      };
    }
    if (cmd[0] === "icacls" && cmd.length === 2) {
      return { exitCode: 0, stdout: currentAcl, stderr: "" };
    }
    if (cmd[0] === "icacls" && cmd.includes("/inheritance:r")) {
      currentAcl = [
        `${filePath} ${FAKE_USER.accountName}:(F)`,
        "",
        "Successfully processed 1 files; Failed processing 0 files",
      ].join("\r\n");
      return { exitCode: 0, stdout: "processed file", stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: "unexpected command" };
  });

  expect(getPosixMode(filePath) & 0o077).not.toBe(0);

  setPosixMode(filePath, 0o600);

  const setCall = calls.find(
    (c) => c[0] === "icacls" && c.includes("/inheritance:r"),
  );
  expect(setCall).toBeDefined();
  expect(setCall).toContain("/inheritance:r");
  expect(setCall).toContain("/grant:r");
  expect(setCall).toContain(`*${FAKE_USER.sid}:(F)`);
  expect(setCall).toContain("BUILTIN\\Users");
  expect(setCall).toContain("BUILTIN\\Administrators");
  expect(getPosixMode(filePath)).toBe(0o600);
});

test("Windows setPosixMode applies directory inheritance flags (OI)(CI)(F) for 0o700", () => {
  root = mkdtempSync(join(tmpdir(), "boci-posix-mode-"));
  const dirPath = join(root, "mode-directory");
  mkdirSync(dirPath);
  Object.defineProperty(process, "platform", { value: "win32" });

  const setCalls: string[][] = [];
  setWindowsAclRunnerForTest((cmd) => {
    if (cmd[0] === "whoami") {
      return {
        exitCode: 0,
        stdout: `"${FAKE_USER.accountName}","${FAKE_USER.sid}"\r\n`,
        stderr: "",
      };
    }
    if (cmd[0] === "icacls" && cmd.length === 2) {
      return {
        exitCode: 0,
        stdout: `${dirPath} ${FAKE_USER.accountName}:(OI)(CI)(F)\r\n\r\n`,
        stderr: "",
      };
    }
    setCalls.push(cmd);
    return { exitCode: 0, stdout: "", stderr: "" };
  });

  setPosixMode(dirPath, 0o700);
  expect(setCalls.length).toBe(1);
  expect(setCalls[0]).toContain("/inheritance:r");
  expect(setCalls[0]).toContain(`*${FAKE_USER.sid}:(OI)(CI)(F)`);
  expect(getPosixMode(dirPath)).toBe(0o700);
});

test("Windows getPosixMode fails closed instead of defaulting to 0o600 when icacls fails", () => {
  root = mkdtempSync(join(tmpdir(), "boci-posix-mode-"));
  const filePath = join(root, "unverified.pem");
  const dirPath = join(root, "mode-directory");
  writeFileSync(filePath, "synthetic");
  mkdirSync(dirPath);
  Object.defineProperty(process, "platform", { value: "win32" });

  setWindowsAclRunnerForTest(() => ({
    exitCode: 1,
    stdout: "",
    stderr: "access denied",
  }));

  expect(getPosixMode(filePath)).toBe(0o644);
  expect(getPosixMode(filePath) & 0o077).not.toBe(0);
  expect(getPosixMode(dirPath)).toBe(0o755);
  expect(getPosixMode(dirPath) & 0o077).not.toBe(0);
});

test("parseIcaclsOutput and icaclsEntriesToPosixMode report overly permissive ACLs accurately", () => {
  const path = "C:\\Users\\alice\\.oci\\config";
  const output = [
    `${path} ${FAKE_USER.accountName}:(F)`,
    "                              Everyone:(R)",
    "",
    "Successfully processed 1 files; Failed processing 0 files",
  ].join("\r\n");

  const entries = parseIcaclsOutput(output, path);
  expect(entries).toEqual([
    { principal: FAKE_USER.accountName, tokens: ["F"] },
    { principal: "Everyone", tokens: ["R"] },
  ]);
  expect(icaclsEntriesToPosixMode(entries, false, FAKE_USER)).toBe(0o644);

  const args = buildIcaclsSetArgs(path, 0o640, false, FAKE_USER, ["Everyone"]);
  expect(args).toContain("/grant:r");
  expect(args).toContain(`*${FAKE_USER.sid}:(F)`);
  expect(args).toContain("*S-1-5-11:(R)");
  expect(args).not.toContain("*S-1-1-0:(R)");
});

test("Windows setPosixMode restores 0o700 after 0o500 and 0o000 when NTFS denies chmodSync/statSync", () => {
  root = mkdtempSync(join(tmpdir(), "boci-posix-mode-"));
  const dirPath = join(root, "mode-directory");
  mkdirSync(dirPath);
  Object.defineProperty(process, "platform", { value: "win32" });

  const state: { acl: "full" | "rx" | "empty" } = { acl: "full" };
  const events: string[] = [];

  setWindowsAclRunnerForTest((cmd) => {
    if (cmd[0] === "whoami") {
      return {
        exitCode: 0,
        stdout: `"${FAKE_USER.accountName}","${FAKE_USER.sid}"\r\n`,
        stderr: "",
      };
    }
    if (cmd[0] === "icacls" && cmd.length === 2) {
      const acl =
        state.acl === "full"
          ? `${dirPath} ${FAKE_USER.accountName}:(OI)(CI)(F)\r\n\r\n`
          : state.acl === "rx"
            ? `${dirPath} ${FAKE_USER.accountName}:(OI)(CI)(RX)\r\n\r\n`
            : `${dirPath} \r\n\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n`;
      return { exitCode: 0, stdout: acl, stderr: "" };
    }
    if (cmd[0] === "icacls") {
      if (cmd.some((a) => a.endsWith(":(OI)(CI)(F)") || a.endsWith(":(F)"))) {
        state.acl = "full";
        events.push("icacls:full");
      } else if (cmd.some((a) => a.endsWith(":(OI)(CI)(RX)"))) {
        state.acl = "rx";
        events.push("icacls:rx");
      } else {
        state.acl = "empty";
        events.push("icacls:empty");
      }
      return { exitCode: 0, stdout: "processed", stderr: "" };
    }
    return { exitCode: 1, stdout: "", stderr: "unexpected" };
  });

  setWindowsFsOpsForTest({
    chmodSync(p, mode) {
      events.push(`chmod:${mode.toString(8)}`);
      if (state.acl !== "full") {
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      }
      chmodSync(p, mode);
    },
    statSync(p) {
      if (state.acl === "empty") {
        throw Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        });
      }
      return statSync(p);
    },
  });

  setPosixMode(dirPath, 0o500);
  expect(state.acl).toBe("rx");
  expect(getPosixMode(dirPath)).toBe(0o500);

  events.length = 0;
  setPosixMode(dirPath, 0o700);
  expect(state.acl).toBe("full");
  expect(events).toEqual(["icacls:full", "chmod:700"]);
  expect(getPosixMode(dirPath)).toBe(0o700);

  setPosixMode(dirPath, 0o000);
  expect(state.acl).toBe("empty");

  events.length = 0;
  setPosixMode(dirPath, 0o700);
  expect(state.acl).toBe("full");
  expect(events).toEqual(["icacls:full", "icacls:full", "chmod:700"]);
  expect(getPosixMode(dirPath)).toBe(0o700);
});
