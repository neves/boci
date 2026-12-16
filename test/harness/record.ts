// Live Recordings: run the Reference CLI against the real account with the
// sitecustomize hook (tools/record), then scrub identifying values before saving.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIS } from "./runner.ts";

const ROOT = join(import.meta.dir, "..", "..");
export const RECORDINGS_DIR = join(ROOT, "test", "recordings");

export const FAKE_NAMESPACE = "bocifakens";
export const FAKE_FINGERPRINT =
  "00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00";

type Body = { text?: string; base64?: string; stream?: boolean };
export type Exchange = {
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: Body;
  };
  response: { status: number; headers: Record<string, string>; body: Body };
};
export type Recording = {
  id: string;
  argv: string[];
  referenceVersion: string;
  exchanges: Exchange[];
};

const OCID =
  /ocid1\.([a-z0-9_]+)\.([a-z0-9]+)\.([a-z0-9-]*)\.([A-Za-z0-9_-]+)/g;

/** Same type/realm/region/length, deterministic fake unique part. */
export function scrubOcid(ocid: string): string {
  return ocid.replace(
    OCID,
    (_m, type: string, realm: string, region: string, unique: string) => {
      let fake = "boci";
      for (let i = 0; fake.length < unique.length; i++) {
        fake += Bun.hash(`${unique}:${i}`).toString(36);
      }
      return `ocid1.${type}.${realm}.${region}.${fake.slice(0, unique.length)}`;
    },
  );
}

export type Secrets = {
  namespace?: string;
  fingerprint?: string;
  ocids?: string[];
};

export function scrub(text: string, secrets: Secrets): string {
  // Real signatures are useless after the clock-skew window, but never publish them.
  let out = scrubOcid(text).replace(
    /signature=\\?"[A-Za-z0-9+/=]+\\?"/g,
    'signature=\\"scrubbed\\"',
  );
  if (secrets.fingerprint)
    out = out.replaceAll(secrets.fingerprint, FAKE_FINGERPRINT);
  if (secrets.namespace) {
    const ns = secrets.namespace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(
      new RegExp(`(?<![A-Za-z0-9])${ns}(?![A-Za-z0-9])`, "g"),
      FAKE_NAMESPACE,
    );
  }
  return out;
}

// Recording sanitization invariants, enforced on the persistence path
// (persistRecording scrubs the complete serialized Recording, validates it,
// and only then writes) and offline on every committed Recording
// (validateRecording with no secrets, so no workstation credentials needed).
//
// Recognizable forms are enforced offline: every OCID must carry the
// deterministic fake unique part scrubOcid emits, every fingerprint-shaped
// value must be FAKE_FINGERPRINT, every signature value must be "scrubbed",
// keyId must be fake-tenancy/fake-user/FAKE_FINGERPRINT, and identity-bearing
// fields (namespace keys, /n/<namespace>/ URL segments, namespace query and
// argv flags, tenancy/user/compartment ID keys) must hold the fake values.
// Escaped JSON (including \uXXXX), percent-encoded URL values, nested JSON
// response text and base64 bodies are decoded before scanning, so a leak
// scrub could not rewrite is rejected instead of persisted. Errors name only
// the Recording id and the field path, never the offending value.
//
// Checks that need the original secrets, available only while recording: the
// raw namespace, fingerprint and tenancy/user OCIDs must not survive anywhere
// in any decoded form, including embedded inside other text. Offline, an
// arbitrary unknown namespace in prose (or in a non-identity field such as a
// "data" payload) cannot be inferred reliably and is not flagged; only the
// identity-bearing fields above are. Validation fails closed: a value that
// merely looks like an identifier (an example OCID, a non-OCI signature, a
// /n/ path on an unrelated URL) is rejected for a human to review.
const OCID_SCAN =
  /ocid1\.([a-z0-9_]+)\.([a-z0-9]+)\.([a-z0-9-]*)\.([A-Za-z0-9_-]+)/gi;
const FAKE_OCID_UNIQUE = /^boci[0-9a-z]*$/;

function isFakeOcid(value: string): boolean {
  const match =
    /^ocid1\.[a-z0-9_]+\.[a-z0-9]+\.[a-z0-9-]*\.([A-Za-z0-9_-]+)$/i.exec(value);
  return match !== null && FAKE_OCID_UNIQUE.test(match[1]!);
}

