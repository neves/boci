import { countDivergences } from "./status-lib.ts";

/** Raw benchmark measurement for a single CLI in `bench/results/latest.json`. */
export type BenchmarkSample = {
  first: number | null;
  median: number | null;
  min: number | null;
  rssMB: number | null;
  exit: number;
  note?: string;
};

/** One row in `bench/results/latest.json`. */
export type BenchmarkRow = {
  group: string;
  name: string;
  why: string;
  oci: BenchmarkSample;
  boci: BenchmarkSample;
};

/** Schema of `bench/results/latest.json`. */
export type BenchmarkLatestJson = {
  at: string;
  runs: number;
  footprint: {
    ociMB: number;
    bociMB: number;
  };
  rows: BenchmarkRow[];
};

/** Minimal schema of `spec/index.json` needed for metrics sync. */
export type SpecIndexMetrics = {
  referenceVersion: string;
  services: Record<string, unknown>;
  kinds: Record<string, { generated: number; custom: number }>;
};

/** Parsed environment metadata from `bench/results/environment.txt`. */
export type BenchmarkEnvironment = {
  bunVersion: string;
  pythonVersion: string;
  ociCliVersion: string;
  cpuModel: string;
  cpuThreads: number;
  osPretty: string;
};

/** One formatted benchmark command comparison row. */
export type CommandBenchmarkMetric = {
  sourceName: string;
  siteLabel: string;
  readmeLabel: string;
  ociMs: number;
  bociMs: number;
  speedup: string;
};

/** Canonical metrics derived from repository source files. */
export type CanonicalMetrics = {
  bociVersion: string;
  referenceVersion: string;
  serviceCount: number;
  totalCommands: number;
  generatedCommands: number;
  customCommands: number;
  divergencesAccepted: number;
  divergencesUnresolved: number;
  benchmarkDate: string;
  benchmarkRuns: number;
  importFloorMs: number;
  startupBociMs: number;
  startupOciMs: number;
  startupSpeedup: string;
  startupBarPct: string;
  memoryBociMiB: number;
  memoryOciMiB: number;
  memorySavedPct: number;
  memoryBarPct: string;
  sizeBociMiB: number;
  sizeOciMiB: number;
  sizeRatio: string;
  sizeBarPct: string;
  osNsGetOciSec: string;
  osNsGetBociSec: string;
  commands: CommandBenchmarkMetric[];
  env: BenchmarkEnvironment;
};

/** Input files required to compute `CanonicalMetrics`. */
export type MetricsSources = {
  packageJson: { version: string };
  versionTs: string;
  specIndex: SpecIndexMetrics;
  benchmarkJson: BenchmarkLatestJson;
  environmentTxt: string;
  divergencesMd: string;
};

const COMMAND_LABELS: Record<string, { site: string; readme: string }> = {
  "--version": { site: "oci --version", readme: "`oci --version`" },
  "os --help": { site: "oci os --help", readme: "`oci os --help`" },
  "compute instance launch --help": {
    site: "oci compute instance launch --help",
    readme: "`oci compute instance launch --help`",
  },
  "usage error": {
    site: "usage error",
    readme: "Usage error (unknown flag)",
  },
  "os ns get": { site: "oci os ns get", readme: "`oci os ns get`" },
  "iam region list": {
    site: "oci iam region list",
    readme: "`oci iam region list`",
  },
  "os bucket list --all (20 pages)": {
    site: "oci os bucket list --all (20 pages)",
    readme: "`oci os bucket list --all` (20 pages)",
  },
  "compute instance list (5k items)": {
    site: "oci compute instance list (5k items)",
    readme: "`oci compute instance list` (5k items)",
  },
  "… --query (5k items)": {
    site: "… --query (5k items)",
    readme: "… `--query` (5k items)",
  },
  "… --output table (5k items)": {
    site: "… --output table (5k items)",
    readme: "… `--output table` (5k items)",
  },
};

