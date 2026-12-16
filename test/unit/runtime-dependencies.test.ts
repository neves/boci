import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkRuntimeDependencies,
  checkRuntimeManifest,
  checkRuntimeTree,
  scanModuleLoads,
} from "../../scripts/runtime-dependencies.ts";

const root = join(import.meta.dir, "..", "..");
const cleanManifest = {
  name: "boci-cli",
  dependencies: { jmespath: "^0.16.0" },
  devDependencies: { "@types/bun": "latest" },
};

test("runtime dependencies: a second runtime package and an OCI SDK import each fail independently", () => {
  // Synthetic manifest: the extra package is flagged even though the source is clean.
  const manifestViolations = checkRuntimeDependencies({
    manifest: {
      ...cleanManifest,
      dependencies: { jmespath: "^0.16.0", "left-pad": "^1.3.0" },
    },
    files: [{ path: "src/main.ts", text: `import "./core/cli.ts";\n` }],
  });
  expect(manifestViolations).toHaveLength(1);
  expect(manifestViolations[0]).toContain("package.json");
  expect(manifestViolations[0]).toContain("dependencies");
  expect(manifestViolations[0]).toContain('"left-pad"');
  expect(manifestViolations[0]).toContain("jmespath");

  // Synthetic source: an SDK subpackage import is flagged even when the SDK is
  // legitimately present as a development dependency.
  const sourceViolations = checkRuntimeDependencies({
    manifest: {
      ...cleanManifest,
      devDependencies: { "oci-common": "^2.0.0", "@types/bun": "latest" },
    },
    files: [
      {
        path: "src/commands/example.ts",
        text: `import { Region } from "oci-common/lib/region";\n`,
      },
    ],
  });
  expect(sourceViolations).toHaveLength(1);
  expect(sourceViolations[0]).toContain("src/commands/example.ts:1");
  expect(sourceViolations[0]).toContain('"oci-common"');
  expect(sourceViolations[0]).toContain("oci-common/lib/region");
  expect(sourceViolations[0]).toContain("OCI SDK");
});

