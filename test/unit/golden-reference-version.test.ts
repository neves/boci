// Parity must reject a Golden recorded by a different Reference CLI version
// before boci launches — including request-only cases and cases whose custom
// assertions disable the golden comparison (expect.golden === false), whose
// early return used to skip any version check. Offline and synthetic: the
// launcher is a spy, and the committed-artifact sweep only reads files.
import { expect, test } from "bun:test";
import { REFERENCE_VERSION } from "../../src/core/version.ts";
import {
  caseHash,
  type Golden,
  launchWithValidGolden,
  loadCases,
  loadGolden,
  type ParityCase,
  validateGolden,
} from "../harness/cases.ts";

const baseCase: ParityCase = {
  id: "synthetic-golden-version",
  key: "os ns get",
  argv: ["os", "ns", "get"],
};

const caseShapes: [string, ParityCase][] = [
  ["plain", baseCase],
  ["requestOnly", { ...baseCase, requestOnly: true }],
  ["golden disabled", { ...baseCase, expect: { golden: false } }],
];

function goldenFor(c: ParityCase, referenceVersion: unknown): Golden {
  return {
    caseHash: caseHash(c),
    referenceVersion: referenceVersion as string,
    observed: { stdout: "", stderr: "", exitCode: 0, requests: [] },
  };
}

/** A version one minor below/above the reference, whatever it currently is. */
function shiftedVersion(delta: number): string {
  const [major, minor, patch] = REFERENCE_VERSION.split(".").map(Number);
  return `${major}.${(minor ?? 0) + delta}.${patch}`;
}

async function failureMessage(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("expected the golden gate to reject, but it launched");
}

test("golden reference version: exact match reaches the launcher", async () => {
  for (const [, c] of caseShapes) {
    let launches = 0;
    const { golden, result } = await launchWithValidGolden(
      c,
      goldenFor(c, REFERENCE_VERSION),
      async (g) => {
        launches++;
        expect(g.referenceVersion).toBe(REFERENCE_VERSION);
        return "ran";
      },
    );
    expect(launches).toBe(1);
    expect(result).toBe("ran");
    expect(golden.caseHash).toBe(caseHash(c));
  }
});

test("golden reference version: missing, malformed, older and newer versions never launch", async () => {
  const badVersions: [string, unknown, string][] = [
    ["missing", undefined, "<missing>"],
    ["malformed number", 398, "398"],
    ["malformed null", null, "null"],
    ["malformed empty", "", "<empty>"],
    ["older", shiftedVersion(-1), shiftedVersion(-1)],
    ["newer", shiftedVersion(1), shiftedVersion(1)],
  ];
  for (const [shape, c] of caseShapes) {
    for (const [label, version, observed] of badVersions) {
      let launches = 0;
      const message = await failureMessage(
        launchWithValidGolden(c, goldenFor(c, version), async () => {
          launches++;
          return "ran";
        }),
      );
      expect(launches, `${shape} / ${label}`).toBe(0);
      expect(message).toContain(c.id);
      expect(message).toContain(REFERENCE_VERSION);
      expect(message).toContain(observed);
      expect(message).toContain(`bun run golden --filter ${c.id}`);
    }
  }
});

test("golden reference version: missing golden and stale hash keep their diagnostics", async () => {
  let launches = 0;
  const launch = async () => {
    launches++;
    return "ran";
  };
  const missing = await failureMessage(
    launchWithValidGolden(baseCase, undefined, launch),
  );
  expect(missing).toContain("missing golden");
  expect(missing).toContain(baseCase.id);
  expect(missing).toContain(`bun run golden --filter ${baseCase.id}`);

  const staleGolden = {
    ...goldenFor(baseCase, REFERENCE_VERSION),
    caseHash: "stale-hash",
  };
  const stale = await failureMessage(
    launchWithValidGolden(baseCase, staleGolden, launch),
  );
  expect(stale).toContain("stale golden");
  expect(stale).toContain(baseCase.id);
  expect(stale).toContain(`bun run golden --filter ${baseCase.id}`);
  expect(launches).toBe(0);
});

test("golden reference version: every committed golden passes, generated cases included", async () => {
  const cases = await loadCases({ generated: true });
  const handWritten = await loadCases({ generated: false });
  expect(cases.length).toBeGreaterThan(handWritten.length);
  let inspected = 0;
  for (let i = 0; i < cases.length; i += 256) {
    const batch = cases.slice(i, i + 256);
    const goldens = await Promise.all(batch.map((c) => loadGolden(c)));
    goldens.forEach((golden, j) => {
      validateGolden(batch[j]!, golden);
      inspected++;
    });
  }
  expect(inspected).toBe(cases.length);
});
