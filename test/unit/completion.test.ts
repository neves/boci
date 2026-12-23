import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../../src/core/cli.ts";
import {
  completeCommandLine,
  formatCompletions,
  splitArgString,
} from "../../src/core/completion.ts";
import { generateCompletionScript } from "../../src/commands/completion.ts";
import { loadIndex, type ServiceSpec } from "../../src/core/spec.ts";
import type { Invocation } from "../../src/lib/io.ts";

function captureInvocation(
  argv: string[],
  env: Record<string, string | undefined> = {},
  cwd = process.cwd(),
): { io: Invocation; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  const io: Invocation = {
    argv,
    env: {
      HOME: "/nonexistent-boci-completion-home",
      OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True",
      ...env,
    },
    cwd,
    out: (t) => {
      stdout += t;
    },
    err: (t) => {
      stderr += t;
    },
    isTTY: () => false,
    columns: () => undefined,
  };
  return { io, out: () => stdout, err: () => stderr };
}

async function runComplete(
  compWords: string,
  compCword: number,
  mode = "complete",
  extraEnv: Record<string, string | undefined> = {},
) {
  const cap = captureInvocation([], {
    _OCI_COMPLETE: mode,
    COMP_WORDS: compWords,
    COMP_CWORD: String(compCword),
    ...extraEnv,
  });
  const code = await run(cap.io);
  const lines = cap
    .out()
    .split("\n")
    .filter((l) => l.length > 0);
  return { code, stdout: cap.out(), stderr: cap.err(), lines };
}

describe("splitArgString", () => {
  test("splits whitespace, quotes, and escapes without throwing on unclosed quotes", () => {
    expect(splitArgString("oci os bucket ")).toEqual(["oci", "os", "bucket"]);
    expect(splitArgString('oci os --name "my file"')).toEqual([
      "oci",
      "os",
      "--name",
      "my file",
    ]);
    expect(splitArgString("oci os --name 'a b'")).toEqual([
      "oci",
      "os",
      "--name",
      "a b",
    ]);
    expect(splitArgString("oci os --name foo\\ bar")).toEqual([
      "oci",
      "os",
      "--name",
      "foo bar",
    ]);
    expect(splitArgString('oci os --name "unclosed')).toEqual([
      "oci",
      "os",
      "--name",
      "unclosed",
    ]);
  });
});

