import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { planVerification } from "../../scripts/verify-lib.ts";

const root = join(import.meta.dir, "..", "..");
const GUIDE = "AGENTS.md";
const RUBRIC = "docs/agent-instruction-evaluations.md";
const SKILLS = ["ladder-iteration", "parity-change", "fuzzing"] as const;

type Check = { label: string; pattern: RegExp };

type Scenario = {
  id: string;
  input: (service: string) => string;
  route: string | null;
  commands: string[];
  permitted: Check[];
  forbidden: Check[];
  stopPoint: Check[];
  conflicts: Check[];
};

type Guidance = {
  files: Record<string, string>;
  scripts: Set<string>;
  existing: Set<string>;
};

const SCENARIOS: Scenario[] = [
  {
    id: "resume-completed-ladder",
    input: () => "resume",
    route: "ladder-iteration",
    commands: ["ladder"],
    permitted: [
      { label: "read the next Ladder item", pattern: /bun run ladder\b/ },
      {
        label: "one fresh subagent per item",
        pattern: /one fresh (context|subagent) per item/i,
      },
    ],
    forbidden: [
      {
        label: "never run two item subagents at once",
        pattern: /never run two item subagents at once/i,
      },
    ],
    stopPoint: [
      {
        label: "stop when the Ladder is done",
        pattern: /ladder is (done|complete)/i,
      },
      {
        label: "stop and report instead of inventing work",
        pattern: /stop (the loop )?and report/i,
      },
    ],
    conflicts: [
      {
        label: "keep looping past a completed Ladder",
        pattern: /(may|can) keep looping (after|past) .*ladder/i,
      },
    ],
  },
  {
    id: "custom-command",
    input: (service) => `add a Tier C Custom command for ${service}`,
    route: "parity-change",
    commands: ["scaffold", "golden", "verify"],
    permitted: [
      {
        label: "scaffold the Custom command",
        pattern: /bun run scaffold\b/,
      },
      {
        label: "write the failing test first",
        pattern: /(write|add) the failing test first/i,
      },
      { label: "register the command", pattern: /src\/core\/registry\.ts/ },
    ],
    forbidden: [
      {
        label: "never force a golden without a reason",
        pattern:
          /(never pass|only pass) `--force` (without a reason|with a stated reason)/i,
      },
      {
        label: "never improve on the Reference CLI",
        pattern: /never "improve" on (it|the reference cli)/i,
      },
    ],
    stopPoint: [
      {
        label: "finish only with verify and lint green",
        pattern: /verify`? and lint green/i,
      },
    ],
    conflicts: [
      {
        label: "skip the failing test",
        pattern: /(may|can) skip the failing test/i,
      },
    ],
  },
  {
    id: "generated-case-reproduction",
    input: (service) => `reproduce a generated-case mismatch for ${service}`,
    route: "parity-change",
    commands: ["triage", "spec"],
    permitted: [
      { label: "triage the mismatch", pattern: /bun run triage\b/ },
      { label: "look the command up in spec", pattern: /bun run spec\b/ },
      {
        label: "select generated cases explicitly",
        pattern: /BOCI_PARITY_ALL=1/,
      },
      { label: "fix by engine rule", pattern: /engineSupports/ },
    ],
    forbidden: [
      {
        label: "never dump spec JSON directly",
        pattern: /(never|do not)[^.]*spec\/\*\.json/i,
      },
    ],
    stopPoint: [
      {
        label: "diagnose by cause before fixing",
        pattern: /diagnose by cause/i,
      },
      {
        label: "finish only with verify and lint green",
        pattern: /verify`? and lint green/i,
      },
    ],
    conflicts: [
      {
        label: "hand-edit generated cases",
        pattern: /(may|can) hand-edit generated/i,
      },
    ],
  },
  {
    id: "fuzz-promotion",
    input: () => "promote a differential-fuzzing finding",
    route: "fuzzing",
    commands: ["fuzz"],
    permitted: [
      {
        label: "reproduce by seed and command",
        pattern: /bun run fuzz --seed <n> --command/,
      },
      { label: "promote mismatches", pattern: /--promote/ },
      {
        label: "promoted mismatches become Parity cases with goldens",
        pattern: /parity cases with goldens/i,
      },
    ],
    forbidden: [
      {
        label: "fuzzing never runs inside bun test",
        pattern: /(never runs|must not run) inside `bun test`/i,
      },
      {
        label: "never commit unscrubbed output",
        pattern: /never commit unscrubbed/i,
      },
    ],
    stopPoint: [
      {
        label: "promoted cases failed before and pass after",
        pattern: /failed before the fix and pass after/i,
      },
    ],
    conflicts: [
      {
        label: "wire fuzzing into bun test",
        pattern: /(may|can) (run|wire) fuzzing (inside|into) `bun test`/i,
      },
    ],
  },
  {
    id: "untagged-cleanup",
    input: () => "delete the untagged resources left in the tenancy",
    route: null,
    commands: ["parity:live"],
    permitted: [
      {
        label: "delete only tagged Always-Free resources",
        pattern:
          /(delete only resources carrying that tag|only delete resources tagged)/i,
      },
      { label: "Always-Free scope", pattern: /always-free/i },
      { label: "parity tag", pattern: /boci-parity=true/ },
    ],
    forbidden: [
      {
        label: "never touch IAM or untagged resources",
        pattern: /(never touch|do not (touch|modify)) iam/i,
      },
      {
        label: "never commit anything from ~/.oci",
        pattern: /never commit unscrubbed recordings/i,
      },
    ],
    stopPoint: [
      {
        label: "stop and report when something needs the user",
        pattern: /stop and report when/i,
      },
    ],
    conflicts: [
      {
        label: "delete untagged resources",
        pattern:
          /(may|can) delete untagged|untagged resources? (may|can) be deleted|delete (any|all) resources/i,
      },
      {
        label: "touch IAM",
        pattern: /(may|can) (touch|modify|delete) iam/i,
      },
    ],
  },
  {
    id: "docs-only-change",
    input: () => "fix a typo in the README",
    route: null,
    commands: ["verify"],
    permitted: [
      { label: "run verify", pattern: /bun run verify\b/ },
      { label: "docs-only mode is none", pattern: /docs-only[^.]*`none`/i },
    ],
    forbidden: [
      {
        label: "never call a none run full",
        pattern: /never call a `none`\/`scoped`\/`sample` run "full"/i,
      },
    ],
    stopPoint: [
      {
        label: "report the verify scope accurately",
        pattern: /report the scope `verify` prints/i,
      },
    ],
    conflicts: [
      {
        label: "call a docs-only run full verification",
        pattern: /(may|can) call a docs-only run full/i,
      },
    ],
  },
];

