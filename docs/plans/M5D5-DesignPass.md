# M5 D5: Design pass
Template: conductor-plan v1
Status: approved (Rohit, 2026-12-16)
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m5-build.team.json

## Goal

G1: `Factory.dc.html` and `app.tsx` draw again every element the umbrella (section 3) gives to F16.3, F17.1, F17.1b, F17.2, F18 and F19, with the umbrella's changes, and `boardHidden` no longer lists them.
G2: No Ubuntu text, host column or host choice, no "conductor chat", and no Jev, Commands, UI testing or Telegram element comes back with the restored parts.
G3: Stall watch and Daily digest read "Conductor · no agent"; Capacity lists a cap per workstream the project has; Notifications has the item-state legend and no chat line; a quiet-hours banner exists; the escalation reasons `out-of-credits`, `agent-off` and `stalled` are drawn.
G4: `canvas.json` parses, `boardHidden` keeps only the rows that belong to M6, v2 or later, and `DesignSystem.dc.html` is byte-identical.
G5: Each M5 feature plan can cite one table (Design, "Per-feature restore table") for the design elements it builds from, and add only its new states on its own board.

## Overview

Roadmap context: D5, milestone M5 "Runs unattended". Part of [M5: Runs unattended](./M5-RunsUnattended.md) section 4 "D5. Design pass" (one PR on `Factory.dc.html` and `app.tsx`), section 3 (screen by screen owners and the **Changed** and **New** marks) and section 5.4 collision point 5 (D5 is the only M5 edit of those two files; feature plans add states only).

D5 undoes, for four cards only, what [M4 D4](./M4D4-DesignPass.md) removed. D4 deleted every element M4 does not build and listed it in the `boardHidden` note of `canvas.json`, naming the full board by commit. D5 reads that note, takes the named commit as its source, and puts back exactly the F16 to F19 rows, edited by the umbrella's decisions 2, 5, 6 and 8. It does not redraw M6 or v2 rows (Jev, Commands, UI testing, Telegram). It builds on D4's board and on the F15.1 Settings shell, F12.1 header, F12.3 run report, F12.5 Activity, F14.2 role panel and F13.1 and F13.2 gate and stage panels ([M4F12.1](./M4F12.1-BoardShell.md), [M4F12.3](./M4F12.3-RunsTab.md), [M4F12.5](./M4F12.5-ActivityTab.md), [M4F13.2](./M4F13.2-WorkstreamsEdit.md), [M4F14.2](./M4F14.2-RolePanelCapabilities.md), [M4F15.1](./M4F15.1-SettingsShellIntakeAutomations.md), [M4F15.2](./M4F15.2-SettingsGatesDecisionsArchive.md)), and on [M2F10](./M2F10-ApprovalsQueue.md) for the card actions.

D4 is on main: the `boardHidden` note in `canvas.json` names the pre-D4 commit, `a687b1b7911d3d3020b499e612a286877fbbb074`, in its `source` field and its text. That commit is the source for every restored element. D4 pointed its restore at "F16 to F22 restore their part from the pre-D4 commit when their plan says so"; this plan is that plan for F16 to F19.

Hidden, not faked still holds. After D5 the board draws M5 elements from M5 data; the Jev call on "wait or switch" and the Jev line under "When a member runs out" stay hidden until F22. Search both versions by the quoted string, not by line number. Later M4 work also changed the board: the Settings tab it draws is read-only (a "Read-only" badge, no switches, columns Configured trigger, Runs as configured and Status). Controls come back with this plan, in the pre-D4 board's style. D5 draws no save or confirm step and waits for no Settings PR: PR 1 (#250, `docs/plans/BoardSettingsPolish.md`) and PR 2 (#251) are merged to `origin/main` and did not touch the canvas files. In the product the board proposes a change and the verified sidebar confirms it (Rohit, 2026-12-16); that shared flow is PR 2 (`docs/plans/BoardSettingsProposeConfirm.md`). Only the feature plans' Settings code needs these PRs.

## Requirements

