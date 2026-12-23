import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAuditEventList } from "../../src/commands/audit/event_list.ts";
import { runComputeInstanceListVnics } from "../../src/commands/compute/list_vnics.ts";
import { runOsObjectList } from "../../src/commands/os/object_list.ts";
import * as operation from "../../src/core/operation.ts";
import type { Rc } from "../../src/core/rc.ts";
import type { CustomCommandContext } from "../../src/core/registry.ts";
import {
  loadIndex,
  loadService,
  type Index,
  type OperationSpec,
} from "../../src/core/spec.ts";
import { fetchTransportFromEnv } from "../../src/core/transport.ts";
import { waitForState } from "../../src/core/waiter.ts";
import { listPages, sdkCommand } from "../../src/lib/custom-command.ts";
import type { Invocation } from "../../src/lib/io.ts";
import { startFakeEndpoint } from "../harness/fake-endpoint.ts";
import { runInProcess } from "../harness/runner.ts";

let dir = "";
let configFile = "";
let index: Index;
let sleep: ReturnType<typeof spyOn<typeof Bun, "sleep">> | undefined;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "boci-client-reuse-"));
  const key = join(import.meta.dir, "../fixtures/fake_oci_api_key.pem");
  configFile = join(dir, "config");
  writeFileSync(
    configFile,
    `[DEFAULT]\nuser=u\nfingerprint=f\ntenancy=t\nregion=us-ashburn-1\nkey_file=${key}\n`,
  );
  index = await loadIndex();
  sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
});

afterEach(() => {
  sleep?.mockClear();
});

