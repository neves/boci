import { describe, expect, test } from "bun:test";
import type { OperationResult } from "../../src/core/operation.ts";
import { paginateSdkList } from "../../src/core/pagination.ts";
import {
  ProgramRaise,
  ProgramResponse,
  ProgramServiceError,
  ProgramUnsupported,
} from "../../src/core/program.ts";

type Item = { id: string; value: string };
type Page = { items: Item[]; next?: string; error?: boolean };
type Shape = "bare" | "wrapped-multiple" | "wrapped-single";
type Config = {
  mode: "all" | "limit";
  recordLimit?: number | null;
  pageSize?: number | null;
  kwArgs: Record<string, unknown>;
};
type Trace = {
  queries: Record<string, unknown>[];
  outcome: string;
  data: unknown;
};

const models = {
  Collection: {
    attributes: [
      ["items", "list[App]", "items"],
      ["total_results", "int", "totalResults"],
    ] as [string, string, string][],
  },
  App: {
    attributes: [
      ["id", "str", "id"],
      ["display_name", "str", "displayName"],
    ] as [string, string, string][],
  },
};

function totalItems(chain: Page[]): number {
  return chain.reduce((sum, page) => sum + page.items.length, 0);
}

function pageData(shape: Shape, page: Page, total: number): unknown {
  if (shape === "bare") return page.items.map((item) => ({ ...item }));
  return {
    items: page.items.map((item) => ({
      id: item.id,
      displayName: item.value,
    })),
    totalResults: total,
  };
}

function rendered(items: Item[]): Record<string, unknown>[] {
  return items.map((item) => ({ id: item.id, "display-name": item.value }));
}

function expectedTrace(chain: Page[], shape: Shape, config: Config): Trace {
  const total = totalItems(chain);
  if (config.mode === "limit" && config.recordLimit == null) {
    const first = chain[0]!;
    return first.error
      ? {
          queries: [{ ...config.kwArgs }],
          outcome: "service-error",
          data: null,
        }
      : {
          queries: [{ ...config.kwArgs }],
          outcome: "response",
          data: pageData(shape, first, total),
        };
  }
  const queries: Record<string, unknown>[] = [];
  const fetched: Page[] = [];
  const kw: Record<string, unknown> = { ...config.kwArgs };
  let remaining = config.recordLimit ?? 0;
  let index = 0;
  for (;;) {
    if (config.mode === "limit") {
      if (config.pageSize) {
        kw.limit = Math.min(config.pageSize, remaining);
      } else if (typeof kw.limit === "number") {
        kw.limit = Math.min(kw.limit, remaining);
      }
    }
    queries.push({ ...kw });
    const page = chain[index]!;
    fetched.push(page);
    if (page.error) {
      return { queries, outcome: "service-error", data: null };
    }
    remaining -= page.items.length;
    if (page.next === undefined) break;
    if (config.mode === "limit" && remaining <= 0) break;
    kw.page = page.next;
    index += 1;
    if (index >= chain.length) {
      throw new Error("oracle chain ends with a dangling next token");
    }
  }
  const items = fetched.flatMap((page) => page.items);
  if (shape === "bare") {
    return {
      queries,
      outcome: "response",
      data:
        config.mode === "limit"
          ? items.slice(0, config.recordLimit ?? 0)
          : items,
    };
  }
  if (shape === "wrapped-single") {
    return { queries, outcome: "response", data: { items: rendered(items) } };
  }
  const data: Record<string, unknown> = { "total-results": total };
  if (config.mode === "all" || (config.recordLimit ?? 0) > 0) {
    data.items = rendered(
      config.mode === "limit" ? items.slice(0, config.recordLimit ?? 0) : items,
    );
  }
  return { queries, outcome: "response", data };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
    );
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function firstDifference(expected: Trace, observed: Trace): string | undefined {
  const shared = Math.min(expected.queries.length, observed.queries.length);
  for (let i = 0; i < shared; i++) {
    if (canonical(expected.queries[i]) !== canonical(observed.queries[i])) {
      return (
        `page request ${i + 1} query: expected ${canonical(expected.queries[i])}, ` +
        `observed ${canonical(observed.queries[i])}`
      );
    }
  }
  if (observed.queries.length < expected.queries.length) {
    return (
      `missing page request ${observed.queries.length + 1}: expected query ` +
      `${canonical(expected.queries[observed.queries.length])}, observed end of trace`
    );
  }
  if (observed.queries.length > expected.queries.length) {
    return (
      `duplicate or extra page request ${expected.queries.length + 1}: ` +
      `observed query ${canonical(observed.queries[expected.queries.length])}`
    );
  }
  if (observed.outcome !== expected.outcome) {
    return `outcome: expected ${expected.outcome}, observed ${observed.outcome}`;
  }
  if (canonical(observed.data) !== canonical(expected.data)) {
    return (
      `data: expected ${canonical(expected.data)}, ` +
      `observed ${canonical(observed.data)}`
    );
  }
  return undefined;
}

