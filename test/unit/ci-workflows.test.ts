import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WORKFLOWS_DIR = join(import.meta.dir, "../../.github/workflows");

type WorkflowStep = {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
  if?: string;
  "continue-on-error"?: boolean | string;
};

type WorkflowPermissions = Record<string, string> | string;

type WorkflowJob = {
  needs?: string | string[];
  env?: Record<string, string>;
  permissions?: WorkflowPermissions;
  "timeout-minutes"?: number;
  "runs-on"?: string;
  if?: string;
  "continue-on-error"?: boolean | string;
  strategy?: {
    matrix?: {
      os?: string[];
    };
  };
  steps?: WorkflowStep[];
};

type Workflow = {
  name?: string;
  permissions?: WorkflowPermissions;
  on?: {
    push?: {
      branches?: string[];
      tags?: string[];
      paths?: string[];
      "paths-ignore"?: string[];
    };
    pull_request?: { paths?: string[]; "paths-ignore"?: string[] };
    workflow_dispatch?: unknown;
    pull_request_review?: { types: string[] };
  };
  jobs?: Record<string, WorkflowJob>;
};

const ALLOWED_JOB_WRITE_PERMISSIONS: Record<
  string,
  Record<string, string[]>
> = {
  "oci-update.yml": {
    detect: ["issues"],
  },
  "pages.yml": {
    "deploy-github-pages": ["id-token", "pages"],
  },
  "release.yml": {
    "build-and-release": ["attestations", "contents", "id-token"],
    "publish-npm": ["id-token"],
    "update-repo-manifests": ["contents"],
  },
};

function isPermissionMap(
  permissions: unknown,
): permissions is Record<string, string> {
  return (
    typeof permissions === "object" &&
    permissions !== null &&
    !Array.isArray(permissions)
  );
}

const MINIMUM_ACTION_MAJOR: Record<string, number> = {
  "actions/checkout": 5,
  "actions/setup-node": 5,
  "jdx/mise-action": 4,
  "softprops/action-gh-release": 3,
  "oven-sh/setup-bun": 2,
};

function parseWorkflow(filename: string): Workflow {
  const text = require("node:fs").readFileSync(
    join(WORKFLOWS_DIR, filename),
    "utf8",
  );
  return Bun.YAML.parse(text) as Workflow;
}

