# M3 sidebar live — plan cross-check

**Verdict: ready after fixes.** Keep all six decisions in umbrella §7. Before assigning implementation, fix the shell task order, make the grant-card cutover atomic, and close the worker contract gaps for Release copy, intake recovery, and All projects. Keep typed fixtures separate from live gates.

**Counts:** 0 critical · 14 high (11 in M3/M2→M3, 3 in M4) · 11 medium · 0 low. Two candidate findings dropped in verification: aggregate Resume already has a row-project rule in F6; F11.5 already stops on missing F8 contracts, so the stale “available on main” claim is not a missing live gate. Duplicates are consolidated below.

**Checked:** `main` at `71a163c`; `M3-SidebarLive.md` and F11.1–F11.5; M2 and M4 umbrellas and linked handoffs. Design mapping from umbrella §3 and referenced boards. No code, plan edits, tests, or live Orca checks.

## 1. Cross-plan findings

| ID | Severity | Owners | Finding and smallest fix |
| --- | --- | --- | --- |
| M3-X1 | HIGH | F11.1, F11.2, F7.5 | **Terminal requests can lose their code display at shell cutover.** Merge shell prerequisites early, but switch off the old mount and activate the Approvals card and header badge in one change. Define the badge slot’s navigation callback and shared request state; prove an open request survives cutover and Deny/expiry clears both surfaces. No change to the final card location. |
| M3-X2 | HIGH | M3 umbrella, F10, F11.2 | **Slipped durable Undo/Coming up has contradictory ownership.** Keep one worker owner (F10, even if delivery moves), make F11.2 verification-only, and make live Undo a named prerequisite of the M3 exit. |
| M3-X3 | HIGH | F10, F11.2 | **Release cards have no typed approved continuation.** F10 should project F9’s resolved continuation so F11.2 can distinguish immediate shipment from a team or command start without guessing from the gate title. Prove each case in worker and card fixtures. |
| M3-X4 | HIGH | F6, F11.3 | **A lost Add response cannot always be correlated to its draft.** `resumeRequestId` exists only for a discoverable staged request; a committed or already-swept request can be absent, and other blocked requests can coexist. Specify positive correlation and the safe unknown state. Never clear or resend on an uncorrelated result. Prove lost-before-persist, lost-after-commit, and multiple staged requests. |
| M3-X5 | HIGH | F6, F11.3 | **A lost Send chunk has no defined reconciliation.** Track confirmed, uncertain and unattempted issue numbers separately. Recommend stopping on the first uncertain chunk and refreshing worker state, without treating uncertainty as definite failure or a current label as proof of this send. Prove a lost middle response. |
| M3-X6 | HIGH | F5.6, F11.4 | **Activity has no explicit All projects request semantics.** Define focused, explicit aggregate, and unresolved/no-focus behavior for the feed, including the treatment of legacy events with null project IDs. Assert requests and rendering in each mode. |
| M3-X7 | HIGH | F8, F11.4 | **Aggregate Live by team can merge unrelated teams.** Project-qualify local team, flow and block joins; explicitly state whether built-in presets are shared. Prove two projects with the same relative team path and flow/block IDs render and navigate separately. |
| M3-X8 | HIGH | F11.2, F11.4 | **Compact approvals has incompatible exports and interactions.** Specify one F11.2 export and a separate navigation action that focuses the exact approval without invoking an owner mutation. Make F11.4 integration consume that export, not ship a local duplicate. |
| M3-X9 | MEDIUM | F11.1, F11.4 | **The default-tab handoff has no executable task.** Explicitly assign F11.4 task 5 the `tabs.ts` constant change without modifying shell selection logic. Test Overview as default and Runs when a brief is pending. |
| M3-X10 | MEDIUM | F11.1–F11.4 | **Refresh and navigation hints have no delivery lifecycle.** Define a shell invalidation signal for mounted tab data and persistent badges that respects Inbox coalescing; define one-shot hints that can be repeated without replay on a later manual tab visit. Test Refresh without `changed` and exact Start/Add landing, including focus and pause. |
| M3-X11 | HIGH | F8, F11.5 | **The checks badge has no UI settlement proof.** Drive the same visit from closed/waiting to settled through normal refresh. Assert that the row leaves Factory mode and the open report drops the badge while retaining Closed and historical labels. Name the transition in the live gate. |
| M3-X12 | MEDIUM | M3 lead | **Feature live checks do not prove the same two items reach exit.** Record one owner sign-off per Support and Development item: ID, source, applicable tab transitions and gates, terminal outcome and no CLI. Reuse child evidence only where IDs match. |
| M3-X13 | MEDIUM | F8, F11.1, F11.2, F11.5 | **Prerequisites attach after their first consumers.** Mark F8 typed fixture readiness separately from the live projection; correct F11.5’s “available on main” claim. Gate F11.2 polling/harness work on F11.1’s actual helpers and F11.5’s sidebar board/fixture work on their owners. Replace “same PR” versus “merged first” with one explicit sequence for the row slot. |

