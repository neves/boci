import { expect, test } from "bun:test";
import {
  CUSTOM_HANDLERS,
  EXTENSION_HANDLERS,
  engineSupports,
  isImplemented,
} from "../../src/core/registry.ts";
import { loadIndex, loadService } from "../../src/core/spec.ts";

test("every key in CUSTOM_HANDLERS is a real custom Leaf command in the spec", async () => {
  expect(CUSTOM_HANDLERS.size).toBeGreaterThan(0);
  const index = await loadIndex();

  for (const key of CUSTOM_HANDLERS.keys()) {
    const [service = "", ...rest] = key.split(" ");
    expect(
      index.services[service] ?? index.nonServiceCommands.includes(service),
    ).toBeTruthy();
    const spec = await loadService(service);
    const cmd = spec.commands[rest.join(" ")];
    expect(cmd).toBeDefined();
    expect(cmd?.kind).toBe("custom");
    expect(isImplemented(key, cmd)).toBe(true);
  }
});

test("extension handlers register lazily outside the Leaf command map", async () => {
  expect([...EXTENSION_HANDLERS.keys()]).toEqual(["completion", "update"]);
  expect(CUSTOM_HANDLERS.has("completion")).toBe(false);
  expect(CUSTOM_HANDLERS.has("update")).toBe(false);
  let out = "";
  const handler = EXTENSION_HANDLERS.get("update")!;
  await expect(
    handler(
      {
        argv: ["update", "--help"],
        env: {},
        cwd: process.cwd(),
        out: (t) => {
          out += t;
        },
        err: () => {},
        isTTY: () => false,
        columns: () => undefined,
      },
      ["--help"],
      true,
    ),
  ).rejects.toMatchObject({ code: 0 });
  expect(out).toContain("Usage: oci update [OPTIONS]");
});

test("engine supports generated actions without request bodies", async () => {
  const { commands } = await loadService("data-safe");
  const stop = commands["audit-trail stop"];
  expect(stop?.operation?.http).toBe("POST");
  expect(stop?.operation?.body).toBeUndefined();
  expect(engineSupports(stop!)).toBe(true);
});

test("engine supports generated writes whose body options are all complex", async () => {
  const examples: [string, string][] = [
    ["data-safe", "masking-column patch"],
    ["data-safe", "security-assessment patch-checks"],
    ["db", "console-connection update"],
    ["data-safe", "target-database activate"],
  ];
  for (const [service, key] of examples) {
    const command = (await loadService(service)).commands[key];
    const bodyBindings = (command?.bindings ?? []).filter(
      (binding) => binding.target === "body",
    );
    expect(bodyBindings.length).toBeGreaterThan(0);
    for (const binding of bodyBindings)
      expect(
        command?.params?.find((param) => param.name === binding.param)?.type,
      ).toBe("complex type");
    expect(engineSupports(command!)).toBe(true);
    expect(isImplemented(`${service} ${key}`, command)).toBe(true);
  }
});

test("engine supports generated commands with a direct body parameter", async () => {
  const { commands } = await loadService("data-science");
  const upload = commands["model update-model-custom-metadatum-artifact"];
  expect(upload?.operation?.body).toBe("model_custom_metadatum_artifact");
  expect(engineSupports(upload!)).toBe(true);
});

test("engine supports bodyless actions with an unexposed SDK body argument", async () => {
  const { commands } = await loadService("batch");
  const start = commands["batch-context start"];
  expect(start?.operation?.body).toBeDefined();
  expect(
    start?.params?.some((param) => param.name === start.operation?.body),
  ).toBe(false);
  expect(engineSupports(start!)).toBe(true);
});

