# M6 D6: Design pass
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/ui-build.team.json

## Goal

G1: `Factory.dc.html` and `app.tsx` draw again every element the umbrella (section 3) gives to F20.1, F20.2, F21.1, F21.2, F21.3, F22.1, F22.2, F22.3 and F22.4, with the umbrella's changes, and `boardHidden` no longer lists them.
G2: No Ubuntu text or "not on" chip, no "Ask an agent" command kind, no "Local model" choice, no `order` advice point and no Telegram element comes back with the restored parts.
G3: The multi-line command warning says the text runs verbatim in a shell; evidence reads "Kept on this Mac with the run"; the recording is drawn as conditional; the UI check card keeps "Send back to the team" and "Pass it"; Export offers a folder, not a zip.
G4: `canvas.json` parses, `boardHidden` keeps only the rows that belong to v2 or later, the M6 states row is reserved at y 5600, and `DesignSystem.dc.html` is byte-identical.
G5: Each M6 feature plan can cite one table (Design, "Per-feature restore table") for the design elements it builds from, and add only its new states on its own board.

## Overview

Roadmap context: D6, milestone M6 "Evidence and Jev". Part of [M6: Evidence and Jev](./M6-EvidenceAndJev.md) section 4 "D6. Design pass" (one PR on `Factory.dc.html` and `app.tsx`), section 3 (screen by screen owners and the **Changed** and **New** marks), section 5.3 item 19 (the D4 table ids that `boardHidden` keeps) and section 5.4 items 6 and 7 (D6 is the only M6 edit of those two files; it reserves the M6 canvas row).

D6 undoes, for the last three cards, what [M4 D4](./M4D4-DesignPass.md) removed, the way [M5 D5](./M5D5-DesignPass.md) did for M5. D4 deleted every element M4 does not build and listed it in the `boardHidden` note of `canvas.json`, naming the full board by commit. D5 put back the F16 to F19 rows and left the F20 to F22 lines in the note. D6 reads that note, takes the named commit as its source, and puts back exactly the F20 to F22 rows, edited by the umbrella's decisions 2, 5, 6 and 9. It redraws no Telegram or other v2 row. It builds on D4's board as D5 left it, and on the F15.1 Settings shell, F12.3 run report, F12.5 Activity, F13.1 and F13.2 Workstreams, F14.1 and F14.2 Teams and F15.2 Settings plans ([M4F12.3](./M4F12.3-RunsTab.md), [M4F12.5](./M4F12.5-ActivityTab.md), [M4F13.2](./M4F13.2-WorkstreamsEdit.md), [M4F14.1](./M4F14.1-TeamsListPageWizard.md), [M4F14.2](./M4F14.2-RolePanelCapabilities.md), [M4F15.1](./M4F15.1-SettingsShellIntakeAutomations.md), [M4F15.2](./M4F15.2-SettingsGatesDecisionsArchive.md)).

D4 and D5 are not on main yet: today `canvas.json` has no `boardHidden` note and `Factory.dc.html` is still the full pre-D4 board (its last commit on main is `11beb6d`). This plan assumes both have merged. The source commit is whatever D4's task 10 wrote into `boardHidden` (D5 keeps it). D6 task 1 reads it from the note and stops if the note is missing (K1). Line numbers cited are D4's, taken on the pre-D4 board; search by the quoted string.

Hidden, not faked still holds on the products. The board is a picture: it draws Jev connected, a UI check with a recording, and the Commands list with sample data, and its notes say each part appears in the product only when its data exists (Jev elements only when `jev.enabled` and connected; the recording only if spike S3 says capture works, [M6S3-EvidenceJevSpike.md](./M6S3-EvidenceJevSpike.md)). With Jev off the board of M5 is the product.

## Requirements