function resultFor(shape: Shape, status: number): OperationResult {
  return {
    operation: {
      client: "svc.svc",
      method: "list_x",
      http: "GET",
      path: "/x",
      responseType: shape === "bare" ? "list[App]" : "Collection",
      queryParams: {},
    },
    responseModels: models,
    url: new URL("https://example.test/x"),
    response: new Response("{}", { status }),
    raw: "{}",
    allPages: false,
    pageItems: [],
  } as unknown as OperationResult;
}

function makeFakeFetch(
  chain: Page[],
  shape: Shape,
  cap: number,
  label: string,
  initialPage: unknown,
) {
  const total = totalItems(chain);
  const byToken = new Map<string | undefined, number>();
  byToken.set(typeof initialPage === "string" ? initialPage : undefined, 0);
  for (let i = 1; i < chain.length; i++) {
    const token = chain[i - 1]!.next;
    if (token !== undefined) byToken.set(token, i);
  }
  const queries: Record<string, unknown>[] = [];
  const fetchPage = async (kw: Record<string, unknown>) => {
    queries.push({ ...kw });
    if (queries.length > cap) {
      throw new Error(
        `pagination sentinel: extra fetch ${queries.length} past cap ${cap} ` +
          `(${label}) trace=${JSON.stringify(queries)}`,
      );
    }
    const token = typeof kw.page === "string" ? kw.page : undefined;
    const index = byToken.get(token);
    if (index === undefined) {
      throw new Error(
        `pagination sentinel: unknown page token ${JSON.stringify(token)} ` +
          `(${label}) trace=${JSON.stringify(queries)}`,
      );
    }
    const page = chain[index]!;
    if (page.error) return new ProgramServiceError(resultFor(shape, 404));
    return new ProgramResponse(
      resultFor(shape, 200),
      pageData(shape, page, total),
      undefined,
      page.next === undefined ? {} : { "opc-next-page": page.next },
    );
  };
  return { fetchPage, queries };
}

