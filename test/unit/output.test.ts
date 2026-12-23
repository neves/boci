// printResult through its interface: table output, --query (inline and canned) and the
// ServiceError envelope.
import { expect, test } from "bun:test";
import { Exit, type Invocation } from "../../src/lib/io.ts";
import type { OperationResult } from "../../src/core/operation.ts";
import {
  type OutputOptions,
  printResult,
  renderCliData,
  renderDocument,
  renderModel,
} from "../../src/core/output.ts";

function invocation() {
  const out: string[] = [];
  const err: string[] = [];
  const io: Invocation = {
    argv: [],
    env: {},
    cwd: "/",
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    isTTY: () => false,
    columns: () => undefined,
  };
  return { io, out, err };
}

function result(
  body: unknown,
  init: ResponseInit = {},
  extra: Partial<OperationResult> = {},
): OperationResult {
  const raw = JSON.stringify(body);
  return {
    operation: {
      client: "things",
      method: "list_things",
      http: "GET",
      path: "/things",
      responseType: "list[Thing]",
      queryParams: {},
    },
    url: new URL("https://things.example/v1/things"),
    response: new Response(raw, init),
    raw,
    allPages: false,
    pageItems: [],
    responseModels: {
      Thing: {
        attributes: [
          ["lifecycle_state", "str", "lifecycleState"],
          ["display_name", "str", "displayName"],
        ],
      },
    },
    ...extra,
  };
}

const rc: OutputOptions["rc"] = {
  path: "/home/u/.oci/oci_cli_rc",
  cannedQueries: { names: 'data[]."display-name"' },
};

const things = {
  items: [
    { displayName: "a", lifecycleState: "ACTIVE" },
    { displayName: "bb", lifecycleState: "DELETED" },
  ],
};

test("json maps camelCase keys to dashes and sorts them", () => {
  const { io, out } = invocation();
  printResult(io, result(things), { rc });
  expect(out.join("")).toBe(
    `${JSON.stringify(
      {
        data: [
          { "display-name": "a", "lifecycle-state": "ACTIVE" },
          { "display-name": "bb", "lifecycle-state": "DELETED" },
        ],
      },
      null,
      2,
    )}\n`,
  );
});

test("response subtype discriminator is inherited through named models", () => {
  const { io, out } = invocation();
  const extra = {
    responseModels: {
      Base: {
        attributes: [],
        discriminator: {
          field: "kind",
          values: { SPECIAL: "Special" },
          fallback: "Base",
        },
      },
      Middle: { attributes: [], discriminator: "Base" },
      Item: { attributes: [], discriminator: "Middle" },
      Special: {
        attributes: [
          ["kind", "str", "kind"],
          ["special_value", "str", "specialValue"],
        ] as [string, string, string][],
      },
    },
  };
  printResult(
    io,
    result({ items: [{ kind: "SPECIAL", specialValue: "yes" }] }, {}, extra),
    { rc },
  );
  expect(JSON.parse(out.join(""))).toEqual({
    data: [{ kind: "SPECIAL", specialValue: "yes" }],
  });
  const missing = invocation();
  printResult(
    missing.io,
    result({ items: [{ specialValue: "yes" }] }, {}, extra),
    { rc },
  );
  expect(JSON.parse(missing.out.join(""))).toEqual({
    data: [{ specialValue: "yes" }],
  });
});

