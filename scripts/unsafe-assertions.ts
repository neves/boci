// Unsafe assertion budget: a ratchet against new `as any` / `as never`
// (and angle-bracket `<any>x` / `<never>x`) casts in production, tooling
// and test TypeScript. Existing reviewed occurrences are inventoried in
// scripts/unsafe-assertions-baseline.json, keyed by normalized path, rule
// and stable local syntax (a normalized token window around the cast, no
// line numbers) with occurrence multiplicity. `bun run verify` runs this
// script on every invocation, without needing a Git base: a new, extra or
// relocated cast fails even when the total count stays flat, and a stale
// baseline entry fails too, so removing a cast requires removing its
// exemption in the same change.
//
// Removing an entry: delete the cast, then either delete/decrement its
// baseline entry by hand or run
// `bun scripts/unsafe-assertions.ts --prune-baseline`, which only shrinks
// the inventory to match casts that are already gone — it never adds an
// entry. Normal checks never regenerate the baseline. Adding an entry (a
// genuinely unavoidable new cast) is a manual edit and its diff needs
// review, exactly like the cast itself.
//
// The scan is syntax-aware, sharing the tokenizer in
// scripts/runtime-dependencies.ts: comments, strings, template-literal
// text and regex literals are not code, so display text mentioning a cast
// is not a violation. Declaration types (`let x: any`, `(): never`,
// `Promise<never>`), import/export aliases (`{ helper as any }`), mapped
// type key remapping (`[K in T as never]`) and type member names
// (`{ any: string }`) are not assertions and are ignored. An assertion
// whose type mentions any/never anywhere (`as any[]`, `as Array<never>`,
// `as Record<string, any>`) counts, so wrapping does not evade the budget.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  tokenizeSource,
  type SourceFile,
  type SourceToken,
} from "./runtime-dependencies.ts";

export type UnsafeAssertionRule =
  "as-any" | "as-never" | "angle-any" | "angle-never";

export type UnsafeAssertion = {
  path: string;
  rule: UnsafeAssertionRule;
  /** Normalized local syntax around the cast; part of the identity. */
  context: string;
  /** Reporting only; never part of the identity. */
  line: number;
};

export type UnsafeAssertionBaselineEntry = {
  path: string;
  rule: UnsafeAssertionRule;
  context: string;
  count: number;
};

export const BASELINE_RELATIVE_PATH = "scripts/unsafe-assertions-baseline.json";

const BASELINE_NOTE =
  "Reviewed existing unsafe assertions (as any / as never / angle-bracket). " +
  "Entries are keyed by path, rule and normalized local syntax with a count; " +
  "line numbers are not identity. When you delete a cast, delete or decrement " +
  "its entry in the same change (or run: bun scripts/unsafe-assertions.ts " +
  "--prune-baseline, which only shrinks this file). Adding an entry needs " +
  "review. Normal verification never regenerates this file.";

const RULES: UnsafeAssertionRule[] = [
  "as-any",
  "as-never",
  "angle-any",
  "angle-never",
];

// Production, tooling and test trees. Generated output (dist/, .build/,
// node_modules/) is outside these trees and is never inventoried.
const SCAN_DIRS = ["src", "scripts", "test", "bench"];
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
const SKIP_SEGMENTS = new Set(["node_modules", "dist", ".build"]);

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
  rule: string;
  context: string;
}): string {
  return `${entry.path}\0${entry.rule}\0${entry.context}`;
}

function compareEntries(
  a: UnsafeAssertionBaselineEntry,
  b: UnsafeAssertionBaselineEntry,
): number {
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.rule, b.rule) ||
    compareStrings(a.context, b.context)
  );
}

function renderToken(token: SourceToken): string {
  if (token.type === "string") return "string";
  if (token.type === "template") return "template";
  if (token.type === "number") return "number";
  if (token.type === "regex") return "regex";
  return token.value;
}

