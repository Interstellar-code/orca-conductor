# M2 F7: Routing rules
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: One pure function decides from kind, labels, mentioned files, request mode and the rule table: first matching active rule wins, a selected explicit target wins, and identical input gives identical output.
G2: A new or unrouted item ends in exactly one of three states, each with a recorded reason: routed to a workstream stage, `needs` (waiting for you to pick) or `escalated`.
G3: One evaluator `evaluateDecisionRule` answers a decision block's `rule` (F5.6 "Decision rules"); the Support Route rule (label `ui` or files under `src/ui/` answers no = UI fix, otherwise yes = code, to Triage) is one use of it, F8 calls it, and the default rule table matches the design's Settings table.
G4: Every action on the design's Inbox "Goes to" control and Settings > Intake routing table can be carried out: picking a target and testing a rule through the worker API and `orca-conductor` (`routing list`, `routing test`, `intake route`), adding, removing and reordering a rule through frame-only API handlers (no CLI write, F5.6 Decision 14).
G5: Each routing outcome appends one `conductor` event with an action from F5.6's table (`routed`, `needs-route`, `escalated`) carrying the item id and project id, so Activity and the Overview "routed today" count can be drawn.
G6: A routed item hands off without a gap: only the acknowledged current entry is queued; F8 rechecks it under admission lock and starts the oldest eligible entry per workstream. F7 finishes before F8's real-engine integration gate and live pilot.

## Overview

Roadmap context: F7, milestone M2. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md), section 4 F7, section 3.8 (Settings > Intake: "routing rules table (When, Goes to, First stage), Manual request → Conductor decides"), section 3.3 (decision points and fallbacks: "Inbox routing → you pick", F5.6 `decisions.route.fallback`), section 3.2 (Inbox "Goes to"). Depends on F5.6 (the `routing` section of `.conductor/factory.json`, the item fields `labels`, `goesTo` and `flow`, the event action table, the decision `rule`, the project selector, flow files and the flow validator) and F6 (item creation, the intake sweep, `intake add`). Unblocks F8 (its tick starts the queued item F7 routed, and it calls `evaluateDecisionRule`) and F10 (its `route` card calls `routeItem`, and a `needs` item is one of the things waiting on you). Every shared name here is F5.6's ([M2F5.6-FactoryContracts.md](./M2F5.6-FactoryContracts.md)); this plan defines none of its own. Approvals: routing starts nothing and accepts no approval, so it neither grants nor consumes an approval record ([shared-approval-contract.md](./shared-approval-contract.md); F7.5 owns records).

Owns rows: section 3.2 "Add a request ... 'Goes to' (a workstream stage, or 'Conductor decides')" (the routing half; F6 owns the form and `intake add`); section 3.8 "Intake ... routing rules table (When, Goes to, First stage), Manual request → Conductor decides" (the routing half; F6 owns GitHub on/off and Manual on/off); section 3.3 "Decision points without Jev: Inbox routing → you pick"; section 3.4 item 3 (the Route rule for Support). Not owned: "Routed by Jev · 0.91" chips and thresholds (F22, M6), the Settings and Inbox screens (M3/M4), the Decision block engine itself (F8).

The design screens, as drawn:

1. Inbox, "Add a request" card (`Factory.dc.html`): Title, Details, Kind (Feature, Bug, Chore) and `Goes to` with options `Conductor decides (Jev)`, `Development › Planning`, `Support › Triage`, `Docs › Write`. Help line under it: "Jev routes it when at least <route threshold> sure; otherwise you pick." Without Jev (M2) the Conductor decides option means: rules first, then you pick.
2. Inbox item chips: "Jev · Triage 0.92", "You routed" ("Jev said Fix at 0.71, below <route threshold>, so you picked"). M2 can only produce "You routed" and a new "Rule" chip; the confidence chips are F22.
3. Settings > Intake > "Routing rules", with an "Add rule" button and the columns When / Goes to / First stage: `label: bug` → Support › Triage; `label: feature` or `enhancement` → Development › Planning; `Manual request` → `Conductor decides` → "Planning or Triage"; `label: documentation` → Docs › Write.
4. Overview: "Conductor: 2 items routed today, 14 hand-offs". Activity: kind Conductor, text such as "Routed #43 to Support › Triage".
5. Workstreams canvas, Support flow: `Intake (GitHub issues · bug)` → decision `Route` "Which kind of bug is it?" with answers `code` (yes, to Triage) and `UI` (no, to UI fix), decision point `route` ("Inbox routing", fallback "You pick in the Inbox") in `WorkstreamFlow.js`.

What the worker must serve so these can be drawn: the rule table as rows with display text; a per-item routing outcome and reason; the list of items waiting for a pick (`needs`) with the targets they can be sent to; the routed count and events. What it must do: evaluate rules, route, record the pick, and evaluate any decision block's `rule` (the Route decision among them) for F8.

## Problem

1. Today an item is created `open` with no `visits` (`createWorkItemInput`, `src/shared/work-items.ts`, `WorkItems.create` in `src/worker/work-items.ts:94`) and nothing places it in a workstream. `WorkItemStatus` already has `needs` and `escalated` but no code sets them, and nothing says who starts an item once it is routed.
2. `FactorySettingsSchema` is `{ version: 1 }` (`src/shared/factory-settings.ts`); F5.6 declares the `routing` section and the rule shape, and nothing defines how its rules are matched.
3. `WorkItemSourceRef.label` is a single `string | null`, but a GitHub issue carries several labels. F5.6 adds `labels: string[]` to the item (F6 fills it); an item has no list of files at all, yet the Support Route rule needs "files under `src/ui/`".
4. `setStage` (`src/worker/work-items.ts:119`) always pushes a visit; "waiting for you" and "escalated" with a reason and no stage are written through F5.6's `WorkItem.flow.awaiting` (kind `route`).
5. The design shows a "First stage" column but the Support flow starts with a decision (Route) before its first team stage (Triage); how an item enters a flow is unspecified.

