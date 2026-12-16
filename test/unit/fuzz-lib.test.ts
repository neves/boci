import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildInvocation,
  describeDiff,
  invocationSeed,
  PARSER_MUTATION_FAMILIES,
  promoteFuzzCases,
  randomValue,
  rng,
  type Invocation,
  type ServiceSpec,
} from "../../scripts/fuzz-lib.ts";
import { caseHash, type Golden, type ParityCase } from "../harness/cases.ts";
import { runInProcess } from "../harness/runner.ts";
import { REFERENCE_VERSION } from "../../src/core/version.ts";

const spec: ServiceSpec = {
  commands: {
    "widget list": {
      kind: "generated",
      operation: {
        http: "GET",
        path: "/widgets",
        responseType: "list[Widget]",
        paginated: true,
      },
      params: [
        {
          name: "compartment_id",
          opts: ["--compartment-id", "-c"],
          type: "text",
          required: true,
        },
        { name: "limit", opts: ["--limit"], type: "integer" },
        {
          name: "sort_order",
          opts: ["--sort-order"],
          type: "choice",
          choices: ["ASC", "DESC"],
        },
        { name: "all_pages", opts: ["--all"], type: "boolean", isFlag: true },
        {
          name: "verbose",
          opts: ["--verbose"],
          secondaryOpts: ["--no-verbose"],
          type: "boolean",
          isFlag: true,
        },
        {
          name: "overwrite",
          opts: ["--overwrite"],
          type: "boolean",
          isFlag: true,
        },
        {
          name: "no_overwrite",
          opts: ["--no-overwrite"],
          type: "boolean",
          isFlag: true,
        },
        { name: "tag", opts: ["--tag"], type: "text", multiple: true },
        { name: "from_json", opts: ["--from-json"], type: "text" },
      ],
    },
    "widget delete": {
      kind: "generated",
      operation: {
        http: "DELETE",
        path: "/widgets/{id}",
        pathParams: { id: "widget_id" },
      },
      params: [{ name: "widget_id", opts: ["--widget-id"], type: "text" }],
    },
    local: { kind: "custom", tier: "C" },
  },
  models: {
    test: {
      Widget: {
        attributes: [
          ["id", "str", "id"],
          ["size", "int", "size"],
          ["shape", "Shape", "shape"],
        ],
      },
      Shape: { attributes: [["kind", "str", "kind"]] },
      Circle: {
        attributes: [
          ["kind", "str", "kind"],
          ["radius", "float", "radius"],
        ],
        discriminator: "Shape",
      },
    },
  },
};

describe("fuzz-lib", () => {
  test("the same seed builds the same invocation", () => {
    const seed = invocationSeed(7, "svc widget list", 0);
    expect(buildInvocation("svc", "widget list", spec, seed)).toEqual(
      buildInvocation("svc", "widget list", spec, seed)!,
    );
  });

  test("invocations always carry required and path options and the endpoint", () => {
    for (let i = 0; i < 50; i++) {
      const list = buildInvocation("svc", "widget list", spec, i)!;
      expect(list.argv.slice(0, 3)).toEqual(["svc", "widget", "list"]);
      expect(list.argv.slice(-2)).toEqual(["--endpoint", "{endpoint}"]);
      expect(list.argv).not.toContain("--from-json");
      const del = buildInvocation("svc", "widget delete", spec, i)!;
      expect(del.argv).toContain("--widget-id");
      expect(del.stdin === "y\n" || del.stdin === "n\n").toBe(true);
    }
  });

  test("--all gets a reply per page, linked by opc-next-page", () => {
    for (let i = 0; i < 200; i++) {
      const inv = buildInvocation("svc", "widget list", spec, i)!;
      if (!inv.argv.includes("--all") || !Array.isArray(inv.replies)) continue;
      const replies = inv.replies;
      if (replies[0]?.status !== 200) continue;
      expect(replies.at(-1)?.headers?.["opc-next-page"]).toBeUndefined();
      replies
        .slice(0, -1)
        .forEach((r) => expect(r.headers?.["opc-next-page"]).toBeDefined());
      return;
    }
    throw new Error("no --all invocation in 200 seeds");
  });

  test("commands without a modelled request aren't fuzzed", () => {
    expect(buildInvocation("svc", "local", spec, 1)).toBeUndefined();
  });

  test("response bodies follow the model, with JSON field names", () => {
    const models = new Map(Object.entries(spec.models!.test!));
    const r = rng(3);
    for (let i = 0; i < 20; i++) {
      const list = randomValue("list[Widget]", models, r) as unknown[];
      expect(Array.isArray(list)).toBe(true);
      for (const w of list as Record<string, unknown>[])
        for (const k of Object.keys(w))
          expect(["id", "size", "shape", "fuzzUnknownField"]).toContain(k);
    }
  });

  test("describeDiff names each differing field with its first differing line", () => {
    expect(
      describeDiff(
        { stdout: "a\nb\n", exitCode: 0, stderr: "" },
        { stdout: "a\nc\n", exitCode: 0, stderr: "" },
      ),
    ).toEqual({ stdout: { oci: "line 2: b", boci: "line 2: c" } });
  });
});

