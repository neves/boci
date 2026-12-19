// callOperation against a local fake endpoint: retries and --all pagination, which the
// Parity cases only pin through rendered output.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RegionsSpec } from "../../src/core/endpoint.ts";
import {
  fetchWithConnectionTimeout,
  isConnectionError,
  isRetryableTransportError,
} from "../../src/core/connection-timeout.ts";
import { Exit, type Invocation } from "../../src/lib/io.ts";
import {
  type GeneratedCommand,
  type OperationCall,
  callOperation,
} from "../../src/core/operation.ts";
import { startFakeEndpoint } from "../harness/fake-endpoint.ts";
import { startFakeHttpsProxy } from "../harness/fake-https-proxy.ts";

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "boci-operation-"));
  const key = join(import.meta.dir, "../fixtures/fake_oci_api_key.pem");
  writeFileSync(
    join(dir, "config"),
    `[DEFAULT]\nuser=u\nfingerprint=f\ntenancy=t\nregion=us-ashburn-1\nkey_file=${key}\n`,
  );
});

// Retry backoff sleeps 1-2 s per attempt; the tests only care that it retries.
const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
afterEach(() => sleep.mockClear());
afterAll(() => sleep.mockRestore());

function invocation() {
  const err: string[] = [];
  const io: Invocation = {
    argv: [],
    env: { OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True" },
    cwd: dir,
    out: () => {},
    err: (t) => err.push(t),
    isTTY: () => false,
    columns: () => undefined,
  };
  return { io, err };
}

const listThings = {
  kind: "generated",
  operation: {
    client: "things",
    method: "list_things",
    http: "GET",
    path: "/things",
    responseType: "list[Thing]",
    queryParams: { compartmentId: { arg: "compartment_id" } },
  },
} as unknown as GeneratedCommand;

test("generated PUT signs Python-compatible JSON bytes for nested Unicode bodies", async () => {
  using fake = startFakeEndpoint();
  const { io } = invocation();
  const command = {
    kind: "generated",
    operation: {
      client: "things",
      method: "update_thing",
      http: "PUT",
      path: "/things",
    },
    bindings: [{ target: "body", key: ["payload"], param: "payload" }],
  } as unknown as GeneratedCommand;
  const payload = { items: [1, true, null], label: "é" };
  await callOperation(io, call(fake.url, { payload }, {}, command));

  const request = fake.requests[0]!;
  const expectedBody =
    '{"payload": {"items": [1, true, null], "label": "\\u00e9"}}';
  expect(request.body).toBe(expectedBody);
  expect(request.headers["content-length"]).toBe(String(expectedBody.length));
  expect(request.headers["x-content-sha256"]).toBe(
    new Bun.CryptoHasher("sha256").update(expectedBody).digest("base64"),
  );
});

test("callOperation honors operation.enforce_content_headers = false", async () => {
  using fake = startFakeEndpoint();
  const { io } = invocation();
  const command = {
    kind: "generated",
    operation: {
      client: "things",
      method: "put_messages",
      http: "POST",
      path: "/streams/{streamId}/messages",
      pathParams: { streamId: "stream_id" },
      enforce_content_headers: false,
    },
    bindings: [{ target: "body", key: ["messages"], param: "messages" }],
  } as unknown as GeneratedCommand;
  await callOperation(
    io,
    call(fake.url, { stream_id: "s1", messages: [] }, {}, command),
  );

  const request = fake.requests[0]!;
  expect(request.headers["x-content-sha256"]).toBeUndefined();
  expect(request.headers.authorization).toContain(
    'headers="date (request-target) host"',
  );
});

test("callOperation sends {} when body bindings exist and all are omitted", async () => {
  using fake = startFakeEndpoint();
  const { io } = invocation();
  const command = {
    kind: "generated",
    operation: {
      client: "things",
      method: "patch_things",
      http: "PATCH",
      path: "/things",
    },
    bindings: [
      {
        target: "body",
        key: ["items"],
        param: "items",
        when: "items is not None",
      },
    ],
  } as unknown as GeneratedCommand;
  await callOperation(io, call(fake.url, {}, {}, command));

  const request = fake.requests[0]!;
  expect(request.body).toBe("{}");
  expect(request.headers["content-length"]).toBe("2");
});

test("callOperation prompts before replacing complex params unless --force is set", async () => {
  using fake = startFakeEndpoint();
  const command = {
    kind: "generated",
    operation: {
      client: "things",
      method: "update_thing",
      http: "PUT",
      path: "/things",
      updateConfirm: ["freeform_tags", "defined_tags"],
    },
    params: [
      {
        name: "freeform_tags",
        type: "complex type",
        typeClass: "oci_cli.custom_types.cli_complex_type.CliComplexType",
      },
      {
        name: "defined_tags",
        type: "complex type",
        typeClass: "oci_cli.custom_types.cli_complex_type.CliComplexType",
      },
      { name: "force", type: "boolean", isFlag: true },
    ],
    bindings: [
      {
        target: "body",
        key: ["freeformTags"],
        param: "freeform_tags",
        when: "freeform_tags is not None",
      },
      {
        target: "body",
        key: ["definedTags"],
        param: "defined_tags",
        when: "defined_tags is not None",
      },
    ],
  } as unknown as GeneratedCommand;

  const abortOut: string[] = [];
  const abortIo: Invocation = {
    ...invocation().io,
    stdin: "n\n",
    out: (t) => abortOut.push(t),
    err: () => {},
  };
  await expect(
    callOperation(abortIo, call(fake.url, { freeform_tags: {} }, {}, command)),
  ).rejects.toThrow(Exit);
  expect(abortOut.join("")).toBe(
    "WARNING: Updates to freeform-tags and defined-tags will replace any existing values. Are you sure you want to continue? [y/N]: ",
  );
  expect(fake.requests).toHaveLength(0);

  const confirmOut: string[] = [];
  const confirmIo: Invocation = {
    ...invocation().io,
    stdin: "y\n",
    out: (t) => confirmOut.push(t),
  };
  await callOperation(
    confirmIo,
    call(fake.url, { defined_tags: { ns: { k: "v" } } }, {}, command),
  );
  expect(confirmOut.join("")).toContain(
    "WARNING: Updates to freeform-tags and defined-tags will replace any existing values.",
  );
  expect(fake.requests).toHaveLength(1);

  const forcedOut: string[] = [];
  const forcedIo: Invocation = {
    ...invocation().io,
    out: (t) => forcedOut.push(t),
  };
  await callOperation(
    forcedIo,
    call(fake.url, { freeform_tags: {}, force: true }, {}, command),
  );
  expect(forcedOut.join("")).toBe("");
  expect(fake.requests).toHaveLength(2);
});

function call(
  endpoint: string,
  values: Record<string, unknown>,
  rootValues: Record<string, unknown> = {},
  command = listThings,
): OperationCall {
  return {
    command,
    values,
    rootValues: { endpoint, ...rootValues },
    settings: {
      configFile: join(dir, "config"),
      profile: "DEFAULT",
      auth: null,
    },
    spec: { clients: { things: { basePath: "/v1" } } },
    index: { regions: {} as RegionsSpec },
  };
}

test("retries 5xx and 429 until a success, re-signing each attempt", async () => {
  using fake = startFakeEndpoint([
    { status: 503 },
    { status: 429 },
    { status: 200, body: { items: [] } },
  ]);
  const { io } = invocation();
  const result = await callOperation(
    io,
    call(fake.url, { compartment_id: "c1" }),
  );
  expect(result.response.status).toBe(200);
  expect(fake.requests).toHaveLength(3);
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(fake.requests[0]?.path).toBe("/v1/things");
  expect(fake.requests[0]?.rawQuery).toBe("compartmentId=c1");
  expect(fake.requests[0]?.headers["opc-client-retries"]).toBe("true");
  expect(fake.requests[2]?.headers.authorization).toContain('keyId="t/u/f"');
});

test("--max-retries caps attempts and --no-retry sends once", async () => {
  using fake = startFakeEndpoint({ status: 500 });
  const { io } = invocation();
  const capped = await callOperation(
    io,
    call(fake.url, {}, { max_retries: 2 }),
  );
  expect(capped.response.status).toBe(500);
  expect(fake.requests).toHaveLength(2);
  const once = await callOperation(io, call(fake.url, {}, { no_retry: true }));
  expect(once.response.status).toBe(500);
  expect(fake.requests).toHaveLength(3);
  expect(fake.requests[2]?.headers["opc-client-retries"]).toBeUndefined();
});

test("does not retry a 409 other than IncorrectState/LockConflict", async () => {
  using fake = startFakeEndpoint({ status: 409, body: { code: "Conflict" } });
  const { io } = invocation();
  await callOperation(io, call(fake.url, {}));
  expect(fake.requests).toHaveLength(1);
});

test("--all follows opc-next-page and gathers every page's items", async () => {
  using fake = startFakeEndpoint([
    { headers: { "opc-next-page": "p2" }, body: { items: [{ id: 1 }] } },
    { headers: { "opc-next-page": "p3" }, body: { items: [{ id: 2 }] } },
    { body: { items: [{ id: 3 }] } },
  ]);
  const { io } = invocation();
  const result = await callOperation(
    io,
    call(fake.url, { all_pages: true, page_size: 1 }),
  );
  expect(result.allPages).toBe(true);
  expect(result.pageItems).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  expect(fake.requests.map((r) => r.rawQuery)).toEqual([
    "limit=1",
    "limit=1&page=p2",
    "limit=1&page=p3",
  ]);
  expect(result.url.toString()).toBe(`${fake.url}/v1/things?limit=1`);
});

test("without --all only the first page is fetched", async () => {
  using fake = startFakeEndpoint({
    headers: { "opc-next-page": "p2" },
    body: { items: [{ id: 1 }] },
  });
  const { io } = invocation();
  const result = await callOperation(io, call(fake.url, {}));
  expect(fake.requests).toHaveLength(1);
  expect(result.pageItems).toEqual([]);
  expect(result.response.headers.get("opc-next-page")).toBe("p2");
});

test("--all with --limit is a usage error before any request (unless limit is 0)", async () => {
  using fake = startFakeEndpoint({ status: 200, body: [] });
  const { io, err } = invocation();
  const thrown = await callOperation(
    io,
    call(fake.url, { all_pages: true, limit: 5 }),
  ).catch((e: unknown) => e);
  expect(thrown).toBeInstanceOf(Exit);
  expect((thrown as Exit).code).toBe(1);
  expect(err.join("")).toContain("--all option you cannot provide the --limit");
  expect(fake.requests).toHaveLength(0);

  // Python `if all_pages and limit:` treats 0 as falsy, so --limit 0 is allowed with --all.
  await callOperation(io, call(fake.url, { all_pages: true, limit: 0 }));
  expect(fake.requests).toHaveLength(1);
});

test("pagination properties: --all replays an empty intermediate page before a nonempty final page", async () => {
  using fake = startFakeEndpoint([
    { headers: { "opc-next-page": "p2" }, body: { items: [{ id: "a" }] } },
    { headers: { "opc-next-page": "p3" }, body: { items: [] } },
    { body: { items: [{ id: "b" }, { id: "b" }] } },
  ]);
  const { io } = invocation();
  const result = await callOperation(
    io,
    call(fake.url, { all_pages: true, page_size: 2 }),
  );
  expect(result.pageItems).toEqual([{ id: "a" }, { id: "b" }, { id: "b" }]);
  expect(fake.requests.map((r) => r.rawQuery)).toEqual([
    "limit=2",
    "limit=2&page=p2",
    "limit=2&page=p3",
  ]);
});

test("pagination properties: --all with a positive --limit fails before any request, zero is allowed", async () => {
  using fake = startFakeEndpoint([
    { headers: { "opc-next-page": "p2" }, body: { items: [{ id: "a" }] } },
    { body: { items: [{ id: "b" }] } },
  ]);
  const { io, err } = invocation();
  const thrown = await callOperation(
    io,
    call(fake.url, { all_pages: true, limit: 1 }),
  ).catch((e: unknown) => e);
  expect(thrown).toBeInstanceOf(Exit);
  expect(err.join("")).toContain("--all option you cannot provide the --limit");
  expect(fake.requests).toHaveLength(0);

  const result = await callOperation(
    io,
    call(fake.url, { all_pages: true, limit: 0 }),
  );
  expect(result.pageItems).toEqual([{ id: "a" }, { id: "b" }]);
  expect(fake.requests.map((r) => r.rawQuery)).toEqual(["", "page=p2"]);
});

test("sortByRequiresAd rejects --sort-by without --availability-domain or --all", async () => {
  using fake = startFakeEndpoint();
  const command = {
    ...listThings,
    operation: { ...listThings.operation, sortByRequiresAd: true },
  } as unknown as GeneratedCommand;
  const { io, err } = invocation();
  const thrown = await callOperation(
    io,
    call(fake.url, { sort_by: "TIMECREATED" }, {}, command),
  ).catch((e: unknown) => e);
  expect(thrown).toBeInstanceOf(Exit);
  expect((thrown as Exit).code).toBe(1);
  expect(err.join("")).toContain(
    "--availability-domain when doing a --sort-by",
  );
  expect(fake.requests).toHaveLength(0);
});

test("connection timeout ends a stalled TLS handshake on the request socket", async () => {
  let connections = 0;
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open() {
        connections++;
      },
      data() {},
    },
  });
  try {
    const { io, err } = invocation();
    const endpoint = `https://127.0.0.1:${listener.port}`;
    await expect(
      callOperation(
        io,
        call(
          endpoint,
          {},
          {
            connection_timeout: 0.15,
            read_timeout: 0.05,
            no_retry: true,
          },
        ),
      ),
    ).rejects.toBeInstanceOf(Exit);
    expect(connections).toBe(1);
    expect(err.join("")).toContain("RequestException:");
    expect(err.join("")).toContain("The request timed out.");
  } finally {
    listener.stop(true);
  }
});

