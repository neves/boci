// Parity case JSON is validated at load time: a malformed case must fail
// with its file, index/ID and field path before selection or execution can
// trip over it downstream. Offline and synthetic, plus one audit load of
// the committed corpus (hand-written and generated).
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadCases,
  loadCasesWithFiles,
  parseParityCases,
} from "../harness/cases.ts";

const FILE = "synthetic.json";
const parse = (value: unknown) => parseParityCases(FILE, JSON.stringify(value));
const valid = { id: "synthetic-case", key: "os ns get", argv: ["os"] };

function failure(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected parity case validation to reject, but it loaded");
}

test("parity case schema: representative valid variants load unchanged", () => {
  const cases = [
    valid,
    { id: "empty-argv", key: "--version", argv: [] },
    {
      id: "full",
      key: "os ns get",
      argv: ["os", "ns", "get", ""],
      replies: [
        {
          status: 200,
          delayMs: 0,
          headers: { "x-synthetic": "" },
          body: { nested: [1, null, true, { deep: "payload" }] },
        },
        { body: "verbatim" },
        { body: null },
        {},
      ],
      stdin: "",
      env: { SYNTHETIC: "", "dynamic-key ✓": "value" },
      config: "",
      sandbox: {
        keyLabel: false,
        keyPassphrase: "",
        keyFormat: "pkcs1",
        files: { "empty.txt": "" },
        zipFiles: { "a.zip": { "inner.txt": "" } },
        fileModes: { "empty.txt": 0 },
        noConfig: false,
        configMode: 0o644,
        keyMode: 0o600,
      },
      instanceMetadata: { region: "phx", token: "synthetic" },
      httpsProxy: false,
      requestOnly: false,
      expect: {
        golden: false,
        exitCode: 0,
        stdout: "",
        stdoutContains: "",
        stderrContains: "",
        stderrMatches: ["^synthetic$"],
        requests: 0,
        requestHeaders: { "x-synthetic": "" },
        files: { "out.txt": "", "missing.txt": null },
        fileModes: { "out.txt": 0 },
      },
      expected: { exit: "exact", stdout: "exact", stderr: "exact" },
    },
    { ...valid, id: "single-reply", replies: { status: 504, body: [1] } },
    { ...valid, id: "no-replies", replies: [] },
    { ...valid, id: "metadata-bool", instanceMetadata: true },
    {
      ...valid,
      id: "legacy-expected",
      expected: { exit: 1, stderrContains: "x" },
    },
  ];
  expect(parse(cases)).toEqual(cases as never);
});

test("parity case schema: argv with a non-string fails at its field path", () => {
  const message = failure(() => parse([{ ...valid, argv: ["os", 42] }]));
  expect(message).toContain(FILE);
  expect(message).toContain("[0]");
  expect(message).toContain("synthetic-case");
  expect(message).toContain("argv[1]");
});

