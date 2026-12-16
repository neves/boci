// Gate for live tests. Pure predicates only: importing this module must not
// register tests, read config, or touch the network. Only the exact string
// "1" opts in, so BOCI_LIVE=0/false (or a profile alone) stays offline.
export function isLiveOptIn(value: string | undefined): boolean {
  return value === "1";
}

export function requireLiveProfile(profile: string | undefined): string {
  if (!profile) throw new Error("BOCI_TEST_PROFILE must be set in .env.test");
  return profile;
}
