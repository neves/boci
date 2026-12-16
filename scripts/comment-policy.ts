// Comment evidence policy: a ratchet against new TypeScript implementation
// comments that assert a compatibility constraint or upstream quirk without
// checkable evidence. A comment group (adjacent standalone line comments,
// or one block comment) conforms when it carries at least one of: a
// resolvable ADR reference, a Parity: <case-id> reference naming a real
// case (ADR 0004), a precise versioned upstream symbol tied to reference
// behavior (a dotted pkg.module.Symbol plus its version, as in Click 8.4),
// or an external issue URL with a real host and a non-trivial path. Local
// references resolve offline against docs/adr/ and test/parity/cases/;
// URLs are syntax-checked only, never requested. Vague mentions ("Click
// does it this way", "see the ADR"), unversioned symbols, bare hosts and
// placeholder URLs are not evidence, and a broken ADR or Parity reference
// fails even beside valid evidence.
//
// Narrow exemptions, none of which covers a compiler or lint suppression
// directive: JSDoc documentation comments, a license header at the top of
// a file, required tool directives (triple-slash references, environment
// directives, formatter ignores), punctuation-only separators, shebangs,
// and files whose header carries a generated marker. Ordinary block
// comments are implementation comments. Markdown, CLI help text and
// generated artifacts are out of scope: only TypeScript-family source in
// the production, tooling and test trees is scanned, using the shared
// tokenizer so comment-shaped text in strings, template literals and
// regex literals is not a comment.
//
// Pre-existing nonconforming groups are inventoried in
// scripts/comment-policy-baseline.json by normalized path, normalized
// content and multiplicity (no line numbers). Verification never expands
// or regenerates that file: a new, extra or relocated group fails, and a
// stale entry fails too, so deleting old prose requires deleting or
// decrementing its entry in the same change, by hand or with
// `bun scripts/comment-policy.ts --prune-baseline`, which only shrinks
// the inventory (deleting the file when none remain).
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

/** Local references a comment may cite, resolved offline. */
export type EvidenceRefs = {
  /** Four-digit ADR numbers present under docs/adr/. */
  adrIds: ReadonlySet<string>;
  /** Parity case IDs present under test/parity/cases/. */
  parityIds: ReadonlySet<string>;
};

/** One nonconforming comment group, as inventoried and reported. */
export type NonconformingComment = {
  path: string;
  /** Normalized group content; part of the baseline identity. */
  comment: string;
  /** Reporting only; never part of the identity. */
  line: number;
  /** Why the group carries no acceptable evidence. */
  reason: string;
};

export type CommentBaselineEntry = {
  path: string;
  comment: string;
  count: number;
};

export const BASELINE_RELATIVE_PATH = "scripts/comment-policy-baseline.json";

const BASELINE_NOTE =
  "Reviewed pre-existing implementation comments without checkable " +
  "evidence. Entries are keyed by normalized path and normalized comment " +
  "content with a count; line numbers are not identity. When you delete " +
  "or rewrite a comment, delete or decrement its entry in the same change " +
  "(or run: bun scripts/comment-policy.ts --prune-baseline, which only " +
  "shrinks this file and deletes it when empty). Adding an entry needs " +
  "review; new comments should cite a resolvable ADR, a Parity: <case-id>, " +
  "a versioned upstream symbol or an external issue URL instead. Normal " +
  "verification never regenerates this file.";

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

const ALLOWED_EVIDENCE =
  "add checkable evidence: a resolvable ADR reference (ADR NNNN), " +
  "a Parity: <case-id> reference to a real case, a versioned upstream " +
  "symbol (pkg.module.Symbol with its version), or an external issue " +
  "URL with a real host and path";

const SUPPRESSION_LINE =
  /^(@(ts-ignore|ts-nocheck|ts-expect-error)(?![\w-])|(eslint|oxlint)-(disable-next-line|disable-line|disable)(?![\w-])|biome-ignore(?![\w-])|deno-lint-ignore(?![\w-]))/;
const REQUIRED_DIRECTIVE =
  /^(\/\s*<reference\s|@?(eslint-env|oxlint-env)\b|@(vitest-environment|jest-environment|license|preserve)\b|prettier-ignore$|@bun$)/;
