// Suppression policy: a ratchet against new compiler and linter bypass
// directives in production, tooling and test source. The banned spellings
// are the ones the configured tools actually honor (verified against the
// pinned Bun canary): the TypeScript directives at-ts-ignore and
// at-ts-nocheck (written with a leading @ in source), and the disable
// family (plain, -next-line and -line, eslint- or oxlint-prefixed) that
// `bun lint` recognizes; biome/deno spellings are inert here and are
// not policed. File-wide directives count exactly like inline ones.
//
// Existing reviewed occurrences are inventoried in
// scripts/suppressions-baseline.json, keyed by normalized path, the full
// normalized directive (including its rule list) and stable local context
// (the adjacent code line, no line numbers) with occurrence multiplicity.
// `bun run verify` runs this script on every invocation, without needing a
// Git base: a new, extra, widened or relocated directive fails even when
// the total count stays flat, and a stale baseline entry fails too, so
// removing a directive requires removing its exemption in the same change.
// When no exceptions remain there is no baseline file at all: an empty one
// is itself a violation.
//
// The one permitted suppression is an at-ts-expect-error directive inside a
// negative type fixture (test/type-fixtures/), with an explanatory reason
// on the same line. Fixtures are part of the tsconfig program, so
// `bun check` verifies the diagnostic is real: a stale expected error
// fails with TS2578. Expected errors are never baseline entries, and the
// same directive anywhere else (or without a reason) always fails.
//
// Removing an entry: delete the directive, then either delete/decrement
// its baseline entry by hand or run
// `bun scripts/suppressions.ts --prune-baseline`, which only shrinks the
// inventory to match directives that are already gone (deleting the file
// when none remain) — it never adds an entry. Normal checks never
// regenerate the baseline. Adding an entry (a genuinely unavoidable new
// directive) is a manual edit and its diff needs review, exactly like the
// directive itself.
//
// The scan classifies real comment tokens from the shared tokenizer in
// scripts/runtime-dependencies.ts: directive-shaped text inside strings,
// template literals, regex literals or prose comments is not a directive.
// A directive must start a comment line (leading whitespace and JSDoc
// asterisks aside), including inside multiline block comments, which the
// linter honors even where the compiler would not.
import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  scanSourceComments,
  type SourceComment,
  type SourceFile,
} from "./runtime-dependencies.ts";

export type Suppression = {
  path: string;
  /** Full normalized directive, e.g. "eslint-disable-next-line no-console". */
  directive: string;
  /** Normalized adjacent code line; part of the identity. */
  context: string;
  /** Reporting only; never part of the identity. */
  line: number;
};

export type SuppressionBaselineEntry = {
  path: string;
  directive: string;
  context: string;
  count: number;
};

export const BASELINE_RELATIVE_PATH = "scripts/suppressions-baseline.json";
export const NEGATIVE_FIXTURE_DIR = "test/type-fixtures/";

const BASELINE_NOTE =
  "Reviewed existing compiler/lint suppression directives. Entries are " +
  "keyed by path, full normalized directive and adjacent code context " +
  "with a count; line numbers are not identity. When you delete a " +
  "directive, delete or decrement its entry in the same change (or run: " +
  "bun scripts/suppressions.ts --prune-baseline, which only shrinks this " +
  "file and deletes it when empty). Adding an entry needs review. Normal " +
  "verification never regenerates this file.";

// Production, tooling and test trees, plus the npm launcher. Generated
// output (dist/, .build/, node_modules/) is outside these trees and is
// never inventoried.
const SCAN_DIRS = ["src", "scripts", "test", "bench", "npm"];
const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
const SKIP_SEGMENTS = new Set(["node_modules", "dist", ".build"]);

const TS_DIRECTIVE =
  /^@(ts-ignore|ts-nocheck|ts-expect-error)(?![\w-])\s*(.*)$/;
const LINT_DIRECTIVE =
  /^(eslint|oxlint)-(disable-next-line|disable-line|disable)(?![\w-])\s*(.*)$/;

function normalizePath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function entryKey(entry: {
  path: string;
  directive: string;
  context: string;
}): string {
  return `${entry.path}\0${entry.directive}\0${entry.context}`;
}

function compareEntries(
  a: SuppressionBaselineEntry,
  b: SuppressionBaselineEntry,
): number {
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.directive, b.directive) ||
    compareStrings(a.context, b.context)
  );
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isExpectError(directive: string): boolean {
  return directive.startsWith("@ts-expect-error");
}