/** Format an integer with US thousands separators (e.g. `9,406`). */
export function formatInt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

/** Extract `REFERENCE_VERSION` from `src/core/version.ts`. */
export function parseReferenceVersion(versionTs: string): string {
  const match = /export\s+const\s+REFERENCE_VERSION\s*=\s*"([^"]+)"/.exec(
    versionTs,
  );
  if (!match?.[1]) {
    throw new Error(
      'Could not find `export const REFERENCE_VERSION = "..."` in src/core/version.ts',
    );
  }
  return match[1];
}

/** Clean a raw Linux `/proc/cpuinfo` or `lscpu` CPU model name for prose. */
function cleanCpuModel(raw: string): string {
  return raw
    .replace(/\(R\)/g, "")
    .replace(/\(TM\)/g, "")
    .replace(/\bCPU\b/g, "")
    .replace(/\s+@.*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Shorten an OS `PRETTY_NAME` such as `Ubuntu 24.04.5 LTS` to `Ubuntu 24.04`. */
function shortenOsName(pretty: string): string {
  const ubuntuMatch = /^(Ubuntu\s+\d+\.\d+)/.exec(pretty);
  if (ubuntuMatch?.[1]) return ubuntuMatch[1];
  return pretty;
}

/** Parse hardware and software metadata from `bench/results/environment.txt`. */
export function parseEnvironmentTxt(text: string): BenchmarkEnvironment {
  const lines = text.split(/\r?\n/).map((line) => line.trim());

  const bunLine = lines.find((line) => /^\d+\.\d+\.\d+/.test(line));
  if (!bunLine) {
    throw new Error(
      "Could not parse Bun version from bench/results/environment.txt",
    );
  }

  const pyMatch = /^Python\s+(\d+\.\d+)/.exec(
    lines.find((line) => line.startsWith("Python ")) ?? "",
  );
  if (!pyMatch?.[1]) {
    throw new Error(
      "Could not parse Python version from bench/results/environment.txt",
    );
  }

  const ociMatch = /^oci-cli==([^\s]+)/.exec(
    lines.find((line) => line.startsWith("oci-cli==")) ?? "",
  );
  if (!ociMatch?.[1]) {
    throw new Error(
      "Could not parse oci-cli version from bench/results/environment.txt",
    );
  }

  const cpuMatch = /^Model name:\s*(.+)$/.exec(
    lines.find((line) => line.startsWith("Model name:")) ?? "",
  );
  if (!cpuMatch?.[1]) {
    throw new Error(
      "Could not parse CPU model name from bench/results/environment.txt",
    );
  }

  const threadsMatch = /^CPU\(s\):\s*(\d+)$/.exec(
    lines.find((line) => line.startsWith("CPU(s):")) ?? "",
  );
  if (!threadsMatch?.[1]) {
    throw new Error(
      "Could not parse CPU count from bench/results/environment.txt",
    );
  }

  const osMatch = /^PRETTY_NAME="([^"]+)"$/.exec(
    lines.find((line) => line.startsWith("PRETTY_NAME=")) ?? "",
  );
  if (!osMatch?.[1]) {
    throw new Error(
      "Could not parse PRETTY_NAME from bench/results/environment.txt",
    );
  }

  return {
    bunVersion: bunLine,
    pythonVersion: pyMatch[1],
    ociCliVersion: ociMatch[1],
    cpuModel: cleanCpuModel(cpuMatch[1]),
    cpuThreads: Number(threadsMatch[1]),
    osPretty: shortenOsName(osMatch[1]),
  };
}

