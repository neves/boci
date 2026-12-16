// Tagged-bucket cleanup for the live scenario. Side-effect free: the CLI
// recorder is passed in explicitly, so unit tests can drive the exact same
// decision with synthetic results and no network. A bucket is deleted only
// after a successful lookup shows the exact string "true" under
// freeform-tags["boci-parity"] for the same namespace and name; every other
// outcome (missing/unrelated/false/boolean tag, nonzero exit) leaves the
// resource untouched, and lookup errors propagate before any delete.
export const TEST_BUCKET_PREFIX = "boci-parity-";
export const TEST_BUCKET_TAG = { "boci-parity": "true" };

export type CliResult = { stdout: string; stderr: string; exitCode: number };
export type Recorder = (argv: string[], profile: string) => Promise<CliResult>;

export async function isTaggedBucket(
  record: Recorder,
  namespace: string,
  name: string,
  profile: string,
): Promise<boolean> {
  const run = await record(
    [
      "os",
      "bucket",
      "get",
      "--namespace-name",
      namespace,
      "--name",
      name,
      "--no-retry",
    ],
    profile,
  );
  if (run.exitCode !== 0) return false;
  const bucket = JSON.parse(run.stdout) as {
    data?: { "freeform-tags"?: Record<string, unknown> } | null;
  };
  return bucket.data?.["freeform-tags"]?.["boci-parity"] === "true";
}

export async function deleteTaggedBucket(
  record: Recorder,
  namespace: string,
  name: string,
  profile: string,
): Promise<void> {
  if (!(await isTaggedBucket(record, namespace, name, profile))) return;
  const run = await record(
    [
      "os",
      "bucket",
      "delete",
      "--namespace-name",
      namespace,
      "--name",
      name,
      "--force",
      "--no-retry",
    ],
    profile,
  );
  if (run.exitCode !== 0) {
    throw new Error(
      `bucket delete failed for ${namespace}/${name} (exit ${run.exitCode}): ${run.stderr.trim()}`,
    );
  }
}
