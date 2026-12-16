// Parity cases and their goldens (ADR 0004).
//  - test/parity/cases/*.json: arrays of ParityCase, hand-written or generated.
//  - test/parity/golden/<id>.json: the Reference CLI's normalised observation for that case.
import { join } from "node:path";
import { REFERENCE_VERSION } from "../../src/core/version.ts";
import type { NormalizedRun } from "./compare.ts";
import type { Reply } from "./fake-endpoint.ts";
import type { MetadataServiceOptions } from "./fake-metadata.ts";

export const PARITY_DIR = join(import.meta.dir, "..", "parity");
export const CASES_DIR = join(PARITY_DIR, "cases");
export const GOLDEN_DIR = join(PARITY_DIR, "golden");
export const RESULTS_FILE = join(PARITY_DIR, "results.json");

export type ParityCase = {
  /** Unique, filename-safe. */
  id: string;
  /** What the case verifies: a Leaf command path ("os ns get") or an Engine feature ("--version"). */
  key: string;
  argv: string[];
  replies?: Reply | Reply[];
  stdin?: string;
  env?: Record<string, string>;
  config?: string;
  sandbox?: {
    keyLabel?: boolean;
    keyPassphrase?: string;
    keyFormat?: "pkcs8" | "pkcs1";
    files?: Record<string, string>;
    zipFiles?: Record<string, Record<string, string>>;
    fileModes?: Record<string, number>;
    noConfig?: boolean;
    configMode?: number;
    keyMode?: number;
  };
  /** Start a local fake IMDS + X.509 federation server (`{metadata}` and `{federation}`). */
  instanceMetadata?: boolean | MetadataServiceOptions;
  /** Route HTTPS calls through a local CONNECT proxy + TLS fake server serving `replies`. */
  httpsProxy?: boolean;
  /** Compare only exit status and the signed HTTP request captured by the fake endpoint. */
  requestOnly?: boolean;
  /** Extra assertions on boci's run. Excluded from caseHash: adding them never stales a golden. */
  expect?: CaseExpectations;
  /** Legacy assertions in a few hand-written cases. Not consumed by the
   * runner, but retained (and validated) so those cases keep loading and
   * hashing exactly as before. */
  expected?: {
    exit?: number | "exact";
    stdout?: string;
    stderr?: string;
    stderrContains?: string;
  };
};

export type CaseExpectations = {
  /** false: skip signature checks and the golden comparison; only these checks decide the case.
   * For output the golden can't pin (debug logs, timeout tracebacks).
   * Requires at least one effective assertion (see effectiveExpectationCount);
   * the loader rejects an assertion-free exception. */
  golden?: false;
  exitCode?: number;
  /** Exact stdout. */
  stdout?: string;
  stdoutContains?: string;
  stderrContains?: string;
  /** Regex sources, each matched against stderr. */
  stderrMatches?: string[];
  /** Number of requests the fake endpoint captured. */
  requests?: number;
  /** Headers expected on the first captured request. */
  requestHeaders?: Record<string, string>;
  /** Expected contents of files relative to the sandbox HOME, or null for a missing file. */
  files?: Record<string, string | null>;
  /** Expected Unix mode bits (e.g. 0o600 = 384) of files relative to the sandbox HOME. */
  fileModes?: Record<string, number>;
};

export type Golden = {
  /** Hash of the case definition; a mismatch means the golden is stale. */
  caseHash: string;
  referenceVersion: string;
  observed: NormalizedRun;
};

/**
 * How many of these expectations can actually fail, mirroring the assertion
 * loop in expectations.ts (which the runner executes before the
 * golden === false early return). Defined exitCode/requests and exact
 * stdout count even for zero or an empty string; checked maps need entries
 * (a null file content asserts absence) and substring/regex checks need a
 * non-empty operand, so empty collections and "" operands count for
 * nothing. A golden exception with a count of zero would pass vacuously.
 */
