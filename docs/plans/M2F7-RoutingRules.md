# M2 F7: Routing rules
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: One pure function decides where an item goes from its kind, labels, mentioned files, explicit target and the rule table: first matching rule wins, an explicit target always wins, and the same input always gives the same answer.
G2: A new or unrouted item ends in exactly one of three states, each with a recorded reason: routed to a workstream stage, `needs` (waiting for you to pick) or `escalated`.
G3: One evaluator `evaluateDecisionRule` answers a decision block's `rule` (F5.6 "Decision rules"); the Support Route rule (label `ui` or files under `src/ui/` answers no = UI fix, otherwise yes = code, to Triage) is one use of it, F8 calls it, and the default rule table matches the design's Settings table.
G4: Every action on the design's Inbox "Goes to" control and Settings > Intake routing table can be carried out: picking a target and testing a rule through the worker API and `orca-conductor` (`routing list`, `routing test`, `intake route`), adding, removing and reordering a rule through frame-only API handlers (no CLI write, F5.6 Decision 14).
G5: Each routing outcome appends one `conductor` event with an action from F5.6's table (`routed`, `needs-route`, `escalated`) carrying the item id and project id, so Activity and the Overview "routed today" count can be drawn.
G6: A routed item hands off to the engine without a gap: a routed item with no flow state is queued, F8's tick starts the oldest queued item per workstream, and an item F8 returned to the Inbox can be routed again.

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
2. Matching: a condition field with a list matches when any entry matches (OR); a rule matches when every field it has matches (AND); a field the rule does not have is ignored. Rules are tried in table order and the first match wins; later rules are never consulted.
3. Label matching is case-insensitive after trimming, exact on the whole label (`bug` does not match `debug`). Kind matching is exact on the item's `kind`. `filesUnder` matches a mentioned file when its normalized path equals the prefix directory or starts with it followed by `/` (`src/ui/` matches `src/ui/panel/a.tsx`, not `src/uix/a.ts`, not `docs/src/ui/a.ts`).
4. An explicit target on the request (the item's `goesTo` when not null, `intake add --goes-to support/tri`, the Inbox "Goes to" control set to a workstream) wins over every rule and is not matched against the table. `Conductor decides` (`goesTo` null) runs the table. Targets are stored and passed as ids; the CLI also accepts a workstream name or block title (`Support/Triage`), matched case-insensitively and resolved to ids before anything is stored (input only; titles are never stored).
5. A request with no explicit target and no matching rule follows `decisions.route.fallback` (F5.6; read from the settings, never hard-coded). The default, `send-to-owner`, and `hold` make it `needs` with reason "No routing rule matched": it stays in the Inbox until the owner picks a target. `escalate` makes it `escalated` (code `no-rule`). `team-lead` is not supported for this point in M2 (no lead-decided decisions) and is treated as `send-to-owner`. It is never silently dropped or given a default workstream.
6. An item is `escalated`, with a reason, when it cannot be routed at all: no project (`projectId` null), the named workstream has no flow file or fails flow validation, or the named block does not exist in it. A `needs` item stays `needs`; an escalated item is not retried until the owner re-routes it. The reason is stored in `flow.awaiting` (`kind: "route"`, `code`, `reason`, `at`) with item `status` `needs` or `escalated`; the codes are F5.6's `no-rule`, `no-project`, `unknown-workstream`, `invalid-flow`, `unknown-block`.
7. The default table, used when `routing` is absent, has five rules in this order: label `bug` → Support; labels `feature`, `enhancement` → Development; label `documentation` → Docs (skipped, with the rule shown as inactive, when no `docs` flow exists); kind `bug` → Support; kind `feature` → Development. Chores match nothing and wait for a pick.
8. First stage: when `goesTo.block` is absent the item enters the workstream at its Start block and the engine (F8) walks to the first team stage, running any decision on the way (Support: the Route decision). When `goesTo.block` is set the item enters at that block and skips the blocks before it. The Settings "First stage" column shows the first team stage that follows from the entry (Support → "Triage", Development → "Planning"), computed from the flow.
9. Routing an item adds a visit whose `stage` is the entry **block id** (note names the rule or the pick; `via` null), clears any route `awaiting`, leaves `flow` null and status `open`, and appends one `conductor` event, action `routed`. An item with `flow: null` and an open entry visit is **queued**: F8's tick starts the oldest queued item per workstream (F8 sets `flow` and status `working`); F7 calls no engine function. A `needs` or `escalated` outcome sets the status and `flow: { workstream: null, block: null, awaiting: { kind: "route", ... } }`, adds no visit, and appends one event (`needs-route`, or `escalated` with `data.code`).
10. Routing is idempotent and safe: an item whose `flow.workstream` is set (active flow state, including `takenOver`) or whose latest visit is open is refused ("already routed"); an item with visits that is closed and has no flow state (returned to the Inbox by F8's block removal) can be routed again; two simultaneous calls for one item route it once. Routing is allowed while the factory is paused: it only chooses a target and starts nothing (F9 holds the start; routing is not in F9's list of what pause stops). Routing says so in its result (`paused: true`) so a screen can show "routed, will start when resumed".
11. `evaluateDecisionRule(rule, facts)` evaluates F5.6's decision-block `rule`, `{ when: RoutingCondition[]; answer: "yes" | "no"; otherwise: "yes" | "no" | "undecided" }`: `answer` when any condition in `when` matches, else `otherwise`, with the same matching as requirements 2 and 3. Polarity is F5.6's: the Support preset ships `{ when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" }`, so yes is code (Triage), no is UI (UI fix), and an item with no signal goes to Triage and does not wait. F8 calls the function for every decision block that has a `rule`; F7 owns the function and nothing else about decision blocks. Only Plan check stays in code (F8).
12. Extra actions: pick a target for a `needs` or `escalated` item (`orca-conductor intake route <id> <workstream>[/<block>]`, `api.routeItem`, which F10's `route` card calls), re-run the table for one item (`intake route <id> --auto`), read and test the table (`orca-conductor routing list|test`, `api.routing`, `api.routingTest`), and manage the table with frame-only handlers `api.routingAdd|routingRemove|routingMove`. There is no `routing add|remove|move` CLI command: agents run `orca-conductor` as the same OS user, and a settings write is panel-only (F5.6 Decision 14). Table writes validate with Zod through `saveFactorySettings` and refuse a rule that names an unknown workstream or block, an empty `when`, a duplicate `id`, or a duplicate of an earlier rule's `when`.
13. Project scope is F5.6's selector: every routing API handler takes `{ projectId?, workspacePath? }` and the CLI takes `--project <id|path>`; `routing list` takes `--all-projects`.
14. Items carry `labels` and `goesTo` (F5.6; F6 fills them); the worker builds the file facts with `extractFiles(title + "\n" + details)`. See Design, Item inputs.
13. Items record all the labels the issue has and the files its text mentions, so rules can match: see Design, Item inputs.

## Decisions

1. Use `.conductor/factory.json` and `.conductor/workstreams/<id>.flow.json` (main moved from `.agents/` in 0.9.0; the umbrella text still says `.agents/`). `routing` is the F5.6 section; F7 defines how it is read and adds no second file, no item field and no event action.
2. Rule order is the array order in `factory.json`. There is no priority number; "move" reorders the array. First match wins (umbrella: rules, then fallback). Rationale: the design table is a plain ordered list and a reader can see which row wins.
3. "Conductor decides" runs the table on manual requests too (kind rules apply, labels are empty), as F5.6 settles: there is no `routing.manual` key. This reads the design's row "Manual request → Conductor decides → Planning or Triage" as feature → Planning and bug → Triage, so the default table has the two kind rules (requirement 7, last two) F5.6 also ships. The umbrella's three label defaults are kept in the same order.
4. No rule is `needs` by default, settled (review of PR 42; umbrella F7 item 3 is the outlier and the lead is fixing it): no project and broken targets escalate; no matching rule follows `decisions.route.fallback`, whose default `send-to-owner` is `needs` ("you pick in the Inbox"). The owner can set it to `escalate` or `hold` in Settings > Decisions, so F7 reads it and does not hard-code `needs`.
5. `escalated` and `needs` are the existing `WorkItemStatus` values (`src/shared/work-items.ts`); they carry the reason in F5.6's `WorkItem.flow.awaiting` (`kind: "route"`). F7 adds no `attention` field. The same text goes in the event's `meta`. No visit is added for either state, so an item waiting for a pick has `flow: { workstream: null, block: null, ... }` and no visit.
6. The routing function is pure and takes everything as input (item facts, rules, a flow index). Reading `factory.json`, listing flows, writing the item and appending events are in a worker wrapper. This follows AGENTS.md: shared domain logic stays independent of Orca and the clock.
7. Files are extracted from item text by a separate pure function (backticked or bare tokens that contain `/`, no `..` segments, no scheme, no leading `/`, normalized to repo-relative with forward slashes). Extraction is advisory and conservative; it never reads the repository. Q2 asks whether to also take a structured `files` field.
8. Event shape, from F5.6's action table: `kind: "conductor"`, `action: "routed"`, `actor: "conductor"` for a rule, `actor: "user"` for an explicit target or a pick. `needs` uses `needs-route`; `escalated` uses the shared action `escalated` with `data.code` the awaiting code (no separate `route-escalated`). Every event carries `itemId` and `projectId`. The Overview "routed today" count is the number of `routed` events that day regardless of actor.
9. The decision rule belongs to the decision block (F5.6 `rule`) and its evaluation to F7's shared `evaluateDecisionRule`; F8 only calls it. When the answer is `undecided` or the block has no `rule`, F8 applies the point's fallback (`decisions.<point>.fallback`). M2 does not support lead-decided decision blocks: the "team lead decides" fallback applies to stage exit checks only, and neither preset uses it for a decision.
10. A picked "Support › Triage" from the Inbox enters at Triage and so skips the Route decision. Rule routes with `block` null enter at the Start block and so run it. Q1 asks whether Support's Inbox option should enter at Start instead.
11. No Jev, no confidence numbers, no thresholds in F7. The `Conductor decides (Jev)` label stays in the design; M2 copy says "Conductor decides" and the help line is "Rules decide when one matches; otherwise you pick."
12. Handoff to F8 (F5.6 "Engine handshake"): F7 ends at "queued". F7 records the entry visit and leaves `flow` null; F8's one engine tick starts the oldest queued item per workstream (one item per workstream is a fixed M2 rule). F7 never calls `startItem`.
13. Routing is not an approval: it uses no record and no grant, and F10's `route` card button calls the same `routeItem` the CLI uses (it is not on the panel-only grant channel).

## Design

### Types (applies to: 1, 2)

New file `src/shared/routing.ts`. Rule, condition, decision-rule and item-field names are F5.6's; this plan imports them and defines only the facts and outcome types.

| Symbol | Meaning |
| --- | --- |
| `RoutingCondition` | F5.6's `{ labels?: string[]; kinds?: WorkItemKind[]; filesUnder?: string[] }`, at least one key, no empty arrays |
| `RoutingRule` | F5.6's `{ id: string; when: RoutingCondition; goesTo: { workstream: string; block: string \| null } }` |
| `DecisionRule` | F5.6's `{ when: RoutingCondition[]; answer: "yes" \| "no"; otherwise: "yes" \| "no" \| "undecided" }` |
| `RouteTarget` | `{ workstream: string; block: string \| null }` |
| `RouteFacts` | `{ kind; labels: string[]; files: string[]; projectKnown: boolean; target: RouteTarget \| "decide"; fallback: "send-to-owner" \| "team-lead" \| "escalate" \| "hold" }` (`target` comes from the item's `goesTo`; `fallback` is the resolved `decisions.route.fallback`) |
| `FlowIndex` | `Map<workstream, { blocks: Set<string>; start: string; firstTeamStage: (from: string) => string \| null }>`, built by the worker from validated flows only |
| `RouteOutcome` | `{ outcome: "routed"; target: { workstream; block }; via: "explicit" \| "rule"; ruleIndex?: number; reason: string }`, or `{ outcome: "needs"; code: "no-rule"; reason }`, or `{ outcome: "escalated"; code: "no-rule" \| "no-project" \| "unknown-workstream" \| "invalid-flow" \| "unknown-block"; reason }`; `FlowIndex` blocks and the target block are ids |

F5.6 owns the Zod schemas for the rule and the decision rule; F7 adds only the cross-checks (known workstream and block, no duplicate `when`) next to them in `src/shared/factory-settings.ts`, so one validation covers file and API writes.

### Pure functions (applies to: 1)

1. `matchesCondition(when, facts): boolean`, implementing requirements 2 and 3 (labels trimmed and lower-cased on both sides; paths normalized by `normalizeRepoPath`).
2. `routeItem(facts, rules, flows): RouteOutcome`, evaluated in this order: (a) `projectKnown` false gives `escalated/no-project`; (b) an explicit `target` is checked against `flows` (`unknown-workstream` when the flow is absent, `invalid-flow` when it is not in the index because validation failed, `unknown-block` when `block` is set and missing) and gives `routed` with `via: "explicit"`; (c) `decide` walks `rules` in order, skips a rule whose workstream is absent or invalid from `flows` (it stays in the table, shown inactive, and does not shadow later rules), and returns the first match as `routed` with `via: "rule"` and `ruleIndex`; (d) otherwise the fallback decides: `send-to-owner`, `hold` and `team-lead` give `needs/no-rule`, `escalate` gives `escalated/no-rule`. A matched rule whose `block` is set but missing gives `escalated/unknown-block` (the table is wrong, not the item).
3. `evaluateDecisionRule(rule: DecisionRule, facts): "yes" | "no" | "undecided"`: `rule.answer` when any `when` condition matches, else `rule.otherwise`. The Support Route rule is `{ when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" }`: no is the UI link (UI fix), yes the code link (Triage); an item with no signal answers yes and does not wait for the owner. The evaluator is generic, so any decision block with a `rule` uses it; only Plan check is not rule-driven.
4. `extractFiles(text): string[]`, `normalizeRepoPath(path): string | null` (rejects absolute paths, `..`, backslashes and URLs), `defaultRoutingRules(): RoutingRule[]` (requirement 7, with the F5.6 ids), `describeRule(rule, flows)` returning the row text for the Settings table ("label: feature or enhancement", "Development", "Planning").

All are free of file, Orca and clock access and return new values.

### Test table for `tests/routing.test.ts` (applies to: 1)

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
| 15 | target Support, flow failed validation (not in index) | default | escalated/invalid-flow |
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

### Item inputs (applies to: 3)

`WorkItemSourceRef.label` stays for the display label. F5.6 declares `labels: string[]` (absent loads as `[]`), `goesTo` (ids, null means "Conductor decides"), `flow`, `projectId` and `workspaceId` on `WorkItem`; F6 fills `labels` (the issue's full list) and `goesTo`; F7 adds no item field. The worker builds `RouteFacts` from the item: `kind`, `labels`, `target` from `goesTo` (`"decide"` when null), `projectKnown` from `projectId`, `fallback` from the resolved `decisions.route.fallback`, and `files` from `extractFiles(title + "\n" + details)`. F8 builds the same facts (same function `routeFacts(item)`) when it calls `evaluateDecisionRule`. A request a human types a title for (`Support/Triage`) is resolved to ids by `resolveTarget(input, flows)`, a pure function used only by the CLI and the Inbox control: it matches workstream id or name and block id or title case-insensitively and returns ids or a typed "unknown" error.

### Worker: routing an item (applies to: 4)

New `src/worker/routing.ts` with `createRouting(deps)` where deps are `{ items: WorkItems; events: FactoryWriter; readSettings; readFlows; now; isPaused }`, passed in from `src/worker/main.ts` like the other stores. Root and project come from F5.6's `factoryRoot(deps, selector)`; `isPaused` reads F5.6's `factory-state.ts`.

1. `routeWorkItem(id, options?: { target?: RouteTarget; actor: "conductor" | "user" })` (exposed as `api.routeItem`): read `readFactorySettings(root)` (project root, never the stage worktree); build `FlowIndex` from the flows that pass the F5.6 validator; build `RouteFacts`; call `routeItem`; then write. The result carries `paused` (true when the factory is paused: routing still happens, it only picks a target and starts nothing; F9 holds the start).
2. Guard (F7-a): refuse with "already routed" when `item.flow?.workstream` is set (active flow state, including `takenOver`) or the latest visit is open (`leftAt` unset). Having visits is not a reason to refuse: an item F8 returned to the Inbox has `flow: null` and a closed visit and routes again. Check and write happen under `work.lock`.
3. Write path. `routed`: `WorkItems.setStage(id, { workstream, stage: block ?? startBlockId, note, via: null })` (the `stage` is the block id), clear any `flow` route `awaiting` (set `flow` null) and leave status `open`, plus one `routed` event. The item is now **queued**: `flow` null with an open entry visit; F8's tick starts the oldest queued item per workstream. `needs` or `escalated`: set status and `flow: { workstream: null, block: null, awaiting: { kind: "route", code, reason, at } }` through `WorkItems.setFlowState` (F8 adds it for the engine; F7 uses it and adds it with the same signature if F7 builds first, Q2) under `work.lock`, then one event.
4. Failures are kept distinct: a settings read failure (`FactorySettingsError`) is returned as a typed error and the item is left untouched (not turned into `escalated`); a failed event append after a successful item write is returned as `eventError` by the F5.6 writer, logged and surfaced in the call result, not hidden.
5. Events (F5.6 table): `{ kind: "conductor", action: "routed", text: "Routed #46 to Support › Triage", meta: "Rule bug-label: label bug", itemId, projectId, actor: "conductor" }`; pick: `meta: "You picked it"`, `actor: "user"`; needs: `action: "needs-route"`, `text: "#46 needs a target", meta: "No routing rule matched"`; escalated: `action: "escalated"`, `data: { code }`, `meta` = reason. Item ids print as the design's `#N` through `itemLabel`.
6. Queued items: `queuedItems(projectId)` returns routed items with `flow: null` and an open visit, oldest visit first. It is the read F8's tick uses to pick the next start per workstream; F7 does not start anything and writes nothing in it.

### API and CLI (applies to: 5)

All handlers take F5.6's selector `{ projectId?, workspacePath? }`. `src/worker/api.ts` (next to `events`): `routing()` returns `{ rules: [{ index, id, when: "label: feature or enhancement", workstream, firstStage, active, problem }], manualRow: { when: "Manual request", goesTo: "Conductor decides", firstStage: "Planning or Triage" }, fallback }`; `routingTest(facts)` returns the `RouteOutcome` without writing; `routeItem(id, target | "auto")` (what F10's `route` card calls; the Inbox "Goes to" control calls it too); `routeTargets()` returning the Inbox "Goes to" options (every valid workstream and its team stages as ids with display titles: "Development › Planning", "Support › Triage", "Docs › Write"). The table writes `routingAdd(rule, at?)`, `routingRemove(index)` and `routingMove(index, to)` are frame-only handlers, registered for the panel and Settings frames and **not** in the CLI; they go through `saveFactorySettings` (`src/worker/factory-settings.ts:118`) so Zod validation, the atomic write and F5.6's one `settings-changed` event apply.

CLI (registered in `src/worker/client.ts`; `VALUED` gets `goes-to`, `label`, `kind`, `files`, `project`; help in `CLIENT_HELP`): `routing list [--all-projects]`, `routing test [--label ..] [--kind ..] [--files ..]`, and `intake route <id> <workstream>[/<block>] | --auto`. There is no `routing add|remove|move` command: a test asserts those names are unknown to the client. `intake route` accepts ids, or titles case-insensitively (`Support/Triage`), resolved to ids by `resolveTarget` before the call. Same newline-JSON protocol as other commands (`src/shared/ipc.ts`; run `codegraph impact` before touching it).

### Files

| File | Action | Change |
| --- | --- | --- |
| `src/shared/routing.ts` | Create | Types, `routeItem`, `matchesCondition`, `evaluateDecisionRule`, `extractFiles`, `normalizeRepoPath`, `defaultRoutingRules`, `describeRule`, `resolveTarget`, `routeFacts` |
| `src/shared/factory-settings.ts` | Modify | Cross-checks (known workstream and block, no duplicate `when`) beside F5.6's `routing` and decision `rule` schemas |
| `src/shared/work-items.ts` | Modify | none beyond F5.6's fields; only `routeFacts(item)` is added in `src/shared/routing.ts` |
| `src/worker/work-items.ts` | Modify | `setFlowState` only if F8 has not added it (Q2) |
| `src/worker/routing.ts` | Create | Worker wrapper, queued-item read, events, idempotence |
| `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `src/worker/main.ts` | Modify | API handlers, view types, CLI group, wiring |
| F6's sweep module (name per the F6 plan) | Modify | Call `routeWorkItem` after creating an item; pass labels and an explicit target |
| `tests/routing.test.ts`, `tests/routing-worker.test.ts`, `tests/client.test.ts`, `tests/factory-settings-schema.test.ts` | Create/Modify | Test table above, worker flows with fake stores, backward compatibility, CLI parsing, schema |
| `README.md` | Modify | Short "Routing rules" section |

This plan has no UI task: the Settings table and Inbox control are M3/M4 screens, and F7 serves the data they read and the actions they call. No harness state or Playwright test is required here; UI rows are proven through the worker API and CLI.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, Zod for team and settings files, shared logic free of Orca calls, tests beside the matching suite, no hand edits to `dist/`.
2. Old item files, old `factory.json` (with or without `routing`) and old clients keep working; F7 adds no item field.
7. No grant or settings write is on the socket: the table writes are frame-only handlers and routing needs no approval record (F5.6 Decision 14; [shared-approval-contract.md](./shared-approval-contract.md)).
3. Item writes and event appends go through `WorkItems` and `EventLog` under `work.lock`; `Store.mutate` is for runs and is not used here.
4. Settings and flows are read from the project root checkout, never the stage worktree (F5.6 rule).
5. No new dependencies. No Jev, thresholds or confidence in F7. F7 defines no name that F5.6 defines: item fields, event actions, rule shape, selector and paused state are cited, not redefined.
6. The routing function never throws on bad input data: malformed facts return a typed outcome or a validation error at the worker boundary.

## Risks

K1 — the default table sends a bug-labelled item to Support even when it is really UI work, and an Inbox pick of Support › Triage skips the Route decision — level 2 — guard: label rules enter at Start so Route runs, explicit picks are shown in the event and note; Q4 decides the Inbox behaviour — task 4
K2 — `extractFiles` misreads prose, so a stray path wrongly flips the Route decision to UI — level 2 — guard: only paths with a `/`, no URLs, no `..`; the test table has negative rows and the result is shown in `routing test` — task 1
K3 — F7's code drifts from F5.6's names for the rule, decision `rule`, `flow` and the event actions — level 3 — guard: F7 starts after F5.6 merges, imports its types, and a test builds every event through the F5.6 action union — task 2
K4 — a routing call crashes between the visit write and the event append, leaving an item routed with no event — level 2 — guard: write the item first, append the event second, log and report a failed append (`eventError`), and let the item visit remain the source of truth — task 4
K6 — a routed item is queued and nothing starts it, so it sits open forever — level 2 — guard: F8's tick starts the oldest queued item per workstream; a worker test with a fake engine tick asserts `queuedItems` returns it and that a returned-to-Inbox item can be routed and queued again; the F8 plan carries the call — task 4
K5 — an escalated or needs item hides a settings problem because nobody re-routes it — level 3 — guard: such items stay in the Inbox with the reason in `flow.awaiting` and F10's `route` card shows them in "Waiting on you" — task 4

## Open Questions

Q1 — Should the Inbox "Goes to: Support › Triage" enter at Triage (skips the Route decision) or at Support's Start (runs Route and may go to UI fix)? — blocks: none — pick: enter at the named stage; the owner chose it explicitly
Q2 — F5.6 must declare the `WorkItems` write F7 needs for the route-waiting state (`flow` with `awaiting.kind: "route"`, no visit): F5.6 names F8's `setFlowState`; if F7 builds before F8, F7 adds `setFlowState` with the signature F8 will use. — blocks: none — pick: use `setFlowState`; F8's task keeps that name and F7's task 3 adds it only if absent
Q3 — F5.6 must declare how F8's tick finds queued items (a routed item with `flow: null` and an open visit): F7 serves `queuedItems(projectId)` for it. — blocks: none — pick: F8's tick calls `queuedItems` and starts the oldest per workstream, as F5.6's "Engine handshake" says

## Tasks

### 1. Write the pure routing module
- Role: `builder-core`
- After: none
- Files: `src/shared/routing.ts`, `tests/routing.test.ts`
- Detail: implement Design "Types" and "Pure functions", including `resolveTarget` and `routeFacts`. Rule, condition and decision-rule types are imported from F5.6's merged schema.
- Done when: `npm test -- tests/routing.test.ts` passes with every row of the Design test table (32 rows), and `npm run typecheck` passes.

### 2. Add the rule cross-checks to factory settings
- Role: `builder-core`
- After: 1
- Files: `src/shared/factory-settings.ts`, `tests/factory-settings-schema.test.ts`
- Detail: next to F5.6's `routing` and decision `rule` schemas, add the cross-checks (known workstream and block, no duplicate rule `id` or `when`); empty `when`, empty arrays and unknown kinds stay refused by F5.6's schema.
- Done when: `npm test -- tests/factory-settings-schema.test.ts` passes with accept and refuse cases, including a file with no `routing` section and a decision `rule` with two `when` entries, and `npm run typecheck` passes.

### 3. Add the route-waiting write
- Role: `builder-core`
- After: none
- Files: `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Detail: use F8's `WorkItems.setFlowState` for `flow.awaiting` kind `route`; add it with the same signature only if F8 has not (Q2). It takes `work.lock` and refuses `shipped` and `ended` items. No `attention` field exists.
- Done when: `npm test -- tests/work-items.test.ts` passes, including a concurrent `setStage` plus `setFlowState`; `npm run typecheck` passes.

### 4. Implement the routing worker
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/routing.ts`, `src/worker/main.ts`, `tests/routing-worker.test.ts`
- Detail: Design "Worker: routing an item" with fake `WorkItems`, `FactoryWriter` and settings reader.
- Done when: `npm test -- tests/routing-worker.test.ts` passes: rule route (visit with the block id, `flow` null, status `open`, one `routed` event, listed by `queuedItems`), explicit pick (`actor: "user"`), no-match `needs` with `flow.awaiting` kind `route`, fallback `escalate` gives `escalated`, fallback `team-lead` gives `needs`, no-project `escalated` with an `escalated` event and `data.code`, bad flow `escalated`, settings read failure leaves the item untouched, a second call refused, an item with `flow.workstream` set refused, an item returned to the Inbox (closed visit, `flow` null) routes again, routing while paused succeeds with `paused: true` and starts nothing, failed event append reported; `npm run typecheck` passes.

### 5. Add the API handlers and the CLI group
- Role: `builder-core`
- After: 4
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `tests/client.test.ts`, `tests/routing-worker.test.ts`
- Detail: `routing`, `routingTest`, `routeItem`, `routeTargets` (all with F5.6's selector) and the frame-only `routingAdd`, `routingRemove`, `routingMove`; CLI `routing list|test` and `intake route`; run `codegraph impact` on `src/shared/ipc.ts` and `src/shared/views.ts` first and report outside callers.
- Done when: `npm test -- tests/client.test.ts tests/routing-worker.test.ts` passes: `routing list` shows the three design rows plus the manual row, `routingAdd` of a rule naming an unknown workstream is refused with a message, `routingMove` reorders, `routing test` writes nothing, `intake route <id> support/tri` and `intake route <id> Support/Triage` route a `needs` item to the same ids, and `routing add`, `routing remove` and `routing move` are unknown CLI commands and are not in `ClientDeps`; `npm run typecheck` passes.

### 6. Hook routing into the intake sweep
- Role: `builder-core`
- After: 4
- Files: F6's intake sweep and `intake add` modules (names from the F6 plan), `tests/worker.test.ts`
- Detail: after F6 creates an item (with `labels` and `goesTo` set) it calls `routeWorkItem`; a manual request with `Conductor decides` runs the table. F6 owns the call site's other behaviour.
- Done when: `npm test -- tests/worker.test.ts` passes a flow: a GitHub issue labelled `bug` becomes an item routed to Support and queued, a manual `feature` request routes to Development, a manual `chore` becomes `needs`; `npm run typecheck` passes.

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
2. "Add rule", delete and reorder work through the frame-only `routingAdd|routingRemove|routingMove`; an invalid rule is refused with a message naming the problem and the file is unchanged; the CLI has `routing list` and `routing test` only and no write command.
3. A request added with Goes to `Support › Triage` (stored as ids) is routed there without consulting the table and logs a `routed` event with actor `user`; `intake route <id> Support/Triage` stores the same ids.
4. A request with `Conductor decides` and kind `feature` routes to Development; with kind `chore` it becomes `needs` with reason "No routing rule matched" (the default `decisions.route.fallback`) and its Inbox card can be drawn from `flow.awaiting`; with the fallback set to `escalate` it becomes `escalated`.
5. Picking a target for a `needs` item (F10's `route` card calls `routeItem`) routes it, clears the route `awaiting` and appends a `routed` event with meta "You picked it".
6. A GitHub issue labelled `bug` and `feature` routes to Support (table order), a label `Bug ` matches `bug`, and `debug` does not.
7. An item with no project is `escalated` with a reason and an `escalated` event, never silently left `open`.
8. `evaluateDecisionRule` with the Support Route rule answers no (UI fix) for label `ui` or a file under `src/ui/`, and yes (Triage) otherwise, including an item with no signal; F8 calls it and treats `undecided` as the point's fallback.
9. Each outcome appends exactly one `conductor` event from F5.6's action table with the item id and project id; the Overview "routed today" count equals the day's `routed` events.
10. A routed item has `flow` null and an open entry visit and is listed by `queuedItems`; a second route call for it is refused; an item F8 returned to the Inbox routes again; routing while the factory is paused works, says so, and starts nothing; old item files and a `factory.json` without `routing` load unchanged.

## Gates

1. `npm test -- tests/routing.test.ts` passes all 32 rows of the Design test table. (proves: G1, G3)
2. `npm test -- tests/routing-worker.test.ts tests/work-items.test.ts` passes the three outcomes, their reasons, the fallback setting, idempotence, the returned-to-Inbox case and routing while paused. (proves: G2, G6)
3. `npm test -- tests/routing.test.ts` rows 26 to 30 and `npm test -- tests/factory-settings-schema.test.ts` pass, and the default rule table equals requirement 7. (proves: G3)
4. `npm test -- tests/client.test.ts tests/routing-worker.test.ts` passes `routing list`, `routing test` and `intake route` including title input and the refusal cases, and proves `routing add|remove|move` are not CLI commands while the frame-only handlers refuse invalid rules. (proves: G4)
5. The routing worker tests assert one `conductor` event per outcome with `itemId`, `projectId`, an action that type-checks against F5.6's union and the actor, and the lead runs `npm run typecheck`, `npm test` and `npm run build`. (proves: G5)

## Not in scope

1. Jev routing, confidence numbers and thresholds, "Routed by Jev" chips, duplicate checks (F22, M6).
2. The Settings and Inbox screens, the Workstreams canvas editor, the Overview strip (M3/M4: F11, F12, F13).
3. The decision block engine, starting queued items, running stages and the walk through the flow (F8); F7 only supplies the rule function, the entry visit and `queuedItems`.
8. A lead-decided decision block (not supported in M2) and any approval record (F7.5).
4. Creating items, the GitHub issue list, the sweep, and `--open-issue` (F6).
5. Approvals and the Approvals queue (F7.5, F10); a `needs` item showing in "Waiting on you" is F10's read of `status`.
6. Per-workstream capacity, the paused state and what pause holds (F5.6, F9, F17); F7 routes while paused and starts nothing.
7. Rule conditions beyond labels, kinds and file prefixes (for example title regex, assignee, repository).