test("maps unknown enum values to UNKNOWN_ENUM_VALUE from model enums", () => {
  const { io, out } = invocation();
  const lbResult = result(
    {
      lifecycleState: "FUTURE_STATE",
      actions: ["ALLOW", "UNKNOWN_ONE", null],
      nullableState: null,
    },
    {},
    {
      operation: {
        client: "lb",
        method: "get_load_balancer",
        http: "GET",
        path: "/loadBalancers/x",
        responseType: "LoadBalancer",
        queryParams: {},
      },
      responseModels: {
        LoadBalancer: {
          attributes: [
            ["lifecycle_state", "str", "lifecycleState"],
            ["actions", "list[str]", "actions"],
            ["nullable_state", "str", "nullableState"],
          ],
          enums: {
            lifecycle_state: ["CREATING", "ACTIVE"],
            actions: ["ALLOW", "DENY"],
            nullable_state: ["ON", "OFF"],
          },
        },
      },
    },
  );
  printResult(io, lbResult, { rc });
  expect(JSON.parse(out.join("")).data).toEqual({
    "lifecycle-state": "UNKNOWN_ENUM_VALUE",
    actions: ["ALLOW", "UNKNOWN_ENUM_VALUE", null],
    "nullable-state": null,
  });

  const other = invocation();
  printResult(
    other.io,
    result(
      { lifecycleState: "FUTURE_STATE" },
      {},
      { operation: { ...result(things).operation, responseType: "Thing" } },
    ),
    { rc },
  );
  expect(JSON.parse(other.out.join("")).data["lifecycle-state"]).toBe(
    "FUTURE_STATE",
  );
});

test("deserializes datetimes with microseconds, floats as 0.0, drops unknown fields, and sorts keys by codepoint", () => {
  const { io, out } = invocation();
  const res = result(
    {
      timeMillis: "2024-01-02T03:04:05.123Z",
      timeZero: "2024-01-02T03:04:05.000Z",
      timeOffset: "2024-01-02T03:04:05.123456+05:30",
      cpus: 0,
      tags: { "k ✓": "a", "Key-2": "b" },
      extraUnknown: "drop-me",
    },
    {},
    {
      operation: {
        client: "things",
        method: "get_thing",
        http: "GET",
        path: "/things/1",
        responseType: "Detail",
        queryParams: {},
      },
      responseModels: {
        Detail: {
          attributes: [
            ["time_millis", "datetime", "timeMillis"],
            ["time_zero", "datetime", "timeZero"],
            ["time_offset", "datetime", "timeOffset"],
            ["cpus", "float", "cpus"],
            ["tags", "dict(str, str)", "tags"],
          ],
        },
      },
    },
  );
  printResult(io, res, { rc });
  const text = out.join("");
  expect(text).toContain('"cpus": 0.0');
  expect(text).toContain('"time-millis": "2024-01-02T03:04:05.123000+00:00"');
  expect(text).toContain('"time-zero": "2024-01-02T03:04:05+00:00"');
  expect(text).toContain('"time-offset": "2024-01-02T03:04:05.123456+05:30"');
  expect(text).not.toContain("extraUnknown");
  expect(text.indexOf('"Key-2"')).toBeLessThan(text.indexOf('"k ✓"'));
});

test("polymorphic response raises KeyError when discriminator is missing", () => {
  const { io, out, err } = invocation();
  const res = result(
    { name: "x" },
    {},
    {
      operation: {
        client: "things",
        method: "get_poly",
        http: "GET",
        path: "/poly/1",
        responseType: "Sub",
        queryParams: {},
      },
      responseModels: {
        Base: {
          attributes: [["kind", "str", "kind"]],
          discriminator: {
            field: "kind",
            values: { SUB: "Sub" },
            fallback: "Base",
          },
        },
        Sub: {
          attributes: [
            ["kind", "str", "kind"],
            ["name", "str", "name"],
          ],
          discriminator: "Base",
        },
      },
    },
  );
  expect(() => printResult(io, res, { rc })).toThrow(Exit);
  expect(out).toEqual([]);
  expect(err.join("")).toBe("KeyError: 'kind'\n");
});

test("--all on a collection model aggregates only list attributes across pages", () => {
  const { io, out } = invocation();
  const baseOp = {
    client: "things",
    method: "list_collection",
    http: "GET",
    path: "/things",
    responseType: "ThingCollection",
    queryParams: {},
  };
  const models = {
    ThingCollection: {
      attributes: [
        ["count", "int", "count"],
        ["items", "list[Thing]", "items"],
      ] as [string, string, string][],
    },
    Thing: {
      attributes: [["display_name", "str", "displayName"]] as [
        string,
        string,
        string,
      ][],
    },
  };
  printResult(
    io,
    result(
      {},
      {},
      {
        operation: baseOp,
        responseModels: models,
        allPages: true,
        rawPages: [
          JSON.stringify({ count: 1 }),
          JSON.stringify({ items: [{ displayName: "one" }] }),
        ],
      },
    ),
    { rc },
  );
  expect(JSON.parse(out.join(""))).toEqual({
    data: { items: [{ "display-name": "one" }] },
  });

  const empty = invocation();
  printResult(
    empty.io,
    result(
      {},
      { headers: { etag: "e1" } },
      {
        operation: baseOp,
        responseModels: models,
        allPages: true,
        rawPages: [JSON.stringify({})],
      },
    ),
    { rc },
  );
  expect(JSON.parse(empty.out.join(""))).toEqual({ etag: "e1" });
});