/** Find a required benchmark row by name with numeric `oci` and `boci` medians. */
function requireBenchmarkRow(
  rows: BenchmarkRow[],
  name: string,
): BenchmarkRow & {
  oci: BenchmarkSample & { median: number; rssMB: number };
  boci: BenchmarkSample & { median: number; rssMB: number };
} {
  const row = rows.find((entry) => entry.name === name);
  if (
    !row ||
    row.oci.median === null ||
    row.boci.median === null ||
    row.oci.rssMB === null ||
    row.boci.rssMB === null
  ) {
    throw new Error(
      `Missing complete benchmark row "${name}" in bench/results/latest.json`,
    );
  }
  return {
    ...row,
    oci: { ...row.oci, median: row.oci.median, rssMB: row.oci.rssMB },
    boci: { ...row.boci, median: row.boci.median, rssMB: row.boci.rssMB },
  };
}

/** Build the canonical metrics object from all repository source inputs. */
export function buildCanonicalMetrics(
  sources: MetricsSources,
): CanonicalMetrics {
  const bociVersion = sources.packageJson.version.trim();
  if (!bociVersion) {
    throw new Error("package.json is missing a non-empty version field");
  }

  const referenceVersion = parseReferenceVersion(sources.versionTs);
  if (sources.specIndex.referenceVersion !== referenceVersion) {
    throw new Error(
      `Reference version mismatch: src/core/version.ts has ${referenceVersion} but spec/index.json has ${sources.specIndex.referenceVersion}`,
    );
  }

  const serviceCount = Object.keys(sources.specIndex.services).length;
  const kindTotals = Object.values(sources.specIndex.kinds).reduce(
    (acc, entry) => ({
      generated: acc.generated + entry.generated,
      custom: acc.custom + entry.custom,
    }),
    { generated: 0, custom: 0 },
  );
  const totalCommands = kindTotals.generated + kindTotals.custom;

  const divergences = countDivergences(sources.divergencesMd);
  const env = parseEnvironmentTxt(sources.environmentTxt);

  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(sources.benchmarkJson.at);
  if (!dateMatch?.[1]) {
    throw new Error(
      `Could not parse ISO date from bench/results/latest.json "at": ${sources.benchmarkJson.at}`,
    );
  }

  const importFloor = requireBenchmarkRow(
    sources.benchmarkJson.rows,
    "import floor",
  );
  const versionRow = requireBenchmarkRow(
    sources.benchmarkJson.rows,
    "--version",
  );
  const osNsGetRow = requireBenchmarkRow(
    sources.benchmarkJson.rows,
    "os ns get",
  );

  const { ociMB, bociMB } = sources.benchmarkJson.footprint;
  const startupRatio = versionRow.oci.median / versionRow.boci.median;
  const startupBarPct = (
    (versionRow.boci.median / versionRow.oci.median) *
    100
  ).toFixed(1);
  const memorySavedPct = Math.round(
    ((versionRow.oci.rssMB - versionRow.boci.rssMB) / versionRow.oci.rssMB) *
      100,
  );
  const memoryBarPct = (
    (versionRow.boci.rssMB / versionRow.oci.rssMB) *
    100
  ).toFixed(1);
  const sizeRatio = (ociMB / bociMB).toFixed(1);
  const sizeBarPct = ((bociMB / ociMB) * 100).toFixed(1);

  const commands: CommandBenchmarkMetric[] = sources.benchmarkJson.rows
    .filter((row) => row.group === "offline" && row.boci.median !== null)
    .map((row) => {
      const ociMedian = row.oci.median ?? 0;
      const bociMedian = row.boci.median ?? 0;
      const labels = COMMAND_LABELS[row.name] ?? {
        site: row.name,
        readme: `\`${row.name}\``,
      };
      return {
        sourceName: row.name,
        siteLabel: labels.site,
        readmeLabel: labels.readme,
        ociMs: Math.round(ociMedian),
        bociMs: Math.round(bociMedian),
        speedup: `${(ociMedian / bociMedian).toFixed(1)}×`,
      };
    });

  return {
    bociVersion,
    referenceVersion,
    serviceCount,
    totalCommands,
    generatedCommands: kindTotals.generated,
    customCommands: kindTotals.custom,
    divergencesAccepted: divergences.accepted,
    divergencesUnresolved: divergences.unresolved,
    benchmarkDate: dateMatch[1],
    benchmarkRuns: sources.benchmarkJson.runs,
    importFloorMs: Math.round(importFloor.oci.median),
    startupBociMs: Math.round(versionRow.boci.median),
    startupOciMs: Math.round(versionRow.oci.median),
    startupSpeedup: `${startupRatio.toFixed(1)}×`,
    startupBarPct,
    memoryBociMiB: Math.round(versionRow.boci.rssMB),
    memoryOciMiB: Math.round(versionRow.oci.rssMB),
    memorySavedPct,
    memoryBarPct,
    sizeBociMiB: Math.round(bociMB),
    sizeOciMiB: Math.round(ociMB),
    sizeRatio: `${sizeRatio}×`,
    sizeBarPct,
    osNsGetOciSec: `${(osNsGetRow.oci.median / 1000).toFixed(2)}s`,
    osNsGetBociSec: `${(osNsGetRow.boci.median / 1000).toFixed(2)}s`,
    commands,
    env,
  };
}

