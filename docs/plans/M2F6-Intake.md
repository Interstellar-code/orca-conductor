# M2 F6: Intake, manual and GitHub label
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: `orca-conductor intake add` queues a manual request with the Inbox form's fields (title, details, kind, "Goes to"), and with `--open-issue` also opens a GitHub issue carrying the factory label that the request keeps as its history.
G2: `orca-conductor intake issues` lists the repository's open issues with the Inbox filters (Not in factory, In factory, All open) and search, and `intake send <n…>` adds the factory label to the chosen issues.
G3: `orca-conductor intake sweep` claims every queued manual request and every labelled, unclaimed issue exactly once into a work item that carries its Orca project id and a source link, writes the `github`, `automation` and `you` events, and does nothing but report a reason while the factory is paused or the source is off.
G4: `orca-conductor intake pending` and `factory pending` serve the Inbox "Waiting for the next sweep" list and the sweep timing, and `factory pending` has a documented exit-code contract an Orca automation can use as its precheck.
G5: The Intake sweep and GitHub label trigger automations come from one specification that the worker either creates through Orca or prints as commands for the owner, whichever the S0 spike allows.
G6: The worker exposes named `api.intake*` and `api.factoryPending` handlers, typed in `src/shared/views.ts`, that the M3/M4 Inbox UI can call without further worker work.

## Overview

Roadmap context: F6, milestone M2. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md) section 4 F6, owning the section 3.2 Inbox rows and the section 3.8 Intake and Automations rows that name F6. Depends on F5.6 (the single source of truth for shared names: `projectId`, `workspaceId`, `labels` and `goesTo` on `WorkItem`, the `factory.json` v1 `intake` section with `sweepMinutes`, the paused state in `~/.orca-conductor/factory-state.json`, the Event actions table, the project selector, `FactoryWriter` behind `work.lock`; this plan uses only those names) and on the S0 spike (can the worker create Orca automations, can an automation call `orca-conductor`). Unblocks F7 (routing consumes the items this sweep creates), F8 (the engine starts from routed items) and the Inbox UI in M3/M4 (sidebar Inbox in F11, board Inbox tab in F12). Source of record is the F5 store: items in `~/.orca-conductor/items/` (`src/worker/work-items.ts`), events in `events/` (`src/worker/event-log.ts`).

Owns rows (umbrella section 3.2): "Add a request: title, details, kind, Goes to"; "Also open a GitHub issue"; "GitHub issues list ... filters Not in factory / In factory / All open, search, multi-select, Send N to factory"; "Waiting for the next sweep list, Run sweep now, Intake sweep in 4 min, paused reason"; "Issue state In factory · Triage" (linking only; the stage name comes from F8). Section 3.8 Intake: the GitHub on/off, label, repository and Manual on/off worker behaviour (the settings page UI is not here); Automations: the Intake sweep and GitHub label trigger rows and the `orca-conductor factory pending` precheck. Approvals: intake starts nothing and accepts no approval, so [shared-approval-contract.md](./shared-approval-contract.md) is cited and none of its records is read or written here; a work item this sweep creates is only queued, and any start comes from F8 under the contract's rules (stage starts from worker-held briefs, F7.5 records at the gates). Not owned: kind values mismatch (decided in the umbrella: Feature, Bug, Chore; the sidebar design update is F11), duplicate check and "Routed by Jev" chips (F22), routing rules and the "Conductor decides" fallback (F7), Stage hand-off automation (F8), Stall watch and Daily digest (F17, F18).

Today nothing writes items. `WorkItems.create` (`src/worker/work-items.ts`) and `EventLog.append` (`src/worker/event-log.ts`) exist but no command or API calls them; `orca-conductor items` and `events` (`src/worker/client.ts`, cases `items` and `events`) are read-only. No code in `src` shells out to `gh`; the worker reaches Orca through `OrcaAdapter.runCli` (`src/worker/adapter.ts:228`) and `agent-team` can run Orca in the caller's shell through `ShimExec` (`src/shared/ipc.ts`). The name "sweep" is already used by `startSweep` in `src/worker/collab.ts` (the liveness pass); this plan always says "intake sweep".

F6 adds three things. A GitHub client (`gh`, argument arrays, no shell). An intake service that owns the pending manual queue, the issue list, the label write and the intake sweep. A command and API surface over it, with an exit-code contract for the automation precheck. It has no UI task: the Inbox screens are M3/M4. The worker contract below is shaped so those screens can be drawn without more worker changes.

Screens (read from `docs/designs/project/Factory.dc.html`, Inbox tab, and `SidebarInbox.dc.html`):

