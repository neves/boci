import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Env } from "../lib/io.ts";
import { isNoProxyHost } from "../utils/isNoProxyHost.ts";
import { expandUser } from "./config.ts";

type CachedCaBundle = {
  mtimeMs: number;
  size: number;
  pem: string;
};

const MAX_CA_BUNDLE_CACHE_ENTRIES = 64;
const caBundleCache = new Map<string, CachedCaBundle>();

function readCachedCaBundle(resolvedCa: string): string | undefined {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(resolvedCa);
  } catch {
    caBundleCache.delete(resolvedCa);
    return undefined;
  }
  const cached = caBundleCache.get(resolvedCa);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    return cached.pem;
  }
  const pem = readFileSync(resolvedCa, "utf8");
  if (
    !caBundleCache.has(resolvedCa) &&
    caBundleCache.size >= MAX_CA_BUNDLE_CACHE_ENTRIES
  ) {
    const oldest = caBundleCache.keys().next().value;
    if (oldest !== undefined) caBundleCache.delete(oldest);
  }
  caBundleCache.set(resolvedCa, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    pem,
  });
  return pem;
}

/** Resolve proxy URL and custom CA bundle from invocation env (mirrors Python requests). */
export function fetchTransportFromEnv(
  url: string,
  env: Env,
  cwd: string,
): { proxy?: string; tls?: { ca: string } } {
  const parsed = new URL(url);
  const noProxy = env.NO_PROXY ?? env.no_proxy;
  let proxy: string | undefined;
  if (!isNoProxyHost(parsed.hostname, noProxy)) {
    const raw =
      parsed.protocol === "https:"
        ? (env.HTTPS_PROXY ?? env.https_proxy)
        : (env.HTTP_PROXY ?? env.http_proxy);
    if (raw) proxy = raw;
  }
  const caPath = env.REQUESTS_CA_BUNDLE ?? env.CURL_CA_BUNDLE;
  let tls: { ca: string } | undefined;
  if (caPath) {
    const resolvedCa = resolve(cwd, expandUser(caPath, env));
    const ca = readCachedCaBundle(resolvedCa);
    if (ca !== undefined) {
      tls = { ca };
    }
  }
  return {
    ...(proxy ? { proxy } : {}),
    ...(tls ? { tls } : {}),
  };
}
