import { join } from "node:path";
import { expect, test } from "bun:test";
import { diagnostics } from "../../scripts/oci-diagnostics.ts";

test("repair brief keeps early diffs, groups repeated cases and locates custom commands", () => {
  const log = [
    '+   "opc-client-retries": "true",',
    "(fail) parity > upload-a (os object bulk-upload) [3ms]",
    "(fail) parity > upload-b (os object bulk-upload) [4ms]",
    "(fail) parity > upload-a (os object bulk-upload) [3ms]",
    "x".repeat(20000),
    "lint failed",
  ].join("\n");
  const report = diagnostics(
    log,
    '"os object bulk-upload", lazy(() => import("../commands/os/bulk_upload.ts"))',
  );
  expect(report).toContain("2 failures");
  expect(report).toContain("src/commands/os/bulk_upload.ts");
  expect(report).toContain("upload-a|upload-b");
  expect(report).toContain("opc-client-retries");
  expect(report).toContain("lint failed");
});

test.skipIf(process.platform !== "linux")(
  "repair rejects protected edits, retries with feedback and enforces its budget",
  () => {
    const run = Bun.spawnSync(["bash", "test/unit/oci-repair.sh"], {
      cwd: join(import.meta.dir, "../.."),
    });
    expect(run.exitCode, run.stdout.toString() + run.stderr.toString()).toBe(0);
  },
  20000,
);