test("parity case schema: malformed shapes fail with file, index and field", () => {
  const bad: [string, unknown, string][] = [
    ["top-level object", valid, "array"],
    ["top-level null", null, "array"],
    ["top-level string", "case", "array"],
    ["null case", [null], "[0]"],
    ["array case", [[]], "[0]"],
    ["string case", ["case"], "[0]"],
    ["missing id", [{ key: "k", argv: [] }], "id"],
    ["numeric id", [{ ...valid, id: 7 }], "id"],
    ["empty id", [{ ...valid, id: "" }], "id"],
    ["missing key", [{ id: "x", argv: [] }], "key"],
    ["empty key", [{ ...valid, key: "" }], "key"],
    ["missing argv", [{ id: "x", key: "k" }], "argv"],
    ["argv string", [{ ...valid, argv: "os" }], "argv"],
    ["argv null entry", [{ ...valid, argv: [null] }], "argv[0]"],
    ["misspelled field", [{ ...valid, argvs: [] }], "argvs"],
    ["unknown field", [{ ...valid, reply: {} }], "reply"],
    ["stdin number", [{ ...valid, stdin: 1 }], "stdin"],
    ["env array", [{ ...valid, env: [] }], "env"],
    ["env null", [{ ...valid, env: null }], "env"],
    ["env numeric value", [{ ...valid, env: { A: 1 } }], "env.A"],
    ["config boolean", [{ ...valid, config: true }], "config"],
    ["httpsProxy string", [{ ...valid, httpsProxy: "yes" }], "httpsProxy"],
    ["requestOnly number", [{ ...valid, requestOnly: 1 }], "requestOnly"],
    ["replies string", [{ ...valid, replies: "ok" }], "replies"],
    ["reply null", [{ ...valid, replies: [null] }], "replies[0]"],
    ["reply array", [{ ...valid, replies: [[]] }], "replies[0]"],
    [
      "reply misspelled",
      [{ ...valid, replies: { statsu: 200 } }],
      "replies.statsu",
    ],
    [
      "status string",
      [{ ...valid, replies: [{ status: "200" }] }],
      "replies[0].status",
    ],
    [
      "status too low",
      [{ ...valid, replies: { status: 99 } }],
      "replies.status",
    ],
    [
      "status too high",
      [{ ...valid, replies: { status: 600 } }],
      "replies.status",
    ],
    [
      "status fractional",
      [{ ...valid, replies: { status: 200.5 } }],
      "replies.status",
    ],
    [
      "delayMs negative",
      [{ ...valid, replies: { delayMs: -1 } }],
      "replies.delayMs",
    ],
    [
      "delayMs string",
      [{ ...valid, replies: { delayMs: "1" } }],
      "replies.delayMs",
    ],
    [
      "headers array",
      [{ ...valid, replies: { headers: [] } }],
      "replies.headers",
    ],
    [
      "header numeric",
      [{ ...valid, replies: { headers: { a: 1 } } }],
      "replies.headers.a",
    ],
    ["sandbox array", [{ ...valid, sandbox: [] }], "sandbox"],
    [
      "sandbox unknown",
      [{ ...valid, sandbox: { keylabel: true } }],
      "sandbox.keylabel",
    ],
    [
      "keyLabel string",
      [{ ...valid, sandbox: { keyLabel: "true" } }],
      "sandbox.keyLabel",
    ],
    [
      "keyFormat unknown",
      [{ ...valid, sandbox: { keyFormat: "pem" } }],
      "sandbox.keyFormat",
    ],
    [
      "keyPassphrase number",
      [{ ...valid, sandbox: { keyPassphrase: 1 } }],
      "sandbox.keyPassphrase",
    ],
    [
      "files numeric",
      [{ ...valid, sandbox: { files: { a: 1 } } }],
      "sandbox.files.a",
    ],
    [
      "zipFiles string",
      [{ ...valid, sandbox: { zipFiles: { a: "x" } } }],
      "sandbox.zipFiles.a",
    ],
    [
      "zipFiles inner numeric",
      [{ ...valid, sandbox: { zipFiles: { a: { b: 1 } } } }],
      "sandbox.zipFiles.a.b",
    ],
    [
      "fileModes string",
      [{ ...valid, sandbox: { fileModes: { a: "384" } } }],
      "sandbox.fileModes.a",
    ],
    [
      "fileModes negative",
      [{ ...valid, sandbox: { fileModes: { a: -1 } } }],
      "sandbox.fileModes.a",
    ],
    [
      "fileModes too large",
      [{ ...valid, sandbox: { fileModes: { a: 0o10000 } } }],
      "sandbox.fileModes.a",
    ],
    [
      "fileModes fractional",
      [{ ...valid, sandbox: { fileModes: { a: 1.5 } } }],
      "sandbox.fileModes.a",
    ],
    [
      "noConfig number",
      [{ ...valid, sandbox: { noConfig: 0 } }],
      "sandbox.noConfig",
    ],
    [
      "configMode string",
      [{ ...valid, sandbox: { configMode: "420" } }],
      "sandbox.configMode",
    ],
    [
      "keyMode negative",
      [{ ...valid, sandbox: { keyMode: -1 } }],
      "sandbox.keyMode",
    ],
    [
      "metadata string",
      [{ ...valid, instanceMetadata: "yes" }],
      "instanceMetadata",
    ],
    [
      "metadata null",
      [{ ...valid, instanceMetadata: null }],
      "instanceMetadata",
    ],
    [
      "metadata region number",
      [{ ...valid, instanceMetadata: { region: 1 } }],
      "instanceMetadata.region",
    ],
    [
      "metadata token number",
      [{ ...valid, instanceMetadata: { token: 1 } }],
      "instanceMetadata.token",
    ],
    [
      "metadata unknown",
      [{ ...valid, instanceMetadata: { regions: "phx" } }],
      "instanceMetadata.regions",
    ],
    ["expect array", [{ ...valid, expect: [] }], "expect"],
    [
      "expect unknown",
      [{ ...valid, expect: { exitcode: 0 } }],
      "expect.exitcode",
    ],
    ["golden true", [{ ...valid, expect: { golden: true } }], "expect.golden"],
    [
      "golden string",
      [{ ...valid, expect: { golden: "false" } }],
      "expect.golden",
    ],
    [
      "exitCode negative",
      [{ ...valid, expect: { exitCode: -1 } }],
      "expect.exitCode",
    ],
    [
      "exitCode fractional",
      [{ ...valid, expect: { exitCode: 1.5 } }],
      "expect.exitCode",
    ],
    [
      "requests negative",
      [{ ...valid, expect: { requests: -1 } }],
      "expect.requests",
    ],
    ["stdout number", [{ ...valid, expect: { stdout: 1 } }], "expect.stdout"],
    [
      "stderrMatches string",
      [{ ...valid, expect: { stderrMatches: "x" } }],
      "expect.stderrMatches",
    ],
    [
      "stderrMatches numeric",
      [{ ...valid, expect: { stderrMatches: [1] } }],
      "expect.stderrMatches[0]",
    ],
    [
      "stderrMatches bad regex",
      [{ ...valid, expect: { stderrMatches: ["("] } }],
      "expect.stderrMatches[0]",
    ],
    [
      "requestHeaders numeric",
      [{ ...valid, expect: { requestHeaders: { a: 1 } } }],
      "expect.requestHeaders.a",
    ],
    [
      "expect files numeric",
      [{ ...valid, expect: { files: { a: 1 } } }],
      "expect.files.a",
    ],
    [
      "expect files boolean",
      [{ ...valid, expect: { files: { a: true } } }],
      "expect.files.a",
    ],
    [
      "expect fileModes bad",
      [{ ...valid, expect: { fileModes: { a: -1 } } }],
      "expect.fileModes.a",
    ],
    [
      "expected unknown",
      [{ ...valid, expected: { exits: 1 } }],
      "expected.exits",
    ],
    [
      "expected exit boolean",
      [{ ...valid, expected: { exit: true } }],
      "expected.exit",
    ],
    [
      "expected exit negative",
      [{ ...valid, expected: { exit: -1 } }],
      "expected.exit",
    ],
    [
      "expected stdout number",
      [{ ...valid, expected: { stdout: 1 } }],
      "expected.stdout",
    ],
  ];
  for (const [label, value, field] of bad) {
    const message = failure(() => parse(value));
    expect(message, label).toContain(FILE);
    expect(message, label).toContain(field);
    if (Array.isArray(value)) expect(message, label).toContain("[0]");
  }
  // A later bad case reports its own index and valid ID.
  const message = failure(() =>
    parse([valid, { ...valid, id: "second-case", argv: [false] }]),
  );
  expect(message).toContain("[1]");
  expect(message).toContain("second-case");
  expect(message).toContain("argv[0]");
});

