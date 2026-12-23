import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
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