test("connection timeout allows delayed response headers through a trusted TLS proxy", async () => {
  sleep.mockImplementationOnce(
    (ms) => new Promise((resolve) => setTimeout(resolve, Number(ms))),
  );
  using proxy = await startFakeHttpsProxy({
    delayMs: 350,
    body: { items: [] },
  });
  const { io } = invocation();
  io.env.HTTPS_PROXY = proxy.proxyUrl;
  io.env.REQUESTS_CA_BUNDLE = proxy.caCertPath;
  const result = await callOperation(
    io,
    call(
      "https://auth.custom.example.com",
      {},
      {
        connection_timeout: 0.2,
        no_retry: true,
      },
    ),
  );
  expect(result.response.status).toBe(200);
  expect(proxy.requests.map((request) => request.path)).toEqual(["/v1/things"]);
});

test("connection timeout preserves redirected request bytes and compressed downloads", async () => {
  const requests: {
    method: string;
    body: string;
    authorization: string | null;
  }[] = [];
  const bytes = Bun.gzipSync("object bytes");
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      requests.push({
        method: req.method,
        body: await req.text(),
        authorization: req.headers.get("authorization"),
      });
      return new Response(bytes, { headers: { "content-encoding": "gzip" } });
    },
  });
  const redirect = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.redirect(target.url.href, 307);
    },
  });
  try {
    const { io } = invocation();
    for (const decompress of [true, false]) {
      const response = await fetchWithConnectionTimeout(
        io,
        redirect.url,
        {
          method: "PUT",
          headers: { authorization: "test-credential" },
          body: "signed bytes",
        },
        1000,
        new AbortController().signal,
        decompress,
      );
      if (decompress) expect(await response.text()).toBe("object bytes");
      else expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
    expect(requests).toEqual(
      Array(2).fill({
        method: "PUT",
        body: "signed bytes",
        authorization: null,
      }),
    );
  } finally {
    redirect.stop(true);
    target.stop(true);
  }
});