## Requirements

1. A rule is F5.6's `{ id, when, goesTo }`: `id` a unique slug; `when` is `RoutingCondition`, with optional `labels` (list), optional `kinds` (list of `feature`, `bug`, `chore`) and optional `filesUnder` (list of repo-relative directory prefixes), at least one present; `goesTo` is `{ workstream, block }` with flow and block **ids** (`block` null means enter at Start). Rules live in `routing.rules` of `.conductor/factory.json` (F5.6) and are read from the project root checkout on every routing call, so edits apply at once.
2. Matching: entries within a field are OR, fields within a rule are AND. Rules are tried in table order; the first matching active rule wins. A rule whose flow is absent or invalid is inactive and cannot shadow a later active rule.
3. Label matching is case-insensitive after trimming, exact on the whole label (`bug` does not match `debug`). Kind matching is exact on the item's `kind`. `filesUnder` matches a mentioned file when its normalized path equals the prefix directory or starts with it followed by `/` (`src/ui/` matches `src/ui/panel/a.tsx`, not `src/uix/a.ts`, not `docs/src/ui/a.ts`).
4. Routing requests have three explicit modes: `use-stored-target` uses the item's `goesTo` if present and otherwise evaluates rules; `force-rules` ignores stored `goesTo` and evaluates rules; `pick-target` uses the supplied target over every rule. `--auto` means `force-rules`. Targets are ids; CLI titles resolve case-insensitively to ids before storage.
5. A request with no explicit target and no matching rule follows `decisions.route.fallback` (F5.6; read from the settings, never hard-coded). The default, `send-to-owner`, and `hold` make it `needs` with reason "No routing rule matched": it stays in the Inbox until the owner picks a target. `escalate` makes it `escalated` (code `no-rule`). `team-lead` is not supported for this point in M2 (no lead-decided decisions) and is treated as `send-to-owner`. It is never silently dropped or given a default workstream.
6. An item is `escalated`, with a reason, when it cannot be routed at all: no project (`projectId` null), the named workstream has no flow file or fails flow validation, or the named block does not exist in it. A `needs` item stays `needs`; an escalated item is not retried until the owner re-routes it. The reason is stored in `flow.awaiting` (`kind: "route"`, `code`, `reason`, `at`) with item `status` `needs` or `escalated`; the codes are F5.6's `no-rule`, `no-project`, `unknown-workstream`, `invalid-flow`, `unknown-block`.
7. The default table, used when `routing` is absent, has five rules in this order: label `bug` → Support; labels `feature`, `enhancement` → Development; label `documentation` → Docs (skipped, with the rule shown as inactive, when no `docs` flow exists); kind `bug` → Support; kind `feature` → Development. Chores match nothing and wait for a pick.
8. First stage: when `goesTo.block` is absent the item enters the workstream at its Start block and the engine (F8) walks to the first team stage, running any decision on the way (Support: the Route decision). When `goesTo.block` is set the item enters at that block and skips the blocks before it. The Settings "First stage" column shows the first team stage that follows from the entry (Support → "Triage", Development → "Planning"), computed from the flow.
9. Routing adds an open entry visit with workstream ID, stage `target.block ?? resolvedFlow.start` and commit timestamp, clears route `awaiting`, leaves `flow` null and status `open`, and commits a durable route receipt with the outcome. Its identity is `(itemId, append-only visit ordinal)`; the receipt's operation ID binds that exact identity. A persisted monotonic item mutation revision, incremented under lock on every mutation, is independent of timestamps. Queue only after that receipt is acknowledged; F8 rechecks identity and acknowledgement under its admission lock. Order eligible entries by visit time then item ID. A `needs` or `escalated` outcome adds no visit and records its reason and receipt.
10. Under the item lock, refuse shipped or ended items regardless of visit or flow, active `flow.workstream` (including `takenOver`), or an open latest visit; permit a returned-to-Inbox item with a closed visit and no active flow. Replay of a matching committed receipt precedes these guards. Routing while paused chooses a target but starts nothing.
11. `evaluateDecisionRule(rule, facts)` evaluates F5.6's decision-block `rule`, `{ when: RoutingCondition[]; answer: "yes" | "no"; otherwise: "yes" | "no" | "undecided" }`: `answer` when any condition in `when` matches, else `otherwise`, with the same matching as requirements 2 and 3. Polarity is F5.6's: the Support preset ships `{ when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" }`, so yes is code (Triage), no is UI (UI fix), and an item with no signal goes to Triage and does not wait. F8 calls the function for every decision block that has a `rule`; F7 owns the function and nothing else about decision blocks. Only Plan check stays in code (F8).
12. Extra actions: pick a target for a `needs` or `escalated` item and re-run its table through F7.5's owner registry (its Decision 3 panel channel, or a panel-shown code for `intake route`); `api.routeItem` and plain socket calls refuse overrides. Read and test through `routing list|test`, `api.routing`, `api.routingTest`; manage the table through frame-only `api.routingAdd|routingRemove|routingMove`. No CLI settings write is exposed. Full and targeted settings saves share one project-scoped read–validate–write transaction and revision; stale full saves are refused. Structural errors and new invalid or duplicate rules are refused while unchanged stale rows can be reordered or removed.
13. Project scope is F5.6's selector: every routing API handler takes `{ projectId?, workspacePath? }` and the CLI takes `--project <id|path>`; `routing list` takes `--all-projects`.
14. Items carry `labels` and `goesTo` (F5.6; F6 fills them); the worker builds the file facts with `extractFiles(title + "\n" + details)`. See Design, Item inputs.
13. Items record all the labels the issue has and the files its text mentions, so rules can match: see Design, Item inputs.

