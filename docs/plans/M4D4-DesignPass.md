# M4 D4: Design pass on the Factory board
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/ui-build.team.json

## Goal

G1: `Factory.dc.html` and `app.tsx` draw nothing that M4 does not build: every element the umbrella (section 3) gives to F16 to F22, to v2 or to "dropped" is removed from the board, and a `boardHidden` note in `canvas.json` lists each one with its owner and milestone.
G2: The words match what ships: Where on Start a run is the Mac choices (Here, New worktree) with no Ubuntu host anywhere; Goes to says "Conductor decides" with the help line "Rules decide when one matches; otherwise you pick."; the gate block says "Escalate after"; Retry has no model name; no Telegram node; no cost or token figure; kinds stay Feature, Bug, Chore.
G3: The Workstreams canvas shows what F13 will build: Done when offers Checks pass, PR checks, Command and Team lead; a decision block has a decision point and its fallback; a command block runs a terminal command and passes by exit code; no Jev text, tone or option.
G4: The Teams tab shows what F14 will build: no Plan with AI, no Enhance with AI, no fallback model, no UI testing switch or step; "Starts when: a condition holds" is checked by a command, then the team lead; Skills and MCP server switches stay, with warnings only for agents that cannot use a server.
G5: Settings lists only the five sections M4 builds (Automations, Intake, Gates and guardrails, Decisions in its off state with a fallback per point, Archive without evidence deletion or repository summaries), and every "Settings ›" link points at one of them.
G6: Archive draws only what the worker records: no cost, tokens or cost sort, no screenshot export, no Jev or UI-check rows, and "Brief against result" ticks only where the lead recorded a verdict.
G7: One PR changes `Factory.dc.html`, `app.tsx`, the rebuilt `WorkstreamFlow.js`, the test pages and `canvas.json`; the ui-verifier has compared every tab with the pre-D4 board, and `rg -i "jev|ubuntu|telegram"` finds nothing in the three source files.

## Overview

Roadmap context: D4, milestone M4 "Full board". Part of [M4: Full board](./M4-FullBoard.md) section 4 "D4. Design pass", decision 4 (one design pass instead of each feature editing the 480 KB board), section 5 collision point 5 (`Factory.dc.html` and `app.tsx`: M3 makes small fixes first, M4 changes them here, feature plans add states only) and section 3 (the owner column names every hidden item; this plan turns that column into edits). It also carries the umbrella's section 2 rows "F5.6 Q7, M3 section 2" ("Escalate after", assigned to D4 and F13.2) and the "Mac only" rule from [M2](./M2-FirstItemShips.md) decision 2 (section 7, errata 2: everything runs on the Mac). Depends on: the M3 canvas edits ([M3F11.1](./M3F11.1-SidebarShellRuns.md) creates the `sfHidden` note whose format `boardHidden` copies; [M3F11.2](./M3F11.2-ApprovalsTab.md) changes the Approvals sentence on `Factory.dc.html`; [M3F11.5](./M3F11.5-RunReportFactoryLine.md) task 1 changes the Runs status colour on `Factory.dc.html`), which must merge first. It takes its copy and shapes from [M2F5.6](./M2F5.6-FactoryContracts.md) (block fields, exit values `checks`, `checks-then-jev`, `lead`, `command`, `pr-checks`, the decision points with their fallbacks, the commands slice, gate `timeoutHours`), [M2F7](./M2F7-RoutingRules.md) (the "Conductor decides" help line, Requirement 11), [M2F8](./M2F8-WorkstreamEngine.md) (exit evaluation, "waiting on checks" for `pr-checks`), [M2F9](./M2F9-GatesAndPause.md) (a gate timeout escalates and never approves; "Escalate after") and [M2F6](./M2F6-Intake.md) and [M2S0](./M2S0-AutomationsSpike.md) (which automations exist in M2). Siblings: F12.1 to F12.6, F13.1, F13.2, F14.1, F14.2, F15.1 and F15.2 start from the board this plan leaves; each adds only its new states.

Hidden, not faked: this plan is where the hiding happens. The board is the design the owner judges by, so after D4 it shows only what M4 builds, as the M3 sidebar boards already do ("a sidebar board shows only what ships", M3F11.1). The pre-D4 board stays in git; `boardHidden` names its commit so F16 to F22 can restore their part from it. One exception is kept on purpose: the UI check card on Approvals stays drawn from fixtures, as the umbrella (section 3.4) says "fixtures only until F21"; Q2 asks whether to keep it.

Today the board is one 482 KB file (`docs/designs/project/Factory.dc.html`, 2070 lines; a design-canvas `<x-dc>` template with `<sc-if>`/`<sc-for>`, one `DCLogic` class at line 1126) plus the React parts in `docs/designs/src/wsflow/app.tsx` (1579 lines, 218 KB: Workstreams canvas, Teams, Archive, Settings › Commands, UI testing and Archive) that `build.mjs` bundles into `docs/designs/project/WorkstreamFlow.js` (a copy goes to the git-ignored `src/wsflow/test/`). `Jev` occurs 66 times in the board and 48 in `app.tsx`; `Ubuntu` 10 and 8; `Telegram` 2; `Remind you after` once (`app.tsx:915`); `Plan with AI` twice (`app.tsx:446, 454`); `Enhance with AI` twice (`app.tsx:688, 699`). Line numbers below are of main on 2026-12-09 and drift after M3's edits: search by the quoted string. `canvas.json` has the notes `panelTitle`, `panelNote`, `factoryNote`, `sfTitle`, `sfWidth`, `rmTitle`, `rmDash`, `outcomeNote` (M3 adds `sfHidden`). Current main code the board is measured against: the Start tab's Where is a two-way switch, Here or New worktree (`src/ui/panel/start.tsx:91`); the panel has four tabs (`src/ui/panel.tsx:17`); `customEditors` has `team` and `run` (`orca-plugin.json:43`). Nothing under `src/` changes in D4.

Screens (design boards, read in detail; the "what changes" half of each line is the edit checklist in Design):

