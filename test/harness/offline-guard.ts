// Offline guard for the default test process: the point-of-connection check
// behind the sandbox. Spawned CLIs are contained by their scrubbed sandbox
// environment (dead proxy, isolated HOME); in-process runs share this
// process, so fetch and socket connects are checked here before any DNS or
// connection attempt. Local fake endpoints, the fake HTTPS proxy and the
// fake metadata service (all 127.0.0.1) stay reachable; an external
// destination is only allowed through a local proxy (the dead proxy or a
// fake), never directly and never through an external proxy. Installed by
// test/harness/offline-preload.ts for every `bun test` run that is not an
// explicit live opt-in. Test infrastructure only: real boci network
// behaviour is untouched.
import { existsSync } from "node:fs";
import { Socket } from "node:net";
import { delimiter } from "node:path";
import { PROXY_ENV } from "./sandbox.ts";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return LOCAL_HOSTS.has(host) || host.startsWith("127.");
}

function blocked(what: string): Error {
  return new Error(
    `offline isolation: blocked ${what}; default tests must stay inside the sandbox (local fake endpoint/proxy/metadata only)`,
  );
}

/** Hostname of a proxy URL, or undefined when unset/empty/unparseable. */
function proxyHost(proxy: string | undefined): string | undefined {
  if (!proxy) return undefined;
  try {
    return new URL(proxy).hostname;
  } catch {
    return undefined;
  }
}

function noProxyMatches(
  hostname: string,
  noProxy: string | undefined,
): boolean {
  if (!noProxy) return false;
  const host = hostname.toLowerCase();
  return noProxy
    .split(",")
    .map((entry) =>
      entry.trim().toLowerCase().replace(/^\./, "").replace(/:\d+$/, ""),
    )
    .some(
      (entry) => entry === "*" || host === entry || host.endsWith(`.${entry}`),
    );
}

/**
 * Reject a fetch whose connection would leave the machine: an external
 * proxy always escapes (even for a local destination), and an external
 * destination without a local proxy escapes directly (including via a
 * NO_PROXY bypass). Redirects are re-checked by the transport's proxy
 * settings: the sandbox dead proxy refuses them locally.
 */
export function assertOfflineFetch(
  url: URL,
  initProxy: string | undefined,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return;
  let proxy = initProxy;
  if (proxy === undefined) {
    const noProxy = env.NO_PROXY ?? env.no_proxy;
    if (!noProxyMatches(url.hostname, noProxy)) {
      proxy =
        url.protocol === "https:" || url.protocol === "wss:"
          ? (env.HTTPS_PROXY ??
            env.https_proxy ??
            env.ALL_PROXY ??
            env.all_proxy)
          : (env.HTTP_PROXY ??
            env.http_proxy ??
            env.ALL_PROXY ??
            env.all_proxy);
    }
  }
  const via = proxyHost(proxy);
  if (proxy && via === undefined) {
    throw blocked(`fetch to ${url.hostname} through an unparseable proxy`);
  }
  if (via !== undefined && !isLocalHost(via)) {
    throw blocked(`fetch to ${url.hostname} through external proxy ${via}`);
  }
  if (!isLocalHost(url.hostname) && via === undefined) {
    throw blocked(`direct fetch to external host ${url.hostname}`);
  }
}

/** Extract the connect target host (and any wrapped socket) from connect arguments. */
function connectTarget(args: unknown[]): {
  host?: string;
  wrapped?: Socket;
} {
  const flat = Array.isArray(args[0]) ? args[0] : args;
  const first = flat[0] as
    Record<string, unknown> | number | string | undefined;
  if (first && typeof first === "object") {
    if (typeof first.path === "string") return {}; // IPC socket: local
    const host = first.host ?? first.hostname;
    return {
      ...(typeof host === "string" && host ? { host } : {}),
      ...(first.socket instanceof Socket ? { wrapped: first.socket } : {}),
    };
  }
  // connect(port, host, ...) form
  const host = flat[1];
  return typeof host === "string" && host ? { host } : {};
}

let installed: (() => void) | undefined;