Evidence (paths below are relative to `docs/plans/` unless prefixed `src/`):

- **X1:** `M2F7.5-ApprovalRecords.md:243` “Before F11.1, Session also mounts the terminal request card”; `M3F11.1-SidebarShellRuns.md:42,94,215` “ship as stubs” / “old Session and Start files”; `M3F11.2-ApprovalsTab.md:232–233` “F11.1 must be merged.”
- **X2:** `M3-SidebarLive.md:18,30` “the worker half moves here as task 1 of F11.2”; `M3F11.2-ApprovalsTab.md:154–156` “Do not implement a competing fallback.”
- **X3:** `M3F11.2-ApprovalsTab.md:55–56` “only if the approved continuation actually ships”; `M2F10-ApprovalsQueue.md:92–116,139` “F9 resolves the approved target” but no typed outcome on the card.
- **X4:** `M3F11.3-InboxTab.md:37,188` “retains the original durable ID and project”; `M2F6-Intake.md:159–165,177` “Only a persisted incomplete manual open-issue request that can be resumed exposes `resumeRequestId`.”
- **X5:** `M3F11.3-InboxTab.md:41–42,49` “more are sent in chunks and reported once”; `M2F6-Intake.md:113,241` “current label alone preserves uncertainty and emits no user audit.”
- **X6:** `M3F11.4-OverviewTabPause.md:49,60` “feed follow[s] the All projects switch”; `M2F5.6-FactoryContracts.md:31,79` “`EventsQuery` filters by it and by an optional `since`.”
- **X7:** `M3F11.4-OverviewTabPause.md:60,63,99` “oldest matching `running[]` row”; `M2F8-WorkstreamEngine.md:175–179` “`teams`: keyed by the team file path.”
- **X8:** `M3F11.2-ApprovalsTab.md:74,209` “`ApprovalCard({ card, now, compact? })`” / “the first action”; `M3F11.4-OverviewTabPause.md:45,79` “`ApprovalCardCompact`” / “opens Approvals focused on that card id.”
- **X9:** `M3F11.1-SidebarShellRuns.md:62,155` “F11.4 task 5 changes `DEFAULT_TAB` and tests it”; `M3F11.4-OverviewTabPause.md:205–206` lists no `tabs.ts` edit and says “do not change them.”
- **X10:** `M3F11.1-SidebarShellRuns.md:40,86–96` “as well as the shell refresh”; `M3F11.3-InboxTab.md:75` “Coalesce mount, changed, post-write, manual refresh and timer triggers”; `M3F11.4-OverviewTabPause.md:46,51,222` “its title focused” and “reloads the open tab.”
- **X11:** `M3-SidebarLive.md:209` “clears on settlement”; `M2F8-WorkstreamEngine.md:376` “active then closed awaiting checks, settled afterward”; `M3F11.5-RunReportFactoryLine.md:150,159,198` tests static visits, not the transition.
- **X12:** `M3-SidebarLive.md:18,210` “one Support item and one Development item through the factory from the sidebar alone”; `M3F11.3-InboxTab.md:200`, `M3F11.2-ApprovalsTab.md:299`, `M3F11.5-RunReportFactoryLine.md:198` prove separate slices.
- **X13:** `M2F8-WorkstreamEngine.md:258,376` “first commit publishes” versus the live projection task; `M3F11.1-SidebarShellRuns.md:178–182,187,211`; `M3F11.2-ApprovalsTab.md:182–185,233` consumes before the shell prerequisite; `M3F11.5-RunReportFactoryLine.md:20,24,107,114,124,137,158` “merged in the same PR” versus “must be merged first.”

## 2. Per-plan findings

