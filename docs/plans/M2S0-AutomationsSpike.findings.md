# M2 S0: Automations spike findings

- Skeleton prepared: 2026-12-10
- Observation date(s) (owner, Mac): 2026-12-10, Rohit's Mac mini (local Orca app pid 76590, runtime ready).
- Orca version/build: 1.4.291-fork.local.1796592461140.12107b192ef3.
- Loaded Conductor version / commit: 0.9.2 (installed folder hash 3ed78ff8…), worker pid 130, socket `~/.orca-conductor/efcafb4cbbb1.sock`.
- Repository (`Interstellar-code/orca-conductor`) / checkout: `/Users/rohits/Development/orca-conductor` on `main`.

For each verdict, cite dated command or action output. Use `works`, `works with limits`, `does not work`, or `not tested` with a reason. Trim evidence; omit credentials, tokens and webhook URLs, and show only the last six characters of automation IDs. Keep exact fixture names for recovery; do not put automation IDs in `.conductor/factory.json`.

Partial live observations were recorded on 2026-12-10 on the local Mac with Conductor 0.9.2; unobserved verdicts below remain `not tested`. The Mac screen was locked for the whole window, so Orca's own UI (automations list, bot settings) could not be read; CLI and plugin-panel surfaces carried the checks.

## Decision matrix

| Q / design row | How it is tested | Pass looks like | Decision it drives | Status |
|---|---|---|---|---|
| 1 — Intake sweep | A–D: compare worker, owner CLI and owner UI installation; run recurring read-only stand-ins | Verified installation and listener correlation; F6 separately observes a real eligible-item sweep | Keep or revise installation, runner, cadence and precheck copy | The adapter's own inputs are verified and the recurring listener match holds, but worker management is not proven (A stays `not tested`). Precheck exits 4, 1 and 2 all skip; only the diagnostic separates them. The real sweep over an eligible item is not tested. |
| 2 — GitHub label trigger | E–F: command-only bot and `github.labeled label=factory` | Bot command runs and event carries issue number and title | Event-driven intake where verified; otherwise verified agent or scheduled sweep | No command-only runner. `github.labeled` cannot even be created: the only bot has no GitHub connector. Not tested. |
| 4 — Stage hand-off | E, G–H: execution path plus `ci_passed` and `pr_merged` for both PR controls | Verified runner and sufficient payload per event and PR origin | Use verified events; use the liveness pass where events or execution do not qualify | `ci_passed` and `pr_merged` need the same missing GitHub connector, and the candidate repository runs no CI. Not tested. |
| A — Worker `runCli` management / R5 | Capture effective invocation, compare worker-shaped and caller-marked creates, then check owner-default visibility and owner fallback | Independent create, list, update or pause, and delete results with provenance plus recurring listener correlation | F6 chooses only qualified worker management or verified owner installation | `not tested`: the worker's `cliPath` and effective profile are verified and a replay of its exact invocation shape succeeded, but the worker never performed the CRUD itself, so management does not qualify. |
| B — Automations UI and run placement | Observe separate live fixtures in the UI and in run records | Correct project, repo, worktree, runner and cadence | F6 records reproducible setup | Run records carry project, repo, worktree, runner and cadence. The Orca automations UI was not observed (screen locked). |
| C — Scheduled precheck | Observe exits 4, 1, 2 and 0, one cycle each; compare run records and listener evidence | Run and skip behavior recorded; distinguish error from skip or document that they look the same | F6 selects precheck error handling | Exits 4, 1 and 2 recorded `skipped_precheck`; diagnostics identify exits 1 and 2. Exit 0 launched an agent and completed. A separate live precheck reached the verified listener and skipped. |
| D — Scheduled agent reachability | Run read-only pending commands or `sessions --json`; correlate resolved endpoint to intended listener | Response and endpoint correlation; command and transport failures separated | Host reachability only; F6 proves recurring sweep separately | Works for one natural Claude run: `sessions --json` response and listener match verified. |
| E — Command-only bot | Read create help and attempt a bot command with no agent | Host accepts a command-only bot and runs it | Keep or replace “no agent” in rows 2 and 4 | No command-only runner: `--command` is rejected and `--precheck` runs only before scheduled runs. Bot automations run the bot's own agent. |
| F — `github.labeled label=factory` | Label an approved scratch issue; inspect the run record | Run within about a minute with issue number and title | F6 label event or scheduled sweep polling | Not tested: the only bot has no GitHub connector, so Orca refuses the `github.labeled` rule. |
| G — `ci_passed` and `pr_merged` | Observe both events separately for agent-authored and manual scratch PRs | Both controls recorded with qualifying CI and sufficient payload per event | F8 event-driven hand-off where evidenced; otherwise liveness pass | Not tested: same missing connector, and the candidate repository runs no CI. |
| H — Orca listener options | Inspect `orca --help`, `orca automations --help` and `orca github --help` if present | Available commands or status surfaces listed | Candidate fallback only if E or G fails | Inventory only: `orca github` does not exist; events come from `automations trigger-options`, `--on`, `watch-pr`, `bot connectors`, `plugin dev emit`. No listener or delivery command. |
| I — Panel `api.state` reachability / F7.5 Q1 | Capture actual panel request and response; try that exact handler through selected outside routes | Positive control succeeds and each tested route is recorded | F7.5 route coverage, not owner identity | The panel control works. `api.state` is reachable from an agent shell and from an automation agent through the client route; the `orca` CLI refuses installed plugins and no host route exists. |

