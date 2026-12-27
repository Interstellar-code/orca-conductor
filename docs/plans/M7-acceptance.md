# M7: v1.0 acceptance checklist

Written 2026-12-24 for F23.1, on 0.15.5 (`a03153cf`). The bar is section 1.1 of [M7-V1Release.md](./M7-V1Release.md); the backlog is [M7-backlog.md](./M7-backlog.md). Only the owner ticks a box, dates a live check or marks an audit row `live`.

The code freeze is Dec 30 at 12:00. Plan approval and Release are the only gates where the owner acts (A5). The owner merges and tags.

## Status of M2 to M6 exits on Dec 24

"Recorded" is what this repo's factory history on the Mac shows: `yes`, `partly`, `no`, or `no record` when the step leaves no event. An exit is met only when the owner has dated the live check. Update this table on Dec 26. Times are CET.

| Step | Exit step | Recorded | Evidence | Owner live check |
| --- | --- | --- | --- | --- |
| M2.1 | A `factory`-labelled issue runs Support to the Release gate | yes | #291 (`W3E4130BB`): labelled 13:35, at the Release gate 13:55 on 2026-12-24. Its fix was not committed (#313). | pending |
| M2.2 | A manual request runs Development through Plan approval to the gate | no | `WE734030E` reached Plan approval on 2026-12-14. No Development item has reached the Release gate. | pending |
| M3.1 | A Support item from the sidebar alone (Inbox, Overview, Approvals) | no record | One Support item was approved and shipped on 2026-12-14 (`W290EB284`); the history does not say which screens were used. | pending |
| M3.2 | A Development item the same way | no | No Development item has reached the Release gate. | pending |
| M3.3 | Pause, approve a Plan while paused, Undo, approve again, resume | no | No pause, Undo or resume event in the history. | pending |
| M4.1 | Workstream edited on the canvas, or SVG display verified if that is the accepted M4 verdict, with a live item glowing | no record | Board step. | pending |
| M4.2 | A wizard team with a "Starts when" role used by a stage | no record | No role-start event found. | pending |
| M4.3 | A Settings change the next item follows, or read-only Settings display when that is the accepted M4 verdict | no record | No settings event found. | pending |
| M4.4 | Archive search, follow-up run, Markdown export | no record | Board step. | pending |
| M4.5 | Activity filtered to one item | no record | Board step. | pending |
| M5.1 | A member out of credits swapped to its fallback | no | No `limit-hit` or `member-swapped` event. | pending |
| M5.2 | Nothing new starts in quiet hours; same-try limit recovery may restart | partly | Quiet hours ran on the nights of 22 and 23 December and no stage started inside them. No work was waiting, so holding a start is not shown. | pending |
| M5.3 | A routed item beyond the slots waits, then starts | no | No `slot-wait` event. | pending |
| M5.4 | A silent stage is nudged, then escalates; notified at the hours' end | no | Two escalations on 2026-12-11 came from the 4-hour limit, not from a stall. | pending |
| M5.5 | The 18:00 digest, grouped by project | yes | `digest-built` on 2026-12-24 at 18:00: 0 shipped, 1 waiting. | pending |
| M5.6 | A missing skill warns in the role panel and run report | no record | Board step. | pending |
| M6.1 | Commands: e2e added by Rohit in Settings and run now, run from a live run's worktree, an ended run's menu disabled, run as a Command block (unit, typecheck, links come from F23.1). If Orca still gives no host proof, Run now and the run from a worktree are recorded as a known limit, not a failure (umbrella 2.1, gap 6) | partly | The e2e Command block ran and exited 0 on #291 (2026-12-24, 13:46 to 13:53). Run now and Run command stay a known limit. | pending |
| M6.2 | A UI check stage with screenshots and recording only if the accepted M6 verdict includes it; record the owner verdict action | no | No `ui-check` event. | pending |
| M6.3 | Settings › Commands last result and "used by", Activity row "run by you" | no record | Board step. | pending |
| M6.4 | Jev in the state it ships in (Design "Jev in the run") | no record | The Jev state is read on 27 December at 09:00 (F23.2). | pending |

No separate blocker issue is filed per open step: F23.2 replays all 20 on backlog items, and a step that fails there becomes a `v1.0-blocker`. This differs from Requirement 7 of [M7F23.1-Readiness.md](./M7F23.1-Readiness.md).

## A1 to A8

- [ ] A1: **Every board element is live or excused.** Walk the Factory board (Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity, Settings with every section), the four sidebar tabs and the run report against the live plugin. Each element is live, or is a `boardHidden` row whose owner is "v2" or "dropped" with a one-line reason. No row says M5, M6 or M7. Proven by: F23.1 audit table, owner walk-through in Orca.
- [ ] A2: **Every milestone exit passes again, on real items.** Replay the accepted shipped branch of each M2 to M6 exit on backlog items: SVG display, read-only Settings, screenshots-only UI evidence and Jev advice or off are proven when those are the recorded predecessor verdicts. Link M6's separate decision-mode and Undo evidence; do not switch the backlog run to decide mode. Proven by: F23.2 run log, predecessor verdict and M6 evidence, item history, Activity.
- [ ] A3: **The backlog ships through the factory.** At least 10 real issues of this repo enter through intake and reach the Release gate; at least 8 are merged by Rohit. All three presets carry at least one item (Development, Support, Docs). Proven by: F23.2 run log, GitHub.
- [ ] A4: **Unattended for real.** Two nights with items in flight, no hands on the keyboard, and the next morning the board alone says what happened (M5 exit, again). Proven by: F23.2 run log.
- [ ] A5: **The owner touches only two gates.** Across the normal run Rohit acts only at Plan approval and Release, factory-raised escalations and the logged Deploy step. The named, timestamped acceptance-replay actions in F23.2 are exempt from A5 only; N1 and N2 remain intervention-free. Any other step-in is logged as an intervention and filed as a `v1.0-blocker`. Every intervention's cause is fixed with a test or lowered by Rohit with a reason in the release notes. Proven by: F23.2 intervention log, F23.3 triage.
- [ ] A6: **No open blocker.** Every defect found is triaged (F23.3); none labelled `v1.0-blocker` is open; every fix has a test in the matching suite. Proven by: GitHub label query, `npm test`, `npm run test:ui`, `npm run typecheck`.
- [ ] A7: **Docs match the product.** README, release notes and AGENTS.md describe the factory as it ships; README screenshots are live captures, not designs; the design canvas and the roadmap show every feature done. Proven by: F23.4 checklist.
- [ ] A8: **Installs and upgrades cleanly.** A Git install of the `v1.0.0` tag works in a clean Orca; an upgrade from 0.9.1 on Rohit's Mac keeps runs, archive, items and events; the rollback steps work. Proven by: F23.5 install and upgrade check.

## Exit replay

Filled during F23.2.

| Step | Item | Date | Result | Evidence |
| --- | --- | --- | --- | --- |
| M2.1 | | | | |
| M2.2 | | | | |
| M3.1 | | | | |
| M3.2 | | | | |
| M3.3 | | | | |
| M4.1 | | | | |
| M4.2 | | | | |
| M4.3 | | | | |
| M4.4 | | | | |
| M4.5 | | | | |
| M5.1 | | | | |
| M5.2 | | | | |
| M5.3 | | | | |
| M5.4 | | | | |
| M5.5 | | | | |
| M5.6 | | | | |
| M6.1 | | | | |
| M6.2 | | | | |
| M6.3 | | | | |
| M6.4 | | | | |

