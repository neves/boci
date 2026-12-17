// Offline isolation: default unit/Parity runs must keep credentials, home
// directories and network traffic inside the test sandbox even when the
// inherited environment is hostile (e.g. a developer's .env.test, which
// `bun test` auto-loads). Escaped destinations are captured by a local fake
// proxy / throwing fakes, never contacted for real; identities are synthetic.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLiveOptIn } from "../harness/live-opt-in.ts";
import { CLIS, runCli, runInProcess } from "../harness/runner.ts";
import { FAKE, PROXY_ENV, createSandbox } from "../harness/sandbox.ts";

const probe = ["bun", `${import.meta.dir}/../fixtures/clis/offline-probe.ts`];
const SENTINEL = "boci-offline-sentinel.invalid";

/** Set process.env entries for the callback, restoring the originals even on throw. */
async function withHostileEnv<T>(
  entries: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(entries)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Local HTTP proxy double: records absolute-form requests instead of forwarding. */
function startCaptureProxy() {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      requests.push(req.url);
      return new Response("escaped");
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    [Symbol.dispose]() {
      server.stop(true);
    },
  };
}

/** Decoy home with a synthetic OCI config carrying a unique sentinel identity. */
async function createDecoyHome() {
  const home = await mkdtemp(join(tmpdir(), "boci-decoy-"));
  await Bun.write(
    join(home, ".oci", "config"),
    `[DEFAULT]\nuser=ocid1.user.oc1..decoy\ntenancy=ocid1.tenancy.oc1..decoy-sentinel\nregion=eu-frankfurt-1\n`,
  );
  return {
    home,
    config: join(home, ".oci", "config"),
    async [Symbol.asyncDispose]() {
      await rm(home, { recursive: true, force: true });
    },
  };
}

function hostileEnv(decoyHome: string, captureUrl: string) {
  return {
    HOME: decoyHome,
    USERPROFILE: decoyHome,
    HOMEDRIVE: "Z:",
    HOMEPATH: "\\decoy",
    APPDATA: join(decoyHome, "AppData", "Roaming"),
    LOCALAPPDATA: join(decoyHome, "AppData", "Local"),
    XDG_CONFIG_HOME: join(decoyHome, ".config"),
    XDG_DATA_HOME: join(decoyHome, ".local", "share"),
    XDG_CACHE_HOME: join(decoyHome, ".cache"),
    OCI_CLI_CONFIG_FILE: join(decoyHome, ".oci", "config"),
    OCI_CLI_PROFILE: "DECOY",
    OCI_CLI_TENANCY: "ocid1.tenancy.oc1..decoy-sentinel",
    HTTPS_PROXY: captureUrl,
    HTTP_PROXY: captureUrl,
    https_proxy: captureUrl,
    http_proxy: captureUrl,
    ALL_PROXY: captureUrl,
    all_proxy: captureUrl,
    FTP_PROXY: captureUrl,
    NO_PROXY: SENTINEL,
    no_proxy: SENTINEL,
    REQUESTS_CA_BUNDLE: join(decoyHome, "ca.pem"),
    CURL_CA_BUNDLE: join(decoyHome, "ca.pem"),
    SSL_CERT_FILE: join(decoyHome, "ca.pem"),
    NODE_EXTRA_CA_CERTS: join(decoyHome, "ca.pem"),
    BROWSER: join(decoyHome, "browser"),
    DISPLAY: ":99",
    TERM: "xterm-256color",
    AWS_SECRET_ACCESS_KEY: "decoy-secret",
    BOCI_OFFLINE_SENTINEL_TOKEN: "decoy-token",
  };
}

test("offline isolation: sandbox env ignores hostile inherited home, config, proxy, CA, browser and credentials", async () => {
  await using decoy = await createDecoyHome();
  using capture = startCaptureProxy();
  const hostile = hostileEnv(decoy.home, capture.url);
  const { env, home } = await withHostileEnv(hostile, async () => {
    await using sb = await createSandbox();
    expect(sb.env.HOME).toBe(sb.home);
    return { env: sb.env, home: sb.home };
  });
  expect(env.USERPROFILE).toBe(home);
  expect(env.HOMEPATH).not.toContain("decoy");
  expect(env.APPDATA?.startsWith(home)).toBe(true);
  expect(env.LOCALAPPDATA?.startsWith(home)).toBe(true);
  expect(env.XDG_CONFIG_HOME?.startsWith(home)).toBe(true);
  expect(env.XDG_DATA_HOME?.startsWith(home)).toBe(true);
  expect(env.XDG_CACHE_HOME?.startsWith(home)).toBe(true);
  expect(env.OCI_CLI_CONFIG_FILE).toBeUndefined();
  expect(env.OCI_CLI_PROFILE).toBeUndefined();
  expect(env.OCI_CLI_TENANCY).toBeUndefined();
  for (const key of [
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "https_proxy",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "FTP_PROXY",
    "ftp_proxy",
  ] as const) {
    expect(env[key], key).toBe(PROXY_ENV.HTTPS_PROXY);
  }
  expect(env.NO_PROXY).toBe(PROXY_ENV.NO_PROXY);
  expect(env.no_proxy).toBe(PROXY_ENV.no_proxy);
  expect(env.REQUESTS_CA_BUNDLE).toBeUndefined();
  expect(env.CURL_CA_BUNDLE).toBeUndefined();
  expect(env.SSL_CERT_FILE).toBeUndefined();
  expect(env.NODE_EXTRA_CA_CERTS).toBeUndefined();
  expect(env.BROWSER).not.toContain(decoy.home);
  expect(env.DISPLAY).toBeUndefined();
  expect(env.TERM).toBe("dumb");
  expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  expect(env.BOCI_OFFLINE_SENTINEL_TOKEN).toBeUndefined();
  expect(capture.requests).toEqual([]);
});