## A. Worker `runCli` management (R5)

- Date: 2026-12-10, local Mac.
- Command: Read the loaded worker's own inputs: its log line, its process environment (`ps -E -p 130`, parsed so a value may contain spaces), and the `cliCommand` shape from `src/worker/adapter.ts` (the adapter pins `ORCA_USER_DATA_PATH` and builds `{HOME, PATH: dirname(cli):/usr/bin:/bin:/usr/sbin:/sbin, TMPDIR, ORCA_USER_DATA_PATH}`). Then replay that exact invocation as a shell: `env -i HOME=/Users/rohits PATH="/Applications/Orca.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin" TMPDIR="$TMPDIR" ORCA_USER_DATA_PATH="/Users/rohits/Library/Application Support/orca" /bin/bash /Applications/Orca.app/Contents/Resources/bin/orca automations <create|list|show|edit|remove> … --json`; an owner-default variant without `ORCA_USER_DATA_PATH`; and the caller-marked shell (`ORCA_TERMINAL_HANDLE` set, `ORCA_AGENT_SESSION_ID` unset).
- Output: The loaded worker logged `ready: socket …/efcafb4cbbb1.sock, data …/c4f1fe1c11b4, cli /Applications/Orca.app/Contents/Resources/bin/orca`, so `cliPath` is the CLI beside Orca. Its process environment carries `ORCA_USER_DATA_PATH=/Users/rohits/Library/Application Support/orca`, `HOME=/Users/rohits` and `TMPDIR=/var/folders/…/T/`; that profile is the adapter's pinned `profilePath` and it equals the macOS default profile. The replayed create, list, show, edit and remove all returned `ok`, the owner list saw the fixture and the edited prompt, and the owner-default invocation did the same. A recurring worker-shaped precheck tick reached the worker socket (fingerprint `87d0b7eac5877037`, the socket named in `~/.orca-conductor/current.json`, owned by pid 130) and skipped with exit 4, and the fingerprint was unchanged after the tick. The worker itself was never seen invoking the CLI: sampling its children during panel activity caught no CLI child, because the loaded 0.9.2 bundle has no worker-side automation-management path (`ensureAutomations` is absent from `dist/worker.mjs`).
- Verdict: not tested.
- Decision: Worker management does not qualify on this host. The adapter's inputs are verified and the replay proves the command works in that environment, but the CRUD was a shell replay, not the worker acting; qualification needs the four operations performed by the loaded worker. Two further limits: the pinned profile equals the macOS default, so worker-shaped and owner-default resolve to the same Orca profile and the owner fallback cannot be separated here; and the owner UI row was not observed (screen locked). F6 must either rebuild the plugin so the worker can manage its own automations, or qualify the owner CLI path explicitly.

