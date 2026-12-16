import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkGenericUtilityBoundaries,
  checkGenericUtilityTree,
} from "../../scripts/generic-utility-boundaries.ts";
import { planVerification } from "../../scripts/verify-lib.ts";

const root = join(import.meta.dir, "..", "..");

test("generic utility boundary: a sibling barrel into the boci library fails with the normalized edge", () => {
  const violations = checkGenericUtilityBoundaries([
    {
      path: "src/utils/helper.ts",
      text: `import { mode } from "./barrel.ts";\nexport const value = mode;\n`,
    },
    {
      path: "src/utils/barrel.ts",
      text: `export * from "../lib/posixMode.ts";\n`,
    },
    { path: "src/lib/posixMode.ts", text: `export const mode = 0o600;\n` },
    // A passing path through two generic helpers, plus a built-in.
    {
      path: "src/utils/outer.ts",
      text: `import { inner } from "./inner.ts";\nexport const outer = inner;\n`,
    },
    {
      path: "src/utils/inner.ts",
      text: `import { leaf } from "./leaf.ts";\nimport { readFileSync } from "node:fs";\nexport const inner = leaf + typeof readFileSync;\n`,
    },
    { path: "src/utils/leaf.ts", text: `export const leaf = 1;\n` },
  ]);
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("src/utils/barrel.ts:1");
  expect(violations[0]).toContain('"../lib/posixMode.ts"');
  expect(violations[0]).toContain("src/lib/posixMode.ts");
  expect(violations[0]).toContain("boci library");
  expect(violations[0]).toContain("move");
});

