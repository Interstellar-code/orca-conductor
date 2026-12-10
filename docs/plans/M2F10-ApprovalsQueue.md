# M2 F10: Unified Approvals queue
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: One worker API and CLI serve the whole Approvals queue the design draws: brief, plan gate, release gate, escalation, decision and route cards, oldest first, each with the fields, waiting time and links of its card, plus the plans team leads approve inside runs.
G2: The queue follows the focused project and honours All projects; visible filter counts and actionable Waiting on you counts use one consistent computation.
G3: Card actions fail honestly and are revision-bound and refused when stale. New actions use F7.5's panel-channel owner boundary and panel-only registration; legacy non-factory `confirm` remains unchanged.
G4: The owner's last gate action can be undone until the next block starts, and not after (the design's "apLastMsg · Undo"): a Plan approval Approve grants an F7.5 `plan` record that Build's start consumes, so the window has a real end.
G5: "Coming up" lists the items that will reach the owner later, computed from the flow ahead of each item, with the stage they reach the owner after and the team's progress.
G6: M3 can build the Approvals tab and sidebar tab against a published, typed fixture set that the worker is tested to reproduce.
G7: `api.factorySummary` serves the header strip counts (Intake, Automations with their last run, In flight, Shipped this week, Escalations) that umbrella 3.1 assigns to F10.

## Overview

Roadmap context: F10, milestone M2 (Dec 15–16). Part of [M2: First item ships](./M2-FirstItemShips.md), section 4 F10 and section 3.5 (all rows), section 3.1 ("Waiting on you" count) and section 3.7 (the events the actions write). Depends on F5.6 (the single source of shared names: item `flow`, the event action table, the selector, the rework rule), F7.5 (approval records and the [shared approval contract](./shared-approval-contract.md) as amended in the same PR with the `gate` and `brief` kinds and worker-held stage briefs: grant, single use, fail closed, revocation; the panel-only `approval-grants.ts`), F8 (the workstream engine: items, blocks, runs linked to item and stage, the flow graph) and F9 (gates, rework limit, escalation, the "why" text). Unblocks F11 (M3: the Approvals tab and sidebar tab UI), F21 (M6: UI check cards and evidence) and F22 (M6: Jev advice and "Decided by Jev"). Both presets stop at the Release gate (umbrella decision 4), so F10 is what makes the Release gate a card Rohit can act on. Stage starts need no card: the engine starts each stage from a worker-held brief (F5.6, Stage starts and approval records), so the owner appears only at gates, one-off briefs, decisions, routes and escalations.

Owns rows (umbrella section 3.5): one queue oldest first with filters All, Plans, UI, Escalations; card kinds (brief, plan gate, escalation, release gate, decision, route; the UI check kind is typed but F21 fills it); each card's fields and links; actions Approve, Send back, Take over, Retry (Retry on another model is F16; M2 retries on the same model); undo of the owner's last action; "Coming up"; right column of member plans; the "Waiting on you" count and the header strip counts (`api.factorySummary`) of the umbrella's section 3.1. It consumes, and does not own, "Retry past the limit" and the why text (F9), the approval records (F7.5) and "Decided by Jev" (F22).

Today the queue is scattered. A brief waiting for confirmation is a `PendingBrief` on a `LeadSession` (`src/worker/store.ts:34`, `src/shared/collab.ts:1134`) that the panel confirms with `api.confirmBrief` (`src/worker/api.ts:412`) and the CLI with `orca-conductor confirm` (`src/worker/client.ts:501`). A member plan waits as `BoardTask.plan` with `status: "pending"` (`src/shared/collab.ts:115`, `pendingPlans` at `:903`) and only the team lead approves it through `agent-team tasks` (`reviewPlan`, `:895`); the owner never does. Gates, escalations and items arrive with F8 and F9. F10 adds no new decision logic: it reads these sources, projects them into one card list, and routes each action to the owner of that transition (F7.5 grant, F9 gate transition, F8 decision input, F7 `routeItem`, the existing brief confirmation, the run store). Names come from F5.6: `WorkItem.flow` (`awaiting`, `tries`, `extraRounds`, `takenOver`), its event action table, the project selector `{ projectId?, workspacePath? }` plus `allProjects`, and the rework rule. Where F8 and F9 have not yet published their module names, this plan names the seam it needs and lists it in Open Questions.

Screens (design boards, read in detail):

1. `docs/designs/project/Factory.dc.html`, Approvals tab. Heading "Approvals": "Everything waiting on a decision, across all runs: the factory's gates for you on the left, the plans team leads approve inside their runs on the right. Waiting on you counts plan gates, UI checks and escalations; the header and Overview show the same count." Stat tiles: "Waiting on you", "Waiting on a team lead", "Escalated" ("Escalated, part of the N above"), "Approved today: 1 by you, 3 by team leads". Left column "Waiting on you · N", the undo bar (`apLastMsg` and "Undo", for example "You approved the plan for #53. Build starts it after #36."), the empty state "Nothing waiting on you / New plan gates, UI checks and escalations show up here, oldest first.", the cards, "Decided by Jev · showing 2 of 29" (F22, not here), "Coming up · 1 / See all →". Right column "Plans the team lead approves, not you": a "Pick a run" selector, per-run tiles "Waiting for the team lead", "Sent back", "Approved", plan rows (task id and title, status, member, "Updated 2 min ago", the plan text, "Team lead" verdict text), empty state "No plans waiting in this run / Plan approval is off for its team, or every plan has its verdict."
2. `docs/designs/project/SidebarApprovals.dc.html`. Header line "4 waiting · oldest 2 h", filter pills All, Plans, UI, Escalations, the tab badge "Approvals 4", cards "Brief to confirm · ad-hoc run · web" (buttons "Confirm and start", "Open"), "Plan approval · Development › Build" (Approve, Send back, Open), "UI check · Development › UI check" (three screenshots, Approve, Send back, Open), "Escalation · Development › Test" (Retry, Take over, Open), "Decided by Jev today · 5" (F22).

## Requirements

