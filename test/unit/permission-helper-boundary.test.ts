import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { applyUserOnlyPermissions } from "../../src/lib/applyUserOnlyPermissions.ts";
import { ensureDirectory } from "../../src/lib/ensureDirectory.ts";
import { getPosixMode } from "../../src/lib/posixMode.ts";

const repoRoot = join(import.meta.dir, "..", "..");
let root: string;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("permission helper boundary: generic utils do not import boci lib", () => {
  const utilsDir = join(repoRoot, "src", "utils");
  const offenders: string[] = [];
  for (const name of readdirSync(utilsDir)) {
    if (!name.endsWith(".ts")) continue;
    const source = readFileSync(join(utilsDir, name), "utf8");
    if (/from\s+["'][^"']*\/lib\//.test(source)) offenders.push(name);
  }
  expect(offenders).toEqual([]);
  expect(existsSync(join(utilsDir, "applyUserOnlyPermissions.ts"))).toBe(false);
  expect(existsSync(join(utilsDir, "ensureDirectory.ts"))).toBe(false);
});

test("permission helper boundary: file 0600, directory 0700, existing directory tightened", () => {
  root = mkdtempSync(join(tmpdir(), "boci-permission-boundary-"));
  const file = join(root, "secret.txt");
  writeFileSync(file, "synthetic");
  chmodSync(file, 0o644);
  applyUserOnlyPermissions(file);
  expect(getPosixMode(file)).toBe(0o600);

  const created = join(root, "nested", "created");
  ensureDirectory(created);
  expect(getPosixMode(created)).toBe(0o700);

  chmodSync(created, 0o755);
  ensureDirectory(created);
  expect(getPosixMode(created)).toBe(0o700);
});

test("permission helper boundary: missing target diagnostic and same-path replacement", () => {
  root = mkdtempSync(join(tmpdir(), "boci-permission-boundary-"));
  const missing = join(root, "missing");
  expect(() => applyUserOnlyPermissions(missing)).toThrow(
    `Failed attempting to set permissions on path that does not exist: ${missing}`,
  );

  const file = join(root, "replaced.txt");
  writeFileSync(file, "first");
  applyUserOnlyPermissions(file);
  expect(getPosixMode(file)).toBe(0o600);
  rmSync(file);
  writeFileSync(file, "replacement");
  chmodSync(file, 0o644);
  applyUserOnlyPermissions(file);
  expect(getPosixMode(file)).toBe(0o600);
});