| ID | Severity | Finding and smallest fix |
| --- | --- | --- |
| F11.1-a | HIGH | **Runs tests precede the components being mounted.** Task 4 keeps old screens until task 7, but tasks 5/6 must drive new cards. Have task 4 establish the real composition point, mount each card in its task, and move real-badge assertions to the task that creates the badge. `M3F11.1-SidebarShellRuns.md:188–190,198,206,215`: “render the old Session and Start screens” versus “Compose `StartCard`, `PinnedRun`.” |
| F11.1-b | HIGH | **There is no scope-ready boundary.** Invalidate the previous scope on `workspace.changed`, and suppress new scoped reads until the current focus and saved toggle resolve. Test requests as well as late responses. `M3F11.1-SidebarShellRuns.md:84,96,191` “invalidate in-flight requests”; `src/ui/panel.tsx:51,69` async refresh and `boolean \| null` toggle. |
| F11.1-c | MEDIUM | **The pinned identity is underspecified.** Define the precedence and lifetime of an explicit pin vs focused workspace fallback; distinguish run closure from End and exclude rows by run ID. Prove a new-worktree start before and after focus changes. `M3F11.1-SidebarShellRuns.md:46–50,66` “the new run is pinned”; `src/ui/panel/session.tsx:188–191` selects an eligible lead by terminal ID. |
| F11.2-a | MEDIUM | **Undo claims a partial-failure retry the worker does not promise.** Show the outcome and refresh; only the refreshed `last.undoable` controls whether Undo remains. `M3F11.2-ApprovalsTab.md:91` “if the revoke worked and the reopen failed … Undo stays”; `M2F10-ApprovalsQueue.md:168` “restart completes it once.” |
| F11.3-a | MEDIUM | **Sweep in aggregate scope is ambiguous.** Disable it without a single project; bind Resume to the blocked row’s project as F6 requires and prove it with a different project focused. `M3F11.3-InboxTab.md:44,51` “Add and Import require one project”; `M2F6-Intake.md:169,177,212` “one project per call.” |
| F11.4-a | MEDIUM | **A hung section can prevent independent rendering.** Use independent section results and retries, not an aggregate-settlement barrier. Test one pending or failed read beside healthy results. `M3F11.4-OverviewTabPause.md:50,117–120,207` “Each section loads and fails alone (`Promise.allSettled`)” versus “Load … independently.” |
| F11.5-a | MEDIUM | **The merged list can hide a newer checks run at the limit.** Merge by descending `(createdAt, id)` before truncating; prove a closed checks row displaces an older active row and the count remains correct after excluding the pin. `M3F11.5-RunReportFactoryLine.md:71` “show at most 50”; `src/worker/runs-list.ts:148–153` supplies the existing ordering. |

## 3. Hand-offs

| From → To | Status | What is covered / what remains |
| --- | --- | --- |
| M2 F5.6/F6/F7/F9 → F11.3/F11.4 | Partial | Typed read/route/pause owners named; resolve aggregate activity and uncertain writes. If F6 hardening moves to M2.5, it remains a live acceptance dependency (`M2-FirstItemShips.md:309`). |
| M2 F7.5/F9/F10 → F11.1/F11.2/F11.4 | Partial | Owner registry, eight actions, counts, scoped target lookup and separate fixture families are assigned. Resolve X1–X3; make exact non-Approve challenge data a live gate even if F7.5/F10 hardening slips to M2.5. |
| M2 F8/F10 → F11.1/F11.4/F11.5 | Partial | Historical labels, current-visit query and `taken-over` have producers; resolve aggregate team identity and check settlement. Archived presentation remains unchanged in M3. |
| F11.1/F11.2 → M4 F12.1/F12.3/F12.4/F14.1 | Covered with follow-ups | Opener activation waits for a ready tab; item/path and run-ID worktree openers are distinct; either Teams/History retirement order removes More on the last removal. Align F12.4 Acceptance 10 with its task 12: More has Teams only **if** Teams still exists. |
| F11.2–F11.5 → M4 F12/F13 | Partial | Reuse, report navigation and owner-boundary rules have consumers; named M4 follow-ups below. |

## 4. Design coverage

| ID | Severity | Finding and fix |
| --- | --- | --- |
| M3-X14 | MEDIUM | **No shared final header reference exercises combined state.** F11.1 strips the controls from all boards, while F11.2 draws the grant badge on Approvals and F11.4 draws Pause on Overview. Reference one shared shipping header and add a 400 px non-Overview fixture with More, the grant badge and pause banner together. `M3F11.1-SidebarShellRuns.md:222–225`; `M3F11.2-ApprovalsTab.md:232,248`; `M3F11.4-OverviewTabPause.md:41,229–232`. |

The individual sidebar surfaces specify 400/480/560 px harness widths. Preserve the separate F21 design-only fixture and list deferred Jev content in the hidden note, not in shipping-reference UI.

## 5. Fixes for M4 plans