1. `Factory.dc.html` header and strip (`:556-570`): "Software factory", chips "orca-conductor", `{{ runLabel }}` (Running or Paused), "6 in flight", "Haiku 5.5 limited · resets 15:00 →" (`:557`); status text, error label, "Pause factory" / "Resume factory" (30 px, green when paused), "Waiting on you · N" (amber when above 0), Refresh; tabs Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings; the paused strip "Factory paused." / "Nothing new starts; running teams finish their stage." / "Resume"; strip tiles Intake "GitHub label · Manual", Automations (`{{ autoStrip }}`), In flight "6 of 6 slots", Shipped this week "1 item · v0.5.16", Escalations.
2. `Factory.dc.html` Overview (`:572-735`): dismissible intro, "Factory flow" diagram (nodes GitHub intake "3 issues today", Manual intake "1 request today", Conductor "2 items routed today, 14 hand-offs", "Retry limit 2 rounds", "Merge, release: your gate", You, Orca automation "every 5 min", "Sweeps intake, nudges teams", Telegram "Planned · v2", team cards plan-review, plan-build, bug-triage, bug-fix "waiting on checks", qa-live, release "idle"), the state legend (`:1115-1119`) and the "Conductor ⇄ Jev · last round trips" popover (`:672-681`).
3. `Factory.dc.html` Inbox (`:858-900`): "Add a request" (Title, Details, Kind Feature/Bug/Chore, Goes to, "Also open a GitHub issue", "Add to factory"), "Waiting for the next sweep", "GitHub issues" (`Interstellar-code/orca-conductor`, filters Not in factory / In factory / All open, rows with label chip and state, "Open on GitHub", "Send N to factory"), the sweep chip and "Run sweep now", the duplicate row "Is this the same as #33?".
4. `Factory.dc.html` Approvals (`:902-950`): four stat tiles, "Waiting on you" cards (UI check #52, Plan gate #53, Escalation #46), the undo bar, "Decided by Jev · showing 2 of 29", "Coming up · 1" with "See all →", and the right column "Plans the team lead approves, not you" with its run picker and T2 to T4 plan cards.
5. `Factory.dc.html` Runs (`:745-855`): list with filters and "+ Start a run", the run report embed (Data flow, Brief, Task board, Team board, File claims, Plan and signals), "▷ Run command", "Open worktree", Stop, "Answer ui 2 →", and the Start a run modal (Team files, Presets, "What should the team do?", Where, Branch, Language, Mode).
6. `Factory.dc.html` Activity (`:951-982`): kind filters All, Conductor, Decisions, Commands, Automations, GitHub, Team, You; Today and Earlier rows (data in `actAll`, `:1318`); "Hand-offs in a run".
7. `Factory.dc.html` Settings (`:982-1110`): thirteen sections in three groups (Factory: Automations, Intake, Capacity and hosts, Notifications, Archive; Agents and tools: Agents, Skills, Commands, UI testing; Safety: Gates and guardrails, Decisions), "Changes apply at once", "Open factory.json", the Jev API modal (`:1078-1087`).
8. `app.tsx` Workstreams (`:136-221, 873-935, 958-1123`): the three preset flows, the five-item palette (Team stage, Decision, Approval gate, Command, End), the block panel (`Inspector`), problem list, minimap.
9. `app.tsx` Teams (`:415-826`): team list with "+ New team" and "✦ Plan with AI", read-only team page, six-step wizard plus "UI testing", role panel (agent, model, effort, opens as, Fallback model, Skills, MCP servers, UI testing, folders, Starts when, instructions with "Enhance with AI").
10. `app.tsx` Archive (`:1325-1540`) and Settings › Archive (`:1551-1565`): search, sort (Newest, Oldest, "Highest cost first"), rows with outcome chip, cost and tokens, run header with Export menu, What happened, Journey, Brief against result, tabs Members, Tasks, Decisions and checks, Changes, Timeline.
11. `canvas.json` page `factory`: note `factoryNote` (x 1480, y 0, w 340) says "eight tabs", "a planned Telegram channel" and lists nine Settings sections.

## Requirements

1. Every item in the Design checklists (B, O, I, A, R, V, S on the board; W, T, X in `app.tsx`) is done or listed in the task report as kept with its reason. An item is done when the strings named in it no longer occur in `Factory.dc.html`, `app.tsx` or the built `WorkstreamFlow.js`, with the template block and the script values it used removed together (no `{{ binding }}` left without a value, no value without a binding).
2. `rg -ni "jev" docs/designs/project/Factory.dc.html docs/designs/src/wsflow/app.tsx docs/designs/project/WorkstreamFlow.js` finds nothing (identifiers included: `C.jev`, `exitBy: "jev"`, `jevOn`, the `jev` skill). `rg -n "Ubuntu|Telegram|Remind you after|Plan with AI|Enhance with AI|Retry on Opus|of 6 slots|Highest cost" ` over the same files finds nothing. Allowed matches of `cost` are the sample work item #31 "Show the cost per member in the run report" and its criteria; of `credits`, the decision point name "Stuck or out of credits" (F5.6 keeps that name).
3. `canvas.json` parses, `noteOrder` lists the new note, `boardHidden` is on page `factory` clear of `factoryNote` and names the pre-D4 commit; `factoryNote` describes nine tabs, no Telegram channel and the five Settings sections.
4. The board script still parses (`node --check` on the extracted `data-dc-script` block) and the board loads with no console error; the React parts load in the test pages with `err:[]`.
5. `WorkstreamFlow.js` is produced only by `node build.mjs` from `app.tsx`; no hand edit.
6. Copy follows the plans: "Conductor decides" help line (M2F7 Requirement 11), "Escalate after" with "never approves" (M2F9 Requirement 2), exit values and PR checks wording (M2F5.6, M2F8 Requirement 6), decision fallbacks as F5.6 names them ("You pick in the Inbox", "Sent to you", "Team lead decides", "Hold the item for you", "Escalate to you").
7. Only the three tabs' sample story changes where an edit forces it (the UI check, credits and Jev rows); no new items are invented and no item number is renumbered (polish round 2 owns the sample-data story, Q5).
8. The README's three embedded Factory images are re-captured from the changed board, or listed as stale in the report when the board does not render in the emulator.

## Decisions

1. D4 removes hidden items from the board instead of dimming them or putting them behind a switch. The pre-D4 commit holds the full design. (applies to: 1)
2. One `boardHidden` note, in the format of `sfHidden`: one line per group, each ending with owner and milestone. A later feature deletes its line when it adds its states. (applies to: 10)
3. Where the umbrella changes wording, the plan copy wins and is typed here exactly (checklists below). Where the umbrella is silent, the M2 plan's wording is used. (applies to: 3, 7)
4. Decision points keep their names and fallbacks from F5.6; the board loses the mode, threshold ("Sure at"), "Decided by" and advisory points. Settings › Decisions shows the fallback per point and nothing else, under the existing "Decisions are off" card. (applies to: 5, 6)
5. Done when gains "PR checks" because F5.6 and F8 have `exit.by: pr-checks` ("PR open and checks pass", item shows "waiting on checks") and the board has no way to pick it. A stage whose design exit was "Checks, then Jev" is drawn as "Team lead decides", which is what F8 does while Jev is off (the Stage exit fallback is `team-lead`). Q3 and Q4. (applies to: 6)
6. Command blocks and pickers offer terminal commands only, passing by exit code, with a timeout in minutes: the M2 slice (F5.6: `name`, `line`, `timeoutMinutes`, `scope`). Commands are defined in `.conductor/factory.json` until F20 adds Settings › Commands; the board says so once, in the picker. (applies to: 6)
7. Settings › Skills, Commands, UI testing, Agents, Capacity and hosts, Notifications and the Jev API sheet are removed from the board with their section bodies, scripts and the links that pointed at them. Embedded React roots for Commands and UI testing leave `app.tsx`; the `Cmds` list stays as the data behind the pickers. (applies to: 5, 8)
8. Nothing is renumbered or re-told: item numbers, run ids, times and names in the sample data stay as they are, except where a row exists only to show a hidden item (Jev, credits, stall watch), which is deleted. (applies to: 3, 4)
9. D4 does not touch the four sidebar boards, `DesignSystem.dc.html` (it keeps the Jev colour token for M6), `RoadmapFeatures.dc.html` or the run report components. (applies to: 10)
10. Verification is by text scans, the test pages and the artifact emulator; the owner publishes to the canvas (`9dydTmQvnSth7KsutUMV93`, `publish_files` mode "patch" with `project/Factory.dc.html`, `project/WorkstreamFlow.js` and `project/canvas.json`) after the PR is reviewed. (applies to: 11)

## Design

### Checklist B, header, strip, navigation (applies to: 2)

Each row: id, where, what is removed or changed, to what. "Keep" rows are checked and left alone.

| id | Where | Change |
| --- | --- | --- |
| B1 | `:557` chip "Haiku 5.5 limited · resets 15:00 →" and `goHaiku` in `nav()` (`:1838`) | Remove (F16). Keep "6 in flight". |
| B2 | `:568` strip tile In flight "6 of 6 slots" | "6 items" (slots are F17). |
| B3 | `autoStrip` in `overview()` ("2 on · last check 1 min ago", `:2036`) | "3 on · last check 1 min ago" (Intake sweep, GitHub label trigger, Stage hand-off). |
| B4 | Pause toggle, paused strip, "Waiting on you · N", Refresh, status text, error label, nine tabs | Keep. `waitCount` stays 3 while the UI check card stays (Q2). |

### Checklist O, Overview (applies to: 2)

| id | Where | Change |
| --- | --- | --- |
| O1 | `:704` Telegram node (aria "Telegram (planned)", "Planned · v2", "One topic per work item", "Gates and replies by phone") and the edge labelled "topics" (`:659`) | Remove node and edge (v2). |
| O2 | `:667-668` edge labels "ask", "answer + how sure"; `:670` decision badge (aria `decIconLabel`); `:672-681` popover "Conductor ⇄ Jev · last round trips" with "Today: 29 decided · 7 advice only · 3 sent to you", "Decision settings →", "All in Activity →"; `decOpen`, `decLive`, `decIconBadge`, `d.q/d.a/d.at/d.out` in `decisions()` | Remove (F22). No path or arrow may end at a removed node. |
| O3 | `:703` Orca automation "Sweeps intake, nudges teams" | "Sweeps intake" (nudges wait for F17, umbrella 3.2). Keep "every 5 min" and `autoNote`. |
| O4 | Conductor counts, "Retry limit 2 rounds", "Merge, release: your gate", team cards, qa-live state, legend `:1115-1119`, intro `:574`, `ovTipOn` | Keep. |

### Checklist I, Inbox (applies to: 3)

| id | Where | Change |
| --- | --- | --- |
| I1 | `:870` option "Conductor decides (Jev)" | "Conductor decides". |
| I2 | `routeHelp` (`:1291`) "Jev routes it when at least … sure; otherwise you pick." | "Rules decide when one matches; otherwise you pick." |
| I3 | `DEC` map (`:1261`), row chip (`dec`, `decStyle`), explanation (`why`, `whyStyle`) for #46, #43, #40, #47 | Remove all four; rows keep label chip and "In factory · Triage" style states. The `live` flag in `inbox()` (`:1234`) goes. |
| I4 | `:893` duplicate row "Is this the same as #33?" with "Not a duplicate" and "Same as #33, close it"; `dup47`, `dupSame`, `dupNot`, `dupGo33`, `dupStyle` | Remove (F22). |
| I5 | Kind buttons Feature, Bug, Chore (`:869`, `:1229`, `:1293-1295`) | Keep: already matches. Verify, no edit. |
| I6 | "Open on GitHub" (`:897`), sweep chip, "Run sweep now", paused reason, filters | Keep. |

### Checklist A, Approvals (applies to: 3)

| id | Where | Change |
| --- | --- | --- |
| A1 | UI check card #52 (`:913-918`) | Keep the card (Q2). Remove the Jev headline `uiJevHead` (`:917`, `:2022`) and the "Decision point: UI check …" sentence; the card ends with the evidence line and the three buttons. |
| A2 | Plan gate #53 (`:926`) "Jev advises: approve · 0.82" box | Remove (F22). |
| A3 | Escalation #46 (`:935-937`, `escJevNote` `:2023`) | Remove "Jev advises: one more round on Claude · Opus 5.5 · 0.64". Sentence: "Retry limit: 2 rounds, both used. Retry adds a third round. Take over stops the run and gives you its worktree." Button "Retry on Opus 5.5" becomes "Retry". Undo text (`:2012`) "#46 goes to a third round." Run row (`:1756`) "round 3". |
| A4 | `:940` "Decided by Jev · showing 2 of 29" and its list (`d.text`, `d.meta`, `d.undoLabel`) | Remove (F22). Keep "Coming up · 1" and "See all →". |
| A5 | Stat tiles, undo bar, right column "Plans the team lead approves, not you" | Keep. The header sentence is M3F11.2's; do not redo it. |

### Checklist R, Runs and Start a run (applies to: 4)

| id | Where | Change |
| --- | --- | --- |
| R1 | `:766` "▷ Run command" button and menu (`rcOpen`, `rcBtnStyle`, `rcReason`, `rcNote`, `rcDoneOn`, "Manage commands in Settings →", "See it in Activity →"), `runsUi` `:1908-1920`; `publishCmds` feed (`window.__factoryCommands`, `app.tsx:845`) | Remove (F20). |
| R2 | `:847` Where "New worktree · Ubuntu server" with "fixed"; hint ". One item per worktree (Settings › Gates); host from Settings › Capacity." | A two-way switch, "Here" and "New worktree" (as `src/ui/panel/start.tsx:91`), then the Branch line `{{ srWorktree }}` shown only on New worktree; hint "One item per worktree (Settings › Gates)." |
| R3 | `:848` Language hint "Default from Settings › Agents." | "Default from the team file." |
| R4 | Report embed `:818` and its mirrors (`:823-832`): member `ui` "out of credits" and "replaced", counter "4 · 1 replaced", tooltip "Hit the Claude · Haiku 5.5 usage limit (resets 15:00)…", legend entry "out of credits", per-member "Skills: codegraph" chips | Remove the credits and replaced states (F16) and the skills chips (F19): `ui` is an ordinary member, the counter reads "Members 4", the legend has no credits entry. Posts and the matrix keep their senders. |
| R5 | "Where … →", "Team →", "Answer ui 2 →", Stop, "Open worktree", Plan and signals "Canvas preview" radio (`:787-789`) | Keep (F12.3 builds them; the preview is F5.5's aid, shipped). |

### Checklist V, Activity (applies to: 4)

| id | Where | Change |
| --- | --- | --- |
| V1 | `activity()` filter "Decisions" (`kinds.decision`, tone `#c084fc`, `live`) | Remove. |
| V2 | `actAll` rows `:1322, 1324, 1328, 1331, 1337` ("Jev: …", "Jev routed #43 …", "Jev advised: …") | Remove (F22). |
| V3 | Row `:1338` "Routed #40 to Support › Fix" with "Jev said Fix at 0.71 …" | Meta "no rule matched · you picked in the Inbox". |
| V4 | Row `:1329` "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5" (F16), row `:1326` "Stall watch nudged bug-fix" (F17) | Remove. |
| V5 | Row `:1330` meta "worktree bug-43 on Ubuntu server" | "worktree bug-43 on this Mac". |
| V6 | Commands, Automations, GitHub, Team, You rows; "Hand-offs in a run" | Keep. |

### Checklist S, Settings (applies to: 5)

| id | Where | Change |
| --- | --- | --- |
| S1 | Intro `:984` "which agents it may use" | "what runs on a schedule, where work comes from, and where it stops for you." Keep "Changes apply at once", "Open factory.json". |
| S2 | Section list `:986`, `ids` (`:1204`), `sections()` | Groups: Factory (Automations, Intake, Archive) and Safety (Gates and guardrails, Decisions). The group "Agents and tools" and its four entries, "Capacity and hosts" and "Notifications" go. |
| S3 | Section bodies Agents (`:997-1016`, with Fallback chains and Limit messages, `fallbackUi` `:1490`), Skills (`:1040-1047`, `skCore`, `skillsUi`), Commands (`:1025`), UI testing (`:1035`), Capacity (`:1099-1101`), Notifications (`:1106-1108`); helpers `agentTable`, `enabledModels`, `goCapacitySettings`, `goAgentsSettings` | Remove with their script. |
| S4 | Automations (`:989-996`): "Quiet hours" block (`:990`); rows Stall watch (`tgA3`) and Daily digest (`tgA5`, `digestOff`, `shipNote`) | Remove (F17, F18). Keep Intake sweep, GitHub label trigger, Stage hand-off and the note naming `orca-conductor factory pending`. |
| S5 | Intake (`:1018-1020`) | Keep. |
| S6 | Gates (`:1092-1094`), `gEscOrder` (`:1694`) | Keep the four rows. Note becomes "Two limits can send an item to you, and the first one reached wins: the rework limit after N rounds, or 4 h in one stage." (stall watch is F17). |
| S7 | Decisions (`:1050-1085`) | Keep the "Decisions are off" card, reworded: "Decisions are off. Until a decision model is connected, you and the team leads make every call; each point below says what happens when it is asked." Remove the "Set up the API" button, the Jev API modal (`jevModal`, `jevTested`, `jevDraftOn`, its Esc branch `:2057`), "Default model" (`dm*`), the Advice-only table, "Later", "Never decides alone", "Every answer is logged", "You can undo", `jevPill`, `thr()` and `under()`. One table: "Decision point | Asked when | Otherwise" for the ten points that have a fallback (inject, route, dupe, plancheck, exit, cmdcheck, uicheck, docscheck, rolestart, stuck; F5.6), the Otherwise picker kept. Drop `plan`, `review`, `order` (advisory, no fallback key). |
| S8 | Archive (`:1030`, `data-archset-root`) | Host stays; its body is X7 below. |

### Checklist W, Workstreams in app.tsx (applies to: 6)

| id | Where | Change |
| --- | --- | --- |
| W1 | `PALETTE` Decision hint (`:206`); tone `C.jev` on `Diamond`/`DecisionNode` (`:88-89`), minimap (`:1113`), `C` (`:10`) | Hint "Yes or no: a decision point answers it, or you pick". Tone `C.primary` (Q6). Remove `C.jev`. |
| W2 | `DecisionNode` sub (`:92`) "Jev · 0.85" style | "Rules · else <fallback>" (for example "Rules · else sent to you"); no threshold. |
| W3 | `DecisionData.by` (`:14`), Inspector "Decided by" (`:897`) | Two options, "Rules, then its fallback" and "Team lead" (stored values stay `rules-then-jev` and `lead` per F5.6). The point picker lists the ten points with fallbacks; its note "Its fallback is set once, in Settings › Decisions." |
| W4 | `DecPoint` defaults (`:302-316`), `decText` (`:320-321`), `DecRef` (`:324`) | Keep label and fallback; drop mode and threshold and the three advisory ids. `DecRef` reads "Fallback: <text>." with the link "Settings › Decisions →". |
| W5 | `TeamData.exitBy` (`:13`), seeds `team()` default "jev" (`:141`), `newNode` (`:214`), `EXIT_HELP` (`:871`), Done when Seg (`:890`), `TeamNode` exit text (`:63`), `DecRef id="exit"` (`:923`) | Options: "Checks pass", "PR checks", "Command", "Team lead". Help for PR checks: "The pull request is open and its checks pass. The item shows 'waiting on checks' until they settle." Stages seeded "jev" become `lead`; Support › Fix becomes PR checks; Release stays Command; new stages default to Team lead (Q3, Q4). Node line reads "team lead decides", "PR checks pass", "checks pass", or "▷ <command>". |
| W6 | Command panel (`:899-909`), `CmdPick` (`:853-870`), `Cmds` seeds (`:829-836`), `JUDGE` (`:845`) | Terminal commands only: remove the "agent" kind, the seed `secrev`, `devsrv` (the Run command menu was its only use), the "An agent answers the prompt; Jev reads the answer." line, `judge`, `resultFile`, the option "+ New command in Settings…" and the link "Manage in Settings →". The picker shows the line, "exit code decides · timeout N min", and one muted sentence "Commands are defined in .conductor/factory.json." Seed `links` last result "timed out · failed". The `DecRef id="cmdcheck"` line (`:925`) goes. |
| W7 | Gate panel (`:913-916`) "Remind you after", help "(Settings › Notifications)" | Label "Escalate after"; options 4 h, 1 day, 3 days kept; help "If the item waits here this long, it escalates to you in Approvals. It is never approved for you." |
| W8 | Seeded flow nodes: `dec(... "jev")` default (`:142`), Plan check, Route, Docs check | `by` "rules" (drawn "Rules, then its fallback"). Keep names, questions, yes and no labels, edges. |
| W9 | Skill lists `SKILLS` (`:21`), `SKINFO` (`:237`) entry `jev` | Remove the skill. |
| W10 | Start panel "Where items come from … Set in Settings › Intake →", team summary "Edit in Teams →", Items here now, problem list, Remove block confirm | Keep. |

### Checklist T, Teams in app.tsx (applies to: 7)

| id | Where | Change |
| --- | --- | --- |
| T1 | `TeamListView` button "✦ Plan with AI" (`:446`), `PlanTeamModal` (`:462-480`), `onPlan`/`job`/`onJob`/`onCancelJob`, empty text (`:454`), `wizInit` `ai` argument (`:537`) | Remove. Empty text: "No teams in .conductor/teams/ yet. Start with + New team, or copy a preset below." |
| T2 | `AiText` (`:688-706`), `enhanceMock`, `enhanceAlt`, used by Goal, Lead instructions, Role instructions, Candidate notes, Start condition | Plain textarea (keep the component name and props, drop the button, busy state and the Use this / Try again / Keep mine review). |
| T3 | Role panel "Fallback model" (`:794`), `fallback` in role data, `ALL_MODELS` use | Remove (F16). |
| T4 | UI testing: `UiField` in `PanelFields` (`:796`), wizard step (`WSTEPS` `:535`, `:570-580`, `:644-653`), team page "UI testing · N" (`:490`), problem (`:400`), `changeAgent` note `badUi` (`:782`), `CapField` "Added by UI testing" (`:769`), `uiMembers`, `UiChip`, `UiPicker`, `UiTestApp` (`:1266-1324`), stores `UiApp`, `UiT`, `goToSettings("uitest")`, the `data-uitest-root` mount (`:1572`) | Remove (F21). |
| T5 | `StartField` condition (`:724-730`) "Checked by" Seg [Jev, Command, then Jev] and `DecRef rolestart` | The condition text, then "Check it with" a command picker; note "The command runs first. If it cannot tell, the team lead decides (Settings › Decisions › Role start)." `startLabel`, `startProblems` follow. The "after another role" and "the lead needs it" options stay as they are. |
| T6 | `MCPINFO` host lists (`:736-737`), warning "is missing on the Ubuntu server" (`:766`), `miss` text in the picker title (`:768`) | Remove host lists and warnings; keep "Not available for <agent>" and the red chip for agents that cannot use a server. Skills and MCP switches keep their three modes and notes. |
| T7 | `Auto` collaboration mode tone `C.jev` (`:363`) | `C.primary`. |
| T8 | Links "Settings › Skills", "Settings › Agents" in team and role help | Remove the sentence or point it at the team file. |
| T9 | Presets with "Copy to project", usage "used by", read-only team page actions (Save as preset, Start a session, Copy as new team, Delete), wizard Start, Goal, Collaboration, Lead, Fixed roles, Candidates, Review, edit mode marks | Keep. |

### Checklist X, Archive and Settings › Archive in app.tsx (applies to: 8)

| id | Where | Change |
| --- | --- | --- |
| X1 | `cost`, `tok` in `ArRun`/`ArMember` (`:1327, 1330, 1333`), data (`:1336-1384`), `arMoney` (`:1406`), sort option "Highest cost first" (`:1413`) and sort (`:1435`), row meta (`:1457`), header "$ · K tokens" (`:1486`), member cost (`:1503`), group total (`:1530`), count line (`:1531`) | Remove (umbrella decision 7; tokens are not recorded either, Q8). |
| X2 | `ArDec` kinds `jev` and `ui`, results `unsure`/`sure` (`:1329`), sample `decs` (`:1341-1389`), `decIc` (`:1460`), screenshot strip (`:1505`, "Evidence deleted on …") | Remove Jev and UI-check rows (F22, F21). Keep gate rows ("Plan gate", "Review gate", "UI check sent back" is rewritten as a gate row) and command rows with "exit code" as who. |
| X3 | Export menu (`:1491`), `evWhy`, `hasShots`, `gone` (`:1409, 1472`) | Items "Markdown summary" and "JSON (whole run)" only; no "Evidence (zip of screenshots)". |
| X4 | "Brief against result" (`:1500`, `acc`, `:1338, 1378, 1386`) | A tick only where `ok` is true and the lead recorded it: evidence text "lead verified"; one criterion with `ok: null` drawn as a muted dot "No verdict recorded" in at least one run. Remove "UI check · N screenshots" evidence. |
| X5 | Summaries, journey and timeline text naming Jev (`:1337, 1343, 1351, 1366, 1371, 1383, 1390`) | Rewrite with the lead or "you" as the actor, same facts and times. |
| X6 | `ArchiveSettings` (`:1551-1565`): Evidence box (`:1562`), `ArSet.rec`, `ArSet.where`, `archiveImpact` evidence terms (`:1541`), "A Markdown summary of each ended run also goes to … in the repo" | Keep "Keep ended runs", "Always keep at least", "Runs linked to an open item or a pinned run are never removed" and the impact line (runs only). "Where it is kept": "Run files stay under ~/.orca-conductor/ on this Mac. Export in Archive gives a Markdown summary or JSON on demand." |
| X7 | Search, workstream and team filters, outcome chips, date range, sort Newest and Oldest, Group by work item, Load older runs, Open full report, Follow-up run, Reopen item, What happened, Journey, tabs Members, Tasks, Decisions and checks, Changes, Timeline | Keep. |

### Checklist M, app.tsx plumbing (applies to: 8)

 `mount`/`scan` (`:1566-1578`) drop the `data-commands-root` and `data-uitest-root` branches; `CommandsApp` (`:1134-1200`) and its list editor are removed with the Settings › Commands body (S3) while `Cmds`, `cmdById`, `CmdPick` and `ResultChip` stay; `goToCommands`, `goToSettings("archive")` follow S2.

### canvas.json (applies to: 10)

`boardHidden` (page `factory`, x 1480, y 560, w 340; move it down if `factoryNote` grew), text:

> Hidden on this board until its feature ships (removed in the D4 design pass; the full pre-D4 board is commit <sha>). Header: model limit chip (F16, M5), slots (F17, M5). Overview: Conductor and Jev round trips (F22, M6), Telegram (v2). Inbox: routed-by chips, duplicate check (F22, M6). Approvals: Jev advice, Decided by Jev (F22, M6), Retry on another model (F16, M5); drawn from fixtures only: UI check card (F21, M6). Workstreams: "Checks, then Jev" and Jev decisions (F22, M6), Manage commands (F20, M6). Teams: Plan with AI and Enhance with AI (later candidate), fallback model (F16, M5), UI testing switch and step (F21, M6), Jev start check (F22, M6). Runs: Run command (F20, M6), out of credits and replaced, skills chip (F16, F19, M5). Archive: cost, tokens, cost sort (not recorded), screenshots (F21, M6), Jev rows (F22, M6). Activity: Decisions filter (F22, M6), credit moves (F16), stall watch (F17, M5). Settings: Quiet hours, Capacity and hosts (F17, M5), Agents and fallbacks (F16, M5), Notifications (F18, M5), Skills (F19, M5), Commands (F20, M6), UI testing (F21, M6), Jev API and decision modes (F22, M6), Archive evidence deletion (F21, M6).

`factoryNote` is rewritten to nine tabs (Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings), the pause switch, the page scaling, "Settings: automations, intake, gates, decisions, archive", and a pointer: "What later features add is listed in the note beside this one." `noteOrder` gets `boardHidden` after `factoryNote`.

### Departures from the polish brief's settled decisions (applies to: 7)

`docs/designs/factory-polish-brief.md` lists five settled decisions. D4 narrows three for M4 and says so: (2) a role's UI testing switch and step are hidden until F21; Skills and MCP stay; (3) Commands are picked from one list but cannot be edited on the board until F20 (the list lives in `factory.json`); (4) a decision point has a fallback but no threshold until F22. Decisions 1 and 5 (wizard-only team edits; Runs live, Archive ended) hold unchanged.

### Verification (applies to: 11)

1. Text: the `rg` commands of Requirement 2, plus one scan per task for the strings of its checklist rows.
2. Syntax: extract the `data-dc-script` block of `Factory.dc.html` to a temporary file outside the repo and run `node --check` on it; the baseline passes today.
3. Test pages in `docs/designs/src/wsflow/test/` (`a5`, `a6`, `a7` Archive, `c1` canvas, `u1`, `u2` wizard and role panel, `u3` UI testing), run in headless Chrome with `--dump-dom`; `#res` must show `err:[]`. `u3` and the UI testing steps of `u1` and `u2` are retargeted or deleted with T4; `a7` loses its cost and evidence clicks (X1, X3).
4. Rendering: the artifact emulator skill, on the board and on the Workstreams, Teams and Archive roots, one screenshot per tab at 1440 x 900 compared with the pre-D4 board; where the design-canvas runtime does not bind (the polish review met this), the report says so and the owner's canvas check stands in.

## Constraints

1. Follow AGENTS.md: edit design sources only; `WorkstreamFlow.js` comes from `node build.mjs` in `docs/designs/src/wsflow` after one `npm ci` there; no change under `src/`, `dev/`, `tests/`, `build.mjs` or `orca-plugin.json`; never hand-edit `dist/`.
2. Use the board's inline tokens and the existing classes; add no new colour, component or dependency. Removing a block must not leave a layout gap: re-flow siblings (grid columns, absolute positions on the Overview diagram) and check at 1400 x 904, the board's fixed stage size.
3. Do not edit `Main.dc.html`, `PanelStart.dc.html`, `PanelTeams.dc.html`, `DesignSystem.dc.html`, the four Sidebar boards or the Roadmap boards. Never publish to the canvas from the team.
4. Template blocks and their script values are removed in the same commit; commit per tab, small commits, on the session branch.
5. The AGENTS.md rule for new UI states (harness and Playwright) covers `src/ui`; D4 edits the design canvas only, so no `tests/ui` file is added. The test pages and the verifier replace it.
6. No Jev text, colour or option may remain, including in `aria-label`, `title` and `placeholder` attributes and in the sr-only list at `:582`.

## Risks

K1 — a template block is removed but its script value or binding stays (or the reverse), so the board stops binding or shows a stale value — level 3 — guard: remove block and values in one commit, `rg` every removed `{{ name }}`, `node --check` after each task, emulator load — task 2
K2 — D4 starts before M3's canvas edits merge and the two edits collide in the 482 KB file — level 3 — guard: task 1 checks that `sfHidden` exists in `canvas.json` and that F11.2 and F11.5 edits are in `Factory.dc.html`; D4 branches from that main — task 1
K3 — polish round 2 (docs/designs/factory-polish-review.md) edits the same files at the same time — level 3 — guard: Q5, D4 merges first, one branch at a time — task 1
K4 — M5 and M6 features lose the design for what D4 removed — level 2 — guard: Decision 1 and `boardHidden` name the pre-D4 commit; each later plan restores from it — task 10
K5 — rebuilding `WorkstreamFlow.js` produces a large unrelated diff (tool versions) — level 2 — guard: task 1 rebuilds the baseline from `npm ci` and the diff must be empty before any edit — task 1
K6 — stages drawn "Team lead decides" or "PR checks" disagree with M2's presets (`checks-then-jev`) so F13.1 draws something else than the board — level 3 — guard: Q3 and the M2/M3 fixes below; the verifier checks Done when against F5.6's list — task 6
K7 — removing UI testing, Commands and Agents code breaks the Teams page or test pages that import it — level 2 — guard: task 7 and 8 order, `tsc`-free check by building, test pages `err:[]` — task 8
K8 — a removed Settings section leaves "Settings › X" links that lead nowhere — level 2 — guard: Requirement 2 gate `rg "Settings › (Agents|Capacity|Notifications|Skills|Commands|UI testing)"` finds nothing — task 5
K9 — README images go stale or are replaced by renders that show a broken board — level 1 — guard: task 12 re-captures only after the verifier passes, otherwise lists them stale — task 12

## Open Questions

Q1 — Delete the hidden code, or keep it behind a flag so F16 to F22 flip it back on? — blocks: none — pick: delete, with the pre-D4 commit named in `boardHidden` (decision 4 says "removed"; a flag keeps 100 KB of dead markup and the Jev wording the owner does not want to see)
Q2 — Keep the UI check card on Approvals (fixtures only, umbrella 3.4) or remove it with the rest of F21? — blocks: none — pick: keep, minus the Jev line; it is one of the six card kinds M3 already draws, and the header count of 3 stays consistent
Q3 — A stage drawn "Checks, then Jev" in the design: show it as "Team lead decides" (what F8 does while Jev is off) or as "Checks pass"? — blocks: none — pick: Team lead decides, except Support › Fix which is PR checks (its Activity and Archive rows already say "PR open, checks pass"); and M2F5.6's presets should store `lead` and `pr-checks` (see fixes below)
Q4 — Add "PR checks" to Done when? — blocks: none — pick: yes; F5.6 and F8 have `pr-checks` and the design has no way to pick it, so F13.2 would invent the control
Q5 — Order against polish round 2 — blocks: none — pick: D4 first; polish items that touch removed parts (Jev, Ubuntu, cost, Settings sections) lapse, and Rohit re-marks the rest against the new board
Q6 — Tone of the decision diamond now that purple is the Jev colour — blocks: none — pick: `C.primary` (#6d8cff); `DesignSystem.dc.html` keeps the Jev token for M6
Q7 — How should pickers speak about commands while Settings › Commands is hidden? — blocks: none — pick: "Commands are defined in .conductor/factory.json." with no link; F15.1's "Open factory.json" button is on the Settings tab already
Q8 — Hide tokens along with cost? — blocks: none — pick: yes; the archive index records neither (M1F2, umbrella decision 7 names cost only, tokens follow it)
Q9 — Re-capture the three README images (overview, runs, workstreams) in this PR? — blocks: none — pick: yes when the board renders in the emulator, otherwise list them as stale; the other `assets/images/factory-*.png` files are not linked from the README and stay

## Tasks

### 1. Pre-flight and baseline
- Role: ui-verifier
- After: none
- Files: none
- Done when: the report shows, with commands and output: `jq -r '.notes | keys[]' docs/designs/project/canvas.json` includes `sfHidden`; `rg -n "waiting on checks" docs/designs/project/Factory.dc.html` shows the M3F11.5 status colour is a token, not `#22d3ee`; `cd docs/designs/src/wsflow && npm ci && node build.mjs && git diff --stat -- ../../project/WorkstreamFlow.js` prints nothing (K5); the extracted board script passes `node --check`; and the counts of `rg -ci "jev"`, `ubuntu`, `telegram` for the board and `app.tsx` (baseline 66/48, 10/8, 2/0 on 2026-12-09, M3 may change them) plus the pre-D4 commit id (`git rev-parse HEAD`) are written down for task 10.
- Screens: states loaded for every tab of the Factory board as it is before any edit (the emulator screenshots are the baseline the ui-verifier compares with), plus empty Archive search and the paused header; board Factory.dc.html
- Detail: If M3's edits are not in, stop and tell the lead (K2). Do not edit any file. Work in a branch cut from main; keep `npm ci` output out of the diff (`node_modules/` is ignored).

### 2. Board: header, strip, Overview
- Role: builder-docs
- After: 1
- Files: docs/designs/project/Factory.dc.html
- Done when: rows B1 to B3 and O1 to O3 are done; `rg -n "Telegram|Planned · v2|Haiku 5.5 limited|of 6 slots|round trips|answer \+ how sure|decIconLabel|decLive|goHaiku|nudges teams" docs/designs/project/Factory.dc.html` finds nothing; the Overview diagram has no arrow, path or gap where the Telegram node and the Jev badge were; the extracted script passes `node --check`.
- Screens: states Overview loaded, paused (strip, "Paused", automation note "Paused · nothing new starts"), intro dismissed, qa-live escalated and after Retry, narrow window (board scaled to 900 px wide), header with and without the error label; board Factory.dc.html
- Detail: Use the checklist rows B and O. Re-flow the Overview's absolutely positioned nodes only if removing the Telegram node leaves an uneven column; the Orca automation node keeps its place. `decisions()` rows and helpers are removed with the Settings task (5) when nothing else reads them; here remove only what Overview used.

### 3. Board: Inbox and Approvals
- Role: builder-docs
- After: 2
- Files: docs/designs/project/Factory.dc.html
- Done when: rows I1 to I4 and A1 to A4 are done; `rg -n "Conductor decides \(|Jev|Is this the same as|dupSame|Decided by|Retry on Opus|uiJevHead|escJevNote" docs/designs/project/Factory.dc.html` shows no match in the Inbox, Approvals or their script functions (matches elsewhere belong to tasks 4 and 5); Inbox "Goes to" reads "Conductor decides" with the M2F7 help line; the escalation card button reads "Retry" and the undo bar after it reads "#46 goes to a third round."; `node --check` passes.
- Screens: states Inbox loaded (two selected), each filter, empty filter, sent and sweep-paused, Goes to open; Approvals with three cards, after Pass it, after Retry, after Take over, Nothing waiting on you, Coming up; long item title; board Factory.dc.html
- Detail: Rows I and A. The "In factory" rows keep their state text; the chips that said who routed them are gone, so check the row height and the 54 px left padding the duplicate row used. Q2 decides A1; the UI check card keeps its three buttons ("Open run report", "Send back to the team", "Pass it") and the 3 screenshots and recording line.

### 4. Board: Runs, Start a run, Activity
- Role: builder-docs
- After: 3
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R1 to R4 and V1 to V5 are done; `rg -n "Run command|__factoryCommands|rcBtnStyle|Ubuntu|Settings › Agents|Settings › Capacity|out of credits|replaced|Skills: |Decisions\b.*kinds|Stall watch nudged|Haiku 5.5 to" docs/designs/project/Factory.dc.html` finds only the Settings section text that task 5 removes (list each remaining hit with its line in the report); Start a run shows "Here | New worktree" and the Branch line only on New worktree; Activity has seven filters; `node --check` passes.
- Screens: states Runs list (All, Needs you, Working, empty filter), run report with Data flow and Members 4, no run selected, Start a run modal on Here and on New worktree, Mode hints for Team, Auto, Delegation, None, Stop confirm, Answer a member open; Activity with each filter, an item filter "Only #36", empty filter; board Factory.dc.html
- Detail: Rows R and V. For R4 edit the captured report HTML in place: the member list at `:818`, its tooltip, the legend and the counter; keep every other class and size. Do not touch the "Canvas preview" radios (R5). Activity row text uses the worker's wording as the other rows do.

### 5. Board: Settings
- Role: builder-docs
- After: 4
- Files: docs/designs/project/Factory.dc.html
- Done when: rows S1 to S8 are done; `rg -n "Settings › (Agents|Capacity|Notifications|Skills|Commands|UI testing)|Quiet hours|Daily digest|Stall watch|Capacity and hosts|Fallback chains|Limit messages|jevModal|Jev API|Default model|Sure at|Advice only" docs/designs/project/Factory.dc.html` finds nothing; the section list has five entries in two groups; the Decisions section shows the off card and one table of ten points; `rg -ni "jev|ubuntu|telegram" docs/designs/project/Factory.dc.html` finds nothing; `node --check` passes and the board loads in the emulator with Settings open on each section.
- Screens: states Settings with each of the five sections (Automations, Intake, Gates and guardrails, Decisions, Archive), a switch on and off in Automations, Intake with GitHub off, the Otherwise picker open on a decision point, rework limit at 1 and 5, narrow window; board Factory.dc.html
- Detail: Rows S. Delete the script helpers each removed block used (`agentTable`, `enabledModels`, `fbRule`, `skillsUi`, `fallbackUi`, `thr`, `under`, `decPublish` if unused) and every `window.__factoryDecisions` writer that only fed the removed UI, but keep `__factoryDecisions` itself: `app.tsx` reads it in W4 and task 6 changes what it holds (label and fallback per point). The Archive section keeps its `data-archset-root`.

### 6. app.tsx: Workstreams canvas
- Role: builder-ui
- After: 1
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows W1 to W10 are done; `rg -ni "jev" docs/designs/src/wsflow/app.tsx` finds no hit in the flow data, palette, nodes, `Inspector`, `Cmds`, `CmdPick`, `DecRef`, `DecPoint` or the skill lists (hits that remain are in Teams, Archive and the apps that tasks 7 and 8 own); `rg -n "Remind you after|Agent answers|Manage in Settings|New command in Settings" docs/designs/src/wsflow/app.tsx` finds nothing; Done when offers exactly Checks pass, PR checks, Command, Team lead; the Decision block panel has the point picker, the fallback line and no "Decided by Jev".
- Screens: states Development, Support and Docs flows in display and edit mode, a decision block selected, a team stage selected with each Done when option, a command block in Run and in Check mode with last result, a gate block with "Escalate after", a stage with no team, the problem list (nothing leads here, leads nowhere, pick a command), Remove block confirm with items, minimap, narrow 900 px; board Factory.dc.html (Workstreams tab, `data-wf-root`)
- Detail: Rows W. Follow the AGENTS.md note for this file's pairing: `WorkstreamFlow.js` is rebuilt in task 8, not here. The AGENTS.md Playwright rule does not apply (Constraint 5); this task changes only `app.tsx`. Seed rule from Q3 and Q4: `plan`, `build`, `qa`, `tri`, `ui`, `write` stages `lead`; `fix` PR checks; `rel` Command `release`; Plan check, Route and Docs check `by` rules. Keep every block id, position and edge. Names of values stay the design's (`exitBy`: `code`, `pr`, `cmd`, `lead`); F5.6's canonical names are the builder's job in F13.2, not this file.

### 7. app.tsx: Teams
- Role: builder-ui
- After: 6
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows T1 to T9 are done; `rg -n "Plan with AI|Enhance with AI|Fallback model|UiField|UiPicker|UiTestApp|Ubuntu|Settings › (Skills|Agents|UI testing)" docs/designs/src/wsflow/app.tsx` finds nothing in the Teams code; the wizard has six steps for every team (no "UI testing" step, no flash banner about it); "Starts when: a condition holds" has a command picker and the team-lead note; `rg -ni "jev" docs/designs/src/wsflow/app.tsx` finds only Archive and Settings › Archive code (task 8).
- Screens: states Teams list with presets and "used by", empty list, new team wizard on each step, edit mode with changed marks and the unsaved bar and discard confirm, read-only team page with problems and a warning, role panel for Fixed role and Candidate and Lead with Skills and MCP switches in each of Own setup, Add to its own, Only these, Starts when in each of the three kinds, agent change note, long role names; board Factory.dc.html (Teams tab, `data-teams-root`)
- Detail: Rows T. `AiText` keeps its name so call sites do not churn. `UiApp` and `UiT` stores go with T4; `Shared` stays. The role data loses `fallback` and `ui`; presets in `TEAMS` (`:240-540`) keep every other field. A role that had UI testing on in a preset loses the switch with no replacement text. Skills and MCP warnings for agents that cannot use an item stay.

### 8. app.tsx: Archive, Settings › Archive and plumbing; rebuild
- Role: builder-ui
- After: 7
- Files: docs/designs/src/wsflow/app.tsx, docs/designs/project/WorkstreamFlow.js
- Done when: rows X1 to X7 and M are done; `rg -ni "jev|ubuntu|cost:|tok:|arMoney|Highest cost|screenshots of|Evidence \(zip" docs/designs/src/wsflow/app.tsx` finds nothing (the sample item #31 "Show the cost per member in the run report" and its criteria are allowed); `cd docs/designs/src/wsflow && node build.mjs` succeeds; `rg -ci "jev" docs/designs/project/WorkstreamFlow.js` prints 0; the bundle size is within 10 percent below the baseline's.
- Screens: states Archive loaded, a search with no match, each outcome chip, date range Any time, grouped by work item, Newest and Oldest sort, a selected run on each of the five tabs, Export menu open (Markdown summary, JSON), a run with a "No verdict recorded" criterion, a run linked to an open item with Reopen item and one where it is off with the reason, Load older runs; Settings › Archive with keep 30, 90, 180 days and Forever and the impact line; board Factory.dc.html (Archive tab and Settings › Archive, `data-archive-root`, `data-archset-root`)
- Detail: Rows X and M. Rewrite sample text (X5) keeping facts, times and run ids; "UI check sent back" becomes a gate row. `hasShots` and the evidence flags leave the types. The build writes `src/wsflow/test/WorkstreamFlow.js` (ignored) as well as `project/WorkstreamFlow.js`; commit only the latter.

### 9. Test pages
- Role: builder-docs
- After: 8
- Files: docs/designs/src/wsflow/test/a5.html, docs/designs/src/wsflow/test/a6.html, docs/designs/src/wsflow/test/a7.html, docs/designs/src/wsflow/test/c1.html, docs/designs/src/wsflow/test/u1.html, docs/designs/src/wsflow/test/u2.html, docs/designs/src/wsflow/test/u3.html
- Done when: each remaining page, opened in headless Chrome (`--headless=new --virtual-time-budget=9000 --window-size=1440,1500 --dump-dom file://…/test/<page>.html`), ends with `<pre id="res">` showing `err:[]` and every click `true`; `u3.html` (UI testing) is deleted; `a7.html` no longer clicks "Show the cost per member" evidence, "Evidence deleted on" or Export evidence; `u1.html` and `u2.html` no longer click a UI testing step; a new case in `c1.html` or a page `d1.html` opens a decision block, a gate block and a team stage and reads "Escalate after", "PR checks" and the fallback line.
- Screens: states Archive pages a5, a6, a7 after the removals, wizard and role panel pages u1 and u2 loaded and at the last step, Workstreams page c1 and the new case with the block panel open, error log empty; board Factory.dc.html
- Detail: The pages load `WorkstreamFlow.js` from their own folder, so run `node build.mjs` first (task 8 did). Chrome path on the Mac: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Pages are hand-written; keep their style (a `steps` array of `[selector, text]`).

### 10. canvas.json: boardHidden, factoryNote
- Role: builder-docs
- After: 5, 8
- Files: docs/designs/project/canvas.json
- Done when: `node -e "JSON.parse(require('fs').readFileSync('docs/designs/project/canvas.json','utf8'))"` exits 0; `notes.boardHidden` exists with `page: "factory"`, the text of Design "canvas.json" with the pre-D4 commit id from task 1 in place of `<sha>`, and a position that does not overlap `factoryNote` or `sfHidden`; `noteOrder` lists `boardHidden` right after `factoryNote`; `factoryNote.text` has no "Telegram", "eight tabs" or "capacity, notifications".
- Screens: states the Factory page of the canvas with both notes visible and not overlapping, `factoryNote` at its new height, `boardHidden` readable at the canvas's default zoom; board Factory.dc.html
- Detail: Add to the file M3 left; do not reformat other notes (keep key order and indentation). `sfHidden` is M3's and is not edited. If `h` or `w` of the Factory board changed, they are unchanged here (1400 x 904).

### 11. UI verification against the pre-D4 board
- Role: ui-verifier
- After: 5, 9, 10
- Files: none
- Done when: for each tab (Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings with each of its five sections) a screenshot of the changed board is compared with task 1's baseline and with the checklist; the report lists, per tab, every difference and whether it is an intended checklist row (id) or unintended; no unintended difference remains; Requirement 2's `rg` commands print nothing; Done when options in the Workstreams stage panel are compared with M2F5.6's exit values (`checks`, `pr-checks`, `command`, `lead`); the fallback texts in Settings › Decisions equal F5.6's table; the report names how each state was opened.
- Screens: states every state listed in tasks 2 to 8 (Overview paused and escalated, Inbox filters and empty, Approvals three cards and empty, Workstreams display and edit and problem list, Teams wizard steps and role panel modes, Runs list and Start a run, Archive tabs and Export menu, Activity filters, Settings five sections), error log empty, and the narrow 900 px window for each tab; board Factory.dc.html
- Detail: Edit nothing; send differences to the lead. If the design-canvas runtime does not bind in the emulator, say so, fall back to the test pages for the React roots and to a text diff of the board's template for the rest, and mark the board tabs "owner check on the canvas".

### 12. README images and docs
- Role: builder-docs
- After: 11
- Files: README.md, assets/images/factory-overview.png, assets/images/factory-runs.png, assets/images/factory-workstreams.png
- Done when: the three PNGs are re-captured from the changed board (1400 x 904, dark theme, same crops as the files they replace) or the report says they are stale and why (Q9); `rg -n "Jev|Telegram|Ubuntu" README.md` finds nothing in the "Planned: Software Factory (designs)" section; the captions still describe what the images show ("GitHub and manual intake, the conductor with its Orca automation, team stages grouped by workstream, and the items waiting on you" stays true); `git diff --stat` shows only these four files for this task.
- Screens: states Overview loaded with the flow diagram without the Telegram node, Runs with the selected run's data flow, Workstreams Development flow in display mode; board Factory.dc.html
- Detail: Capture each image from the emulator render, not from the published canvas. Review each PNG by eye before committing; do not touch the other `assets/images/factory-*.png` (not linked from the README).

### 13. Review
- Role: reviewer
- After: 12
- Files: none
- Done when: a written verdict names G1 to G7 as met or not with file and line evidence, and checks: every checklist row (B, O, I, A, R, V, S, W, T, X, M) is done or kept with a reason; nothing outside this plan's Files changed (`git diff --stat`); `WorkstreamFlow.js` equals a fresh `node build.mjs` output; no sidebar board, `DesignSystem.dc.html` or `Roadmap*` file changed; `boardHidden` lines each carry an owner and a milestone that match umbrella section 3; "Escalate after" says it never approves (M2F9); Done when and decision copy match M2F5.6 and M2F8; no item number or time in the sample data changed except in rows deleted with a hidden item. Findings go to the lead, not fixed.

## Acceptance

1. `rg -ni "jev" docs/designs/project/Factory.dc.html docs/designs/src/wsflow/app.tsx docs/designs/project/WorkstreamFlow.js` prints nothing (task 11 report, command output).
2. `rg -n "Ubuntu|Telegram|Remind you after|Plan with AI|Enhance with AI|Retry on Opus|of 6 slots|Highest cost|Settings › (Agents|Capacity|Notifications|Skills|Commands|UI testing)"` over the same three files prints nothing; `cost` matches only the sample item #31 and its criteria, `credits` only "Stuck or out of credits" (task 11).
3. The Start a run modal's Where is "Here | New worktree" and the Goes to select says "Conductor decides" with "Rules decide when one matches; otherwise you pick." (screenshots, tasks 3, 4 and 11).
4. The gate block panel says "Escalate after" and "It is never approved for you."; Done when offers Checks pass, PR checks, Command, Team lead (page `d1` or `c1`, task 9 `#res`, and the verifier report).
5. Teams: no Plan with AI, Enhance with AI, Fallback model or UI testing control anywhere, wizard steps Start, Goal, Collaboration, Lead, Fixed roles, Candidates, Review (page `u1`, task 9).
6. Settings lists Automations, Intake, Archive, Gates and guardrails, Decisions; Decisions has the off card and ten points with fallbacks (verifier screenshots).
7. Archive has no cost, tokens, cost sort, screenshot export or Jev row; one criterion shows "No verdict recorded" (pages `a5` to `a7`, verifier).
8. `canvas.json` parses; `boardHidden` and the rewritten `factoryNote` are on page `factory` without overlap (task 10 command, verifier screenshot).
9. `node build.mjs` reproduces the committed `WorkstreamFlow.js` and every remaining test page ends with `err:[]` (task 9, reviewer).
10. The extracted board script passes `node --check` and the board loads with no console error, or the verifier names the tabs left for the owner's canvas check (task 11).
11. `git diff --stat` lists only: `Factory.dc.html`, `canvas.json`, `app.tsx`, `WorkstreamFlow.js`, the test pages, `README.md` and the README images.

## Gates

1. Before task 2: M3F11.1, M3F11.2 and M3F11.5 are merged, `sfHidden` exists, and the task 1 baseline is clean (empty rebuild diff, script parses). (proves: G7)
2. After tasks 2 to 5: Requirement 2's scans for the board file are clean and the board script passes `node --check`. (proves: G1, G2, G5)
3. After tasks 6 to 8: `node build.mjs` succeeds and the scans for `app.tsx` and `WorkstreamFlow.js` are clean. (proves: G3, G4, G6)
4. After task 9: every test page ends with `err:[]`. (proves: G3, G4, G6)
5. After tasks 10 and 11: `canvas.json` parses, the verifier lists only intended differences, and the three README images are re-captured or marked stale. (proves: G1, G7)
6. Before the PR: the lead runs the scans, `node build.mjs` once more and `git diff --stat` against Acceptance 11; `npm run typecheck`, `npm test` and `npm run build` are not affected (no `src/` change) but the lead runs `npm run typecheck` to prove it. No push, PR or canvas publish by the team. (proves: G7)
7. Owner check on the canvas, not run by the team: Rohit publishes (`publish_files`, mode "patch", `project/Factory.dc.html`, `project/WorkstreamFlow.js`, `project/canvas.json`, base version from `get_artifact`) and walks the nine tabs: nothing drawn that M4 does not build, every "Settings ›" link lands on a section. (proves: G1, G2, G5)

## Not in scope

1. The sample-data story (item numbers, the same item in two states, #212): polish round 2 owns it (Q5).
2. Any F12 to F15 state: Return to factory, Pause all, stat tiles at board width, the wizard's changed marks, the Settings shell chrome; feature plans add them after D4.
3. The four sidebar boards, `DesignSystem.dc.html`, `Main.dc.html`, `PanelStart.dc.html`, `PanelTeams.dc.html`, `RoadmapFeatures.dc.html`, `RoadmapTimeline.dc.html`, `RoadmapRisks.dc.html`, `RunReportOutcome.dc.html` (M3 and M1 own them).
4. Redrawing hidden features for later milestones: F16 to F22 restore their part from the pre-D4 commit when their plan says so.
5. Any code under `src/`, `dev/` or `tests/`, `build.mjs`, `orca-plugin.json` and `dist/`.
6. Publishing to the canvas and pushing: the owner's.

<!-- M2/M3 fixes needed:
1. M2F5.6 flow presets (`src/shared/flow-presets.ts`, "Preset flows") and M2F8 task 4: the design seeds Planning, Build, QA, Triage, Fix, UI fix and Write with "Checks, then Jev". With Jev off that is `team-lead` in effect, and the umbrella hides "Checks, then Jev" until F22 (section 3.5). Store `exit.by: lead` for those stages and `pr-checks` for Support › Fix, keeping `checks-then-jev` legal in the schema; otherwise F13.1 draws a value the board no longer has. Alternatively F13.1 draws a stored `checks-then-jev` as "Team lead decides". Decide in M2F5.6 Q-list before D4 task 6.
2. M2F5.6 gate row (`:314`) and M2F8 Screens line quote the design words "Remind you after" and "checks, then Jev". Update to "Escalate after" and drop the Jev exit wording once D4 merges (copy only).
3. M2F5.6 `decision` block `by` is `rules-then-jev` or `lead`; the D4 panel labels these "Rules, then its fallback" and "Team lead". Say in M2F5.6 that the label is a UI matter, not the stored name.
4. M2F5.6 commands slice: pass is by exit code only and there is no `last` result field; the board's command panel keeps "Last run", which F13.2 must derive from F8's `command-run` events. Add that to M2F8's `api.workstreams` block view (or F13.2 Open Questions).
5. M3F11.2 task 12 edits only the Approvals sentence on `Factory.dc.html`; M3F11.5 task 1 edits the Runs status colour. Both must be merged before D4 task 2 (Gate 1). Neither plan names D4; add one line to each: "D4 starts after this merges".
6. M3F11.1's `sfHidden` note is the format `boardHidden` copies; if F11.1 changes the note's position or key before merge, update D4 task 10 (`x 1480, y 560` is chosen clear of `factoryNote` only).
-->
