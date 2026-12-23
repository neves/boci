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
import {
  checkImportBoundaries,
  type ImportBoundaryOptions,
  normalizePath,
  readPackageBoundaryOptions,
} from "./import-boundaries-lib.ts";
import { SOURCE_EXTENSIONS, type SourceFile } from "./runtime-dependencies.ts";

export type ProductionImportOptions = ImportBoundaryOptions;

// Forbidden destinations, keyed by exact top-level directory: similar
// prefixes (test-utils/, scripts-extra/, src/testing/) are not these.
const FORBIDDEN: Record<string, string> = {
  test: "tests (test/)",
  scripts: "development scripts (scripts/)",
  tools: "extraction tools (tools/)",
  bench: "benchmarks (bench/)",
};

function isProductionSource(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase();
  return (
    normalized.startsWith("src/") &&
    SOURCE_EXTENSIONS.some((ext) => normalized.endsWith(ext))
  );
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
  return checkImportBoundaries(
    files,
    {
      isSource: isProductionSource,
      disallowedLayer: forbiddenLayer,
      relocate: RELOCATE,
      boundaryName: "production import boundary",
      absoluteSpecifierMessage: (label) =>
        `${label} is an absolute specifier that cannot be checked against the production import boundary`,
      checkScheme: (scheme, _normalized, label) => {
        if (scheme !== "node" && scheme !== "bun") {
          return `${label} is a "${scheme}:" specifier that cannot be checked against the production import boundary`;
        }
        return undefined;
      },
    },
    options,
  );
}

/** Checks the actual production tree (src/) under a repository root. */
export function checkProductionImportTree(root: string): {
  violations: string[];
  productionModules: number;
} {
  const options = readPackageBoundaryOptions(root);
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
