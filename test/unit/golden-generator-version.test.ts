// Golden generation must stop before selecting, launching or writing anything
// when the installed Reference CLI cannot prove it is the pinned version —
// --force included. Offline and synthetic: the version probe is injected (or a
// stub executable), case execution is a stub observation, and every write
// lands in an isolated temporary destination.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GoldenVersionError,
  type GoldenVersionErrorKind,
  type GoldenGeneratorDeps,
  type VersionProbe,
  generateGoldens,
  probeReferenceVersion,
} from "../../scripts/golden-lib.ts";
import { REFERENCE_VERSION } from "../../src/core/version.ts";
import { caseHash, type Golden, type ParityCase } from "../harness/cases.ts";

const INSTALL = `uv tool install --python 3.12 oci-cli==${REFERENCE_VERSION}`;

const caseA: ParityCase = {
  id: "synthetic-alpha",
  key: "os ns get",
  argv: ["os", "ns", "get"],
};
const caseB: ParityCase = {
  id: "synthetic-beta",
  key: "os ns get",
  argv: ["os", "ns", "get"],
};
const caseC: ParityCase = {
  id: "synthetic-gamma",
  key: "compute instance list",
  argv: ["compute", "instance", "list"],
};
const ALL = [caseA, caseB, caseC];

/** A version one minor below the reference, whatever it currently is. */
function olderVersion(): string {
  const [major, minor, patch] = REFERENCE_VERSION.split(".").map(Number);
  return `${major}.${(minor ?? 0) - 1}.${patch}`;
}

function goldenFor(c: ParityCase, referenceVersion: string): Golden {
  return {
    caseHash: caseHash(c),
    referenceVersion,
    observed: { stdout: "seeded\n", stderr: "", exitCode: 0, requests: [] },
  };
}

type Spies = {
  probe: number;
  loadCases: number;
  loadGolden: number;
  startWorker: number;
  runCase: string[];
  writeGolden: string[];
  format: number;
  log: string[];
};

function freshSpies(): Spies {
  return {
    probe: 0,
    loadCases: 0,
    loadGolden: 0,
    startWorker: 0,
    runCase: [],
    writeGolden: [],
    format: 0,
    log: [],
  };
}

function makeDeps(
  dir: string,
  probe: VersionProbe,
  spies: Spies,
): GoldenGeneratorDeps {
  return {
    probeVersion: async () => {
      spies.probe++;
      return probe;
    },
    loadCases: async () => {
      spies.loadCases++;
      return ALL;
    },
    loadGolden: async (c) => {
      spies.loadGolden++;
      const file = Bun.file(join(dir, `${c.id}.json`));
      return (await file.exists())
        ? ((await file.json()) as Golden)
        : undefined;
    },
    startWorker: async () => {
      spies.startWorker++;
      return {
        launch: async () => {
          throw new Error("stub worker launcher must not run cases");
        },
      };
    },
    runCase: async (c) => {
      spies.runCase.push(c.id);
      return {
        stdout: `{"synthetic":"${c.id}"}\n`,
        stderr: "",
        exitCode: 0,
        requests: [],
      };
    },
    writeGolden: async (id, golden) => {
      spies.writeGolden.push(id);
      await writeFile(
        join(dir, `${id}.json`),
        `${JSON.stringify(golden, null, 2)}\n`,
      );
    },
    formatGoldens: async () => {
      spies.format++;
    },
    log: (message) => spies.log.push(message),
    parallelism: 2,
  };
}

