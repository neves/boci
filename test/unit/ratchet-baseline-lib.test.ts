import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectTreeFiles,
  compareStrings,
  isRecord,
  normalizePath,
  parseBaselineEnvelope,
  parseRatchetCliArgs,
  pruneBaseline,
  serializeBaseline,
  validateBaselineShape,
} from "../../scripts/ratchet-baseline-lib.ts";

type SampleEntry = {
  path: string;
  tag: string;
  count: number;
};

function compareSampleEntries(a: SampleEntry, b: SampleEntry): number {
  return compareStrings(a.path, b.path) || compareStrings(a.tag, b.tag);
}

function sampleKey(entry: SampleEntry): string {
  return `${entry.path}\0${entry.tag}`;
}

function parseSampleBaseline(text: string) {
  return parseBaselineEnvelope<SampleEntry>(text, {
    baselinePath: "scripts/sample-baseline.json",
    allowedEntryFields: ["path", "tag", "count"],
    parseEntry: (raw) => {
      if (
        typeof raw.path !== "string" ||
        typeof raw.tag !== "string" ||
        typeof raw.count !== "number"
      ) {
        throw new Error("scripts/sample-baseline.json: invalid entry fields");
      }
      return { path: raw.path, tag: raw.tag, count: raw.count };
    },
    validateShape: (entries) =>
      validateBaselineShape(entries, {
        baselinePath: "scripts/sample-baseline.json",
        compareEntries: compareSampleEntries,
        formatOutOfOrder: (entry) =>
          `scripts/sample-baseline.json: out of order at ${entry.path} ${entry.tag}`,
        validateEntry: (entry, label) =>
          entry.tag.trim() === "" ? [`${label} must have a non-empty tag`] : [],
      }),
  });
}

test("ratchet-baseline-lib: normalizePath, compareStrings, and isRecord", () => {
  expect(normalizePath("src\\core\\main.ts")).toBe("src/core/main.ts");
  expect(normalizePath("./src//nested/../core/./main.ts")).toBe(
    "src/core/main.ts",
  );
  expect(normalizePath("/src/main.ts/")).toBe("src/main.ts");
  expect(normalizePath("")).toBe("");

  expect(compareStrings("a", "b")).toBe(-1);
  expect(compareStrings("b", "a")).toBe(1);
  expect(compareStrings("same", "same")).toBe(0);

  expect(isRecord({ a: 1 })).toBe(true);
  expect(isRecord(null)).toBe(false);
  expect(isRecord([])).toBe(false);
  expect(isRecord("text")).toBe(false);
  expect(isRecord(42)).toBe(false);
});

test("ratchet-baseline-lib: collectTreeFiles filters by scanDirs, extensions, and skipSegments", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-ratchet-collect-"));
  try {
    for (const sub of ["src", "npm", "src/node_modules/pkg", "dist"]) {
      await mkdir(join(dir, sub), { recursive: true });
    }
    await Bun.write(join(dir, "root.ts"), "export const root = 1;\n");
    await Bun.write(join(dir, "README.md"), "# docs\n");
    await Bun.write(join(dir, "src/b.ts"), "export const b = 1;\n");
    await Bun.write(join(dir, "src/a.js"), "export const a = 1;\n");
    await Bun.write(
      join(dir, "src/node_modules/pkg/ignored.ts"),
      "export const ignored = 1;\n",
    );
    await Bun.write(join(dir, "npm/cli.mjs"), "export const cli = 1;\n");
    await Bun.write(join(dir, "dist/out.ts"), "export const out = 1;\n");

    const tsAndJs = collectTreeFiles(dir, {
      scanDirs: ["src", "npm"],
      extensions: [".ts", ".js", ".mjs"],
      skipSegments: new Set(["node_modules", "dist"]),
    });
    expect(tsAndJs.map((file) => file.path)).toEqual([
      "npm/cli.mjs",
      "root.ts",
      "src/a.js",
      "src/b.ts",
    ]);

    const tsOnly = collectTreeFiles(dir, {
      scanDirs: ["src"],
      extensions: [".ts"],
      skipSegments: new Set(["node_modules", "dist"]),
    });
    expect(tsOnly.map((file) => file.path)).toEqual(["root.ts", "src/b.ts"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ratchet-baseline-lib: parseBaselineEnvelope validates envelope and reports error paths", () => {
  const validJson = serializeBaseline<SampleEntry>(
    [{ path: "src/a.ts", tag: "rule-a", count: 2 }],
    "custom note",
  );
  expect(validJson.endsWith("\n")).toBe(true);
  expect(parseSampleBaseline(validJson)).toEqual({
    note: "custom note",
    entries: [{ path: "src/a.ts", tag: "rule-a", count: 2 }],
  });

  expect(
    parseSampleBaseline(JSON.stringify({ version: 1, entries: [] })),
  ).toEqual({
    note: undefined,
    entries: [],
  });

  expect(() => parseSampleBaseline("[]")).toThrow("must be a JSON object");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({ version: 1, entries: [], extra: true }),
    ),
  ).toThrow('unknown field "extra"');
  expect(() =>
    parseSampleBaseline(JSON.stringify({ version: 2, entries: [] })),
  ).toThrow("version must be 1");
  expect(() =>
    parseSampleBaseline(JSON.stringify({ version: 1, note: 123, entries: [] })),
  ).toThrow("note must be a string");
  expect(() =>
    parseSampleBaseline(JSON.stringify({ version: 1, entries: {} })),
  ).toThrow("entries must be an array");
  expect(() =>
    parseSampleBaseline(JSON.stringify({ version: 1, entries: ["bad"] })),
  ).toThrow("every entry must be an object");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [{ path: "src/a.ts", tag: "rule-a", count: 1, extra: 1 }],
      }),
    ),
  ).toThrow('entry has unknown field "extra"');
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [{ path: "src/a.ts", tag: "rule-a", count: 0 }],
      }),
    ),
  ).toThrow("must have a positive integer count");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [{ path: "./src/a.ts", tag: "rule-a", count: 1 }],
      }),
    ),
  ).toThrow("must have a normalized relative path");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [{ path: "src/a.ts", tag: "   ", count: 1 }],
      }),
    ),
  ).toThrow("must have a non-empty tag");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [
          { path: "src/b.ts", tag: "rule-a", count: 1 },
          { path: "src/a.ts", tag: "rule-a", count: 1 },
        ],
      }),
    ),
  ).toThrow("out of order at src/a.ts rule-a");
  expect(() =>
    parseSampleBaseline(
      JSON.stringify({
        version: 1,
        entries: [
          { path: "src/a.ts", tag: "rule-a", count: 1 },
          { path: "src/a.ts", tag: "rule-a", count: 1 },
        ],
      }),
    ),
  ).toThrow("out of order at src/a.ts rule-a");
});

