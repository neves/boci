// Generic utility boundary (AGENTS.md): src/utils holds helpers reusable
// outside boci, so it is a closed layer. A generic utility may depend only
// on sibling helpers, Node/Bun built-ins and permitted general-purpose
// packages (the runtime allowlist: jmespath). Dependencies on commands,
// engine modules, the boci library (src/lib), embedded service data
// (spec/), tests or tooling fail here, with the edge to move named.
// `bun run verify` runs this script on every invocation, and
// test/unit/generic-utility-boundaries.test.ts validates it against
// synthetic graphs. Project-wide dependency direction outside this layer
// is deliberately not enforced here.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import {
  ALLOWED_RUNTIME_PACKAGE,
  scanModuleLoads,
  type SourceFile,
} from "./runtime-dependencies.ts";

export type GenericUtilityOptions = {
  /** Package name for self-reference specifiers, e.g. "boci-cli/src/lib/x.ts". */
  packageName?: string;
  /** package.json "imports" mapping for # specifiers. */
  imports?: Record<string, unknown>;
};

const BUILTINS = new Set(builtinModules);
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
// A specifier may name the emitted extension for a TypeScript source.
const EXTENSION_VARIANTS: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};
const RESOLVE_EXTENSIONS = [...SOURCE_EXTENSIONS, ".json"];