test("parity case schema: syntax errors name the source file", () => {
  const message = failure(() => parseParityCases(FILE, "[{"));
  expect(message).toContain(FILE);
  expect(message.toLowerCase()).toContain("json");
});

test("parity case schema: loader keeps duplicate, filename, generated and sort behavior", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-parity-cases-"));
  try {
    await Bun.write(
      join(dir, "hand.json"),
      JSON.stringify([
        { ...valid, id: "zeta" },
        { ...valid, id: "alpha" },
      ]),
    );
    await Bun.write(
      join(dir, "generated-synthetic.json"),
      JSON.stringify([{ ...valid, id: "generated-one" }]),
    );
    const handWritten = await loadCasesWithFiles({
      generated: false,
      casesDir: dir,
    });
    expect(handWritten.map((e) => e.case.id)).toEqual(["alpha", "zeta"]);
    const all = await loadCasesWithFiles({ generated: true, casesDir: dir });
    expect(all.map((e) => e.case.id)).toEqual([
      "alpha",
      "generated-one",
      "zeta",
    ]);

    await Bun.write(
      join(dir, "dupe.json"),
      JSON.stringify([{ ...valid, id: "alpha" }]),
    );
    await expect(
      loadCasesWithFiles({ generated: false, casesDir: dir }),
    ).rejects.toThrow("duplicate parity case id: alpha");
    await rm(join(dir, "dupe.json"));

    await Bun.write(
      join(dir, "unsafe.json"),
      JSON.stringify([{ ...valid, id: "../escape" }]),
    );
    await expect(
      loadCasesWithFiles({ generated: false, casesDir: dir }),
    ).rejects.toThrow("not filename-safe");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parity case schema: committed corpus loads sorted, generated only on request", async () => {
  const handWritten = await loadCases({ generated: false });
  const all = await loadCases({ generated: true });
  expect(all.length).toBeGreaterThan(handWritten.length);
  for (const cases of [handWritten, all]) {
    const ids = cases.map((c) => c.id);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    expect(new Set(ids).size).toBe(ids.length);
  }
  const allIds = new Set(all.map((c) => c.id));
  for (const c of handWritten) expect(allIds.has(c.id)).toBe(true);
});