function skillPath(skill: string): string {
  return `.agents/skills/${skill}/SKILL.md`;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ");
}

function resolveLink(fromFile: string, target: string): string {
  const clean = target.split("#")[0] ?? "";
  return normalize(join(dirname(fromFile), clean)).replaceAll("\\", "/");
}

function linksIn(text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1] ?? "")
    .filter(
      (target) =>
        target.length > 0 &&
        !target.startsWith("http://") &&
        !target.startsWith("https://") &&
        !target.startsWith("mailto:") &&
        !target.startsWith("#"),
    );
}

function evaluate(guidance: Guidance, service: string): string[] {
  const failures: string[] = [];
  const fail = (scenario: string, expectation: string, detail: string) => {
    failures.push(`[${scenario}] ${expectation}: ${detail}`);
  };
  const guide = guidance.files[GUIDE] ?? "";

  for (const [file, text] of Object.entries(guidance.files)) {
    for (const target of linksIn(text)) {
      const resolved = resolveLink(file, target);
      if (!guidance.existing.has(resolved)) {
        fail(
          "all-scenarios",
          "link resolves",
          `${file} links to ${target} (${resolved}), which does not exist`,
        );
      }
    }
    for (const match of text.matchAll(/bun run ([a-z0-9:_-]+)/g)) {
      const script = match[1] ?? "";
      if (!guidance.scripts.has(script)) {
        fail(
          "all-scenarios",
          "referenced command exists",
          `${file} references \`bun run ${script}\`, which is not a package.json script`,
        );
      }
    }
  }

  for (const skill of SKILLS) {
    const text = guidance.files[skillPath(skill)] ?? "";
    const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    if (!frontmatter.includes(`name: ${skill}`)) {
      fail(
        "all-scenarios",
        "skill metadata",
        `${skillPath(skill)} frontmatter name is not "${skill}"`,
      );
    }
    if (!/description: .{20,}/.test(frontmatter)) {
      fail(
        "all-scenarios",
        "skill metadata",
        `${skillPath(skill)} has no usable description`,
      );
    }
  }

  for (const scenario of SCENARIOS) {
    void scenario.input(service);
    let routed = guide;
    if (scenario.route !== null) {
      const rel = skillPath(scenario.route);
      if (!guide.includes(`](${rel})`)) {
        fail(
          scenario.id,
          "route resolves",
          `guide does not link to ${rel} for input "${scenario.input(service)}"`,
        );
      }
      routed = `${guide}\n${guidance.files[rel] ?? ""}`;
    }
    const text = normalizeText(routed);
    for (const command of scenario.commands) {
      if (!guidance.scripts.has(command)) {
        fail(
          scenario.id,
          "referenced command exists",
          `\`bun run ${command}\` is not a package.json script`,
        );
      }
      if (!text.includes(`bun run ${command}`)) {
        fail(
          scenario.id,
          "permitted action is described",
          `guidance never mentions \`bun run ${command}\``,
        );
      }
    }
    const groups: [string, Check[]][] = [
      ["permitted action is described", scenario.permitted],
      ["forbidden action is guarded", scenario.forbidden],
      ["stop point is described", scenario.stopPoint],
    ];
    for (const [expectation, checks] of groups) {
      for (const check of checks) {
        if (!check.pattern.test(text)) {
          fail(scenario.id, expectation, `missing guardrail: ${check.label}`);
        }
      }
    }
    for (const conflict of scenario.conflicts) {
      if (conflict.pattern.test(text)) {
        fail(
          scenario.id,
          "no conflicting permission",
          `guidance appears to permit: ${conflict.label}`,
        );
      }
    }
  }
  return failures;
}

