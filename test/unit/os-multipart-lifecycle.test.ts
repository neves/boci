import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/core/cli.ts";
import { createSandbox } from "../harness/sandbox.ts";

const MIB = 1024 * 1024;

type Mode = "put-file" | "put-stdin" | "resume";
type PartRef = { partNum: number; etag: string };
type PriorPart = { partNum: number; size: number; etag: string };
type Event =
  | { kind: "create" }
  | { kind: "resume"; prior: PriorPart[] }
  | { kind: "resume-rejected" }
  | { kind: "part-ok"; partNum: number; etag: string }
  | { kind: "part-fail"; partNum: number }
  | { kind: "commit-attempt-fail" }
  | { kind: "commit"; parts: PartRef[]; exclude: number[] }
  | { kind: "abort" }
  | { kind: "fail-retained" };

type Verdict =
  | {
      ok: true;
      complete: boolean;
      terminal: string | undefined;
      completionOrder: number[];
      commitPayload: PartRef[] | undefined;
    }
  | { ok: false; reason: string; shortest: Event[] };

function validate(
  mode: Mode,
  expectedSizes: number[],
  events: Event[],
): Verdict {
  const acked = new Map<number, string>();
  const failed = new Set<number>();
  const completionOrder: number[] = [];
  let started = false;
  let pendingResumeReject = false;
  let commitAttemptsFailed = 0;
  let commits = 0;
  let terminal: string | undefined;
  let commitPayload: PartRef[] | undefined;

  const reject = (index: number, reason: string): Verdict => ({
    ok: false,
    reason,
    shortest: events.slice(0, index + 1),
  });

  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (terminal !== undefined) {
      return reject(
        i,
        event.kind === "commit" && terminal === "committed"
          ? "second logical completion"
          : `event after terminal state ${terminal}`,
      );
    }
    if (!started) {
      if (mode === "resume" && event.kind === "resume") {
        started = true;
        const seen = new Set<number>();
        pendingResumeReject =
          event.prior.length > expectedSizes.length ||
          event.prior.some((p) => {
            const invalid =
              seen.has(p.partNum) ||
              p.partNum < 1 ||
              p.partNum > expectedSizes.length ||
              p.size !== expectedSizes[p.partNum - 1];
            seen.add(p.partNum);
            return invalid;
          });
        if (!pendingResumeReject) {
          for (const p of event.prior) acked.set(p.partNum, p.etag);
        }
        continue;
      }
      if (mode !== "resume" && event.kind === "create") {
        started = true;
        continue;
      }
      return reject(
        i,
        `trace must start with ${mode === "resume" ? "resume" : "create"}`,
      );
    }
    if (pendingResumeReject && event.kind !== "resume-rejected") {
      return reject(i, "invalid resume was not rejected before further work");
    }
    switch (event.kind) {
      case "create":
      case "resume":
        return reject(i, "upload started twice");
      case "resume-rejected":
        if (!pendingResumeReject) return reject(i, "valid resume was rejected");
        pendingResumeReject = false;
        terminal = "resume-rejected";
        break;
      case "part-ok":
        if (event.partNum < 1 || event.partNum > expectedSizes.length) {
          return reject(i, `acknowledged unexpected part ${event.partNum}`);
        }
        if (acked.has(event.partNum)) {
          return reject(
            i,
            `part ${event.partNum} uploaded again after acknowledgement`,
          );
        }
        if (failed.has(event.partNum)) {
          return reject(
            i,
            `part ${event.partNum} acknowledged after logical failure`,
          );
        }
        acked.set(event.partNum, event.etag);
        completionOrder.push(event.partNum);
        break;
      case "part-fail":
        if (event.partNum < 1 || event.partNum > expectedSizes.length) {
          return reject(i, `unexpected part ${event.partNum} failed`);
        }
        if (acked.has(event.partNum) || failed.has(event.partNum)) {
          return reject(
            i,
            `duplicate logical outcome for part ${event.partNum}`,
          );
        }
        failed.add(event.partNum);
        break;
      case "commit-attempt-fail":
        if (acked.size !== expectedSizes.length || failed.size > 0) {
          return reject(
            i,
            "commit attempted before every part was acknowledged",
          );
        }
        commitAttemptsFailed += 1;
        break;
      case "commit": {
        if (commits > 0) return reject(i, "second logical completion");
        if (mode === "put-stdin" && commitAttemptsFailed > 0) {
          return reject(i, "stdin commit retried after a failed attempt");
        }
        if (failed.size > 0) return reject(i, "commit after a failed part");
        if (acked.size !== expectedSizes.length) {
          const missing = expectedSizes
            .map((_, idx) => idx + 1)
            .filter((n) => !acked.has(n));
          return reject(
            i,
            `premature commit, missing parts ${missing.join(",")}`,
          );
        }
        const ordered = expectedSizes.map((_, idx) => ({
          partNum: idx + 1,
          etag: acked.get(idx + 1)!,
        }));
        if (
          event.exclude.length > 0 ||
          JSON.stringify(event.parts) !== JSON.stringify(ordered)
        ) {
          return reject(
            i,
            "commit payload is not the ordered acknowledged parts",
          );
        }
        commits += 1;
        commitPayload = event.parts;
        terminal = "committed";
        break;
      }
      case "abort":
        if (mode !== "put-stdin") {
          return reject(i, `${mode} has no abort path`);
        }
        if (failed.size === 0 && acked.size > 0) {
          return reject(i, "abort of a healthy non-empty upload");
        }
        terminal = "aborted";
        break;
      case "fail-retained":
        if (
          mode === "put-stdin" &&
          failed.size > 0 &&
          commitAttemptsFailed === 0
        ) {
          return reject(i, "stdin part failure must abort, not retain");
        }
        if (failed.size === 0 && commitAttemptsFailed === 0) {
          return reject(
            i,
            "retained failure without a failed part or commit attempt",
          );
        }
        terminal = "failed-retained";
        break;
    }
  }
  return {
    ok: true,
    complete: terminal !== undefined,
    terminal,
    completionOrder,
    commitPayload,
  };
}

