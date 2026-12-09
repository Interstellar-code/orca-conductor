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
G3: The Support Route decision ("Which kind of bug is it?", code or UI) has a rule (label `ui` or files under `src/ui/` gives UI) that F8 can call, and the default rule table matches the design's Settings table.
G4: Every action on the design's Inbox "Goes to" control and Settings > Intake routing table (pick a target, add, remove, reorder and test a rule) can be carried out through the worker API and `orca-conductor`.
G5: Each routing outcome appends a `conductor` event with action `routed` (or its needs/escalated variants) carrying the item id, so Activity and the Overview "routed today" count can be drawn.

## Overview

Roadmap context: F7, milestone M2. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md), section 4 F7, section 3.8 (Settings > Intake: "routing rules table (When, Goes to, First stage), Manual request → Conductor decides"), section 3.3 (decision points and fallbacks: "Inbox routing → you pick"), section 3.2 (Inbox "Goes to"). Depends on F5.6 (the `routing` section of `.conductor/factory.json`, flow files and the flow validator) and F6 (item creation, the intake sweep, `intake add`). Unblocks F8 (the engine starts the stage F7 chose, and calls the Route decision rule) and F10 (a `needs` item is one of the things waiting on you).

Owns rows: section 3.2 "Add a request ... 'Goes to' (a workstream stage, or 'Conductor decides')" (the routing half; F6 owns the form and `intake add`); section 3.8 "Intake ... routing rules table (When, Goes to, First stage), Manual request → Conductor decides" (the routing half; F6 owns GitHub on/off and Manual on/off); section 3.3 "Decision points without Jev: Inbox routing → you pick"; section 3.4 item 3 (the Route rule for Support). Not owned: "Routed by Jev · 0.91" chips and thresholds (F22, M6), the Settings and Inbox screens (M3/M4), the Decision block engine itself (F8).

The design screens, as drawn:

1. Inbox, "Add a request" card (`Factory.dc.html`): Title, Details, Kind (Feature, Bug, Chore) and `Goes to` with options `Conductor decides (Jev)`, `Development › Planning`, `Support › Triage`, `Docs › Write`. Help line under it: "Jev routes it when at least <route threshold> sure; otherwise you pick." Without Jev (M2) the Conductor decides option means: rules first, then you pick.
2. Inbox item chips: "Jev · Triage 0.92", "You routed" ("Jev said Fix at 0.71, below <route threshold>, so you picked"). M2 can only produce "You routed" and a new "Rule" chip; the confidence chips are F22.
3. Settings > Intake > "Routing rules", with an "Add rule" button and the columns When / Goes to / First stage: `label: bug` → Support › Triage; `label: feature` or `enhancement` → Development › Planning; `Manual request` → `Conductor decides` → "Planning or Triage"; `label: documentation` → Docs › Write.
4. Overview: "Conductor: 2 items routed today, 14 hand-offs". Activity: kind Conductor, text such as "Routed #43 to Support › Triage".
5. Workstreams canvas, Support flow: `Intake (GitHub issues · bug)` → decision `Route` "Which kind of bug is it?" with answers `code` (to Triage) and `UI` (to UI fix), decision point `route` ("Inbox routing", fallback "You pick in the Inbox") in `WorkstreamFlow.js`.

What the worker must serve so these can be drawn: the rule table as rows with display text; a per-item routing outcome and reason; the list of items waiting for a pick (`needs`) with the targets they can be sent to; the routed count and events. What it must do: evaluate rules, route, record the pick, and answer the Route decision.

## Problem

1. Today an item is created `open` with no `visits` (`createWorkItemInput`, `src/shared/work-items.ts`, `WorkItems.create` in `src/worker/work-items.ts:94`) and nothing places it in a workstream. `WorkItemStatus` already has `needs` and `escalated` but no code sets them.
2. `FactorySettingsSchema` is `{ version: 1 }` (`src/shared/factory-settings.ts`); the `routing` section arrives with F5.6, and nothing defines how its rules are matched.
3. `WorkItemSourceRef.label` is a single `string | null` (`src/shared/work-items.ts`), but a GitHub issue carries several labels, and the rule table must see all of them. An item has no list of files at all, yet the Support Route rule needs "files under `src/ui/`".
4. `setStage` (`src/worker/work-items.ts:119`) always pushes a visit; there is no way to record "waiting for you" or "escalated" with a reason and without a stage.
5. The design shows a "First stage" column but the Support flow starts with a decision (Route) before its first team stage (Triage); how an item enters a flow is unspecified.