/**
 * Stable local syntax: up to 6 tokens before the cast (not crossing the
 * previous statement) through the asserted type and up to 4 tokens after
 * it — wide enough to name the expression being cast, narrow enough that
 * editing a neighbouring cast does not invalidate this entry. Whitespace,
 * comments and line movement do not change it; moving the cast to a
 * different expression does.
 */
function contextFor(tokens: SourceToken[], start: number, end: number): string {
  let from = Math.max(0, start - 6);
  for (let i = start - 1; i >= from; i--) {
    if (tokens[i]!.type === "punct" && tokens[i]!.value === ";") {
      from = i + 1;
      break;
    }
  }
  let to = Math.min(tokens.length, end + 4);
  for (let i = end; i < to; i++) {
    if (tokens[i]!.type === "punct" && tokens[i]!.value === ";") {
      to = i + 1;
      break;
    }
  }
  return tokens.slice(from, to).map(renderToken).join(" ");
}

/** Index of the closer matching the opener at `open`, or tokens.length. */
function matchingClose(tokens: SourceToken[], open: number): number {
  const opener = tokens[open]!.value;
  const closer =
    opener === "{" || opener === "${" ? "}" : opener === "[" ? "]" : ")";
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type !== "punct") continue;
    if (token.value === opener || (closer === "}" && token.value === "${")) {
      depth++;
    } else if (token.value === closer) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length;
}

/**
 * Token indices of `as` that are not assertions: import/export specifier
 * aliases (`{ helper as any }`, `export * as never from ...`) and mapped
 * type key remapping (`{ [K in T as never]: ... }`).
 */