const ADR_REFERENCE = /\bADR[ -]?(\d{1,4})\b/gi;
const ADR_PATH_REFERENCE = /\bdocs\/adr\/(\d{4})-/g;
const PARITY_REFERENCES = [
  /\bparity(?:\s+cases?)?\s*:\s*`([a-z0-9][a-z0-9_-]*)`/gi,
  /\bparity(?:\s+cases?)?\s*:\s*([a-z0-9]+(?:[-_][a-z0-9]+)+)/gi,
  /\bparity\s+cases?\s+`([a-z0-9][a-z0-9_-]*)`/gi,
  /\bparity\s+cases?\s+([a-z0-9]+(?:[-_][a-z0-9]+)+)/gi,
];
const URL_CANDIDATE = /https?:\/\/[^\s<>()[\]{}"']+/gi;
const UPSTREAM_SYMBOL = /\b[a-z][a-z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*){2,}\b/;
const UPSTREAM_VERSION =
  /\b(?:[Cc]lick|oci-cli|oci|Python|CPython|Bun|Node(?:\.js)?)\s*(?:==|@|v)?\s*\d+\.\d+(?:\.\d+)?\b/;
const SYMBOL_VERSION =
  /\b[a-z][a-z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*){2,}\s*\(\d+\.\d+(?:\.\d+)?\)/;

type CommentGroup = {
  kind: "line" | "block";
  comments: SourceComment[];
  line: number;
  endLine: number;
  start: number;
  standalone: boolean;
  text: string;
};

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

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function entryKey(entry: { path: string; comment: string }): string {
  return `${entry.path}\0${entry.comment}`;
}

function compareEntries(
  a: CommentBaselineEntry,
  b: CommentBaselineEntry,
): number {
  return compareStrings(a.path, b.path) || compareStrings(a.comment, b.comment);
}

function normalizedCommentText(comment: SourceComment): string {
  return collapse(
    comment.text
      .split("\n")
      .map((line) => line.replace(/^\s*\*?\s?/, ""))
      .join("\n"),
  );
}

function groupComments(file: SourceFile): CommentGroup[] {
  const groups: CommentGroup[] = [];
  for (const comment of scanSourceComments(file.text)) {
    const lineStart = file.text.lastIndexOf("\n", comment.start - 1) + 1;
    const standalone = file.text.slice(lineStart, comment.start).trim() === "";
    const previous = groups[groups.length - 1];
    if (
      previous &&
      previous.kind === "line" &&
      comment.kind === "line" &&
      previous.standalone &&
      standalone &&
      comment.line === previous.endLine + 1
    ) {
      previous.comments.push(comment);
      previous.endLine = comment.endLine;
      previous.text = collapse(
        `${previous.text} ${normalizedCommentText(comment)}`,
      );
      continue;
    }
    groups.push({
      kind: comment.kind,
      comments: [comment],
      line: comment.line,
      endLine: comment.endLine,
      start: comment.start,
      standalone,
      text: normalizedCommentText(comment),
    });
  }
  return groups;
}

function hasSuppressionDirective(group: CommentGroup): boolean {
  for (const comment of group.comments) {
    for (const rawLine of comment.text.split("\n")) {
      const line = rawLine.replace(/^\s*\*?\s*/, "");
      if (SUPPRESSION_LINE.test(line)) return true;
    }
  }
  return false;
}

function isDocumentationComment(group: CommentGroup): boolean {
  if (group.kind !== "block" || group.comments.length !== 1) return false;
  const inner = group.comments[0]!.text;
  return inner.startsWith("*") && !inner.startsWith("**");
}

function isBeforeAnyCode(file: SourceFile, group: CommentGroup): boolean {
  return (
    file.text
      .slice(0, group.start)
      .replace(/^#![^\n]*/, "")
      .trim() === ""
  );
}

function isLicenseHeader(
  file: SourceFile,
  group: CommentGroup,
  first: boolean,
): boolean {
  if (!first || !isBeforeAnyCode(file, group)) return false;
  if (/SPDX-License-Identifier:/.test(group.text)) return true;
  return (
    /(Copyright|©)/.test(group.text) &&
    /\b(License|Licensed|SPDX)\b/.test(group.text)
  );
}

function isGeneratedFile(file: SourceFile, groups: CommentGroup[]): boolean {
  const first = groups[0];
  if (!first || !isBeforeAnyCode(file, first)) return false;
  return (
    /^@generated\b/.test(first.text) ||
    /^Code generated\b.*\bDO NOT EDIT\b/.test(first.text)
  );
}

function isExempt(
  file: SourceFile,
  group: CommentGroup,
  first: boolean,
): boolean {
  if (hasSuppressionDirective(group)) return false;
  if (!/[A-Za-z0-9]/.test(group.text)) return true;
  if (isDocumentationComment(group)) return true;
  if (isLicenseHeader(file, group, first)) return true;
  return REQUIRED_DIRECTIVE.test(group.text);
}

function isIssueUrl(candidate: string): boolean {
  let url: URL;
  try {
    url = new URL(candidate.replace(/[.,;:!?]+$/, ""));
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (!host.includes(".")) return false;
  if (
    host === "localhost" ||
    host.startsWith("example.") ||
    host.endsWith(".example") ||
    host.endsWith(".invalid") ||
    host.endsWith(".test") ||
    host.includes("placeholder")
  ) {
    return false;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  return !segments.some((segment) =>
    /^(todo|placeholder|xxx+|\.\.\.)$/i.test(segment),
  );
}

function evaluateEvidence(
  text: string,
  refs: EvidenceRefs,
): { ok: boolean; broken: string[] } {
  const broken: string[] = [];
  let evidence = false;

  const adrNumbers = new Set<string>();
  for (const match of text.matchAll(ADR_REFERENCE)) {
    adrNumbers.add(match[1]!.padStart(4, "0"));
  }
  for (const match of text.matchAll(ADR_PATH_REFERENCE)) {
    adrNumbers.add(match[1]!);
  }
  for (const number of adrNumbers) {
    if (refs.adrIds.has(number)) evidence = true;
    else broken.push(`ADR ${number} does not resolve to a file in docs/adr/`);
  }

  const parityIds = new Set<string>();
  for (const pattern of PARITY_REFERENCES) {
    for (const match of text.matchAll(pattern)) parityIds.add(match[1]!);
  }
  for (const id of parityIds) {
    if (refs.parityIds.has(id)) evidence = true;
    else {
      broken.push(
        `Parity: ${id} does not resolve to a case in test/parity/cases/`,
      );
    }
  }

  for (const match of text.matchAll(URL_CANDIDATE)) {
    if (isIssueUrl(match[0])) evidence = true;
  }

  if (
    (UPSTREAM_SYMBOL.test(text) && UPSTREAM_VERSION.test(text)) ||
    SYMBOL_VERSION.test(text)
  ) {
    evidence = true;
  }

  return { ok: evidence && broken.length === 0, broken };
}

/** Every implementation comment group in one file that lacks evidence. */
export function scanNonconformingComments(
  file: SourceFile,
  refs: EvidenceRefs,
): NonconformingComment[] {
  const path = normalizePath(file.path);
  const groups = groupComments(file);
  if (isGeneratedFile(file, groups)) return [];
  const found: NonconformingComment[] = [];
  groups.forEach((group, index) => {
    if (isExempt(file, group, index === 0)) return;
    const { ok, broken } = evaluateEvidence(group.text, refs);
    if (ok) return;
    found.push({
      path,
      comment: group.text,
      line: group.line,
      reason:
        broken.length > 0
          ? `broken local reference (${broken.join("; ")})`
          : "no checkable evidence for this implementation comment",
    });
  });
  return found;
}

/** Deterministic inventory of the nonconforming groups in `files`. */
export function inventoryCommentBaseline(
  files: SourceFile[],
  refs: EvidenceRefs,
): CommentBaselineEntry[] {
  const byKey = new Map<string, CommentBaselineEntry>();
  for (const file of files) {
    for (const comment of scanNonconformingComments(file, refs)) {
      const key = entryKey(comment);
      const existing = byKey.get(key);
      if (existing) existing.count++;
      else {
        byKey.set(key, {
          path: comment.path,
          comment: comment.comment,
          count: 1,
        });
      }
    }
  }
  return [...byKey.values()].sort(compareEntries);
}

function baselineShapeViolations(baseline: CommentBaselineEntry[]): string[] {
  const violations: string[] = [];
  let previous: CommentBaselineEntry | undefined;
  for (const entry of baseline) {
    const label = `${BASELINE_RELATIVE_PATH}: entry ${JSON.stringify(entry)}`;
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
    if (entry.comment === "" || entry.comment !== collapse(entry.comment)) {
      violations.push(`${label} must record normalized comment content`);
    }
    if (previous && compareEntries(previous, entry) >= 0) {
      violations.push(
        `${BASELINE_RELATIVE_PATH}: entries must be sorted by path and ` +
          `comment with no duplicates (out of order at ${entry.path})`,
      );
    }
    previous = entry;
  }
  return violations;
}

/**
 * Compares the nonconforming groups in `files` with the reviewed
 * baseline. New, extra or relocated groups and stale entries are
 * violations; identical identity is interchangeable only up to its
 * recorded multiplicity. The baseline is never modified here.
 */
export function checkCommentPolicy(
  files: SourceFile[],
  baseline: CommentBaselineEntry[],
  refs: EvidenceRefs,
): string[] {
  const shape = baselineShapeViolations(baseline);
  if (shape.length > 0) return shape;

  const violations: string[] = [];
  const occurrences = new Map<string, NonconformingComment[]>();
  for (const file of files) {
    for (const comment of scanNonconformingComments(file, refs)) {
      const key = entryKey(comment);
      const list = occurrences.get(key) ?? [];
      list.push(comment);
      occurrences.set(key, list);
    }
  }
  const budgeted = new Map(baseline.map((entry) => [entryKey(entry), entry]));
  const inventory = [...occurrences.values()]
    .map((list) => ({
      path: list[0]!.path,
      comment: list[0]!.comment,
      count: list.length,
    }))
    .sort(compareEntries);

  for (const entry of inventory) {
    const allowed = budgeted.get(entryKey(entry))?.count ?? 0;
    if (entry.count <= allowed) continue;
    const excess = (occurrences.get(entryKey(entry)) ?? []).slice(allowed);
    for (const comment of excess) {
      violations.push(
        `${comment.path}:${comment.line}: ${comment.reason}: ` +
          `"${comment.comment}" (found ${entry.count}, baseline ` +
          `${allowed}) — ${ALLOWED_EVIDENCE}, or delete the comment; ` +
          "only a reviewed legacy entry may be added to " +
          BASELINE_RELATIVE_PATH,
      );
    }
  }
  for (const entry of baseline) {
    const found = occurrences.get(entryKey(entry))?.length ?? 0;
    if (found >= entry.count) continue;
    violations.push(
      `${entry.path}: stale baseline entry: "${entry.comment}" ` +
        `(baseline ${entry.count}, found ${found}) — the comment is ` +
        "gone or rewritten, so delete or decrement this entry in " +
        `${BASELINE_RELATIVE_PATH} in the same change ` +
        "(or run: bun scripts/comment-policy.ts --prune-baseline)",
    );
  }
  return violations;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses and shape-checks the checked-in baseline. Throws on bad input. */
export function parseCommentBaseline(text: string): {
  note?: string;
  entries: CommentBaselineEntry[];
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
  const entries: CommentBaselineEntry[] = [];
  for (const raw of parsed.entries) {
    if (!isRecord(raw)) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: every entry must be an object`,
      );
    }
    for (const key of Object.keys(raw)) {
      if (!["path", "comment", "count"].includes(key)) {
        throw new Error(
          `${BASELINE_RELATIVE_PATH}: entry has unknown field "${key}"`,
        );
      }
    }
    if (
      typeof raw.path !== "string" ||
      typeof raw.comment !== "string" ||
      typeof raw.count !== "number"
    ) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: entries need string path/comment and numeric count`,
      );
    }
    entries.push({ path: raw.path, comment: raw.comment, count: raw.count });
  }
  const shape = baselineShapeViolations(entries);
  if (shape.length > 0) throw new Error(shape.join("\n"));
  return {
    note: typeof parsed.note === "string" ? parsed.note : undefined,
    entries,
  };
}

export function serializeCommentBaseline(
  entries: CommentBaselineEntry[],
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

/** ADR numbers and Parity case IDs present in the tree, read offline. */
export function collectEvidenceRefs(root: string): EvidenceRefs {
  const adrIds = new Set<string>();
  const adrDir = join(root, "docs/adr");
  if (existsSync(adrDir)) {
    for (const name of readdirSync(adrDir)) {
      const match = /^(\d{4})-/.exec(String(name));
      if (match) adrIds.add(match[1]!);
    }
  }
  const parityIds = new Set<string>();
  const casesDir = join(root, "test/parity/cases");
  if (existsSync(casesDir)) {
    for (const name of readdirSync(casesDir)) {
      if (!String(name).endsWith(".json")) continue;
      const parsed: unknown = JSON.parse(
        readFileSync(join(casesDir, String(name)), "utf8"),
      );
      const cases = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of cases) {
        if (isRecord(entry) && typeof entry.id === "string") {
          parityIds.add(entry.id);
        }
      }
    }
  }
  return { adrIds, parityIds };
}

/** Checks the actual tree under `root` against its checked-in baseline. */
export function checkCommentPolicyTree(root: string): {
  violations: string[];
  scannedFiles: number;
  nonconforming: number;
  inventory: CommentBaselineEntry[];
} {
  const files = collectTreeFiles(root);
  let refs: EvidenceRefs;
  try {
    refs = collectEvidenceRefs(root);
  } catch (error) {
    return {
      violations: [
        `comment evidence: local references cannot be collected offline (${error instanceof Error ? error.message : String(error)})`,
      ],
      scannedFiles: files.length,
      nonconforming: 0,
      inventory: [],
    };
  }
  const inventory = inventoryCommentBaseline(files, refs);
  const nonconforming = inventory.reduce((sum, entry) => sum + entry.count, 0);
  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  if (!existsSync(baselinePath)) {
    return {
      violations: checkCommentPolicy(files, [], refs),
      scannedFiles: files.length,
      nonconforming,
      inventory,
    };
  }
  let baseline: CommentBaselineEntry[];
  try {
    baseline = parseCommentBaseline(readFileSync(baselinePath, "utf8")).entries;
  } catch (error) {
    return {
      violations: [
        `${BASELINE_RELATIVE_PATH}: cannot be read as a version 1 baseline (${error instanceof Error ? error.message : String(error)})`,
      ],
      scannedFiles: files.length,
      nonconforming,
      inventory,
    };
  }
  const violations = checkCommentPolicy(files, baseline, refs);
  if (baseline.length === 0) {
    violations.push(
      `${BASELINE_RELATIVE_PATH}: empty baseline — with no legacy ` +
        "comments left, delete the file instead of keeping an empty inventory",
    );
  }
  return { violations, scannedFiles: files.length, nonconforming, inventory };
}

/**
 * Shrink-only baseline maintenance: entries are capped at what the tree
 * still contains, so pruning can never budget a new comment. Deletes the
 * baseline file when no legacy comments remain. Returns the number of
 * stale occurrences removed.
 */
export function pruneCommentBaseline(root: string): number {
  const baselinePath = join(root, BASELINE_RELATIVE_PATH);
  if (!existsSync(baselinePath)) return 0;
  const baseline = parseCommentBaseline(readFileSync(baselinePath, "utf8"));
  const actual = new Map(
    inventoryCommentBaseline(
      collectTreeFiles(root),
      collectEvidenceRefs(root),
    ).map((entry) => [entryKey(entry), entry.count]),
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
        serializeCommentBaseline(kept, baseline.note),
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
      `comment-policy: unknown argument(s) ${unknown.join(", ")} — usage: bun scripts/comment-policy.ts [--prune-baseline]`,
    );
    process.exit(2);
  }
  if (prune) {
    const removed = pruneCommentBaseline(root);
    console.log(
      `comment-policy: pruned ${removed} stale baseline occurrence(s)`,
    );
  }
  const { violations, scannedFiles, nonconforming } =
    checkCommentPolicyTree(root);
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `comment-policy: ${violations.length} violation(s) — new implementation comments need checkable evidence; see ${BASELINE_RELATIVE_PATH}`,
    );
    process.exit(1);
  }
  console.log(
    `comment-policy: ${nonconforming} reviewed legacy comment(s) match the baseline across ${scannedFiles} scanned file(s); no new unsupported prose`,
  );
}