afterAll(() => {
  sleep?.mockRestore();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const EMPTY_RC: Rc = {
  path: "",
  parsed: null,
  settings: {},
  cannedQueries: {},
  globalCommandAliases: {},
  commandSequenceAliases: {},
  parameterAliases: {},
};

function makeIo() {
  let out = "";
  let err = "";
  const io: Invocation = {
    argv: [],
    env: { OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True" },
    cwd: dir,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    isTTY: () => false,
    columns: () => undefined,
  };
  return {
    io,
    stdout: () => out,
    stderr: () => err,
  };
}

test("listPages creates ServiceClient once across multi-page pagination", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      {
        headers: { "opc-next-page": "p2" },
        body: { items: [{ id: "a" }] },
      },
      {
        headers: { "opc-next-page": "p3" },
        body: { items: [{ id: "b" }] },
      },
      {
        body: { items: [{ id: "c" }] },
      },
    ]);
    const spec = await loadService("artifacts");
    const { io } = makeIo();
    const ctx: CustomCommandContext = {
      io,
      spec,
      index,
      values: {
        compartment_id: "ocid1.compartment.oc1..example",
        all_pages: true,
      },
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      rc: EMPTY_RC,
      usageText: () => "",
      usageError: (msg) => {
        throw new Error(msg);
      },
    };
    const cmd = sdkCommand(ctx, "container image list", {
      client: "artifacts.artifacts",
      method: "list_container_images",
      http: "GET",
      path: "/container/images",
      responseType: "SyntheticCollection",
      queryParams: { page: { arg: "page" }, limit: { arg: "limit" } },
    });
    const { items } = await listPages(
      ctx,
      "container image list",
      ctx.values,
      cmd,
    );
    expect(fake.requests).toHaveLength(3);
    expect(items).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("waitForState creates ServiceClient once across multiple polls", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      { body: { id: "res-1", lifecycleState: "PROVISIONING" } },
      { body: { id: "res-1", lifecycleState: "PROVISIONING" } },
      { body: { id: "res-1", lifecycleState: "AVAILABLE" } },
    ]);
    const spec = await loadService("compute");
    const { io } = makeIo();
    const initialOp: OperationSpec = {
      client: "core.compute",
      lifecycleGetter: "get_instance",
      method: "launch_instance",
      http: "POST",
      path: "/instances",
      queryParams: {},
    };
    const initial: operation.OperationResult = {
      operation: initialOp,
      url: new URL(`${fake.url}/instances`),
      response: new Response(JSON.stringify({ id: "res-1" }), { status: 200 }),
      raw: JSON.stringify({ id: "res-1" }),
      allPages: false,
      pageItems: [],
    };
    const result = await waitForState(
      io,
      {
        command: { operation: initialOp },
        values: { wait_for_state: ["AVAILABLE"], max_wait_seconds: 60 },
        rootValues: { endpoint: fake.url },
        settings: { configFile, profile: "DEFAULT", auth: null },
        spec,
        index,
      },
      initial,
      { rc: EMPTY_RC },
    );
    expect(fake.requests).toHaveLength(3);
    expect(JSON.parse(result.raw).lifecycleState).toBe("AVAILABLE");
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("waitForState builds a separate ServiceClient for a different workRequestClient and reuses it", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      { body: { id: "wr-1", status: "IN_PROGRESS" } },
      { body: { id: "wr-1", status: "SUCCEEDED" } },
    ]);
    const spec = await loadService("compute");
    const { io } = makeIo();
    const initialOp: OperationSpec = {
      client: "core.compute",
      workRequestClient: "work_requests.work_request",
      method: "terminate_instance",
      http: "DELETE",
      path: "/instances/{instanceId}",
      queryParams: {},
    };
    const initialClient = await operation.createServiceClient(io, {
      client: spec.clients["core.compute"] ?? {},
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      index,
    });
    spy.mockClear();

    const initial: operation.OperationResult = {
      operation: initialOp,
      url: new URL(`${fake.url}/instances/i-1`),
      response: new Response("", {
        status: 204,
        headers: { "opc-work-request-id": "wr-1" },
      }),
      raw: "",
      allPages: false,
      pageItems: [],
    };
    const result = await waitForState(
      io,
      {
        command: { operation: initialOp },
        values: { wait_for_state: ["SUCCEEDED"], max_wait_seconds: 60 },
        rootValues: { endpoint: fake.url },
        settings: { configFile, profile: "DEFAULT", auth: null },
        spec,
        index,
        serviceClient: initialClient,
      },
      initial,
      { rc: EMPTY_RC },
    );
    expect(fake.requests).toHaveLength(2);
    expect(JSON.parse(result.raw).status).toBe("SUCCEEDED");
    expect(spy).toHaveBeenCalledTimes(1);
    const createdOpts = spy.mock.calls[0]?.[1];
    expect(createdOpts?.client).toBe(
      spec.clients["work_requests.work_request"],
    );
  } finally {
    spy.mockRestore();
  }
});

test("runOsObjectList creates ServiceClient once and deduplicates prefixes in original order", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      { body: "test-ns" },
      {
        body: {
          objects: [{ name: "a.txt", size: 1 }],
          prefixes: ["z/", "a/", "z/", "m/"],
          nextStartWith: "b.txt",
        },
      },
      {
        body: {
          objects: [{ name: "b.txt", size: 2 }],
          prefixes: ["a/", "b/", "m/", "c/"],
          nextStartWith: "c.txt",
        },
      },
      {
        body: {
          objects: [{ name: "c.txt", size: 3 }],
          prefixes: ["c/", "d/"],
        },
      },
    ]);
    const spec = await loadService("os");
    const { io, stdout } = makeIo();
    await runOsObjectList({
      io,
      spec,
      index,
      values: { bucket_name: "my-bucket", all_pages: true },
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      rc: EMPTY_RC,
      usageText: () => "",
      usageError: (msg) => {
        throw new Error(msg);
      },
    });
    expect(fake.requests).toHaveLength(4);
    expect(spy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(stdout());
    expect(parsed.data.map((o: { name: string }) => o.name)).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    expect(parsed.prefixes).toEqual(["z/", "a/", "m/", "b/", "c/", "d/"]);
  } finally {
    spy.mockRestore();
  }
});

