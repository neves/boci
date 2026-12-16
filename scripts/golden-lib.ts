// Golden generation, split from scripts/golden.ts so the version gate and the
// select/skip/refresh decisions run offline against injected fakes. The gate
// comes first: unless the installed Reference CLI proves it is exactly
// REFERENCE_VERSION, nothing is selected, launched or written — --force
// refreshes eligible Goldens, it never bypasses the gate.
import { availableParallelism } from "node:os";
import { REFERENCE_VERSION } from "../src/core/version.ts";
import { normalizeRun } from "../test/harness/compare.ts";
import {
  type Golden,
  type ParityCase,
  caseHash,
} from "../test/harness/cases.ts";
import type { Launcher, Run } from "../test/harness/runner.ts";

/** How to install the pinned Reference CLI (AGENTS.md ground rules). */
export const REFERENCE_INSTALL_COMMAND = `uv tool install --python 3.12 oci-cli==${REFERENCE_VERSION}`;

/** What probing `<oci> --version` found, before judging it. */
export type VersionProbe =
  | { status: "missing"; executable: string }
  | { status: "failed"; exitCode: number | null; detail: string }
  | { status: "ok"; stdout: string };

export type GoldenVersionErrorKind =
  "missing" | "failed" | "empty" | "mismatch";

/** The Reference CLI could not prove it matches REFERENCE_VERSION. */
export class GoldenVersionError extends Error {
  readonly kind: GoldenVersionErrorKind;

  constructor(kind: GoldenVersionErrorKind, detail: string, observed: string) {
    super(
      `golden generation aborted: ${detail}; expected oci-cli ${REFERENCE_VERSION}, ` +
        `observed ${observed}. Install the pinned Reference CLI with ` +
        `\`${REFERENCE_INSTALL_COMMAND}\` and re-run.`,
    );
    this.name = "GoldenVersionError";
    this.kind = kind;
  }
}

/** Run `<cmd> --version` and report what happened; never throws for a
 * missing executable or a nonzero exit — the gate judges the outcome. */
export async function probeReferenceVersion(
  cmd: readonly string[],
): Promise<VersionProbe> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...cmd, "--version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "ENOENT")
      return { status: "missing", executable: cmd[0] ?? "oci" };
    return {
      status: "failed",
      exitCode: null,
      detail: e instanceof Error ? e.message : String(e),
    };
  }
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  if (exitCode !== 0)
    return {
      status: "failed",
      exitCode,
      detail: stderr.trim() || stdout.trim(),
    };
  return { status: "ok", stdout };
}

/** The proven Reference CLI version, or a GoldenVersionError saying why the
 * probe could not prove it. Only the exact version, modulo surrounding
 * whitespace, passes: prefixes and additional text are a mismatch. */
export function assertReferenceVersion(probe: VersionProbe): string {
  switch (probe.status) {
    case "missing":
      throw new GoldenVersionError(
        "missing",
        `the Reference CLI executable "${probe.executable}" was not found`,
        `<missing executable "${probe.executable}">`,
      );
    case "failed":
      throw new GoldenVersionError(
        "failed",
        probe.exitCode === null
          ? `\`oci --version\` could not run: ${probe.detail}`
          : `\`oci --version\` exited with code ${probe.exitCode}` +
              (probe.detail ? `: ${probe.detail}` : ""),
        "<unavailable>",
      );
    case "ok": {
      const observed = probe.stdout.trim();
      if (!observed)
        throw new GoldenVersionError(
          "empty",
          "`oci --version` printed no version (empty output)",
          "<empty output>",
        );
      if (observed !== REFERENCE_VERSION)
        throw new GoldenVersionError(
          "mismatch",
          "`oci --version` does not match the pinned Reference CLI",
          JSON.stringify(
            observed.length > 200 ? `${observed.slice(0, 200)}…` : observed,
          ),
        );
      return observed;
    }
  }
}

export type GoldenGeneratorOptions = {
  force?: boolean;
  filter?: string;
  /** Start `oci` afresh per case instead of reusing a worker's zygote. */
  spawn?: boolean;
};

/** One worker's launcher (a zygote, or plain spawning), with its cleanup. */
export type GoldenWorker = {
  launch: Launcher;
  close?: () => Promise<void>;
  fallbacks?: number;
};

export type GoldenGeneratorDeps = {
  probeVersion: () => Promise<VersionProbe>;
  loadCases: () => Promise<ParityCase[]>;
  loadGolden: (c: ParityCase) => Promise<Golden | undefined>;
  startWorker: () => Promise<GoldenWorker>;
  runCase: (c: ParityCase, launch: Launcher) => Promise<Run>;
  writeGolden: (id: string, golden: Golden) => Promise<void>;
  /** Reformat the golden directory after writes (JSON layout vs `bun fmt`). */
  formatGoldens?: () => Promise<void>;
  log?: (message: string) => void;
  /** Per-case progress; `id` is null once the work is finished. */
  progress?: (done: number, total: number, id: string | null) => void;
  parallelism?: number;
};

export type GoldenGeneratorSummary = {
  referenceVersion: string;
  selected: number;
  todo: number;
  done: number;
  fallbacks: number;
};

export async function generateGoldens(
  options: GoldenGeneratorOptions,
  deps: GoldenGeneratorDeps,
): Promise<GoldenGeneratorSummary> {
  // The gate: before selecting or recording any work, whatever the options.
  const referenceVersion = assertReferenceVersion(await deps.probeVersion());
  const log = deps.log ?? (() => {});

  const cases = (await deps.loadCases()).filter(
    (c) => !options.filter || c.id.includes(options.filter),
  );
  const todo: ParityCase[] = [];
  for (const c of cases) {
    const g = await deps.loadGolden(c);
    if (
      options.force ||
      !g ||
      g.caseHash !== caseHash(c) ||
      g.referenceVersion !== referenceVersion
    )
      todo.push(c);
  }
  log(
    `${todo.length} of ${cases.length} goldens to (re)generate with oci ${referenceVersion}`,
  );

  // Same-service cases back to back, so a worker's zygote is reused (stable sort keeps order).
  if (!options.spawn)
    todo.sort((a, b) => String(a.argv[0]).localeCompare(String(b.argv[0])));

  let next = 0;
  let done = 0;
  let fallbacks = 0;
  async function worker() {
    const started = await deps.startWorker();
    try {
      while (next < todo.length) {
        const c = todo[next++];
        if (!c) break;
        const run = await deps.runCase(c, started.launch);
        const golden: Golden = {
          caseHash: caseHash(c),
          referenceVersion,
          observed: normalizeRun(run),
        };
        await deps.writeGolden(c.id, golden);
        done++;
        deps.progress?.(done, todo.length, c.id);
      }
    } finally {
      fallbacks += started.fallbacks ?? 0;
      await started.close?.();
    }
  }
  const workers = Math.min(
    deps.parallelism ?? availableParallelism(),
    todo.length,
  );
  await Promise.all(Array.from({ length: workers }, worker));
  if (todo.length) deps.progress?.(done, todo.length, null);
  if (todo.length)
    log(
      `wrote ${done} goldens${fallbacks ? ` (${fallbacks} spawned: the zygote couldn't run them)` : ""}`,
    );
  if (done) await deps.formatGoldens?.();
  return {
    referenceVersion,
    selected: cases.length,
    todo: todo.length,
    done,
    fallbacks,
  };
}
