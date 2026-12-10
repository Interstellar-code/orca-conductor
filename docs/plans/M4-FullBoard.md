# M4: Full board (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all eight recommendations in section 7 accepted). Nothing here is built yet; each feature still needs its own reviewed plan.
*   **Roadmap:** milestone M4 "Full board", reached by Dec 22, five cards: F12 "Board: Overview, Runs, Activity, Archive", F13 "Board: Workstreams canvas", F13.5 "Role start conditions and tab cleanup", F14 "Board: Teams editor and wizard", F15 "Board: Settings, all sections" ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW)).
*   **Covers:** the five cards, split into fourteen features (section 4), plus every item the M2 and M3 plans hand to "M4", "F12", "F13", "F14" or "F15" (section 2).
*   **Grounded in:** the Factory board (`Factory.dc.html`, all nine tabs and the thirteen Settings sections) and its React parts in `docs/designs/src/wsflow/app.tsx` (Workstreams canvas, Teams list, team page, wizard and role panel, Archive, Settings › Commands, UI testing and Archive), the preset flows in `WorkstreamFlow.js`, the `factoryNote` and `rmDash` canvas notes, the settled decisions on the risks board ("Full board opens in an Orca editor tab, the same way the team editor opens today"), and the polish brief `docs/designs/factory-polish-brief.md` (its five settled design decisions hold here).
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) with its Errata, the M2 feature plans `docs/plans/M2*.md`, and [M3-SidebarLive.md](./M3-SidebarLive.md) with its feature plans `docs/plans/M3F11.*.md`. Where a feature plan refines its umbrella, the feature plan wins.

--------------------------------------------------------------------------------

## 1. Goal

M2 builds the worker side of the factory. M3 puts the four sidebar tabs on top of it. M4 builds the **full board**: the Factory board in an Orca editor tab, with all nine tabs (Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings), and moves team editing, the run archive and flow editing out of the sidebar.

**Success criterion (same as M2 and M3):** the design is the judge. M4 is done when every element on the Factory board is drawn from live worker data and every button on it does what it says, in Orca, on this repo. Elements that belong to M5 to M7 or v2 are hidden, not faked (section 3 names each one and its owner).

**M4 exit:** Rohit opens the factory from the sidebar and, from the board alone:

1.  With the React Flow go verdict, edits the Support workstream on the canvas (adds a command check after QA, saves, sees the problem list clear). On the SVG fallback, edit controls are absent. On either renderer, watches a live item glow on its block in display mode.
2.  Creates a team with the wizard from a preset, gives one role a "Starts when: after builder is Done" condition, picks it for a stage, and sees the role start only after the builder reports done in the next run.
3.  With a proven and approved board principal, changes the rework limit and routing rules in Settings and sees the next item follow them. Otherwise verifies read-only Settings and that editor writes are unavailable.
4.  Finds yesterday's run in Archive by searching, opens its report, starts a follow-up run from it, and exports its Markdown summary.
5.  Reads the day's factory events in Activity, filtered to one item.

The exit requires S1's custom-editor go verdict. If S1 rules out the editor, do not claim this exit from another surface without an approved replacement plan.

The sidebar then has no More menu: Teams and History are gone from it, and "Open factory" and the full-board links are live.

## 2. What M2 and M3 hand to M4

Items the M2 and M3 plans name for "M4", "F12" to "F15". M4 owns them.

| From | What M4 does | Feature |
| --- | --- | --- |
| M3 decision 3; F11.1, F11.2, F11.4 | Show "Open factory" after the first real tab registers; enable sidebar Activity, Approvals See all and Workstreams links only when their own targets are ready | F12.1, F12.5, F12.6, F13.1 |
| M3 decision 2; F11.1 non-goal 4 | Remove Teams and History from the sidebar's More menu once the board's Teams tab and Archive tab ship, then remove the More menu | F12.4, F14.1 |
| F11.4 Q4 | Pause and resume every project at once (pause-all), from the board header under All projects | F12.1 |
| F11.4 G4, F11.2 | "Workstreams" link on sidebar Overview only; no link on approval cards | F13.1 |
| F11.5 Q7, decision 3 | Pass `boardHref` so the run report's "Where: Support › QA →" arrow opens the stage on the board | F12.3 |
| F11.5 Q5 | Record `itemId` (and the factory fields) in the archive index, so archived factory runs keep their factory line in Archive and "All runs" | F12.4 |
| F11.1 non-goal 4 | A real Stop behind the run's End and Stop buttons (with confirm) | F12.3 |
| M3 3.4, F11.2 non-goal 3 | The column of plans team leads approve inside runs, with a run picker | F12.6 |
| M3 3.5, F11.5 | "Answer ui 2 →": answer a member's question from the report header | F12.3 |
| M3 3.5 | Run search, grouping by item, Export | F12.4 |
| M3 3.5, F5.6 non-goal 4 | Archive retention | F15.2 |
| F10 Q6, M3 section 2 | "Return to factory" after Take over: the item goes back to the block it left | F12.6 (moved from F13: it is an item action on Approvals and Runs, not a canvas edit) |
| F10 Q4 | A `flow-problems` escalation gets "Open in Workstreams", which opens the flow with its problem list | F13.2 |
| F5.6 K9, non-goal 5 | Rename the workstream display name and delete to Inbox; ID/file migration stays deferred | F13.2 |
| F5.6 Q7, M3 section 2 | The gate block says "Escalate after", not "Remind you after" (M2 decision 6) | D4, F13.2 |
| F5.7 Q5 | Skills become a real role field (not only a sentence in instructions) | F14.2 |
| F6, F7, S0 non-goal 1 | Settings › Intake (GitHub and Manual switches, label, repository, routing rules table) and Settings › Automations | F15.1 |
| F9 | Settings › Gates and guardrails (plan approval switch, rework limit, escalate after) | F15.2 |
| F8, decision fallbacks | Settings › Decisions shows the fallback per decision point while Jev is off | F15.2 |
| F6, F7, F8, F9 "No UI task" | The board's Inbox, Approvals, Workstreams and Settings screens draw what those plans serve | F12.6, F13, F15 |

