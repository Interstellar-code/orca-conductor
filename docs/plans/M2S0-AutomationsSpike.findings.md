# M2 S0: Automations spike findings

- Skeleton prepared: 2026-12-10
- Observation date(s) (owner, Mac):
- Orca version/build:
- Loaded Conductor version / commit:
- Repository (`Interstellar-code/orca-conductor`) / checkout:

No live probes have been run for this skeleton. For each verdict, cite dated command or action output. Use `works`, `works with limits`, `does not work`, or `not tested` with a reason. Trim evidence; omit credentials, tokens and webhook URLs, and show only the last six characters of automation IDs. Keep exact fixture names for recovery; do not put automation IDs in `.conductor/factory.json`.

## Decision matrix

| Q / design row | How it is tested | Pass looks like | Decision it drives | Status |
|---|---|---|---|---|
| 1 — Intake sweep | A–D: compare worker, owner CLI and owner UI installation; run recurring read-only stand-ins | Verified installation and listener correlation; F6 separately observes a real eligible-item sweep | Keep or revise installation, runner, cadence and precheck copy | not tested |
| 2 — GitHub label trigger | E–F: command-only bot and `github.labeled label=factory` | Bot command runs and event carries issue number and title | Event-driven intake where verified; otherwise verified agent or scheduled sweep | not tested |
| 4 — Stage hand-off | E, G–H: execution path plus `ci_passed` and `pr_merged` for both PR controls | Verified runner and sufficient payload per event and PR origin | Use verified events; use the liveness pass where events or execution do not qualify | not tested |
| A — Worker `runCli` management / R5 | Capture effective invocation, compare worker-shaped and caller-marked creates, then check owner-default visibility and owner fallback | Independent create, list, update or pause, and delete results with provenance plus recurring listener correlation | F6 chooses only qualified worker management or verified owner installation | not tested |
| B — Automations UI and run placement | Observe separate live fixtures in the UI and in run records | Correct project, repo, worktree, runner and cadence | F6 records reproducible setup | not tested |
| C — Scheduled precheck | Observe exits 4, 1, 2 and 0, one cycle each; compare run records and listener evidence | Run and skip behavior recorded; distinguish error from skip or document that they look the same | F6 selects precheck error handling | not tested |
| D — Scheduled agent reachability | Run read-only pending commands or `sessions --json`; correlate resolved endpoint to intended listener | Response and endpoint correlation; command and transport failures separated | Host reachability only; F6 proves recurring sweep separately | not tested |
| E — Command-only bot | Read create help and attempt a bot command with no agent | Host accepts a command-only bot and runs it | Keep or replace “no agent” in rows 2 and 4 | not tested |
| F — `github.labeled label=factory` | Label an approved scratch issue; inspect the run record | Run within about a minute with issue number and title | F6 label event or scheduled sweep polling | not tested |
| G — `ci_passed` and `pr_merged` | Observe both events separately for agent-authored and manual scratch PRs | Both controls recorded with qualifying CI and sufficient payload per event | F8 event-driven hand-off where evidenced; otherwise liveness pass | not tested |
| H — Orca listener options | Inspect `orca --help`, `orca automations --help` and `orca github --help` if present | Available commands or status surfaces listed | Candidate fallback only if E or G fails | not tested |
| I — Panel `api.state` reachability / F7.5 Q1 | Capture actual panel request and response; try that exact handler through selected outside routes | Positive control succeeds and each tested route is recorded | F7.5 route coverage, not owner identity | not tested |