test("non-latin-1 request headers fail with UnicodeEncodeError without retrying", async () => {
  using fake = startFakeEndpoint();
  const headerCmd = {
    kind: "generated",
    operation: {
      client: "things",
      method: "get_thing",
      http: "GET",
      path: "/things",
      headerParams: { "if-match": { arg: "if_match" } },
    },
    bindings: [{ target: "kwarg", key: "if_match", param: "if_match" }],
  } as unknown as GeneratedCommand;

  const cases: [string, string][] = [
    [
      "ünïcödé ✓",
      "UnicodeEncodeError: 'latin-1' codec can't encode character '\\u2713' in position 8: ordinal not in range(256)\n",
    ],
    [
      "a✓✓b",
      "UnicodeEncodeError: 'latin-1' codec can't encode characters in position 1-2: ordinal not in range(256)\n",
    ],
    [
      "😀",
      "UnicodeEncodeError: 'latin-1' codec can't encode character '\\U0001f600' in position 0: ordinal not in range(256)\n",
    ],
  ];

  for (const [value, expectedErr] of cases) {
    const { io, err } = invocation();
    const thrown = await callOperation(
      io,
      call(fake.url, { if_match: value }, {}, headerCmd),
    ).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Exit);
    expect((thrown as Exit).code).toBe(1);
    expect(err.join("")).toBe(expectedErr);
  }
  expect(sleep).not.toHaveBeenCalled();
  expect(fake.requests).toHaveLength(0);
});