export function effectiveExpectationCount(expect: CaseExpectations): number {
  let count = 0;
  if (expect.exitCode !== undefined) count++;
  if (expect.stdout !== undefined) count++;
  if (expect.stdoutContains) count++;
  if (expect.stderrContains) count++;
  count += (expect.stderrMatches ?? []).filter((re) => re !== "").length;
  if (expect.requests !== undefined) count++;
  count += Object.keys(expect.requestHeaders ?? {}).length;
  count += Object.keys(expect.files ?? {}).length;
  count += Object.keys(expect.fileModes ?? {}).length;
  return count;
}

export function caseHash(c: ParityCase): string {
  const { id: _id, key: _key, expect: _expect, ...inputs } = c;
  return Bun.hash(JSON.stringify(inputs)).toString(16);
}

/** Case files written by scripts/generate-*-cases.ts; their case ids share the prefix. */
export const isGeneratedCaseFile = (file: string) =>
  file.startsWith("generated-");

/** Generated cases run only when this is set (`bun run verify` sets it). */
export const includeGeneratedCases = () => Bun.env.BOCI_PARITY_ALL === "1";

export type ParityCaseWithFile = {
  file: string;
  case: ParityCase;
};

// Structural validation of case JSON at load time: parsed JSON is unknown
// until it matches ParityCase, so a malformed case fails here with its
// file, index/ID and field path instead of confusing selection or a CLI
// run downstream. Closed schemas reject unknown (e.g. misspelled) fields;
// reply bodies and dynamic map keys stay arbitrary. Diagnostics name the
// expected and actual types only, never the payload.
type CaseContext = { file: string; index: number; id?: string };

const describe = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

function invalid(
  ctx: CaseContext,
  path: string,
  expected: string,
  value: unknown,
): never {
  const where = `${ctx.file}[${ctx.index}]${ctx.id ? ` (${ctx.id})` : ""}`;
  throw new Error(
    `invalid parity case in ${where}: ${path}: expected ${expected}, got ${describe(value)}`,
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function record(
  ctx: CaseContext,
  path: string,
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  if (!isRecord(value)) invalid(ctx, path, "an object", value);
  for (const field of Object.keys(value)) {
    if (!fields.includes(field))
      invalid(
        ctx,
        path ? `${path}.${field}` : field,
        `a known field (${fields.join(", ")})`,
        "unknown field",
      );
  }
  return value;
}

function stringField(
  ctx: CaseContext,
  path: string,
  value: unknown,
  required = false,
): void {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || (required && value === ""))
    invalid(ctx, path, required ? "a non-empty string" : "a string", value);
}

function booleanField(ctx: CaseContext, path: string, value: unknown): void {
  if (value !== undefined && typeof value !== "boolean")
    invalid(ctx, path, "a boolean", value);
}

function numberField(
  ctx: CaseContext,
  path: string,
  value: unknown,
  expected: string,
  ok: (n: number) => boolean,
): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !ok(value))
    invalid(ctx, path, expected, value);
}

const nonNegativeInt = (n: number) => Number.isInteger(n) && n >= 0;
const fileMode = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0o7777;

function stringMap(
  ctx: CaseContext,
  path: string,
  value: unknown,
  nullable = false,
): void {
  if (value === undefined) return;
  if (!isRecord(value)) invalid(ctx, path, "an object", value);
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string" && !(nullable && entry === null))
      invalid(
        ctx,
        `${path}.${key}`,
        nullable ? "a string or null" : "a string",
        entry,
      );
  }
}

function modeMap(ctx: CaseContext, path: string, value: unknown): void {
  if (value === undefined) return;
  if (!isRecord(value)) invalid(ctx, path, "an object", value);
  for (const [key, entry] of Object.entries(value))
    numberField(
      ctx,
      `${path}.${key}`,
      entry,
      "a file mode (0..0o7777)",
      fileMode,
    );
}

function validateReply(ctx: CaseContext, path: string, value: unknown): void {
  const reply = record(ctx, path, value, [
    "status",
    "delayMs",
    "headers",
    "body",
  ]);
  numberField(
    ctx,
    `${path}.status`,
    reply.status,
    "an HTTP status (200..599)",
    (n) => Number.isInteger(n) && n >= 200 && n <= 599,
  );
  numberField(
    ctx,
    `${path}.delayMs`,
    reply.delayMs,
    "a non-negative number",
    (n) => Number.isFinite(n) && n >= 0,
  );
  stringMap(ctx, `${path}.headers`, reply.headers);
  // body is an arbitrary payload: any JSON value, sent verbatim or encoded.
}

