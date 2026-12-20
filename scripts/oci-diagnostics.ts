import { readFileSync } from "node:fs";

export function diagnostics(log: string, registry: string) {
  const groups = new Map<string, { ids: Set<string>; diff: Set<string> }>();
  let diff: string[] = [];
  for (const line of log.split("\n")) {
    if (/^[+-]\s/.test(line) && !/^[+-] (Expected|Received)/.test(line))
      diff.push(line.slice(0, 300));
    const match = /^\(fail\) parity > ([\w.-]+) \(([^)]+)\)/.exec(line);
    if (match) {
      const [, id = "", command = ""] = match;
      const group = groups.get(command) ?? {
        ids: new Set<string>(),
        diff: new Set<string>(),
      };
      group.ids.add(id);
      for (const change of diff.slice(0, 10)) group.diff.add(change);
      groups.set(command, group);
    }
    if (line.startsWith("(fail)") || line.startsWith("(pass)")) diff = [];
  }
  const summary = [];
  for (const [command, { ids, diff }] of groups) {
    const entry = registry.split('"' + command + '"')[1]?.slice(0, 250);
    const source = entry?.match(
      /import\("\.\.\/(commands\/[\w/.-]+\.ts)"\)/,
    )?.[1];
    summary.push(
      [
        command +
          " (" +
          ids.size +
          " failures) " +
          (source ? "src/" + source : "src/core/registry.ts"),
        "BOCI_PARITY_ALL=1 bun test test/parity/parity.test.ts -t '" +
          [...ids].slice(0, 4).join("|") +
          "'",
        ...[...diff].slice(0, 10),
      ].join("\n"),
    );
  }
  return (
    summary.join("\n\n").slice(0, 16000) +
    "\n\nVerification tail:\n" +
    log.slice(-8000)
  );
}

if (import.meta.main) {
  console.log(
    diagnostics(
      readFileSync(process.argv[2] ?? "", "utf8"),
      readFileSync("src/core/registry.ts", "utf8"),
    ),
  );
}