1. Restore from the pre-D4 commit the parts named in the Per-feature restore table, in `docs/designs/project/Factory.dc.html` (board) and `docs/designs/src/wsflow/app.tsx` (Commands, UI testing, Teams, Workstreams, Archive), with each template block and its script values restored together. D4 kept and rewrote Approvals, Inbox, Overview, Runs, Activity, Decisions, the role panel and the Archive panels: the hidden rows are ported into D4's version (as D5 did), never replacing the section. The built `docs/designs/project/WorkstreamFlow.js` is rebuilt by `node build.mjs`, never edited by hand.
2. The umbrella's changes apply to every restored row (Changes table). Restored text the table does not change is taken from the pre-D4 board; D4's and D5's other edits stay as they are.
3. `boardHidden` loses the lines for the items D6 restores: Overview round trips, Inbox routed-by chips and duplicate check, Approvals Jev advice and Decided by Jev and the fixture-only note on the UI check card, Workstreams Jev, Manage commands, Teams UI testing switch and step and Jev start check, Runs Run command, Archive screenshots and Jev rows, Activity Decisions filter, Settings Decision points inject and dupe, Commands, UI testing, Jev API and decision modes, Archive evidence deletion. What stays: Telegram (v2), Plan with AI and Enhance with AI (later), cost and tokens (not recorded), the illustrative Overview team cards, and `inject` (no reader, decision 9). Its text says what remains.
4. The M6 states row is reserved in `canvas.json`: y 5600, x = 1480 × n, F20.1 at 0, F20.2 at 1, F21.1 at 2, F21.3 at 3, F22.4 at 4 (umbrella 5.4 item 7), recorded where D5 recorded its M5 row. D6 adds no board there.
5. `rg -ni "ubuntu|telegram|conductor chat|local model|ask an agent|secrev|not on the" ` over `Factory.dc.html`, `app.tsx` and `WorkstreamFlow.js` finds nothing; the Jev word appears only in the rows this plan restores.
6. `factoryNote` is updated so it does not contradict the restored sections: eleven Settings sections (Automations, Intake, Capacity, Notifications, Agents, Skills, Commands, UI testing, Gates and guardrails, Decisions, Archive), the Jev pause line unchanged.
7. No new colour, component or dependency: tokens come from the board's inline values and `DesignSystem.dc.html`, which is not edited. Jev's tone is the one the pre-D4 board used (`C.jev` and the Decisions kind colour come back with the Jev rows only).

## Decisions

1. The source of truth for every restored element is the pre-D4 commit, not memory or the umbrella's prose; where the umbrella names a change (Changes table) the umbrella wins. (applies to: 2, 3, 4)
2. Restore whole only what D4 deleted: Settings › Commands and UI testing bodies (`CommandsApp`, `UiTestApp` and their `data-commands-root` and `data-uitest-root` mounts), the Jev API sheet, and the Run command menu. In kept sections port the hidden rows into D4's version; never replace the section. A task checks D4's and D5's other edits there are unchanged. (applies to: 2, 3)
3. Settings groups: D5 left "Agents and tools" with Agents and Skills; D6 adds Commands and UI testing to it, the pre-D4 four entries. Capacity, Notifications and the rest stay where D5 put them. (applies to: 3, 6)
4. The Decisions table has nine decide points, in this order: route, dupe, plancheck, exit, cmdcheck, uicheck, docscheck, rolestart, stuck (umbrella decision 9), each with Decided by, Mode (Off, Advise, Decide when sure), Sure at and Otherwise; two advice-only rows, plan and review; "Later" stays text. `inject` and `order` are not drawn. D5's `stuck` row gains its Jev wording back (Jev, then the Agents policy). (applies to: 2, 5)
5. Default model offers "Jev · TypeSafe" and "Code rules only". "Local model" is not drawn. The API sheet keeps the key line "Kept in the macOS keychain, never written to .conductor/factory.json", Test connection, "Use Jev for decisions", the privacy line and Disconnect. (applies to: 2, 5)
6. Commands has two kinds only, terminal command shapes: no "Ask an agent", no `secrev` seed. Judges are "Exit code", "Exit code, then Jev" and "Jev reads the output". The multi-line warning reads that the text runs as written in a shell, so heredocs and multi-line blocks need care, and a script file is the way out. "Import from Orca quick commands: not available yet. Orca does not let plugins list or run them." stays as drawn. "Script writes a result file" stays, as the last field. (applies to: 2, 3)
7. Evidence is kept on this Mac, in the run's own folder: every place that read "Saved with the run report under .conductor/runs/<run>/ui/" reads "Kept on this Mac with the run". Export offers "Screenshots (folder)", which opens the folder in Finder, not a zip. The recording line, its switch, "▶ 12 s recording" and the Archive recording chip carry the note "Shown only when this Mac can record" in the board's own note style. (applies to: 2, 3)
8. The UI check card keeps "Evidence: 12 screenshots and a 12 s recording from the Orca browser", three labelled thumbnails, "+ 9 screenshots", "Open run report", "Send back to the team" and "Pass it". The headline "Jev leans pass (0.71) but needs 0.85, so it is yours" returns as the Jev line D4 removed (`uiJevHead`), because F22.4 builds it. No "not available on the Ubuntu server" text and no chip of that kind anywhere; the computer-use permission note stays. (applies to: 2, 3)
9. D6 edits no `src/` code and adds no `tests/ui` file; the rule for new UI states applies to the feature plans. D6 is a design canvas PR checked by text scans, the board script parse, the test pages and the emulator, as D4 and D5 were. (applies to: 5, 7)

## Design

