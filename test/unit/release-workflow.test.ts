import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
}

interface WorkflowJob {
  if?: string;
  with?: { release?: boolean };
  uses?: string;
  strategy?: {
    matrix: { os?: string[]; include?: { runner: string; target: string }[] };
  };
  needs?: string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowFile {
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

const RELEASE_WORKFLOW_PATH = resolve(
  import.meta.dir,
  "../../.github/workflows/release.yml",
);

async function loadReleaseWorkflow(): Promise<WorkflowFile> {
  const text = await Bun.file(RELEASE_WORKFLOW_PATH).text();
  return Bun.YAML.parse(text) as WorkflowFile;
}

describe("release workflow build provenance", () => {
  test("npm publishes verified native tarballs before the Node launcher", async () => {
    const jobs = (await loadReleaseWorkflow()).jobs!;
    expect(jobs["test-npm"]?.needs).toBe("build-and-release");
    expect(jobs["test-npm"]?.uses).toBe("./.github/workflows/npm-installs.yml");
    expect(jobs["test-npm"]?.with?.release).toBe(true);
    const job = jobs["publish-npm"];
    expect(job?.needs).toBe("test-npm");
    expect(job?.permissions?.["id-token"]).toBe("write");
    expect(
      job?.steps?.some(
        (s) =>
          s.uses?.startsWith("actions/download-artifact@") &&
          s.with?.name === "npm-packages",
      ),
    ).toBe(true);
    const script = job?.steps?.map((s) => s.run).join("\n") ?? "";
    expect(script).not.toContain("npm pack");
    const commands = [
      "dist/tarballs/neves-boci-*.tgz dist/tarballs/boci-cli-*.tgz",
      "npm publish",
    ];
    let previous = -1;
    for (const command of commands) {
      const index = script.indexOf(command);
      expect(index, command).toBeGreaterThan(previous);
      previous = index;
    }
  });

  test("install checks pack verified release binaries and run on all three operating systems", async () => {
    const text = await Bun.file(
      resolve(import.meta.dir, "../../.github/workflows/npm-installs.yml"),
    ).text();
    const { on, jobs } = Bun.YAML.parse(text) as WorkflowFile & {
      on: {
        workflow_call: unknown;
        push: { paths: string[] };
        pull_request: { paths: string[] };
      };
    };
    expect(on).toHaveProperty("workflow_call");
    for (const event of [on.push, on.pull_request]) {
      const matches = (file: string) =>
        event.paths.some((path) => new Bun.Glob(path).match(file));
      for (const file of [
        "npm/boci.cjs",
        "scripts/build.ts",
        "scripts/package-npm.ts",
        "scripts/test-npm-installs.ts",
        "package.json",
        "bun.lock",
      ])
        expect(matches(file), file).toBe(true);
      for (const file of [
        "README.md",
        "site/index.html",
        "src/commands/example.ts",
      ])
        expect(matches(file), file).toBe(false);
    }
    const pack = jobs!.pack!;
    const script = pack.steps!.map((s) => s.run).join("\n");
    expect(script).toMatch(
      /gh release download[\s\S]+sha256sum --check[\s\S]+bun run package:npm[\s\S]+npm pack/,
    );
    expect(
      pack.steps!.some(
        (s) =>
          s.uses?.startsWith("actions/upload-artifact@") &&
          s.with?.name === "npm-packages",
      ),
    ).toBe(true);
    const install = jobs!.install!;
    expect(install.needs).toBe("pack");
    expect(install.if).toContain("needs.pack.result == 'success'");
    expect(install.strategy?.matrix.os).toEqual([
      "ubuntu-latest",
      "macos-26-intel",
      "windows-latest",
    ]);
    expect(
      install.steps!.some((s) =>
        s.run?.includes("bun scripts/test-npm-installs.ts"),
      ),
    ).toBe(true);
  });

  test("build-and-release job has attestations: write, id-token: write, and contents: write permissions", async () => {
    const workflow = await loadReleaseWorkflow();
    const buildJob = workflow.jobs?.["build-and-release"];
    expect(buildJob).toBeDefined();
    expect(buildJob?.permissions?.["attestations"]).toBe("write");
    expect(buildJob?.permissions?.["id-token"]).toBe("write");
    expect(buildJob?.permissions?.["contents"]).toBe("write");
  });

  test("build-and-release job attests build provenance for all compiled release binaries", async () => {
    const workflow = await loadReleaseWorkflow();
    const steps = workflow.jobs?.["build-and-release"]?.steps ?? [];

    expect(workflow.jobs?.["build-and-release"]?.needs).toBe("build-binaries");
    expect(workflow.jobs?.["build-binaries"]?.uses).toBe(
      "./.github/workflows/build-binaries.yml",
    );
    const downloadIndex = steps.findIndex(
      (s) =>
        s.uses?.startsWith("actions/download-artifact@") &&
        s.with?.pattern === "binary-bun-*",
    );
    const attestIndex = steps.findIndex((s) =>
      s.uses?.startsWith("actions/attest-build-provenance@"),
    );
    const releaseIndex = steps.findIndex((s) =>
      s.uses?.startsWith("softprops/action-gh-release@"),
    );

    expect(downloadIndex).toBeGreaterThanOrEqual(0);
    expect(attestIndex).toBeGreaterThan(downloadIndex);
    expect(releaseIndex).toBeGreaterThan(attestIndex);

    const attestStep = steps[attestIndex];
    const subjectPath = attestStep?.with?.["subject-path"];
    expect(subjectPath).toBeTruthy();

    const buildWorkflow = Bun.YAML.parse(
      await Bun.file(
        resolve(import.meta.dir, "../../.github/workflows/build-binaries.yml"),
      ).text(),
    ) as WorkflowFile;
    const matrix = buildWorkflow.jobs?.build?.strategy?.matrix.include;
    expect(matrix?.map(({ target }) => target)).toEqual([
      "bun-linux-x64",
      "bun-linux-arm64",
      "bun-linux-x64-musl",
      "bun-linux-arm64-musl",
      "bun-darwin-x64",
      "bun-darwin-arm64",
      "bun-windows-x64",
    ]);
    const builtBinaries = (matrix ?? []).map(
      ({ target }) =>
        `dist/boci-${target.slice(4)}${target.startsWith("bun-windows-") ? ".exe" : ""}`,
    );

    const patterns = subjectPath!
      .split(/[\n,]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    const globs = patterns.map((p) => new Bun.Glob(p));

    for (const binary of builtBinaries) {
      const matched = globs.some((g) => g.match(binary));
      expect(matched).toBe(true);
    }
  });
});