describe("GitHub Actions workflows", () => {
  test("OCI updates preserve generated data before editing and publishing", () => {
    const { generate, edit, publish } =
      parseWorkflow("oci-update.yml").jobs ?? {};
    expect(generate?.needs).toBe("detect");
    expect(edit?.needs).toEqual(["detect", "generate"]);
    expect(publish?.needs).toEqual(["detect", "edit"]);
    expect(publish?.env?.DATA_PR).toContain("needs.detect.outputs.data_pr");
    expect(publish?.if).toContain('"resume"');
    expect(generate?.["timeout-minutes"]).toBe(45);
    expect(edit?.["timeout-minutes"]).toBe(90);

    const artifact = (job: WorkflowJob | undefined, action: string) =>
      job?.steps?.find((step) => step.uses?.startsWith(`actions/${action}@`));
    expect(artifact(generate, "upload-artifact")?.with?.name).toBe(
      "oci-prepared",
    );
    expect(artifact(edit, "download-artifact")?.with?.name).toBe(
      "oci-prepared",
    );
    expect(artifact(edit, "download-artifact")?.if).toContain("'prepare'");
    expect(edit?.if).toContain("needs.generate.result == 'success'");
    expect(artifact(edit, "upload-artifact")?.with?.name).toBe(
      "oci-update-patch",
    );
    expect(artifact(publish, "download-artifact")?.with?.name).toBe(
      "oci-update-patch",
    );
    const generation = generate?.steps?.map((step) => step.run).join("\n");
    expect(generation).toContain("tools/extract/endpoint_fixtures.py");
    expect(generation).toContain(
      "git add -A -- spec test/fixtures/endpoints.json",
    );
    const workflow = readFileSync(
      join(WORKFLOWS_DIR, "oci-update.yml"),
      "utf8",
    );
    expect(workflow).toContain("secrets.OCI_CLIPROXY_TOKEN");
    expect(workflow).not.toMatch(/FREEAI_API_KEY|OPENAI_API_KEY/);
    expect(generate?.env?.GH_TOKEN).toBeUndefined();
    expect(edit?.env?.GH_TOKEN).toBeUndefined();
    expect(publish?.env?.GH_TOKEN).toContain("secrets.OCI_UPDATE_TOKEN");
  });

  test("CodeRabbit submissions only repair the current same-repo OCI code PR", () => {
    const workflow = parseWorkflow("oci-update.yml");
    expect(workflow.on?.pull_request_review?.types).toEqual(["submitted"]);
    const gate = workflow.jobs?.detect?.if;
    expect(gate).toContain(
      "github.event.review.user.login == 'coderabbitai[bot]'",
    );
    expect(gate).toContain("head.repo.full_name == github.repository");
    expect(gate).toContain(
      "format('{0}-code', github.event.pull_request.base.ref)",
    );
    expect(gate).toContain(
      "review.commit_id == github.event.pull_request.head.sha",
    );
    expect(workflow.jobs?.publish?.env?.REVIEW_ID).toContain(
      "needs.detect.outputs.review",
    );
    const config = Bun.YAML.parse(
      readFileSync(join(WORKFLOWS_DIR, "../../.coderabbit.yaml"), "utf8"),
    );
    expect(config).toMatchObject({
      reviews: {
        auto_approvals: { enabled: true, approve_on_skipped_review: false },
      },
    });
  });

  test.skipIf(process.platform !== "linux")(
    "OCI updates publish a resumable stack and repair only the code PR",
    () => {
      const run = Bun.spawnSync(["bash", "test/unit/oci-stack.sh"], {
        cwd: join(import.meta.dir, "../.."),
      });
      expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(
        0,
      );
    },
    30000,
  );

  test("ci.yml triggers on push to main and pull_request", () => {
    const ci = parseWorkflow("ci.yml");
    expect(ci.on?.push?.branches).toContain("main");
    expect("pull_request" in (ci.on ?? {})).toBe(true);
  });

  test("CI skips documentation-only changes but verifies mixed changes and installers", () => {
    const { push, pull_request } = parseWorkflow("ci.yml").on ?? {};
    for (const event of [push, pull_request]) {
      const ignored = (event?.["paths-ignore"] ?? []).map(
        (path) => new Bun.Glob(path),
      );
      const runs = (...files: string[]) =>
        files.some((file) => !ignored.some((glob) => glob.match(file)));
      expect(
        runs(
          "README.md",
          "CHANGELOG.md",
          "site/index.html",
          "docs/adr/example.md",
        ),
      ).toBe(false);
      for (const file of [
        "src/main.ts",
        "test/unit/example.test.ts",
        "spec/index.json",
        "package.json",
        "bun.lock",
        ".github/workflows/ci.yml",
        "site/install.sh",
        "site/install.ps1",
        "DIVERGENCES.md",
      ]) {
        expect(runs("README.md", file), file).toBe(true);
      }
    }
  });

  test("guidance-only changes run the focused agent-guidance workflow, unrelated docs run neither", () => {
    const guidance = parseWorkflow("agent-guidance.yml");
    const main = parseWorkflow("ci.yml");
    const matches = (patterns: string[] | undefined, file: string) =>
      (patterns ?? []).some((pattern) => new Bun.Glob(pattern).match(file));
    for (const event of ["push", "pull_request"] as const) {
      const focused = (file: string) =>
        matches(guidance.on?.[event]?.paths, file);
      const mainRuns = (file: string) =>
        !matches(main.on?.[event]?.["paths-ignore"], file);
      for (const file of [
        "AGENTS.md",
        "CLAUDE.md",
        ".agents/skills/fuzzing/SKILL.md",
        "docs/agent-instruction-evaluations.md",
      ]) {
        expect(focused(file), `${event} focused: ${file}`).toBe(true);
        expect(mainRuns(file), `${event} main skipped: ${file}`).toBe(false);
      }
      for (const file of ["README.md", "CHANGELOG.md", "docs/adr/example.md"]) {
        expect(focused(file), `${event} focused skipped: ${file}`).toBe(false);
        expect(mainRuns(file), `${event} main skipped: ${file}`).toBe(false);
      }
      expect(mainRuns("src/main.ts"), `${event} main: src`).toBe(true);
    }
    expect(guidance.on?.push?.branches).toContain("main");
    const steps = guidance.jobs?.["agent-instructions"]?.steps ?? [];
    const run = steps.map((step) => step.run ?? "").join("\n");
    expect(run).toContain("test/unit/agent-instructions.test.ts");
    expect(run).toContain("test/unit/agent-skills.test.ts");
    expect(run).toContain("test/unit/ci-workflows.test.ts");
    expect(JSON.stringify(steps)).not.toContain("secrets.");
    expect(run).not.toContain("parity:live");
    expect(run).not.toContain("BOCI_LIVE");
  });

  test("ci.yml runs verify across Ubuntu, Apple Silicon macOS, and Windows", () => {
    const ci = parseWorkflow("ci.yml");
    const verify = ci.jobs?.verify;
    expect(verify).toBeDefined();
    expect(verify?.strategy?.matrix?.os).toEqual([
      "ubuntu-latest",
      "macos-26",
      "windows-latest",
    ]);

    const steps = verify?.steps ?? [];
    expect(steps.some((s) => s.uses?.startsWith("actions/checkout@"))).toBe(
      true,
    );
    const setupBun = steps.find((s) =>
      s.uses?.startsWith("oven-sh/setup-bun@"),
    );
    expect(setupBun?.with?.["bun-version"]).toBe("1.5.0");
    expect(
      steps.some((s) => s.run?.includes("bun install --frozen-lockfile")),
    ).toBe(true);
    expect(steps.some((s) => s.run?.includes("bun run verify"))).toBe(true);
  });

  test("CI lint gate: one Linux job lints with Bun 1.5.0 and zero warnings allowed", () => {
    const ci = parseWorkflow("ci.yml");
    // Same triggers as verify: push to main and pull requests, no job-level
    // condition that could skip lint for either event.
    expect(ci.on?.push?.branches).toContain("main");
    expect("pull_request" in (ci.on ?? {})).toBe(true);
    expect(Object.keys(ci.jobs ?? {}).sort()).toEqual(["lint", "verify"]);

    const lint = ci.jobs?.lint;
    expect(lint?.["runs-on"]).toBe("ubuntu-latest");
    expect(lint?.strategy).toBeUndefined();
    expect(lint?.if).toBeUndefined();
    expect(lint?.["continue-on-error"]).toBeUndefined();

    const steps = lint?.steps ?? [];
    expect(steps.some((s) => s.uses?.startsWith("actions/checkout@"))).toBe(
      true,
    );
    const setupBun = steps.find((s) =>
      s.uses?.startsWith("oven-sh/setup-bun@"),
    );
    expect(setupBun?.with?.["bun-version"]).toBe("1.5.0");
    expect(JSON.stringify(steps)).not.toContain("mise");
    expect(JSON.stringify(steps)).not.toContain("secrets.");
    expect(
      steps.some((s) => s.run?.includes("bun install --frozen-lockfile")),
    ).toBe(true);

    // Exactly one lint step in the whole workflow, blocking: a single
    // warning fails it (--max-warnings=0) and no failure is ignored.
    const lintSteps = Object.values(ci.jobs ?? {}).flatMap((job) =>
      (job.steps ?? []).filter((s) => s.run?.includes("bun lint")),
    );
    expect(lintSteps).toHaveLength(1);
    expect(lintSteps[0]?.run).toBe("bun lint --max-warnings=0");
    expect(lintSteps[0]?.if).toBeUndefined();
    expect(lintSteps[0]?.["continue-on-error"]).toBeUndefined();
  });

  test("all workflow files are valid YAML and avoid deprecated Node 20 action majors", () => {
    const files = readdirSync(WORKFLOWS_DIR).filter(
      (f) => f.endsWith(".yml") || f.endsWith(".yaml"),
    );
    expect(files).toContain("ci.yml");

    for (const file of files) {
      const wf = parseWorkflow(file);
      expect(wf.jobs).toBeDefined();

      for (const [jobName, job] of Object.entries(wf.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (!step.uses) continue;
          const [action, version] = step.uses.split("@");
          const minMajor = action ? MINIMUM_ACTION_MAJOR[action] : undefined;
          if (minMajor !== undefined) {
            const match = /^v(\d+)/.exec(version ?? "");
            const major = match ? Number(match[1]) : 0;
            expect(
              major,
              `${file} (${jobName}): ${step.uses} must be >= v${minMajor}`,
            ).toBeGreaterThanOrEqual(minMajor);
          }
        }
      }
    }
  });

  test("all workflows default to read-only or empty permissions and restrict job-level write scopes", () => {
    const files = readdirSync(WORKFLOWS_DIR)
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .sort();
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const wf = parseWorkflow(file);
      expect(
        isPermissionMap(wf.permissions),
        `${file}: must declare an explicit top-level permissions object`,
      ).toBe(true);
      if (!isPermissionMap(wf.permissions)) continue;

      for (const [scope, level] of Object.entries(wf.permissions)) {
        expect(
          level,
          `${file}: top-level permissions.${scope} must be read-only`,
        ).toBe("read");
      }

      for (const [jobName, job] of Object.entries(wf.jobs ?? {})) {
        if (job.permissions === undefined) continue;
        expect(
          isPermissionMap(job.permissions),
          `${file} (${jobName}): job-level permissions must be an object`,
        ).toBe(true);
        if (!isPermissionMap(job.permissions)) continue;

        const writeScopes = Object.entries(job.permissions)
          .filter(([, level]) => level === "write")
          .map(([scope]) => scope)
          .sort();
        const allowedWriteScopes = [
          ...(ALLOWED_JOB_WRITE_PERMISSIONS[file]?.[jobName] ?? []),
        ].sort();
        expect(
          writeScopes,
          `${file} (${jobName}): job-level write permissions must be explicitly allowlisted`,
        ).toEqual(allowedWriteScopes);
      }
    }

    const release = parseWorkflow("release.yml");
    expect(release.permissions).toEqual({ contents: "read" });
    expect(release.jobs?.["build-binaries"]?.permissions).toBeUndefined();
    expect(release.jobs?.["update-repo-manifests"]?.permissions).toEqual({
      contents: "write",
    });

    expect(parseWorkflow("build-binaries.yml").permissions).toEqual({
      contents: "read",
    });

    const pages = parseWorkflow("pages.yml");
    expect(pages.permissions).toEqual({ contents: "read" });
    expect(pages.jobs?.["deploy-github-pages"]?.permissions).toEqual({
      contents: "read",
      pages: "write",
      "id-token": "write",
    });
    expect(
      pages.jobs?.["deploy-cloudflare-pages"]?.permissions,
    ).toBeUndefined();

    expect(parseWorkflow("ci.yml").permissions).toEqual({ contents: "read" });
    expect(parseWorkflow("test-installs.yml").permissions).toEqual({});
    expect(parseWorkflow("test-windows.yml").permissions).toEqual({});
  });
});