## Decisions

1. Use `.conductor/factory.json` and `.conductor/workstreams/<id>.flow.json` (main moved from `.agents/` in 0.9.0; the umbrella text still says `.agents/`). `routing` is the F5.6 section; F7 defines how it is read and adds no second file, no item field and no event action.
2. Rule order is the array order in `factory.json`; first matching active rule wins. Missing or invalid flows make a rule inactive without shadowing later active rules.
3. "Conductor decides" runs the table on manual requests too (kind rules apply, labels are empty), as F5.6 settles: there is no `routing.manual` key. This reads the design's row "Manual request → Conductor decides → Planning or Triage" as feature → Planning and bug → Triage, so the default table has the two kind rules (requirement 7, last two) F5.6 also ships. The umbrella's three label defaults are kept in the same order.
4. No rule is `needs` by default, settled (review of PR 42; umbrella F7 item 3 is the outlier and the lead is fixing it): no project and broken targets escalate; no matching rule follows `decisions.route.fallback`, whose default `send-to-owner` is `needs` ("you pick in the Inbox"). The owner can set it to `escalate` or `hold` in Settings > Decisions, so F7 reads it and does not hard-code `needs`.
5. `escalated` and `needs` are the existing `WorkItemStatus` values (`src/shared/work-items.ts`); they carry the reason in F5.6's `WorkItem.flow.awaiting` (`kind: "route"`). F7 adds no `attention` field. The same text goes in the event's `meta`. No visit is added for either state, so an item waiting for a pick has `flow: { workstream: null, block: null, ... }` and no visit.
6. The routing function is pure and takes everything as input (item facts, rules, a flow index). Reading `factory.json`, listing flows, writing the item and appending events are in a worker wrapper. This follows AGENTS.md: shared domain logic stays independent of Orca and the clock.
7. Files are extracted from item text by a separate pure function (backticked or bare tokens that contain `/`, no `..` segments, no scheme, no leading `/`, normalized to repo-relative with forward slashes). Extraction is advisory and conservative; it never reads the repository. Q2 asks whether to also take a structured `files` field.
8. Event shape, from F5.6's action table: `kind: "conductor"`, `action: "routed"`, `actor: "conductor"` for a rule, `actor: "user"` for an explicit target or a pick. `needs` uses `needs-route`; `escalated` uses the shared action `escalated` with `data.code` the awaiting code (no separate `route-escalated`). Every event carries `itemId` and `projectId`. The Overview "routed today" count is the number of `routed` events that day regardless of actor.
9. The decision rule belongs to the decision block (F5.6 `rule`) and its evaluation to F7's shared `evaluateDecisionRule`; F8 only calls it. When the answer is `undecided` or the block has no `rule`, F8 applies the point's fallback (`decisions.<point>.fallback`). M2 does not support lead-decided decision blocks: the "team lead decides" fallback applies to stage exit checks only, and neither preset uses it for a decision.
10. A picked "Support › Triage" from the Inbox enters at Triage and so skips the Route decision. Rule routes with `block` null enter at the Start block and so run it. Q1 asks whether Support's Inbox option should enter at Start instead.
11. No Jev, no confidence numbers, no thresholds in F7. The `Conductor decides (Jev)` label stays in the design; M2 copy says "Conductor decides" and the help line is "Rules decide when one matches; otherwise you pick."
12. F7 records the entry visit and leaves `flow` null. `queuedItems` exposes the item, exact `(itemId, visit ordinal)` identity and bound receipt operation ID; only acknowledged current entries qualify. F8 rechecks both under admission lock and consumes visit timestamp then item-ID order. F7 never calls `startItem`.
13. Automatic initial routing uses F6's separate worker-only path. Every owner pick or `--auto` override uses F7.5's verified owner-action registry: bind its immutable full payload to project, item, mode, resolved target if any, expected visit and revision, and operation ID; derive authority from the verified channel, never caller-supplied identity or proof fields. The generic API/socket is read-only or rejects overrides, as does any host path without proven registration. Under the item lock validate expected visit and revision.

## Design

### Types (applies to: 1, 2)

New file `src/shared/routing.ts`. Rule, condition, decision-rule and item-field names are F5.6's; this plan imports them and defines only the facts and outcome types.

| Symbol | Meaning |
| --- | --- |
| `RoutingCondition` | F5.6's `{ labels?: string[]; kinds?: WorkItemKind[]; filesUnder?: string[] }`, at least one key, no empty arrays |
| `RoutingRule` | F5.6's `{ id: string; when: RoutingCondition; goesTo: { workstream: string; block: string \| null } }` |
| `DecisionRule` | F5.6's `{ when: RoutingCondition[]; answer: "yes" \| "no"; otherwise: "yes" \| "no" \| "undecided" }` |
| `RouteTarget` | `{ workstream: string; block: string \| null }` |
| `RouteFacts` | `{ kind; labels: string[]; files: string[]; projectKnown: boolean; request: { mode: "use-stored-target"; storedTarget: RouteTarget \| null } \| { mode: "force-rules" } \| { mode: "pick-target"; target: RouteTarget }; fallback }` |
| `FlowIndex` | `Map<workstream, { state: "valid"; blocks: Set<string>; start: string; firstTeamStage: (from: string) => string \| null } \| { state: "invalid"; reason: string }>`. Absent keys mean missing flows; invalid identities remain indexed. |
| `RouteOutcome` | `{ outcome: "routed"; target: { workstream; block }; via: "explicit" \| "rule"; ruleIndex?: number; reason: string }`, or `{ outcome: "needs"; code: "no-rule"; reason }`, or `{ outcome: "escalated"; code: "no-rule" \| "no-project" \| "unknown-workstream" \| "invalid-flow" \| "unknown-block"; reason }`; `FlowIndex` blocks and the target block are ids |