/** The explanatory reason after an expected-error directive, if any. */
function expectErrorReason(directive: string): string {
  return directive
    .slice("@ts-expect-error".length)
    .replace(/^\s*(?::|--|-)?\s*/, "")
    .trim();
}

function hasExplanatoryReason(directive: string): boolean {
  const reason = expectErrorReason(directive);
  return /[A-Za-z]/.test(reason) && reason.split(/\s+/).length >= 2;
}

/**
 * Stable local context: code sharing the directive's line (a trailing
 * disable-line), else the next non-empty line (what next-line and
 * file-wide directives guard), else the previous non-empty line.
 */
function contextFor(text: string, comment: SourceComment): string {
  const lines = text.split("\n");
  const lineStart = text.lastIndexOf("\n", comment.start - 1) + 1;
  const before = collapse(text.slice(lineStart, comment.start));
  if (before) return before.slice(0, 200);
  for (let i = comment.endLine; i < lines.length; i++) {
    const next = collapse(lines[i]!);
    if (next) return next.slice(0, 200);
  }
  for (let i = comment.line - 2; i >= 0; i--) {
    const previous = collapse(lines[i]!);
    if (previous) return previous.slice(0, 200);
  }
  return "";
}

/** Every suppression directive in one source file, in source order. */
export function scanSuppressions(file: SourceFile): Suppression[] {
  const path = normalizePath(file.path);
  const found: Suppression[] = [];
  for (const comment of scanSourceComments(file.text)) {
    const innerLines = comment.text.split("\n");
    for (let offset = 0; offset < innerLines.length; offset++) {
      // A directive starts its comment line, past leading whitespace and
      // JSDoc asterisks; prose mentioning one later in the line is not a
      // directive (and neither tool would honor it).
      const line = innerLines[offset]!.replace(/^\s*\*?\s*/, "");
      const ts = TS_DIRECTIVE.exec(line);
      const lint = ts ? null : LINT_DIRECTIVE.exec(line);
      let directive: string | undefined;
      if (ts) {
        const rest = collapse(ts[2]!);
        directive = `@${ts[1]}${rest ? ` ${rest}` : ""}`;
      } else if (lint) {
        // Identity is the directive plus its rule list; a trailing
        // "-- description" is explanation, not scope, so editing it does
        // not churn the baseline. Widening the rules does.
        const rules = collapse(lint[3]!.split(/\s--\s|\s--$/)[0]!);
        directive = `${lint[1]}-${lint[2]}${rules ? ` ${rules}` : ""}`;
      }
      if (!directive) continue;
      found.push({
        path,
        directive,
        context: contextFor(file.text, comment),
        line: comment.line + offset,
      });
    }
  }
  return found;
}

/**
 * Deterministic inventory of the baselineable directives in `files`.
 * Expected errors are policy-checked, never inventoried.
 */
export function inventorySuppressions(
  files: SourceFile[],
): SuppressionBaselineEntry[] {
  const byKey = new Map<string, SuppressionBaselineEntry>();
  for (const file of files) {
    for (const suppression of scanSuppressions(file)) {
      if (isExpectError(suppression.directive)) continue;
      const key = entryKey(suppression);
      const existing = byKey.get(key);
      if (existing) existing.count++;
      else {
        byKey.set(key, {
          path: suppression.path,
          directive: suppression.directive,
          context: suppression.context,
          count: 1,
        });
      }
    }
  }
  return [...byKey.values()].sort(compareEntries);
}

function isBaselineableDirective(directive: string): boolean {
  return (
    /^@(ts-ignore|ts-nocheck)(?![\w-])/.test(directive) ||
    LINT_DIRECTIVE.test(directive)
  );
}

function baselineShapeViolations(
  baseline: SuppressionBaselineEntry[],
): string[] {
  const violations: string[] = [];
  let previous: SuppressionBaselineEntry | undefined;
  for (const entry of baseline) {
    const label = `${BASELINE_RELATIVE_PATH}: entry ${JSON.stringify(entry)}`;
    if (!isBaselineableDirective(entry.directive)) {
      violations.push(`${label} is not a baselineable directive`);
    }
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
    if (entry.context.trim() === "") {
      violations.push(`${label} must record its local context`);
    }
    if (previous && compareEntries(previous, entry) >= 0) {
      violations.push(
        `${BASELINE_RELATIVE_PATH}: entries must be sorted by path, directive and context with no duplicates (out of order at ${entry.path} ${entry.directive})`,
      );
    }
    previous = entry;
  }
  return violations;
}

