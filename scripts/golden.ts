// `bun run golden [--force] [--filter <substring>] [--spawn]`
// Runs the Reference CLI for every Parity case whose golden is missing or stale and
// stores its normalised observation. The only place the Reference CLI runs (ADR 0004).
// By default each case runs in a child forked from a pre-imported `oci`
// (scripts/oci-zygote.ts, ~6x faster); --spawn starts `oci` afresh for every case.
// Generation logic lives in scripts/golden-lib.ts, which refuses to run at all
// unless `oci --version` proves the pinned Reference CLI is installed.
import { dirname } from "node:path";
import { parseArgs } from "util";
import {
  goldenPath,
  loadCases,
  loadGolden,
  withBrowserCallbackPort,
} from "../test/harness/cases.ts";
import { CLIS, runCli, spawnLauncher } from "../test/harness/runner.ts";
import {
  GoldenVersionError,
  generateGoldens,
  probeReferenceVersion,
} from "./golden-lib.ts";
import { zygoteLauncher } from "./oci-zygote.ts";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    force: { type: "boolean", default: false },
    filter: { type: "string" },
    spawn: { type: "boolean", default: false },
  },
});

try {
  await generateGoldens(values, {
    probeVersion: () => probeReferenceVersion(CLIS.oci),
    loadCases,
    loadGolden,
    startWorker: async () => {
      if (values.spawn) return { launch: spawnLauncher };
      const zygote = await zygoteLauncher();
      return {
        launch: zygote,
        close: () => zygote.close(),
        get fallbacks() {
          return zygote.fallbacks;
        },
      };
    },
    runCase: (c, launch) =>
      withBrowserCallbackPort(c, () => runCli(CLIS.oci, c.argv, c, launch)),
    writeGolden: async (id, golden) => {
      await Bun.write(goldenPath(id), `${JSON.stringify(golden, null, 2)}\n`);
    },
    // JSON.stringify's layout isn't what `bun fmt --check` (in verify) wants.
    formatGoldens: async () => {
      await Bun.$`${process.execPath} fmt ${dirname(goldenPath("x"))}`.quiet();
    },
    log: (message) => console.log(message),
    progress: (done, total, id) => {
      // Live progress only on a terminal: captured by an agent, `\r` lines pile up (80 B/case).
      if (!process.stdout.isTTY) return;
      if (id === null) process.stdout.write("\n");
      else process.stdout.write(`\r${done}/${total} ${id}`.padEnd(80));
    },
  });
} catch (e) {
  // A wrong/missing Reference CLI is an operator error, not a crash: one
  // actionable line on stderr and a nonzero exit for shell callers.
  if (!(e instanceof GoldenVersionError)) throw e;
  console.error(e.message);
  process.exit(1);
}