1. Header strip: chip "Intake sweep in 4 min" or "Swept just now · next in 5 min" or "Intake sweep paused"; beside it, when paused, "The factory is paused, so the sweep waits."; button "Run sweep now" (disabled at half opacity while paused). Served by `api.intakeStatus` (`nextSweepAt`, `lastSweepAt`, `paused`, `pausedReason`) and `api.intakeSweep`.
2. "Add a request" card, "Manual intake: an idea, a feature or a bug you noticed": Title, Details, Kind segmented Feature / Bug / Chore, "Goes to" select ("Conductor decides (Jev)", "Development › Planning", "Support › Triage", "Docs › Write"), toggle "Also open a GitHub issue" with help "Opens as issue #N with the factory label, so it keeps its history" or "Stays a manual item with no issue number", button "Add to factory". Served by `api.intakeAdd`; the select options come from F5.6 flows (stages whose block is a start target), not from F6.
3. "Waiting for the next sweep · N" list under the card, each row `#62 Title` plus meta "Manual · feature · issue opened · goes to Support › Triage · added just now" or "GitHub · labeled just now"; empty text "Nothing waiting. New requests and labeled issues show up here." Served by `api.intakePending`.
4. "GitHub issues" card with repository chip (`Interstellar-code/orca-conductor`), filter chips "Not in factory N", "In factory N", "All open N", "Search issues", checkbox rows with number, title, label chips (bug, enhancement, documentation), "opened 2 days ago by you" or "factory label Dec 8", state "In factory · Triage" or "In factory · next sweep" (not selectable), footer "N selected · the intake sweep picks them up within 5 min" / "Select issues to send them to the factory" and button "Send N to factory" ("Send to factory" at zero), after sending "N sent. They wait for the next sweep." Empty texts: open "Every open issue is in the factory or closed. New issues show up here."; in "No issues are in the factory yet. Select some under Not in factory."; all "No open issues on this repository." Served by `api.intakeIssues` and `api.intakeSend`.
5. Sidebar Inbox (`SidebarInbox.dc.html`): the same card compressed (Title, Details, Kind with Feature / Bug / Docs / Support, "Workstream: Auto · intake rules decide", "Send to factory"), "Import GitHub issues" with "Sending adds the factory label; the next sweep picks them up.", rows `#153 Settings: remember the last tab` with labels and "2 selected" / "Send 2 to factory", and "Waiting for the next sweep · 2" with "Run sweep now", rows "GitHub · 15 min ago" and "you · 1 h ago", and "Next sweep in 6 min · every 15 min". Same API.
6. Settings, Intake (`Factory.dc.html`, Settings): "GitHub issues: An issue with the label joins the factory. Repository ...; the Orca GitHub app is connected." with `label: factory` and on/off; "Manual: You add a request from the conductor chat or with New work item."; Automations table rows "Intake sweep" (Every 5 min, Claude · Sonnet 5.5 · low) and "GitHub label trigger" (`github.labeled label=factory`, Orca bot · no agent); the sweep's precheck is `orca-conductor factory pending`. F6 serves the status and the automation specification; the settings editor UI is F13/M4.
7. Activity (read only here): "#44 labeled factory — by you, from the Inbox · the next sweep routes it" (kind `github`), "Intake sweep ran — Nothing new to route; checked open issues for repeats" (kind `automation`), and a `you` event when a request is added. F6 writes these.

Two mismatches the design leaves open and this plan records: the board says the sweep runs every 5 min and the sidebar says "every 15 min" (Decision 9), and the sidebar Kind has Docs and Support where the board has Chore (umbrella decision 7: Feature, Bug, Chore).

## Requirements

1. `orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]` validates the input, optionally creates the GitHub issue, and stores a pending manual request for the project. It prints the request id and, with `--open-issue`, the issue number and URL.
2. Without `--open-issue` the request has no issue number ("Stays a manual item with no issue number"). With it, a failure to create the issue stores nothing and exits 1 with the `gh` error; a request that was queued is never queued twice by a retry.
3. `orca-conductor intake issues [--filter not-in|in|all] [--search <text>] [--limit <n>] [--project <id|path>]` lists open issues of the project's repository, each with number, title, labels, author, created time, label time when known, and a state of `not-in-factory`, `next-sweep` (labelled, unclaimed) or `in-factory` with the item id, status and current stage name when the item has one. It also returns the three filter counts.
4. `orca-conductor intake send <n…>` adds the factory label to each open issue, creating the label when the repository lacks it, ignores an issue that already has it, and reports a per-issue result. It writes a `github` event `labeled` per issue newly labelled.
5. `orca-conductor intake pending [--project <id|path>]` and `orca-conductor factory pending [--project <id|path>]` list or count what the next sweep would claim: queued manual requests and labelled, unclaimed issues. Both exit 0 when there is work and 4 when there is none; 1 is an error.
6. `orca-conductor intake sweep [--project <id|path>]` runs one intake sweep now: skips with a reason when paused or when both sources are off, otherwise claims the manual queue and the labelled issues, creates one work item each with `projectId`, `workspaceId`, `projectPath` and `projectName`, the issue's full label list in `labels` and the request's `goesTo` (F5.6 item fields), links the source, appends events, hands each new item to routing when F7 is present, and records the sweep time.
7. A claim is exactly once: re-running a sweep, running two sweeps at once, a sweep that stops half-way, or an issue created by `--open-issue` that is both in the queue and labelled never produce two items.
8. The switches come from the project root's `.conductor/factory.json` (`intake.github`, `intake.manual`, `intake.sweepMinutes`), read through the F5.6 reader, never from a stage worktree; the paused state comes from F5.6's worker state `~/.orca-conductor/factory-state.json` (`isPaused(projectId)`), and a damaged state file reads as paused. F6 owns the paused-sweep skip: while paused the sweep, "Run sweep now" and `factory pending` report `paused` and claim nothing; adding requests and sending issues still work and wait. F9 only tests this skip and adds no second check.
9. The worker gives the Inbox UI `api.intakeStatus`, `api.intakeAdd`, `api.intakeIssues`, `api.intakeSend`, `api.intakePending`, `api.intakeSweep`, `api.intakeAutomations` and `api.factoryPending`, with request and result types in `src/shared/views.ts`; every state change fires the existing `changed` event. Every handler and command takes F5.6's project selector (`{ projectId?, workspacePath? }`, CLI `--project <id|path>`); F6 defines no `projectPath` input.
10. One automation specification (`Intake sweep`, `GitHub label trigger`) is produced by `orca-conductor intake automations [--create]`: the default prints the exact commands; `--create` has the worker create them through Orca when the S0 result and a probe of the Orca CLI allow it, and otherwise prints them and exits 1 with that reason.
11. Failures stay distinct: `gh` missing, `gh` not authenticated, no repository, network or rate limit, a rejected label, a damaged queue file, a busy state lock. None is reported as "no work".
12. Tests use fake Orca, a fake `gh` runner and temporary storage; no test calls real GitHub or real Orca.

## Decisions

