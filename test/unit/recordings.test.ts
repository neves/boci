import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { startFakeEndpoint } from "../harness/fake-endpoint.ts";
import {
  RECORDINGS_DIR,
  type Recording,
  validateRecording,
} from "../harness/record.ts";

const root = join(import.meta.dir, "..", "..");

// Offline, with no secrets or workstation credentials: every committed
// Recording must already hold only the recognizable fake identity forms.
test("recording sanitization holds for every committed recording", async () => {
  const files = (await readdir(RECORDINGS_DIR))
    .filter((file) => file.endsWith(".json"))
    .sort();
  expect(files).toContain("iam-region-list.json");
  expect(files).toContain("os-ns-get.json");
  for (const file of files) {
    const recording = (await Bun.file(
      join(RECORDINGS_DIR, file),
    ).json()) as Recording;
    expect(recording.id).toBe(file.slice(0, -".json".length));
    expect(() => validateRecording(recording)).not.toThrow();
  }
});

test("curated recordings replay offline", async () => {
  const recordings = ["iam-region-list", "os-ns-get"];
  for (const id of recordings) {
    const recording = (await Bun.file(
      join(root, "test/recordings", `${id}.json`),
    ).json()) as Recording;
    expect(recording.exchanges.length).toBeGreaterThan(0);
    expect(recording.referenceVersion).toBe("3.96.3");
    expect(recording.exchanges[0]?.request.url).not.toContain("boci-parity");

    const exchange = recording.exchanges[0]!;
    const requestUrl = new URL(exchange.request.url);
    const responseBody =
      exchange.response.body.text ??
      (exchange.response.body.base64
        ? Buffer.from(exchange.response.body.base64, "base64").toString("utf8")
        : "");
    const headers = { ...exchange.response.headers };
    delete headers["Content-Encoding"];
    delete headers["content-encoding"];
    delete headers["Content-Length"];
    using fake = startFakeEndpoint({
      status: exchange.response.status,
      headers,
      body: responseBody,
    });
    const response = await fetch(`${fake.url}${requestUrl.pathname}`, {
      method: exchange.request.method,
    });
    expect(response.status).toBe(exchange.response.status);
    expect(await response.text()).toBe(responseBody);
    expect(recording.argv.length).toBeGreaterThan(0);
  }
});