### Changes table (umbrella sections 3 and 4; decisions 2, 5, 6, 9) (applies to: 5, 7, 8)

| Element | Change from the pre-D4 board |
| --- | --- |
| Settings › Commands multi-line warning | "Several lines: the text runs as written in a shell. Heredocs and multi-line if or for blocks need care; move them into a script file." (was "Orca joins them with ;"). |
| Command kind "Ask an agent", seed `secrev`, line "An agent answers the prompt; Jev reads the answer." | Not drawn (decision 6). |
| Settings › UI testing group chips "not on the Ubuntu server", the "lead starts this role on the Mac" warning | Not drawn; Mac only. |
| Evidence storage line | "Kept on this Mac with the run" (Decision 7). |
| Export ▾ | "Screenshots (folder)" opens the folder in Finder. |
| "Short screen recording when a UI test fails", "▶ 12 s recording" | Drawn with the conditional note (Decision 7). |
| Decisions › Default model | No "Local model". |
| Decisions › Advice only | Rows plan and review; no `order`. |
| Overview | Conductor ⇄ Jev node returns with its two edge labels; Telegram stays gone. |
| Inbox | "Auto · intake rules decide" reads "then Jev when it is on" in the Jev-connected sample. |

### Per-feature restore table, Settings (applies to: 4, 5)

Feature plans cite this table by row id. "D4 id" is the checklist row in [M4D4-DesignPass.md](./M4D4-DesignPass.md) that removed it. "Board" is `Factory.dc.html`, "app" is `app.tsx`.

| Id | Feature | D4 id | Design elements D6 restores (and where) |
| --- | --- | --- | --- |
| R20.1a | F20.1 | S3 | Settings › Commands: header text, "+ New command", list rows, editor (Name, Command with character count, Scope, Timeout, Pass or fail by, Last run, Used by, "▷ Run now", Remove disabled while in use, unsaved-changes guard), the Import note (app `CommandsApp`, board host `data-commands-root`, `goToCommands`). |
| R20.1b | F20.1 | W6 | Command picker and panel in Workstreams: "+ New command in Settings…", "Manage in Settings →", "Pass or fail by" and `JUDGE`, result file field, `Cmds` seeds with `devsrv` (app, board section list entry "Commands"). |
| R21.1a | F21.1, F21.2 | S3 | Settings › UI testing: App under test (Address, "Start it with", the 60 s wait, desktop-app note), UI testers in four groups with Offer switch and "+ Mark a …", Evidence (Screenshots, recording, "Show screenshots on the approval card", Jev reads the same screenshots), "One UI tester per app window at a time" (app `UiTestApp`, `data-uitest-root`, `goToSettings("uitest")`). |
| R22.1a | F22.1, F22.4 | S7 | Decisions: intro naming Jev, status pill "Not connected" or "Connected · on", "Set up the API", the API sheet (`jevModal`, `jevTested`, `jevDraftOn`, its Esc branch), Default model (`dm*`), `jevPill` (board, Settings). |
| R22.2a | F22.2, F22.4 | S7 | Decisions table columns and rows (Decision 4): Decided by, Mode, Sure at (`thr()`, `under()`), Otherwise, the `dupe` row, the Jev wording of `stuck`, Advice only (plan, review), Later, Never decides alone, Every answer is logged, You can undo (board, Settings). |
| R22.3a | F22.3 | S7 | "You can undo" and "Every answer is logged" lines as the log's contract text (board, Settings), shared with R22.2a. |
| R22.4a | F22.4 | S3 | Agents › "Jev makes this call first" under "When a member runs out", and the rule line "This rule applies: Jev first, then …" (board, Settings › Agents; D5 left it out). |
| R20.1c | F20.1, F21.1 | S3 | Section list: Commands and UI testing return under "Agents and tools" (Decision 3), with their `ids` and `sections()` entries. |

### Per-feature restore table, board tabs (applies to: 2, 3)

