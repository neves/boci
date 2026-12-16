import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkProductionImportBoundaries,
  checkProductionImportTree,
} from "../../scripts/production-import-boundaries.ts";
import { planVerification } from "../../scripts/verify-lib.ts";

const root = join(import.meta.dir, "..", "..");

test("production import boundary: a production barrel re-exporting a test fixture fails with both endpoints", () => {
  const violations = checkProductionImportBoundaries([
    {
      path: "src/main.ts",
      text: `import { fixture } from "./core/barrel.ts";\nexport const value = fixture;\n`,
    },
    {
      path: "src/core/barrel.ts",
      text: `export * from "../../test/fixtures/example.ts";\n`,
    },
    {
      path: "test/fixtures/example.ts",
      text: `export const fixture = 1;\n`,
    },
  ]);
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("src/core/barrel.ts:1");
  expect(violations[0]).toContain('"../../test/fixtures/example.ts"');
  expect(violations[0]).toContain("test/fixtures/example.ts");
  expect(violations[0]).toContain("tests (test/)");
});

test("production import boundary: every prohibited destination is caught via direct and re-exported imports", () => {
  const destinations: [string, string][] = [
    ["../../test/fixtures/example.ts", "tests (test/)"],
    ["../../scripts/verify.ts", "development scripts (scripts/)"],
    ["../../tools/extract/program.ts", "extraction tools (tools/)"],
    ["../../bench/bench.ts", "benchmarks (bench/)"],
  ];
  for (const [specifier, label] of destinations) {
    for (const text of [
      `import value from ${JSON.stringify(specifier)};\nexport default value;\n`,
      `export * from ${JSON.stringify(specifier)};\n`,
      `export { value } from ${JSON.stringify(specifier)};\n`,
    ]) {
      const violations = checkProductionImportBoundaries([
        { path: "src/core/probe.ts", text },
      ]);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("src/core/probe.ts:1");
      expect(violations[0]).toContain(specifier.slice(6));
      expect(violations[0]).toContain(label);
    }
  }
});

test("production import boundary: production, spec, version metadata and inverse tooling imports pass", () => {
  expect(
    checkProductionImportBoundaries([
      {
        path: "src/main.ts",
        text: [
          `import { run } from "./core/cli.ts";`,
          `import pkg from "../package.json" with { type: "json" };`,
          `import index from "../spec/index.json" with { type: "json" };`,
          `import { readFileSync } from "node:fs";`,
          `import jmespath from "jmespath";`,
          // Similar directory prefixes are not the forbidden directories.
          `import { a } from "./testing/helper.ts";`,
          `import { b } from "../test-utils/helper.ts";`,
          `import { c } from "../scripts-extra/helper.ts";`,
          `import { d } from "../toolshed/helper.ts";`,
          `import { e } from "../bench-notes/helper.ts";`,
          `import { f } from "./core/test/helper.ts";`,
          // URLs and examples in strings/comments are not dependencies.
          `const url = "https://example.invalid/test/fixtures/example.ts";`,
          `// import x from "../test/fixtures/example.ts";`,
          `/* export * from "../scripts/verify.ts"; */`,
          "const prose = `await import('../bench/bench.ts')`;",
          `export const value = [run, pkg, index, readFileSync, jmespath, a, b, c, d, e, f, url, prose];`,
          ``,
        ].join("\n"),
      },
      { path: "src/core/cli.ts", text: "export const run = 1;\n" },
      { path: "src/testing/helper.ts", text: "export const a = 1;\n" },
      { path: "src/core/test/helper.ts", text: "export const f = 1;\n" },
      // Tooling intentionally imports production code: inverse edges pass.
      {
        path: "scripts/build.ts",
        text: `import { run } from "../src/core/cli.ts";\nexport const value = run;\n`,
      },
      {
        path: "test/unit/example.test.ts",
        text: `import { run } from "../../src/core/cli.ts";\nexport const value = run;\n`,
      },
      {
        path: "tools/extract/program.ts",
        text: `import { run } from "../../src/core/cli.ts";\nexport const value = run;\n`,
      },
      {
        path: "bench/bench.ts",
        text: `import { run } from "../src/core/cli.ts";\nexport const value = run;\n`,
      },
    ]),
  ).toEqual([]);
});

