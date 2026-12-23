import { describe, expect, test } from "bun:test";
import type { Invocation } from "../../src/lib/io.ts";
import {
  createTransferProgressTracker,
  formatBytes,
  formatEta,
  resolveTerminalColumns,
} from "../../src/core/progress.ts";

function makeIo(
  opts: {
    ttyErr?: boolean;
    columns?: number;
    env?: Record<string, string | undefined>;
  } = {},
) {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  let flushCount = 0;
  const io: Invocation = {
    argv: [],
    env: opts.env ?? {},
    cwd: ".",
    out: (t) => outChunks.push(t),
    err: (t) => errChunks.push(t),
    flushErr: () => {
      flushCount += 1;
    },
    isTTY: (fd) => (fd === 2 ? (opts.ttyErr ?? false) : false),
    columns: () => opts.columns,
  };
  return {
    io,
    outChunks,
    errChunks,
    get flushCount() {
      return flushCount;
    },
  };
}

describe("transfer progress tracker", () => {
  test("throttles TTY redraws to 100ms, flushes stderr, and prints final newline", () => {
    let nowMs = 1000;
    const harness = makeIo({ ttyErr: true, columns: 100 });
    const tracker = createTransferProgressTracker({
      io: harness.io,
      label: "Downloading object",
      totalBytes: 1024 * 1024,
      now: () => nowMs,
      throttleMs: 100,
    });

    expect(tracker.isLive).toBe(true);

    tracker.update(256 * 1024);
    expect(harness.errChunks).toHaveLength(1);
    expect(harness.errChunks[0] ?? "").toStartWith("\rDownloading object [");
    expect(harness.errChunks[0]).toContain("25%");
    expect(harness.errChunks[0]).toContain("256.0 KiB/1.0 MiB");
    expect(harness.errChunks[0]).toContain("ETA");

    nowMs = 1050;
    tracker.update(256 * 1024);
    expect(harness.errChunks).toHaveLength(1);

    nowMs = 1100;
    tracker.update(256 * 1024);
    expect(harness.errChunks).toHaveLength(2);
    expect(harness.errChunks[1]).toContain("75%");
    expect(harness.errChunks[1]).toContain("768.0 KiB/1.0 MiB");
    expect(harness.errChunks[1]).toContain("/s");
    expect(harness.errChunks[1]).toContain("ETA 00:01");

    nowMs = 1120;
    tracker.update(256 * 1024);
    expect(harness.errChunks).toHaveLength(2);

    tracker.finish();
    expect(harness.errChunks).toHaveLength(4);
    expect(harness.errChunks[2]).toContain("100%");
    expect(harness.errChunks[2]).toContain("1.0 MiB/1.0 MiB");
    expect(harness.errChunks[2]).toContain("ETA 00:00");
    expect(harness.errChunks[3]).toBe("\n");
    expect(harness.flushCount).toBe(4);
  });

  test("omits percentage and ETA when total size is unknown", () => {
    let nowMs = 0;
    const harness = makeIo({ ttyErr: true, columns: 80 });
    const tracker = createTransferProgressTracker({
      io: harness.io,
      label: "Uploading object part",
      now: () => nowMs,
    });

    nowMs = 1000;
    tracker.update(512 * 1024);
    tracker.finish();

    const frame = harness.errChunks[0] as string;
    expect(frame).toStartWith("\rUploading object part ");
    expect(frame).toContain("512.0 KiB");
    expect(frame).toContain("512.0 KiB/s");
    expect(frame).not.toContain("%");
    expect(frame).not.toContain("ETA");
    expect(harness.errChunks.at(-1)).toBe("\n");
  });

  test("disables live rendering when non-TTY or --no-progress-bar is set", () => {
    const nonTty = makeIo({ ttyErr: false });
    const nonTtyTracker = createTransferProgressTracker({
      io: nonTty.io,
      label: "Downloading object",
      totalBytes: 1000,
    });
    expect(nonTtyTracker.isLive).toBe(false);
    nonTtyTracker.update(500);
    nonTtyTracker.update(500);
    nonTtyTracker.finish();
    expect(nonTty.errChunks.join("")).toBe("Downloading object\n");

    const suppressed = makeIo({ ttyErr: true, columns: 100 });
    const suppressedTracker = createTransferProgressTracker({
      io: suppressed.io,
      label: "Downloading object",
      totalBytes: 1000,
      noProgressBar: true,
    });
    expect(suppressedTracker.isLive).toBe(false);
    suppressedTracker.update(500);
    suppressedTracker.finish();
    expect(suppressed.errChunks.join("")).toBe("Downloading object\n");
    expect(suppressed.errChunks.join("")).not.toContain("\r");
  });

  test("clamps line width to io.columns(), env.COLUMNS, or default 80", () => {
    expect(
      resolveTerminalColumns(makeIo({ ttyErr: true, columns: 60 }).io),
    ).toBe(60);
    expect(
      resolveTerminalColumns(
        makeIo({ ttyErr: true, env: { COLUMNS: "45" } }).io,
      ),
    ).toBe(45);
    expect(resolveTerminalColumns(makeIo({ ttyErr: true }).io)).toBe(80);

    const narrow = makeIo({ ttyErr: true, columns: 40 });
    const tracker = createTransferProgressTracker({
      io: narrow.io,
      label: "Downloading object",
      totalBytes: 10 * 1024 * 1024,
    });
    tracker.update(5 * 1024 * 1024);
    tracker.finish();

    for (const chunk of narrow.errChunks) {
      if (chunk === "\n") continue;
      expect(chunk.startsWith("\r")).toBe(true);
      expect(chunk.slice(1).length).toBeLessThanOrEqual(40);
    }
  });

  test("error cleanup writes trailing newline only when progress was rendered", () => {
    const empty = makeIo({ ttyErr: true });
    const emptyTracker = createTransferProgressTracker({
      io: empty.io,
      label: "Downloading object",
      totalBytes: 100,
    });
    emptyTracker.finish();
    expect(empty.errChunks).toEqual([]);

    const partial = makeIo({ ttyErr: true });
    const partialTracker = createTransferProgressTracker({
      io: partial.io,
      label: "Downloading object",
      totalBytes: 100,
    });
    partialTracker.update(25);
    partialTracker.finish();
    expect(partial.errChunks.at(-1)).toBe("\n");
  });

  test("seed() initializes transferred bytes without distorting session rate", () => {
    let nowMs = 0;
    const harness = makeIo({ ttyErr: true, columns: 100 });
    const tracker = createTransferProgressTracker({
      io: harness.io,
      label: "Uploading object",
      totalBytes: 4 * 1024 * 1024,
      now: () => nowMs,
    });

    tracker.seed(2 * 1024 * 1024);
    expect(harness.errChunks[0]).toContain("50%");
    expect(harness.errChunks[0]).toContain("2.0 MiB/4.0 MiB");
    expect(harness.errChunks[0]).toContain("0 B/s");
    expect(harness.errChunks[0]).toContain("ETA --:--");

    nowMs = 1000;
    tracker.update(1024 * 1024);
    expect(harness.errChunks[1]).toContain("75%");
    expect(harness.errChunks[1]).toContain("3.0 MiB/4.0 MiB");
    expect(harness.errChunks[1]).toContain("1.0 MiB/s");
    expect(harness.errChunks[1]).toContain("ETA 00:01");
  });

  test("formats bytes and ETA edge cases cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KiB");
    expect(formatEta(0)).toBe("00:00");
    expect(formatEta(65)).toBe("01:05");
    expect(formatEta(3661)).toBe("1:01:01");
    expect(formatEta(Number.POSITIVE_INFINITY)).toBe("--:--");
  });
});