test("table renders None, booleans, python repr dicts, and extra headers on stderr", () => {
  const { io, out, err } = invocation();
  const res = result(
    {
      name: null,
      flag: false,
      nested: { b: null, a: "x" },
    },
    { headers: { etag: "e1" } },
    {
      operation: {
        client: "things",
        method: "get_row",
        http: "GET",
        path: "/row/1",
        responseType: "Row",
        queryParams: {},
      },
      responseModels: {
        Row: {
          attributes: [
            ["name", "str", "name"],
            ["flag", "bool", "flag"],
            ["nested", "Nested", "nested"],
          ],
        },
        Nested: {
          attributes: [
            ["b", "str", "b"],
            ["a", "str", "a"],
          ],
        },
      },
    },
  );
  printResult(io, res, { output: "table", rc });
  expect(out.join("")).toContain("| False | None | {'b': None, 'a': 'x'} |");
  expect(err.join("")).toBe("etag: e1\n");
});

test("table renders the data's rows with padded columns", () => {
  const { io, out } = invocation();
  printResult(io, result(things), { output: "table", rc });
  expect(out.join("")).toBe(
    [
      "+--------------+-----------------+",
      "| display-name | lifecycle-state |",
      "+--------------+-----------------+",
      "| a            | ACTIVE          |",
      "| bb           | DELETED         |",
      "+--------------+-----------------+",
      "",
    ].join("\n"),
  );
});

test("--query filters before rendering; a scalar list gets Column headers", () => {
  const { io, out } = invocation();
  printResult(io, result(things), {
    query: 'data[].["display-name"]',
    output: "table",
    rc,
  });
  expect(out.join("")).toBe(
    "+---------+\n| Column1 |\n+---------+\n| a       |\n| bb      |\n+---------+\n",
  );
});

test("query:// resolves an rc canned query; --raw-output prints strings bare", () => {
  const { io, out } = invocation();
  printResult(io, result(things), { query: "query://names", rc });
  expect(JSON.parse(out.join(""))).toEqual(["a", "bb"]);
  const raw = invocation();
  printResult(raw.io, result(things), {
    query: 'data[0]."display-name"',
    rawOutput: true,
    rc,
  });
  expect(raw.out.join("")).toBe("a\n");
});

test("an undefined canned query or a null result goes to stderr; empty lists render per output format", () => {
  const missing = invocation();
  expect(() =>
    printResult(missing.io, result(things), { query: "query://nope", rc }),
  ).toThrow(Exit);
  expect(missing.err.join("")).toBe(
    `UsageError: Query nope is not defined in your OCI CLI configuration file: ${rc.path}\n`,
  );
  const emptyNull = invocation();
  printResult(emptyNull.io, result(things), { query: "data[0].x", rc });
  expect(emptyNull.out).toEqual([]);
  expect(emptyNull.err.join("")).toBe(
    "Query returned empty result, no output to show.\n",
  );
  const emptyListJson = invocation();
  printResult(emptyListJson.io, result(things), { query: "data[?x]", rc });
  expect(emptyListJson.out.join("")).toBe("[]\n");
  expect(emptyListJson.err).toEqual([]);
  const emptyListTable = invocation();
  printResult(emptyListTable.io, result(things), {
    query: "data[?x]",
    output: "table",
    rc,
  });
  expect(emptyListTable.out.join("")).toBe(
    "Command returned empty list, no table to display.\n",
  );
  expect(emptyListTable.err).toEqual([]);
});

