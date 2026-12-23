// A generated download command (an operation returning a stream): the body goes to the
// `--file` option, a lazy `click.File('wb')`, as the generated callback writes it.
import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import type { Invocation } from "../lib/io.ts";
import { Exit } from "../lib/io.ts";
import { writeAllBytes } from "../utils/byte-writer.ts";
import { createTransferProgressTracker } from "./progress.ts";

function openOutput(io: Invocation, path: string): number {
  try {
    return openSync(resolve(io.cwd, path), "w");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      io.err("FileError: No such file or directory\n");
      throw new Exit(1);
    }
    throw error;
  }
}

/**
 * Write a successful response's body to `path` (`-` is stdout). Like the generated code,
 * print click's hidden progress bar label when the file isn't stdout and the response
 * has a non-zero Content-Length; on a TTY stderr (unless `--no-progress-bar` is active),
 * render a throttled live progress bar on stderr. The lazy file is created only by the
 * first chunk, so an empty body leaves no file unless the caller requests one.
 */
export async function writeDownload(
  io: Invocation,
  response: Response,
  path: string,
  { createEmpty = false, showProgress = true, noProgressBar = false } = {},
): Promise<void> {
  const toStdout = path === "-";
  const length = response.headers.get("content-length");
  const parsedLength = length !== null ? Number(length) : Number.NaN;
  const totalBytes =
    Number.isFinite(parsedLength) && parsedLength > 0
      ? parsedLength
      : undefined;
  const progress =
    showProgress && !toStdout
      ? createTransferProgressTracker({
          io,
          label: "Downloading file",
          totalBytes,
          enabled: true,
          noProgressBar,
          nonTtyStream: "none",
        })
      : undefined;
  if (
    showProgress &&
    !toStdout &&
    !progress?.isLive &&
    totalBytes !== undefined
  )
    io.out("Downloading file\n");
  const decoder = new TextDecoder();
  let fd: number | undefined;
  try {
    for await (const chunk of response.body ?? []) {
      if (chunk.length === 0) continue;
      if (toStdout) {
        if (io.outBytes) await io.outBytes(chunk);
        else io.out(decoder.decode(chunk, { stream: true }));
        continue;
      }
      fd ??= openOutput(io, path);
      writeAllBytes(fd, chunk);
      progress?.update(chunk.length);
    }
    if (!toStdout && createEmpty) fd ??= openOutput(io, path);
    if (toStdout && !io.outBytes) {
      const tail = decoder.decode();
      if (tail) io.out(tail);
    }
  } finally {
    progress?.finish();
    if (fd !== undefined) closeSync(fd);
  }
}