function nonAssertionAs(tokens: SourceToken[]): Set<number> {
  const ignored = new Set<number>();
  const isId = (i: number, value?: string) =>
    tokens[i]?.type === "id" &&
    (value === undefined || tokens[i]!.value === value);
  const isPunct = (i: number, value: string) =>
    tokens[i]?.type === "punct" && tokens[i]!.value === value;

  const specifierBraces = (open: number) => {
    const close = matchingClose(tokens, open);
    for (let i = open; i < close && i < tokens.length; i++) {
      if (isId(i, "as")) ignored.add(i);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    if (isPunct(i - 1, ".") || isPunct(i - 1, "?.")) continue;
    if (isId(i, "import")) {
      let j = i + 1;
      if (isId(j, "type") && !isId(j + 1, "from")) j++;
      if (isPunct(j, "{")) specifierBraces(j);
      else if (isPunct(j, "*") && isId(j + 1, "as")) ignored.add(j + 1);
      else if (isId(j) && isPunct(j + 1, ",")) {
        if (isPunct(j + 2, "{")) specifierBraces(j + 2);
        else if (isPunct(j + 2, "*") && isId(j + 3, "as")) ignored.add(j + 3);
      }
    } else if (isId(i, "export")) {
      let j = i + 1;
      if (isId(j, "type") && (isPunct(j + 1, "{") || isPunct(j + 1, "*"))) j++;
      if (isPunct(j, "{")) specifierBraces(j);
      else if (isPunct(j, "*") && isId(j + 1, "as")) ignored.add(j + 1);
    } else if (isPunct(i, "[")) {
      // Mapped type: `{ [K in T as never]: ... }`, optionally readonly.
      const prev = tokens[i - 1];
      const prevPrev = tokens[i - 2];
      const inTypeLiteral =
        (prev?.type === "punct" &&
          (prev.value === "{" || prev.value === ";")) ||
        (isId(i - 1, "readonly") &&
          prevPrev?.type === "punct" &&
          (prevPrev.value === "{" || prevPrev.value === ";"));
      if (inTypeLiteral && isId(i + 1) && isId(i + 2, "in")) {
        const close = matchingClose(tokens, i);
        let depth = 0;
        for (let j = i; j < close && j < tokens.length; j++) {
          const token = tokens[j]!;
          if (token.type === "punct") {
            if (["[", "(", "{", "${"].includes(token.value)) depth++;
            else if (["]", ")", "}"].includes(token.value)) depth--;
          }
          if (depth === 1 && isId(j, "as")) ignored.add(j);
        }
      }
    }
  }
  return ignored;
}

// Keywords after which `as` starts an identifier, not an assertion:
// `return as` names a variable; `return x as any` asserts.
const NOT_EXPRESSION_END = new Set([
  "return",
  "typeof",
  "case",
  "delete",
  "void",
  "in",
  "of",
  "instanceof",
  "new",
  "throw",
  "else",
  "do",
  "yield",
  "await",
  "extends",
  "import",
  "export",
  "from",
  "as",
  "satisfies",
  "keyof",
  "infer",
]);

function endsExpression(token: SourceToken | undefined): boolean {
  if (!token) return false;
  if (token.type === "id") return !NOT_EXPRESSION_END.has(token.value);
  if (token.type === "punct") {
    return [")", "]", "}", "++", "--"].includes(token.value);
  }
  return true; // string, template, number, regex literals
}

const TYPE_TERMINATORS = new Set([
  ";",
  ",",
  ")",
  "]",
  "}",
  "&&",
  "||",
  "??",
  "===",
  "!==",
  "==",
  "!=",
  "<=",
  ">=",
  "+",
  "*",
  "/",
  "%",
  "**",
  "^",
  "?.",
  "...",
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "<<",
  ">>",
  ">>>",
  "<<=",
  ">>=",
  ">>>=",
]);

/**
 * Scans the type expression starting at `start` (just after `as`). Returns
 * the first any/never constituent, if any, and the exclusive end index.
 * Union/intersection, generics, tuples, object and function types and
 * conditional types are consumed; expression operators at depth 0 end the
 * type, as does a chained `as`/`satisfies`.
 */
function scanAssertedType(
  tokens: SourceToken[],
  start: number,
): { unsafe?: "any" | "never"; end: number } {
  let unsafe: "any" | "never" | undefined;
  let depth = 0;
  let conditional = 0;
  let extendsPending = 0;
  let j = start;

  // A leading `<...>` is a generic parameter list (`as <T>(x: T) => void`);
  // parameter names inside it are declarations, not constituents.
  let genericParamsEnd = -1;
  if (tokens[start]?.type === "punct" && tokens[start]!.value === "<") {
    let angleDepth = 0;
    for (let k = start; k < tokens.length; k++) {
      const token = tokens[k]!;
      if (token.type !== "punct") continue;
      if (token.value === "<") angleDepth++;
      else if (token.value === ">") angleDepth--;
      else if (token.value === ">>") angleDepth -= 2;
      else if (token.value === ">>>") angleDepth -= 3;
      if (angleDepth <= 0) {
        genericParamsEnd = k;
        break;
      }
    }
  }

  const noteUnsafe = (i: number) => {
    if (unsafe) return;
    const token = tokens[i]!;
    if (token.type !== "id") return;
    if (token.value !== "any" && token.value !== "never") return;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    // Qualified name (`Foo.any`) or the target of an inner/mapped `as`
    // (counted, or ignored, at that `as` itself).
    if (prev?.type === "punct" && prev.value === ".") return;
    // At depth 0 the preceding `as` is this assertion itself; nested
    // inside brackets it is a mapped-type remap or an inner assertion.
    if (depth > 0 && prev?.type === "id" && prev.value === "as") return;
    // Type member name: `{ any: string }`, `{ readonly never: number }`.
    if (
      next?.type === "punct" &&
      next.value === ":" &&
      depth > 0 &&
      ((prev?.type === "punct" &&
        ["{", ";", ",", "?", "-"].includes(prev.value)) ||
        (prev?.type === "id" && prev.value === "readonly"))
    ) {
      return;
    }
    // Generic parameter name in a leading parameter list.
    if (
      i > start &&
      i < genericParamsEnd &&
      depth === 1 &&
      prev?.type === "punct" &&
      (prev.value === "<" || prev.value === ",") &&
      ((next?.type === "punct" && [">", ",", "="].includes(next.value)) ||
        (next?.type === "id" && next.value === "extends"))
    ) {
      return;
    }
    unsafe = token.value;
  };

  while (j < tokens.length) {
    const token = tokens[j]!;
    if (depth === 0) {
      if (token.type === "punct") {
        if (TYPE_TERMINATORS.has(token.value)) break;
        if (token.value === "-") {
          if (j !== start) break; // minus; a leading -1 is a literal type
        } else if (token.value === "?") {
          if (extendsPending === 0) break; // ternary, not a conditional type
          extendsPending--;
          conditional++;
        } else if (token.value === ":") {
          if (conditional === 0) break;
          conditional--;
        } else if (token.value === "<") {
          // Generic arguments follow a type name; otherwise comparison.
          const prev = tokens[j - 1];
          const afterName =
            prev?.type === "id" ||
            (prev?.type === "punct" &&
              [">", ">>", "]", "}"].includes(prev.value));
          if (!afterName && j !== start) break;
          depth++;
        } else if (["(", "[", "{", "${"].includes(token.value)) {
          depth++;
        }
        // `|`, `&`, `.` (qualified name), `=>` (function type) continue.
      } else if (token.type === "id") {
        if (
          ["as", "satisfies", "instanceof", "in"].includes(token.value) &&
          j !== start
        ) {
          break;
        }
        if (token.value === "extends") extendsPending++;
        noteUnsafe(j);
      }
      // String/number/template literal types continue.
    } else {
      if (token.type === "punct") {
        if (["(", "[", "{", "${"].includes(token.value)) depth++;
        else if ([")", "]", "}"].includes(token.value)) depth--;
        else if (token.value === "<") {
          const prev = tokens[j - 1];
          if (
            prev?.type === "id" ||
            (prev?.type === "punct" && [">", ">>", "]"].includes(prev.value))
          ) {
            depth++;
          }
        } else if (token.value === ">") depth--;
        else if (token.value === ">>") depth -= 2;
        else if (token.value === ">>>") depth -= 3;
        if (depth < 0) break;
      } else if (token.type === "id") {
        noteUnsafe(j);
      }
    }
    j++;
  }
  return { unsafe, end: j };
}

/** Every unsafe assertion in one source file, in source order. */
export function scanUnsafeAssertions(file: SourceFile): UnsafeAssertion[] {
  const path = normalizePath(file.path);
  const tokens = tokenizeSource(file.text);
  const ignoredAs = nonAssertionAs(tokens);
  const found: UnsafeAssertion[] = [];
  const angleLegal = !/\.(tsx|jsx)$/i.test(path);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (
      angleLegal &&
      token.type === "punct" &&
      token.value === "<" &&
      tokens[i + 1]?.type === "id" &&
      (tokens[i + 1]!.value === "any" || tokens[i + 1]!.value === "never") &&
      tokens[i + 2]?.type === "punct" &&
      tokens[i + 2]!.value === ">" &&
      !endsExpression(tokens[i - 1])
    ) {
      // `<any>(x) => x` declares a generic arrow, it does not assert.
      let genericArrow = false;
      if (tokens[i + 3]?.type === "punct" && tokens[i + 3]!.value === "(") {
        const close = matchingClose(tokens, i + 3);
        const after = tokens[close + 1];
        genericArrow =
          after?.type === "punct" &&
          (after.value === "=>" || after.value === ":");
      }
      if (!genericArrow) {
        found.push({
          path,
          rule: tokens[i + 1]!.value === "any" ? "angle-any" : "angle-never",
          context: contextFor(tokens, i, i + 3),
          line: token.line,
        });
      }
      continue;
    }
    if (token.type !== "id" || token.value !== "as") continue;
    if (ignoredAs.has(i)) continue;
    if (!endsExpression(tokens[i - 1])) continue;
    const { unsafe, end } = scanAssertedType(tokens, i + 1);
    if (!unsafe || end === i + 1) continue;
    found.push({
      path,
      rule: unsafe === "any" ? "as-any" : "as-never",
      context: contextFor(tokens, i, end),
      line: token.line,
    });
  }
  return found;
}

