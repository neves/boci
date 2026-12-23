// Runtime dependency allowlist (ADR 0002): jmespath is the only package
// production code may load; there is no OCI SDK. `bun run verify` runs this
// script on every invocation, and test/unit/runtime-dependencies.test.ts
// validates the scanner against syntax fixtures.
//
// Scope is package policy only: the root manifest's runtime declarations and
// the module specifiers production source (src/, the tree package.json ships
// and src/main.ts enters) can load. Development tooling in devDependencies
// and internal layering between production modules are not checked here.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";

export const ALLOWED_RUNTIME_PACKAGE = "jmespath";

export type ModuleLoadKind =
  "import" | "export" | "dynamic-import" | "require" | "resolve";
export type ModuleLoad = {
  specifier: string;
  line: number;
  kind: ModuleLoadKind;
};
export type ComputedLoad = {
  line: number;
  kind: "dynamic-import" | "require" | "create-require" | "resolve";
};
export type SourceFile = { path: string; text: string };

const BUILTINS = new Set(builtinModules);
export const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function packageRoot(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") && parts.length > 1
    ? `${parts[0]}/${parts[1]}`
    : (parts[0] ?? specifier);
}

function isOciSdkPackage(root: string): boolean {
  return (
    root === "oci" || root.startsWith("oci-") || root.startsWith("@oracle/")
  );
}

function disallowedPackage(root: string): string {
  return isOciSdkPackage(root)
    ? `the OCI SDK is forbidden at runtime (ADR 0002) and "${ALLOWED_RUNTIME_PACKAGE}" is the only permitted runtime package`
    : `"${ALLOWED_RUNTIME_PACKAGE}" is the only permitted runtime package (ADR 0002)`;
}

/**
 * Checks the declarations that can introduce runtime code. devDependencies
 * are deliberately unchecked: development tooling lives in its own scope,
 * and production source importing it is caught by the source check.
 */
export function checkRuntimeManifest(manifest: unknown): string[] {
  if (!isRecord(manifest)) {
    return ["package.json: manifest must be a JSON object"];
  }
  const violations: string[] = [];
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
  ] as const) {
    const declared = manifest[field];
    if (declared === undefined) continue;
    if (!isRecord(declared)) {
      violations.push(
        `package.json: ${field} must be an object mapping package names to version ranges`,
      );
      continue;
    }
    for (const [name, spec] of Object.entries(declared)) {
      if (name !== ALLOWED_RUNTIME_PACKAGE) {
        violations.push(
          `package.json: ${field} declares "${name}" — ${disallowedPackage(name)}; move tooling to devDependencies or remove it`,
        );
      } else if (typeof spec !== "string" || spec.includes(":")) {
        // npm:/file:/link:/workspace:/catalog:/git specs can alias another
        // package behind the allowlisted name; only a plain registry range
        // or dist-tag (which contains no colon) is verifiable offline.
        violations.push(
          `package.json: ${field} declares "${name}" with specifier ${JSON.stringify(spec)} — only a plain registry version range is permitted, so the allowlisted name cannot alias another package`,
        );
      }
    }
  }
  for (const field of ["bundledDependencies", "bundleDependencies"] as const) {
    const bundled = manifest[field];
    if (bundled === undefined || bundled === true) continue;
    const names = Array.isArray(bundled)
      ? bundled
      : isRecord(bundled)
        ? Object.keys(bundled)
        : undefined;
    if (!names) {
      violations.push(
        `package.json: ${field} must be an array of package names`,
      );
      continue;
    }
    for (const name of names) {
      if (name !== ALLOWED_RUNTIME_PACKAGE) {
        violations.push(
          `package.json: ${field} lists "${String(name)}" — ${disallowedPackage(String(name))}`,
        );
      }
    }
  }
  // An override that retargets the allowlisted package can alias it to
  // another package; overrides of development tooling are out of scope.
  const overrideMaps: [string, unknown][] = [
    ["overrides", manifest.overrides],
    ["resolutions", manifest.resolutions],
    [
      "pnpm.overrides",
      isRecord(manifest.pnpm) ? manifest.pnpm.overrides : undefined,
    ],
  ];
  for (const [field, overrides] of overrideMaps) {
    if (!isRecord(overrides)) continue;
    for (const [name, spec] of Object.entries(overrides)) {
      if (
        packageRoot(name) === ALLOWED_RUNTIME_PACKAGE &&
        typeof spec === "string" &&
        spec.includes(":")
      ) {
        violations.push(
          `package.json: ${field} retargets "${name}" to ${JSON.stringify(spec)} — only a plain registry version range is permitted for the allowlisted package`,
        );
      }
    }
  }
  // Subpath imports (#...) resolve through this mapping, so its targets are
  // runtime specifiers too.
  if (manifest.imports !== undefined) {
    if (!isRecord(manifest.imports)) {
      violations.push(
        "package.json: imports must be an object mapping # specifiers to targets",
      );
    } else {
      for (const [key, target] of Object.entries(manifest.imports)) {
        for (const leaf of mappingLeaves(target)) {
          if (leaf === null) continue;
          const problem = specifierProblem(leaf, {
            packageName:
              typeof manifest.name === "string" ? manifest.name : undefined,
            importMapKeys: [],
          });
          if (problem) {
            violations.push(
              `package.json: imports "${key}" maps to ${JSON.stringify(leaf)} — ${problem}`,
            );
          }
        }
      }
    }
  }
  return violations;
}