/**
 * Install the fetch + socket guard and the dead-proxy safety net on
 * process.env. Idempotent; returns a restore function that puts back the
 * original fetch, socket connect and proxy environment.
 */
export function installOfflineGuard(): () => void {
  if (installed) return installed;

  const originalFetch = globalThis.fetch;
  const guardedFetch = (async (
    input: string | URL | Request,
    init?: RequestInit & { proxy?: string; unix?: string },
  ) => {
    if (!init?.unix) {
      const raw = input instanceof Request ? input.url : String(input);
      let url: URL | undefined;
      try {
        url = new URL(raw);
      } catch {
        url = undefined; // let fetch itself report the invalid URL
      }
      if (url) assertOfflineFetch(url, init?.proxy);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  if (typeof originalFetch.preconnect === "function") {
    guardedFetch.preconnect = (url: string | URL) => {
      assertOfflineFetch(new URL(String(url)), undefined);
      return originalFetch.preconnect(url);
    };
  }
  globalThis.fetch = guardedFetch;

  const originalConnect = Socket.prototype.connect;
  // Bun's HTTPS agent calls connect again with the target host after the
  // CONNECT tunnel to a local proxy is established; the actual TCP peer is
  // already local, so that upgrade stays inside the sandbox. Track sockets
  // that connected locally (until they close) to tell the two apart.
  const localSockets = new WeakSet<Socket>();
  Socket.prototype.connect = function (
    this: Socket,
    ...args: unknown[]
  ): Socket {
    const { host, wrapped } = connectTarget(args);
    if (host !== undefined && isLocalHost(host) && !localSockets.has(this)) {
      localSockets.add(this);
      this.once("close", () => localSockets.delete(this));
    }
    const tunneled =
      localSockets.has(this) ||
      (wrapped !== undefined && localSockets.has(wrapped));
    if (host !== undefined && !isLocalHost(host) && !tunneled) {
      throw blocked(`socket connection to external host ${host}`);
    }
    return (originalConnect as (...a: unknown[]) => Socket).apply(this, args);
  } as typeof Socket.prototype.connect;

  const savedEnv = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(PROXY_ENV)) {
    savedEnv.set(key, process.env[key]);
    process.env[key] = value;
  }

  installed = () => {
    globalThis.fetch = originalFetch;
    Socket.prototype.connect = originalConnect;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    installed = undefined;
  };
  return installed;
}

/** Re-assert the dead-proxy safety net (hostile code may have mutated it). */
export function assertProxySafetyNet(): void {
  for (const [key, value] of Object.entries(PROXY_ENV)) {
    process.env[key] = value;
  }
}

const SCHEME_PROXY_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "FTP_PROXY",
  "ftp_proxy",
];
const HOME_KEYS = [
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
];
/** Path-valued settings: synthetic missing paths are fine, real files outside the sandbox are not. */
const PATH_KEYS = [
  "OCI_CLI_CONFIG_FILE",
  "OCI_CLI_RC_FILE",
  "OCI_CLI_KEY_FILE",
  "OCI_CLI_SECURITY_TOKEN_FILE",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
];
const URL_KEYS = [
  "OCI_METADATA_BASE_URL",
  "OCI_CLI_FEDERATION_ENDPOINT",
  "OCI_RESOURCE_PRINCIPAL_RPT_ENDPOINT",
  "OCI_RESOURCE_PRINCIPAL_RPST_ENDPOINT",
];
const FORBIDDEN_CASE_KEYS = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "NODE_OPTIONS",
  "PYTHONPATH",
  "PYTHONHOME",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "SSH_AUTH_SOCK",
];