test("does not retry non-transport fetch errors (invalid header value)", async () => {
  using fake = startFakeEndpoint();
  const headerCmd = {
    kind: "generated",
    operation: {
      client: "things",
      method: "get_thing",
      http: "GET",
      path: "/things",
      headerParams: { "if-match": { arg: "if_match" } },
    },
    bindings: [{ target: "kwarg", key: "if_match", param: "if_match" }],
  } as unknown as GeneratedCommand;

  for (const root of [{}, { connection_timeout: 1 }]) {
    const { io } = invocation();
    await expect(
      callOperation(
        io,
        call(fake.url, { if_match: "bad\nvalue" }, root, headerCmd),
      ),
    ).rejects.toThrow();
  }
  expect(sleep).not.toHaveBeenCalled();
  expect(fake.requests).toHaveLength(0);

  const invalidChar = Object.assign(new TypeError("Invalid character"), {
    code: "ERR_INVALID_CHAR",
  });
  expect(isConnectionError(invalidChar)).toBe(false);
  expect(isRetryableTransportError(invalidChar)).toBe(false);
  const refused = Object.assign(new TypeError("refused"), {
    code: "ECONNREFUSED",
  });
  expect(isConnectionError(refused)).toBe(true);
  expect(isRetryableTransportError(refused)).toBe(true);
  expect(
    isRetryableTransportError(
      new DOMException("Response read timed out", "TimeoutError"),
    ),
  ).toBe(true);
});