test("table output matches oci_cli TypeError on non-iterable query results and table edge cases", () => {
  for (const [query, pyType] of [
    ["length(data)", "int"],
    ["`1.5`", "float"],
    ["`true`", "bool"],
  ] as const) {
    const run = invocation();
    expect(() =>
      printResult(run.io, result(things), { query, output: "table", rc }),
    ).toThrow(Exit);
    expect(run.out).toEqual([]);
    expect(run.err.join("")).toBe(
      `TypeError: argument of type '${pyType}' is not iterable\n`,
    );
  }

  const emptyDict = invocation();
  printResult(emptyDict.io, result(things), {
    query: "`{}`",
    output: "table",
    rc,
  });
  expect(emptyDict.out.join("")).toBe("++\n||\n++\n||\n++\n");

  const multiAndWide = invocation();
  printResult(
    multiAndWide.io,
    result([{ displayName: "line1\nline2", lifecycleState: "日本語" }]),
    { query: "data", output: "table", rc },
  );
  expect(multiAndWide.out.join("")).toBe(
    [
      "+--------------+-----------------+",
      "| display-name | lifecycle-state |",
      "+--------------+-----------------+",
      "| line1        | 日本語          |",
      "| line2        |                 |",
      "+--------------+-----------------+",
      "",
    ].join("\n"),
  );
});

test("a failed call prints the ServiceError envelope and exits 1", () => {
  const { io, out, err } = invocation();
  let code: number | undefined;
  try {
    printResult(
      io,
      result(
        { code: "NotAuthorizedOrNotFound", message: "gone" },
        { status: 404, headers: { "opc-request-id": "rid" } },
      ),
      { rc },
    );
  } catch (e) {
    if (e instanceof Exit) code = e.code;
  }
  expect(code).toBe(1);
  expect(out).toEqual([]);
  const text = err.join("");
  expect(text.startsWith("ServiceError:\n")).toBe(true);
  const envelope = JSON.parse(text.slice("ServiceError:\n".length));
  expect(envelope).toMatchObject({
    code: "NotAuthorizedOrNotFound",
    "opc-request-id": "rid",
    operation_name: "list_things",
    request_endpoint: "GET https://things.example/v1/things",
    status: 404,
  });
  expect(Object.keys(envelope)).toEqual(Object.keys(envelope).sort());
});

test("formatServiceError matches TransientServiceError, query stripping, non-JSON bodies, and extra keys", () => {
  const { io, err } = invocation();
  const runErr = (
    body: unknown,
    opts: {
      status: number;
      headers?: Record<string, string>;
      url?: string;
      targetService?: string;
      requestId?: string;
    },
  ) => {
    err.length = 0;
    const raw = typeof body === "string" ? body : JSON.stringify(body);
    try {
      printResult(
        io,
        {
          ...result(body, { status: opts.status, headers: opts.headers }),
          url: new URL(opts.url ?? "https://things.example/v1/things?limit=5"),
          raw,
          targetService: opts.targetService ?? "object_storage",
          requestId: opts.requestId,
        },
        { rc },
      );
    } catch (e) {
      if (!(e instanceof Exit)) throw e;
    }
    return err.join("");
  };

  // 429/500/502/503/504 and 409 IncorrectState/LockConflict -> TransientServiceError
  for (const status of [429, 500, 502, 503, 504]) {
    const out = runErr({ code: "Err", message: "retry" }, { status });
    expect(out.startsWith("TransientServiceError:\n")).toBe(true);
    const env = JSON.parse(out.slice("TransientServiceError:\n".length));
    expect(env.request_endpoint).toBe("GET https://things.example/v1/things");
  }
  expect(
    runErr({ code: "IncorrectState", message: "m" }, { status: 409 }),
  ).toStartWith("TransientServiceError:\n");
  expect(
    runErr({ code: "LockConflict", message: "m" }, { status: 409 }),
  ).toStartWith("TransientServiceError:\n");
  expect(
    runErr({ code: "Conflict", message: "m" }, { status: 409 }),
  ).toStartWith("ServiceError:\n");
  expect(
    runErr({ code: "NotImplemented", message: "m" }, { status: 501 }),
  ).toStartWith("ServiceError:\n");

  // Clients without default circuit breaker stay ServiceError on 500
  expect(
    runErr(
      { code: "InternalServerError", message: "boom" },
      { status: 500, targetService: "compute" },
    ),
  ).toStartWith("ServiceError:\n");
  expect(
    runErr(
      { code: "InternalServerError", message: "boom" },
      { status: 500, targetService: "stream" },
    ),
  ).toStartWith("ServiceError:\n");

  // Non-JSON body, empty body, JSON array body, and extra camelCase keys
  const htmlEnv = JSON.parse(
    runErr("<html>bad</html>", { status: 503 }).slice(
      "TransientServiceError:\n".length,
    ),
  );
  expect(htmlEnv.code).toBeNull();
  expect(htmlEnv.message).toBe("<html>bad</html>");

  const emptyEnv = JSON.parse(
    runErr("", { status: 500 }).slice("TransientServiceError:\n".length),
  );
  expect(emptyEnv.message).toBe("The service returned error code 500");

  const arrEnv = JSON.parse(
    runErr([1, "two"], { status: 400 }).slice("ServiceError:\n".length),
  );
  expect(arrEnv.message).toBe("[1, 'two']");

  const extraEnv = JSON.parse(
    runErr(
      {
        code: "InvalidParameter",
        message: "",
        originalMessage: "orig",
        targetService: "ignored",
      },
      { status: 400, requestId: "REQ-FALLBACK" },
    ).slice("ServiceError:\n".length),
  );
  expect(extraEnv.message).toBe("The service returned error code 400");
  expect(extraEnv.original_message).toBe("orig");
  expect(extraEnv.target_service).toBe("object_storage");
  expect(extraEnv["opc-request-id"]).toBe("REQ-FALLBACK");
});