function resolveInSandbox(value: string, home: string): string {
  const path = value.replaceAll("\\", "/");
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}/${path.slice(2)}`;
  if (path.startsWith("/") || /^[A-Za-z]:\//.test(path)) return path;
  return `${home}/${path}`;
}

function insideHome(path: string, home: string): boolean {
  return path === home || path.startsWith(`${home}/`);
}

/**
 * Validate case-specific synthetic env overrides (already placeholder-
 * substituted) against the sandbox: they may point at local fakes and
 * sandbox files, but must not reintroduce an external proxy, a NO_PROXY
 * bypass, a home outside the sandbox, a real config/CA/browser path, an
 * external metadata/federation endpoint, or code-injection hooks. Empty
 * scheme proxies are allowed: the sandbox ALL_PROXY dead proxy still
 * contains the fallback. Throws before anything is launched or fetched.
 */
export function assertOfflineCaseEnv(
  env: Record<string, string>,
  home: string,
): void {
  for (const key of FORBIDDEN_CASE_KEYS) {
    if (env[key] !== undefined) {
      throw blocked(`case env ${key} (code/display escape hatch)`);
    }
  }
  for (const key of SCHEME_PROXY_KEYS) {
    const value = env[key];
    if (value === undefined || value === "") continue;
    const host = proxyHost(value);
    if (host === undefined || !isLocalHost(host)) {
      throw blocked(`case env ${key}=${value} (external proxy)`);
    }
  }
  for (const key of ["ALL_PROXY", "all_proxy"]) {
    const value = env[key];
    if (value === undefined) continue;
    const host = proxyHost(value);
    if (host === undefined || !isLocalHost(host)) {
      throw blocked(
        `case env ${key}=${value} (cleared/external fallback proxy)`,
      );
    }
  }
  for (const key of ["NO_PROXY", "no_proxy"]) {
    const value = env[key];
    if (value === undefined || value === "") continue;
    for (const entry of value.split(",")) {
      const host = entry
        .trim()
        .toLowerCase()
        .replace(/^\./, "")
        .replace(/:\d+$/, "");
      if (host && !isLocalHost(host)) {
        throw blocked(`case env ${key}=${value} (proxy bypass for ${host})`);
      }
    }
  }
  for (const key of HOME_KEYS) {
    const value = env[key];
    if (value === undefined) continue;
    if (!insideHome(resolveInSandbox(value, home), home)) {
      throw blocked(`case env ${key}=${value} (home outside the sandbox)`);
    }
  }
  const drive = /^[A-Za-z]:/.exec(home)?.[0] ?? "";
  if (
    env.HOMEDRIVE !== undefined &&
    env.HOMEDRIVE !== "" &&
    env.HOMEDRIVE.toLowerCase() !== drive.toLowerCase()
  ) {
    throw blocked(`case env HOMEDRIVE=${env.HOMEDRIVE} (outside the sandbox)`);
  }
  if (env.HOMEPATH !== undefined) {
    const homePath = drive ? home.slice(2) : home;
    const value = env.HOMEPATH.replaceAll("\\", "/");
    if (value !== homePath && !value.startsWith(`${homePath}/`)) {
      throw blocked(`case env HOMEPATH=${env.HOMEPATH} (outside the sandbox)`);
    }
  }
  for (const key of PATH_KEYS) {
    const value = env[key];
    if (value === undefined || value === "") continue;
    const resolved = resolveInSandbox(value, home);
    if (!insideHome(resolved, home) && existsSync(resolved)) {
      throw blocked(`case env ${key}=${value} (real path outside the sandbox)`);
    }
  }
  for (const key of URL_KEYS) {
    const value = env[key];
    if (value === undefined || value === "") continue;
    let host: string | undefined;
    try {
      host = new URL(value).hostname;
    } catch {
      host = undefined;
    }
    if (host === undefined || !isLocalHost(host)) {
      throw blocked(`case env ${key}=${value} (external endpoint)`);
    }
  }
  if (env.BROWSER !== undefined) {
    for (const entry of env.BROWSER.split(delimiter)) {
      const bin = entry.trim().split(/\s+/)[0];
      if (!bin) continue;
      if (!bin.includes("/") && !bin.includes("\\")) {
        throw blocked(`case env BROWSER=${env.BROWSER} (real browser opener)`);
      }
      const resolved = resolveInSandbox(bin, home);
      if (!insideHome(resolved, home) && existsSync(resolved)) {
        throw blocked(
          `case env BROWSER=${env.BROWSER} (real browser outside the sandbox)`,
        );
      }
    }
  }
}