/** Deterministic inventory of every unsafe assertion in `files`. */
export function inventoryUnsafeAssertions(
  files: SourceFile[],
): UnsafeAssertionBaselineEntry[] {
  const byKey = new Map<string, UnsafeAssertionBaselineEntry>();
  for (const file of files) {
    for (const assertion of scanUnsafeAssertions(file)) {
      const key = entryKey(assertion);
      const existing = byKey.get(key);
      if (existing) existing.count++;
      else {
        byKey.set(key, {
          path: assertion.path,
          rule: assertion.rule,
          context: assertion.context,
          count: 1,
        });
      }
    }
  }
  return [...byKey.values()].sort(compareEntries);
}

function baselineShapeViolations(
  baseline: UnsafeAssertionBaselineEntry[],
): string[] {
  const violations: string[] = [];
  let previous: UnsafeAssertionBaselineEntry | undefined;
  for (const entry of baseline) {
    const label = `${BASELINE_RELATIVE_PATH}: entry ${JSON.stringify(entry)}`;
    if (!RULES.includes(entry.rule)) {
      violations.push(`${label} has an unknown rule`);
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
      violations.push(`${label} must record its local syntax context`);
    }
    if (previous && compareEntries(previous, entry) >= 0) {
      violations.push(
        `${BASELINE_RELATIVE_PATH}: entries must be sorted by path, rule and context with no duplicates (out of order at ${entry.path} ${entry.rule})`,
      );
    }
    previous = entry;
  }
  return violations;
}