1. `.conductor/`, not `.agents/`: the umbrella text says `.agents/factory.json`; main (0.9.0) moved project files to `.conductor/` (`PROJECT_DIR` in `src/shared/team.ts`, README "Project files: .conductor/"). F6 reads `.conductor/factory.json` only, with no fallback, as AGENTS.md says.
   (applies to: 5)
2. GitHub access is the `gh` CLI called with `execFile` and an argument array (no shell), through an injectable runner, in `src/worker/github.ts`. The binary is found from `ORCA_CONDUCTOR_GH`, else `PATH`, else `/opt/homebrew/bin` and `/usr/local/bin` (a GUI-started Orca often lacks them). Nothing in the repo does this today. Orca's own GitHub integration is not used until Q1 says it exposes list, label and create.
   (applies to: 2, 4)
3. Manual requests wait in a queue, not as items: the umbrella says the sweep creates items, so `add` writes `~/.orca-conductor/intake/<id>.json` (id `I` and eight hex characters), validated by a Zod schema and written under `work.lock` through `writeAtomic`. The managed-folder list in `src/shared/paths.ts` (`FactoryManagedDir`, `validateFactoryPaths`) gains `intake`.
   (applies to: 3, 5)
4. The claim key is the source link. A claimed manual request becomes an item with `source: "manual"` and `sourceRef: { kind: "manual", id: <request id> }`; when it has an issue, `sourceRef: { kind: "github", id: "<n>", url, label }` so `itemLabel` (`src/shared/work-items.ts`) shows `#62`. A labelled issue becomes `source: "github"`, `sourceRef { kind: "github", id: "<n>", ... }`. Before creating, the sweep looks for an item in the same project with the same source key and uses it; this makes retries and the `--open-issue` double appearance idempotent. Queue files are removed only after the item and its events are written; a leftover file whose item exists is deleted on the next sweep.
   (applies to: 5)
5. One sweep at a time per project: an in-process single-flight guard plus the `work.lock` around each write. A second call while one runs returns `skipped: busy` (exit 4), not an error and not a second run.
   (applies to: 5)
6. Exit codes of `orca-conductor` (existing: 0 ok, 1 command failed, 2 plugin not running, 3 plugin stopped answering, `src/cli/orca-conductor.ts`): new code 4 means "nothing to do" for `intake pending`, `factory pending` and `intake sweep` (paused, off, busy, or nothing waiting for pending). `ShimResponse` (`src/shared/ipc.ts`) gains an optional `exitCode`; the CLI exits with it when present. `--json` output keeps the existing wrapper `{ "ok": !isError, ...data }`; exit 4 is `ok: true` with `work: false`. A precheck that cannot tell must not look idle (S0-a): when `factory pending` hits an error (GitHub failed with nothing queued, a damaged queue or state file) it exits 1 and the worker also appends a `sweep-ran` event with `data.result: "error"` and the reason (once per distinct reason per hour, so a 5-minute precheck does not flood Activity), so F10's `api.factorySummary` shows the automation as failing whatever Orca logs. Whether Orca tells exit 1 from exit 4 follows S0's findings outcome for the precheck-error probe: `distinct` (a non-zero precheck error is logged differently from `skipped_precheck`) keeps exit 1 for error and 4 for nothing; `indistinguishable` (every non-zero looks like a skip) makes the printed precheck exit 0 on error through the constant `PRECHECK_ERROR_EXIT`, so the automation runs, `intake sweep` reports the error and writes its own `sweep-ran` error event; `not tested` keeps 1 and 4 and says so in the printed text. Only constants change.
   (applies to: 1, 8)
7. Kind from a GitHub issue at claim: label `bug` gives `bug`; `chore` gives `chore`; `documentation` gives `chore` (the Docs kind was dropped; the workstream choice covers Docs, umbrella decision 7); anything else `feature`. F7 owns the workstream; F6 only sets the item kind. A manual request keeps the kind and "Goes to" the user gave. F6 stores "Goes to" as the F5.6 item field `goesTo: { workstream, block } | null` (ids, never titles; `conductor` means `null`, "Conductor decides"), and adds no visit: F7 reads `goesTo` and writes the first visit, so F7 does not refuse the item as already routed. `--goes-to` takes ids (`support/tri`); titles (`Support/Triage`) are accepted case-insensitively as CLI input only and resolved to ids before storing. The block is not validated against flows unless F5.6's flow reader is present (then unknown values are refused at add). A labelled issue gets `goesTo: null` and `labels` set to the issue's full label list (names only, as `gh` returns them), which F7's `labels` rules match.
   (applies to: 5)
8. Routing is a dependency, not part of F6: `runIntakeSweep(deps)` takes an optional `route(item)`; with none (before F7) new items keep status `open`, no visit and `flow: null`, and the sweep event says "waiting for routing" (F7's routed item with no flow state is then queued for F8's tick). F7 passes its router in `main.ts` without changing the sweep. The `conductor` routed event belongs to F7.
   (applies to: 5, 7)
9. The sweep interval is 5 minutes, as the board and the Automations table say; the sidebar's "every 15 min" is a design inconsistency to fix in F11. `intake.sweepMinutes` (default 5, 1 to 60) is declared in F5.6's `factory.json` v1 and read from it; `nextSweepAt` is `lastSweepAt` plus the interval, advisory only, since the Orca automation owns the real schedule.
   (applies to: 5, 7)
10. Paused reason strings are codes in the worker (`paused`, `intake-off`, `busy`); the sentence "The factory is paused, so the sweep waits." lives in `src/ui/strings.ts` for the UI (task owner M3/M4) and in the CLI text for F6.
   (applies to: 5, 7, 8)
11. `intake send` never deletes a label and never closes or edits an issue. `--open-issue` creates the issue with the label, the title, and the details as body; it never edits an existing issue. The only GitHub writes in F6 are label add, label create (when absent) and issue create.
   (applies to: 2, 4)
