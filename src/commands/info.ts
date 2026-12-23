import { existsSync } from "node:fs";
import { Exit, type Invocation } from "../lib/io.ts";
import { helpWidth } from "../core/help/formatter.ts";
import { commandHelp } from "../core/help/render.ts";
import type { HelpDoc } from "../core/spec.ts";
import {
  BOCI_VERSION,
  REFERENCE_SDK_VERSION,
  REFERENCE_VERSION,
} from "../core/version.ts";
import { detectPackageManager, normalizeVersion } from "./update.ts";

export type InfoDeps = {
  bociVersion?: string;
  referenceVersion?: string;
  referenceSdkVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  scriptPath?: string;
  existsSync?: (path: string) => boolean;
};

export type BociInfo = {
  bociVersion: string;
  referenceVersion: string;
  referenceSdkVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  packageManager: string | null;
};

const INFO_HELP_DOC: HelpDoc = {
  usage: "[OPTIONS]",
  text: "Show boci version, Reference OCI CLI/SDK versions, platform, and installation details offline.",
  records: [
    ["--json", "Output information as JSON."],
    ["-h, --help", "Show this message and exit."],
  ],
  parse: { interspersed: false, ignoreUnknown: false, allowExtra: false },
};

/** Collect offline boci version, Reference CLI/SDK versions, and runtime environment metadata. */
export function collectBociInfo(deps: InfoDeps = {}): BociInfo {
  const bociVersion = normalizeVersion(deps.bociVersion ?? BOCI_VERSION);
  const referenceVersion = deps.referenceVersion ?? REFERENCE_VERSION;
  const referenceSdkVersion = deps.referenceSdkVersion ?? REFERENCE_SDK_VERSION;
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  const execPath = deps.execPath ?? process.execPath;
  const scriptPath = deps.scriptPath ?? process.argv[1];
  const checkExists = deps.existsSync ?? existsSync;
  const pm = detectPackageManager(execPath, scriptPath, platform, checkExists);

  return {
    bociVersion,
    referenceVersion,
    referenceSdkVersion,
    platform,
    arch,
    packageManager: pm?.manager ?? null,
  };
}

/** Format `BociInfo` as aligned human-readable lines. */
export function formatBociInfoText(info: BociInfo): string {
  const rows: [string, string][] = [
    ["boci", info.bociVersion],
    ["Reference OCI CLI", info.referenceVersion],
    ["Reference OCI SDK", info.referenceSdkVersion],
    ["Platform", info.platform],
    ["Architecture", info.arch],
    ["Package manager", info.packageManager ?? "none"],
  ];
  const labelWidth = Math.max(...rows.map(([label]) => label.length)) + 1;
  return `${rows
    .map(([label, value]) => `${`${label}:`.padEnd(labelWidth)}  ${value}`)
    .join("\n")}\n`;
}

/** Run the offline `boci info` extension command. */
export async function runInfo(
  io: Invocation,
  args: string[],
  helpRequested: boolean,
  deps: InfoDeps = {},
): Promise<never> {
  if (helpRequested) {
    io.out(`${commandHelp("oci info", INFO_HELP_DOC, helpWidth(io))}\n`);
    throw new Exit(0);
  }
  const asJson = args.includes("--json");
  const unknown = args.filter((a) => a !== "--json");
  if (unknown.length > 0) {
    io.err(
      `Usage: oci info [OPTIONS]\n\nError: No such option/argument: ${unknown[0]}\n`,
    );
    throw new Exit(2);
  }

  const info = collectBociInfo(deps);
  if (asJson) {
    io.out(`${JSON.stringify(info, null, 2)}\n`);
  } else {
    io.out(formatBociInfoText(info));
  }
  throw new Exit(0);
}