test("encodes repeated multi/csv query params, wire quote_plus, boolean headers, and Python floats", async () => {
  using fake = startFakeEndpoint();
  const { io } = invocation();
  const command = {
    kind: "generated",
    operation: {
      client: "things",
      method: "search_things",
      http: "GET",
      path: "/things/{score}",
      pathParams: { score: "score" },
      queryParams: {
        tag: { arg: "tag", collectionFormat: "multi" },
        cols: { arg: "cols", collectionFormat: "csv" },
        pipes: { arg: "pipes", collectionFormat: "pipes" },
        minVal: { arg: "min_val" },
        raw: { arg: "raw" },
        empty: { arg: "empty" },
      },
      headerParams: {
        "is-dry-run": { arg: "is_dry_run" },
        "x-list": { arg: "x_list" },
      },
    },
    params: [
      { name: "score", typeClass: "click.types.FloatParamType" },
      { name: "min_val", typeClass: "click.types.FloatRange" },
    ],
  } as unknown as GeneratedCommand;

  await callOperation(
    io,
    call(
      fake.url,
      {
        score: 0,
        tag: ["", "a,b", "slash/and?query=1&x"],
        cols: ["one", "two"],
        pipes: ["x", "y"],
        min_val: 1e16,
        raw: "a+b~c*d!'() e",
        empty: "",
        is_dry_run: true,
        x_list: ["h1", "h2"],
      },
      {},
      command,
    ),
  );

  const req = fake.requests[0]!;
  expect(req.path).toBe("/v1/things/0.0");
  expect(req.rawQuery).toBe(
    "tag=&tag=a%2Cb&tag=slash%2Fand%3Fquery%3D1%26x&cols=one%2Ctwo&pipes=x%7Cy&minVal=1e%2B16&raw=a%2Bb~c%2Ad%21%27%28%29+e&empty=",
  );
  expect(req.headers["is-dry-run"]).toBe("True");
  expect(req.headers["x-list"]).toBe("h1,h2");
});