12. Automations: one pure specification (`src/worker/automations.ts`) lists name, trigger, precheck and command. "Intake sweep": every 5 min, precheck `orca-conductor factory pending`, command `orca-conductor intake sweep`. "GitHub label trigger": `github.labeled label=<label>`, no precheck, same command. Both S0 outcomes are one code path: probe `orca automations` through `OrcaAdapter.runCli`; if it works, create (or find an existing one by name and leave it); if not, print the commands. The printed form is always available. Whether the sweep automation runs an agent (design: "Claude · Sonnet 5.5 · low") or Orca's bot is Q4; the specification carries a `runs` field so either fits.
   (applies to: 6)
13. Events written (kinds from `FACTORY_EVENT_KINDS`, `src/shared/work-items.ts`): `you` / `request-added` ("Request added: <title>", actor `user`); `github` / `labeled` ("#44 labeled factory", meta "by you, from the Inbox · the next sweep routes it", actor `user`; "by GitHub" actor `github` when the sweep finds a label it did not set); `automation` / `sweep-ran` ("Intake sweep ran", meta "N new · M routed" or "Nothing new to route", actor `automation`) once per `intake sweep` call: `data: { result: "ran" | "skipped" | "error", reason, claimed, automation }` as F5.6's Event actions table defines it (a skip by `paused`, `intake-off` or `busy` has `result: "skipped"`; a precheck or sweep error has `"error"`). The action names come only from that table (X6); F6 invents none. Each other event carries `itemId` once the item exists.
   (applies to: 5)
14. The `orca-conductor` client sends `terminalId: null` (`src/cli/orca-conductor.ts`), so intake actions are attributed to the user, not to an agent. An agent that runs `orca-conductor intake add` from its shell is attributed to the user too; this is accepted for v1 and is called out in K6.
   (applies to: 8)

## Design

### Contracts and data shapes (applies to: 1, 3, 7)

`src/shared/intake.ts` holds the pure parts: types, Zod schemas, limits, kind-from-labels, source-key helpers, the exit-code constants and the command JSON shapes. Nothing in it touches a file, `gh`, Orca or the clock. Limits: title 1 to 200 characters after trimming, details up to 10 000, `--limit` 1 to 200 (default 50), `intake send` at most 50 numbers per call.

Queue record (`intake/<id>.json`): `{ version: 1, id, title, details, kind, goesTo: { workstream, block } | null, projectPath, projectId | null, projectName, issue: { number, url } | null, createdAt, actor }`. Sweep state (`intake/sweep.json`): `{ version: 1, projects: { [projectPath]: { lastSweepAt, lastResult } } }`.

Command JSON (all under the wrapper `{ ok, ... }`):

| Command | Success data | Exit |
| --- | --- | --- |
| `intake add` | `{ request: { id, title, kind, goesTo, issue: { number, url } or null, createdAt } }` | 0; 1 on invalid input or `gh` failure |
| `intake issues` | `{ repository, label, counts: { notIn, in, all }, issues: [{ number, title, labels[], author, createdAt, labeledAt or null, state: "not-in-factory", "next-sweep" or "in-factory", item: { id, status, stage or null } or null, url }] }` | 0; 1 on `gh` failure |
| `intake send` | `{ results: [{ number, result: "labelled", "already", "not-open", "not-found" or "error", error? }], labelled: n }` | 0 when none is `error`; 1 otherwise (partial results still printed) |
| `intake pending` | `{ work: boolean, count, paused, pausedReason, manual: [...], github: [...], githubError: string or null }` | 0 work; 4 none; 1 error |
| `factory pending` | `{ work, count, paused, pausedReason, githubError }` (counts only, no lists) | 0 work; 4 none; 1 error |
| `intake sweep` | `{ ran: boolean, skipped: "paused", "intake-off", "busy" or null, claimed: [{ itemId, source, issue or null, title }], routed, errors: [{ source, message }], at, nextAt }` | 0 ran; 4 skipped; 1 when it ran with an error that stopped it |
| `intake automations` | `{ automations: [{ name, trigger, precheck or null, command, runs, status: "created", "exists" or "printed" }], reason? }` | 0; 1 when `--create` could not |

`factory pending` rules, in order: factory paused gives `work: false`, `pausedReason: "paused"`, exit 4. Manual queue non-empty gives exit 0 even if GitHub fails (the error is reported in `githubError`). GitHub labelled and unclaimed issues give exit 0. Nothing and GitHub reachable or off gives exit 4. Nothing and GitHub failed gives exit 1: an automation that cannot tell must not look idle. In that case, and for any other error (damaged queue or state file), the worker also appends one `sweep-ran` event with `data.result: "error"` (deduplicated per reason per hour) so the failure is visible in Activity and in F10's `api.factorySummary` even when Orca logs exit 1 like a skip (S0-a, Decision 6; the exit used for an error is the constant `PRECHECK_ERROR_EXIT`, set by S0's findings outcome). It makes at most one `gh issue list` call. The read-only rule of Constraint 3 has this one exception: the error event.

Text output (no `--json`) mirrors the existing style (`items` prints `label status title · stage · project`): one line per request or issue, a trailing summary line, errors on stderr. The no-work text is "Nothing waiting."; the paused text is "The factory is paused, so the sweep waits."

### GitHub client (applies to: 2)

`src/worker/github.ts`: `createGithub(run: GhRunner)` returning `listIssues`, `addLabel`, `ensureLabel`, `createIssue`, `repositoryOf`. `GhRunner` is `(args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string; code: number }>`; the default wraps `execFile` with `maxBuffer` 16 MB and a 20 s timeout. Repository: `intake.github.repository` from factory.json, else the `origin` remote of the project root parsed as `owner/name` (`github.com` https or ssh), else error `no-repository`. Errors are a typed `GithubError { code: "gh-missing" | "gh-unauthenticated" | "no-repository" | "network" | "not-found" | "rejected", message }`; stderr text is mapped, never swallowed. Reads use `gh issue list --repo <r> --state open --limit 200 --json number,title,labels,author,createdAt,url`; label time uses `gh api` on the issue timeline only for the issues shown, once per list call, and may be `null` (Q5). Writes: `gh issue edit <n> --repo <r> --add-label <label>`, `gh label create <label> --repo <r>` when the label is absent, `gh issue create --repo <r> --title <t> --body <b> --label <label>`.

