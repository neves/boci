// bunfig [test] preload: install the offline guard for the whole default
// test process, so unit tests that call boci's run() directly (not through
// the runner) are contained too. The only way out is the explicit live
// opt-in (`bun run parity:live`, exact BOCI_LIVE=1); absent/0/false keeps
// the guard, and both live registrations stay skipped behind the same gate.
import { isLiveOptIn } from "./live-opt-in.ts";
import { installOfflineGuard } from "./offline-guard.ts";

if (!isLiveOptIn(process.env.BOCI_LIVE)) {
  installOfflineGuard();
}
