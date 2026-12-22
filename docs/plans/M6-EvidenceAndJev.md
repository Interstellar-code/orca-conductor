# M6: Evidence and Jev (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all twelve recommendations in section 7 accepted). Amended 2026-12-10 after the Opus review and crosschecks (section 7, "Amendment ids"). Updated 2026-12-22: S3, D6 and F20.1 to F22.4 (F22.4 as a, b and c) are merged and shipped in 0.15.0; 0.15.1 enables Jev API setup in the sidebar. **Closed 2026-12-22:** the owner accepted the remaining exit checks (section 1, "M6 exit") by approval; no live run of them is recorded. The "Run now" and "Run command" presses moved to M7 as a known limit, because they refuse in the installed app until Orca supplies host proof (M7 section 2.1, gap 6).
*   **Roadmap:** M6 "Evidence and Jev": F20 "Run command" (risk R1), F21 "UI testing stage and evidence", F22 "Jev decisions, undo, log". No deadline (decision 12). [Features](../designs/project/RoadmapFeatures.dc.html), [original timeline](../designs/project/RoadmapTimeline.dc.html), [risks](../designs/project/RoadmapRisks.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW).
*   **Covers:** the three cards, split into eleven features, a spike and a design pass (section 4), plus every item the M2, M3, M4 and M5 plans hand to "M6", "F20", "F21" or "F22" (section 2).
*   **Grounded in:** the Factory board (`Factory.dc.html`, the pre-D4 board on main at `11beb6d`): the run report's "▷ Run command" menu, Approvals' UI check card and Jev boxes, Overview's Jev node, Inbox's duplicate check, Activity's Decisions pill, Settings › Decisions, Archive's screenshot strip; in `docs/designs/src/wsflow/app.tsx` `CommandsApp`, `UiTestApp`, `UiField`, `UiPicker`, `ArchiveSettings`, `DecRef`; the sidebar boards; risk R1.
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) with its Errata, [M3-SidebarLive.md](./M3-SidebarLive.md), [M4-FullBoard.md](./M4-FullBoard.md), [M5-RunsUnattended.md](./M5-RunsUnattended.md) and their feature plans. A feature plan wins over its umbrella. M6 edits none of those plans; section 5.3 lists what they should add. **Reviewed 2026-12-10** ([M6 plans review](https://claude.ai/artifact/2nHEGWpJ9Gop9KvvqH1hH5), Rohit: "apply all"); fixes for M2 to M5 stay review tables.

--------------------------------------------------------------------------------

## 1. Goal

M6 makes the factory **show its work and take the routine calls**: Rohit can run any factory command in a live run's worktree and manage them in Settings › Commands; a role with UI testing on drives the app and its screenshots (and a short recording when a test fails) reach the UI check card, the run report and the archive; Jev, once its API is connected, answers the routine decision points with how sure it is, every answer logged and undoable for 24 h, and the factory works exactly as in M5 with Jev off.

**Success criterion (as M2 to M5):** the design is the judge. M6 is done when every element the M2 to M5 plans hid "until F20 to F22" is drawn from live worker data and does what it says, in Orca, on this repo. M7, v2 and "later" elements stay hidden.

**M6 exit:** on this repo, from the board alone:

1.  **Commands.** Rohit adds `e2e` in Settings › Commands, presses "▷ Run now" and sees "passed · exit 0 · 9s"; on a live run "▷ Run command" runs `unit` in that worktree and Activity shows "unit passed · exit 0 · 52s · run by you from Runs". An ended run's menu says "Commands run only in live runs". *Moved to M7 (owner, 2026-12-22): the "▷ Run now" and "▷ Run command" presses and their results. Adding `e2e` and the ended-run menu stay in M6.*
2.  **UI testing.** The `qa-live` tester has UI testing on with the Orca browser and `e2e`. Settings › UI testing names the app's address and start command. The QA stage starts the app, the tester walks it, and the UI check card arrives in Approvals with three screenshots, "+ N screenshots" and, when a step failed and recording is supported, "▶ 12 s recording". "Send back to the team" reopens the tester's task with the note; "Pass it" lets the stage go on. The run report and archive keep the screenshots until Settings › Archive deletes them.
3.  **Jev off.** With no API key, Settings › Decisions says "Decisions are off", every point shows its fallback, the factory behaves as in M5, and no Jev word appears elsewhere.
4.  **Jev on.** After "Set up the API", "Test connection" and "Use Jev for decisions", a routed item shows "Routed by Jev · 0.91"; a stage exit decided by Jev appears in "Decided by Jev" with Undo; a plan gate card carries "Jev advises: approve · 0.82" and still waits for Rohit; an answer below "Sure at" goes to the point's fallback and says so. Undo puts the item back at that point, waiting on Rohit. Activity's Decisions pill lists every question, answer, score and who acted.

Step 4 needs a TypeSafe key; without one, the exit records it against the contract-tested fake and leaves the live check to Rohit (decision 7).

## 2. What M2 to M5 hand to M6

Items those plans name for "M6", "F20", "F21" or "F22". M6 owns them.

| From | What M6 does | Feature |
| --- | --- | --- |
| M2 3.3, 4 "F20 slice", F8 non-goal 3, F5.6 Decision 13 | Settings › Commands (the list editor), Run now, last result, Used by; the slice's `commands` keys stay; the command picker's "+ New command in Settings…" and "Manage in Settings →" (M4 F13.2, D4 W6, F13.1 non-goal 2) | F20.1 |
| M2 3.6, F10 non-goal 6, M3 F11.5, M4 3.7, F12.3, D4 R1 | "▷ Run command" on a live run (run report and board Runs) | F20.2 |
| M2 3.3, F8 non-goal 3, D4 W6 | Command judges "Exit code, then Jev" and "Jev reads the output" (the `cmdcheck` point) | F22.2 (worker), F20.1 (field) |
| M2 3.5, F9 non-goal 5, F8 non-goal 5, F10 `ui-check` kind, `evidence`, M3 F11.2 Q3, F11.4, M4 3.4, F12.6 | The UI check card from live data: evidence, "Send back to the team", "Pass it"; the M3 fixture-only card goes live; UI check gates | F21.2, F21.3 |
| M4 3.6, F14.1, F14.2, D4 T4 | Role "UI testing" switch, wizard step, team page "UI testing · N" and its problem, "Added by UI testing" capabilities | F21.1 |
| M4 3.8, F12.4, D4 X2, X4 | Archive: screenshot strip, "UI check · N screenshots", Export screenshots | F21.3 |
| M4 3.10, F15.2 non-goal 2, D4 X6 | Settings › Archive: "Delete screenshots and recordings after" | F21.2 (worker), F21.3 (UI) |
| M4 F15.1 `HIDDEN_SECTIONS` | Sections `commands` (F20) and `uitest` (F21) register in the F15 shell | F20.1, F21.1 |
| M4 F12.5 non-goal 2, M5 F17.2 | Activity: UI check rows and the Run command "See it in Activity →" link | F21.3, F20.2 |
| M1 F5, F5.6 Decision 4 (actor `jev` reserved), F12.5 Q3 | Jev decision events with actor `jev`; the Decisions pill returns | F22.2, F22.4c |
| M2 3.2, F6 non-goal 3, F7 non-goal 1, M3 F11.3, M4 3.3, D4 I1, I2, I4 | "Conductor decides (Jev)", "Routed by Jev · 0.91", "Jev · Triage 0.92", the duplicate check | F22.2, F22.4b |
| M2 3.3, F5.6 points, F8 `checks-then-jev`, M4 F13.1, F13.2, D4 W2 | Decision nodes "Jev · 0.85", "Checks, then Jev", "Sure at", palette hints | F22.4c |
| M4 F13.5 `check: "jev"`, D4 T5 | Role start "Checked by Jev" and "Command, then Jev" | F22.2, F22.4c |
| M2 3.5, F7.5 non-goal 4, F10 `advice`, M3 F11.2, F11.4, M4 3.4, F12.6, D4 A1 to A4 | "Jev advises" boxes, "Jev leans pass (0.71) but needs 0.85", "Decided by Jev" with Undo for 24 h, sidebar "Decided by Jev today · 5" | F22.3, F22.4b |
| M3 3.2, F11.4, M4 3.2, F12.2, D4 O2 | Overview: Conductor ⇄ Jev node, round trips popover and counts, sidebar "Jev decided 5 more today" and chips | F22.4c |
| M4 3.10, F15.2 Decision 5, Q4, D4 S7 | Settings › Decisions in full: intro, status pill, API sheet, Default model, Mode, Sure at, Advice only, the logged-and-undoable lines | F22.1, F22.4a |
| F5.6 points table | Readers for `dupe` (F22) and the Jev step before every point's fallback; `inject` stays without a reader (decision 9) | F22.2 |
| M5 3.3, 3.5, 3.8, F16.2 Decision 7, F16.3, D5 | the Agents line "Jev makes this call first" under "When a member runs out"; "Switched ui to Sonnet 5.5 instead of waiting" with Undo; "Jev: switch ui now, don't wait" | F22.2, F22.4a |
| M4 D4 `boardHidden`, M5 D5 | Restore the F20 to F22 rows D4 removed, with this plan's changes | D6 |

These stay out of M6: Telegram (v2); Jev's "Later" points (model routing per task, test and CI failure triage, PR risk tier: v2); the `inject` point and "Local model" (decision 9); "Plan with AI" and "Enhance with AI" (later, M4 decision 5); the Language switch (no owner, M5 flag 9).

## 3. What the designs ask for, screen by screen

Owner: the building feature. **New**: not on the roadmap cards. **Changed**: built differently from the design because of a settled decision. Exact strings: the Factory board and D6's restore tables.

### 3.1 Runs and the run report

| Concept | Owner |
| --- | --- |
| "▷ Run command" menu (one row per command, "Manage commands in Settings →"), disabled on an ended run ("Commands run only in live runs. This run has ended."); progress, result and "See it in Activity →" | F20.2 |
| UI check evidence in the report ("UI checks" section after the outcome block, live runs) | F21.3 |

### 3.2 Approvals (board and sidebar)

| Concept | Owner |
| --- | --- |
| UI check card: evidence line, three labelled thumbnails, "+ 9 screenshots", "▶ 12 s recording", "Open run report", "Send back to the team", "Pass it" | F21.3 (UI), F21.2 (worker) (F10 `ui-check` kind and `evidence` (gap 6), decision 3) |
| "Jev leans pass (0.71) but needs 0.85, so it is yours" on the UI check card | F22.4b |
| "Jev advises: approve · 0.82" on plan gates | F22.4b |
| "Jev advises: one more round on Claude · Opus 5.5 · 0.64" on escalation cards | F22.4b |
| "Decided by Jev · showing 2 of 29" with Undo (24 h); sidebar "Decided by Jev today · 5" | F22.3 (worker), F22.4b (UI) (decision log, decision 10) |

### 3.3 Inbox

| Concept | Owner |
| --- | --- |
| "Conductor decides (Jev)"; "Auto · intake rules decide" gains "then Jev" | F22.4b |
| Chips "Routed by Jev · 0.91", "Jev · Triage 0.92", "You routed (Jev said Fix at 0.71 …)" | F22.4b |
| Duplicate check "Is this the same as #33?", "Not a duplicate", "Same as #33, close it" | F22.2 |

### 3.4 Overview and Activity

| Concept | Owner |
| --- | --- |
| Overview Jev node (edge labels "ask", "answer + how sure"), round trips popover, "Today: 29 decided · 7 advice only · 3 sent to you"; sidebar "Jev decided 5 more today", Jev chips and activity row | F22.4c |
| Activity "Decisions" pill and "Jev: …" rows (actor `jev`) | F22.4c |
| Activity UI check rows; command rows "run by you from Runs" | F21.3; F20.2 |
| Daily digest line "Jev decided N, you undid M" (**new**) | F22.3 |

### 3.5 Workstreams

| Concept | Owner |
| --- | --- |
| Decision node sub "Jev · 0.85"; exit "Checks, then Jev"; "Sure at"; palette hints; `DecRef` notes | F22.4c |
| Command panel "+ New command in Settings…", "Manage in Settings →" | F20.1 |
| Command judge "Exit code, then Jev" and "Jev reads the output" | F20.1 (field and shared renderer), F22.4c (Jev options), F22.2 (reader) (`commands[].judge`) |
| Command kind "Ask an agent" | Dropped for v1 |

### 3.6 Teams

| Concept | Owner |
| --- | --- |
| Role "UI testing" switch and suggestion | F21.1 |
| Wizard step "UI testing" (only when a role has it on), `UiPicker` (up to 3 testers, "recommended" on Orca browser) | F21.1 |
| Team page "UI testing · N"; problem "<role> has UI testing on but no UI tester." | F21.1 |
| "Added by UI testing" group in Skills and MCP fields; the computer use permission note (Accessibility, Screen Recording) | F21.1 |
| "Not available on the Ubuntu server" warning | Dropped |
| Role start "Checked by Jev" and "Command, then Jev" | F22.4c |

### 3.7 Archive

| Concept | Owner |
| --- | --- |
| Archive detail, Decisions and checks: UI check rows with a screenshot strip, "Deleted on …" line; Brief against result "UI check · 9 screenshots" | F21.3 |
| Jev rows ("Jev · 0.62 · unsure"), scores and Jev-named summaries | F22.4c |
| Export ▾ "Screenshots (zip)" (**changed**: a folder in Finder, decision 2) | F21.3 |

### 3.8 Settings

| Section and concept | Owner | Notes |
| --- | --- | --- |
| Commands: list, editor (Name, Command with "N / 2000 characters" (**changed** from 4000), Scope, Timeout, Pass or fail by, Last run, Used by, "▷ Run now", Remove disabled while in use, unsaved-changes guard) | F20.1 | `commands` plus `judge` and `resultFile`; last result is worker state (decision 6). **Changed:** the multi-line warning says the text runs verbatim in a shell (F8 `wrapLine`); a terminal chip, no Kind selector |
| Commands: "Import from Orca quick commands: not available yet." (R1 answer, as drawn); "Script writes a result file" (`.conductor/runs/<run>/result.json`, read from the item's worktree) | F20.1 (result file last in slip order) | |
| UI testing › App under test (Address, "Start it with", ready within 60 s, desktop-app note) | F21.1 (UI), F21.2 (worker) | needs F20.1; decision 4 |
| UI testing › UI testers in four groups, Offer switch, "+ Mark a …", Remove, "used by …" | F21.1 | **Changed:** no "not on Ubuntu server" chips |
| UI testing › Evidence: Screenshots (Every step, Failures only, End of each test), recording switch, "Show screenshots on the approval card" | F21.1, F21.2 | Recording only when `RECORDING_AVAILABLE` (decision 5). "Kept on this Mac with the run" (decision 2). No image sharing with Jev (decision 14). |
| UI testing › Sharing the app | F21.2 (lock), F21.1 (text) | **Changed:** fixed text, no switch, no `oneAtATime` key: "One UI-testing run per project uses the app at a time; the others wait." |
| Decisions: intro, status pill "Not connected" / "Connected · on", "Set up the API", API sheet (key "Kept in the macOS keychain, never written to .conductor/factory.json", Test connection, "Use Jev for decisions", privacy line, Disconnect) | F22.4a (UI), F22.1 (worker) | decision 8 |
| Decisions › Default model: "Jev · TypeSafe", "Local model", "Code rules only" | F22.4a | **Changed:** "Local model" hidden (decision 9) |
| Decisions › table (Decision point, Asked when, Decided by, Mode Off/Advise/Decide when sure, Sure at, Otherwise); Advice only (plan, review, order); Later; "Never decides alone", "Every answer is logged", "You can undo" | F22.4a | F22.1 schema; F15.2's one-column table grows (gap 15); `order` hidden (decision 9) |
| Archive › Evidence: "Delete screenshots and recordings after" 30 days, 90 days, Keep with the run; warning when runs go first; impact line counts evidence | F21.2, F21.3 | M4 F15.2 retention pass (gap 16). Without recording support the label reads "Delete screenshots after"; a missing `archive.evidence` means Keep |
| Agents › "Jev makes this call first …" under When a member runs out | F22.4a | M5 F16.3 rule line. Jev decides when sure, else it asks you (Decisions › Stuck); "This rule applies when Decisions › Stuck is off or advice only." |

## 4. Work breakdown

One spike, one design pass and eleven features, each with its own plan `docs/plans/M6F<n>-<Name>.md`.

### S3. Spike: evidence capture and the Jev API (can start now; R1 was due Dec 10)

Plan: [M6S3-EvidenceJevSpike.md](./M6S3-EvidenceJevSpike.md). S3 R1’s discrepancy describes the earlier drafts. Its finding should cite the alignment already made in F20.1 Overview and D6 Decision 6: no import action, only an explanatory note if no API exists. Do not reopen that copy decision. Covers R1 closure, screenshot and recording capture, images in a sandboxed frame, the app under test, and the TypeSafe API and keychain. Output: `M6S3-EvidenceJevSpike.findings.md`. Its recording verdict sets the one capability `RECORDING_AVAILABLE`, consumed by F21.1, F21.2 and F21.3: when false, stored evidence has no recording, the nullable card view carries `recording: null`, a recording add is refused and every recording element is hidden.

### D6. Design pass (after D5 merges)

Plan: [M6D6-DesignPass.md](./M6D6-DesignPass.md). One PR on `Factory.dc.html` and `app.tsx` that restores, from the pre-D4 commit named in `boardHidden`, exactly the rows section 3 gives to F20 to F22, with section 3's changes plus: a terminal chip with no Kind selector, recording drawn as conditional (Archive says "Delete screenshots after" without recording support, the combined label when supported), the UI check card's "Send back to the team" and "Pass it" kept. It removes those rows from `boardHidden` (only Telegram and v2 rows remain) and reserves the M6 states row in `canvas.json` (5.4 item 7). Feature plans then add only their new states.

### F20.1 Commands list and Settings › Commands

`api.commands` (list, save, remove, run now) on the M2 slice; `commands[].judge` (`exit`, `exit-then-jev`, `jev`, default `exit`) and `resultFile`; last result and "used by" (flows, role starts, UI testing start command and testers) from worker state and flow files; Settings › Commands as drawn; the picker's "+ New command in Settings…" and "Manage in Settings →". F20.1 owns the shared command-judge renderer; F22.4 uses its availability gate. `orca-conductor commands list` (read-only, a `case` line in `worker/client.ts`; IPC contract unchanged). There is no `commands run` verb in M6; any later verb would be its own F7.5-verified owner action, not ordinary Pause. Settings "Run now" is a panel-only verified owner command-launch action, unavailable on an unapproved board; an unverified board call never launches. The manual helper serves Settings only. Remove is refused while in use.

### F20.2 Run command on runs

The "▷ Run command" menu on a live run in the board's run report (F12.3) and the report frame, the authorized live-run action: it shares F8's `CommandRunner` with F20.1 but owns its lifecycle and event writes, runs in that run's worktree, judges only the exit code, and writes `command/*` events of kind `command`, actor `user`, the run id and `data.trigger: "manual"`, which the engine never reads as a block result; the status line and "See it in Activity →".

### F21.1 UI testing settings and the role switch

`factory.json` `uitest` (app address, start command, wait seconds, testers offered, evidence options; no one-at-a-time key); Settings › UI testing; `Role.ui { on, testers }`; the role panel switch, the wizard step, team page summary and problem; skill and MCP testers join the role's capabilities as "Added by UI testing" (M4 F14.2).

### F21.2 Evidence capture, store and the UI check (worker)

`agent-team evidence add <file> --label "<text>" [--step n] [--failed]` for members with UI testing on, copying into `~/.orca-conductor/<ns>/evidence/<runId>/` with an index. Evidence, UI-check card ids and verdict events share one persisted stable check-attempt key; deduplication and failed-evidence checks are per attempt, including a clean retry after send-back. F21.2 commits completion and the initial hold atomically and resumes incomplete waiting checks after restart.

App under test: UI testing always takes the per-project lock. No address means no probe; an address with no start command still locks and probes the external app but never starts or stops it; with a start command the app starts once per stage in the lock holder's run worktree and stops at stage close. The UI check: when a UI-testing member reports its task done, the worker asks the `uicheck` point (a command tester's exit code first, then Jev when on, else the fallback). F21.2 alone produces the UI-check rule result: pass only for exit zero with no failed evidence, otherwise undecided; F22.2 consumes it and derives no verdict from the exit code. A sent-to-you answer becomes a `ui-check` card with evidence; Pass and Send back act on that task (decision 3). Events; evidence deletion by the sweeper in the nightly retention pass.

### F21.3 Evidence on screen

The live UI check card (board and sidebar, replacing the M3 fixture-only card), thumbnails as data URLs, "+ N screenshots", the recording opening on the Mac; run report and Archive evidence (strip, Brief against result, Export screenshots); Activity UI check rows; Settings › Archive's control and impact line (both label variants, 3.8).

### F22.1 Jev client, key and settings (worker)

`DecisionModel` is the sole provider interface, with the TypeSafe client and a fake; the API key in the macOS keychain (never `factory.json`); Test connection; `factory.json` `jev.enabled`, `jev.model`, and per point `mode` (`off`, `advise`, `decide`) and `threshold`; the privacy rule (only the question's text and listed fields go out; never secrets or paths outside the repo); timeouts and failure are "no answer", which goes to the fallback. `jev.model = "rules"` is an effective decision-off mode: no ask, key read or decision event, while the saved key and connection-test state stay intact.

### F22.2 Jev at the decision points (worker)

One seam `askDecision(request)` for F7 (route), F6 (dupe, new), F8 (plancheck, exit `checks-then-jev`, cmdcheck, uicheck, docscheck), F13.5 (rolestart) and F16.2 (stuck): rule first, then Jev when the point's mode is `decide` and the score meets "Sure at", else the fallback; `advise` adds advice to the card and decides nothing. It maps the question to `DecisionModel`'s `text`, the context to allowlisted `fields`, and uses its result and reason vocabulary (`no-input` is local). Asking is unlocked; the caller checks the answer is still current and applies it under its lock, then publishes Activity and the decision record from a typed applied receipt (stable id, effect, Undo snapshot, reopen registration); a stale answer publishes neither. Never for merge, release, deleting anything or the Plan approval and Release gates. Events of kind `decision` with actor `jev`, carrying point, question, answer, score and outcome. Stuck: F22.2 adds its hook to F16.2's `onMemberLimit` in `collab.ts` before the Agents policy, separate from F21.2's task-done hook, after both M5 owners merge.

### F22.3 Decision log and Undo

`api.decisions` (Jev decisions, advice and sent-to-you answers per project, today's counts, round trips), the "Decided by Jev" list with Undo for 24 h (decision 10), `orca-conductor decisions list|undo <id>`, the digest line, and the counts Overview and the sidebar show. Undo is `undoJevDecision({ decisionId, expectedRevision, operationId })`, with the revision projected by F22.3; Undo is offered by `undo.state`, not by remaining time. Current waiting UI-check cards project below-threshold sent-to-you answers as well as advice, without changing their logged outcome.

### F22.4a Settings › Decisions and the Agents line

Settings › Decisions: intro, status pill, the API sheet (`jevSetKey`, `jevTest`, `jevDisconnect` are panel-only owner actions; the key never travels in a request the CLI can send), Default model (a published model name, not the provider name), the table (Mode, Sure at, Otherwise; `dupe`, `stuck`, `plan`, `review` rows), Advice only, text-only privacy line, and Agents' "Jev makes this call first". Creates `FactoryJevStates.dc.html` at slot 4 (x 5920) with three sections; draws the first.

### F22.4b Jev in Approvals and Inbox

Advice boxes (plan gate, UI check, escalation with `retry:<model>` and `take-over`), "Decided by Jev" with Undo (`undoJevDecision`), Inbox chips, "Conductor decides (Jev)", the duplicate check (`duplicateAnswer`), and the sidebar's Jev sheet and chips if S1 A1 finds no host-verified board principal (U5). Extends the states board.

### F22.4c Jev read-outs

Overview's Jev node and popover, the sidebar line and digest-view state; Activity's Decisions pill and rows; Workstreams nodes, "Checks, then Jev", "Sure at", hints, the command chip's Jev suffix; role start "Checked by Jev"; the command judge's Jev options (F20.1 builds the field and renderer); Archive Jev rows. Owns the Jev-off sweep: with Jev never connected, no "Jev" text outside Settings › Decisions. Extends the states board.

Every Jev element renders only when `jev.enabled` and connected and `jev.model` is not `rules`; with Jev off the board is M5's. Off-state screens keep saved settings but show neutral effective fallbacks, with no Jev options or stored Jev labels outside Decisions. Past Jev rows stay visible after a disconnect and Undo stays reachable while `undo.state` allows; only live controls hide.

### M6 exit

Section 1's four steps on this repo, with Rohit's live check in Orca on the Mac.

## 5. Building on the released factory

### 5.1 Starting point

Use v0.14.1 or later. Start with S3. The old design is a source for missing elements, not a replacement for the current board. Preserve sidebar-confirmed settings and Pause/Resume, the Overview guide and legend, direct runs, quiet sweep grouping, the Inbox handoff, Workstreams team details and dead-run protections. Run the existing tests for each affected surface alongside new scenarios.

### 5.2 What M6 needs from M2 to M5 (the contracts)

Gaps: what the named plan lacks; 5.3 says what to add.

| Gap | M6 feature | What is missing |
| --- | --- | --- |
| 1 | F22.2 | One place every decision point asks before its fallback (F8 `resolveDecision`, F7 route, F13.5, F16.2 each apply the fallback directly) |
| 2 | F20.2 | `command/*` rows name actor `conductor` only, no `trigger`; manual runs must write events but never move an item (F8 `CommandRunner` provided) |
| 3 | F20.1 | A per-command last result (only in the event log) |
| 4 | F20.2 | A header action slot in the run report (M4 F12.3) |
| 5 | F21.2 | The `uicheck` point inside a run; F8 reads it on decision blocks only (decision 3) |
| 6 | F21.2, F21.3 | F10 `evidence` lacks ids, total, recording, failed step |
| 7 | F22.3, F22.4b | F10 `advice: null` has no type; no second undo rule |
| 8 | F21.2, F22.2 | No M6 rows reserved in F5.6's "the only list" of event actions |
| 9 | F21.1 | `Role.ui` is not in the `Role` field order (M4 collision point 3, M5 F16.3) |
| 10 | F21.1 | No wizard step slot (M4 F14.1 `WSTEPS`), no extra capabilities group (F14.2 `CapabilityField`) |
| 11 | F22.2, F22.4b | F7 route record has no `jev` source or score |
| 12 | F22.2 | No dupe hook at intake before routing (F6 intake claim; F6 non-goal 3 names F22) |
| 13 | F22.4b | F6 client cannot close a GitHub issue (M5 gap 10 adds comments) |
| 14 | F22.4c | Engine decisions show under Conductor; the Decisions pill's return is unspecified (M4 F12.5) |
| 15 | F22.4a | M4 F15.2's Decisions table has one Otherwise column |
| 16 | F21.2 | The nightly retention pass (M4 F15.2 `retention.ts`) deletes runs only; no evidence in the impact line |
| 17 | F22.3 | M5 F18 digest sections are fixed |
| (stuck) | F22.2 | Stuck: Jev first, at F16.2's `onMemberLimit` in `collab.ts` before the Agents policy (which applies only when the point is off or advice only); M5 names the handoff but not the seam (5.3 item 20) |

Provided: the strict additive schema for the M6 keys (F5.6 decision 4, M5 decision 3; 5.4 item 3); sections `commands` and `uitest` in `HIDDEN_SECTIONS` (M4 F15.1); the command picker links (M4 F13.2, hidden); skills and MCP servers to offer as testers (M5 F19, M4 F14.2); awaiting codes and card reasons `ui-check-waiting`, `duplicate-suspected`, kind `held` (once M5 5.3 item 5 lands); role start `check: "jev"` and the `checks-then-jev` exit (fallback until F22); the 2000-character command limit; the owner channel for owner actions (M2 errata 11, F7.5), which keeps Jev from granting a Plan approval or Release record; thumbnails and "Open recording" through `window.orca` (S3 item 4 decides).

### 5.3 What M2 to M5 plans should add when next edited

M6 does not edit them; Rohit's EGM rounds pick these up, as M5 decision 9 did. Ids in parentheses are review-table ids.

1.  **F8 (with F7, F13.5, M5 F16.2):** one `askDecision(request)` between each rule and fallback; M2 returns the fallback and writes nothing; the caller records after its still-current check (M2-48).
2.  **F5.6, F8, F9:** `command/*` rows are kind `command`, actor `user`, with `data.trigger` (`manual`, `block`, `exit`, `rolestart`, `uitest`), `commandId`, `from`, `outcome` (`passed`, `failed`, `timed-out`, `unclear`, `cancelled`, `interrupted`, `error`); the engine, F9 clocks and F18 notifier ignore manual rows (M2-49).
3.  **F8:** `CommandRunner.start` takes `context { trigger, actor, runId, from }` and `keepTerminal`, fires `onFinished(result)` on a final `poll` result, returns `outputTail` (M2-50 to M2-52).
4.  **M4 F12.3:** `RunActions` takes `commandSlot?`, rendered before "Open worktree" (M4-17).
5.  **F5.6:** `uicheck` is also asked when a UI-testing task reports done; the rule answers `pass` or undecided (M2-54). Reserve awaiting codes `ui-check-waiting`, `duplicate-suspected`, kind `held` (M2-55).
6.  **F10:** `evidence: { items: { id, label, step, failed, check }[]; total; recording: { id, seconds } | null; source; failedStep | null } | null` (images only in `items`; M2 serves null) (M2-56); `CARD_ACTIONS["ui-check"]` ("Pass it", "Send back to the team"), exempt from the changes-edge rule (M2-58).
7.  **F10:** `advice: { point, answer, score, text, note | null } | null`; no second undo rule, Jev's 24 h undo is F22.3's (M2-57). `endRunByOwner` reason `jev-undone` (M2-59). F7.5 flag `panelOnly` for `jevSetKey`, `duplicateAnswer`, Run now, Run command and `resolveUiCheck`; Undo is not panelOnly (an F7.5 owner-verified action, panel or F22.3's CLI `decisions undo`) (M2-61).
8.  **F5.6 "Actions M6 writes"** (M2-60; `data` flat): `decision`: `jev-decided`, `jev-advised`, `jev-below-threshold`, `jev-unavailable` (actor `jev`), `jev-undone` (actor `user`); `conductor`: `ui-check-waiting`, `ui-check-auto-passed`, `app-started`, `app-stopped`, `app-failed`, `evidence-deleted`; `team`: `evidence-added`; `you` (actor `user`): `ui-check-passed`, `ui-check-sent-back`, `duplicate-confirmed`, `duplicate-rejected`, `jev-connected`, `jev-disconnected`; `github`: `issue-closed`, `close-failed`.
9.  **M4 collision point 3, M5 5.4 item 4:** `Role.ui` after F16.3's `Role.fallback` (M4-16, M5-4).
10. **M4 F14.1, F14.2:** a step registry for conditional wizard steps (M4-18); `CapabilityField` `added` beside `warnings`; `memberCapabilityFacts(ctx, roleName)` exported from `capability-catalog.ts` (M4-19).
11. **F7:** route record `source: "rule" | "owner" | "jev" | "fallback"`, `score`, `jev { answer, score, threshold } | null` (M2-62).
12. **F6:** `beforeRoute(item)` (go on or hold; a hold counts as a finished hand-off) (M2-63).
13. **F6 (with M5 gap 10):** close with a comment, owner action only; reverses F6 non-goal 5 (M2-64).
14. **M4 F12.5:** keep actor `jev` rows; the Decisions pill returns when any `jev` event is in scope; `ui-check-*` and `evidence-deleted` rows; hide `app-*` and `evidence-added`; optional row `undo` state (M4-20).
15. **M4 F15.2:** Decisions columns and rows from lists; `decisions.dupe.fallback`; choices for `dupe`, `stuck`, `plan`, `review` (M4-21).
16. **M4 F15.2:** `registerSweeper({ name, estimate, run })`; the impact line sums estimates; removing a run deletes its evidence (M4-22).
17. **M5 F18:** `buildDigest` takes `sections`; a section-only day still sends (M5-1).
18. **M3 F11.2, F11.4, F11.5, M4 F12.6:** name F21.3 for the UI check flip and F22.4a to c for Jev assertions; `pickActivity` keeps actor `jev`; sidebar UI check labels from `CARD_ACTIONS`; a report section slot after the outcome block (M3-14 to M3-17, M4-23).
19. **M4 D4, M5 D5:** `boardHidden` keeps F20 to F22 rows by D4 id (R1, A1 to A4, O2, I1 to I4, V1 to V3, W1 to W6, W8, T4, T5, S2, S3, S7, X2 to X6), source commit in its own field; D5 records each states board's final rectangles (M4-28, M5-5).
20. **M5 F16.2, F16.3:** F22.2 adds its Stuck hook inside F16.2's `onMemberLimit(runId, hit)` before `decideOnLimit`, after F16.2 and F19 merge, separate from F21.2's hook (M5 plan item 9, F16.2 handoff); eligible models exported, `data.decisionId` on the swap; the Agents line ends "applies when Decisions › Stuck is off or advice only" (M5-2, M5-3).
21. **Further:** F9 Not in scope 4 "Jev never approves gates" (M2-65); `ArchiveDetail` evidence part (M4-24); `layoutFlow` Jev input (M4-25); Jev-off text "Team lead decides" (M4-26); `BoardRoute` settings route takes `command`, `new` (M4-27); line limit stays 2000 (M2-66).

Without 1, 2, 5 and 6, M6 has to reopen merged M2 code.

### 5.4 Collision points and file ownership

1.  **New files, owned by M6:** `src/shared/{decide,jev,jev-points,evidence}.ts`, `src/worker/{jev,keychain,decision-log,evidence,app-under-test}.ts` (lock in `<ns>/uitest-lock/<projectId>.json`), F22.2's `ask-decision.ts`, `stuck-decision.ts`, `decision-effects.ts`, `ui-check-decision.ts`, `advice.ts`, `decide-question.ts`, and settings section files under `src/ui/board/settings/sections/` (`commands`, `uitest`; F22.4a replaces F15.2's `decisions` body).
2.  **`src/worker/collab.ts`:** two M6 features edit it, after M5's two owners merge: F21.2 (its `TOOLS.member` entry and the task-done hook) and F22.2 (its Stuck hook in F16.2's `onMemberLimit`), as separate small edits. F20.2 listens for run status in `main.ts`; F21.1 edits only `capability-catalog.ts`.
3.  **`src/shared/factory-settings.ts`:** one schema commit adds every M6 key (`commands[].judge`, `.resultFile`, `uitest`, `jev`, `decisions.<point>.mode` and `.threshold` for the 11 points of decision 9 (no schema default), `archive.evidence` (`"30" | "90" | "keep"`; a missing key means `keep`, so pre-M6 settings keep their evidence), `uitest.evidence.jevReads` (boolean, default false); no `uitest.oneAtATime`), first in F20.1 task 1, which owns the sole `archive.evidence` schema edit; F21.2 owns the sweeper and F21.3 the control. F22.1, F22.2 and F22.4a cite it.
4.  **`src/shared/team.ts`:** F21.1 adds `Role.ui` after F16.3.
5.  **`src/shared/ipc.ts`:** F21.2 adds `agent-team evidence`; F20.1 and F22.3 add `orca-conductor commands` and `decisions` as `case` lines in `worker/client.ts`, no `ipc.ts` edit. Run `codegraph impact` first.
6.  **M4 and M5 UI files:** M6 adds states only, after the owning feature merges; D6 alone edits `Factory.dc.html` and `app.tsx`.
7.  **M6 canvas row:** D6 reserves a row in `canvas.json` with x = 1480 × n: F20.1 at 0, F20.2 at 1, F21.1 at 2, F21.3 at 3, F22.4a/b/c share slot 4 at x 5920 (F21.3 adds `FactoryEvidenceStates.dc.html`; F22.4a creates `FactoryJevStates.dc.html`; F22.4b, c extend it). D6 records the actual y below the merged boards. Consumers read that reservation; 7720 is only a floor. Check the merged canvas for overlap.
8.  **Tracked `dist/` bundles:** rebuild after merging, never by hand.

### 5.5 Order

S3 uses `.conductor/teams/plan-build.team.json`. D6 and all eleven feature plans use `.conductor/teams/m6-build.team.json`, with only the assigned roles starting as their tasks become ready. Each brief requires owner confirmation.

One plan per run. Start with S3 and its owner checks, then D6. F20.1 consumes S3's command and model findings and owns the shared schema. Follow with F20.2, then F21.1 → F21.2 → F21.3. F21.1 owns `RECORDING_AVAILABLE` in `src/shared/uitest.ts`; capture and display use the same value.

For Jev, run F22.1 → F22.3 → F22.2 → F22.4a → F22.4b → F22.4c. F22.3 provides the log, applied receipt and Undo contracts before F22.2 integrates decision effects. No run depends on a partial merge of the next plan.

## 6. Risks

1.  **The Jev API (new).** The spec is public (decision 7); the key is not here yet. Without it, F22 ships off by default and exit step 4 waits for the key.
2.  **Capture is unproven (new).** Whether a member can save Orca browser screenshots and recordings as files is unchecked. S3 decides; the fallback is Playwright screenshots only, with recording hidden.
3.  **R1.** Orca has no plugin API for quick commands; the M2 slice's own list and new terminal stay the answer, and Settings says so.
4.  **Jev and untrusted text.** Issue and PR text reaches Jev for `route` and `dupe`. Answers are bounded to the point's choices, so a hostile issue can at most mis-route an item or mark a duplicate for the owner to confirm; closing an issue is always an owner click, and Undo covers the rest. `inject` stays later (decision 9).
5.  **Shared screens.** Reconcile each feature with the current UI before dispatch. A conflict is not permission to drop a feature (decision 12).
6.  **Live check:** harnesses don't prove the browser, keychain or Jev; the exit needs a live run on the Mac.

## 7. Decisions

Accepted by Rohit on 2026-12-09 as recommended ("apply all"). "Amended" notes and U-ids come from the 2026-12-10 review and crosscheck.

1.  **Feature split:** the features of section 4, plus S3 and D6. Amended (U22): F22.4 is three plans (a, b, c), so eleven features. *Recommended:* yes; keeps worker and UI apart.
2.  **Where evidence lives:** in `~/.orca-conductor/<ns>/evidence/<runId>/`, handed over by members with `agent-team evidence add`, not under `.conductor/runs/<run>/ui/` as drawn; Export opens the folder. *Recommended:* yes; worktrees are deleted after a run (M4 decision 7). A missing `archive.evidence` means `keep` (5.4 item 3).
3.  **Where the UI check sits:** inside the run, on the UI-testing member's task as drawn: Pass lets the task count as done, Send back reopens it with your note; a flow decision block on `uicheck` reads that run's verdict. *Recommended:* as drawn.
4.  **App under test with several worktrees:** one UI-testing session per project at a time, the app started once per stage from Settings › UI testing. *Recommended:* yes. Amended (U6): the app starts in the lock holder's run worktree and restarts when the lock passes; the lock is keyed per project and always taken (F21.2, section 4); the "one tester per window" switch and `uitest.oneAtATime` are dropped for fixed text.
5.  **Recording:** drawn and built only when S3 shows the Orca browser or Playwright can record on the Mac (`RECORDING_AVAILABLE`); otherwise the switch and "▶ recording" stay hidden. *Recommended:* yes.
6.  **Commands scope:** drop the "Ask an agent" command kind for v1; keep "Exit code, then Jev" and "Jev reads the output" as F22 judges; keep "Script writes a result file", last in the slip order; last results are worker state, not `factory.json`. *Recommended:* yes.
7.  **Jev without the API:** build behind a `DecisionModel` interface with a contract-tested fake; the TypeSafe client lands when the spec arrives; Jev ships off. *Recommended:* yes. Amended (S3-f, 2026-12-17): TypeSafe publishes its API (`https://api.typesafe.ai/openapi.json`), so S3 records J1, J2, J3 and J5 from it and F22.1's client is built against it; only latency, real error bodies and exit step 4 wait for the owner's key.
8.  **Where Jev settings live:** mode, threshold and on/off per project in `factory.json`, the API key machine-wide in the macOS keychain. *Recommended:* yes. Amended (Rohit, 2026-12-17): S3 J6 also tests Orca's encrypted secret store; the keychain stands until Rohit chooses from that finding.
9.  **Which points Jev serves in M6:** decide points `route`, `dupe`, `plancheck`, `exit`, `cmdcheck`, `uicheck`, `docscheck`, `rolestart`, `stuck`; advice points `plan` and `review`. Not `inject` and "Local model" (none planned), not `order` (Approvals stays oldest first). *Recommended:* yes. Amended (U7): Jev is asked first for `stuck` at `onMemberLimit`; a sure answer applies; below the threshold goes to `decisions.stuck.fallback`; the Agents policy applies only when the point is off or advice only.
10. **Undo of a Jev decision:** for 24 h as drawn; it puts the item back at that point waiting on you and stops any run the decision started (the Take over cleanup); refused once the item has passed one of your gates or shipped. *Recommended:* yes. Amended: Undo is offered by the projected `undo.state` and called as `undoJevDecision({ decisionId, expectedRevision, operationId })` (F22.3), not by remaining time. Owner amendment (Rohit, 2026-12-19, BLOCK): the first durable release of dependent work or stage handoff by the original Jev Pass itself or any later check on the same run and task permanently closes Undo of that decision. Pass alone does not. An auto-pass that releases work immediately can have effectively no Undo window; 24 h is an upper bound, not a grace period. Keep history and explain unavailability; never roll back downstream work. Before release, an admitted Undo fences further releases and remains pending, not reopened, until superseded testers are positively reconciled.
11. **Duplicate check:** in M6; "Same as #33, close it" closes the issue with a comment only on your click. *Recommended:* yes, first to slip after the recording.
12. **Date:** no deadline (Rohit, 2026-12-17, as M5 decision 10; replaces "Dec 26 stays"). Quality decides when a feature is done; due dates in this plan and the M6 feature plans are void, and nothing is cut to meet one.
13. **Opening evidence on the Mac:** the worker may use macOS `open` (and `open -R` to reveal the folder) for `api.evidenceOpen` and `api.evidenceReveal`, only for a real path inside the evidence folder, if S3 I3 shows it works (Rohit, 2026-12-17).
14. **Images to Jev:** text only in M6 (Rohit, 2026-12-17). F22.2 sends labels and flags, and F22.4a's "Jev reads the same screenshots" is not drawn, whatever S3 J2 finds.

### Amendment ids

Feature plans cite these: U4 no `commands run` CLI verb in M6 (list only; deferred: no verified owner action in M6); U13 missing `archive.evidence` means `keep`; U5 sidebar Jev sheet when S1 A1 finds no host-verified board principal (F22.4b, section 4); U6 sharing text and lock (decision 4); U7 Stuck order (decision 9); U11 past Jev rows stay visible and Undo stays reachable while `undo.state` allows (end of section 4); U21 command line 2000 characters everywhere (3.8, 5.3 item 21); U22 three F22.4 plans (decision 1). `jev.model = "rules"` and the `DecisionModel` interface are in F22.1 and F22.2 (section 4).