| ID | Severity | Owner | Finding and fix |
| --- | --- | --- | --- |
| M3-X15 | HIGH | F12.6 | **Board Approvals asks to render the code from a verified-sidebar-only read.** Keep the code and Deny on sidebar Approvals; give the board only a non-secret handoff and assert it never reads or renders a code. `M4F12.6-BoardInboxApprovals.md:41` “the grant code card above it”; `M2F7.5-ApprovalRecords.md:110` “Code from the verified panel only.” |
| M3-X16 | HIGH | F12.1 | **Owner handoff has a rule but no production task for context or scope.** Assign the authenticated registry change if S1 A1 and owner approval both pass. Otherwise assign the non-mutating handoff, with verified project/target context where an equivalent exists; mark unmatched controls unavailable. `M4F12.1-BoardShell.md:55,223–226,301`; `M2F7.5-ApprovalRecords.md:209`; `M3F11.4-OverviewTabPause.md:60` “focused project only.” |
| M3-X17 | HIGH | F12.3 | **Standalone report links can open the focused project rather than the run’s project.** Resolve the report run’s project from trusted data and pass it to the existing opener. Test project A focused with a project B report. `M4F12.3-RunsTab.md:51` “`api.openBoard({ route })`”; `M4F12.1-BoardShell.md:43` “`api.openBoard({ route?, projectId? })`”; `M3F11.1-SidebarShellRuns.md:213` includes sibling-project rows. |
| M3-X18 | MEDIUM | F12.6, F13.1 | **Two sidebar links lack delivery or disagree with the umbrella.** Assign the ready-gated sidebar See all link separately from the board’s in-place expansion; align the Workstreams destination list with the F13.1 plan. `M4F12.1-BoardShell.md:70`; `M4F12.6-BoardInboxApprovals.md:42`; `M4-FullBoard.md:37`; `M4F13.1-WorkstreamsDisplay.md:257` “No link on approval cards.” |

## 6. Decisions needed

No settled decision needs reopening. One implementation choice for X4: **recommended** pre-dispatch project-scoped attempt identity with durable outcome lookup, which can settle both committed and staged attempts after lost responses. A narrower alternative is explicit user-selected Resume for discoverable staged requests, while other outcomes remain unknown with no automatic resubmit. The narrower option cannot satisfy the current unconditional recovery assertion without clarifying its scope.

## 7. Contract sheet

| Contract | Defined by | Consumers / invariant |
| --- | --- | --- |
| `PanelScope`, `selectorOf`, `TabProps`, `GoToHint`, `UseTabBadge`, `DEFAULT_TAB`, `usePolled` | F11.1 | F11.2–F11.5; no scoped reads before valid scope, explicit invalidation/hint delivery |
| `useFactoryHeader(projectId)` | Shell placement F11.1; implementation F11.4 | One focused-project status/mutation owner for text, action, banner and refresh |
| `grant-badge.tsx`, `TerminalRequestCard`, `pendingGrants`, `OwnerApi` | Slots F11.1; mount F11.2; card, registry and code contract F7.5 | Code only in verified sidebar Approvals; header reports presence, never code |
| `open-factory.tsx`, `openBoard` | Empty F11.1 slot; F12.1 implementation | Ready board tab before sidebar activation; report links pass the run project |
| `api.approvals`, `ApprovalCard`, counts, `actionableOnly`, `cardId`, `factorySummary` | F10 | F11.2/F11.4; filter and target before limit without changing count; add typed continuation for X3 |
| Compact approval card and kind map | F11.2 | F11.4; align export and navigation/action behavior |
| `intakeStatus`, `intakePending`, `intakeAdd`, `intakeResume`, `intakeIssues`, `intakeSend`, `intakeSweep`, `routeTargets` | F6/F7 | F11.3; one scope-keyed pending read, blocked outside count, single-project mutations |
| `factoryStatus`, `pause`, `resume`, `factory.pausedReason.*` | Worker F9/F6; shared UI strings F11.3/F11.4 | Header targets focused project; Resume uses owner authority |
| `api.workstreams`, `WorkstreamsView`; `api.events`, `EventsQuery` | F8; F5/F5.6 | F11.4; aggregate team identity and activity scope need explicit rules |
| `RunListQuery.endedAfter`, `RunFactory`, `waitingOn`, `FactoryRowMeta` | F11.1; F8; F8; F11.5 | Active-only Runs badge; merge closed current-visit checks into Factory mode only |
| `EndReason.taken-over`, `runEnd.reason.taken-over` | F10; text F11.5 | F11.1/F11.2/F11.5; one label; F12.3 owns its later `stopped` addition |
| `openSidebar`, `dev/make-fixtures.ts`, `dev/fake-orca.js`, `tests/ui/harness.ts` | F11.1 base, feature-specific datasets | One opener/fixed clock; one scoped approvals dataset across Overview → Approvals proof |
| `kit.tsx`, `styles.css`, `strings.ts`, canvas/`sfHidden`, tracked `dist/` | Shell base and feature-owned additions | Own shared keys/slots once; sequence canvas edits; regenerate bundles after merges |
