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
};

export type CaseExpectations = {
  /** false: skip signature checks and the golden comparison; only these checks decide the case.
   * For output the golden can't pin (debug logs, timeout tracebacks). */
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

export async function loadCasesWithFiles({ generated = true } = {}): Promise<
  ParityCaseWithFile[]
> {
  const cases: ParityCaseWithFile[] = [];
  for await (const file of new Bun.Glob("**/*.json").scan(CASES_DIR)) {
    if (!generated && isGeneratedCaseFile(file)) continue;
    const loaded = (await Bun.file(
      join(CASES_DIR, file),
    ).json()) as ParityCase[];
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