function expectShortestRejection(
  mode: Mode,
  sizes: number[],
  events: Event[],
  reasonPart: string,
): void {
  const verdict = validate(mode, sizes, events);
  expect(verdict.ok).toBe(false);
  if (verdict.ok) return;
  expect(verdict.reason).toContain(reasonPart);
  expect(verdict.shortest).toEqual(events);
  for (let len = 0; len < events.length; len++) {
    expect(validate(mode, sizes, events.slice(0, len)).ok).toBe(true);
  }
}

const ok = (partNum: number): Event => ({
  kind: "part-ok",
  partNum,
  etag: `e${partNum}`,
});
const commitOf = (count: number): Event => ({
  kind: "commit",
  parts: Array.from({ length: count }, (_, i) => ({
    partNum: i + 1,
    etag: `e${i + 1}`,
  })),
  exclude: [],
});

describe("multipart lifecycle model", () => {
  test("multipart lifecycle rejects premature, repeated and invalid-resume traces at the shortest prefix", () => {
    expectShortestRejection(
      "put-file",
      [MIB, MIB, MIB],
      [{ kind: "create" }, ok(1), ok(3), commitOf(3)],
      "premature commit, missing parts 2",
    );
    expectShortestRejection(
      "put-file",
      [MIB, MIB],
      [{ kind: "create" }, ok(1), ok(2), commitOf(2), commitOf(2)],
      "second logical completion",
    );
    expectShortestRejection(
      "resume",
      [MIB, MIB],
      [
        {
          kind: "resume",
          prior: [{ partNum: 1, size: 2 * MIB, etag: "prior-1" }],
        },
        ok(2),
      ],
      "invalid resume was not rejected",
    );
    expectShortestRejection(
      "resume",
      [MIB, MIB],
      [
        {
          kind: "resume",
          prior: [{ partNum: 1, size: MIB, etag: "prior-1" }],
        },
        { kind: "part-ok", partNum: 1, etag: "again-1" },
      ],
      "uploaded again",
    );
    expectShortestRejection(
      "put-file",
      [MIB, MIB],
      [
        { kind: "create" },
        ok(2),
        ok(1),
        {
          kind: "commit",
          parts: [
            { partNum: 2, etag: "e2" },
            { partNum: 1, etag: "e1" },
          ],
          exclude: [],
        },
      ],
      "not the ordered acknowledged parts",
    );
    expectShortestRejection(
      "resume",
      [MIB, MIB],
      [
        { kind: "resume", prior: [] },
        { kind: "part-fail", partNum: 1 },
        { kind: "abort" },
      ],
      "resume has no abort path",
    );
  });

  test("multipart lifecycle accepts sequential and out-of-order completion with an ordered commit payload", () => {
    const permutations = [
      [1, 2, 3],
      [1, 3, 2],
      [2, 1, 3],
      [2, 3, 1],
      [3, 1, 2],
      [3, 2, 1],
    ];
    for (const order of permutations) {
      const verdict = validate(
        "put-file",
        [MIB, MIB, MIB],
        [{ kind: "create" }, ...order.map(ok), commitOf(3)],
      );
      expect(verdict).toEqual({
        ok: true,
        complete: true,
        terminal: "committed",
        completionOrder: order,
        commitPayload: [
          { partNum: 1, etag: "e1" },
          { partNum: 2, etag: "e2" },
          { partNum: 3, etag: "e3" },
        ],
      });
    }
    const retried = validate(
      "put-file",
      [MIB, MIB],
      [
        { kind: "create" },
        ok(1),
        ok(2),
        { kind: "commit-attempt-fail" },
        commitOf(2),
      ],
    );
    expect(retried.ok && retried.terminal).toBe("committed");
  });

  test("multipart lifecycle bounded interleavings are deterministic and preserve terminal invariants", () => {
    const alphabet: Event[] = [
      ok(1),
      ok(2),
      ok(3),
      { kind: "part-fail", partNum: 2 },
      { kind: "commit-attempt-fail" },
      commitOf(3),
      { kind: "abort" },
      { kind: "fail-retained" },
    ];
    const explore = (mode: Mode) => {
      const summary = {
        explored: 0,
        rejected: 0,
        committed: 0,
        aborted: 0,
        retained: 0,
      };
      const walk = (prefix: Event[], depth: number): void => {
        summary.explored += 1;
        const verdict = validate(
          mode,
          [MIB, MIB, MIB],
          [{ kind: "create" }, ...prefix],
        );
        if (!verdict.ok) summary.rejected += 1;
        else if (verdict.terminal === "committed") {
          summary.committed += 1;
          expect(verdict.commitPayload?.map((p) => p.partNum)).toEqual([
            1, 2, 3,
          ]);
        } else if (verdict.terminal === "aborted") summary.aborted += 1;
        else if (verdict.terminal === "failed-retained") summary.retained += 1;
        if (depth === 5) return;
        for (const event of alphabet) walk([...prefix, event], depth + 1);
      };
      walk([], 0);
      return summary;
    };
    for (const mode of ["put-file", "put-stdin"] as const) {
      const first = explore(mode);
      const second = explore(mode);
      expect(second).toEqual(first);
      expect(first.explored).toBe(37449);
      expect(first.rejected).toBeGreaterThan(0);
      expect(first.committed).toBeGreaterThan(0);
      expect(first.retained).toBeGreaterThan(0);
      expect(first.aborted).toBe(mode === "put-stdin" ? first.aborted : 0);
      if (mode === "put-stdin") expect(first.aborted).toBeGreaterThan(0);
    }
  });
});

