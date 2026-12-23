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
  checkImportBoundaries,
  type ImportBoundaryOptions,
  normalizePath,
  readPackageBoundaryOptions,
} from "./import-boundaries-lib.ts";
import {
  ALLOWED_RUNTIME_PACKAGE,
  SOURCE_EXTENSIONS,
  type SourceFile,
} from "./runtime-dependencies.ts";

export type GenericUtilityOptions = ImportBoundaryOptions;

const BUILTINS = new Set(builtinModules);

function isGenericSource(path: string): boolean {
  const normalized = normalizePath(path).toLowerCase();
  return (
    normalized.startsWith("src/utils/") &&
    SOURCE_EXTENSIONS.some((ext) => normalized.endsWith(ext))
  );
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
  return checkImportBoundaries(
    files,
    {
      isSource: isGenericSource,
      disallowedLayer,
      relocate: RELOCATE,
      boundaryName: "generic utility boundary",
      absoluteSpecifierMessage: (label) => `${label} is an absolute specifier`,
      checkScheme: (scheme, normalized, label) => {
        if (scheme === "node") {
          if (!BUILTINS.has(normalized) && !BUILTINS.has(normalized.slice(5))) {
            return `${label} is not a Node.js built-in module`;
          }
          return undefined;
        }
        if (scheme !== "bun") {
          const what =
            scheme === "http" ||
            scheme === "https" ||
            scheme === "ws" ||
            scheme === "wss"
              ? "a remote specifier"
              : `a "${scheme}:" specifier that cannot be checked`;
          return `${label} is ${what}`;
        }
        return undefined;
      },
      checkBarePackage: (root, normalized, label) => {
        if (normalized === "bun" || BUILTINS.has(normalized)) return undefined;
        if (root === ALLOWED_RUNTIME_PACKAGE) return undefined;
        return `${label} loads package ${JSON.stringify(root)}, which is not a permitted general-purpose package (only "${ALLOWED_RUNTIME_PACKAGE}", built-ins and sibling helpers may load)`;
      },
    },
    options,
  );
}

/** Checks the actual generic tree (src/utils) under a repository root. */
export function checkGenericUtilityTree(root: string): string[] {
  const options = readPackageBoundaryOptions(root);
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
