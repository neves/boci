import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkUnsafeAssertions,
  checkUnsafeAssertionTree,
  inventoryUnsafeAssertions,
  scanUnsafeAssertions,
  type UnsafeAssertionRule,
} from "../../scripts/unsafe-assertions.ts";

const root = join(import.meta.dir, "..", "..");

test("unsafe assertion budget: an added cast fails while a quoted example passes", () => {
  const clean = [
    {
      path: "src/example.ts",
      text: [
        `export const label = "cast it as any or as never";`,
        "export const template = `also as any in display text`;",
        "// a comment mentioning x as any is not a cast",
        "export const value = 1;",
        "",
      ].join("\n"),
    },
  ];
  const baseline = inventoryUnsafeAssertions(clean);
  expect(baseline).toEqual([]);
  expect(checkUnsafeAssertions(clean, baseline)).toEqual([]);

  const dirty = [
    {
      path: "src/example.ts",
      text: `${clean[0]!.text}export const unsafe = value as any;\n`,
    },
  ];
  const violations = checkUnsafeAssertions(dirty, baseline);
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("src/example.ts");
  expect(violations[0]).toContain("as-any");
});

test("unsafe assertion budget: a same-count replacement in another expression fails", () => {
  const before = [
    {
      path: "src/example.ts",
      text: "export const first = input as never;\n",
    },
  ];
  const baseline = inventoryUnsafeAssertions(before);
  expect(checkUnsafeAssertions(before, baseline)).toEqual([]);

  // Total count stays flat, but the cast moved to a different expression:
  // the new occurrence is unbudgeted and the old entry is stale.
  const relocated = [
    {
      path: "src/example.ts",
      text: "export const second = other as never;\n",
    },
  ];
  const violations = checkUnsafeAssertions(relocated, baseline);
  expect(violations).toHaveLength(2);
  expect(violations.join("\n")).toContain("new unsafe assertion");
  expect(violations.join("\n")).toContain("stale baseline entry");
});

test("unsafe assertion budget: deleting a legacy cast and its entry passes, a stale entry fails", () => {
  const legacy = [
    {
      path: "test/example.test.ts",
      text: "expect(parse(cases)).toEqual(cases as never);\n",
    },
  ];
  const baseline = inventoryUnsafeAssertions(legacy);
  expect(baseline).toHaveLength(1);
  expect(baseline[0]!.count).toBe(1);

  const cleaned = [
    {
      path: "test/example.test.ts",
      text: "expect(parse(cases)).toEqual(cases);\n",
    },
  ];
  // Cast removed but exemption kept: stale.
  const stale = checkUnsafeAssertions(cleaned, baseline);
  expect(stale).toHaveLength(1);
  expect(stale[0]).toContain("stale baseline entry");
  // Cast and entry both removed: passes.
  expect(checkUnsafeAssertions(cleaned, [])).toEqual([]);
});

test("unsafe assertion budget: a duplicate cannot reuse an existing exemption", () => {
  const one = [
    {
      path: "src/example.ts",
      text: "export const value = input as never;\n",
    },
  ];
  const baseline = inventoryUnsafeAssertions(one);
  const duplicated = [
    {
      path: "src/example.ts",
      text: "export const value = input as never;\nexport const value = input as never;\n",
    },
  ];
  const violations = checkUnsafeAssertions(duplicated, baseline);
  expect(violations).toHaveLength(1);
  expect(violations[0]).toContain("new unsafe assertion");
});

test("unsafe assertion budget: unrelated line movement does not change identity", () => {
  const before = [
    {
      path: "src/example.ts",
      text: "export const value = input as never;\n",
    },
  ];
  const baseline = inventoryUnsafeAssertions(before);
  const moved = [
    {
      path: "src/example.ts",
      text: "\n\n// unrelated comment\n\nexport const value = input as never;\n",
    },
  ];
  expect(checkUnsafeAssertions(moved, baseline)).toEqual([]);
  expect(inventoryUnsafeAssertions(moved)).toEqual(baseline);
});

