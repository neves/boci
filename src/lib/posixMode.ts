import { chmodSync, statSync } from "node:fs";

export type WindowsCommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type WindowsCommandRunner = (cmd: string[]) => WindowsCommandResult;

export type WindowsUserIdentity = {
  accountName: string;
  sid: string;
};

const SID_EVERYONE = "S-1-1-0";
const SID_AUTHENTICATED_USERS = "S-1-5-11";
const SID_BUILTIN_USERS = "S-1-5-32-545";

const EVERYONE_NAMES = new Set([
  "everyone",
  "s-1-1-0",
  "*s-1-1-0",
  "builtin\\users",
  "users",
  "s-1-5-32-545",
  "*s-1-5-32-545",
]);

function defaultWindowsRunner(cmd: string[]): WindowsCommandResult {
  const res = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  return {
    exitCode: res.exitCode ?? 1,
    stdout: new TextDecoder().decode(res.stdout),
    stderr: new TextDecoder().decode(res.stderr),
  };
}

export type WindowsFsOps = {
  chmodSync: (path: string, mode: number) => void;
  statSync: (path: string) => { isDirectory(): boolean };
};

const defaultWindowsFsOps: WindowsFsOps = {
  chmodSync: (path, mode) => chmodSync(path, mode),
  statSync: (path) => statSync(path),
};

let windowsRunner: WindowsCommandRunner = defaultWindowsRunner;
let windowsFsOps: WindowsFsOps = defaultWindowsFsOps;
let cachedWindowsUser: WindowsUserIdentity | undefined;

/** Override the Windows command runner (`icacls`/`whoami`) for unit tests. */
export function setWindowsAclRunnerForTest(
  runner: WindowsCommandRunner | undefined,
): void {
  windowsRunner = runner ?? defaultWindowsRunner;
  cachedWindowsUser = undefined;
}

/** Override Windows `chmodSync`/`statSync` operations for unit tests. */
export function setWindowsFsOpsForTest(ops: WindowsFsOps | undefined): void {
  windowsFsOps = ops ?? defaultWindowsFsOps;
}

/** Parse `whoami /user /fo csv /nh` output into `{ accountName, sid }`. */
export function parseWhoamiUserCsv(
  output: string,
): WindowsUserIdentity | undefined {
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^"([^"]+)"\s*,\s*"([^"]+)"$/);
    if (match?.[1] && match[2]) {
      return { accountName: match[1], sid: match[2] };
    }
    const parts = line.split(",").map((p) => p.trim().replace(/^"|"$/g, ""));
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return { accountName: parts[0], sid: parts[1] };
    }
  }
  return undefined;
}

function getCurrentWindowsUser(): WindowsUserIdentity {
  if (cachedWindowsUser) return cachedWindowsUser;
  const res = windowsRunner(["whoami", "/user", "/fo", "csv", "/nh"]);
  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to resolve current Windows user via whoami: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
    );
  }
  const identity = parseWhoamiUserCsv(res.stdout);
  if (!identity) {
    throw new Error(
      `Unable to parse Windows user identity from whoami output: ${res.stdout.trim()}`,
    );
  }
  cachedWindowsUser = identity;
  return identity;
}

export type IcaclsEntry = {
  principal: string;
  tokens: string[];
};

/** Parse `icacls <path>` output into principal + permission token lists. */
export function parseIcaclsOutput(output: string, path: string): IcaclsEntry[] {
  const entries: IcaclsEntry[] = [];
  const rawLines = output.split(/\r?\n/);
  let started = false;

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i] ?? "";
    if (i === 0) {
      if (line.toLowerCase().startsWith(path.toLowerCase())) {
        line = line.slice(path.length);
      } else {
        const firstColon = line.indexOf(":");
        if (firstColon !== -1) {
          const beforeColon = line.slice(0, firstColon);
          const sep = beforeColon.lastIndexOf("  ");
          if (sep !== -1) {
            line = line.slice(sep);
          }
        }
      }
    }
    const trimmed = line.trim();
    if (!trimmed) {
      if (started) break;
      continue;
    }
    started = true;
    const permStart = trimmed.indexOf(":(");
    if (permStart === -1) continue;
    const principal = trimmed.slice(0, permStart).trim();
    const rest = trimmed.slice(permStart + 1);
    const tokens: string[] = [];
    for (const m of rest.matchAll(/\(([^)]+)\)/g)) {
      if (m[1]) tokens.push(m[1].toUpperCase());
    }
    if (principal && tokens.length > 0) {
      entries.push({ principal, tokens });
    }
  }
  return entries;
}