1. `api.approvals(query)` returns one `ApprovalsView` (types in `src/shared/views.ts`): the filtered, oldest-first card list, the counts, the last action, Coming up and the member plans. `orca-conductor approvals` prints it, and `--json` prints the same object. Owns rows: one queue, card kinds, filters. Reads only: no action is on `createApi` (Requirement 10).
2. M2 serves `brief`, `plan-gate`, `release-gate`, `generic-gate`, `escalation`, `decision` and `route`. Plan purpose maps to plan, release alone to release, and review or absent purpose to generic. A rejected Build continuation is recoverable only after F8/F9 invalidate that exact launch and open a fresh waiting Plan visit with current reviewed provenance, or take bounded rework if provenance is invalid. `ui-check` is typed but deferred to F21.
3. Each card carries what the design shows: kind, a "where" line (`Development › Build`, or `ad-hoc run · web` for a one-off brief), the item (`#142 Dark mode toggle · T4`), `since` and `waitingSeconds` ("waiting 2 h"), a one-sentence "what happened" summary, kind-specific detail (brief: goal, acceptance count, roles, task count; plan gate: plan path, digest, review state; escalation: reason, round and limit, the last finding; decision: the question and its decision point; route: the code and the workstream and block choices), the run, links, actions, and a reserved `advice` that is null in M2 (Jev advice is F22). Gate cards, including gate-timeout escalations, project F9's resolved approved continuation as the typed outcome below; the UI never guesses it from the title.
4. Links per card are typed and opened by `api.openApprovalLink({ cardId, revision, kind, projectId?, workspacePath?, allProjects? })`: Open plan, Open run, Open run report, Open lead and Open item. The worker resolves the card within the selected scope, checks its current revision and advertised link, then derives the target from its current source; it never accepts a path or target from the frame. Return distinct stale, gone, unsupported and host-failed results.
5. Oldest first by `since`, ties by card id. The header text "N waiting · oldest 2 h" comes from `counts.waitingOnYou` and `counts.oldestSince`.
6. Use one actionable predicate: a card has an enabled owner mutation, not merely an Open link. `waitingOnYou`, `oldestSince` and actionable breakdowns use it; visible `byKind` and `byFilter` count all cards, including Open-only escalations.
7. Filters: `all`; `plans` includes brief, all gate kinds, decision and route; `ui` = ui-check; `escalations` = escalation. Filtering changes cards only.
8. Project scope is F5.6's selector: `projectId`, `workspacePath` (mapped to its project) or `allProjects: true`. With none of them, use the focused project and the saved All projects switch, as `api.state` and `panelScope` do (`src/worker/api.ts:242`, `:480`). No focused project and no switch gives an empty view with `scope.reason: "no-focused-project"`, not an error. A card belongs to the project of its item (F5.6 project id) or its lead (`LeadSession.projectId`).
9. Actions carry card id and revision and run only through F7.5's owner registry (panel channel or panel-shown code). Send back requires a note and is omitted and refused before mutation if no `changes` edge exists. Retry applies to rework-limit and command-stopped; stage-time offers Take over only. Route actions compare the expected waiting revision under F7's mutation lock.
10. Owner actions are registered only through F7.5's registry and accept only the panel channel of F7.5 Decision 3 (`caller.contributionId` is Conductor's panel contribution) or a CLI redemption of a code that channel showed; never self-asserted JSON, shell or route identity, and never the socket. Legacy non-factory `confirmBrief` remains unchanged. Plan approvals, including timeout escalations, bind the exact visit and displayed reviewed provenance; only non-Plan purposes use visit-scoped gate records.
11. Take over stops the run, gives the owner the run's worktree path, sets `flow.takenOver` so the engine never restarts the item, and never touches the files in it (see Design, Take over). Retry on another model is not served in M2; the card carries `retryModel` as a label only.
12. Undo of a gate Approve or Send back reopens a fresh visit only before the next block starts. Serialize reopen with start and cancel any held continuation. Plan undo revokes its unconsumed grant; Send back has no grant; optional Release passage already consumed its grant, which remains immutable audit history and is never revoked. The fresh visit needs a new grant. Terminal shipping is final; only the last action is undoable.
13. "Coming up": items not yet waiting on the owner that will reach an approval gate later, each with the gate's name, the item, "Reaches you after <stage>", and the live run's progress ("plan-build is at 4 of 11 tasks"), nearest first; the response has `total` so "See all →" and "Coming up · 1" work. Computed from the flow ahead of each item's current block. F10 remains the sole worker owner of Coming up and durable Undo if delivery moves to M2.5; F11.2 verifies and consumes them, and live Undo is an M3 exit prerequisite.
14. Member plans (right column, existing data): for every live run with plan approval on, the plans and their verdicts as read-only rows; `waitingOnLeads` counts the pending ones. They are never owner cards and never count in `waitingOnYou`.
15. `approvedToday` counts approval events, not current verdicts. F10 owns F5.6-compatible durable `team` / `plan-approved` events with runId and projectId, once per approved member plan revision and never for rejection. The production `agent-team tasks` accepted `reviewPlan` branch commits a stable vote intent in the same `Store.mutate` as the vote; drain its appendOnce outbox after unlocking and recover it even after closure or plan replacement. Query selected projects in the local calendar-day window including ended runs. Do not invent legacy events.
16. Every successful or refused action keeps transport, worker and host failures distinct (a typed error code for each), and writes the `you` events of F5.6's action table: `brief-confirmed`, `gate-approved`, `gate-sent-back`, `retried`, `taken-over`, `undone` (gate events themselves are F9's; `decided` and `routed` are F8's and F7's).
17. `orca-conductor approvals` lists and shows with `--json` (reads over the socket) and covers every action as a code-gated command through F7.5's flow: the worker opens a request, the panel shows a code, the owner types it at the TTY prompt (list, show, approve, send-back, retry, take-over, undo, answer, route); the existing `confirm` keeps working. Without a TTY the action commands refuse.
18. M3 gets typed M2 worker fixtures, reproduced exactly from fake sources, and separate full design examples including deferred UI-check cards; do not claim the M2 worker produces those examples.
19. The action handlers live in F7.5's `src/worker/approval-grants.ts` (registered with `orca.panels.handle` only); their logic lives in `src/worker/approval-actions.ts`. A test asserts that no grant name appears in the object `createApi` returns or in `ClientDeps`.
20. `api.factorySummary(selector)` returns the header strip counts: Intake, Automations, In flight, Shipped this week, Escalations, plus the Waiting on you count, for the focused project or `allProjects`; `orca-conductor factory summary` prints it. Intake automation last runs use project-qualified `sweep-ran` events. Stage hand-off appears only in F8's supported installed set and uses the newest project-qualified `handoff-fired`; unsupported or not-installed projects omit it.

## Decisions