/**
 * Compares the directives in `files` with the reviewed baseline and the
 * expected-error policy. New, extra, widened or relocated directives and
 * stale entries are violations; identical identity is interchangeable
 * only up to its recorded multiplicity.
 */
export function checkSuppressions(
  files: SourceFile[],
  baseline: SuppressionBaselineEntry[],
): string[] {
  const shape = baselineShapeViolations(baseline);
  if (shape.length > 0) return shape;

  const violations: string[] = [];
  const occurrences = new Map<string, Suppression[]>();
  for (const file of files) {
    for (const suppression of scanSuppressions(file)) {
      if (isExpectError(suppression.directive)) {
        if (!suppression.path.startsWith(NEGATIVE_FIXTURE_DIR)) {
          violations.push(
            `${suppression.path}:${suppression.line}: @ts-expect-error is ` +
              `only permitted in negative type fixtures under ` +
              `${NEGATIVE_FIXTURE_DIR} — fix the type error instead of ` +
              "suppressing it",
          );
        } else if (!hasExplanatoryReason(suppression.directive)) {
          violations.push(
            `${suppression.path}:${suppression.line}: @ts-expect-error in ` +
              "a negative type fixture needs an explanatory reason on " +
              "the same line naming the diagnostic it guards",
          );
        }
        continue;
      }
      const key = entryKey(suppression);
      const list = occurrences.get(key) ?? [];
      list.push(suppression);
      occurrences.set(key, list);
    }
  }
  const budgeted = new Map(baseline.map((entry) => [entryKey(entry), entry]));

  for (const entry of inventorySuppressions(files)) {
    const allowed = budgeted.get(entryKey(entry))?.count ?? 0;
    if (entry.count <= allowed) continue;
    const excess = (occurrences.get(entryKey(entry)) ?? []).slice(allowed);
    const lines = excess.map((s) => `${s.path}:${s.line}`).join(", ");
    violations.push(
      `${lines}: new suppression directive (${entry.directive}) not in ` +
        `the baseline: \`${entry.context}\` (found ${entry.count}, ` +
        `baseline ${allowed}) — remove the directive and fix the ` +
        "diagnostic; only if it is genuinely unavoidable, add a " +
        `reviewed entry to ${BASELINE_RELATIVE_PATH}`,
    );
  }
  for (const entry of baseline) {
    const found = occurrences.get(entryKey(entry))?.length ?? 0;
    if (found >= entry.count) continue;
    violations.push(
      `${entry.path}: stale baseline entry (${entry.directive}): ` +
        `\`${entry.context}\` (baseline ${entry.count}, found ${found}) — ` +
        "the directive is gone or moved, so delete or decrement this " +
        `entry in ${BASELINE_RELATIVE_PATH} in the same change ` +
        "(or run: bun scripts/suppressions.ts --prune-baseline)",
    );
  }
  return violations;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses and shape-checks the checked-in baseline. Throws on bad input. */
export function parseSuppressionBaseline(text: string): {
  note?: string;
  entries: SuppressionBaselineEntry[];
} {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) {
    throw new Error(`${BASELINE_RELATIVE_PATH}: must be a JSON object`);
  }
  for (const key of Object.keys(parsed)) {
    if (!["version", "note", "entries"].includes(key)) {
      throw new Error(`${BASELINE_RELATIVE_PATH}: unknown field "${key}"`);
    }
  }
  if (parsed.version !== 1) {
    throw new Error(`${BASELINE_RELATIVE_PATH}: version must be 1`);
  }
  if (parsed.note !== undefined && typeof parsed.note !== "string") {
    throw new Error(`${BASELINE_RELATIVE_PATH}: note must be a string`);
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`${BASELINE_RELATIVE_PATH}: entries must be an array`);
  }
  const entries: SuppressionBaselineEntry[] = [];
  for (const raw of parsed.entries) {
    if (!isRecord(raw)) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: every entry must be an object`,
      );
    }
    for (const key of Object.keys(raw)) {
      if (!["path", "directive", "context", "count"].includes(key)) {
        throw new Error(
          `${BASELINE_RELATIVE_PATH}: entry has unknown field "${key}"`,
        );
      }
    }
    if (
      typeof raw.path !== "string" ||
      typeof raw.directive !== "string" ||
      typeof raw.context !== "string" ||
      typeof raw.count !== "number"
    ) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: entries need string path/directive/context and numeric count`,
      );
    }
    entries.push({
      path: raw.path,
      directive: raw.directive,
      context: raw.context,
      count: raw.count,
    });
  }
  const shape = baselineShapeViolations(entries);
  if (shape.length > 0) throw new Error(shape.join("\n"));
  return {
    note: typeof parsed.note === "string" ? parsed.note : undefined,
    entries,
  };
}