test("production import boundary: load forms and path normalization cannot evade the check", () => {
  const known = [
    {
      path: "test/fixtures/example.ts",
      text: "export const fixture = 1;\n",
    },
    {
      path: "test/fixtures/sub/index.ts",
      text: "export const sub = true;\n",
    },
  ];
  const evasions: [string, string][] = [
    // Windows separators, on any host.
    [
      `import { fixture } from "..\\\\..\\\\test\\\\fixtures\\\\example.ts";`,
      "test/fixtures/example.ts",
    ],
    // Parent segments that wander and come back.
    [
      `import { fixture } from "./sub/../../../test/fixtures/example";`,
      "test/fixtures/example.ts",
    ],
    [
      `import { fixture } from "../../test/../test/fixtures/example.ts";`,
      "test/fixtures/example.ts",
    ],
    // Extension variant naming the TypeScript source.
    [
      `import { fixture } from "../../test/fixtures/example.js";`,
      "test/fixtures/example.ts",
    ],
    // Directory index.
    [
      `import { sub } from "../../test/fixtures/sub";`,
      "test/fixtures/sub/index.ts",
    ],
    // Case-insensitive filesystems resolve this on Windows/macOS.
    [
      `import { fixture } from "../../TEST/fixtures/example.ts";`,
      "test/fixtures/example.ts",
    ],
    // Type-only, dynamic and require forms are dependencies too.
    [
      `import type { Fixture } from "../../test/fixtures/example.ts";`,
      "test/fixtures/example.ts",
    ],
    [
      `export type { Fixture } from "../../test/fixtures/example.ts";`,
      "test/fixtures/example.ts",
    ],
    [
      `const lazy = await import("../../test/fixtures/example.ts");`,
      "test/fixtures/example.ts",
    ],
    [
      `const req = require("../../test/fixtures/example.ts");`,
      "test/fixtures/example.ts",
    ],
    [
      `const resolved = require.resolve("../../test/fixtures/example.ts");`,
      "test/fixtures/example.ts",
    ],
    // Self-reference through the package name resolves into the same tree.
    [
      `import { fixture } from "boci-cli/test/fixtures/example.ts";`,
      "test/fixtures/example.ts",
    ],
  ];
  for (const [text, destination] of evasions) {
    const violations = checkProductionImportBoundaries([
      { path: "src/core/probe.ts", text: `${text}\n` },
      ...known,
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/core/probe.ts:1");
    expect(violations[0]).toContain(destination);
  }

  // A source path spelled with Windows separators is normalized too.
  const windowsSource = checkProductionImportBoundaries([
    {
      path: "src\\core\\probe.ts",
      text: `import { fixture } from "..\\\\..\\\\test\\\\fixtures\\\\example.ts";\n`,
    },
    ...known,
  ]);
  expect(windowsSource).toHaveLength(1);
  expect(windowsSource[0]).toContain("src/core/probe.ts:1");

  // Subpath imports resolve through the manifest mapping; unmapped ones
  // cannot be verified and fail closed.
  const mapped = checkProductionImportBoundaries(
    [
      {
        path: "src/core/probe.ts",
        text: `import { fixture } from "#fixture";\n`,
      },
      ...known,
    ],
    { imports: { "#fixture": "./test/fixtures/example.ts" } },
  );
  expect(mapped).toHaveLength(1);
  expect(mapped[0]).toContain("test/fixtures/example.ts");
  const mappedSpec = checkProductionImportBoundaries(
    [
      {
        path: "src/core/probe.ts",
        text: `import index from "#spec-index" with { type: "json" };\nexport default index;\n`,
      },
    ],
    { imports: { "#spec-index": "./spec/index.json" } },
  );
  expect(mappedSpec).toEqual([]);
  const unmapped = checkProductionImportBoundaries([
    { path: "src/core/probe.ts", text: `import x from "#mystery";\n` },
  ]);
  expect(unmapped).toHaveLength(1);
  expect(unmapped[0]).toContain("#mystery");

  // Absolute, drive-letter and file: specifiers cannot be classified
  // against the repository tree and fail closed.
  for (const specifier of [
    "/repo/test/fixtures/example.ts",
    "C:\\repo\\test\\fixtures\\example.ts",
    "file:../../test/fixtures/example.ts",
  ]) {
    const violations = checkProductionImportBoundaries([
      {
        path: "src/core/probe.ts",
        text: `import value from ${JSON.stringify(specifier)};\nexport default value;\n`,
      },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/core/probe.ts:1");
  }

  // Computed loading cannot be checked and fails closed.
  const computed = checkProductionImportBoundaries([
    {
      path: "src/core/probe.ts",
      text: `const name = "../../test/fixtures/example.ts";\nawait import(name);\n`,
    },
  ]);
  expect(computed).toHaveLength(1);
  expect(computed[0]).toContain("unsupported");
});

test("production import boundary: diagnostics are sorted by source, line and specifier", () => {
  const violations = checkProductionImportBoundaries([
    {
      path: "src/zeta.ts",
      text: `import a from "../bench/a.ts";\nimport b from "../scripts/b.ts";\n`,
    },
    {
      path: "src/alpha.ts",
      text: `import c from "../test/c.ts";\n`,
    },
  ]);
  expect(violations.map((v) => v.split(":")[0])).toEqual([
    "src/alpha.ts",
    "src/zeta.ts",
    "src/zeta.ts",
  ]);
  expect(violations[1]).toContain("bench/a.ts");
  expect(violations[2]).toContain("scripts/b.ts");
});

test("production import boundary: the real production tree passes and verification discovers the check", async () => {
  const scan = checkProductionImportTree(root);
  expect(scan.productionModules).toBeGreaterThan(0);
  expect(scan.violations).toEqual([]);

  // Offline verification runs the boundary script even for a scoped change,
  // and any production edit selects this test file.
  const verify = await Bun.file(join(root, "scripts/verify.ts")).text();
  expect(verify).toContain("scripts/production-import-boundaries.ts");
  for (const changed of ["src/core/cli.ts", "src/commands/iam/list.ts"]) {
    const plan = planVerification([changed], { hasResultsFile: true });
    expect(plan.unitFiles).toContain(
      "test/unit/production-import-boundaries.test.ts",
    );
  }

  // A synthetic prohibited fixture on disk fails; removing it restores a
  // clean result.
  const dir = await mkdtemp(join(tmpdir(), "boci-production-boundary-"));
  try {
    await mkdir(join(dir, "src/core"), { recursive: true });
    await mkdir(join(dir, "test/fixtures"), { recursive: true });
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ name: "boci-cli" }),
    );
    await Bun.write(
      join(dir, "test/fixtures/example.ts"),
      "export const fixture = 1;\n",
    );
    await Bun.write(
      join(dir, "src/core/barrel.ts"),
      `export * from "../../test/fixtures/example.ts";\n`,
    );
    const dirty = checkProductionImportTree(dir);
    expect(dirty.productionModules).toBe(1);
    expect(dirty.violations).toHaveLength(1);
    expect(dirty.violations[0]).toContain("src/core/barrel.ts:1");
    expect(dirty.violations[0]).toContain("test/fixtures/example.ts");

    await Bun.write(
      join(dir, "src/core/barrel.ts"),
      "export const value = 1;\n",
    );
    const clean = checkProductionImportTree(dir);
    expect(clean.productionModules).toBe(1);
    expect(clean.violations).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