describe("parser fuzz mutations", () => {
  const seed = invocationSeed(42, "svc widget list", 0);
  const mutated = (family: (typeof PARSER_MUTATION_FAMILIES)[number]) =>
    buildInvocation("svc", "widget list", spec, seed, { mutation: family })!;

  test("parser fuzz mutations: every family has a deterministic fixture", () => {
    for (const family of PARSER_MUTATION_FAMILIES) {
      const inv = mutated(family);
      expect(inv.mutation?.family).toBe(family);
      expect(inv.mutation?.expectation).toBeTruthy();
      expect(inv.id.endsWith(`-mut-${family}`)).toBe(true);
      expect(mutated(family)).toEqual(inv);
      const argv = inv.argv;
      const at = argv.indexOf("--endpoint");
      expect(argv[at + 1]).toBe("{endpoint}");
      expect(argv.filter((a) => a === "--endpoint")).toHaveLength(1);
      switch (family) {
        case "repeated-flag": {
          const counts = new Map<string, number>();
          for (const a of argv) counts.set(a, (counts.get(a) ?? 0) + 1);
          expect(
            [...counts].some(([a, n]) => a.startsWith("--") && n >= 2),
          ).toBe(true);
          break;
        }
        case "missing-value":
          expect(argv.at(-1)).toMatch(/^--[a-z-]+$/);
          expect(inv.mutation?.expectation).toContain("malformed");
          break;
        case "paired-boolean": {
          const pairs: [string, string][] = [
            ["--verbose", "--no-verbose"],
            ["--overwrite", "--no-overwrite"],
          ];
          expect(
            pairs.some(([a, b]) =>
              argv.some(
                (t, i) =>
                  (t === a && argv[i + 1] === b) ||
                  (t === b && argv[i + 1] === a),
              ),
            ),
          ).toBe(true);
          break;
        }
        case "short-alias":
          expect(argv.some((a) => /^-c/.test(a))).toBe(true);
          break;
        case "equals-syntax":
          expect(argv.some((a) => /^--[a-z-]+=.+/.test(a))).toBe(true);
          break;
        case "end-of-options":
          expect(argv.slice(-2)).toEqual(["--", "fuzz-extra"]);
          expect(inv.mutation?.expectation).toContain("malformed");
          break;
      }
    }
  });

  test("parser fuzz mutations: auto mode is seed-stable and order-independent", () => {
    const first = buildInvocation("svc", "widget list", spec, seed, {
      mutation: "auto",
    })!;
    expect(first.mutation).toBeDefined();
    buildInvocation("svc", "widget delete", spec, seed, { mutation: "auto" });
    buildInvocation("svc", "widget list", spec, seed + 1, {
      mutation: "auto",
    });
    expect(
      buildInvocation("svc", "widget list", spec, seed, { mutation: "auto" }),
    ).toEqual(first);
    const base = buildInvocation("svc", "widget list", spec, seed)!;
    expect(base.mutation).toBeUndefined();
    expect(base.id).not.toContain("-mut-");
  });

  test("parser fuzz mutations: unsupported families and protected arguments", () => {
    expect(
      buildInvocation("svc", "widget delete", spec, seed, {
        mutation: "short-alias",
      }),
    ).toBeUndefined();
    expect(
      buildInvocation("svc", "widget delete", spec, seed, {
        mutation: "paired-boolean",
      }),
    ).toBeUndefined();
    for (let i = 0; i < 100; i++) {
      const inv = buildInvocation("svc", "widget list", spec, i, {
        mutation: "auto",
      })!;
      expect(inv.mutation).toBeDefined();
      for (const a of inv.argv) {
        expect(a.startsWith("/")).toBe(false);
        expect(a.startsWith("file://")).toBe(false);
      }
      expect(inv.argv).not.toContain("--from-json");
      expect(inv.argv).not.toContain("--config-file");
      expect(inv.argv).not.toContain("--profile");
    }
  });

  test("parser fuzz mutations: a stubbed difference promotes and replays once", async () => {
    const inv: Invocation = {
      id: "fuzz-os-ns-get-0000002a-mut-missing-value",
      key: "os ns get",
      argv: ["os", "ns", "get", "--endpoint", "{endpoint}", "--compartment-id"],
      replies: { status: 200, body: "fuzz-namespace" },
      mutation: {
        family: "missing-value",
        expectation: "malformed: usage error (option requires an argument)",
      },
    };
    const observed = {
      stdout: "Error: Option '--compartment-id' requires an argument.\n",
      stderr: "",
      exitCode: 2,
      requests: [],
    };
    const differs = describeDiff(observed, {
      ...observed,
      exitCode: 0,
      stdout: "",
    });
    expect(differs.exitCode).toEqual({ oci: "line 1: 2", boci: "line 1: 0" });
    expect(differs.stdout?.oci).toContain("requires an argument");

    const dir = await mkdtemp(join(tmpdir(), "boci-fuzz-promote-"));
    try {
      const casesFile = join(dir, "fuzz-found.json");
      const goldenDir = join(dir, "golden");
      const opts = {
        invocations: [inv],
        goldens: new Map([[inv.id, observed]]),
        referenceVersion: REFERENCE_VERSION,
        casesFile,
        goldenDir,
      };
      const added = await promoteFuzzCases(opts);
      expect(added).toHaveLength(1);
      expect(await promoteFuzzCases(opts)).toHaveLength(0);
      const cases = (await Bun.file(casesFile).json()) as ParityCase[];
      expect(cases).toHaveLength(1);
      expect(cases[0]?.id).toBe(inv.id);
      expect(cases[0]?.argv).toEqual(inv.argv);
      expect(cases[0]).not.toHaveProperty("mutation");
      expect(await readdir(goldenDir)).toEqual([`${inv.id}.json`]);
      const golden = (await Bun.file(
        join(goldenDir, `${inv.id}.json`),
      ).json()) as Golden;
      expect(golden.caseHash).toBe(caseHash(cases[0]!));
      expect(golden.referenceVersion).toBe(REFERENCE_VERSION);
      expect(golden.observed).toEqual(observed);
      const run = await runInProcess(cases[0]!.argv, {
        replies: cases[0]!.replies,
      });
      expect(run.exitCode).toBe(observed.exitCode);
      expect(run.stdout).toContain("requires an argument");
      expect(run.requests).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