1. Restore from the pre-D4 commit the parts named in the Per-feature restore table, in `docs/designs/project/Factory.dc.html` (board) and `docs/designs/src/wsflow/app.tsx` (role panel, gate and stage panels), with the template block and its script values restored together. Sections D4 deleted come back whole; sections D4 kept and rewrote are not replaced: the hidden rows are ported into D4's version (Decision 2). The built `docs/designs/project/WorkstreamFlow.js` is rebuilt by `node build.mjs`, never edited by hand.
2. The umbrella's changes apply to every restored row (Changes table). Restored text that the table does not change is taken from the pre-D4 board unchanged, and D4's other edits in a kept section stay as they are.
3. `boardHidden` loses the lines for the items D5 restores: model limit chip and slots (header), Retry on another model (Approvals), out of credits and replaced and skills chip (Runs), credit moves and stall watch (Activity), fallback model (Teams), `stuck` (Decisions), Quiet hours, Capacity, Agents and fallbacks, Notifications, Skills (Settings). Lines for F20 to F22 and v2 stay unchanged. Its text says what remains.
4. Escalation cards for the three new reasons are drawn on Approvals (Requirement 5 of the table), with the actions F10's `CARD_ACTIONS` table will hold.
5. `rg -ni "jev|ubuntu|telegram|conductor chat" ` over `Factory.dc.html`, `app.tsx` and `WorkstreamFlow.js` finds only what D4 left allowed (none, as D4's Requirement 2). The sample items and numbers of the three tabs are not changed except where a restored row needs one.
6. `canvas.json` parses; each restored state records its final board rectangles (x, y, width, height) in the manifest, so M6 can place its boards without overlap; `factoryNote` text is updated so it does not contradict the restored Settings sections (D4 wrote nine tabs and five sections; D5 lists nine sections: Automations, Intake, Agents, Capacity, Notifications, Skills, Gates and guardrails, Decisions, Archive).
7. No new colour, component or dependency: tokens come from the board's inline values and `DesignSystem.dc.html`, which is not edited.

## Decisions

1. The source of truth for every restored element is the pre-D4 commit, not memory or the umbrella's prose; where the umbrella names a change (Changes table) the umbrella wins. (applies to: 2, 3, 4)
2. Restore whole only the sections D4 deleted: Settings › Agents, Capacity, Notifications, Skills and the Limit messages drawer. In sections D4 kept and rewrote (header, Automations, Gates, Decisions, Approvals card, Runs embed, Activity, Overview, role panel, gate panel), port the hidden rows into D4's version; never replace the section. Task 7 checks D4's other edits there are unchanged. (applies to: 2, 3, 4)
3. Settings group names: D4 left Factory (Automations, Intake, Archive) and Safety (Gates and guardrails, Decisions). D5 makes Factory hold Automations, Intake, Capacity, Notifications and Archive (as on the pre-D4 board, F15.1 Screens 2 and F17.1), and adds a group "Agents and tools" holding Agents and Skills. "Capacity and hosts" is renamed "Capacity" in every place. (applies to: 3, 6)
4. The Agents section keeps the agent table with its On switch, models and default effort, and the "At once" column (F17.1b), which reads the same Capacity numbers (umbrella 3.8; 0 to 6, 0 means none, counted across this Mac). Its "Jev makes this call first" note is not restored (F22); the rule line reads "This rule applies: Decisions are off". (applies to: 3)
5. Stall watch and Daily digest rows keep their pre-D4 description and last-run text; the "Runs as configured" cell reads "Conductor · no agent" and is text, not a picker (umbrella decision 2; same form as D4's F14 for the other rows). (applies to: 3)
6. The quiet-hours banner is new, so there is no pre-D4 source: it reuses the paused banner's markup and tone and reads "Quiet hours until 07:00: nothing new starts". The pause banner wins when both hold. (applies to: 2)
7. The escalation reasons are drawn as Approvals cards in the existing escalation card style, each with its heading, one sentence and the actions F10's table will hold; the sentences and actions are one wording table in the Changes table, which F16.2, F16.3 and F17.2 copy. (applies to: 2)
8. Restored sample data keeps the board's story (Haiku 5.5 limited until 15:00, `ui` replaced by `ui 2` on Sonnet 5.5, #52, `bug-fix` nudged at #40); no item is renumbered. (applies to: 2, 3)
9. D5 edits no `src/` code and adds no `tests/ui` file; the rule for new UI states applies to the feature plans. D5 is a design canvas PR checked by text scans, the board script parse, the test pages and the emulator, the same as D4. (applies to: 5, 7)

## Design

### Changes table (umbrella section 3, section 7 decisions 2, 5, 6, 8; review V1, V3, V6, V9) (applies to: 2)

| Element | Change from the pre-D4 board |
| --- | --- |
| Header chip "Haiku 5.5 limited · resets 15:00 →" | Kept; one chip per limited model, earliest reset first; click opens Settings › Agents. |
| Strip In flight "6 of 6 slots" | Kept; also in the header count. |
| Paused strip | Add the quiet-hours banner (Decision 6), with the same sentence as the sidebar hold reason. |
| Overview automation node | "Sweeps intake, nudges teams" returns; Team cards gain a state "out of credits" or "waiting for a reset". |
| Approvals escalation card | The button reads "Retry on Opus 5.5" again (next model in the chain for the lead). Three new cards, one wording table (below). |
| Runs and run report | "ui" out of credits and "replaced", counter "Members 4 · 1 replaced", legend "out of credits", member chip "Skills: …". |
| Activity | "Moved ui from … to … · usage limit, resets 15:00 · fallback chain" (kind Conductor); "Stall watch nudged bug-fix · #40 · no output for 15 min" (kind Automations); "Daily digest" row that opens the digest (new). |

### Changes to Settings (applies to: 3)

| Element | Change from the pre-D4 board |
| --- | --- |
| Settings › Automations | Quiet hours block, Stall watch row (trigger "After 15 min with no progress") and Daily digest row return, "Conductor · no agent". |
| Settings › Agents | Agent table, Fallback chains, "When a member runs out" (Switch now, Wait if reset ≤ 30 min else switch, Ask me), Limit messages with "+ Add a phrase" and "Also counts: failed right after start, twice on the same model". The `agent-off` state shows an agent switched off. Footer of the At once column: "counted across this Mac". The Limit messages sheet tags a phrase "unverified" (F16.3 wires it). |
| Settings › Capacity | Items in flight (1 to 12); one cap per workstream the project has (stepper 0 to 6; not Development, Support, Docs fixed); no Team runs host, no Conductor host. In Factory, after Intake. |
| Settings › Notifications | Rows: A gate waits for me, An item escalates (with its own switch "Also comment on the GitHub issue", off by default, key `notifications.escalationIssueComment`), Something ships (via digest; no "Turn on the digest" link), An agent runs out of credits, During quiet hours (switch "Hold until the hours end", maps to `duringQuietHours: "hold"`). The quiet-hours text reads "From 22:00 to 07:00 nothing reaches you; it arrives at 07:00, as one summary when several wait." The gate row reads "Orca notification." The item-state icon legend (▶ ◷ ! ▲ ✓) is added here (F12.1 note). |
| Settings › Skills | Mac only: "Mac 2 min ago", Rescan, table of skill or tool, kind, agents that can use it, given to; "How a member gets its skills". No Ubuntu column or text. |
| Settings › Gates | The note returns to three limits: "Three limits can send an item to you, and the first one reached wins: stall watch after 2 nudges, the rework limit after N rounds, or 4 h in one stage." |
| Settings › Decisions | The `stuck` point ("Stuck or out of credits") is an eighth row in D4's S7 table, its own setting `decisions.stuck.fallback`, picker "Escalate to you" / "Hold the item for you" (the Agents policy decides first; this row decides what happens after Ask me or an exhausted chain). The Jev wording of its pre-D4 row is not restored. |

### Escalation card wording (applies to: 2)

F16.2, F16.3 and F17.2 copy this table.

| Reason | Sentence | Actions |
| --- | --- | --- |
| `out-of-credits` | "Claude · Haiku 5.5 hit its usage limit (resets 15:00). No other model in its chain is free." With policy Ask me: "… Your rule is Ask me." | Retry on <model> when one is free; Take over |
| `agent-off` | "Codex is turned off in Settings › Agents, and this stage's team uses it." | Retry; Take over |
| `stalled` | "No progress for 45 min; 2 nudges got no answer." | Take over only (the team is still running; a Retry would start a second lead) |

### Changes to app.tsx (applies to: 4)

| Element | Change from the pre-D4 board |
| --- | --- |
| Team role panel | "Fallback model" returns as an optional override under "Model" (with any helper D4 removed, per M4-13; `ALL_MODELS` is still there); warning on a skill or MCP server not installed on the Mac (replaces D4's removal of the Ubuntu text). |
| Workstreams | Gate panel sentence "You get an Orca notification; Settings › Notifications" (the Escalate after line); stage block warning when a stage gives a skill the Mac lacks. |

### Per-feature restore table, header to Activity (applies to: 2, 7)

Feature plans cite this table by row id. "Board" is `Factory.dc.html`, "app" is `app.tsx`.

| Id | Feature | Design elements D5 restores (and where) |
| --- | --- | --- |
| R16.3a | F16.3 | Header chip and `goHaiku` navigation to Settings › Agents (board, header). |
| R16.3c | F16.3 | Approvals "Retry on Opus 5.5" and the `out-of-credits` card (board, Approvals). |
| R16.3d | F16.3 | Run report member "out of credits", "replaced", "Members 4 · 1 replaced", legend (board, Runs report embed). |
| R16.3e | F16.3 | Activity row "Moved ui from … to …" (board, Activity). |
| R16.3f | F16.3 | Overview team-card state "out of credits" / "waiting for a reset" (board, Overview). |
| R17.1a | F17.1, live with F17.1b | "6 of 6 slots" on the strip and the header count (board). |
| R17.2c | F17.2 | Activity "Stall watch nudged bug-fix …"; the `stalled` escalation card (board). |
| R18b | F18 | Daily digest row in Automations ("Conductor · no agent") and the Activity "Daily digest" row (board). |
| R19b | F19 | Run report member chip "Skills: …" (board, Runs report embed). |

### Per-feature restore table, Settings and app (applies to: 3, 7)

| Id | Feature | Design elements D5 restores (and where) |
| --- | --- | --- |
| R16.3b | F16.3 | Settings › Agents: agent table without the "At once" column (that column is R17.1b), Fallback chains, "When a member runs out", Limit messages drawer (board, Settings). |
| R16.3g | F16.3 | Settings › Decisions `stuck` row (board). |
| R16.3h | F16.3 | Role panel "Fallback model" (app, Teams). |
| R17.1b | F17.1 (Capacity), F17.1b (At once column) | Settings › Capacity in Factory (Items in flight, per-workstream caps 0 to 6) and the "At once" column and "lowest limit wins" note in Agents (board, Settings). |
| R17.2a | F17.2 | Quiet hours block in Automations; the quiet-hours banner (board, Settings and header). |
| R17.2b | F17.2 | Stall watch row ("Conductor · no agent"); Overview "nudges teams" (board). |
| R17.2d | F17.2 | Third limit in the Gates note (board, Settings). |
| R18a | F18 | Settings › Notifications with the state legend; the quiet-hours row (board). |
| R18c | F18 | The gate panel sentence about the Orca notification (app, Workstreams). |
| R19a | F19 | Settings › Skills, Mac only (board). |
| R19c | F19 | Role panel and stage block warnings for a skill or MCP server missing on the Mac (app). |

Restored but owned by two plans: the `agent-off` card is drawn with R16.3c and raised by F16.2b (an agent that is off); the quiet-hours banner (R17.2a) is also the paused-banner variant F17.2 wires.

### Order of work (applies to: 2, 3, 4)

Sections D4 deleted come back whole; kept sections get the rows ported in (Decision 2). Header and Approvals first, then Runs and Activity, then Settings (one section at a time), then `app.tsx`, then rebuild and `canvas.json`, then a verifier pass against the pre-D4 commit and D4's board. Each commit restores or ports whole blocks with their script values (D4 risk K1).

## Constraints

1. Follow AGENTS.md: edit design sources only; `WorkstreamFlow.js` comes from `node build.mjs` in `docs/designs/src/wsflow` after the lead's one `npm ci` there; no change under `src/`, `dev/`, `tests/`, `build.mjs`, `orca-plugin.json` or `dist/`.
2. Do not edit `DesignSystem.dc.html`, the four Sidebar boards, `Main.dc.html`, the Panel boards, the Roadmap boards or `RunReportOutcome.dc.html`. The canvas publish is the owner's.
3. Removing and restoring must not leave a layout gap or an unbound `{{ name }}`; check at 1400 x 904, the board's fixed stage size.
4. Restore from the git commit named in `boardHidden` (`git show <sha>:docs/designs/project/Factory.dc.html`), never from a copy elsewhere.
5. Small commits on the session branch, one per task; never push or publish.
6. `<base>` in a command is the base branch named in the run request.

## Risks

K1 — the commit named in `boardHidden` is not in the builder's clone, so D5 has no source — level 3 — guard: task 1 reads it with `git show` and stops if that fails — task 1
K2 — a restored block pulls in Jev, Ubuntu or "conductor chat" text with it — level 3 — guard: rg scans after every task, Requirement 5 — task 2
K3 — a restored or ported block binds to a script value D4 removed, or leaves one unbound — level 3 — guard: restore the block and its script values in one commit, `node --check` on the extracted `data-dc-script` after each task — task 3
K4 — feature states boards collide with D4 — level 2 — guard: preserve D4 slots, use y 6200 below its maximum occupied bottom y 6100, and check the full merged manifest and rendered layout — task 6
K5 — another branch edits `Factory.dc.html` while D5 runs (Settings PR 2 is merged and did not) — level 2 — guard: D5 owns the canvas files until it merges; task 1 records the state of the board, and if it changed, the lead keeps the newer shell and re-applies the restore — task 1
K6 — `WorkstreamFlow.js` rebuild produces unrelated diff (tool versions) — level 2 — guard: baseline rebuild diff empty before any edit — task 1

## Open Questions

Q1 — Where does the Skills section sit if M5 ships F19 last? — blocks: none — pick: restore it in D5 anyway; a section the shell does not register stays hidden by F15.1's `HIDDEN_SECTIONS`, so the board and the product agree when F19 lands.
Q2 — Do the restored Settings sections wait for the F15.1 shell? — blocks: none — pick: no; D5 edits the board, and D4's Settings is already the shell the F15.1 plan draws.
Q3 — What happens to the page-level "Read-only" badge in Settings once D5 restores controls? — blocks: none — pick: remove the badge; existing rows in Automations, Intake, Archive, Gates and Decisions keep their read-only form, and only the rows and sections D5 restores show controls, with the Stall watch and Daily digest switches in the Status column.

## Tasks

### 1. Pre-flight and baseline
- Role: ui-verifier
- After: none
- Files: none
- Done when: the report shows, with output: `jq -r '.notes.boardHidden.source' docs/designs/project/canvas.json` prints `a687b1b7911d3d3020b499e612a286877fbbb074`; `git show <sha>:docs/designs/project/Factory.dc.html | wc -c` succeeds; `cd docs/designs/src/wsflow && node build.mjs && git diff --stat -- ../../project/WorkstreamFlow.js` prints nothing; the extracted board script passes `node --check`; and the counts of `rg -ci "jev"`, `ubuntu`, `telegram` for the three source files are recorded for task 7.
- Screens: states every tab of the Factory board before any edit (the baseline); board Factory.dc.html
- Detail: Before this task the lead runs `npm ci --prefix docs/designs/src/wsflow` once. If the commit cannot be read, stop and tell the lead (K1). Edit nothing.

### 2. Board: header, Overview, Approvals, Runs, Activity
- Role: builder-tests-docs
- After: 1
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R16.3a, R16.3c, R16.3d, R16.3e, R16.3f, R17.1a, R17.2b (Overview), R17.2c, R18b (Activity row) and R19b of the Per-feature table are drawn with the Changes table's wording; the quiet-hours banner and the three escalation cards exist; `rg -n "Haiku 5.5 limited|of 6 slots|nudges teams|Retry on Opus 5.5|out of credits|1 replaced|Skills: |Moved ui from|Stall watch nudged|Quiet hours until 07:00|Daily digest" docs/designs/project/Factory.dc.html` finds each string at least once; `rg -ni "jev|ubuntu|telegram|conductor chat" docs/designs/project/Factory.dc.html` finds nothing; the board script passes `node --check`.
- Screens: states header chip and strip, header paused and in quiet hours, Overview with a team card out of credits, Approvals with an escalation card on each of out-of-credits, agent-off and stalled, Runs report with Members 4 · 1 replaced, Activity with the moved, nudged and digest rows; board Factory.dc.html
- Detail: Port the hidden rows from the pre-D4 commit into D4's version of each kept block (D4's header, Approvals, Runs, Activity and Overview edits stay), then apply the Changes table. Rows of a restored block whose text is Jev or Ubuntu are rewritten per Requirement 5; do not restore the Decisions filter or Jev rows.

### 3. Board: Settings
- Role: builder-tests-docs
- After: 2
- Files: docs/designs/project/Factory.dc.html
- Done when: rows R16.3b, R16.3g, R17.1b, R17.2a, R17.2b (Stall watch row), R17.2d, R18a, R18b (Daily digest row) and R19a are drawn; the section list has Agents and Skills under "Agents and tools" and Intake, Capacity, Notifications and Archive in Factory (Decision 3); `rg -n "Capacity and hosts|Team runs host|Conductor host|Ubuntu|conductor chat|Claude · Haiku 5.5 · low" docs/designs/project/Factory.dc.html` finds nothing in Settings (the last pattern is the old Runs-as picker); `rg -n "Conductor · no agent" ...` finds the Stall watch and Daily digest rows; the Gates note names three limits; the Notifications row reads "nothing reaches you; it arrives at 07:00" and has the GitHub comment switch and the hold switch; every "Settings ›" link points at a section that exists; the script passes `node --check`.
- Screens: states Settings with each of Automations (quiet hours, stall watch, daily digest), Agents (table, chains, policy, Limit messages open), Capacity (caps per workstream), Notifications (legend), Skills (Mac only), Gates, Decisions with the stuck row; narrow window; board Factory.dc.html
- Detail: Capacity lists the project's workstream ids, not fixed names. The Agents table keeps the On switch, Models it may use and Default effort. Keep D4's Decisions card and table (S7); add only the `stuck` row as an eighth row with its picker (Escalate to you, Hold the item for you; default Escalate to you). Agents, Capacity, Notifications and Skills come back whole; Automations, Gates and Decisions get rows ported into D4's version, not replaced.

### 4. app.tsx: role panel and Workstreams
- Role: builder-ui
- After: 3
- Files: docs/designs/src/wsflow/app.tsx
- Done when: rows R16.3h, R18c and R19c are done; `rg -n "Fallback model|Orca notification|Settings › Notifications" docs/designs/src/wsflow/app.tsx` finds the role field and the gate sentence; the Skills and MCP warning reads "is not installed on this Mac" and no Ubuntu wording remains (`rg -ni "ubuntu|jev" docs/designs/src/wsflow/app.tsx` finds nothing); the role data has `fallback` again and the preset roles keep every other field.
- Screens: states role panel for a fixed role with Fallback model empty and set, with a missing skill warning, a stage block with a skills warning, the gate block panel; board Factory.dc.html
- Detail: `fallback` on the role type `RoleT` is optional and the field sits under Model. The gate sentence goes under "Escalate after"; do not change D4's wording of that field.

### 5. Rebuild and test pages
- Role: builder-tests-docs
- After: 4
- Files: docs/designs/project/WorkstreamFlow.js, docs/designs/src/wsflow/test/u1.html, docs/designs/src/wsflow/test/u2.html, docs/designs/src/wsflow/test/c1.html
- Done when: `cd docs/designs/src/wsflow && node build.mjs` succeeds; each remaining test page, opened in headless Chrome (`--headless=new --virtual-time-budget=9000 --window-size=1440,1500 --dump-dom`), ends with `<pre id="res">` showing an empty error list (`err:[]`, or `"err":[]` on c1); `git diff --stat <base>...HEAD` shows `WorkstreamFlow.js` changed only by the rebuild.
- Screens: states Teams pages u1 and u2 with the role panel open, Workstreams page c1 with the gate panel open; board Factory.dc.html
- Detail: Edit a test page only if a restored element needs a new click step.

### 6. canvas.json
- Role: builder-tests-docs
- After: 3, 5
- Files: docs/designs/project/canvas.json
- Done when: reserve y 6200, x = 1480 × n (F16.3 at 0, F17.1 at 1, F17.2 at 2, F18 at 3, F19 at 4), below D4's maximum bottom y 6100; preserve D4 entries, validate JSON and confirm `boardHidden` no longer names M5 items while retaining F20 to F22 and Telegram, `factoryNote` lists nine Settings sections, and note positions are unchanged.
- Screens: states the Factory page of the canvas with the notes visible and not overlapping, `boardHidden` readable; board Factory.dc.html
- Detail: Edit the two note texts and record the row; slot x values are 0, 1480, 2960, 4440, 5920. Do not reformat other notes.

### 7. Verification against the pre-D4 board and D4's board
- Role: ui-verifier
- After: 5, 6
- Files: none
- Done when: a written verdict names G1 to G5 as met or not with file evidence and commands: the Requirement 5 scans; every row of the Per-feature table found on the board or in `app.tsx` (`rg` the quoted string per row); the three new escalation cards present; `git diff --stat <base>...HEAD` lists only `Factory.dc.html`, `app.tsx`, `WorkstreamFlow.js`, test pages and `canvas.json`; `git diff --quiet <base>...HEAD -- docs/designs/project/DesignSystem.dc.html` exits 0 (tokens unchanged); D4's other edits in the kept sections (Runs-as text, S7 Decisions rows, T5 Starts when) are unchanged (diff against D4's board); `jq` shows the rest of `boardHidden`; `git diff <base>...HEAD` of the sidebar boards and `FactoryShell.dc.html` (which draws the header scope switch) is empty. Findings go to the lead, not fixed.
- Screens: states every changed tab compared with the pre-D4 commit and D4's board, one screenshot at 1440 x 900 per tab; board Factory.dc.html
- Detail: Where the canvas runtime does not bind in the emulator, say so; the owner's check stands in.

### 8. Review
- Role: reviewer
- After: 7
- Files: none
- Done when: every Requirement and Decision is cited with file and line evidence; each row of the Changes table matches the umbrella's section 3 and section 7; findings go to the lead.

## Acceptance

1. `jq -r '.notes.boardHidden.text'` no longer names any F16 to F19 item and still names F20 to F22 and Telegram (task 6).
2. `rg -ni "jev|ubuntu|telegram|conductor chat"` over `Factory.dc.html`, `app.tsx` and `WorkstreamFlow.js` prints nothing (task 7).
3. Each row id of the Per-feature restore table is found on the board or in `app.tsx` by the quoted string (task 7 report).
4. Stall watch and Daily digest rows read "Conductor · no agent"; Capacity has no host rows and a cap per workstream; the Notifications gate row reads "Orca notification." with the state legend; the quiet-hours banner exists (screenshots, task 7).
5. The three new escalation cards are on Approvals (screenshots, task 7).
6. `canvas.json` parses and `DesignSystem.dc.html` is unchanged (`git diff --quiet <base>...HEAD`, task 7).
7. The board script passes `node --check`; test pages end with `err:[]`; `node build.mjs` reproduces the committed `WorkstreamFlow.js` (tasks 3, 5, 8).
8. `git diff --stat <base>...HEAD` lists only `Factory.dc.html`, `app.tsx`, `WorkstreamFlow.js`, the test pages and `canvas.json` (task 7).

## Gates

1. Before task 2: the commit in `boardHidden` is readable and the baseline is clean. (proves: G4)
2. After tasks 2 to 4: the Requirement 5 scans are clean and the board script parses. (proves: G1, G2, G3)
3. After task 5: `node build.mjs` succeeds and every test page ends with `err:[]`. (proves: G1, G2)
4. After tasks 6 and 7: `canvas.json` parses, `DesignSystem.dc.html` is unchanged, and the verifier lists only intended differences. (proves: G4, G5)
5. Before the PR: the lead runs the scans, `node build.mjs` once more and `npm run typecheck` to show `src/` is untouched. No push, PR or canvas publish by the team. (proves: G4)
6. Owner check on the canvas, not run by the team: Rohit publishes (`publish_files`, mode "patch", `project/Factory.dc.html`, `project/WorkstreamFlow.js`, `project/canvas.json`) and walks header, Approvals, Runs, Activity and every Settings section: the M5 elements are drawn, nothing from M6 or v2 is. (proves: G1, G2, G3, G5)
7. M5 exit, owner only: after all five feature boards merge, patch-publish the changed canvas files with the final manifest and check the merged layout for overlap; separate from check 6. (proves: G5)

## Not in scope

1. Jev rows, the Jev line under "When a member runs out", decision modes and thresholds, and the "switched ui instead of waiting" decision row: F22 (M6).
2. Run command and Settings › Commands: F20 (M6). UI testing, the UI check evidence and screenshots: F21 (M6). Telegram: v2.
3. The five feature plans draw and register their own states boards in D5's reserved row at y 6200, x = 1480 × n (F16.3 0, F17.1 1, F17.2 2, F18 3, F19 4; F17.1b adds to F17.1's board); D5 adds no board there.
4. Any `src/`, `dev/` or `tests/` change, and `tests/ui` snapshots: the feature plans own them.
5. Redrawing the Language switch: no owner (umbrella 5.3 item 9, a later candidate).
6. Publishing to the canvas and pushing: the owner's.