test("runtime dependencies: optional, peer and bundled declarations cannot smuggle runtime packages", () => {
  for (const field of ["optionalDependencies", "peerDependencies"] as const) {
    const violations = checkRuntimeManifest({
      ...cleanManifest,
      [field]: { "oci-sdk": "^2.0.0" },
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(field);
    expect(violations[0]).toContain('"oci-sdk"');
  }
  for (const bundled of [["jmespath", "oci-sdk"], { "oci-sdk": true }]) {
    const violations = checkRuntimeManifest({
      ...cleanManifest,
      bundledDependencies: bundled,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("bundledDependencies");
    expect(violations[0]).toContain('"oci-sdk"');
  }
  // The allowlisted package may be declared in any runtime scope, and
  // unrelated development tooling stays in its own scope.
  expect(
    checkRuntimeManifest({
      name: "boci-cli",
      dependencies: { jmespath: "^0.16.0" },
      optionalDependencies: { jmespath: "^0.16.0" },
      peerDependencies: { jmespath: "^0.16.0" },
      bundledDependencies: ["jmespath"],
      devDependencies: { "oci-sdk": "^2.0.0", typescript: "^5.0.0" },
    }),
  ).toEqual([]);
  // An alias or non-registry specifier cannot hide another package behind
  // the allowlisted name.
  for (const spec of ["npm:oci-sdk@^2.0.0", "file:../oci-sdk", "catalog:"]) {
    const violations = checkRuntimeManifest({
      ...cleanManifest,
      dependencies: { jmespath: spec },
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("jmespath");
  }
  // Malformed runtime declarations fail closed with a diagnostic.
  expect(
    checkRuntimeManifest({ ...cleanManifest, dependencies: ["jmespath"] })[0],
  ).toContain("dependencies");
  expect(checkRuntimeManifest(null)[0]).toContain("package.json");
  // A subpath-imports mapping cannot redirect a local-looking specifier to
  // a package.
  const importsViolations = checkRuntimeManifest({
    ...cleanManifest,
    imports: { "#sdk": "oci-common", "#local": "./src/lib/local.ts" },
  });
  expect(importsViolations).toHaveLength(1);
  expect(importsViolations[0]).toContain("#sdk");
  expect(importsViolations[0]).toContain("oci-common");
});

test("runtime dependencies: built-ins, Bun APIs, local modules, spec assets and JMESPath pass", () => {
  const text = [
    `import { createHash } from "node:crypto";`,
    `import { readFileSync } from "fs";`,
    `import { readFile } from "fs/promises";`,
    `import { join } from "path";`,
    `import { Database } from "bun:sqlite";`,
    `import { $ } from "bun";`,
    `import jmespath from "jmespath";`,
    `import search from "jmespath/search";`,
    `import { run } from "./core/cli.ts";`,
    `import spec from "../../spec/index.json" with { type: "json" };`,
    `import self from "boci-cli/src/main.ts";`,
    `import local from "#local";`,
    `export { run } from "./core/cli.ts";`,
    `const lazy = await import("./commands/example.ts");`,
    `const fs = require("node:fs");`,
    // Comments, strings, templates and regexes that merely mention a load
    // are examples, not loads.
    `// import { Region } from "oci-common";`,
    `/* const sdk = require("oci-sdk"); */`,
    `const example = "import x from \\"oci-sdk\\"";`,
    'const prose = `await import("oci-common")`;',
    `const pattern = /from "oci-sdk"|require\\("oci-common"\\)/;`,
    `declare module "jmespath" { const value: unknown; }`,
    ``,
  ].join("\n");
  expect(
    checkRuntimeDependencies({
      manifest: {
        ...cleanManifest,
        imports: { "#local": "./src/lib/local.ts" },
      },
      files: [{ path: "src/example.ts", text }],
    }),
  ).toEqual([]);
});

test("runtime dependencies: the scanner extracts every literal load form from syntax fixtures", () => {
  const text = [
    `import def from "./a.ts";`,
    `import { named as alias, type Only } from "./b.ts";`,
    `import type { Shape } from "./c.ts";`,
    `import "./side-effect.ts";`,
    `import { "odd-name" as odd } from "./d.ts";`,
    `export { def } from "./a.ts";`,
    `export * as ns from "./e.ts";`,
    `export type { Shape } from "./c.ts";`,
    `const lazy = await import("./f.ts");`,
    `const templated = await import(\`./g.ts\`);`,
    `const withOptions = await import("./h.json", { with: { type: "json" } });`,
    `const req = require("./i.ts");`,
    `const resolved = require.resolve("./j.ts");`,
    `const meta = import.meta.resolve("./k.ts");`,
    `const bunResolved = Bun.resolveSync("./l.ts", import.meta.dir);`,
    `import from from "./m.ts";`,
    `const inTemplate = \`\${require("./n.ts")}\`;`,
  ].join("\n");
  const { loads, computed } = scanModuleLoads(text);
  expect(computed).toEqual([]);
  expect(loads.map((load) => [load.kind, load.specifier, load.line])).toEqual([
    ["import", "./a.ts", 1],
    ["import", "./b.ts", 2],
    ["import", "./c.ts", 3],
    ["import", "./side-effect.ts", 4],
    ["import", "./d.ts", 5],
    ["export", "./a.ts", 6],
    ["export", "./e.ts", 7],
    ["export", "./c.ts", 8],
    ["dynamic-import", "./f.ts", 9],
    ["dynamic-import", "./g.ts", 10],
    ["dynamic-import", "./h.json", 11],
    ["require", "./i.ts", 12],
    ["require", "./j.ts", 13],
    ["resolve", "./k.ts", 14],
    ["resolve", "./l.ts", 15],
    ["import", "./m.ts", 16],
    ["require", "./n.ts", 17],
  ]);
});

test("runtime dependencies: computed loading is reported as unsupported instead of passing silently", () => {
  const cases: [string, string][] = [
    [`const name = "oci-sdk"; await import(name);`, "dynamic import"],
    ["await import(`oci-${suffix}`);", "dynamic import"],
    [`await import("oci" + "-sdk");`, "dynamic import"],
    [`const sdk = require(name);`, "require"],
    [
      `import { createRequire } from "node:module"; const req = createRequire(import.meta.url);`,
      "createRequire",
    ],
    [`const req = require; req("oci-sdk");`, "require"],
  ];
  for (const [text, label] of cases) {
    const violations = checkRuntimeDependencies({
      manifest: cleanManifest,
      files: [{ path: "src/example.ts", text }],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/example.ts:1");
    expect(violations[0]).toContain(label);
    expect(violations[0]).toContain("unsupported");
  }
});

test("runtime dependencies: scoped roots, remote specifiers and unknown built-ins fail with locations", () => {
  const violations = checkRuntimeDependencies({
    manifest: cleanManifest,
    files: [
      {
        path: "src/scoped.ts",
        text: `\nimport sdk from "@oracle/oci-sdk/lib/index.js";\n`,
      },
      {
        path: "src/remote.ts",
        text: `const remote = await import("https://example.invalid/sdk.ts");\n`,
      },
      {
        path: "src/builtin.ts",
        text: `import thing from "node:not-a-builtin";\n`,
      },
    ],
  });
  expect(violations).toHaveLength(3);
  expect(violations[0]).toContain("src/scoped.ts:2");
  expect(violations[0]).toContain('"@oracle/oci-sdk"');
  expect(violations[1]).toContain("src/remote.ts:1");
  expect(violations[1]).toContain("https://example.invalid/sdk.ts");
  expect(violations[2]).toContain("src/builtin.ts:1");
  expect(violations[2]).toContain("node:not-a-builtin");
});

test("runtime dependencies: the current production tree passes and a synthetic tree is checked from disk", async () => {
  expect(checkRuntimeTree(root)).toEqual([]);
  // Offline verification must run the check even for a scoped change.
  const verify = await Bun.file(join(root, "scripts/verify.ts")).text();
  expect(verify).toContain("scripts/runtime-dependencies.ts");

  const dir = await mkdtemp(join(tmpdir(), "boci-runtime-deps-"));
  try {
    await mkdir(join(dir, "src"), { recursive: true });
    await Bun.write(join(dir, "package.json"), JSON.stringify(cleanManifest));
    await Bun.write(
      join(dir, "src/main.ts"),
      `import { Region } from "oci-common";\n`,
    );
    const violations = checkRuntimeTree(dir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/main.ts:1");
    expect(violations[0]).toContain('"oci-common"');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