| Id | Feature | D4 id | Design elements D6 restores (and where) |
| --- | --- | --- | --- |
| R20.2a | F20.2 | R1 | Run report "▷ Run command" button and menu (`rcOpen`, `rcBtnStyle`, `rcReason`, `rcNote`, `rcDoneOn`), disabled on an ended run, "Manage commands in Settings →", "Running unit in R8D3's worktree…", "unit passed · exit 0 · 52s.", "See it in Activity →", `runsUi`, the `publishCmds` feed (`window.__factoryCommands`, app `:845`) (board, Runs). |
| R21.3a | F21.3 | A1 | UI check card #52 evidence line, three thumbnails, "+ 9 screenshots", recording link, "Open run report", Send back to the team, Pass it, and `uiJevHead` (board, Approvals). |
| R22.4b | F22.3, F22.4 | A2 | Plan gate #53 box "Jev advises: approve · 0.82 · Advice only: plan gates stay yours" (board, Approvals). |
| R22.4c | F22.4 | A3 | Escalation #46 box `escJevNote` "Jev advises: one more round on Claude · Opus 5.5 · 0.64"; the "Retry on Opus 5.5" button and text D5 kept (board, Approvals). |
| R22.3b | F22.3, F22.4 | A4 | "Decided by Jev · showing 2 of 29", its list (`d.text`, `d.meta`, `d.undoLabel`) with Undo (24 h); the sidebar counterpart is a sidebar board and is not edited (board, Approvals). |
| R22.4d | F22.4 | O2 | Overview edge labels "ask" and "answer + how sure", decision badge, popover "Conductor ⇄ Jev · last round trips", "Today: 29 decided · 7 advice only · 3 sent to you", "Decision settings →", "All in Activity →", `decOpen`, `decLive`, `decIconBadge`, `decisions()` (board, Overview). |
| R22.4e | F22.4 | I1, I2 | Inbox select option "Conductor decides (Jev)" and the help line "Jev routes it when at least … sure; otherwise you pick." (board, Inbox). |
| R22.4f | F22.2, F22.4 | I3 | Inbox chips "Routed by Jev · 0.91", "Jev · Triage 0.92", "You routed (Jev said Fix at 0.71 …)", `DEC`, `dec`, `why` (board, Inbox). |
| R22.2b | F22.2, F22.4 | I4 | Duplicate row "Is this the same as #33?", "Not a duplicate", "Same as #33, close it" (`dup47`, `dupSame`, `dupNot`, `dupGo33`, `dupStyle`) (board, Inbox). |
| R22.4g | F22.4 | V2 | Activity Decisions filter (`kinds.decision`, `#c084fc`), rows "Jev: …", "Jev routed #43 …", "Jev advised: …", and the D5 row "Switched ui to Sonnet 5.5 instead of waiting" with Undo (board, Activity). |
| R22.4h | F22.4 | V3 | Activity row "Routed #40 to Support › Fix" meta "Jev said Fix at 0.71, below 0.85, so you picked" (board, Activity). |

### Per-feature restore table, app.tsx (applies to: 6, 7, 8)