## Requirements

1. A rule is `{ when, goesTo }`: `when` has optional `labels` (list), optional `kinds` (list of `feature`, `bug`, `chore`) and optional `filesUnder` (list of repo-relative directory prefixes); at least one must be present. `goesTo` names a workstream and optionally a first block. Rules live in `routing.rules` of `.conductor/factory.json` (F5.6) and are read from the project root checkout on every routing call, so edits apply at once.
2. Matching: a condition field with a list matches when any entry matches (OR); a rule matches when every field it has matches (AND); a field the rule does not have is ignored. Rules are tried in table order and the first match wins; later rules are never consulted.
3. Label matching is case-insensitive after trimming, exact on the whole label (`bug` does not match `debug`). Kind matching is exact on the item's `kind`. `filesUnder` matches a mentioned file when its normalized path equals the prefix directory or starts with it followed by `/` (`src/ui/` matches `src/ui/panel/a.tsx`, not `src/uix/a.ts`, not `docs/src/ui/a.ts`).
4. An explicit target on the request (`intake add --goes-to Support/Triage`, the Inbox "Goes to" control set to a workstream) wins over every rule and is not matched against the table. `Conductor decides` (or no target) runs the table.
5. A request with no explicit target and no matching rule becomes `needs` with reason "No routing rule matched" and stays in the Inbox until the owner picks a target ("you pick", the Inbox routing fallback while Jev is off). It is never silently dropped or given a default workstream.
6. An item is `escalated`, with a reason, when it cannot be routed at all: no project (`projectPath` null; after F5.6 also no `projectId`), the named workstream has no flow file or fails flow validation, or the named block does not exist in it. A `needs` item stays `needs`; an escalated item is not retried until the owner re-routes it.
7. The default table, used when `routing` is absent, has five rules in this order: label `bug` → Support; labels `feature`, `enhancement` → Development; label `documentation` → Docs (skipped, with the rule shown as inactive, when no `docs` flow exists); kind `bug` → Support; kind `feature` → Development. Chores match nothing and wait for a pick.
8. First stage: when `goesTo.block` is absent the item enters the workstream at its Start block and the engine (F8) walks to the first team stage, running any decision on the way (Support: the Route decision). When `goesTo.block` is set the item enters at that block and skips the blocks before it. The Settings "First stage" column shows the first team stage that follows from the entry (Support → "Triage", Development → "Planning"), computed from the flow.
9. Routing an item adds a visit to the entry block (note names the rule or the pick), leaves status `open` (F8 sets `working` when it starts the stage), and appends one `conductor` event, action `routed`. A needs or escalated outcome sets the status and the reason on the item and appends one event.
10. Routing is idempotent and safe: an item that already has a visit is refused ("already routed"); two simultaneous calls for one item route it once; a paused factory routes nothing and leaves items `open`.
11. The Route decision rule (decision point `route`, Support): answer `UI` when the item's labels include `ui` or any mentioned file is under `src/ui/`; otherwise answer `code`. It is a rule on the decision block, expressed with the same condition grammar as requirement 2 (`yesWhen`, plus `otherwise`), evaluated by one exported function F8 calls. The Support preset ships `otherwise: "no"` (code).
12. Extra actions: pick a target for a `needs` or `escalated` item (`orca-conductor intake route <id> <workstream>[/<block>]`, `api.routeItem`), re-run the table for one item (`intake route <id> --auto`), and manage the table (`orca-conductor routing list|add|remove|move|test`, `api.routing*`). Table writes validate with Zod and refuse a rule that names an unknown workstream or block, an empty `when`, or a duplicate of an earlier rule's `when`.
13. Items record all the labels the issue has and the files its text mentions, so rules can match: see Design, Item inputs.

## Decisions

