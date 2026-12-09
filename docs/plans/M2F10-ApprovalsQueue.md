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
G2: The queue follows the focused project and honours All projects; the four sidebar filters, the card counts and the header "Waiting on you" count come from one computation and always agree.
G3: Every action on a card can be carried out and fails honestly: Approve (Confirm and start for a brief; at the Release gate "I released it myself"), Send back with a note, Retry, Take over, Answer yes or no, Pick a route. Each is bound to the card revision, refused when stale, and registered only through F7.5's panel-only `approval-grants.ts`, never on the socket.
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
2. Card kinds served in M2: `brief` (a pending one-off brief nobody confirmed; stage briefs are worker-held and never a card), `plan-gate` and `release-gate` (an item waiting at an F9 approval gate; `plan-gate` when the gate's `purpose` is `plan`, else `release-gate`), `escalation` (`flow.awaiting.kind` `escalation`: codes `rework-limit`, `gate-timeout`, `stage-time`, `lead-never-started`, `flow-problems`, `command-stopped`), `decision` (`awaiting.kind` `decision`, code `decision-sent-to-you`: F8's fallback sent a question to the owner) and `route` (`awaiting.kind` `route`: no rule matched, or no project, unknown workstream, invalid flow, unknown block). `ui-check` exists in the type and in the filter but nothing produces it until F21; `orca-conductor approvals` and the fixtures show it so M3 can draw it.
3. Each card carries what the design shows: kind, a "where" line (`Development › Build`, or `ad-hoc run · web` for a one-off brief), the item (`#142 Dark mode toggle · T4`), `since` and `waitingSeconds` ("waiting 2 h"), a one-sentence "what happened" summary, kind-specific detail (brief: goal, acceptance count, roles, task count; plan gate: plan path, digest, review state; escalation: reason, round and limit, the last finding; decision: the question and its decision point; route: the code and the workstream and block choices), the run, links, actions, and a reserved `advice` that is null in M2 (Jev advice is F22).
4. Links per card, served as typed link objects and opened by `api.openApprovalLink`: Open plan (the plan file of the gate), Open run (the run's lead terminal), Open run report, and Open (a brief's lead session). The UI never receives or sends a file path to open.
5. Oldest first by `since`, ties by card id. The header text "N waiting · oldest 2 h" comes from `counts.waitingOnYou` and `counts.oldestSince`.
6. Counts, one computation: `waitingOnYou` (every card the owner can act on, kind brief, plan-gate, release-gate, ui-check, escalation, decision, route), `byKind`, `byFilter` (all, plans, ui, escalations), `escalated`, `waitingOnLeads` (pending member plans), `oldestSince`, `approvedToday: { byYou, byLeads }` (`byYou` counts today's `you` / `gate-approved` events from F5.6's table, less the ones a `you` / `undone` event names). The header, Overview and Approvals tab read this same object (`api.approvalCounts(scope)` returns just it, cheap, for the badge).
7. Filters: `all`; `plans` = brief, plan-gate, release-gate, decision, route; `ui` = ui-check; `escalations` = escalation. A filter changes `cards` only; counts never change with the filter.
8. Project scope is F5.6's selector: `projectId`, `workspacePath` (mapped to its project) or `allProjects: true`. With none of them, use the focused project and the saved All projects switch, as `api.state` and `panelScope` do (`src/worker/api.ts:242`, `:480`). No focused project and no switch gives an empty view with `scope.reason: "no-focused-project"`, not an error. A card belongs to the project of its item (F5.6 project id) or its lead (`LeadSession.projectId`).
9. Actions, run only through the panel-only handlers of Requirement 19 (`approveCard`, `sendBackCard`, `retryCard`, `takeOverCard`, `answerDecision`, `routeCard`; `undoLast` is Requirement 12), each taking `{ id, revision, note? }` (and `answer` or `target`): `approve` (for a one-off brief this is "Confirm and start"; at a Release gate it means "I merged or released it myself" and marks the item shipped), `send-back` (note required), `retry` (escalation `rework-limit` or `command-stopped`, same model; for `rework-limit` it adds one round past the limit through F9), `take-over` (escalation only), `answer-yes` and `answer-no` (decision cards; F8 input `decision` by `owner`), `route` (route cards; F7 `routeItem` with actor `user`). Each card lists the actions it allows, with a label, whether it is enabled and why not. An action names the card `revision`; a card that changed since is refused as `stale`; a card that is no longer waiting is refused as `gone`.
10. Owner-only, structurally: no grant is on the socket. `approvalAct` is not in `createApi`, and neither it nor any approve, send-back, undo, retry, take-over, answer or route name is in `ClientDeps`; they are registered only in F7.5's `approval-grants.ts` with `orca.panels.handle` (never given to `handleClient`), so a self-asserted `client: true` grants nothing. The CLI versions go through F7.5's TTY and panel-code flow. Approve at a gate calls F7.5 and F9 in that order: grant (a `plan` record bound to the plan digest at Plan approval, a `gate` record scoped `{ repo, itemId, blockId, visitAt }` at the Release gate; single use) then the gate transition; a failed grant leaves the gate waiting and the card in the queue.
11. Take over stops the run, gives the owner the run's worktree path, sets `flow.takenOver` so the engine never restarts the item, and never touches the files in it (see Design, Take over). Retry on another model is not served in M2; the card carries `retryModel` as a label only.
12. Undo: after a gate Approve or Send back (and UI check pass or send back, F21) the response carries `last` with a message and `undoUntil: "next-block-start"`; `undoLast` puts the card back, revokes the F7.5 `plan` or `gate` record with `undoApproval` and returns the item to the gate, until the next block has started (Build's start consumes the `plan` record); then it is refused as `final`. Only the last action can be undone. The journal lives in its own folder, not under `approvals/` (Decision 6). Confirm and start, Retry, Take over, answers, routes and a Release gate Approve that marks the item shipped are final at once (see Decisions).
13. "Coming up": items not yet waiting on the owner that will reach an approval gate later, each with the gate's name, the item, "Reaches you after <stage>", and the live run's progress ("plan-build is at 4 of 11 tasks"), nearest first; the response has `total` so "See all →" and "Coming up · 1" work. Computed from the flow ahead of each item's current block.
14. Member plans (right column, existing data): for every live run with plan approval on, the plans and their verdicts as read-only rows; `waitingOnLeads` counts the pending ones. They are never owner cards and never count in `waitingOnYou`.
15. `approvedToday.byLeads` counts plan approvals by team leads today; for that, `reviewPlan` records an optional `decidedAt` on `TaskPlan` (legacy plans without it are not counted).
16. Every successful or refused action keeps transport, worker and host failures distinct (a typed error code for each), and writes the `you` events of F5.6's action table: `brief-confirmed`, `gate-approved`, `gate-sent-back`, `retried`, `taken-over`, `undone` (gate events themselves are F9's; `decided` and `routed` are F8's and F7's).
17. `orca-conductor approvals` lists and shows with `--json` (reads over the socket) and covers every action as a code-gated command through F7.5's flow: the worker opens a request, the panel shows a code, the owner types it at the TTY prompt (list, show, approve, send-back, retry, take-over, undo, answer, route); the existing `confirm` keeps working. Without a TTY the action commands refuse.
18. M3 gets a typed fixture set (`APPROVALS_FIXTURES`, the sidebar and Factory sample data of the design boards, plus a decision and a route card) and a test that the worker produces exactly those views from fake sources.
19. The action handlers live in F7.5's `src/worker/approval-grants.ts` (registered with `orca.panels.handle` only); their logic lives in `src/worker/approval-actions.ts`. A test asserts that no grant name appears in the object `createApi` returns or in `ClientDeps`.
20. `api.factorySummary(selector)` returns the header strip counts: Intake, Automations (each automation's last run and state from `automation` / `sweep-ran` events), In flight, Shipped this week, Escalations, plus the Waiting on you count, for the focused project or `allProjects`; `orca-conductor factory summary` prints it.

## Decisions

1. The counts in the design disagree: the Factory tab's header counts plan gates, UI checks and escalations (`waitCount` = 3 in the sample), while the sidebar shows "4 waiting" including the brief. F10 counts everything the owner can act on, including briefs, release gates, decisions and routes, so the number on the card list is the number in the header. This changes the design's header text ("Waiting on you counts plan gates, UI checks and escalations"); Rohit confirmed it by replying "apply all" to the review (items F10-b and Q2), and the design (header text and sidebar) must be updated in F11. (applies to: 1, 5)
2. One card per item per waiting reason. An item that is escalated by a gate timeout (F9: it escalates and stays at the gate, umbrella decision 6) is a single `escalation` card with reason `gate-timeout`, whose actions are Approve and Send back (the gate's own), not Retry. Escalation reasons are F9's and F5.6's `awaiting.code` names (`rework-limit`, `gate-timeout`, `stage-time`, `lead-never-started`, `flow-problems`, `command-stopped`), never `retry-limit` (F9-b). (applies to: 5, 6)
3. Card ids are stable and say what they are: `brief:<leadTerminalId>`, `gate:<itemId>:<blockId>:<visitAt>`, `escalation:<itemId>:<awaitingAt>`, `decision:<itemId>:<awaitingAt>`, `route:<itemId>:<awaitingAt>`. `revision` is the plan digest for a plan gate, the gate's `visitAt` for a release gate, the brief's `at` for a brief, and `flow.awaiting.at` for the others. (applies to: 1, 6)
4. Filter mapping: Release gate, decision and route cards sit under Plans, since the design has no filter for them (Open Question Q5). (applies to: 1)
5. Undo scope (umbrella decision 9: "until the next block starts, then they are final"). Undoable: Plan approval Approve (the F7.5 `plan` record stays unconsumed until Build starts, so the window ends there), Release gate Approve when `gates.runReleaseStage` is true (until the Release stage starts), gate Send back (until the previous stage's next try starts), and later UI check pass and send back. Not undoable: Confirm and start (the run starts at once), Retry (the next round starts at once), Take over (the run is stopped and its terminals closed), answering a decision or picking a route (the engine acts at once), and a Release gate Approve that ends the item as shipped (Decision 13). The design shows Undo for all of them in the prototype; this is where the worker cannot honestly follow it. See Q3. (applies to: 6)
6. The undo journal is one record, the owner's last action, in `~/.orca-conductor/approval-journal/last.json` (atomic write, mode 0600, as `src/worker/atomic-write.ts` does for the other state). It has its own folder because F7.5's store reads every file in `approvals/` as a record and would read the journal as a damaged one (F7.5-a). It survives a worker restart and is cleared by the next action or when the window closes. (applies to: 4, 6)
7. Take over semantics: end the live run with a new end reason `taken-over` (outcome `cancelled`, note "Taken over by you"), end the lead session, close the lead's and members' agent terminals (`OrcaAdapter.closeTerminal`, `src/worker/adapter.ts:652`), return the worktree path and workspace id. Files, branches and uncommitted work in the worktree are never touched (no reset, clean or checkout). The item gets status `needs` and the take-over state lives in `WorkItem.flow.takenOver = { at, worktreePath }` (F5.6), written through F9's `gates.takeOver`; F8's engine skips any item whose `flow.takenOver` is set, so it does not restart the item, and the factory starts nothing for it until the owner moves it (F13). (applies to: 7)
8. Retry goes through F9's `retry` seam, not through the run: F9 owns the rework count (`flow.tries`, `flow.extraRounds`, the rule in F5.6) and the "one past the limit" text ("Retry limit: 2 rounds, both used. Retry adds a third round"). The card carries structured `limit: { rounds, used, next }` so the UI can say it, and the F9 `why` string as `summary`. (applies to: 7)
9. Member plans stay read-only. `agent-team tasks` is the only place a plan is approved today, and the contract says team leads decide those; F10 does not give the owner an approve button for them (the design says "Plans the team lead approves, not you"). (applies to: 5)
10. Pure logic goes in `src/shared/approvals.ts` and `src/shared/coming-up.ts` (no Orca calls, per AGENTS.md); the worker builds views in `src/worker/approvals.ts` from injected sources (store, work items, F8 flows, F9 gates, F7.5 records, adapter). Run changes go through `Store.mutate`, never in place. (applies to: 1, 5)
11. Project filtering reuses the existing resolution (`resolveProjects`, `panelScope` in `src/worker/api.ts`); the focused-project lookup in `state()` is extracted so both use it. (applies to: 8)
12. Path convention: the umbrella plan names `.agents/...`; main moved to `.conductor/` (`.conductor/teams/`, `.conductor/factory.json`, `.conductor/workstreams/<name>.flow.json`, `.conductor/runs/`; README "Project files: `.conductor/`"). This plan uses `.conductor/` throughout. (applies to: 1)
13. Release gate Approve (F10-a): it means "I merged or released it myself" and marks the item `shipped` (event `conductor` / `shipped`). Development's Release team stage starts only if `factory.json` `gates.runReleaseStage` is true (default false; the lead adds the key to F5.6); with it false, the gate's approved link ends the item as shipped, and with it true the approved link starts Release (the factory still never merges on its own). Support's gate Approve is likewise shipped by the owner: nothing is merged by the factory (settled decision). The gate record is the F7.5 `gate` kind with scope `{ repo, itemId, blockId, visitAt }`. (applies to: 5, 10)
14. Decisions and routes (X8): F10 adds card kinds `decision` (actions Answer yes and Answer no, which feed F8's input `decision` by `owner`) and `route` (a pick that calls F7 `routeItem` with actor `user`). A run-mode command that hits "Stop and tell me" (`command-stopped`) is an `escalation` card whose action is Retry. M2 does not support lead-decided decision blocks: the "team lead decides" fallback applies to stage exit checks only, and neither preset uses it for a decision, so no `agent-team decide` command exists. (applies to: 5, 10)
15. Stage starts need no card or record (F5.6, X1): a stage's brief is worker-held and marked on `PendingLaunch`. The `brief` card is only the one-off "Brief to confirm". "Confirm and start" uses the existing unauthenticated `confirmBrief` (`src/worker/api.ts:412`), which is acceptable for a one-off brief the owner started themselves (F7.5-c); it is the one approve path that is reachable from the socket, and it writes `you` / `brief-confirmed`. (applies to: 10)
16. Owner actions are panel-only (X2): approve, send back, undo, retry, take over, answer and route are not in `createApi` or `ClientDeps` (a self-asserted `client: true` is no proof of the owner); they are registered in F7.5's `approval-grants.ts` through `orca.panels.handle`, and the CLI versions run through F7.5's TTY and panel-code flow. Retry spends money and Take over stops runs, so they sit behind the same channel. (applies to: 10)
17. "Coming up" follows forward graph direction, not link names (F10-c): Support's UI branch is a forward `no` link from Route, so the walk takes every outgoing link that is not a back-edge. (applies to: 3)

## Design

### Card and view types (applies to: 1)

New types in `src/shared/views.ts`, next to `RunListQuery` and `WorkItemSummary`:

```ts
export type ApprovalKind = "brief" | "plan-gate" | "release-gate" | "ui-check" | "escalation" | "decision" | "route";
export type ApprovalFilter = "all" | "plans" | "ui" | "escalations";
/** F5.6 `awaiting.code` values of kind escalation. */
export type EscalationReason = "rework-limit" | "gate-timeout" | "stage-time" | "lead-never-started" | "flow-problems" | "command-stopped";

export interface ApprovalsQuery { filter?: ApprovalFilter; projectId?: string; workspacePath?: string; allProjects?: boolean; limit?: number /* 1..200, default 50 */ }  // F5.6 selector
export interface ApprovalLink { kind: "plan" | "run" | "run-report" | "lead" | "item"; label: string /* "Open plan" | "Open run" | "Open run report" | "Open" */ }
export interface ApprovalAction { name: "approve" | "send-back" | "retry" | "take-over" | "answer-yes" | "answer-no" | "route"; label: string; enabled: boolean; why: string | null; needsNote: boolean }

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
  escalation: { reason: EscalationReason; round: number; limit: { rounds: number; used: number; next: number } | null; lastFinding: string | null } | null;
  decision: { point: string | null; question: string } | null;   // decision card
  route: { code: string; choices: { workstream: string; block: string | null; label: string }[] } | null;   // route card
  evidence: null;                // F21
  advice: null;                  // F22
  run: { id: string; leadAgentId: string; team: string | null; round: number; rounds: number; progress: { done: number; total: number } } | null;
  worktreePath: string | null;   // shown by Take over
  links: ApprovalLink[];
  actions: ApprovalAction[];
  retryModel: string | null;     // label only: "Claude · Opus 5.5"
}

export interface ApprovalCounts { waitingOnYou: number; byKind: Record<ApprovalKind, number>; byFilter: Record<ApprovalFilter, number>; escalated: number; waitingOnLeads: number; oldestSince: string | null; approvedToday: { byYou: number; byLeads: number } }
export interface ApprovalLast { actionId: string; cardId: string; message: string; at: string; undoable: boolean; undoUntil: "next-block-start" | null }
export interface ComingUpEntry { item: { id: string; label: string; title: string }; gate: string; gateKind: "plan-gate" | "release-gate" | "ui-check"; after: string | null; hops: number; uncertain: boolean; run: { id: string; team: string | null; progress: { done: number; total: number } } | null }
export interface MemberPlanRow { taskId: string; title: string; role: string | null; member: string | null; status: "pending" | "approved" | "rejected"; text: string; verdict: string; delivered: boolean; updatedAt: string }
export interface MemberPlanRun { runId: string; title: string; team: string | null; item: { id: string; label: string } | null; counts: { waiting: number; sentBack: number; approved: number }; plans: MemberPlanRow[] }
export interface ApprovalsView { scope: { projectId: string | null; allProjects: boolean; reason: "no-focused-project" | null }; filter: ApprovalFilter; cards: ApprovalCard[]; counts: ApprovalCounts; last: ApprovalLast | null; comingUp: { entries: ComingUpEntry[]; total: number }; memberPlans: MemberPlanRun[]; problems: string[]; at: string }
export type ApprovalError = "stale" | "gone" | "note-required" | "unsupported" | "not-owner" | "final" | "grant-failed" | "host-failed" | "failed";
export interface FactorySummary { scope: ApprovalsView["scope"]; intake: number; automations: { name: string; lastRunAt: string | null; state: "ran" | "skipped" | "error" | "never"; reason: string | null }[]; inFlight: number; shippedThisWeek: number; escalations: number; waitingOnYou: number; at: string }
export type ApprovalResult = { ok: true; message: string; last: ApprovalLast | null; worktreePath?: string } | { ok: false; error: ApprovalError; message: string };
```

`worktreePath`, `retryModel`, `decision` and `route` are the only fields beyond what the boards draw (the last two are the new card kinds of Decision 14): Take over says it "gives you its worktree", and Retry's label is "Retry on Opus 5.5" in the design.

### Sources and what each card reads (applies to: 5)

| Card | Source | Notes |
| --- | --- | --- |
| `brief` | `store.leads()` with `brief` set and not `confirmedBy`, lead not ended; `LeadView.pendingBrief` already projects it (`src/shared/views.ts`, `PendingBriefView`) | Only the one-off "Brief to confirm": a stage's brief is worker-held (F5.6) and never a card. Goal, acceptance count, roles, task count from `PendingBrief`; `since` = `PendingBrief.at`; `ad-hoc run · <project>`; links Open (focus the lead). Action: approve only ("Confirm and start", the existing `confirmBrief` path, Decision 15). |
| `plan-gate`, `release-gate` | Items with `flow.awaiting.kind: "gate"` (code `gate-waiting`) at an Approval gate block; the gate's `purpose` (F5.6) picks the kind: `plan` is `plan-gate`, anything else `release-gate` | F9's `why` text, plan path and digest, review state, run (the stage that produced the plan). Links Open plan, Open run report. Actions approve, send-back. Approve at a release gate is labelled "I released it" (Decision 13). |
| `escalation` | Items with `flow.awaiting.kind: "escalation"` and their last run | `code` is the `EscalationReason` (F9 and F5.6 names); F9's `why` text; `limit` from F9's `{ limit, used, nextRound }`; `lastFinding` from the run's last send-back feedback (`Run.signals`, F5.5) or the failing check. Actions: `rework-limit` and `command-stopped` carry Retry and Take over; `stage-time` and `lead-never-started` carry Take over; `flow-problems` carries only Open item; `gate-timeout` carries approve and send-back instead (Decision 2). |
| `decision` | Items with `flow.awaiting.kind: "decision"` (code `decision-sent-to-you`) | The question and the decision point from F8; actions Answer yes and Answer no (F8 input `decision`, by `owner`). |
| `route` | Items with `flow.awaiting.kind: "route"` (codes `no-rule`, `no-project`, `unknown-workstream`, `invalid-flow`, `unknown-block`) | The code's text and the workstream and block choices from F7's flow index; action Pick a route (F7 `routeItem`, actor `user`). Replaces the old `no-route` escalation. |
| member plans | `Run.tasks[].plan` of live runs with `planApproval` | Read-only; never in `cards`. |

`since` for gates is the gate visit's `at` (`WorkItemVisit.at`, `src/shared/work-items.ts:33`, `currentVisit` at `:216`), and for escalations, decisions and routes `flow.awaiting.at`; for a member plan it is `BoardTask.updatedAt`. A card whose source can't be read for a reason other than "absent" is reported in `view.problems` rather than dropped silently (see Risks).

### Counts and filters (applies to: 1)

One pure function `summarize(cards, memberPlans, approvedToday)` in `src/shared/approvals.ts` computes every number; `filterCards(cards, filter)` implements Requirement 7. `waitingOnYou = cards.length` before filtering and `counts` never read the filtered list. The sidebar "4 waiting · oldest 2 h" is `waitingOnYou` and `now - oldestSince`. "Approved today" is `byYou` (today's `you` / `gate-approved` events, F5.6's table, less those a `you` / `undone` event names in `data.undoes`) and `byLeads` (member plans with `plan.decidedAt` today).

### Actions (applies to: 6)

The handlers `approveCard`, `sendBackCard`, `retryCard`, `takeOverCard`, `answerDecision`, `routeCard` and `undoLast` are panel-only (Decision 16); each runs, per card kind:

1. Read the card again from the sources (never trust the client's copy); `gone` if absent, `stale` if `revision` differs, `unsupported` if the action is not on the card, `note-required` for send-back with a blank note. There is no agent-caller check to make: an agent has no way to reach a handler, because none is on the socket, and the CLI versions need the panel code (F7.5). `not-owner` is the answer when a code-gated CLI request fails its code.
2. `approve` on a one-off brief: the existing `confirmBrief` path (`src/worker/api.ts:412`), which records `confirmedBy: "panel"` and tells the lead to run kickoff, plus a `you` / `brief-confirmed` event. The message: `Confirmed "<title>". The lead starts the team now.`
3. `approve` on a gate: the F7.5 grant first, then F9 `gates.approve(itemId, blockId)`. At Plan approval the grant is a `plan` record bound to the plan digest, which Build's start consumes. At a release gate it is a `gate` record with scope `{ repo, itemId, blockId, visitAt }`; the transition marks the item `shipped` when `gates.runReleaseStage` is false, else follows the approved link to Release (Decision 13). If the grant is refused (fail closed) the gate stays waiting and the result is `grant-failed` with the typed F7.5 error. Event `you` / `gate-approved`. Message, as in the design: `You approved the plan for #53. Build starts it after #36.`; at a release gate `You marked #53 as released.`
4. `send-back`: F9 `gates.sendBack(itemId, blockId, note)` (the "changes" link; the owner's own send-back is counted in `flow.tries` and never blocked, F5.6 rework rule 5); the note goes to the previous stage's brief. Event `you` / `gate-sent-back`. Message: `You sent the plan for #53 back to Planning.`
5. `retry`: F9 `gates.retry(itemId)`: for `rework-limit` it adds one round past the limit (`flow.extraRounds[block] += 1`) on the same model and follows the link at once; for `command-stopped` it asks F8 to run the command again (Q9). Event `you` / `retried`. Message: `#46 goes to a third round on Claude · Opus 5.5.`
6. `take-over`: see below. Event `you` / `taken-over`. Message: `You took over #46. Its run stopped and the worktree is yours.` plus `worktreePath`.
6a. `answerDecision` and `routeCard`: `answer-yes` and `answer-no` call F8 `handle(itemId, { kind: "decision", answer, by: "owner" })` (F8 writes the `decided` event); `route` calls F7 `routeItem` with the chosen target and actor `user` (F7 writes `routed`). Both are final at once.
7. Journal: write the `last` record (message, card id, F7.5 record id, item, block, at, `undoable` per Decision 5) in the journal folder of Decision 6 and the `you` event through the event log (`src/worker/event-log.ts`, `EventLog.append`, the action names of F5.6's table). A failure after a transition is not rolled back silently: the result reports what was done and what failed.

### Undo (applies to: 6)

`undoLast({ actionId })` (panel-only) is valid when `last.actionId` matches, `last.undoable` is true and F8 reports that the block after the gate has not started for that item since `last.at` (seam `engine.blockStartedSince(itemId, at)`; at Plan approval this is the same fact as the `plan` record being unconsumed). Then: F7.5 `undoApproval` (audit entry, the `approval-undone` event is F7.5's), F9 `gates.reopen(itemId, blockId)`, clear `last`, `you` / `undone` event with `data.undoes`. Otherwise `final`. If the revoke succeeds but the reopen fails, the result says so and `last` is kept so the owner can retry. The window closes by itself: `approvals` returns `last: null` once the block has started.

### Take over (applies to: 7)

Implemented in `src/worker/approval-actions.ts`: (1) `Store.mutate(runId, run => endRun(run, { endReason: "taken-over", ... }))`, a no-op when already closed; (2) `store.patchLead(leadTerminalId, { endedAt })`; (3) `adapter.closeTerminal` for each live member and the lead, best effort, each failure recorded in the message, not thrown; (4) F9 `gates.takeOver(itemId)` sets `flow.takenOver = { at, worktreePath }` and status `needs` (the engine skips the item, F8); (5) result `{ ok: true, worktreePath: lead.path, ... }`. `EndReason` gains `"taken-over"` (`src/shared/collab.ts:160`); its consumers (normalization, `src/worker/store.ts`, `src/worker/collab.ts`; the `src/ui/strings.ts` label is left to F11) are found with `rg "lead-closed|lead-gone"` and `codegraph impact EndReason`. The member whose terminal can't be closed is reported, and the worktree path is returned either way.

### Coming up (applies to: 3)

`comingUp(items, flows, runs, now)` in `src/shared/coming-up.ts`, pure. For each item whose `flow.workstream` is set, that is `open`, `working` or `waiting`, has no `flow.takenOver` and is not at a gate, take its current block (`flow.block`, a block id) in its workstream flow and walk the graph forward to the nearest Approval gate block. Forward means graph direction, not link names (F10-c): the walk takes every outgoing link (`yes`, `no`, `approved`, `next`, cross-workstream targets) except back-edges, which are links to a block that is an ancestor on the current walk from Start (the `changes` and rework loops are back-edges whatever they are called, and Support's UI branch is a forward `no` link from Route, so it is followed). Breadth-first order gives the nearest gate. `hops` is the number of blocks walked, `after` is the name of the block just before the gate ("QA" in "Reaches you after QA"), `uncertain` is true if a Decision block was crossed on the way (its answer isn't known yet). A flow with no reachable gate gives no entry; the gate's `purpose` gives `gateKind`. Sort by `hops`, then by item `updatedAt`. `run.progress` comes from `runCounts` (`src/shared/run-counts.ts`) for the live run serving the item. The design's sample: "Merge and release: #36 Rebrand Ensemble to Conductor / Reaches you after QA · plan-build is at 4 of 11 tasks". The response holds the first five entries and `total`. Source of flows and items: F8's flow loader (`.conductor/workstreams/<name>.flow.json`, read from the project root checkout, umbrella decision 5) and `WorkItems.all()` (`src/worker/work-items.ts`).

### Project scope (applies to: 8, 11)

`approvals` and `factorySummary` take F5.6's selector `{ projectId?, workspacePath? }` plus `allProjects`. Resolution order: `allProjects: true` (no filter) → `projectId` → `workspacePath` (mapped to its project) → saved switch (`orca.storage "panel.allProjects"`) with the focused project from the extracted helper. Items match by F5.6's `projectId` (fall back to `projectsByPath` for items created before it, `src/worker/runs-list.ts`); leads by `LeadSession.projectId` through `resolveProjects`. The CLI: `--project <id|path>` and `--all-projects`; with neither, the project of the current directory (`request.cwd`), else all.

### CLI (applies to: 9)

```
orca-conductor approvals [--filter all|plans|ui|escalations] [--project <id|path>] [--all-projects] [--limit <n>]
orca-conductor approvals show <card-id>
orca-conductor approvals approve <card-id> [--revision <r>]          (code-gated, except a one-off brief)
orca-conductor approvals send-back <card-id> --note <text>           (code-gated; "-" reads the note from stdin)
orca-conductor approvals retry <card-id>                             (code-gated)
orca-conductor approvals take-over <card-id>                         (code-gated)
orca-conductor approvals answer <card-id> yes|no                     (code-gated)
orca-conductor approvals route <card-id> <workstream>[/<block>]      (code-gated)
orca-conductor approvals undo                                        (code-gated)
orca-conductor factory summary [--project <id|path>] [--all-projects]
```

List output, one line per card: `<kind>  <where> · <title> · waiting <age> · <summary>`, then a header `N waiting · oldest <age>`, "Coming up" and "Plans waiting for a team lead" lines; `--json` prints `ApprovalsView`. A card id that is a unique prefix works. `note`, `filter` and `revision` go into the `VALUED` flag set (`src/worker/client.ts:33`); `--all-projects` is a switch. `src/cli/orca-conductor.ts` forwards arguments unchanged and needs no change. The two read commands (list, show) and `factory summary` go over the socket and call `api.approvals` and `api.factorySummary`. Every action command goes through F7.5's TTY and panel-code flow, not a flag: the CLI asks the worker to open an action request for the card and revision, the panel shows a six-digit code, the owner types it at the TTY prompt, and the worker runs the same handler the panel button runs (three wrong codes or 120 seconds end the request, as F7.5 defines). Without a TTY the command refuses. A one-off brief's `approve` is the existing unauthenticated `confirm` path (Decision 15). `factory summary` is a read command F10 registers; F5.6 and F9 own the other `factory` subcommands (the `--project` selector is F5.6's).

### Fixture contract for M3 (applies to: 12)

`tests/fixtures/approvals-view.ts` exports `APPROVALS_FIXTURES`: named `ApprovalsView` objects with a fixed clock (`at`): `sidebar` (the four sidebar cards: brief "Keyboard shortcuts help", plan gate "#142 Dark mode toggle · T4", UI check "#138 Settings page layout", escalation "#131 Export to CSV", filter all, oldest 2 h), `decision-route` (a decision card and a route card, filter all), `factory` (UI check #52, plan gate #53 with the Jev-less advice null, escalation #46 with `limit: { rounds: 2, used: 2, next: 3 }`, Coming up #36, member plans T1–T4 of the dark-mode run), `empty` (no cards, the empty-state text), `last-action` (an undoable approval), `no-focused-project`, `filtered-ui`. `APPROVALS_FIXTURES` also holds one `FactorySummary` (`summary`, with two automations, one that ran and one that errored). `tests/approvals-fixtures.test.ts` builds each from fake sources through `buildApprovals` and `buildFactorySummary` and asserts the result equals the fixture, so the fixture and the worker cannot drift. F11 imports the same objects into `dev/make-fixtures.ts` and the fake `window.orca` (`dev/fake-orca.js`) and adds the harness states and Playwright tests; there is no UI task in F10 (Tasks section).

## Constraints

1. Follow AGENTS.md: two-space indentation, double quotes, semicolons, named exports; Store.mutate for run changes (no in-place edits, return the original run for a no-op); no Orca calls in `src/shared/`; no new dependencies; do not hand-edit `dist/`.
2. Shared contracts change deliberately: run `codegraph impact` on `src/shared/collab.ts`, `src/shared/views.ts` and `Store` before editing; `TaskPlan.decidedAt` and `EndReason "taken-over"` are additive and legacy runs and archives load unchanged.
3. Agent-facing text stays in `src/shared/prompt.ts`; UI copy stays in `src/ui/strings.ts`. F10 serves data and message strings for results, but touches no file under `src/ui/` or `docs/designs/`.
4. An agent can never approve or act on a card. F10 adds no `agent-team` command for approvals and puts no action on `createApi` or `ClientDeps`; the handlers are registered only in F7.5's `approval-grants.ts` with `orca.panels.handle`, and the CLI actions need F7.5's TTY and panel code.
5. Take over and Retry never run git or delete files; take over closes terminals only (Decision 7).
6. Preserve distinct failures: transport, worker and host errors keep their own codes; a rejected command is never reported as success.
7. Project scope: a card never appears in a project other than its own, and "All projects" is the only way to see across projects.
8. F10 depends on F5.6, F7.5, F8 and F9 modules that are not on `main` yet. Their seams are listed in Open Questions Q1 and used behind small interfaces defined in `src/worker/approvals.ts`, so the unit tests use fakes and the real modules plug in without changing F10's contract. Names of shared state and events come from F5.6 only.

## Risks

K1 — the F8/F9/F7.5 modules differ from the seams this plan assumes, and F10 is built against stale names — level 3 — guard: define the seams as injected interfaces in `src/worker/approvals.ts`, confirm the names against the merged F8/F9/F7.5 plans before task 5, and keep fakes in the tests — phase 1
K2 — an agent, which runs as the same OS user, reaches an owner action (approve, retry, take over) and approves its own gate or spends money — level 5 — guard: stop and ask the owner before shipping any owner action; keep every action off `createApi` and `ClientDeps`, register them only in `approval-grants.ts` with `orca.panels.handle`, and test that no grant name is in either object — task 10
K3 — Take over closes the wrong terminals or touches work in the worktree, losing uncommitted work — level 5 — guard: close only terminals recorded for that run's lead and members, never run git or delete files, and stop and ask the owner before any live take-over test against real work — task 7
K4 — undo succeeds after the next block started, or revokes a grant that was already used — level 4 — guard: the window check is F8's `blockStartedSince`, the single-use rule is F7.5's, and tests cover approve, next block start, undo refused as `final` — task 6
K5 — the header count, the filter counts and the card list disagree after a change — level 3 — guard: one `summarize` function for all numbers and a test that sums `byKind` to `waitingOnYou` for every fixture — task 1
K6 — a card for an item in another project shows up in the focused project, or disappears from All projects — level 3 — guard: scope tests with two projects, an item with no project id and a lead with an unknown project — task 11
K7 — a stale card is acted on (the plan changed after the owner looked) — level 4 — guard: every action carries `revision`; the worker re-reads the source and refuses with `stale` — task 6
K8 — the Release gate Approve marks an item shipped when nothing was released, or starts the untested Development Release stage — level 4 — guard: Approve means "I released it myself" and ends the item as shipped, Release starts only when `gates.runReleaseStage` is true (default false), and tests cover both settings — task 6

## Open Questions

Q1 — What are the exact names and shapes of the F5.6, F7.5, F8 and F9 seams F10 calls (the F7.5 `plan` and `gate` grants and `undoApproval`, the code-gated action request for CLI actions, F9 `gates.approve`, `sendBack`, `retry`, `reopen`, `takeOver`, F8 `handle` for a decision and `blockStartedSince`, F7 `routeItem`, the flow loader)? This plan assumes the shapes in Design and Constraints 8; F7.5 must declare the gate-record grant (called `grantGateApproval` here) and a generic code-gated request for card actions. — blocks: none — pick: confirm against the F7.5, F8 and F9 plans once they are drafted, and adjust task 5, 6 and 7 interfaces only
Q2 — Should briefs, release gates, decisions and routes count in "Waiting on you"? — blocks: none — pick: yes (Decision 1); Rohit confirmed by "apply all", and the design header text is updated in F11
Q3 — The design offers Undo after Retry and Take over, but the run starts or stops at once. Should those be undoable, for instance by delaying the retry start by a short grace period? — blocks: none — pick: no; Confirm and start, Retry and Take over are final (Decision 5), and the confirmation text says so
Q4 — Which actions does a `flow-problems` escalation have, since its fix is editing the flow? — blocks: none — pick: only Open item in M2; the flow editor is F13
Q5 — Which filter holds Release gate, decision and route cards? — blocks: none — pick: Plans, shown by kind inside it
Q6 — After a take over, should the item stay `needs` or become `ended`? Who returns it to the factory? — blocks: none — pick: `needs` with a note, and a later "Return to factory" action (F13), so the owner's work is not lost
Q7 — Can Take over also bring the worktree to the front in Orca (activate the workspace), or only return its path? The adapter has `focusTerminal` and `openFile` but no activate-workspace call. — blocks: none — pick: return the path and workspace id, and let F11 offer "Open worktree" with the existing call
Q8 — Is the saved All projects switch (`panel.allProjects`) the right default for the CLI, or should the CLI always use the current directory's project? — blocks: none — pick: the current directory's project, else all, with `--all-projects` to override
Q9 — What F8 input re-runs a command block that stopped (`command-stopped`) when the owner presses Retry? F5.6 and F8 declare none. — blocks: none — pick: F9's `gates.retry(itemId)` asks F8 to run the same command again; F5.6 must declare the input name (the closest F5.6 name today is F8's `handle(itemId, input)`)
Q10 — Add `gates.runReleaseStage` (boolean, default false) to F5.6's `factory.json` gates section: F5.6 must declare it (the lead adds it); until then F10 treats a missing key as false. This replaces F5.7 Q6 ("Release selectable only"): Release follows the Release gate's Approve only when the key is true (F5.7-c). — blocks: none — pick: default false, so Release never starts without the owner turning it on
Q11 — Plan check and other design text: the design's header says "Waiting on you counts plan gates, UI checks and escalations"; F11 must update the design canvas and sidebar text to the wider count (Decision 1). — blocks: none — pick: record in F11's tasks

## Tasks

### 1. Card types, counts, filters and ordering
- Role: `builder-core`
- After: none
- Files: `src/shared/views.ts`, `src/shared/approvals.ts`, `tests/approvals-core.test.ts`
- Detail: Add the types from Design "Card and view types" to `src/shared/views.ts` (seven card kinds, `FactorySummary`). `src/shared/approvals.ts` (pure): `cardId`, `sortCards` (oldest first, ties by id), `filterCards`, `summarize` (all counts), `waitingSeconds`, the filter mapping and the action list per kind and per escalation reason (F5.6 `awaiting.code` names). Run `codegraph impact` on `src/shared/views.ts` first.
- Done when: `npm test -- tests/approvals-core.test.ts` passes with cases for ordering and ties, each filter, counts that do not change with the filter, `byKind` summing to `waitingOnYou` including decision and route, the action list for each escalation reason, and empty input; `npm run typecheck` passes.

### 2. Plan verdict time and the taken-over end reason
- Role: `builder-core`
- After: none
- Files: `src/shared/collab.ts`, `src/worker/store.ts`, `tests/task-board.test.ts`, `tests/archive.test.ts`
- Detail: `TaskPlan.decidedAt?: string`, set by `reviewPlan` (`src/shared/collab.ts:895`) on approve and reject; `EndReason` gains `"taken-over"` and `endRun` accepts it with outcome `cancelled` and note. Update every consumer found by `rg "lead-closed|lead-gone"`; the run-report label for the new reason is F11's (UI copy, `src/ui/strings.ts`). Legacy runs without the fields load unchanged.
- Done when: `npm test -- tests/task-board.test.ts tests/archive.test.ts tests/plan-run.test.ts` passes with a test that `reviewPlan` sets `decidedAt`, a closed run ended `taken-over` archives and reloads, and a legacy plan without `decidedAt` normalizes; `npm run typecheck` passes.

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
- Detail: One record in `~/.orca-conductor/approval-journal/last.json` (its own folder, never `approvals/`, which F7.5's store reads as records), atomic write, mode 0600, through `src/worker/atomic-write.ts` and the `validateFactoryPaths` rules used by `src/worker/event-log.ts`; read, replace, clear; a corrupt file reads as none and is logged once.
- Done when: `npm test -- tests/approvals-log.test.ts` passes with a temp state root cleaned up after, covering write, replace, clear, restart (new instance reads it), a corrupt file, and that F7.5's record store, pointed at the same state root, reads no damaged record because of the journal; `npm run typecheck` passes.

### 5. Queue builder in the worker
- Role: `builder-core`
- After: 1, 2, 3, 4
- Files: `src/worker/approvals.ts`, `tests/approvals.test.ts`
- Detail: `buildApprovals(deps, query)` with injected sources: store, work items, flows, F9 gate waits, F7.5 records, the journal, the event log, the clock. Define the seam interfaces here (Q1). Builds brief, gate, escalation, decision and route cards from `flow.awaiting`, member plan rows, `approvedToday` (from `gate-approved` and `undone` events and `decidedAt`), Coming up, and applies the F5.6 selector and filter. `problems` for unreadable sources.
- Done when: `npm test -- tests/approvals.test.ts` passes with fake sources for: each card kind and field, oldest first, a one-off brief ("ad-hoc run"), no card for a worker-held stage brief, escalation codes `rework-limit` and `command-stopped` with Retry, gate-timeout escalation with approve and send-back, a decision card with Answer yes and no, a route card with choices, member plans never in `cards`, `approvedToday` from events (an undone approval not counted) and from `decidedAt`, an unreadable source reported not dropped; `npm run typecheck` passes.

### 6. Gate actions and undo
- Role: `builder-core`
- After: 5
- Files: `src/worker/approval-actions.ts`, `tests/approval-actions.test.ts`
- Detail: Plain functions with injected dependencies: `approveCard` (brief, plan gate with the `plan` grant, release gate with the `gate` grant), `sendBackCard`, `undoLast`, the `ApprovalError` codes, F5.6's `you` event names and the journal write (Design "Actions" and "Undo"). Registration is task 7.
- Done when: `npm test -- tests/approval-actions.test.ts` passes for: brief confirm; plan gate approve (grant then transition; refused grant leaves it waiting); release approve shipping the item, and starting Release only with `runReleaseStage`; send back with and without a note; stale, gone, unsupported; undo before and after the next block, revoke ok with reopen failing; `npm run typecheck` passes.

### 7. Retry, take over, answer and route
- Role: `builder-core`
- After: 5
- Files: `src/worker/approval-owner-actions.ts`, `tests/approval-owner-actions.test.ts`
- Detail: `retryCard` (F9 `gates.retry`: `rework-limit` adds a round; `command-stopped` re-runs the command), `takeOverCard` (Design "Take over": run ended `taken-over`, terminals closed, `flow.takenOver` set), `answerDecision` (F8 input `decision` by `owner`) and `routeCard` (F7 `routeItem`, actor `user`), with the same error codes, events and journal as task 6.
- Done when: `npm test -- tests/approval-owner-actions.test.ts` passes for: retry of `rework-limit` and of `command-stopped`; take over (run closed `taken-over`, terminals closed, a close failure reported, path returned, `flow.takenOver` set, no git call); decision answered yes and no; route picked; stale and gone refusals; none of them undoable; `npm run typecheck` passes.

### 8. Panel-only registration and read API
- Role: `builder-core`
- After: 5, 6, 7
- Files: `src/worker/approval-grants.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `tests/worker.test.ts`
- Detail: Register `approveCard`, `sendBackCard`, `retryCard`, `takeOverCard`, `answerDecision`, `routeCard` and `undoLast` in F7.5's `approval-grants.ts` with `orca.panels.handle` only (F7.5 owns the file; F10 adds these handlers beside its grants and code flow), not in `createApi` and not given to `handleClient`. Add the read handlers `approvals`, `approvalCounts` and `openApprovalLink` to `createApi` (`src/worker/api.ts:185`); extract the focused-project lookup of `state()` (`:242`) so `approvals` and `state` share it; `openApprovalLink` resolves the card's link server-side (plan file through the existing `openFileAt`, run through `focus`, report through `openReport`). `src/worker/main.ts`: approvals depend on the same change sources (`store.onChange`, `workItems.onChange`, `eventLog.onChange`), so the existing `changed` post carries them; add the F7.5 and F9 change hooks. The brief's "Confirm and start" keeps `api.confirmBrief` and adds the `brief-confirmed` event.
- Done when: `npm test -- tests/worker.test.ts` passes with fake Orca for: `api.approvals` for the focused project, with `allProjects`, with `workspacePath`, with no focused project (`no-focused-project`), each panel handler reachable through the fake `orca.panels.handle` and not through `handleClient`, `confirmBrief` writing `brief-confirmed`, `openApprovalLink` for each link kind; `npm run typecheck` passes.

### 9. CLI commands
- Role: `builder-core`
- After: 8
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Detail: `approvals` list and show over the socket, and the action subcommands through F7.5's TTY and panel-code flow (Design "CLI"); `factory summary`; add `note`, `filter`, `revision` to `VALUED` (`src/worker/client.ts:33`) and `--project <id|path>` (F5.6 selector); help text in `CLIENT_HELP` (`:69`); text and `--json` output; prefix match for card ids; `-` reads the note from stdin as the other commands do. No action is sent as a plain socket request.
- Done when: `npm test -- tests/client.test.ts` passes for: list text and JSON, `--filter`, `--all-projects`, `--project` as id and as path, `show`, an action command refused without a TTY, with a wrong code and with the right code (fake F7.5 flow), send-back without `--note` refused with usage, take-over printing the worktree path, answer, route, undo, an unknown or ambiguous card id, `factory summary`, and that `confirm` is unchanged; `npm run typecheck` passes.

### 10. Owner-only and fail-closed tests
- Role: `builder-tests-docs`
- After: 6, 7, 8, 9
- Files: `tests/approvals-owner.test.ts`
- Done when: `npm test -- tests/approvals-owner.test.ts` passes: the object `createApi` returns and `ClientDeps` contain none of `approvalAct`, `approvalUndo`, `approveCard`, `sendBackCard`, `undoLast`, `retryCard`, `takeOverCard`, `answerDecision`, `routeCard`, and the socket server answers each of those names as unknown; the handlers are registered with `orca.panels.handle` only; a request with `client: true` and no agent terminal cannot run any action; no `agent-team` tool name contains `approvals`; a grant that F7.5 refuses leaves the gate waiting and the card listed; a replayed approve is `gone`.

### 11. Project scope tests
- Role: `builder-tests-docs`
- After: 8
- Files: `tests/approvals-scope.test.ts`
- Done when: `npm test -- tests/approvals-scope.test.ts` passes with two projects: focused project only, `allProjects`, explicit `projectId`, a `workspacePath`, an item without a project id matched by path, a lead with an unknown project, counts that follow the scope, and the saved switch.

### 12. Factory summary
- Role: `builder-core`
- After: 5
- Files: `src/worker/factory-summary.ts`, `src/worker/api.ts`, `tests/factory-summary.test.ts`
- Detail: `buildFactorySummary(deps, selector)` and `api.factorySummary`: Intake (items in the Inbox: `flow` null or `flow.awaiting.kind` `route`, status open or needs), Automations (for each `data.automation` the newest `automation` / `sweep-ran` event of the project: `lastRunAt` is its `at`, `state` from `data.result`, `reason` from `data.reason`; `never` when none), In flight (`flow.workstream` set, status working or waiting, no `flow.takenOver`), Shipped this week (items with a `conductor` / `shipped` event in the last 7 days, counted once per item) and Escalations (cards of kind escalation), plus `waitingOnYou` from the same card list as `api.approvals`.
- Done when: `npm test -- tests/factory-summary.test.ts` passes with fake sources for: each count, an automation with a `ran` and a later `error` event (the newer wins), no events (`never`), two projects and `allProjects`, a shipped event 8 days old not counted, an item shipped and re-shipped counted once, and `waitingOnYou` equal to `api.approvals` counts; `npm run typecheck` passes.

### 13. Fixture contract for M3
- Role: `builder-tests-docs`
- After: 8, 12
- Files: `tests/fixtures/approvals-view.ts`, `tests/approvals-fixtures.test.ts`
- Detail: `APPROVALS_FIXTURES` as in Design "Fixture contract for M3", with the sidebar and Factory sample data of the design boards (names, ids, timings and strings quoted there), the `decision-route` view and the `summary`.
- Done when: `npm test -- tests/approvals-fixtures.test.ts` passes: each named view equals `buildApprovals` (and `summary` equals `buildFactorySummary`) output from the fake sources of the same name, `byKind` sums to `waitingOnYou`, and the file imports only types and pure data (no Orca, no fs).

### 14. Document the queue
- Role: `builder-tests-docs`
- After: 9, 13
- Files: `README.md`
- Done when: the README describes `orca-conductor approvals` (commands, filters, project scope, that actions need the panel code, undo until the next block starts, Release gate Approve meaning "I released it myself", take over) and `orca-conductor factory summary`, checked offline against `CLIENT_HELP` and the registered flags; `npm test -- tests/client.test.ts` still passes.

### 15. Review
- Role: `reviewer`
- After: 7, 10, 11, 14
- Files: none
- Done when: reviewer reports no blocker or major after checking the diff against this plan, the design boards named in Overview, the shared approval contract (as amended) and the tasks' test evidence; the reviewer runs no full gates.

## Acceptance

1. `api.approvals` returns brief, plan-gate, release-gate, escalation, decision and route cards oldest first with every field of Requirement 3, and member plans separately and read-only (`npm test -- tests/approvals.test.ts tests/approvals-core.test.ts`).
2. The sidebar sample (4 waiting, oldest 2 h) and the Factory sample (3 gates, Coming up 1, member plans T1–T4) are reproduced exactly by the worker from fake sources (`npm test -- tests/approvals-fixtures.test.ts`).
3. The empty queue returns zero counts, no cards and a view the UI can draw as "Nothing waiting on you"; no focused project returns `no-focused-project`, not an error (`npm test -- tests/approvals.test.ts tests/worker.test.ts`).
4. Filters All, Plans, UI and Escalations change only `cards`; the header count, `byFilter` and `byKind` agree in every fixture (`npm test -- tests/approvals-core.test.ts tests/approvals-fixtures.test.ts`).
5. The focused project, All projects, an explicit project id or workspace path and the saved switch each give the right cards and counts (`npm test -- tests/approvals-scope.test.ts`).
6. Approve, Send back, Retry, Take over, Answer and Pick a route work on their card kinds and are refused as stale, gone, unsupported or note-required when they should be; a refused grant leaves the gate waiting (`npm test -- tests/approval-actions.test.ts tests/approvals-owner.test.ts`).
7. No owner action is reachable from the socket: none is in `createApi` or `ClientDeps`, all are registered with `orca.panels.handle` only, and the CLI actions need the F7.5 panel code (`npm test -- tests/approvals-owner.test.ts tests/client.test.ts`).
8. Take over ends the run as `taken-over`, closes its terminals, sets `flow.takenOver`, returns the worktree path and runs no git command (`npm test -- tests/approval-owner-actions.test.ts`).
9. Plan approval Approve grants a `plan` record that Build's start consumes; Undo restores the gate and revokes the record before the next block starts and is refused as `final` after; Confirm and start, Retry, Take over, answers, routes and a shipping Release approve carry `undoable: false` (`npm test -- tests/approval-actions.test.ts`).
10. Release gate Approve marks the item `shipped`; Development's Release stage starts only with `gates.runReleaseStage` true (`npm test -- tests/approval-actions.test.ts`).
11. Coming up gives the design sample ("Merge and release: #36 ... Reaches you after QA · plan-build is at 4 of 11 tasks") and follows forward graph direction, including Support's `no` branch, skipping back-edges (`npm test -- tests/coming-up.test.ts`).
12. `api.factorySummary` gives Intake, Automations with last run, In flight, Shipped this week and Escalations, and its Waiting on you equals the approvals count (`npm test -- tests/factory-summary.test.ts`).
13. `orca-conductor approvals` and its subcommands print text and `--json` and match the API; `confirm` is unchanged (`npm test -- tests/client.test.ts`).
14. Legacy runs, plans and archives load unchanged; `npm test`, `npm run typecheck` and `npm run build` pass; no file under `src/ui/` or `docs/designs/` changed.

## Gates

1. Before task 5: the F5.6, F7.5, F8 and F9 plans are merged or approved, and their seam names are checked against Q1; the interfaces in `src/worker/approvals.ts` are adjusted to them. (proves: G1, G3)
2. After tasks 1, 5 and 11: `npm test -- tests/approvals-core.test.ts tests/approvals.test.ts tests/approvals-scope.test.ts` and `npm run typecheck` pass; the oldest-first order, the seven kinds, the counts and the project scope work on fake sources. (proves: G1, G2)
3. After tasks 6, 7, 8 and 10: `npm test -- tests/approval-actions.test.ts tests/approval-owner-actions.test.ts tests/approvals-owner.test.ts` passes: every action, stale and gone refusals, no action on `createApi` or `ClientDeps`, take over without git, fail-closed grant, Release approve shipping the item. (proves: G3)
4. After task 6: the undo tests pass for undo before and after the next block starts (Build's start consumes the `plan` record), revoke and reopen failure, and a restarted journal in its own folder. (proves: G4)
5. After task 3: `npm test -- tests/coming-up.test.ts` passes with the preset flows and the design sample. (proves: G5)
6. After tasks 9 and 13: `npm test -- tests/client.test.ts tests/approvals-fixtures.test.ts` passes; the fixtures equal the worker's output and the CLI matches the API. (proves: G6, G2)
7. After task 12: `npm test -- tests/factory-summary.test.ts` passes with the automation last run taken from `sweep-ran` events. (proves: G7)
8. Before any PR: the lead runs `npm test`, `npm run typecheck`, `npm run build` and `codegraph cycles` (when indexed) and commits with the regenerated `dist/`; no live Orca step is claimed. The live check (a real gate, escalation and take over on this repo, M2 exit) stays with the owner. (proves: G1, G2, G3, G4, G5, G6, G7)

## Not in scope

1. Any UI: the Approvals tab, the sidebar tab, the header badge, harness states and Playwright tests are F11 (M3). F10 has no task under `src/ui/` or `docs/designs/`.
2. UI check cards with screenshots and recordings (F21, M6), "Decided by Jev" and Jev advice (F22, M6), and the Jev score rows on cards.
3. Retry on another model and fallback chains (F16, M5).
4. Owner approval of member plans: team leads keep deciding them.
5. The approval records themselves, the gate engine, the retry counter and the why text (F7.5, F8, F9); F10 calls them.
6. Return-to-factory after a take over (F13), lead-decided decision blocks and an `agent-team decide` command (not supported in M2; the "team lead decides" fallback is for stage exit checks only), and the Run command and Stop buttons (F20).
7. Release actions: the factory never merges or releases on its own.
