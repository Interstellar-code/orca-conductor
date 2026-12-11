# M2: First item ships (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all recommendations in section 7 accepted). Updated 2026-12-11: S0, F5.5, F5.6, F5.7, F6, F7, F7.5, F8, F9 and F10 are merged and shipped (0.8.0 to 0.10.0); the M2 exit walk (section 4, "M2 exit") is still to do.
*   **Roadmap:** milestone M2 "First item ships", target Dec 16 (owner decision: the new scope fits inside the original timeline) ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html))
*   **Covers:** F5.5 (shipped), F6, F7, F8, F9, F10, plus new prep items F5.6, F5.7, F7.5 and a slice of F20 (section 5)
*   **Grounded in:** every board of the design canvas (`docs/designs/project/`): Factory (all nine tabs and the thirteen Settings sections), the Workstreams canvas and its preset flows (`WorkstreamFlow.js`), the four sidebar tabs and the panel tabs. Section 3 lists what each screen asks of the worker, and which feature owns it.
*   **Layout:** milestone plan. Each feature still gets its own EGM-reviewed plan in `docs/plans/M2F<n>-<Name>.md`, as M1 did. Each feature plan cites the rows of section 3 it owns.

--------------------------------------------------------------------------------

## 1. Where M1 left us

M1 "Foundations" was due Dec 11 and was done on Dec 9. Everything below is on `main` (release 0.8.5).