type RetryToken =
  "ok" | "429" | "503" | "404" | "409" | "409-state" | "409-lock" | "transport";

const RETRYABLE_TOKENS: ReadonlySet<RetryToken> = new Set([
  "429",
  "503",
  "409-state",
  "409-lock",
  "transport",
]);

const TOKEN_FINAL: Record<RetryToken, string> = {
  ok: "200",
  "429": "429",
  "503": "503",
  "404": "404",
  "409": "409:Conflict",
  "409-state": "409:IncorrectState",
  "409-lock": "409:LockConflict",
  transport: "error:RequestException",
};

const TOKEN_REPLY: Record<
  Exclude<RetryToken, "transport">,
  { status: number; body: unknown }
> = {
  ok: { status: 200, body: { items: [] } },
  "429": { status: 429, body: {} },
  "503": { status: 503, body: {} },
  "404": { status: 404, body: {} },
  "409": { status: 409, body: { code: "Conflict" } },
  "409-state": { status: 409, body: { code: "IncorrectState" } },
  "409-lock": { status: 409, body: { code: "LockConflict" } },
};

type RetryTrace = {
  attempts: number;
  final: string;
  waits: number[];
  identities: string[];
};

type RetryFlags = {
  maxAttempts: number;
  rootValues: Record<string, unknown>;
  label: string;
};

const RETRY_DEFAULT: RetryFlags = {
  maxAttempts: 8,
  rootValues: {},
  label: "default",
};
const RETRY_DISABLED: RetryFlags = {
  maxAttempts: 1,
  rootValues: { no_retry: true },
  label: "--no-retry",
};
const retryCap = (n: number): RetryFlags => ({
  maxAttempts: n,
  rootValues: { max_retries: n },
  label: `--max-retries ${n}`,
});

function expectedRetryTrace(
  sequence: RetryToken[],
  flags: RetryFlags,
): RetryTrace {
  let attempts = 0;
  let final = "";
  while (attempts < flags.maxAttempts) {
    const token = sequence[Math.min(attempts, sequence.length - 1)]!;
    attempts++;
    final = TOKEN_FINAL[token];
    if (!RETRYABLE_TOKENS.has(token)) break;
  }
  const retriesHeader = flags.rootValues.no_retry === true ? "absent" : "true";
  const identity = `GET /v1/things?compartmentId=c1 synthetic-retry-request ${retriesHeader}`;
  return {
    attempts,
    final,
    waits: Array.from({ length: attempts - 1 }, () => 0),
    identities: Array.from({ length: attempts }, () => identity),
  };
}

function firstRetryTraceDifference(
  expected: RetryTrace,
  observed: RetryTrace,
): string | undefined {
  if (observed.attempts !== expected.attempts) {
    return (
      `attempt ${Math.min(expected.attempts, observed.attempts) + 1}: ` +
      `expected ${expected.attempts} attempts, observed ${observed.attempts}`
    );
  }
  if (observed.final !== expected.final) {
    return `final transition: expected ${expected.final}, observed ${observed.final}`;
  }
  if (observed.waits.length !== expected.waits.length) {
    return (
      `waits between attempts: expected ${expected.waits.length}, ` +
      `observed ${observed.waits.length}`
    );
  }
  for (const [index, wait] of observed.waits.entries()) {
    if (!(wait > 0) || (index > 0 && wait < observed.waits[index - 1]!)) {
      return `wait ${index + 1}: expected a positive non-decreasing wait, observed ${wait}`;
    }
  }
  for (const [index, identity] of observed.identities.entries()) {
    if (identity !== expected.identities[index]) {
      return (
        `attempt ${index + 1} identity: expected ${expected.identities[index]}, ` +
        `observed ${identity}`
      );
    }
  }
  return undefined;
}

