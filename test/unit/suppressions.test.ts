import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkSuppressionTree,
  checkSuppressions,
  inventorySuppressions,
  pruneSuppressionBaseline,
  scanSuppressions,
} from "../../scripts/suppressions.ts";

const root = join(import.meta.dir, "..", "..");

test("suppression policy: a real ts-ignore fails while identical text in a string passes", () => {
  const clean = [
    {
      path: "src/example.ts",
      text: [
        `export const label = "// @ts-ignore";`,
        "export const template = `// @ts-nocheck and eslint-disable`;",
        "// prose mentioning @ts-ignore and eslint-disable-next-line is fine",
        "/* a block comment about @ts-expect-error is not a directive */",
        "export const value = 1;",
        "",
      ].join("\n"),
    },
  ];
  expect(scanSuppressions(clean[0]!)).toEqual([]);
  expect(checkSuppressions(clean, [])).toEqual([]);

  const dirty = [
    {
      path: "src/example.ts",
      text: `${clean[0]!.text}// @ts-ignore\nexport const unsafe: number = "x";\n`,
    },
  ];
  const violations = checkSuppressions(dirty, []);
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("src/example.ts:6");
  expect(violations[0]).toContain("@ts-ignore");
});

test("suppression policy: file-wide and inline lint disables and ts-nocheck are rejected", () => {
  const cases: [string, string][] = [
    ["/* eslint-disable no-console */\nconsole.log(1);\n", "eslint-disable"],
    [
      "// eslint-disable-next-line no-console\nconsole.log(1);\n",
      "eslint-disable-next-line",
    ],
    [
      "console.log(1); // eslint-disable-line no-console\n",
      "eslint-disable-line",
    ],
    ["/* oxlint-disable no-console */\nconsole.log(1);\n", "oxlint-disable"],
    [
      "// oxlint-disable-next-line no-console\nconsole.log(1);\n",
      "oxlint-disable-next-line",
    ],
    [
      "console.log(1); // oxlint-disable-line no-console\n",
      "oxlint-disable-line",
    ],
    ["// @ts-nocheck\nexport const a: number = 'x';\n", "@ts-nocheck"],
    ["  //   @ts-ignore\nexport const a: number = 'x';\n", "@ts-ignore"],
    ["/* @ts-ignore */\nexport const a: number = 'x';\n", "@ts-ignore"],
    [
      "/*\n  eslint-disable-next-line no-console\n*/\nconsole.log(1);\n",
      "eslint-disable-next-line",
    ],
    [
      "/**\n * @ts-nocheck\n */\nexport const a: number = 'x';\n",
      "@ts-nocheck",
    ],
    ["/* eslint-disable\n  no-console */\nconsole.log(1);\n", "eslint-disable"],
  ];
  for (const [text, directive] of cases) {
    const found = scanSuppressions({ path: "src/example.ts", text });
    expect(found.map((entry) => entry.directive)).toEqual([
      expect.stringContaining(directive),
    ]);
    const violations = checkSuppressions(
      [{ path: "src/example.ts", text }],
      [],
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/example.ts:");
    expect(violations[0]).toContain(directive);
  }
});

test("suppression policy: a justified negative type fixture passes, blank reasons and other locations fail", () => {
  const fixture = {
    path: "test/type-fixtures/example.ts",
    text: [
      "// @ts-expect-error a string is not assignable to number",
      'export const value: number = "x";',
      "",
    ].join("\n"),
  };
  expect(checkSuppressions([fixture], [])).toEqual([]);
  // Expected errors are permitted, never inventoried as legacy exceptions.
  expect(inventorySuppressions([fixture])).toEqual([]);

  const blank = {
    ...fixture,
    text: "// @ts-expect-error\nexport const value: number = 'x';\n",
  };
  const blankViolations = checkSuppressions([blank], []);
  expect(blankViolations).toHaveLength(1);
  expect(blankViolations[0]).toContain("reason");

  const elsewhere = { ...fixture, path: "src/example.ts" };
  const elsewhereViolations = checkSuppressions([elsewhere], []);
  expect(elsewhereViolations).toHaveLength(1);
  expect(elsewhereViolations[0]).toContain("test/type-fixtures");
});

test("suppression policy: a bypass next to an exempt line still fails", () => {
  const text = [
    "// @ts-expect-error a string is not assignable to number",
    'export const value: number = "x";',
    "// @ts-ignore",
    'export const other: number = "y";',
    "",
  ].join("\n");
  const violations = checkSuppressions(
    [{ path: "test/type-fixtures/example.ts", text }],
    [],
  );
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("@ts-ignore");
});

test("suppression policy: legacy exceptions cannot expand, duplicate, move or go stale", () => {
  const legacy = [
    {
      path: "src/example.ts",
      text: "// eslint-disable-next-line no-control-regex\nexport const re = /\\x1b/;\n",
    },
  ];
  const baseline = inventorySuppressions(legacy);
  expect(baseline).toHaveLength(1);
  expect(baseline[0]!.count).toBe(1);
  expect(checkSuppressions(legacy, baseline)).toEqual([]);

  // Line movement alone does not change identity.
  const moved = [
    { path: "src/example.ts", text: `\n\n// note\n\n${legacy[0]!.text}` },
  ];
  expect(checkSuppressions(moved, baseline)).toEqual([]);

  // A duplicate next to the exempt line cannot reuse the exemption.
  const duplicated = [
    {
      path: "src/example.ts",
      text: `// eslint-disable-next-line no-control-regex\n${legacy[0]!.text}`,
    },
  ];
  expect(checkSuppressions(duplicated, baseline)).toHaveLength(1);

  // Widening the disabled rule list is a new directive.
  const widened = [
    {
      path: "src/example.ts",
      text: "// eslint-disable-next-line no-control-regex, no-console\nexport const re = /\\x1b/;\n",
    },
  ];
  expect(checkSuppressions(widened, baseline).length).toBeGreaterThan(0);

  // Relocating to another file is a new directive plus a stale entry.
  const relocated = [{ ...legacy[0]!, path: "src/other.ts" }];
  expect(checkSuppressions(relocated, baseline)).toHaveLength(2);

  // Removal must be reflected: stale entry fails, removed entry passes.
  const cleaned = [
    { path: "src/example.ts", text: "export const re = /x/;\n" },
  ];
  const stale = checkSuppressions(cleaned, baseline);
  expect(stale).toHaveLength(1);
  expect(stale[0]).toContain("stale");
  expect(checkSuppressions(cleaned, [])).toEqual([]);
});

test("suppression policy: the compiler rejects a stale expected error in an isolated fixture", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-suppressions-"));
  try {
    await Bun.write(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, types: [] },
        include: ["*.ts"],
      }),
    );
    const check = (name: string) => {
      const result = Bun.spawnSync(["bun", "check", name], {
        cwd: dir,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, NO_COLOR: "1" },
      });
      return {
        exitCode: result.exitCode,
        output:
          new TextDecoder().decode(result.stdout) +
          new TextDecoder().decode(result.stderr),
      };
    };

    await Bun.write(
      join(dir, "valid.ts"),
      "// @ts-expect-error a string is not assignable to number\nexport const value: number = 'x';\n",
    );
    expect(check("valid.ts").exitCode).toBe(0);

    await Bun.write(
      join(dir, "stale.ts"),
      "// @ts-expect-error a string is not assignable to number\nexport const value: number = 1;\n",
    );
    const stale = check("stale.ts");
    expect(stale.exitCode).not.toBe(0);
    expect(stale.output).toContain("TS2578");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("suppression policy: current tree passes and matches the reviewed inventory", async () => {
  const first = checkSuppressionTree(root);
  expect(first.violations).toEqual([]);
  expect(first.scannedFiles).toBeGreaterThan(100);
  expect(first.suppressions).toBeGreaterThan(0);

  const second = checkSuppressionTree(root);
  expect(second).toEqual(first);

  const baselineText = await Bun.file(
    join(root, "scripts/suppressions-baseline.json"),
  ).text();
  const baseline: unknown = JSON.parse(baselineText);
  expect(baseline).toMatchObject({ version: 1 });
  const entries = (baseline as { entries: unknown }).entries;
  expect(entries).toEqual(first.inventory);

  // Ordinary verification always runs the check, without a Git base.
  const verify = await Bun.file(join(root, "scripts/verify.ts")).text();
  expect(verify).toContain("scripts/suppressions.ts");
});