| Feature | Shipped | What it gives M2 |
| --- | --- | --- |
| F1 Conductor rename | 0.6.0 | `~/.orca-conductor/`, `orca-conductor` CLI |
| F2 Run outcome, end time, archive | 0.7.0 worker, 0.7.5 UI | Every run says how it ended: the input to exit checks and rework limits |
| F3 Runs list across leads | 0.7.5 (#22) | `api.runs` / `orca-conductor runs` with filters and paging; runs already carry an `itemId` |
| F4 Factory settings file | 0.7.0 | `.conductor/factory.json`, but the schema is only `{ "version": 1 }` |
| F5 Work items and event log | 0.7.5 (#23) | Items with stage visits, the seven event kinds the design uses, read-only `items` / `events` commands. No writer yet. |

Shipped beyond the M1 scope:

1.  **F5.5 Conductor Plan Template** (an M2 feature) already shipped in 0.8.0 (#26): `start --plan`, `agent-team plan`, plan provenance and signals (the run report's "Plan and signals" panel), and the published [shared approval contract](./shared-approval-contract.md).
2.  **Reliability fixes** in 0.8.1 (#29): state kept across updates, leads end when their terminal closes, dependent tasks no longer stall, honest outcomes on close.
3.  **Panel work** in 0.8.2 to 0.8.4 (#31, #34, #35, #37): History tab with the Archived tag, ended sessions reachable, `start --plan` on marker-less leads, run-report fallback workspace, project scope with the All projects switch.
4.  **Leaving the fork** (#33) and **docs** in 0.8.5 (#38, #39).

## 2. Goal of M2

M2 builds the **worker side of the factory**: a generic workstream engine, intake, routing, gates and the approvals queue. It proves them with the **default presets** that ship with the plugin.

A workstream is any flow of blocks: team stages, decisions, approval gates, commands and ends, joined by yes, no, approved, changes and rework links. A project can have any number of them, each in its own `.conductor/workstreams/<name>.flow.json`. Development and Support are two preset flows that come with the plugin, as preset teams do today; a project uses them as they are, copies and edits them, or adds its own. The design's third preset, Docs, shows the same engine with a different shape.

The proof (owner decision, 2026-12-09: both presets):

1.  **Support:** a GitHub issue labelled `factory` is swept in, routed to Support, decided code or UI at the Route decision, triaged, fixed, passes the `e2e` command check, goes through QA and stops at the Release gate for Rohit.
2.  **Development:** a manual request is added, routed to Development, planned by `plan-review` with the EGM loop, passes the Plan check, stops at the Plan approval gate, is built after approval, passes the `unit` command check, goes through QA and stops at the Release gate.

Both stop at the Release gate (owner decision). The factory never merges or releases on its own (settled decision).

**Success criterion (owner, 2026-12-09):** the capabilities shown in the UI design are the judge. A feature is done when the design's screen for it could be drawn from what the worker serves and every action on it could be carried out, not when its plan's checklist is ticked.

The screens themselves (Factory board, sidebar tabs) stay in M3 and M4 as the roadmap says. M2 delivers everything they read and every action they call, through the worker API and `orca-conductor`, so M3 and M4 are UI work only.

## 3. What the designs ask for, screen by screen

Owner column: the M2 feature that builds it, or the later feature and milestone. **New** marks a concept the previous draft or the roadmap cards missed.

### 3.1 Header and status strip (every Factory tab)

| Concept | Owner |
| --- | --- |
| Factory per project: project chip (`orca-conductor`), "web · main · factory running" in the sidebar | F5.6 (items and settings carry the Orca project id) |
| Running / Paused badge, **Pause factory** / Resume: "Nothing new starts; running teams finish their stage." The intake sweep waits too. | **New**, F9 (guardrail; the roadmap had no owner) |
| "6 in flight", "6 of 6 slots" | Count: F8. The limit itself: F17 (M5) |
| "Waiting on you · N": plan gates, UI checks and escalations, the same count in the header, Overview and Approvals | F10 (`approvals` count API) |
| Credit-limit chip ("Haiku 5.5 limited · resets 15:00") | F16 (M5) |
| Strip: Intake (GitHub label · Manual), Automations, In flight, Shipped this week, Escalations | Counts from F5 events and items, served by F10's summary API; strip UI F12 (M4) |
| Item states with icons: ▶ working, ◷ waiting on checks, ! needs you, ▲ escalated, ✓ shipped | Already in `WorkItemStatus`; F8 and F9 set them |

### 3.2 Inbox (and sidebar Inbox)

| Concept | Owner |
| --- | --- |
| Add a request: title, details, kind, "Goes to" (a workstream stage, or "Conductor decides") | F6 (`intake add`) |
| Kind values: Feature, Bug, Chore on the board; Feature, Bug, Docs, Support on the sidebar | **New** mismatch. Decided: Feature, Bug, Chore; the sidebar design is updated in F11 |
| "Also open a GitHub issue": the request becomes issue #N with the `factory` label, so it keeps its history | **New**, F6 |
| GitHub issues list for the project's repository: filters Not in factory / In factory / All open, search, multi-select, "Send N to factory" adds the label | F6 (`intake issues`, `intake send`); list UI M3/M4 |
| "Waiting for the next sweep" list, "Run sweep now", "Intake sweep in 4 min", paused reason | F6 (`intake pending`, `intake sweep`) |
| Issue state "In factory · Triage" (the item's current stage) | F6 links issue to item; stage from F8 |
| Duplicate check ("Is this the same as #33?" with Not a duplicate / Same as #33, close it) | F22 (M6); M2 stores nothing for it |
| "Routed by Jev · 0.91" chips on issues | F22 (M6) |

### 3.3 Workstreams canvas (the core of M2)

| Concept | Owner |
| --- | --- |
| Workstream tabs, "+ New workstream", workstream name and colour, saved to `.conductor/workstreams/<name>.flow.json` | F5.6 schema; editor UI F13 (M4) |
| Block types: **Start** (intake, with a subtitle such as "GitHub issues · bug"), **Team stage**, **Decision**, **Approval gate**, **Command**, **End** ("Shipped", "Patch released") | F5.6 schema, F8 engine. Start and End are **new** |
| Team stage: stage name and number, team file, lead model shown, roles count, skills given to the stage, exit check, rework max (default 2) | F8 (skills per stage are passed in the brief; enforcement F19) |
| Exit check options: "checks pass" (code, no model), "team lead decides", "checks, then Jev", or a command from Settings › Commands | F8 for the first two and command; "then Jev" falls back while Jev is off (F22) |
| Decision: a question with a yes and a no link, tied to a decision point (Plan check, Docs check, Route) and decided by "Rules, then Jev" or the team lead | F8 with fallbacks (row below); Jev F22 |
| **Decision points without Jev**: each point has a fallback that applies while Jev is off: Inbox routing → you pick, Plan check → sent to you, Stage exit → team lead decides, Command check → sent to you, Stuck → escalate | **New**, F8. Without it, neither preset can pass its first decision in M2 |
| Approval gate: who ("You") and a timeout ("1 day"), with "approved" and "changes" links back to an earlier stage | F9. Timeout is **new**: it escalates, never approves |
| Command block, two modes: "Check: yes or no" (exit code decides) and "Run it, then go on"; on failure "Stop and tell me" or "Warn and go on"; a time limit after which the result counts as unclear | **New** for M2: F20 slice (section 4) |
| Links: yes/no dots on diamonds, rework loops "up to 2 rounds", a no branch may point back to an earlier stage | F5.6 schema, F8 engine, F9 counting |
| Cross-workstream hand-off: Triage sends a bug that is too big to Development › Planning | **New**, F8 (a link may target another workstream's block) |
| Flow checks shown in a problem list: "nothing leads here", "it leads nowhere", "pick a team", "pick a decision point", "pick a command", and no path reaches an End | **New**, F5.6 validator (the editor in F13 shows it) |
| Removing a block that holds items sends them back to the Inbox | **New**, F8 rule; UI F13 |
| Display mode: blocks glow with live items, "Running now" list, "1 item · needs you", per-workstream summary ("4 stages · 1 decision · 1 command · 2 gates · 3 items in flight") | Data from F8 (`api.workstreams` with live counts); UI F13 (M4) |
| Stage numbers along the flow (a, b on parallel branches); runs point at them | F5.6 schema field, F8 stores the stage id on the run |

### 3.4 The preset flows, block by block

From `WorkstreamFlow.js`. These ship as built-in flow files (F5.6) and must run in M2.

1.  **Development:** Intake (features and ideas) → Planning (`plan-review`, skills egm-draft, egm-review) → Plan check (decision "Is the plan complete?", point plancheck; gaps loop back to Planning) → Plan approval (gate; changes loop back) → Build (`plan-build`, skill codegraph) → Tests pass? (command check `unit`; rework back to Build) → QA (`qa-live`, skill orca-cli) → Release gate (changes back to QA) → Release (`release`, exit by command `release`) → Shipped.
2.  **Support:** Intake (GitHub issues · bug) → Route (decision "Which kind of bug is it?", code or UI) → Triage (`bug-triage`) → Fix (`bug-fix`) → e2e passes? (command check `e2e`; rework back to Fix) → QA (`qa-live`) → Release gate → Patch released. The UI branch goes Route → UI fix (`ui-polish`, skill impeccable) → QA.
3.  **Docs** (design example): Intake (docs label) → Write (`docs-write`) → Docs check → Review gate → Link check (command, run mode) → Published. Its flow file ships in M2 without running live.

What this means for M2, all **new**:

1.  The presets name **teams the repo doesn't have**: `plan-review`, `qa-live`, `release`, `bug-triage`, `bug-fix`, `ui-polish` (and `docs-write`). Today's team files are `plan-build`, `plan-build-omp`, `plan-draft`, `ship` and `ui-build`. The design's team texts give each one's goal, roles and instructions (for example bug-triage: "Find the cause and the size of the reported bug. Do not fix it."). F5.7 adds them as preset teams.
2.  The presets name **commands** (`unit`, `e2e`, `release`, `links`) that only exist once Settings › Commands exists, which the roadmap puts in F20 (M6). M2 pulls in the minimal part (section 4).
3.  The Route decision in Support needs a **rule** (for example: label `ui` or files under `src/ui/` → UI), and its fallback when no rule decides.

### 3.5 Approvals (and sidebar Approvals)

| Concept | Owner |
| --- | --- |
| One queue of everything waiting on a decision, oldest first; sidebar filters All, Plans, UI, Escalations | F10 |
| Card kinds: **Brief to confirm** (one-off run, "Confirm and start"), **Plan gate**, **UI check**, **Escalation**, Release gate | F10 (brief and plan gate and escalation in M2; UI check cards come with evidence in F21, M6) |
| Each card: kind, workstream › stage, item, "waiting 2 h", what happened, links (Open plan, Open run, Open run report) | F10 (card data), F9 (why text) |
| Actions: Approve, Send back (with a note), Take over ("stops the run and gives you its worktree"), Retry, Retry on another model | F10. Retry on another model needs fallback chains (F16, M5); M2 retries on the same model |
| Retry past the limit: "Retry limit: 2 rounds, both used. Retry adds a third round", run header "Round 3, one past the limit" | **New**, F9 |
| Undo for your own last action ("apLastMsg · Undo") | **New**, F10: undo until the next block starts |
| "Coming up": items that will reach you later ("Merge and release: #36, reaches you after QA") | **New**, F10 (computed from the flow ahead of each item) |
| "Decided by Jev" list with Undo for 24 h | F22 (M6) |
| Right column: plans team leads approve inside runs (member plan approval, existing) | Existing data; F10 includes it in the queue API |
| Approvals bound to exact plan bytes, single use, fail closed | F7.5 (the approval contract) |

### 3.6 Runs, run report, Archive

| Concept | Owner |
| --- | --- |
| Run linked to its item and stage: "Work item #46", "Where: Support › QA →", "Round 2 of 2" ("Each stage may try twice; the retry limit is set per stage") | F8 records item, workstream, block and round on the run; UI F11/F12 |
| One-off runs outside any workstream ("Start a run": does not count toward items in flight) | Existing start path; F8 marks factory runs so one-offs are told apart |
| Run status "waiting on checks" (PR checks running) | F8 (`pr-open-checks-pass` exit check) |
| Answer a member's question from the run report ("ui 2 asks… Send to ui 2") | Existing `say`; UI M3/M4 |
| Run command, Open worktree, Stop | Run command F20 (M6); the others exist |
| Runs list shows live runs and those ended in the last day; Archive keeps the rest, searchable, grouped by work item, with retention ("always keep at least", runs linked to an open item never removed), Export, Start follow-up run | F12 and F15 (M4). One M2 rule: **runs linked to an open item are never archived away**, F8 (**new**) |

### 3.7 Activity

| Concept | Owner |
| --- | --- |
| Factory events by kind (Conductor, Decision, Command, Automation, GitHub, Team, You), filter by item, Today and Earlier | Storage exists (F5). M2 features must **write** them (**new** checklist, section 4.9) |
| Hand-offs inside one run | Existing trace |

### 3.8 Settings (`.conductor/factory.json`, "Changes apply at once")

| Section | M2 part | Later |
| --- | --- | --- |
| Automations: Intake sweep (every 5 min, an agent at low effort), GitHub label trigger (`github.labeled label=factory`, Orca bot, agent-backed: see errata 18), Stall watch, Stage hand-off (`ci_passed, pr_merged`, agent-backed, unverified: see errata 18), Daily digest; each with a precheck; the sweep's precheck is `orca-conductor factory pending` | Sweep, label trigger and stage hand-off: F6 and F8, depending on S0. The `factory pending` precheck command: F6 (**new**) | Stall watch, quiet hours F17; digest F18 |
| Intake: GitHub on/off with label and repository, Manual on/off, routing rules table (When, Goes to, First stage), Manual request → Conductor decides | F6 and F7 | Jev routing F22 |
| Gates and guardrails: Plan approval on/off, Merge and release always on, Rework limit per stage (1 to 5, default 2), Escalate after (4 h), One item per worktree always on; "three limits, first wins: stall watch after 2 nudges, rework limit, time in one stage" | F9 (stall-watch limit waits for F17) | |
| Commands | Minimal list, section 4 | Full section F20 |
| Capacity and hosts: items in flight, per workstream caps, team runs host (Ubuntu server), conductor host (this Mac: "routing, reviews, gates and the final test stay here") | At most one item per workstream at a time in M2. All runs on the Mac (owner decision). | F17; the design's host choice (Ubuntu server) is dropped for now |
| Agents, fallback chains, limit phrases | | F16 (M5) |
| Skills, UI testing | | F19, F21 |
| Decisions (Jev modes, thresholds, fallbacks, API key in keychain) | The fallback column only (section 3.3) | F22 (M6) |
| Notifications (gate waits, escalation also comments on the issue, ships, credits, quiet hours) | | F18 (M5) |
| Archive retention | | F15 |

### 3.9 Teams tab, Overview, sidebar Overview and Runs

These are M3 and M4 screens; M2 only has to feed them.

1.  Teams tab: team list with "Used by Development › Build" or "Not used by any stage", wizard, roles and candidates, "Starts when" conditions, skills and MCP "Only these". M2 adds `api.workstreams` so a team can show which stages use it (**new**); the rest is F13.5, F14 and F19.
2.  Overview: factory flow (GitHub intake, Manual intake, Conductor, You, Orca automation, teams grouped by workstream), "routed today", "hand-offs today", "Retry limit 2 rounds", Telegram (v2). Counts come from events; UI F12.
3.  Sidebar Overview and Runs: Start a run card, "Adopt agents", factory runs vs all runs. UI F11.

## 4. Work breakdown

One spike, three prep features, the five roadmap features, and one slice pulled forward from F20.

### S0. Spike: automations and remote (Dec 10)

1.  R5: can the worker run `orca automations create` itself? If not, F6 prints the commands and the owner creates the automations once.
2.  Can an automation's agent (or an Orca bot with no agent) call `orca-conductor intake sweep` and `orca-conductor factory pending`?
3.  Does `github.labeled label=factory` fire for this repo with the Orca GitHub app, and do `ci_passed` / `pr_merged` fire for PRs the factory opens?
Everything runs on the Mac (owner decision, 2026-12-09): no remote host is checked.

Output: `docs/plans/M2S0-AutomationsSpike.findings.md` (the spike's plan is `M2S0-AutomationsSpike.md`).

### F5.6. Factory contracts (Dec 10–11)

1.  `projectId` and `workspaceId` on `WorkItem`; old items load with `null`.
2.  `factory.json` v1 sections, all optional with defaults: `paused`, `intake` (github on/off, label, repository, manual on/off), `routing` (rules: when label/kind, goes to workstream, first block), `gates` (plan approval on/off, rework limit, escalate after), `decisions` (per point: fallback; Jev mode stays off until F22), `commands` (section 4, F20 slice).
3.  Flow file schema `.conductor/workstreams/<name>.flow.json`: name, colour, blocks (start, team, decision, gate, command, end) with id, stage number and settings; links (next, yes, no, approved, changes, rework with a max; target may be `<workstream>/<block>`).
4.  Flow validator with the design's problem list (section 3.3).
5.  Built-in flow presets Development and Support (section 3.4), copyable into a project.
6.  Authoritative settings and flows come from the project root checkout, not the stage worktree (revises an F4 decision; owner decision).
7.  Worker-side writers for items and events behind `work.lock`.

### F5.7. Preset team pack (Dec 11–12, parallel)

Preset teams the flows name: `plan-review`, `qa-live`, `release` (from today's `ship`), `bug-triage`, `bug-fix`, `ui-polish`, with the goals, roles and instructions written in the design. `plan-build` exists. Validated by the existing Zod team schema.

### F6. Intake: manual and GitHub label (Dec 11–13)

1.  `orca-conductor intake add` (title, details, kind, goes to, `--open-issue`).
2.  `intake issues` (the repository's open issues, not in / in factory), `intake send <n…>` (adds the label).
3.  `intake pending` and `factory pending` (exit 0 when there is work: the automation precheck), `intake sweep` (claims labelled issues and manual requests, creates items with the Orca project id). F6 lands the claims with autonomous sweeping off; F7 wires routing into the sweep and switches the recurring sweep on (M2F6 G3).
4.  Automations for the sweep and the label trigger, created by the worker or printed for the owner (S0).
5.  Events: `github` labeled, `automation` sweep ran, `you` added a request.

### F7. Routing rules (Dec 12–13)

1.  Rules from `routing`; defaults: label `bug` → Support, `feature`/`enhancement` → Development, `documentation` → Docs if present.
2.  "Goes to" from a manual request wins; "Conductor decides" uses the Inbox routing fallback while Jev is off (you pick: the item waits as `needs`).
3.  No project: `escalated` with a reason. No rule: the item waits as `needs` and you pick (the Inbox routing fallback, `decisions.route.fallback`, default "you pick"). Event `conductor` routed.

### F7.5. Approval records (Dec 11–14, parallel)

The [shared approval contract](./shared-approval-contract.md): record store, grant from the panel or `orca-conductor approve` in the owner's shell and never from `agent-team`, single use, fail closed, audit events. Pre-approved start for a plan (digest bound) and for a stage brief (bound to item id plus brief digest).

### F8. Workstream engine and exit checks (Dec 13–15)

1.  Walks any flow: start → blocks → end, by block type, never by workstream name.
2.  Team stage: one worktree per item, brief from the item and the previous stage's result, skills named in the brief, pre-approved start, run records item, workstream, block, round, `projectId`, `workspaceId`.
3.  Exit checks: checks pass, team lead decides, command, PR open and checks pass (status "waiting on checks"); stage hand-off on `ci_passed` / `pr_merged` events where S0 allows, else on the liveness pass.
4.  Decision blocks: rule first, then the point's fallback (section 3.3).
5.  Cross-workstream links; removing a block sends its items to the Inbox; runs linked to an open item are not archived away.
6.  `api.workstreams` (flows with live counts per block, teams used by which stage).
7.  Events: `conductor` stage started / moved / shipped, `team` finished.

### F20 slice. Commands, minimal (Dec 14–15, inside F8)

`commands` in `factory.json`: name, terminal line, time limit, pass by exit code. Runs in the item's worktree in a new Orca terminal (risk R1 answer). Both block modes (check, run) and both failure modes (stop and tell you, warn and go on). Event `command` with exit code and duration. Out: the Run command button, "Jev reads the output", "script writes a result file", the Settings screen (F20, M6).

### F9. Gates, rework limit, escalation, pause (Dec 14–15)

1.  Gates: Plan approval (can be switched off), Release gate (always on), per-gate timeout: when it runs out the item escalates and stays at the gate; nothing is approved by time.
2.  Rework limit (default 2, 1 to 5; link `max`, else block `reworkMax`, else `gates.reworkLimit`: see M2F5.6 "The rework rule"), counted as tries of the target team block; past it the item escalates; "Retry" adds one round past the limit and says so.
3.  Escalate after N hours in one stage, on the liveness pass.
4.  Pause and resume the factory.
5.  Events: gate waiting, approved, sent back, escalated, all with item id and project id.

### F10. Unified Approvals queue (Dec 15–16)

`api.approvals` and `orca-conductor approvals`: kinds brief, plan gate, release gate, escalation, member plan; oldest first; counts for the header; Coming up; actions approve, send back with a note, take over, retry. Filtered by the focused project, honouring All projects. UI in F11 (M3).

### M2 exit (Dec 16)

Section 2's two items, run for real on this repo, with run reports, item history and event log as evidence.

## 5. Order and dependencies

```mermaid
flowchart LR
  S0[S0 spike<br/>Dec 10] --> F6
  F56[F5.6 contracts<br/>Dec 10-11] --> F6[F6 intake<br/>Dec 11-13]
  F56 --> F57[F5.7 preset teams<br/>Dec 11-12]
  F6 --> F7[F7 routing<br/>Dec 12-13]
  F56 --> F75[F7.5 approvals<br/>Dec 11-14]
  F7 --> F8[F8 engine + commands<br/>Dec 13-15]
  F57 --> F8
  F75 --> F8
  F8 --> F9[F9 gates, pause<br/>Dec 14-15]
  F9 --> F10[F10 queue<br/>Dec 15-16]
  F10 --> X[Both presets live<br/>Dec 16]
```

Three lanes after F5.6: intake and routing, approval records, and preset teams. They meet at F8.

## 6. Risks

1.  **Scope grew with the design walk-through**: preset teams, a commands slice, decision fallbacks, Start/End blocks, cross-workstream links and pause were not in the roadmap's M2 cards. The owner keeps Dec 16 and absorbs it (M1 finished about 36 hours early). If something has to give, F10's Coming up list and Undo are the first to move to M3.
2.  **R5** decides whether automations are created by the worker or once by hand.
3.  **R1** (no plugin API for quick commands): the commands slice uses its own list and a new Orca terminal, as the risks board suggests.
4.  **Approval spoofing**: members run as the same OS user, so F7.5 must show agents can't reach the grant path. The owner boundary is Conductor's own panel channel (errata 11); a process that drives the Orca UI as the owner, or a compromised host, is the accepted residual risk.
5.  **Hardening load**: the EGM rounds added durability work to every plan (errata 15). Build the must-haves first; the hardening list moves to an M2.5 slice if Dec 16 is at risk.

## 7. Decisions and open questions

Decided by Rohit on 2026-12-09:

1.  Workstreams are generic; Development and Support are default presets. Both run a real item in M2.
2.  Everything runs on the Mac. The Ubuntu server is out of execution for now.
3.  The M2 timeline stays at Dec 16; new scope fits inside it.

Accepted by Rohit on 2026-12-09 as recommended:

4.  The pilot items stop at the Release gate.
5.  Routing, flows and gates are read from the project root checkout, not the stage worktree (changes an F4 rule).
6.  A gate timeout escalates the item, which stays at the gate; nothing is approved by time.
7.  Item kinds are Feature, Bug, Chore; the workstream choice covers Docs and Support.
8.  The Docs preset's flow file ships in M2 without running live.
9.  Your own approvals can be undone until the next block starts, then they are final.
10. A grant from the panel or from `orca-conductor approve` in your shell counts; `agent-team` can never grant.

No questions are open. Each feature plan raises its own.

## 8. Errata (2026-12-09, from the Opus review of the feature-plan drafts)

The feature plans in `docs/plans/M2*.md` refine this plan. Where they differ, they win, and the differences are:

1.  **Paths:** `.conductor/` replaces every `.agents/` path above (0.9.0, `AGENTS.md` "Project folder layout"). The sections were edited in place; the history is in git.
2.  **S0 output** is `M2S0-AutomationsSpike.findings.md`.
3.  **F7, no rule matched:** `needs`, not `escalated` (section 4, F7 item 3 corrected).
4.  **Rework limit:** counted per item as tries of the target team block, not per link alone; limit 2 means two tries; the owner's Retry adds one (M2F5.6 "The rework rule").
5.  **Stage starts** need no owner approval. The worker holds each stage's brief; the owner's approval records exist only at the Plan approval and Release gates (approval contract amended with the `gate` and `brief` kinds). Section 4 F7.5 and F8 read accordingly.
6.  **Pause state** lives in `~/.orca-conductor/factory-state.json`, not in `factory.json` (M2F5.6).
7.  **Release gate:** Approve means the owner released it and ends the item as shipped; Development's Release stage runs only when `gates.runReleaseStage` is true (default false).
8.  **Waiting on you** counts briefs and release gates as well as plan gates (M2F10); the design's header text needs updating in F11.
9.  **Header strip counts** come from `api.factorySummary` in F10, and the run report's factory line ("Where", "Round n of m", "waiting on checks") from F8's `RunView` fields.
10. **F5.7** ships eight preset teams, including a generic `plan-build` and `docs-write`.

Added 2026-12-09 after the EGM rounds and the final Opus review:

11. **Owner boundary (owner decision):** an owner action counts when it arrives through `orca.panels.handle` from Conductor's own panel contribution (`caller.contributionId`), or as a CLI redemption of a code shown only there (M2F7.5 Decision 3). Orca 1.4.291 offers no host-authenticated owner signal (M2S0 "Mac SDK observation"), and M2 does not wait for one. The Development pilot is not blocked on it.
12. **Retry:** an accepted Retry authorizes exactly one start past the limit; it never raises the limit. Views serve the base `limit` and an `extra` count, and the header reads "Round 3, one past the limit", "Round 4, two past the limit" (M2F5.6 "The rework rule", M2F9 `roundLabel`).
13. **Live exit evidence:** the Support item's intake uses an owner-triggered sweep, plus one observed recurring firing if S0 shows the automation works. Unattended processing over repeated firings is recorded after M2 and is not an exit gate (M2F6).
14. **Planning composition** (the Planning brief carries the resolved Build team and roles) moved from F5.7 to F8; F5.7 keeps the preset and importer coverage. F6 prepares intake claims and F7 switches the recurring sweep on (section 4 F6 item 3).
15. **M2 must-have versus hardening.** Must-have for Dec 16: atomic item and flow writes under the work lock; one event per state change; stale-revision refusal on every owner action; the owner boundary (errata 11); single-use approval records; the one rework rule; pause holding new starts. Hardening, built after the must-haves and moved to an M2.5 slice if Dec 16 is at risk: outbox replay across every crash boundary (`appendOnce` recovery tests in F6, F7, F7.5, F9, F10); remote issue-create reconciliation after an ambiguous response (F6); the immutable full-payload CLI challenge beyond request id and code (F10, F7.5 Terminal grant flow); capacity-cycle detection for cross-workstream hand-offs (F5.6); resumable Take over cleanup across restarts (F10). Each plan's tasks stay as written; the order is must-haves first.
16. **Hand-offs to M3 and M4:** the M2-1 to M2-34 items from the M3 and M4 reviews are applied in the feature plans (types and fields in F5.6, F6, F7, F7.5, F8, F9, F10; owners and later readers named). States M2 adds that no board draws yet (the Inbox "blocked" group, the approval-missing Plan card, the narrower "Waiting on you") are listed in M2F6 and M2F10 for M3 to draw.
17. **Added for M5 (2026-12-10):** Stall watch and Daily digest run in the worker, not as Orca automations (M5 decision 2), so section 3.8 needs no host automation for them.

18. **S0 result and shipping status (2026-12-11):** The spike (`M2S0-AutomationsSpike.findings.md`) found no command-only automation: a bot automation always runs the bot's own agent, so "no agent" in sections 3.8 rows 2 and 4 reads "agent-backed". The `github.labeled`, `ci_passed` and `pr_merged` rules were refused because the only bot has no GitHub connector, and the repository runs no CI, so these three triggers are `not tested`. The worker cannot create automations itself (R5): F6 prints the specifications (`intake automations`) and the owner creates them once. F8 hand-off therefore uses the engine tick and the liveness pass, not events. F5.7, F6 and F7.5 shipped in 0.9.3; F7, F8, F9 and F10 in 0.10.0 (PRs #126, #127, #128, #131, #132).