test("ratchet-baseline-lib: pruneBaseline unlink mode shrinks and deletes when empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-ratchet-unlink-"));
  try {
    const baselinePath = join(dir, "baseline.json");

    expect(
      pruneBaseline<SampleEntry>({
        baselinePath,
        emptyPolicy: "unlink",
        parseBaseline: parseSampleBaseline,
        serializeBaseline: (entries, note = "default") =>
          serializeBaseline(entries, note),
        entryKey: sampleKey,
        collectInventory: () => [],
      }),
    ).toEqual({ removed: 0, remaining: 0 });

    await Bun.write(
      baselinePath,
      serializeBaseline<SampleEntry>(
        [
          { path: "src/a.ts", tag: "rule-a", count: 2 },
          { path: "src/b.ts", tag: "rule-b", count: 1 },
        ],
        "keep note",
      ),
    );

    const partial = pruneBaseline<SampleEntry>({
      baselinePath,
      emptyPolicy: "unlink",
      parseBaseline: parseSampleBaseline,
      serializeBaseline: (entries, note = "default") =>
        serializeBaseline(entries, note),
      entryKey: sampleKey,
      collectInventory: () => [
        { path: "src/a.ts", tag: "rule-a", count: 1 },
        { path: "src/new.ts", tag: "rule-c", count: 5 },
      ],
    });
    expect(partial).toEqual({ removed: 2, remaining: 1 });
    expect(existsSync(baselinePath)).toBe(true);
    expect(parseSampleBaseline(readFileSync(baselinePath, "utf8"))).toEqual({
      note: "keep note",
      entries: [{ path: "src/a.ts", tag: "rule-a", count: 1 }],
    });

    const emptied = pruneBaseline<SampleEntry>({
      baselinePath,
      emptyPolicy: "unlink",
      parseBaseline: parseSampleBaseline,
      serializeBaseline: (entries, note = "default") =>
        serializeBaseline(entries, note),
      entryKey: sampleKey,
      collectInventory: () => [],
    });
    expect(emptied).toEqual({ removed: 1, remaining: 0 });
    expect(existsSync(baselinePath)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ratchet-baseline-lib: pruneBaseline write-empty mode writes empty baseline instead of unlinking", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-ratchet-write-empty-"));
  try {
    const baselinePath = join(dir, "baseline.json");
    await Bun.write(
      baselinePath,
      serializeBaseline<SampleEntry>(
        [{ path: "src/a.ts", tag: "rule-a", count: 2 }],
        "empty-safe note",
      ),
    );

    const unchanged = pruneBaseline<SampleEntry>({
      baselinePath,
      emptyPolicy: "write-empty",
      parseBaseline: parseSampleBaseline,
      serializeBaseline: (entries, note = "default") =>
        serializeBaseline(entries, note),
      entryKey: sampleKey,
      collectInventory: () => [{ path: "src/a.ts", tag: "rule-a", count: 3 }],
    });
    expect(unchanged).toEqual({ removed: 0, remaining: 1 });

    const emptied = pruneBaseline<SampleEntry>({
      baselinePath,
      emptyPolicy: "write-empty",
      parseBaseline: parseSampleBaseline,
      serializeBaseline: (entries, note = "default") =>
        serializeBaseline(entries, note),
      entryKey: sampleKey,
      collectInventory: () => [],
    });
    expect(emptied).toEqual({ removed: 2, remaining: 0 });
    expect(existsSync(baselinePath)).toBe(true);
    expect(parseSampleBaseline(readFileSync(baselinePath, "utf8"))).toEqual({
      note: "empty-safe note",
      entries: [],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ratchet-baseline-lib: parseRatchetCliArgs recognizes --prune-baseline and unknown flags", () => {
  expect(parseRatchetCliArgs([])).toEqual({ prune: false, unknown: [] });
  expect(parseRatchetCliArgs(["--prune-baseline"])).toEqual({
    prune: true,
    unknown: [],
  });
  expect(parseRatchetCliArgs(["--prune-baseline", "--bogus", "extra"])).toEqual(
    {
      prune: true,
      unknown: ["--bogus", "extra"],
    },
  );
});