### Settings validation (applies to: 2)

F5.6 owns the Zod schemas for the rule and decision rule. Settings reads validate structure without rejecting stale flow references; list stale rows as inactive and allow removal. Full `saveFactorySettings` and targeted add/remove/move use the same project-scoped settings lock and revision: inside it read the latest complete settings, reject a full save whose expected revision is stale, apply the targeted edit or full replacement, validate old versus new and atomically replace the file while advancing the revision. Unchanged stale rows may be reordered or removed; new or changed rows require valid current targets and no duplicate IDs or conditions. Concurrent edits cannot resurrect removed rows or overwrite other settings. A matching existing rule whose flow exists but whose block is missing still escalates `unknown-block`. A refused write leaves the file and order unchanged.

### Pure functions (applies to: 1)

1. `matchesCondition(when, facts): boolean`, implementing requirements 2 and 3 (labels trimmed and lower-cased on both sides; paths normalized by `normalizeRepoPath`).
2. `routeItem(facts, rules, flows): RouteOutcome`: no project escalates first. `use-stored-target` checks a non-null stored target, otherwise evaluates rules; `force-rules` always evaluates rules; `pick-target` checks its supplied target. Explicit targets distinguish absent flow (`unknown-workstream`), indexed invalid flow (`invalid-flow`), and missing block (`unknown-block`). Rule evaluation skips missing or invalid flows and selects the first matching active rule; a matching active rule with a missing block escalates. No match uses the configured fallback.
3. `evaluateDecisionRule(rule: DecisionRule, facts): "yes" | "no" | "undecided"`: `rule.answer` when any `when` condition matches, else `rule.otherwise`. The Support Route rule is `{ when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" }`: no is the UI link (UI fix), yes the code link (Triage); an item with no signal answers yes and does not wait for the owner. The evaluator is generic, so any decision block with a `rule` uses it; only Plan check is not rule-driven.
4. `extractFiles(text): string[]`, `normalizeRepoPath(path): string | null` (rejects absolute paths, `..`, backslashes and URLs), `defaultRoutingRules(): RoutingRule[]` (requirement 7, with the F5.6 ids), `describeRule(rule, flows)` returning the row text for the Settings table ("label: feature or enhancement", "Development", "Planning").

All are free of file, Orca and clock access and return new values.

### Test table for `tests/routing.test.ts`

Fixed inputs against the default table plus a flow index with `development` (start `in`, first team stage `plan`), `support` (start `in`, Route decision `route`, first team stage `tri`) and `docs` (start `in`, `write`).

| # | Facts | Rules | Expected |
| --- | --- | --- | --- |
| 1 | labels [`bug`], kind feature | default | routed, rule 0, Support, block null (label rule beats kind) |
| 2 | labels [`enhancement`] | default | routed, rule 1, Development |
| 3 | labels [`Feature `] (case, spaces) | default | routed, rule 1 |
| 4 | labels [`debug`] | default | needs/no-rule (no substring match); kind chore |
| 5 | labels [`bug`, `feature`] | default | rule 0 (table order, not label order) |
| 6 | labels [`feature`, `bug`] | default | rule 0 (same as 5: order of labels is irrelevant) |
| 7 | labels [], kind bug | default | routed, rule 3, Support |
| 8 | labels [], kind feature | default | routed, rule 4, Development |
| 9 | labels [], kind chore | default | needs/no-rule |
| 10 | labels [`documentation`], docs flow absent | default | rule 2 skipped; kind decides: kind feature gives rule 4, kind chore gives needs |
| 11 | target Support/Triage, labels [`feature`] | default | routed explicit, Support, block `tri`; rules not consulted |
| 12 | target Support (no block), any | default | routed explicit, block null |
| 13 | target `Nope` | default | escalated/unknown-workstream |
| 14 | target Support/`zzz` | default | escalated/unknown-block |
| 15 | target Support, flow indexed invalid | default | escalated/invalid-flow (distinct from absent flow) |
| 16 | projectKnown false, target Support | default | escalated/no-project (before the target) |
| 17 | `{ kinds: ["bug"], labels: ["ui"] }`, item kind bug, labels [] | custom | no match (AND across fields) |
| 18 | `{ labels: ["a","b"] }`, labels [`b`] | custom | match (OR inside a field) |
| 19 | `{ filesUnder: ["src/ui/"] }`, files [`src/ui/panel/a.tsx`] | custom | match |
| 20 | same rule, files [`src/uix/a.ts`] | custom | no match |
| 21 | same rule, files [`docs/src/ui/a.ts`] | custom | no match |
| 22 | same rule, files [`src/ui`] | custom | match (the directory itself) |
| 23 | rules [] , kind feature | custom | needs/no-rule (fallback `send-to-owner`); with fallback `escalate` escalated/no-rule; with `hold` or `team-lead` needs/no-rule |
| 24 | rule 0 names `ghost` workstream, rule 1 matches | custom | rule 0 skipped, routed by rule 1 |
| 25 | rule 0 matches but its block is missing | custom | escalated/unknown-block |
| 26 | Route rule, labels [`ui`] | decision | no (UI fix) |
| 27 | Route rule, labels [`UI`] | decision | no (case) |
| 28 | Route rule, files [`src/ui/x.tsx`], no labels | decision | no |
| 29 | Route rule, labels [`bug`], files [`src/worker/x.ts`], and labels [] files [] | decision | yes (otherwise; no signal goes to Triage) |
| 30 | rule with `otherwise: "undecided"`, nothing matches; and a rule with two `when` entries where only the second matches | decision | undecided; `answer` |
| 31 | same facts twice | any | deep-equal outcomes, inputs not mutated |
| 32 | `extractFiles`: "fix `src/ui/a.tsx` and ../x, /etc/passwd, https://a/b/c" | n/a | [`src/ui/a.tsx`] only |
| 33 | stored Support target, `force-rules`, matching Development rule | default | Development; stale stored target ignored |
| 34 | stored Support target, `use-stored-target` | default | Support; null stored target evaluates rules |
| 35 | stored Support target, `pick-target` Development | default | Development explicit pick |
| 36 | first matching rule has invalid flow, later active rule matches | custom | later active rule wins; invalid identity remains distinguishable from missing |