test("empty 204 body with a model responseType renders null-initialized model fields", () => {
  const { io, out, err } = invocation();
  const res = result(
    "",
    { status: 204 },
    {
      raw: "",
      operation: {
        client: "data_safe",
        method: "list_finding_analytics",
        http: "GET",
        path: "/securityAssessments/findingAnalytics",
        responseType: "FindingAnalyticsCollection",
        queryParams: {},
      },
      responseModels: {
        FindingAnalyticsCollection: {
          attributes: [["items", "list[FindingAnalyticsSummary]", "items"]],
        },
      },
    },
  );
  printResult(io, res, { rc });
  expect(JSON.parse(out.join(""))).toEqual({ data: { items: null } });
  expect(err).toEqual([]);

  const arrIo = invocation();
  const arrRes = result(
    [],
    { status: 200 },
    {
      operation: res.operation,
      responseModels: res.responseModels,
    },
  );
  printResult(arrIo.io, arrRes, { rc });
  expect(JSON.parse(arrIo.out.join(""))).toEqual({ data: { items: null } });
  expect(arrIo.err).toEqual([]);
});

test("empty opc-next-page header does not emit pagination warning", () => {
  const { io, out, err } = invocation();
  const res = result(
    { items: [] },
    { headers: { "opc-next-page": "" } },
    {
      operation: {
        client: "ti",
        method: "list_indicators",
        http: "GET",
        path: "/indicators",
        responseType: "IndicatorCollection",
        queryParams: {},
      },
      responseModels: {
        IndicatorCollection: {
          attributes: [["items", "list[Indicator]", "items"]],
        },
      },
    },
  );
  printResult(io, res, { rc });
  expect(JSON.parse(out.join(""))).toEqual({
    data: { items: [] },
    "opc-next-page": "",
  });
  expect(err).toEqual([]);
});