test("unsafe assertion budget: multiline, chained, nested and angle-bracket casts are caught", () => {
  const cases: [string, UnsafeAssertionRule][] = [
    ["export const a = input as\n  any;\n", "as-any"],
    ["export const a = input as unknown as never;\n", "as-never"],
    ["export const a = (input as any) as string;\n", "as-any"],
    ["export const a = input as never as object;\n", "as-never"],
    ["export const a = <any>input;\n", "angle-any"],
    ["export const a = <never>input;\n", "angle-never"],
    ["export const a = input as (any);\n", "as-any"],
    ["export const a = input as any[];\n", "as-any"],
    ["export const a = input as Array<never>;\n", "as-never"],
    ["export const a = `value ${(input as any).x}`;\n", "as-any"],
    ["export const a = input as Record<string, any>;\n", "as-any"],
  ];
  for (const [text, rule] of cases) {
    const found = scanUnsafeAssertions({ path: "src/example.ts", text });
    expect(found.map((entry) => entry.rule)).toEqual([rule]);
  }
  // Both halves of a nested pair are separate occurrences.
  const nested = scanUnsafeAssertions({
    path: "src/example.ts",
    text: "export const a = (input as any) as never;\n",
  });
  expect(nested.map((entry) => entry.rule)).toEqual(["as-any", "as-never"]);
});

test("unsafe assertion budget: declaration types, aliases and member names are not casts", () => {
  const text = [
    `import { helper as any } from "./helper.ts";`,
    `export { helper as never };`,
    "declare const anything: any;",
    "declare function fail(): never;",
    "type Pending = Promise<never>;",
    "type Anything = Array<any>;",
    "type Filtered = { [K in 'a' | 'b' as never]: string };",
    "export const shaped = input as { any: string; never: number };",
    "export const pending = new Promise<never>(() => {});",
    "export const label = 'as any';",
    "",
  ].join("\n");
  expect(scanUnsafeAssertions({ path: "src/example.ts", text })).toEqual([]);
  // Angle-bracket assertions are not legal in .tsx, where <any> is JSX.
  expect(
    scanUnsafeAssertions({
      path: "src/example.tsx",
      text: "export const el = <any>input;\n",
    }),
  ).toEqual([]);
});

test("unsafe assertion budget: current tree passes and a second scan is identical", async () => {
  const first = checkUnsafeAssertionTree(root);
  expect(first.violations).toEqual([]);
  expect(first.scannedFiles).toBeGreaterThan(100);
  expect(first.assertions).toBeGreaterThan(0);

  const second = checkUnsafeAssertionTree(root);
  expect(second).toEqual(first);

  // The checked-in inventory is exactly the current scan: no stale or
  // missing entries, in deterministic order.
  const baselineText = await Bun.file(
    join(root, "scripts/unsafe-assertions-baseline.json"),
  ).text();
  const baseline: unknown = JSON.parse(baselineText);
  expect(baseline).toMatchObject({ version: 1 });
  const entries = (baseline as { entries: unknown }).entries;
  expect(Array.isArray(entries)).toBe(true);
  expect(entries).toEqual(first.inventory);

  // Ordinary verification always runs the check, without a Git base.
  const verify = await Bun.file(join(root, "scripts/verify.ts")).text();
  expect(verify).toContain("scripts/unsafe-assertions.ts");
}, 30_000);

test("unsafe assertion budget: synthetic tree scans production, tooling and tests, ignores generated output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-unsafe-assertions-"));
  try {
    for (const sub of ["src", "scripts", "test", "bench", "dist"]) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    await Bun.write(
      join(dir, "scripts/unsafe-assertions-baseline.json"),
      JSON.stringify({ version: 1, entries: [] }),
    );
    // Generated output is not inventoried.
    await Bun.write(join(dir, "dist/bundle.ts"), "const a = x as any;\n");
    expect(checkUnsafeAssertionTree(dir).violations).toEqual([]);

    await Bun.write(join(dir, "test/probe.test.ts"), "const a = x as any;\n");
    const dirty = checkUnsafeAssertionTree(dir);
    expect(dirty.violations).toHaveLength(1);
    expect(dirty.violations[0]).toContain("test/probe.test.ts");

    await Bun.write(join(dir, "test/probe.test.ts"), "const a = x;\n");
    expect(checkUnsafeAssertionTree(dir).violations).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