type Scenario = {
  mode: Mode;
  sizes: number[];
  priorPages?: PriorPart[][];
  failParts?: number[];
  commitFailures?: number;
  delaysMs?: Record<number, number>;
  noRetry?: boolean;
  parallel?: number;
};

function parseCommitBody(raw: unknown): {
  partsToCommit: PartRef[];
  partsToExclude: number[];
} {
  if (typeof raw !== "object" || raw === null) throw new Error("commit body");
  const record: Record<string, unknown> = { ...raw };
  const parts: PartRef[] = [];
  if (!Array.isArray(record.partsToCommit)) throw new Error("partsToCommit");
  for (const entry of record.partsToCommit) {
    if (typeof entry !== "object" || entry === null) throw new Error("part");
    const part: Record<string, unknown> = { ...entry };
    if (typeof part.partNum !== "number" || typeof part.etag !== "string") {
      throw new Error("part fields");
    }
    parts.push({ partNum: part.partNum, etag: part.etag });
  }
  if (
    !Array.isArray(record.partsToExclude) ||
    !record.partsToExclude.every((n) => typeof n === "number")
  ) {
    throw new Error("partsToExclude");
  }
  return { partsToCommit: parts, partsToExclude: record.partsToExclude };
}

async function runScenario(scenario: Scenario) {
  const total = scenario.sizes.reduce((a, b) => a + b, 0);
  const payload = new Uint8Array(total);
  for (let i = 0; i < total; i++) payload[i] = (i * 31 + 7) & 0xff;
  const events: Event[] = [];
  const putParts: number[] = [];
  const listPages: (string | null)[] = [];
  let commitHttpRequests = 0;
  let abortRequests = 0;
  let commitFailuresLeft = scenario.commitFailures ?? 0;
  const priorPages = scenario.priorPages ?? [];

  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname.endsWith("/u")) {
        events.push({ kind: "create" });
        return Response.json({ uploadId: "mp-lifecycle-1" });
      }
      if (req.method === "GET" && url.pathname.includes("/u/")) {
        const page = url.searchParams.get("page");
        listPages.push(page);
        if (page === null) {
          events.push({ kind: "resume", prior: priorPages.flat() });
        }
        const index = page === null ? 0 : Number(page);
        const items = (priorPages[index] ?? []).map((p) => ({
          partNumber: p.partNum,
          etag: p.etag,
          size: p.size,
          md5: `md5-prior-${p.partNum}`,
        }));
        return Response.json(items, {
          headers:
            index + 1 < priorPages.length
              ? { "opc-next-page": String(index + 1) }
              : {},
        });
      }
      if (req.method === "PUT" && url.pathname.includes("/u/")) {
        const partNum = Number(url.searchParams.get("uploadPartNum"));
        putParts.push(partNum);
        await req.arrayBuffer();
        const delay = scenario.delaysMs?.[partNum];
        if (delay) await Bun.sleep(delay);
        if (scenario.failParts?.includes(partNum)) {
          events.push({ kind: "part-fail", partNum });
          return Response.json(
            { code: "InternalError", message: "synthetic part failure" },
            { status: 500 },
          );
        }
        events.push({ kind: "part-ok", partNum, etag: `etag-${partNum}` });
        return new Response(null, {
          status: 200,
          headers: {
            etag: `etag-${partNum}`,
            "opc-content-md5": `md5-${partNum}`,
          },
        });
      }
      if (req.method === "POST" && url.pathname.includes("/u/")) {
        commitHttpRequests += 1;
        const raw: unknown = await req.json();
        const body = parseCommitBody(raw);
        if (commitFailuresLeft > 0) {
          commitFailuresLeft -= 1;
          events.push({ kind: "commit-attempt-fail" });
          return Response.json(
            { code: "InternalError", message: "synthetic commit failure" },
            { status: 500 },
          );
        }
        events.push({
          kind: "commit",
          parts: body.partsToCommit,
          exclude: body.partsToExclude,
        });
        return new Response(null, {
          status: 200,
          headers: { etag: "etag-final" },
        });
      }
      if (req.method === "DELETE" && url.pathname.includes("/u/")) {
        abortRequests += 1;
        events.push({ kind: "abort" });
        return new Response(null, { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    },
  });

  await using sb = await createSandbox();
  const filePath = join(sb.home, "lifecycle.bin");
  writeFileSync(filePath, payload);
  const argv = [
    "--endpoint",
    `http://127.0.0.1:${server.port}`,
    ...(scenario.noRetry === false ? [] : ["--no-retry"]),
    "os",
    "object",
    scenario.mode === "resume" ? "resume-put" : "put",
    "-ns",
    "myns",
    "-bn",
    "mybucket",
    "--file",
    scenario.mode === "put-stdin" ? "-" : filePath,
    ...(scenario.mode === "put-stdin" ? ["--name", "lifecycle.bin"] : []),
    ...(scenario.mode === "resume" ? ["--upload-id", "mp-lifecycle-1"] : []),
    "--part-size",
    "1",
    "--parallel-upload-count",
    String(scenario.parallel ?? 1),
    ...(scenario.mode === "put-stdin" ? ["--force"] : []),
    ...(scenario.mode === "put-file" ? ["--force"] : []),
  ];
  let stdout = "";
  let stderr = "";
  const code = await run({
    argv,
    env: sb.env,
    cwd: sb.home,
    out: (t) => {
      stdout += t;
    },
    err: (t) => {
      stderr += t;
    },
    isTTY: () => false,
    columns: () => undefined,
    stdinBytes: async function* () {
      yield payload;
    },
  });

  const beforeTerminal = validate(scenario.mode, scenario.sizes, events);
  if (code !== 0 && beforeTerminal.ok && !beforeTerminal.complete) {
    events.push(
      stderr.includes("Cannot resume upload") ||
        stderr.includes("more parts on the server")
        ? { kind: "resume-rejected" }
        : { kind: "fail-retained" },
    );
  }
  const verdict = validate(scenario.mode, scenario.sizes, events);
  return {
    code,
    stdout,
    stderr,
    events,
    verdict,
    putParts,
    listPages,
    commitHttpRequests,
    abortRequests,
  };
}