test("engine supports Tier A reads, bodyless deletes and writes", async () => {
  const apm = await loadService("apm-traces");
  const span = apm.commands["trace span get"];
  expect(span?.tier).toBe("A");
  expect(engineSupports(span!)).toBe(true);
  expect(isImplemented("apm-traces trace span get", span)).toBe(true);

  const safe = await loadService("data-safe");
  const get = safe.commands["private-endpoint get"];
  const remove = safe.commands["private-endpoint delete"];
  expect(get?.tier).toBe("A");
  expect(remove?.tier).toBe("A");
  expect(isImplemented("data-safe private-endpoint get", get)).toBe(true);
  expect(isImplemented("data-safe private-endpoint delete", remove)).toBe(true);
  expect(
    isImplemented("data-safe private-endpoint delete", {
      ...remove!,
      operation: { ...remove!.operation!, body: "requestBody" },
    }),
  ).toBe(false);
  const update = safe.commands["private-endpoint update"];
  expect(update?.tier).toBe("A");
  expect(update?.operation?.http).toBe("PUT");
  expect(isImplemented("data-safe private-endpoint update", update)).toBe(true);
});

test("every Tier A read and bodyless delete is implemented", async () => {
  const index = await loadIndex();
  const withoutCommands = new Set(index.servicesWithoutCommands);
  const counts = { GET: 0, HEAD: 0, DELETE: 0 };
  for (const service of Object.keys(index.services)) {
    if (withoutCommands.has(service)) continue;
    const { commands } = await loadService(service);
    for (const [name, command] of Object.entries(commands)) {
      if (command.kind !== "custom" || command.tier !== "A") continue;
      const http = command.operation?.http;
      if (http !== "GET" && http !== "HEAD" && http !== "DELETE") continue;
      if (http === "DELETE" && command.operation?.body !== undefined) continue;
      counts[http]++;
      expect(isImplemented(`${service} ${name}`, command)).toBe(true);
    }
  }
  expect(counts.GET).toBeGreaterThan(150);
  expect(counts.HEAD).toBeGreaterThan(0);
  expect(counts.DELETE).toBeGreaterThan(50);
});

test("engine supports compiled Tier C SDK-direct commands", async () => {
  const iam = await loadService("iam");
  const reactivate = iam.commands["tag reactivate"];
  expect(reactivate?.tier).toBe("C");
  expect(reactivate?.program).toBeDefined();
  expect(reactivate?.sdkOperations?.length).toBe(1);
  expect(engineSupports(reactivate!)).toBe(true);
  expect(isImplemented("iam tag reactivate", reactivate)).toBe(true);

  const rover = await loadService("rover");
  const del = rover.commands["node delete"];
  expect(del?.tier).toBe("C");
  expect(engineSupports(del!)).toBe(true);
  expect(isImplemented("rover node delete", del)).toBe(true);

  const compute = await loadService("compute");
  const exp = compute.commands["image export to-object"];
  expect(exp?.tier).toBe("C");
  expect(engineSupports(exp!)).toBe(true);
  expect(isImplemented("compute image export to-object", exp)).toBe(true);
});

test("loading cli and registry does not eagerly load command modules", () => {
  const res = Bun.spawnSync(
    [
      "bun",
      "-e",
      [
        'import { run } from "./src/core/cli.ts";',
        'import "./src/core/registry.ts";',
        'import { Exit } from "./src/lib/io.ts";',
        'const code = await run({ argv: ["--version"], env: {}, cwd: process.cwd(), out: () => {}, err: () => {}, isTTY: () => false });',
        'const loaded = Object.keys(require.cache).filter((k) => k.replaceAll("\\\\", "/").includes("/src/commands/"));',
        "console.log(JSON.stringify({ code, loaded }));",
      ].join("\n"),
    ],
    {
      cwd: `${import.meta.dir}/../..`,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(res.exitCode).toBe(0);
  const parsed = JSON.parse(new TextDecoder().decode(res.stdout)) as {
    code: number;
    loaded: string[];
  };
  expect(parsed.code).toBe(0);
  expect(parsed.loaded).toEqual([]);
});