/** File name -> content hash for everything in the destination. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    const bytes = await readFile(join(dir, name));
    entries[name] = createHash("sha256").update(bytes).digest("hex");
  }
  return entries;
}

async function seed(dir: string, c: ParityCase, version: string) {
  await writeFile(
    join(dir, `${c.id}.json`),
    `${JSON.stringify(goldenFor(c, version), null, 2)}\n`,
  );
}

async function versionError(
  run: Promise<unknown>,
): Promise<GoldenVersionError> {
  try {
    await run;
  } catch (e) {
    if (e instanceof GoldenVersionError) return e;
    throw e;
  }
  throw new Error("expected golden generation to reject, but it ran");
}

const INVALID_PROBES: [string, VersionProbe, GoldenVersionErrorKind, RegExp][] =
  [
    [
      "missing executable",
      { status: "missing", executable: "oci" },
      "missing",
      /not found/i,
    ],
    [
      "failed probe",
      { status: "failed", exitCode: 3, detail: "synthetic boom" },
      "failed",
      /exited with code 3.*synthetic boom/s,
    ],
    ["empty output", { status: "ok", stdout: "  \n" }, "empty", /no version/i],
    [
      "older version",
      { status: "ok", stdout: `${olderVersion()}\n` },
      "mismatch",
      new RegExp(olderVersion().replaceAll(".", "\\.")),
    ],
    [
      "prefixed version",
      { status: "ok", stdout: `oci ${REFERENCE_VERSION}\n` },
      "mismatch",
      /oci /,
    ],
    [
      "v-prefixed version",
      { status: "ok", stdout: `v${REFERENCE_VERSION}\n` },
      "mismatch",
      new RegExp(`v${REFERENCE_VERSION.replaceAll(".", "\\.")}`),
    ],
    [
      "additional version text",
      { status: "ok", stdout: `${REFERENCE_VERSION} (synthetic extra)\n` },
      "mismatch",
      /synthetic extra/,
    ],
  ];

const OPTION_SETS: [string, { force?: boolean; filter?: string }][] = [
  ["ordinary", {}],
  ["filtered", { filter: "synthetic-alpha" }],
  ["forced", { force: true }],
  ["forced and filtered", { force: true, filter: "synthetic-alpha" }],
];

test("golden generator version: every invalid probe stops before any work, force included", async () => {
  for (const [label, probe, kind, detail] of INVALID_PROBES) {
    for (const [optionsLabel, options] of OPTION_SETS) {
      const dir = await mkdtemp(join(tmpdir(), "boci-golden-version-"));
      try {
        await seed(dir, caseA, olderVersion());
        await writeFile(join(dir, "sentinel.txt"), "do not touch\n");
        const before = await snapshot(dir);
        const spies = freshSpies();
        const error = await versionError(
          generateGoldens(options, makeDeps(dir, probe, spies)),
        );
        const where = `${label} / ${optionsLabel}`;
        expect(error.kind, where).toBe(kind);
        expect(error.message, where).toContain(REFERENCE_VERSION);
        expect(error.message, where).toContain(INSTALL);
        expect(error.message, where).toMatch(detail);
        // Zero calls beyond the probe: no selection, workers, cases or writes.
        expect(spies.probe, where).toBe(1);
        expect(spies.loadCases, where).toBe(0);
        expect(spies.loadGolden, where).toBe(0);
        expect(spies.startWorker, where).toBe(0);
        expect(spies.runCase, where).toEqual([]);
        expect(spies.writeGolden, where).toEqual([]);
        expect(spies.format, where).toBe(0);
        expect(await snapshot(dir), where).toEqual(before);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
});

test("golden generator version: exact match repairs old, generates missing, skips up-to-date", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-golden-version-"));
  try {
    await seed(dir, caseA, olderVersion());
    await seed(dir, caseB, REFERENCE_VERSION);
    const before = await snapshot(dir);
    const spies = freshSpies();
    // Surrounding whitespace around the exact version is accepted.
    const summary = await generateGoldens(
      {},
      makeDeps(
        dir,
        { status: "ok", stdout: ` \n${REFERENCE_VERSION} \r\n` },
        spies,
      ),
    );
    expect(summary.referenceVersion).toBe(REFERENCE_VERSION);
    expect(summary.selected).toBe(3);
    expect(summary.todo).toBe(2);
    expect(summary.done).toBe(2);
    expect(spies.startWorker).toBeGreaterThan(0);
    expect([...spies.runCase].sort()).toEqual([caseA.id, caseC.id]);
    expect([...spies.writeGolden].sort()).toEqual([caseA.id, caseC.id]);
    expect(spies.format).toBe(1);
    expect(spies.log.join("\n")).toContain(`with oci ${REFERENCE_VERSION}`);

    const repaired = JSON.parse(
      await readFile(join(dir, `${caseA.id}.json`), "utf8"),
    ) as Golden;
    expect(repaired.referenceVersion).toBe(REFERENCE_VERSION);
    expect(repaired.caseHash).toBe(caseHash(caseA));
    expect(repaired.observed.stdout).toContain("synthetic-alpha");
    const generated = JSON.parse(
      await readFile(join(dir, `${caseC.id}.json`), "utf8"),
    ) as Golden;
    expect(generated.referenceVersion).toBe(REFERENCE_VERSION);
    // The up-to-date golden was skipped untouched.
    expect((await snapshot(dir))[`${caseB.id}.json`]).toBe(
      before[`${caseB.id}.json`],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("golden generator version: exact match honours filter and force refresh", async () => {
  const dir = await mkdtemp(join(tmpdir(), "boci-golden-version-"));
  try {
    await seed(dir, caseA, olderVersion());
    await seed(dir, caseB, REFERENCE_VERSION);
    const probe: VersionProbe = { status: "ok", stdout: REFERENCE_VERSION };

    const filtered = freshSpies();
    const filteredSummary = await generateGoldens(
      { filter: "beta" },
      makeDeps(dir, probe, filtered),
    );
    expect(filteredSummary.selected).toBe(1);
    expect(filteredSummary.todo).toBe(0);
    expect(filtered.runCase).toEqual([]);
    expect(filtered.writeGolden).toEqual([]);
    expect(filtered.startWorker).toBe(0);

    const forced = freshSpies();
    const forcedSummary = await generateGoldens(
      { force: true, filter: "beta" },
      makeDeps(dir, probe, forced),
    );
    expect(forcedSummary.todo).toBe(1);
    expect(forced.runCase).toEqual([caseB.id]);
    expect(forced.writeGolden).toEqual([caseB.id]);
    const refreshed = JSON.parse(
      await readFile(join(dir, `${caseB.id}.json`), "utf8"),
    ) as Golden;
    expect(refreshed.referenceVersion).toBe(REFERENCE_VERSION);
    expect(refreshed.observed.stdout).toContain("synthetic-beta");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("golden generator version: probe distinguishes stub outcomes", async () => {
  const ok = await probeReferenceVersion([
    process.execPath,
    "-e",
    `console.log(${JSON.stringify(REFERENCE_VERSION)})`,
    // The probe appends --version; keep bun itself from intercepting it.
    "--",
  ]);
  expect(ok).toEqual({ status: "ok", stdout: `${REFERENCE_VERSION}\n` });

  const failed = await probeReferenceVersion([
    process.execPath,
    "-e",
    "console.error('synthetic probe failure'); process.exit(3)",
    "--",
  ]);
  expect(failed.status).toBe("failed");
  if (failed.status === "failed") {
    expect(failed.exitCode).toBe(3);
    expect(failed.detail).toContain("synthetic probe failure");
  }

  const missing = await probeReferenceVersion(["boci-synthetic-missing-oci"]);
  expect(missing).toEqual({
    status: "missing",
    executable: "boci-synthetic-missing-oci",
  });
});

test.skipIf(process.platform === "win32")(
  "golden generator version: shell caller sees nonzero failure from a stub oci",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "boci-golden-version-"));
    try {
      const stub = join(dir, "oci");
      await writeFile(stub, `#!/bin/sh\necho ${olderVersion()}\n`);
      await chmod(stub, 0o755);
      const root = join(import.meta.dir, "..", "..");
      for (const args of [
        ["--filter", "synthetic-no-such-case"],
        ["--force", "--filter", "synthetic-no-such-case"],
      ]) {
        const proc = Bun.spawn(
          [process.execPath, join(root, "scripts", "golden.ts"), ...args],
          {
            cwd: root,
            env: { PATH: dir, HOME: dir },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        expect(exitCode).not.toBe(0);
        expect(stdout).not.toContain("goldens to (re)generate");
        expect(stderr).toContain(REFERENCE_VERSION);
        expect(stderr).toContain(olderVersion());
        expect(stderr).toContain(INSTALL);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
