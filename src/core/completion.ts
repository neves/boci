import type { Invocation } from "../lib/io.ts";
import type { TypedParam } from "./convert.ts";
import {
  type Rc,
  RC_DEFAULT_LOCATION,
  applyParamAliases,
  effectiveAliases,
  loadRc,
} from "./rc.ts";
import { EXTENSION_HANDLERS } from "./registry.ts";
import {
  type HelpDoc,
  type Index,
  type ServiceSpec,
  type SpecNode,
  type TreeNode,
  loadIndex,
  loadService,
  serviceTree,
} from "./spec.ts";

export type CompletionItem = {
  value: string;
  help: string;
};

export type CompletionDeps = {
  loadIndex?: () => Promise<Index>;
  loadService?: (name: string) => Promise<ServiceSpec>;
  loadRc?: (value: string, env: Invocation["env"], cwd: string) => Rc;
};

const EXTENSION_DESCRIPTIONS: Record<string, string> = {
  completion:
    "Generate shell completion scripts for bash, zsh, fish, and PowerShell.",
  update: "Update boci to the latest release.",
};

const NON_SERVICE_DESCRIPTIONS: Record<string, string> = {
  profile: "Manage OCI CLI profiles.",
  "raw-request": "Send a raw signed HTTP request to an OCI endpoint.",
  session: "Manage token-based CLI sessions.",
  setup: "Configure OCI CLI settings, keys, and autocomplete.",
};

const SHELL_CHOICES = ["bash", "zsh", "fish", "powershell"];

const COMPLETION_EXTENSION_PARAMS: TypedParam[] = [
  {
    kind: "option",
    name: "shell",
    opts: ["-s", "--shell"],
    secondaryOpts: [],
    type: "choice",
    typeClass: "click.types.Choice",
    multiple: false,
    count: false,
    nargs: 1,
    isFlag: false,
    choices: SHELL_CHOICES,
    caseSensitive: false,
  },
  {
    kind: "option",
    name: "help",
    opts: ["-?", "-h", "--help"],
    secondaryOpts: [],
    type: "boolean",
    typeClass: "click.types.BoolParamType",
    multiple: false,
    count: false,
    nargs: 1,
    isFlag: true,
    isBoolFlag: true,
  },
];

const UPDATE_EXTENSION_PARAMS: TypedParam[] = [
  {
    kind: "option",
    name: "check",
    opts: ["--check"],
    secondaryOpts: [],
    type: "boolean",
    typeClass: "click.types.BoolParamType",
    multiple: false,
    count: false,
    nargs: 1,
    isFlag: true,
    isBoolFlag: true,
  },
  {
    kind: "option",
    name: "help",
    opts: ["-?", "-h", "--help"],
    secondaryOpts: [],
    type: "boolean",
    typeClass: "click.types.BoolParamType",
    multiple: false,
    count: false,
    nargs: 1,
    isFlag: true,
    isBoolFlag: true,
  },
];

const EXTENSION_OPTION_HELP: Record<string, Record<string, string>> = {
  completion: {
    "-s": "Target shell (bash, zsh, fish, powershell).",
    "--shell": "Target shell (bash, zsh, fish, powershell).",
    "-?": "Show this message and exit.",
    "-h": "Show this message and exit.",
    "--help": "Show this message and exit.",
  },
  update: {
    "--check": "Check for updates without installing.",
    "-?": "Show this message and exit.",
    "-h": "Show this message and exit.",
    "--help": "Show this message and exit.",
  },
};

/**
 * Splits a shell command line into tokens, respecting single quotes,
 * double quotes, and backslash escapes without failing on unclosed quotes.
 */