test("formatServiceError escapes non-ASCII characters and printResult preserves endpointUrl hostname casing", () => {
  const { io, err } = invocation();
  const res = result(
    {
      code: "InvalidParameter",
      message: "Please provide one of these parameters – targetResourceId.",
    },
    { status: 400 },
    {
      url: new URL(
        "https://clusterplacementgroups.us-ashburn-1.oci.oraclecloud.com/20230801/workRequests?x=1",
      ),
      endpointUrl:
        "https://clusterPlacementGroups.us-ashburn-1.oci.oraclecloud.com/20230801/workRequests",
      operation: {
        client: "cpg",
        method: "list_work_requests",
        http: "GET",
        path: "/workRequests",
        queryParams: {},
      },
    },
  );
  expect(() => printResult(io, res, { rc })).toThrow(Exit);
  const text = err.join("");
  expect(text).toContain(
    '"message": "Please provide one of these parameters \\u2013 targetResourceId."',
  );
  expect(text).toContain(
    '"request_endpoint": "GET https://clusterPlacementGroups.us-ashburn-1.oci.oraclecloud.com/20230801/workRequests"',
  );
});

test("pre-sorted JSON output sorts nested models, dicts, untyped objects, and formats floats", () => {
  const models = {
    Root: {
      attributes: [
        ["z_nested", "Child", "zNested"],
        ["a_float", "float", "aFloat"],
        ["scores", "list[float]", "scores"],
        ["metrics", "dict(str, float)", "metrics"],
        ["freeform", "dict(str, object)", "freeform"],
        ["tags", "dict(str, str)", "tags"],
      ] as [string, string, string][],
    },
    Child: {
      attributes: [
        ["second_field", "float", "secondField"],
        ["first_field", "str", "firstField"],
      ] as [string, string, string][],
    },
  };
  const body = {
    zNested: { secondField: 2, firstField: "hi" },
    aFloat: 0,
    scores: [1, 2.5, 0],
    metrics: { z: 3, a: 1 },
    freeform: { b: { y: 1, x: 2 }, a: [{ d: 1, c: 2 }] },
    tags: { "k-2": "v2", "K-1": "v1" },
  };
  const { io, out } = invocation();
  printResult(
    io,
    result(
      body,
      {},
      {
        operation: {
          client: "things",
          method: "get_root",
          http: "GET",
          path: "/root/1",
          responseType: "Root",
          queryParams: {},
        },
        responseModels: models,
      },
    ),
    { rc },
  );
  const text = out.join("");
  expect(text).toBe(
    [
      "{",
      '  "data": {',
      '    "a-float": 0.0,',
      '    "freeform": {',
      '      "a": [',
      "        {",
      '          "c": 2,',
      '          "d": 1',
      "        }",
      "      ],",
      '      "b": {',
      '        "x": 2,',
      '        "y": 1',
      "      }",
      "    },",
      '    "metrics": {',
      '      "a": 1.0,',
      '      "z": 3.0',
      "    },",
      '    "scores": [',
      "      1.0,",
      "      2.5,",
      "      0.0",
      "    ],",
      '    "tags": {',
      '      "K-1": "v1",',
      '      "k-2": "v2"',
      "    },",
      '    "z-nested": {',
      '      "first-field": "hi",',
      '      "second-field": 2.0',
      "    }",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  const renderedDefault = renderModel(body, "Root", models) as Record<
    string,
    unknown
  >;
  expect(Object.keys(renderedDefault)).toEqual([
    "z-nested",
    "a-float",
    "scores",
    "metrics",
    "freeform",
    "tags",
  ]);
  expect(typeof renderedDefault["a-float"]).toBe("number");
});

test("--query evaluates numeric float comparisons and still formats floats in JSON output", () => {
  const models = {
    Metric: {
      attributes: [
        ["name", "str", "name"],
        ["cpus", "float", "cpus"],
        ["scores", "list[float]", "scores"],
      ] as [string, string, string][],
    },
  };
  const body = {
    items: [
      { name: "small", cpus: 0, scores: [1, 2] },
      { name: "large", cpus: 4, scores: [3, 4] },
    ],
  };
  const op = {
    client: "things",
    method: "list_metrics",
    http: "GET",
    path: "/metrics",
    responseType: "list[Metric]",
    queryParams: {},
  };

  const { io, out } = invocation();
  printResult(
    io,
    result(body, {}, { operation: op, responseModels: models }),
    { query: "data[?cpus > `1`]", rc },
  );
  const text = out.join("");
  expect(text).toContain('"cpus": 4.0');
  expect(text).toContain("3.0");
  expect(text).toContain("4.0");
  expect(text).not.toContain("small");

  const zero = invocation();
  printResult(
    zero.io,
    result(body, {}, { operation: op, responseModels: models }),
    { query: "data[?cpus == `0`].name", rc },
  );
  expect(JSON.parse(zero.out.join(""))).toEqual(["small"]);

  const keysRun = invocation();
  printResult(
    keysRun.io,
    result(body, {}, { operation: op, responseModels: models }),
    { query: "keys(data[0])", rc },
  );
  expect(JSON.parse(keysRun.out.join(""))).toEqual(["name", "cpus", "scores"]);

  const typeErr = invocation();
  expect(() =>
    printResult(
      typeErr.io,
      result(body, {}, { operation: op, responseModels: models }),
      { query: "keys(data)", rc },
    ),
  ).toThrow(Exit);
  expect(typeErr.err.join("")).toContain(
    "[{'name': 'small', 'cpus': 0, 'scores': [1, 2]}",
  );
});

test("--output table preserves nested dict key order and formats floats", () => {
  const { io, out } = invocation();
  const res = result(
    {
      label: "row1",
      tags: { z: "last", a: "first" },
      cpus: 2,
    },
    {},
    {
      operation: {
        client: "things",
        method: "get_row",
        http: "GET",
        path: "/row/1",
        responseType: "Row",
        queryParams: {},
      },
      responseModels: {
        Row: {
          attributes: [
            ["label", "str", "label"],
            ["tags", "dict(str, str)", "tags"],
            ["cpus", "float", "cpus"],
          ],
        },
      },
    },
  );
  printResult(io, res, { output: "table", rc });
  expect(out.join("")).toContain(
    "| 2.0  | row1  | {'z': 'last', 'a': 'first'} |",
  );
});

test("--all wrapped collection aggregates list[float] and nested models with sorted JSON", () => {
  const { io, out } = invocation();
  const res = result(
    {},
    {},
    {
      operation: {
        client: "things",
        method: "list_wrapped",
        http: "GET",
        path: "/wrapped",
        responseType: "WrappedCollection",
        queryParams: {},
      },
      responseModels: {
        WrappedCollection: {
          attributes: [
            ["scores", "list[float]", "scores"],
            ["items", "list[Item]", "items"],
          ],
        },
        Item: {
          attributes: [
            ["b_val", "float", "bVal"],
            ["a_val", "str", "aVal"],
          ],
        },
      },
      allPages: true,
      rawPages: [
        JSON.stringify({ scores: [1], items: [{ bVal: 2, aVal: "one" }] }),
        JSON.stringify({ scores: [3], items: [{ bVal: 4, aVal: "two" }] }),
      ],
    },
  );
  printResult(io, res, { rc });
  const text = out.join("");
  expect(text).toContain('"scores": [\n      1.0,\n      3.0\n    ]');
  expect(text.indexOf('"items"')).toBeLessThan(text.indexOf('"scores"'));
  expect(text.indexOf('"a-val"')).toBeLessThan(text.indexOf('"b-val"'));
  expect(text).toContain('"b-val": 2.0');
  expect(text).toContain('"b-val": 4.0');
});

test("sortJson copy-on-write does not mutate caller-owned objects or arrays", () => {
  const unsorted = { z: 1, a: [{ b: 2, a: 1 }] };
  const alreadySorted = { a: [{ a: 1, b: 2 }], z: 1 };
  const run1 = invocation();
  renderDocument(run1.io, unsorted, { rc });
  expect(Object.keys(unsorted)).toEqual(["z", "a"]);
  expect(Object.keys(unsorted.a[0]!)).toEqual(["b", "a"]);
  expect(run1.out.join("")).toBe(
    `${JSON.stringify({ a: [{ a: 1, b: 2 }], z: 1 }, null, 2)}\n`,
  );

  const run2 = invocation();
  renderCliData(run2.io, alreadySorted, null, { rc });
  expect(Object.keys(alreadySorted)).toEqual(["a", "z"]);
  expect(run2.out.join("")).toBe(
    `${JSON.stringify({ data: { a: [{ a: 1, b: 2 }], z: 1 } }, null, 2)}\n`,
  );
});