## A1 audit

510 rows, printed by `node scripts/m7-audit-list.mjs` on 2026-12-24, plus 7 rows for hidden elements. The script reads labels and button text from the design files, so it is a starting list, not proof that nothing is missing: add a row for any element it does not name. Text in `{{ }}` is filled in by the design's sample data.

Set the status to `live` (seen working in Orca), `v2` or `dropped`. The last two need a line with a reason in the canvas note `boardHidden` (#315). Put a run, item or short note and the date under Evidence.

| # | Group | Source | Element | Kind | Status | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Boards | Factory.dc.html | Factory · Overview, Inbox, Approvals, Workstreams, Runs, Activity, Settings (concept) | board | unchecked | |
| 2 | Boards | FactoryLimitsStates.dc.html | Factory · Limits and fallback states | board | unchecked | |
| 3 | Boards | FactoryCapacityStates.dc.html | Factory · Capacity states | board | unchecked | |
| 4 | Boards | FactoryQuietStallStates.dc.html | Factory · Quiet hours and stall watch states | board | unchecked | |
| 5 | Boards | FactoryNotifyStates.dc.html | Factory · Notifications and daily digest states | board | unchecked | |
| 6 | Boards | FactorySkillsStates.dc.html | Factory · Skills states | board | unchecked | |
| 7 | Boards | FactoryWorkstreamsStates.dc.html | Factory · Workstreams display slot | board | unchecked | |
| 8 | Boards | FactoryWorkstreamsEditStates.dc.html | Factory · Workstreams editor states | board | unchecked | |
| 9 | Boards | FactoryActivityStates.dc.html | Factory · Activity states | board | unchecked | |
| 10 | Boards | FactoryArchiveStates.dc.html | Factory · Archive states | board | unchecked | |
| 11 | Boards | FactoryCommandsStates.dc.html | Factory · Commands states | board | unchecked | |
| 12 | Boards | FactoryRunCommandStates.dc.html | Factory · Run command states | board | unchecked | |
| 13 | Boards | FactoryUiTestingStates.dc.html | Factory · UI testing states | board | unchecked | |
| 14 | Boards | FactoryEvidenceStates.dc.html | Factory · Evidence states | board | unchecked | |
| 15 | Boards | FactoryJevStates.dc.html | Factory · Jev states | board | unchecked | |
| 16 | Boards | SidebarOverview.dc.html | Sidebar · Overview tab (480 px) | board | unchecked | |
| 17 | Boards | SidebarOverviewPaused.dc.html | Sidebar · Overview paused and failure (480 px) | board | unchecked | |
| 18 | Boards | SidebarInbox.dc.html | Sidebar · Inbox tab (480 px) | board | unchecked | |
| 19 | Boards | SidebarApprovals.dc.html | Sidebar · Approvals tab (480 px) | board | unchecked | |
| 20 | Boards | SidebarRuns.dc.html | Sidebar · Runs tab (480 px) | board | unchecked | |
| 21 | Boards | RunReportOutcome.dc.html | Run report · outcome, end time and read-only | board | unchecked | |
| 22 | Header | Factory.dc.html | {{ limit.label }} · resets {{ limit.reset }} → | control | unchecked | |
| 23 | Header | Factory.dc.html | {{ errLabel }} → | control | unchecked | |
| 24 | Header | Factory.dc.html | {{ pauseLabel }} | control | unchecked | |
| 25 | Header | Factory.dc.html | {{ waitBtnLabel }} | control | unchecked | |
| 26 | Header | Factory.dc.html | Refresh | control | unchecked | |
| 27 | Header | Factory.dc.html | Factory views | control | unchecked | |
| 28 | Header | Factory.dc.html | Overview | control | unchecked | |
| 29 | Header | Factory.dc.html | Inbox | control | unchecked | |
| 30 | Header | Factory.dc.html | Approvals | control | unchecked | |
| 31 | Header | Factory.dc.html | Workstreams | control | unchecked | |
| 32 | Header | Factory.dc.html | Teams | control | unchecked | |
| 33 | Header | Factory.dc.html | Runs | control | unchecked | |
| 34 | Header | Factory.dc.html | Archive | control | unchecked | |
| 35 | Header | Factory.dc.html | Activity | control | unchecked | |
| 36 | Header | Factory.dc.html | Settings | control | unchecked | |
| 37 | Header | Factory.dc.html | Resume | control | unchecked | |
| 38 | Header | Factory.dc.html | ← {{ backLabel }} | control | unchecked | |
| 39 | Overview | Factory.dc.html | Overview | tab | unchecked | |
| 40 | Overview | Factory.dc.html | Hide this tip | control | unchecked | |
| 41 | Overview | Factory.dc.html | Factory flow | control | unchecked | |
| 42 | Overview | Factory.dc.html | Factory flow in numbers | control | unchecked | |
| 43 | Overview | Factory.dc.html | Decision round trips | control | unchecked | |
| 44 | Overview | Factory.dc.html | Jev, the decision model: 39 calls today. Show recent decisions | control | unchecked | |
| 45 | Overview | Factory.dc.html | Recent decisions | control | unchecked | |
| 46 | Overview | Factory.dc.html | Close | control | unchecked | |
| 47 | Overview | Factory.dc.html | Decision settings → | control | unchecked | |
| 48 | Overview | Factory.dc.html | All in Activity → | control | unchecked | |
| 49 | Overview | Factory.dc.html | GitHub intake: open the Inbox | control | unchecked | |
| 50 | Overview | Factory.dc.html | Manual intake: open the Inbox | control | unchecked | |
| 51 | Overview | Factory.dc.html | You: open Approvals | control | unchecked | |
| 52 | Overview | Factory.dc.html | Orca automation | control | unchecked | |
| 53 | Overview | Factory.dc.html | plan-review: open the run for #51 | control | unchecked | |
| 54 | Overview | Factory.dc.html | plan-build: open the run for #36 | control | unchecked | |
| 55 | Overview | Factory.dc.html | bug-triage: open the run for #43 | control | unchecked | |
| 56 | Overview | Factory.dc.html | bug-fix: open the run for #40 | control | unchecked | |
| 57 | Overview | Factory.dc.html | qa-live: open the run for #46 | control | unchecked | |
| 58 | Overview | Factory.dc.html | release: open the run for #34 | control | unchecked | |
| 59 | Workstreams | Factory.dc.html | Workstreams | tab | unchecked | |
| 60 | Workstreams | Factory.dc.html | Workstreams | control | unchecked | |
| 61 | Workstreams | Factory.dc.html | Workstreams flow canvas | control | unchecked | |
| 62 | Teams | Factory.dc.html | Teams | tab | unchecked | |
| 63 | Teams | Factory.dc.html | Teams | control | unchecked | |
| 64 | Archive | Factory.dc.html | Archive | tab | unchecked | |
| 65 | Archive | Factory.dc.html | Archive | control | unchecked | |
| 66 | Runs | Factory.dc.html | Runs | tab | unchecked | |
| 67 | Runs | Factory.dc.html | Runs | control | unchecked | |
| 68 | Runs | Factory.dc.html | Archive | control | unchecked | |
| 69 | Runs | Factory.dc.html | Show runs | control | unchecked | |
| 70 | Runs | Factory.dc.html | {{ rf_allLabel }} | control | unchecked | |
| 71 | Runs | Factory.dc.html | {{ rf_needsLabel }} | control | unchecked | |
| 72 | Runs | Factory.dc.html | {{ rf_workingLabel }} | control | unchecked | |
| 73 | Runs | Factory.dc.html | Run report | control | unchecked | |
| 74 | Runs | Factory.dc.html | Answer ui 2 → | control | unchecked | |
| 75 | Runs | Factory.dc.html | Refresh | control | unchecked | |
| 76 | Runs | Factory.dc.html | {{ rrWhere }} → | control | unchecked | |
| 77 | Runs | Factory.dc.html | {{ rrTeam }} → | control | unchecked | |
| 78 | Runs | Factory.dc.html | Team lead | control | unchecked | |
| 79 | Runs | Factory.dc.html | ▷ Run command | control | unchecked | |
| 80 | Runs | Factory.dc.html | Run a command in this run | control | unchecked | |
| 81 | Runs | Factory.dc.html | {{ c.name }} {{ c.line }} | control | unchecked | |
| 82 | Runs | Factory.dc.html | Manage commands in Settings → | control | unchecked | |
| 83 | Runs | Factory.dc.html | Open worktree | control | unchecked | |
| 84 | Runs | Factory.dc.html | {{ rrStopLabel }} | control | unchecked | |
| 85 | Runs | Factory.dc.html | {{ rrApLabel }} | control | unchecked | |
| 86 | Runs | Factory.dc.html | {{ rrActLabel }} | control | unchecked | |
| 87 | Runs | Factory.dc.html | See it in Activity → | control | unchecked | |
| 88 | Runs | Factory.dc.html | Your answer to ui 2 | control | unchecked | |
| 89 | Runs | Factory.dc.html | Run report parts | control | unchecked | |
| 90 | Runs | Factory.dc.html | Cancel | control | unchecked | |
| 91 | Runs | Factory.dc.html | Send to ui 2 | control | unchecked | |
| 92 | Runs | Factory.dc.html | Data flow | control | unchecked | |
| 93 | Runs | Factory.dc.html | Brief 6 | control | unchecked | |
| 94 | Runs | Factory.dc.html | Task board 18 | control | unchecked | |
| 95 | Runs | Factory.dc.html | Team board 14 | control | unchecked | |
| 96 | Runs | Factory.dc.html | File claims 12 | control | unchecked | |
| 97 | Runs | Factory.dc.html | Plan and signals | control | unchecked | |
| 98 | Runs | Factory.dc.html | Plan provenance | control | unchecked | |
| 99 | Runs | Factory.dc.html | Planning signals | control | unchecked | |
| 100 | Runs | Factory.dc.html | Members | control | unchecked | |
| 101 | Runs | Factory.dc.html | api: working | control | unchecked | |
| 102 | Runs | Factory.dc.html | ui: out of credits, replaced | control | unchecked | |
| 103 | Runs | Factory.dc.html | tester: idle | control | unchecked | |
| 104 | Runs | Factory.dc.html | ui 2: needs you | control | unchecked | |
| 105 | Runs | Factory.dc.html | Brief: Details | control | unchecked | |
| 106 | Runs | Factory.dc.html | Task board: Details | control | unchecked | |
| 107 | Runs | Factory.dc.html | Plan approval: Details | control | unchecked | |
| 108 | Runs | Factory.dc.html | Team board: Details | control | unchecked | |
| 109 | Runs | Factory.dc.html | File claims: Details | control | unchecked | |
| 110 | Runs | Factory.dc.html | api api · working | control | unchecked | |
| 111 | Runs | Factory.dc.html | tester tester · idle | control | unchecked | |
| 112 | Runs | Factory.dc.html | ui 2 ui · needs you | control | unchecked | |
| 113 | Runs | Factory.dc.html | All | control | unchecked | |
| 114 | Runs | Factory.dc.html | api | control | unchecked | |
| 115 | Runs | Factory.dc.html | ui | control | unchecked | |
| 116 | Runs | Factory.dc.html | tester | control | unchecked | |
| 117 | Runs | Factory.dc.html | anyone | control | unchecked | |
| 118 | Runs | Factory.dc.html | ui 2 | control | unchecked | |
| 119 | Runs | Factory.dc.html | Show more | control | unchecked | |
| 120 | Runs | Factory.dc.html | All 7 | control | unchecked | |
| 121 | Runs | Factory.dc.html | brief 1 | control | unchecked | |
| 122 | Runs | Factory.dc.html | update 2 | control | unchecked | |
| 123 | Runs | Factory.dc.html | question 1 | control | unchecked | |
| 124 | Runs | Factory.dc.html | answer 1 | control | unchecked | |
| 125 | Runs | Factory.dc.html | finding 1 | control | unchecked | |
| 126 | Runs | Factory.dc.html | done 1 | control | unchecked | |
| 127 | Runs | Factory.dc.html | Open in Archive → | control | unchecked | |
| 128 | Runs | Factory.dc.html | Start a run | control | unchecked | |
| 129 | Runs | Factory.dc.html | Close | control | unchecked | |
| 130 | Runs | Factory.dc.html | {{ t.icon }} {{ t.name }} {{ t.meta }} | control | unchecked | |
| 131 | Runs | Factory.dc.html | What should the team do? | control | unchecked | |
| 132 | Runs | Factory.dc.html | Where | control | unchecked | |
| 133 | Runs | Factory.dc.html | Here | control | unchecked | |
| 134 | Runs | Factory.dc.html | New worktree | control | unchecked | |
| 135 | Runs | Factory.dc.html | Team | control | unchecked | |
| 136 | Runs | Factory.dc.html | Auto | control | unchecked | |
| 137 | Runs | Factory.dc.html | Delegation | control | unchecked | |
| 138 | Runs | Factory.dc.html | None | control | unchecked | |
| 139 | Runs | Factory.dc.html | ▷ Start run | control | unchecked | |
| 140 | Inbox | Factory.dc.html | Inbox | tab | unchecked | |
| 141 | Inbox | Factory.dc.html | Inbox | control | unchecked | |
| 142 | Inbox | Factory.dc.html | Conductor sidebar | control | unchecked | |
| 143 | Inbox | Factory.dc.html | Decline | control | unchecked | |
| 144 | Inbox | Factory.dc.html | Confirm action | control | unchecked | |
| 145 | Inbox | Factory.dc.html | Run sweep now | control | unchecked | |
| 146 | Inbox | Factory.dc.html | Add a request | control | unchecked | |
| 147 | Inbox | Factory.dc.html | Kind | control | unchecked | |
| 148 | Inbox | Factory.dc.html | Feature | control | unchecked | |
| 149 | Inbox | Factory.dc.html | Bug | control | unchecked | |
| 150 | Inbox | Factory.dc.html | Chore | control | unchecked | |
| 151 | Inbox | Factory.dc.html | Also open a GitHub issue | control | unchecked | |
| 152 | Inbox | Factory.dc.html | Return to draft | control | unchecked | |
| 153 | Inbox | Factory.dc.html | Send to factory | control | unchecked | |
| 154 | Inbox | Factory.dc.html | Waiting for the sweep | control | unchecked | |
| 155 | Inbox | Factory.dc.html | GitHub issues | control | unchecked | |
| 156 | Inbox | Factory.dc.html | Interstellar-code/orca-conductor | control | unchecked | |
| 157 | Inbox | Factory.dc.html | Filter | control | unchecked | |
| 158 | Inbox | Factory.dc.html | Search open issues | control | unchecked | |
| 159 | Inbox | Factory.dc.html | {{ fOpenLabel }} | control | unchecked | |
| 160 | Inbox | Factory.dc.html | {{ fInLabel }} | control | unchecked | |
| 161 | Inbox | Factory.dc.html | {{ fAllLabel }} | control | unchecked | |
| 162 | Inbox | Factory.dc.html | {{ it.selLabel }} | control | unchecked | |
| 163 | Inbox | Factory.dc.html | #33 | control | unchecked | |
| 164 | Inbox | Factory.dc.html | Cancel | control | unchecked | |
| 165 | Inbox | Factory.dc.html | Close issue #47 as duplicate | control | unchecked | |
| 166 | Inbox | Factory.dc.html | Not a duplicate | control | unchecked | |
| 167 | Inbox | Factory.dc.html | {{ it.dupLabel }} | control | unchecked | |
| 168 | Inbox | Factory.dc.html | Set batch aside | control | unchecked | |
| 169 | Inbox | Factory.dc.html | Acknowledge results | control | unchecked | |
| 170 | Inbox | Factory.dc.html | Open on GitHub | control | unchecked | |
| 171 | Inbox | Factory.dc.html | {{ sendLabel }} | control | unchecked | |
| 172 | Approvals | Factory.dc.html | Approvals | tab | unchecked | |
| 173 | Approvals | Factory.dc.html | Approvals | control | unchecked | |
| 174 | Approvals | Factory.dc.html | {{ apPreviewLabel }} | control | unchecked | |
| 175 | Approvals | Factory.dc.html | Waiting on you | control | unchecked | |
| 176 | Approvals | Factory.dc.html | {{ d.title }} | control | unchecked | |
| 177 | Approvals | Factory.dc.html | Open sidebar to decide → | control | unchecked | |
| 178 | Approvals | Factory.dc.html | Confirm the migration brief | control | unchecked | |
| 179 | Approvals | Factory.dc.html | Open in the Conductor panel | control | unchecked | |
| 180 | Approvals | Factory.dc.html | UI check | control | unchecked | |
| 181 | Approvals | Factory.dc.html | Open run report | control | unchecked | |
| 182 | Approvals | Factory.dc.html | Send back to the team | control | unchecked | |
| 183 | Approvals | Factory.dc.html | Pass it | control | unchecked | |
| 184 | Approvals | Factory.dc.html | Open plan | control | unchecked | |
| 185 | Approvals | Factory.dc.html | Open run | control | unchecked | |
| 186 | Approvals | Factory.dc.html | Retry on Opus 5.5 | control | unchecked | |
| 187 | Approvals | Factory.dc.html | {{ card.label }} | control | unchecked | |
| 188 | Approvals | Factory.dc.html | {{ card.retryLabel }} | control | unchecked | |
| 189 | Approvals | Factory.dc.html | Take over | control | unchecked | |
| 190 | Approvals | Factory.dc.html | Taken over by you | control | unchecked | |
| 191 | Approvals | Factory.dc.html | Decided by Jev · showing 2 of 29 | control | unchecked | |
| 192 | Approvals | Factory.dc.html | Coming up · 1 | control | unchecked | |
| 193 | Approvals | Factory.dc.html | See all | control | unchecked | |
| 194 | Approvals | Factory.dc.html | Preview decision point | control | unchecked | |
| 195 | Approvals | Factory.dc.html | Preview Undo state | control | unchecked | |
| 196 | Approvals | Factory.dc.html | Reset preview | control | unchecked | |
| 197 | Approvals | Factory.dc.html | {{ d.text }} | control | unchecked | |
| 198 | Approvals | Factory.dc.html | {{ d.undoLabel }} | control | unchecked | |
| 199 | Approvals | Factory.dc.html | Open in Inbox → | control | unchecked | |
| 200 | Approvals | Factory.dc.html | Conductor sidebar | control | unchecked | |
| 201 | Approvals | Factory.dc.html | Cancel | control | unchecked | |
| 202 | Approvals | Factory.dc.html | Confirm Undo | control | unchecked | |
| 203 | Approvals | Factory.dc.html | Pick a run | control | unchecked | |
| 204 | Approvals | Factory.dc.html | {{ apTitle }} → | control | unchecked | |
| 205 | Approvals | Factory.dc.html | Pick a run ▾ | control | unchecked | |
| 206 | Approvals | Factory.dc.html | {{ p.team }} {{ p.title }} | control | unchecked | |
| 207 | Approvals | Factory.dc.html | ui 2 | control | unchecked | |
| 208 | Approvals | Factory.dc.html | api | control | unchecked | |
| 209 | Activity | Factory.dc.html | Activity | tab | unchecked | |
| 210 | Activity | Factory.dc.html | Activity | control | unchecked | |
| 211 | Activity | Factory.dc.html | Daily digest | control | unchecked | |
| 212 | Activity | Factory.dc.html | Back to Activity | control | unchecked | |
| 213 | Activity | Factory.dc.html | Show every item | control | unchecked | |
| 214 | Activity | Factory.dc.html | {{ f.label }} | control | unchecked | |
| 215 | Activity | Factory.dc.html | Pick a run | control | unchecked | |
| 216 | Activity | Factory.dc.html | {{ arTitle }} → | control | unchecked | |
| 217 | Activity | Factory.dc.html | Pick a run ▾ | control | unchecked | |
| 218 | Activity | Factory.dc.html | {{ p.team }} {{ p.title }} | control | unchecked | |
| 219 | Activity | Factory.dc.html | Open {{ arTitle }} → | control | unchecked | |
| 220 | Activity | Factory.dc.html | All 68 | control | unchecked | |
| 221 | Activity | Factory.dc.html | Brief 6 | control | unchecked | |
| 222 | Activity | Factory.dc.html | Task board 18 | control | unchecked | |
| 223 | Activity | Factory.dc.html | Plan approval 18 | control | unchecked | |
| 224 | Activity | Factory.dc.html | Team board 14 | control | unchecked | |
| 225 | Activity | Factory.dc.html | File claims 12 | control | unchecked | |
| 226 | Activity | Factory.dc.html | Brief | control | unchecked | |
| 227 | Activity | Factory.dc.html | Task board | control | unchecked | |
| 228 | Activity | Factory.dc.html | Plan approval | control | unchecked | |
| 229 | Activity | Factory.dc.html | Team board | control | unchecked | |
| 230 | Activity | Factory.dc.html | File claims | control | unchecked | |
| 231 | Activity | Factory.dc.html | All flows (68) | control | unchecked | |
| 232 | Settings | Factory.dc.html | Settings | tab | unchecked | |
| 233 | Settings | Factory.dc.html | Settings | control | unchecked | |
| 234 | Settings | Factory.dc.html | Settings sections | control | unchecked | |
| 235 | Settings | Factory.dc.html | Automations | control | unchecked | |
| 236 | Settings | Factory.dc.html | Intake | control | unchecked | |
| 237 | Settings | Factory.dc.html | Capacity | control | unchecked | |
| 238 | Settings | Factory.dc.html | Notifications | control | unchecked | |
| 239 | Settings | Factory.dc.html | Archive | control | unchecked | |
| 240 | Settings | Factory.dc.html | Agents | control | unchecked | |
| 241 | Settings | Factory.dc.html | Skills | control | unchecked | |
| 242 | Settings | Factory.dc.html | Commands | control | unchecked | |
| 243 | Settings | Factory.dc.html | UI testing | control | unchecked | |
| 244 | Settings | Factory.dc.html | Gates and guardrails | control | unchecked | |
| 245 | Settings | Factory.dc.html | Decisions | control | unchecked | |
| 246 | Settings: automations | Factory.dc.html | Settings: automations | section | unchecked | |
| 247 | Settings: automations | Factory.dc.html | Automations | control | unchecked | |
| 248 | Settings: automations | Factory.dc.html | Quiet hours start | control | unchecked | |
| 249 | Settings: automations | Factory.dc.html | Quiet hours end | control | unchecked | |
| 250 | Settings: automations | Factory.dc.html | {{ a.name }} | control | unchecked | |
| 251 | Settings: agents | Factory.dc.html | Settings: agents | section | unchecked | |
| 252 | Settings: agents | Factory.dc.html | Agents | control | unchecked | |
| 253 | Settings: agents | Factory.dc.html | {{ g.effortLabel }} | control | unchecked | |
| 254 | Settings: agents | Factory.dc.html | {{ g.lessLabel }} | control | unchecked | |
| 255 | Settings: agents | Factory.dc.html | {{ g.moreLabel }} | control | unchecked | |
| 256 | Settings: agents | Factory.dc.html | {{ g.label }} | control | unchecked | |
| 257 | Settings: agents | Factory.dc.html | Settings › Capacity → | control | unchecked | |
| 258 | Settings: agents | Factory.dc.html | {{ fallback.label }} | control | unchecked | |
| 259 | Settings: agents | Factory.dc.html | {{ r.addLabel }} | control | unchecked | |
| 260 | Settings: agents | Factory.dc.html | {{ option.model }} | control | unchecked | |
| 261 | Settings: agents | Factory.dc.html | When a member runs out | control | unchecked | |
| 262 | Settings: agents | Factory.dc.html | Switch now | control | unchecked | |
| 263 | Settings: agents | Factory.dc.html | Wait if reset ≤ 30 min, else switch | control | unchecked | |
| 264 | Settings: agents | Factory.dc.html | Ask me | control | unchecked | |
| 265 | Settings: agents | Factory.dc.html | Limit messages | control | unchecked | |
| 266 | Settings: agents | Factory.dc.html | Settings › Decisions → | control | unchecked | |
| 267 | Settings: agents | Factory.dc.html | Close | control | unchecked | |
| 268 | Settings: agents | Factory.dc.html | Add phrase | control | unchecked | |
| 269 | Settings: agents | Factory.dc.html | + Add a phrase | control | unchecked | |
| 270 | Settings: agents | Factory.dc.html | Done | control | unchecked | |
| 271 | Settings: capacity | Factory.dc.html | Settings: capacity | section | unchecked | |
| 272 | Settings: capacity | Factory.dc.html | Capacity | control | unchecked | |
| 273 | Settings: capacity | Factory.dc.html | {{ capFlight.lessLabel }} | control | unchecked | |
| 274 | Settings: capacity | Factory.dc.html | {{ capFlight.moreLabel }} | control | unchecked | |
| 275 | Settings: capacity | Factory.dc.html | {{ cap.lessLabel }} | control | unchecked | |
| 276 | Settings: capacity | Factory.dc.html | {{ cap.moreLabel }} | control | unchecked | |
| 277 | Settings: capacity | Factory.dc.html | Settings › Agents → | control | unchecked | |
| 278 | Settings: notifications | Factory.dc.html | Settings: notifications | section | unchecked | |
| 279 | Settings: notifications | Factory.dc.html | Notifications | control | unchecked | |
| 280 | Settings: notifications | Factory.dc.html | Notify on gates | control | unchecked | |
| 281 | Settings: notifications | Factory.dc.html | Notify on escalations | control | unchecked | |
| 282 | Settings: notifications | Factory.dc.html | Also comment on the GitHub issue | control | unchecked | |
| 283 | Settings: notifications | Factory.dc.html | Notify on credit limits | control | unchecked | |
| 284 | Settings: notifications | Factory.dc.html | Settings › Automations → | control | unchecked | |
| 285 | Settings: notifications | Factory.dc.html | Hold until the hours end | control | unchecked | |
| 286 | Settings: skills | Factory.dc.html | Settings: skills | section | unchecked | |
| 287 | Settings: skills | Factory.dc.html | Skills | control | unchecked | |
| 288 | Settings: skills | Factory.dc.html | Teams › role | control | unchecked | |
| 289 | Settings: skills | Factory.dc.html | Workstreams canvas | control | unchecked | |
| 290 | Settings: skills | Factory.dc.html | Rescan | control | unchecked | |
| 291 | Settings: skills | Factory.dc.html | {{ f.label }} | control | unchecked | |
| 292 | Settings: skills | Factory.dc.html | {{ u.label }} | control | unchecked | |
| 293 | Settings: intake | Factory.dc.html | Settings: intake | section | unchecked | |
| 294 | Settings: intake | Factory.dc.html | Intake | control | unchecked | |
| 295 | Settings: intake | Factory.dc.html | Settings › Decisions → | control | unchecked | |
| 296 | Settings: intake | Factory.dc.html | Open the Workstreams canvas → | control | unchecked | |
| 297 | Settings: commands | Factory.dc.html | Settings: commands | section | unchecked | |
| 298 | Settings: commands | Factory.dc.html | Commands | control | unchecked | |
| 299 | Settings: commands | Factory.dc.html | Commands list | control | unchecked | |
| 300 | Settings: uitest | Factory.dc.html | Settings: uitest | section | unchecked | |
| 301 | Settings: uitest | Factory.dc.html | UI testing | control | unchecked | |
| 302 | Settings: archive | Factory.dc.html | Settings: archive | section | unchecked | |
| 303 | Settings: archive | Factory.dc.html | Archive settings | control | unchecked | |
| 304 | Settings: decisions | Factory.dc.html | Settings: decisions | section | unchecked | |
| 305 | Settings: decisions | Factory.dc.html | Decisions | control | unchecked | |
| 306 | Settings: decisions | Factory.dc.html | Set up the API | control | unchecked | |
| 307 | Settings: decisions | Factory.dc.html | Decision points | control | unchecked | |
| 308 | Settings: decisions | Factory.dc.html | {{ r.modeLabel }} | control | unchecked | |
| 309 | Settings: decisions | Factory.dc.html | {{ r.downLabel }} | control | unchecked | |
| 310 | Settings: decisions | Factory.dc.html | {{ r.upLabel }} | control | unchecked | |
| 311 | Settings: decisions | Factory.dc.html | Stuck or out of credits fallback | control | unchecked | |
| 312 | Settings: decisions | Factory.dc.html | Jev API connection | control | unchecked | |
| 313 | Settings: decisions | Factory.dc.html | Close | control | unchecked | |
| 314 | Settings: decisions | Factory.dc.html | API key | control | unchecked | |
| 315 | Settings: decisions | Factory.dc.html | Test connection | control | unchecked | |
| 316 | Settings: decisions | Factory.dc.html | Connection model | control | unchecked | |
| 317 | Settings: decisions | Factory.dc.html | Use Jev for decisions | control | unchecked | |
| 318 | Settings: decisions | Factory.dc.html | Disconnect | control | unchecked | |
| 319 | Settings: decisions | Factory.dc.html | Cancel | control | unchecked | |
| 320 | Settings: decisions | Factory.dc.html | Review in sidebar | control | unchecked | |
| 321 | Settings: decisions | Factory.dc.html | Conductor sidebar | control | unchecked | |
| 322 | Settings: decisions | Factory.dc.html | Confirm settings change | control | unchecked | |
| 323 | Settings: gates | Factory.dc.html | Settings: gates | section | unchecked | |
| 324 | Settings: gates | Factory.dc.html | Gates and guardrails | control | unchecked | |
| 325 | Workstreams, Teams, Archive, Commands | app.tsx | Settings › Decisions → | control | unchecked | |
| 326 | Workstreams, Teams, Archive, Commands | app.tsx | Close | control | unchecked | |
| 327 | Workstreams, Teams, Archive, Commands | app.tsx | ✕ | control | unchecked | |
| 328 | Workstreams, Teams, Archive, Commands | app.tsx | Edit in Teams → | control | unchecked | |
| 329 | Workstreams, Teams, Archive, Commands | app.tsx | + New team | control | unchecked | |
| 330 | Workstreams, Teams, Archive, Commands | app.tsx | Copy to project | control | unchecked | |
| 331 | Workstreams, Teams, Archive, Commands | app.tsx | Keep it | control | unchecked | |
| 332 | Workstreams, Teams, Archive, Commands | app.tsx | Delete | control | unchecked | |
| 333 | Workstreams, Teams, Archive, Commands | app.tsx | Edit | control | unchecked | |
| 334 | Workstreams, Teams, Archive, Commands | app.tsx | ← Teams | control | unchecked | |
| 335 | Workstreams, Teams, Archive, Commands | app.tsx | Switch team | control | unchecked | |
| 336 | Workstreams, Teams, Archive, Commands | app.tsx | ✎ Edit team | control | unchecked | |
| 337 | Workstreams, Teams, Archive, Commands | app.tsx | ☆ Save as preset | control | unchecked | |
| 338 | Workstreams, Teams, Archive, Commands | app.tsx | ▷ Start a session | control | unchecked | |
| 339 | Workstreams, Teams, Archive, Commands | app.tsx | Cancel | control | unchecked | |
| 340 | Workstreams, Teams, Archive, Commands | app.tsx | Save preset | control | unchecked | |
| 341 | Workstreams, Teams, Archive, Commands | app.tsx | Open session → | control | unchecked | |
| 342 | Workstreams, Teams, Archive, Commands | app.tsx | Copy as new team | control | unchecked | |
| 343 | Workstreams, Teams, Archive, Commands | app.tsx | Delete team | control | unchecked | |
| 344 | Workstreams, Teams, Archive, Commands | app.tsx | Keep editing | control | unchecked | |
| 345 | Workstreams, Teams, Archive, Commands | app.tsx | Discard | control | unchecked | |
| 346 | Workstreams, Teams, Archive, Commands | app.tsx | Save changes | control | unchecked | |
| 347 | Workstreams, Teams, Archive, Commands | app.tsx | Discard them | control | unchecked | |
| 348 | Workstreams, Teams, Archive, Commands | app.tsx | Apply | control | unchecked | |
| 349 | Workstreams, Teams, Archive, Commands | app.tsx | Keep mine | control | unchecked | |
| 350 | Workstreams, Teams, Archive, Commands | app.tsx | Replace | control | unchecked | |
| 351 | Workstreams, Teams, Archive, Commands | app.tsx | + Add role | control | unchecked | |
| 352 | Workstreams, Teams, Archive, Commands | app.tsx | + Add candidate | control | unchecked | |
| 353 | Workstreams, Teams, Archive, Commands | app.tsx | Settings › UI testing → | control | unchecked | |
| 354 | Workstreams, Teams, Archive, Commands | app.tsx | Turn UI testing off | control | unchecked | |
| 355 | Workstreams, Teams, Archive, Commands | app.tsx | ← Back | control | unchecked | |
| 356 | Workstreams, Teams, Archive, Commands | app.tsx | Skip | control | unchecked | |
| 357 | Workstreams, Teams, Archive, Commands | app.tsx | Next → | control | unchecked | |
| 358 | Workstreams, Teams, Archive, Commands | app.tsx | Create team | control | unchecked | |
| 359 | Workstreams, Teams, Archive, Commands | app.tsx | The lead needs it | control | unchecked | |
| 360 | Workstreams, Teams, Archive, Commands | app.tsx | After another role | control | unchecked | |
| 361 | Workstreams, Teams, Archive, Commands | app.tsx | A condition holds | control | unchecked | |
| 362 | Workstreams, Teams, Archive, Commands | app.tsx | Chat (GUI) | control | unchecked | |
| 363 | Workstreams, Teams, Archive, Commands | app.tsx | Terminal (CLI) | control | unchecked | |
| 364 | Workstreams, Teams, Archive, Commands | app.tsx | Add a folder | control | unchecked | |
| 365 | Workstreams, Teams, Archive, Commands | app.tsx | Duplicate | control | unchecked | |
| 366 | Workstreams, Teams, Archive, Commands | app.tsx | Remove | control | unchecked | |
| 367 | Workstreams, Teams, Archive, Commands | app.tsx | − | control | unchecked | |
| 368 | Workstreams, Teams, Archive, Commands | app.tsx | + | control | unchecked | |
| 369 | Workstreams, Teams, Archive, Commands | app.tsx | Command | control | unchecked | |
| 370 | Workstreams, Teams, Archive, Commands | app.tsx | Manage in Settings → | control | unchecked | |
| 371 | Workstreams, Teams, Archive, Commands | app.tsx | Close the block panel | control | unchecked | |
| 372 | Workstreams, Teams, Archive, Commands | app.tsx | See this team… | control | unchecked | |
| 373 | Workstreams, Teams, Archive, Commands | app.tsx | + skill | control | unchecked | |
| 374 | Workstreams, Teams, Archive, Commands | app.tsx | Settings › Notifications | control | unchecked | |
| 375 | Workstreams, Teams, Archive, Commands | app.tsx | Set in Settings › Intake → | control | unchecked | |
| 376 | Workstreams, Teams, Archive, Commands | app.tsx | Remove block | control | unchecked | |
| 377 | Workstreams, Teams, Archive, Commands | app.tsx | ✎ Edit flow to change this | control | unchecked | |
| 378 | Workstreams, Teams, Archive, Commands | app.tsx | Workstream name | control | unchecked | |
| 379 | Workstreams, Teams, Archive, Commands | app.tsx | Workstream | control | unchecked | |
| 380 | Workstreams, Teams, Archive, Commands | app.tsx | + New workstream | control | unchecked | |
| 381 | Workstreams, Teams, Archive, Commands | app.tsx | Fit | control | unchecked | |
| 382 | Workstreams, Teams, Archive, Commands | app.tsx | Clone | control | unchecked | |
| 383 | Workstreams, Teams, Archive, Commands | app.tsx | ✎ Edit flow | control | unchecked | |
| 384 | Workstreams, Teams, Archive, Commands | app.tsx | Hide the problem list | control | unchecked | |
| 385 | Workstreams, Teams, Archive, Commands | app.tsx | Blocks | control | unchecked | |
| 386 | Workstreams, Teams, Archive, Commands | app.tsx | Running now | control | unchecked | |
| 387 | Workstreams, Teams, Archive, Commands | app.tsx | + New command | control | unchecked | |
| 388 | Workstreams, Teams, Archive, Commands | app.tsx | Close the command | control | unchecked | |
| 389 | Workstreams, Teams, Archive, Commands | app.tsx | Unsaved changes | control | unchecked | |
| 390 | Workstreams, Teams, Archive, Commands | app.tsx | Script writes a result file | control | unchecked | |
| 391 | Workstreams, Teams, Archive, Commands | app.tsx | ▷ Run now | control | unchecked | |
| 392 | Workstreams, Teams, Archive, Commands | app.tsx | Propose change | control | unchecked | |
| 393 | Workstreams, Teams, Archive, Commands | app.tsx | UI testing | control | unchecked | |
| 394 | Workstreams, Teams, Archive, Commands | app.tsx | + UI tester | control | unchecked | |
| 395 | Workstreams, Teams, Archive, Commands | app.tsx | Recording on failure | control | unchecked | |
| 396 | Workstreams, Teams, Archive, Commands | app.tsx | Screenshots on approvals | control | unchecked | |
| 397 | Workstreams, Teams, Archive, Commands | app.tsx | Run details | control | unchecked | |
| 398 | Workstreams, Teams, Archive, Commands | app.tsx | Open full report | control | unchecked | |
| 399 | Workstreams, Teams, Archive, Commands | app.tsx | ▷ Follow-up run | control | unchecked | |
| 400 | Workstreams, Teams, Archive, Commands | app.tsx | Reopen item | control | unchecked | |
| 401 | Workstreams, Teams, Archive, Commands | app.tsx | Export ▾ | control | unchecked | |
| 402 | Workstreams, Teams, Archive, Commands | app.tsx | Open its live run → | control | unchecked | |
| 403 | Workstreams, Teams, Archive, Commands | app.tsx | Start follow-up run | control | unchecked | |
| 404 | Workstreams, Teams, Archive, Commands | app.tsx | Retention → | control | unchecked | |
| 405 | Workstreams, Teams, Archive, Commands | app.tsx | Search the archive by item, title, team, stage or notes | control | unchecked | |
| 406 | Workstreams, Teams, Archive, Commands | app.tsx | Outcome | control | unchecked | |
| 407 | Workstreams, Teams, Archive, Commands | app.tsx | Team | control | unchecked | |
| 408 | Workstreams, Teams, Archive, Commands | app.tsx | Ended within | control | unchecked | |
| 409 | Workstreams, Teams, Archive, Commands | app.tsx | Sort | control | unchecked | |
| 410 | Workstreams, Teams, Archive, Commands | app.tsx | Group by work item | control | unchecked | |
| 411 | Workstreams, Teams, Archive, Commands | app.tsx | Load older runs | control | unchecked | |
| 412 | Sidebar | SidebarOverview.dc.html | Pause the factory | control | unchecked | |
| 413 | Sidebar | SidebarOverview.dc.html | Refresh | control | unchecked | |
| 414 | Sidebar | SidebarOverview.dc.html | Open factory | control | unchecked | |
| 415 | Sidebar | SidebarOverview.dc.html | Open Teams | control | unchecked | |
| 416 | Sidebar | SidebarOverview.dc.html | Open Archive | control | unchecked | |
| 417 | Sidebar | SidebarOverview.dc.html | ▷ &nbsp;Start a run | control | unchecked | |
| 418 | Sidebar | SidebarOverview.dc.html | ＋ &nbsp;Add to inbox | control | unchecked | |
| 419 | Sidebar | SidebarOverview.dc.html | Direct runs | control | unchecked | |
| 420 | Sidebar | SidebarOverview.dc.html | Open Activity | control | unchecked | |
| 421 | Sidebar | SidebarOverview.dc.html | All projects with a failed team inventory | control | unchecked | |
| 422 | Sidebar | SidebarOverview.dc.html | Retry | control | unchecked | |
| 423 | Sidebar | SidebarOverview.dc.html | Direct runs only | control | unchecked | |
| 424 | Sidebar | SidebarOverview.dc.html | All projects actions | control | unchecked | |
| 425 | Sidebar | SidebarOverview.dc.html | No live work | control | unchecked | |
| 426 | Sidebar | SidebarOverview.dc.html | Direct runs read failure | control | unchecked | |
| 427 | Sidebar | SidebarOverviewPaused.dc.html | Resume the factory | control | unchecked | |
| 428 | Sidebar | SidebarOverviewPaused.dc.html | Refresh | control | unchecked | |
| 429 | Sidebar | SidebarOverviewPaused.dc.html | Resume | control | unchecked | |
| 430 | Sidebar | SidebarOverviewPaused.dc.html | Retry | control | unchecked | |
| 431 | Sidebar | SidebarOverviewPaused.dc.html | ▷ &nbsp;Start a run | control | unchecked | |
| 432 | Sidebar | SidebarOverviewPaused.dc.html | ＋ &nbsp;Add to inbox | control | unchecked | |
| 433 | Sidebar | SidebarInbox.dc.html | Refresh | control | unchecked | |
| 434 | Sidebar | SidebarInbox.dc.html | Open factory | control | unchecked | |
| 435 | Sidebar | SidebarInbox.dc.html | Open Teams | control | unchecked | |
| 436 | Sidebar | SidebarInbox.dc.html | Open Archive | control | unchecked | |
| 437 | Sidebar | SidebarInbox.dc.html | Sidebar tabs | control | unchecked | |
| 438 | Sidebar | SidebarInbox.dc.html | Overview | control | unchecked | |
| 439 | Sidebar | SidebarInbox.dc.html | Inbox | control | unchecked | |
| 440 | Sidebar | SidebarInbox.dc.html | Approvals | control | unchecked | |
| 441 | Sidebar | SidebarInbox.dc.html | Runs 3 | control | unchecked | |
| 442 | Sidebar | SidebarInbox.dc.html | Add in Factory Board | control | unchecked | |
| 443 | Sidebar | SidebarInbox.dc.html | Waiting for the next sweep | control | unchecked | |
| 444 | Sidebar | SidebarInbox.dc.html | Paused waiting | control | unchecked | |
| 445 | Sidebar | SidebarInbox.dc.html | Quiet hours | control | unchecked | |
| 446 | Sidebar | SidebarInbox.dc.html | Intake off | control | unchecked | |
| 447 | Sidebar | SidebarInbox.dc.html | GitHub discovery error | control | unchecked | |
| 448 | Sidebar | SidebarInbox.dc.html | Retry | control | unchecked | |
| 449 | Sidebar | SidebarInbox.dc.html | Empty intake | control | unchecked | |
| 450 | Sidebar | SidebarInbox.dc.html | Blocked intake | control | unchecked | |
| 451 | Sidebar | SidebarApprovals.dc.html | Terminal request | control | unchecked | |
| 452 | Sidebar | SidebarApprovals.dc.html | Refresh | control | unchecked | |
| 453 | Sidebar | SidebarApprovals.dc.html | Open factory | control | unchecked | |
| 454 | Sidebar | SidebarApprovals.dc.html | Open Teams | control | unchecked | |
| 455 | Sidebar | SidebarApprovals.dc.html | Open Archive | control | unchecked | |
| 456 | Sidebar | SidebarApprovals.dc.html | Sidebar tabs | control | unchecked | |
| 457 | Sidebar | SidebarApprovals.dc.html | Overview | control | unchecked | |
| 458 | Sidebar | SidebarApprovals.dc.html | Inbox | control | unchecked | |
| 459 | Sidebar | SidebarApprovals.dc.html | Approvals 4 | control | unchecked | |
| 460 | Sidebar | SidebarApprovals.dc.html | Runs 3 | control | unchecked | |
| 461 | Sidebar | SidebarApprovals.dc.html | Terminal approval request | control | unchecked | |
| 462 | Sidebar | SidebarApprovals.dc.html | Deny | control | unchecked | |
| 463 | Sidebar | SidebarApprovals.dc.html | Undo | control | unchecked | |
| 464 | Sidebar | SidebarApprovals.dc.html | Filter approvals | control | unchecked | |
| 465 | Sidebar | SidebarApprovals.dc.html | All | control | unchecked | |
| 466 | Sidebar | SidebarApprovals.dc.html | Plans | control | unchecked | |
| 467 | Sidebar | SidebarApprovals.dc.html | UI | control | unchecked | |
| 468 | Sidebar | SidebarApprovals.dc.html | Escalations | control | unchecked | |
| 469 | Sidebar | SidebarApprovals.dc.html | Retry | control | unchecked | |
| 470 | Sidebar | SidebarApprovals.dc.html | Take over | control | unchecked | |
| 471 | Sidebar | SidebarApprovals.dc.html | Open | control | unchecked | |
| 472 | Sidebar | SidebarApprovals.dc.html | ▸ More | control | unchecked | |
| 473 | Sidebar | SidebarApprovals.dc.html | Approve | control | unchecked | |
| 474 | Sidebar | SidebarApprovals.dc.html | Send back | control | unchecked | |
| 475 | Sidebar | SidebarApprovals.dc.html | Confirm and start | control | unchecked | |
| 476 | Sidebar | SidebarApprovals.dc.html | Factory design UI-check example | control | unchecked | |
| 477 | Sidebar | SidebarApprovals.dc.html | Pass it | control | unchecked | |
| 478 | Sidebar | SidebarApprovals.dc.html | Send back to the team | control | unchecked | |
| 479 | Sidebar | SidebarApprovals.dc.html | Coming up example | control | unchecked | |
| 480 | Sidebar | SidebarApprovals.dc.html | Coming up | control | unchecked | |
| 481 | Sidebar | SidebarApprovals.dc.html | I released it | control | unchecked | |
| 482 | Sidebar | SidebarApprovals.dc.html | Answer yes | control | unchecked | |
| 483 | Sidebar | SidebarApprovals.dc.html | Answer no | control | unchecked | |
| 484 | Sidebar | SidebarApprovals.dc.html | Pick a route | control | unchecked | |
| 485 | Sidebar | SidebarApprovals.dc.html | Empty example | control | unchecked | |
| 486 | Sidebar | SidebarRuns.dc.html | Refresh | control | unchecked | |
| 487 | Sidebar | SidebarRuns.dc.html | Open factory | control | unchecked | |
| 488 | Sidebar | SidebarRuns.dc.html | Open Teams | control | unchecked | |
| 489 | Sidebar | SidebarRuns.dc.html | Open Archive | control | unchecked | |
| 490 | Sidebar | SidebarRuns.dc.html | Team's | control | unchecked | |
| 491 | Sidebar | SidebarRuns.dc.html | Auto | control | unchecked | |
| 492 | Sidebar | SidebarRuns.dc.html | Team | control | unchecked | |
| 493 | Sidebar | SidebarRuns.dc.html | Deleg. | control | unchecked | |
| 494 | Sidebar | SidebarRuns.dc.html | Here | control | unchecked | |
| 495 | Sidebar | SidebarRuns.dc.html | New worktree | control | unchecked | |
| 496 | Sidebar | SidebarRuns.dc.html | Start run | control | unchecked | |
| 497 | Sidebar | SidebarRuns.dc.html | Adopt agents | control | unchecked | |
| 498 | Sidebar | SidebarRuns.dc.html | Show lead terminal | control | unchecked | |
| 499 | Sidebar | SidebarRuns.dc.html | Delegation | control | unchecked | |
| 500 | Sidebar | SidebarRuns.dc.html | None | control | unchecked | |
| 501 | Sidebar | SidebarRuns.dc.html | Show terminal | control | unchecked | |
| 502 | Sidebar | SidebarRuns.dc.html | Open full report | control | unchecked | |
| 503 | Sidebar | SidebarRuns.dc.html | Stop | control | unchecked | |
| 504 | Sidebar | SidebarRuns.dc.html | ▷ Confirm and start | control | unchecked | |
| 505 | Sidebar | SidebarRuns.dc.html | Stop tracking this run? | control | unchecked | |
| 506 | Sidebar | SidebarRuns.dc.html | ▷ Start run | control | unchecked | |
| 507 | Sidebar | SidebarRuns.dc.html | Retry | control | unchecked | |
| 508 | Sidebar | SidebarRuns.dc.html | All runs | control | unchecked | |
| 509 | Run report | RunReportOutcome.dc.html | Refresh | control | unchecked | |
| 510 | Run report | RunReportOutcome.dc.html | (set by the lead) | control | unchecked | |
| 511 | Overview | canvas note | Telegram | hidden | v2 | Settled decision |
| 512 | Teams | canvas note | Plan with AI, Enhance with AI | hidden | v2 | Later candidates |
| 513 | Archive | canvas note | Cost, tokens and cost sort | hidden | dropped | Orca records neither |
| 514 | Overview | canvas note | Illustrative team cards | hidden | dropped | Drawn as illustration only |
| 515 | Settings: decisions | canvas note | Decision point `inject` | hidden | v2 | Nothing reads it |
| 516 | Settings | canvas note | Stage hand-off | hidden | unchecked | Not in section 2.2 of the v1.0 plan; the owner picks v2 or dropped |
| 517 | Overview, Activity | M4F12.2 Q7 | Release version on shipped items | hidden | v2 | #76, owner's decision of 2026-12-22 |

## Playwright coverage

Every tab and Settings section has a test file in `tests/ui/`. This shows that tests exist, not that every state is covered.

| Area | Test files |
| --- | --- |
| Sidebar | `shell`, `overview`, `inbox`, `approvals`, `runs` |
| Overview, Runs, Archive, Activity | `board-overview`, `board-runs`, `board-archive`, `board-activity` |
| Inbox, Approvals | `board-inbox-coverage`, `board-approvals-view` |
| Workstreams, Teams | `board-workstreams`, `board-workstreams-edit`, `board-teams`, `board-teams-wizard`, `team-editor` |
| Settings | `board-settings`, `board-commands`, `board-capacity`, `board-notify`, `board-limits`, `board-uitest`, `board-evidence`, `board-jev-settings`, `skills` |
| Run report | `run-report`, `run-command` |

## Orca version

Keep the declared minimum in `orca-plugin.json`. No plan names a newer host API as a requirement. The minimum is declared, not tested: this Mac runs 1.4.320. F23.5 checks a clean install on a stock Orca.

## Owner steps

| Step | Date |
| --- | --- |
| Decide item #291 at the Release gate (see #313 first) | |
| Read `orca-conductor workstreams list`: `development`, `support` and `docs` are listed | |
| Choose the UI testers and the builder's fallback models in Settings | |
| Date the live checks in the first table | |
| Walk the audit table on the installed board | |
| Add the `factory` label to backlog issues, following the day plan in F23.2 | |