export function mappingLeaves(target: unknown): (string | null)[] {
  if (typeof target === "string" || target === null) return [target];
  if (Array.isArray(target)) return target.flatMap(mappingLeaves);
  if (isRecord(target)) return Object.values(target).flatMap(mappingLeaves);
  return [String(target)];
}

type SpecifierContext = {
  packageName?: string;
  importMapKeys: string[];
};

/** Returns why a specifier is disallowed, or undefined when it may load. */
function specifierProblem(
  specifier: string,
  context: SpecifierContext,
): string | undefined {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return undefined; // local module or asset, including spec/*.json
  }
  if (specifier.startsWith("#")) {
    const mapped = context.importMapKeys.some(
      (key) =>
        key === specifier ||
        (key.endsWith("/*") && specifier.startsWith(key.slice(0, -1))) ||
        (key.endsWith("/") && specifier.startsWith(key)),
    );
    return mapped
      ? undefined
      : `no package.json imports mapping covers "${specifier}", so its target cannot be checked`;
  }
  if (specifier === "bun" || specifier.startsWith("bun:")) return undefined;
  if (specifier.startsWith("node:")) {
    return BUILTINS.has(specifier) || BUILTINS.has(specifier.slice(5))
      ? undefined
      : `"${specifier}" is not a Node.js built-in module`;
  }
  if (BUILTINS.has(specifier)) return undefined; // bare built-in, e.g. "fs"
  const root = packageRoot(specifier);
  if (root === ALLOWED_RUNTIME_PACKAGE) return undefined;
  if (context.packageName && root === context.packageName) {
    return undefined; // self-reference to this package's own tree
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(specifier) || specifier.startsWith("/")) {
    return `remote or absolute specifier "${specifier}" cannot be checked against the runtime dependency allowlist`;
  }
  return `package "${root}" is not allowed — ${disallowedPackage(root)}`;
}

export function checkProductionSource(
  path: string,
  text: string,
  context: SpecifierContext = { importMapKeys: [] },
): string[] {
  const { loads, computed } = scanModuleLoads(text);
  const violations: string[] = [];
  for (const load of loads) {
    const problem = specifierProblem(load.specifier, context);
    if (problem) {
      violations.push(
        `${path}:${load.line}: ${load.kind} of "${load.specifier}" — ${problem}`,
      );
    }
  }
  for (const load of computed) {
    const label =
      load.kind === "create-require"
        ? "createRequire(...) creates a loader"
        : load.kind === "dynamic-import"
          ? "computed dynamic import"
          : load.kind === "require"
            ? "computed or aliased require"
            : "computed module resolution";
    violations.push(
      `${path}:${load.line}: ${label} is unsupported — it cannot be checked against the runtime dependency allowlist; use a string-literal specifier`,
    );
  }
  return violations;
}

export function checkRuntimeDependencies(input: {
  manifest: unknown;
  files: SourceFile[];
}): string[] {
  const violations = checkRuntimeManifest(input.manifest);
  const manifest = isRecord(input.manifest) ? input.manifest : {};
  const context: SpecifierContext = {
    packageName: typeof manifest.name === "string" ? manifest.name : undefined,
    importMapKeys: isRecord(manifest.imports)
      ? Object.keys(manifest.imports)
      : [],
  };
  for (const file of input.files) {
    violations.push(...checkProductionSource(file.path, file.text, context));
  }
  return violations;
}