export function splitArgString(input: string): string[] {
  const words: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === undefined) break;

    if (escaped) {
      current += ch;
      inToken = true;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      inToken = true;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        const next = input[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          escaped = true;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      inToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        words.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (inToken) words.push(current);
  return words;
}

/** Normalizes help text to a concise single line safe for shell completion menus. */
function sanitizeHelp(raw: string | undefined): string {
  if (!raw) return "";
  const firstParagraph = raw.split(/\r?\n\s*\r?\n/)[0] ?? "";
  const singleLine = firstParagraph
    .replace(/[\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (singleLine.length <= 100) return singleLine;
  return `${singleLine.slice(0, 97).trimEnd()}...`;
}

function optionTakesValue(param: TypedParam): boolean {
  if (param.flagNeedsValue) return true;
  if (param.isFlag) return false;
  return param.nargs !== 0;
}

function isValidRootCommand(index: Index, name: string): boolean {
  if (index.nonServiceCommands.includes(name)) return true;
  return (
    Object.prototype.hasOwnProperty.call(index.services, name) &&
    !index.servicesWithoutCommands.includes(name)
  );
}

function extractCliRcFile(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === "--") break;
    if (tok === "--cli-rc-file" || tok === "--defaults-file") {
      return args[i + 1];
    }
    if (tok?.startsWith("--cli-rc-file=")) {
      return tok.slice("--cli-rc-file=".length);
    }
    if (tok?.startsWith("--defaults-file=")) {
      return tok.slice("--defaults-file=".length);
    }
  }
  return undefined;
}

function safeLoadRc(
  loader: (value: string, env: Invocation["env"], cwd: string) => Rc,
  args: string[],
  io: Invocation,
): Rc {
  const empty: Rc = {
    path: RC_DEFAULT_LOCATION,
    parsed: null,
    settings: {},
    cannedQueries: {},
    globalCommandAliases: {},
    commandSequenceAliases: {},
    parameterAliases: {},
  };
  try {
    return loader(
      extractCliRcFile(args) ?? RC_DEFAULT_LOCATION,
      io.env,
      io.cwd,
    );
  } catch {
    return empty;
  }
}

function buildOptionHelpMap(doc: HelpDoc | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!doc) return map;
  for (const [term, desc] of doc.records) {
    const cleanDesc = sanitizeHelp(desc);
    const optTokens = term.split(/[\s,/]+/).filter((t) => t.startsWith("-"));
    for (const opt of optTokens) {
      if (!map.has(opt)) map.set(opt, cleanDesc);
    }
  }
  return map;
}

function findOptionParam(
  token: string,
  paramGroups: TypedParam[][],
): TypedParam | null {
  for (const params of paramGroups) {
    for (const param of params) {
      if (param.hidden) continue;
      if (param.opts.includes(token) || param.secondaryOpts.includes(token)) {
        return param;
      }
    }
  }
  return null;
}

function completeChoices(
  param: TypedParam,
  prefix: string,
  valuePrefix = "",
): CompletionItem[] {
  const choices = param.choices;
  if (!choices || choices.length === 0) return [];
  const caseInsensitive = param.caseSensitive === false;
  const needle = caseInsensitive ? prefix.toLowerCase() : prefix;
  const items: CompletionItem[] = [];
  for (const choice of choices) {
    const hay = caseInsensitive ? choice.toLowerCase() : choice;
    if (hay.startsWith(needle)) {
      items.push({ value: `${valuePrefix}${choice}`, help: "" });
    }
  }
  return items;
}

function collectOptionCandidates(
  incomplete: string,
  paramGroups: { params: TypedParam[]; helpMap: Map<string, string> }[],
): CompletionItem[] {
  const eq = incomplete.indexOf("=");
  if (eq > 0) {
    const optName = incomplete.slice(0, eq);
    const valPrefix = incomplete.slice(eq + 1);
    const matched = findOptionParam(
      optName,
      paramGroups.map((g) => g.params),
    );
    if (!matched) return [];
    return completeChoices(matched, valPrefix, `${optName}=`);
  }

  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const { params, helpMap } of paramGroups) {
    for (const param of params) {
      if (param.hidden) continue;
      const canonicalHelp =
        param.opts.map((o) => helpMap.get(o)).find((h) => h) ?? "";
      for (const opt of [...param.opts, ...param.secondaryOpts]) {
        if (!opt.startsWith(incomplete) || seen.has(opt)) continue;
        seen.add(opt);
        items.push({ value: opt, help: helpMap.get(opt) ?? canonicalHelp });
      }
    }
  }
  items.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return items;
}

function resolveCommandAlias(
  rc: Rc,
  chain: string,
  name: string,
  exists: (candidate: string) => boolean,
): string | undefined {
  if (exists(name)) return name;
  const sequenceTarget = rc.commandSequenceAliases[chain]?.[name];
  if (sequenceTarget !== undefined && exists(sequenceTarget)) {
    return sequenceTarget;
  }
  const globalTarget = rc.globalCommandAliases[name];
  if (globalTarget !== undefined && exists(globalTarget)) {
    return globalTarget;
  }
  return undefined;
}

function collectAliasedParams(
  params: TypedParam[] | undefined,
  aliases: Record<string, string[]>,
  hasAliases: boolean,
): TypedParam[] {
  if (!params || params.length === 0) return [];
  if (!hasAliases) return params;
  return applyParamAliases(params, aliases).params;
}