Immediately before probing, inspect the loaded adapter at its CLI invocation with a debugger or equivalent read-only inspection. Record actual `cliPath`, effective `profilePath` (including an unpinned invocation's effective value), and child environment provenance from `cliCommand`. If either input cannot be verified, leave A `not tested`; do not substitute a shell variable or Conductor's data directory. Record raw exit/output and the `runCli`-compatible outcome, including caller or interactive requirements.

Compare worker-shaped and caller-marked creates using the same verified executable and profile. Record their environments and provenance separately, the evidenced creator of each fixture, and owner-default visibility separately. Visibility does not prove creator identity or deletion. For each fixture, record worker list, update or pause, and deletion attempts independently; record creator cleanup separately if needed.

| Context / setup path | Create | List | Update or pause | Delete | Recurring stand-in correlation / installation |
|---|---|---|---|---|---|
| Worker `runCli` context | replay only | replay only | replay only | replay only | verified: the precheck tick matched the loaded worker socket `87d0b7eac5877037` |
| Caller-marked agent shell identity control | replay only | replay only | replay only | replay only | identity control only; same profile as the worker |
| Owner CLI installation | ok | ok | ok (edit) | ok | works in the same profile; not a separate installation |
| Owner UI installation | not tested | not tested | not tested | not tested | unverified (Mac screen locked) |

For each attempted installation, record exact steps, installation profile and owner context selection, absolute executable, project, repository, cadence, runner, and intended worker listener. Record durable, distinct CRUD and live fixture names; keep live fixtures through C–G, then confirm removals and list any unconfirmed deletions. Require all four worker operations plus setup provenance and recurring endpoint correlation to qualify worker management. Otherwise test owner CLI separately and, if needed, exact owner UI setup; do not infer either fallback from worker failure.

## B. Automations UI and run placement

- Date: 2026-12-10, local Mac.
- Command: `orca automations list --json`, `orca automations show <id> --json` and `orca automations runs --id <id> --limit 5 --json` for each live fixture; `orca plugin open` and `orca plugin shot` for the Conductor panel only.
- Output: Run records carry the placement fields: `runProjectId: github:interstellar-code/orca-conductor`, `runHostId: local`, `runPath`, `workspaceMode: existing`, `workspaceId`, `provider: claude`, `rrule`, `nextRunAt`, `precheck`. Orca's own automations UI was not read: `orca computer get-app-state` returned `screen_locked`.
- Verdict: works with limits.
- Decision: Placement is verifiable from run records; the UI row stays untested until the screen is unlocked.

Record the UI row and fired run separately, including the selected and actual project, repository, worktree, runner and cadence. Identify the live fixture by exact name.

2026-12-10 owner Terminal: `orca automations create ... --disabled`, `orca automations edit ... --disabled`, and `orca automations remove` passed for `conductor-spike-owner-crud-9dd0242-1` (ID suffix `d0d5d7`). Create and edit both reported the existing local Conductor checkout and `enabled: false`; edit returned the new prompt. A separate caller-marked shell listed the disabled fixture before removal and confirmed its exact name and ID were absent afterward. Owner-Terminal listing, UI visibility, actual run placement and worker-managed CRUD were not tested.

## C. Scheduled precheck exits and worker reachability

- Date:
- Command:
- Output:
- Verdict:
- Decision:

| Exit / intended condition | Agent ran, skipped or failed | Run status / log evidence | Resolved endpoint and intended listener |
|---|---|---|---|
| 4 — nothing to do | Skipped | `skipped_precheck` | Not tested |
| 1 — cannot tell | Skipped | `skipped_precheck`; diagnostic identifies exit 1 | Not tested |
| 2 — plugin not running (simulated exit code) | Skipped | `skipped_precheck`; diagnostic identifies exit 2 | Not tested |
| 0 — work available | Ran and completed | `completed`; precheck exit `0`; agent session linked and `S0_EXIT0_OK` recorded | Not tested |
| 4 — after a live Conductor request | Skipped | `skipped_precheck`; precheck exit `4` after the verified response | Matched direct CLI and `Orca Helper` listener |

For C–E, record working directory, `PATH`, socket environment, executable resolution and socket ownership; separate worker command errors from socket failures. Capture the absolute checkout path to `bin/orca-conductor`. For each recurring precheck and agent response, correlate the resolved endpoint with the intended loaded worker's listener. An uncorrelated success shows transport only; mark installation unverified.

2026-12-10 caller-marked CLI: `conductor-spike-agent-skip-9dd0242-1` (precheck `exit 4`) and `conductor-spike-agent-error-9dd0242-1` (precheck `exit 1`) ran on separate natural ticks of `*/5 * * * *` in the existing local Conductor checkout. `orca automations runs --id … --limit 5 --json` returned `skipped_precheck` for both. The exit-1 record had `error` and `precheckResult` fields and its diagnostic named exit 1; the exit-4 diagnostic detail was not captured. The same creator route removed both fixtures, and exact-name lookups confirmed absence. Do not distinguish a normal skip from exit 1 by status alone. Neither synthetic precheck made a Conductor request.

The same caller-marked CLI test with `conductor-spike-agent-exit-two-9dd0242-1` returned `skipped_precheck` on the next natural tick for `--precheck 'exit 2'`. The run diagnostic identified exit 2. This was an exit-code simulation; Conductor was not stopped. The creator removed the fixture and verified its exact name was absent.

The exit-0 fixture `conductor-spike-agent-exit-zero-9dd0242-1` targeted the existing local `m2-s0` worktree. The natural run recorded precheck exit `0`, status `completed`, a linked agent session and `S0_EXIT0_OK`. Run history did not verify actual workspace placement. No Conductor request was made by the agent, so this is launch evidence, not worker reachability. The creator removed the automation, confirmed absence, and verified the worktree remained clean.

The separate caller-marked `conductor-spike-precheck-reach-9dd0242-1` fixture ran the redacted reach wrapper in its scheduled precheck. It returns exit `4` only after a successful `sessions --json` response and socket observation, and exit `1` on failure. The natural tick recorded exit `4`, `skipped_precheck`, and the dynamically generated fingerprint `87d0b7eac5877037`. The direct CLI produced the same fingerprint, and an independent `lsof` check confirmed the same `Orca Helper` listener. The harness rejected the row because a session-like metadata field was present; that field does not prove a launch, so the recorded conclusion is the scheduler's skip status, not independent proof of session absence. The creator removed the fixture, confirmed absence and left the worktree clean.

## D. Scheduled agent reachability

- Date: 2026-12-10, local Mac.
- Command: Caller-marked fixture `conductor-spike-agent-reach-9dd0242-1`, `*/5 * * * *`, precheck `exit 0`, Claude, existing local `m2-s0` target. Prompt instructed the agent to execute only the redacted Node wrapper around `scripts/spike-automations.mjs --reach --conductor-bin <absolute checkout>/bin/orca-conductor` and return its single result line. The wrapper runs `help` and `sessions --json` and emits a hash of the observed socket path, UID, device and inode instead of the session list or endpoint.
- Output: Natural run `completed`, linked an agent session and returned `S0_REACH_SESSION_OK:87d0b7eac5877037`. Direct CLI observations before and after the run returned the same fingerprint, and `lsof` matched it to the same `Orca Helper` listener. Creator removed the fixture, verified absence and left the worktree clean.
- Verdict: Works for the scheduled agent's read-only Conductor request on this host. Section C separately verifies scheduled precheck reachability. Owner/worker installation is still not tested.
- Decision: The scheduled Claude agent can reach the same local Conductor listener as the direct CLI. F6 still needs the real pending commands, a recurring sweep and eligible item processing.

Record the exact prompt, runner, response and endpoint evidence for each recurring cycle. Use read-only `factory pending --project <id|path>` and `intake pending --project <id|path>` when available, or `sessions --json` before F6. An empty list is a valid response, not identity proof. Run no `intake sweep` in S0. F6 alone verifies the real precheck and recurring sweep processing an eligible item with matching installation provenance.

## E. Command-only bot
- Date: 2026-12-10, local Mac.
- Command: `orca automations create --name conductor-spike-bot-command-9dd0242-1 --bot 'Daily standup notes' --trigger '*/5 * * * *' --prompt '…' --results-to none --json`, plus one attempt that added `--command 'echo S0_BOT_COMMAND'`.
- Output: The `--command` attempt was rejected with `Unknown flag --command for command: automations create` and a flag list that contains no `command` entry. The bot automation was created with `agentId: omp` (the bot's own agent), `runsIn: new`, `resultsTo: none` and `workspaceMode: existing`. Its natural tick recorded status `completed` with a linked session and the marker `S0_BOT_OK`. The creator removed the automation and an exact-name lookup confirmed absence. The create help also states `--precheck` runs "only before scheduled runs", so an event-driven automation has no command path either.
- Verdict: Does not work for a true command-only bot: this Orca build exposes no command-execution flag for automations, `--precheck` covers scheduled runs only, and every bot automation still runs an agent. A bot-backed automation does work as an agent-backed substitute.
- Decision: Rows 2 and 4 must read "agent-backed", not "no agent": the verified substitute is the bot's own agent (`omp` for `Daily standup notes`), with the same read-only prompt; no cheapest-runner claim is made. Only one bot exists on this host, so no bot-specific model or effort setting was exercised, and the plugin log warns that `omp` has no known full-access flag.

Record create help, the attempt without an agent, and whether a command is accepted and executed. If command-only execution is available, record the absolute `bin/orca-conductor` invocation, `help` and the read-only response. Otherwise record any verified substitute's model, effort and read-only result; do not name a cheapest runner without evidence.

## F. `github.labeled label=factory`

- Date: 2026-12-10, local Mac.
- Command: `orca automations create --bot 'Daily standup notes' --on 'github.labeled in=Interstellar-code/orca-conductor label=factory' --results-to none --prompt … --json`; `orca automations watch-pr 'Interstellar-code/orca-conductor#88' --bot 'Daily standup notes' …`; a non-bot create with `--on`; `orca bot list`, `orca bot connectors --offer github`, `gh label list`, `gh api user/installations`.
- Output: Orca refused the rule: "Daily standup notes has no GitHub connector, so github.labeled would never start it. It has no connectors, so it can start only on a schedule or once at a time (`--once --by`). Its owner can add a connector in the bot's settings." `watch-pr` refused for the same reason. A non-bot automation with `--on` was refused: "--runs-in, --results-to, --on and --once need --bot". `orca bot list` shows one bot with no connectors, and `orca bot connectors` only runs from a bot's chat. The `factory` label exists on the repository. `gh api user/installations` returns 403 for this token, so no Orca GitHub app installation is visible from the CLI. Nothing was labelled and no issue was created.
- Verdict: not tested.
- Decision: F needs an owner step: give a bot a GitHub connector and a `factory`-labelled scratch issue, then read the payload for issue number and title. Until then the label trigger stays unverified.

Record owner-approved scratch issue, Orca GitHub app context, label action time, run time or observation window, issue number and title in the payload, and cleanup confirmation.

## G. `ci_passed` and `pr_merged` for agent-authored and manual PRs

- Date: 2026-12-10, local Mac.
- Command: `orca automations create --bot 'Daily standup notes' --on 'github.ci_passed …'` and `--on 'github.pr_merged …'` (through both `watch-pr` and `create`), `gh api repos/Interstellar-code/orca-conductor/contents/.github/workflows`, `gh pr list --repo Interstellar-code/orca-conductor`.
- Output: Orca refused both events for the same missing GitHub connector, naming `github.ci_passed`, `github.ci_failed`, `github.pr_conflicted`, `github.pr_merged`, `github.pr_closed`, `github.review`, `github.review_comment` and `github.comment` as events the bot could never see. The candidate repository has no `.github/workflows` at all, so no qualifying CI run can exist there; `Interstellar-code/orca` has CI but is not an approved scratch target. No branch was pushed, no PR opened and nothing merged.
- Verdict: not tested.
- Decision: G needs the same connector plus a disposable non-main base whose CI qualifies. `ci_passed` stays `not tested`, not unsupported: the blocker is a missing connector and missing CI, not an absent event.

Record owner approval for both scratch branches and the disposable non-main base, and evidence the base runs relevant checks. Identify the agent-authored PR (pushed branch and `gh pr create`) separately from the manual PR. Capture event timing, PR number, branch and repository payload for each event. No qualifying CI means `ci_passed` is `not tested`, not unsupported. Record cleanup of both PRs, both branches and the base; nothing merges to `main`.

| PR control | CI completion | `ci_passed` action / result / payload | Merge into disposable base | `pr_merged` action / result / payload |
|---|---|---|---|---|
| Agent-authored | not tested (no CI in the candidate repo) | not tested (no GitHub connector) | not tested | not tested |
| Manual | not tested (no CI in the candidate repo) | not tested (no GitHub connector) | not tested | not tested |

## H. Orca listener options

- Date: 2026-12-10, local Mac.
- Command: `orca --help`, `orca automations --help`, `orca github --help`, `orca bot --help`, `orca plugin --help`, `orca automations trigger-options --json`, `orca automations trigger-options --bot 'Daily standup notes' --json`.
- Output: `orca github` does not exist ("Unknown command: github"). Event surfaces: `automations trigger-options --json` lists the sources slack, github, linear, gmail and calendar with their events; `automations create --on "<source>.<event> ..."` consumes them for bots only; `automations watch-pr <owner/repo#n> --bot <name>`; `bot connectors --offer <slack|linear|github|google|webhook>`; `plugin dev emit <dir|key> <event>`; `reference list|add` for linked issues and pull requests; `search` for agent sessions. The bot's own trigger list is shorter than the global one. There is no CLI listener, webhook or event-delivery command.
- Verdict: works with limits (inventory only).
- Decision: `github.*` delivery needs a bot with a GitHub connector; no CLI surface listens to GitHub events. A listed command is not delivery proof.

List only the observed CLI help and available GitHub or PR status surfaces. Do not build a listener or infer that a listed command provides event delivery.

## I. Panel `api.state` reachability (F7.5 Q1)

- Date: 2026-12-10, local Mac.
- Command: Positive control: `orca plugin open interstellar-code.conductor --panel dashboard`, then `orca plugin shot interstellar-code.conductor --panel dashboard --out /tmp/s0-panel2.png --json`. Agent shell: `bin/orca-conductor projects --json` from a marked and an unmarked shell. `orca` CLI: `orca plugin dev request interstellar-code.conductor api.state --json`. Automation: a bot automation with `--agent claude` whose prompt ran `bin/orca-conductor projects --json > /tmp/s0-route-agent.txt`.
- Output: The positive control rendered live session data (project orca-conductor, team "Plan build team", three members, task-board counts), which the panel draws from `api.state`. `orca plugin dev request` refused: "interstellar-code.conductor is an installed plugin; dev request only reaches development plugins." The client route returned the worker's state payload (`ok: true`, projects, presets), which the worker builds from the same `api.state` handler (`src/worker/client.ts:313` and `:325`). The automation agent wrote the same payload to `/tmp/s0-route-agent.txt`, so an automation-launched agent reaches the worker socket. The `agent-team` shim was absent outside Orca terminals ("agent-team: command not found"). No owner principal or presence signal was observed in any route.
- Verdict: works with limits.
- Decision: The panel channel is the only route that carries the panel's own request identity. The client route and the automation route both reach the same `api.state` handler, so they prove reachability, not owner identity; F7.5 must still test the owner actions through the panel against each route listed below.

Record the real Conductor panel request and response as the positive control. Attempt the exact existing read-only `api.state` handler through selected outside routes without modifying the worker or panel; a similarly named socket command is not a test. With a failed control, negative outside observations are inconclusive. Record each route independently; do not infer owner identity from any route result.

| Route / observation | Exact action and sanitized response | Status |
|---|---|---|
| Actual Conductor panel (positive control) | `orca plugin open` plus `orca plugin shot` rendered live data from `api.state` | works |
| Agent shell | `orca-conductor projects --json` returned the `api.state` payload; the `agent-team` shim needs an Orca terminal | works (client route) |
| `orca` CLI | `orca plugin dev request interstellar-code.conductor api.state` refused: installed plugins are out of reach | unsupported for the installed plugin |
| Host route | no host-call or panel-request surface exists in this build's CLI | unsupported |
| Automation | a bot automation with `--agent claude` wrote the same `api.state` payload | works (agent route) |
| Actual F7.5 mutation and code-display routes | Reserved for F7.5 | not built / not tested in S0 |

Record any read-only observed host-authenticated owner principal or presence signal separately, with provenance. Mark `unsupported` only with evidence specific to the signal; otherwise use `not tested`. Route absence, JSON fields, shell identity and route names are not owner proof. F7.5 Decision 3 uses the panel channel checked by `caller.contributionId`; its pilot verifies the actual panel action succeeds and refuses the same action from each outside route recorded here. Those checks do not gate S0.

## Copy for F6 and F8

| Design row | Copy under test | Conditional replacement |
|---|---|---|
| 1 — Intake sweep | Every 5 min · Claude · Sonnet 5.5 · low · precheck `orca-conductor factory pending` | `factory pending` does not exist in the running build: the installed 0.9.2 worker answers `factory settings` only, while HEAD source has `factory pending` and `intake pending|send|sweep|automations` but `dist/worker.mjs` predates those commits, so the bundle must be rebuilt and reloaded before the precheck can exist. Do not substitute `factory settings`: it reads configuration, not work availability. Name the verified setup path (worker, owner CLI or owner UI), runner, cadence and precheck. Precheck exits 4, 1 and 2 all skip, so the sweep must read `precheckResult.exitCode`: exit 4 means nothing to do (the source's own `INTAKE_EXIT.noWork` is 4), and a failure must be printed and exit 0 so the sweep reports it as a `sweep-ran` error event instead of a silent skip. |
| 2 — GitHub label trigger | `github.labeled label=factory` · Orca bot · no agent | Replace "no agent" with the verified agent: the bot's own agent (`omp` here, which has no known full-access flag), and note that `--precheck` covers scheduled runs only. The rule also needs a bot with a GitHub connector; without one Orca refuses the rule and the trigger stays unverified. |
| 4 — Stage hand-off | `ci_passed`, `pr_merged` · Conductor · no agent | Replace "no agent" with the verified agent as above, and retain only event paths a GitHub-connected bot can actually see. The candidate repository runs no CI, so `ci_passed` stays unverified and the liveness pass remains the fallback. |

## Open after the spike

- F6: worker management is not qualified. The adapter's `cliPath` and effective profile are verified and the recurring listener match holds, but the CRUD was a shell replay, not the worker acting; the loaded 0.9.2 bundle has no worker-side automation-management path, so F6 must rebuild the plugin (the bundle predates the intake commits) or qualify the owner CLI path explicitly. The pinned profile equals the macOS default, so the owner fallback stays unverified and the owner UI row was not observed (screen locked). In a separate owner observation, reuse the profile, owner context, absolute executable, project, repository, cadence, runner and listener; verify the real precheck and a recurring sweep over an eligible item. S0 stand-ins do not prove this.
- F7.5: carry over the bounded `api.state` route results and the owner-signal handoff; test the implemented owner actions through the panel and against the client route, the automation route and the `orca` CLI route recorded in section I.
- F8: `github.labeled`, `ci_passed` and `pr_merged` are unverified and blocked on a bot with a GitHub connector; select the verified event-driven paths or the liveness pass per event and PR origin, and update the stage hand-off copy accordingly.