test("runAuditEventList streaming --all creates ServiceClient once across pages", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      {
        headers: { "opc-next-page": "p2" },
        body: [{ eventId: "e1", eventType: "t1" }],
      },
      {
        headers: { "opc-next-page": "p3" },
        body: [{ eventId: "e2", eventType: "t2" }],
      },
      {
        body: [{ eventId: "e3", eventType: "t3" }],
      },
    ]);
    const spec = await loadService("audit");
    const { io, stdout } = makeIo();
    await runAuditEventList({
      io,
      spec,
      index,
      values: {
        compartment_id: "ocid1.compartment.oc1..example",
        start_time: "2026-01-01T00:00:00Z",
        end_time: "2026-01-02T00:00:00Z",
        all_pages: true,
        stream_output: true,
      },
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      rc: EMPTY_RC,
      usageText: () => "",
      usageError: (msg) => {
        throw new Error(msg);
      },
    });
    expect(fake.requests).toHaveLength(3);
    expect(spy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(stdout());
    expect(parsed.data).toHaveLength(3);
  } finally {
    spy.mockRestore();
  }
});

test("runComputeInstanceListVnics creates one network ServiceClient across multiple VNICs", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    using fake = startFakeEndpoint([
      {
        body: [
          { lifecycleState: "ATTACHED", vnicId: "ocid1.vnic.oc1..1" },
          { lifecycleState: "DETACHED", vnicId: "ocid1.vnic.oc1..skip" },
          { lifecycleState: "ATTACHED", vnicId: "ocid1.vnic.oc1..2" },
          { lifecycleState: "ATTACHED", vnicId: "ocid1.vnic.oc1..3" },
        ],
      },
      { body: { id: "ocid1.vnic.oc1..1", displayName: "vnic-1" } },
      { body: { id: "ocid1.vnic.oc1..2", displayName: "vnic-2" } },
      { body: { id: "ocid1.vnic.oc1..3", displayName: "vnic-3" } },
    ]);
    const spec = await loadService("compute");
    const { io, stdout } = makeIo();
    await runComputeInstanceListVnics({
      io,
      spec,
      index,
      values: { compartment_id: "ocid1.compartment.oc1..example" },
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      rc: EMPTY_RC,
      usageText: () => "",
      usageError: (msg) => {
        throw new Error(msg);
      },
    });
    expect(fake.requests).toHaveLength(4);
    expect(spy).toHaveBeenCalledTimes(2);
    const parsed = JSON.parse(stdout());
    expect(parsed.data).toHaveLength(3);
  } finally {
    spy.mockRestore();
  }
});

test("CLI listCall (paginateSdkList) creates ServiceClient once across multiple pages", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    const result = await runInProcess(
      [
        "iam",
        "compartment",
        "list",
        "--compartment-id",
        "ocid1.tenancy.oc1..example",
        "--all",
        "--endpoint",
        "{endpoint}",
      ],
      {
        replies: [
          {
            headers: { "opc-next-page": "p2" },
            body: [{ id: "c1", name: "comp-1" }],
          },
          {
            headers: { "opc-next-page": "p3" },
            body: [{ id: "c2", name: "comp-2" }],
          },
          {
            body: [{ id: "c3", name: "comp-3" }],
          },
        ],
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.requests).toHaveLength(3);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.stdout).data).toHaveLength(3);
  } finally {
    spy.mockRestore();
  }
});

test("CLI waitUntil (waitUntilResponse) creates ServiceClient once across multiple polls", async () => {
  const spy = spyOn(operation, "createServiceClient");
  try {
    const result = await runInProcess(
      [
        "bv",
        "backup",
        "copy",
        "--volume-backup-id",
        "ocid1.volumebackup.oc1..example",
        "--destination-region",
        "us-phoenix-1",
        "--wait-for-state",
        "AVAILABLE",
        "--endpoint",
        "{endpoint}",
      ],
      {
        replies: [
          {
            body: {
              id: "ocid1.volumebackup.oc1..copy",
              lifecycleState: "CREATING",
            },
          },
          {
            body: {
              id: "ocid1.volumebackup.oc1..copy",
              lifecycleState: "CREATING",
            },
          },
          {
            body: {
              id: "ocid1.volumebackup.oc1..copy",
              lifecycleState: "CREATING",
            },
          },
          {
            body: {
              id: "ocid1.volumebackup.oc1..copy",
              lifecycleState: "CREATING",
            },
          },
          {
            body: {
              id: "ocid1.volumebackup.oc1..copy",
              lifecycleState: "AVAILABLE",
            },
          },
        ],
      },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.requests).toHaveLength(5);
    expect(spy).toHaveBeenCalledTimes(3);
  } finally {
    spy.mockRestore();
  }
});