### Intake service (applies to: 3, 4)

`src/worker/intake-store.ts` owns queue files and `sweep.json` (list, add, remove, read and write state), reusing `acquireWorkLock`, `writeAtomic` and `validateFactoryPaths` as `WorkItems` does. `src/worker/intake.ts` composes the store, `github`, `WorkItems`, `EventLog` and the F5.6 settings reader into `add`, `issues`, `send`, `pending` and `status`. `add` order: validate, resolve the project and settings, create the issue when asked, write the queue file, append the `you` event. If the file write fails after the issue exists, the error names the issue number so a retry cannot create a second. `send` validates every number against the open list before writing, labels each issue, appends one event per newly labelled issue. `status` returns `{ project: { id, path, name }, paused, pausedReason, github: { enabled, repository, label, ready, error }, manual: { enabled }, sweepMinutes, lastSweepAt, nextSweepAt, pendingCount }`.

### Sweep (applies to: 5)

```mermaid
flowchart TD
  A[intake sweep] --> P{Paused or both sources off?}
  P -->|yes| S[Report skipped and reason, claim nothing]
  P -->|no| G{Sweep already running?}
  G -->|yes| B[Report skipped busy]
  G -->|no| M[Claim queued manual requests]
  M --> I[Claim labelled open issues without an item]
  I --> E[Write items, then events, then delete queue files]
  E --> R[Route new items if F7 router present]
  R --> T[Record lastSweepAt, append sweep event]
```

Each claim: find an item with the same source key in the project; if found, only clean up; else `WorkItems.create` with the F5.6 fields, then events, then remove the queue file. A claim that fails stays pending and is listed in `errors`; the sweep continues with the others and exits 1 only when nothing could be claimed and an error occurred. Sweep time is recorded even for a sweep with no new claims, so "Swept just now · next in 5 min" is true.

### Automations (applies to: 6)

`automationSpecs(settings)` returns the two entries from Decision 12. `ensureAutomations` probes (`orca automations list` through `OrcaAdapter.runCli`, tolerant of "unknown command"), lists existing entries by name, creates the missing ones, and returns status per entry. If the probe says unsupported, it returns `printed` with the commands formatted for a shell. The command syntax of `orca automations create` is unknown until S0 (Q4); the module keeps it behind one function so S0's answer is a one-function change, and the printed form is the always-correct path because it only shows the two `orca-conductor` command lines and the trigger.

### Worker API (applies to: 7)

Added in `src/worker/api.ts` beside `items`, `item` and `events` (lines 521 to 549), typed in `src/shared/views.ts`. Every handler takes F5.6's project selector (`{ projectId?, workspacePath? }`, defaulting to the focused project); `intakeStatus`, `intakePending` and `intakeIssues` also accept `allProjects` as F5.6 allows on reads.

| Handler | Input | Returns |
| --- | --- | --- |
| `api.intakeStatus` | `{ projectId?, workspacePath? }` | status object above |
| `api.intakeAdd` | `{ title, details?, kind, goesTo?, openIssue?, projectId?, workspacePath? }` | the add result; throws on invalid input |
| `api.intakeIssues` | `{ filter?, search?, limit?, projectId?, workspacePath? }` | issues, counts, repository |
| `api.intakeSend` | `{ numbers: number[], projectId?, workspacePath? }` | per-issue results |
| `api.intakePending` | `{ projectId?, workspacePath? }` | the pending lists and `work` |
| `api.intakeSweep` | `{ projectId?, workspacePath? }` | the sweep result (a skip is a result, not a throw) |
| `api.intakeAutomations` | `{ projectId?, workspacePath?, create? }` | the automation list with statuses |
| `api.factoryPending` | `{ projectId?, workspacePath? }` | the counts-only form used by the CLI |

The frames call these through `window.orca` (`src/ui/orca.ts`); the UI tasks (M3/M4) add the fake `window.orca` entries in `dev/fake-orca.js` and harness states. `main.ts` passes `intake` into `createApi` and wires `intakeStore.onChange` and the sweep result to the same change notification `workItems.onChange` uses.

### CLI client (applies to: 8)