/** Checks the actual manifest and production tree under a repository root. */
export function checkRuntimeTree(root: string): string[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch (error) {
    return [`package.json: cannot be read as JSON (${String(error)})`];
  }
  const files: SourceFile[] = [];
  const srcDir = join(root, "src");
  if (existsSync(srcDir)) {
    for (const rel of readdirSync(srcDir, { recursive: true })) {
      const path = String(rel).replaceAll("\\", "/");
      if (SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext))) {
        files.push({
          path: `src/${path}`,
          text: readFileSync(join(srcDir, path), "utf8"),
        });
      }
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return checkRuntimeDependencies({ manifest, files });
}

// --- Module-load scanner -----------------------------------------------------
//
// A small tokenizer, not a full parser: it skips comments, strings, template
// literal text and regex literals (so examples mentioning a load are not
// loads), then recognizes import/export declarations, literal dynamic
// imports, require calls and module resolution. Anything whose specifier is
// computed is reported as unsupported instead of passing silently. Ambient
// `declare module "..."` declarations load nothing and are ignored.
// Type-only imports are still checked: production source must not reference
// a non-allowlisted package at all, even in a position the transpiler erases.

export type SourceToken = {
  type: "id" | "string" | "template" | "number" | "regex" | "punct";
  value: string;
  line: number;
};
type Token = SourceToken;

/** A real comment token: inner text (no delimiters) and source span. */
export type SourceComment = {
  kind: "line" | "block";
  text: string;
  line: number;
  endLine: number;
  /** Offsets of the whole comment, delimiters included. */
  start: number;
  end: number;
};

const REGEX_AFTER_ID = new Set([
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
]);

function cookEscape(text: string, i: number): [string, number] {
  // text[i] is the character after the backslash.
  const c = text[i] ?? "";
  const simple: Record<string, string> = {
    n: "\n",
    r: "\r",
    t: "\t",
    b: "\b",
    f: "\f",
    v: "\v",
    "0": "\0",
  };
  if (c in simple) return [simple[c]!, i + 1];
  if (c === "x") {
    const hex = text.slice(i + 1, i + 3);
    return /^[0-9a-fA-F]{2}$/.test(hex)
      ? [String.fromCharCode(parseInt(hex, 16)), i + 3]
      : ["x", i + 1];
  }
  if (c === "u") {
    if (text[i + 1] === "{") {
      const end = text.indexOf("}", i + 2);
      if (end > 0) {
        const code = parseInt(text.slice(i + 2, end), 16);
        if (!Number.isNaN(code) && code <= 0x10ffff) {
          return [String.fromCodePoint(code), end + 1];
        }
      }
      return ["u", i + 1];
    }
    const hex = text.slice(i + 1, i + 5);
    return /^[0-9a-fA-F]{4}$/.test(hex)
      ? [String.fromCharCode(parseInt(hex, 16)), i + 5]
      : ["u", i + 1];
  }
  if (c === "\n") return ["", i + 1]; // line continuation
  if (c === "\r") return ["", text[i + 1] === "\n" ? i + 2 : i + 1];
  return [c, i + 1];
}

