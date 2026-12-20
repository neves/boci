import { describe, expect, test } from "bun:test";
import { lstatSync, readlinkSync } from "node:fs";
import { planVerification } from "../../scripts/verify-lib.ts";

const root = `${import.meta.dir}/../..`;
const SKILLS = ["ladder-iteration", "parity-change", "fuzzing"] as const;

async function read(rel: string): Promise<string> {
  return Bun.file(`${root}/${rel}`).text();
}

describe("agent guide and on-demand skills", () => {
  test("default guide is shorter and keeps every essential restriction visible", async () => {
    const agents = await read("AGENTS.md");
    expect(new TextEncoder().encode(agents).length).toBeLessThan(6_500);
    for (const required of [
      "oci-cli==3.98.0",
      "uv tool install --python 3.12 oci-cli==3.98.0",
      "GLOSSARY.md",
      "docs/adr/",
      "No runtime dependencies except a JMESPath library",
      "No OCI SDK",
      "src/lib/",
      "src/utils/",
      "BOCI_LIVE=1",
      "bun run parity:live",
      "Always-Free",
      "boci-parity-*",
      "boci-parity=true",
      "Never touch IAM",
      "Never commit unscrubbed Recordings",
      "~/.oci",
      "bun run verify --full",
      "bun run test:dist",
      "BOCI_PARITY_SPAWN=all",
      "BOCI_PARITY_ALL=1",
      "scoped",
      "sample",
      "mise exec -- bun lint --max-warnings=0",
      '"resume"',
      "one fresh subagent per item",
      "Never run two item subagents at once",
      "previously verified Parity test goes red",
      "something needs the user",
    ]) {
      expect(agents).toContain(required);
    }
    for (const moved of [
      "bun run scaffold",
      "bun run golden",
      "bun run fuzz",
    ]) {
      expect(agents).not.toContain(moved);
    }
  });

  test("each prompt routes via a relative link to a versioned skill with valid frontmatter", async () => {
    const agents = await read("AGENTS.md");
    for (const skill of SKILLS) {
      const rel = `.agents/skills/${skill}/SKILL.md`;
      expect(agents).toContain(`](${rel})`);
      const text = await read(rel);
      const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/);
      expect(frontmatter).not.toBeNull();
      expect(frontmatter?.[1]).toContain(`name: ${skill}`);
      expect(frontmatter?.[1]).toMatch(/description: .{20,}/);
      expect(text).toContain("## When to use");
      expect(text).toContain("## Steps");
      expect(text).toContain("## Done when");
      expect(text).toContain("## Never");
    }
    expect(lstatSync(`${root}/CLAUDE.md`).isSymbolicLink()).toBe(true);
    expect(readlinkSync(`${root}/CLAUDE.md`)).toBe("AGENTS.md");
  });

  test("resume prompt: ladder skill preserves delegation, split/stuck and push semantics", async () => {
    const skill = await read(".agents/skills/ladder-iteration/SKILL.md");
    for (const required of [
      "bun run ladder",
      "One fresh context per item",
      "same model",
      "Never run two item subagents at once",
      "Reply in ≤5 lines",
      "split it into smaller unticked items in PLAN.md",
      "bun run ladder tick",
      "bun run ladder stuck",
      "DIVERGENCES.md",
      "one feature per commit",
      "git push origin main",
      "don't force",
      "a second at most",
      "3 honest attempts",
    ]) {
      expect(skill).toContain(required);
    }
    expect(skill).not.toContain("bun run scaffold");
    expect(skill).not.toContain("bun run golden");
    expect(skill).not.toContain("bun run fuzz");
  });

  test("custom-command and generated-mismatch prompts: parity skill keeps scaffold, golden and triage", async () => {
    const skill = await read(".agents/skills/parity-change/SKILL.md");
    for (const required of [
      "bun run scaffold",
      "src/lib/custom-command.ts",
      "src/core/registry.ts",
      "test/parity/cases/",
      "bun run golden --filter",
      "Never pass `--force` without a reason",
      "--no-retry",
      "bun run triage",
      "bun run spec",
      "never `cat`/`grep` `spec/*.json`",
      "engineSupports",
      "IMPLEMENTED",
      "EXCLUDED",
      "generated-*.json",
      "BOCI_PARITY_ALL=1",
      "test/parity/golden/",
      "tools/extract/program.py",
      "src/core/program.ts",
    ]) {
      expect(skill).toContain(required);
    }
    expect(skill).not.toContain("bun run fuzz");
  });

  test("fuzz prompt: fuzzing skill keeps reproduce/promote and the offline boundary", async () => {
    const skill = await read(".agents/skills/fuzzing/SKILL.md");
    for (const required of [
      'bun run fuzz --seed <n> --command "<key>"',
      "--promote",
      "Parity cases with goldens",
      "never runs inside `bun test`",
      "Reference CLI",
    ]) {
      expect(skill).toContain(required);
    }
    expect(skill).not.toContain("bun run scaffold");
    expect(skill).not.toContain("bun run golden");
  });

  test("skill-only changes are docs-only for verify, with this test targeted", () => {
    const plan = planVerification(
      [".agents/skills/parity-change/SKILL.md", "AGENTS.md"],
      { hasResultsFile: false },
    );
    expect(plan.mode).toBe("none");
    expect(plan.needsBuild).toBe(false);
    expect(plan.allUnitTests).toBe(false);
    expect(plan.unitFiles).toEqual([
      "test/unit/agent-instructions.test.ts",
      "test/unit/agent-skills.test.ts",
    ]);
  });
});
