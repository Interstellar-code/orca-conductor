# M6: Evidence and Jev (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all twelve recommendations in section 7 accepted). Amended 2026-12-10 after the Opus review (section 7, "Review amendments"). Nothing here is built yet; each feature still needs its own reviewed plan.
*   **Roadmap:** milestone M6 "Evidence and Jev", reached by Dec 26, three cards: F20 "Run command" (Dec 21 to 24, risk R1), F21 "UI testing stage and evidence" (Dec 21 to 26), F22 "Jev decisions, undo, log" (Dec 22 to 26) ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW)).
*   **Covers:** the three cards, split into eleven features, a spike and a design pass (section 4), plus every item the M2, M3, M4 and M5 plans hand to "M6", "F20", "F21" or "F22" (section 2).
*   **Grounded in:** the Factory board (`Factory.dc.html`, the pre-D4 board on main at `11beb6d`): the run report's "▷ Run command" menu, Approvals' UI check card and Jev boxes, Overview's Conductor ⇄ Jev node, Inbox's duplicate check and chips, Activity's Decisions pill, Settings › Decisions and the API sheet, Archive's screenshot strip and evidence retention. In `docs/designs/src/wsflow/app.tsx`: `CommandsApp`, `UiTestApp`, `UiField`, `UiPicker`, `ArchiveSettings`, `DecRef`. The sidebar boards' Jev and UI-check elements and the settled decisions and risk R1 on the risks board.
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) with its Errata, [M3-SidebarLive.md](./M3-SidebarLive.md), [M4-FullBoard.md](./M4-FullBoard.md), [M5-RunsUnattended.md](./M5-RunsUnattended.md) and their feature plans. Where a feature plan refines its umbrella, the feature plan wins. M6 edits none of those plans (Rohit's EGM rounds on M3 to M5 are in progress); section 5.3 lists what they should add when next edited. **Reviewed 2026-12-10** ([M6 plans review](https://claude.ai/artifact/2nHEGWpJ9Gop9KvvqH1hH5), Rohit: "apply all"); the review's fixes for M2 to M5 stay review tables, not applied here.

--------------------------------------------------------------------------------

## 1. Goal

M2 ships one item with Rohit watching, M3 and M4 put the sidebar and the board on top, M5 makes the factory safe to leave alone. M6 makes the factory **show its work and take the routine calls**: Rohit can run any of the factory's commands in a live run's worktree from the run report and manage them in Settings › Commands; a role with UI testing on drives the app, and its screenshots (and a short recording when a test fails) reach the UI check card, the run report and the archive; and Jev, once its API is connected, answers the routine decision points with how sure it is, every answer logged and undoable for 24 h, while the factory works exactly as in M5 with Jev off.

**Success criterion (same as M2 to M5):** the design is the judge. M6 is done when every element the M2 to M5 plans hid "until F20 to F22" is drawn from live worker data and does what it says, in Orca, on this repo. Elements that belong to M7, v2 or "later" stay hidden (section 3 names each one and its owner).

**M6 exit:** on this repo, from the board alone:

1.  **Commands.** Rohit adds `e2e` in Settings › Commands, presses "▷ Run now", sees "passed · exit 0 · 9s" and "used by Support › e2e passes?"; on a live run he opens "▷ Run command", runs `unit` in that run's worktree, and Activity shows "unit passed · exit 0 · 52s · run by you from Runs". An ended run's menu says "Commands run only in live runs".
2.  **UI testing.** The `qa-live` tester has UI testing on with the Orca browser and `e2e`. Settings › UI testing names the app's address and start command. The item's QA stage starts the app, the tester walks it, and the UI check card arrives in Approvals with the first three screenshots, "+ N screenshots" and, when a step failed, "▶ 12 s recording". "Send back to the team" reopens the tester's task with the note; "Pass it" lets the stage go on. The run report and the archived run keep the screenshots until Settings › Archive deletes them.
3.  **Jev off.** With no API key, Settings › Decisions says "Decisions are off", every point shows its fallback, and the factory behaves exactly as in M5. No Jev word appears anywhere else.
4.  **Jev on.** After "Set up the API", "Test connection" and "Use Jev for decisions", a routed item shows "Routed by Jev · 0.91"; a stage exit decided by Jev appears in "Decided by Jev" with Undo; a plan gate card carries "Jev advises: approve · 0.82" and still waits for Rohit; an answer below a point's "Sure at" goes to that point's fallback and says so. Undo on a Jev decision puts the item back at that point, waiting on Rohit. Activity's Decisions pill lists every question, answer, score and who acted.

Step 4 needs the TypeSafe API. If it is not available by Dec 24, the exit records step 4 against the contract-tested fake provider and leaves the live check to Rohit (decision 7).

## 2. What M2 to M5 hand to M6

Items those plans name for "M6", "F20", "F21" or "F22". M6 owns them.

| From | What M6 does | Feature |
| --- | --- | --- |
| M2 3.3, 4 "F20 slice", F8 non-goal 3, F5.6 Decision 13 | Settings › Commands (the list editor), Run now, last result, Used by; the slice's `commands` keys stay | F20.1 |
| M2 3.6, F10 non-goal 6, M3 F11.5, M4 3.7, F12.3, D4 R1 | "▷ Run command" on a live run (run report and board Runs) | F20.2 |
| M4 F13.2, D4 W6, F13.1 non-goal 2 | Command picker "+ New command in Settings…" and "Manage in Settings →" | F20.1 |
| M2 3.3, F8 non-goal 3, D4 W6 | Command judges "Exit code, then Jev" and "Jev reads the output" (the `cmdcheck` point) | F22.2 (worker), F20.1 (field) |
| M2 3.5, F10 `ui-check` kind, `evidence`, M3 F11.2 Q3, F11.4, M4 3.4, F12.6 | The UI check card from live data: evidence, "Send back to the team", "Pass it"; the M3 fixture-only card goes live | F21.2, F21.3 |
| M2 F9 non-goal 5, F8 non-goal 5 | UI check gates and evidence | F21.2 |
| M4 3.6, F14.1, F14.2, D4 T4 | Role "UI testing" switch, the wizard's "UI testing" step, team page "UI testing · N", the problem "has UI testing on but no UI tester", "Added by UI testing" in the role's capabilities | F21.1 |
| M4 3.8, F12.4, D4 X2, X4 | Archive: screenshot strip in Decisions and checks, "UI check · N screenshots" in Brief against result, Export screenshots | F21.3 |
| M4 3.10, F15.2 non-goal 2, D4 X6 | Settings › Archive: "Delete screenshots and recordings after" | F21.2 (worker), F21.3 (UI) |
| M4 F15.1 `HIDDEN_SECTIONS` | Sections `commands` (F20) and `uitest` (F21) register in the F15 shell | F20.1, F21.1 |
| M4 F12.5 non-goal 2, M5 F17.2 | Activity: UI check rows and the Run command "See it in Activity →" link | F21.3, F20.2 |
| M1 F5, F5.6 Decision 4 (actor `jev` reserved), F12.5 Q3 | Jev decision events with actor `jev`; the Decisions pill returns | F22.2, F22.4c |
| M2 3.2, F6 non-goal 3, F7 non-goal 1, M3 F11.3, M4 3.3, D4 I1, I2, I4 | "Conductor decides (Jev)", "Routed by Jev · 0.91", "Jev · Triage 0.92", the duplicate check with "Not a duplicate" and "Same as #33, close it" | F22.2, F22.4b |
| M2 3.3, F5.6 points, F8 `checks-then-jev`, M4 F13.1, F13.2, D4 W2 | Decision nodes "Jev · 0.85", "Checks, then Jev" as a choice, "Sure at", Jev hints on the palette | F22.4c |
| M4 F13.5 `check: "jev"`, D4 T5 | Role start "Checked by Jev" and "Command, then Jev" | F22.2, F22.4c |
| M2 3.5, F7.5 non-goal 4, F10 `advice`, M3 F11.2, F11.4, M4 3.4, F12.6, D4 A1 to A4 | "Jev advises" boxes, "Jev leans pass (0.71) but needs 0.85", "Decided by Jev · showing 2 of 29" with Undo for 24 h, sidebar "Decided by Jev today · 5" | F22.3, F22.4b |
| M3 3.2, F11.4, M4 3.2, F12.2, D4 O2 | Overview: Conductor ⇄ Jev node, round trips popover, "29 decided · 7 advice only · 3 sent to you", sidebar "Jev decided 5 more today" and Jev chips | F22.4c |
| M4 3.10, F15.2 Decision 5, Q4, D4 S7 | Settings › Decisions in full: Jev intro, status pill, API sheet (key in the macOS keychain), Default model, Mode, Sure at, Advice only, "Never decides alone", "Every answer is logged", "You can undo" | F22.1, F22.4a |
| F5.6 points table | Readers for `dupe` (F22) and the Jev step before every point's fallback; `inject` stays without a reader (decision 9) | F22.2 |
| M5 3.3, 3.5, 3.8, F16.2 Decision 7, F16.3, D5 | the Agents line "Jev makes this call first" (below that it asks you in Decisions › Stuck) under "When a member runs out"; "Switched ui to Sonnet 5.5 instead of waiting" with Undo; "Jev: switch ui now, don't wait" | F22.2, F22.4a |
| M4 D4 `boardHidden`, M5 D5 | Restore the F20 to F22 rows D4 removed, with this plan's changes | D6 |

These stay out of M6: Telegram (v2); Jev's "Later" points (model routing per task, test and CI failure triage, PR risk tier: v2, as the timeline says); the `inject` point and the "Local model" choice (decision 9); "Plan with AI" and "Enhance with AI" (later candidates, M4 decision 5); the Language switch (no owner, M5 flag 9).

## 3. What the designs ask for, screen by screen

Owner column: the M6 feature that builds it, or the later owner. "Needs" names where the data comes from. **New** marks a concept the M6 roadmap cards do not mention. **Changed** marks a design element M6 builds differently because of a settled decision or a decision in section 7.

### 3.1 Runs and the run report (F20, F21)

| Concept | Owner | Needs |
| --- | --- | --- |
| "▷ Run command" menu: "From Settings › Commands. Runs in this run's worktree, in a new Orca terminal.", one row per command (name, line), "Manage commands in Settings →" | F20.2 | F20.1 `api.commands`, F8 `CommandRunner` |
| Disabled on an ended run: "Commands run only in live runs. This run has ended." | F20.2 | run status |
| Progress and result: "Running unit in R8D3's worktree…", "unit passed · exit 0 · 52s.", "See it in Activity →" | F20.2 | `command/*` events with actor `you` (gap 2) |
| UI check evidence in the report (Decisions and checks, live runs) | F21.3 | F21.2 evidence store |

### 3.2 Approvals (board and sidebar)

| Concept | Owner | Needs |
| --- | --- | --- |
| UI check card: "UI check · One-off run · tester · waiting 3 min", what happened, "Evidence: 12 screenshots and a 12 s recording from the Orca browser", three labelled thumbnails, "+ 9 screenshots", "▶ 12 s recording", "Open run report", "Send back to the team", "Pass it" | F21.3 (UI), F21.2 (worker) | F10 `ui-check` kind and `evidence` (gap 6), decision 3 |
| UI filter pill and "Waiting on you" counting UI checks | exists after M2 F10 and M3 F11.2; F21 makes them non-empty | none |
| Coming up with gate kind `ui-check` | F21.2 | F10 `ComingUpEntry.gateKind` (provided) |
| "Jev leans pass (0.71) but needs 0.85, so it is yours" on the UI check card | F22.4b | F22.2 advice on a sent-to-you answer |
| "Jev advises: approve · 0.82 · Advice only: plan gates stay yours" on plan gates | F22.4b | F22.2 advice point `plan`, F10 `advice` (gap 7) |
| "Jev advises: one more round on Claude · Opus 5.5 · 0.64" on escalation cards (out of credits, rework limit) | F22.4b | F22.2 advice ask on those cards, choices `retry:<model>` and `take-over` from F16.2's eligible models |
| "Decided by Jev · showing 2 of 29" with each answer and "Undo" (24 h); sidebar "Decided by Jev today · 5. Each can be undone for 24 h in the factory." | F22.3 (worker), F22.4b (UI) | F22 decision log, decision 10 |

### 3.3 Inbox

| Concept | Owner | Needs |
| --- | --- | --- |
| "Goes to" option "Conductor decides (Jev)"; D4's "Auto · intake rules decide" gains "then Jev" when Jev is on | F22.4b | F7 route, F22.2 |
| Chips "Routed by Jev · 0.91", "Jev · Triage 0.92", "You routed (Jev said Fix at 0.71, below 0.85, so you picked)" | F22.4b | item routing source with actor and score (gap 11) |
| Duplicate check "Is this the same as #33?" with "Not a duplicate" and "Same as #33, close it" | F22.2 (point), F22.4b (UI) | F6 intake hook (gap 12), GitHub issue close (gap 13) |
| Sidebar Inbox Jev chips and duplicate row | Out of M6 | Not drawn on `SidebarInbox.dc.html`; the board Inbox carries them. Mark **new** if Rohit wants them |

### 3.4 Overview and Activity

| Concept | Owner | Needs |
| --- | --- | --- |
| Overview: Jev node with edge labels "ask" and "answer + how sure", decision badge, popover "Conductor ⇄ Jev · last round trips", "Today: 29 decided · 7 advice only · 3 sent to you", "Decision settings →", "All in Activity →" | F22.4c | F22.3 counts |
| Sidebar Overview: "Jev decided 5 more today", "Jev: approve, 0.86" and "Jev: looks right, 0.72" chips, the Jev activity row | F22.4c | F22.3 |
| Activity: "Decisions" pill; rows "Jev: …", "Jev routed #43 …", "Jev advised: …"; meta "Jev said Fix at 0.71 …" | F22.4c | F22.2 events (actor `jev`) |
| Activity: UI check rows ("UI check sent back to ui", "UI check passed · 9 screenshots") | F21.3 | F21.2 events |
| Activity: command rows run by you ("unit passed · exit 0 · 52s · run by you from Runs") | F20.2 | gap 2 |
| Daily digest line "Jev decided N, you undid M" (**new**) | F22.3 | M5 F18 digest builder (gap 17) |

### 3.5 Workstreams

| Concept | Owner | Needs |
| --- | --- | --- |
| Decision node sub "Jev · 0.85" (D4 drew "Rules · else <fallback>") | F22.4c | F22.1 thresholds |
| Exit check "Checks, then Jev" as a choice; "Sure at"; Jev hints on the palette; `DecRef` notes ("Jev reads the answer", "Decision point: UI check") | F22.4c | F5.6 `checks-then-jev` (provided) |
| Command panel: "+ New command in Settings…", "Manage in Settings →" | F20.1 | F15 shell route `settings/commands` |
| Command panel judge: "Exit code, then Jev" and "Jev reads the output" | F20.1 (field), F22.2 (reader) | new `commands[].judge` |
| Command kind "Ask an agent" (`secrev`, "An agent answers the prompt; Jev reads the answer") | Dropped for v1 (decision 6) | none |

### 3.6 Teams (wizard, team page, role panel)

| Concept | Owner | Needs |
| --- | --- | --- |
| Role "UI testing" switch with the suggestion "Suggested for tester: its folders or instructions point at the app's UI" | F21.1 | new optional `Role.ui { on, testers[] }` (gap 9) |
| Wizard step "UI testing" (shown only when a role has UI testing on), "App under test" line, `UiPicker` (up to 3 testers in four kinds, "recommended" on Orca browser) | F21.1 | M4 F14.1 step list (gap 10) |
| Team page "UI testing · N" summary; problem "<role> has UI testing on but no UI tester." | F21.1 | M4 F14.1 problems |
| "Added by UI testing, whatever this switch says" group in the role's Skills and MCP fields | F21.1 | M4 F14.2 `CapabilityField` (gap 10) |
| "⚠ … not available on the Ubuntu server, so the lead starts this role on the Mac" | Dropped (Mac only) | none |
| Orca computer use permission note (Accessibility and Screen Recording on the Mac) | F21.1 | none |
| Role start "Checked by Jev" and "Command, then Jev" | F22.4c (UI), F22.2 (reader) | F13.5 reserved `check: "jev"` (provided) |

### 3.7 Archive

| Concept | Owner | Needs |
| --- | --- | --- |
| Decisions and checks: UI check rows with "who: Jev · 0.62 · unsure" and a screenshot strip; "Deleted on …: Settings › Archive deletes screenshots after 30 days." | F21.3 (UI check rows), F22.4c (Jev rows) | F21.2 store and retention |
| Brief against result: "UI check · 9 screenshots" evidence text | F21.3 | F21.2 |
| Export ▾ "Screenshots (zip)" (**changed**: a folder in Finder, decision 2) | F21.3 | F21.2 |
| Jev rows, scores and Jev-named summaries | F22.4c | F22.2 events |

### 3.8 Settings

| Section and concept | Owner | Notes |
| --- | --- | --- |
| Commands: header text, "+ New command", list rows (name, kind, scope pill, last result chip, line, "exit code decides · 10 min · used by 2"), editor (Name, Command with "N / 2000 characters" (**changed** from 4000: F5.6 and F20.1 allow 2000; D6 sets the counter), Scope, Timeout, Pass or fail by, Last run, Used by, "▷ Run now", Remove disabled while in use, unsaved-changes guard) | F20.1 | `factory.json` `commands` (M2 slice) plus `judge` and `resultFile`; last result is worker state, not `factory.json` (decision 6). **Changed:** the multi-line warning says the text runs verbatim in a shell (F8 `wrapLine`), not "Orca joins them with ;" |
| Commands: "Import from Orca quick commands: not available yet. Orca does not let plugins list or run them." | F20.1 | R1 answer; kept as drawn |
| Commands: "Script writes a result file" (`.conductor/runs/<run>/result.json`) | F20.1, last in slip order | Read from the item's worktree; `.conductor/runs/` is already git-ignored |
| UI testing › App under test: Address, "Start it with" (a command), ready when the address answers within 60 s, desktop-app note | F21.1 (UI), F21.2 (worker) | needs F20.1 commands; decision 4 |
| UI testing › UI testers in four groups (Orca built-in, Agent skill, MCP server, Command), Offer switch, "+ Mark a skill / a server / a command", Remove, "used by …" | F21.1 | M5 F19 scan (skills, MCP), F20.1 commands. **Changed:** no "not on Ubuntu server" chips |
| UI testing › Evidence: Screenshots (Every step, Failures only, End of each test), "Short screen recording when a UI test fails", "Show screenshots on the approval card", "Jev reads the same screenshots …" | F21.1, F21.2, F22.4a (while Jev is live, on `uitest.evidence.jevReads`) | Recording only if S3 says yes (decision 5). **Changed:** "Saved with the run report under .conductor/runs/<run>/ui/" becomes "Kept on this Mac with the run" (decision 2) |
| UI testing › Sharing the app | F21.2 (lock), F21.1 (text) | **Changed:** fixed text, no switch and no `oneAtATime` key: "One UI-testing run per project uses the app at a time; the others wait." The app starts in the lock holder's run worktree and restarts when the lock passes; one lock per project |
| Decisions: intro naming Jev, status pill "Not connected" / "Connected · on", "Set up the API" | F22.4a | F22.1 |
| Decisions › API sheet: API key ("Kept in the macOS keychain, never written to .conductor/factory.json"), Test connection, "Use Jev for decisions", privacy line, Disconnect | F22.1 (worker), F22.4a (UI) | decision 8 |
| Decisions › Default model: "Jev · TypeSafe", "Local model", "Code rules only" | F22.4a | **Changed:** "Local model" hidden (decision 9) |
| Decisions › table: Decision point, Asked when, Decided by, Mode (Off, Advise, Decide when sure), Sure at (stepper), Otherwise | F22.4a | F22.1 schema; F15.2's one-column table grows (gap 15) |
| Decisions › Advice only (plan, review, order), Later, Never decides alone, Every answer is logged, You can undo | F22.4a | `order` hidden (decision 9); Later stays text |
| Archive › Evidence: "Delete screenshots and recordings after" 30 days, 90 days, Keep with the run; the warning when runs go first; the impact line counts evidence | F21.2, F21.3 | M4 F15.2 retention pass (gap 16) |
| Agents › "Jev makes this call first …" under When a member runs out | F22.4a | M5 F16.3 rule line (M5-3). Jev decides when sure; below that it asks you (Decisions › Stuck). "This rule applies when Decisions › Stuck is off or advice only." |

## 4. Work breakdown

One spike, one design pass and eleven features (F22.4 is three plans). Each feature gets its own plan, `docs/plans/M6F<n>-<Name>.md`, in conductor-plan v1 format.

### S3. Spike: evidence capture and the Jev API (can start now; R1 was due Dec 10)

1.  R1 closure: confirm Orca 1.4.291+ still has no plugin call to list or run quick commands; record the answer F20 inherits from the M2 slice.
2.  Orca browser: can a member in a worktree take a screenshot (orca-cli skill, `orca` CLI) to a file it names, and can anything record the browser? Same for Playwright (skill and MCP) on the Mac. Record exact commands, file formats and sizes.
3.  Orca computer use: what a member needs (permissions) and whether its screenshots land as files.
4.  Showing images in a sandboxed frame: the largest `api.*` payload `src/ui/orca.ts` passes; data URLs for thumbnails; whether `adapter.openFile` or `rawCli` can open a file outside a workspace (full-size screenshot, recording).
5.  App under test: start a dev server in a worktree with a F8 `CommandRunner` terminal, detect "the address answers", and stop it; what happens with two worktrees on one port.
6.  Jev: the TypeSafe API's request and response shape, auth, limits and latency, from whatever spec exists; the macOS keychain from the worker (`security add-generic-password` / `find-generic-password` via `child_process`).

Output: `docs/plans/M6S3-EvidenceJevSpike.findings.md`.

### D6. Design pass (after D5 merges)

One PR on `Factory.dc.html` and `app.tsx` that restores, from the pre-D4 commit named in `boardHidden`, exactly the rows section 3 gives to F20 to F22, with this plan's changes: no Ubuntu text or "not on" chips, no "Ask an agent" command kind, the multi-line command warning reworded, evidence "kept on this Mac with the run", no "Local model" and no `order` advice point, recording drawn as conditional, the UI check card's "Send back to the team" and "Pass it" kept. It removes those rows from `boardHidden` (only Telegram and v2 rows remain) and reserves the M6 states row in `canvas.json` (5.4 item 7). Feature plans then add only their new states.

### F20.1 Commands list and Settings › Commands

`api.commands` (list, save, remove, run now) on top of the M2 slice; `commands[].judge` (`exit`, `exit-then-jev`, `jev`, default `exit`) and `resultFile`; last result and "used by" (flows, role start conditions, UI testing start command, UI testers) from worker state and the flow files; Settings › Commands with the editor as drawn; the command picker's "+ New command in Settings…" and "Manage in Settings →"; `orca-conductor commands list|run <id> [--worktree]` for the owner's shell. Remove is refused while in use.

### F20.2 Run command on runs

The "▷ Run command" menu on a live run in the board's run report (F12.3) and the run-report frame, running a command through F8's `CommandRunner` in that run's worktree; `command/*` events with actor `you`, the run id and `data.trigger: "manual"`, which the engine never reads as a block result; the status line and "See it in Activity →".

### F21.1 UI testing settings and the role switch

`factory.json` `uitest` (app address, start command, wait seconds, testers offered, evidence options, `evidence.jevReads`; no one-at-a-time key); Settings › UI testing; `Role.ui { on, testers }` in `src/shared/team.ts`; the role panel switch, the wizard's UI testing step, team page summary and problem; testers that are skills or MCP servers join the role's capabilities as "Added by UI testing" (M4 F14.2 enforcement, R2 and R3 answers).

### F21.2 Evidence capture, store and the UI check (worker)

`agent-team evidence add <file> --label "<text>" [--step n] [--failed]` for members with UI testing on, copying into `~/.orca-conductor/<ns>/evidence/<runId>/` with an index; the app-under-test start (once per stage, ready check, stop at stage close) and the one-tester lock; the UI check: when a UI-testing member reports its task done, the worker asks the `uicheck` point (a command tester's exit code first, then Jev when on, else the fallback), and a sent-to-you answer becomes a `ui-check` card with evidence; Pass and Send back act on that task (decision 3); events; evidence deletion in the nightly retention pass.

### F21.3 Evidence on screen

The live UI check card (board and sidebar, replacing the M3 fixture-only card), thumbnails served as data URLs, "+ N screenshots" and the recording opening on the Mac; run report and Archive evidence (Decisions and checks strip, Brief against result text, Export screenshots); Activity UI check rows; Settings › Archive's Evidence box and impact line.

### F22.1 Jev client, key and settings (worker)

A `DecisionModel` interface with the TypeSafe client and a fake for tests; the API key in the macOS keychain (never in `factory.json`); Test connection; `factory.json` additions: `jev.enabled`, `jev.model`, and per point `mode` (`off`, `advise`, `decide`) and `threshold`; the privacy rule (only the question's text and listed fields go out; secrets and paths outside the repo never do); timeouts and failure as "no answer", which goes to the fallback.

### F22.2 Jev at the decision points (worker)

One seam `askDecision(point, question, context)` used by F7 (route), F6 (dupe, new), F8 (plancheck, exit `checks-then-jev`, cmdcheck, uicheck, docscheck), F13.5 (rolestart `check: "jev"`) and F16.2 (stuck, "wait or switch"): rule first, then Jev when the point's mode is `decide` and the score meets "Sure at", else the fallback; `advise` adds advice to the card and decides nothing. Never for merge, release, deleting anything or the Plan approval and Release gates. Events of kind `decision` with actor `jev`, carrying point, question, answer, score and outcome.

### F22.3 Decision log and Undo

`api.decisions` (Jev decisions, advice and sent-to-you answers per project, today's counts, round trips), the "Decided by Jev" list with Undo for 24 h (decision 10), `orca-conductor decisions list|undo <id>`, the digest line, and the counts Overview and the sidebar show.

### F22.4a Settings › Decisions and the Agents line

Settings › Decisions in full: intro, status pill, the API sheet (`jevSetKey`, `jevTest`, `jevDisconnect` are panel-only owner actions; the key never travels in a request that the CLI can send), Default model, the table (Mode, Sure at, Otherwise; `dupe`, `stuck`, `plan`, `review` rows), Advice only, privacy line, "Jev reads the same screenshots" in UI testing, and Agents' "Jev makes this call first". Creates `FactoryJevStates.dc.html` at slot 4 (x 5920, y 5600) with three sections; this plan draws the first.

### F22.4b Jev in Approvals and Inbox

Advice boxes (plan gate, UI check, escalation with `retry:<model>` and `take-over`), "Decided by Jev" with Undo (`undoJevDecision`), Inbox chips, "Conductor decides (Jev)" and the duplicate check (`duplicateAnswer`), and the sidebar's Jev sheet and chips on cards if S1 A1 finds no host-verified board principal. Extends the states board.

### F22.4c Jev read-outs

Overview's Jev node and popover, the sidebar line and the digest-view state; Activity's Decisions pill and rows; Workstreams nodes, "Checks, then Jev", "Sure at", hints and the command chip's Jev suffix; role start "Checked by Jev"; command judge Jev options (F20.1 builds the field, F22.4c adds the options while live); Archive Jev rows. Owns the Jev-off sweep: with Jev never connected, no "Jev" text outside Settings › Decisions. Extends the states board.

Every Jev element renders only when `jev.enabled` and connected; with Jev off the board is M5's. Past Jev rows stay visible after a disconnect and Undo stays reachable for its 24 h; only live controls hide.

### M6 exit (Dec 26)

Section 1's four steps on this repo, with Rohit's live check in Orca on the Mac.

## 5. Running alongside M3 to M5

M6's dates (Dec 21 to 26) overlap M4 (to Dec 22) and M5 (Dec 18 to 23), with the holidays in the window. M6 leads with work that touches no M2 to M5 file.

### 5.1 What can start now (Dec 9), with no M2 to M5 code

The S3 spike (reads Orca, the CLIs and the Jev spec only); the F22.1 client and keychain (new files `src/shared/jev.ts`, `src/worker/jev.ts`, `src/worker/keychain.ts`, fake provider); the F22.2 pure `decide(rule, jevAnswer, mode, threshold, fallback)` in `src/shared/decide.ts` (call sites wait for the seam); the F21.2 evidence store (new `src/worker/evidence.ts`, `src/shared/evidence.ts`).

### 5.2 What M6 needs from M2 to M5 (the contracts)

"Provided" means the named plan already says it. "**Gap**" means it does not yet; section 5.3 says what to add.

| M6 feature | Needs | From | Provided? |
| --- | --- | --- | --- |
| F22.2 | One place every decision point asks before its fallback | F8 `resolveDecision`, `effectiveFallback`; F7 route; F13.5; F16.2 | **Gap 1**: each caller applies the fallback directly |
| F20.2 | Manual command runs that write events but never move an item | F8 `CommandRunner` (independent of the engine), F5.6 `command/*` rows | Runner provided. **Gap 2**: the event rows name actor `conductor` only and no `trigger` |
| F20.1 | `commands[].judge`, `resultFile`; `uitest`, `jev`, `decisions.<p>.mode/threshold` | F5.6 decision 4 (strict, additive keys), M5 decision 3 (one schema commit) | Provided; M6 keys land in one schema commit (5.4 item 3) |
| F20.1 | A runtime record of each command's last result | F8 events | **Gap 3**: last result is only in the event log; no per-command read |
| F20.1 | "Used by" across flows, role starts and UI testing | F5.6 `api.flows`, F13.5 team files | Provided (computed by F20.1) |
| F20.1, F21.1 | Register sections `commands` and `uitest` | M4 F15.1 Decision 4, `HIDDEN_SECTIONS` | Provided |
| F20.2 | A header action slot in the run report (board and frame) | M4 F12.3 (hides "▷ Run command") | **Gap 4**: no slot named for it |
| F20.1 | Command picker links into Settings | M4 F13.2 (hides them) | Provided as hidden |
| F21.2 | The `uicheck` point inside a run, not only on a decision block | F8 reads `uicheck` on decision blocks; F5.6 points table | **Gap 5**: no in-run decision trigger; decision 3 |
| F21.2, F21.3 | A `ui-check` card with real evidence and Pass / Send back | F10 `ApprovalKind` has `ui-check`; `evidence: { screenshots: { label }[] }` | **Gap 6**: evidence lacks ids, total count, recording, failed step |
| F22.3, F22.4b | Advice on cards; a Jev-decided list with its own undo | F10 `advice: null`, undo "until the next block starts" | **Gap 7**: no advice type; no second undo rule |
| F21.2, F22.2 | New `awaiting.code` and card reasons (`ui-check-waiting`, `duplicate-suspected`, kind `held`) | F5.6 closed list; M5 5.3 item 5 (additive rule) | Provided once M5's item 5 lands |
| F21.2, F22.2 | New event actions | F5.6 "the only list" rule | **Gap 8**: no M6 rows reserved (M5 did this as its item 13) |
| F21.1 | A fifth `Role` field | M4 collision point 3 (F5.7, F13.5, F14.2), M5 adds F16.3 | **Gap 9**: `Role.ui` not in the order |
| F21.1 | A conditional wizard step and an extra capabilities group | M4 F14.1 `WSTEPS`, F14.2 `CapabilityField` | **Gap 10**: no step slot; M5 adds `warnings` only |
| F21.1 | Skills and MCP servers to offer as UI testers | M5 F19 scan, M4 F14.2 enforcement | Provided |
| F22.2, F22.4b | Item routing source with actor and score | F7 chips ("You routed", "Rule") | **Gap 11**: no `jev` source or score field |
| F22.2 | A dupe step at intake, before routing | F6 intake claim | **Gap 12**: no hook; F6 non-goal 3 names F22 |
| F22.4b | Close a GitHub issue with a comment | F6 client (read, create); M5 gap 10 adds comments | **Gap 13**: no close |
| F22.2 | Stuck point: Jev first, through an injected `beforeLimitPolicy(runId, hit)` hook; the Agents policy only when the point is off or advice only | M5 F16.2 Decision 7, F16.3 | **Gap**: hook missing (5.3 item 20); no `collab.ts` edit by F22.2 |
| F22.2 | Role start `check: "jev"` | M4 F13.5 Requirement 16 | Provided (resolves to the fallback until F22) |
| F22.2 | `checks-then-jev` exit | F5.6, F8 | Provided |
| F22.4c | Activity's Decisions pill for actor `jev` | M4 F12.5 Decision 1, Q3 | **Gap 14**: engine decisions show under Conductor; the pill's return is named but not specified |
| F22.4a | Decisions table with Mode and Sure at columns | M4 F15.2 (one Otherwise column, seven or eight rows) | **Gap 15**: table built for one column |
| F20.1, F5.6 | One command line limit | F5.6 and F20.1: 2000 characters | Decided: 2000 everywhere (board counter, 3.8) |
| F21.2 | Evidence deletion in the nightly pass, and its share of the impact line | M4 F15.2 `src/worker/retention.ts` | **Gap 16**: the pass deletes runs only |
| F22.3 | A digest line | M5 F18 digest builder | **Gap 17**: digest sections are fixed |
| F21.3 | Thumbnails and an "Open recording" action through `window.orca` | `src/ui/orca.ts` strips non-JSON | S3 item 4 decides; no plan change needed if data URLs fit |
| All | Owner channel for owner actions (Run command, Pass it, Undo, API key) | M2 errata 11, F7.5 | Provided |
| F22.2 | Jev never grants a Plan approval or Release record | F7.5 (records only through the owner channel) | Provided |

### 5.3 What M2 to M5 plans should add when next edited

M6 does not edit them. Rohit's EGM rounds pick these up, as M5 decision 9 did; each line is the smallest change.

1.  **F8 (with F7, F13.5, M5 F16.2):** one `askDecision(point, question, context)` between each rule and fallback; M2 returns the fallback; it writes nothing, the caller records after its still-current check (M2-48).
2.  **F5.6, F8, F9:** `command/*` rows allow kind `you` (actor `user`) with `data.trigger` (`manual`, `block`, `exit`, `rolestart`, `uitest`), `commandId`, `from` and `outcome` (`passed`, `failed`, `timed-out`, `unclear`, `cancelled`, `interrupted`, `error`); the engine, F9 clocks and F18 notifier ignore manual rows (M2-49).
3.  **F8:** `CommandRunner.start` takes `context { trigger, actor, runId, from }` and `keepTerminal`, fires `onFinished(result)` when `poll` returns a final result, and returns `outputTail` (M2-50 to M2-52).
4.  **M4 F12.3:** `RunActions` takes `commandSlot?`, rendered first, before "Open worktree" (M4-17).
5.  **F5.6:** `uicheck` is also asked when a UI-testing task reports done; the rule answers `pass` or undecided (M2-54). Reserve awaiting codes `ui-check-waiting` and `duplicate-suspected`, kind `held` (M2-55).
6.  **F10:** `evidence: { items: { id, label, step, failed, check }[]; total; recording: { id, seconds } | null; source; failedStep | null } | null`, images only in `items` and `total`; M2 serves null (M2-56). `CARD_ACTIONS["ui-check"]` ("Pass it", "Send back to the team"), exempt from the changes-edge rule (M2-58).
7.  **F10:** `advice: { point, answer, score, text, note | null } | null`; no second undo rule, Jev's 24 h undo is F22.3's (M2-57). `endRunByOwner` reason `jev-undone` (M2-59). F7.5 flag `panelOnly` for `jevSetKey`, `duplicateAnswer`, Run command, Run now (M2-61).
8.  **F5.6 "Actions M6 writes", by kind with actors** (M2-60; `data` flat): `decision`: `jev-decided`, `jev-advised`, `jev-below-threshold`, `jev-unavailable` (actor `jev`), `jev-undone` (actor `user`); `conductor`: `ui-check-waiting`, `ui-check-auto-passed`, `app-started`, `app-stopped`, `app-failed`, `evidence-deleted`; `team`: `evidence-added`; `you` (actor `user`): `ui-check-passed`, `ui-check-sent-back`, `duplicate-confirmed`, `duplicate-rejected`, `jev-connected`, `jev-disconnected`; `github`: `issue-closed`, `close-failed`.
9.  **M4 collision point 3 (and M5 5.4 item 4):** F21.1 `Role.ui` after F16.3's `Role.fallback` (M4-16, M5-4).
10. **M4 F14.1, F14.2:** a step registry for conditional wizard steps (M4-18); `CapabilityField` `added` beside `warnings`, and `memberCapabilityFacts(ctx, roleName)` exported from `capability-catalog.ts` (M4-19).
11. **F7:** route record `source: "rule" | "owner" | "jev" | "fallback"`, `score`, `jev { answer, score, threshold } | null` (M2-62).
12. **F6:** `beforeRoute(item)` (go on or hold; a hold counts as a finished hand-off) (M2-63).
13. **F6 (with M5 gap 10):** close with a comment, owner action only; reverses F6 non-goal 5 (M2-64).
14. **M4 F12.5:** keep actor `jev` rows; the Decisions pill returns when any `jev` event is in scope; `ui-check-*` and `evidence-deleted` rows; hide `app-*` and `evidence-added`; optional row `undo` state (M4-20).
15. **M4 F15.2:** Decisions columns and rows from lists; `decisions.dupe.fallback`; choices for `dupe`, `stuck`, `plan`, `review` (M4-21).
16. **M4 F15.2:** `registerSweeper({ name, estimate, run })`; the impact line sums estimates; removing a run deletes its evidence (M4-22).
17. **M5 F18:** `buildDigest` takes `sections`, a section-only day still sends (M5-1).
18. **M3 F11.2, F11.4, F11.5, M4 F12.6:** name F21.3 for the UI check flip and F22.4a, b or c for Jev assertions; `pickActivity` keeps actor `jev`; sidebar UI check labels from `CARD_ACTIONS`; a report section slot after the outcome block (M3-14 to M3-17, M4-23).
19. **M4 D4, M5 D5:** `boardHidden` keeps F20 to F22 rows by D4 id (R1, A1 to A4, O2, I1 to I4, V1 to V3, W1 to W6, W8, T4, T5, S2, S3, S7, X2 to X6), source commit in its own field; D5 records each states board's height (M4-28, M5-5).
20. **M5 F16.2, F16.3:** `beforeLimitPolicy(runId, hit)` before `decideOnLimit`, eligible models exported, `data.decisionId` on the swap; the Agents line ends "applies when Decisions › Stuck is off or advice only" (M5-2, M5-3).
21. **Further:** F9 Not in scope 4 "Jev never approves gates" (M2-65); `ArchiveDetail` evidence part (M4-24); `layoutFlow` Jev input (M4-25); Jev-off text "Team lead decides" (M4-26); `BoardRoute` settings route takes `command`, `new`, and F12.1 states which owner actions follow S1 A1 (M4-27); line limit stays 2000 (M2-66).

Without 1, 2, 5 and 6, the M6 feature plans have to reopen merged M2 code.

### 5.4 Collision points and file ownership

1.  **New files, owned by M6:** `src/shared/decide.ts`, `src/shared/jev.ts`, `src/worker/jev.ts`, `src/worker/keychain.ts`, `src/worker/decision-log.ts`, `src/shared/evidence.ts`, `src/worker/evidence.ts`, `src/worker/app-under-test.ts` (lock in `<ns>/uitest-lock/<projectId>.json`), F22.2's `ask-decision.ts`, `ui-check-decision.ts`, `advice.ts`, `decide-question.ts`, and settings section files under `src/ui/board/settings/sections/` (`commands`, `uitest`; F22.4a replaces F15.2's `decisions` body).
2.  **`src/worker/collab.ts`:** one M6 feature edits it, after M5's two: F21.2, two lines (its `TOOLS.member` entry and the task-done hook). F20.2 listens for run status in `main.ts`, F22.2 uses `beforeLimitPolicy` (item 20 of 5.3), and F21.1 edits only `capability-catalog.ts`; none edits `collab.ts`.
3.  **`src/shared/factory-settings.ts`:** one schema commit adds every M6 key (`commands[].judge`, `commands[].resultFile`, `uitest`, `jev`, `decisions.<point>.mode`, `.threshold` for the 11 points of decision 9 with no schema default, `archive.evidence` (`"30" | "90" | "keep"`, default `"30"`), `uitest.evidence.jevReads` (boolean, default false); no `uitest.oneAtATime`), first in F20.1 task 1. F22.1, F22.2 and F22.4a cite it.
4.  **`src/shared/team.ts`:** F21.1 adds `Role.ui` after F16.3.
5.  **`src/shared/ipc.ts`:** F21.2 adds `agent-team evidence`; F20.1 and F22.3 add `orca-conductor commands` and `decisions` as `case` lines in `client.ts`, with no `ipc.ts` edit. Run `codegraph impact` first (AGENTS.md).
6.  **M4 and M5 UI files:** M6 adds states only, after the owning feature merges. D6 is the only M6 edit of `Factory.dc.html` and `app.tsx`.
7.  **M6 canvas row:** D6 reserves a row at y 5600 in `canvas.json`, below M5's row (y 4000), with x = 1480 × n: F20.1 at 0, F20.2 at 1, F21.1 at 2, F21.3 at 3, F22.4a/b/c share slot 4 at x 5920 (F21.3 adds `FactoryEvidenceStates.dc.html`; F22.4a creates `FactoryJevStates.dc.html` with three sections, F22.4b and c extend it).
8.  **Tracked `dist/` bundles:** rebuild after merging, never resolve by hand.

### 5.5 Order

```mermaid
flowchart LR
  S3[S3 spike] --> F212[F21.2 evidence, UI check]
  S3 --> F221[F22.1 Jev client]
  F8[M2 F8 commands slice] --> F201[F20.1 Commands]
  F151[M4 F15.1, F13.2] --> F201
  F201 --> F202[F20.2 Run command]
  F123[M4 F12.3] --> F202
  F201 --> F211[F21.1 UI testing settings, role]
  F142[M4 F14.1, F14.2, M5 F16.3, F19] --> F211
  F211 --> F212
  F10[M2 F10] --> F212
  F212 --> F213[F21.3 evidence on screen]
  F126[M4 F12.4, F12.6, F15.2] --> F213
  F221 --> F222[F22.2 decision points]
  F162[M5 F16.2] --> F222
  F222 --> F223[F22.3 log, undo]
  F223 --> F224a[F22.4a Settings Decisions]
  F224a --> F224b[F22.4b Approvals, Inbox]
  F224a --> F224c[F22.4c Read-outs]
  F223 --> F224b
  F223 --> F224c
  F152[M4 F15.2, F12.5, F12.2] --> F224a
  D5[M5 D5] --> D6[D6 design pass]
```

Three lanes: commands (F20.x), evidence (F21.x, needs F20.1 for the start command and command testers), Jev (F22.x). They meet at the M6 exit.

## 6. Risks

1.  **The Jev API (new).** The TypeSafe spec, key and limits are not in the repo. If they are not available by Dec 24, F22 ships complete against the fake provider, off by default, and step 4 of the exit waits for the key (decision 7).
2.  **Capture is unproven (new).** Whether a member can save Orca browser screenshots and recordings as files is unchecked. S3 decides; the fallback is Playwright (skill or MCP) screenshots only, and the recording switch stays hidden.
3.  **R1.** Orca has no plugin API for quick commands; the M2 slice's own list and new Orca terminal stay the answer, and Settings says so.
4.  **Jev and untrusted text.** Issue and PR text reaches Jev for `route` and `dupe`. Jev's answers are bounded to the point's choices, so a hostile issue can at most mis-route an item or mark a duplicate for the owner to confirm; closing an issue is always an owner click, and Undo covers the rest. `inject` (a local screen) stays later (decision 9).
5.  **Dates and overlap.** M6 lands Dec 21 to 26 on top of M4 and M5 UI files, over the holidays. Slip order: the recording, the duplicate check, the Overview popover, the advice points, the result file.
6.  **Live check:** harnesses don't prove the browser, the keychain or Jev. The exit needs a live run on the Mac.

## 7. Decisions

Accepted by Rohit on 2026-12-09 as recommended ("apply all"; the twelve decisions below are unchanged):

1.  **Feature split:** the nine features of section 4, plus S3 and D6. *Recommended:* yes; it keeps worker and UI apart, as M4 and M5 do, and lets F22's worker start now.
2.  **Where evidence lives:** in `~/.orca-conductor/<ns>/evidence/<runId>/`, handed over by members with `agent-team evidence add`, not under `.conductor/runs/<run>/ui/` as drawn; Export opens the folder. *Recommended:* yes; worktrees are deleted after a run, and M4 decision 7 keeps run data out of the repo.
3.  **Where the UI check sits:** inside the run, on the UI-testing member's task as drawn ("UI check · One-off run · tester"): Pass lets the task count as done, Send back reopens it with your note; a flow decision block on `uicheck` reads that run's verdict. *Recommended:* as drawn; a separate flow block would split one check across two places.
4.  **App under test with several worktrees:** one UI-testing session per project at a time (the design's "one tester per window" lock, extended to the address), the app started once per stage from Settings › UI testing. *Recommended:* yes for M6; a per-worktree port is a later candidate.
5.  **Recording:** drawn and built only if S3 shows the Orca browser or Playwright can record on the Mac; otherwise the switch and "▶ recording" stay hidden. *Recommended:* yes; screenshots carry the check.
6.  **Commands scope:** drop the "Ask an agent" command kind for v1 (D4 already removed it); keep "Exit code, then Jev" and "Jev reads the output" as F22 judges; keep "Script writes a result file", last in the slip order; last results are worker state, not `factory.json`. *Recommended:* yes; an agent command needs a session outside any team, which nothing else in v1 has.
7.  **Jev without the API:** build behind a `DecisionModel` interface with a contract-tested fake; the TypeSafe client lands when the spec arrives; Jev ships off. *Recommended:* yes; the roadmap already says "Off until the API is connected".
8.  **Where Jev settings live:** mode, threshold and on/off per project in `factory.json` (they travel with the repo), the API key machine-wide in the macOS keychain. *Recommended:* yes; it is the roadmap's default and matches M5 decision 3.
9.  **Which points Jev serves in M6:** decide points `route`, `dupe`, `plancheck`, `exit`, `cmdcheck`, `uicheck`, `docscheck`, `rolestart`, `stuck`; advice points `plan` and `review`. Not `inject` and "Local model" (no local model is planned), not `order` (Approvals stays oldest first). *Recommended:* yes; `inject` and `order` are listed as later candidates.
10. **Undo of a Jev decision:** for 24 h as drawn; Undo puts the item back at that point waiting on you and stops any run the decision started (the Take over cleanup); refused once the item has passed one of your gates or shipped. *Recommended:* yes; it keeps your gates final.
11. **Duplicate check:** in M6, with "Same as #33, close it" closing the issue with a comment only on your click. *Recommended:* yes, first to slip after the recording.
12. **Date:** Dec 26 stays, with the start-now work of 5.1, the slip order of risk 5, and the M2 to M5 additions of 5.3 asked for in the current EGM rounds. *Recommended:* yes.

### Review amendments 2026-12-10

Rohit said "apply all" to the Opus review; the review's recommendations settle these owner calls. They refine, not reopen, the decisions above.

*   **Decision 1:** F22.4 is three plans (F22.4a, b, c), so eleven features (U22).
*   **Decision 4 note:** the app under test starts in the lock holder's run worktree and restarts when the lock passes to another run; the lock is keyed per project; the "one tester per window" switch and `uitest.oneAtATime` are dropped for fixed text (U6).
*   **Decision 7 note:** no spec by Dec 17 closes S3 J1 to J5 as not tested; F22.1's client stays open to Dec 24 (S3-f).
*   **Sidebar fallback (U5):** if S1 A1 finds no host-verified board principal, the board shows F12.3's hand-off sentence and the sidebar gets a small "Jev" sheet (key, Test, Disconnect) plus Undo.
*   **Stuck (U7):** Jev is asked first through `beforeLimitPolicy`; a sure answer applies; below the threshold goes to `decisions.stuck.fallback`; the Agents policy applies only when the point is off or advice only.
*   **Past Jev rows (U11):** they stay visible after a disconnect, Undo stays reachable for 24 h; only live controls hide.
*   **Evidence retention (crosscheck xc-1-2):** missing `archive.evidence` means `keep`; F20.1 owns its sole schema edit, F21.2 the sweeper and F21.3 the control. **Command line (U21):** 2000 characters everywhere, including the board counter.

### Crosscheck integration contracts

These contracts supersede conflicting earlier task text and acceptance examples in this milestone and its feature plans.

* F20.1's manual helper belongs to Settings and the CLI only. F20.2's authorized live-run action shares the runner, owns its lifecycle and event writes, and judges only the exit code, never a result file. The F20.1 CLI verbs belong in `worker/client.ts`; the existing run owner check and IPC contract remain unchanged.
* Settings Run now and CLI command launch use separate verified owner command-launch actions. The CLI uses F7.5 owner verification, not ordinary factory Pause; Run now is unavailable on an unapproved board. Neither unverified board calls nor unverified local clients may launch.
* UI testing always takes the per-project lock. No address means no probe; an address without a start command still locks and probes the external app, but never starts or stops it. Recording support is one S3-derived capability; unsupported recordings are absent from storage and `null` in the nullable card view, refused on add and hidden in UI.
* Evidence, UI-check card IDs and verdict events share a persisted stable check-attempt key. Deduplication and failed-evidence checks are per attempt, including a clean retry after send-back. F21.2 commits completion and initial hold atomically and resumes incomplete waiting checks after restart.
* F21.2 alone produces the UI-check rule result: pass only for exit zero with no failed evidence, otherwise undecided. F22.2 consumes that result without deriving a verdict from the exit code.
* `jev.model = "rules"` is an effective decision-off mode: no ask, key read or decision event; the saved key and connection-test state remain intact. Off-state screens retain saved settings but show neutral effective fallbacks without Jev options or stored Jev labels outside Decisions. F20.1 owns the shared command-judge renderer and F22.4 uses its availability gate.
* F22.1's `DecisionModel` is the sole provider interface; F22.2 maps its question to `text`, context to allowlisted `fields`, and uses its result and reason vocabulary, with `no-input` local. Asking is unlocked; the caller checks currentness and applies under its lock, then publishes Activity and the decision record from a typed applied receipt with stable ID, effect, Undo snapshot and reopen registration. Stale answers publish neither.
* Undo uses `undoJevDecision({ decisionId, expectedRevision, operationId })`, with the revision projected by F22.3 and availability determined by `undo.state`, not remaining time. Current waiting UI-check cards project below-threshold sent-to-you answers as well as advice without changing their logged outcome.
* F22.2 hooks F16.2's `onMemberLimit` in `collab.ts`, separately from F21.2's task-done hook, after both M5 owners merge. D6 derives its row from the maximum occupied merged D5 board bounds and verifies the full merged D4/D5/D6 layout. Its Commands row has a terminal chip, no Kind selector and a 2,000-character counter; Archive says “Delete screenshots after” without recording support and the combined label when supported.
