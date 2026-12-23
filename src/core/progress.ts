import type { Invocation } from "../lib/io.ts";

export type TransferProgressOptions = {
  io: Invocation;
  label: string;
  totalBytes?: number;
  enabled?: boolean;
  noProgressBar?: boolean;
  nonTtyStream?: "err" | "out" | "none";
  nonTtyLabelThreshold?: number;
  now?: () => number;
  throttleMs?: number;
};

export type TransferProgressTracker = {
  readonly isLive: boolean;
  seed(bytes: number): void;
  update(bytes: number): void;
  finish(): void;
};

const DEFAULT_THROTTLE_MS = 100;
const DEFAULT_COLUMNS = 80;
const MAX_BAR_WIDTH = 30;
const MIN_BAR_WIDTH = 4;

/** Formats a byte count using binary IEC units (B, KiB, MiB, GiB, TiB). */
export function formatBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"] as const;
  let value = safe / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(1)} ${units[idx]}`;
}

/** Formats a transfer rate in bytes per second. */
export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

/** Formats an estimated remaining duration in seconds as MM:SS or H:MM:SS. */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.ceil(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Resolves terminal column width from io.columns(), env.COLUMNS, or default 80. */
export function resolveTerminalColumns(io: Invocation): number {
  const direct = io.columns();
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) {
    return Math.floor(direct);
  }
  const envCols = io.env.COLUMNS;
  if (typeof envCols === "string" && envCols.length > 0) {
    const parsed = Number.parseInt(envCols, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_COLUMNS;
}

function clampWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (text.length <= maxWidth) return text;
  return text.slice(0, maxWidth);
}

/** Formats a single progress line clamped to `maxWidth` columns. */
export function formatProgressLine(params: {
  label: string;
  transferredBytes: number;
  sessionBytes: number;
  totalBytes?: number;
  elapsedMs: number;
  maxWidth: number;
}): string {
  const {
    label,
    transferredBytes,
    sessionBytes,
    totalBytes,
    elapsedMs,
    maxWidth,
  } = params;
  const elapsedSec = elapsedMs > 0 ? elapsedMs / 1000 : 0;
  const bytesPerSec = elapsedSec > 0 ? sessionBytes / elapsedSec : 0;
  const rateStr = formatRate(bytesPerSec);

  if (
    totalBytes !== undefined &&
    Number.isFinite(totalBytes) &&
    totalBytes > 0
  ) {
    const clamped = Math.min(Math.max(0, transferredBytes), totalBytes);
    const ratio = Math.min(1, Math.max(0, clamped / totalBytes));
    const pct = clamped >= totalBytes ? 100 : Math.floor(ratio * 100);
    const remaining = Math.max(0, totalBytes - clamped);
    const etaStr =
      remaining === 0
        ? "00:00"
        : bytesPerSec > 0
          ? formatEta(remaining / bytesPerSec)
          : "--:--";
    const stats = `${pct}% | ${formatBytes(clamped)}/${formatBytes(totalBytes)} | ${rateStr} | ETA ${etaStr}`;
    const prefix = `${label} [`;
    const suffix = `] ${stats}`;
    const availableForBar = maxWidth - prefix.length - suffix.length;
    if (availableForBar >= MIN_BAR_WIDTH) {
      const barWidth = Math.min(MAX_BAR_WIDTH, availableForBar);
      const filled = Math.round(ratio * barWidth);
      const bar = "#".repeat(filled) + "-".repeat(barWidth - filled);
      return `${prefix}${bar}${suffix}`;
    }
    return clampWidth(`${label} ${stats}`, maxWidth);
  }

  const line = `${label} ${formatBytes(transferredBytes)} | ${rateStr}`;
  return clampWidth(line, maxWidth);
}

/**
 * Creates a transfer progress tracker that renders a throttled single-line TTY
 * progress bar to stderr when stderr is a TTY and `--no-progress-bar` is not set.
 * Falls back to static non-TTY label emission otherwise.
 */
export function createTransferProgressTracker(
  options: TransferProgressOptions,
): TransferProgressTracker {
  const {
    io,
    label,
    totalBytes,
    enabled = true,
    noProgressBar = false,
    nonTtyStream = "err",
    nonTtyLabelThreshold,
    now = Date.now,
    throttleMs = DEFAULT_THROTTLE_MS,
  } = options;

  const isLive = enabled && io.isTTY(2) && noProgressBar !== true;
  const hasKnownTotal =
    totalBytes !== undefined && Number.isFinite(totalBytes) && totalBytes > 0;
  const denom = hasKnownTotal ? totalBytes : 1;

  let transferredBytes = 0;
  let sessionBytes = 0;
  const startedAt = now();
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  let lastLineLength = 0;
  let renderedAny = false;
  let printedNonTty = false;
  let finished = false;

  const renderLive = (currentTime: number): void => {
    const maxWidth = resolveTerminalColumns(io);
    const line = formatProgressLine({
      label,
      transferredBytes,
      sessionBytes,
      totalBytes: hasKnownTotal ? totalBytes : undefined,
      elapsedMs: Math.max(0, currentTime - startedAt),
      maxWidth,
    });
    const prevWidth = Math.min(lastLineLength, maxWidth);
    const padded =
      line.length < prevWidth
        ? `${line}${" ".repeat(prevWidth - line.length)}`
        : line;
    io.err(`\r${padded}`);
    void io.flushErr?.();
    lastLineLength = line.length;
    lastRenderAt = currentTime;
    renderedAny = true;
  };

  const maybeEmitNonTty = (): void => {
    if (printedNonTty || nonTtyStream === "none") return;
    if (
      nonTtyLabelThreshold !== undefined &&
      nonTtyLabelThreshold * (transferredBytes / denom) < 1
    ) {
      return;
    }
    if (nonTtyStream === "out") io.out(`${label}\n`);
    else io.err(`${label}\n`);
    printedNonTty = true;
  };

  return {
    isLive,
    seed(bytes: number): void {
      if (!enabled || finished || bytes <= 0) return;
      transferredBytes += bytes;
      if (!isLive) {
        maybeEmitNonTty();
        return;
      }
      renderLive(now());
    },
    update(bytes: number): void {
      if (!enabled || finished || bytes <= 0) return;
      transferredBytes += bytes;
      sessionBytes += bytes;
      if (!isLive) {
        maybeEmitNonTty();
        return;
      }
      const currentTime = now();
      if (!renderedAny || currentTime - lastRenderAt >= throttleMs) {
        renderLive(currentTime);
      }
    },
    finish(): void {
      if (!enabled || finished) return;
      finished = true;
      if (!isLive) return;
      if (renderedAny || transferredBytes > 0) {
        renderLive(now());
        io.err("\n");
        void io.flushErr?.();
      }
    },
  };
}
