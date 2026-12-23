import { isAbsolute, relative, resolve } from "node:path";
import { Exit, type Invocation } from "../../lib/io.ts";

export const SESSION_PROFILE_NAME_PATTERN = /^[A-Za-z0-9._\-@]+$/;

/** Port of `cli_session.validate_profile_name` under `@cli_util.wrap_exceptions`. */
export function validateSessionProfileName(
  io: Invocation,
  profileName: string,
): void {
  if (!profileName) {
    io.err("UsageError: Profile name must be a non-empty string.\n");
    throw new Exit(1);
  }
  if (!SESSION_PROFILE_NAME_PATTERN.test(profileName)) {
    io.err(
      `UsageError: Invalid profile name '${profileName}'. Profile names may only contain letters, numbers, '.', '_', '-', or '@'.\n`,
    );
    throw new Exit(1);
  }
  if (profileName === "." || profileName === "..") {
    io.err(
      `UsageError: Invalid profile name '${profileName}': Profile name cannot be '.' or '..'.\n`,
    );
    throw new Exit(1);
  }
}

/**
 * Resolve `profile` under `sessionsRoot` and verify strict containment as a
 * direct child directory inside `sessionsRoot`. Returns `null` if `profile`
 * resolves to `sessionsRoot` itself, escapes it, or contains path separators.
 */
export function resolveContainedSessionDir(
  sessionsRoot: string,
  profile: string,
): string | null {
  if (!profile || profile.includes("/") || profile.includes("\\")) {
    return null;
  }
  const normalizedRoot = resolve(sessionsRoot);
  const candidate = resolve(normalizedRoot, profile);
  const rel = relative(normalizedRoot, candidate);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel) ||
    rel.includes("/") ||
    rel.includes("\\")
  ) {
    return null;
  }
  return candidate;
}
