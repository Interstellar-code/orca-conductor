# M2 S0: Automations spike
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: R5 is answered with evidence from the worker's own CLI environment: whether `orca automations create`, `list` and `delete` work, with which arguments, and under which identity.
G2: It is known whether an automation's agent and an Orca bot with no agent (and a scheduled automation's precheck) can run `orca-conductor intake sweep` and `orca-conductor factory pending`, and what each needs to find the plugin's socket.
G3: It is known whether `github.labeled label=factory`, `ci_passed` and `pr_merged` fire for this repo and for PRs the factory opens, and what payload each carries.
G4: `docs/plans/M2S0-AutomationsSpike.findings.md` records each answer with its evidence and a verdict, and states for F6, F7.5 and F8 which path each one takes.
G5: It is known whether anything other than the plugin's own panel frame (an agent shell, the `orca` CLI, a host route, an automation) can call an `orca.panels.handle` handler, and whether an automation's precheck error is logged differently from a skip, so F7.5 and F6 are built on facts.

## Overview

Roadmap context: S0, milestone M2, due Dec 10. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md) section 4 (S0), section 3.8 (Settings, Automations row), section 6 risk R5 and the "Automations" part of the Inbox/Overview strip (section 3.1). S0 depends on nothing. It unblocks F6 (intake: sweep, label trigger, `factory pending`) and F8 (stage hand-off on `ci_passed` / `pr_merged`); F17 (stall watch) and F18 (digest) reuse the creation path S0 decides. Everything runs on the Mac (umbrella decision 2); no remote host is checked.

Owns rows: section 3.8 "Automations" (the creation path and trigger feasibility only; the rows themselves are built by F6, F8, F17, F18). Owns the answer to R5 and to umbrella section 4 S0 items 1 to 3.

Naming note: the umbrella names the output `docs/plans/M2-spike-automations.md`. This plan renames it to `docs/plans/M2S0-AutomationsSpike.findings.md`, beside this plan, as the project's plan-folder convention asks (files for a document go next to it, named after it). The umbrella reference should be updated when it next changes. The umbrella also says `.agents/factory.json`; main moved to `.conductor/factory.json`, and this plan uses `.conductor/`.

What the design promises (Factory board, Settings tab, "Automations": "Orca automations the factory owns. Each runs a precheck command first and skips the run when there is nothing to do. The sweep's check is `orca-conductor factory pending`."; the heading band says `.conductor/factory.json` in this repo, "Changes apply at once"). Five rows, each with name, description, trigger, runner, last run and a "Needs ... Intake →" notice when its intake is off:

1. Intake sweep: "Claims new GitHub issues and manual requests, then routes them"; trigger "Every 5 min"; runner "Claude · Sonnet 5.5 · low"; last run "1 min ago · 3 routed".
2. GitHub label trigger: "Starts the sweep at once when an issue gets the label"; trigger `github.labeled label=factory`; runner "Orca bot · no agent"; last run "2 h ago".
3. Stall watch: "Nudges a team that sits idle; after 2 nudges it escalates to you"; "Every 15 min"; "Claude · Haiku 5.5 · low" (F17, not here).
4. Stage hand-off: "Moves an item on when its PR passes checks or merges"; trigger `ci_passed, pr_merged`; runner "Conductor · no agent".
5. Daily digest: "What shipped and what waits for you"; "Every day at 18:00" (F18, not here).

Rows 1, 2 and 4 are what S0 must make true or replace. Row 2's "no agent" and row 4's "Conductor · no agent" assume an automation can run a command itself with no model; the 2026-12-08 check in [draft-software-factory-concept.md](./draft-software-factory-concept.md) section 5 found a precheck command for scheduled automations and GitHub bot triggers, but not a command-only bot. That is the biggest assumption here.

