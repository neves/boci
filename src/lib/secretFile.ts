import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  ftruncateSync,
  openSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { ensureDirectory } from "./ensureDirectory.ts";
import { setPosixMode } from "./posixMode.ts";

export type SecretFileOptions = {
  /** Create missing parent directories with `0o700` permissions before opening the file. */
  ensureParentDir?: boolean;
};

function toBuffer(data: string | Uint8Array): Buffer {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  return data instanceof Buffer
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function writeAllSync(fd: number, buf: Buffer, path: string): void {
  let offset = 0;
  while (offset < buf.length) {
    const written = writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) {
      throw new Error(`Short write to ${path}`);
    }
    offset += written;
  }
}

function maybeEnsureParentDir(path: string, opts?: SecretFileOptions): void {
  if (!opts?.ensureParentDir) return;
  const dir = dirname(path);
  if (dir && !existsSync(dir)) {
    ensureDirectory(dir);
  }
}

/**
 * Atomically create or overwrite `path` with `mode` applied before sensitive bytes are written.
 * On POSIX, opens with `mode`, calls `fchmodSync` on the descriptor before truncating/writing,
 * so neither new nor pre-existing files experience a permissive write-then-chmod window.
 * On Windows, creates/restricts NTFS ACLs via `setPosixMode` before writing content.
 */
export function writeFileWithModeSync(
  path: string,
  data: string | Uint8Array,
  mode: number,
  opts?: SecretFileOptions,
): void {
  const masked = mode & 0o777;
  maybeEnsureParentDir(path, opts);
  const buf = toBuffer(data);

  if (process.platform === "win32") {
    if (!existsSync(path)) {
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT, masked);
      closeSync(fd);
    }
    setPosixMode(path, masked);
    writeFileSync(path, buf);
    return;
  }

  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT, masked);
  try {
    fchmodSync(fd, masked);
    ftruncateSync(fd, 0);
    writeAllSync(fd, buf, path);
  } finally {
    closeSync(fd);
  }
}

/** Atomically create or overwrite a credential file with owner-only (`0o600`) permissions. */
export function writeSecretFileSync(
  path: string,
  data: string | Uint8Array,
  opts?: SecretFileOptions,
): void {
  writeFileWithModeSync(path, data, 0o600, opts);
}

/** Atomically create or append to a credential file with owner-only (`0o600`) permissions. */
export function appendSecretFileSync(
  path: string,
  data: string | Uint8Array,
  opts?: SecretFileOptions,
): void {
  maybeEnsureParentDir(path, opts);
  const buf = toBuffer(data);

  if (process.platform === "win32") {
    if (!existsSync(path)) {
      const fd = openSync(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
        0o600,
      );
      closeSync(fd);
    }
    setPosixMode(path, 0o600);
    appendFileSync(path, buf);
    return;
  }

  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
    0o600,
  );
  try {
    fchmodSync(fd, 0o600);
    writeAllSync(fd, buf, path);
  } finally {
    closeSync(fd);
  }
}
