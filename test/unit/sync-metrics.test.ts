import { describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSyncMetrics } from "../../scripts/sync-metrics.ts";
import {
  buildCanonicalMetrics,
  parseEnvironmentTxt,
  parseReferenceVersion,
  replaceMarkedBlock,
  syncReadmeMd,
  syncSiteHtml,
} from "../../scripts/sync-metrics-lib.ts";

const REPO_ROOT = join(import.meta.dir, "../..");

/** Create a temporary repository copy containing only the files needed for sync-metrics. */
function createTempSyncTree(): string {
  const dir = mkdtempSync(join(tmpdir(), "boci-sync-metrics-"));
  for (const rel of [
    "package.json",
    "src/core/version.ts",
    "spec/index.json",
    "bench/results/latest.json",
    "bench/results/environment.txt",
    "DIVERGENCES.md",
    "site/index.html",
    "README.md",
  ]) {
    cpSync(join(REPO_ROOT, rel), join(dir, rel), { recursive: true });
  }
  return dir;
}

describe("sync-metrics", () => {
  test("parses canonical repository sources accurately", async () => {
    const metrics = buildCanonicalMetrics({
      packageJson: await Bun.file(join(REPO_ROOT, "package.json")).json(),
      versionTs: await Bun.file(join(REPO_ROOT, "src/core/version.ts")).text(),
      specIndex: await Bun.file(join(REPO_ROOT, "spec/index.json")).json(),
      benchmarkJson: await Bun.file(
        join(REPO_ROOT, "bench/results/latest.json"),
      ).json(),
      environmentTxt: await Bun.file(
        join(REPO_ROOT, "bench/results/environment.txt"),
      ).text(),
      divergencesMd: await Bun.file(join(REPO_ROOT, "DIVERGENCES.md")).text(),
    });

    expect(metrics.bociVersion).toBe("0.0.4");
    expect(metrics.referenceVersion).toBe("3.99.0");
    expect(metrics.serviceCount).toBe(175);
    expect(metrics.totalCommands).toBe(9406);
    expect(metrics.generatedCommands).toBe(8213);
    expect(metrics.customCommands).toBe(1193);
    expect(metrics.divergencesAccepted).toBe(17);
    expect(metrics.divergencesUnresolved).toBe(0);
    expect(metrics.benchmarkDate).toBe("2026-12-19");
    expect(metrics.startupBociMs).toBe(37);
    expect(metrics.startupOciMs).toBe(1685);
    expect(metrics.startupSpeedup).toBe("45.6×");
    expect(metrics.memoryBociMiB).toBe(29);
    expect(metrics.memoryOciMiB).toBe(67);
    expect(metrics.sizeBociMiB).toBe(59);
    expect(metrics.sizeOciMiB).toBe(340);
    expect(metrics.env.bunVersion).toBe("1.5.0");
    expect(metrics.env.ociCliVersion).toBe("3.98.0");
    expect(metrics.commands).toHaveLength(10);
  });

  test("committed site/index.html and README.md are in sync", async () => {
    const result = await runSyncMetrics({ root: REPO_ROOT, check: true });
    expect(result.driftedFiles).toEqual([]);
    expect(result.diffs).toEqual([]);

    const site = readFileSync(join(REPO_ROOT, "site/index.html"), "utf8");
    const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");

    for (const expected of [
      "9,406",
      "175",
      "8,213",
      "1,193",
      "3.99.0",
      "3.98.0",
      "0.0.4",
      "37 ms",
      "1,685 ms",
      "45.6×",
      "29 MiB",
      "67 MiB",
      "59 MiB",
      "340 MiB",
      "2026-12-19",
      "Bun 1.5.0",
    ]) {
      expect(site, `site/index.html missing ${expected}`).toContain(expected);
      expect(readme, `README.md missing ${expected}`).toContain(expected);
    }

    expect(site).not.toContain("108 MB");
    expect(site).not.toContain("575 MB");
    expect(site).not.toContain("Bun 1.4.5");
    expect(site).not.toContain("9,397");
    expect(readme).not.toContain("boci 0.0.4 matches OCI CLI 3.98.0");
  });

  test("CLI --check exits 0 when synced and non-zero with diff when site or README drifts", () => {
    const tmpDir = createTempSyncTree();
    try {
      const okRun = Bun.spawnSync(
        [
          "bun",
          join(REPO_ROOT, "scripts/sync-metrics.ts"),
          "--check",
          "--root",
          tmpDir,
        ],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      expect(okRun.exitCode, okRun.stderr.toString()).toBe(0);

      const sitePath = join(tmpDir, "site/index.html");
      const originalSite = readFileSync(sitePath, "utf8");
      writeFileSync(
        sitePath,
        originalSite.replace("45.6× faster", "10× faster"),
      );

      const siteDrift = Bun.spawnSync(
        [
          "bun",
          join(REPO_ROOT, "scripts/sync-metrics.ts"),
          "--check",
          "--root",
          tmpDir,
        ],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      expect(siteDrift.exitCode).toBe(1);
      expect(siteDrift.stderr.toString()).toContain("site/index.html");
      expect(siteDrift.stderr.toString()).toContain("10× faster");
      expect(siteDrift.stderr.toString()).toContain("45.6× faster");

      const fixRun = Bun.spawnSync(
        ["bun", join(REPO_ROOT, "scripts/sync-metrics.ts"), "--root", tmpDir],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      expect(fixRun.exitCode).toBe(0);
      expect(readFileSync(sitePath, "utf8")).toBe(originalSite);

      const readmePath = join(tmpDir, "README.md");
      const originalReadme = readFileSync(readmePath, "utf8");
      writeFileSync(
        readmePath,
        originalReadme.replace("prints `3.99.0`", "prints `3.98.0`"),
      );

      const readmeDrift = Bun.spawnSync(
        [
          "bun",
          join(REPO_ROOT, "scripts/sync-metrics.ts"),
          "--check",
          "--root",
          tmpDir,
        ],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      expect(readmeDrift.exitCode).toBe(1);
      expect(readmeDrift.stderr.toString()).toContain("README.md");
      expect(readmeDrift.stderr.toString()).toContain("3.98.0");
      expect(readmeDrift.stderr.toString()).toContain("3.99.0");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("omits source-vs-benchmark mismatch note when benchmarked oci-cli matches target", async () => {
    const envTxt = (
      await Bun.file(join(REPO_ROOT, "bench/results/environment.txt")).text()
    ).replace("oci-cli==3.98.0", "oci-cli==3.99.0");
    const metrics = buildCanonicalMetrics({
      packageJson: await Bun.file(join(REPO_ROOT, "package.json")).json(),
      versionTs: await Bun.file(join(REPO_ROOT, "src/core/version.ts")).text(),
      specIndex: await Bun.file(join(REPO_ROOT, "spec/index.json")).json(),
      benchmarkJson: await Bun.file(
        join(REPO_ROOT, "bench/results/latest.json"),
      ).json(),
      environmentTxt: envTxt,
      divergencesMd: await Bun.file(join(REPO_ROOT, "DIVERGENCES.md")).text(),
    });

    const site = syncSiteHtml(
      readFileSync(join(REPO_ROOT, "site/index.html"), "utf8"),
      metrics,
    );
    const readme = syncReadmeMd(
      readFileSync(join(REPO_ROOT, "README.md"), "utf8"),
      metrics,
    );

    expect(site).not.toContain("current source targets OCI CLI");
    expect(readme).not.toContain("current source targets OCI CLI");
  });

  test("rejects missing markers and reference version mismatches", () => {
    expect(() =>
      replaceMarkedBlock("<div>no markers</div>", "test.html", "banner", "x"),
    ).toThrow(/Expected exactly 1 "banner" marker block/);

    expect(() => parseReferenceVersion("export const FOO = '1.0.0';")).toThrow(
      /REFERENCE_VERSION/,
    );

    expect(() => parseEnvironmentTxt("empty")).toThrow(/Bun version/);
  });
});