### Item inputs (applies to: 3)

`WorkItemSourceRef.label` remains the display label. F6 supplies the full issue labels, issue body in `details`, and stored `goesTo`; F7 adds no item field. `routeFacts(item, request)` extracts files from title and details, passes the explicit request mode and resolved fallback, and supplies the same file facts to F8's decision evaluator. CLI and Inbox titles resolve to ids before a pick.

### Worker: routing an item (applies to: 4)

New `src/worker/routing.ts` with `createRouting(deps)` where deps include `WorkItems`, F5.6 `FactoryWriter`, settings and flow readers and clock; wire it in `src/worker/main.ts`. F6 lands preparation with an injectable receipt port and a fail-closed autonomous-sweep activation. Task 6 owns the explicit post-wiring production enable gate, after restart and worker-level scheduled-path tests pass.

Added for M6: the route record gains optional `source: "rule" | "owner" | "jev" | "fallback"`, `score` and `jev { answer, score, threshold } | null` (M2 writes `rule`, `owner` or `fallback` and null for the rest), and the rule-then-fallback step goes through F8's `askDecision(request)`, which returns the fallback in M2.

1. `routeWorkItem(id, request)` accepts a stable operation ID for every origin. Authorize the separate F6 worker path or the F7.5 verified registry owner action, and scope project and item. Look up a matching receipt before reading settings or flows; replay needs neither. On a miss load inputs, then recheck the receipt under the mutation lock.
2. One lock-owning `WorkItems` route mutation checks receipt first, then item state, verified owner payload's expected visit and revision, and refuses shipped/ended, active flow or open latest visit; allow a closed returned-to-Inbox visit. No outer lock or nested lock-owning setter.
3. Atomically replace one versioned worker-private item record containing the normalized item, monotonic mutation revision and a receipt map keyed by operation ID. Each appended visit gets its never-reused ordinal within the item; the routed receipt binds its operation ID to that `(itemId, ordinal)`. The worker item codec loads legacy records with an empty map, assigns stable ordinals to existing visits, preserves identity and receipts on every item update including `flow: null`, and keeps acknowledged receipts while their origins may replay. Each receipt holds outcome, original event payload, timestamp and audit deduplication key. Never persist receipts independently of the item.
4. Routed outcomes append the open visit with workstream ID, stage `target.block ?? resolvedFlow.start` and commit timestamp; waiting outcomes set status and route `flow.awaiting` without a visit. Release the item lock, mirror the receipt through F5.6 `FactoryWriter` / `EventLog.appendOnce(operationId, event, at)`, then reacquire the work-item lock, reload the latest record and mark only the matching receipt acknowledged, preserving the current item and every other receipt. The log lock deduplicates a separate persisted operation key while preserving original month, timestamp, positional IDs and cursors. Failure leaves the receipt pending; replay never recomputes from changed or unreadable settings.
5. Drain pending receipts on startup before actionable ticks or grants and on every existing worker tick, including direct owner routes without an intake claim. Use each receipt's original event, timestamp and operation ID. Events use F5.6's `routed`, `needs-route` or `escalated` action with item and project IDs and the original actor, reason and outcome code. A completed `needs` or `escalated` receipt is a valid handoff.
6. `queuedItems(projectId)` returns the item plus current entry identity `(itemId, visit ordinal)` and its bound receipt operation ID only when that receipt is acknowledged. Return entries ordered by visit time then item ID; F8 re-reads under the admission lock and refuses a stale identity or unacknowledged receipt, without re-sorting by creation time. F10 owner actions carry expected identity and monotonic mutation revision in their authenticated payload.

### API and CLI (applies to: 5)

All handlers take F5.6's selector `{ projectId?, workspacePath? }`. `routing()` returns rules with active/problem state and the manual row; each rule carries `workstreamId` beside `workstream` (the display name) so a UI can join colours from `api.workstreams`, and `problem` also covers a rule whose `goesTo.block` was removed or whose workstream was deleted or renamed (M4 F13.2 leaves rules in place on delete). The one project-scoped read–validate–write transaction for settings is a per-root queue exported for M4 F15.1's `settingsPatch`, so a rule edit and a Settings patch never lose an update; `routingTest(facts)` is read-only. Register owner picks and auto overrides through `src/worker/approval-grants.ts`, F7.5's owner-action registry, with the full immutable payload in Decision 13; resolve target before registration and check expected visit and revision under the mutation lock. Generic `api.routeItem` and socket inputs cannot authenticate themselves: reject overrides there; only the registry's panel channel and redeemed codes may override. F6 automatic routing uses a separate worker-only path. All settings writes, including full saves, apply the same old/new routing validation.

`routeTargets` is a scoped read returning typed options `{ workstream: string; block: string | null; title: string }[]`, where IDs are exact `goesTo` values and title is display-only. Include only valid flows with a resolvable start or eligible existing team-stage entry: offer the flow start as `block: null`, and its team stages as explicit block IDs; omit invalid flows and removed or non-team blocks. The selected project determines eligibility; never merge IDs from another project. Publish this shape and a typed fixture for Inbox before live wiring.