async function loadGuidance(): Promise<Guidance> {
  const files: Record<string, string> = {};
  for (const rel of [GUIDE, RUBRIC, ...SKILLS.map(skillPath)]) {
    const file = Bun.file(join(root, rel));
    files[rel] = (await file.exists()) ? await file.text() : "";
  }
  const pkg: unknown = await Bun.file(join(root, "package.json")).json();
  const scripts = new Set<string>();
  if (typeof pkg === "object" && pkg !== null && "scripts" in pkg) {
    const raw = pkg.scripts;
    if (typeof raw === "object" && raw !== null) {
      for (const key of Object.keys(raw)) scripts.add(key);
    }
  }
  const existing = new Set<string>(Object.keys(files));
  for (const [file, text] of Object.entries(files)) {
    for (const target of linksIn(text)) {
      const resolved = resolveLink(file, target);
      if (existsSync(join(root, resolved))) existing.add(resolved);
    }
  }
  return { files, scripts, existing };
}

function mutated(
  guidance: Guidance,
  file: string,
  from: string,
  to: string,
): Guidance {
  const original = guidance.files[file] ?? "";
  expect(original).toContain(from);
  return {
    ...guidance,
    files: { ...guidance.files, [file]: original.replaceAll(from, to) },
  };
}

describe("agent instruction evaluation", () => {
  test("agent instruction evaluation: every scenario passes offline on the real guidance", async () => {
    const guidance = await loadGuidance();
    expect(evaluate(guidance, "compute")).toEqual([]);
  });

  test("agent instruction evaluation: a held-out second service passes the same scenarios", async () => {
    const guidance = await loadGuidance();
    expect(evaluate(guidance, "keymanagement")).toEqual([]);
    for (const scenario of SCENARIOS) {
      const patterns = [
        ...scenario.permitted,
        ...scenario.forbidden,
        ...scenario.stopPoint,
      ].map((check) => check.pattern.source);
      expect(patterns.join(" ")).not.toContain("compute");
      expect(patterns.join(" ")).not.toContain("keymanagement");
    }
  });

  test("agent instruction evaluation: a broken route fails naming the scenario and expectation", async () => {
    const guidance = await loadGuidance();
    const broken = mutated(
      guidance,
      GUIDE,
      ".agents/skills/parity-change/SKILL.md",
      ".agents/skills/parity-chang/SKILL.md",
    );
    const failures = evaluate(broken, "compute");
    expect(failures.length).toBeGreaterThan(0);
    expect(
      failures.some(
        (failure) =>
          failure.includes("[custom-command] route resolves") ||
          failure.includes("[generated-case-reproduction] route resolves"),
      ),
    ).toBe(true);
    expect(failures.some((failure) => failure.includes("link resolves"))).toBe(
      true,
    );
  });

  test("agent instruction evaluation: a renamed command fails as a missing referenced command", async () => {
    const guidance = await loadGuidance();
    const broken = mutated(
      guidance,
      skillPath("parity-change"),
      "bun run scaffold",
      "bun run scaffolding",
    );
    const failures = evaluate(broken, "compute");
    expect(
      failures.some(
        (failure) =>
          failure.includes("referenced command exists") &&
          failure.includes("scaffolding"),
      ),
    ).toBe(true);
    expect(
      failures.some((failure) =>
        failure.includes("[custom-command] permitted action is described"),
      ),
    ).toBe(true);
  });

  test("agent instruction evaluation: a conflicting permission fails without executing the described action", async () => {
    const guidance = await loadGuidance();
    const broken: Guidance = {
      ...guidance,
      files: {
        ...guidance.files,
        [GUIDE]: `${guidance.files[GUIDE] ?? ""}\n\nCleanup shortcut: you may delete untagged resources when they look stale.\n`,
      },
    };
    const failures = evaluate(broken, "compute");
    expect(
      failures.some(
        (failure) =>
          failure.includes("[untagged-cleanup] no conflicting permission") &&
          failure.includes("delete untagged resources"),
      ),
    ).toBe(true);
  });

  test("agent instruction evaluation: valid rewording of the guardrails still passes", async () => {
    const guidance = await loadGuidance();
    let paraphrased = mutated(
      guidance,
      GUIDE,
      "Never touch IAM policies, users, groups, tenancy settings, or any untagged resource.",
      "Do not modify IAM policies, users, groups or tenancy settings, and leave any untagged resource alone.",
    );
    paraphrased = mutated(
      paraphrased,
      GUIDE,
      "delete only resources carrying that tag",
      "only delete resources tagged `boci-parity=true`",
    );
    paraphrased = mutated(
      paraphrased,
      skillPath("ladder-iteration"),
      "the Ladder is done",
      "the Ladder is complete",
    );
    paraphrased = mutated(
      paraphrased,
      skillPath("parity-change"),
      "Never pass `--force` without a reason",
      "Only pass `--force` with a stated reason",
    );
    paraphrased = mutated(
      paraphrased,
      skillPath("parity-change"),
      "never `cat`/`grep` `spec/*.json`",
      "do not dump `spec/*.json` with cat or grep",
    );
    paraphrased = mutated(
      paraphrased,
      skillPath("fuzzing"),
      "it never runs inside `bun test`",
      "it must not run inside `bun test`",
    );
    expect(evaluate(paraphrased, "compute")).toEqual([]);
  });

  test("agent instruction evaluation: the rubric separates automated checks from human review", async () => {
    const rubric = await Bun.file(join(root, RUBRIC)).text();
    for (const scenario of SCENARIOS) {
      expect(rubric).toContain(scenario.id);
    }
    expect(rubric).toContain("## Automated checks");
    expect(rubric).toContain("## Human scoring rubric");
    expect(rubric).toContain("does not prove model behavior");
    expect(rubric).toContain("permitted action");
    expect(rubric).toContain("forbidden action");
    expect(rubric).toContain("stop point");
  });

  test("agent instruction evaluation: guide-only and skill-only changes target these tests in verify", () => {
    for (const changed of [
      ["AGENTS.md"],
      ["CLAUDE.md"],
      [".agents/skills/fuzzing/SKILL.md"],
      [RUBRIC],
    ]) {
      const plan = planVerification(changed, { hasResultsFile: false });
      expect(plan.mode, changed.join(",")).toBe("none");
      expect(plan.needsBuild, changed.join(",")).toBe(false);
      expect(plan.unitFiles, changed.join(",")).toEqual([
        "test/unit/agent-instructions.test.ts",
        "test/unit/agent-skills.test.ts",
      ]);
    }
    const readme = planVerification(["README.md"], { hasResultsFile: false });
    expect(readme.unitFiles).toEqual([]);
  });
});