async function runPagination(
  chain: Page[],
  shape: Shape,
  config: Config,
  seed: string,
): Promise<Trace> {
  const expected = expectedTrace(chain, shape, config);
  const label = `mode=${config.mode} shape=${shape} seed=${seed}`;
  const fake = makeFakeFetch(
    chain,
    shape,
    expected.queries.length,
    label,
    config.kwArgs.page,
  );
  const outcome = await paginateSdkList({
    mode: config.mode,
    multipleKeys: shape === "wrapped-multiple",
    recordLimit: config.recordLimit,
    pageSize: config.pageSize,
    kwArgs: { ...config.kwArgs },
    fetchPage: fake.fetchPage,
  });
  const observed: Trace =
    outcome instanceof ProgramResponse
      ? { queries: fake.queries, outcome: "response", data: outcome.data }
      : outcome instanceof ProgramServiceError
        ? { queries: fake.queries, outcome: "service-error", data: null }
        : outcome instanceof ProgramRaise
          ? {
              queries: fake.queries,
              outcome: `raise:${outcome.cls}`,
              data: null,
            }
          : { queries: fake.queries, outcome: "other", data: null };
  const difference = firstDifference(expected, observed);
  if (difference !== undefined) {
    throw new Error(
      `pagination trace mismatch ${label} config=${JSON.stringify(config)} ` +
        `chain=${JSON.stringify(chain)} first difference: ${difference}; ` +
        `expected=${JSON.stringify(expected)} observed=${JSON.stringify(observed)}`,
    );
  }
  return observed;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatedChain(seed: number): Page[] {
  const random = mulberry32(seed);
  const pageCount = 1 + Math.floor(random() * 4);
  const chain: Page[] = [];
  let n = 0;
  for (let i = 0; i < pageCount; i++) {
    const size = Math.floor(random() * 4);
    const items: Item[] = [];
    for (let j = 0; j < size; j++) {
      items.push({ id: `s${seed}-i${n}`, value: n % 2 === 0 ? "red" : "blue" });
      n += 1;
    }
    chain.push({
      items,
      ...(i + 1 < pageCount ? { next: `tok-s${seed}-${i + 1}` } : {}),
    });
  }
  return chain;
}

function configsFor(chain: Page[], seed: number): [Shape, Config][] {
  const total = totalItems(chain);
  const limits = [...new Set([0, 1, total - 1, total, total + 2])].filter(
    (limit) => limit >= 0,
  );
  const pageSizes: (number | undefined)[] = [undefined, 1, 2, 3];
  const configs: [Shape, Config][] = [
    ["bare", { mode: "all", kwArgs: { compartment_id: "synthetic" } }],
    ["wrapped-multiple", { mode: "all", kwArgs: {} }],
    ["wrapped-single", { mode: "all", kwArgs: {} }],
    ["bare", { mode: "limit", recordLimit: null, kwArgs: { limit: 2 } }],
  ];
  for (const recordLimit of limits) {
    configs.push([
      "bare",
      {
        mode: "limit",
        recordLimit,
        pageSize: pageSizes[seed % pageSizes.length],
        kwArgs: { limit: Math.max(total, 1) },
      },
    ]);
    configs.push([
      "wrapped-multiple",
      { mode: "limit", recordLimit, kwArgs: {} },
    ]);
  }
  return configs;
}

const item = (id: string, value = "red"): Item => ({ id, value });

describe("pagination properties", () => {
  test("pagination properties: oracle rejects missing, duplicate and misdirected page requests", () => {
    const chain: Page[] = [
      { items: [item("a")], next: "tok-2" },
      { items: [item("b")] },
    ];
    const expected = expectedTrace(chain, "bare", { mode: "all", kwArgs: {} });
    expect(expected.queries).toEqual([{}, { page: "tok-2" }]);
    expect(expected.data).toEqual([item("a"), item("b")]);

    const missing: Trace = {
      queries: [{}],
      outcome: "response",
      data: [item("a")],
    };
    expect(firstDifference(expected, missing)).toContain(
      'missing page request 2: expected query {"page":"tok-2"}',
    );

    const duplicate: Trace = {
      queries: [{}, { page: "tok-2" }, { page: "tok-2" }],
      outcome: "response",
      data: [item("a"), item("b"), item("b")],
    };
    expect(firstDifference(expected, duplicate)).toContain(
      "duplicate or extra page request 3",
    );

    const misdirected: Trace = {
      queries: [{}, { page: "tok-wrong" }],
      outcome: "response",
      data: [item("a"), item("b")],
    };
    expect(firstDifference(expected, misdirected)).toContain(
      'page request 2 query: expected {"page":"tok-2"}, observed {"page":"tok-wrong"}',
    );

    const wrongItems: Trace = {
      queries: [{}, { page: "tok-2" }],
      outcome: "response",
      data: [item("b"), item("a")],
    };
    expect(firstDifference(expected, wrongItems)).toContain("data: expected");
  });

  test("pagination properties: generated chains match the oracle across modes, limits and shapes", async () => {
    for (let seed = 1; seed <= 24; seed++) {
      const chain = generatedChain(seed);
      for (const [shape, config] of configsFor(chain, seed)) {
        await runPagination(chain, shape, config, String(seed));
      }
    }
  });

  test("pagination properties: explicit chains cover empty pages, duplicates and boundary limits", async () => {
    const chains: Page[][] = [
      [{ items: [] }],
      [{ items: [item("only")] }],
      [
        { items: [item("a")], next: "tok-2" },
        { items: [], next: "tok-3" },
        { items: [item("b"), item("b")], next: "tok-4" },
        { items: [] },
      ],
      [
        { items: [], next: "tok-2" },
        { items: [], next: "tok-3" },
        { items: [item("late", "blue")] },
      ],
      [
        { items: [item("a"), item("b", "blue")], next: "tok-2" },
        { items: [item("a")], next: "tok-3" },
        { items: [item("c"), item("d"), item("e")] },
      ],
    ];
    for (const [index, chain] of chains.entries()) {
      for (const [shape, config] of configsFor(chain, index)) {
        await runPagination(chain, shape, config, `explicit-${index}`);
      }
    }

    const chain = chains[2]!;
    await runPagination(
      chain,
      "bare",
      { mode: "all", kwArgs: { page: "start-tok", limit: 2 } },
      "initial-token",
    );
    await runPagination(
      chain,
      "bare",
      { mode: "limit", recordLimit: 2, kwArgs: {} },
      "no-limit-kwarg",
    );
    await runPagination(
      chain,
      "bare",
      { mode: "limit", recordLimit: 3, pageSize: 0, kwArgs: { limit: 2 } },
      "zero-page-size",
    );
    const zeroBare = await runPagination(
      chain,
      "bare",
      { mode: "limit", recordLimit: 0, pageSize: 2, kwArgs: { limit: 5 } },
      "zero-limit",
    );
    expect(zeroBare.queries).toEqual([{ limit: 0 }]);
    expect(zeroBare.data).toEqual([]);
    const zeroWrapped = await runPagination(
      chain,
      "wrapped-multiple",
      { mode: "limit", recordLimit: 0, kwArgs: {} },
      "zero-limit-wrapped",
    );
    expect(zeroWrapped.queries).toEqual([{}]);
    expect(zeroWrapped.data).toEqual({ "total-results": 3 });
  });

  test("pagination properties: error pages stop pagination and invalid combinations fail before requests", async () => {
    const errorChains: Page[][] = [
      [{ items: [], error: true }],
      [
        { items: [item("a")], next: "tok-2" },
        { items: [], error: true },
        { items: [item("unreached")] },
      ],
      [
        { items: [], next: "tok-2" },
        { items: [item("b")], next: "tok-3" },
        { items: [], error: true },
      ],
    ];
    for (const [index, chain] of errorChains.entries()) {
      await runPagination(
        chain,
        "bare",
        { mode: "all", kwArgs: {} },
        `err-${index}`,
      );
      await runPagination(
        chain,
        "wrapped-multiple",
        { mode: "all", kwArgs: {} },
        `err-wrapped-${index}`,
      );
      await runPagination(
        chain,
        "bare",
        { mode: "limit", recordLimit: 10, pageSize: 1, kwArgs: {} },
        `err-limit-${index}`,
      );
    }

    const invalid: [string, Config][] = [
      [
        "record limit",
        {
          mode: "limit",
          recordLimit: "3" as unknown as number,
          kwArgs: { limit: 3 },
        },
      ],
      [
        "page size",
        {
          mode: "limit",
          recordLimit: 3,
          pageSize: "2" as unknown as number,
          kwArgs: {},
        },
      ],
      [
        "limit kwarg",
        {
          mode: "limit",
          recordLimit: 3,
          kwArgs: { limit: "2" as unknown as number },
        },
      ],
    ];
    for (const [label, config] of invalid) {
      let fetches = 0;
      await expect(
        paginateSdkList({
          mode: config.mode,
          multipleKeys: false,
          recordLimit: config.recordLimit,
          pageSize: config.pageSize,
          kwArgs: config.kwArgs,
          fetchPage: async () => {
            fetches += 1;
            throw new Error(`fetch must not run for invalid ${label}`);
          },
        }),
      ).rejects.toBeInstanceOf(ProgramUnsupported);
      expect(fetches).toBe(0);
    }

    const chain: Page[] = [{ items: [item("a")] }];
    const fake = makeFakeFetch(
      chain,
      "wrapped-single",
      1,
      "single-limit",
      undefined,
    );
    const outcome = await paginateSdkList({
      mode: "limit",
      multipleKeys: false,
      recordLimit: 2,
      kwArgs: { limit: 2 },
      fetchPage: fake.fetchPage,
    });
    expect(outcome).toBeInstanceOf(ProgramRaise);
    expect((outcome as ProgramRaise).cls).toBe("TypeError");
    expect(fake.queries).toEqual([{ limit: 2 }]);
  });

  test("pagination properties: extra or misdirected fetch fails at the sentinel and a seed replays identically", async () => {
    const chain: Page[] = [
      { items: [item("a")], next: "tok-2" },
      { items: [item("b")] },
    ];
    const capped = makeFakeFetch(
      chain,
      "bare",
      1,
      "mode=all seed=sentinel",
      undefined,
    );
    await expect(
      paginateSdkList({
        mode: "all",
        multipleKeys: false,
        kwArgs: {},
        fetchPage: capped.fetchPage,
      }),
    ).rejects.toThrow("pagination sentinel: extra fetch 2 past cap 1");
    expect(capped.queries).toEqual([{}, { page: "tok-2" }]);

    const dangling: Page[] = [{ items: [item("a")], next: "tok-missing" }];
    const unknown = makeFakeFetch(
      dangling,
      "bare",
      5,
      "mode=all seed=dangling",
      undefined,
    );
    await expect(
      paginateSdkList({
        mode: "all",
        multipleKeys: false,
        kwArgs: {},
        fetchPage: unknown.fetchPage,
      }),
    ).rejects.toThrow('unknown page token "tok-missing"');
    expect(unknown.queries).toEqual([{}, { page: "tok-missing" }]);

    expect(generatedChain(7)).toEqual(generatedChain(7));
    const seeded = generatedChain(7);
    for (const [shape, config] of configsFor(seeded, 7)) {
      const first = await runPagination(seeded, shape, config, "7");
      const second = await runPagination(seeded, shape, config, "7");
      expect(second).toEqual(first);
    }
  });
});