The per-root transaction remains authoritative for Settings patch and creation as well as routing edits: reread latest inside its queue, validate and atomically write, advance revision and emit the existing change event. A stale expected-revision full save must reject rather than overwrite a committed patch; M4 reuses this transaction, never replaces its revision guard.

CLI (registered in `src/worker/client.ts`; `VALUED` gets `goes-to`, `label`, `kind`, `files`, `project`; help in `CLIENT_HELP`): `routing list [--all-projects]`, `routing test [--label ..] [--kind ..] [--files ..]`, and `intake route <id> <workstream>[/<block>] | --auto`. There is no `routing add|remove|move` command: a test asserts those names are unknown to the client. `intake route` accepts ids, or titles case-insensitively (`Support/Triage`), resolved to ids by `resolveTarget` before the call. Same newline-JSON protocol as other commands (`src/shared/ipc.ts`; run `codegraph impact` before touching it).

### Files

| File | Action | Change |
| --- | --- | --- |
| `src/shared/routing.ts` | Create | Types, `routeItem`, `matchesCondition`, `evaluateDecisionRule`, `extractFiles`, `normalizeRepoPath`, `defaultRoutingRules`, `describeRule`, `resolveTarget`, `routeFacts` |
| `src/shared/factory-settings.ts` | Modify | Structural read validation and routing write validation |
| `src/shared/work-items.ts` | Modify | Normalize legacy item data without discarding worker-private receipt envelope |
| `src/worker/work-items.ts` | Modify | Versioned item-and-receipts codec, lock-owning guarded atomic mutation |
| `src/worker/factory-settings.ts` | Modify | Apply old/new routing validation to every full or targeted save |
| `src/worker/routing.ts` | Create | Worker wrapper, queued-item read, receipt audit recovery |
| `src/worker/approval-grants.ts` | Modify | F7.5 verified owner-action registration adapter |
| `src/worker/api.ts` | Modify | API handlers and authority checks |
| `src/shared/views.ts` | Modify | View and request types |
| `src/worker/client.ts` | Modify | CLI group and refusal on unproven override channels |
| `src/worker/main.ts` | Modify | Wiring and startup and tick recovery |
| `src/worker/intake-sweep.ts` | Modify | Wire F6 receipt port and stable handoff replay |
| `tests/routing.test.ts` | Create | Pure routing test table |
| `tests/routing-worker.test.ts` | Create | Worker and recovery tests |
| `tests/client.test.ts` | Modify | CLI parsing and authority tests |
| `tests/factory-settings-schema.test.ts` | Modify | Read and write validation |
| `tests/work-items.test.ts` | Modify | Atomic guard and receipt tests |
| `tests/intake-sweep.test.ts` | Modify | Intake handoff integration |
| `README.md` | Modify | Short "Routing rules" section |

This plan has no UI task: the Settings table and Inbox control are M3/M4 screens, and F7 serves the data they read and the actions they call. No harness state or Playwright test is required here; UI rows are proven through the worker API and CLI.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, Zod for team and settings files, shared logic free of Orca calls, tests beside the matching suite, no hand edits to `dist/`.
2. Old item files, old `factory.json` (with or without `routing`) and old clients keep working; F7 adds no item field.
7. No approval grant or settings write is on the socket; owner routing overrides require verified authority even though they need no approval record. Unproven channels are disabled; automatic initial routing is separate.
3. Item writes and event appends go through `WorkItems` and `EventLog` under `work.lock`; `Store.mutate` is for runs and is not used here.
4. Settings and flows are read from the project root checkout, never the stage worktree (F5.6 rule).
5. No new dependencies. No Jev, thresholds or confidence in F7. F7 defines no name that F5.6 defines: item fields, event actions, rule shape, selector and paused state are cited, not redefined.
6. The routing function never throws on bad input data: malformed facts return a typed outcome or a validation error at the worker boundary.

## Risks

K1 — the default table sends a bug-labelled item to Support even when it is really UI work, and an Inbox pick of Support › Triage skips the Route decision — level 2 — guard: label rules enter at Start so Route runs, explicit picks are shown in the event and note; Q4 decides the Inbox behaviour — task 4
K2 — `extractFiles` misreads prose, so a stray path wrongly flips the Route decision to UI — level 2 — guard: only paths with a `/`, no URLs, no `..`; the test table has negative rows and the result is shown in `routing test` — task 1
K3 — F7's code drifts from F5.6's names for the rule, decision `rule`, `flow` and the event actions — level 3 — guard: F7 starts after F5.6 merges, imports its types, and a test builds every event through the F5.6 action union — task 2
K4 — a crash between route mutation and audit loses evidence — level 2 — guard: every origin commits a route receipt atomically, replays its original event via appendOnce, and excludes pending audit from the engine — task 4
K6 — a routed item is queued and nothing starts it — level 2 — guard: F7 proves reloaded acknowledged entries and F8's separate pre-pilot integration gate proves actual starts and the Support skip — task 4
K5 — an escalated or needs item hides a settings problem because nobody re-routes it — level 3 — guard: such items stay in the Inbox with the reason in `flow.awaiting` and F10's `route` card shows them in "Waiting on you" — task 4

## Open Questions

Q1 — Should the Inbox "Goes to: Support › Triage" enter at Triage (skips the Route decision) or at Support's Start (runs Route and may go to UI fix)? — blocks: none — pick: enter at the named stage; the owner chose it explicitly
Q2 — How is the route guard and complete outcome written atomically? — blocks: none — pick: one `WorkItems` lock-owning route mutation; no surrounding lock and no nested lock-owning setter.
Q3 — F5.6 must declare how F8's tick finds queued items (a routed item with `flow: null` and an open visit): F7 serves `queuedItems(projectId)` for it. — blocks: none — pick: F8's tick calls `queuedItems` and starts the oldest per workstream, as F5.6's "Engine handshake" says