function percentDecode(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function jsonUnescape(text: string): string {
  return text
    .replace(/\\u([0-9a-f]{4})/gi, (_m, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\(.)/g, "$1");
}

/** The text plus its decoded forms, so encoded leaks cannot slip past. */
function decodedVariants(text: string): string[] {
  const variants = new Set([text]);
  for (let round = 0; round < 3; round++) {
    for (const variant of [...variants]) {
      variants.add(percentDecode(variant));
      variants.add(jsonUnescape(variant));
    }
  }
  return [...variants];
}

export function validateRecording(
  recording: Recording,
  secrets: Secrets = {},
): void {
  // The id is named in errors, unless the id itself looks like a leak.
  const idIsSafe =
    /^[\w.-]+$/.test(recording.id) &&
    !/ocid1\.|signature=/i.test(recording.id) &&
    ![secrets.namespace, secrets.fingerprint, ...(secrets.ocids ?? [])].some(
      (secret) => secret && recording.id.includes(secret),
    );
  const label = idIsSafe ? `recording ${recording.id} ` : "recording ";
  const fail = (field: string): never => {
    throw new Error(`${label}failed sanitization at ${field || "(root)"}`);
  };

  const checkKeyId = (value: string, field: string) => {
    const parts = value.split("/");
    if (
      parts.length !== 3 ||
      !isFakeOcid(parts[0]!) ||
      !isFakeOcid(parts[1]!) ||
      parts[2] !== FAKE_FINGERPRINT
    ) {
      fail(field);
    }
  };

  const scanText = (text: string, field: string) => {
    for (const variant of decodedVariants(text)) {
      for (const match of variant.matchAll(OCID_SCAN)) {
        if (!FAKE_OCID_UNIQUE.test(match[4]!)) fail(field);
      }
      for (const match of variant.matchAll(
        /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{2}:){15}[0-9a-fA-F]{2}(?![0-9a-fA-F:])/g,
      )) {
        if (match[0] !== FAKE_FINGERPRINT) fail(field);
      }
      for (const match of variant.matchAll(
        /signature\s*=\s*\\?"([^"\\]*)\\?"/gi,
      )) {
        if (match[1] !== "scrubbed") fail(field);
      }
      for (const match of variant.matchAll(
        /signature\s*=\s*\\?'([^'\\]*)\\?'/gi,
      )) {
        if (match[1] !== "scrubbed") fail(field);
      }
      for (const match of variant.matchAll(
        /signature\s*=\s*([A-Za-z0-9+/=_-]{8,})/gi,
      )) {
        if (match[1] !== "scrubbed") fail(field);
      }
      for (const match of variant.matchAll(/"signature"\s*:\s*"([^"]*)"/gi)) {
        if (match[1] !== "scrubbed") fail(field);
      }
      for (const match of variant.matchAll(
        /"(?:namespace|namespaceName|namespace-name)"\s*:\s*"([^"]*)"/g,
      )) {
        if (match[1] !== "" && match[1] !== FAKE_NAMESPACE) fail(field);
      }
      for (const match of variant.matchAll(/keyId\s*=\s*\\?"([^"\\]*)\\?"/gi)) {
        checkKeyId(match[1]!, field);
      }
      for (const match of variant.matchAll(
        /oraclecloud\.com\/n\/([^/?#\s"'\\]+)/g,
      )) {
        if (match[1] !== FAKE_NAMESPACE) fail(field);
      }
      for (const match of variant.matchAll(
        /(?:^|[\s"'(])\/n\/([^/?#\s"'\\]+)/g,
      )) {
        if (match[1] !== FAKE_NAMESPACE) fail(field);
      }
      for (const match of variant.matchAll(
        /[?&](?:namespace|namespaceName|namespace-name)=([^&#\s"'\\]+)/g,
      )) {
        if (match[1] !== FAKE_NAMESPACE) fail(field);
      }
      for (const match of variant.matchAll(
        /--(?:namespace|namespace-name)(?:=|\s+)([^\s"'\\]+)/g,
      )) {
        if (match[1] !== FAKE_NAMESPACE) fail(field);
      }
      // Known raw secrets must not survive in any form. Strip the fake
      // placeholders first so a secret that is a substring of its own
      // placeholder does not false-positive.
      const stripped = variant
        .replaceAll(FAKE_NAMESPACE, "")
        .replaceAll(FAKE_FINGERPRINT, "")
        .replace(OCID_SCAN, (m, _t, _r, _g, unique: string) =>
          FAKE_OCID_UNIQUE.test(unique) ? "" : m,
        );
      if (secrets.namespace && stripped.includes(secrets.namespace)) {
        fail(field);
      }
      if (
        secrets.fingerprint &&
        stripped.toLowerCase().includes(secrets.fingerprint.toLowerCase())
      ) {
        fail(field);
      }
      for (const ocid of secrets.ocids ?? []) {
        if (ocid && stripped.includes(ocid)) fail(field);
      }
    }
  };

  const identityKeys: Record<string, (value: string, field: string) => void> = {
    namespace: (value, field) => {
      if (value !== "" && value !== FAKE_NAMESPACE) fail(field);
    },
    namespacename: (value, field) => {
      if (value !== "" && value !== FAKE_NAMESPACE) fail(field);
    },
    fingerprint: (value, field) => {
      if (value !== "" && value !== FAKE_FINGERPRINT) fail(field);
    },
    signature: (value, field) => {
      if (value !== "scrubbed") fail(field);
    },
    keyid: checkKeyId,
    tenancyid: (value, field) => {
      if (value !== "" && !isFakeOcid(value)) fail(field);
    },
    userid: (value, field) => {
      if (value !== "" && !isFakeOcid(value)) fail(field);
    },
    compartmentid: (value, field) => {
      if (value !== "" && !isFakeOcid(value)) fail(field);
    },
  };

  const argvFlags: Record<string, (value: string, field: string) => void> = {
    "--namespace": identityKeys.namespace!,
    "--namespace-name": identityKeys.namespace!,
    "--fingerprint": identityKeys.fingerprint!,
    "--compartment-id": identityKeys.compartmentid!,
    "--tenancy-id": identityKeys.tenancyid!,
    "--user-id": identityKeys.userid!,
  };

  const walk = (value: unknown, field: string, depth: number): void => {
    if (typeof value === "string") {
      if (field.endsWith(".body.base64")) {
        // The harness base64-encodes non-UTF-8 bodies; scan what it decodes
        // to, not the encoded text itself.
        const decoded = Buffer.from(value, "base64").toString("latin1");
        walkNested(decoded, field, depth);
        scanText(decoded, field);
        return;
      }
      walkNested(value, field, depth);
      scanText(value, field);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        const itemField = `${field}[${index}]`;
        if (typeof item === "string" && argvFlags[item]) {
          const next = value[index + 1];
          if (typeof next === "string") {
            argvFlags[item]!(next, `${field}[${index + 1}]`);
          }
        }
        walk(item, itemField, depth);
      });
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        // A leaking key is reported at its parent field, never echoed.
        scanText(key, field);
        const itemField = field ? `${field}.${key}` : key;
        const check = identityKeys[key.toLowerCase().replace(/[-_]/g, "")];
        if (check && typeof item === "string") check(item, itemField);
        walk(item, itemField, depth);
      }
    }
  };

  // Response/request bodies are JSON text: walk them too so identity fields
  // nested inside are checked and reported at their nested path.
  const walkNested = (text: string, field: string, depth: number) => {
    const trimmed = text.trim();
    if (depth >= 4 || !(trimmed.startsWith("{") || trimmed.startsWith("["))) {
      return;
    }
    try {
      walk(JSON.parse(trimmed) as unknown, field, depth + 1);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
  };

  walk(recording, "", 0);
}

/**
 * The only Recording writer: scrub the complete serialized Recording,
 * validate it (with the known secrets while they are available), and write
 * only if validation passes. Returns the path written.
 */
export async function persistRecording(
  recording: Recording,
  secrets: Secrets,
  write: (path: string, text: string) => Promise<unknown> = async (
    path,
    text,
  ) => {
    await Bun.write(path, text);
  },
): Promise<string> {
  if (!/^[\w.-]+$/.test(recording.id) || recording.id.includes("..")) {
    throw new Error("recording failed sanitization at id");
  }
  const text = scrub(JSON.stringify(recording, null, 2), secrets);
  validateRecording(JSON.parse(text) as Recording, secrets);
  const path = join(RECORDINGS_DIR, `${recording.id}.json`);
  await write(path, `${text}\n`);
  return path;
}

/** Run the Reference CLI live with the given profile and capture its HTTP exchanges. */
export async function recordLive(argv: string[], profile: string) {
  const dir = await mkdtemp(join(tmpdir(), "boci-record-"));
  const file = join(dir, "exchanges.jsonl");
  try {
    const proc = Bun.spawn([...CLIS.oci, ...argv, "--profile", profile], {
      env: {
        ...process.env,
        PYTHONPATH: join(ROOT, "tools", "record"),
        BOCI_RECORD_FILE: file,
        OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING: "True",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const f = Bun.file(file);
    const exchanges = (await f.exists())
      ? ((await f.text())
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l)) as Exchange[])
      : [];
    return { stdout, stderr, exitCode, exchanges };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
