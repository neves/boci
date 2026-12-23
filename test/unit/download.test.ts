import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeDownload } from "../../src/core/download.ts";

test("streams stdout chunks before the response completes and preserves bytes", async () => {
  const first = new Uint8Array([0x00, 0x80, 0xff]);
  const last = new Uint8Array([0x01, 0xfe, 0x00]);
  let releaseLast!: () => void;
  const waitingForLast = new Promise<void>((resolve) => {
    releaseLast = resolve;
  });
  let firstDelivered!: () => void;
  const delivered = new Promise<void>((resolve) => {
    firstDelivered = resolve;
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first);
      void waitingForLast.then(() => {
        controller.enqueue(last);
        controller.close();
      });
    },
  });
  const received: number[] = [];
  const writing = writeDownload(
    {
      argv: [],
      env: {},
      cwd: ".",
      out: () => {},
      outBytes: async (chunk) => {
        received.push(...chunk);
        if (received.length === first.length) firstDelivered();
      },
      err: () => {},
      isTTY: () => false,
      columns: () => undefined,
    },
    new Response(body),
    "-",
  );

  await delivered;
  expect(received).toEqual([...first]);
  releaseLast();
  await writing;
  expect(received).toEqual([...first, ...last]);
});

test("renders throttled TTY progress on stderr and keeps non-TTY / --no-progress-bar unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boci-download-progress-"));
  try {
    const payload = new Uint8Array(2048).fill(0x61);

    let nonTtyOut = "";
    let nonTtyErr = "";
    await writeDownload(
      {
        argv: [],
        env: {},
        cwd: dir,
        out: (t) => {
          nonTtyOut += t;
        },
        err: (t) => {
          nonTtyErr += t;
        },
        isTTY: () => false,
        columns: () => undefined,
      },
      new Response(payload, {
        headers: { "content-length": String(payload.length) },
      }),
      "non-tty.bin",
    );
    expect(nonTtyOut).toBe("Downloading file\n");
    expect(nonTtyErr).toBe("");

    let noBarOut = "";
    let noBarErr = "";
    await writeDownload(
      {
        argv: [],
        env: {},
        cwd: dir,
        out: (t) => {
          noBarOut += t;
        },
        err: (t) => {
          noBarErr += t;
        },
        isTTY: (fd) => fd === 2,
        columns: () => 80,
      },
      new Response(payload, {
        headers: { "content-length": String(payload.length) },
      }),
      "no-bar.bin",
      { noProgressBar: true },
    );
    expect(noBarOut).toBe("Downloading file\n");
    expect(noBarErr).toBe("");

    let ttyOut = "";
    let ttyErr = "";
    await writeDownload(
      {
        argv: [],
        env: {},
        cwd: dir,
        out: (t) => {
          ttyOut += t;
        },
        err: (t) => {
          ttyErr += t;
        },
        isTTY: (fd) => fd === 2,
        columns: () => 100,
      },
      new Response(payload, {
        headers: { "content-length": String(payload.length) },
      }),
      "tty.bin",
    );
    expect(ttyOut).toBe("");
    expect(ttyErr).toContain("\rDownloading file [");
    expect(ttyErr).toContain("100%");
    expect(ttyErr).toContain("2.0 KiB/2.0 KiB");
    expect(ttyErr.endsWith("\n")).toBe(true);

    let unknownErr = "";
    await writeDownload(
      {
        argv: [],
        env: {},
        cwd: dir,
        out: () => {},
        err: (t) => {
          unknownErr += t;
        },
        isTTY: (fd) => fd === 2,
        columns: () => 80,
      },
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(payload);
            controller.close();
          },
        }),
      ),
      "unknown.bin",
    );
    expect(unknownErr).toContain("\rDownloading file 2.0 KiB");
    expect(unknownErr).not.toContain("%");
    expect(unknownErr).not.toContain("ETA");
    expect(unknownErr.endsWith("\n")).toBe(true);

    let errStreamStderr = "";
    let pulled = false;
    const failingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!pulled) {
          pulled = true;
          controller.enqueue(new Uint8Array(512).fill(0x62));
          return;
        }
        controller.error(new Error("boom"));
      },
    });
    await expect(
      writeDownload(
        {
          argv: [],
          env: {},
          cwd: dir,
          out: () => {},
          err: (t) => {
            errStreamStderr += t;
          },
          isTTY: (fd) => fd === 2,
          columns: () => 80,
        },
        new Response(failingStream, {
          headers: { "content-length": "2048" },
        }),
        "error.bin",
      ),
    ).rejects.toThrow("boom");
    expect(errStreamStderr).toContain("\rDownloading file");
    expect(errStreamStderr.endsWith("\n")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