/**
 * Compares the casts in `files` with the reviewed baseline. New, extra or
 * relocated casts and stale entries are violations; identical local syntax
 * is interchangeable only up to its recorded multiplicity.
 */
export function checkUnsafeAssertions(
  files: SourceFile[],
  baseline: UnsafeAssertionBaselineEntry[],
): string[] {
  const shape = baselineShapeViolations(baseline);
  if (shape.length > 0) return shape;

  const occurrences = new Map<string, UnsafeAssertion[]>();
  for (const file of files) {
    for (const assertion of scanUnsafeAssertions(file)) {
      const key = entryKey(assertion);
      const list = occurrences.get(key) ?? [];
      list.push(assertion);
      occurrences.set(key, list);
    }
  }
  const budgeted = new Map(baseline.map((entry) => [entryKey(entry), entry]));

  const violations: string[] = [];
  const actualEntries = inventoryUnsafeAssertions(files);
  for (const entry of actualEntries) {
    const allowed = budgeted.get(entryKey(entry))?.count ?? 0;
    if (entry.count <= allowed) continue;
    const excess = (occurrences.get(entryKey(entry)) ?? []).slice(allowed);
    const lines = excess.map((a) => `${a.path}:${a.line}`).join(", ");
    violations.push(
      `${lines}: new unsafe assertion (${entry.rule}) not in the baseline: ` +
        `\`${entry.context}\` (found ${entry.count}, baseline ${allowed}) — ` +
        "remove the cast and type the value properly; only if it is " +
        "genuinely unavoidable, add a reviewed entry to " +
        `${BASELINE_RELATIVE_PATH}`,
    );
  }
  for (const entry of baseline) {
    const found = occurrences.get(entryKey(entry))?.length ?? 0;
    if (found >= entry.count) continue;
    violations.push(
      `${entry.path}: stale baseline entry (${entry.rule}): ` +
        `\`${entry.context}\` (baseline ${entry.count}, found ${found}) — ` +
        "the cast is gone or moved, so delete or decrement this entry in " +
        `${BASELINE_RELATIVE_PATH} in the same change ` +
        "(or run: bun scripts/unsafe-assertions.ts --prune-baseline)",
    );
  }
  return violations;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses and shape-checks the checked-in baseline. Throws on bad input. */
export function parseUnsafeAssertionBaseline(text: string): {
  note?: string;
  entries: UnsafeAssertionBaselineEntry[];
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
  const entries: UnsafeAssertionBaselineEntry[] = [];
  for (const raw of parsed.entries) {
    if (!isRecord(raw)) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: every entry must be an object`,
      );
    }
    for (const key of Object.keys(raw)) {
      if (!["path", "rule", "context", "count"].includes(key)) {
        throw new Error(
          `${BASELINE_RELATIVE_PATH}: entry has unknown field "${key}"`,
        );
      }
    }
    if (
      typeof raw.path !== "string" ||
      typeof raw.rule !== "string" ||
      typeof raw.context !== "string" ||
      typeof raw.count !== "number"
    ) {
      throw new Error(
        `${BASELINE_RELATIVE_PATH}: entries need string path/rule/context and numeric count`,
      );
    }
    entries.push({
      path: raw.path,
      rule: raw.rule as UnsafeAssertionRule,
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

export function serializeUnsafeAssertionBaseline(
  entries: UnsafeAssertionBaselineEntry[],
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
export function checkUnsafeAssertionTree(root: string): {
  violations: string[];
  scannedFiles: number;
  assertions: number;
  inventory: UnsafeAssertionBaselineEntry[];
} {
  const files = collectTreeFiles(root);
  const inventory = inventoryUnsafeAssertions(files);
  const assertions = inventory.reduce((sum, entry) => sum + entry.count, 0);
  let baseline: UnsafeAssertionBaselineEntry[];
  try {
    baseline = parseUnsafeAssertionBaseline(
      readFileSync(join(root, BASELINE_RELATIVE_PATH), "utf8"),
    ).entries;
  } catch (error) {
    return {
      violations: [
        `${BASELINE_RELATIVE_PATH}: cannot be read as a version 1 baseline (${error instanceof Error ? error.message : String(error)})`,
      ],
      scannedFiles: files.length,
      assertions,
      inventory,
    };
  }
  return {
    violations: checkUnsafeAssertions(files, baseline),
    scannedFiles: files.length,
    assertions,
    inventory,
  };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const args = Bun.argv.slice(2);
  const prune = args.includes("--prune-baseline");
  const unknown = args.filter((arg) => arg !== "--prune-baseline");
  if (unknown.length > 0) {
    console.error(
      `unsafe assertions: unknown argument(s) ${unknown.join(", ")} — usage: bun scripts/unsafe-assertions.ts [--prune-baseline]`,
    );
    process.exit(2);
  }
  if (prune) {
    // Shrink-only: entries are capped at what the tree still contains, so
    // pruning can never budget a new cast.
    const files = collectTreeFiles(root);
    const actual = new Map(
      inventoryUnsafeAssertions(files).map((entry) => [
        entryKey(entry),
        entry.count,
      ]),
    );
    const baseline = parseUnsafeAssertionBaseline(
      readFileSync(join(root, BASELINE_RELATIVE_PATH), "utf8"),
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
      writeFileSync(
        join(root, BASELINE_RELATIVE_PATH),
        serializeUnsafeAssertionBaseline(kept, baseline.note),
      );
    }
    console.log(
      `unsafe assertions: pruned ${removed} stale baseline occurrence(s); ${kept.length} entr${kept.length === 1 ? "y" : "ies"} remain(s)`,
    );
  }
  const { violations, scannedFiles, assertions } =
    checkUnsafeAssertionTree(root);
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `unsafe assertions: ${violations.length} violation(s) — new as-any/as-never casts are not budgeted; see ${BASELINE_RELATIVE_PATH}`,
    );
    process.exit(1);
  }
  console.log(
    `unsafe assertions: ${assertions} reviewed occurrence(s) match the baseline across ${scannedFiles} scanned file(s); no new unsafe casts`,
  );
}