export function serializeSuppressionBaseline(
  entries: SuppressionBaselineEntry[],
  note: string = BASELINE_NOTE,
): string {
  return `${JSON.stringify({ version: 1, note, entries }, null, 2)}\n`;
}

function collectTreeFiles(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  const consider = (path: string) => {
    if (!SOURCE_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext))) {
      return;
    }
    if (path.split("/").some((segment) => SKIP_SEGMENTS.has(segment))) return;
    files.push({ path, text: readFileSync(join(root, path), "utf8") });
  };
  for (const dir of SCAN_DIRS) {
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

/** Checks the actual tree under `root` against its checked-in baseline. */
export function checkSuppressionTree(root: string): {
  violations: string[];
  scannedFiles: number;
  suppressions: number;
  inventory: SuppressionBaselineEntry[];
} {
  const files = collectTreeFiles(root);
  const inventory = inventorySuppressions(files);
  const suppressions = inventory.reduce((sum, entry) => sum + entry.count, 0);
  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  if (!existsSync(baselinePath)) {
    // No exceptions, no baseline file: anything found is new.
    return {
      violations: checkSuppressions(files, []),
      scannedFiles: files.length,
      suppressions,
      inventory,
    };
  }
  let baseline: SuppressionBaselineEntry[];
  try {
    baseline = parseSuppressionBaseline(
      readFileSync(baselinePath, "utf8"),
    ).entries;
  } catch (error) {
    return {
      violations: [
        `${BASELINE_RELATIVE_PATH}: cannot be read as a version 1 baseline (${error instanceof Error ? error.message : String(error)})`,
      ],
      scannedFiles: files.length,
      suppressions,
      inventory,
    };
  }
  const violations = checkSuppressions(files, baseline);
  if (baseline.length === 0) {
    violations.push(
      `${BASELINE_RELATIVE_PATH}: empty baseline — with no exceptions ` +
        "left, delete the file instead of keeping an empty inventory",
    );
  }
  return { violations, scannedFiles: files.length, suppressions, inventory };
}

/**
 * Shrink-only baseline maintenance: entries are capped at what the tree
 * still contains, so pruning can never budget a new directive. Deletes
 * the baseline file when no exceptions remain. Returns the number of
 * stale occurrences removed.
 */
export function pruneSuppressionBaseline(root: string): number {
  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  if (!existsSync(baselinePath)) return 0;
  const baseline = parseSuppressionBaseline(readFileSync(baselinePath, "utf8"));
  const actual = new Map(
    inventorySuppressions(collectTreeFiles(root)).map((entry) => [
      entryKey(entry),
      entry.count,
    ]),
  );
  const kept = baseline.entries
    .map((entry) => ({
      ...entry,
      count: Math.min(entry.count, actual.get(entryKey(entry)) ?? 0),
    }))
    .filter((entry) => entry.count > 0);
  const removed =
    baseline.entries.reduce((sum, e) => sum + e.count, 0) -
    kept.reduce((sum, e) => sum + e.count, 0);
  if (removed > 0) {
    if (kept.length === 0) unlinkSync(baselinePath);
    else {
      writeFileSync(
        baselinePath,
        serializeSuppressionBaseline(kept, baseline.note),
      );
    }
  }
  return removed;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const args = Bun.argv.slice(2);
  const prune = args.includes("--prune-baseline");
  const unknown = args.filter((arg) => arg !== "--prune-baseline");
  if (unknown.length > 0) {
    console.error(
      `suppressions: unknown argument(s) ${unknown.join(", ")} — usage: bun scripts/suppressions.ts [--prune-baseline]`,
    );
    process.exit(2);
  }
  if (prune) {
    const removed = pruneSuppressionBaseline(root);
    console.log(`suppressions: pruned ${removed} stale baseline occurrence(s)`);
  }
  const { violations, scannedFiles, suppressions } = checkSuppressionTree(root);
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `suppressions: ${violations.length} violation(s) — new compiler/lint bypass directives are not budgeted; see ${BASELINE_RELATIVE_PATH}`,
    );
    process.exit(1);
  }
  console.log(
    `suppressions: ${suppressions} reviewed occurrence(s) match the baseline across ${scannedFiles} scanned file(s); no new bypass directives`,
  );
}