function validateCase(file: string, index: number, value: unknown): ParityCase {
  const ctx: CaseContext = { file, index };
  if (!isRecord(value)) invalid(ctx, "case", "an object", value);
  if (typeof value.id === "string" && value.id !== "") ctx.id = value.id;
  const c = record(ctx, "", value, [
    "id",
    "key",
    "argv",
    "replies",
    "stdin",
    "env",
    "config",
    "sandbox",
    "instanceMetadata",
    "httpsProxy",
    "requestOnly",
    "expect",
    "expected",
  ]);
  stringField(ctx, "id", c.id, true);
  stringField(ctx, "key", c.key, true);
  if (!Array.isArray(c.argv))
    invalid(ctx, "argv", "an array of strings", c.argv);
  c.argv.forEach((arg, i) => stringField(ctx, `argv[${i}]`, arg, false));
  // argv entries may be empty strings; only their type is structural.
  if (c.replies !== undefined) {
    if (Array.isArray(c.replies))
      c.replies.forEach((reply, i) =>
        validateReply(ctx, `replies[${i}]`, reply),
      );
    else validateReply(ctx, "replies", c.replies);
  }
  stringField(ctx, "stdin", c.stdin);
  stringMap(ctx, "env", c.env);
  stringField(ctx, "config", c.config);
  if (c.sandbox !== undefined) {
    const sandbox = record(ctx, "sandbox", c.sandbox, [
      "keyLabel",
      "keyPassphrase",
      "keyFormat",
      "files",
      "zipFiles",
      "fileModes",
      "noConfig",
      "configMode",
      "keyMode",
    ]);
    booleanField(ctx, "sandbox.keyLabel", sandbox.keyLabel);
    stringField(ctx, "sandbox.keyPassphrase", sandbox.keyPassphrase);
    if (
      sandbox.keyFormat !== undefined &&
      sandbox.keyFormat !== "pkcs8" &&
      sandbox.keyFormat !== "pkcs1"
    )
      invalid(
        ctx,
        "sandbox.keyFormat",
        '"pkcs8" or "pkcs1"',
        sandbox.keyFormat,
      );
    stringMap(ctx, "sandbox.files", sandbox.files);
    if (sandbox.zipFiles !== undefined) {
      if (!isRecord(sandbox.zipFiles))
        invalid(ctx, "sandbox.zipFiles", "an object", sandbox.zipFiles);
      for (const [key, entry] of Object.entries(sandbox.zipFiles)) {
        if (!isRecord(entry))
          invalid(ctx, `sandbox.zipFiles.${key}`, "an object", entry);
        stringMap(ctx, `sandbox.zipFiles.${key}`, entry);
      }
    }
    modeMap(ctx, "sandbox.fileModes", sandbox.fileModes);
    booleanField(ctx, "sandbox.noConfig", sandbox.noConfig);
    numberField(
      ctx,
      "sandbox.configMode",
      sandbox.configMode,
      "a file mode (0..0o7777)",
      fileMode,
    );
    numberField(
      ctx,
      "sandbox.keyMode",
      sandbox.keyMode,
      "a file mode (0..0o7777)",
      fileMode,
    );
  }
  if (
    c.instanceMetadata !== undefined &&
    typeof c.instanceMetadata !== "boolean"
  ) {
    const metadata = record(ctx, "instanceMetadata", c.instanceMetadata, [
      "region",
      "token",
    ]);
    stringField(ctx, "instanceMetadata.region", metadata.region);
    stringField(ctx, "instanceMetadata.token", metadata.token);
  }
  booleanField(ctx, "httpsProxy", c.httpsProxy);
  booleanField(ctx, "requestOnly", c.requestOnly);
  if (c.expect !== undefined) {
    const expect = record(ctx, "expect", c.expect, [
      "golden",
      "exitCode",
      "stdout",
      "stdoutContains",
      "stderrContains",
      "stderrMatches",
      "requests",
      "requestHeaders",
      "files",
      "fileModes",
    ]);
    if (expect.golden !== undefined && expect.golden !== false)
      invalid(ctx, "expect.golden", "false", expect.golden);
    numberField(
      ctx,
      "expect.exitCode",
      expect.exitCode,
      "a non-negative integer",
      nonNegativeInt,
    );
    stringField(ctx, "expect.stdout", expect.stdout);
    stringField(ctx, "expect.stdoutContains", expect.stdoutContains);
    stringField(ctx, "expect.stderrContains", expect.stderrContains);
    if (expect.stderrMatches !== undefined) {
      if (!Array.isArray(expect.stderrMatches))
        invalid(
          ctx,
          "expect.stderrMatches",
          "an array of strings",
          expect.stderrMatches,
        );
      expect.stderrMatches.forEach((pattern, i) => {
        if (typeof pattern !== "string")
          invalid(ctx, `expect.stderrMatches[${i}]`, "a string", pattern);
        try {
          new RegExp(pattern as string);
        } catch {
          invalid(
            ctx,
            `expect.stderrMatches[${i}]`,
            "a valid regex source",
            pattern,
          );
        }
      });
    }
    numberField(
      ctx,
      "expect.requests",
      expect.requests,
      "a non-negative integer",
      nonNegativeInt,
    );
    stringMap(ctx, "expect.requestHeaders", expect.requestHeaders);
    stringMap(ctx, "expect.files", expect.files, true);
    modeMap(ctx, "expect.fileModes", expect.fileModes);
    // Opting out of Golden comparison leaves only these checks to decide
    // the case, so at least one must be able to fail. Unrelated options
    // (requestOnly, legacy `expected`, …) never reach the assertion loop
    // and cannot stand in for one.
    if (
      expect.golden === false &&
      effectiveExpectationCount(expect as CaseExpectations) === 0
    ) {
      const vacuous: string[] = [];
      if (expect.stdoutContains === "")
        vacuous.push("expect.stdoutContains (empty string)");
      if (expect.stderrContains === "")
        vacuous.push("expect.stderrContains (empty string)");
      if (Array.isArray(expect.stderrMatches))
        vacuous.push(
          expect.stderrMatches.length === 0
            ? "expect.stderrMatches (empty array)"
            : "expect.stderrMatches (only empty patterns)",
        );
      for (const field of ["requestHeaders", "files", "fileModes"] as const)
        if (isRecord(expect[field]) && Object.keys(expect[field]).length === 0)
          vacuous.push(`expect.${field} (empty object)`);
      const where = `${ctx.file}[${ctx.index}]${ctx.id ? ` (${ctx.id})` : ""}`;
      throw new Error(
        `invalid parity case in ${where}: expect.golden: golden comparison is disabled but the case has no effective assertion` +
          (vacuous.length
            ? ` (only vacuous checks: ${vacuous.join(", ")})`
            : "") +
          `; add at least one effective assertion (exitCode, stdout, a non-empty stdoutContains/stderrContains/stderrMatches entry, requests, or an entry in requestHeaders/files/fileModes) or remove "golden": false to restore Golden comparison`,
      );
    }
  }
  if (c.expected !== undefined) {
    const expected = record(ctx, "expected", c.expected, [
      "exit",
      "stdout",
      "stderr",
      "stderrContains",
    ]);
    if (
      expected.exit !== undefined &&
      expected.exit !== "exact" &&
      !(typeof expected.exit === "number" && nonNegativeInt(expected.exit))
    )
      invalid(
        ctx,
        "expected.exit",
        'a non-negative integer or "exact"',
        expected.exit,
      );
    stringField(ctx, "expected.stdout", expected.stdout);
    stringField(ctx, "expected.stderr", expected.stderr);
    stringField(ctx, "expected.stderrContains", expected.stderrContains);
  }
  return c as ParityCase;
}

