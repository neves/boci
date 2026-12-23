import { join } from "node:path";
import { parseArgs } from "util";
import {
  type BenchmarkLatestJson,
  buildCanonicalMetrics,
  formatDriftDiff,
  type SpecIndexMetrics,
  syncReadmeMd,
  syncSiteHtml,
} from "./sync-metrics-lib.ts";

/** Result of running metrics synchronization or drift checking against a repo root. */
export type SyncRunResult = {
  driftedFiles: string[];
  diffs: string[];
  updatedFiles: string[];
};

/** Load canonical sources from `root`, compute expected `site/index.html` and `README.md`, and either check or write them. */
export async function runSyncMetrics(options: {
  root: string;
  check: boolean;
}): Promise<SyncRunResult> {
  const { root, check } = options;

  const packageJson = (await Bun.file(
    join(root, "package.json"),
  ).json()) as { version: string };
  const versionTs = await Bun.file(join(root, "src/core/version.ts")).text();
  const specIndex = (await Bun.file(
    join(root, "spec/index.json"),
  ).json()) as SpecIndexMetrics;
  const benchmarkJson = (await Bun.file(
    join(root, "bench/results/latest.json"),
  ).json()) as BenchmarkLatestJson;
  const environmentTxt = await Bun.file(
    join(root, "bench/results/environment.txt"),
  ).text();
  const divergencesFile = Bun.file(join(root, "DIVERGENCES.md"));
  const divergencesMd = (await divergencesFile.exists())
    ? await divergencesFile.text()
    : "";

  const metrics = buildCanonicalMetrics({
    packageJson,
    versionTs,
    specIndex,
    benchmarkJson,
    environmentTxt,
    divergencesMd,
  });

  const targets: { relPath: string; render: (content: string) => string }[] = [
    {
      relPath: "site/index.html",
      render: (content) => syncSiteHtml(content, metrics),
    },
    {
      relPath: "README.md",
      render: (content) => syncReadmeMd(content, metrics),
    },
  ];

  const driftedFiles: string[] = [];
  const diffs: string[] = [];
  const updatedFiles: string[] = [];

  for (const target of targets) {
    const absPath = join(root, target.relPath);
    const current = await Bun.file(absPath).text();
    const expected = target.render(current);
    if (current !== expected) {
      driftedFiles.push(target.relPath);
      if (check) {
        diffs.push(formatDriftDiff(target.relPath, current, expected));
      } else {
        await Bun.write(absPath, expected);
        updatedFiles.push(target.relPath);
      }
    }
  }

  return { driftedFiles, diffs, updatedFiles };
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      check: { type: "boolean", default: false },
      root: { type: "string" },
    },
  });

  const root = values.root ?? join(import.meta.dir, "..");
  const result = await runSyncMetrics({ root, check: values.check });

  if (values.check) {
    if (result.driftedFiles.length > 0) {
      console.error(
        `Metrics drift detected in: ${result.driftedFiles.join(", ")}`,
      );
      console.error(result.diffs.join("\n\n"));
      console.error("\nRun `bun run sync:metrics` to update.");
      process.exit(1);
    }
    console.log("Metrics are in sync (site/index.html, README.md).");
  } else if (result.updatedFiles.length > 0) {
    console.log(`Synced metrics in: ${result.updatedFiles.join(", ")}`);
  } else {
    console.log("Metrics already up to date (site/index.html, README.md).");
  }
}