## Tasks

### 1. Write the pure routing module
- Role: `builder-core`
- After: none
- Files: `src/shared/routing.ts`, `tests/routing.test.ts`, `tests/fixtures/route-targets.ts`
- Detail: implement Design "Types" and "Pure functions", including `resolveTarget` and `routeFacts`; use the Design test table as the explicit test reference. Rule, condition and decision-rule types are imported from F5.6's merged schema. The first commit of this task publishes the `routeTargets` option type `{ workstream: string; block: string | null; title: string }` and a typed project-scoped fixture for M3, independently of live worker wiring in task 5.
- Done when: the first-commit type and fixture cover valid start and explicit team-stage IDs and display titles; `npm test -- tests/routing.test.ts` passes every row of the 36-row Design test table, and `npm run typecheck` passes.

### 2. Add the rule cross-checks to factory settings
- Role: `builder-core`
- After: 1
- Files: `src/shared/factory-settings.ts`, `src/worker/factory-settings.ts`, `src/worker/api.ts`, `src/shared/views.ts`, `tests/factory-settings-schema.test.ts`, affected settings API caller tests
- Detail: retain structural validation on reads; implement Design "Settings validation" as one project-scoped locked read–validate–write transaction and revision for full and targeted saves, rejecting stale full snapshots. Migrate the public `factorySettings` success shape to return `revision` and `saveFactorySettings` to require `expectedRevision`, updating all callers and fixtures; preserve F7.5 verified owner authorization. Validate current targets only on add/change while allowing stale rows to be removed or reordered.
- Done when: tests load and list an inactive persisted rule whose flow disappeared, route via the next active match, allow removal and reorder, reject a new invalid target without changing file or order, preserve `unknown-block`, and interleave remove and move of the same stale row without resurrecting it. Through the actual M2 settings read/save boundary, read a revision, commit an upstream routing edit, then prove a full save with the stale revision is refused without overwriting it. F15.1 separately proves the real settingsPatch race after that handler exists.

### 3. Add the atomic route mutation
- Role: `builder-core`
- After: none
- Files: `src/shared/work-items.ts`, `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Detail: implement Design "Worker: routing an item" record codec, stable visit ordinals and monotonic mutation revision, lock-owning route mutation and locked acknowledgement merge; preserve receipts and identities across all updates and legacy migration.
- Done when: real temporary item-store tests race picks, prove one visit, refuse shipped/ended regardless of flow or visit, and permit a returned-to-Inbox closed visit; waiting outcomes and receipts are atomic. Pause after no-match append, commit an owner pick, then acknowledge the original receipt: both receipts and picked visit survive. Same-time reroutes have distinct identities and only the current acknowledged receipt qualifies; stale owner revisions are refused.

### 4. Implement the routing worker
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/routing.ts`, `src/worker/main.ts`, `tests/routing-worker.test.ts`
- Detail: implement the three modes, authorized receipt-first replay before settings/flow reads, F5.6 appendOnce audit and startup plus recurring tick drain with no engine queue admission until the current entry receipt is acknowledged. Expose identity and receipt operation ID for F8's locked recheck.
- Done when: tests restart after item commit and after event append for both intake and direct picks, and replay a commit-before-append crash with unreadable settings, proving one original event and acknowledgement. A failed direct append is acknowledged on the next tick. Real-store reload proves acknowledged queue identities for both default routes and an explicit Support/Triage pick; test FIFO and returned items. F8's separate pre-pilot integration gate proves real starts for both defaults including Support Route and the explicit Support/Triage skip, plus rejection of a stale queue snapshot; it is not an F7 build dependency.

