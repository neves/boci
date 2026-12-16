import { expect, test } from "bun:test";
import { join } from "node:path";
import pkg from "../../package.json";
import { isLiveOptIn, requireLiveProfile } from "../harness/live-opt-in.ts";

const NEGATIVE = [undefined, "", "0", "false", "true", "01", " 1", "1 "];

test("live opt-in: only exact 1 enables the fake callback, with or without a profile", () => {
  for (const profile of [undefined, "fake-profile"]) {
    for (const value of [...NEGATIVE, "1"]) {
      let enabled = 0;
      // The profile is deliberately not an input to the gate: inheriting one
      // must never enable a live scenario on its own.
      void profile;
      if (isLiveOptIn(value)) enabled++;
      expect(enabled, `BOCI_LIVE=${JSON.stringify(value)}`).toBe(
        value === "1" ? 1 : 0,
      );
    }
  }
});

test("live opt-in: both fake registrations are disabled for every non-exact token", () => {
  for (const value of [...NEGATIVE, "1"]) {
    let enabled = 0;
    let disabled = 0;
    // Two inert registrations mirroring the two live scenarios, with a fake
    // profile present so only the opt-in token decides.
    for (const _scenario of ["recordings", "bucket"]) {
      if (isLiveOptIn(value)) enabled++;
      else disabled++;
    }
    expect(disabled, `BOCI_LIVE=${JSON.stringify(value)}`).toBe(
      value === "1" ? 0 : 2,
    );
    expect(enabled, `BOCI_LIVE=${JSON.stringify(value)}`).toBe(
      value === "1" ? 2 : 0,
    );
  }
});

test("live opt-in: missing profile stops before fake I/O after explicit opt-in", () => {
  let io = 0;
  const run = (profile: string | undefined) => {
    if (!isLiveOptIn("1")) return;
    const liveProfile = requireLiveProfile(profile);
    io++;
    return liveProfile;
  };
  expect(() => run(undefined)).toThrow(
    "BOCI_TEST_PROFILE must be set in .env.test",
  );
  expect(() => run("")).toThrow("BOCI_TEST_PROFILE must be set in .env.test");
  expect(io).toBe(0);
  expect(run("fake-profile")).toBe("fake-profile");
  expect(io).toBe(1);
});

test("live opt-in: both live registrations use the same gate and profile guard before I/O", async () => {
  const source = await Bun.file(
    join(import.meta.dir, "..", "live", "recordings.test.ts"),
  ).text();
  const gates = [
    ...source.matchAll(/test\.skipIf\(!isLiveOptIn\(Bun\.env\.BOCI_LIVE\)\)/g),
  ];
  expect(gates).toHaveLength(2);
  expect(source).not.toContain("!Bun.env.BOCI_LIVE");

  const guards = [...source.matchAll(/requireLiveProfile\(profile\)/g)].map(
    (m) => m.index,
  );
  const configReads = [
    ...source.matchAll(/join\(homedir\(\), "\.oci", "config"\)/g),
  ].map((m) => m.index);
  expect(guards).toHaveLength(2);
  expect(configReads).toHaveLength(2);
  expect(guards[0]).toBeLessThan(configReads[0]!);
  expect(guards[1]).toBeLessThan(configReads[1]!);
});

test("live opt-in: predicate module has no registration or I/O side effects", async () => {
  const source = await Bun.file(
    join(import.meta.dir, "..", "harness", "live-opt-in.ts"),
  ).text();
  for (const forbidden of ["bun:test", "Bun.env", "fetch(", ".oci", "spawn"]) {
    expect(source).not.toContain(forbidden);
  }
});

test("live opt-in: parity:live script sets the exact token and targets only the live suite", () => {
  expect(pkg.scripts["parity:live"]).toBe(
    "BOCI_LIVE=1 bun --env-file=.env.test test test/live",
  );
});