function nodeDescription(node: SpecNode | undefined): string {
  if (!node) return "";
  return sanitizeHelp(node.shortHelp ?? node.helpDoc.shortHelp ?? node.help);
}

/**
 * Resolves completion candidates for a parsed command line.
 * Loads only spec/index.json at root level and at most one service spec lazily.
 */
export async function completeCommandLine(
  io: Invocation,
  args: string[],
  incomplete: string,
  deps: CompletionDeps = {},
): Promise<CompletionItem[]> {
  const index = await (deps.loadIndex ?? loadIndex)();
  const rc = safeLoadRc(deps.loadRc ?? loadRc, args, io);
  const aliases = effectiveAliases(rc);
  const hasAliases = Object.values(aliases).some((a) => a.length > 0);
  const globalParams = collectAliasedParams(
    index.globalParams,
    aliases,
    hasAliases,
  );
  const globalHelpMap = buildOptionHelpMap(index.rootHelpDoc);

  let extensionName: string | null = null;
  let spec: ServiceSpec | null = null;
  let treeNode: TreeNode | null = null;
  let canonPath: string[] = [];
  let leafCommand: ServiceSpec["commands"][string] | null = null;
  let pendingOption: TypedParam | null = null;
  let endOfOptions = false;

  const activeParamGroups = (): {
    params: TypedParam[];
    helpMap: Map<string, string>;
  }[] => {
    if (extensionName === "completion") {
      return [
        {
          params: COMPLETION_EXTENSION_PARAMS,
          helpMap: new Map(
            Object.entries(EXTENSION_OPTION_HELP.completion ?? {}),
          ),
        },
      ];
    }
    if (extensionName === "update") {
      return [
        {
          params: UPDATE_EXTENSION_PARAMS,
          helpMap: new Map(Object.entries(EXTENSION_OPTION_HELP.update ?? {})),
        },
      ];
    }
    const groups: { params: TypedParam[]; helpMap: Map<string, string> }[] = [];
    if (leafCommand) {
      groups.push({
        params: collectAliasedParams(leafCommand.params, aliases, hasAliases),
        helpMap: buildOptionHelpMap(leafCommand.helpDoc),
      });
    } else if (spec) {
      const subKey = canonPath.slice(1).join(" ");
      const groupNode = subKey ? spec.groups[subKey] : spec.top;
      if (groupNode) {
        groups.push({
          params: collectAliasedParams(groupNode.params, aliases, hasAliases),
          helpMap: buildOptionHelpMap(groupNode.helpDoc),
        });
      }
    }
    groups.push({ params: globalParams, helpMap: globalHelpMap });
    return groups;
  };

  for (const tok of args) {
    if (pendingOption !== null) {
      pendingOption = null;
      continue;
    }

    if (!endOfOptions && tok === "--") {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions && tok.startsWith("-") && tok.length > 1) {
      if (tok.includes("=")) continue;
      const param = findOptionParam(
        tok,
        activeParamGroups().map((g) => g.params),
      );
      if (param && optionTakesValue(param)) {
        pendingOption = param;
      }
      continue;
    }

    if (spec === null && extensionName === null) {
      if (EXTENSION_HANDLERS.has(tok)) {
        extensionName = tok;
        continue;
      }
      const target = resolveCommandAlias(rc, "oci", tok, (n) =>
        isValidRootCommand(index, n),
      );
      if (!target) return [];
      spec = await (deps.loadService ?? loadService)(target);
      treeNode = serviceTree(spec);
      canonPath = [target];
      if (spec.commands[""]) {
        leafCommand = spec.commands[""];
      }
      continue;
    }

    if (spec !== null && treeNode?.commands && !leafCommand) {
      const children: Record<string, TreeNode> = treeNode.commands;
      const target = resolveCommandAlias(rc, canonPath.join(" "), tok, (n) =>
        Object.prototype.hasOwnProperty.call(children, n),
      );
      if (!target) return [];
      const nextNode: TreeNode | undefined = children[target];
      if (!nextNode) return [];
      treeNode = nextNode;
      canonPath.push(target);
      if (!nextNode.commands) {
        const subKey = canonPath.slice(1).join(" ");
        leafCommand = spec.commands[subKey] ?? null;
      }
    }
  }

  if (pendingOption !== null) {
    return completeChoices(pendingOption, incomplete);
  }

  if (!endOfOptions && incomplete.startsWith("-")) {
    return collectOptionCandidates(incomplete, activeParamGroups());
  }

  if (extensionName === "completion") {
    return SHELL_CHOICES.filter((s) => s.startsWith(incomplete)).map((s) => ({
      value: s,
      help: `Generate ${s} completion script`,
    }));
  }

  if (extensionName !== null || leafCommand !== null) {
    return [];
  }

  if (spec === null) {
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    const add = (value: string, help: string) => {
      if (!value.startsWith(incomplete) || seen.has(value)) return;
      seen.add(value);
      items.push({ value, help: sanitizeHelp(help) });
    };

    const excluded = new Set(index.servicesWithoutCommands);
    for (const [svc, info] of Object.entries(index.services)) {
      if (excluded.has(svc)) continue;
      add(svc, info.title);
    }
    for (const cmd of index.nonServiceCommands) {
      add(cmd, NON_SERVICE_DESCRIPTIONS[cmd] ?? "");
    }
    for (const ext of EXTENSION_HANDLERS.keys()) {
      add(ext, EXTENSION_DESCRIPTIONS[ext] ?? "");
    }
    const rootSeq = rc.commandSequenceAliases.oci ?? {};
    for (const [alias, target] of [
      ...Object.entries(rootSeq),
      ...Object.entries(rc.globalCommandAliases),
    ]) {
      if (
        isValidRootCommand(index, target) &&
        !isValidRootCommand(index, alias)
      ) {
        add(alias, `Alias for ${target}`);
      }
    }

    items.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    return items;
  }

  if (!treeNode?.commands) return [];

  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const prefix = canonPath.slice(1);
  const add = (value: string, help: string) => {
    if (!value.startsWith(incomplete) || seen.has(value)) return;
    seen.add(value);
    items.push({ value, help: sanitizeHelp(help) });
  };

  for (const child of Object.values(treeNode.commands)) {
    if (child.hidden) continue;
    const childKey = [...prefix, child.name].join(" ");
    const childSpec = spec.groups[childKey] ?? spec.commands[childKey];
    if (childSpec?.hidden) continue;
    add(child.name, nodeDescription(childSpec));
  }

  const chainKey = canonPath.join(" ");
  const seqAliases = rc.commandSequenceAliases[chainKey] ?? {};
  for (const [alias, target] of [
    ...Object.entries(seqAliases),
    ...Object.entries(rc.globalCommandAliases),
  ]) {
    const targetNode = treeNode.commands[target];
    if (!targetNode || targetNode.hidden) continue;
    if (Object.prototype.hasOwnProperty.call(treeNode.commands, alias))
      continue;
    const targetKey = [...prefix, target].join(" ");
    const targetSpec = spec.groups[targetKey] ?? spec.commands[targetKey];
    if (targetSpec?.hidden) continue;
    add(alias, `Alias for ${target}`);
  }

  items.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return items;
}