| Id | Feature | D4 id | Design elements D6 restores (and where) |
| --- | --- | --- | --- |
| R22.4i | F22.4 | W2 | `DecisionNode` sub "Jev · 0.85", `C.jev` on `Diamond`, `DecisionNode` and the minimap, the Decision palette hint, Inspector "Decided by" option "Rules, then Jev", exit option "Checks, then Jev", "Sure at", `DecRef` notes ("Jev reads the answer", "Decision point: UI check") (app, Workstreams). |
| R21.1b | F21.1 | T4 | `UiField` role switch with its suggestion, wizard step "UI testing" (`WSTEPS`), team page "UI testing · N", the problem "<role> has UI testing on but no UI tester.", `changeAgent` note `badUi`, `CapField` group "Added by UI testing", `uiMembers`, `UiChip`, `UiPicker` (up to 3 testers, "recommended" on Orca browser), `UiApp` and `UiT` stores (app, Teams). |
| R22.4j | F22.2, F22.4 | T5 | Role start "Checked by" with "Jev" and "Command, then Jev", `DecRef rolestart` (app, Teams). |
| R21.3b | F21.3 | X2 | `ArDec` kinds `ui` and `jev`, results `unsure` and `sure`, sample `decs` rows with "who: Jev · 0.62 · unsure", `decIc`, screenshot strip, "Deleted on …: Settings › Archive deletes screenshots after 30 days." (app, Archive). |
| R21.3c | F21.3 | X3 | Export ▾ item "Screenshots (folder)", `evWhy`, `hasShots`, `gone` (app, Archive; not on the umbrella's id list, see Q1). |
| R21.3d | F21.3 | X4 | Brief against result evidence "UI check · 9 screenshots" (app, Archive). |
| R22.4k | F22.4 | X5 | Summaries, journey and timeline text naming Jev (`:1337, 1343, 1351, 1366, 1371, 1383, 1390`) (app, Archive). |
| R21.3e | F21.2, F21.3 | X6 | `ArchiveSettings` Evidence box "Delete screenshots and recordings after" (30 days, 90 days, Keep with the run), the warning when runs go first, `ArSet.rec`, and the impact line counting evidence (app, Settings › Archive). |

Restored but owned by two plans: the Jev line on the UI check card (R21.3a) is drawn here and read by F22.4; "Checks, then Jev" (R22.4i) is drawn here and read by F22.2 (`checks-then-jev`).

### Order of work (applies to: 2, 3, 4)

Board tabs first (Approvals, Inbox, Overview, Runs, Activity), then Settings, then `app.tsx` (Commands, Workstreams, Teams, Archive), then rebuild and `canvas.json`, then a verifier pass against the pre-D4 commit, D4's board and D5's. Each commit restores or ports whole blocks with their script values (D4 risk K1).

## Constraints

1. Follow AGENTS.md: edit design sources only; `WorkstreamFlow.js` comes from `node build.mjs` in `docs/designs/src/wsflow` after one `npm ci` there; no change under `src/`, `dev/`, `tests/`, `build.mjs`, `orca-plugin.json` or `dist/`.
2. Do not edit `DesignSystem.dc.html`, the four Sidebar boards, `Main.dc.html`, the Panel boards, the Roadmap boards or `RunReportOutcome.dc.html`. The canvas publish is the owner's.
3. Restoring must not leave a layout gap or an unbound `{{ name }}`; check at 1400 x 904, the board's fixed stage size.
4. Restore from the git commit named in `boardHidden` (`git show <sha>:docs/designs/project/Factory.dc.html`), never from a copy elsewhere.
5. Small commits on the session branch, one per task; never push or publish.

## Risks

K1 — D4 or D5 has not merged, or `boardHidden` does not name a commit, so D6 has no source — level 3 — guard: task 1 stops and reports — task 1
K2 — a restored block pulls in Ubuntu, Telegram, "Local model" or "Ask an agent" text with it — level 3 — guard: rg scans after every task, Requirement 5 — task 2
K3 — a restored or ported block binds to a script value D4 removed, or leaves one unbound (the Jev API sheet alone has seven references) — level 3 — guard: restore the block and its script values in one commit, `node --check` on the extracted `data-dc-script` after each task — task 4
K4 — D5 reworded a kept section (Agents rule line, `stuck` row, Gates note) and a pre-D4 restore overwrites it — level 3 — guard: port rows into the D5 version only; task 11 diffs those sections against D5's board — task 4
K5 — the M6 states row collides with the M5 row at y 4000 or D4's slots at y 1000 — level 2 — guard: read where D5 recorded its row, write y 5600 beside it, check the Factory page has no overlap — task 10
K6 — `WorkstreamFlow.js` rebuild produces unrelated diff (tool versions) — level 2 — guard: baseline rebuild diff empty before any edit — task 1
K7 — the umbrella's list of D4 ids misses a row an M6 feature needs (X3, I3, W3, W5 are not on it) — level 2 — guard: task 1 checks the note against the Per-feature tables and reports differences to the lead — task 1

## Open Questions

Q1 — The umbrella's id list (5.3 item 19) omits X3 (Export), I3 (routed-by chips) and the Jev parts of W3 and W5 (exit "Checks, then Jev"). Restore them? — blocks: none — pick: yes, as this plan does (R21.3c, R22.4f, R22.4i); section 3 gives each of them to F21.3 or F22.4, and the note D4 wrote names them as Jev rows.
Q2 — Draw Jev connected or not connected on the Decisions board? — blocks: none — pick: connected, with the "Not connected" pill and an empty-state line as one more state, so F22.4 draws only the sheet's own states on its board.
Q3 — Where does the digest line "Jev decided N, you undid M" appear? — blocks: none — pick: not on the board; D5's digest row has no body to port into. F22.3 draws it on its own states board if it wants one.

## Tasks

### 1. Pre-flight and baseline
- Role: ui-verifier
- After: none
- Files: none
- Done when: the report shows, with output: `jq -r '.notes.boardHidden.text' docs/designs/project/canvas.json` prints the note and its commit id and shows only F20 to F22, v2 and later lines; `git show <sha>:docs/designs/project/Factory.dc.html | wc -c` succeeds; `cd docs/designs/src/wsflow && npm ci && node build.mjs && git diff --stat -- ../../project/WorkstreamFlow.js` prints nothing; the extracted board script passes `node --check`; the note is compared with the Per-feature tables and each difference is listed (K7); the counts of `rg -ci "jev"`, `ubuntu`, `telegram` for the three source files are recorded for task 11; where D5 recorded the M5 row is noted.
- Screens: states every tab of the Factory board before any edit (the baseline); board Factory.dc.html
- Detail: If D4 or D5 is not merged or the note is missing, stop and tell the lead (K1). Edit nothing.

### 2. Board: Approvals, Inbox, Overview
- Role: builder-docs
- After: 1
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R21.3a, R22.4b, R22.4c, R22.3b, R22.4d, R22.4e, R22.4f and R22.2b are drawn with the Changes table's wording; `rg -n "Jev advises: approve|Jev advises: one more round|Decided by Jev|Conductor ⇄ Jev|Conductor decides \(Jev\)|Routed by Jev|Same as #33|Jev leans pass" docs/designs/project/Factory.dc.html` finds each string; `rg -ni "ubuntu|telegram|local model" docs/designs/project/Factory.dc.html` finds nothing; no Overview path or arrow ends at a missing node; the board script passes `node --check`.
- Screens: states Approvals with the UI check card (thumbnails, recording link, Jev line), plan gate with the Jev box, escalation with the Jev box, Decided by Jev list with Undo; Inbox with routed-by chips, the duplicate row and the Jev option; Overview with the Jev node and the round trips popover open; board Factory.dc.html
- Detail: Port into D4's and D5's versions of each block (their other edits stay). The recording link is drawn with its conditional note (Decision 7). Telegram stays removed (Requirement 5).

### 3. Board: Runs and Activity
- Role: builder-docs
- After: 2
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R20.2a, R22.4g and R22.4h are drawn; `rg -n "Run command|Commands run only in live runs|Manage commands in Settings|See it in Activity|Jev routed #43|Jev advised|instead of waiting|Jev said Fix at 0.71" docs/designs/project/Factory.dc.html` finds each string; the Run command menu is disabled with the sentence "Commands run only in live runs. This run has ended." on an ended run; the Activity Decisions pill is back with its tone; the scans of task 2 stay clean; the script passes `node --check`.
- Screens: states Runs report with the menu open, running, passed and on an ended run; Activity with the Decisions pill selected and the "instead of waiting" row; board Factory.dc.html
- Detail: The menu rows come from `window.__factoryCommands`, published by `app.tsx` (task 5 keeps `publishCmds`); until then the pre-D4 sample list stands in.

### 4. Board: Settings
- Role: builder-docs
- After: 3
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R22.1a, R22.2a, R22.3a, R22.4a and R20.1c are drawn; the section list has Commands and UI testing under "Agents and tools" with `data-commands-root` and `data-uitest-root` hosts; the Decisions table has the nine points of Decision 4 and the two advice rows; `rg -n "Set up the API|Use Jev for decisions|Kept in the macOS keychain|Sure at|Never decides alone|Every answer is logged|You can undo|Jev makes this call first" ...` finds each string; `rg -n "Local model|inject|order" ` in the Decisions block finds no row named so; D5's Agents, Capacity, Notifications, Skills and Gates text is unchanged; the script passes `node --check`.
- Screens: states Settings with Decisions not connected and connected, the API sheet open (untested, tested, connected), Agents with the Jev line, the section list with Commands and UI testing; narrow window; board Factory.dc.html
- Detail: Take `thr()`, `under()`, `dm*` and `jevPill` from the pre-D4 commit with the sheet's Esc branch (K3). Keep D4's wording of the card "Decisions are off" for the not-connected state; the connected state restores the pre-D4 intro. The `stuck` row keeps D5's picker and gains the Jev line.

### 5. app.tsx: Commands and the command panel
- Role: builder-ui
- After: 4
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows R20.1a and R20.1b are restored; `rg -n "CommandsApp|data-commands-root|New command in Settings|Manage in Settings|Pass or fail by|Run now|Used by" docs/designs/src/wsflow/app.tsx` finds each; the warning reads as in the Changes table (`rg -n "Orca joins" ...` finds nothing); `rg -ni "ask an agent|secrev|ubuntu" docs/designs/src/wsflow/app.tsx` finds nothing; `Cmds`, `cmdById`, `CmdPick` and `ResultChip` keep their props; `JUDGE` has three entries.
- Screens: states Settings › Commands list with a failed last result and the editor open on `e2e` with Run now passed, the editor with a multi-line command, Remove disabled while in use, the unsaved-changes guard, and the Workstreams command panel with the picker links and the judge field; board Factory.dc.html
- Detail: Requirement 1 and Decision 6. The result-file field is last in the editor (slip order). The Import note is text, not a button.

### 6. app.tsx: Workstreams
- Role: builder-ui
- After: 5
- Files: docs/designs/src/wsflow/app.tsx
- Done when: row R22.4i is restored; `rg -n "Checks, then Jev|Sure at|Jev · 0\.85|Jev reads the answer|Decision point: UI check" docs/designs/src/wsflow/app.tsx` finds each; the stored values `rules-then-jev` and `lead` are unchanged; seeded decision nodes show "Jev · 0.85" where the pre-D4 board did; the point picker lists the nine decide points; the D5 gate-panel sentence is unchanged; `C.jev` is used only by Jev nodes.
- Screens: states Workstreams with a decision node on "Jev · 0.85", the inspector with Decided by and Sure at, a stage with "Checks, then Jev", the palette hint, and a command block with the judge note; board Factory.dc.html
- Detail: D4's W3 and W5 wording changes stay for every other option; only the Jev options come back (Q1).

### 7. app.tsx: Teams
- Role: builder-ui
- After: 6
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows R21.1a (the `UiTestApp` body), R21.1b and R22.4j are restored; `rg -n "UiTestApp|data-uitest-root|UiPicker|UiField|UI testing · |has UI testing on but no UI tester|Added by UI testing|Checked by|Command, then Jev" docs/designs/src/wsflow/app.tsx` finds each; Ubuntu wording and "not on" chips are absent (`rg -ni "ubuntu|not on the" ...`); the Evidence line reads "Kept on this Mac with the run" and no ".conductor/runs/<run>/ui/" text remains; the recording switch carries its conditional note; D5's role panel "Fallback model" and missing-skill warning are unchanged.
- Screens: states role panel with the UI testing switch on and off and the suggestion, the wizard's UI testing step with three testers, the team page "UI testing · 2" and its problem, a role's capabilities with the "Added by UI testing" group, Settings › UI testing (App under test, four tester groups, Evidence, one-at-a-time note); board Factory.dc.html
- Detail: The Computer use permission note stays. The "Jev reads the same screenshots" switch is drawn as on the pre-D4 board.

### 8. app.tsx: Archive and Settings › Archive
- Role: builder-ui
- After: 7
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows R21.3b, R21.3c, R21.3d, R21.3e and R22.4k are restored; `rg -n "Screenshots \(folder\)|UI check · 9 screenshots|Delete screenshots and recordings after|Keep with the run|Deleted on" docs/designs/src/wsflow/app.tsx` finds each; `rg -n "zip" docs/designs/src/wsflow/app.tsx` finds nothing in the Export menu; the sample runs show a Jev row "Jev · 0.62 · unsure" and a UI check strip; cost and tokens stay removed (X1); the impact line counts evidence.
- Screens: states Archive Decisions and checks with a UI check row and strip, a Jev row, the Export menu, Brief against result with "UI check · 9 screenshots", a run whose screenshots were deleted, and Settings › Archive with the Evidence box and the runs-go-first warning; board Factory.dc.html
- Detail: Rewrite D4's lead-named summaries back to Jev only where the pre-D4 text named Jev (X5); facts and times do not change.

### 9. Rebuild and test pages
- Role: builder-docs
- After: 8
- Files: docs/designs/project/WorkstreamFlow.js, docs/designs/src/wsflow/test/u1.html, docs/designs/src/wsflow/test/u2.html, docs/designs/src/wsflow/test/a7.html, docs/designs/src/wsflow/test/c1.html
- Done when: `cd docs/designs/src/wsflow && node build.mjs` succeeds; each remaining test page, opened in headless Chrome (`--headless=new --virtual-time-budget=9000 --window-size=1440,1500 --dump-dom`), ends with `<pre id="res">` showing `err:[]`; `u1` and `u2` click the UI testing step again and `a7` its screenshot and export clicks; `git diff --stat` shows `WorkstreamFlow.js` changed only by the rebuild.
- Screens: states Teams pages u1 and u2 with the UI testing step, Archive page a7 with the export click, Workstreams page c1 with a Jev node; board Factory.dc.html
- Detail: Restore the pre-D4 click steps only for the elements D6 restores; `u3` stays deleted.

### 10. canvas.json
- Role: builder-docs
- After: 4, 9
- Files: docs/designs/project/canvas.json
- Done when: the M6 states row is reserved beside the M5 row's record: y 5600, x = 1480 × n (F20.1 0, F20.2 1, F21.1 2, F21.3 3, F22.4 4), below M5's row at y 4000; `node -e "JSON.parse(require('fs').readFileSync('docs/designs/project/canvas.json','utf8'))"` exits 0; `jq -r '.notes.boardHidden.text' docs/designs/project/canvas.json | rg -i "jev|F20|F21|F22|commands|ui testing|screenshots|run command"` finds nothing; it still lists Telegram, Plan with AI, Enhance with AI, cost and tokens and the illustrative team cards; `factoryNote` lists the eleven Settings sections; the other note positions and `boardHidden`'s x -560 are unchanged.
- Screens: states the Factory page of the canvas with the notes visible and not overlapping, `boardHidden` short and readable, the two reserved rows empty; board Factory.dc.html
- Detail: Edit the two note texts and record the M6 row; do not reformat other notes. If nothing remains of Jev, F20, F21 and F22 the note says what is still hidden and why.

### 11. Verification against the pre-D4, D4 and D5 boards
- Role: ui-verifier
- After: 9, 10
- Files: none
- Done when: a written verdict names G1 to G5 as met or not with file evidence and commands: the Requirement 5 scans; every row id of the three Per-feature tables found on the board or in `app.tsx` (`rg` the quoted string per row); `git diff --stat` lists only `Factory.dc.html`, `app.tsx`, `WorkstreamFlow.js`, test pages and `canvas.json`; `git diff --quiet -- docs/designs/project/DesignSystem.dc.html` exits 0; D4's and D5's edits in the kept sections (Agents, Capacity, Notifications, Skills, Gates note, quiet-hours banner, escalation cards, `stuck` picker, role panel Fallback model) are unchanged against D5's board; `jq` shows the rest of `boardHidden`; the sidebar boards' diff is empty. Findings go to the lead, not fixed.
- Screens: states every changed tab compared with the pre-D4 commit and D5's board, one screenshot at 1440 x 900 per tab; board Factory.dc.html
- Detail: Where the canvas runtime does not bind in the emulator, say so; the owner's check stands in.

### 12. Review
- Role: reviewer
- After: 11
- Files: none
- Done when: every Requirement and Decision is cited with file and line evidence; each row of the Changes table matches the umbrella's sections 3 and 4 and decisions 2, 5, 6 and 9; findings go to the lead.

## Acceptance

1. `jq -r '.notes.boardHidden.text'` no longer names any F20 to F22 item and still names Telegram and the later candidates (task 10).
2. `rg -ni "ubuntu|telegram|conductor chat|local model|ask an agent|secrev"` over `Factory.dc.html`, `app.tsx` and `WorkstreamFlow.js` prints nothing (task 11).
3. Each row id of the three Per-feature restore tables is found on the board or in `app.tsx` by the quoted string (task 11 report).
4. The multi-line warning, "Kept on this Mac with the run", "Screenshots (folder)", the recording's conditional note and the nine-point Decisions table are on the board (screenshots, task 11).
5. The UI check card carries "Send back to the team" and "Pass it" and the Jev line; the Run command menu is disabled on an ended run (screenshots, task 11).
6. `canvas.json` parses, the M6 row is reserved at y 5600 and `DesignSystem.dc.html` is unchanged (`git diff --quiet`, task 11).
7. The board script passes `node --check`; test pages end with `err:[]`; `node build.mjs` reproduces the committed `WorkstreamFlow.js` (tasks 4, 9, 12).
8. `git diff --stat` lists only `Factory.dc.html`, `app.tsx`, `WorkstreamFlow.js`, the test pages and `canvas.json` (task 11).

## Gates

1. Before task 2: D4 and D5 are merged, `boardHidden` names the commit, and the baseline is clean. (proves: G4)
2. After tasks 2 to 4: the Requirement 5 scans are clean and the board script parses. (proves: G1, G2)
3. After tasks 5 to 9: `node build.mjs` succeeds and every test page ends with `err:[]`. (proves: G1, G2, G3)
4. After tasks 10 and 11: `canvas.json` parses, `DesignSystem.dc.html` is unchanged, and the verifier lists only intended differences. (proves: G4, G5)
5. Before the PR: the lead runs the scans, `node build.mjs` once more and `npm run typecheck` to show `src/` is untouched. No push, PR or canvas publish by the team. (proves: G4)
6. Owner check on the canvas, not run by the team: Rohit publishes (`publish_files`, mode "patch", `project/Factory.dc.html`, `project/WorkstreamFlow.js`, `project/canvas.json`) and walks Approvals, Inbox, Overview, Runs, Activity, Workstreams, Teams, Archive and every Settings section: the M6 elements are drawn, nothing from v2 is. (proves: G1, G2, G3, G5)

## Not in scope

1. The states boards of F20.1, F20.2, F21.1, F21.3 and F22.4 (empty list, failed run, scan with no tester, no evidence, Jev errors): each feature plan draws them on its own board in the M6 row D6 reserves; F21.3 adds `FactoryEvidenceStates.dc.html` and F22.4 `FactoryJevStates.dc.html`.
2. New Activity rows for UI checks ("UI check sent back to ui", "UI check passed · 9 screenshots") and the digest line "Jev decided N, you undid M": they have no pre-D4 source; F21.3 and F22.3 draw them.
3. Telegram and the Overview Telegram node (v2), "Local model", `inject`, `order`, "Ask an agent" (decisions 6 and 9), "Plan with AI" and "Enhance with AI" (later candidates), cost and tokens (not recorded), the Language switch (no owner).
4. The four Sidebar boards (their Jev and UI-check elements are already drawn there) and `DesignSystem.dc.html`.
5. Any `src/`, `dev/` or `tests/` change, and `tests/ui` snapshots: the feature plans own them.
6. Publishing to the canvas and pushing: the owner's.
