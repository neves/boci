/** Shared baseline ratchet helpers for repository policy scripts. */
import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { SourceFile } from "./runtime-dependencies.ts";

export type BaselineEntryBase = { path: string; count: number };
export type ParsedBaseline<T> = { note?: string; entries: T[] };
export type EmptyBaselinePolicy = "unlink" | "write-empty";
export type PruneBaselineResult = { removed: number; remaining: number };
export type RatchetCliArgs = { prune: boolean; unknown: string[] };

export type CollectTreeFilesOptions = {
  scanDirs: readonly string[];
  extensions: readonly string[];
  skipSegments: ReadonlySet<string>;
};

export type ParseBaselineOptions<T> = {
  baselinePath: string;
  allowedEntryFields?: readonly string[];
  parseEntry: (raw: Record<string, unknown>) => T;
  validateShape?: (entries: T[]) => string[];
};

export type ValidateBaselineShapeOptions<T extends BaselineEntryBase> = {
  baselinePath: string;
  compareEntries: (a: T, b: T) => number;
  formatOutOfOrder: (entry: T) => string;
  validateEntry?: (entry: T, label: string) => string[];
};

export type PruneBaselineOptions<T extends BaselineEntryBase> = {
  baselinePath: string;
  emptyPolicy: EmptyBaselinePolicy;
  parseBaseline: (text: string) => ParsedBaseline<T>;
  serializeBaseline: (entries: T[], note?: string) => string;
  entryKey: (entry: T) => string;
  collectInventory: () => T[];
};

export type RatchetCliConfig<TResult extends { violations: string[] }> = {
  label: string;
  scriptPath: string;
  args?: readonly string[];
  onPrune: () => string;
  check: () => TResult;
  formatFailure: (violationsCount: number) => string;
  formatSuccess: (result: TResult) => string;
};

/** Normalizes separators and dot segments into a POSIX-style relative path. */
export function normalizePath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
}

/** Deterministic code-unit string comparator. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Type guard for plain non-array JSON object records. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collects source files under `scanDirs` and root matching `extensions`. */
export function collectTreeFiles(
  root: string,
  options: CollectTreeFilesOptions,
): SourceFile[] {
  const files: SourceFile[] = [];
  const consider = (path: string) => {
    if (!options.extensions.some((ext) => path.toLowerCase().endsWith(ext))) {
      return;
    }
    if (path.split("/").some((segment) => options.skipSegments.has(segment))) {
      return;
    }
    files.push({ path, text: readFileSync(join(root, path), "utf8") });
  };
  for (const dir of options.scanDirs) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const rel of readdirSync(abs, { recursive: true })) {
      consider(`${dir}/${String(rel).replaceAll("\\", "/")}`);
    }
  }
  if (existsSync(root)) {
    for (const rel of readdirSync(root)) {
      consider(String(rel).replaceAll("\\", "/"));
    }
  }
  files.sort((a, b) => compareStrings(a.path, b.path));
  return files;
}

/** Parses and validates a version-1 baseline JSON envelope. */
export function parseBaselineEnvelope<T>(
  text: string,
  options: ParseBaselineOptions<T>,
): ParsedBaseline<T> {
  const { baselinePath, allowedEntryFields, parseEntry, validateShape } =
    options;
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error(`${baselinePath}: must be a JSON object`);
  }
  for (const key of Object.keys(parsed)) {
    if (!["version", "note", "entries"].includes(key)) {
      throw new Error(`${baselinePath}: unknown field "${key}"`);
    }
  }
  if (parsed.version !== 1) {
    throw new Error(`${baselinePath}: version must be 1`);
  }
  if (parsed.note !== undefined && typeof parsed.note !== "string") {
    throw new Error(`${baselinePath}: note must be a string`);
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`${baselinePath}: entries must be an array`);
  }
  const entries: T[] = [];
  for (const raw of parsed.entries) {
    if (!isRecord(raw)) {
      throw new Error(`${baselinePath}: every entry must be an object`);
    }
    if (allowedEntryFields) {
      for (const key of Object.keys(raw)) {
        if (!allowedEntryFields.includes(key)) {
          throw new Error(`${baselinePath}: entry has unknown field "${key}"`);
        }
      }
    }
    entries.push(parseEntry(raw));
  }
  if (validateShape) {
    const shape = validateShape(entries);
    if (shape.length > 0) throw new Error(shape.join("\n"));
  }
  return {
    note: typeof parsed.note === "string" ? parsed.note : undefined,
    entries,
  };
}