/** Formats completion candidates for the requested shell completion protocol. */
export function formatCompletions(
  mode: string,
  items: CompletionItem[],
): string {
  if (items.length === 0) return "";
  const normalized = mode.trim().toLowerCase();
  const withDescriptions =
    normalized === "zsh_complete" ||
    normalized === "complete_zsh" ||
    normalized === "fish_complete" ||
    normalized === "complete_fish" ||
    normalized === "powershell_complete" ||
    normalized === "complete_powershell";

  if (!withDescriptions) {
    return `${items.map((i) => i.value).join("\n")}\n`;
  }
  return `${items
    .map((i) => (i.help ? `${i.value}\t${i.help}` : i.value))
    .join("\n")}\n`;
}

/** Handles `_OCI_COMPLETE` runtime completion requests and writes candidates to stdout. */
export async function handleCompletion(
  io: Invocation,
  deps: CompletionDeps = {},
): Promise<void> {
  const mode = io.env._OCI_COMPLETE ?? "complete";
  const rawWords = io.env.COMP_WORDS ?? "";
  const words = splitArgString(rawWords);

  const rawCword = io.env.COMP_CWORD;
  let cword = words.length;
  if (rawCword !== undefined && rawCword.trim() !== "") {
    const parsed = Number.parseInt(rawCword, 10);
    if (!Number.isNaN(parsed)) {
      cword = Math.max(0, parsed);
    }
  }

  if (cword === 0) return;

  const args = words.slice(1, cword);
  const incomplete = cword < words.length ? (words[cword] ?? "") : "";
  const items = await completeCommandLine(io, args, incomplete, deps);
  const output = formatCompletions(mode, items);
  if (output) io.out(output);
}