`src/worker/client.ts` gains cases `intake` (subcommands `add`, `issues`, `send`, `pending`, `sweep`, `automations`) and `factory` (subcommand `pending`; unknown subcommands print the help). New valued flags join `FACTORY_FLAGS`: `details`, `goes-to`, `filter`, `search`. The project defaults to `placeOf` (`src/worker/client.ts:162`) for `request.cwd`; `--project <id|path>` overrides (F5.6's selector: a value that matches an Orca project id is an id, anything else a path; `--all-projects` on the read commands); no project fails with "Run this inside an Orca project, or pass --project." `--details -` reads stdin (the existing `-` handling in `src/cli/orca-conductor.ts`). `CLIENT_HELP` lists the new commands with their exit codes. `src/cli/orca-conductor.ts` returns `answer.exitCode ?? (answer.isError ? 1 : 0)`.

## Constraints

1. Follow AGENTS.md: two-space indentation, double quotes, semicolons, named exports, Zod for persisted files and settings, UI copy in `src/ui/strings.ts` (none changes here), tests beside the matching suite, no new dependencies, `dist/` never hand-edited.
2. Item and event writes go through `WorkItems` and `EventLog` behind `work.lock`; run records are untouched (`Store.mutate` is not used because no run changes).
3. Read-only commands (`intake issues`, `intake pending`, `factory pending`, `intake automations` without `--create`) write nothing: no queue file, no item and no `sweep.json` change; the one exception is the deduplicated `sweep-ran` error event of Decision 6 when a precheck cannot tell.
4. Existing exit codes 0 to 3 and `--json` wrapper keep their meaning; commands other than the new ones keep their current output.
5. No test or gate calls real GitHub or real Orca. A live check on the owner's Mac (a real `gh` login, a throwaway issue, a real automation) is the owner's, not the team's.
6. Authoritative `intake` settings come from the project root checkout, not a stage worktree (umbrella decision 5); `paused` comes from F5.6's worker state file.
7. Preserve distinct transport, `gh`, worker and host failures (AGENTS.md); a rejected command is never turned into success.

## Risks

K1 — `gh` is missing from the worker's PATH or not logged in, so intake silently does nothing — level 3 — guard: typed `gh-missing` and `gh-unauthenticated` errors surfaced in `intakeStatus.github.error`, `factory pending` exits 1 when GitHub fails and nothing else waits — task 2
K2 — a crash or a race creates two items for one request or issue — level 4 — guard: source-key lookup before create, items written before queue files are removed, single-flight per project, a test that interrupts a sweep between steps and reruns — task 5
K3 — `--open-issue` creates the issue and the queue write then fails, so a retry makes a second issue — level 3 — guard: the error names the created issue number; the test injects a failing write — task 4
K4 — tests or a gate write to a real GitHub repository or real Orca automations — level 4 — guard: the runner and Orca are injected; the default runner is not used in tests; the live check is the owner's — task 4
K5 — Orca automations cannot be created or called by the worker, or their syntax differs from the probe's guess — level 3 — guard: printing is the guaranteed path; the create call sits behind one function; both outcomes have tests — task 6
K6 — an agent in a shell can queue requests and open issues, flooding the factory — level 2 — guard: per-call limits (title, details, `send` batch), no automatic repetition, attribution recorded as the user; a stricter rule waits for F7.5's approval records — task 8
K7 — the new exit code 4 is read by existing scripts as failure — level 2 — guard: only the new commands use it; help and README state the contract; `--json` carries `work` and `skipped` explicitly — task 8
K8 — the labelled-issue list for a large repository is slow or rate limited, delaying the precheck every 5 minutes — level 2 — guard: one list call capped at 200, 20 s timeout, `network` error class, label time looked up only for displayed rows — task 2
K9 — a precheck error is logged by Orca like a skip, so a broken `gh` login makes the sweep look idle — level 3 — guard: the worker writes a `sweep-ran` error event on every distinct precheck failure and, when S0 finds the two indistinguishable, the printed precheck exits 0 on error so the sweep runs and reports it — task 4

## Open Questions

Q1 — Does Orca's own GitHub integration (the "Orca GitHub app is connected" in the design) expose issue list, label and create to the worker, so `gh` is unnecessary? — blocks: none — pick: use `gh` now behind the `GhRunner` interface and swap to Orca's integration if S0 or the Orca CLI shows it; check `orca github --help` in S0
Q3 — Does Orca log a precheck that exits 1 (error) differently from one that exits 4 (nothing to do)? S0 must add a precheck-error probe to its section C and record the outcome `distinct`, `indistinguishable` or `not tested`; Decision 6 picks the exit for each. — blocks: none — pick: the only dependency is the constant `PRECHECK_ERROR_EXIT` and the answer is the owner's live check; keep 0 = work, 4 = nothing, 1 = error, plus the `sweep-ran` error event in every case
Q4 — Can the worker create automations (R5), and does the Intake sweep need an agent (design: "Claude · Sonnet 5.5 · low") or can an Orca bot run `orca-conductor intake sweep` directly? — blocks: none — pick: no agent for F6 (the sweep is deterministic); an agent appears when F7/F22 routing needs one; print commands if creation is not possible
Q5 — Is "factory label Dec 8" (when the label was set) required in the issues list? It needs the issue timeline, one extra `gh api` call per displayed issue. — blocks: none — pick: return `labeledAt: null` in v1 and show "labeled" without a date; add the timeline lookup only if the design review insists
Q6 — Should a manual request be an item immediately (status `open`, no visit) instead of a queue file, which removes the queue store and the claim race? The umbrella says the sweep creates items. — blocks: none — pick: keep the queue (the "Waiting for the next sweep" list is then exactly the queue plus labelled issues); revisit if F8 wants items at add time
Q7 — Are several projects swept by one automation run, or one automation per project? The worker serves all projects; `factory.json` is per project root. — blocks: none — pick: one project per call (`--project` or the cwd's), one automation per project, and a later "all projects" loop if the owner runs several factories

## Tasks

### 1. Intake contracts, limits and exit-code plumbing
- Role: `builder-core`
- After: none
- Files: `src/shared/intake.ts`, `src/shared/ipc.ts`, `tests/intake.test.ts`
- Done when: `src/shared/intake.ts` exports the queue-record and sweep-state Zod schemas, limits, `kindFromLabels`, `sourceKeyOf`, the exit-code constants (0, 1, 4 and `PRECHECK_ERROR_EXIT`, default 1) and the command result types from Design; `ShimResponse` in `src/shared/ipc.ts` gains an optional `exitCode`. Run `codegraph impact ShimResponse` first and report callers outside the task. Tests cover each schema accept and reject, label-to-kind (bug, chore, documentation, enhancement, none), and source keys for manual and GitHub. `npm test -- tests/intake.test.ts` and `npm run typecheck` pass.

### 2. GitHub client over `gh`
- Role: `builder-core`
- After: none
- Files: `src/worker/github.ts`, `tests/github.test.ts`
- Detail: argument arrays only, never a shell string; the runner is injected. Locate `gh` from `ORCA_CONDUCTOR_GH`, `PATH`, then `/opt/homebrew/bin` and `/usr/local/bin`.
- Done when: `createGithub(run)` implements `listIssues`, `addLabel`, `ensureLabel`, `createIssue` and `repositoryOf` with the typed `GithubError` codes of Design. Tests with a fake runner cover each error class from stderr text, repository from `factory.json` and from an ssh and an https remote, an issue title starting with `-`, the exact argument arrays, and the 200 cap. `npm test -- tests/github.test.ts` and `npm run typecheck` pass.

### 3. Pending-request store
- Role: `builder-core`
- After: 1
- Files: `src/shared/paths.ts`, `src/worker/intake-store.ts`, `tests/intake-store.test.ts`
- Done when: `FactoryManagedDir` and `validateFactoryPaths` accept `intake`; `IntakeStore` lists, adds and removes queue files and reads and writes `sweep.json` under `work.lock` with `writeAtomic`; a damaged file is reported by name and skipped, never deleted. Tests use temporary storage and cover add, list order, remove, a damaged record, concurrent adds and an unsafe path. `npm test -- tests/intake-store.test.ts tests/work-items.test.ts` and `npm run typecheck` pass.

### 4. Intake service: add, issues, send, pending, status
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/intake.ts`, `tests/intake-service.test.ts`
- Detail: requires the F5.6 item fields (`projectId`, `workspaceId`, `labels`, `goesTo`), the factory settings reader, the paused state module (`isPaused`) and `FactoryWriter`, using F5.6's names only; if F5.6 has not merged, stub the reader behind the dependency interface and say so in the report. Never use the real `gh` runner in a test.
- Done when: the service implements Requirements 1 to 5 and 8 with injected `github`, `WorkItems`, `EventLog`, settings and clock. Tests cover add with and without an issue, a failing `gh` creating nothing, the issue created then the file write failing (error names the number), every `send` result, an already-labelled issue, issue states for not-in, next-sweep and in-factory (with stage), the filter counts, search, paused (from the state file, including a damaged file reading as paused) and switch-off reporting, `--goes-to` ids and a title accepted as input and stored as ids, a failing `gh` with nothing queued writing one `sweep-ran` event with `result: "error"` (and a repeat within the hour writing none), and read-only commands writing no item, queue file or `sweep.json` change. `npm test -- tests/intake-service.test.ts` and `npm run typecheck` pass.

### 5. Intake sweep
- Role: `builder-core`
- After: 4
- Files: `src/worker/intake-sweep.ts`, `tests/intake-sweep.test.ts`
- Done when: `runIntakeSweep(deps)` implements Requirements 6 and 7 and Decisions 4, 5, 7, 8, 9 and 13: skips (paused, intake-off, busy) with reasons and no claims; claims manual requests and labelled issues once; sets kind from labels; passes the `route` hint to an optional router; writes events in the order item, events, queue removal; records sweep time. Tests include a sweep interrupted after the item and before the queue removal and rerun (one item), an `--open-issue` request that is both queued and labelled (one item), two concurrent sweeps (one runs), a failing claim that leaves the others claimed, a no-router run leaving items `open`, a created item carrying `labels` (the issue's full list) and `goesTo` as ids with no visit and `flow: null`, a paused project skipping with `sweep-ran` `result: "skipped"`, and event actions equal to F5.6's table. `npm test -- tests/intake-sweep.test.ts` and `npm run typecheck` pass.

### 6. Automation specification and creation
- Role: `builder-core`
- After: 1
- Files: `src/worker/automations.ts`, `tests/automations.test.ts`
- Detail: S0 may not have answered; build both paths. One function wraps the create call; the probe classifies the Orca CLI answer as supported, unsupported or error.
- Done when: `automationSpecs` and `ensureAutomations` implement Decision 12 and Requirement 10. Tests with a fake `runCli` cover supported (creates the two missing, leaves an existing one), unsupported (prints, returns `printed`), a CLI error (reported, nothing assumed), the label from settings in the trigger, and printed text containing the exact `orca-conductor factory pending` precheck and `orca-conductor intake sweep` command. `npm test -- tests/automations.test.ts` and `npm run typecheck` pass.

### 7. Worker API and wiring
- Role: `builder-core`
- After: 4, 5, 6
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/main.ts`, `tests/intake-api.test.ts`
- Done when: the eight handlers of Design exist in `createApi`, are typed in `views.ts`, receive `intake` through `ApiDeps`, and notify the existing change listeners on every state change; `main.ts` builds the store and service next to `WorkItems` and `EventLog`. Run `codegraph impact createApi` and `codegraph impact ApiDeps` first and fix every call site, including `dev/` fixtures that build an api, by hand. Tests call each handler with fakes and assert the result shapes, that a paused sweep returns a result, that invalid input throws, and that read handlers write nothing. `npm test -- tests/intake-api.test.ts tests/worker.test.ts` and `npm run typecheck` pass.

### 8. CLI commands and exit codes
- Role: `builder-core`
- After: 1, 7
- Files: `src/worker/client.ts`, `src/cli/orca-conductor.ts`, `tests/client.test.ts`, `tests/socket.test.ts`
- Done when: `intake add|issues|send|pending|sweep|automations` and `factory pending` work as in Design, with the new flags, the project defaults, `CLIENT_HELP` text and the exit-code contract; `orca-conductor.ts` exits with `exitCode` when present. Tests assert text and `--json` output for each command, flag errors (`--kind=`, unknown subcommand, no project), a stdin `--details -`, exit 0, 1 and 4 for the three pending and sweep cases through the socket path, `--project <id|path>` resolving an id and a path, `PRECHECK_ERROR_EXIT` honoured, and that exits 2 and 3 are unchanged. `npm test -- tests/client.test.ts tests/socket.test.ts` and `npm run typecheck` pass.

### 9. End-to-end flow test with fake Orca and fake `gh`
- Role: `builder-tests-docs`
- After: 8
- Files: `tests/intake-flow.test.ts`
- Done when: one test drives the real client handler, API and service with a fake `gh` runner and temporary storage through: add with `--open-issue`, add without, `intake issues` (the three filters), `intake send 44 45`, `factory pending` (exit 0), `intake sweep` (items with project id, three event kinds), the second sweep (nothing new, exit 0 with zero claims) and `factory pending` (exit 4), then paused (state-file pause: sweep exit 4, `factory pending` exit 4 with reason, add still queues), and a failing `gh` with nothing queued (`factory pending` exit 1 and one `sweep-ran` error event). `npm test -- tests/intake-flow.test.ts` passes.

### 10. README: intake commands and automation setup
- Role: `builder-tests-docs`
- After: 8
- Files: `README.md`
- Done when: README documents the six `intake` subcommands, `factory pending`, the exit codes 0, 1, 2, 3 and 4, the `gh` requirement, the `.conductor/factory.json` settings that apply, and the two ways to get the automations (created by the worker, or the printed commands the owner runs once), without claiming the Inbox UI exists. `rg -n "intake sweep|factory pending" README.md` finds each, and `npm run typecheck` still passes.

### 11. Review
- Role: `reviewer`
- After: 9, 10
- Files: none
- Done when: the reviewer reports, per Requirement 1 to 12, whether the diff satisfies it, with file and line evidence; specifically checks that no read-only command writes, that every GitHub write is label add, label create or issue create, that no `gh` call goes through a shell, and that no test uses a real runner. Findings are sent back to the owning task; no files are edited.

## Acceptance

1. `orca-conductor intake add "Export the run report as Markdown" --kind feature --goes-to conductor` prints a request id and exits 0; `intake pending` lists it with "Manual · feature" and `factory pending` exits 0.
2. With `--open-issue` the request carries an issue number and URL, the issue has the `factory` label and the details as body, and the later sweep creates one item, not two.
3. `intake issues --filter not-in` lists open issues without the label, `--filter in` lists labelled ones with their item stage ("In factory · Triage") or `next-sweep`, `--filter all` both; the three counts match the chip labels "Not in factory N", "In factory N", "All open N"; `--search` narrows by title.
4. `intake send 44 45` adds the label, reports `labelled` for each, writes two `github` / `labeled` events, and a repeat reports `already` and writes none.
5. `intake sweep` creates items that carry `projectId`, `workspaceId`, `projectPath` and `projectName`, with `sourceRef` set (`#62` for a request with an issue), `labels` set to the issue's full label list, `goesTo` set as ids (null for "conductor"), no visit and no flow state, writes `automation` / `sweep-ran` and `you` events, and a second sweep claims nothing and creates nothing.
6. While the project is paused in `~/.orca-conductor/factory-state.json` (a damaged state file counts as paused), `intake sweep` exits 4 with `skipped: "paused"`, `factory pending` exits 4 with `pausedReason: "paused"`, and adding or sending still works and waits; unpausing makes the next sweep claim them.
7. When `gh` is missing or not logged in, `intake issues`, `send` and `add --open-issue` exit 1 with a message naming the cause; `factory pending` with nothing queued exits 1, not 4, and a `sweep-ran` event with `result: "error"` and the reason is appended once.
8. `intake automations` prints the Intake sweep and GitHub label trigger commands including the `orca-conductor factory pending` precheck; `--create` either creates them or prints them and exits 1 with the reason, per what the Orca CLI supports.
9. Every `api.intake*` handler and `api.factoryPending` exists with typed inputs and results, and a state change fires the `changed` event.
10. Existing commands, exit codes 0 to 3 and the `--json` wrapper behave as before.

## Gates

1. `npm test -- tests/intake.test.ts tests/github.test.ts tests/intake-store.test.ts tests/intake-service.test.ts` passes (proves: G1, G2)
2. `npm test -- tests/intake-sweep.test.ts tests/intake-flow.test.ts` passes, including the interrupted-sweep, double-appearance and concurrent-sweep cases (proves: G3)
3. `npm test -- tests/client.test.ts tests/socket.test.ts` passes with the exit-code cases 0, 1, 4 for `factory pending` and `intake pending` and unchanged 2 and 3 (proves: G4)
4. `npm test -- tests/automations.test.ts` passes for the supported, unsupported and error probes (proves: G5)
5. `npm test -- tests/intake-api.test.ts tests/worker.test.ts` passes (proves: G6)
6. `npm run typecheck`, `npm test` and `npm run build` pass, run once by the lead after the review task (proves: G1, G2, G3, G4, G5, G6)
7. `rg -n "execFile|spawn|exec\(" src/worker/github.ts src/worker/intake.ts src/worker/intake-sweep.ts` shows `execFile` with an argument array only (no `shell: true`, no template-string command), and `rg -n "gh " tests/intake-*.test.ts tests/github.test.ts` shows no default runner in a test (proves: G2, G5)
8. The owner's live check on the Mac (a real `gh` login, a throwaway issue added with `intake add --open-issue`, `intake send`, one `intake sweep`, and the automations created or printed) is recorded by the owner, not the team (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Any UI: the Inbox tab, sidebar Inbox, Settings Intake and Automations sections, harness states and Playwright tests are M3/M4 (F11, F12, F13). F6 has no UI task; the screen rows above are served as API contracts only.
2. Routing rules and the "Conductor decides" fallback (F7); the `conductor` routed event.
3. The duplicate check, "Routed by Jev" chips and any Jev mode (F22).
4. Stall watch, quiet hours, Daily digest (F17, F18); the Stage hand-off automation (F8).
5. Closing, editing, commenting on or unlabelling GitHub issues; removing the label when an item ships; reading pull requests.
6. Telegram and other intake sources; Dart items; remote hosts.
7. Approvals for intake actions (F7.5); intake from `agent-team`.