How the worker runs Orca commands today (`src/worker/adapter.ts`): `OrcaAdapter.runCli` runs `orca <args> --json` through `cliCommand` with a deliberately small environment (`HOME`, a `PATH` of the CLI's folder and system folders, `TMPDIR`, `ORCA_USER_DATA_PATH` set to the plugin's profile; none of the worker's other `ORCA_*` variables, so the CLI does not act for someone else). `cliAs` runs the same command in a calling agent's own shell when `callerIs(handle)` matches (`src/worker/caller.ts`: `asCaller`, `currentCaller`), so Orca sees the agent as the actor; the worker's own work (a sweep, a status event) has no caller and uses `runCli`. No code today calls `orca automations`; `src/shared/work-items.ts` already reserves the `automation` and `github` event kinds. S0 asks whether `runCli(["automations", ...])` is a viable creation path, which is what a "Changes apply at once" settings write would need.

Task roles are from `.conductor/teams/plan-build.team.json`. The team builds the probe and the findings skeleton; the live run is the owner's. No task changes `src/`. This plan has no UI task, so `builder-ui` stays idle.

## Requirements

1. A probe script runs the Orca CLI calls below with the same executable lookup and environment shape the worker uses (`cliBeside`/`cliFromEnv`/`cliOnPath` and `cliCommand` in `src/worker/adapter.ts`), prints every command, its exit code, and its raw `--json` output, and writes nothing without an explicit flag.
2. R5 probes: `orca automations --help`, `orca automations create --help`, `orca automations trigger-options`, `orca automations list`; then, only with `--create`, one disposable scheduled automation and one disposable GitHub-labeled bot automation, each named `conductor-spike-<timestamp>`, followed by `list` (visible?), `update` or `pause` if the CLI has it, and `delete`. The script removes only automations it created and reports any it could not remove.
3. Identity probe: the same create from the worker's environment shape (no caller) is compared with the create run from an agent shell. The findings say which identity owns the automation, whether the plugin can later list, edit and delete it, and whether a plugin-profile `ORCA_USER_DATA_PATH` sees the same automations as the owner's shell.
4. Reach probes: from a disposable scheduled automation (a) a precheck command, (b) an agent run with a prompt, and, if the CLI allows, (c) a bot automation with no agent run `orca-conductor help`, then `orca-conductor factory pending --project <id|path>` and `orca-conductor intake pending --project <id|path>` (both read-only; F6 defines them, with the F5.6 selector), once the F6 commands exist, or a stand-in `orca-conductor status` today. `intake sweep` is not run by the probe: F6 defines no dry run. Record the working directory, `PATH`, whether `ORCA_CONDUCTOR_SOCKET` is set, whether `orca-conductor` resolves, and whether the socket owner check (`socketOwner`, `src/shared/paths.ts`) passes.
5. Trigger probes on this repo with the Orca GitHub app: label an issue `factory` and record whether `github.labeled label=factory` fires, how long it takes and which fields it carries (issue number, title, repository, labeler); open a throwaway PR and record whether `ci_passed` fires when checks go green and `pr_merged` when it is merged, for a PR opened by a factory-style agent (an agent that pushed a branch and ran `gh pr create`) and for a PR opened by hand.
6. The findings file has one section per question (A to I below), each with: the exact command or action, the observed output (trimmed, secrets removed), the date, a verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason), and the decision it drives.
7. A decision matrix at the top of the findings states, for F6, F7.5 and F8, which of two paths each automation takes: "worker creates it" or "worker prints the commands for the owner", and "event-driven" or "liveness pass".
8. The spike changes no product behavior: no change under `src/`, no new dependency, nothing in `dist/`, and no automation left behind in the owner's Orca.
9. Precheck error probe (question C): the disposable scheduled automation's precheck is run four times, with exit 0 (run), exit 4 (F6's "nothing to do"), exit 1 (F6's "cannot tell") and exit 2 (plugin not running). For each, the findings record whether Orca runs the agent, skips the run, or marks the run failed, and whether the run record or log shows a skip and an error differently (for example `skipped_precheck` against an error status).
10. Panel-handler probe (question I, F7.5 Q1): with the plugin loaded and its panel frame open, try to reach an `orca.panels.handle` handler from outside the frame: from an agent shell in a worker-launched session, from the plain `orca` CLI (`orca --help`, `orca plugin --help`, any `panel`, `plugin call` or `api` subcommand it lists), from a disposable automation's precheck and agent, and from a stand-in handler the owner registers for the test. Record each route tried, the exact command, and whether the handler ran, was refused, or the route does not exist.

## Decisions

1. The questions, in order. Each is a row of the findings (the letter is used in the findings headings):
   - A (R5): can the worker, through `runCli`, create, list, update or pause, and delete automations? If the CLI needs a caller identity or an interactive step, the answer is "no".
   - B: does the created automation appear in Orca's own Automations UI and run under the project and repo given, with the right worktree choice?
   - C: does a scheduled automation's precheck honour exit 0 to run and non-zero to skip (`skipped_precheck`), is a precheck error (F6's exit 1) logged differently from a skip (exit 4), and is the precheck run in a shell where `orca-conductor` (by absolute path from the plugin's `bin/`) can reach the socket?
   - D: can a scheduled automation's agent call `orca-conductor intake sweep` and `factory pending`?
   - E: can a bot automation run a command with no agent? If not, what is the cheapest agent setting (model, effort) that does the same, and does "no agent" in design rows 2 and 4 need to be reworded?
   - F: does `github.labeled label=factory` fire for this repo and carry the issue number and title?
   - G: do `ci_passed` and `pr_merged` fire for a PR the factory's agent opens, and carry enough (PR number, branch, repository) to find the work item?
   - H: does the plugin's own listener have a cheaper path, such as watching Orca's GitHub or PR status itself, if bot commands do not exist? (Probe only: list what `orca` offers; do not build.)
   - I (F7.5 Q1): can anything other than the plugin's own panel frame call an `orca.panels.handle` handler (an agent shell, the `orca` CLI, a host route, an automation)? F7.5's security model rests on the answer; the findings feed F7.5 and are not a gate on this spike's other questions.
   (applies to: 1, 2, 3)
2. Safety: the spike creates only automations whose name starts with `conductor-spike-`, uses the schedule "every 5 min" at minimum or a manual run if the CLI has one, always deletes them, and never edits an existing automation (the owner already has a stall watch that uses a precheck). Disposable PRs and the labeled issue go on a scratch branch or issue the owner names; nothing merges to `main`. All live steps are the owner's, on the Mac; the team builds the probe and the findings skeleton only (as the plan-build team file says, live Orca checks are the owner's).
   (applies to: 1, 2, 3)