/** Host-independent path normalization: both separators, dot segments. */
function normalizePath(path: string): string {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else {
        segments.push("..");
      }
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

function isGenericSource(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase();
  return (
    normalized.startsWith("src/utils/") &&
    SOURCE_EXTENSIONS.some((ext) => normalized.endsWith(ext))
  );
}

/**
 * Resolves a normalized destination against the known files: extensionless
 * specifiers, extension variants and directory indexes name the actual
 * module, matched case-insensitively because Windows/macOS filesystems
 * resolve case variants too. Unknown destinations keep their normalized
 * spelling; the layer is decided by directory either way.
 */
function resolveDestination(
  destination: string,
  known: Map<string, string>,
): string {
  const candidates = [destination];
  const dot = destination.lastIndexOf(".");
  const slash = destination.lastIndexOf("/");
  if (dot > slash) {
    for (const variant of EXTENSION_VARIANTS[destination.slice(dot)] ?? []) {
      candidates.push(destination.slice(0, dot) + variant);
    }
  } else {
    for (const ext of RESOLVE_EXTENSIONS) candidates.push(destination + ext);
    for (const ext of RESOLVE_EXTENSIONS) {
      candidates.push(`${destination}/index${ext}`);
    }
  }
  for (const candidate of candidates) {
    const hit = known.get(candidate.toLowerCase());
    if (hit) return hit;
  }
  return destination;
}

/** The disallowed layer a resolved destination belongs to, if any. */
function disallowedLayer(destination: string): string | undefined {
  const lower = destination.toLowerCase();
  if (lower.startsWith("src/utils/")) return undefined; // sibling helper
  if (lower.startsWith("src/lib/")) return "the boci library (src/lib)";
  if (lower.startsWith("src/commands/")) return "commands (src/commands)";
  if (lower.startsWith("src/core/") || /^src\/main\.[^.]+$/.test(lower)) {
    return "engine modules (src/core, src/main.ts)";
  }
  if (lower.startsWith("src/")) return "boci source outside src/utils";
  if (lower.startsWith("spec/")) return "embedded service data (spec/)";
  if (lower.startsWith("test/")) return "tests (test/)";
  if (
    lower.startsWith("scripts/") ||
    lower.startsWith("tools/") ||
    lower.startsWith("bench/")
  ) {
    return "tooling (scripts/, tools/, bench/)";
  }
  if (lower === ".." || lower.startsWith("../")) {
    return "outside the repository";
  }
  return "outside the generic utility layer (src/utils)";
}

function packageRoot(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") && parts.length > 1
    ? `${parts[0]}/${parts[1]}`
    : (parts[0] ?? specifier);
}

function mappingLeaves(target: unknown): (string | null)[] {
  if (typeof target === "string" || target === null) return [target];
  if (Array.isArray(target)) return target.flatMap(mappingLeaves);
  if (typeof target === "object") {
    return Object.values(target).flatMap(mappingLeaves);
  }
  return [String(target)];
}

type Diagnostic = {
  source: string;
  line: number;
  specifier: string;
  message: string;
};

const RELOCATE =
  "generic utilities (src/utils) are a closed layer — move the boci-specific behavior into src/lib and pass it in, or move this helper out of src/utils";

/**
 * Checks every generic source module in `files` (src/utils/**, regardless
 * of CLI reachability); the remaining files only ground path resolution
 * (directory indexes, extension variants). Returns sorted diagnostics.
 */
export function checkGenericUtilityBoundaries(
  files: SourceFile[],
  options: GenericUtilityOptions = {},
): string[] {
  const packageName = options.packageName ?? "boci-cli";
  const known = new Map<string, string>();
  for (const file of files) {
    const normalized = normalizePath(file.path);
    known.set(normalized.toLowerCase(), normalized);
  }
  const diagnostics: Diagnostic[] = [];
  const report = (
    source: string,
    line: number,
    specifier: string,
    problem: string,
  ) => {
    diagnostics.push({
      source,
      line,
      specifier,
      message: `${source}:${line}: ${problem} — ${RELOCATE}`,
    });
  };

  // Classifies one specifier; `via` prefixes subpath-import targets.
  const checkSpecifier = (
    source: string,
    line: number,
    kind: string,
    specifier: string,
    via = "",
  ): void => {
    const label = `${via}${kind} of ${JSON.stringify(specifier)}`;
    const normalized = specifier.replaceAll("\\", "/");
    const checkDestination = (destination: string) => {
      const resolved = resolveDestination(destination, known);
      const layer = disallowedLayer(resolved);
      if (layer) {
        report(
          source,
          line,
          specifier,
          `${label} resolves to ${resolved} (${layer})`,
        );
      }
    };

    if (
      normalized === "." ||
      normalized === ".." ||
      normalized.startsWith("./") ||
      normalized.startsWith("../")
    ) {
      const sourceDir = normalizePath(source).split("/").slice(0, -1);
      checkDestination(normalizePath([...sourceDir, normalized].join("/")));
      return;
    }
    if (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) {
      report(source, line, specifier, `${label} is an absolute specifier`);
      return;
    }
    if (normalized.startsWith("#")) {
      const imports = options.imports ?? {};
      const targets: unknown[] = [];
      for (const [key, target] of Object.entries(imports)) {
        if (key === normalized) targets.push(target);
        else if (
          key.endsWith("/*") &&
          normalized.startsWith(key.slice(0, -1))
        ) {
          const suffix = normalized.slice(key.length - 1);
          for (const leaf of mappingLeaves(target)) {
            targets.push(
              leaf === null ? null : leaf.replace(/\*$/, suffix.slice(1)),
            );
          }
        } else if (key.endsWith("/") && normalized.startsWith(key)) {
          for (const leaf of mappingLeaves(target)) {
            targets.push(
              leaf === null ? null : leaf + normalized.slice(key.length),
            );
          }
        }
      }
      if (targets.length === 0) {
        report(
          source,
          line,
          specifier,
          `${label} has no package.json imports mapping, so its target cannot be checked`,
        );
        return;
      }
      for (const target of targets) {
        for (const leaf of mappingLeaves(target)) {
          if (leaf === null) continue;
          // Mapping targets resolve from the package root, not the source.
          if (leaf.startsWith("./") || leaf.startsWith("../")) {
            const resolved = resolveDestination(normalizePath(leaf), known);
            const layer = disallowedLayer(resolved);
            if (layer) {
              report(
                source,
                line,
                specifier,
                `${label} maps to ${JSON.stringify(leaf)}, which resolves to ${resolved} (${layer})`,
              );
            }
          } else {
            checkSpecifier(source, line, kind, leaf, `${label} maps to `);
          }
        }
      }
      return;
    }
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(normalized)?.[1];
    if (scheme) {
      const lower = scheme.toLowerCase();
      if (lower === "node") {
        if (!BUILTINS.has(normalized) && !BUILTINS.has(normalized.slice(5))) {
          report(
            source,
            line,
            specifier,
            `${label} is not a Node.js built-in module`,
          );
        }
      } else if (lower !== "bun") {
        const what =
          lower === "http" ||
          lower === "https" ||
          lower === "ws" ||
          lower === "wss"
            ? "a remote specifier"
            : `a "${lower}:" specifier that cannot be checked`;
        report(source, line, specifier, `${label} is ${what}`);
      }
      return;
    }
    if (normalized === "bun" || BUILTINS.has(normalized)) return;
    const root = packageRoot(normalized);
    if (root === ALLOWED_RUNTIME_PACKAGE) return;
    if (root === packageName) {
      // Self-reference resolves into this repository's own tree.
      const rest = normalized.slice(root.length).replace(/^\//, "");
      checkDestination(normalizePath(rest || "src/main.ts"));
      return;
    }
    report(
      source,
      line,
      specifier,
      `${label} loads package ${JSON.stringify(root)}, which is not a permitted general-purpose package (only "${ALLOWED_RUNTIME_PACKAGE}", built-ins and sibling helpers may load)`,
    );
  };

  for (const file of files) {
    if (!isGenericSource(file.path)) continue;
    const source = normalizePath(file.path);
    const { loads, computed } = scanModuleLoads(file.text);
    for (const load of loads) {
      checkSpecifier(source, load.line, load.kind, load.specifier);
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
      report(
        source,
        load.line,
        "",
        `${label} is unsupported — it cannot be checked against the generic utility boundary; use a string-literal specifier`,
      );
    }
  }

  diagnostics.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.line - b.line ||
      a.specifier.localeCompare(b.specifier),
  );
  return diagnostics.map((diagnostic) => diagnostic.message);
}

/** Checks the actual generic tree (src/utils) under a repository root. */
export function checkGenericUtilityTree(root: string): string[] {
  let options: GenericUtilityOptions = {};
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    if (typeof manifest === "object" && manifest !== null) {
      const record = manifest as Record<string, unknown>;
      options = {
        packageName: typeof record.name === "string" ? record.name : undefined,
        imports:
          typeof record.imports === "object" && record.imports !== null
            ? (record.imports as Record<string, unknown>)
            : undefined,
      };
    }
  } catch {
    // No readable manifest: defaults apply and the source check still runs.
  }
  const files: SourceFile[] = [];
  const srcDir = join(root, "src");
  if (existsSync(srcDir)) {
    for (const rel of readdirSync(srcDir, { recursive: true })) {
      const path = `src/${String(rel).replaceAll("\\", "/")}`;
      // Every src/ file grounds resolution; only generic sources are read.
      files.push({
        path,
        text: isGenericSource(path)
          ? readFileSync(join(root, path), "utf8")
          : "",
      });
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return checkGenericUtilityBoundaries(files, options);
}

if (import.meta.main) {
  const violations = checkGenericUtilityTree(join(import.meta.dir, ".."));
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `generic utility boundaries: ${violations.length} violation(s) — src/utils is a closed layer`,
    );
    process.exit(1);
  }
  console.log(
    "generic utility boundaries: src/utils depends only on sibling helpers, built-ins and permitted packages",
  );
}
