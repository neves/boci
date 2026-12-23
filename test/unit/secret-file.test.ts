import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../../src/core/cli.ts";
import {
  createStdinReader,
  generateKey,
  publicKeyToFingerprint,
  removeProfileFromConfig,
  writeConfig,
} from "../../src/commands/setup.ts";
import { persistUserSession } from "../../src/commands/session.ts";
import { getPosixMode, setPosixMode } from "../../src/lib/posixMode.ts";
import {
  appendSecretFileSync,
  writeSecretFileSync,
} from "../../src/lib/secretFile.ts";
import { buildZip, writeZipFile } from "../../src/lib/zip.ts";

let dirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  dirs = [];
});

async function runCli(
  argv: string[],
  home: string,
  opts: { env?: Record<string, string>; stdin?: string } = {},
) {
  let stdout = "";
  let stderr = "";
  const exitCode = await run({
    argv,
    env: {
      HOME: home,
      LC_ALL: "C.UTF-8",
      SUPPRESS_LABEL_WARNING: "True",
      ...opts.env,
    },
    cwd: home,
    stdin: opts.stdin,
    out: (s) => {
      stdout += s;
    },
    err: (s) => {
      stderr += s;
    },
    isTTY: () => false,
    columns: () => undefined,
  });
  return { stdout, stderr, exitCode };
}