1. Count every actionable owner card, including briefs, release gates, decisions and routes, but exclude Open-only cards from Waiting on you; keep visible card and filter counts distinct. F11 updates the header and sidebar text. (applies to: 1, 5)
2. A gate timeout is one escalation card retaining gate actions and exact visit; for Plan purpose its revision also includes displayed reviewed provenance. Other escalation reasons remain F9 and F5.6 `awaiting.code` names. (applies to: 5, 6)
3. Card ids identify the source: `brief:<leadTerminalId>`, `gate:<itemId>:<blockId>:<visitAt>`, `escalation:<itemId>:<awaitingAt>`, `decision:<itemId>:<awaitingAt>`, `route:<itemId>:<awaitingAt>`. Revision binds Plan visit and reviewed provenance, including timeout cards; other gates use visit, briefs use `at`, and remaining cards use `flow.awaiting.at`. (applies to: 1, 6)
4. Filter mapping: Release gate, decision and route cards sit under Plans, since the design has no filter for them (Open Question Q5). (applies to: 1)
5. Undo scope (umbrella decision 9: "until the next block starts, then they are final"). Undoable: Plan approval Approve until Build starts, Release approval targeting a team stage with `gates.runReleaseStage` true until that stage starts, and gate Send back until the previous stage's next try starts. Not undoable: Confirm and start, Retry, Take over, answering a decision or picking a route once the engine acts, and terminal shipping. Other approved edges follow F9's actual next-block boundary. (applies to: 6)
6. The committed intent owner assigns a durable globally comparable monotonic journal sequence under serialized commit authority to every action record or invalidation. `last.json` is only a mode 0600 materialized view: serialize its compare-and-replace and reject older sequence values. Recovery rebuilds latest committed authority before actionable work; Undo checks that authority under the transition lock, never the mirror alone. (applies to: 4, 6)
7. Take over validates the waiting revision and durably commits the stop marker and run, lead, terminal, workspace and worktree cleanup identities under the engine transition lock before publishing run closure. Cleanup is resumable and failures explicit; return workspace id and worktree path without touching files. F8 skips the marked item. (applies to: 7)
8. Retry is authenticated through F9 and handed to F8, sole owner of the accepted mutation and one-start allowance. A held retry keeps its exact continuation until its single start; stage-time Retry is refused.
9. Member plans stay read-only. `agent-team tasks` is the only place a plan is approved today, and the contract says team leads decide those; F10 does not give the owner an approve button for them (the design says "Plans the team lead approves, not you"). (applies to: 5)
10. Pure queue logic goes in `src/shared/approvals.ts` and `src/shared/coming-up.ts`; the worker builds views in `src/worker/approval-queue.ts`. F7.5 alone owns `src/worker/approvals.ts` and `tests/approvals.test.ts`.
11. Project filtering reuses the existing resolution (`resolveProjects`, `panelScope` in `src/worker/api.ts`); the focused-project lookup in `state()` is extracted so both use it. (applies to: 8)
12. Path convention: the umbrella plan names `.agents/...`; main moved to `.conductor/` (`.conductor/teams/`, `.conductor/factory.json`, `.conductor/workstreams/<name>.flow.json`, `.conductor/runs/`; README "Project files: `.conductor/`"). This plan uses `.conductor/` throughout. (applies to: 1)
13. F10 dispatches the authenticated Release decision and exact grant to F9; it does not choose the continuation. Only a Release-purpose gate whose approved target is a team stage may shortcut to shipped when `gates.runReleaseStage` is false; when true Development's approved Release team stage starts. Support follows its normal approved End traversal; custom command and End targets follow their graph regardless of the switch. No default Release stage autonomously publishes, tags or pushes. The non-Plan gate record is scoped to the exact visit. (applies to: 5, 10)
14. Decisions and routes (X8): F10 adds card kinds `decision` (actions Answer yes and Answer no, which feed F8's input `decision` by `owner`) and `route` (a pick that calls F7 `routeItem` with actor `user`). A run-mode command that hits "Stop and tell me" (`command-stopped`) is an `escalation` card whose action is Retry. M2 does not support lead-decided decision blocks: the "team lead decides" fallback applies to stage exit checks only, and neither preset uses it for a decision, so no `agent-team decide` command exists. (applies to: 5, 10)
15. Stage briefs are worker-held, not cards. Preserve legacy non-factory `confirmBrief` and socket `confirm` unchanged for legacy use only. The new `confirmBriefCard` card action first verifies F7.5 owner authority, then in one locked mutation checks the expected current brief revision and non-factory predicate, saves confirmation and its `brief-confirmed` intent. It does not mint or consume a brief grant. Report saved, notified and actually started separately; notification failure is not a started run. CLI `approvals approve` on a brief dispatches this same action through the verified challenge. (applies to: 10)
16. The owner boundary is F7.5 Decision 3's panel channel (owner decision 2026-12-09: Orca offers no host-authenticated owner signal, M2S0). CLI challenges bind the immutable normalized full action payload, including operation ID, target, visit, revision and parameters; `owner-action-request` stores it and `owner-action-redeem` accepts only request ID and code outside generic action dispatch, with no pending-code read. (applies to: 10)
17. "Coming up" follows forward graph direction, not link names (F10-c): Support's UI branch is a forward `no` link from Route, so the walk takes every outgoing link that is not a back-edge. (applies to: 3)

## Design

### Card and view types (applies to: 1)

New types in `src/shared/views.ts`, next to `RunListQuery` and `WorkItemSummary`:

```ts
export type ApprovalKind = "brief" | "plan-gate" | "release-gate" | "generic-gate" | "ui-check" | "escalation" | "decision" | "route";
export type ApprovalFilter = "all" | "plans" | "ui" | "escalations";
/** F5.6 `awaiting.code` values of kind escalation. */
export type EscalationReason = "rework-limit" | "gate-timeout" | "stage-time" | "lead-never-started" | "flow-problems" | "command-stopped" | "handoff-capacity-cycle";

export interface ApprovalsQuery { filter?: ApprovalFilter; projectId?: string; workspacePath?: string; allProjects?: boolean; limit?: number /* 1..200, default 50 */; comingUpLimit?: number /* default 5 */; actionableOnly?: boolean; cardId?: string }  // F5.6 selector
export interface ApprovalLink { kind: "plan" | "run" | "run-report" | "lead" | "item"; label: string /* "Open plan" | "Open run" | "Open run report" | "Open" */ }
export interface ApprovalAction { name: "confirm-brief" | "approve" | "send-back" | "retry" | "take-over" | "answer-yes" | "answer-no" | "route"; label: string; enabled: boolean; why: string | null; needsNote: boolean }
/** F9's resolved outcome for approving this exact waiting gate visit. */
export type ApprovalContinuation =
  | { kind: "ship" }
  | { kind: "team"; workstream: string; block: string; label: string }
  | { kind: "command"; workstream: string; block: string; label: string }
  | { kind: "end"; workstream: string; block: string; label: string };


export interface ApprovalCard {
  id: string;
  kind: ApprovalKind;
  revision: string;
  project: { id: string | null; name: string | null; path: string | null };
  /** "Development › Build"; "ad-hoc run · web" for a brief with no workstream. */
  where: { workstream: string | null; stage: string | null; text: string };
  item: { id: string; label: string; title: string } | null;
  title: string;                 // "#142 Dark mode toggle · T4"
  since: string;                 // ISO; the sort key
  waitingSeconds: number;
  summary: string;               // what happened (F9 why text for gates and escalations)
  brief: { goal: string; acceptance: number; roles: string[]; tasks: number } | null;
  plan: { path: string; digest: string; phase: number | null; review: string | null } | null;
  continuation: ApprovalContinuation | null; // resolved approved outcome for gate and gate-timeout cards only
  escalation: { reason: EscalationReason; round: number; retry: RetryStateView | null /* F9's type, one shape for both plans */; lastFinding: string | null } | null;
  decision: { point: string | null; question: string } | null;   // decision card
  route: { code: string; choices: { workstream: string; block: string | null; label: string }[] } | null;   // route card
  evidence: { items: { id: string; label: string; step: number | null; failed: boolean; check: string | null }[]; total: number; recording: { id: string; seconds: number } | null; source: string; failedStep: number | null } | null;   // M2 serves null; F21 fills it (images only in `items`); design examples carry three labels
  advice: { point: string; answer: string; score: number | null; text: string; note: string | null } | null;   // M2 serves null; F22 fills it; no second undo rule here, Jev's 24 h undo is F22.3's
  run: { id: string; leadAgentId: string; team: string | null; round: number; rounds: number; progress: { done: number; total: number } } | null;
  worktreePath: string | null;   // shown by Take over
  links: ApprovalLink[];
  actions: ApprovalAction[];
  retryModel: string | null;     // label only: "Claude · Opus 5.5"
}

export interface ApprovalCounts { waitingOnYou: number; byKind: Record<ApprovalKind, number>; byFilter: Record<ApprovalFilter, number>; actionableByKind: Record<ApprovalKind, number>; actionableByFilter: Record<ApprovalFilter, number>; escalated: number; waitingOnLeads: number; oldestSince: string | null; approvedToday: { byYou: number; byLeads: number } }
export interface ApprovalLast { actionId: string; cardId: string; message: string; at: string; undoable: boolean; undoUntil: "next-block-start" | null; worktreePath?: string; workspaceId?: string }
export interface ComingUpEntry { item: { id: string; label: string; title: string }; gate: string; gateKind: "plan-gate" | "release-gate" | "generic-gate" | "ui-check"; after: string | null; hops: number; uncertain: boolean; run: { id: string; team: string | null; progress: { done: number; total: number } } | null }
export interface MemberPlanRow { taskId: string; title: string; role: string | null; member: string | null; status: "pending" | "approved" | "rejected"; text: string; verdict: string; delivered: boolean; updatedAt: string }
export interface MemberPlanRun { runId: string; title: string; team: string | null; item: { id: string; label: string } | null; counts: { waiting: number; sentBack: number; approved: number }; plans: MemberPlanRow[] }
export interface ApprovalsView { scope: { projectId: string | null; allProjects: boolean; reason: "no-focused-project" | null }; filter: ApprovalFilter; cards: ApprovalCard[]; counts: ApprovalCounts; last: ApprovalLast | null; comingUp: { entries: ComingUpEntry[]; total: number }; memberPlans: MemberPlanRun[]; problems: string[]; at: string }
export type ApprovalError = "stale" | "gone" | "note-required" | "unsupported" | "not-owner" | "final" | "grant-failed" | "host-failed" | "failed";
export type AutomationName = "Intake sweep" | "GitHub label trigger" | "Stage hand-off" | "Stall watch" | "Daily digest";   // F6 and F8 spec names; M5 adds the last two as worker-owned rows enabled from `factory.json` (M2 emits none)
export interface FactorySummary { scope: ApprovalsView["scope"]; intake: number; automations: { name: AutomationName; enabled: boolean; lastRunAt: string | null; nextAt: string | null /* from F6's sweep interval reader when applicable */; state: "ran" | "skipped" | "error" | "never"; reason: string | null; detail: string | null /* automation-specific event detail */ }[]; inFlight: number; shippedThisWeek: number; escalations: number; waitingOnYou: number; at: string }
export type ApprovalResult = { ok: true; message: string; last: ApprovalLast | null; worktreePath?: string; workspaceId?: string; cleanupFailures?: string[]; briefConfirmation?: { saved: boolean; notified: boolean; started: boolean } } | { ok: false; error: ApprovalError; message: string };
```

`RetryStateView` is defined once by F9 in `src/shared/views.ts` (`{ limit, extra, used, nextRound, pastLimit }`, F9 Design); F10 reuses it so the card and the run header read the same numbers. Card actions and links come from one exported table, `CARD_ACTIONS` in `src/shared/approvals-view.ts`, keyed by card kind and escalation reason; a later plan adds an entry (M4 F12.6 adds "Open in Workstreams" to `flow-problems`) without editing F11.2's card map. Added for M6: F21.3 adds `CARD_ACTIONS["ui-check"]` ("Pass it", "Send back to the team"), exempt from the changes-edge rule above; M2 adds no entry.

`worktreePath`, `retryModel`, `decision` and `route` are the only fields beyond what the boards draw (the last two are the new card kinds of Decision 14): Take over says it "gives you its worktree", and Retry's label is "Retry on Opus 5.5" in the design.

### Sources and what each card reads (applies to: 5)

| Card | Source | Notes |
| --- | --- | --- |
| `brief` | `store.leads()` with `brief` set and not `confirmedBy`, lead not ended | Only the one-off brief; the new card action uses Decision 15's conditional mutation and explicit notification/start results. Legacy `confirm` remains separate. |
| `plan-gate`, `release-gate`, `generic-gate` | F9 waiting gate visit | Recovery first creates a fresh Plan visit with valid current reviewed provenance; project F9's resolved approved outcome under Decision 13 into `continuation`, including immediate `ship` versus actual team, command or End destination. All offer Approve; offer Send back only when a changes edge exists. |
| `escalation` | Items with `flow.awaiting.kind: "escalation"` and their last run | `rework-limit` and `command-stopped` offer Retry and Take over; `stage-time`, `lead-never-started` and `handoff-capacity-cycle` offer Take over; `flow-problems` only Open item; `gate-timeout` projects the same resolved continuation and offers gate Approve and Send back only if a changes edge exists. The capacity-cycle card must ship with the detector if that hardening lands later. |
| `decision` | Items with `flow.awaiting.kind: "decision"` (code `decision-sent-to-you`) | The question and the decision point from F8; actions Answer yes and Answer no (F8 input `decision`, by `owner`). |
| `route` | Items with `flow.awaiting.kind: "route"` (codes `no-rule`, `no-project`, `unknown-workstream`, `invalid-flow`, `unknown-block`) | The code's text and the workstream and block choices from F7's flow index; action Pick a route (F7 `routeItem`, actor `user`). Replaces the old `no-route` escalation. |
| member plans | `Run.tasks[].plan` of live runs with `planApproval` | Read-only; never in `cards`. |

`since` for gates is the gate visit's `at` (`WorkItemVisit.at`, `src/shared/work-items.ts:33`, `currentVisit` at `:216`), and for escalations, decisions and routes `flow.awaiting.at`; for a member plan it is `BoardTask.updatedAt`. A card whose source can't be read for a reason other than "absent" is reported in `view.problems` rather than dropped silently (see Risks).

### Counts and filters (applies to: 1)

One pure `summarize(cards, memberPlans, approvedToday)` computes both visible counts (`byKind`, `byFilter`, escalations) and actionable counts using Requirement 6; `waitingOnYou` and `oldestSince` use actionable cards only, independently of filtering. The sidebar uses those actionable values. Approved today counts durable approval events by owner and team leads in the selected projects' local calendar-day window, including ended runs; rejection and resubmission do not erase or create approval events.

`actionableOnly: true` selects the same cards used by `waitingOnYou`; `cardId` selects a current card in the requested scope. Apply both selectors after scope resolution and before the limit, without changing `counts`. The Overview uses the first three actionable cards; a deep link uses `filter: "all", cardId` if that card is off-page. A stale card or a card outside the current scope returns no card, never a cross-project lookup.

### Actions (applies to: 6)

The handlers `confirmBriefCard`, `approveCard`, `sendBackCard`, `retryCard`, `takeOverCard`, `answerDecision`, `routeCard` and `undoLast` are registered panel-only by F7.5 (Decision 16); each runs, per card kind:

1. Accept the call only through F7.5's registry (panel channel or redeemed code); refuse any other caller. Re-read the card and check revision, supported action and nonblank Send back note. Legacy non-factory confirm remains separate.
2. `confirmBriefCard` performs Decision 15's locked non-factory revision check and mutation, with separate saved, notified and started results; it neither mints nor consumes a brief grant.
3. Gate Approve resolves purpose even on timeout. A Plan card and pending request bind exact item, block, visit and displayed reviewed provenance; recheck all under the grant/decision boundary. Persist the authenticated operation-to-grant binding before issuing the grant, recover only that exact binding and pass both operation ID and approvalId to F9 consumption. Crash and same-operation replay recover idempotently; orphan grants and sibling fallback are forbidden. A changed digest on the same timed-out visit is stale and cannot grant or advance. Only non-Plan purposes use visit-scoped gate grants; F9 decides continuation under Decision 13.
4. Send back passes expected visit, authenticated owner decision operation ID and note to F9 without a grant. If no changes edge exists, omit and refuse it before any mutation. Its durable operation intent and audit outbox replay exactly once.
5. Retry passes the preserved rework or command continuation to F8 through F9. Refuse stage-time Retry without mutation.
6. Take over commits its stop marker and cleanup identities before run closure; return both workspaceId and worktreePath and explicit cleanup failures.
7. Answer uses F8; route passes F7's guarded owner route its authenticated authority, expected waiting revision and exact normalized destination and operation ID under the mutation lock. Plain-socket pick-target and `--auto` cannot decide an owner-route wait.
8. Each durable owner intent includes its globally comparable committed sequence and last-action record or invalidation. A serialized compare-and-replace mirror cannot overwrite a newer sequence, even if an older post-lock write arrives late. Recovery restores latest authority and stable-ID audit before actionable ticks or grants.

### Undo (applies to: 6)

`undoLast({ actionId })` validates latest committed journal authority inside the transition lock, not `last.json`, and serializes F9 reopen against actual next-block start. Before start cancel a held continuation and open a fresh visit; revoke only an unconsumed Plan grant. Send back minted none and an optional Release grant remains immutable history. Commit the recoverable transition and audit outbox before mirroring; restart completes it once. After start or terminal shipping return `final`. Return the actual result on partial failure; the refreshed `last.undoable`, not a UI assumption about retry, alone controls a subsequent Undo.

### Take over (applies to: 7)

Take over goes through one exported function, `endRunByOwner(runId, { reason: "taken-over" })` in `src/worker/approval-actions.ts`, which M4 F12.3's Stop reuses with `reason: "stopped"`; M6 adds the reason `jev-undone` (additive; M2 never passes it). It keeps `flow.workstream`, `flow.block`, `flow.seq` and the open visit unchanged, so M4's Return to factory can re-enter the block; `flow.takenOver` is the only marker. Under the engine transition lock, validate the waiting revision and commit `flow.takenOver`, status `needs`, and durable run, lead, terminal, workspace and worktree cleanup identities before publishing any run closure. Then end the run as `taken-over`, end its lead and close only recorded terminals. Persist cleanup progress for idempotent restart and report partial failures explicitly with both `workspaceId` and `worktreePath`. Never reset, clean, checkout or delete worktree files. An immediate closure observer must already see the stop marker.

### Coming up (applies to: 3)

`comingUp(items, flows, runs, now)` in `src/shared/coming-up.ts`, pure. For each item whose `flow.workstream` is set, that is `open`, `working` or `waiting`, has no `flow.takenOver` and is not at a gate, take its current block (`flow.block`, a block id) in its workstream flow and walk the graph forward to the nearest Approval gate block. Forward means graph direction, not link names (F10-c): the walk takes every outgoing link (`yes`, `no`, `approved`, `next`, cross-workstream targets) except back-edges, which are links to a block that is an ancestor on the current walk from Start (the `changes` and rework loops are back-edges whatever they are called, and Support's UI branch is a forward `no` link from Route, so it is followed). Breadth-first order gives the nearest gate. `hops` is the number of blocks walked, `after` is the name of the block just before the gate ("QA" in "Reaches you after QA"), `uncertain` is true if a Decision block was crossed on the way (its answer isn't known yet). A flow with no reachable gate gives no entry; the gate's `purpose` gives `gateKind`. Sort by `hops`, then by item `updatedAt`. `run.progress` comes from `runCounts` (`src/shared/run-counts.ts`) for the live run serving the item. The design's sample: "Merge and release: #36 Rebrand Ensemble to Conductor / Reaches you after QA · plan-build is at 4 of 11 tasks". The response holds the first five entries and `total`. Source of flows and items: F8's flow loader (`.conductor/workstreams/<name>.flow.json`, read from the project root checkout, umbrella decision 5) and `WorkItems.all()` (`src/worker/work-items.ts`).

### Project scope (applies to: 8, 11)

`approvals` and `factorySummary` take F5.6's selector `{ projectId?, workspacePath? }` plus `allProjects`. Resolution order: `allProjects: true` (no filter) → `projectId` → `workspacePath` (mapped to its project) → saved switch (`orca.storage "panel.allProjects"`) with the focused project from the extracted helper. Items match by F5.6's `projectId` (fall back to `projectsByPath` for items created before it, `src/worker/runs-list.ts`); leads by `LeadSession.projectId` through `resolveProjects`. The CLI: `--project <id|path>` and `--all-projects`; with neither, the project of the current directory (`request.cwd`), else all.

### CLI (applies to: 9)

```
orca-conductor approvals [--filter all|plans|ui|escalations] [--project <id|path>] [--all-projects] [--limit <n>]
orca-conductor approvals show <card-id>
orca-conductor approvals approve <card-id> [--revision <r>]          (code-gated)
orca-conductor approvals send-back <card-id> --note <text>           (code-gated; "-" reads the note from stdin)
orca-conductor approvals retry <card-id>                             (code-gated)
orca-conductor approvals take-over <card-id>                         (code-gated)
orca-conductor approvals answer <card-id> yes|no                     (code-gated)
orca-conductor approvals route <card-id> <workstream>[/<block>]      (code-gated)
orca-conductor approvals undo                                        (code-gated)
orca-conductor factory summary [--project <id|path>] [--all-projects]
```

List and show use the read socket; text and `--json` expose the same scoped view. Every new card action uses F7.5's TTY and trusted panel-code flow, including brief cards: `approve` dispatches `confirmBriefCard` for a brief and `approveCard` for a gate. `owner-action-request` stores an immutable normalized full payload: operation ID, card, action, revision, target, visit, reviewed provenance and applicable route destination, answer, Send back note or Undo action ID. The trusted panel displays that pending operation and its code; `owner-action-redeem` sends only request ID and code, outside generic dispatch, and executes only the stored payload; no socket reads pending codes. Wrong codes, expiry and no TTY follow F7.5. Legacy `orca-conductor confirm` is unchanged and separate.

### Fixture contract for M3 (applies to: 12)

`tests/fixtures/approvals-view.ts` exports separate fixed-clock M2 worker fixtures and full design examples. The clock is `2026-12-08T17:00:00Z`, the M3 harness clock, so every fixture `at` and `since` renders the boards' ages. The `factory` fixture carries `memberPlans` with a waiting, a sent-back and an approved plan plus a second run with none, and `approvedToday` with both counts above zero. M2 includes sidebar and Factory variants without UI-check, decision-route, generic gate, approval-missing recovery, empty, last-action, no-focused-project, filtered-ui and summary. Full examples retain the boards' four-card sidebar and Factory UI-check samples for future F21 design work. `tests/approvals-fixtures.test.ts` asserts exact worker output only for M2 fixtures; full examples are typed design data, never asserted as M2 worker output. F11 may use both with the distinction explicit.

Export the M2 worker data as `APPROVALS_FIXTURES` and the design-only views as `APPROVALS_DESIGN_FIXTURES`. Publish both with the view types in task 1's first commit; task 13 proves worker parity after the worker lands.

States M2 adds that no board draws yet, for M3 F11.2 to draw and add to the sidebar boards: the approval-missing recovery card on a Plan gate; the header wording "Waiting on you" counting actionable cards only (an Open-only escalation is shown but not counted, Decision 1, Q11); and the UI-check card, which the live M2 worker never produces, so the sidebar shows it only from the design examples.

## Constraints

1. Follow AGENTS.md: two-space indentation, double quotes, semicolons, named exports; Store.mutate for run changes (no in-place edits, return the original run for a no-op); no Orca calls in `src/shared/`; no new dependencies; do not hand-edit `dist/`.
2. Shared contracts change deliberately: run `codegraph impact` on `src/shared/collab.ts`, `src/shared/views.ts` and `Store` before editing; `TaskPlan.decidedAt` and `EndReason "taken-over"` are additive and legacy runs and archives load unchanged.
3. Agent-facing text stays in `src/shared/prompt.ts`; UI copy stays in `src/ui/strings.ts`. F10 serves data and message strings for results, but touches no file under `src/ui/` or `docs/designs/`.
4. An agent can never approve or act on a card. F10 adds no `agent-team` command for approvals and puts no action on `createApi` or `ClientDeps`; the handlers are registered only in F7.5's `approval-grants.ts` with `orca.panels.handle`, and the CLI actions need F7.5's TTY and panel code.
5. Take over and Retry never run git or delete files; take over closes terminals only (Decision 7).
6. Preserve distinct failures: transport, worker and host errors keep their own codes; a rejected command is never reported as success.
7. Project scope: a card never appears in a project other than its own, and "All projects" is the only way to see across projects.
8. F10 depends on planned F5.6, F7.5, F8 and F9 contracts; queue interfaces live in `src/worker/approval-queue.ts`. Fakes must enforce the same visit, grant, provenance and recovery checks as the real F9 boundary.

## Risks

K1 — Seams drift — level 3 — guard: define interfaces in `src/worker/approval-queue.ts`, confirm planned contracts, and use strict fakes that reject wrong grant, visit or provenance — task 5
K2 — an agent, which runs as the same OS user, reaches an owner action (approve, retry, take over) and approves its own gate or spends money — level 5 — guard: stop and ask the owner before shipping any owner action; keep every action off `createApi` and `ClientDeps`, register them only in `approval-grants.ts` with `orca.panels.handle`, and test that no grant name is in either object — task 10
K3 — Take over closes the wrong terminals or touches work in the worktree, losing uncommitted work — level 5 — guard: close only terminals recorded for that run's lead and members, never run git or delete files, and stop and ask the owner before any live take-over test against real work — task 7
K4 — undo races start or revokes a used grant — level 4 — guard: serialize reopen and start under the transition lock; cancel held continuation, revoke only unconsumed Plan grant, preserve consumed Release history; test both race orders — task 6
K5 — visible cards and actionable counts disagree — level 3 — guard: one predicate and summary distinguish visible filter counts from actionable totals, including Open-only escalation — task 1
K6 — a card for an item in another project shows up in the focused project, or disappears from All projects — level 3 — guard: scope tests with two projects, an item with no project id and a lead with an unknown project — task 11
K7 — a stale card is acted on (the plan changed after the owner looked) — level 4 — guard: every action carries `revision`; the worker re-reads the source and refuses with `stale` — task 6
K8 — a Release approval shortcuts the wrong edge or starts an unintended team stage — level 4 — guard: F9 applies the switch only to Release-purpose gates targeting a team stage; command and End edges traverse normally, with tests for both switch settings — task 6

## Open Questions

Q1 — What are the gate and action seams? — blocks: none — pick: F9 `decideGate` takes the expected visit and a typed action; approve carries the exact grant ID and Plan canonical path, phase and digest; send-back carries an authenticated owner action and note, no grant. F8 owns Retry, F7 owns routing, and F9 owns recoverable reopen. Queue interfaces and fakes enforce these contracts.
Q2 — Should briefs, release gates, decisions and routes count in "Waiting on you"? — blocks: none — pick: yes (Decision 1); Rohit confirmed by "apply all", and the design header text is updated in F11
Q3 — The design offers Undo after Retry and Take over, but the run starts or stops at once. Should those be undoable, for instance by delaying the retry start by a short grace period? — blocks: none — pick: no; Confirm and start, Retry and Take over are final (Decision 5), and the confirmation text says so
Q4 — Which actions does a `flow-problems` escalation have, since its fix is editing the flow? — blocks: none — pick: only Open item in M2; the flow editor is F13
Q5 — Which filter holds Release gate, decision and route cards? — blocks: none — pick: Plans, shown by kind inside it
Q6 — After a take over, should the item stay `needs` or become `ended`? Who returns it to the factory? — blocks: none — pick: `needs` with a note, and a later "Return to factory" action (M4 F12.6), so the owner's work is not lost
Q7 — Can Take over also bring the worktree to the front in Orca (activate the workspace), or only return its path? The adapter has `focusTerminal` and `openFile` but no activate-workspace call. — blocks: none — pick: return the path and workspace id, and let F11 offer "Open worktree" with the existing call
Q8 — Is the saved All projects switch (`panel.allProjects`) the right default for the CLI, or should the CLI always use the current directory's project? — blocks: none — pick: the current directory's project, else all, with `--all-projects` to override
Q9 — Who owns command Retry? — blocks: none — pick: use F8 `retry` with the persisted continuation; F8 owns the mutation and one-start authorization.
Q10 — How does `gates.runReleaseStage` affect Release? — blocks: none — pick: default false; only a Release-purpose gate targeting a team stage may shortcut to shipped when false; non-team targets follow their edges regardless.
Q11 — Plan check and other design text: the design's header says "Waiting on you counts plan gates, UI checks and escalations"; F11 must update the design canvas and sidebar text to the wider count (Decision 1). — blocks: none — pick: record in F11's tasks

## Tasks

### 1. Card types, counts, filters and ordering
- Role: `builder-core`
- After: none
- Files: `src/shared/views.ts`, `src/shared/approvals.ts`, `tests/fixtures/approvals-view.ts`, `tests/approvals-core.test.ts`
- Detail: First commit publishes the Design view types, including `ApprovalContinuation`, and both typed fixture sets for M3 §7. Fixtures distinguish immediate ship from actual team, command and End destinations. Then add pure ordering, filtering, visible and actionable counts and action lists, using Requirement 6's one predicate. Run `codegraph impact` on `src/shared/views.ts` first.
- Done when: focused tests cover ordering, filters, visible and actionable breakdowns, and an Open-only escalation with visible escalation count one but sidebar Waiting on you zero and no oldest timestamp. Three older Open-only cards cannot displace an actionable card from `actionableOnly`'s top three; `cardId` finds an off-page card without changing counts or escaping scope; typed fixtures cover each continuation.

### 2. Durable approval votes and the taken-over end reason
- Role: `builder-core`
- After: none
- Files: `src/shared/collab.ts`, `src/worker/store.ts`, `src/worker/collab.ts`, `tests/task-board.test.ts`, `tests/archive.test.ts`, `tests/worker.test.ts`
- Detail: In the production `agent-team tasks` successful `reviewPlan` branch, attach a stable per-approved-revision vote intent to the same persisted `Store.mutate` as the accepted vote. Drain F5.6 appendOnce after unlocking; recover pending intents independently of current plan state, including closed runs and replaced plans. Query selected projects' local-day events including ended runs; preserve legacy reads and add `"taken-over"` end reason.
- Done when: focused worker tests exercise the actual tasks tool through approval, rejection, resubmission and closure, including crash/recovery after closure or replacement: only accepted approvals yield one event per revision; legacy records load and taken-over runs archive.

### 3. Coming up computation
- Role: `builder-core`
- After: 1
- Files: `src/shared/coming-up.ts`, `tests/coming-up.test.ts`
- Detail: Pure function over F5.6's flow type, items (`flow.block`, `flow.takenOver`) and runs as in Design "Coming up": forward graph direction with back-edges skipped, not link names. Fixtures include both presets' flows (Development: Plan approval then Release gate; Support: Route decision then Release gate, with the UI branch on the `no` link) and the design sample (#36 reaches the Release gate after QA, run at 4 of 11).
- Done when: `npm test -- tests/coming-up.test.ts` passes for: first gate ahead, `after`, `hops`, `uncertain` across a Decision, the Support `no` branch followed, a `changes` or rework back-edge not followed whatever its link name, no reachable gate, item already at a gate excluded, escalated, shipped and taken-over items excluded, ordering and the five-entry cap with `total`; `npm run typecheck` passes.

### 4. Last-action journal
- Role: `builder-core`
- After: 1
- Files: `src/worker/approvals-log.ts`, `tests/approvals-log.test.ts`
- Detail: Implement Decision 6's serialized committed sequence owner and ordered compare-and-replace mirror; recovery reconstructs authority and Undo checks it under transition lock. A committed Take over last-action stores `worktreePath` and resolved `workspaceId` when available so the same notice is restored after reload. These fields do not affect Undo eligibility.
- Done when: deliberately mirror A after later committed B or B's invalidation; live view and Undo obey B before and after restart, including crash before replacement.

### 5. Queue builder in the worker
- Role: `builder-core`
- After: 1, 2, 3, 4
- Files: `src/worker/approval-queue.ts`, `tests/approval-queue.test.ts`
- Detail: Project generic gates and fresh waiting Plan recovery visits, not a fictional card over a refused Build launch. F8/F9 invalidate the exact failed continuation under lock, obtain current reviewed provenance or take bounded rework, and open a fresh Plan visit. Project F9's resolved continuation, including switch-dependent shipping, without independently reinterpreting the graph.
- Done when: focused tests cover changed bytes, restart at the rejected Build boundary, fresh visit and fresh approval before Build can resume, plus scope, purpose mapping and resolved continuation for immediate ship, team, command and End, including gate-timeout.

### 6. Gate actions and undo
- Role: `builder-core`
- After: 5
- Files: `src/worker/approval-actions.ts`, `tests/approval-actions.test.ts`
- Detail: Apply the Actions contract, including exact Plan visit and displayed provenance for timeout cards, operation-to-grant binding persisted before grant, exact operation ID and grant passed to F9, grantless Send back and durable journal intent.
- Done when: same timed-out Plan visit with changed digest rejects the old card and CLI request without granting or advancing; focused tests cover crash before and after grant, same-operation replay without orphan or sibling fallback, non-Plan timeout, wrong visit, Send back replay and Release undo. Verify Development's team target with both settings, Support's End and a custom command target with the switch false; assert each card's typed continuation agrees with F9's actual result.

### 7. Retry, take over, answer and route
- Role: `builder-core`
- After: 5
- Files: `src/worker/approval-owner-actions.ts`, `tests/approval-owner-actions.test.ts`
- Detail: Apply Retry and Take over contracts; route passes F7 authenticated authority, locked expected revision, exact destination and operation ID.
- Done when: focused tests cover stale routing, destination substitution refusal, stage-time Retry refusal, marker-before-close recovery, cleanup failures and no git calls.

### 8. Panel-only registration and read API
- Role: `builder-core`
- After: 5, 6, 7
- Files: `src/worker/approval-grants.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `tests/worker.test.ts`
- Detail: Register `confirmBriefCard`, `answerDecision`, `routeCard` and other actions only through F7.5's registry, which checks the panel channel of its Decision 3; preserve legacy confirm and implement Decision 15's separate locked conditional brief-card mutation. Implement `openApprovalLink` using Requirement 4's scoped, revision-bound server-side target resolution for every advertised link, including Open item.
- Done when: tests cover proven and unproven calls, stale or factory brief refusal at mutation, and saved confirmation with notification failure reported separately from run start. Test Open plan and Open-only flow-problems Open item, wrong scope, stale and gone cards, unsupported link and host failure, with no client-supplied path. Pilot enablement also requires Gate 9.

### 9. CLI commands
- Role: `builder-core`
- After: 8
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Detail: Implement Design CLI's strict `owner-action-request` and `owner-action-redeem` immutable full-payload challenge; dispatch brief `approve` to `confirmBriefCard`, gate `approve` to `approveCard`. Read commands remain socket-based and legacy `confirm` unchanged.
- Done when: focused client tests cover no TTY, wrong code, correct stored operation, brief dispatch through verified authority, changed route destination with same card revision and code refused, and unchanged legacy confirm.

### 10. Owner-only and fail-closed tests
- Role: `builder-tests-docs`
- After: 6, 7, 8, 9
- Files: `tests/approvals-owner.test.ts`
- Done when: focused owner tests take the list of owner action names from F7.5's registry (open to M4 additions such as `returnToFactory`), reject non-panel callers, socket calls and payload substitution, exercise actual F7 socket and `--auto` denial for owner-route waits, verify locked stale revision and preserve automatic initial routing and legacy confirmation.

### 11. Project scope tests
- Role: `builder-tests-docs`
- After: 8
- Files: `tests/approvals-scope.test.ts`
- Done when: `npm test -- tests/approvals-scope.test.ts` passes with two projects: focused project only, `allProjects`, explicit `projectId`, a `workspacePath`, an item without a project id matched by path, a lead with an unknown project, counts that follow the scope, and the saved switch.

### 12. Factory summary
- Role: `builder-core`
- After: 5
- Files: `src/worker/factory-summary.ts`, `src/worker/api.ts`, `tests/factory-summary.test.ts`
- Detail: Build the summary using Design Counts and filters: visible escalations include Open-only cards, while Waiting on you is the actionable count shared with approvals. Keep the existing Intake, Automations, In flight and Shipped this week definitions.
- Done when: focused summary tests cover an Open-only escalation in sidebar and summary, project scope, automation last run and equality with actionable approvals count. Use F8's supported installed set for Stage hand-off and its newest project-qualified `handoff-fired`; omit unsupported or not-installed entries. A newer `sweep-ran` cannot replace its last run.

### 13. Fixture contract for M3
- Role: `builder-tests-docs`
- After: 8, 12
- Files: `tests/approvals-fixtures.test.ts`
- Detail: Consume the two fixture sets from task 1 without redefining them; only the full design examples contain UI-check evidence.
- Done when: `npm test -- tests/approvals-fixtures.test.ts` asserts exact worker output for M2 fixtures only, including typed immediate ship, team, command and End continuations, and validates full examples as typed data without claiming the worker produces them.

### 14. Document the queue
- Role: `builder-tests-docs`
- After: 9, 13
- Files: `README.md`
- Done when: the README describes `orca-conductor approvals` (commands, filters, project scope, that actions need the panel code, undo until the next block starts, conditional Release continuation, take over) and `orca-conductor factory summary`, checked offline against `CLIENT_HELP` and the registered flags; `npm test -- tests/client.test.ts` still passes.

### 15. Review
- Role: `reviewer`
- After: 7, 10, 11, 14
- Files: none
- Done when: reviewer reports no blocker or major after checking the diff against this plan, the design boards named in Overview, the shared approval contract (as amended) and the tasks' test evidence; the reviewer runs no full gates.

## Acceptance

1. Recovery opens a fresh waiting Plan visit; only fresh approval resumes Build. Every Plan approval including timeout binds exact visit and displayed reviewed provenance; only non-Plan gates use visit-scoped grants. F9 alone chooses the approved continuation under Decision 13.
2. M2 fixtures match worker output; separate full design examples retain the UI-check samples without claiming M2 produces them.
3. The empty queue returns zero counts and no cards; no focused project returns `no-focused-project` (`npm test -- tests/approval-queue.test.ts tests/worker.test.ts`).
4. Filtering changes only cards; visible kind and filter counts include Open-only escalations, while Waiting on you, oldest and actionable breakdowns exclude them.
5. The focused project, All projects, an explicit project id or workspace path and the saved switch each give the right cards and counts (`npm test -- tests/approvals-scope.test.ts`).
6. Approve, Send back, Retry, Take over, Answer and Pick a route work on their card kinds and are refused as stale, gone, unsupported or note-required when they should be; a refused grant leaves the gate waiting (`npm test -- tests/approval-actions.test.ts tests/approvals-owner.test.ts`).
7. Owner actions work from Conductor's panel and from the CLI with a panel-shown code, and are refused over the socket, through `agent-team` and from any other caller. Legacy non-factory confirm remains separate.
8. Take over commits its stop marker and cleanup identities before closure, resumes partial cleanup, reports failures and returns workspaceId and worktreePath without git.
9. Serialized committed journal sequences and ordered mirrors prevent late older writes from winning; Undo validates latest authority under lock before and after restart, with grant rules as in Decision 5.
10. Release decisions pass the exact grant and operation to F9: Development's approved team target shortcuts to shipped only with `gates.runReleaseStage` false and starts Release when true; Support traverses End and custom non-team targets follow their graph with either setting. Worker output and fixtures project the matching typed `ship`, `team`, `command` or `end` continuation, including gate-timeout cards.
11. Coming up gives the design sample ("Merge and release: #36 ... Reaches you after QA · plan-build is at 4 of 11 tasks") and follows forward graph direction, including Support's `no` branch, skipping back-edges (`npm test -- tests/coming-up.test.ts`).
12. `api.factorySummary` gives Intake, Automations with last run, In flight, Shipped this week and Escalations, and its Waiting on you equals the approvals count (`npm test -- tests/factory-summary.test.ts`).
13. CLI challenges bind and display the immutable normalized full action payload; strict redemption carries request ID and code only. Brief `approve` dispatches verified `confirmBriefCard`, which checks revision and non-factory status atomically and reports saved, notified and started separately without a brief grant. Legacy non-factory `confirmBrief` and `confirm` are unchanged.
14. The actual tasks-tool accepted vote mutation persists its stable outbox intent; recovery after closure or replacement produces exactly one approved-vote event per approved revision. Selected projects' local-day counts include closed runs and prior resubmissions; rejection does not count. Legacy runs and archives load unchanged.
15. `openApprovalLink` resolves scoped current card targets server-side, including Open plan and the Open-only flow-problems item; stale, gone, unsupported and host failures remain distinct.
16. Gate operation-to-grant binding is durable before grant and consumed with the same operation ID; crash and replay never use orphan or sibling grants.

## Gates

1. Before task 5: confirm the planned typed F9 seam and strict interfaces in `src/worker/approval-queue.ts`. (proves: G1, G3)
2. Focused `tests/approvals-core.test.ts`, `tests/approval-queue.test.ts` and `tests/approvals-scope.test.ts` cover M2 kinds, recovery, counts and scope. (proves: G1, G2)
3. Focused owner tests cover direct panel authority, full-payload CLI proof, F7 route denial, stale timed-out Plan provenance, durable operation-to-grant replay, conditional brief mutation and explicit notification outcome; read API tests cover scoped Open plan and Open item. (proves: G1, G3)
4. Undo tests cover out-of-order mirrors, committed sequence authority under lock, serialized reopen versus start, restart recovery and partial-failure outcomes; only refreshed `last.undoable` controls another offered Undo. Live Undo remains an M3 exit prerequisite even if F10 delivery moves to M2.5. (proves: G4)
5. `tests/coming-up.test.ts` covers preset flows and the design sample. (proves: G5)
6. Client and fixture tests distinguish exact M2 worker fixtures from full design examples. (proves: G6, G2)
7. After task 12: `npm test -- tests/factory-summary.test.ts` passes with intake automation last runs from project-qualified `sweep-ran`, Stage hand-off from the newest project-qualified `handoff-fired` only for F8's supported installed set, and a newer sweep unable to replace the hand-off run. (proves: G7)
8. Before any PR: the lead runs `npm test`, `npm run typecheck`, `npm run build` and `codegraph cycles` (when indexed) and commits with the regenerated `dist/`; no live Orca step is claimed. The live check (a real gate, escalation and take over on this repo, M2 exit) stays with the owner. (proves: G1, G2, G3, G4, G5, G6, G7)
9. On the pilot Mac, Approve, Send back, Retry and Take over work from the panel, and the same names sent over the socket or through `agent-team` are refused with an `approval-refused` event. Before M3 exit, a real non-Approve CLI challenge proves the exact worker-bound action, target and normalized detail on the panel; Deny and expiry each clear the card and header. This remains required if F7.5/F10 hardening lands in M2.5. (proves: G3)

## Not in scope

1. Any UI: the Approvals tab, the sidebar tab, the header badge, harness states and Playwright tests are F11 (M3). F10 has no task under `src/ui/` or `docs/designs/`.
2. UI check cards with screenshots and recordings (F21, M6), "Decided by Jev" and Jev advice (F22, M6), and the Jev score rows on cards.
3. Retry on another model and fallback chains (F16, M5).
4. Owner approval of member plans: team leads keep deciding them.
5. The approval records themselves, the gate engine, the retry counter and the why text (F7.5, F8, F9); F10 calls them.
6. Return-to-factory after a take over (F13), lead-decided decision blocks and an `agent-team decide` command (not supported in M2; the "team lead decides" fallback is for stage exit checks only), and the Run command and Stop buttons (F20).
7. Release actions: the factory never merges or releases on its own.