These stay out of M4: the GitHub duplicate check and every Jev chip, count and list (F22, M6), "Retry on another model" and the credit-limit chip (F16, M5), UI check evidence (F21, M6), Run command and Settings › Commands (F20, M6).

## 3. What the designs ask for, screen by screen

Owner column: the M4 feature that builds it, or the later feature and milestone. "Needs" names where the data comes from. **New** marks a concept that the M4 roadmap cards do not mention.

### 3.1 Board header, status strip and navigation (every tab)

| Concept | Owner | Needs |
| --- | --- | --- |
| Board in an Orca editor tab, opened by "Open factory" in the sidebar and a palette command; the page is fluid and fills the window | F12.1 (**new**: how the tab is opened, decision 1) | A link file and a `customEditors` entry, like the run report (S1) |
| "Software factory", project chip (`orca-conductor`), running or paused label | F12.1 | F9 pause state, F5.6 project id |
| "6 in flight" | F12.1 | F8 counts via F10 `factorySummary` |
| "6 of 6 slots" | Hidden until F17 (M5) | F17 |
| "Haiku 5.5 limited · resets 15:00 →" | Hidden until F16 (M5) | F16 |
| Error label (worker or host problem) | F12.1 | existing transport and worker errors |
| Pause factory / Resume, the paused banner "Nothing new starts; running teams finish their stage" | F12.1 (reuses F11.4's control) | F9 |
| Pause all projects under All projects (F11.4 Q4) | F12.1 (**new**) | F9, one call per project |
| "Waiting on you · N" button, opens Approvals | F12.1 | F10 counts |
| Refresh | F12.1 | none |
| Tabs: Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings | F12.1 shell; each tab its own feature | none |
| Strip: Intake (GitHub label · Manual), Automations, In flight, Shipped this week, Escalations | F12.1 | F10 `factorySummary`, F6 automations |
| Links between tabs with a back chip ("← Activity"): an Activity row opens its run, a stage opens its block, a team opens its page | F12.1 (**new**: one board router) | none |
| Project scope and All projects (the panel's 0.8.3 switch), project picker on the canvas under All projects | F12.1, F13.1 | F5.6 selector |

### 3.2 Overview

| Concept | Owner | Needs |
| --- | --- | --- |
| Intro sentence, dismissible (✕) | F12.2 | none |
| Factory flow diagram: GitHub intake, Manual intake, Conductor, You, Orca automation, teams grouped by workstream with a Shared group; arrows show direction; a moving dot is a hand-off in the last 30 s | F12.2 | F5 events, F8 `api.workstreams` (teams per stage), F3 runs |
| Node clicks: intake opens Inbox, You opens Approvals, a team opens its run | F12.2 | F12.1 router |
| Node counts: "3 issues today", "1 request today", "2 items routed today, 14 hand-offs", "Retry limit 2 rounds", "Merge, release: your gate", "Orca automation: every 5 min, sweeps intake, nudges teams" | F12.2 | F5 events, F9 settings, F6 sweep interval. "Nudges teams" waits for F17's stall watch: the text says "sweeps intake" until then |
| Team cards: team, state (working, waiting on checks, idle), item and progress ("4 of 11 tasks"), "shipped #34 in v0.5.16" | F12.2 | F8 runs per stage, task counts (exist) |
| Conductor ⇄ Jev round trips panel, "29 decided · 7 advice only · 3 sent to you" | Hidden until F22 (M6) | F22 |
| Telegram node "Planned · v2" | Hidden (v2, settled decision) | none |

### 3.3 Inbox (board)

The sidebar Inbox (F11.3) and the board Inbox draw the same data. The board shows it in two columns.

| Concept | Owner | Needs |
| --- | --- | --- |
| Add a request (title, details, kind Feature/Bug/Chore, Goes to, "Also open a GitHub issue", Add to factory) | F12.6 reuses F11.3's form | F6, F7 |
| "Conductor decides (Jev)" in Goes to | F12.6 says "Conductor decides" (the routing fallback, M2 F7) until F22 | F22 for Jev |
| Waiting for the next sweep, Run sweep now, sweep line and paused reason | F12.6 reuses F11.3 | F6 |
| GitHub issues: repository, filters Not in factory / In factory / All open, rows with label and state, multi-select, Send N, Open on GitHub | F12.6 reuses F11.3, adds "Open on GitHub" (**new** on the board) | F6 |
| Routed-by-Jev chips and the duplicate check ("Is this the same as #33?") | Hidden until F22 (M6) | F22 |

### 3.4 Approvals (board)

| Concept | Owner | Needs |
| --- | --- | --- |
| Stat tiles: Waiting on you, Waiting on a team lead, Escalations, Approved today | F12.6 (**new** on the board) | F10 counts, F7.5 records |
| "Waiting on you" cards: brief, plan gate, release gate, escalation, decision, route | F12.6 reuses F11.2's cards at board width | F10 |
| Undo banner for your last action | F12.6 reuses F11.2 | F10 |
| UI check card with screenshots and recording | Fixtures only until F21 (M6) | F21 |
| "Jev advises" boxes, "Decided by Jev · showing 2 of 29" | Hidden until F22 | F22 |
| "Retry on Opus 5.5" | Hidden until F16; the button says "Retry" | F16 |
| Coming up with "See all →" | F12.6 (See all opens the full list) | F10 |
| Right column "Plans the team lead approves, not you": run picker, counts (waiting, sent back, approved), task plan cards with verdicts, history | F12.6 | Existing plan approval data in each run |
| "Return to factory" on a taken-over item (F10 Q6) | F12.6 (**new**: worker action puts the item back on its block) | F10, F8 |

### 3.5 Workstreams canvas

| Concept | Owner | Needs |
| --- | --- | --- |
| Workstream tabs (Development, Support, Docs) with colour, "+ New workstream" | F13.1 tabs; F13.2 new | F5.6 flow files, F8 `api.workstreams` |
| Display mode: blocks glow with live items, live chip ("1 item · needs you"), "Running now" list, per-workstream summary ("4 stages · 1 decision · 1 command · 2 gates · 3 items in flight"), stage numbers (a, b on branches), minimap | F13.1 | F8 live counts per block |
| Select a block in display mode: its panel read-only, "Items here now" with links to the run or the approval | F13.1 | F8 |
| Team summary modal: mode, lead, used by, roles, "Shared by N stages", "Edit in Teams →" | F13.1 | F5.6, team files |
| ✎ Edit flow: palette (Team stage, Decision, Approval gate, Command, End), drag to add, link by dragging from a dot, yes and no dots on diamonds, select a link and Delete | F13.2 | F5.6 schema |
| Team stage panel: team picker ("See this team"), stage skills ("added to every role in this stage"), "Done when" (checks pass, team lead decides, command), rework limit | F13.2 | F5.6, F8. "Checks, then Jev" is hidden until F22 |
| Decision panel: question, yes and no labels, decision point picker, read-only "Decision point: … Settings › Decisions →" | F13.2 | F8 fallbacks, F15.2 |
| Command panel: Run or Check mode, command from the `commands` list, on fail (stop or warn), retry, last result | F13.2 picks from M2's list | F20 slice (M2). "Manage commands in Settings" waits for F20 (M6) |
| Gate panel: who ("You"), "Escalate after" (design says "Remind you after", M2 decision 6 wins) | F13.2 | F9 |
| Start panel: "Where items come from", "Set in Settings › Intake →" | F13.2 | F15.1 |
| Problem list: "nothing leads here", "it leads nowhere", "pick a team", "pick a decision point", "pick a command", no path to an End; save blocked until clear | F13.2 | F5.6 validator |
| Remove block: its items go back to the Inbox, with a confirm that names them | F13.2 | F8 rule |
| Save, discard, clone, rename the display name, and delete (items to Inbox; no ID/file migration) | F13.2 | F5.6 writer, new rename and delete API |
| Cross-workstream links (Triage to Development › Planning) | F13.2 | F5.6 `<workstream>/<block>` targets |

### 3.6 Teams

| Concept | Owner | Needs |
| --- | --- | --- |
| Team list: file name, display name, mode, lead, roles and candidates counts, "used by" stages or "Not used by any stage" | F14.1 | team files, F8 `api.workstreams` (teams per stage) |
| Presets with "Copy to project" | F14.1 | F5.7 preset pack |
| + New team | F14.1 | none |
| ✦ Plan with AI (an agent writes a team file, opens at Review) | Hidden in M4 (decision 5); later candidate | none |
| Read-only team page: Name, Goal, Collaboration, Lead, Fixed roles, Candidates blocks with Edit links into the wizard; problems and warnings; "✓ Valid" | F14.1 | `src/shared/team.ts` validation |
| ☆ Save as preset, ▷ Start a session, Copy as new team, Delete (off while a stage uses the team) | F14.1 | existing presets and start path, F8 usage |
| Wizard: Start (blank, preset or copy), Goal, Collaboration (modes), Lead, Fixed roles, Candidates (optional), Review; edit mode with "changed" marks, unsaved bar, discard confirm | F14.1 | existing team schema |
| Wizard step "UI testing" (only when a role has UI testing on) | Hidden until F21 (M6) | F21 |
| "Enhance with AI" on Goal and instructions (Use this, Try again, Keep mine) | Hidden in M4 (decision 5) | none |
| Role panel: name, agent, model, effort, opens as (Chat or Terminal), folders, instructions; Duplicate, Remove, Apply, Discard | F14.1 | existing schema |
| Role panel: Skills switch (Own setup, Add to its own, Only these), MCP servers switch (same three, warnings for agents that can't use a server) | F14.2 (**new** fields on `Role`) | "Only these" is enforced only where S1 proves it and F14.2 ships the matching launch implementation; otherwise labelled advice |
| Role panel: Starts when (the lead needs it, after another role is Done or Passed, a condition holds) with start problems ("roles wait on each other") | F14.2 draws it | F13.5 schema and worker |
| Role panel: fallback model | Hidden until F16 (M5) | F16 |
| Role panel: UI testing switch | Hidden until F21 (M6) | F21 |
| The team page opens from the board and from a `.team.json` file (today's editor tab) | F14.1 (**new**: one implementation, decision 5) | existing `customEditors.team` |

### 3.7 Runs and the run report (board)

| Concept | Owner | Needs |
| --- | --- | --- |
| "Live runs, and runs that ended in the last day, newest first. Older ended runs are in Archive." Filters All, Needs you, Working | F12.3 | F3 `api.runs` |
| Run rows: team, status icon and text, title, meta (item, stage, age) | F12.3 | F3, F11.5 factory fields |
| + Start a run modal: team files and presets, request, Where, Branch, Language (team's default or English), Mode (Team, Auto, Delegation, None) | F12.3 (reuses F11.1's Start card logic) | existing start path |
| "Where: New worktree · Ubuntu server" | F12.3 shows the Mac choices (Here, New worktree). The Ubuntu host is dropped (M2 decision 2) | none |
| Run report inside the board: header (title, mode, status, round, "plans need approval", Updated, Refresh), facts (Run, Work item, Where →, Team →, Team lead, Created, Running for, Why this mode), tabs Data flow, Brief, Task board, Team board, File claims, Plan and signals | F12.3 embeds the existing run report components; Where → and Team → links are live (F11.5 Q7) | existing run report, F11.5 |
| "Answer ui 2 →": the member's question and a reply box, "Send to ui 2" | F12.3 | existing `say` |
| ▷ Run command menu | Hidden until F20 (M6) | F20 |
| Open worktree, Stop (with confirm, "its worktree stays") | F12.3 (Stop is **new** as a real stop) | adapter, new worker stop |
| Ended run lite view: brief, round, members; "Open in Archive →" | F12.3 | F2 |
| Member "out of credits" and "replaced", per-member skills chip | F16 (M5) and F19 (M5); hidden until then | later |

### 3.8 Archive

Replaces the panel's History tab (M1 F2, 0.8.2) on the board; the factory's Archive "builds on the same data later and replaces the panel's" (`outcomeNote`).

| Concept | Owner | Needs |
| --- | --- | --- |
| Search (item, title, team, stage, notes), workstream filter, team filter, outcome chips, date range (7, 30, 90 days, any time), sort (newest, oldest, highest cost) | F12.4. Cost sort hidden (decision 7) | F2 archive, F3 paging, archive index with `itemId` and factory fields (F11.5 Q5) |
| Group by work item | F12.4 | `itemId` in the index |
| Rows: outcome chip, title, day and end time, item, workstream › stage, team, duration, tasks done, review rounds, cost | F12.4. Cost hidden (decision 7) | F2, F8 factory fields |
| Load older runs | F12.4 | F3 paging |
| Selected run: header, Open full report, ▷ Follow-up run (same team and brief, linked to the old run), Reopen item (back to the Inbox; off when the item has moved on, with the reason) | F12.4 (follow-up and reopen are **new** worker actions) | F5 items, F6 Inbox |
| Export menu: Markdown summary, JSON | F12.4 | run record |
| Export screenshots | Hidden until F21 | F21 |
| What happened (closing note), Journey (all runs of the item), Brief against result (criteria) | F12.4. Criteria show a tick only where the lead recorded a verdict (decision 7) | F2 closing note, F5 visits |
| Tabs Members, Tasks, Decisions and checks (gates, commands; screenshots later), Changes (files), Timeline | F12.4 | run record, F8 command events, F7.5 approval records. Jev rows F22, screenshots F21 |
| "#52 is live again: round 2 is in Runs" (where the item is now) | F12.4 | F5 items |
| A muted "Archived" tag and read-only notice on the report | exists (M1 F2) | none |

### 3.9 Activity

| Concept | Owner | Needs |
| --- | --- | --- |
| Factory events with kind filters: All, Conductor, Commands, Automations, GitHub, Team, You; item filter; Today and Earlier; each row opens its run, item or archived run | F12.5 | F5 events, written by F6 to F10 and the F20 slice |
| "Decisions" filter and Jev rows | Hidden until F22 | F22 |
| Hand-offs in a run: run picker, counts per part (Brief, Task board, Plan approval, Team board, File claims), "Who uses this part" matrix (wrote into, received from), "All data flow" list | F12.5 | existing run trace |

### 3.10 Settings (`.conductor/factory.json`, "Changes apply at once", "Open factory.json")

| Section | Owner | Notes |
| --- | --- | --- |
| Shell: section list (Factory, Agents and tools, Safety groups), "Changes apply at once", "Open factory.json", edits the focused project's root `factory.json` | F15.1 | F5.6 writer, root checkout rule (M2 decision 5) |
| Automations: table (automation, trigger, runs as, last run, on), the precheck note `orca-conductor factory pending` | F15.1 | S0, F6, F8 hand-off trigger |
| Quiet hours (22:00 to 07:00) | Hidden until F17 (M5) | F17 |
| Intake: GitHub on/off with label and repository, Manual on/off, routing rules table (When, Goes to, First stage) with Add rule, "Open the Workstreams canvas →" | F15.1 | F6, F7 |
| Gates and guardrails: Plan approval switch, Merge and release always on, rework limit 1 to 5, escalate after, one item per worktree always on, "three limits, first wins" note | F15.2 | F9. The stall-watch part of the note waits for F17 |
| Decisions: "Decisions are off" card; per decision point the fallback only | F15.2 | F8 fallbacks. Modes, thresholds, model choice and the Jev API sheet: F22 (M6) |
| Archive: keep ended runs (days), always keep at least, runs linked to an open item never removed, where it is kept | F15.2 | F2 archive, new retention pass |
| Archive: delete screenshots after | Hidden until F21 | F21 |
| Archive: "A Markdown summary of each ended run also goes to `.conductor/archive/`" | Not in M4 (decision 7): Export covers it | none |
| Capacity and hosts | F17 (M5). Team runs host dropped (Mac only) | F17 |
| Agents, fallback chains, limit messages | F16 (M5) | F16 |
| Notifications | F18 (M5) | F18 |
| Skills (scan per host) | F19 (M5) | F19 |
| Commands | F20 (M6) | F20 |
| UI testing | F21 (M6) | F21 |

Each later section is added to the F15 shell by its own feature (decision 3). The shell lists only sections that work.

### 3.11 The sidebar after M4

| Concept | Owner |
| --- | --- |
| "Open factory" in the header | F12.1 |
| Activity, See all and Workstreams links | F12.1, F12.5, F13.1 |
| More menu: History goes with F12.4, Teams with F14.1; the menu goes with the last of them | F12.4, F14.1 |
| Run report's "Where →" arrow | F12.3 |

## 4. Work breakdown

One spike, one design pass and fourteen features. Each feature gets its own plan, `docs/plans/M4F<n>-<Name>.md`, in conductor-plan v1 format.

### S1. Spike: board host, React Flow, MCP limits (can start now)

1.  Board host: a `customEditors` entry for a `.factory-board.json` link file under `.conductor/runs/` (already ignored), opened by `adapter.openFile` like the run report. Does a second editor tab for the same file reuse the first?
2.  React Flow (`@xyflow/react`) inside a sandboxed, self-contained frame: bundle size, CSS layer, no network.
3.  R3 (MCP): does `claude --strict-mcp-config` give a member only its listed MCP servers? R2 (skills): can "Only these" skills be held for Claude at launch? They take different launch paths, so enforcement is terminal-only and each is answered on its own.
4.  How the board frame asks the sidebar frame to switch tab, and the reverse (both go through the worker's `changed` events, or a new `navigate` event).
5. Authenticated caller probe: distinguish the editor-board principal from sidebar and untrusted callers using host-supplied identity, not request labels. Direct board owner actions require both a proven discriminator and explicit owner approval; otherwise hand off to the verified sidebar without executing the action. Never expose owner methods on the socket.

Output: `docs/plans/M4S1-BoardSpike.findings.md`.

The completed findings must give a go/no-go for the custom editor before production editor implementation starts. Independent fixture, design and worker work may proceed. On no-go, stop editor-dependent merges pending an approved replacement surface and acceptance plan. The independent React Flow verdict selects React Flow or SVG display-only; SVG defers F13.2.

### D4. Design pass (after M3's canvas edits merge)

One PR on `Factory.dc.html` and `docs/designs/src/wsflow/app.tsx` (then `WorkstreamFlow.js` rebuilt) that brings the board in line with what M4 ships: hidden later-feature items removed and listed in a `boardHidden` canvas note (as M3's `sfHidden`), Mac-only Where, "Escalate after" on gates, kinds Feature/Bug/Chore, "Conductor decides" without Jev, no Ubuntu host, no Telegram node, no cost. Feature plans then add only their new states.

D4 owns shared canvas changes and `boardHidden`; features add only their reserved state boards and manifest entries. At M4 exit, publish every new or changed canvas file with its manifest entry, then open each new reference on the live canvas.

### F12.1 Board shell

The initial shell ships the editor, palette command, shared `openFactory` helper, header, status strip, tab registry, router, scope and pause state, plus its frame, manifest, harness and tests. A real tab registers next (F12.2 or F12.6). Only then does the late change expose the sidebar header opener; each tab-specific link also waits for its destination to be ready.

### F12.2 Overview tab

The factory flow diagram with live counts and hand-off dots, team cards by workstream with the Shared group, node links.

### F12.3 Runs tab and Start a run

Runs list and filters, the Start a run modal, the run report embedded with live Where → and Team → links, Answer a member, Open worktree, a real Stop, the ended-run view.

### F12.4 Archive tab

Search, filters, grouping, paging, run detail with its tabs, Follow-up run, Reopen item, Export (Markdown, JSON). Worker: `itemId` and factory fields in the archive index, follow-up and reopen actions. Removes History from the sidebar.

### F12.5 Activity tab

Factory events with filters and item filter, hand-offs per run with the matrix.

### F12.6 Board Inbox and Approvals

The two tabs at board width, built from F11.2's and F11.3's components, plus the board-only parts: stat tiles, "Open on GitHub", Coming up "See all", the column of plans team leads approve with its run picker, and "Return to factory". (**New** feature: the roadmap gives no M4 card for these two tabs.)

### F13.1 Workstreams: display mode

Tabs, live canvas from `api.workstreams`, stage numbers, glow and live chips, Running now, summary line, read-only block panels with Items here now, team summary modal, project picker under All projects. Wait for S1's renderer verdict: add React Flow on go, otherwise ship SVG display without React Flow.

### F13.2 Workstreams: edit mode

On the React Flow go branch: palette, linking, inspectors, problem list, save through the F5.6 writer, remove block (items to Inbox), new, clone, display-name rename, delete to Inbox, and "Open in Workstreams" on `flow-problems` escalations. On the SVG branch, defer edit mode.

### F13.5 Role start conditions and tab cleanup

Worker and schema: a role's `start` (lead decides; after roles Done or Passed; a condition checked by a command first, with the Role start fallback, "team lead decides", while Jev is off). The lead's dispatch honours it, with plain board state and no model call for "after". Close a role's agent tab once its work is accepted. Prompt text in `src/shared/prompt.ts`.

### F14.1 Teams: list, page and wizard

List with usage and presets, read-only team page with problems, Save as preset, Start a session, Copy, Delete, and the wizard with edit mode. The same component serves the board's Teams tab and the `.team.json` editor tab; the current editor (`src/ui/team/Editor.tsx`) and the panel's Teams tab and preset editor retire. Removes Teams from the sidebar.

### F14.2 Teams: role panel capabilities

Skills and MCP server switches with their three modes (new `Role` fields), agent change notes, and the Starts when field from F13.5 with its problems. Each capability is enforced only if S1 proves it and the matching launch implementation ships; the advice-only release is valid.

### F15.1 Settings: shell, Automations, Intake

The section list, Open factory.json, Automations table, Intake section and its routing rules table. Stage hand-off appears only when the supported F8 producer reports it, with its last run projected from `handoff-fired`. Change-at-once saving with validation errors requires the verified owner channel; otherwise the sections are read-only.

### F15.2 Settings: Gates, Decisions, Archive

Gates and guardrails, the Decisions section in its "off" state with fallbacks per point, and Archive retention with the nightly clean-up pass in the worker.

### M4 exit (Dec 22)

Section 1's five steps on this repo on the applicable S1 and authorization branches, with Rohit's live Orca check. Publish the added state boards with their canvas manifest entries and open each new reference on the live canvas.

## 5. Running alongside M2 and M3

### What can start now (Dec 9), with no M2 or M3 code

| Work | Why it is safe |
| --- | --- |
| **S1 spike** | Reads Orca and agent CLIs only. |
| **F12.1 board shell** (frame, router, header on fixtures) | Merge the shell first with the sidebar opener hidden; a real tab merges second, then F12.1's late opener task can land. |
| **F12.3 Runs, F12.4 Archive, F12.5 Activity** | Their data exists since M1 (F2 archive, F3 runs list, F5 events, run trace). Factory fields come from F11.5's fixtures. |
| **F14.1 Teams list, page and wizard** | Needs only today's team schema and presets. Usage ("used by") reads fixtures until F8 lands. |
| **F15.1 and F15.2 UI** | Can be built on fixtures against the final F5.6 contracts. |
| **F13.1 display mode** | On fixtures against the final F5.6 and F8 contracts. |

### What M4 needs from M2 and M3

| M4 feature | Needs | Can build UI before it lands? |
| --- | --- | --- |
| F12.1 | F9 pause, F10 summary and counts; F11.1 header for "Open factory" | Yes, on fixtures |
| F12.2 | F8 `api.workstreams`, F5 events, F10 summary | Yes, on fixtures |
| F12.3 | F11.5 factory line; F11.1 Start card | Yes |
| F12.4 | F11.5 (factory fields), F11.1 (More menu to edit) | Yes |
| F12.5 | F5 events (exists); M2 writers for content | Yes |
| F12.6 | F11.2 and F11.3 components, F10, F6 | No: starts after F11.2 and F11.3 merge |
| F13.1 | F5.6 schema, F8 live counts | Yes, on fixtures |
| F13.2 | React Flow go, F5.6 writer and validator; display-name rename and delete API is new here | Editor UI can start after the React Flow go verdict; saving waits for F5.6 |
| F13.5 | F5.7 (team schema), F8 (stage runs), and M2's edits to `src/worker/collab.ts` settled | No: starts after F8 merges |
| F14.1 | F5.7 preset pack; F12.3 task 8 supplies `StartRunModal`, with integration accepted after F12.3 Gate 5 | Yes; schema edits wait for F5.7 |
| F14.2 | F13.5 schema, S1 | No: after F13.5's schema commit |
| F15.1 | F5.6, F6, F7, S0 findings | Yes, on fixtures |
| F15.2 | F5.6, F8 fallbacks, F9 | Yes, on fixtures |

### Collision points and file ownership

1.  **New folders, owned by M4 only:** `src/ui/board/` (shell and tabs, one subfolder per tab), `src/ui/board/workstreams/` (F13), `src/ui/board/settings/` (F15), `src/ui/factory-board.tsx`, `dev/board-fixtures.ts`, `dev/fake-board-orca.js`, `dev/build-board-harness.mjs`, `tests/ui/board-*.pw.ts`. No M2 or M3 plan names these paths.
2.  **`src/ui/panel/` belongs to M3.** M4 edits it only after the owning M3 feature merges: F12.1 lands the shared board link helper early and fills `open-factory.tsx` only after a real ready tab merges; F12.3 extracts `start-form.ts` from the merged `start-card.tsx` and repoints pinned End; F12.5 adds the Activity link; F12.6 extends only the shared action-policy seam it needs and enables its See all link after Approvals registration; F13.1 adds Workstreams links; F12.4 removes History from More and F14.1 removes Teams. Either retirement may land first: the first keeps More for the remaining entry and the second removes More. Test both orders. `panel.tsx` is not edited by F12.1.
3.  **`src/ui/team/` belongs to F14.** No M2 or M3 plan touches it. `src/shared/team.ts` is edited by F5.7 first, then F13.5, then F14.2, in that order; later milestones add `Role.fallback` (M5 F16.3) and then `Role.ui` (M6 F21.1), both optional.
4.  **Shared hot files** (`src/shared/views.ts`, `src/worker/api.ts`, `src/ui/orca.ts`, `src/ui/strings.ts`, `dev/fake-orca.js`, `dev/make-fixtures.ts`, `build.mjs`, `orca-plugin.json`, `src/ui/kit.tsx`): M4 puts board view types in `src/shared/board-views.ts`, generic handlers in `src/worker/board-api.ts` joined into `createApi` with one line, strings under `board`, and fakes in its own files. Owner-only writes do not enter `createApi`: Settings is read-only unless S1 proves the board principal and the owner explicitly approves its use of the verified registry. Authorized Settings writes reuse F7's per-root transaction and revision guard. Only F12.1 edits `build.mjs` and `orca-plugin.json`. New kit pieces wait until M3's kit additions merge.
5.  **`Factory.dc.html` and `app.tsx`:** M3 makes small fixes there (F11.2, F11.3, F11.5). M4 makes its changes in D4, after those merge, and feature plans add states only.
6.  **`src/worker/collab.ts`** is edited by F7.5, F8 and F10. In M4, F13.5, F12.3 (Stop) and F12.4 (close note, `criteria` and `followUpOf`) edit it after F8 and F10; F14.2 edits it after those M4 changes to persist the confirmed launch capability outcome in the lead and member records.
7.  **Tracked `dist/` bundles** conflict on every merge. Rebuild after merging, never resolve them by hand.

### Order

```mermaid
flowchart LR
  S1[S1 spike] --> F121[F12.1 shell]
  S1 --> F131[F13.1 display]
  S1 --> F142
  M3[M3 canvas edits] --> D4[D4 design pass]
  F121 --> F122[F12.2 Overview]
  Ready[F12.2 or F12.6 ready] --> Opener[F12.1 late opener enablement]
  F121 --> F123[F12.3 Runs]
  F121 --> F124[F12.4 Archive]
  F121 --> F125[F12.5 Activity]
  F121 --> F126[F12.6 Inbox, Approvals]
  M3b[F11.2, F11.3] --> F126
  F122 -. can supply .-> Ready
  F126 -. can supply .-> Ready
  F121 --> F151[F15.1 Settings shell]
  F151 --> F152[F15.2 Gates, Decisions, Archive]
  F131 -- React Flow go only --> F132[F13.2 edit mode]
  F8[M2 F8] --> F135[F13.5 start conditions]
  F57[M2 F5.7] --> F141[F14.1 Teams]
  F123 -- shared Start modal --> F141
  F135 --> F142[F14.2 role panel]
  F141 --> F142
```

Four lanes: board tabs (F12.x), Workstreams (F13.x), Teams (F13.5, F14.x), Settings (F15.x). They meet at the M4 exit.

## 6. Risks

1.  **Scope.** Five cards became fourteen features in six days (Dec 16 to 22). Most UI can start on fixtures now, which is what makes the date. If something gives, the first to move are clone and rename in F13.2, MCP "Only these" in F14.2, and Export JSON in F12.4.
2.  **The editor tab** may behave unlike the run report. F12.1's editor implementation needs S1's completed go verdict. If S1 returns no-go, do not claim readiness from a sidebar prototype; stop editor-dependent merges pending an approved fallback.
3.  **React Flow in a plugin frame** adds a dependency and bundle size to `dist/`. S1 measures it; the fallback is a static SVG canvas for display mode only, with editing deferred.
4.  **Two copies of Inbox and Approvals.** If F12.6 forks F11.2's and F11.3's components, fixes land twice. F12.6 must import them and only lay them out.
5.  **Flow edits while items are in flight.** Saving a flow that removes or renames a block moves live items. F13.2 must show which items move before save, and F8's rule (to the Inbox) applies.
6.  **Settings "apply at once"** writes the root `factory.json` that other checkouts may read. A bad value must be refused before write (Zod), never written and then rejected by the worker.
7.  **Live check:** harnesses don't prove the editor tab or frame wiring. Each feature ends with Rohit's check in Orca on the Mac.

## 7. Decisions

Accepted by Rohit on 2026-12-09 as recommended ("apply all"):

1.  **How the board opens:** a link file `.conductor/runs/factory.factory-board.json` (inside the folder already ignored), a `customEditors` entry for `.factory-board.json`, opened by "Open factory" and a palette command "Conductor: Open the factory". It mirrors the run report and needs no `.gitignore` change.
2.  **Feature split:** the fourteen features of section 4, including the new F12.6 for the board's Inbox and Approvals (no roadmap card owns them today) and "Return to factory" in F12.6 rather than F13.
3.  **Settings sections owned by M5 and M6:** F15 ships the shell and the five sections M2 backs (Automations, Intake, Gates, Decisions in its off state, Archive); each later feature (F16 to F22) adds its own section to the shell. No section is drawn before it works, as in M3 decision 5.
4.  **One design pass:** D4, a single PR on `Factory.dc.html` and `app.tsx` after M3's canvas edits merge, instead of each M4 feature editing the 480 KB board.
5.  **Teams editor:** one implementation for the board's Teams tab and the `.team.json` editor tab, following the settled rule that teams change only through the wizard. Today's editor, the panel Teams tab and the preset editor retire. "Plan with AI" and "Enhance with AI" are hidden in M4 and listed as a later candidate.
6.  **React Flow:** add `@xyflow/react` (MIT, already used by the prototype) to the board bundle, subject to S1's size check.
7.  **Archive data the worker doesn't record:** hide run cost and the cost sort; show "Brief against result" criteria with a tick only where the lead recorded a verdict; Export gives Markdown and JSON on demand, and no summaries are written into the repo (`.conductor/archive/` stays out).
8.  **Date:** Dec 22 stays, with the fixture-first early start of section 5 and the slip order of risk 1.

No questions are open. Each feature plan raises its own.