/** Serializes a version-1 baseline envelope as indented JSON with trailing newline. */
export function serializeBaseline<T>(entries: T[], note: string): string {
  return `${JSON.stringify({ version: 1, note, entries }, null, 2)}\n`;
}

/** Validates entry counts, paths, domain checks, and strict sort order. */
export function validateBaselineShape<T extends BaselineEntryBase>(
  baseline: readonly T[],
  options: ValidateBaselineShapeOptions<T>,
): string[] {
  const violations: string[] = [];
  let previous: T | undefined;
  for (const entry of baseline) {
    const label = `${options.baselinePath}: entry ${JSON.stringify(entry)}`;
    if (!Number.isInteger(entry.count) || entry.count < 1) {
      violations.push(`${label} must have a positive integer count`);
    }
    if (
      entry.path !== normalizePath(entry.path) ||
      entry.path.startsWith("../") ||
      entry.path === ""
    ) {
      violations.push(`${label} must have a normalized relative path`);
    }
    if (options.validateEntry) {
      violations.push(...options.validateEntry(entry, label));
    }
    if (previous && options.compareEntries(previous, entry) >= 0) {
      violations.push(options.formatOutOfOrder(entry));
    }
    previous = entry;
  }
  return violations;
}

/** Shrink-only baseline pruning with explicit empty-file policy. */
export function pruneBaseline<T extends BaselineEntryBase>(
  options: PruneBaselineOptions<T>,
): PruneBaselineResult {
  const { baselinePath, emptyPolicy } = options;
  if (emptyPolicy === "unlink" && !existsSync(baselinePath)) {
    return { removed: 0, remaining: 0 };
  }
  const baseline = options.parseBaseline(readFileSync(baselinePath, "utf8"));
  const actual = new Map(
    options
      .collectInventory()
      .map((entry) => [options.entryKey(entry), entry.count]),
  );
  const kept = baseline.entries
    .map((entry) => ({
      ...entry,
      count: Math.min(entry.count, actual.get(options.entryKey(entry)) ?? 0),
    }))
    .filter((entry) => entry.count > 0);
  const removed =
    baseline.entries.reduce((sum, e) => sum + e.count, 0) -
    kept.reduce((sum, e) => sum + e.count, 0);
  if (removed > 0) {
    if (kept.length === 0 && emptyPolicy === "unlink") {
      unlinkSync(baselinePath);
    } else {
      writeFileSync(
        baselinePath,
        options.serializeBaseline(kept, baseline.note),
      );
    }
  }
  return { removed, remaining: kept.length };
}

/** Parses `--prune-baseline` and collects any unrecognized CLI arguments. */
export function parseRatchetCliArgs(args: readonly string[]): RatchetCliArgs {
  return {
    prune: args.includes("--prune-baseline"),
    unknown: args.filter((arg) => arg !== "--prune-baseline"),
  };
}

/** Shared CLI driver for ratchet policy scripts. */
export function runRatchetCli<TResult extends { violations: string[] }>(
  config: RatchetCliConfig<TResult>,
): void {
  const { prune, unknown } = parseRatchetCliArgs(
    config.args ?? Bun.argv.slice(2),
  );
  if (unknown.length > 0) {
    console.error(
      `${config.label}: unknown argument(s) ${unknown.join(", ")} — usage: bun ${config.scriptPath} [--prune-baseline]`,
    );
    process.exit(2);
  }
  if (prune) {
    console.log(config.onPrune());
  }
  const result = config.check();
  for (const violation of result.violations) console.error(violation);
  if (result.violations.length > 0) {
    console.error(config.formatFailure(result.violations.length));
    process.exit(1);
  }
  console.log(config.formatSuccess(result));
}