3. The decision matrix uses exactly these fallbacks. If A is no: F6 prints the exact `orca automations create ...` lines and the owner creates each once; Settings > Automations then shows "created by you" rows read from `orca automations list` (read-only). If E is no: the label trigger and the hand-off use the cheapest agent, or the sweep's precheck and the 5-minute liveness pass replace them, and the design rows 2 and 4 change copy from "no agent". If G is no: F8 hands off on the liveness pass (umbrella F8 item 3 already allows this). If C shows that Orca treats every non-zero precheck as a skip and logs it the same way (S0-a), F6's exit 1 ("cannot tell") would look like exit 4 ("nothing to do"); then the precheck wrapper prints the failure and exits 0 so the sweep runs, and the worker writes an `automation` event `sweep-ran` with `data.result: "error"` (F5.6's event table) so an automation that cannot tell never looks idle. If C shows errors are logged differently, F6 keeps exit 1 and still writes the same event on its own errors. If I shows any route other than the plugin's panel frame reaches a panel handler, F7.5 must not rely on the panel route alone (see Decision 6).
   (applies to: 3)
4. Findings are evidence, not authorization. The findings never record a token, a webhook URL or an automation id that grants access; ids are trimmed to the last 6 characters.
   (applies to: 3)
5. The findings file is Markdown, not a conductor-plan; it is not imported by `--plan`.
   (applies to: 3)
6. Question I is a probe of reachability only: it grants and approves nothing, and the stand-in handler is registered only for the test and removed. Its verdicts: `unreachable` (only the panel frame calls handlers), `reachable by` followed by the route, or `not tested` with a reason. If a route is reachable, F7.5 treats the panel route as agent-reachable and keeps its TTY and panel-code flow as the only grant path; if all routes are unreachable, F7.5 Q1 is answered by this evidence. Orca's UI and the owner's own clicks are out of scope (the F7.5 residual stands).
   (applies to: 1)
7. No automation id is stored in `.conductor/factory.json`: its v1 schema is strict and rejects unknown keys (F5.6 Decision 23, S0-b). The factory recognises its own automations by the `conductor-` name prefix (the spike's are `conductor-spike-`) or by F6 worker state under `~/.orca-conductor/`.
   (applies to: 3)

## Design

### Probe script (applies to: 1, 2)

`scripts/spike-automations.mjs` (Node, no dependencies; scripts/ has no tests today, so the script prints and exits, and a pure helper is checked by running `--dry-run`). It resolves the Orca CLI as the worker does, building the environment as `cliCommand` does for macOS and Linux (`/bin/bash <cli> <args> --json` with `HOME`, `PATH`, `TMPDIR`, `ORCA_USER_DATA_PATH`; `ORCA_USER_DATA_PATH` from `--profile` or the plugin profile `defaultProfile()` implies). Options: `--dry-run` (print the plan and the exact commands, run nothing), default (read-only probes: help, `trigger-options`, `list`), `--create` (the disposable create, list, update/pause, delete cycle), `--as-agent` (print the same commands for the owner to paste into an agent shell, because only that shell has a caller identity). Output is a JSON array of `{ id, command, exitCode, stdout, stderr, durationMs }` to stdout plus a readable table to stderr, so the owner can paste it into the findings.

The disposable automations call a tiny command the script prints for the owner to run once, `bin/orca-conductor` by absolute path, so that the reach probe does not depend on `PATH`:

```
<plugin>/bin/orca-conductor factory pending --project <id|path> --json   # F6 command, once it exists
<plugin>/bin/orca-conductor intake pending --project <id|path> --json   # F6, read-only
<plugin>/bin/orca-conductor status --json             # today's stand-in
```

### Test matrix (applies to: 2, 3)

| Q | How it is tested | Pass looks like | Decision it drives |
|---|---|---|---|
| A | `node scripts/spike-automations.mjs --create`, then the same commands from an agent shell (`--as-agent`) | create returns an id; `list` shows it; delete removes it; same from the no-caller environment | F6 item 4 and F17/F18: worker creates automations, or prints commands |
| B | Open Orca's Automations UI; look for the disposable row, repo, worktree, schedule | row visible with the right repo and schedule | Settings > Automations can show worker-created rows as owned by the factory |
| C | Precheck exit 4 (skip), exit 1 (error), exit 2, then exit 0 (agent runs), one cycle each; compare run records | skip and run observed; error distinguishable from skip, or not | The sweep's precheck is exactly `orca-conductor factory pending` (exit 0 when work); if error equals skip, F6 wraps it and writes a `sweep-ran` error event (Decision 3) |
| D | Scheduled agent prompt: "run the command and report its output"; read the agent's transcript | output of `orca-conductor ...` appears | F6 sweep runs as an agent at low effort (design row 1) |
| E | `orca automations create --help` and one bot create with no agent flag; check whether a command or only an agent is accepted | a command-only bot is accepted and runs | design rows 2 and 4 keep "no agent", else reworded |
| F | Add label `factory` to a scratch issue; read the automation run record | one run within about a minute with issue number and title | F6 label trigger is real; no GitHub app means polling in the sweep only |
| G | Scratch PR from an agent via `gh pr create`; let checks pass; then merge it | `ci_passed` and `pr_merged` each fire with PR number and branch | F8 stage hand-off is event-driven; else liveness pass |
| H | `orca --help`, `orca automations --help` and `orca github --help` listing, if present | a list of what exists | a fallback if E or G fail |
| I | From an agent shell, the plain `orca` CLI, an automation and a stand-in handler, try to call an `orca.panels.handle` handler (Requirement 10) | every route outside the panel frame is refused or absent | F7.5 Q1: the panel-only grant is sound, or F7.5 relies on its TTY and panel-code flow alone |

### Findings file (applies to: 2, 3)

`docs/plans/M2S0-AutomationsSpike.findings.md` has: a header with date, Orca version (`orca --version`), the repo and whether the GitHub app is installed; the decision matrix (Requirement 7) as the first table; sections A to I as in Decision 1 (section C records error against skip; section I is the F7.5 Q1 evidence), each with Command, Output, Verdict, Decision; a "Copy for F6 and F8" block holding the exact `orca automations create ...` lines, if any, that F6 will print or run; and an "Open after the spike" list. The team writes the skeleton with every section present and verdict `not tested`; the owner fills it from the live run (see Acceptance). Section headings are fixed so the F6 and F8 plans can link to them.

### Where it hands over

F6 item 4 reads the matrix: if A is "works", it adds a `createAutomation` call behind `runCli` and the Settings rows become switches that create or remove the automation. If not, F6 adds a "Print automation setup" command and a Settings row "Not created yet · copy the command". F8 item 3 reads G. F17 and F18 read A and C. F6 reads C for its exit-code contract (exit 1 against exit 4) and writes `sweep-ran` events as in F5.6. F7.5 reads I for its Q1: the findings are cited in F7.5's PR and its live check. `docs/plans/M2S0-AutomationsSpike.findings.md` is the only output.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json` or `orca-plugin.json`; the script lives in `scripts/` and is the only code file.
2. Live Orca, GitHub, PR and automation steps are the owner's, on the Mac. The team does not run `orca automations create`, push, or open a PR, and does not run `orca plugin dev load`.
3. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons in the script. Findings contain no secrets, tokens or full automation ids.
4. Do not edit an existing automation, and do not leave a `conductor-spike-*` automation, label or PR behind; the script reports leftovers.
5. No UI task: this plan has none (no `src/ui/`, no `docs/designs/` change), so there is no harness or Playwright work and `builder-ui` takes no task.

## Risks

K1 — a disposable automation is left running and fires agent runs at the owner's cost — level 2 — guard: the script creates only `conductor-spike-*`, deletes in a finally path, lists leftovers at the end, and the schedule is 5 minutes at the slowest — task 1
K2 — the create runs under a different identity or profile than the owner's, so the owner sees nothing, or the plugin cannot remove it — level 2 — guard: record the profile path and identity for both the worker-shaped and the agent-shell run, and delete from the same shell that created it — task 1
K3 — findings are written from memory or a stale check (the 2026-12-08 check is only a draft) and a verdict is overstated — level 3 — guard: every verdict cites a command output with a date; unrun items stay `not tested` — task 2
K4 — a scratch label or PR touches a real issue or branch — level 2 — guard: the owner names a scratch issue and branch before the live run; nothing merges to `main` — phase 1
K5 — the spike's answer is "no" on both A and E, which would change several design rows — level 3 — guard: the decision matrix names the copy changes (Decision 3) so F6 and F8 can proceed without a second spike — task 2

## Open Questions

Q1 — Does the Orca CLI accept a bot automation that runs a shell command with no agent (design rows 2 and 4 say "no agent")? The concept doc checked only precheck and agent prompts — blocks: none — pick: test it first (question E); if not, change the copy to "Orca bot · low-effort agent" and use the sweep precheck instead
Q2 — Is `orca-conductor` on the PATH of an automation's shell and does the worker's socket stay reachable (the launch hook puts `agent-team` on new agents' PATH, not `orca-conductor`)? — blocks: none — pick: always call `bin/orca-conductor` by absolute path in the automation, and record it in the findings
Q3 — Should the probe run through the real worker (an in-plugin call to `runCli`) rather than the shell script, to prove the exact environment? — blocks: none — pick: script first, because it is repeatable and needs no plugin change; add a worker call only if the script's answer is ambiguous
Q4 — Which scratch issue and branch may the owner use for F, G, and which repository has the Orca GitHub app installed? — blocks: none — pick: this repo, a scratch issue titled "spike: factory label", a branch `spike/automations`, closed after
Q5 — How does Settings know which automations "the factory owns" after a restart? — blocks: none — pick: the `conductor-` name prefix, or F6 worker state under `~/.orca-conductor/`; no id goes into `.conductor/factory.json`, whose v1 schema is strict (F5.6 Decision 23); decided in F6 once the findings show what `list` returns
Q6 — If question I finds a route other than the panel frame that reaches a panel handler, does F7.5 change its design or only its documented residual? — blocks: none — pick: F7.5 owns that call; this spike only reports the route, and F7.5 keeps its TTY and panel-code flow as the one grant path either way

## Tasks

### 1. Probe script
- Role: builder-core
- After: none
- Files: `scripts/spike-automations.mjs`
- Done when: `node scripts/spike-automations.mjs --dry-run` prints the full command list for questions A to I (help, `trigger-options`, `list`, and the create, list, delete cycle with `conductor-spike-` names) without running Orca and exits 0; `node scripts/spike-automations.mjs --help` lists `--dry-run`, `--create`, `--as-agent`, `--profile`; with no Orca CLI found it exits non-zero with the same "orca CLI was not found" wording as `src/worker/adapter.ts`; nothing under `src/` changed (`git diff --stat -- src` is empty).
- Detail: mirror `cliBeside`, `cliFromEnv`, `cliOnPath` and `cliCommand` from `src/worker/adapter.ts` (macOS and Linux branch; Windows is out of scope). The default mode is read-only; `--create` requires the flag and refuses without `--yes`. Delete in a finally path and list leftovers. Output is a JSON array to stdout and a table to stderr.

### 2. Findings skeleton
- Role: builder-tests-docs
- After: 1
- Files: `docs/plans/M2S0-AutomationsSpike.findings.md`
- Done when: the file has the header, the decision matrix table with rows for each automation in design rows 1, 2 and 4 and each of A to I set to `not tested`, a section for each of A to I with empty Command, Output, Verdict and Decision lines, the "Copy for F6 and F8" block and the "Open after the spike" list; `grep -c "^## [A-I]\." docs/plans/M2S0-AutomationsSpike.findings.md` prints 9; no section claims a result.
- Detail: take the section titles, the test matrix columns and the Decision 3 fallbacks from this plan. Do not fill any verdict: the owner does that from the live run.

### 3. Review
- Role: reviewer
- After: 2
- Files: none
- Done when: the reviewer reports that each of questions A to I in the findings skeleton maps to one of S0's items 1 to 3, to F7.5 Q1 or to Q1 to Q5, that the probe's `--dry-run` shows no write without `--create`, that the script touches only `conductor-spike-*` names, and that `git diff --stat -- src dist package.json orca-plugin.json` is empty; any gap is sent back.

## Acceptance

1. Task 1 and 2 are done as above, and `git diff --stat -- src dist` is empty.
2. Owner, on the Mac, with Orca running: `node scripts/spike-automations.mjs` (read-only) and `--create --yes` run, and the outputs are pasted into findings sections A, B and H; no `conductor-spike-*` automation is listed afterwards.
3. Owner: sections C and D record the precheck skip, the precheck run and an agent's call of `orca-conductor`, each with the absolute-path command used and the observed output; section E records the result of a command-only bot create attempt.
4. Owner: sections F and G record whether `github.labeled label=factory`, `ci_passed` and `pr_merged` fired on the scratch issue and PR, with the fields seen.
5. Owner: section C records, for exit 0, 4, 1 and 2, whether the run was made, skipped or failed and how the record shows it; section I records each route tried to reach an `orca.panels.handle` handler and whether it ran; the stand-in handler is removed.
6. Every verdict in the findings is `works`, `works with limits`, `does not work`, or `not tested` with a reason; the decision matrix at the top is filled and names, for F6 and F8, "worker creates" or "printed commands" and "event-driven" or "liveness pass".
7. The design rows this feeds are answerable from the findings: Intake sweep ("Every 5 min", Claude · Sonnet 5.5 · low, precheck `orca-conductor factory pending`), GitHub label trigger (`github.labeled label=factory`, Orca bot · no agent), and Stage hand-off (`ci_passed, pr_merged`, Conductor · no agent); where the answer is no, the findings list the copy that changes.
8. The umbrella's S0 output name is reconciled (this plan's file name replaces `M2-spike-automations.md`) when the umbrella is next edited.

## Gates

1. `node scripts/spike-automations.mjs --dry-run` exits 0 and lists every probe with only `conductor-spike-` names in the create cycle (proves: G1)
2. `node scripts/spike-automations.mjs --dry-run` includes the reach probes (precheck, agent prompt, bot) that call `bin/orca-conductor` by absolute path (proves: G2)
3. `grep -c "^## [A-I]\." docs/plans/M2S0-AutomationsSpike.findings.md` prints 9, and rows F and G exist for `github.labeled`, `ci_passed` and `pr_merged`, and section I exists (proves: G3, G5)
4. Owner on the Mac: the findings carry a dated verdict and output for A to I, and the decision matrix names the F6 and F8 paths, section C names the precheck error against skip answer and section I the F7.5 Q1 answer; `git diff --stat -- src dist package.json orca-plugin.json` is empty (proves: G1, G2, G3, G4)

## Not in scope

1. Building the `factory pending` or `intake sweep` commands (F6), the settings switches for automations (F6/F8/F17/F18), or any Settings > Automations UI (M4, F12).
2. Creating the real intake, label, stall-watch or digest automations; the spike's automations are disposable and removed.
3. Remote or Ubuntu hosts, Windows, Dart, Linear, Slack or Gmail event sources, and a Telegram digest.
4. A worker-side `createAutomation` function; it belongs to F6 once the findings say it is possible.
5. Changing the design canvas, the umbrella plan, or `dist/`.
