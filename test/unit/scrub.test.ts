import { expect, test } from "bun:test";
import {
  FAKE_FINGERPRINT,
  FAKE_NAMESPACE,
  persistRecording,
  type Recording,
  scrub,
  scrubOcid,
  validateRecording,
} from "../harness/record.ts";

const tenancy =
  "ocid1.tenancy.oc1..aaaaaaaarealtenancyuniquepart1234567890abcdefghijklmnopq";
const compartment =
  "ocid1.compartment.oc1..aaaaaaaarealcompartmentpart0987654321zyxwvutsrqponmlkj";
const instance = "ocid1.instance.oc1.sa-vinhedo-1.anrhkljrrealinstancepart";

test("OCIDs keep type, realm, region and length but lose the unique part", () => {
  const fake = scrubOcid(instance);
  expect(fake.startsWith("ocid1.instance.oc1.sa-vinhedo-1.")).toBe(true);
  expect(fake).toHaveLength(instance.length);
  expect(fake).not.toContain("realinstance");
});

test("scrubbing is deterministic so references stay consistent", () => {
  expect(scrubOcid(compartment)).toBe(scrubOcid(compartment));
  expect(scrubOcid(compartment)).not.toBe(scrubOcid(tenancy));
});

test("scrub replaces OCIDs, the namespace and the fingerprint everywhere", () => {
  const text = JSON.stringify({
    url: `https://objectstorage.sa-vinhedo-1.oraclecloud.com/n/myrealns/b?compartmentId=${compartment}`,
    auth: `keyId="${tenancy}/ocid1.user.oc1..aaaaaaaauser/12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0"`,
    data: { namespace: "myrealns", "compartment-id": compartment },
  });
  const out = scrub(text, {
    namespace: "myrealns",
    fingerprint: "12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0",
  });
  expect(out).not.toContain("myrealns");
  expect(out).not.toContain("realcompartment");
  expect(out).not.toContain("realtenancy");
  expect(out).not.toContain("12:34:56:78");
  expect(out).toContain("/n/bocifakens/b?");
});

test("namespace is only replaced as a whole token", () => {
  expect(scrub("ns abc abcdef", { namespace: "abc" })).toBe(
    "ns bocifakens abcdef",
  );
});

test("signature values are removed", () => {
  const json = JSON.stringify({
    a: 'Signature headers="date",signature="QUJDRA==",version="1"',
  });
  expect(scrub(json, {})).not.toContain("QUJDRA==");
});

// Recording sanitization: synthetic identities only, never a real profile.
// The raw exchange below is what scrub is expected to sanitize; each leak
// case then introduces one form scrub cannot rewrite (encoded, escaped,
// embedded, base64, differently-cased) and asserts validation rejects it
// before anything is written, without echoing the leaked value.
const syntheticNamespace = "syntheticns123";
const syntheticFingerprint = "12:34:56:78:9a:bc:de:f0:12:34:56:78:9a:bc:de:f0";
const syntheticUser =
  "ocid1.user.oc1..aaaaaaaasyntheticuserpart1234567890abcdefghijklmnop";
const syntheticSignature = "c3ludGhldGljc2lnbmF0dXJl";
const syntheticSecrets = {
  namespace: syntheticNamespace,
  fingerprint: syntheticFingerprint,
  ocids: [tenancy, syntheticUser],
};

function syntheticRecording(): Recording {
  return {
    id: "synthetic-recording",
    argv: ["os", "bucket", "list", "--compartment-id", compartment],
    referenceVersion: "0.0.0-synthetic",
    exchanges: [
      {
        request: {
          method: "GET",
          url: `https://objectstorage.sa-vinhedo-1.oraclecloud.com/n/${syntheticNamespace}/b?compartmentId=${compartment}`,
          headers: {
            authorization: `Signature algorithm="rsa-sha256",headers="date (request-target) host",keyId="${tenancy}/${syntheticUser}/${syntheticFingerprint}",signature="${syntheticSignature}==",version="1"`,
          },
          body: { text: "" },
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            text: JSON.stringify({
              namespace: syntheticNamespace,
              compartmentId: compartment,
              nested: { id: instance, compartmentId: compartment },
              note: "unrelated text stays",
            }),
          },
        },
      },
    ],
  };
}