test("callSdkOperation, callBaseClientApi, and callRawSessionRequest reuse provided serviceClient", async () => {
  const readSpy = spyOn(fs, "readFileSync");
  try {
    using fake = startFakeEndpoint([
      { body: { id: "sdk-1" } },
      { body: { id: "base-1" } },
      { body: { id: "raw-1" } },
    ]);
    const spec = await loadService("artifacts");
    const { io } = makeIo();
    const sc = await operation.createServiceClient(io, {
      client: spec.clients["artifacts.artifacts"] ?? {},
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      index,
    });
    readSpy.mockClear();

    const op: OperationSpec = {
      client: "artifacts.artifacts",
      method: "list_container_images",
      http: "GET",
      path: "/container/images",
      queryParams: {},
    };
    await operation.callSdkOperation(io, {
      operation: op,
      posArgs: [],
      kwArgs: {},
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      spec,
      index,
      serviceClient: sc,
    });
    await operation.callBaseClientApi(io, {
      operation: op,
      resourcePath: "/container/images",
      method: "GET",
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      spec,
      index,
      serviceClient: sc,
    });
    await operation.callRawSessionRequest(io, {
      method: "GET",
      url: `${fake.url}/raw`,
      rootValues: { endpoint: fake.url },
      settings: { configFile, profile: "DEFAULT", auth: null },
      index,
      serviceClient: sc,
    });

    expect(fake.requests).toHaveLength(3);
    expect(readSpy).toHaveBeenCalledTimes(0);
  } finally {
    readSpy.mockRestore();
  }
});

test("fetchTransportFromEnv reads REQUESTS_CA_BUNDLE once when unchanged and reloads when changed", () => {
  const caFile = join(dir, "test-ca-bundle.pem");
  const pem1 =
    "-----BEGIN CERTIFICATE-----\nCERT1\n-----END CERTIFICATE-----\n";
  const pem2 =
    "-----BEGIN CERTIFICATE-----\nCERT2-UPDATED\n-----END CERTIFICATE-----\n";
  writeFileSync(caFile, pem1);

  const readSpy = spyOn(fs, "readFileSync");
  try {
    const env = { REQUESTS_CA_BUNDLE: caFile };
    const first = fetchTransportFromEnv("https://example.com/a", env, dir);
    const second = fetchTransportFromEnv("https://example.com/b", env, dir);
    const third = fetchTransportFromEnv("https://example.com/c", env, dir);

    expect(first.tls?.ca).toBe(pem1);
    expect(second.tls?.ca).toBe(pem1);
    expect(third.tls?.ca).toBe(pem1);
    const readsForCa = () =>
      readSpy.mock.calls.filter(([p]) => p === caFile).length;
    expect(readsForCa()).toBe(1);

    writeFileSync(caFile, pem2);
    const future = new Date(Date.now() + 2000);
    utimesSync(caFile, future, future);

    const fourth = fetchTransportFromEnv("https://example.com/d", env, dir);
    const fifth = fetchTransportFromEnv("https://example.com/e", env, dir);
    expect(fourth.tls?.ca).toBe(pem2);
    expect(fifth.tls?.ca).toBe(pem2);
    expect(readsForCa()).toBe(2);

    rmSync(caFile);
    const sixth = fetchTransportFromEnv("https://example.com/f", env, dir);
    expect(sixth.tls).toBeUndefined();
  } finally {
    readSpy.mockRestore();
  }
});
