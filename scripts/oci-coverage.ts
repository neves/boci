import type { Status } from "./status-lib.ts";
import index from "../spec/index.json" with { type: "json" };

const { totals, kinds, referenceVersion }: Status =
  await Bun.$`bun scripts/status.ts --json`.quiet().json();
if (
  !totals.verified ||
  referenceVersion !== process.env.OCI_VERSION ||
  kinds.custom + kinds.generated !== totals.total
)
  throw new Error("Missing or inconsistent upgrade coverage.");

const number = (n: number) => n.toLocaleString("en-US");
const total = number(totals.total);
const coverage =
  number(totals.verified) +
  " of " +
  total +
  (totals.verified === totals.total ? " (100%)" : "");
const services = number(Object.keys(index.services).length);
const generated = number(kinds.generated);
const custom = number(kinds.custom);
console.log(
  "Verified " + coverage + " commands for OCI CLI " + referenceVersion,
);
const readme = await Bun.file("README.md").text();
const rows = new Map([
  ["Commands verified", coverage],
  ["OCI services", services],
  ["Generated commands", generated],
  ["Hand-written commands", custom],
]);
const updated = readme
  .replace(/^\| ([^|]+)\|[^|]+\|$/gm, (line, name: string) => {
    const value = rows.get(name.trim());
    return value ? "| " + name + "| " + value.padStart(25) + " |" : line;
  })
  .replace(
    /That's [\d,]+ commands across [\d,]+ services/,
    "That's " + total + " commands across " + services + " services",
  )
  .replace(
    /That's [\d,]+ generated commands and [\d,]+ hand-written ones/,
    "That's " +
      generated +
      " generated commands and " +
      custom +
      " hand-written ones",
  )
  .replace(
    /data for all [\d,]+ commands/,
    "data for all " + total + " commands",
  );
await Bun.write("README.md", updated);
const agents = await Bun.file("AGENTS.md").text();
await Bun.write(
  "AGENTS.md",
  agents.replace(
    /\((?:all [\d,]+|[\d,]+ of [\d,]+(?: \(100%\))?) leaf commands verified against/,
    "(" + coverage + " leaf commands verified against",
  ),
);