function icaclsTokensToRwx(tokens: string[], isDirectory: boolean): number {
  if (tokens.includes("DENY") || tokens.includes("N")) return 0;
  let bits = 0;
  for (const token of tokens) {
    for (const part of token.split(",")) {
      switch (part.trim()) {
        case "F":
        case "M":
          bits |= isDirectory ? 7 : 6;
          break;
        case "RX":
          bits |= 5;
          break;
        case "R":
        case "RD":
        case "GR":
          bits |= 4;
          break;
        case "W":
        case "WD":
        case "AD":
        case "GW":
        case "D":
        case "DC":
          bits |= 2;
          break;
        case "X":
        case "GE":
          bits |= 1;
          break;
        default:
          break;
      }
    }
  }
  return bits;
}

function isOwnerPrincipal(
  principal: string,
  user: WindowsUserIdentity,
): boolean {
  const lower = principal.toLowerCase();
  const accountLower = user.accountName.toLowerCase();
  const sidLower = user.sid.toLowerCase();
  if (
    lower === accountLower ||
    lower === sidLower ||
    lower === `*${sidLower}`
  ) {
    return true;
  }
  const slashIdx = accountLower.indexOf("\\");
  if (slashIdx !== -1 && lower === accountLower.slice(slashIdx + 1)) {
    return true;
  }
  return false;
}

function rwxToIcaclsGrant(bits: number, isDirectory: boolean): string | null {
  const inherit = isDirectory ? "(OI)(CI)" : "";
  if ((bits & 6) === 6 || bits === 7) return `${inherit}(F)`;
  if ((bits & 5) === 5) return `${inherit}(RX)`;
  if ((bits & 4) === 4) return `${inherit}(R)`;
  if ((bits & 2) === 2) return `${inherit}(W)`;
  if ((bits & 1) === 1) return `${inherit}(RX)`;
  return null;
}

/** Build the `icacls` command arguments to enforce POSIX `mode` on `path`. */
export function buildIcaclsSetArgs(
  path: string,
  mode: number,
  isDirectory: boolean,
  user: WindowsUserIdentity,
  existingPrincipals: string[],
): string[] {
  const masked = mode & 0o777;
  const ownerBits = (masked >> 6) & 7;
  const groupBits = (masked >> 3) & 7;
  const otherBits = masked & 7;

  const args = ["icacls", path, "/inheritance:r"];
  const toRemove = new Set<string>([
    `*${SID_EVERYONE}`,
    `*${SID_AUTHENTICATED_USERS}`,
    `*${SID_BUILTIN_USERS}`,
  ]);

  for (const principal of existingPrincipals) {
    if (!isOwnerPrincipal(principal, user)) {
      toRemove.add(principal);
    }
  }
  if (ownerBits === 0) {
    toRemove.add(`*${user.sid}`);
    toRemove.add(user.accountName);
  }

  for (const principal of toRemove) {
    args.push("/remove", principal);
  }

  const ownerGrant = rwxToIcaclsGrant(ownerBits, isDirectory);
  if (ownerGrant) {
    args.push("/grant:r", `*${user.sid}:${ownerGrant}`);
  }

  const otherGrant = rwxToIcaclsGrant(otherBits, isDirectory);
  if (otherGrant) {
    args.push("/grant:r", `*${SID_EVERYONE}:${otherGrant}`);
  }

  const groupGrant = rwxToIcaclsGrant(groupBits, isDirectory);
  if (groupGrant && groupBits !== otherBits) {
    args.push("/grant:r", `*${SID_AUTHENTICATED_USERS}:${groupGrant}`);
  }

  return args;
}