/** Escape regex metacharacters in a literal string. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace the content between a named start/end marker pair in a file. */
export function replaceMarkedBlock(
  content: string,
  fileLabel: string,
  markerId: string,
  replacement: string,
  style: "html" | "js" = "html",
): string {
  const startToken =
    style === "js"
      ? `/* sync:metrics:${markerId}:start */`
      : `<!-- sync:metrics:${markerId}:start -->`;
  const endToken =
    style === "js"
      ? `/* sync:metrics:${markerId}:end */`
      : `<!-- sync:metrics:${markerId}:end -->`;

  const pattern = new RegExp(
    `(${escapeRegExp(startToken)})([\\s\\S]*?)(${escapeRegExp(endToken)})`,
    "g",
  );
  const matches = [...content.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly 1 "${markerId}" marker block in ${fileLabel}, found ${matches.length}`,
    );
  }

  return content.replace(pattern, `$1${replacement}$3`);
}

/** Format a note clarifying when the source OCI CLI target differs from the benchmarked CLI. */
function targetVsBenchNote(metrics: CanonicalMetrics): string {
  if (metrics.referenceVersion === metrics.env.ociCliVersion) {
    return "";
  }
  return `; current source targets OCI CLI ${metrics.referenceVersion}`;
}

/** Render all marked blocks inside `site/index.html`. */
export function syncSiteHtml(html: string, metrics: CanonicalMetrics): string {
  const totalCmds = formatInt(metrics.totalCommands);
  const genCmds = formatInt(metrics.generatedCommands);
  const customCmds = formatInt(metrics.customCommands);
  const ociStartup = formatInt(metrics.startupOciMs);
  const importFloor = formatInt(metrics.importFloorMs);

  const bannerBlock = `
      <b>100% parity verified.</b> All ${totalCmds} commands across ${metrics.serviceCount} OCI services
      are implemented and parity-tested against oci-cli ${metrics.referenceVersion} on Linux, macOS,
      and Windows.
      <a href="#progress">See progress →</a>
      `;

  const heroPillBlock = `<span class="dot"></span>100%
          parity · targets oci-cli ${metrics.referenceVersion}`;

  const heroSubBlock = `
          boci is a drop-in replacement for Oracle's <code>oci</code> CLI, built
          on Bun. The standalone binary starts <strong>${metrics.startupSpeedup} faster</strong>
          in our benchmarks. Install a binary directly or use npm or Bun with
          boci-cli ${metrics.bociVersion} or newer.
          `;

  const heroProvenanceBlock = `
          <span>${metrics.startupBociMs} ms startup</span>
          <span class="sep" aria-hidden="true">·</span>
          <span>${metrics.memoryBociMiB} MiB RAM</span>
          <span class="sep" aria-hidden="true">·</span>
          <span>${metrics.sizeBociMiB} MiB binary</span>
          <span class="sep" aria-hidden="true">·</span>
          <span class="meta">Synced from Bun ${metrics.env.bunVersion} benchmark (${metrics.benchmarkDate})</span>
          `;

  const benchLeadBlock = `
          Before <code>oci</code> sends a single request, Python has to start
          and import the whole CLI package. That costs ${importFloor} ms on every call,
          and it adds up in scripts. Watch the same start-up step, at real
          speed:
          `;

  const raceBarsBlock = `
            <div class="lane">
              <span class="who b">boci</span>
              <div class="track"><div class="bar b" data-ms="${metrics.startupBociMs}"></div></div>
              <span class="t" data-ms="${metrics.startupBociMs}">0 ms</span>
            </div>
            <div class="lane">
              <span class="who o">oci</span>
              <div class="track"><div class="bar o" data-ms="${metrics.startupOciMs}"></div></div>
              <span class="t" data-ms="${metrics.startupOciMs}">0 ms</span>
            </div>
            `;

  const statsBlock = `
          <div class="stat">
            <div class="k">Start-up time</div>
            <div class="row">
              <span style="color: var(--accent-2)">boci</span>
              <div class="mini">
                <div data-w="${metrics.startupBarPct}" style="background: var(--accent)"></div>
              </div>
              <span>${metrics.startupBociMs} ms</span>
            </div>
            <div class="row">
              <span style="color: var(--oci)">oci</span>
              <div class="mini">
                <div data-w="100" style="background: var(--oci)"></div>
              </div>
              <span>${ociStartup} ms</span>
            </div>
            <div class="x">${metrics.startupSpeedup} <small>faster</small></div>
          </div>
          <div class="stat">
            <div class="k">Peak memory at start-up</div>
            <div class="row">
              <span style="color: var(--accent-2)">boci</span>
              <div class="mini">
                <div data-w="${metrics.memoryBarPct}" style="background: var(--accent)"></div>
              </div>
              <span>${metrics.memoryBociMiB} MiB</span>
            </div>
            <div class="row">
              <span style="color: var(--oci)">oci</span>
              <div class="mini">
                <div data-w="100" style="background: var(--oci)"></div>
              </div>
              <span>${metrics.memoryOciMiB} MiB</span>
            </div>
            <div class="x">${metrics.memorySavedPct}% <small>less memory</small></div>
          </div>
          <div class="stat">
            <div class="k">Install size</div>
            <div class="row">
              <span style="color: var(--accent-2)">boci</span>
              <div class="mini">
                <div data-w="${metrics.sizeBarPct}" style="background: var(--accent)"></div>
              </div>
              <span>${metrics.sizeBociMiB} MiB</span>
            </div>
            <div class="row">
              <span style="color: var(--oci)">oci</span>
              <div class="mini">
                <div data-w="100" style="background: var(--oci)"></div>
              </div>
              <span>${metrics.sizeOciMiB} MiB</span>
            </div>
            <div class="x">${metrics.sizeRatio} <small>smaller, one file</small></div>
          </div>
          `;

  const siteTargetVsBenchNote =
    metrics.referenceVersion === metrics.env.ociCliVersion
      ? ""
      : `; current source targets\n          OCI CLI ${metrics.referenceVersion}`;

  const benchFootnoteBlock = `
          Measured on an ${metrics.env.cpuModel} (${metrics.env.cpuThreads} threads), ${metrics.env.osPretty}, oci-cli
          ${metrics.env.ociCliVersion} on Python ${metrics.env.pythonVersion}, Bun ${metrics.env.bunVersion} (${metrics.benchmarkDate}${siteTargetVsBenchNote}). Peak memory is taken through a tiny C launcher so the
          parent process doesn't inflate it. Reproduce with
          <code>bun run bench</code> (add <code>bench:live</code> for real API
          calls).
          `;

  const dropinOciTimeBlock = `<span class="m">oci      ${metrics.osNsGetOciSec}</span>`;
  const dropinBociTimeBlock = `<span class="m">boci     ${metrics.osNsGetBociSec}</span>`;

  const howExtractBlock = `
              ${totalCmds} <small>commands across ${metrics.serviceCount} services</small>
              `;

  const howExecuteBlock = `
              ${genCmds} <small>generated · ${customCmds} hand-written</small>
              `;

  const progressHeadBlock = `
            <h3>${totalCmds} of ${totalCmds} commands verified (100%)</h3>
            <small
              >${metrics.divergencesAccepted} accepted divergences · ${metrics.divergencesUnresolved} unresolved · run
              <code>bun run status</code> for live numbers</small
            >
            `;

  const faqScriptsBlock = `
            That's the point of the parity tests: all ${totalCmds} commands are
            verified against the reference CLI for stdout, stderr error shape,
            requests, and exit codes. The ${metrics.divergencesAccepted} known accepted divergences are
            documented in <code>DIVERGENCES.md</code>. With
            <code>BOCI_FALLBACK=oci</code>, any unsupported edge case is handed
            to the real oci.
            `;

  const faqBinaryBlock = `
          <summary>Why is the binary ${metrics.sizeBociMiB} MiB?</summary>
          <p>
            The stripped Linux x64 glibc executable is about ${metrics.sizeBociMiB} MiB. Most of it
            is the Bun ${metrics.env.bunVersion} AOT runtime with unused features trimmed; the
            command data for all ${totalCmds} commands adds only about 3.3 MiB. It's
            still one file, ${metrics.sizeRatio} smaller than the ${metrics.sizeOciMiB} MiB Python install, with
            nothing else to set up.
          </p>
          `;

  const faqVersionBlock = `
            boci ${metrics.bociVersion} targets OCI CLI ${metrics.referenceVersion}. For compatibility with scripts
            that check the OCI CLI version, <code>boci --version</code> prints
            <code>${metrics.referenceVersion}</code>. See
            <a href="https://github.com/neves/boci/blob/main/CHANGELOG.md"
              >CHANGELOG.md</a
            >
            for release notes.
            `;

  const closingLeadBlock = `
          Drop it into your shell and leave the ${ociStartup} ms Python start-up behind.
          `;

  const cmdsLines = metrics.commands
    .map(
      (cmd) =>
        `        [${JSON.stringify(cmd.siteLabel)}, ${cmd.ociMs}, ${cmd.bociMs}, ${JSON.stringify(cmd.speedup)}],`,
    )
    .join("\n");

  const benchDataBlock = `
      const START = ${metrics.importFloorMs};
      const RACE = {
        bociMs: ${metrics.startupBociMs},
        ociMs: ${metrics.startupOciMs},
        speedup: ${JSON.stringify(metrics.startupSpeedup)},
      };
      const CMDS = [
${cmdsLines}
      ];
      `;

  let out = html;
  out = replaceMarkedBlock(out, "site/index.html", "banner", bannerBlock);
  out = replaceMarkedBlock(out, "site/index.html", "hero-pill", heroPillBlock);
  out = replaceMarkedBlock(out, "site/index.html", "hero-sub", heroSubBlock);
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "hero-provenance",
    heroProvenanceBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "bench-lead",
    benchLeadBlock,
  );
  out = replaceMarkedBlock(out, "site/index.html", "race-bars", raceBarsBlock);
  out = replaceMarkedBlock(out, "site/index.html", "stats", statsBlock);
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "bench-footnote",
    benchFootnoteBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "dropin-oci-time",
    dropinOciTimeBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "dropin-boci-time",
    dropinBociTimeBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "how-extract",
    howExtractBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "how-execute",
    howExecuteBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "progress-head",
    progressHeadBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "faq-scripts",
    faqScriptsBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "faq-binary",
    faqBinaryBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "faq-version",
    faqVersionBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "closing-lead",
    closingLeadBlock,
  );
  out = replaceMarkedBlock(
    out,
    "site/index.html",
    "bench-data",
    benchDataBlock,
    "js",
  );
  return out;
}

/** Format a Markdown table with right-aligned numeric columns and clean padding. */
function formatMarkdownTable(
  headers: string[],
  alignments: ("left" | "right")[],
  rows: string[][],
): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length)),
  );
  const pad = (value: string, width: number, align: "left" | "right") =>
    align === "right" ? value.padStart(width) : value.padEnd(width);

  const headerLine = `| ${headers
    .map((h, i) => pad(h, widths[i] ?? h.length, alignments[i] ?? "left"))
    .join(" | ")} |`;
  const sepLine = `| ${widths
    .map((w, i) =>
      (alignments[i] ?? "left") === "right"
        ? `${"-".repeat(Math.max(1, w - 1))}:`
        : "-".repeat(Math.max(1, w)),
    )
    .join(" | ")} |`;
  const bodyLines = rows.map(
    (row) =>
      `| ${row
        .map((cell, i) =>
          pad(cell, widths[i] ?? cell.length, alignments[i] ?? "left"),
        )
        .join(" | ")} |`,
  );

  return [headerLine, sepLine, ...bodyLines].join("\n");
}

/** Render all marked blocks inside `README.md`. */
export function syncReadmeMd(
  markdown: string,
  metrics: CanonicalMetrics,
): string {
  const totalCmds = formatInt(metrics.totalCommands);
  const genCmds = formatInt(metrics.generatedCommands);
  const customCmds = formatInt(metrics.customCommands);
  const ociStartup = formatInt(metrics.startupOciMs);

  const introBlock = `\n\nUse your existing OCI profiles, commands, and scripts. The standalone binary starts in **${metrics.startupBociMs} ms** for \`--version\`, **${metrics.startupSpeedup} faster** than the Python CLI in our [benchmarks](#benchmarks). It runs on Linux, macOS, and Windows without Python or a separate Bun installation.\n`;

  const compatibilityTable = formatMarkdownTable(
    ["Coverage", "Result"],
    ["left", "right"],
    [
      ["Commands verified", `${totalCmds} of ${totalCmds} (100%)`],
      ["OCI services", String(metrics.serviceCount)],
      ["Generated commands", genCmds],
      ["Hand-written commands", customCmds],
      [
        "[Documented divergences](DIVERGENCES.md)",
        `${metrics.divergencesAccepted} accepted, ${metrics.divergencesUnresolved} unresolved`,
      ],
    ],
  );

  const compatibilityBlock = `\n\nThe current source targets **OCI CLI ${metrics.referenceVersion}**. Published packages may target an earlier version. boci reads \`~/.oci/config\`, \`oci_cli_rc\`, and \`OCI_CLI_*\` environment variables. The parity suite compares requests, standard output, errors, and exit codes against Oracle’s CLI.\n\n${compatibilityTable}\n\n`;

  const summaryTable = formatMarkdownTable(
    ["", "boci", "oci"],
    ["left", "right", "right"],
    [
      [
        "Start-up (`--version`)",
        `**${metrics.startupBociMs} ms**`,
        `${ociStartup} ms`,
      ],
      [
        "Peak memory (`--version`)",
        `**${metrics.memoryBociMiB} MiB**`,
        `${metrics.memoryOciMiB} MiB`,
      ],
      [
        "Install size",
        `**${metrics.sizeBociMiB} MiB** (one file)`,
        `${metrics.sizeOciMiB} MiB (Python venv)`,
      ],
    ],
  );

  const commandTable = formatMarkdownTable(
    ["Command", "oci", "boci", "Speedup"],
    ["left", "right", "right", "right"],
    metrics.commands.map((cmd) => [
      cmd.readmeLabel,
      `${formatInt(cmd.ociMs)} ms`,
      `${formatInt(cmd.bociMs)} ms`,
      cmd.speedup,
    ]),
  );

  const benchmarksBlock = `\n\nThese measurements use the stripped Linux x64 glibc binary built with Bun ${metrics.env.bunVersion} AOT and runtime trimming. The npm install runs the same binary directly when install scripts are enabled. The fallback launcher adds Node.js startup time.\n\n${summaryTable}\n\n${commandTable}\n\nMeasured by the Benchmark baseline workflow on an ${metrics.env.cpuModel} (${metrics.env.cpuThreads} threads) with ${metrics.env.osPretty} in a rootless container, using oci-cli ${metrics.env.ociCliVersion} on Python ${metrics.env.pythonVersion} (${metrics.benchmarkDate}${targetVsBenchNote(metrics)}). Timings are medians after the first of ${metrics.benchmarkRuns} runs. API scenarios use a local fake endpoint. Peak memory is measured with a C launcher. Earlier benchmarks used a different machine and different CLI versions. [Full results](bench/results/latest.md) · [Benchmark environment](bench/results/environment.txt)\n`;

  const howItWorksBlock = `\n\n1. **Extract.** An extractor loads the pinned \`oci\` CLI and records every service, command, flag, default and HTTP operation as data. That's ${totalCmds} commands across ${metrics.serviceCount} services.\n2. **Execute.** One generic engine handles config, request signing, pagination, \`--query\` and output for every generated command. Hand-written code covers the rest, like multipart uploads. That's ${genCmds} generated commands and ${customCmds} hand-written ones.\n\n`;

  const faqBinaryBlock = `\n\nThe Linux x64 glibc executable is about ${metrics.sizeBociMiB} MiB. Bun ${metrics.env.bunVersion} compiles its code ahead of time, trims unused parts of the runtime, and embeds the command data for all ${totalCmds} commands in about 3.3 MiB. Every release target uses AOT and runtime trimming on a native runner. The workflow strips native symbols and runs each binary before publication.\n`;

  const faqVersionBlock = `\n\nboci ${metrics.bociVersion} targets OCI CLI ${metrics.referenceVersion}. For compatibility with scripts that check the OCI CLI version, \`boci --version\` prints \`${metrics.referenceVersion}\`. See [CHANGELOG.md](CHANGELOG.md) for release notes.\n`;

  let out = markdown;
  out = replaceMarkedBlock(out, "README.md", "readme-intro", introBlock);
  out = replaceMarkedBlock(
    out,
    "README.md",
    "readme-compatibility",
    compatibilityBlock,
  );
  out = replaceMarkedBlock(
    out,
    "README.md",
    "readme-benchmarks",
    benchmarksBlock,
  );
  out = replaceMarkedBlock(
    out,
    "README.md",
    "readme-how-it-works",
    howItWorksBlock,
  );
  out = replaceMarkedBlock(
    out,
    "README.md",
    "readme-faq-binary-size",
    faqBinaryBlock,
  );
  out = replaceMarkedBlock(
    out,
    "README.md",
    "readme-faq-version",
    faqVersionBlock,
  );
  return out;
}

/** Produce a concise line-by-line diff between actual and expected file contents. */
export function formatDriftDiff(
  filePath: string,
  actual: string,
  expected: string,
  maxLines = 40,
): string {
  const actualLines = actual.split("\n");
  const expectedLines = expected.split("\n");
  const total = Math.max(actualLines.length, expectedLines.length);
  const diffLines: string[] = [
    `--- ${filePath} (current)`,
    `+++ ${filePath} (expected)`,
  ];
  let shown = 0;

  for (let i = 0; i < total; i++) {
    const cur = actualLines[i];
    const exp = expectedLines[i];
    if (cur === exp) continue;
    if (shown >= maxLines) {
      diffLines.push("... (truncated; run `bun run sync:metrics` to update)");
      break;
    }
    diffLines.push(`@@ line ${i + 1} @@`);
    if (cur !== undefined) diffLines.push(`- ${cur}`);
    if (exp !== undefined) diffLines.push(`+ ${exp}`);
    shown++;
  }

  return diffLines.join("\n");
}
