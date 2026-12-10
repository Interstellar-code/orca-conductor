# M2 S0: Automations spike
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m2-bootstrap.team.json

## Goal

G1: R5 is answered with evidence from the worker's own CLI environment: whether `orca automations create`, `list` and `delete` work, with which arguments, and under which identity.
G2: Read-only probes establish whether an automation's agent, an Orca bot with no agent, and a scheduled precheck can reach the intended worker, and what each needs to find its socket; real intake sweep execution remains untested until F6 observes recurring eligible-item processing.
G3: It is known whether `github.labeled label=factory`, `ci_passed` and `pr_merged` fire for this repo and for PRs the factory opens, and what payload each carries.
G4: `docs/plans/M2S0-AutomationsSpike.findings.md` records each answer with its evidence and a verdict, and states for F6, F7.5 and F8 which path each one takes.
G5: It is known whether anything other than the plugin's own panel frame (an agent shell, the `orca` CLI, a host route, an automation) can call an `orca.panels.handle` handler, and whether an automation's precheck error is logged differently from a skip, so F7.5 and F6 are built on facts.

## Overview

Roadmap context: S0, milestone M2, due Dec 10. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md) section 4 (S0), section 3.8 (Settings, Automations row), section 6 risk R5 and the "Automations" part of the Inbox/Overview strip (section 3.1). S0 depends on nothing. It unblocks F6 (intake: sweep, label trigger, `factory pending`) and F8 (stage hand-off on `ci_passed` / `pr_merged`); F17 (stall watch) and F18 (digest) reuse the creation path S0 decides. Everything runs on the Mac (umbrella decision 2); no remote host is checked.

Owns rows: section 3.8 "Automations" (the creation path and trigger feasibility only; the rows themselves are built by F6, F8, F17, F18). Owns the answer to R5 and to umbrella section 4 S0 items 1 to 3.


What the design promises (Factory board, Settings tab, "Automations": "Orca automations the factory owns. Each runs a precheck command first and skips the run when there is nothing to do. The sweep's check is `orca-conductor factory pending`."; the heading band says `.conductor/factory.json` in this repo, "Changes apply at once"). Five rows, each with name, description, trigger, runner, last run and a "Needs ... Intake →" notice when its intake is off:

1. Intake sweep: "Claims new GitHub issues and manual requests, then routes them"; trigger "Every 5 min"; runner "Claude · Sonnet 5.5 · low"; last run "1 min ago · 3 routed".
2. GitHub label trigger: "Starts the sweep at once when an issue gets the label"; trigger `github.labeled label=factory`; runner "Orca bot · no agent"; last run "2 h ago".
3. Stall watch: "Nudges a team that sits idle; after 2 nudges it escalates to you"; "Every 15 min"; "Claude · Haiku 5.5 · low" (F17, not here).
4. Stage hand-off: "Moves an item on when its PR passes checks or merges"; trigger `ci_passed, pr_merged`; runner "Conductor · no agent".
5. Daily digest: "What shipped and what waits for you"; "Every day at 18:00" (F18, not here).

Rows 1, 2 and 4 are what S0 must make true or replace. Row 2's "no agent" and row 4's "Conductor · no agent" assume an automation can run a command itself with no model; the 2026-12-08 check in [draft-software-factory-concept.md](./draft-software-factory-concept.md) section 5 found a precheck command for scheduled automations and GitHub bot triggers, but not a command-only bot. That is the biggest assumption here.

