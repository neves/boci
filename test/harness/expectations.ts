// The CaseExpectations assertion loop, extracted from the Parity runner so
// unit tests can prove each form rejects a mismatched observation. The
// runner executes these checks before its golden === false early return,
// so for a Golden exception they are the only thing deciding the case;
// effectiveExpectationCount in cases.ts mirrors this list to reject
// exceptions where none of them can fail.
import { expect } from "bun:test";
import type { CaseExpectations } from "./cases.ts";

/** The slice of a captured run (runner.ts `Run`) these checks read. */
export type ObservedRun = {
  exitCode: number;
  stdout: string;
  stderr: string;
  requests: { headers: Record<string, string> }[];
  files?: Record<string, string>;
  fileModes?: Record<string, number>;
};

export function assertCaseExpectations(
  want: CaseExpectations,
  run: ObservedRun,
): void {
  if (want.exitCode !== undefined) expect(run.exitCode).toBe(want.exitCode);
  if (want.stdout !== undefined) expect(run.stdout).toBe(want.stdout);
  if (want.stdoutContains !== undefined)
    expect(run.stdout).toContain(want.stdoutContains);
  if (want.stderrContains !== undefined)
    expect(run.stderr).toContain(want.stderrContains);
  for (const re of want.stderrMatches ?? [])
    expect(run.stderr).toMatch(new RegExp(re));
  if (want.requests !== undefined)
    expect(run.requests).toHaveLength(want.requests);
  for (const [name, value] of Object.entries(want.requestHeaders ?? {}))
    expect(run.requests[0]?.headers[name]).toBe(value);
  for (const [rel, content] of Object.entries(want.files ?? {}))
    expect(run.files?.[rel] ?? null).toBe(content);
  for (const [rel, mode] of Object.entries(want.fileModes ?? {}))
    expect(run.fileModes?.[rel]).toBe(mode);
}