function tokenize(text: string, comments?: SourceComment[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  // Brace depth of template substitutions currently open; the innermost
  // substitution ends at a `}` seen at depth 0.
  const substitutions: number[] = [];

  const prev = () => tokens[tokens.length - 1];
  const regexAllowed = (): boolean => {
    const p = prev();
    if (!p) return true;
    if (p.type === "id") return REGEX_AFTER_ID.has(p.value);
    if (p.type !== "punct") return false;
    return !([")", "]", "}", "++", "--"] as string[]).includes(p.value);
  };

  // Scans template-literal text starting just after a backtick or after the
  // `}` closing a substitution. Emits a string token when the whole literal
  // is substitution-free (only possible for the opening chunk), otherwise a
  // template-chunk token; on `${` also emits that punct and opens a
  // substitution frame for the main loop.
  const scanTemplate = (opening: boolean, startLine: number): void => {
    let value = "";
    while (i < text.length) {
      const c = text[i]!;
      if (c === "\\") {
        const [cooked, next] = cookEscape(text, i + 1);
        value += cooked;
        line += text.slice(i, next).split("\n").length - 1;
        i = next;
      } else if (c === "`") {
        i++;
        tokens.push({
          type: opening ? "string" : "template",
          value,
          line: startLine,
        });
        return;
      } else if (c === "$" && text[i + 1] === "{") {
        i += 2;
        tokens.push({ type: "template", value, line: startLine });
        tokens.push({ type: "punct", value: "${", line });
        substitutions.push(0);
        return;
      } else {
        if (c === "\n") line++;
        value += c;
        i++;
      }
    }
    tokens.push({ type: "template", value, line: startLine });
  };

  while (i < text.length) {
    const c = text[i]!;
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r" || c === "\v" || c === "\f") {
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      const start = i;
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      comments?.push({
        kind: "line",
        text: text.slice(start + 2, i),
        line,
        endLine: line,
        start,
        end: i,
      });
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") line++;
        i++;
      }
      const innerEnd = i;
      i = Math.min(i + 2, text.length);
      comments?.push({
        kind: "block",
        text: text.slice(start + 2, innerEnd),
        line: startLine,
        endLine: line,
        start,
        end: i,
      });
      continue;
    }
    if (c === '"' || c === "'") {
      const startLine = line;
      i++;
      let value = "";
      while (i < text.length && text[i] !== c && text[i] !== "\n") {
        if (text[i] === "\\") {
          const [cooked, next] = cookEscape(text, i + 1);
          value += cooked;
          line += text.slice(i, next).split("\n").length - 1;
          i = next;
        } else {
          value += text[i];
          i++;
        }
      }
      i++; // closing quote (or the newline/EOF that ended it)
      tokens.push({ type: "string", value, line: startLine });
      continue;
    }
    if (c === "`") {
      const startLine = line;
      i++;
      scanTemplate(true, startLine);
      continue;
    }
    if (c === "/" && regexAllowed()) {
      const startLine = line;
      i++;
      let inClass = false;
      while (i < text.length && text[i] !== "\n") {
        const ch = text[i]!;
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        i++;
      }
      i++; // closing slash
      while (i < text.length && /[a-z]/i.test(text[i]!)) i++; // flags
      tokens.push({ type: "regex", value: "", line: startLine });
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
      const start = i;
      while (i < text.length && /[0-9a-zA-Z._]/.test(text[i]!)) i++;
      tokens.push({
        type: "number",
        value: text.slice(start, i),
        line,
      });
      continue;
    }
    if (/[A-Za-z_$]/.test(c) || c.charCodeAt(0) > 127) {
      const start = i;
      while (
        i < text.length &&
        (/[A-Za-z0-9_$]/.test(text[i]!) || text[i]!.charCodeAt(0) > 127)
      ) {
        i++;
      }
      tokens.push({ type: "id", value: text.slice(start, i), line });
      continue;
    }
    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    const punct = ["...", ">>>", "===", "!==", "**=", "<<=", ">>="].includes(
      three,
    )
      ? three
      : [
            "?.",
            "=>",
            "++",
            "--",
            "**",
            "<<",
            ">>",
            "<=",
            ">=",
            "==",
            "!=",
            "&&",
            "||",
            "??",
            "+=",
            "-=",
            "*=",
            "/=",
            "%=",
            "&=",
            "|=",
            "^=",
          ].includes(two)
        ? two
        : c;
    i += punct.length;
    if (punct === "{" && substitutions.length > 0) {
      substitutions[substitutions.length - 1]!++;
    }
    tokens.push({ type: "punct", value: punct, line });
    if (punct === "}" && substitutions.length > 0) {
      if (substitutions[substitutions.length - 1] === 0) {
        substitutions.pop();
        scanTemplate(false, line);
      } else {
        substitutions[substitutions.length - 1]!--;
      }
    }
  }
  return tokens;
}

/**
 * Tokenizes TypeScript source, skipping comments and keeping strings,
 * template text and regex literals as single tokens. Shared with the
 * unsafe-assertion budget (scripts/unsafe-assertions.ts) so both syntax
 * checks agree on what is code and what is display text.
 */
export function tokenizeSource(text: string): SourceToken[] {
  return tokenize(text);
}

/**
 * Every real comment token in source order, using the same scan as
 * tokenizeSource: comment-like text inside strings, template literals and
 * regex literals is not a comment. Shared with the suppression policy
 * (scripts/suppressions.ts), which classifies directive comments.
 */
export function scanSourceComments(text: string): SourceComment[] {
  const comments: SourceComment[] = [];
  tokenize(text, comments);
  return comments;
}