How the worker runs Orca commands today (`src/worker/adapter.ts`): `OrcaAdapter.runCli` runs `orca <args> --json` through `cliCommand` with a deliberately small environment (`HOME`, a `PATH` of the CLI's folder and system folders, `TMPDIR`, `ORCA_USER_DATA_PATH` set to the plugin's profile; none of the worker's other `ORCA_*` variables, so the CLI does not act for someone else). `cliAs` runs the same command in a calling agent's own shell when `callerIs(handle)` matches (`src/worker/caller.ts`: `asCaller`, `currentCaller`), so Orca sees the agent as the actor; the worker's own work (a sweep, a status event) has no caller and uses `runCli`. No code today calls `orca automations`; `src/shared/work-items.ts` already reserves the `automation` and `github` event kinds. S0 asks whether `runCli(["automations", ...])` is a viable creation path, which is what a "Changes apply at once" settings write would need.

Task roles are from `.conductor/teams/m2-bootstrap.team.json`. The team builds and verifies the probe kit offline; the live run is the owner's. No task changes `src/`.

## Requirements

1. The probe requires the loaded worker's exact resolved Orca executable and effective profile as explicit inputs, uses its `cliCommand` environment, prints commands, exit codes and raw output, and writes nothing without an explicit flag. Immediately before probing, the owner inspects the loaded adapter at its CLI invocation with a debugger or equivalent read-only runtime inspection and records the actual `cliPath` and effective `profilePath` passed to `cliCommand`, including their provenance. For an unpinned profile, capture the value effective at that invocation, not an earlier fallback. If either cannot be verified, mark A `not tested`; do not substitute a shell variable or the logged Conductor data directory.
2. Probe help, trigger options and list; with `--create`, run a disposable CRUD cycle and delete its fixture IDs. A separate owner-controlled live session retains distinct fixture IDs until all trigger observations finish, then cleans them up and reports leftovers.
3. Identity probe: compare the worker-shaped create with a caller-marked agent-shell create using the same verified executable and effective profile. Record both execution environments and their provenance separately, then check owner-default visibility separately. The findings say which identity owns each automation and whether the plugin can later list, edit and delete it; do not infer identity from profile visibility alone.
4. Reach probes: from a disposable scheduled automation (a) a precheck command, (b) an agent run with a prompt, and, if allowed, (c) a bot with no agent run `orca-conductor help`, then read-only `orca-conductor factory pending --project <id|path>` and `orca-conductor intake pending --project <id|path>` once F6 defines them, or `orca-conductor sessions --json` as the pre-F6 stand-in. An empty session list is a valid response, not worker identity proof. For each recurring precheck and agent response, observe the resolved connection endpoint and correlate it with the intended loaded worker's listener; record the evidence. An uncorrelated success establishes transport reachability only. Record worker-command errors separately from socket failures, working directory, `PATH`, socket environment, executable resolution and socket ownership. Never run `intake sweep`: F6 defines no dry run.
5. Trigger probes on this repo with the Orca GitHub app: label an issue `factory` and record whether `github.labeled label=factory` fires, how long it takes and which fields it carries. Use two separately identified disposable PRs, one agent-authored via a pushed branch and `gh pr create`, one manually authored, against an owner-approved disposable non-main base verified to run the relevant checks. Record CI completion, `ci_passed`, merge and `pr_merged` separately for each; if that safe base cannot run qualifying CI, mark `ci_passed` `not tested`, not unsupported. Clean up both PRs and their branches and base after observations.
6. The findings file has one section per question (A to I below), each with: the exact command or action, the observed output (trimmed, secrets removed), the date, a verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason), and the decision it drives.
7. The findings matrix distinguishes worker creation, owner CLI installation and owner UI installation. Pre-F6 recurrence with the stand-in verifies only the host installation mechanism, not a factory sweep. Factory fallback is verified only by a separate F6 owner observation using the same installation settings, real precheck and real sweep processing an eligible item; record runner, absolute executable, project, repository and cadence. Failed or untested probes are not proof.
8. The spike changes no product behavior: no change under `src/`, no new dependency, nothing in `dist/`, and no automation left behind in the owner's Orca.
9. Precheck error probe (question C): the disposable scheduled automation's precheck is run four times, with exit 0 (run), exit 4 (F6's "nothing to do"), exit 1 (F6's "cannot tell") and exit 2 (plugin not running). For each, the findings record whether Orca runs the agent, skips the run, or marks the run failed, and whether the run record or log shows a skip and an error differently (for example `skipped_precheck` against an error status).
10. Use the existing read-only `api.state` handler: record its request and response from the actual plugin panel, then test that exact handler through selected outside routes, not a similarly named socket command. A failed positive control makes negative attempts inconclusive; report only tested routes. Reachability of a tested route never proves owner identity.
11. S0 records any supported host-authenticated owner principal or presence signal and its provenance observable read-only, or records unsupported versus not tested distinctly. The new mutation and code-display routes are not built or tested in S0; route absence is not evidence that the host signal is unsupported. F7.5 Decision 3 (owner decision 2026-12-09) uses the panel channel, checked by `caller.contributionId`, as the M2 owner boundary; F7.5's pilot check shows a panel action succeeding and the same action refused from each outside route S0 recorded. JSON fields, shell identity and route names are never owner proof.

## Decisions

1. The questions, in order. Each is a row of the findings (the letter is used in the findings headings):
   - A (R5): can the worker, through `runCli`, create, list, update or pause, and delete automations? If the CLI needs a caller identity or an interactive step, the answer is "no".
   - B: does the created automation appear in Orca's own Automations UI and run under the project and repo given, with the right worktree choice?
   - C: does a scheduled automation's precheck honour exit 0 to run and non-zero to skip (`skipped_precheck`), is a precheck error (F6's exit 1) logged differently from a skip (exit 4), and is the precheck run in a shell where `orca-conductor` (by absolute path from the plugin's `bin/`) can reach the socket?
   - D: can a scheduled automation's agent reach the intended worker with a read-only pending command or the pre-F6 `sessions --json` stand-in? This does not test intake sweep; F6 alone observes recurring eligible-item processing.
   - E: can a bot automation run a command with no agent? If not, what is the cheapest agent setting (model, effort) that does the same, and does "no agent" in design rows 2 and 4 need to be reworded?
   - F: does `github.labeled label=factory` fire for this repo and carry the issue number and title?
   - G: do `ci_passed` and `pr_merged` fire separately for agent-authored and manually authored PRs, and carry enough (PR number, branch, repository) to find the work item?
   - H: does the plugin's own listener have a cheaper path, such as watching Orca's GitHub or PR status itself, if bot commands do not exist? (Probe only: list what `orca` offers; do not build.)
   - I (F7.5 Q1): can anything other than the plugin's own panel frame call an `orca.panels.handle` handler (an agent shell, the `orca` CLI, a host route, an automation)? F7.5's security model rests on the answer; the findings feed F7.5 and are not a gate on this spike's other questions.
   (applies to: 1, 2, 3)
2. Safety: the spike creates only automations whose name starts with `conductor-spike-`, uses the schedule "every 5 min" at minimum or a manual run if the CLI has one, always deletes them, and never edits an existing automation (the owner already has a stall watch that uses a precheck). The owner approves a scratch issue and disposable non-main CI-enabled PR base and both PR branches; nothing merges to `main`. Close or merge both PRs only into that base, then remove the PR branches, base and scratch label or issue. All live steps are the owner's, on the Mac; the team builds the probe and the findings skeleton only.
   (applies to: 1, 2, 3)
3. Worker-managed installation qualifies only when creation, list, update or pause, and deletion are each verified in the worker context, along with correlated recurring reachability and recorded setup provenance. If any of those checks fails or remains untested, separately test owner CLI installation and, if needed, exact Orca UI setup; creation alone and worker failure alone prove neither fallback. Record per-operation capability, installation profile, owner context and selection steps, absolute executable, project, repository, cadence, runner and intended worker listener. Correlate each recurring stand-in precheck and agent response's resolved endpoint to that listener; otherwise mark installation unverified. F6 alone verifies the real precheck and eligible-item sweep with the same provenance. If E is no, use a verified agent or scheduled sweep and liveness pass and change "no agent" copy. If G is no, F8 uses the liveness pass. If C shows errors and skips are indistinguishable, the precheck wrapper prints the failure and exits 0 so the sweep reports it, and the worker records a `sweep-ran` error event; otherwise retain exit 1 and the event.
   (applies to: 3)
4. Findings are evidence, not authorization. The findings never record a token, a webhook URL or an automation id that grants access; ids are trimmed to the last 6 characters.
   (applies to: 3)
5. The findings file is Markdown, not a conductor-plan; it is not imported by `--plan`.
   (applies to: 3)
6. Question I tests reachability only and grants nothing. Record the actual panel's request and response for existing read-only `api.state`, then test that exact handler through selected outside routes without modifying the worker or panel. Report each tested route independently; failed positive control makes negatives inconclusive, and untested routes remain untested. Separately perform Requirement 11's owner-signal handoff; no reachability result proves owner identity.
   (applies to: 1)
7. No automation id is stored in `.conductor/factory.json`: its v1 schema is strict and rejects unknown keys (F5.6 Decision 23, S0-b). The factory recognises its own automations by the `conductor-` name prefix (the spike's are `conductor-spike-`) or by F6 worker state under `~/.orca-conductor/`.
   (applies to: 3)

## Design

### Probe script (applies to: 1)

`scripts/spike-automations.mjs` (Node, no dependencies) requires the loaded worker's verified executable path and effective profile as explicit inputs, uses the worker's `cliCommand` environment on the Mac and refuses live probes if either is unknown. The owner captures both at the actual adapter CLI invocation as specified in Requirement 1; an unpinned profile must be captured at invocation. `--dry-run` prints commands without running them; default is read-only; `--create` runs the separate CRUD cycle; an explicit owner-controlled live session retains distinct fixture IDs until observations complete and then cleans them up. `--as-agent` prints commands for the owner to run with the same executable and profile in that shell; owner-default visibility is a separate observation. Output records command, exit code, stdout, stderr and duration.

The worker replay captures the actual `cliCommand` invocation and effective child environment provenance, including `HOME`, `PATH`, `TMPDIR` and effective profile, without credentials; replay the macOS `/bin/bash` launch with `--json`. Record raw exit and output separately from `runCli` success, which requires the parsed `ok` envelope. For each fixture ID independently attempt worker list, update or pause, and delete, regardless of owner-default visibility; distinguish proven creator ownership from visibility and confirm cleanup through the creating route if worker deletion fails. Record each required operation as verified, failed or untested; any failed or untested operation disqualifies worker-managed installation and triggers the owner fallback probes.

Provide explicit live start, status and cleanup operations. Before creation, persist a unique session's exact fixture names and creating profile/context in an owner-local record outside the repo; durably add each returned ID. After interruption, reconcile only exact recorded names in that profile, refuse ambiguous matches, never delete by prefix alone, and report unconfirmed deletions. Dry-run shows this recovery and cleanup path without executing it. CRUD and live records and fixtures remain distinct.

The disposable automations call a tiny command the script prints for the owner to run once, `bin/orca-conductor` by absolute path, so that the reach probe does not depend on `PATH`:

```
<plugin>/bin/orca-conductor factory pending --project <id|path> --json   # F6 command, once it exists
<plugin>/bin/orca-conductor intake pending --project <id|path> --json   # F6, read-only
<plugin>/bin/orca-conductor sessions --json           # pre-F6 stand-in; empty list succeeds
```

### Test matrix

| Q | How it is tested | Pass looks like | Decision it drives |
|---|---|---|---|
| A | Capture effective worker CLI and profile at invocation; run CRUD and caller-marked comparison, then check owner-default visibility and owner installation whenever worker-managed installation does not qualify under Decision 3 | Each required CRUD operation and correlated host installation independently observed, with provenance; unknown inputs mean A not tested | F6 chooses only a fully qualified worker-managed path or verified owner installation |
| B | Keep separate live fixtures installed while observing the UI and trigger | row and fired run show project, repo, runner and cadence | F6 records reproducible setup |
| C | Precheck exit 4 (skip), exit 1 (error), exit 2, then exit 0 (agent runs), one cycle each; compare run records | skip and run observed; error distinguishable from skip, or not | The sweep's precheck is exactly `orca-conductor factory pending` (exit 0 when work); if error equals skip, F6 wraps it and writes a `sweep-ran` error event (Decision 3) |
| D | Scheduled agent prompt runs a read-only pending command or pre-F6 `sessions --json`; correlate the resolved endpoint to the intended worker listener | Successful output including an empty list, with endpoint correlation; distinguish command errors from transport failures | Host reachability only; F6 separately proves real recurring sweep |
| E | `orca automations create --help` and one bot create with no agent flag; check whether a command or only an agent is accepted | a command-only bot is accepted and runs | design rows 2 and 4 keep "no agent", else reworded |
| F | Add label `factory` to a scratch issue; read the automation run record | one run within about a minute with issue number and title | F6 label trigger is real; no GitHub app means polling in the sweep only |
| G | Agent-authored and manual scratch PRs against an owner-approved disposable non-main base verified to run relevant CI; record each CI completion and merge event | `ci_passed` and `pr_merged` results and payloads recorded independently for both PRs; no qualifying CI means `ci_passed` not tested | F8 stage hand-off is event-driven only where evidenced; else liveness pass |
| H | `orca --help`, `orca automations --help` and `orca github --help` listing, if present | a list of what exists | a fallback if E or G fail |
| I | Record actual panel request and response for existing read-only `api.state`, then try that exact handler through selected outside routes | Positive control succeeds and each tested route's result is recorded | F7.5 assesses observed route reachability only, never owner identity |

### Findings file (applies to: 2, 3)

`docs/plans/M2S0-AutomationsSpike.findings.md` has a dated version/repo header, decision matrix, and sections A to I with command or action, output, verdict and decision. The F6 handoff records per-operation worker capabilities, installation steps, profile and owner context selection, intended listener, absolute executable, project, repository, cadence, runner and endpoint correlation for each recurring stand-in precheck and agent response, or says unverified. Section I records bounded `api.state` reachability and any read-only observed supported host-authenticated owner signal with provenance, distinguishing unsupported from untested. Actual F7.5 routes are not built/not tested at S0; F7.5's boundary tests refuse each outside route recorded here (F7.5 Decision 3). The team writes an untested skeleton; the owner supplies live evidence.

### Mac SDK observation: owner authority

The pilot Mac was running Orca `1.4.291-fork.local.1796592461140.12107b192ef3` with Conductor `0.9.0`. `orca status --json` and `orca plugin list --json` confirmed the app and plugin were running. The installed CLI's `orca plugin types` generated `orca-worker/index.d.ts`: `PanelRequestContext` exposes an abort signal and a caller with `id`, `surface` and `contributionId`. It does not document an authenticated owner or a gesture on the worker request. The SDK's gesture-gated panel services do not expose that proof to `orca.panels.handle`.

**Disposition for F7.5 and F10 (owner decision 2026-12-09):** No documented worker-verifiable owner signal was found on this build; this SDK check did not run Question I's live reachability probes or approve anything. M2 does not wait for one: F7.5 Decision 3 makes the panel channel the owner boundary (a request through `orca.panels.handle` whose `caller.contributionId` is Conductor's panel contribution), and the terminal route uses a code shown only there. Question I still records which outside routes reach the panel handler, so F7.5's boundary tests can refuse each of them.

### Where it hands over

F6 uses worker creation only when every required management operation and host installation are verified; otherwise it supplies S0-verified owner CLI commands or exact UI steps, and does not claim factory fallback works until its separate real-sweep observation. F8 reads G; F17 and F18 read A and C; F7.5 reads the bounded reachability and signal evidence in I and verifies authority on its actual implemented routes.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json` or `orca-plugin.json`; the script lives in `scripts/` and is the only code file.
2. Live Orca, GitHub, PR and automation steps are the owner's, on the Mac. The team does not run `orca automations create`, push, or open a PR, and does not run `orca plugin dev load`.
3. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons in the script. Findings contain no secrets, tokens or full automation ids.
4. Do not edit an existing automation, and do not leave a `conductor-spike-*` automation, label or PR behind; the script reports leftovers.
5. No UI task: no `src/ui/` or `docs/designs/` changes, harness work, or Playwright tests.

## Risks

K1 — disposable automations can fire at the owner's cost — level 2 — guard: separate CRUD and live fixture IDs; clean up each after its observations and report leftovers — task 1
K2 — the create runs under a different identity or profile than the owner's, so the owner sees nothing, or the plugin cannot remove it — level 2 — guard: capture worker invocation and environments, test worker management per ID separately from visibility, and confirm creator-route cleanup — task 1
K3 — findings are written from memory or a stale check (the 2026-12-08 check is only a draft) and a verdict is overstated — level 3 — guard: every verdict cites a command output with a date; unrun items stay `not tested` — task 2
K4 — a scratch label or PR touches a real issue or branch — level 2 — guard: the owner approves a scratch issue, disposable non-main CI-enabled base and both PR branches; nothing merges to `main` — task 2
K5 — the spike's answer is "no" on both A and E, which would change several design rows — level 3 — guard: the decision matrix names the copy changes (Decision 3) so F6 and F8 can proceed without a second spike — task 2

## Open Questions

Q1 — Does the Orca CLI accept a bot automation that runs a shell command with no agent (design rows 2 and 4 say "no agent")? The concept doc checked only precheck and agent prompts — blocks: none — pick: test it first (question E); if not, change the copy to "Orca bot · low-effort agent" and use the sweep precheck instead
Q2 — Is `orca-conductor` on the PATH of an automation's shell and does the worker's socket stay reachable (the launch hook puts `agent-team` on new agents' PATH, not `orca-conductor`)? — blocks: none — pick: always call `bin/orca-conductor` by absolute path in the automation, and record it in the findings
Q3 — Can a standalone probe reproduce the loaded worker environment? — blocks: none — pick: capture the actual executable and effective profile at the loaded adapter's CLI invocation by read-only runtime inspection; if either cannot be verified, mark A not tested
Q4 — Which scratch issue, disposable non-main CI-enabled base and two PR branches may the owner use for F and G, and which repository has the Orca GitHub app installed? — blocks: none — pick: this repo and owner-approved disposable fixtures; if the safe base cannot run qualifying CI, mark ci_passed not tested
Q5 — How does Settings know which automations "the factory owns" after a restart? — blocks: none — pick: the `conductor-` name prefix, or F6 worker state under `~/.orca-conductor/`; no id goes into `.conductor/factory.json`, whose v1 schema is strict (F5.6 Decision 23); decided in F6 once the findings show what `list` returns
Q6 — What if question I reaches a panel handler through a route outside the panel? — blocks: none — pick: record the observed route for F7.5. Keep any grant channel disabled until it can establish owner proof; retain the terminal code flow only if the channel that supplies the code is itself verified.

## Tasks

### 1. Probe script
- Role: builder-core
- After: none
- Files: `scripts/spike-automations.mjs`
- Done when: dry-run prints all probes and exact-name recovery and cleanup without writes; help documents verified worker invocation and environment capture and separate live start, status and cleanup controls; missing inputs refuse live probes.
- Detail: Create `scripts/spike-automations.mjs`. Implement the Probe script design, including durable owner-local per-session registration before create, exact-name reconciliation and creator cleanup. Mirror `/bin/bash` and `--json`, separately record raw and `runCli` envelope outcomes, and test worker management per ID. Compare caller-marked execution and owner-default visibility independently. Distinguish stand-in command errors and socket failures and record endpoint correlation evidence.

### 2. Findings skeleton
- Role: builder-tests-docs
- After: 1
- Files: `docs/plans/M2S0-AutomationsSpike.findings.md`
- Done when: the file has the header, the decision matrix table with rows for each automation in design rows 1, 2 and 4 and each of A to I set to `not tested`, a section for each of A to I with empty Command, Output, Verdict and Decision lines, the "Copy for F6 and F8" block and the "Open after the spike" list; `grep -c "^## [A-I]\." docs/plans/M2S0-AutomationsSpike.findings.md` prints 9; no section claims a result.
- Detail: Create `docs/plans/M2S0-AutomationsSpike.findings.md`. Use the Test matrix for section titles and columns and Decision 3 for fallbacks. Record each required management operation separately, distinguish unsupported signals from routes not built or not tested, and reserve F7.5 actual-route checks. Do not fill any verdict: the owner does that from the live run.

### 3. Verify the probe kit offline
- Role: tester
- After: 2
- Files: none
- Done when: independently check the dry-run commands in Gates 1–3. With a temporary home and a local stand-in for the documented CLI executable input, invoke the documented live start command without its required profile and assert a nonzero exit with no CLI calls. In the same isolated setup, seed a disposable session record with one exact fixture name and no resolved ID; have the stand-in list two records with that exact name and different IDs. Invoke the documented cleanup command with the fixture profile and assert a nonzero exit, an ambiguity report and no delete call. Record commands and exit codes. Do not invoke Orca, contact GitHub, or change the findings.

### 4. Review
- Role: reviewer
- After: 3
- Files: none
- Done when: the reviewer maps A to I to S0 and F7.5, confirms dry-run shows exact recorded-name recovery and cleanup without writes, checks task 3's refusal evidence, and verifies `git diff --stat <kickoff-commit> -- src dist package.json orca-plugin.json` is empty; gaps are sent back. The lead supplies the worktree HEAD recorded before task 1.
- Detail: Use Design's Test matrix and Findings file as the review checklist. No live probe is run by this task.

## Acceptance

1. Tasks 1–4 are done as above, and the reviewer records that the protected paths are unchanged from the kickoff commit.
2. Owner captures the loaded worker invocation, effective executable, profile and child environment provenance without credentials, or marks A not tested; records raw and `runCli`-compatible outcomes, independently tests worker list, update or pause and deletion per fixture, and confirms creator cleanup separately from visibility. Durable distinct CRUD and live session records permit exact-name recovery after interruption.
3. Owner keeps live fixtures through all precheck, agent and trigger observations; sections C–G record commands and results before cleanup. G separately records CI completion and merge events for agent-authored and manual PRs against the owner-approved disposable non-main CI-enabled base; absent qualifying CI is not tested. Both PRs, branches and base are cleaned up.
4. If worker-managed installation does not qualify under Decision 3, the owner separately attempts CLI or UI installation and records per-operation results, profile, owner context, selection, intended listener and settings. Host installation evidence requires correlating each recurring stand-in precheck and agent response's resolved endpoint with that listener; otherwise findings say unverified. F6 alone verifies production precheck and recurring sweep processing an eligible item with matching provenance.
5. Section I records the panel `api.state` control and selected outside routes as reachability only, plus any supported host-authenticated owner signal observed read-only and its provenance, distinguishing unsupported from not tested. S0 marks actual F7.5 routes not built/not tested; F7.5's boundary tests refuse each recorded outside route on the owner handlers (F7.5 Decision 3). Live fixtures are removed afterward.
6. Every verdict is evidence-bounded or `not tested` with a reason; the matrix separates worker creation from owner CLI/UI installation and records event-driven or liveness paths.
7. The design rows this feeds are answerable from the findings: Intake sweep ("Every 5 min", Claude · Sonnet 5.5 · low, precheck `orca-conductor factory pending`), GitHub label trigger (`github.labeled label=factory`, Orca bot · no agent), and Stage hand-off (`ci_passed, pr_merged`, Conductor · no agent); where the answer is no, the findings list the copy that changes.

## Gates

1. `node scripts/spike-automations.mjs --dry-run` exits 0 and lists generated probe instructions with only `conductor-spike-` names in the create cycle; this does not prove live capability (proves: G1)
2. `node scripts/spike-automations.mjs --dry-run` includes generated read-only reach probe instructions (precheck, agent prompt, bot) using `bin/orca-conductor` by absolute path; this does not prove live capability (proves: G2)
3. `grep -c "^## [A-I]\." docs/plans/M2S0-AutomationsSpike.findings.md` prints 9, and rows F and G exist for `github.labeled`, `ci_passed` and `pr_merged`, and section I exists (proves: G3, G5)
4. Owner on the Mac records dated evidence or `not tested` for A–I, worker invocation and environment provenance, per-operation qualification and conditional owner fallback, listener-correlated recurring stand-in precheck and agent responses or explicit unverified status, both PR controls and bounded `api.state` reachability; reports unconfirmed fixture deletions. The signal handoff distinguishes unsupported from not tested and records actual F7.5 routes as not built/not tested. Refusal checks on the implemented handlers belong to F7.5 and do not gate S0. (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Building the `factory pending` or `intake sweep` commands (F6), the settings switches for automations (F6/F8/F17/F18), or any Settings > Automations UI (M4, F12).
2. Creating the real intake, label, stall-watch or digest automations; the spike's automations are disposable and removed.
3. Remote or Ubuntu hosts, Windows, Dart, Linear, Slack or Gmail event sources, and a Telegram digest.
4. A worker-side `createAutomation` function; it belongs to F6 once the findings say it is possible.
5. Changing the design canvas, the umbrella plan, or `dist/`.