test("offline isolation: hostile env is restored after success and after failure", async () => {
  const before = process.env.HOME;
  await withHostileEnv({ HOME: "/decoy-home" }, async () => {
    expect(process.env.HOME).toBe("/decoy-home");
  });
  expect(process.env.HOME).toBe(before);
  await expect(
    withHostileEnv({ HOME: "/decoy-home" }, async () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(process.env.HOME).toBe(before);
});

test("offline isolation: spawned CLI ignores decoy identity and cannot escape through inherited proxies", async () => {
  await using decoy = await createDecoyHome();
  using capture = startCaptureProxy();
  const decoyConfigBefore = await Bun.file(decoy.config).text();
  // Clearing the scheme proxies in case env must not resurrect the inherited
  // ALL_PROXY: the sandbox dead proxy is the only way out.
  const run = await withHostileEnv(hostileEnv(decoy.home, capture.url), () =>
    runCli(probe, [`http://${SENTINEL}/`], {
      env: { HTTP_PROXY: "", http_proxy: "", HTTPS_PROXY: "", https_proxy: "" },
    }).catch((e: unknown) => e as Error),
  );
  // Either the runner rejects the cleared-proxy override up front, or the
  // spawned probe runs fully sandboxed and its fetch fails at the dead proxy.
  if (!(run instanceof Error)) {
    const seen = JSON.parse(run.stdout) as Record<string, string>;
    expect(seen.tenancy).toBe(FAKE.tenancy);
    expect(seen.home).not.toBe(decoy.home);
    expect(seen.userProfile).toBe(seen.home);
    expect(seen.configFile).toBeUndefined();
    expect(seen.profile).toBeUndefined();
    expect(seen.allProxy).toBe(PROXY_ENV.ALL_PROXY);
    expect(seen.caBundle).toBeUndefined();
    expect(seen.fetchResult).toBe("error");
  }
  expect(capture.requests).toEqual([]);
  expect(await Bun.file(decoy.config).text()).toBe(decoyConfigBefore);
});

test("offline isolation: spawned runner rejects escaped destinations before launch", async () => {
  let launched = 0;
  const launcher = async () => {
    launched++;
    throw new Error("launcher must not be called");
  };
  const escapes: Record<string, string>[] = [
    { HTTPS_PROXY: `http://${SENTINEL}:3128` },
    { ALL_PROXY: `http://${SENTINEL}:3128` },
    { NO_PROXY: SENTINEL },
    { NO_PROXY: "*" },
    { HOME: "/decoy-home" },
    { USERPROFILE: "/decoy-home" },
  ];
  for (const env of escapes) {
    await expect(
      runCli(CLIS.boci, ["--version"], { env }, launcher),
      JSON.stringify(env),
    ).rejects.toThrow(/offline isolation/);
  }
  expect(launched).toBe(0);
});

test("offline isolation: in-process runner rejects escaped destinations before fetch", async () => {
  const attempted: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    attempted.push(String(input instanceof Request ? input.url : input));
    throw new Error("fake fetch: no external I/O");
  }) as unknown as typeof fetch;
  try {
    const escapes: Record<string, string>[] = [
      { HTTPS_PROXY: `http://${SENTINEL}:3128` },
      { HTTP_PROXY: `http://${SENTINEL}:3128` },
      { NO_PROXY: SENTINEL },
      { HOME: "/decoy-home" },
    ];
    for (const env of escapes) {
      await expect(
        runInProcess(
          ["os", "ns", "get", "--no-retry", "--endpoint", `http://${SENTINEL}`],
          { env },
        ),
        JSON.stringify(env),
      ).rejects.toThrow(/offline isolation/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  expect(attempted).toEqual([]);
});

test("offline isolation: in-process external target and redirect stay behind the dead proxy", async () => {
  const external = await runInProcess([
    "os",
    "ns",
    "get",
    "--no-retry",
    "--endpoint",
    `http://${SENTINEL}`,
  ]);
  expect(external.exitCode).not.toBe(0);
  expect(external.requests).toEqual([]);

  const redirect = await runInProcess(
    ["os", "ns", "get", "--no-retry", "--endpoint", "{endpoint}"],
    {
      replies: {
        status: 302,
        headers: { location: `http://${SENTINEL}/escaped` },
        body: "",
      },
    },
  );
  expect(redirect.exitCode).not.toBe(0);
  expect(redirect.requests).toHaveLength(1);
});

test("offline isolation: guard rejects direct fetch and socket connections before DNS", async () => {
  const guard = await import("../harness/offline-guard.ts");
  expect(guard.isLocalHost("127.0.0.1")).toBe(true);
  expect(guard.isLocalHost("localhost")).toBe(true);
  expect(guard.isLocalHost("::1")).toBe(true);
  expect(guard.isLocalHost(SENTINEL)).toBe(false);
  // With every proxy cleared, a direct external fetch must be rejected by the
  // guard itself, before any DNS or connection attempt.
  await withHostileEnv(
    {
      HTTPS_PROXY: "",
      HTTP_PROXY: "",
      https_proxy: "",
      http_proxy: "",
      ALL_PROXY: "",
      all_proxy: "",
      NO_PROXY: "",
      no_proxy: "",
    },
    async () => {
      await expect(fetch(`http://${SENTINEL}/`)).rejects.toThrow(
        /offline isolation/,
      );
    },
  );
  const { connect } = await import("node:net");
  expect(() => connect(80, SENTINEL)).toThrow(/offline isolation/);
});

test("offline isolation: local fake HTTP, HTTPS proxy and metadata fixtures still work", async () => {
  const http = await runInProcess(
    ["os", "ns", "get", "--no-retry", "--endpoint", "{endpoint}"],
    { replies: { body: '"fake-ns"' } },
  );
  expect(http.exitCode).toBe(0);
  expect(http.stdout).toContain("fake-ns");
  expect(http.requests).toHaveLength(1);

  const proxied = await runInProcess(["session", "refresh"], {
    config: "security_token_file=.oci/session-token\n",
    httpsProxy: true,
    sandbox: {
      files: {
        ".oci/session-token":
          "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJleHAiOjIwODQxMDAwMDAwLCJpYXQiOjIwODQxMDAwMDB9.old",
      },
      fileModes: { ".oci/session-token": 0o600 },
    },
    replies: {
      body: {
        token:
          "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJleHAiOjIwODQxMDAwMDAwLCJpYXQiOjIwODQxMDAwMDB9.new",
      },
    },
  });
  expect(proxied.exitCode).toBe(0);
  expect(proxied.requests.length).toBeGreaterThan(0);

  const metadata = await runInProcess(
    [
      "compute",
      "instance",
      "list",
      "--compartment-id",
      "test-value",
      "--endpoint",
      "{endpoint}",
      "--auth",
      "instance_principal",
      "--federation-endpoint",
      "{federation}",
    ],
    {
      env: { OCI_METADATA_BASE_URL: "{metadata}" },
      sandbox: { noConfig: true },
      instanceMetadata: true,
      replies: { body: [] },
    },
  );
  expect(metadata.exitCode).toBe(0);
  expect(metadata.requests).toHaveLength(1);
});

test("offline isolation: sandbox is cleaned up when the launcher fails", async () => {
  let home = "";
  await expect(
    runCli(CLIS.boci, ["--version"], {}, async (_cmd, io) => {
      home = io.env.HOME!;
      throw new Error("launcher boom");
    }),
  ).rejects.toThrow("launcher boom");
  expect(home).not.toBe("");
  expect(await Bun.file(join(home, ".oci", "config")).exists()).toBe(false);
});

test("offline isolation: default discovery stays offline without exact live opt-in", async () => {
  for (const value of [undefined, "", "0", "false"]) {
    expect(isLiveOptIn(value), `BOCI_LIVE=${JSON.stringify(value)}`).toBe(
      false,
    );
  }
  // The guard is installed for the whole default test process via bunfig
  // preload, and both live registrations stay behind the exact-token gate.
  const bunfig = await Bun.file(
    join(import.meta.dir, "..", "..", "bunfig.toml"),
  ).text();
  expect(bunfig).toContain("offline-preload");
  const live = await Bun.file(
    join(import.meta.dir, "..", "live", "recordings.test.ts"),
  ).text();
  expect(
    live.match(/test\.skipIf\(!isLiveOptIn\(Bun\.env\.BOCI_LIVE\)\)/g),
  ).toHaveLength(2);
});