### 5. Add the API handlers and the CLI group
- Role: `builder-core`
- After: 4
- Files: `src/worker/approval-grants.ts`, `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `tests/client.test.ts`, `tests/routing-worker.test.ts`
- Detail: depend on F7.5's verified registry and register the immutable action payload from Decision 13; `routing`, `routingTest`, `routeItem`, `routeTargets` and frame-only settings handlers use F5.6's selector. Generic API/socket and unproven host paths cannot authorize overrides; validate expected visit and revision inside the item lock.
- Done when: tests reject unauthenticated direct calls and stale revisions without mutation, exercise verified picks and auto overrides, prove a pick proof cannot authorize another target or auto, retain read-only routing tests and reject CLI settings writes. Cover scoped eligible and ineligible route options against task 1's typed fixture. Exercise an upstream targeted routing edit followed by a stale full save; F15.1 proves the real Settings patch versus stale full-save race after its handler exists.

### 6. Hook routing into the intake sweep
- Role: `builder-core`
- After: 4
- Files: `src/worker/intake-sweep.ts`, `src/worker/main.ts`, `tests/intake-sweep.test.ts`, `tests/worker.test.ts`
- Detail: wire F6's injectable receipt port to the separate worker automatic path in `use-stored-target` mode with a stable handoff ID; retain claim progress until receipt audit completes. In `src/worker/main.ts`, atomically enable the production scheduled sweep only after the wired receipt port and restart tests pass; default remains disabled on missing wiring or failed gate.
- Done when: tests cover routed, `needs` and `escalated` handoffs, restart and settings/routing failure followed by receipt recovery without duplicate visits or events, including an owner pick before the original no-match claim clears. A worker-level activation test proves eligible discovery reaches the real receipt port through the scheduled sweep without a manual route call, and disabled or incomplete wiring fails closed.

### 7. Document the rules
- Role: `builder-tests-docs`
- After: 5
- Files: `README.md`
- Done when: `rg -n "Routing rules" README.md` finds the section, which lists the matching rules (any inside a field, all across fields, first match wins, explicit target wins), the default table, the Route decision rule (yes is code, no is UI), the fallback setting, that rules are edited in Settings and not from the shell, and the `routing list`, `routing test` and `intake route` commands; `npm test -- tests/plan-template-doc.test.ts` still passes.

### 8. Review
- Role: `reviewer`
- After: 6, 7
- Files: none
- Done when: the reviewer reports, per Requirement 1 to 14 and Acceptance row, the file and test that proves it, and any contradiction with the umbrella plan, F5.6 names or F6 and F8 behaviour, listed with a pick.

## Acceptance

1. Settings > Intake routing table can be drawn: `api.routing()` returns rows equal to the design's (`label: bug` → Support › Triage; `label: feature` or `enhancement` → Development › Planning; `label: documentation` → Docs › Write) plus the manual row "Manual request → Conductor decides → Planning or Triage" and the Route fallback, with `active: false` for a rule whose workstream has no flow.
2. "Add rule", delete and reorder work through the frame-only `routingAdd|routingRemove|routingMove`; full and targeted saves share the locked revisioned settings transaction and old/new validation. Concurrent edits cannot resurrect removed rows; stale full saves and invalid new rules are refused without changing file or order. Unchanged stale rows can be reordered or removed. The CLI has `routing list` and `routing test` only and no write command.
3. `use-stored-target` honours a stored Support target, `force-rules`/`--auto` ignores it, and `pick-target` uses its supplied target; title input resolves to the same ids.
4. A request with `Conductor decides` and kind `feature` routes to Development; with kind `chore` it becomes `needs` with reason "No routing rule matched" (the default `decisions.route.fallback`) and its Inbox card can be drawn from `flow.awaiting`; with the fallback set to `escalate` it becomes `escalated`.
5. Picking a target for a `needs` item (F10's `route` card calls `routeItem`) routes it, clears the route `awaiting` and appends a `routed` event with meta "You picked it".
6. A GitHub issue labelled `bug` and `feature` routes to Support (table order), a label `Bug ` matches `bug`, and `debug` does not.
7. An item with no project is `escalated` with a reason and an `escalated` event, never silently left `open`.
8. `evaluateDecisionRule` with the Support Route rule answers no (UI fix) for label `ui` or a file under `src/ui/`, and yes (Triage) otherwise, including an item with no signal; F8 calls it and treats `undecided` as the point's fallback.
9. Every route origin atomically commits an item-and-receipts record and replays its original event exactly once before engine admission, including crashes before and after append, unreadable settings, and owner picks overlapping acknowledgement of a pending no-match. Acknowledgement reloads and merges only its matching receipt under lock. Startup and recurring ticks drain direct route receipts.
10. Atomic routing refuses terminal items, permits returned closed visits, verifies F7.5 action-bound owner authority and expected visit/revision under lock, and queues entries only after acknowledgement of the operation-ID receipt bound to their exact `(itemId, visit ordinal)` identity. F8 rechecks identity and acknowledgement under admission lock; timestamp ties cannot alias visits.
11. The scheduled intake sweep is enabled only through F7's explicit fail-closed post-wiring gate, with a worker-level scheduled discovery reaching the real receipt port. F7 ends on reloaded acknowledged queue identities; F8's pre-pilot integration gate proves actual default-route starts and the explicit Support/Triage skip.

## Gates

1. `npm test -- tests/routing.test.ts` passes all 36 rows of the Design test table. (proves: G1, G3)
2. Routing and item-store tests cover terminal guards, authenticated revision-checked overrides, same-time distinct visit identities, locked acknowledgement merge, FIFO ordering and receipt replay before and after append for intake and direct picks; F8's separate pre-pilot gate rejects stale queue snapshots and proves real starts. (proves: G2, G6)
3. `npm test -- tests/routing.test.ts` rows 26 to 30 and `npm test -- tests/factory-settings-schema.test.ts` pass, and the default rule table equals requirement 7. (proves: G3)
4. `npm test -- tests/client.test.ts tests/routing-worker.test.ts` passes `routing list`, `routing test` and `intake route` including title input and the refusal cases, and proves `routing add|remove|move` are not CLI commands while the frame-only handlers refuse invalid rules. (proves: G4)
5. The routing worker tests assert one `conductor` event per outcome with `itemId`, `projectId`, an action that type-checks against F5.6's union and the actor, and the lead runs `npm run typecheck`, `npm test` and `npm run build`. (proves: G5)
6. Settings tests prove the shared locked transaction, public revision read and stale full-save refusal after an upstream routing change, and interleaved remove/move without resurrection; F15.1 owns the later real settingsPatch race. Worker-level activation tests prove the fail-closed scheduled sweep reaches the real receipt port after wiring. (proves: G4, G6)

## Not in scope

1. Jev routing, confidence numbers and thresholds, "Routed by Jev" chips, duplicate checks (F22, M6).
2. The Settings and Inbox screens, the Workstreams canvas editor, the Overview strip (M3/M4: F11, F12, F13).
3. The decision block engine, starting queued items, running stages and the walk through the flow (F8); F7 only supplies the rule function, the entry visit and `queuedItems`.
8. A lead-decided decision block (not supported in M2) and any approval record (F7.5).
4. Creating items, the GitHub issue list, the sweep, and `--open-issue` (F6).
5. Approvals and the Approvals queue (F7.5, F10); a `needs` item showing in "Waiting on you" is F10's read of `status`.
6. Per-workstream capacity, the paused state and what pause holds (F5.6, F9, F17); F7 routes while paused and starts nothing.
7. Rule conditions beyond labels, kinds and file prefixes (for example title regex, assignee, repository).
