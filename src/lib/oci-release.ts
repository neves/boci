import { Exit, type Invocation } from "./io.ts";
import { BOCI_VERSION, REFERENCE_VERSION } from "../core/version.ts";

export const OCI_CLI_LATEST_RELEASE_URL =
  "https://api.github.com/repos/oracle/oci-cli/releases/latest";
export const OCI_CLI_CHANGELOG_URL =
  "https://raw.githubusercontent.com/oracle/oci-cli/master/CHANGELOG.rst";
export const DEFAULT_OCI_RELEASE_TIMEOUT_MS = 10_000;

export type OciReleaseDeps = {
  currentVersion?: string;
  bociVersion?: string;
  timeoutMs?: number;
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
};

const VERSION_HEADER_RE =
  /^\s*v?(\d+\.\d+\.\d+(?:[.-][0-9A-Za-z.]+)?)(?:\s+-\s+.*)?\s*$/;
const RST_UNDERLINE_RE = /^\s*[-=~^`+#*]{3,}\s*$/;

/** Strip optional leading `v`/`V` and surrounding whitespace from a release tag. */
export function normalizeReleaseTag(tag: string): string {
  return tag.trim().replace(/^v/i, "");
}

/** Compare two dotted version strings (ignoring prerelease suffixes). Returns -1, 0, or 1. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    normalizeReleaseTag(v)
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return 0;
}

export type ExtractedChangelog = {
  sectionsFound: number;
  newerText: string;
};

/**
 * Extract reStructuredText release sections from oracle/oci-cli CHANGELOG.rst
 * whose version is strictly greater than `currentVersion`.
 */
export function extractNewerChangelog(
  changelog: string,
  currentVersion: string,
): ExtractedChangelog {
  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const starts: { line: number; version: string }[] = [];

  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i]!;
    const next = lines[i + 1]!;
    const match = VERSION_HEADER_RE.exec(line);
    if (match?.[1] && RST_UNDERLINE_RE.test(next)) {
      starts.push({ line: i, version: match[1] });
    }
  }

  const newerSections: string[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!;
    const endLine = starts[i + 1]?.line ?? lines.length;
    if (compareVersions(start.version, currentVersion) > 0) {
      const section = lines.slice(start.line, endLine).join("\n").trim();
      if (section) newerSections.push(section);
    }
  }

  return {
    sectionsFound: starts.length,
    newerText: newerSections.join("\n\n"),
  };
}

function formatFetchError(err: unknown, timeoutMs: number): string {
  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError")
  ) {
    return `request timed out after ${timeoutMs}ms`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Fetch the latest upstream oracle/oci-cli release tag and return the normalized version. */
export async function fetchLatestOciVersion(
  deps: OciReleaseDeps = {},
): Promise<string> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_OCI_RELEASE_TIMEOUT_MS;
  const bociVersion = deps.bociVersion ?? BOCI_VERSION;

  let res: Response;
  try {
    res = await fetchFn(OCI_CLI_LATEST_RELEASE_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `boci/${bociVersion}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(formatFetchError(err, timeoutMs), { cause: err });
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch (err) {
    throw new Error(
      `invalid JSON response (${err instanceof Error ? err.message : String(err)})`,
      { cause: err },
    );
  }

  const rawTag =
    data !== null &&
    typeof data === "object" &&
    "tag_name" in data &&
    typeof data.tag_name === "string"
      ? data.tag_name
      : "";
  const version = normalizeReleaseTag(rawTag);
  if (!version) {
    throw new Error("missing tag_name in upstream release response");
  }
  return version;
}

/** Fetch upstream oracle/oci-cli CHANGELOG.rst text with a bounded timeout. */
export async function fetchOciChangelog(
  deps: OciReleaseDeps = {},
): Promise<string> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_OCI_RELEASE_TIMEOUT_MS;
  const bociVersion = deps.bociVersion ?? BOCI_VERSION;

  let res: Response;
  try {
    res = await fetchFn(OCI_CLI_CHANGELOG_URL, {
      headers: {
        "User-Agent": `boci/${bociVersion}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(formatFetchError(err, timeoutMs), { cause: err });
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  return await res.text();
}

/** Handle root `--latest-version`: print the latest upstream OCI CLI version or exit 1. */
export async function runLatestVersion(
  io: Invocation,
  deps: OciReleaseDeps = {},
): Promise<never> {
  try {
    const latest = await fetchLatestOciVersion(deps);
    io.out(`${latest}\n`);
    throw new Exit(0);
  } catch (err) {
    if (err instanceof Exit) throw err;
    const message = err instanceof Error ? err.message : String(err);
    io.err(`Failed to fetch latest OCI CLI version: ${message}\n`);
    throw new Exit(1);
  }
}

/** Handle root `--release-info`: print upstream OCI CLI changelog entries newer than REFERENCE_VERSION. */
export async function runReleaseInfo(
  io: Invocation,
  deps: OciReleaseDeps = {},
): Promise<never> {
  const currentVersion = normalizeReleaseTag(
    deps.currentVersion ?? REFERENCE_VERSION,
  );
  try {
    const changelog = await fetchOciChangelog(deps);
    const { sectionsFound, newerText } = extractNewerChangelog(
      changelog,
      currentVersion,
    );
    if (sectionsFound === 0) {
      io.err("Failed to parse OCI CLI changelog: no release sections found.\n");
      throw new Exit(1);
    }
    if (newerText) {
      io.out(`${newerText}\n`);
    } else {
      io.out(
        `OCI CLI ${currentVersion} is current; no newer releases found.\n`,
      );
    }
    throw new Exit(0);
  } catch (err) {
    if (err instanceof Exit) throw err;
    const message = err instanceof Error ? err.message : String(err);
    io.err(`Failed to fetch OCI CLI release info: ${message}\n`);
    throw new Exit(1);
  }
}