describe("atomic secretFile helpers", () => {
  test("writeSecretFileSync creates 0600 files, tightens 0644 files, and creates 0700 parent dirs", () => {
    const root = makeTempDir("boci-secret-file-");
    const prevUmask = process.umask(0o022);
    try {
      const nestedPath = join(root, "creds", "token");
      writeSecretFileSync(nestedPath, "secret-token", {
        ensureParentDir: true,
      });
      expect(readFileSync(nestedPath, "utf8")).toBe("secret-token");
      expect(getPosixMode(join(root, "creds"))).toBe(0o700);
      expect(getPosixMode(nestedPath)).toBe(0o600);

      const existing = join(root, "existing.pem");
      writeFileSync(existing, "old");
      chmodSync(existing, 0o644);
      writeSecretFileSync(existing, "new-secret");
      expect(readFileSync(existing, "utf8")).toBe("new-secret");
      expect(getPosixMode(existing)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });

  test("appendSecretFileSync creates 0600 files and tightens existing 0644 files", () => {
    const root = makeTempDir("boci-secret-append-");
    const prevUmask = process.umask(0o022);
    try {
      const created = join(root, "config");
      appendSecretFileSync(created, "[DEFAULT]\nregion=us-ashburn-1\n");
      expect(getPosixMode(created)).toBe(0o600);

      const existing = join(root, "existing-config");
      writeFileSync(existing, "[DEFAULT]\n");
      chmodSync(existing, 0o644);
      appendSecretFileSync(existing, "[SECOND]\nregion=us-phoenix-1\n");
      expect(readFileSync(existing, "utf8")).toBe(
        "[DEFAULT]\n[SECOND]\nregion=us-phoenix-1\n",
      );
      expect(getPosixMode(existing)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });

  test("writeZipFile respects optional 0600 mode", () => {
    const root = makeTempDir("boci-zip-mode-");
    const prevUmask = process.umask(0o022);
    try {
      const zipPath = join(root, "archive.zip");
      writeZipFile(
        zipPath,
        [{ name: "token", data: Buffer.from("tok"), mode: 0o100600 }],
        0o600,
      );
      expect(getPosixMode(zipPath)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });
});

describe("credential file permissions across commands", () => {
  test("session export creates 0600 archive and 0700 parent directory under umask 0022", async () => {
    const home = makeTempDir("boci-export-perm-").replaceAll("\\", "/");
    const prevUmask = process.umask(0o022);
    try {
      const ociDir = `${home}/.oci`;
      mkdirSync(ociDir, { recursive: true, mode: 0o700 });
      const keyPath = `${ociDir}/oci_api_key.pem`;
      const tokPath = `${ociDir}/token`;
      const cfgPath = `${ociDir}/config`;
      writeSecretFileSync(keyPath, "PRIVATE-KEY\n");
      writeSecretFileSync(tokPath, "jwt.token.val");
      writeSecretFileSync(
        cfgPath,
        [
          "[TEST_SESSION]",
          "region=us-phoenix-1",
          `key_file=${keyPath}`,
          `security_token_file=${tokPath}`,
          "",
        ].join("\n"),
      );

      const res = await runCli(
        [
          "session",
          "export",
          "--config-file",
          cfgPath,
          "--profile",
          "TEST_SESSION",
          "--output-file",
          `${home}/exported/out`,
          "--force",
        ],
        home,
      );
      expect(res.exitCode).toBe(0);
      expect(getPosixMode(`${home}/exported`)).toBe(0o700);
      expect(getPosixMode(`${home}/exported/out.zip`)).toBe(0o600);
      if (process.platform !== "win32") {
        expect(statSync(`${home}/exported/out.zip`).mode & 0o077).toBe(0);
      }
    } finally {
      process.umask(prevUmask);
    }
  });

  test("session import creates 0700 session directory and applies 0600 to destPath for nested archive paths", async () => {
    const home = makeTempDir("boci-import-perm-").replaceAll("\\", "/");
    const prevUmask = process.umask(0o022);
    try {
      mkdirSync(`${home}/.oci`, { recursive: true, mode: 0o700 });
      const zipPath = `${home}/nested.zip`;
      writeFileSync(
        zipPath,
        buildZip([
          {
            name: "config",
            data: Buffer.from(
              [
                "[NESTED]",
                "region = us-phoenix-1",
                "tenancy = ocid1.tenancy.oc1..nested",
                "fingerprint = aa:bb:cc",
                "key_file = sub/dir/oci_api_key.pem",
                "security_token_file = sub/dir/token",
                "",
              ].join("\n"),
            ),
            mode: 0o100600,
          },
          {
            name: "sub/dir/oci_api_key.pem",
            data: Buffer.from("NESTED-KEY\n"),
            mode: 0o100600,
          },
          {
            name: "sub/dir/token",
            data: Buffer.from("nested.jwt.token"),
            mode: 0o100600,
          },
        ]),
      );

      const res = await runCli(
        ["session", "import", "--session-archive", zipPath],
        home,
      );
      expect(res.exitCode).toBe(0);

      const sessionDir = `${home}/.oci/sessions/NESTED`;
      expect(getPosixMode(sessionDir)).toBe(0o700);
      expect(getPosixMode(`${sessionDir}/oci_api_key.pem`)).toBe(0o600);
      expect(getPosixMode(`${sessionDir}/token`)).toBe(0o600);
      expect(getPosixMode(`${home}/.oci/config`)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });

  test("writeConfig and removeProfileFromConfig enforce 0600 permissions", () => {
    const root = makeTempDir("boci-setup-cfg-perm-");
    const prevUmask = process.umask(0o022);
    try {
      const cfg = join(root, "config");
      writeConfig(cfg, {
        profileName: "DEFAULT",
        userId: "ocid1.user.oc1..u",
        fingerprint: "11:22:33",
        keyFile: "/tmp/k.pem",
        tenancy: "ocid1.tenancy.oc1..t",
        region: "us-phoenix-1",
      });
      expect(getPosixMode(cfg)).toBe(0o600);

      setPosixMode(cfg, 0o644);
      removeProfileFromConfig(cfg, cfg, "DEFAULT");
      expect(getPosixMode(cfg)).toBe(0o600);

      writeConfig(cfg, {
        profileName: "EXTRA",
        tenancy: "ocid1.tenancy.oc1..t",
        region: "us-ashburn-1",
      });
      setPosixMode(cfg, 0o644);
      removeProfileFromConfig(cfg, cfg, "EXTRA");
      expect(getPosixMode(cfg)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });

  test("persistUserSession creates 0700 session dir and 0600 key, token, and config files", async () => {
    const home = makeTempDir("boci-persist-perm-").replaceAll("\\", "/");
    const prevUmask = process.umask(0o022);
    try {
      mkdirSync(`${home}/.oci`, { recursive: true, mode: 0o700 });
      const { privateKey, publicKey } = generateKey();
      const io = {
        argv: [],
        env: { HOME: home },
        cwd: home,
        out: () => {},
        err: () => {},
        isTTY: () => false,
        columns: () => undefined,
      };
      await persistUserSession(
        io,
        createStdinReader(io),
        {
          userOcid: "ocid1.user.oc1..u",
          tenancyOcid: "ocid1.tenancy.oc1..t",
          region: "us-phoenix-1",
          token: "session.jwt.token",
          publicKey,
          privateKey,
          fingerprint: publicKeyToFingerprint(publicKey),
        },
        {
          profileName: "PERSISTED",
          usePassphrase: false,
        },
      );

      const sessDir = `${home}/.oci/sessions/PERSISTED`;
      expect(getPosixMode(sessDir)).toBe(0o700);
      expect(getPosixMode(`${sessDir}/oci_api_key.pem`)).toBe(0o600);
      expect(getPosixMode(`${sessDir}/oci_api_key_public.pem`)).toBe(0o600);
      expect(getPosixMode(`${sessDir}/token`)).toBe(0o600);
      expect(getPosixMode(`${home}/.oci/config`)).toBe(0o600);
    } finally {
      process.umask(prevUmask);
    }
  });

  test("session refresh enforces 0600 on refreshed token file", async () => {
    const home = makeTempDir("boci-refresh-perm-").replaceAll("\\", "/");
    const prevUmask = process.umask(0o022);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ token: "refreshed.jwt.token" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    try {
      const ociDir = `${home}/.oci`;
      mkdirSync(ociDir, { recursive: true, mode: 0o700 });
      const { privateKey } = generateKey();
      const keyPath = `${ociDir}/oci_api_key.pem`;
      const tokPath = `${ociDir}/token`;
      const cfgPath = `${ociDir}/config`;
      writeSecretFileSync(
        keyPath,
        privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
      writeFileSync(tokPath, "initial.jwt.token");
      chmodSync(tokPath, 0o644);
      writeSecretFileSync(
        cfgPath,
        [
          "[REFRESH]",
          "region=us-phoenix-1",
          `key_file=${keyPath}`,
          `security_token_file=${tokPath}`,
          "",
        ].join("\n"),
      );

      const res = await runCli(
        [
          "session",
          "refresh",
          "--config-file",
          cfgPath,
          "--profile",
          "REFRESH",
        ],
        home,
      );
      expect(res.exitCode).toBe(0);
      expect(readFileSync(tokPath, "utf8")).toBe("refreshed.jwt.token");
      expect(getPosixMode(tokPath)).toBe(0o600);
    } finally {
      globalThis.fetch = originalFetch;
      process.umask(prevUmask);
    }
  });

  test("ce cluster create-kubeconfig creates 0700 dir and 0600 kubeconfig on write and merge", async () => {
    const home = makeTempDir("boci-kubeconfig-perm-").replaceAll("\\", "/");
    const prevUmask = process.umask(0o022);
    const bunWithYaml = Bun as { YAML?: { parse: (s: string) => unknown } };
    const hadBunYaml = bunWithYaml.YAML !== undefined;
    if (!hadBunYaml) {
      bunWithYaml.YAML = {
        parse: (s: string) => {
          const trimmed = s.trim();
          if (trimmed.startsWith("{")) return JSON.parse(trimmed);
          return {
            apiVersion: "v1",
            kind: "Config",
            "current-context": "ctx-1",
            clusters: [
              {
                name: "cluster-1",
                cluster: { server: "https://k8s.example.com:6443" },
              },
            ],
            contexts: [
              {
                name: "ctx-1",
                context: { cluster: "cluster-1", user: "user-1" },
              },
            ],
            users: [{ name: "user-1", user: { token: "secret-k8s-token" } }],
          };
        },
      };
    }
    const kubePayload = JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      "current-context": "ctx-1",
      clusters: [
        {
          name: "cluster-1",
          cluster: { server: "https://k8s.example.com:6443" },
        },
      ],
      contexts: [
        {
          name: "ctx-1",
          context: { cluster: "cluster-1", user: "user-1" },
        },
      ],
      users: [{ name: "user-1", user: { token: "secret-k8s-token" } }],
    });
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(kubePayload, {
          status: 200,
          headers: { "content-type": "application/x-yaml" },
        });
      },
    });
    try {
      const ociDir = `${home}/.oci`;
      mkdirSync(ociDir, { recursive: true, mode: 0o700 });
      const { privateKey, publicKey } = generateKey();
      const keyPath = `${ociDir}/oci_api_key.pem`;
      const cfgPath = `${ociDir}/config`;
      writeSecretFileSync(
        keyPath,
        privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      );
      writeSecretFileSync(
        cfgPath,
        [
          "[DEFAULT]",
          "user=ocid1.user.oc1..u",
          `fingerprint=${publicKeyToFingerprint(publicKey)}`,
          `key_file=${keyPath}`,
          "tenancy=ocid1.tenancy.oc1..t",
          "region=us-phoenix-1",
          "",
        ].join("\n"),
      );

      const kubeDir = `${home}/.kube`;
      const kubePath = `${kubeDir}/config`;
      const res1 = await runCli(
        [
          "ce",
          "cluster",
          "create-kubeconfig",
          "--cluster-id",
          "ocid1.cluster.oc1..test",
          "--file",
          kubePath,
          "--config-file",
          cfgPath,
          "--endpoint",
          `http://127.0.0.1:${server.port}`,
        ],
        home,
      );
      expect(res1.exitCode).toBe(0);
      expect(getPosixMode(kubeDir)).toBe(0o700);
      expect(getPosixMode(kubePath)).toBe(0o600);

      chmodSync(kubePath, 0o644);
      const res2 = await runCli(
        [
          "ce",
          "cluster",
          "create-kubeconfig",
          "--cluster-id",
          "ocid1.cluster.oc1..test",
          "--file",
          kubePath,
          "--config-file",
          cfgPath,
          "--endpoint",
          `http://127.0.0.1:${server.port}`,
        ],
        home,
      );
      expect(res2.exitCode).toBe(0);
      expect(getPosixMode(kubePath)).toBe(0o600);

      const emptyKubePath = `${home}/empty-kubeconfig`;
      writeFileSync(emptyKubePath, "");
      chmodSync(emptyKubePath, 0o644);
      const res3 = await runCli(
        [
          "ce",
          "cluster",
          "create-kubeconfig",
          "--cluster-id",
          "ocid1.cluster.oc1..test",
          "--file",
          emptyKubePath,
          "--config-file",
          cfgPath,
          "--endpoint",
          `http://127.0.0.1:${server.port}`,
        ],
        home,
      );
      expect(res3.exitCode).toBe(0);
      expect(getPosixMode(emptyKubePath)).toBe(0o600);
    } finally {
      await server.stop();
      if (!hadBunYaml) {
        delete bunWithYaml.YAML;
      }
      process.umask(prevUmask);
    }
  });
});
