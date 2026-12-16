import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  deleteTaggedBucket,
  TEST_BUCKET_PREFIX,
  TEST_BUCKET_TAG,
  type CliResult,
} from "../harness/bucket-cleanup.ts";

// Synthetic identities only: this suite must never contact OCI.
const NAMESPACE = "fake-namespace";
const NAME = "boci-parity-fake-bucket";
const PROFILE = "fake-profile";

const GET_ARGV = [
  "os",
  "bucket",
  "get",
  "--namespace-name",
  NAMESPACE,
  "--name",
  NAME,
  "--no-retry",
];
const DELETE_ARGV = [
  "os",
  "bucket",
  "delete",
  "--namespace-name",
  NAMESPACE,
  "--name",
  NAME,
  "--force",
  "--no-retry",
];

function result(stdout: string, exitCode = 0): CliResult {
  return { stdout, stderr: "", exitCode };
}

function bucketJson(tags: unknown): string {
  return JSON.stringify({ data: { "freeform-tags": tags } });
}

/** Recorder returning a queue of synthetic results, tracing every call. */
function fakeRecorder(queue: (CliResult | Error)[]) {
  const trace: { argv: string[]; profile: string }[] = [];
  const record = async (argv: string[], profile: string) => {
    trace.push({ argv: [...argv], profile });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected CLI call: ${argv.join(" ")}`);
    if (next instanceof Error) throw next;
    return next;
  };
  return { record, trace };
}

test("bucket cleanup: missing tag means one lookup and zero deletes, even with the name prefix", async () => {
  const { record, trace } = fakeRecorder([result(bucketJson({}))]);
  await deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE);
  expect(trace).toEqual([{ argv: GET_ARGV, profile: PROFILE }]);
});

const REJECTED: [string, CliResult | Error][] = [
  ["missing data", result(JSON.stringify({}))],
  ["null data", result(JSON.stringify({ data: null }))],
  ["missing freeform-tags", result(JSON.stringify({ data: {} }))],
  ["unrelated tag", result(bucketJson({ other: "true" }))],
  ["boolean true tag", result(bucketJson({ "boci-parity": true }))],
  ["false tag", result(bucketJson({ "boci-parity": "false" }))],
  ["nonzero exit with a matching tag", result(bucketJson(TEST_BUCKET_TAG), 1)],
];

for (const [label, lookup] of REJECTED) {
  test(`bucket cleanup: ${label} stops at get with zero deletes`, async () => {
    const { record, trace } = fakeRecorder([lookup]);
    await deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE);
    expect(trace).toEqual([{ argv: GET_ARGV, profile: PROFILE }]);
  });
}

test("bucket cleanup: invalid JSON lookup prevents deletion", async () => {
  const { record, trace } = fakeRecorder([result("not json")]);
  await expect(
    deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE),
  ).rejects.toThrow();
  expect(trace).toEqual([{ argv: GET_ARGV, profile: PROFILE }]);
});

test("bucket cleanup: thrown lookup prevents deletion", async () => {
  const { record, trace } = fakeRecorder([new Error("lookup exploded")]);
  await expect(
    deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE),
  ).rejects.toThrow("lookup exploded");
  expect(trace).toEqual([{ argv: GET_ARGV, profile: PROFILE }]);
});

test("bucket cleanup: exact string true tag permits one delete of the checked target, get before delete", async () => {
  const { record, trace } = fakeRecorder([
    result(bucketJson({ ...TEST_BUCKET_TAG, other: "x" })),
    result(""),
  ]);
  await deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE);
  expect(trace).toEqual([
    { argv: GET_ARGV, profile: PROFILE },
    { argv: DELETE_ARGV, profile: PROFILE },
  ]);
});

test("bucket cleanup: failed delete is observable as a rejection", async () => {
  const { record, trace } = fakeRecorder([
    result(bucketJson(TEST_BUCKET_TAG)),
    { stdout: "", stderr: "delete failed", exitCode: 1 },
  ]);
  await expect(
    deleteTaggedBucket(record, NAMESPACE, NAME, PROFILE),
  ).rejects.toThrow(/delete/);
  expect(trace).toEqual([
    { argv: GET_ARGV, profile: PROFILE },
    { argv: DELETE_ARGV, profile: PROFILE },
  ]);
});

test("bucket cleanup: creation path retains the name prefix and tag, and cleanup uses the tested operation", async () => {
  expect(TEST_BUCKET_PREFIX).toBe("boci-parity-");
  expect(TEST_BUCKET_TAG).toEqual({ "boci-parity": "true" });
  const live = await Bun.file(
    join(import.meta.dir, "..", "live", "recordings.test.ts"),
  ).text();
  expect(live).toContain("TEST_BUCKET_PREFIX");
  expect(live).toContain("JSON.stringify(TEST_BUCKET_TAG)");
  expect(live).toContain(
    "deleteTaggedBucket(recordLive, namespace, name, liveProfile)",
  );
});

test("bucket cleanup: harness module has no registration or I/O side effects", async () => {
  const source = await Bun.file(
    join(import.meta.dir, "..", "harness", "bucket-cleanup.ts"),
  ).text();
  for (const forbidden of ["bun:test", "Bun.env", "fetch(", ".oci", "spawn"]) {
    expect(source).not.toContain(forbidden);
  }
});