export function scanModuleLoads(text: string): {
  loads: ModuleLoad[];
  computed: ComputedLoad[];
} {
  const tokens = tokenize(text);
  const loads: ModuleLoad[] = [];
  const computed: ComputedLoad[] = [];
  const at = (index: number) => tokens[index];
  const isId = (index: number, value?: string) =>
    at(index)?.type === "id" &&
    (value === undefined || at(index)!.value === value);
  const isPunct = (index: number, value: string) =>
    at(index)?.type === "punct" && at(index)!.value === value;

  // A call argument is a literal specifier only when it is exactly one
  // string token; concatenation, templates with substitutions and every
  // other expression are computed loading.
  const callArgument = (
    openParen: number,
    kind: ComputedLoad["kind"],
    loadKind: ModuleLoadKind,
    line: number,
  ): void => {
    const arg = at(openParen + 1);
    const after = at(openParen + 2);
    if (
      arg?.type === "string" &&
      after?.type === "punct" &&
      (after.value === ")" || after.value === ",")
    ) {
      loads.push({ specifier: arg.value, line, kind: loadKind });
    } else {
      computed.push({ line, kind });
    }
  };

  // Finds the depth-0 `from "..."` of an import/export declaration.
  const declarationSpecifier = (
    start: number,
    kind: ModuleLoadKind,
    line: number,
  ): void => {
    let depth = 0;
    for (let j = start; j < tokens.length; j++) {
      const token = at(j)!;
      if (token.type === "punct") {
        if (["{", "[", "("].includes(token.value)) depth++;
        else if (["}", "]", ")"].includes(token.value)) depth--;
        else if (token.value === ";" && depth === 0) return;
      }
      if (depth === 0 && isId(j, "from") && at(j + 1)?.type === "string") {
        loads.push({ specifier: at(j + 1)!.value, line, kind });
        return;
      }
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = at(i)!;
    if (token.type !== "id") continue;
    const member = isPunct(i - 1, ".") || isPunct(i - 1, "?.");
    if (token.value === "import" && !member) {
      if (isPunct(i + 1, "(")) {
        callArgument(i + 1, "dynamic-import", "dynamic-import", token.line);
      } else if (at(i + 1)?.type === "string") {
        loads.push({
          specifier: at(i + 1)!.value,
          line: token.line,
          kind: "import",
        });
      } else if (isPunct(i + 1, ".")) {
        // import.meta.resolve("...") resolves a specifier at runtime.
        if (
          isId(i + 2, "meta") &&
          isPunct(i + 3, ".") &&
          isId(i + 4, "resolve") &&
          isPunct(i + 5, "(")
        ) {
          callArgument(i + 5, "resolve", "resolve", token.line);
        }
      } else if (!isPunct(i + 1, ":")) {
        declarationSpecifier(i + 1, "import", token.line);
      }
    } else if (token.value === "export" && !member) {
      const reExport =
        isPunct(i + 1, "*") ||
        isPunct(i + 1, "{") ||
        (isId(i + 1, "type") && (isPunct(i + 2, "*") || isPunct(i + 2, "{")));
      if (reExport) declarationSpecifier(i + 1, "export", token.line);
    } else if (token.value === "require") {
      const moduleRequire = member && isId(i - 2, "module");
      if (member && !moduleRequire) continue;
      if (isPunct(i + 1, "(")) {
        callArgument(i + 1, "require", "require", token.line);
      } else if (
        isPunct(i + 1, ".") &&
        isId(i + 2, "resolve") &&
        isPunct(i + 3, "(")
      ) {
        callArgument(i + 3, "require", "require", token.line);
      } else if (
        // Storing or passing the loader itself is computed loading;
        // `typeof require` feature detection is not.
        ["=", "(", ",", ":", "[", "return"].some(
          (value) =>
            at(i - 1)?.value === value &&
            (at(i - 1)?.type === "punct" || value === "return"),
        )
      ) {
        computed.push({ line: token.line, kind: "require" });
      }
    } else if (token.value === "createRequire" && isPunct(i + 1, "(")) {
      computed.push({ line: token.line, kind: "create-require" });
    } else if (
      token.value === "Bun" &&
      !member &&
      isPunct(i + 1, ".") &&
      (isId(i + 2, "resolve") || isId(i + 2, "resolveSync")) &&
      isPunct(i + 3, "(")
    ) {
      callArgument(i + 3, "resolve", "resolve", token.line);
    }
  }
  return { loads, computed };
}

if (import.meta.main) {
  const violations = checkRuntimeTree(join(import.meta.dir, ".."));
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `runtime dependencies: ${violations.length} violation(s) — see ADR 0002`,
    );
    process.exit(1);
  }
  console.log(
    `runtime dependencies: only "${ALLOWED_RUNTIME_PACKAGE}" may load at runtime; manifest and src/ are clean`,
  );
}