1. Use `.conductor/factory.json` and `.conductor/workstreams/<name>.flow.json` (main moved from `.agents/` in 0.9.0; the umbrella text still says `.agents/`). `routing` is the F5.6 section; F7 defines how it is read and adds no second file.
2. Rule order is the array order in `factory.json`. There is no priority number; "move" reorders the array. First match wins (umbrella: rules, then fallback). Rationale: the design table is a plain ordered list and a reader can see which row wins.
3. "Conductor decides" runs the table on manual requests too (kind rules apply, labels are empty). This reads the design's row "Manual request → Conductor decides → Planning or Triage" as feature → Planning and bug → Triage, so the default table adds two kind rules the umbrella's default list does not name (requirement 7, last two). The umbrella's three label defaults are kept in the same order.
4. No match is `needs`, not `escalated`. Umbrella F7 item 3 says "No project or no rule: `escalated` with a reason", while item 2 and section 3.3 say Inbox routing falls back to "you pick" (`needs`). The two are reconciled by splitting them: no project and broken targets escalate; no matching rule needs a pick. Raised as Q1.
5. `escalated` and `needs` are the existing `WorkItemStatus` values (`src/shared/work-items.ts`); they carry a reason in a new optional item field `attention: { code, reason, at } | null` (absent loads as `null`, like F5.6's `projectId`). The same text goes in the event's `meta`. No visit is added for either state.
6. The routing function is pure and takes everything as input (item facts, rules, a flow index). Reading `factory.json`, listing flows, writing the item and appending events are in a worker wrapper. This follows AGENTS.md: shared domain logic stays independent of Orca and the clock.
7. Files are extracted from item text by a separate pure function (backticked or bare tokens that contain `/`, no `..` segments, no scheme, no leading `/`, normalized to repo-relative with forward slashes). Extraction is advisory and conservative; it never reads the repository. Q2 asks whether to also take a structured `files` field.
8. Event shape: `kind: "conductor"`, `action: "routed"`, `actor: "conductor"` for a rule, `actor: "user"` for an explicit target or a pick. `needs` uses action `needs-route`, `escalated` uses `route-escalated`. The Overview "routed today" count is the number of `routed` events that day regardless of actor.
9. The Route decision rule belongs to the decision block (F5.6 schema field, Q3) and its evaluation to F7's shared function; F8 only calls it. When the rule cannot be evaluated (no rule configured on the block) F8 applies the point's fallback ("You pick in the Inbox", the item becomes `needs`).
10. A picked "Support › Triage" from the Inbox enters at Triage and so skips the Route decision. Rule routes enter at the Start block and so run it. Q4 asks whether Support's Inbox option should enter at Start instead.
11. No Jev, no confidence numbers, no thresholds in F7. The `Conductor decides (Jev)` label stays in the design; M2 copy says "Conductor decides" and the help line is "Rules decide when one matches; otherwise you pick."

## Design

### Types (applies to: 1, 2)

New file `src/shared/routing.ts`. Names are indicative; F5.6's schema names win where they differ (Q3).

| Symbol | Meaning |
| --- | --- |
| `RoutingCondition` | `{ labels?: string[]; kinds?: WorkItemKind[]; filesUnder?: string[] }`, at least one key, no empty arrays |
| `RoutingRule` | `{ when: RoutingCondition; goesTo: { workstream: string; block?: string } }` |
| `RouteTarget` | `{ workstream: string; block: string \| null }` |
| `RouteFacts` | `{ kind; labels: string[]; files: string[]; projectKnown: boolean; target: RouteTarget \| "decide" }` |
| `FlowIndex` | `Map<workstream, { blocks: Set<string>; start: string; firstTeamStage: (from: string) => string \| null }>`, built by the worker from validated flows only |
| `RouteOutcome` | `{ outcome: "routed"; target: { workstream; block }; via: "explicit" \| "rule"; ruleIndex?: number; reason: string }`, or `{ outcome: "needs"; code: "no-rule"; reason }`, or `{ outcome: "escalated"; code: "no-project" \| "unknown-workstream" \| "invalid-flow" \| "unknown-block"; reason }` |

Zod schemas for the rule go next to the F5.6 `routing` schema in `src/shared/factory-settings.ts` so one validation covers file and API writes.

### Pure functions (applies to: 1)

1. `matchesCondition(when, facts): boolean`, implementing requirements 2 and 3 (labels trimmed and lower-cased on both sides; paths normalized by `normalizeRepoPath`).
2. `routeItem(facts, rules, flows): RouteOutcome`, evaluated in this order: (a) `projectKnown` false gives `escalated/no-project`; (b) an explicit `target` is checked against `flows` (`unknown-workstream` when the flow is absent, `invalid-flow` when it is not in the index because validation failed, `unknown-block` when `block` is set and missing) and gives `routed` with `via: "explicit"`; (c) `decide` walks `rules` in order, skips a rule whose workstream is absent or invalid from `flows` (it stays in the table, shown inactive, and does not shadow later rules), and returns the first match as `routed` with `via: "rule"` and `ruleIndex`; (d) otherwise `needs/no-rule`. A matched rule whose `block` is set but missing gives `escalated/unknown-block` (the table is wrong, not the item).
3. `evaluateDecisionRule(rule: { yesWhen: RoutingCondition[]; otherwise: "yes" | "no" | "undecided" }, facts): "yes" | "no" | "undecided"`: `yes` when any `yesWhen` condition matches, else `otherwise`. The Support Route rule is `{ yesWhen: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], otherwise: "no" }`; "yes" is the UI link, "no" the code link in the preset's wording.
4. `extractFiles(text): string[]`, `normalizeRepoPath(path): string | null` (rejects absolute paths, `..`, backslashes and URLs), `defaultRoutingRules(): RoutingRule[]` (requirement 7), `describeRule(rule, flows)` returning the row text for the Settings table ("label: feature or enhancement", "Development", "Planning").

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
| 23 | rules [] , kind feature | custom | needs/no-rule |
| 24 | rule 0 names `ghost` workstream, rule 1 matches | custom | rule 0 skipped, routed by rule 1 |
| 25 | rule 0 matches but its block is missing | custom | escalated/unknown-block |
| 26 | Route rule, labels [`ui`] | decision | yes |
| 27 | Route rule, labels [`UI`] | decision | yes (case) |
| 28 | Route rule, files [`src/ui/x.tsx`], no labels | decision | yes |
| 29 | Route rule, labels [`bug`], files [`src/worker/x.ts`] | decision | no (otherwise) |
| 30 | rule with `otherwise: "undecided"`, nothing matches | decision | undecided |
| 31 | same facts twice | any | deep-equal outcomes, inputs not mutated |
| 32 | `extractFiles`: "fix `src/ui/a.tsx` and ../x, /etc/passwd, https://a/b/c" | n/a | [`src/ui/a.tsx`] only |

### Item inputs (applies to: 3)

`WorkItemSourceRef.label` stays for the display label. F6's sweep must give F7 the issue's full label list; F7 adds optional `labels: string[]` to `WorkItem` (absent loads as `[]`) in `src/shared/work-items.ts` with `normalizeWorkItem` and `normalizeCreateInput` updated, and the worker builds `RouteFacts.files` with `extractFiles(title + "\n" + details)`. If F5.6 or F6 already adds these, F7 reuses them (Q2).

### Worker: routing an item (applies to: 4)

New `src/worker/routing.ts` with `createRouting(deps)` where deps are `{ items: WorkItems; events: EventLog; readSettings; readFlows; now; paused }`, passed in from `src/worker/main.ts` like the other stores.

1. `routeWorkItem(id, options?: { target?: RouteTarget; actor: "conductor" | "user" })`: refuse when factory is paused (`routing.paused`, requirement 10); read `readFactorySettings(root)` (`src/worker/factory-settings.ts:96`, project root, never the stage worktree); build `FlowIndex` from the flows that pass the F5.6 validator; build `RouteFacts` from the item; call `routeItem`; then write.
2. Write path. `routed`: `WorkItems.setStage(id, { workstream, stage: block ?? startBlock, note, status: "open" })` and one event. `needs` or `escalated`: new `WorkItems.setAttention(id, status, attention)` under `work.lock`, then one event. A second call for an item that already has a visit throws "already routed" before any write; a `needs` item is re-routable and clears `attention` when routed.
3. Failures are kept distinct: a settings read failure (`FactorySettingsError`) is returned as a typed error and the item is left untouched (not turned into `escalated`); a failed event append after a successful item write is logged and surfaced in the call result, not hidden.
4. Events (`AppendFactoryEventInput`, `src/shared/work-items.ts`): `{ kind: "conductor", action: "routed", text: "Routed #46 to Support › Triage", meta: "Rule 1: label bug", itemId, actor: "conductor" }`; pick: `meta: "You picked it"`, `actor: "user"`; needs: `action: "needs-route"`, `text: "#46 needs a target", meta: "No routing rule matched"`; escalated: `action: "route-escalated"`, `meta` = reason. Item ids print as the design's `#N` through `itemLabel`.

### API and CLI (applies to: 5)

`src/worker/api.ts` (next to `events`, line ~542): `routing()` returns `{ rules: [{ index, when: "label: feature or enhancement", workstream, firstStage, active, problem }], manualRow: { when: "Manual request", goesTo: "Conductor decides", firstStage: "Planning or Triage" } }`; `routingAdd(rule, at?)`, `routingRemove(index)`, `routingMove(index, to)`, `routingTest(facts)` returning the `RouteOutcome` without writing; `routeItem(id, target | "auto")`; `routeTargets()` returning the Inbox "Goes to" options (every valid workstream and its team stages: "Development › Planning", "Support › Triage", "Docs › Write"). Writes go through `saveFactorySettings` (`src/worker/factory-settings.ts:118`) so Zod validation and the atomic write apply. CLI: a `routing` command group and `intake route` registered in `src/worker/client.ts` (`VALUED` gets `goes-to`, `label`, `kind`, `files`, `at`) with help in `CLIENT_HELP`. Same newline-JSON protocol as other commands (`src/shared/ipc.ts`; run `codegraph impact` before touching it).

### Files

| File | Action | Change |
| --- | --- | --- |
| `src/shared/routing.ts` | Create | Types, `routeItem`, `matchesCondition`, `evaluateDecisionRule`, `extractFiles`, `normalizeRepoPath`, `defaultRoutingRules`, `describeRule` |
| `src/shared/factory-settings.ts` | Modify | Zod rule schema and decision-rule schema beside F5.6's `routing` section |
| `src/shared/work-items.ts` | Modify | `labels`, `attention` on `WorkItem`; normalizers; stays backward compatible |
| `src/worker/work-items.ts` | Modify | `setAttention` |
| `src/worker/routing.ts` | Create | Worker wrapper, events, pause and idempotence |
| `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `src/worker/main.ts` | Modify | API handlers, view types, CLI group, wiring |
| F6's sweep module (name per the F6 plan) | Modify | Call `routeWorkItem` after creating an item; pass labels and an explicit target |
| `tests/routing.test.ts`, `tests/routing-worker.test.ts`, `tests/work-items.test.ts`, `tests/client.test.ts`, `tests/factory-settings-schema.test.ts` | Create/Modify | Test table above, worker flows with fake stores, backward compatibility, CLI parsing, schema |
| `README.md` | Modify | Short "Routing rules" section |

This plan has no UI task: the Settings table and Inbox control are M3/M4 screens, and F7 serves the data they read and the actions they call. No harness state or Playwright test is required here; UI rows are proven through the worker API and CLI.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, Zod for team and settings files, shared logic free of Orca calls, tests beside the matching suite, no hand edits to `dist/`.
2. Old item files, old `factory.json` (with or without `routing`) and old clients keep working; new item fields are optional.
3. Item writes and event appends go through `WorkItems` and `EventLog` under `work.lock`; `Store.mutate` is for runs and is not used here.
4. Settings and flows are read from the project root checkout, never the stage worktree (F5.6 rule).
5. No new dependencies. No Jev, thresholds or confidence in F7.
6. The routing function never throws on bad input data: malformed facts return a typed outcome or a validation error at the worker boundary.

## Risks

K1 — the default table sends a bug-labelled item to Support even when it is really UI work, and an Inbox pick of Support › Triage skips the Route decision — level 2 — guard: label rules enter at Start so Route runs, explicit picks are shown in the event and note; Q4 decides the Inbox behaviour — task 4
K2 — `extractFiles` misreads prose, so a stray path wrongly flips the Route decision to UI — level 2 — guard: only paths with a `/`, no URLs, no `..`; the test table has negative rows and the result is shown in `routing test` — task 1
K3 — F5.6 names `routing` and decision-rule fields differently, so F7's schema drifts from it — level 3 — guard: F7 starts after F5.6 merges and imports its types; the schema task cites the merged names — task 2
K4 — a routing call crashes between the visit write and the event append, leaving an item routed with no event — level 2 — guard: write the item first, append the event second, log and report a failed append, and let `routing test` and the item visit remain the source of truth — task 4
K5 — an escalated item hides a settings problem because nobody re-routes it — level 3 — guard: escalated items stay in the Inbox with the reason and count in "Waiting on you" (F10 reads `status`) — task 4

## Open Questions

Q1 — Umbrella F7 item 3 says "no rule: escalated"; item 2 and section 3.3 say "you pick" (`needs`). Is "no rule matched" `needs` (this plan) or `escalated`? — blocks: none — pick: `needs`, with `escalated` only for no project and broken targets
Q2 — The item has no label list and no files. Should F6 store `labels` and should the Route rule read a structured `files` field (from the issue) in addition to paths found in the text? — blocks: none — pick: F6 stores `labels`; F7 extracts paths from text only, and a structured `files` is added later if text proves unreliable
Q3 — What are the exact F5.6 names for the `routing.rules` entry and the decision block's rule field, and does F5.6 already put a rule on decision blocks? — blocks: none — pick: use F5.6's names; if F5.6 has no decision rule field, add `rule` to the decision block schema there before F7 builds task 2
Q4 — Should the Inbox "Goes to: Support › Triage" enter at Triage (skips the Route decision) or at Support's Start (runs Route and may go to UI fix)? — blocks: none — pick: enter at the named stage; the owner chose it explicitly
Q5 — Should `routing` in `factory.json` store the rules in a dedicated order or should the Settings table sort them? — blocks: none — pick: array order, edited with `routing move`
Q6 — Where does the new `attention` reason live: an item field (this plan), or only in the latest event? — blocks: none — pick: an item field, so an item card can draw "Needs you: no rule matched" without reading events

## Tasks

### 1. Write the pure routing module
- Role: `builder-core`
- After: none
- Files: `src/shared/routing.ts`, `tests/routing.test.ts`
- Detail: implement Design "Types" and "Pure functions". Rule shape names come from F5.6 once merged; until then use the indicative names and export them from one place.
- Done when: `npm test -- tests/routing.test.ts` passes with every row of the Design test table (32 rows), and `npm run typecheck` passes.

### 2. Add the rule schemas to factory settings
- Role: `builder-core`
- After: 1
- Files: `src/shared/factory-settings.ts`, `tests/factory-settings-schema.test.ts`
- Detail: extend F5.6's `routing.rules` entry and the decision-block rule with the condition grammar; empty `when`, empty arrays and unknown kinds are refused; the absent `routing` section parses.
- Done when: `npm test -- tests/factory-settings-schema.test.ts` passes with accept and refuse cases, including a file with no `routing` section, and `npm run typecheck` passes.

### 3. Add item labels, attention and `setAttention`
- Role: `builder-core`
- After: none
- Files: `src/shared/work-items.ts`, `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Detail: optional `labels` and `attention`; `normalizeWorkItem` loads old records unchanged; `setAttention(id, status, attention, now)` takes `work.lock` and refuses `shipped`/`ended` items.
- Done when: `npm test -- tests/work-items.test.ts` passes, including an old record with neither field and a concurrent `setStage` plus `setAttention`; `npm run typecheck` passes.

### 4. Implement the routing worker
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/routing.ts`, `src/worker/main.ts`, `tests/routing-worker.test.ts`
- Detail: Design "Worker: routing an item" with fake `WorkItems`, `EventLog` and settings reader.
- Done when: `npm test -- tests/routing-worker.test.ts` passes: rule route (visit, status `open`, one `routed` event), explicit pick (`actor: "user"`), no-match `needs`, no-project `escalated`, bad flow `escalated`, settings read failure leaves the item untouched, a second call refused, paused factory routes nothing, failed event append is reported; `npm run typecheck` passes.

### 5. Add the API handlers and the CLI group
- Role: `builder-core`
- After: 4
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `tests/client.test.ts`, `tests/routing-worker.test.ts`
- Detail: `routing`, `routingAdd`, `routingRemove`, `routingMove`, `routingTest`, `routeItem`, `routeTargets`; CLI `routing list|add|remove|move|test` and `intake route`; run `codegraph impact` on `src/shared/ipc.ts` and `src/shared/views.ts` first and report outside callers.
- Done when: `npm test -- tests/client.test.ts tests/routing-worker.test.ts` passes: `routing list` shows the four design rows plus the manual row, add of a rule naming an unknown workstream is refused with a message, `move` reorders, `test` writes nothing, `intake route <id> Support/Triage` routes a `needs` item; `npm run typecheck` passes.

### 6. Hook routing into the intake sweep
- Role: `builder-core`
- After: 4
- Files: F6's intake sweep and `intake add` modules (names from the F6 plan), `tests/worker.test.ts`
- Detail: after F6 creates an item it calls `routeWorkItem`, passing the issue's labels and any explicit target; a manual request with `Conductor decides` runs the table. F6 owns the call site's other behaviour.
- Done when: `npm test -- tests/worker.test.ts` passes a flow: a GitHub issue labelled `bug` becomes an item routed to Support, a manual `feature` request routes to Development, a manual `chore` becomes `needs`; `npm run typecheck` passes.

### 7. Document the rules
- Role: `builder-tests-docs`
- After: 5
- Files: `README.md`
- Done when: `rg -n "Routing rules" README.md` finds the section, which lists the matching rules (any inside a field, all across fields, first match wins, explicit target wins), the default table and the `routing` and `intake route` commands; `npm test -- tests/plan-template-doc.test.ts` still passes.

### 8. Review
- Role: `reviewer`
- After: 6, 7
- Files: none
- Done when: the reviewer reports, per Requirement 1 to 13 and Acceptance row, the file and test that proves it, and any contradiction with the umbrella plan, F5.6 names or F6 behaviour, listed with a pick.

## Acceptance

1. Settings > Intake routing table can be drawn: `api.routing()` returns four rows equal to the design's (`label: bug` → Support › Triage; `label: feature` or `enhancement` → Development › Planning; `label: documentation` → Docs › Write) plus the manual row "Manual request → Conductor decides → Planning or Triage", with `active: false` for a rule whose workstream has no flow.
2. "Add rule", delete and reorder work from `orca-conductor routing add|remove|move`; an invalid rule is refused with a message naming the problem, and the file is unchanged.
3. A request added with Goes to `Support › Triage` is routed there without consulting the table and logs a `routed` event with actor `user`.
4. A request with `Conductor decides` and kind `feature` routes to Development; with kind `chore` it becomes `needs` with reason "No routing rule matched" and its Inbox card can be drawn from `attention`.
5. Picking a target for a `needs` item routes it, clears `attention` and appends a `routed` event with meta "You picked it".
6. A GitHub issue labelled `bug` and `feature` routes to Support (table order), a label `Bug ` matches `bug`, and `debug` does not.
7. An item with no project is `escalated` with reason, never silently left `open`.
8. The Route decision rule returns UI for label `ui` or a file under `src/ui/` and code otherwise, so the Support preset reaches Triage or UI fix.
9. Each outcome appends exactly one `conductor` event with the item id; the Overview "routed today" count equals the day's `routed` events.
10. A paused factory routes nothing; a second route call for a routed item is refused; old item files and a `factory.json` without `routing` load unchanged.

## Gates

1. `npm test -- tests/routing.test.ts` passes all 32 rows of the Design test table. (proves: G1, G3)
2. `npm test -- tests/routing-worker.test.ts tests/work-items.test.ts` passes the three outcomes, their reasons, idempotence, pause and old-record loading. (proves: G2)
3. `npm test -- tests/routing.test.ts` rows 26 to 30 and `npm test -- tests/factory-settings-schema.test.ts` pass, and the default rule table equals requirement 7. (proves: G3)
4. `npm test -- tests/client.test.ts tests/routing-worker.test.ts` passes the `routing` and `intake route` commands including the refusal cases. (proves: G4)
5. The routing worker tests assert one `conductor` event per outcome with `itemId`, action and actor, and the lead runs `npm run typecheck`, `npm test` and `npm run build`. (proves: G5)

## Not in scope

1. Jev routing, confidence numbers and thresholds, "Routed by Jev" chips, duplicate checks (F22, M6).
2. The Settings and Inbox screens, the Workstreams canvas editor, the Overview strip (M3/M4: F11, F12, F13).
3. The decision block engine, running stages, and the Route decision's walk through the flow (F8); F7 only supplies the rule function and the first stage.
4. Creating items, the GitHub issue list, the sweep, and `--open-issue` (F6).
5. Approvals and the Approvals queue (F7.5, F10); a `needs` item showing in "Waiting on you" is F10's read of `status`.
6. Per-workstream capacity and the paused flag itself (F9, F17); F7 only honours the flag.
7. Rule conditions beyond labels, kinds and file prefixes (for example title regex, assignee, repository).