test("generic utility boundary: every disallowed layer fails, including the previous permission dependency", () => {
  const cases: [string, string][] = [
    ["../commands/iam/list.ts", "commands"],
    ["../core/cli.ts", "engine"],
    ["../main.ts", "engine"],
    ["../lib/applyUserOnlyPermissions.ts", "boci library"],
    ["../lib/ensureDirectory.ts", "boci library"],
    ["../../spec/iam.json", "embedded service data"],
    ["../../test/unit/example.test.ts", "tests"],
    ["../../scripts/verify.ts", "tooling"],
    ["../../tools/extract/program.py", "tooling"],
    ["../../bench/bench.ts", "tooling"],
    ["../../../outside.ts", "outside"],
    ["left-pad", "package"],
    ["oci-common", "package"],
    ["https://example.invalid/module.ts", "remote"],
    ["/tmp/module.ts", "absolute"],
  ];
  for (const [specifier, label] of cases) {
    const violations = checkGenericUtilityBoundaries([
      {
        path: "src/utils/probe.ts",
        text: `import value from ${JSON.stringify(specifier)};\nexport default value;\n`,
      },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/utils/probe.ts:1");
    expect(violations[0]).toContain(label);
  }
});

test("generic utility boundary: sibling helpers, built-ins and permitted packages pass", () => {
  const text = [
    `import { a } from "./a.ts";`,
    `import { b } from "./sub";`,
    `import { c } from "../utils/c";`,
    `import { readFileSync } from "node:fs";`,
    `import { readFile } from "fs/promises";`,
    `import { join } from "path";`,
    `import { $ } from "bun";`,
    `import { Database } from "bun:sqlite";`,
    `import jmespath from "jmespath";`,
    `import search from "jmespath/search";`,
    `export { a } from "./a.ts";`,
    `const lazy = await import("./lazy.ts");`,
    // Examples in comments and strings are not dependencies.
    `// import { mode } from "../lib/posixMode.ts";`,
    `/* export * from "../core/cli.ts"; */`,
    `const example = "require('../commands/iam/list.ts')";`,
    "const prose = `await import('../../spec/iam.json')`;",
    ``,
  ].join("\n");
  expect(
    checkGenericUtilityBoundaries([
      { path: "src/utils/probe.ts", text },
      { path: "src/utils/a.ts", text: "export const a = 1;\n" },
      { path: "src/utils/sub/index.ts", text: "export const b = 2;\n" },
      { path: "src/utils/c.ts", text: "export const c = 3;\n" },
      { path: "src/utils/lazy.ts", text: "export const lazy = 4;\n" },
    ]),
  ).toEqual([]);
});

test("generic utility boundary: path normalization and load forms cannot evade the check", () => {
  const known = [
    { path: "src/lib/posixMode.ts", text: "export const mode = 0o600;\n" },
    {
      path: "src/lib/sub/index.ts",
      text: "export const sub = true;\n",
    },
  ];
  const evasions: [string, string][] = [
    // Windows separators, on any host.
    [
      `import { mode } from "..\\\\lib\\\\posixMode.ts";`,
      "src/lib/posixMode.ts",
    ],
    // Parent segments that wander and come back.
    [
      `import { mode } from "./sub/../../lib/posixMode";`,
      "src/lib/posixMode.ts",
    ],
    [
      `import { mode } from "../lib/../lib/posixMode.ts";`,
      "src/lib/posixMode.ts",
    ],
    // Extension variant naming the TypeScript source.
    [`import { mode } from "../lib/posixMode.js";`, "src/lib/posixMode.ts"],
    // Directory index.
    [`import { sub } from "../lib/sub";`, "src/lib/sub/index.ts"],
    // Case-insensitive filesystems resolve this on Windows/macOS.
    [`import { mode } from "../LIB/posixMode.ts";`, "src/lib/posixMode.ts"],
    // Type-only, re-export, dynamic and require forms are dependencies too.
    [
      `import type { Mode } from "../lib/posixMode.ts";`,
      "src/lib/posixMode.ts",
    ],
    [
      `export type { Mode } from "../lib/posixMode.ts";`,
      "src/lib/posixMode.ts",
    ],
    [`export * from "../lib/posixMode.ts";`, "src/lib/posixMode.ts"],
    [
      `const lazy = await import("../lib/posixMode.ts");`,
      "src/lib/posixMode.ts",
    ],
    [`const req = require("../lib/posixMode.ts");`, "src/lib/posixMode.ts"],
    [
      `const resolved = require.resolve("../lib/posixMode.ts");`,
      "src/lib/posixMode.ts",
    ],
    // Self-reference through the package name resolves into the same tree.
    [
      `import { mode } from "boci-cli/src/lib/posixMode.ts";`,
      "src/lib/posixMode.ts",
    ],
  ];
  for (const [text, destination] of evasions) {
    const violations = checkGenericUtilityBoundaries([
      { path: "src/utils/probe.ts", text: `${text}\n` },
      ...known,
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(destination);
  }

  // A source path spelled with Windows separators is normalized too.
  const windowsSource = checkGenericUtilityBoundaries([
    {
      path: "src\\utils\\probe.ts",
      text: `import { mode } from "..\\\\lib\\\\posixMode.ts";\n`,
    },
    ...known,
  ]);
  expect(windowsSource).toHaveLength(1);
  expect(windowsSource[0]).toContain("src/utils/probe.ts:1");

  // Subpath imports resolve through the manifest mapping; unmapped ones
  // cannot be verified and fail closed.
  const mapped = checkGenericUtilityBoundaries(
    [
      {
        path: "src/utils/probe.ts",
        text: `import { mode } from "#posix-mode";\n`,
      },
      ...known,
    ],
    { imports: { "#posix-mode": "./src/lib/posixMode.ts" } },
  );
  expect(mapped).toHaveLength(1);
  expect(mapped[0]).toContain("src/lib/posixMode.ts");
  const unmapped = checkGenericUtilityBoundaries([
    { path: "src/utils/probe.ts", text: `import x from "#mystery";\n` },
  ]);
  expect(unmapped).toHaveLength(1);
  expect(unmapped[0]).toContain("#mystery");

  // Computed loading cannot be checked and fails closed.
  const computed = checkGenericUtilityBoundaries([
    {
      path: "src/utils/probe.ts",
      text: `const name = "../lib/posixMode.ts";\nawait import(name);\n`,
    },
  ]);
  expect(computed).toHaveLength(1);
  expect(computed[0]).toContain("unsupported");
});

test("generic utility boundary: diagnostics are sorted by source, line and specifier", () => {
  const violations = checkGenericUtilityBoundaries([
    {
      path: "src/utils/zeta.ts",
      text: `import a from "../lib/a.ts";\nimport b from "../core/b.ts";\n`,
    },
    {
      path: "src/utils/alpha.ts",
      text: `import c from "../commands/c.ts";\n`,
    },
  ]);
  expect(violations.map((v) => v.split(":")[0])).toEqual([
    "src/utils/alpha.ts",
    "src/utils/zeta.ts",
    "src/utils/zeta.ts",
  ]);
  expect(violations[1]).toContain("src/lib/a.ts");
  expect(violations[2]).toContain("src/core/b.ts");
});

test("generic utility boundary: the real generic tree passes and verification discovers the check", async () => {
  expect(checkGenericUtilityTree(root)).toEqual([]);

  // Offline verification runs the boundary script even for a scoped change,
  // and a generic-utility edit selects this test file.
  const verify = await Bun.file(join(root, "scripts/verify.ts")).text();
  expect(verify).toContain("scripts/generic-utility-boundaries.ts");
  const plan = planVerification(["src/utils/zip.ts"], {
    hasResultsFile: true,
  });
  expect(plan.unitFiles).toContain(
    "test/unit/generic-utility-boundaries.test.ts",
  );

  // A synthetic dependency on the permission sidecar, checked from disk,
  // fails: this is the dependency ticket 11 removed.
  const dir = await mkdtemp(join(tmpdir(), "boci-generic-boundary-"));
  try {
    await mkdir(join(dir, "src/utils"), { recursive: true });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ name: "boci-cli" }),
    );
    await Bun.write(
      join(dir, "src/lib/posixMode.ts"),
      "export const mode = 0o600;\n",
    );
    await Bun.write(
      join(dir, "src/utils/probe.ts"),
      `import { mode } from "../lib/posixMode.ts";\nexport const value = mode;\n`,
    );
    const violations = checkGenericUtilityTree(dir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/utils/probe.ts:1");
    expect(violations[0]).toContain("src/lib/posixMode.ts");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