describe("multipart lifecycle real handler traces", () => {
  test("multipart lifecycle file put commits once in order despite out-of-order part completion", async () => {
    const result = await runScenario({
      mode: "put-file",
      sizes: [MIB, MIB, MIB / 2],
      delaysMs: { 1: 30, 2: 10 },
      parallel: 2,
    });
    expect(result.code).toBe(0);
    expect(result.commitHttpRequests).toBe(1);
    expect(result.abortRequests).toBe(0);
    expect(result.verdict.ok && result.verdict.terminal).toBe("committed");
    if (result.verdict.ok) {
      expect(result.verdict.commitPayload).toEqual([
        { partNum: 1, etag: "etag-1" },
        { partNum: 2, etag: "etag-2" },
        { partNum: 3, etag: "etag-3" },
      ]);
      expect([...result.verdict.completionOrder].sort()).toEqual([1, 2, 3]);
    }
  });

  test("multipart lifecycle file put part failure retains the upload without commit or abort", async () => {
    const result = await runScenario({
      mode: "put-file",
      sizes: [MIB, MIB, MIB / 2],
      failParts: [2],
    });
    expect(result.code).toBe(1);
    expect(result.putParts).toEqual([1, 2]);
    expect(result.commitHttpRequests).toBe(0);
    expect(result.abortRequests).toBe(0);
    expect(result.verdict.ok && result.verdict.terminal).toBe(
      "failed-retained",
    );
  });

  test("multipart lifecycle stdin part failure aborts without commit", async () => {
    const result = await runScenario({
      mode: "put-stdin",
      sizes: [MIB, MIB / 2],
      failParts: [2],
    });
    expect(result.code).toBe(1);
    expect(result.commitHttpRequests).toBe(0);
    expect(result.abortRequests).toBe(1);
    expect(result.stderr).toContain("MultipartUploadError");
    expect(result.verdict.ok && result.verdict.terminal).toBe("aborted");
  });

  test("multipart lifecycle resume-put reads paginated prior parts and uploads only the missing part", async () => {
    const result = await runScenario({
      mode: "resume",
      sizes: [MIB, MIB, MIB / 2],
      priorPages: [
        [{ partNum: 1, size: MIB, etag: "prior-1" }],
        [{ partNum: 3, size: MIB / 2, etag: "prior-3" }],
      ],
    });
    expect(result.code).toBe(0);
    expect(result.listPages).toEqual([null, "1"]);
    expect(result.putParts).toEqual([2]);
    expect(result.commitHttpRequests).toBe(1);
    expect(result.abortRequests).toBe(0);
    expect(result.verdict.ok && result.verdict.terminal).toBe("committed");
    if (result.verdict.ok) {
      expect(result.verdict.commitPayload).toEqual([
        { partNum: 1, etag: "prior-1" },
        { partNum: 2, etag: "etag-2" },
        { partNum: 3, etag: "prior-3" },
      ]);
    }
  });

  test("multipart lifecycle resume-put mismatched prior part size is rejected before any upload", async () => {
    const result = await runScenario({
      mode: "resume",
      sizes: [MIB, MIB],
      priorPages: [[{ partNum: 1, size: 2 * MIB, etag: "prior-1" }]],
    });
    expect(result.code).toBe(1);
    expect(result.putParts).toEqual([]);
    expect(result.commitHttpRequests).toBe(0);
    expect(result.abortRequests).toBe(0);
    expect(result.stderr).toContain(
      "Cannot resume upload with different part size",
    );
    expect(result.verdict.ok && result.verdict.terminal).toBe(
      "resume-rejected",
    );
  });

  test("multipart lifecycle resume-put missing-part failure retains the upload without commit or abort", async () => {
    const result = await runScenario({
      mode: "resume",
      sizes: [MIB, MIB, MIB],
      priorPages: [[{ partNum: 1, size: MIB, etag: "prior-1" }]],
      failParts: [2],
    });
    expect(result.code).toBe(1);
    expect(result.putParts).toEqual([2]);
    expect(result.commitHttpRequests).toBe(0);
    expect(result.abortRequests).toBe(0);
    expect(result.verdict.ok && result.verdict.terminal).toBe(
      "failed-retained",
    );
  });

  test("multipart lifecycle commit HTTP retry is one logical completion", async () => {
    const result = await runScenario({
      mode: "put-file",
      sizes: [MIB, MIB / 2],
      commitFailures: 1,
      noRetry: false,
    });
    expect(result.code).toBe(0);
    expect(result.commitHttpRequests).toBe(2);
    expect(result.events.filter((e) => e.kind === "commit")).toHaveLength(1);
    expect(
      result.events.filter((e) => e.kind === "commit-attempt-fail"),
    ).toHaveLength(1);
    expect(result.verdict.ok && result.verdict.terminal).toBe("committed");
  }, 15000);
});