/** Derive POSIX permission bits (`0o000`–`0o777`) from parsed `icacls` entries. */
export function icaclsEntriesToPosixMode(
  entries: IcaclsEntry[],
  isDirectory: boolean,
  user: WindowsUserIdentity,
): number {
  let ownerBits = 0;
  let groupBits = 0;
  let otherBits = 0;

  for (const entry of entries) {
    const bits = icaclsTokensToRwx(entry.tokens, isDirectory);
    if (bits === 0) continue;
    if (isOwnerPrincipal(entry.principal, user)) {
      ownerBits |= bits;
      continue;
    }
    const lower = entry.principal.toLowerCase();
    if (EVERYONE_NAMES.has(lower)) {
      groupBits |= bits;
      otherBits |= bits;
    } else {
      groupBits |= bits;
    }
  }

  return (ownerBits << 6) | (groupBits << 3) | otherBits;
}

function isAccessDeniedError(err: unknown): boolean {
  if (!err || typeof err !== "object" || !("code" in err)) {
    return false;
  }
  return err.code === "EACCES" || err.code === "EPERM";
}

/**
 * Set POSIX permission bits (`mode & 0o777`) on `path`.
 * On Windows, enforces real NTFS ACLs via `icacls` (disabling inheritance and
 * restricting grants to the current user when group/other bits are 0).
 */
export function setPosixMode(path: string, mode: number): void {
  const masked = mode & 0o777;
  if (process.platform !== "win32") {
    chmodSync(path, masked);
    return;
  }
  const ownerWritable = (masked & 0o200) !== 0;
  if (!ownerWritable) {
    try {
      windowsFsOps.chmodSync(path, masked);
    } catch (err) {
      if (!isAccessDeniedError(err)) {
        throw err;
      }
    }
  }
  const user = getCurrentWindowsUser();
  let isDirectory: boolean;
  try {
    isDirectory = windowsFsOps.statSync(path).isDirectory();
  } catch (err) {
    if (!isAccessDeniedError(err)) {
      throw err;
    }
    const unlockRes = windowsRunner([
      "icacls",
      path,
      "/grant:r",
      `*${user.sid}:(F)`,
    ]);
    if (unlockRes.exitCode !== 0) {
      throw err;
    }
    isDirectory = windowsFsOps.statSync(path).isDirectory();
  }
  const inspectRes = windowsRunner(["icacls", path]);
  const existingPrincipals =
    inspectRes.exitCode === 0
      ? parseIcaclsOutput(inspectRes.stdout, path).map((e) => e.principal)
      : [];
  const args = buildIcaclsSetArgs(
    path,
    masked,
    isDirectory,
    user,
    existingPrincipals,
  );
  const setRes = windowsRunner(args);
  if (setRes.exitCode !== 0) {
    throw new Error(
      `Failed to set Windows ACL permissions on ${path}: ${setRes.stderr.trim() || setRes.stdout.trim() || `exit ${setRes.exitCode}`}`,
    );
  }
  if (ownerWritable) {
    windowsFsOps.chmodSync(path, masked);
  }
}

/**
 * Read POSIX permission bits (`mode & 0o777`) for `path`.
 * On Windows, inspects actual NTFS ACLs via `icacls` and fails closed when ACLs
 * cannot be inspected rather than defaulting to `0o600`/`0o700`.
 */
export function getPosixMode(path: string): number {
  const st = statSync(path);
  if (process.platform !== "win32") {
    return st.mode & 0o777;
  }
  const isDirectory = st.isDirectory();
  try {
    const user = getCurrentWindowsUser();
    const res = windowsRunner(["icacls", path]);
    if (res.exitCode !== 0) {
      return isDirectory ? 0o755 : 0o644;
    }
    const entries = parseIcaclsOutput(res.stdout, path);
    return icaclsEntriesToPosixMode(entries, isDirectory, user);
  } catch {
    return isDirectory ? 0o755 : 0o644;
  }
}
