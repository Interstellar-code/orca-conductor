# M3: Sidebar live (milestone plan)

*   **Author:** Rohit Sharma (drafted with Claude)
*   **Status:** Approved by the owner 2026-12-09 (all six recommendations in section 7 accepted). Nothing here is built yet; each feature still needs its own reviewed plan.
*   **Roadmap:** milestone M3 "Sidebar live", one card: F11 "Sidebar: four factory tabs" ([features](../designs/project/RoadmapFeatures.dc.html), [timeline](../designs/project/RoadmapTimeline.dc.html), [roadmap dashboard](https://claude.ai/artifact/JwR7sKpgnPeWAFZB18v6nW)). Dates are left out on purpose.
*   **Covers:** F11, split into five features (section 4), plus the UI work the M2 plans hand to "F11" or "M3" (section 2).
*   **Grounded in:** the four boards on canvas page `sidebar-factory` (`SidebarOverview`, `SidebarInbox`, `SidebarApprovals`, `SidebarRuns`), the board note `sfWidth`, the panel boards it replaces (`Main`, `PanelStart`, `PanelTeams`, `PanelSession`, `PanelArchive`), `RunReportOutcome`, and the Factory board's Overview, Inbox, Approvals and Runs tabs where the sidebar shows a smaller copy of them.
*   **Builds on:** [M2-FirstItemShips.md](./M2-FirstItemShips.md) and its Errata (section 8), and the M2 feature plans `docs/plans/M2*.md` with the Opus review applied (X1 to X15).

--------------------------------------------------------------------------------

## 1. Goal

M2 builds the worker side of the factory and serves everything the screens read, through `api.*` and `orca-conductor`. M3 puts the **sidebar** on top of it. The panel's four tabs today (Session, Start, Teams, History) become the factory's four (Overview, Inbox, Approvals, Runs), at 480 px.

**Success criterion (same as M2):** the design is the judge. M3 is done when every element on the four sidebar boards is drawn from live worker data, and every button on them does what it says, in Orca, on this repo. Elements that belong to a later feature (Jev, UI check evidence, the full board) are hidden, not faked (section 3 says which).

**M3 exit:** Rohit runs one Support item and one Development item through the factory from the sidebar alone. He adds the request in Inbox, sends a GitHub issue to the factory, watches it on Overview, approves the Release gate in Approvals, and pauses and resumes the factory. To prove Undo he pauses the factory, approves the Plan gate, undoes it, approves again and resumes: while paused the Build start is held, so Undo stays open (a live Plan approval starts Build within one tick). No `orca-conductor` command is needed for any of it.

## 2. What M2 hands to M3

These items are named "F11" or "M3" in the M2 plans. M3 owns them.

| From | What M3 does |
| --- | --- |
| F10 G6, task 13 | Import `APPROVALS_FIXTURES` (sidebar, decision-route, factory, empty, last-action, no-focused-project, filtered-ui, summary) into `dev/make-fixtures.ts` and `dev/fake-orca.js`. Add a harness state and a Playwright test for each. |
| F10 Decision 1, Q2, Q11; M2 errata 8 | "Waiting on you" counts briefs, release gates, decisions and routes too. Update the header text on the design canvas and in the sidebar. |
| F10 Q7 | After Take over, offer "Open worktree" with the existing adapter call. |
| F10 (EndReason) | Add a UI label for the new `taken-over` end reason in `src/ui/strings.ts`. |
| F10 Coming up and Undo | F10 retains worker ownership if either slips; F11.2 task 1 verifies the delivery. Both are live wiring gates; durable Undo is also an M3 exit gate. |
| F7.5 task 8 | F7.5 owns grant components and the verified sidebar-only challenge. Ship one cutover: move the plan button and chip to Runs, mount the terminal request card on Approvals and its code-free badge in the header, then retire Session in the same activation change. |
| F6 Decision 9, F5.6 | The sidebar says "every 15 min". The sweep runs every 5 min (`intake.sweepMinutes`). Fix the design. |
| F6 Decision 10 | Paused reason codes (`paused`, `intake-off`, `busy`) get their sentences in `src/ui/strings.ts`. |
| F6 G6, F7 | Inbox uses the F6/F7 typed endpoints. F6 owns durable project-scoped Add attempt lookup and uncertain GitHub write reconciliation, even if the hardening lands in M2.5. Prove lost response and reload against the live F6 contract before accepting Inbox. |
| M2 decision 7 | Kinds are Feature, Bug, Chore. The sidebar design shows Feature, Bug, Docs, Support. Fix the design. |
| F8 task 19, X15; M2 errata 9 | Draw the run's factory line ("Work item #46", "Where: Support › QA", "Round 2 of 2", "waiting on checks") from `RunView.factory`. |
| F10 `factorySummary` (X14) | The Overview status strip reads it. |

These go to M4, not M3: workstream rename and delete (F5.6 K9, F13), "Return to factory" after Take over (F10 Q6, F13), "Escalate after" copy in the gate block (F5.6 Q7, F13), and the GitHub duplicate check and "Routed by Jev" chips (F22, M6).

## 3. What the designs ask for, screen by screen

Owner column: the M3 feature that builds it, or the later feature and milestone. "Needs" names the M2 piece the data comes from. **New** marks a concept that the roadmap card for F11 does not mention.

### 3.1 Sidebar header and tab bar (all four boards)

| Concept | Owner | Needs |
| --- | --- | --- |
| Title "Conductor Software Factory", width 480 px default, 400 px minimum, about 560 px useful maximum (`sfWidth` note) | F11.1 | none |
| Project line "web · main · factory running": project, branch, factory state | F11.1. State text F11.4 | Project and branch exist today. State needs F9 pause |
| Pause button (aria "Pause the factory") and the paused banner "Nothing new starts; running teams finish their stage" | F11.4 (**new** for the sidebar) | F9 pause and resume. Resume is panel-only (M2 review X7), and the sidebar is the panel, so it works here |
| Refresh button | F11.1 | none |
| "Open factory" | Hidden until F12 (M4) opens the board in an editor tab | F12 |
| Tabs Overview, Inbox, Approvals, Runs, with count badges (Inbox 2, Approvals 4, Runs 3) | F11.1 (shell). Each badge comes from its own feature | Inbox: F6 `intake pending`. Approvals: F10 counts. Runs: F3 runs (live) |
| Project scope and the All projects switch (0.8.3) on every tab | F11.1 | F5.6 selector `{ projectId?, workspacePath? }` plus `allProjects` (X10) |
| Teams and History tabs of today's panel: the note sends them to the full factory | F11.1 keeps them reachable until M4 (decision 2) | none |

### 3.2 Overview

| Concept | Owner | Needs |
| --- | --- | --- |
| Status strip: Intake 4, In flight 3, Shipped · 7 d 12, Escalations 1 | F11.4 | F10 `factorySummary` |
| "Waiting on you · 4", "Oldest 2 h" | F11.4 | F10 counts (wider count, section 2) |
| "Jev decided 5 more today" | Hidden until F22 (M6) | F22 |
| Top approval cards (Plan approval, UI check, Escalation) with a link to Approvals | F11.4 reuses the F11.2 card in compact form | F10 |
| "Jev: approve, 0.86" and "Jev: looks right, 0.72" chips on cards | Hidden until F22 | F22 |
| UI check card with "3 screenshots" | Drawn from fixtures only. Nothing produces it until F21 (M6) | F21 |
| Shortcuts "Start a run" (opens the Runs card) and "Add to inbox" (opens the Inbox form) | F11.4 | none |
| "Live by team group": workstream groups (Development, Support) and a **Shared** group for teams used by more than one workstream. Each row: team, item, stage, state (working, needs you, idle, "no item") | F11.4 (**new**: the Shared group and idle teams) | F8 `api.workstreams` (live counts, teams used by which stage) plus F3 runs |
| "Workstreams" link | Hidden until F13 (M4) | F13 |
| Recent activity: four latest factory events (routed, Jev approved, GitHub labelled, shipped) with "Activity" link | F11.4 lists events. The Activity link is hidden until F12. Jev rows appear with F22 | F5 events (exists) plus the M2 writers (F6 to F10) |

### 3.3 Inbox

| Concept | Owner | Needs |
| --- | --- | --- |
| Add a request: title, details, kind, workstream ("Auto · intake rules decide" or a workstream stage), "Send to factory" | F11.3 | F6 `intake add`, F7 routing, F7 `routeTargets` for the target list |
| Kind chips. Design: Feature, Bug, Docs, Support. Decided: Feature, Bug, Chore | F11.3 plus a design fix | M2 decision 7 |
| "Also open a GitHub issue" and recover an interrupted request | F11.3 (**new** on the sidebar) | F6 `intakeAdd`, `intakeResume` |
| "Import GitHub issues": the repository name, issue rows with number and label, search ("Search open issues"), multi-select, "2 selected · Send 2 to factory" | F11.3 | F6 `intake issues`, `intake send` |
| Filters Not in factory / In factory / All open, and "In factory · Triage" (from the Factory board) | F11.3 (**new** on the sidebar: one filter control) | F6 plus the stage name from F8 |
| "Waiting for the next sweep · 2", rows with source and age, "Run sweep now"; blocked work separately under "Needs a look" | F11.3 | F6 `intakePending`, `intakeSweep` |
| "Next sweep in 6 min · every 15 min" (should read every 5 min), and the paused reason | F11.3 | F6 `nextSweepAt`, F9 pause |
| Duplicate check, "Routed by Jev · 0.91" | F22 (M6) | none in M3 |

### 3.4 Approvals

| Concept | Owner | Needs |
| --- | --- | --- |
| "4 waiting · oldest 2 h", filters All, Plans, UI, Escalations | F11.2 | F10 `api.approvals` |
| Brief to confirm (one-off run): title, goal, criteria, roles, tasks, "Confirm and start", "Open" | F11.2 | Exists today (`confirmBrief`). F10 puts it in the queue |
| Plan approval card: kind, workstream › stage, item, what the plan does, Approve, Send back (with a note), Open | F11.2 | F10 card data, F7.5 panel-only grant, F9 gate |
| Release gate card (not drawn on the sidebar board) | F11.2 (**new** on the sidebar) | F10, F7.5 `gate` record |
| Decision card ("Answer yes", "Answer no") and route card (pick a workstream) | F11.2 (**new**: added by review X8, not on any board) | F10 `decision` and `route` kinds |
| UI check card with screenshots | F11.2 draws it from fixtures. Live with F21 (M6) | F21 |
| Escalation card: why, rounds, Retry, Take over, Open | F11.2 | F9 limit text ("Round 3, one past the limit"), F10 actions |
| "Retry on another model" | Hidden until F16 (M5) | F16 |
| Undo banner for your own last action (from the Factory board's `apLastMsg`) | F11.2 | F10 undo journal, F7.5 `undoApproval` |
| "Decided by Jev today · 5. Each can be undone for 24 h" | Hidden until F22 (M6) | F22 |
| Coming up ("Merge and release: #36, reaches you after QA") from the Factory board | F11.2 (sidebar list under the cards) | F10 Coming up |
| Grant code card for `orca-conductor approve` in a terminal, with Deny | F11.2 (moved from Session, section 2) | F7.5 `pendingGrants` |
| Plans team leads approve inside runs (right column on the Factory board) | F12 (M4). The sidebar shows them inside the run in Runs, as today | exists |

### 3.5 Runs

| Concept | Owner | Needs |
| --- | --- | --- |
| "Start a run · ad hoc, outside a workstream": team picker with file path, request, Mode (Team's, Auto, Team, Delegation), Where (Here, New worktree), Start run | F11.1 (today's Start tab as a card) | none |
| "Adopt agents" (today's "Make a running agent the lead") | F11.1 | none |
| "This workspace": the workspace's run pinned and expanded, with team, lead, "ad hoc", status, Collaboration mode, Members with status and "Show terminal", Tasks summary, "Open full report", "End" | F11.1 (today's Session tab folded in) | none |
| Pending brief and its "Confirm and start" inside the pinned run | F11.1 (as today) | none |
| Outcome badge and end time on closed runs (`PanelSession` states 1 to 10) | F11.1 keeps them | none |
| "Factory runs · 2" with item, workstream › stage, status, age, and the "All runs" switch | F11.1 lists active runs; F11.5 adds closed stage rows while their item waits on checks. All runs and the Runs badge stay active-only. | F3 `api.runs` (exists); F8 `RunFactory` and `waitingOn: "checks"` query |
| "Ended today · 3 · Show" | F11.1 | F3 `api.runs` with `status: "closed"` and F11.1's `endedAfter`; closing a run is not the pinned card's End action |
| Search, grouping by item, Export, retention | F12 and F15 (M4) | none |

### 3.6 Run report (opened from "Open full report")

| Concept | Owner | Needs |
| --- | --- | --- |
| Factory line: "Work item #46", plain "Where: Support › QA", round, and "waiting on checks" beside Closed when the item is waiting on this run's checks | F11.5 (**new** for M3); the arrow waits for F12 | F8 `RunDetail.factory` |
| "taken over" end reason label | F11.5 | F10 `EndReason` |
| "Answer ui 2 →": answer a member's question from the report | F12 (M4) | exists (`say`) |
| "Run command", member "out of credits" and "replaced", per-member skills | F20 (M6), F16 (M5), F19 (M5) | later |

### 3.7 Factory board tabs (for completeness)

The sidebar boards cover Overview, Inbox, Approvals and Runs. The Factory board's Workstreams, Teams, Archive, Activity and Settings tabs stay with M4 to M6 as the M2 plan's section 3 already maps them: F12 (Overview, Runs, Activity, Archive), F13 (Workstreams canvas), F13.5 (role start conditions), F14 (Teams editor), F15 (Settings), then F16 to F22. M3 adds no new owner there.

## 4. Work breakdown

Five features. Each gets its own plan, `docs/plans/M3F11.<n>-<Name>.md`, in conductor-plan v1 format.

### F11.1 Sidebar shell and Runs tab

1.  The four-tab shell at 480 px: header, project line, Refresh, tab bar with badges, project scope and All projects on every tab.
2.  Runs tab: the Start a run card (today's Start tab), Adopt agents, the pinned "This workspace" run (today's Session tab, with its outcome states and the pending brief), the factory and all runs list from `api.runs`, and "Ended today".
3.  Today's Teams and History tabs stay reachable until M4 (decision 2).
4.  The sidebar harness and Playwright tests for the shell and every Runs state. AGENTS.md lists the sidebar as not covered yet. New kit components (status strip, card, chips) go into `kit.tsx` and the design system.

### F11.2 Approvals tab

All card kinds (brief, plan gate, release gate, escalation, decision, route, and ui-check from fixtures), filters, actions through the panel-only grant registry, the Undo banner, Coming up and the grant code card. F11.2 verifies the F10 worker deliveries, including typed Release continuation, and F7.5's exact non-Approve challenge data before live wiring, even if the challenge hardening lands in M2.5.

### F11.3 Inbox tab

Add a request (with "Also open a GitHub issue"), the GitHub issues list with filter, search, multi-select and Send, the waiting list, "Run sweep now", next sweep and paused reason.

### F11.4 Overview tab and factory state

Status strip, "Waiting on you" with top cards, shortcuts, Live by team (with Shared), recent activity, and the header's factory state, Pause and Resume.

### F11.5 Run report factory line

The factory line and "waiting on checks" on the run report and on the run rows, and the `taken-over` label.

### Design canvas work (inside each feature)

Each feature updates its sidebar board in the same PR (AGENTS.md rule): the wider "Waiting on you" count, every 5 min, kinds Feature/Bug/Chore, "Also open a GitHub issue" on the sidebar, release gate, decision and route cards, the Undo wording (until the next block starts, not 24 h), and the hidden Jev rows.

## 5. Running alongside M2

### What can start now, with no M2 code

| Work | Why it is safe |
| --- | --- |
| **F11.1 Sidebar shell and Runs tab** | Shell, ad hoc cards, active rows and Ended today need only M1. F8's first commit supplies typed factory fixtures; F8 task 19 supplies live projections. Stage F11.1 shell and F11.2 grant integration together before activating the four-tab shell. |
| **Sidebar harness and kit components** (part of F11.1) | Base harness and kit can land early; type the factory cases against F8's first commit. |
| **Design canvas fixes** (section 4) | Docs only. |
| **F11.2, F11.3, F11.4 UI against fixtures** | Use the matching typed first-commit handoffs, not duplicate production types. Live wiring waits for the worker endpoints and owner registry. |

### What M3 needs from M2

| M3 feature | Needs (M2) | Can build UI before it lands? |
| --- | --- | --- |
| F11.1 | M1 for the shell; F8 task 1 for factory fixtures and task 19 for live factory rows | Yes, in that order |
| F11.2 | F10 queue, typed approval continuation, actions, Coming up and durable Undo; F7.5 exact verified challenges and card; F9 gates and limit text | Yes, with separate worker and design fixture sets |
| F11.3 | F6 intake and durable attempt/reconciliation contracts, F7 `routeTargets`, F9 paused reason | Yes, on typed intake fixtures |
| F11.4 | F10 `factorySummary` and counts, F8 project-qualified teams, F9 pause, F5.6 scoped/aggregate activity | Yes, on typed fixtures |
| F11.5 | F8 task 1 typed handoff, task 19 live detail/list and checks filter, F10 `taken-over` | Yes, after typed handoff; live verification waits for task 19 |

### Collision points to manage

1.  **F7.5 task 8, F11.1 and F11.2 share the grant cutover.** F7.5 lands the worker and current Session mount first; F11.1 stages its shell helpers without activating the shell. F11.2's staged Approvals card and code-free badge wiring unblock activation. Activate the shell, retire Session and enable both verified surfaces in the same release. With the same worker, prove a pending request remains actionable across the mount change and Deny or expiry clears both surfaces. If deployment reloads the worker, prove expiry and re-request instead; never persist the code.
2.  **Shared view types** in `src/shared/views.ts` stay with their M2 owners. Land F6, F8 and F10's typed fixture handoffs first (decision 4); their live API tasks follow.
   F11.2 delivers the shared approvals fixture families and resolver without waiting on the Overview composite; F11.4 composes them and owns the cross-tab proof. Consumers supply scenario queries to F11.1's existing `openSidebar` helper without editing it.
3.  **Tracked `dist/` bundles** conflict on every merge. Rebuild after merging, never resolve them by hand.

### Bonus: M4 work that could also start now

F14 (Teams editor and wizard) needs only F4 and is already done in part (the team editor exists). F15's Settings sections can be drawn on the F5.6 schema once that plan is approved. Neither needs M3.

## 6. Risks

1.  **Typed handoffs are not live handlers.** Build against the final M2 contracts and first-commit fixtures; do not wire a fixture-only handler into the product or claim live proof before M2 lands.
2.  **Sidebar width:** it is not confirmed that a plugin can set the panel's default width in Orca. If it can't, the tabs must work at 400 px, and the harness tests 400, 480 and 560 px.
3.  **Grant code visibility:** if the code card is only on the Approvals tab, Rohit must have that tab open when approving from a terminal. A header badge for an open request avoids this.
4.  **Live check:** harnesses don't prove frame wiring. Each feature ends with Rohit's check in Orca on the Mac. The M3 lead records two owner sign-offs for the §1 journeys, one per Support and Development item: record ID, source, applicable tab transitions and gates (including paused Plan approval, Undo, reapproval and resume), terminal outcome and no CLI use. Reuse child evidence only where item IDs match.
   F11.5 records a separate live `PR Checks Pilot › QA` run against an owner-controlled throwaway PR. Hold a required GitHub check pending until both surfaces are observed, then release it to pass. This does not replace or alter the Support sign-off.

## 7. Issues

### Open implementation checks

| Issue | Owner | Closes when |
| --- | --- | --- |
| M3-I1 · Runs scope, pagination and real closure | [F11.1](./M3F11.1-SidebarShellRuns.md) | No cross-project reads with scope off and no focus; a factory run beyond the first page is reachable; a real closed run appears under Ended today and End does not close it. |
| M3-I2 · Approvals contracts and authority | [F11.2](./M3F11.2-ApprovalsTab.md) | Counts use a shipped read; all eight registry actions are covered; partial outcomes and exact non-Approve terminal challenges are visible; worker fixtures and F21 design examples stay separate. |
| M3-I3 · Inbox blocked work and uncertain issue creation | [F11.3](./M3F11.3-InboxTab.md) | Blocked work is visible but not counted as actionable; Resume uses the original request ID, including across reload; no duplicate create on a lost response. |
| M3-I4 · Overview navigation and Pause/Resume | [F11.4](./M3F11.4-OverviewTabPause.md), F11.1, F11.2 | One focused-project header state drives all controls; tab shortcuts land on the intended card or state; overview counts and actionable preview agree. |
| M3-I5 · Checks and run history | [F11.5](./M3F11.5-RunReportFactoryLine.md), F8 | Only the closed run attached to the current checks visit carries that badge, which clears on settlement; archived reports keep M3's existing appearance. |
| M3-I6 · 480 px proof | All sidebar features | Each shipping board state has a reference or explicit behavior-only assertion; run both sidebar-only journeys in live Orca. Harnesses cover 400, 480 and 560 px. |
| M3-I7 · M4 integration | [M4](./M4-FullBoard.md) | Open factory follows the first ready board tab; worktree openers do not collide; the last Teams/History retirement removes More; board owner controls use only a proven and approved surface or a sidebar handoff. |

### Settled decisions (constraints)

Accepted by Rohit on 2026-12-09 as recommended ("apply all"). The issues above track implementation and proof; they do not reopen these decisions:

1.  **The run report's factory line is in M3** (F11.5). It is small, "Open full report" is on the sidebar, and M2 already serves the data.
2.  **Teams and History stay in a "More" menu** next to the four tabs until F12 and F14 ship in M4, then they are removed from the sidebar.
3.  **"Open factory" and the links to the full board are hidden** until F12. No dead buttons.
4.  **M2 builders land view types and fixtures first:** the first commit of F6, F8 and F10 adds their types to `src/shared/views.ts` and their fixtures, so the M3 UI builds on the real types.
5.  **Later-feature elements are hidden** until their feature ships: Jev chips and "Decided by Jev" (F22), "Retry on another model" (F16) and UI check evidence (F21). The UI check card stays renderable from fixtures, so F21 only switches it on.
6.  **The grant code card is on the Approvals tab,** plus a badge in the header while a terminal request is open (this answers risk 3).