async function expectRejected(
  recording: Recording,
  field: string,
  leaked: string,
) {
  const writes: string[] = [];
  let error: unknown;
  try {
    await persistRecording(recording, syntheticSecrets, async (_path, text) => {
      writes.push(text);
    });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  const message = (error as Error).message;
  expect(message).toContain("synthetic-recording");
  expect(message).toContain(field);
  expect(message).not.toContain(leaked);
  expect(writes).toEqual([]);
}

test("recording sanitization persists the scrubbed exchange once", async () => {
  const writes: { path: string; text: string }[] = [];
  await persistRecording(
    syntheticRecording(),
    syntheticSecrets,
    async (path, text) => {
      writes.push({ path, text });
    },
  );
  expect(writes).toHaveLength(1);
  const text = writes[0]!.text;
  for (const secret of [
    syntheticNamespace,
    syntheticFingerprint,
    syntheticSignature,
    "realtenancy",
    "syntheticuser",
    "realcompartment",
    "realinstance",
  ]) {
    expect(text).not.toContain(secret);
  }
  expect(text).toContain(FAKE_NAMESPACE);
  expect(text).toContain(FAKE_FINGERPRINT);
  expect(text).toContain("unrelated text stays");
  const parsed = JSON.parse(text) as Recording;
  const body = JSON.parse(parsed.exchanges[0]!.response.body.text!) as {
    compartmentId: string;
    nested: { compartmentId: string; id: string };
  };
  // Repeated references scrub to the same deterministic fake ID.
  expect(body.compartmentId).toBe(scrubOcid(compartment));
  expect(body.nested.compartmentId).toBe(body.compartmentId);
  expect(body.nested.id).toBe(scrubOcid(instance));
  // The sanitized counterpart also passes offline, with no secrets at hand.
  expect(() => validateRecording(parsed)).not.toThrow();
});

test("recording sanitization rejects a percent-encoded OCID in the URL", async () => {
  const recording = syntheticRecording();
  recording.exchanges[0]!.request.url += `&tenancyId=${tenancy.replaceAll(".", "%2E")}`;
  await expectRejected(recording, "exchanges[0].request.url", "realtenancy");
});

test("recording sanitization rejects a unicode-escaped OCID in nested response text", async () => {
  const recording = syntheticRecording();
  recording.exchanges[0]!.response.body.text = JSON.stringify({
    nested: { id: `\\u006f${syntheticUser.slice(1)}` },
  });
  await expectRejected(
    recording,
    "exchanges[0].response.body.text",
    "syntheticuser",
  );
});

test("recording sanitization rejects an upper-case fingerprint", async () => {
  const recording = syntheticRecording();
  const headers = recording.exchanges[0]!.request.headers;
  headers.authorization = headers.authorization!.replace(
    syntheticFingerprint,
    syntheticFingerprint.toUpperCase(),
  );
  await expectRejected(
    recording,
    "exchanges[0].request.headers.authorization",
    syntheticFingerprint.toUpperCase(),
  );
});

test("recording sanitization rejects the namespace embedded in other text", async () => {
  const recording = syntheticRecording();
  recording.exchanges[0]!.response.body.text = JSON.stringify({
    note: `x${syntheticNamespace}x`,
  });
  await expectRejected(
    recording,
    "exchanges[0].response.body.text",
    syntheticNamespace,
  );
});

test("recording sanitization rejects a percent-encoded namespace in the URL path", async () => {
  const recording = syntheticRecording();
  recording.exchanges[0]!.request.url =
    recording.exchanges[0]!.request.url.replace(
      `/n/${syntheticNamespace}/`,
      `/n/%73${syntheticNamespace.slice(1)}/`,
    );
  await expectRejected(
    recording,
    "exchanges[0].request.url",
    syntheticNamespace.slice(1),
  );
});

test("recording sanitization rejects a signature scrub cannot rewrite", async () => {
  const recording = syntheticRecording();
  const headers = recording.exchanges[0]!.request.headers;
  headers.authorization = headers.authorization!.replace(
    `${syntheticSignature}==`,
    "c3ludGhldGlj-LXNpZ25hdHVyZQ_",
  );
  await expectRejected(
    recording,
    "exchanges[0].request.headers.authorization",
    "c3ludGhldGlj-LXNpZ25hdHVyZQ_",
  );
});

test("recording sanitization rejects identifiers hidden in a base64 body", async () => {
  const recording = syntheticRecording();
  recording.exchanges[0]!.response.body = {
    base64: Buffer.from(JSON.stringify({ tenancyId: tenancy })).toString(
      "base64",
    ),
  };
  await expectRejected(
    recording,
    "exchanges[0].response.body.base64",
    "realtenancy",
  );
});

test("recording sanitization offline scan rejects unknown identity values", () => {
  const sanitized = JSON.parse(
    scrub(JSON.stringify(syntheticRecording()), syntheticSecrets),
  ) as Recording;
  expect(() => validateRecording(sanitized)).not.toThrow();

  const cases: [string, (r: Recording) => void, string][] = [
    [
      "namespace field",
      (r) => {
        r.exchanges[0]!.response.body.text = JSON.stringify({
          namespace: "otherns999",
        });
      },
      "otherns999",
    ],
    [
      "region OCID",
      (r) => {
        r.exchanges[0]!.response.body.text = JSON.stringify({
          nested: { id: instance },
        });
      },
      "realinstance",
    ],
    [
      "fingerprint",
      (r) => {
        r.exchanges[0]!.request.headers.authorization = `keyId="${scrubOcid(tenancy)}/${scrubOcid(syntheticUser)}/${syntheticFingerprint}",signature="scrubbed"`;
      },
      syntheticFingerprint,
    ],
    [
      "signature",
      (r) => {
        r.exchanges[0]!.request.headers.authorization = `keyId="${scrubOcid(tenancy)}/${scrubOcid(syntheticUser)}/${FAKE_FINGERPRINT}",signature="${syntheticSignature}"`;
      },
      syntheticSignature,
    ],
    [
      "argv namespace",
      (r) => {
        r.argv = ["os", "bucket", "list", "--namespace-name", "otherns999"];
      },
      "otherns999",
    ],
    [
      "url namespace",
      (r) => {
        r.exchanges[0]!.request.url =
          "https://objectstorage.sa-vinhedo-1.oraclecloud.com/n/otherns999/b";
      },
      "otherns999",
    ],
  ];
  for (const [name, mutate, leaked] of cases) {
    const recording = structuredClone(sanitized);
    mutate(recording);
    let error: unknown;
    try {
      validateRecording(recording);
    } catch (e) {
      error = e;
    }
    expect(error, name).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message, name).toContain("synthetic-recording");
    expect(message, name).not.toContain(leaked);
  }
});

test("recording sanitization errors never echo a leaking recording id", () => {
  const recording = syntheticRecording();
  recording.id = tenancy;
  let error: unknown;
  try {
    validateRecording(recording, syntheticSecrets);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).not.toContain("realtenancy");
});