/** Parse and structurally validate one Parity case file's JSON text. */
export function parseParityCases(file: string, text: string): ParityCase[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(
      `invalid parity case JSON in ${file}: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    );
  }
  if (!Array.isArray(parsed))
    throw new Error(
      `invalid parity case in ${file}: expected an array of cases, got ${describe(parsed)}`,
    );
  return parsed.map((value, index) => validateCase(file, index, value));
}

export async function loadCasesWithFiles({
  generated = true,
  casesDir = CASES_DIR,
}: { generated?: boolean; casesDir?: string } = {}): Promise<
  ParityCaseWithFile[]
> {
  const cases: ParityCaseWithFile[] = [];
  for await (const file of new Bun.Glob("**/*.json").scan(casesDir)) {
    if (!generated && isGeneratedCaseFile(file)) continue;
    const loaded = parseParityCases(
      file,
      await Bun.file(join(casesDir, file)).text(),
    );
    for (const c of loaded) {
      cases.push({ file, case: c });
    }
  }
  const seen = new Set<string>();
  for (const { case: c } of cases) {
    if (seen.has(c.id)) throw new Error(`duplicate parity case id: ${c.id}`);
    if (!/^[\w.-]+$/.test(c.id))
      throw new Error(`parity case id not filename-safe: ${c.id}`);
    seen.add(c.id);
  }
  return cases.sort((a, b) => a.case.id.localeCompare(b.case.id));
}

export async function loadCases({ generated = true } = {}): Promise<
  ParityCase[]
> {
  return (await loadCasesWithFiles({ generated })).map((entry) => entry.case);
}

export const goldenPath = (id: string) => join(GOLDEN_DIR, `${id}.json`);

export async function loadGolden(c: ParityCase): Promise<Golden | undefined> {
  const file = Bun.file(goldenPath(c.id));
  return (await file.exists()) ? ((await file.json()) as Golden) : undefined;
}

// loadGolden stays raw so the generator (scripts/golden.ts) can read and
// repair missing, stale or outdated Goldens; Parity gates on validateGolden
// instead. Historical Recordings never pass through here and keep the
// Reference CLI version they were recorded with.
const observedVersion = (version: unknown): string =>
  version === undefined
    ? "<missing>"
    : version === ""
      ? "<empty>"
      : typeof version === "string"
        ? version
        : (JSON.stringify(version) ?? String(version));

/** The Golden Parity may run against: present, recorded by the current
 * Reference CLI version, and hashed from the current case definition. */
export function validateGolden(
  c: ParityCase,
  golden: Golden | undefined,
): Golden {
  if (!golden)
    throw new Error(
      `missing golden for ${c.id}: run \`bun run golden --filter ${c.id}\``,
    );
  if (golden.referenceVersion !== REFERENCE_VERSION)
    throw new Error(
      `golden reference version mismatch for ${c.id}: expected ${REFERENCE_VERSION}, observed ${observedVersion(golden.referenceVersion)}: run \`bun run golden --filter ${c.id}\``,
    );
  if (golden.caseHash !== caseHash(c))
    throw new Error(
      `stale golden for ${c.id}: run \`bun run golden --filter ${c.id}\``,
    );
  return golden;
}

/** Validate the Golden before launching boci, so no case shape (requestOnly,
 * expect.golden === false, …) reaches execution or an early return on a
 * missing or wrong-version Golden. */
export async function launchWithValidGolden<T>(
  c: ParityCase,
  golden: Golden | undefined,
  launch: (golden: Golden) => Promise<T> | T,
): Promise<{ golden: Golden; result: T }> {
  const valid = validateGolden(c, golden);
  return { golden: valid, result: await launch(valid) };
}

// The reference and boci both bind the fixed browser callback port.
let browserCallbackDone = Promise.resolve();
export async function withBrowserCallbackPort<T>(
  c: ParityCase,
  run: () => Promise<T>,
): Promise<T> {
  if (c.key !== "setup bootstrap") return run();
  const previous = browserCallbackDone;
  const { promise, resolve } = Promise.withResolvers<void>();
  browserCallbackDone = promise;
  await previous;
  try {
    return await run();
  } finally {
    resolve();
  }
}
