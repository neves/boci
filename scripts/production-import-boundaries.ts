// Production import boundary: production code (src/, the tree package.json
// ships and src/main.ts enters) must not acquire dependencies on test
// harnesses, development scripts, benchmarks or extraction tools, even
// through a local re-export. Embedded spec assets (spec/), the version
// metadata (package.json), production-to-production edges and the inverse
// tooling-to-production edges stay legal; package policy itself is
// scripts/runtime-dependencies.ts. `bun run verify` runs this script on
// every invocation, and test/unit/production-import-boundaries.test.ts
// validates it against synthetic graphs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scanModuleLoads, type SourceFile } from "./runtime-dependencies.ts";

export type ProductionImportOptions = {
  /** Package name for self-reference specifiers, e.g. "boci-cli/test/x.ts". */
  packageName?: string;
  /** package.json "imports" mapping for # specifiers. */
  imports?: Record<string, unknown>;
};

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

// Forbidden destinations, keyed by exact top-level directory: similar
// prefixes (test-utils/, scripts-extra/, src/testing/) are not these.
const FORBIDDEN: Record<string, string> = {
  test: "tests (test/)",
  scripts: "development scripts (scripts/)",
  tools: "extraction tools (tools/)",
  bench: "benchmarks (bench/)",
};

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

function isProductionSource(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase();
  return (
    normalized.startsWith("src/") &&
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

/** The forbidden layer a resolved destination belongs to, if any. */
function forbiddenLayer(destination: string): string | undefined {
  const lower = destination.toLowerCase();
  const top = lower.split("/")[0] ?? "";
  if (top in FORBIDDEN) return FORBIDDEN[top];
  if (lower === ".." || lower.startsWith("../")) {
    return "outside the repository";
  }
  return undefined;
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
  "production code (src/) must not depend on tests, scripts, tools or bench — move the shared behavior into src/ (src/lib or src/utils) and let tooling import it from there";

/**
 * Checks every production module in `files` (src/**, regardless of CLI
 * reachability); the remaining files only ground path resolution
 * (directory indexes, extension variants), so tooling importing
 * production code is never flagged. Returns sorted diagnostics.
 */
export function checkProductionImportBoundaries(
  files: SourceFile[],
  options: ProductionImportOptions = {},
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
      const layer = forbiddenLayer(resolved);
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
      report(
        source,
        line,
        specifier,
        `${label} is an absolute specifier that cannot be checked against the production import boundary`,
      );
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
            const layer = forbiddenLayer(resolved);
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
      if (lower !== "node" && lower !== "bun") {
        report(
          source,
          line,
          specifier,
          `${label} is a "${lower}:" specifier that cannot be checked against the production import boundary`,
        );
      }
      return;
    }
    const root = packageRoot(normalized);
    if (root === packageName) {
      // Self-reference resolves into this repository's own tree.
      const rest = normalized.slice(root.length).replace(/^\//, "");
      checkDestination(normalizePath(rest || "src/main.ts"));
    }
    // Built-ins and packages are runtime-dependencies.ts policy, not an
    // internal edge; only destinations inside this tree are classified.
  };

  for (const file of files) {
    if (!isProductionSource(file.path)) continue;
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
        `${label} is unsupported — it cannot be checked against the production import boundary; use a string-literal specifier`,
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

/** Checks the actual production tree (src/) under a repository root. */
export function checkProductionImportTree(root: string): {
  violations: string[];
  productionModules: number;
} {
  let options: ProductionImportOptions = {};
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
  const files: SourceFile[] = [{ path: "package.json", text: "" }];
  const srcDir = join(root, "src");
  if (existsSync(srcDir)) {
    for (const rel of readdirSync(srcDir, { recursive: true })) {
      const path = `src/${String(rel).replaceAll("\\", "/")}`;
      // Every src/ file grounds resolution; only production sources are read.
      files.push({
        path,
        text: isProductionSource(path)
          ? readFileSync(join(root, path), "utf8")
          : "",
      });
    }
  }
  // Names only (contents never read, generated spec included) ground
  // resolution of the legal spec/ assets and the forbidden destinations.
  // test/ is classified by directory alone and is not enumerated.
  for (const dir of ["spec", "scripts", "tools", "bench"]) {
    const abs = join(root, dir);
    if (!existsSync(abs)) continue;
    for (const rel of readdirSync(abs, { recursive: true })) {
      files.push({
        path: `${dir}/${String(rel).replaceAll("\\", "/")}`,
        text: "",
      });
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    violations: checkProductionImportBoundaries(files, options),
    productionModules: files.filter((file) => isProductionSource(file.path))
      .length,
  };
}

if (import.meta.main) {
  const { violations, productionModules } = checkProductionImportTree(
    join(import.meta.dir, ".."),
  );
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(
      `production import boundaries: ${violations.length} violation(s) across ${productionModules} production module(s) — src/ must not depend on test/, scripts/, tools/ or bench/`,
    );
    process.exit(1);
  }
  console.log(
    `production import boundaries: ${productionModules} production module(s) scanned; none depends on test/, scripts/, tools/ or bench/`,
  );
}