test("suppression policy: synthetic tree needs no baseline when clean and pruning removes it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-suppressions-tree-"));
  try {
    for (const sub of ["src", "scripts", "test", "bench", "dist"]) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    await Bun.write(join(dir, "src/clean.ts"), "export const value = 1;\n");
    // Generated output is not inventoried.
    await Bun.write(
      join(dir, "dist/bundle.ts"),
      "// @ts-nocheck\nconst a: number = 'x';\n",
    );
    // No exceptions, so no baseline file is required (or wanted).
    expect(checkSuppressionTree(dir).violations).toEqual([]);

    await Bun.write(
      join(dir, "src/clean.ts"),
      "// eslint-disable-next-line no-console\nconsole.log(1);\n",
    );
    const dirty = checkSuppressionTree(dir);
    expect(dirty.violations).toHaveLength(1);
    expect(dirty.violations[0]).toContain("src/clean.ts");

    // An empty baseline file is itself a violation: delete it instead.
    await Bun.write(join(dir, "src/clean.ts"), "export const value = 1;\n");
    await Bun.write(
      join(dir, "scripts/suppressions-baseline.json"),
      JSON.stringify({ version: 1, entries: [] }),
    );
    expect(checkSuppressionTree(dir).violations).toHaveLength(1);

    // Pruning only shrinks: a stale entry is removed and, with none left,
    // the baseline file goes away.
    await Bun.write(
      join(dir, "scripts/suppressions-baseline.json"),
      JSON.stringify({
        version: 1,
        entries: [
          {
            path: "src/clean.ts",
            directive: "eslint-disable-next-line no-console",
            context: "console.log(1);",
            count: 1,
          },
        ],
      }),
    );
    expect(pruneSuppressionBaseline(dir)).toBe(1);
    expect(
      await Bun.file(join(dir, "scripts/suppressions-baseline.json")).exists(),
    ).toBe(false);
    expect(checkSuppressionTree(dir).violations).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
