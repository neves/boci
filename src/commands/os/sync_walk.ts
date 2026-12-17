// Object Storage custom commands (`oci os object ...`), matching
// services/object_storage/src/oci_cli_object_storage/objectstorage_cli_extended.py.
import { lstatSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type Invocation } from "../../lib/io.ts";
import { dirIdentityKey, pyPathJoin } from "./shared.ts";

export function parseIsoTimeTruncatedToSeconds(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return Number.NaN;
  return Math.floor(ms / 1000) * 1000;
}

/** Matches `requires_sync` in objectstorage_cli_extended.py. */
export function requiresSync(
  resolvedFilePath: string,
  remoteSize: number | undefined,
  remoteMtimeMs: number | undefined,
  toRemote: boolean,
): boolean {
  const st = statSync(resolvedFilePath, { bigint: true });
  const localSize = Number(st.size);
  if (remoteSize === undefined || localSize !== remoteSize) return true;
  if (remoteMtimeMs === undefined || !Number.isFinite(remoteMtimeMs))
    return true;
  const localMtimeUs = (st.mtimeNs + 500n) / 1000n;
  const remoteMtimeUs = BigInt(Math.trunc(remoteMtimeMs)) * 1000n;
  return toRemote ? localMtimeUs > remoteMtimeUs : localMtimeUs < remoteMtimeUs;
}

export type SyncWalkEntry = {
  fullFilePath: string;
  resolvedFilePath: string;
  emptyFolder: boolean;
};

/** Top-down walk matching `os.walk(expandedDir, followlinks=not noFollowSymlinks)` with empty-folder detection for sync. */
export function walkDirectoryForSyncUpload(
  io: Invocation,
  expandedDir: string,
  noFollowSymlinks: boolean,
): SyncWalkEntry[] {
  const resolvedRoot = resolve(io.cwd, expandedDir);
  let rootStat: ReturnType<typeof statSync>;
  try {
    rootStat = statSync(resolvedRoot);
  } catch {
    return [];
  }
  if (!rootStat.isDirectory()) return [];

  const entries: SyncWalkEntry[] = [];
  const visit = (
    displayDir: string,
    resolvedDir: string,
    ancestors: Set<string>,
  ) => {
    let names: string[];
    try {
      names = readdirSync(resolvedDir);
    } catch {
      return;
    }

    if (names.length === 0 && displayDir !== expandedDir) {
      entries.push({
        fullFilePath: `${displayDir}/`,
        resolvedFilePath: resolvedDir,
        emptyFolder: true,
      });
      return;
    }

    const subdirs: {
      display: string;
      resolved: string;
      key?: string;
    }[] = [];
    const files: SyncWalkEntry[] = [];

    for (const name of names) {
      const childDisplay = pyPathJoin(displayDir, name);
      const childResolved = resolve(resolvedDir, name);
      let lst: ReturnType<typeof lstatSync>;
      try {
        lst = lstatSync(childResolved);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        if (noFollowSymlinks) continue;
        try {
          const targetStat = statSync(childResolved);
          if (targetStat.isDirectory()) {
            const key = dirIdentityKey(childResolved, targetStat);
            if (!ancestors.has(key)) {
              subdirs.push({
                display: childDisplay,
                resolved: childResolved,
                key,
              });
            }
          } else {
            files.push({
              fullFilePath: childDisplay,
              resolvedFilePath: childResolved,
              emptyFolder: false,
            });
          }
        } catch {
          files.push({
            fullFilePath: childDisplay,
            resolvedFilePath: childResolved,
            emptyFolder: false,
          });
        }
      } else if (lst.isDirectory()) {
        subdirs.push({
          display: childDisplay,
          resolved: childResolved,
          key: dirIdentityKey(childResolved, lst),
        });
      } else {
        files.push({
          fullFilePath: childDisplay,
          resolvedFilePath: childResolved,
          emptyFolder: false,
        });
      }
    }

    for (const f of files) entries.push(f);
    for (const sub of subdirs) {
      const nextAncestors = new Set(ancestors);
      if (sub.key) nextAncestors.add(sub.key);
      visit(sub.display, sub.resolved, nextAncestors);
    }
  };

  visit(
    expandedDir,
    resolvedRoot,
    new Set([dirIdentityKey(resolvedRoot, rootStat)]),
  );
  return entries;
}

export type BottomUpDirEntry = {
  dirDisplay: string;
  dirResolved: string;
  files: {
    name: string;
    fullFilePath: string;
    resolvedFilePath: string;
    isLink: boolean;
  }[];
};

/** Bottom-up walk matching `os.walk(expandedDir, topdown=False, followlinks=not noFollowSymlinks)`. */
export function walkDirectoryBottomUpForDelete(
  io: Invocation,
  expandedDir: string,
  noFollowSymlinks: boolean,
): BottomUpDirEntry[] {
  const resolvedRoot = resolve(io.cwd, expandedDir);
  let rootStat: ReturnType<typeof statSync>;
  try {
    rootStat = statSync(resolvedRoot);
  } catch {
    return [];
  }
  if (!rootStat.isDirectory()) return [];

  const result: BottomUpDirEntry[] = [];
  const visit = (
    displayDir: string,
    resolvedDir: string,
    ancestors: Set<string>,
  ) => {
    let names: string[];
    try {
      names = readdirSync(resolvedDir);
    } catch {
      return;
    }

    const subdirs: {
      display: string;
      resolved: string;
      key?: string;
    }[] = [];
    const files: BottomUpDirEntry["files"] = [];

    for (const name of names) {
      const childDisplay = pyPathJoin(displayDir, name);
      const childResolved = resolve(resolvedDir, name);
      let lst: ReturnType<typeof lstatSync>;
      try {
        lst = lstatSync(childResolved);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        let isDirTarget = false;
        let targetKey: string | undefined;
        try {
          const targetStat = statSync(childResolved);
          if (targetStat.isDirectory()) {
            isDirTarget = true;
            targetKey = dirIdentityKey(childResolved, targetStat);
          }
        } catch {
          // Broken symlink -> treated as a file by os.walk
        }
        if (isDirTarget) {
          if (!noFollowSymlinks && (!targetKey || !ancestors.has(targetKey))) {
            subdirs.push({
              display: childDisplay,
              resolved: childResolved,
              key: targetKey,
            });
          }
        } else {
          files.push({
            name,
            fullFilePath: childDisplay,
            resolvedFilePath: childResolved,
            isLink: true,
          });
        }
      } else if (lst.isDirectory()) {
        subdirs.push({
          display: childDisplay,
          resolved: childResolved,
          key: dirIdentityKey(childResolved, lst),
        });
      } else {
        files.push({
          name,
          fullFilePath: childDisplay,
          resolvedFilePath: childResolved,
          isLink: false,
        });
      }
    }

    for (const sub of subdirs) {
      const nextAncestors = new Set(ancestors);
      if (sub.key) nextAncestors.add(sub.key);
      visit(sub.display, sub.resolved, nextAncestors);
    }
    result.push({ dirDisplay: displayDir, dirResolved: resolvedDir, files });
  };

  visit(
    expandedDir,
    resolvedRoot,
    new Set([dirIdentityKey(resolvedRoot, rootStat)]),
  );
  return result;
}