async function settleRetryCall(
  io: Invocation,
  endpoint: string,
  rootValues: Record<string, unknown>,
  err: string[],
): Promise<string> {
  try {
    const result = await callOperation(
      io,
      call(endpoint, { compartment_id: "c1" }, rootValues),
    );
    let code: unknown;
    try {
      code = (JSON.parse(result.raw) as { code?: unknown }).code;
    } catch {
      code = undefined;
    }
    return typeof code === "string"
      ? `${result.response.status}:${code}`
      : String(result.response.status);
  } catch (e) {
    if (e instanceof Exit && err.join("").includes("RequestException:")) {
      return "error:RequestException";
    }
    throw e;
  }
}

function observedWaits(): number[] {
  return sleep.mock.calls.map((args) => Number(args[0]));
}

async function runRetrySequence(
  sequence: RetryToken[],
  flags: RetryFlags,
): Promise<RetryTrace> {
  sleep.mockClear();
  const random = spyOn(Math, "random").mockReturnValue(0);
  const { io, err } = invocation();
  const rootValues = {
    request_id: "synthetic-retry-request",
    ...flags.rootValues,
  };
  try {
    if (sequence.includes("transport")) {
      const identities: string[] = [];
      let served = 0;
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        const headers = new Headers(init?.headers);
        const url = new URL(String(input));
        identities.push(
          `${init?.method ?? "GET"} ${url.pathname}${url.search} ` +
            `${headers.get("opc-client-request-id")} ` +
            `${headers.get("opc-client-retries") ?? "absent"}`,
        );
        const token = sequence[Math.min(served++, sequence.length - 1)]!;
        if (token === "transport") {
          throw Object.assign(new TypeError("synthetic connection refused"), {
            code: "ECONNREFUSED",
          });
        }
        const reply = TOKEN_REPLY[token];
        return new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;
      try {
        const final = await settleRetryCall(
          io,
          "http://127.0.0.1:9",
          rootValues,
          err,
        );
        return {
          attempts: identities.length,
          final,
          waits: observedWaits(),
          identities,
        };
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
    const fake = startFakeEndpoint(
      sequence.map(
        (token) => TOKEN_REPLY[token as Exclude<RetryToken, "transport">],
      ),
    );
    try {
      const final = await settleRetryCall(io, fake.url, rootValues, err);
      return {
        attempts: fake.requests.length,
        final,
        waits: observedWaits(),
        identities: fake.requests.map(
          (request) =>
            `${request.method} ${request.path}?${request.rawQuery} ` +
            `${request.headers["opc-client-request-id"]} ` +
            `${request.headers["opc-client-retries"] ?? "absent"}`,
        ),
      };
    } finally {
      fake[Symbol.dispose]();
    }
  } finally {
    random.mockRestore();
  }
}

async function expectRetryTrace(
  sequence: RetryToken[],
  flags: RetryFlags,
): Promise<RetryTrace> {
  const expected = expectedRetryTrace(sequence, flags);
  const observed = await runRetrySequence(sequence, flags);
  const difference = firstRetryTraceDifference(expected, observed);
  if (difference !== undefined) {
    throw new Error(
      `retry trace mismatch sequence=${sequence.join(">")} flags=${flags.label} ` +
        `first difference: ${difference}; expected=${JSON.stringify(expected)} ` +
        `observed=${JSON.stringify(observed)}`,
    );
  }
  return observed;
}

function* boundedSequences(
  tokens: RetryToken[],
  maxLength: number,
): Generator<RetryToken[]> {
  for (let length = 1; length <= maxLength; length++) {
    yield* sequencesOfLength(tokens, length);
  }
}

function* sequencesOfLength(
  tokens: RetryToken[],
  length: number,
): Generator<RetryToken[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const token of tokens) {
    for (const rest of sequencesOfLength(tokens, length - 1)) {
      yield [token, ...rest];
    }
  }
}

test("retry properties: oracle rejects an extra attempt after success and a one-attempt overflow", () => {
  const afterSuccess = expectedRetryTrace(["ok"], retryCap(3));
  const extraAttempt: RetryTrace = {
    ...afterSuccess,
    attempts: 2,
    waits: [1000],
    identities: [...afterSuccess.identities, afterSuccess.identities[0]!],
  };
  expect(firstRetryTraceDifference(afterSuccess, extraAttempt)).toContain(
    "expected 1 attempts, observed 2",
  );

  const exhausted = expectedRetryTrace(["503"], retryCap(2));
  const overflow: RetryTrace = {
    ...exhausted,
    attempts: 3,
    waits: [1000, 2000, 4000],
    identities: [...exhausted.identities, exhausted.identities[0]!],
  };
  expect(firstRetryTraceDifference(exhausted, overflow)).toContain(
    "expected 2 attempts, observed 3",
  );
});

test("retry properties: bounded response matrix matches the trace oracle", async () => {
  const tokens: RetryToken[] = [
    "ok",
    "429",
    "503",
    "404",
    "409",
    "409-state",
    "409-lock",
  ];
  for (const sequence of boundedSequences(tokens, 3)) {
    await expectRetryTrace(sequence, retryCap(3));
  }
}, 30_000);

test("retry properties: flag limits cap attempts and disabled retries never sleep", async () => {
  await expectRetryTrace(["503"], RETRY_DEFAULT);
  await expectRetryTrace(["429", "503", "ok"], RETRY_DEFAULT);
  await expectRetryTrace(["409-lock", "ok"], RETRY_DEFAULT);
  await expectRetryTrace(["404", "ok"], RETRY_DEFAULT);
  await expectRetryTrace(["503"], retryCap(2));
  await expectRetryTrace(["503", "429", "ok"], retryCap(2));
  await expectRetryTrace(["503", "ok"], retryCap(1));
  for (const sequence of [
    ["503", "ok"],
    ["429", "ok"],
    ["409-state", "ok"],
    ["ok"],
    ["404"],
  ] as RetryToken[][]) {
    const observed = await expectRetryTrace(sequence, RETRY_DISABLED);
    expect(observed.attempts).toBe(1);
    expect(observed.waits).toEqual([]);
  }
});

test("retry properties: transport failures retry, exhaust and honor --no-retry", async () => {
  for (const sequence of boundedSequences(["transport", "ok", "503"], 3)) {
    await expectRetryTrace(sequence, retryCap(3));
  }
  await expectRetryTrace(["transport"], retryCap(2));
  await expectRetryTrace(["transport", "transport", "ok"], RETRY_DEFAULT);
  const disabled = await expectRetryTrace(["transport", "ok"], RETRY_DISABLED);
  expect(disabled.attempts).toBe(1);
  expect(disabled.waits).toEqual([]);
  expect(disabled.final).toBe("error:RequestException");
});

test("retry properties: exhausted and recovered traces replay identically", async () => {
  const exhausted: [RetryToken[], RetryFlags] = [["503"], retryCap(3)];
  const recovered: [RetryToken[], RetryFlags] = [
    ["429", "503", "ok"],
    RETRY_DEFAULT,
  ];
  const transportRecovered: [RetryToken[], RetryFlags] = [
    ["transport", "ok"],
    RETRY_DEFAULT,
  ];
  for (const [sequence, flags] of [exhausted, recovered, transportRecovered]) {
    const first = await expectRetryTrace(sequence, flags);
    const second = await expectRetryTrace(sequence, flags);
    expect(second).toEqual(first);
    expect(second.attempts).toBe(first.attempts);
    expect(second.waits).toEqual(first.waits);
  }
});
