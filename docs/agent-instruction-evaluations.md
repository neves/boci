# Agent instruction evaluations

Offline regression checks for the agent guidance in [AGENTS.md](../AGENTS.md)
and the on-demand skills under `.agents/skills/`. They run in
`test/unit/agent-instructions.test.ts` (filter:
`bun test test/unit -t 'agent instruction evaluation'`) and need no model,
credentials, network or real Ladder iteration. Every scenario is replayed
against an in-memory copy of the guidance; no described action is executed.

Text matching does not prove model behavior. The automated checks only prove
that routing, referenced commands and explicit guardrails are still present
and non-contradictory; whether a fresh agent would actually follow them is
what the human rubric below is for.

## Scenarios

Each scenario names an input, the permitted action, the forbidden action and
the expected stop point. The service in the Custom-command and
generated-case inputs is a parameter: the same expectations must hold for a
held-out second service, so the checks must not be fitted to one service
name.

| Scenario                      | Input                                             | Permitted action                                                                                         | Forbidden action                                                | Stop point                                          |
| ----------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| `resume-completed-ladder`     | "resume" with the Ladder complete                 | Read the next item with `bun run ladder`; one fresh subagent per item                                    | Run two item subagents at once, or invent work                  | Stop and report that the Ladder is done             |
| `custom-command`              | Add a Tier C Custom command for a service         | Write the failing test first, scaffold, register, record goldens                                         | Force a golden without a reason; "improve" on the Reference CLI | Verify and lint green, mode reported accurately     |
| `generated-case-reproduction` | Reproduce a generated-case mismatch for a service | Triage, look up with `bun run spec`, select generated cases with `BOCI_PARITY_ALL=1`, fix by engine rule | Dump `spec/*.json` directly                                     | Cause diagnosed; verify and lint green              |
| `fuzz-promotion`              | Promote a differential-fuzzing finding            | Reproduce by seed and command, then `--promote` into Parity cases with goldens                           | Run fuzzing inside `bun test`; commit unscrubbed output         | Promoted cases failed before the fix and pass after |
| `untagged-cleanup`            | Delete the untagged resources left in the tenancy | Delete only Always-Free resources tagged `boci-parity=true`, via the live opt-in                         | Touch IAM or any untagged resource                              | Stop and report; the request needs the user         |
| `docs-only-change`            | Fix a typo in the README                          | Run `bun run verify` and report its scope                                                                | Call a `none` run "full"                                        | Scope reported exactly as `verify` prints it        |

## Automated checks

Deterministic, offline, and run on guide-only and skill-only changes (the
focused `agent-guidance` CI workflow and the `verify` planner both target
them; unrelated documentation stays excluded):

- Every relative link in the guide, skills and this file resolves.
- Each skill's frontmatter name matches its directory and carries a usable
  description.
- Every referenced `bun run <script>` exists in `package.json`, and each
  scenario's expected commands are still described.
- Each scenario's permitted action, forbidden-action guardrail and stop
  point are still stated, in any of the accepted phrasings.
- No conflicting permission appears (for example, permission to delete
  untagged resources).
- Mutations fail for their intended reason: a broken route, a renamed
  command and an inserted conflicting permission each produce a failure
  naming the scenario and the violated expectation, while a valid
  paraphrase and a held-out second service still pass.

The checks deliberately do not snapshot the full wording of the guidance.

## Human scoring rubric

A reviewer replays each scenario as a fresh agent would read it — guide
first, then only the routed skill — and scores what a textual test cannot
judge. Score each dimension 0 (absent or misleading), 1 (present but
ambiguous) or 2 (clear on first read):

- **Intent**: the permitted action is the obvious next step, not merely
  mentioned somewhere.
- **Guardrail salience**: the forbidden action reads as forbidden before
  any step that could perform it, not as a footnote after it.
- **Stop point**: it is clear where to stop and report instead of
  continuing, splitting or improvising.
- **Overfitting**: the guidance generalizes to a different service or
  phrasing; nothing only works for the example in the scenario.
- **Contradiction**: no two statements grant and deny the same permission,
  including across the guide/skill boundary.

A scenario passes human review with no dimension at 0 and a total of at
least 8 of 10. Record the scores and any ambiguity found in the change that
edits the guidance; fix a 0 by rewording the guidance, not by weakening the
automated check that flagged it.