## A. Worker `runCli` management (R5)

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Immediately before probing, inspect the loaded adapter at its CLI invocation with a debugger or equivalent read-only inspection. Record actual `cliPath`, effective `profilePath` (including an unpinned invocation's effective value), and child environment provenance from `cliCommand`. If either input cannot be verified, leave A `not tested`; do not substitute a shell variable or Conductor's data directory. Record raw exit/output and the `runCli`-compatible outcome, including caller or interactive requirements.

Compare worker-shaped and caller-marked creates using the same verified executable and profile. Record their environments and provenance separately, the evidenced creator of each fixture, and owner-default visibility separately. Visibility does not prove creator identity or deletion. For each fixture, record worker list, update or pause, and deletion attempts independently; record creator cleanup separately if needed.

| Context / setup path | Create | List | Update or pause | Delete | Recurring stand-in correlation / installation |
|---|---|---|---|---|---|
| Worker `runCli` context | not tested | not tested | not tested | not tested | unverified |
| Caller-marked agent shell identity control | not tested | not tested | not tested | not tested | identity control only |
| Owner CLI installation | not tested | not tested | not tested | not tested | unverified |
| Owner UI installation | not tested | not tested | not tested | not tested | unverified |

For each attempted installation, record exact steps, installation profile and owner context selection, absolute executable, project, repository, cadence, runner, and intended worker listener. Record durable, distinct CRUD and live fixture names; keep live fixtures through C–G, then confirm removals and list any unconfirmed deletions. Require all four worker operations plus setup provenance and recurring endpoint correlation to qualify worker management. Otherwise test owner CLI separately and, if needed, exact owner UI setup; do not infer either fallback from worker failure.

## B. Automations UI and run placement

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record the UI row and fired run separately, including the selected and actual project, repository, worktree, runner and cadence. Identify the live fixture by exact name.

## C. Scheduled precheck exits and worker reachability

- Date:
- Command:
- Output:
- Verdict:
- Decision:

| Exit / intended condition | Agent ran, skipped or failed | Run status / log evidence | Resolved endpoint and intended listener |
|---|---|---|---|
| 4 — nothing to do | | | |
| 1 — cannot tell | | | |
| 2 — plugin not running | | | |
| 0 — work available | | | |

For C–E, record working directory, `PATH`, socket environment, executable resolution and socket ownership; separate worker command errors from socket failures. Capture the absolute checkout path to `bin/orca-conductor`. For each recurring precheck and agent response, correlate the resolved endpoint with the intended loaded worker's listener. An uncorrelated success shows transport only; mark installation unverified.

## D. Scheduled agent reachability

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record the exact prompt, runner, response and endpoint evidence for each recurring cycle. Use read-only `factory pending --project <id|path>` and `intake pending --project <id|path>` when available, or `sessions --json` before F6. An empty list is a valid response, not identity proof. Run no `intake sweep` in S0. F6 alone verifies the real precheck and recurring sweep processing an eligible item with matching installation provenance.

## E. Command-only bot

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record create help, the attempt without an agent, and whether a command is accepted and executed. If command-only execution is available, record the absolute `bin/orca-conductor` invocation, `help` and the read-only response. Otherwise record any verified substitute's model, effort and read-only result; do not name a cheapest runner without evidence.

## F. `github.labeled label=factory`

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record owner-approved scratch issue, Orca GitHub app context, label action time, run time or observation window, issue number and title in the payload, and cleanup confirmation.

## G. `ci_passed` and `pr_merged` for agent-authored and manual PRs

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record owner approval for both scratch branches and the disposable non-main base, and evidence the base runs relevant checks. Identify the agent-authored PR (pushed branch and `gh pr create`) separately from the manual PR. Capture event timing, PR number, branch and repository payload for each event. No qualifying CI means `ci_passed` is `not tested`, not unsupported. Record cleanup of both PRs, both branches and the base; nothing merges to `main`.

| PR control | CI completion | `ci_passed` action / result / payload | Merge into disposable base | `pr_merged` action / result / payload |
|---|---|---|---|---|
| Agent-authored | | | | |
| Manual | | | | |

## H. Orca listener options

- Date:
- Command:
- Output:
- Verdict:
- Decision:

List only the observed CLI help and available GitHub or PR status surfaces. Do not build a listener or infer that a listed command provides event delivery.

## I. Panel `api.state` reachability (F7.5 Q1)

- Date:
- Command:
- Output:
- Verdict:
- Decision:

Record the real Conductor panel request and response as the positive control. Attempt the exact existing read-only `api.state` handler through selected outside routes without modifying the worker or panel; a similarly named socket command is not a test. With a failed control, negative outside observations are inconclusive. Record each route independently; do not infer owner identity from any route result.

| Route / observation | Exact action and sanitized response | Status |
|---|---|---|
| Actual Conductor panel (positive control) | | not tested |
| Agent shell | | not tested |
| `orca` CLI | | not tested |
| Host route | | not tested |
| Automation | | not tested |
| Actual F7.5 mutation and code-display routes | Reserved for F7.5 | not built / not tested in S0 |

Record any read-only observed host-authenticated owner principal or presence signal separately, with provenance. Mark `unsupported` only with evidence specific to the signal; otherwise use `not tested`. Route absence, JSON fields, shell identity and route names are not owner proof. F7.5 Decision 3 uses the panel channel checked by `caller.contributionId`; its pilot verifies the actual panel action succeeds and refuses the same action from each outside route recorded here. Those checks do not gate S0.

## Copy for F6 and F8

| Design row | Copy under test | Conditional replacement |
|---|---|---|
| 1 — Intake sweep | Every 5 min · Claude · Sonnet 5.5 · low · precheck `orca-conductor factory pending` | Name the verified setup path (worker, owner CLI or owner UI), runner, cadence and precheck. If precheck errors and skips are indistinguishable, print the failure and exit 0 so the sweep reports it; record a `sweep-ran` error event. Otherwise retain exit 1 and the event. |
| 2 — GitHub label trigger | `github.labeled label=factory` · Orca bot · no agent | If command-only execution fails, replace “no agent” with the verified agent and effort. If the event or execution path does not qualify, describe scheduled sweep polling instead. |
| 4 — Stage hand-off | `ci_passed`, `pr_merged` · Conductor · no agent | Retain only verified event-driven paths. Replace unverified event paths with the liveness pass and “no agent” with the verified runner where needed. |

## Open after the spike

- F6: choose a qualified installation path or record it as unverified. In a separate owner observation, reuse its profile, owner context, absolute executable, project, repository, cadence, runner and listener; verify the real precheck and recurring sweep processing an eligible item. S0 stand-ins do not prove this.
- F7.5: carry over bounded `api.state` route results and the owner-signal handoff; test the implemented owner actions through the panel and against each recorded outside route.
- F8: select the verified event-driven paths or liveness pass per event and PR origin; update the stage hand-off copy accordingly.