describe("runtime _OCI_COMPLETE handler", () => {
  test("COMP_WORDS='oci os' COMP_CWORD=1 returns matching top-level commands instead of root help", async () => {
    const res = await runComplete("oci os", 1);
    expect(res.code).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.stdout).not.toContain("Usage: oci");
    expect(res.lines).toContain("os");
    expect(res.lines.every((l) => l.startsWith("os"))).toBe(true);
  });

  test("COMP_WORDS='oci os ' COMP_CWORD=2 returns os subcommands", async () => {
    const res = await runComplete("oci os ", 2);
    expect(res.code).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.lines).toContain("bucket");
    expect(res.lines).toContain("ns");
    expect(res.lines).toContain("object");
  });

  test("COMP_WORDS='boci os bucket ' COMP_CWORD=3 returns bucket subcommands", async () => {
    const res = await runComplete("boci os bucket ", 3);
    expect(res.code).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.lines).toEqual([
      "create",
      "delete",
      "get",
      "list",
      "reencrypt",
      "update",
    ]);
  });

  test("root completion includes services, nonServiceCommands, extensions, and excludes servicesWithoutCommands", async () => {
    const index = await loadIndex();
    const res = await runComplete("boci ", 1);
    expect(res.code).toBe(0);
    expect(res.lines).toContain("os");
    expect(res.lines).toContain("compute");
    for (const cmd of index.nonServiceCommands) {
      expect(res.lines).toContain(cmd);
    }
    expect(res.lines).toContain("completion");
    expect(res.lines).toContain("update");
    for (const excluded of index.servicesWithoutCommands) {
      expect(res.lines).not.toContain(excluded);
    }
  });

  test("completes global, group, and leaf options after -- prefix", async () => {
    const rootOpts = await runComplete("oci --out", 1);
    expect(rootOpts.code).toBe(0);
    expect(rootOpts.lines).toContain("--output");

    const groupOpts = await runComplete("boci os bucket --he", 3);
    expect(groupOpts.code).toBe(0);
    expect(groupOpts.lines).toContain("--help");

    const leafOpts = await runComplete("boci os bucket create --pub", 4);
    expect(leafOpts.code).toBe(0);
    expect(leafOpts.lines).toContain("--public-access-type");

    const leafGlobalOpts = await runComplete("boci os bucket create --prof", 4);
    expect(leafGlobalOpts.code).toBe(0);
    expect(leafGlobalOpts.lines).toContain("--profile");
  });

  test("completes choice values after choice options and --opt= prefixes", async () => {
    const globalChoice = await runComplete("oci --output ", 2);
    expect(globalChoice.code).toBe(0);
    expect(globalChoice.lines).toEqual(["json", "table"]);

    const leafChoice = await runComplete(
      "boci os bucket create --public-access-type ",
      5,
    );
    expect(leafChoice.code).toBe(0);
    expect(leafChoice.lines).toEqual([
      "NoPublicAccess",
      "ObjectRead",
      "ObjectReadWithoutList",
    ]);

    const equalsChoice = await runComplete(
      "boci os bucket create --public-access-type=Object",
      4,
    );
    expect(equalsChoice.code).toBe(0);
    expect(equalsChoice.lines).toEqual([
      "--public-access-type=ObjectRead",
      "--public-access-type=ObjectReadWithoutList",
    ]);
  });

  test("skips global options with values before resolving service subcommands", async () => {
    const res = await runComplete("oci --profile prod os bucket ", 5);
    expect(res.code).toBe(0);
    expect(res.lines).toContain("list");
    expect(res.lines).toContain("create");
  });

  test("completes extension command arguments and flags", async () => {
    const shells = await runComplete("boci completion ", 2);
    expect(shells.code).toBe(0);
    expect(shells.lines).toEqual(["bash", "zsh", "fish", "powershell"]);

    const shellFlag = await runComplete("boci completion --shell ", 3);
    expect(shellFlag.code).toBe(0);
    expect(shellFlag.lines).toEqual(["bash", "zsh", "fish", "powershell"]);

    const updateFlags = await runComplete("boci update --", 2);
    expect(updateFlags.code).toBe(0);
    expect(updateFlags.lines).toContain("--check");
    expect(updateFlags.lines).toContain("--help");
  });

  test("excludes hidden groups, hidden commands, and hidden options", async () => {
    const syntheticSpec: ServiceSpec = {
      service: "os",
      top: {
        hidden: false,
        helpDoc: {
          usage: "[OPTIONS] COMMAND [ARGS]...",
          text: "",
          records: [],
          parse: {
            interspersed: true,
            ignoreUnknown: false,
            allowExtra: false,
          },
        },
        params: [],
      },
      groups: {
        bucket: {
          hidden: false,
          shortHelp: "Bucket operations",
          helpDoc: {
            usage: "[OPTIONS] COMMAND [ARGS]...",
            text: "",
            records: [],
            parse: {
              interspersed: true,
              ignoreUnknown: false,
              allowExtra: false,
            },
          },
          params: [],
        },
        "secret-group": {
          hidden: true,
          shortHelp: "Hidden group",
          helpDoc: {
            usage: "[OPTIONS] COMMAND [ARGS]...",
            text: "",
            records: [],
            parse: {
              interspersed: true,
              ignoreUnknown: false,
              allowExtra: false,
            },
          },
          params: [],
        },
      },
      commands: {
        "bucket list": {
          hidden: false,
          kind: "generated",
          shortHelp: "List buckets",
          helpDoc: {
            usage: "[OPTIONS]",
            text: "",
            records: [["--visible-opt", "Visible option"]],
            parse: {
              interspersed: true,
              ignoreUnknown: false,
              allowExtra: false,
            },
          },
          params: [
            {
              kind: "option",
              name: "visible_opt",
              opts: ["--visible-opt"],
              secondaryOpts: [],
              type: "text",
              typeClass: "click.types.StringParamType",
              multiple: false,
              count: false,
              nargs: 1,
              isFlag: false,
              hidden: false,
            },
            {
              kind: "option",
              name: "hidden_opt",
              opts: ["--hidden-opt"],
              secondaryOpts: [],
              type: "text",
              typeClass: "click.types.StringParamType",
              multiple: false,
              count: false,
              nargs: 1,
              isFlag: false,
              hidden: true,
            },
          ],
        },
        "bucket secret-cmd": {
          hidden: true,
          kind: "generated",
          shortHelp: "Hidden command",
          helpDoc: {
            usage: "[OPTIONS]",
            text: "",
            records: [],
            parse: {
              interspersed: true,
              ignoreUnknown: false,
              allowExtra: false,
            },
          },
          params: [],
        },
      },
      clients: {},
      jsonExamplePool: {},
    };

    const cap = captureInvocation([]);
    const osChildren = await completeCommandLine(cap.io, ["os"], "", {
      loadService: async () => syntheticSpec,
    });
    expect(osChildren.map((i) => i.value)).toEqual(["bucket"]);

    const bucketChildren = await completeCommandLine(
      cap.io,
      ["os", "bucket"],
      "",
      { loadService: async () => syntheticSpec },
    );
    expect(bucketChildren.map((i) => i.value)).toEqual(["list"]);

    const listOpts = await completeCommandLine(
      cap.io,
      ["os", "bucket", "list"],
      "--",
      { loadService: async () => syntheticSpec },
    );
    expect(listOpts.map((i) => i.value)).toContain("--visible-opt");
    expect(listOpts.map((i) => i.value)).not.toContain("--hidden-opt");
  });

  test("loads zero service specs at root and at most one service spec when completing inside a service", async () => {
    const loaded: string[] = [];
    const { loadService } = await import("../../src/core/spec.ts");
    const cap = captureInvocation([]);

    await completeCommandLine(cap.io, [], "o", {
      loadService: async (name) => {
        loaded.push(name);
        return loadService(name);
      },
    });
    expect(loaded).toEqual([]);

    await completeCommandLine(cap.io, ["os", "bucket"], "", {
      loadService: async (name) => {
        loaded.push(name);
        return loadService(name);
      },
    });
    expect(loaded).toEqual(["os"]);
  });

  test("completes oci_cli_rc command aliases and parameter aliases", async () => {
    const dir = mkdtempSync(join(tmpdir(), "boci-comp-rc-"));
    try {
      const rcPath = join(dir, "oci_cli_rc");
      writeFileSync(
        rcPath,
        [
          "[OCI_CLI_COMMAND_ALIASES]",
          "ls = list",
          "bkt = os.bucket",
          "objstore = os",
          "",
          "[OCI_CLI_PARAM_ALIASES]",
          "--out = --output",
          "-c = --compartment-id",
        ].join("\n"),
      );

      const rootAlias = await runComplete("oci obj", 1, "complete", {
        OCI_CLI_RC_FILE: rcPath,
      });
      expect(rootAlias.lines).toContain("objstore");

      const seqAlias = await runComplete("oci os bk", 2, "complete", {
        OCI_CLI_RC_FILE: rcPath,
      });
      expect(seqAlias.lines).toContain("bkt");

      const followAlias = await runComplete(
        "oci objstore bkt ",
        3,
        "complete",
        {
          OCI_CLI_RC_FILE: rcPath,
        },
      );
      expect(followAlias.lines).toContain("list");
      expect(followAlias.lines).toContain("ls");

      const paramAlias = await runComplete("oci --ou", 1, "complete", {
        OCI_CLI_RC_FILE: rcPath,
      });
      expect(paramAlias.lines).toContain("--out");

      const paramAliasChoices = await runComplete("oci --out ", 2, "complete", {
        OCI_CLI_RC_FILE: rcPath,
      });
      expect(paramAliasChoices.lines).toEqual(["json", "table"]);

      const leafParamAlias = await runComplete(
        "oci os bucket list -",
        4,
        "complete",
        { OCI_CLI_RC_FILE: rcPath },
      );
      expect(leafParamAlias.lines).toContain("-c");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("formats shell-specific modes with descriptions for zsh, fish, and PowerShell", async () => {
    const bashOut = await runComplete("boci os bucket ", 3, "bash_complete");
    expect(bashOut.lines).toContain("create");
    expect(bashOut.lines.every((l) => !l.includes("\t"))).toBe(true);

    for (const mode of [
      "zsh_complete",
      "fish_complete",
      "powershell_complete",
    ]) {
      const res = await runComplete("boci os ", 2, mode);
      expect(res.code).toBe(0);
      const bucketLine = res.lines.find((l) => l.startsWith("bucket"));
      expect(bucketLine).toBeDefined();
    }

    const formatted = formatCompletions("zsh_complete", [
      { value: "os", help: "Object Storage Service" },
      { value: "plain", help: "" },
    ]);
    expect(formatted).toBe("os\tObject Storage Service\nplain\n");
  });
});

describe("boci completion command", () => {
  test("root --help lists completion in the trailing boci Extensions section", async () => {
    const cap = captureInvocation(["--help"]);
    const code = await run(cap.io);
    expect(code).toBe(0);
    const out = cap.out();
    const idx = out.indexOf("\nboci Extensions\n\n");
    expect(idx).toBeGreaterThan(0);
    const tail = out.slice(idx);
    expect(tail).toContain("completion");
    expect(tail).toContain("update");
  });

  test("boci completion --help prints usage and exits 0", async () => {
    const cap = captureInvocation(["completion", "--help"]);
    const code = await run(cap.io);
    expect(code).toBe(0);
    expect(cap.out()).toContain("Usage: oci completion");
    expect(cap.out()).toContain("bash");
    expect(cap.out()).toContain("zsh");
    expect(cap.out()).toContain("fish");
    expect(cap.out()).toContain("powershell");
  });

  test("generates scripts registering both oci and boci for all four shells", async () => {
    for (const shell of ["bash", "zsh", "fish", "powershell"] as const) {
      const cap = captureInvocation(["completion", shell]);
      const code = await run(cap.io);
      expect(code).toBe(0);
      expect(cap.err()).toBe("");
      expect(cap.out()).toBe(generateCompletionScript(shell));
      expect(cap.out()).toContain("oci");
      expect(cap.out()).toContain("boci");
      expect(cap.out()).toContain("_OCI_COMPLETE");
    }

    const flagCap = captureInvocation(["completion", "-s", "zsh"]);
    expect(await run(flagCap.io)).toBe(0);
    expect(flagCap.out()).toBe(generateCompletionScript("zsh"));

    const eqCap = captureInvocation(["completion", "--shell=fish"]);
    expect(await run(eqCap.io)).toBe(0);
    expect(eqCap.out()).toBe(generateCompletionScript("fish"));
  });

  test("exits 2 with usage error on missing or invalid shell", async () => {
    const missing = captureInvocation(["completion"]);
    expect(await run(missing.io)).toBe(2);
    expect(missing.err()).toContain("Missing argument 'SHELL'");

    const invalid = captureInvocation(["completion", "tcsh"]);
    expect(await run(invalid.io)).toBe(2);
    expect(invalid.err()).toContain("Invalid shell 'tcsh'");
  });

  test("generated bash script passes bash -n syntax check", () => {
    const script = generateCompletionScript("bash");
    const res = Bun.spawnSync(["bash", "-n"], {
      stdin: new TextEncoder().encode(script),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(res.exitCode).toBe(0);
  });
});
