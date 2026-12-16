// A case that opts out of Golden comparison (expect.golden === false) must
// still execute at least one meaningful expectation: empty collections and
// vacuous substring/regex checks cannot silently produce a pass. Offline
// and synthetic, plus one audit load of the committed corpus.
import { expect, test } from "bun:test";
import {
  effectiveExpectationCount,
  loadCases,
  parseParityCases,
} from "../harness/cases.ts";
import {
  assertCaseExpectations,
  type ObservedRun,
} from "../harness/expectations.ts";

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

test("golden exception: assertion-free case fails to load naming its ID", () => {
  const message = failure(() =>
    parse([{ ...valid, expect: { golden: false } }]),
  );
  expect(message).toContain(FILE);
  expect(message).toContain("[0]");
  expect(message).toContain("synthetic-case");
  expect(message).toContain("expect.golden");
  expect(message).toContain("at least one effective assertion");
  // The diagnostic explains both repairs.
  expect(message).toContain("exitCode");
  expect(message).toContain('remove "golden": false');
});

test("golden exception: vacuous-only checks and unrelated options fail to load", () => {
  const vacuous: [string, unknown][] = [
    ["golden only", { ...valid, expect: { golden: false } }],
    [
      "empty requestHeaders",
      { ...valid, expect: { golden: false, requestHeaders: {} } },
    ],
    ["empty files", { ...valid, expect: { golden: false, files: {} } }],
    ["empty fileModes", { ...valid, expect: { golden: false, fileModes: {} } }],
    [
      "empty stderrMatches",
      { ...valid, expect: { golden: false, stderrMatches: [] } },
    ],
    [
      "empty regex",
      { ...valid, expect: { golden: false, stderrMatches: [""] } },
    ],
    [
      "empty stdoutContains",
      { ...valid, expect: { golden: false, stdoutContains: "" } },
    ],
    [
      "empty stderrContains",
      { ...valid, expect: { golden: false, stderrContains: "" } },
    ],
    [
      "every vacuous form at once",
      {
        ...valid,
        expect: {
          golden: false,
          stdoutContains: "",
          stderrContains: "",
          stderrMatches: [""],
          requestHeaders: {},
          files: {},
          fileModes: {},
        },
      },
    ],
    // Options the assertion loop never checks cannot stand in for one.
    ["requestOnly", { ...valid, requestOnly: true, expect: { golden: false } }],
    ["httpsProxy", { ...valid, httpsProxy: true, expect: { golden: false } }],
    // Legacy `expected` is retained for hashing but not consumed by the
    // runner, so it is not an effective assertion either.
    [
      "legacy expected",
      { ...valid, expected: { exit: 0 }, expect: { golden: false } },
    ],
  ];
  for (const [label, value] of vacuous) {
    const message = failure(() => parse([value]));
    expect(message, label).toContain("synthetic-case");
    expect(message, label).toContain("at least one effective assertion");
  }
});

test("golden exception: invalid regex is rejected at its field location", () => {
  const message = failure(() =>
    parse([
      {
        ...valid,
        expect: { golden: false, exitCode: 0, stderrMatches: ["ok", "("] },
      },
    ]),
  );
  expect(message).toContain("synthetic-case");
  expect(message).toContain("expect.stderrMatches[1]");
  expect(message).toContain("valid regex");
});

test("golden exception: zero and empty exact forms load as effective", () => {
  const effective: [string, Record<string, unknown>][] = [
    ["exit zero", { exitCode: 0 }],
    ["exact empty stdout", { stdout: "" }],
    ["zero requests", { requests: 0 }],
    ["file absence via null", { files: { "missing.txt": null } }],
    ["exact empty file", { files: { "empty.txt": "" } }],
    ["zero file mode", { fileModes: { "empty.txt": 0 } }],
    ["empty header value", { requestHeaders: { "x-synthetic": "" } }],
    ["stdoutContains", { stdoutContains: "synthetic" }],
    ["stderrContains", { stderrContains: "synthetic" }],
    ["stderrMatches", { stderrMatches: ["^synthetic$"] }],
  ];
  for (const [label, checks] of effective) {
    const [loaded] = parse([
      { ...valid, expect: { golden: false, ...checks } },
    ]);
    expect(loaded?.expect?.golden, label).toBe(false);
    expect(effectiveExpectationCount(loaded!.expect!), label).toBe(1);
  }
});

test("golden exception: zero effective checks load when comparison stays on", () => {
  const cases = [
    valid,
    { ...valid, id: "empty-expect", expect: {} },
    { ...valid, id: "vacuous-expect", expect: { stdoutContains: "" } },
    { ...valid, id: "request-only", requestOnly: true },
  ];
  expect(parse(cases)).toEqual(cases as never);
});

const observed = (overrides: Partial<ObservedRun> = {}): ObservedRun => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  requests: [],
  files: {},
  fileModes: {},
  ...overrides,
});

test("golden exception: each positive form rejects a mismatched observation", () => {
  const forms: [string, Record<string, unknown>, ObservedRun, ObservedRun][] = [
    ["exit zero", { exitCode: 0 }, observed(), observed({ exitCode: 1 })],
    [
      "exact empty stdout",
      { stdout: "" },
      observed(),
      observed({ stdout: "synthetic\n" }),
    ],
    [
      "stdoutContains",
      { stdoutContains: "synthetic" },
      observed({ stdout: "a synthetic result\n" }),
      observed({ stdout: "other\n" }),
    ],
    [
      "stderrContains",
      { stderrContains: "synthetic" },
      observed({ stderr: "synthetic failure\n" }),
      observed({ stderr: "other\n" }),
    ],
    [
      "stderrMatches",
      { stderrMatches: ["^synthetic \\d+$"] },
      observed({ stderr: "synthetic 42" }),
      observed({ stderr: "synthetic many" }),
    ],
    [
      "zero requests",
      { requests: 0 },
      observed(),
      observed({ requests: [{ headers: {} }] }),
    ],
    [
      "requestHeaders entry",
      { requestHeaders: { "x-synthetic": "" } },
      observed({ requests: [{ headers: { "x-synthetic": "" } }] }),
      observed({ requests: [{ headers: { "x-synthetic": "other" } }] }),
    ],
    [
      "file absence via null",
      { files: { "missing.txt": null } },
      observed(),
      observed({ files: { "missing.txt": "present" } }),
    ],
    [
      "exact empty file",
      { files: { "empty.txt": "" } },
      observed({ files: { "empty.txt": "" } }),
      observed({ files: { "empty.txt": "synthetic" } }),
    ],
    [
      "fileModes entry",
      { fileModes: { "out.txt": 0o600 } },
      observed({ fileModes: { "out.txt": 0o600 } }),
      observed({ fileModes: { "out.txt": 0o644 } }),
    ],
  ];
  for (const [label, checks, matching, mismatched] of forms) {
    const [loaded] = parse([
      { ...valid, expect: { golden: false, ...checks } },
    ]);
    // The matching observation passes; the wrong one reaches the assertion
    // and fails, so the form cannot silently produce a pass.
    assertCaseExpectations(loaded!.expect!, matching);
    expect(
      () => assertCaseExpectations(loaded!.expect!, mismatched),
      label,
    ).toThrow();
  }
});

test("golden exception: every committed exception has an effective check", async () => {
  const cases = await loadCases({ generated: true });
  const exceptions = cases.filter((c) => c.expect?.golden === false);
  expect(exceptions.length).toBeGreaterThan(0);
  const assertionFree = exceptions.filter(
    (c) => effectiveExpectationCount(c.expect!) === 0,
  );
  expect(assertionFree.map((c) => c.id)).toEqual([]);
});
