/**
 * Shared import boundary engine used by scripts/generic-utility-boundaries.ts
 * and scripts/production-import-boundaries.ts. Handles path normalization,
 * destination resolution, package manifest loading, and specifier checking
 * while delegating layer rules and diagnostic wording to caller policies.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  mappingLeaves,
  packageRoot,
  scanModuleLoads,
  SOURCE_EXTENSIONS,
  type SourceFile,
} from "./runtime-dependencies.ts";

export type ImportBoundaryOptions = {
  /** Package name for self-reference specifiers, e.g. "boci-cli/src/lib/x.ts". */
  packageName?: string;
  /** package.json "imports" mapping for # specifiers. */
  imports?: Record<string, unknown>;
};

export type ImportBoundaryPolicy = {
  /** Selects which files in the input graph are scanned for module loads. */
  isSource: (path: string) => boolean;
  /** Returns the disallowed layer description for a resolved destination, if any. */
  disallowedLayer: (destination: string) => string | undefined;
  /** Relocation guidance appended to every diagnostic message. */
  relocate: string;
  /** Human-readable boundary name used in computed-load diagnostics. */
  boundaryName: string;
  /** Diagnostic problem text for absolute path specifiers. */
  absoluteSpecifierMessage: (label: string) => string;
  /** Validates URL-scheme specifiers (e.g. node:, bun:, file:, https:). */
  checkScheme: (
    scheme: string,
    normalized: string,
    label: string,
  ) => string | undefined;
  /** Optional validator for bare package specifiers other than self-references. */
  checkBarePackage?: (
    root: string,
    normalized: string,
    label: string,
  ) => string | undefined;
};

/** Emitted JavaScript extensions mapped to their TypeScript source variants. */
export const EXTENSION_VARIANTS: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/** Extensions tried when resolving extensionless specifiers and directory indexes. */
export const RESOLVE_EXTENSIONS = [...SOURCE_EXTENSIONS, ".json"];

/** Host-independent path normalization: both separators, dot segments. */
export function normalizePath(path: string): string {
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

/**
 * Resolves a normalized destination against the known files: extensionless
 * specifiers, extension variants and directory indexes name the actual
 * module, matched case-insensitively because Windows/macOS filesystems
 * resolve case variants too. Unknown destinations keep their normalized
 * spelling; the layer is decided by directory either way.
 */
export function resolveDestination(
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

/**
 * Reads packageName and subpath imports from package.json under `root`.
 * Falls back to empty defaults when no readable manifest exists.
 */
export function readPackageBoundaryOptions(
  root: string,
): ImportBoundaryOptions {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    if (typeof manifest === "object" && manifest !== null) {
      const record = manifest as Record<string, unknown>;
      return {
        packageName: typeof record.name === "string" ? record.name : undefined,
        imports:
          typeof record.imports === "object" && record.imports !== null
            ? (record.imports as Record<string, unknown>)
            : undefined,
      };
    }
  } catch {
    return {};
  }
  return {};
}

type Diagnostic = {
  source: string;
  line: number;
  specifier: string;
  message: string;
};

/**
 * Checks every module in `files` matched by `policy.isSource` against the
 * supplied boundary policy; remaining files only ground path resolution
 * (directory indexes, extension variants). Returns sorted diagnostics.
 */
export function checkImportBoundaries(
  files: SourceFile[],
  policy: ImportBoundaryPolicy,
  options: ImportBoundaryOptions = {},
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
      message: `${source}:${line}: ${problem} — ${policy.relocate}`,
    });
  };

  /** Classifies one specifier; `via` prefixes subpath-import targets. */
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
      const layer = policy.disallowedLayer(resolved);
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
      report(source, line, specifier, policy.absoluteSpecifierMessage(label));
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
          if (leaf.startsWith("./") || leaf.startsWith("../")) {
            const resolved = resolveDestination(normalizePath(leaf), known);
            const layer = policy.disallowedLayer(resolved);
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
      const problem = policy.checkScheme(
        scheme.toLowerCase(),
        normalized,
        label,
      );
      if (problem) report(source, line, specifier, problem);
      return;
    }
    const root = packageRoot(normalized);
    if (root === packageName) {
      const rest = normalized.slice(root.length).replace(/^\//, "");
      checkDestination(normalizePath(rest || "src/main.ts"));
      return;
    }
    const problem = policy.checkBarePackage?.(root, normalized, label);
    if (problem) report(source, line, specifier, problem);
  };

  for (const file of files) {
    if (!policy.isSource(file.path)) continue;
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
        `${label} is unsupported — it cannot be checked against the ${policy.boundaryName}; use a string-literal specifier`,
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
