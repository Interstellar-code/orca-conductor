# M1F5: Work items and event log

*   **Author:** Rohit Sharma
*   **Status:** Approved (EGM review, five rounds; the AGY orchestrator review added a sixth)
*   **Date:** 2026-12-08
*   **Layout:** EGM design doc; Tasks, Acceptance and Gates follow the [conductor-plan v1 draft](./draft-conductor-plan-template.md).
*   **Roadmap:** F5, milestone M1 "Foundations" ([Factory roadmap](../designs/project/RoadmapTimeline.dc.html))
*   **Team:** `.agents/teams/plan-build.team.json` · Mode: team · Rounds: 2 · Member plan approval: no
*   **Build after:** F1 ([Conductor rename](./conductor-rename.md), merged in PR #18), F2 ([M1F2-RunOutcomeArchive.md](./M1F2-RunOutcomeArchive.md)) and F4 ([M1F4-FactorySettings.md](./M1F4-FactorySettings.md)) are merged to `main`. The build branch starts from `main` after they land; members never edit `main` (`.agents/teams/plan-build.team.json`).

--------------------------------------------------------------------------------

## Overview

F5 gives the software factory the two things it has no place for today: **work items** (one thing the factory works on, with the stages it went through) and a **factory event log** (what happened across the conductor, its automations, GitHub, the teams and the owner).

Both live in the plugin's state folder under `~/.orca-conductor`, beside the runs and the archive. A work item knows its kind, its source, the stage it is in and every stage it has been in, and which run served each stage. The event log is one append-only stream of what happened, with the item and run it belongs to.

F5 builds no screens. The factory board's Overview, Runs and Activity pages (F12) draw these two later; intake (F6), routing (F7), stages and exit checks (F8), gates and escalation (F9) and Jev decisions (F22) write into them later.

### Terms

1.  **Work item**: one thing the factory works on: a GitHub issue, a manual request, a Dart task. It has a kind (`feature`, `bug`, `chore`), a source, a status, and the stages it went through.
2.  **Stage visit**: one entry in an item's history: which workstream and stage the item was in, when it entered, when it left (empty while it is there), and the run that served it.
3.  **Factory event**: one line in the event log: what happened, who did it, and which item and run it belongs to.
4.  **Run**: one team or delegation session, as today (`Run` in `src/shared/collab.ts`).
5.  **F and M numbers**: features and milestones on the factory roadmap. F5 is this plan, F6 intake, F8 workstream stages, F9 gates and escalation, F12 the factory board.

## The Problem

Checked in the source on 2026-12-08, on `main` after F1.

1.  **There is no work item.** A run knows its lead, its brief and its task board (`Run` in `src/shared/collab.ts:153-192`), and the lead session knows the checkout (`LeadSession.path`, `src/worker/store.ts:33`). Nothing anywhere says "this run is the Build stage of one item", so the factory cannot show what it is working on, cannot follow an item through a rework, and cannot list items at all.
2.  **There is no factory event log.** `Run.events` (`src/shared/collab.ts:188`, element type `RunEvent` in `src/shared/flow.ts:23-38`) is a per-run trace of hand-offs inside one run, capped at `MAX_EVENTS = 400` (`src/shared/flow.ts:43`). It is not a factory-wide record: an intake sweep, a routing decision, a gate the owner approved, a stage that moved and an item that escalated are none of them run hand-offs, and today they leave no trace at all.
3.  **The store has room for runs and nothing else.** `Store` keeps `runs/<id>.json` plus one `index.json` (`src/worker/store.ts:136-152`). Every writer in `src/` writes whole files: `writeAtomic` (`src/worker/store.ts:107-121`) writes a temp file and renames it, and removes the temp file when the write, the close or the rename fails. The cleanup is best-effort after a successful exclusive open; when the exclusive open itself fails on an `EEXIST` collision, the existing temp path is deliberately left alone. There is no append helper anywhere in `src/` (no `appendFile`, no `createWriteStream`, no `"a"` flag). An event log that is appended to needs that machinery, built on the same atomic-write rules.
4.  **Nothing links a run to an item.** "One item, many runs" is the normal case: an item goes to Planning, comes back for a second round, goes to Build, and the Build stage is run by a different team. There is no field on `Run` for that link, so the relation would have to be guessed from titles and briefs.
5.  **Installed workers share one state folder.** `dataDir` keys every installed version to the same folder (`src/shared/paths.ts:122-124`) while `socketPath` keys each version's socket separately (`src/shared/paths.ts:31-36`), and `tests/updates.test.ts` keeps two installed-version workers ready at once. Two workers can therefore write the same namespace, so F5's writes need a cross-process lock and its reads cannot trust an in-process cache.
6.  **The design already fixed the vocabulary.** `docs/designs/project/Factory.dc.html` shows the item kind buttons `Feature`, `Bug`, `Chore` (`:818`), the run report field `Work item` (`:765`, `:1849`), the per-item filter `Only #51` (`:1327`), the event kinds `Conductor`, `Decision`, `Command`, `Automation`, `GitHub`, `Team`, `You` with a `text` and a `meta` line per event (`:1296-1297`, `:1314`), the run states `working`, `waiting`, `needs`, `escalated`, `shipped`, `ended` (`:1810-1812`), and the flow mock's live states `working`, `waiting`, `escalated`, `needs`, `idle` (`docs/designs/src/wsflow/app.tsx:28`). Stage names such as `Planning`, `Build`, `QA`, `Release`, `Triage`, `Fix`, `UI fix` and `Write` are the mock's examples (`app.tsx:151-192`). F5 stores the kinds and states; the item lifecycle and the history view are F5's and F12's choices, and F5 does not draw them.

The proposed solution: durable work item records, an append-only factory event log, and links from a run to the item it serves. F5 exposes read-only API and CLI commands; the typed write operations stay worker-internal until F6 and F8 have callers.

## Goals

1.  Every thing the factory works on has one work item record: kind, source, status, current stage, the full stage history and the run that served each stage.
2.  A run can name the item it serves (`Run.itemId`), so the run report can show which item a run belongs to and one item can have many runs.
3.  One factory event log records what happened: the kind of event, one line of text, an optional detail line, and the item and run it belongs to. It is append-only and never rewritten.
4.  Items and events are readable through API handlers and read-only CLI commands, so an agent in a terminal can ask what the factory is doing.
5.  Storage lives in the plugin's state folder next to the runs and the archive, with atomic writes for items, appends that survive an interrupted process write, and a cross-process lock so two installed workers cannot corrupt the records.
6.  No UI. The board pages that show items and events are F12.

## Non-Goals

1.  Any UI: the board's Overview, Runs and Activity pages are F12, the sidebar is F11.
2.  Intake, routing rules, stage definitions, exit checks, gates, retry caps, escalation and Jev decisions: F6, F7, F8, F9, F10 and F22. F5 stores what those produce; it decides nothing.
3.  The workstream flow files (`.agents/workstreams/<slug>.flow.json` in the design): F8 owns them. F5's stage names are free text.
4.  Reading or writing `.agents/factory.json`: that is F4. F5's state paths, item ids and item identity come from F5's own storage, so F5 works whether or not that file exists.
5.  Changing how runs end, how an outcome is derived, or the archive: F2 owns those.
6.  Deleting or rewriting the event log, and any retention policy: F12 and F15 can add one.
7.  Creating items for runs that have none. A run with no item keeps working exactly as today; F5 does not invent one. (The mock's one-off runs can carry an item number (`Factory.dc.html:1700`); F5's policy is only that a run without a link stays unlinked.)
8.  The run store's own overlap between installed versions. `Store` has the same shared-namespace problem and is outside F5's scope.

## Decisions (approved by the orchestrator 2026-12-08)

| Topic | Decision |
|---|---|
| Item identity | The plugin assigns the id: `W` plus eight hex characters, the shape `newRunId` already uses (`src/shared/collab.ts:213`). The source's own id lives in `sourceRef`, so the board can show `#51` for a GitHub item and the plugin id otherwise. Ids are never reused: a new id is checked against the files on disk, and an existing filename is never overwritten. |
| Item fields | `id`, `title`, `details`, `kind` (`feature`, `bug`, `chore`), `source` (`manual`, `github`, `dart`), `sourceRef`, `status`, `projectPath`, `projectName`, `visits`, `createdAt`, `updatedAt`. |
| Item status | `open`, `working`, `waiting`, `needs`, `escalated`, `shipped`, `ended`. The middle four overlap the mock's live states (`app.tsx:28`); `open`, `shipped` and `ended` cover the item's own lifecycle. The mock's `idle` label is not persisted: an item with no stage is `open`. |
| Stages | A visit names a `workstream` and a `stage`, both free text (F8 owns the real set). The current stage is the last visit with an empty `leftAt`. |
| One item, many runs | `Run.itemId` is the link from a run to its item, and the item's `visits` carry the run that served each stage, so a stage reworked twice keeps both runs. |
| Event scope | The factory log holds factory-level events: intake, routing, stage moves, gates, escalations, decisions, commands, and milestones that happened during a run (`Factory.dc.html:1281`). It does not bulk-copy the run's own trace, which the design shows as the other column (`Factory.dc.html:902`). |
| Event kinds | `conductor`, `decision`, `command`, `automation`, `github`, `team`, `you` (the design's seven, `Factory.dc.html:1297`), plus a free-form `action` slug and the `text` and `meta` lines the design shows. |
| Event storage | One JSON Lines file per month, `<state>/events/<yyyy-mm>.jsonl`, appended, with the id `<yyyy-mm>-<seq>` as the paging cursor. |
| Item storage | One file per item, `<state>/items/<id>.json`, written atomically. The file is the authority: every read and every write goes to disk. |
| Growth | Neither items nor events are deleted by the plugin in F5. Monthly event files make a later retention rule a file delete. |
| Worker surface | F5 adds three read handlers, `items`, `item` and `events`, and two read-only CLI commands. `create`, `setStage` and `append` are typed worker-internal functions with no frame or socket entry point, exactly as F4's read and save, and neither of the two new stores' mutation methods is reachable through `api`. F6 and F8 add the write surface when they have a caller. Every handler and command the API and the CLI already have keeps working. No new change event: the existing `changed` event is reused. |
| F4 | F5 does not read `.agents/factory.json`. F4's v1 is exactly `{ "version": 1 }` with no F5 flags, so F5's paths, ids and project identity come from F5's own storage. F4's atomic writer is a prerequisite and is used unchanged. |
| Concurrency | A cross-process lock, acquired by an atomic `mkdir`, serializes every write in the namespace. It is held for one write only and released in a `finally`. Reads never take it. There is no automatic stale-lock recovery: an incomplete or unreadable owner record is a typed busy error, and recovery is manual. |

### F4 dependency and reconciliation

F4's approved contract (sent to this plan on 2026-12-08) is that v1 is exactly `{ "version": 1 }`, that no F5 feature flags, routing, ids or event paths live in that file, and that F4 ships no production caller. Every part of this plan therefore treats F4 as unrelated to F5's data: no assumption in this plan depends on a checked-in `factory.json`, on a factory.json-supplied path, or on a factory.json-supplied project identity. The one shared thing is the atomic writer F4 extracts from `src/worker/store.ts` into `src/worker/atomic-write.ts`, which F5 imports unchanged.

## Critical User Journeys (CUJs)

### CUJ 1: A run serves a stage of an item

*   **Given**: item `W1A2B3C4` has not entered Build yet, and F8 creates a live run for that stage.
*   **When**: F8 links the live run with `Store.mutate`, then records a Build visit carrying that run id.
*   **Then**: both run projections carry the item id, the item's history carries the run id, and `api.item({ id })` returns the item with the run link. F5 itself starts no workflow.

### CUJ 2: The item moves to the next stage

*   **Given**: an item in `Development › Planning` whose planning stage was run by `R1A2B3C4`.
*   **When**: the owner approves the plan gate and the conductor moves the item to `Development › Build`.
*   **Then**: a future caller closes the planning visit and appends a Build visit with an empty `leftAt`, and records its own factory event naming the item and the stage. F5 does not append that event automatically.

### CUJ 3: The owner asks what happened recently

*   **Given**: three items moved through two stages today and the intake sweep ran twice.
*   **When**: an agent runs `orca-conductor events --limit 20`, or the board calls `api.events({ limit: 20 })`.
*   **Then**: it gets the newest 20 events, newest first, each with its kind, text, detail line and the item and run it belongs to; asking for the next page returns the next 20 without repeating any.

### CUJ 4: A worker is interrupted while appending an event

*   **Given**: a process stops during an append, leaving an unterminated final line, and possibly a `work.lock` directory behind.
*   **When**: the operator stops every Conductor worker sharing that state folder, removes the stranded lock by hand, restarts the worker, and appends another event.
*   **Then**: the damaged record is diagnosed and skipped, its bytes are preserved, a separator precedes the next complete record, and the new record gets the id of the next physical slot. Power-loss durability is not promised.

### CUJ 5: Two installed workers write at once

*   **Given**: an old and a new installed Conductor version share the state folder, and both write.
*   **When**: each takes the write lock for its own operation.
*   **Then**: no event id is used twice, no item update is lost, and a worker that cannot take the lock within its retry budget gets a typed busy error naming the lock path instead of writing without one. Reads are never blocked by the lock.

## Technical Plan (Architecture)

### 1. The types (`src/shared/work-items.ts`, new)

```ts
export type WorkItemKind = "feature" | "bug" | "chore";
export type WorkItemSource = "manual" | "github" | "dart";
export type WorkItemStatus = "open" | "working" | "waiting" | "needs" | "escalated" | "shipped" | "ended";

export interface WorkItemSourceRef {
  kind: WorkItemSource;
  /** The source's own id: a GitHub issue number, a Dart task id. */
  id: string;
  url: string | null;
  label: string | null;
}

/** One stage the item was in. `leftAt` is null while the item is still there. */
export interface WorkItemVisit {
  workstream: string;
  stage: string;
  at: string;
  leftAt: string | null;
  /** The run that served this stage, when one did. */
  runId: string | null;
  note: string;
}

export interface WorkItem {
  version: 1;
  id: string;
  title: string;
  details: string;
  kind: WorkItemKind;
  source: WorkItemSource;
  sourceRef: WorkItemSourceRef | null;
  status: WorkItemStatus;
  /** The checkout the item belongs to. */
  projectPath: string | null;
  projectName: string | null;
  visits: WorkItemVisit[];
  createdAt: string;
  updatedAt: string;
}

export type FactoryEventKind = "conductor" | "decision" | "command" | "automation" | "github" | "team" | "you";

export interface FactoryEvent {
  /** "<yyyy-mm>-<seq>", the paging cursor. */
  id: string;
  at: string;
  kind: FactoryEventKind;
  /** Short slug: "routed", "stage-started", "gate-approved". */
  action: string;
  text: string;
  /** The design's second line under the event text. */
  meta: string;
  itemId: string | null;
  runId: string | null;
  /** Who did it: "conductor", "user", a role name, "automation". */
  actor: string;
}
```

Pure helpers in the same file, none of which touch a file, Orca or the clock:

-   `currentVisit(item: WorkItem): WorkItemVisit | null`: the last visit with an empty `leftAt`, else null.
-   `itemLabel(item: WorkItem): string`: `#<sourceRef.id>` when `sourceRef` exists and its kind is `github`, otherwise the item id. The mock shows a manual request that opens a GitHub issue and is labelled both `Manual` and `#<issue>` (`Factory.dc.html:1238-1246`), so the label follows the reference, not the item's own source.
-   `newWorkItemId(random: () => number = Math.random): string`: `W` plus eight hex characters, the shape `newRunId` already uses (`src/shared/collab.ts:213`). Uniqueness is checked against the files on disk, not here.
-   `normalizeWorkItem(value: unknown): WorkItem | null`: returns null for a non-object, a wrong `version`, a missing or malformed `id`, `kind`, `source`, `status`, `createdAt` or `updatedAt`, or malformed visits. Otherwise it fills the missing optional fields (`details`, `sourceRef`, `projectPath`, `projectName`, `visits`) and keeps unknown keys, like `normalizeRun` does (`src/shared/collab.ts:266`).
-   `eventFileName(at: string): string`: the UTC `yyyy-mm` of `at`, which is the event file's name.
-   `parseEventLine(line: string): FactoryEvent | null`: parses one JSON Lines record and returns null when it is not a complete valid event.

### 2. The write lock (`src/worker/work-lock.ts`, new)

1.  **Acquisition**: `mkdir(<state>/work.lock)` is atomic on every supported platform, so it is the acquisition primitive. When the directory already exists, the lock is held by someone else.
2.  **Owner record**: the winner writes `owner.json` inside the lock directory immediately after creating it, holding the pid, a random token, the creation time and the hostname. A lock whose `owner.json` is missing or unreadable is an incomplete lock: it is treated as busy, never as free.
3.  **Cleanup when the owner write fails**: if writing `owner.json` fails, the winner removes the directory it just created, so an ordinary I/O error cannot strand the namespace. The original error is propagated when the cleanup succeeds. When the cleanup also fails, the lock is left in place and the original error is propagated with it, because another worker may already be waiting on that lock and must not be told the space is free.
4.  **Holding and releasing**: the lock is held for one write only (one append, or one item's read-check-write), which takes milliseconds. It is released in a `finally` after the write or the append's close, never before. A release is single-use: the handle is marked released, so a second call on the same handle does nothing and can never remove a lock that another writer has since acquired. The release closes the owner file, removes the owner file if it was created, and then removes the lock directory non-recursively; a successful directory removal is the last filesystem operation, so a successor that has already acquired the lock is never removed by an earlier release. When the owner write failed after some owner bytes were written, that file is removed as well, so the directory is empty and the non-recursive removal succeeds. A release that fails is logged and does not change the result of the operation that held the lock.
5.  **Contention**: a caller makes at most 5 acquisition attempts, with 4 waits of 20 ms between them, so a contended write waits about 80 ms. When the attempts are spent, the operation fails with a typed busy error. Only an existing lock enters this schedule; a lock this operation created is never retried.
6.  **The busy error**: a named `WorkLockBusyError` with `path` (the lock path), `ownerPid` (the pid from `owner.json` when it is readable and well-formed, else null) and `message` naming the lock path and, when known, the pid. Its message is `The Conductor state lock <path> is held by another worker (pid <pid>).` or `The Conductor state lock <path> is held by another worker.` when the owner is missing, unreadable or malformed. An unsafe owner path is an error in its own right, not a busy outcome.
7.  **No automatic recovery**: the lock is never stolen because of its age or because a pid looks dead. A crash inside the short write window can leave a lock behind; the operator stops every Conductor worker sharing the namespace and deletes `work.lock` by hand. The README says so and names the namespace folder.
8.  **Logging**: a busy outcome is logged once per observed lock instance, keyed by the lock path plus the owner token when the owner is readable and well-formed, or the lock path alone when it is not. It is not logged again on every retry.
9.  **Reads are lock-free**: ordinary reads go straight to disk. An item file is published atomically, so a reader sees either the previous file or the new one, and an event query skips an incomplete tail. A read never waits for the write lock, so a stranded lock cannot take the records offline.

### 3. Item storage (`src/worker/work-items.ts`, new)

1.  **Layout**: `<state>/items/<id>.json`, one file per item, written with two-space JSON and a final newline, exactly as `Store.save` writes a run file (`src/worker/store.ts:218-223`).
2.  **Atomic writes**: F4 is a prerequisite. Import `writeAtomic(file, text): Promise<void>` from `src/worker/atomic-write.ts` unchanged; do not extract a second writer. Its cleanup is best-effort after a successful exclusive open: when the write, the close or the rename fails, the temp file is removed, and when the exclusive open itself fails (an `EEXIST` collision) the existing temp path is deliberately left alone.
3.  **The file is the authority**: no item list is cached in memory. Every read and every write goes to disk, so two installed workers cannot serve stale records.
4.  **Paths**: `<state>/items/` is created on demand. Item ids are canonical (`^W[0-9A-F]{8}$`) and are checked before any path is built, so an id can never escape the folder. The stores take the namespace folder and an optional state root: `new WorkItems(dir, { stateRoot? })`, `new EventLog(dir, { stateRoot? })` and `acquireWorkLock(dir, { stateRoot? })`. When a state root is given, the chain checked at the point of use is root → namespace → managed folder → file; without one it is namespace → managed folder → file, which is what the unit tests use. `main.ts` passes the state root, so the real worker checks the whole chain. Every read and write validates the whole chain, not only the leaf: the state root, the namespace folder, the managed folder inside it, and then the file itself. The existing checks in `src/shared/paths.ts` (`conductorStateRoot`, `stateDirectory` and `validateStateFile`, `src/shared/paths.ts:126-163`) use `lstat` of the final component only, so a symlinked parent would pass a leaf-only check; F5 revalidates each component from the root down at the point of use, and the same chain is checked for `items/`. The same point-of-use checks apply to the event month files and to the lock directory and its owner file. A missing directory means an empty list; an unsafe path or a read failure rejects; a malformed record inside an otherwise safe file is diagnosed and skipped; an unsafe owner path is an error in its own right, while a missing or unreadable owner record means busy.
5.  **Load and validation**: a missing item directory means no items. Each file's bytes are parsed and passed through `normalizeWorkItem`, and the file's name must equal the record's id. A file that fails any check is diagnosed once, its bytes are left untouched, and its canonical filename is reserved so a new item can never take it.
6.  **Inputs and defaults** (declared in `src/shared/work-items.ts`):

```ts
export interface CreateWorkItemInput {
  title: string;
  details?: string;          // default ""
  kind: WorkItemKind;
  source: WorkItemSource;
  sourceRef?: WorkItemSourceRef | null;   // default null
  projectPath?: string | null;             // default null
  projectName?: string | null;             // default null
}

export interface SetWorkItemStageInput {
  workstream: string;
  stage: string;
  runId?: string | null;      // default null
  note?: string;              // default ""
  status?: WorkItemStatus;    // default "working"
}
```

The field rules of §5 apply: a missing optional field takes its default, a malformed supplied field is rejected with a message naming it, and `now` is written unchanged after the grammar of §5 accepts it.

7.  **Mutations** (all asynchronous, all under the write lock, all writing the file before anything a caller can see changes):
    -   `create(input: CreateWorkItemInput, now: string): Promise<WorkItem>` assigns an id that no file on disk uses, writes the item with `status: "open"` and an empty `visits` list, and sets `createdAt` and `updatedAt`. A collision is retried with a new id.
    -   `setStage(id: string, input: SetWorkItemStageInput, now: string): Promise<WorkItem>` reads the item file under the lock, closes the open visit (`leftAt = now`), appends the supplied workstream, stage, run id and note (`at = now`, `leftAt = null`), sets the status and `updatedAt`, and writes the file. An unknown id throws `Error("Work item <id> was not found.")`. A record that fails `normalizeWorkItem` cannot be staged: the mutation rejects rather than writing over a damaged file.
    -   There is no separate "append visit" call, so the history cannot be edited behind the other operations.
8.  **Reads**: `all(): Promise<WorkItem[]>` reads the files and sorts `updatedAt` descending, then id descending. `get(id: string): Promise<WorkItem | undefined>` uses the exact id and returns undefined for an id that is not canonical.
9.  **Change hook and logging**: `onChange: () => void`, called after every write, so the worker can raise the existing `changed` event (see section 9). Each of the three constructors also takes an optional `log?: (message: string) => void`, defaulting to a no-op, wired from `main.ts`'s `log` (`src/worker/main.ts:50`). The lock's busy-log deduplication state belongs to the lock instance, not to a module-level set.

### 4. The event log (`src/worker/event-log.ts`, new)

1.  **Layout and order**: `<state>/events/<yyyy-mm>.jsonl`, one JSON object per line, bucketed by the UTC month of `at`. The order is the month descending, then the physical slot descending, not the wall-clock timestamp, so a late event in an older month never jumps ahead of a newer one.
2.  **Physical slots**: the file is read as LF-delimited segments. Slot 1 is the first segment. A blank segment, a malformed segment and a non-empty unterminated tail each consume a slot. An empty file has no slots, and the empty segment after a terminal LF does not consume one. So a file with three valid lines has slots 1, 2 and 3, and a file whose fourth segment is a torn record has slot 4 consumed by that torn record.
3.  **Ids**: the id of the record in slot `n` of month `yyyy-mm` is `yyyy-mm-<n>`, padded to at least six digits. A readable record's id must equal that value: a record whose own id disagrees with its file and slot is malformed and is skipped. The next id after a file whose last slot is `n` is `yyyy-mm-<n+1>`, whatever that last slot contained.
4.  **Append**: the append takes the write lock, scans the month file's current bytes, derives the next slot from that scan, and writes one complete JSON line. A separator LF is written first only when the file is non-empty and does not end with one, so a new record can never be concatenated onto a damaged one. A zero-byte file gets no separator, so the first record of an empty month file is slot 1 and its id is `yyyy-mm-000001`. The bytes before the new record are never rewritten.
5.  **The append input** (declared in `src/shared/work-items.ts`):

```ts
export interface AppendFactoryEventInput {
  kind: FactoryEventKind;
  /** Short slug, required and non-empty: "routed", "stage-started", "gate-approved". */
  action: string;
  /** Required and non-empty. */
  text: string;
  /** Optional, default "". May be empty. */
  meta?: string;
  /** Optional, default null. */
  itemId?: string | null;
  /** Optional, default null. */
  runId?: string | null;
  /** Required and non-empty: "conductor", "user", a role name, "automation". */
  actor: string;
}
```

The writer supplies `id` and `at`. The field rules of §5 apply, and the rejection happens before any I/O, so a rejected input leaves the log untouched.

6.  **Record validity**: a record read back from the log passes the same field rules of §5; `parseEventLine` returns null when a field fails, and `EventLog` skips a record whose id does not match its month file and slot.
7.  **Recovery of a torn tail**: a final line that parses as a complete event but has no trailing newline is a valid record in its slot. A final line that does not parse is a torn tail: it is diagnosed and skipped, and it still consumes its slot, so the next id stays unique.
8.  **Failure**: a failure before any byte is written leaves the file unchanged. A failure after a partial write leaves a torn tail, which the next scan diagnoses and skips. A failure at the close leaves the same possibility. Every failure rejects the operation and invalidates any cached view of the file, so the next attempt rescans it.
9.  **Read**: `list(query): Promise<FactoryEventPage>` reads the month files newest first and validates every line with `parseEventLine`, diagnosing malformed lines and continuing past them. It collects `limit + 1` matching records, across as many month files as it needs, so it knows whether a next page exists.
10. **Query** (`src/shared/views.ts`):

```ts
export interface EventsQuery {
  /** An integer from 1 to 200, default 50. */
  limit?: number;
  /** The id of the last event of the previous page; the next page is strictly older. */
  before?: string;
  /** An exact item id. */
  itemId?: string;
  /** An exact run id. */
  runId?: string;
  /** One or more of the seven kinds. An empty array matches nothing. */
  kind?: FactoryEventKind[];
}
```

11. **The page**: `{ events: FactoryEvent[]; nextBefore: string | null }`. `before` must identify an existing valid record, and that check happens before the filters are applied; an unknown id is an error, not an empty page. A cursor that is valid but does not match the current filter still pages from that position, so an older matching event is returned. `nextBefore` is the last displayed record's id, and it is set only when another matching record exists. `itemId` and `runId` match exactly, and `kind` matches any of the given kinds. Events appended after the cursor do not shift or repeat the older ones.
12. **Paging guarantee**: the cursor names a position, so a page never repeats an event it already returned. It is not a snapshot: an event appended into a month older than the cursor can appear on a later page, and that is accepted.
13. **Cost**: one append scans the target month once and appends once; no historical record is rewritten.

### 5. Field validity table

One table governs both writers and readers, so a record written by the worker is a record the worker accepts. A field that is absent takes its default; a field that is present with the wrong type is rejected; a field that is present as `null` is accepted only where the type allows null.

| Field | Type | Absent | Present and invalid |
|---|---|---|---|
| `id` | string | rejected | rejected unless it matches `^W[0-9A-F]{8}$` (items) or the month-and-slot form (events) |
| `version` | 1 | rejected | rejected unless it is exactly 1 |
| `title` | string | rejected | rejected when it is not a string or is blank |
| `details` | string | `""` | rejected when it is not a string |
| `kind` | `WorkItemKind` | rejected | rejected when it is not one of the three |
| `source` | `WorkItemSource` | rejected | rejected when it is not one of the three |
| `sourceRef` | object or null | `null` | rejected unless it is null, or an object whose `kind` is one of the three sources, whose `id` is a non-blank string, and whose `url` and `label` are each a string or null |
| `status` | `WorkItemStatus` | rejected | rejected when it is not one of the seven |
| `projectPath`, `projectName` | string or null | `null` | rejected when it is not a string and not null |
| `visits` | array | `[]` | rejected when it is not an array, or when a visit is missing a string `workstream`, a non-blank string `stage`, a valid `at`, or has a `leftAt` that is not a string or null, a `runId` that is not a string or null, or a `note` that is not a string |
| `createdAt`, `updatedAt` | string | rejected | rejected unless it matches the timestamp grammar below |
| `leftAt` | string or null | `null` | rejected when it is not a string and not null. Only `leftAt === null` marks an open visit |
| `at` (visit, event) | string | rejected | rejected unless it matches the timestamp grammar |
| `meta` (event) | string | `""` | rejected when it is not a string |
| `itemId`, `runId` (event) | string or null | `null` | rejected when it is not a string and not null |

**The timestamp grammar**: `YYYY-MM-DDTHH:MM:SS` with optional fractional seconds and a mandatory offset, either `Z` or `±HH:MM`, for example `2026-12-08T18:00:00.000Z`. The date must be a real calendar date, so `2026-02-30` is rejected rather than rolled over by `Date.parse`. The written year must be from 1970 to 9999, and so must the year of the resolved UTC instant, because the month basename is four digits: `9999-12-31T23:30:00-01:00` is rejected because it is already 10000 in UTC. The month basename is the UTC `yyyy-mm` of the instant, so `2026-12-31T23:30:00Z` belongs to `2026-12` and `2027-01-01T00:30:00Z` to `2027-01`.

**The mutation clock**: the `now` argument of `create`, `setStage` and `append` is validated against the same grammar before any I/O happens, so an invalid clock can never leave a half-written record.

**Two layers of id checking**: `parseEventLine` checks the id's syntax only, because it sees one line. `EventLog` checks that a readable record's id equals its month file and physical slot, and that the record's `at` falls in that month. A record that fails the second check is malformed and is skipped.

### 6. The link from a run to an item (`src/shared/collab.ts`, `src/shared/views.ts`, `src/worker/api.ts`)

1.  `Run` gains `itemId?: string | null` (`src/shared/collab.ts:153-192`). `normalizeRun` sets it to null when it is missing, so a run file written before F5 loads unchanged (`src/shared/collab.ts:263-276`).
2.  `RunView` and `RunDetail` gain `itemId: string | null`, so the run report can show the design's `Work item` field (`Factory.dc.html:765`). Both projections use `run.itemId ?? null`, because a newly created run has not been through `normalizeRun`.
3.  Nothing else changes in `Store`: a run's item is set with the existing `store.mutate(id, (run) => ({ ...run, itemId }))`, and F8 does that when it starts a stage's run. A run that has been archived is read-only under F2, so the link is set while the run is live.

### 7. The worker surface (`src/worker/api.ts`, `src/worker/main.ts`)

1.  `ApiDeps` gains `workItems: WorkItems` and `eventLog: EventLog`, both required. `createApi` uses them for the new handlers; `src/worker/main.ts` builds them after the store and passes them in.
2.  Three new read handlers, and no others:

| Handler | Input | Output |
|---|---|---|
| `items` | `ItemsQuery` | `WorkItemSummary[]`, newest `updatedAt` first |
| `item` | `{ id: string }` | `WorkItemView` or null |
| `events` | `EventsQuery` | `FactoryEventPage` |

`WorkItemSummary`, `WorkItemView` and `ItemsQuery` are declared in `src/shared/views.ts`:

```ts
export interface ItemsQuery {
  status?: WorkItemStatus;
  kind?: WorkItemKind;
  /** Exact match on the item's project path. */
  projectPath?: string;
  /** 1 to 200, default 50. */
  limit?: number;
}
```

`WorkItemSummary` carries `id` (the plugin id), `label` (the display label from `itemLabel`), `title`, `kind`, `status`, `currentStage` (the current visit's stage string, or null), `projectName` (or null), `runCount` (the number of distinct non-null run ids across the visits) and `updatedAt`. `WorkItemView` is the full item plus `currentStage` and `runCount`.

3.  **Runtime validation**: frames send plain JSON, so the handlers validate their input rather than trusting the types. A `limit` that is not an integer in 1 to 200 (so `1.5`, `"10"` and `0` are all rejected), an unknown `status` or `kind`, a `projectPath` that is not a string, an `itemId` or `runId` that is not a string, a `kind` that is not an array of allowed kinds, and an id that is not canonical are rejected with a message naming the bad field. The filters are applied before the limit, and the order is `updatedAt` descending, then id descending. Timestamps are compared as instants, so two spellings of the same moment sort equally.
4.  **The write operations** `WorkItems.create`, `WorkItems.setStage` and `EventLog.append` are typed worker-internal functions. They have no frame handler, no socket command and no CLI entry point, and neither of the two new stores' mutation methods is reachable through `api`. The API's existing write handlers, such as `endSession`, keep calling the run store as they do today. There is no cross-file transaction and no automatic event: a caller that writes an item and then an event handles the case where the item write succeeded and the event write did not, and must not blindly retry the item mutation.
5.  **Existing handlers stay**: F5 adds three read handlers and preserves every handler the API already has (`start`, `saveTeam`, `deletePreset` and the rest). F5 does not make the existing surface read-only.

### 8. The CLI (`src/worker/client.ts`)

Two new read-only commands, so an agent in a terminal can see what the factory is doing without a screen:

```
orca-conductor items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
orca-conductor events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
```

1.  `items` calls `api.items(query)` and prints one line per item: the label, the title, the status, the current stage, the project name and the run count. Its `data` is `{ items }`.
2.  `events` calls `api.events(query)` and prints one line per event: the kind, the text, the meta line, the item and the run. Its `data` is `{ events, nextBefore }`.
3.  The flags `status`, `kind`, `project`, `limit`, `item`, `run` and `before` are valued for the two new commands only. `parseArgs` (`src/worker/client.ts:32-53`) reads the next word as a flag's value only when the flag is in `VALUED` (`src/worker/client.ts:29`), and `handleClient` calls it for every command (`src/worker/client.ts:201-206`), so adding these flags to the global set would change the existing commands: `say lead --kind draft` would lose `draft`, which today is one of the remaining words (`src/worker/client.ts:359-362`). Instead `parseArgs` takes an optional set of extra valued flags, and the `items` and `events` cases pass their own; every other command parses exactly as before, and `--name=value` is read for any matched flag either way.
4.  A valued flag whose value is `true` (given with no value) or blank fails with `--<flag> needs a value.`, the way F3's `runs` command does.
5.  `--kind` is a single value for `items` and maps to the query's `kind` string; for `events` it maps to the query's `kind` array with one element. `--project` is resolved as `normalized(realOr(resolve(request.cwd, expand(p))))`, the same expression F3 uses (`docs/plans/M1F3-RunsList.md:292`), with the request's working directory as the base; `resolve` is imported from `node:path`. `--item` and `--run` are exact ids.
6.  `--limit` is passed as `Number(text(flags.limit))` and left for the API to validate, so `10x` and `0` are rejected by the API's own message rather than by the CLI.
7.  Both commands are listed in `CLIENT_HELP` (`src/worker/client.ts:62-92`), each with its description on the next line indented to the description column, as the `wait` entry does.
8.  No new CLI command writes. The existing commands keep their behaviour.
9.  **Continuation rendering**: the continuation line renders each filter as one POSIX-quoted `--name=value` token, reusing the existing `shellQuote` (`src/worker/hooks.ts:62-65`). A separate `--name value` pair would not round-trip: the launcher strips a standalone `--json` token (`src/cli/orca-conductor.ts:85-105`), and the worker parser refuses a separate value that begins with `--` (`src/worker/client.ts:43-53`), so `--run=--json` must stay one token. The exact-id flags keep the caller's spelling, including any whitespace.
10.  **Output shape**: `items` prints one line per item, `<label>  <status>  <title> · <stage|-> · <projectName|-> · <runCount> runs`, and `No items match.` when the list is empty. `events` prints one line per event, `<kind>  <text> · <meta|-> · <itemId|-> · <runId|->`, where the item is the exact item id and a missing item shows `-`; no label lookup is done. `No events match.` when the page is empty. A page with more events ends with one continuation line: `More: orca-conductor events` plus the valued flags that were given, in the fixed order limit, item, run, kind, and then exactly one `--before <nextBefore>`. The incoming `--before` is never repeated, so copying the line cannot request the same page again.

### 9. Change events (`src/worker/main.ts`)

The worker already batches store changes into one `changed` event, scheduled 400 ms after the first change (`src/worker/main.ts:121-135`). F5 reuses it: the item and event modules get the same `onChange` hook, and `main.ts` schedules the same batch, so an item change or a new event reaches the frames as the `changed` event it already is. No new event, no change to the `changed` payload (`{ runs }`), and no change in `src/ui/orca.ts`.

The cost is that a frame cannot tell an item change from a run change. That is acceptable now: no frame shows items until F12, and F12 refetches items and events whenever `changed` arrives.

### 10. Data flow

```mermaid
flowchart LR
  I[Intake F6] -->|internal create| WI[WorkItems]
  S[Stages F8] -->|internal setStage| WI
  WI -->|items, item| API[api]
  E[EventLog] -->|events| API
  API --> CLI[orca-conductor]
  API --> B[F12 board]
  WI -.->|changed event| B
  E -.->|changed event| B
  L[work.lock] -.->|one write at a time| WI
  L -.-> E
```

### 11. What F5 does not touch

-   `src/worker/store.ts` keeps its current shape; F5 adds no method to it.
-   F2's archive, outcome and end-reason work is untouched.
-   F4's settings file is untouched and unread.

## Alternatives Considered

Each was weighed against the chosen option during drafting on 2026-12-08.

### Alternative A: Keep the item inside the run that serves it

*   **Pros**: no new file; the item rides along with the run file.
*   **Cons**: an item outlives every run that serves it, so the item has no home before its first run or after its last one, and the second and third stage of an item have nowhere to point back to the first.
*   **Reason for Rejection**: Rejected by author: the item is the durable record; the run is one stage of it.

### Alternative B: Store items and events in one SQLite database

*   **Pros**: queries are cheap, growth is bounded, and one file holds everything.
*   **Cons**: a new dependency and a new runtime surface for a plugin that keeps its state as plain JSON today; the repo has no database code, and F2 chose a JSON index over SQLite for the same reason (F2 Alternative D).
*   **Reason for Rejection**: Rejected by author: F5 has the same shape of problem as F2's archive, and F2's answer holds.

### Alternative C: One file for all items, rewritten on every change

*   **Pros**: one file, one write path, listing needs no memory.
*   **Cons**: every stage change rewrites every item, and a crash between two writes loses more than one item; the file grows without bound as items accumulate.
*   **Reason for Rejection**: Rejected by author: one file per item keeps each write atomic on its own item.

### Alternative D: Copy each run's trace events into the factory log

*   **Pros**: one place to read everything; the Activity page needs no second source.
*   **Cons**: duplicates every run event into a second store that then needs the same trimming and retention rules; the design shows run hand-offs and factory events as two different columns (`Factory.dc.html:902`).
*   **Reason for Rejection**: Rejected by author: the run already owns its trace; the factory log is for what happens between and around runs. Milestones that happened during a run are still factory events, and they are written explicitly rather than copied in bulk.

### Alternative E: One JSON array for the events, rewritten atomically

*   **Pros**: reuses `writeAtomic` unchanged; no append machinery at all.
*   **Cons**: every append rewrites the whole log, so the cost of one event grows with the log; a crash mid-write can lose the newest events, and the design's Activity page reads the log often. (F5's chosen form still scans the target month on each append, so it avoids rewriting historical bytes rather than making the per-append cost constant.)
*   **Reason for Rejection**: Rejected by author: monthly JSON Lines files append in one write and keep the cost per event flat.

### Alternative F: A separate `items.changed` event for the frames

*   **Pros**: a frame can tell an item change from a run change without refetching runs.
*   **Cons**: changes the event contract for every frame, and no frame shows items until F12.
*   **Reason for Rejection**: Rejected by author: the existing `changed` event already means "something changed"; F12 refetches on it.

### Alternative G: CLI commands that create items and move stages in F5

*   **Pros**: an agent could drive the factory from a terminal straight away.
*   **Cons**: F5 would define a write surface with no caller; F6 and F8 know what their commands should look like.
*   **Reason for Rejection**: Rejected by author: F5 ships read-only CLI commands, and the write commands arrive with the features that need them. This matches F4's rule that a write surface waits for its caller.

### Alternative H: Events only, no work items

*   **Pros**: much less to build; the log alone shows what happened.
*   **Cons**: the log cannot answer "what is this factory working on now", and the design's board is built around items with stages, not around a stream of lines.
*   **Reason for Rejection**: Rejected by author: the item is what the roadmap names and what F6, F8 and F12 all key off.

### Alternative I: One worker owns the namespace; a second installed version refuses to start

*   **Pros**: no lock at all; the first worker to start owns the state folder.
*   **Cons**: a plugin update would make the new version refuse to run, and the owner would have to stop the old worker first. It also blocks the ordinary update path that `tests/updates.test.ts` covers.
*   **Reason for Rejection**: Rejected by author: a short per-write lock keeps both versions working, which is what the update path expects.

### Alternative J: Let the newest event id come from a process-local counter

*   **Pros**: the append is one write with no scan of the month file.
*   **Cons**: two installed workers in the same namespace mint the same id, and the paging cursor then names two different events.
*   **Reason for Rejection**: Rejected by author: the sequence is derived from the file under the lock, so it cannot collide.

## Non-Functional Requirements

*   **Performance**: an item read is one file read per item, so listing many items reads many small files. An event query reads the newest month file, and more files when the matching records are sparse. An append takes the lock, scans the target month once, appends once and releases the lock; no historical record is rewritten, and the scan cost grows with the month's file.
*   **Disk growth**: an item file is a few hundred bytes to a few kilobytes (the stage history grows with the item); an event line is a few hundred bytes. Neither is deleted by the plugin in F5. Twelve months of a busy factory is a few megabytes. A retention rule, when one is wanted, is a delete of whole month files.
*   **Crash safety**: an item file is written through a temp file and a rename, so an interrupted process leaves the previous file intact. An append writes one line, so an interrupted process can leave a torn last line, which the reader diagnoses and skips; the torn record still consumes its physical slot, so the next id stays unique. A crash inside the write window can also leave the lock behind, which only an operator clears. Power-loss durability is not promised.
*   **Concurrency**: installed versions share a namespace while serving distinct sockets. Atomic directory acquisition serializes F5 writes across workers. There is no automatic stale-lock recovery, so a crash inside the write window can leave a lock that an operator removes by hand. The existing run Store has the same overlap risk and is outside F5's scope.
*   **Rollout and rollback**: F5 adds two folders under the state folder, one optional field on `Run`, one field on each of `RunView` and `RunDetail`, and three read handlers. An older build ignores the folders and loads a run file with `itemId` unchanged, because `normalizeRun` keeps unknown fields (`src/shared/collab.ts:266`). Rolling back leaves `<state>/items/` and `<state>/events/` unread on disk; no run file is lost or rewritten. A later F5 start picks them up again.
*   **Security**: no new socket, no new file access outside the plugin's state folder, and no secrets: an event's `text` and `meta` are what the caller wrote.

## Additional Resources

*   [M1F2-RunOutcomeArchive.md](./M1F2-RunOutcomeArchive.md): run outcome, end time and the archive folder F5 sits beside.
*   [M1F4-FactorySettings.md](./M1F4-FactorySettings.md): the settings file F5 does not read, and the atomic writer F5 reuses.
*   [draft-software-factory-concept.md](./draft-software-factory-concept.md): the factory concept, its work item and stage vocabulary.
*   `docs/designs/project/Factory.dc.html`: the board pages that will draw items and events (F12), with the item kind, stage, status and event vocabulary F5 stores.
*   `docs/designs/src/wsflow/app.tsx`: the workstream flow mock (F8's shape), with the stage names and the live states.

## Future Improvements

*   **Retention**: a rule that keeps the newest N months of event files, and one that archives items that shipped long ago (F15 owns settings).
*   **Search**: full-text search over event text and item titles for F12's Archive page.
*   **Item history in the board**: F12 can draw a history from `visits`; the current mock shows items at their current blocks, not a complete history.
*   **Jev decisions**: F22's decision log is a set of factory events of kind `decision` with their own fields; F5's `text` and `meta` lines carry them until then.
*   **Project scope (PR #35, 0.8.3)**: the panel scopes lists by Orca project id, which covers every worktree of a repository. Work items carry only `projectPath`, so an item created in a worktree would not match its project, and events carry no project at all. Before F11 and F12 draw items or the Activity list, add an optional `projectId` (and `workspaceId`) to work items, plus a `projectId` filter on `items` (the CLI `items --project` also matches one checkout exactly). Events then either gain `projectId` or are filtered through their `itemId` or `runId`.
*   **Dart items**: `source: "dart"` is in the type from the start, but nothing creates Dart items yet.
*   **Run link both ways**: `api.runDetail` could list the item's sibling runs, which F12's Overview may want.
*   **A cached item index**: once the item count grows, a memory index refreshed under the lock would make listing cheaper.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

The build branch starts from `main` after F2 and F4 are merged, so the file names and fields are theirs: the state root is `~/.orca-conductor`, `Run` has F2's outcome fields, and `src/worker/atomic-write.ts` exists with F4's writer.

### Target Files to Create/Modify

#### 1. `src/shared/work-items.ts` (Create)

*   **Type / Scope**: shared domain types and pure helpers for work items and factory events.
*   **Proposed Changes**: `WorkItemKind`, `WorkItemSource`, `WorkItemStatus`, `WorkItemSourceRef`, `WorkItemVisit`, `WorkItem`, `FactoryEventKind` and `FactoryEvent` as in Technical Plan §1; `CreateWorkItemInput`, `SetWorkItemStageInput` and `AppendFactoryEventInput` with the field-by-field defaults and rejection rules of Technical Plan §3.6 and §4; the helpers `currentVisit`, `itemLabel`, `newWorkItemId`, `normalizeWorkItem`, `eventFileName` and `parseEventLine`. Pure: no file, Orca or clock calls. `newWorkItemId` takes the random source as an argument, like `newRunId` does (`src/shared/collab.ts:213`).
*   **Why**: the worker, the CLI and the later board share one shape, and the pure helpers are the tested core.

#### 2. `src/worker/work-lock.ts` (Create)

*   **Type / Scope**: the cross-process write lock under the state folder.
*   **Proposed Changes**: `acquireWorkLock(dir): Promise<WorkLock>` where `WorkLock` has `release(): Promise<void>` and `owner: { pid, token, createdAt, hostname } | null`. Acquisition is `mkdir(<dir>/work.lock)`, atomic on every supported platform; the winner writes `owner.json` inside it and removes the directory again if that write fails. An existing directory is contention: 5 attempts 20 ms apart, then a `WorkLockBusyError` naming the lock path and the owner pid when `owner.json` is readable. A missing or unreadable `owner.json` is busy, never free. The lock is never stolen on age or a dead pid. `release` removes only the directory this operation created, runs in a `finally` after the write, and logs a failed release without changing the operation's result. A busy outcome is logged once per observed lock instance, keyed by the lock path plus the owner token when readable.
*   **Why**: two installed workers share the state folder, and F5's writes must not interleave.

#### 3. `src/shared/paths.ts` (Modify)

*   **Type / Scope**: managed state paths.
*   **Proposed Changes**: add a separate chain validator for F5, `validateFactoryPaths(root, dir, ...)` in `src/shared/paths.ts`, built on the existing `stateDirectory` and `validateStateFile` helpers (`src/shared/paths.ts:126-163`), and leave `validateStorePaths` itself unchanged, so an unsafe F5 path cannot block worker activation or the `--real-runs` fixture reads that depend on it (`src/worker/main.ts:40-46`, `dev/make-fixtures.ts:217-232`). The chain validator covers `<state>/items/`, `<state>/events/` and `<state>/work.lock/` with the same real-directory and regular-single-link-file rules the runs folder and `index.json` already use. It also carries the canonical checks the callers need: an item id must match `^W[0-9A-F]{8}$` and a month basename must match `^\d{4}-\d{2}$` before any path is built from them. A missing directory is not an error; an unsafe path or a read failure rejects; a malformed record inside an otherwise safe file is diagnosed and skipped.
*   **Why**: F5 reads and writes inside the state folder, and the existing guard is what makes that containment real.

#### 4. `src/worker/work-items.ts` (Create)

*   **Type / Scope**: item storage under the state folder.
*   **Proposed Changes**: the `WorkItems` class, exactly as Technical Plan §3: `constructor(dir, { stateRoot?, log? })`, `all()`, `get(id)`, the internal `create` and `setStage`, and `onChange`. The file is the authority, every mutation takes the write lock, and a record that fails `normalizeWorkItem` is diagnosed, left untouched, reserved against collisions and cannot be staged.
*   **Why**: one place owns item state, so F6, F8 and F12 do not each write files, and two installed workers cannot serve stale records.

#### 5. `src/worker/event-log.ts` (Create)

*   **Type / Scope**: the append-only factory event log under the state folder.
*   **Proposed Changes**: the `EventLog` class, exactly as Technical Plan §4: `constructor(dir, { stateRoot?, log? })`, `list(query)`, the internal `append(input, now)`, and `onChange`. The append takes the write lock, derives the next physical slot from the file's bytes, and writes one complete JSON line; a torn last line is skipped but still consumes its slot.
*   **Why**: the log is append-only, so its own writer is small; keeping it separate from `Store` keeps the run store untouched.

#### 6. `src/shared/collab.ts` (Modify)

*   **Type / Scope**: the run model.
*   **Proposed Changes**: add `itemId?: string | null` to `Run` and set it to null in `normalizeRun` when it is missing, so a run file written before F5 loads unchanged.
*   **Why**: the link from a run to the item it serves (CUJ 1). `codegraph impact Run` on this checkout reported 191 affected symbols, including `src/ui/run/common.tsx`, `dev/make-fixtures.ts`, `src/worker/api.ts`, `src/worker/store.ts` and the test files. Refresh the impact on the build checkout and report any caller outside the listed files to the lead.

#### 7. `src/shared/views.ts` (Modify)

*   **Type / Scope**: worker-to-UI contracts.
*   **Proposed Changes**: add `WorkItemSummary`, `WorkItemView`, `ItemsQuery`, `EventsQuery` and `FactoryEventPage`, and add `itemId: string | null` to `RunView` and `RunDetail`. `WorkItemSummary` carries `id`, `label`, `title`, `kind`, `status`, `currentStage`, `projectName`, `runCount` and `updatedAt`. `WorkItemView` is the full item plus `currentStage` and `runCount`.
*   **Why**: the API, the CLI and the later board share one shape, as F3's `RunListEntry` does.

#### 8. `src/worker/api.ts` (Modify)

*   **Type / Scope**: frame API handlers.
*   **Proposed Changes**: `ApiDeps` gains `workItems: WorkItems` and `eventLog: EventLog`, both required. Add the three read handlers `items`, `item` and `events` as in Technical Plan §7, and no write handlers. Every handler validates its input at runtime, because frames send plain JSON. `runView` and `detailView` project `itemId ?? null`. The internal write functions stay on the two stores and are not reachable through `api`, and every existing handler keeps its behaviour.
*   **Why**: F12 can read the records, and the write surface waits for F6 and F8.

#### 9. `src/worker/main.ts` (Modify)

*   **Type / Scope**: worker wiring.
*   **Proposed Changes**: build `new WorkItems(namespace)` and `new EventLog(namespace)` after the store, pass both into `createApi`, and give each the same change hook as the store so an item change or a new event schedules the existing batched `changed` event (`src/worker/main.ts:121-135`). The `changed` payload stays `{ runs }`.
*   **Why**: the modules need the state folder and the frames need to learn about changes. This is also the production `createApi` call site, so the new required dependencies land here.

#### 10. `src/worker/client.ts` (Modify)

*   **Type / Scope**: the `orca-conductor` control CLI, run inside the worker.
*   **Proposed Changes**: the `items` and `events` cases as in Technical Plan §8, which fixes the flag mapping, the value errors, the output shapes, the continuation rendering and the `--project` resolution. The new valued flags are passed to `parseArgs` through a new optional argument (`src/worker/client.ts:32`); the global `VALUED` set (`src/worker/client.ts:29`) is unchanged, so no existing command changes its parsing.
*   **Why**: an agent driving the factory from a shell needs to see items and events without a screen (CUJ 3).

#### 11. `src/ui/run/common.tsx`, `dev/make-fixtures.ts` (Modify; task 4)

*   **Type / Scope**: the run report's overview projection and the dev fixtures.
*   **Proposed Changes**: `overviewOf` in `src/ui/run/common.tsx:131-150` builds a `RunView` literal and must carry `itemId: run.itemId ?? null`. `detailOf` in `dev/make-fixtures.ts:37-52` builds a `RunDetail` literal and must carry `itemId: run.itemId ?? null`. Neither change adds a screen or any new UI behaviour.
*   **Why**: the field is required on both view types, and `tsconfig.json` includes `src/**` but excludes `dev/`, so the fixture would drift unnoticed without this task.

#### 12. `tests/work-items.test.ts` (Create)

*   **Type / Scope**: Vitest, fixed inputs and a temp folder.
*   **Proposed Changes**: the pure helpers: `currentVisit` returns the open visit, and null when every visit is closed or there are none; `itemLabel` returns `#51` for any item whose `sourceRef.kind` is `github` and whose reference exists, including a manual item that has a GitHub reference (the mock shows a manual request that opens an issue, `Factory.dc.html:1238-1246`), and the item id when there is no GitHub reference; `newWorkItemId` matches `^W[0-9A-F]{8}$` for a fixed random source; `normalizeWorkItem` returns null for a non-object, a wrong version, a missing id, a missing or blank title, an unknown kind, a malformed visit and a supplied-but-malformed optional field, a `sourceRef` missing its `kind`, and a `sourceRef` with a blank `id`; it fills a missing `url` and `label` with null, fills the other missing optional fields, and keeps unknown keys; `eventFileName` gives `2026-12` for a December timestamp; the timestamp grammar accepts `2026-12-08T18:00:00.000Z` and `2026-12-31T23:30:00-01:00`, and rejects a zone-less value, a rolled-over date such as `2026-02-30`, and an offset that would resolve past the year bound. The `WorkItems` class: `create` writes the file and returns an item with `status: "open"`, and the written record passes `normalizeWorkItem`; a forced id collision is retried with another id, using a scoped random spy so the collision is deterministic; `setStage` closes the open visit, appends the new one and updates `updatedAt`, and the written record passes `normalizeWorkItem`; `setStage` on an unknown id throws; `setStage` on a record that fails `normalizeWorkItem` rejects and leaves the file untouched; `all` is newest `updatedAt` first, then id; a file whose name does not match its record's id is diagnosed and left on disk; a file that is not valid JSON is diagnosed and left on disk, and its filename is not reused; a file whose name does not match its record's id is rejected by `setStage` with the file's bytes unchanged; a failed write is produced by a path-scoped partial mock of `node:fs/promises` that rejects the item replacement's `rename`, and the test asserts the rejection, the unchanged destination bytes, no leaked temp file, no change notification and a successful next write.
*   **Why**: AGENTS.md: shared logic is tested with fixed inputs, and the file behaviour is tested against a temp folder.

#### 13. `tests/event-log.test.ts` (Create)

*   **Type / Scope**: Vitest, a temp folder and fixed timestamps.
*   **Proposed Changes**: appending three events gives three ids in order (`2026-12-000001`, `2026-12-000002`, `2026-12-000003`) and three lines in one file; a month file that exists but is zero bytes takes no separator, so the first record in it is `2026-12-000001` and reads back as such; a second month goes to its own file; reading returns the newest first; `before` pages backwards without repeating; `itemId`, `runId` and `kind` filter; an unknown `before` id throws; a valid cursor that the current filter excludes still pages from that position: the fixture seeds three records, a newer matching one, a nonmatching cursor, and an older matching one, and the query with that cursor and the filter returns exactly the older record with `nextBefore: null`; a separate fixture with no older matching event yields an empty page; a malformed line in the middle of a file is diagnosed and skipped while the rest of the file still reads, and the slot it consumed is not reused; a torn last line is skipped on read, its bytes are preserved, and the next append gets the id of the next slot after a separator; a final line that parses but has no newline is a valid record and the next append still starts on its own line; a record whose own id disagrees with its file and slot is skipped; an append whose input is rejected (a blank `action`, an unknown `kind`, a malformed `now`) leaves the log untouched; a failure before any byte is written leaves the file's exact bytes unchanged; a failure after a known partial write, produced by writing a known prefix through the real handle and then rejecting the call, leaves a torn tail and the next append takes the next slot; a failure at the close after a complete line has been written and the real handle closed still leaves a readable record, and the next append takes the next slot; each fault case asserts the file's exact bytes and the next append's exact id after the fault is cleared; a file with a blank line between two records puts the third record in slot 3; two events in one month appended with the later timestamp first keep their physical order, so the ids follow the append order and not the timestamps.
*   **Why**: the paging and the torn-tail case are the two things that can go wrong silently (CUJ 3, CUJ 4).

#### 14. `tests/work-lock.test.ts` (Create)

*   **Type / Scope**: Vitest, a temp folder.
*   **Proposed Changes**: a lock is acquired and released; a second acquisition while the first is held retries and then fails with `WorkLockBusyError` naming the lock path and the owner pid; a lock whose `owner.json` is missing is busy; a lock whose `owner.json` is unreadable is busy; a lock is never removed because of its age or a dead pid; a failure while writing `owner.json` removes the just-created lock directory; a failure while removing the lock directory on release is logged and does not change the operation's result; a failure injected after some owner bytes were written leaves the directory empty and the lock reacquirable, and the original owner-write error is preserved; releasing a lock, acquiring a second one and then calling the first handle's release again leaves the second lock in place; a contended acquisition makes exactly 5 `mkdir` attempts with 4 waits of 20 ms, asserted by counting the calls and the waits rather than by timing; the busy outcome is logged once per observed lock instance, not on every retry.
*   **Why**: the lock is the only thing standing between two installed workers and a corrupted record set.

#### 15. `tests/updates.test.ts` (Modify)

*   **Type / Scope**: Vitest for the installed-version overlap and the managed paths.
*   **Proposed Changes**: the existing child-process harness (`tests/updates.test.ts:102-121`, which forks independent workers) is reused with test-only access to the internal stores: the first worker is held at a known in-lock barrier, a second worker contends for the same lock, and the first is then released. Two stage updates to the same item and two appends to the same month file are raced, and both visits and both distinct event ids survive and are visible from either worker. No production write handler is added for the test. The managed-path matrix (`tests/updates.test.ts:462-484`) is extended to `items/` and `events/`, with both a directory case and a file case.
*   **Why**: this is the case the shared-namespace overlap creates, and the orchestrator named it as the round-2 focus.

#### 16. `tests/worker.test.ts` (Modify)

*   **Type / Scope**: Vitest with the fake Orca.
*   **Proposed Changes**: the `createApi` call gains `workItems` and `eventLog` (`tests/worker.test.ts:183`); seed data through the internal typed functions, then assert that `api.items` returns it, `api.item` returns the full record and null for an unknown id, and `api.events` returns the seeded events; a run linked with `itemId` reports it through `api.runDetail` and `api.leadRuns`; a run file written before F5 loads with `itemId` null; an invalid `limit` (a fraction, a numeric string, 0 and 201) and an unknown `status` are rejected with a message naming the field; the `items` list applies its filters before its limit, counts distinct run ids rather than visits, and sorts two items with equivalent timestamp spellings by id; a run file written before F5, loaded into a fresh `Store`, has `itemId` null before it is projected; the `api` object gains exactly the three handlers `items`, `item` and `events` and no others. The change-event assertion lives in task 7, where the child-process fixture activates the worker and can record `panels.post`, because `createApi` alone does not install the `changed` scheduler.
*   **Why**: AGENTS.md: worker flows are tested in `tests/worker.test.ts`.

#### 17. `tests/client.test.ts` (Modify)

*   **Type / Scope**: Vitest for the CLI.
*   **Proposed Changes**: the `harness()` api stub gains `items` and `events` and records the queries it receives (`tests/client.test.ts:38-76`), and the harness gains a caller `cwd` instead of the fixed `"/"`; `items` prints one line per item in the documented shape and its `data` carries `{ items }`; `events` prints one line per event in the documented shape and its `data` carries `{ events, nextBefore }`, and the text output ends with the continuation line when more events remain; `No items match.` and `No events match.` for empty results; `--limit`, `--item`, `--kind` and a relative `--project` reach the API as the query, with the project resolved against the harness cwd; a flag that is not given adds no key; a valued flag given without a value fails with `--<flag> needs a value.`; an unknown command still fails with the help text; `say lead --kind draft` still sends `draft` as a word to the lead and `start` keeps every word after its own flags; a continuation request with every event flag, an incoming `--before`, a run id with spaces and an apostrophe, and a run id of `--json` prints whole POSIX-quoted `--name=value` tokens and exactly one replacement `--before`, and replaying the line preserves the exact filter values.
*   **Why**: AGENTS.md: CLI behaviour is tested in `tests/client.test.ts`.

#### 18. `tests/json.test.ts`, `tests/windows.test.ts` (Modify)

*   **Type / Scope**: Vitest for the other `createApi` call sites.
*   **Proposed Changes**: the two `createApi` calls in `tests/json.test.ts:79` and `:118` and the one in `tests/windows.test.ts:339` gain the two stores. They cast their deps with `as never` today, so a missing dependency would not be caught by typecheck; the casts are replaced with the real deps.
*   **Why**: the new `ApiDeps` fields are required, and a cast would hide the gap.

#### 19. `README.md` (Modify)

*   **Type / Scope**: docs.
*   **Proposed Changes**: add `orca-conductor items` and `orca-conductor events` to the CLI command list with their flags; state that the factory's work items and event log live in the plugin's state folder; and document the manual lock recovery: confirm that no Conductor worker is running against that state folder, then delete the `work.lock` directory inside it.
*   **Why**: README documents the current workflow (AGENTS.md), and the manual recovery is the only way out of a stale lock.

#### 20. `fork-inventory.json`, the six tracked bundles (Modify, regenerate)

*   **Type / Scope**: fork record and built bundles.
*   **Proposed Changes**: the F019 entry, of kind `docs`, lists `docs/plans/M1F5-WorkItemsEventLog.md`, `docs/plans/M1F5-WorkItemsEventLog.review.jsonl` and `docs/plans/M1F5-WorkItemsEventLog.review-state.json` as `added`; they are committed on `main` with the approved plan, so the build branch has them from the start. The build adds a separate entry, of kind `feature`, with the next free F-number, listing the fourteen modified paths (`src/shared/collab.ts`, `src/shared/views.ts`, `src/shared/paths.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/client.ts`, `src/ui/run/common.tsx`, `dev/make-fixtures.ts`, `tests/worker.test.ts`, `tests/client.test.ts`, `tests/json.test.ts`, `tests/windows.test.ts`, `tests/updates.test.ts`, `README.md`) with `change` lines, and the seven new code and test files as `added`. `fork-inventory.json` stays classified as upstream-relative `added` under its existing F005 and F017 rows and needs no F019 row.
*   **Generated bundles**: `npm run build` writes six tracked outputs (`build.mjs:30-49`): `dist/worker.mjs`, `dist/agent-team.cjs`, `dist/orca-conductor.cjs`, `dist/panel.html`, `dist/run-report.html` and `dist/team-editor.html`. A bundle whose bytes changed against the post-F2/F4 build baseline is listed with its upstream-relative status (`dist/orca-conductor.cjs` is `added`, the others `modified`); one whose bytes did not change is not listed again. `dist/run-report.html` changes because it inlines the changed `overviewOf`.
*   **Handoff**: the implementation hashes are recorded in the feature entry's `commits` array in a separate metadata-only commit that preserves the existing hashes, and the inventory check is rerun afterwards (AGENTS.md).

## Tasks

Roles are from `.agents/teams/plan-build.team.json`. F5 has no UI work, so `builder-ui` gets no task and the harness fixtures are left as they are (F2's and F3's UI is deferred to F11 and F12). As that team file says, members run only their own focused tests; the lead alone edits `fork-inventory.json` and runs the full gates and `npm run build`.

Each implementation task carries its own focused test file and its own checkpoint, so no task waits for a suite another task creates. The builders leave their changes uncommitted and report their evidence; the lead lands the implementation, the inventory and the regenerated bundles together after the review and the owner's go-ahead.

The shared view types (`ItemsQuery`, `EventsQuery`, `WorkItemSummary`, `WorkItemView`, `FactoryEventPage`) live in `src/shared/views.ts` and are declared in task 1, so the stores, the API and the CLI can all use them without one task waiting for another.

### 1. Types, the shared view contracts, the lock and the managed paths
- Role: builder-core
- After: none
- Files: `src/shared/work-items.ts`, `src/shared/views.ts`, `src/worker/work-lock.ts`, `src/shared/paths.ts`, `tests/work-items.test.ts` (the helper cases only), `tests/work-lock.test.ts`
- Done when: the types, the input types and the pure helpers match Technical Plan §1 and the default and rejection rules of §3.6 and §4.5; `src/shared/views.ts` declares `ItemsQuery`, `EventsQuery`, `WorkItemSummary`, `WorkItemView` and `FactoryEventPage` as in §4.10 and §7.2; the lock matches §2, including `WorkLockBusyError`, the retry schedule, the incomplete-owner case, the owner-write cleanup, the single-use release and the no-steal rule; the managed-path checks cover `items/`, `events/` and `work.lock/`, and the canonical id and month checks are in place; `npm test -- tests/work-items.test.ts tests/work-lock.test.ts` and `npm run typecheck` pass.
- Detail: run `codegraph impact Run` and `codegraph impact Store` on the build checkout and report any caller outside the listed files to the lead. The helpers are pure: no file, Orca or clock calls.

### 2. Item storage
- Role: builder-core
- After: 1
- Files: `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Done when: `WorkItems` matches target files item 4; every case in target files item 12 is covered, including the forced id collision, the diagnosed files left on disk, the rejected staging of a damaged record and the failed write that leaves the previous bytes; `npm test -- tests/work-items.test.ts` and `npm run typecheck` pass.

### 3. The event log
- Role: builder-core
- After: 1
- Files: `src/worker/event-log.ts`, `tests/event-log.test.ts`
- Done when: `EventLog` matches target files item 5; every case in target files item 13 is covered, including the exact next id after a torn tail, after a malformed middle line, after a blank line and after a valid unterminated final line, and the zero-byte month file; `npm test -- tests/event-log.test.ts` and `npm run typecheck` pass.

### 4. The run link and its projections
- Role: builder-core
- After: 1
- Files: `src/shared/collab.ts`, `src/shared/views.ts`, `src/worker/api.ts`, `src/ui/run/common.tsx`, `dev/make-fixtures.ts`
- Done when: `Run.itemId` exists and `normalizeRun` defaults it to null; `RunView` and `RunDetail` carry `itemId`; every typed projection of those two types is updated in the same task, so the required field and its projections land together: `runView` and `detailView` in `src/worker/api.ts:35` and `:60`, `overviewOf` in `src/ui/run/common.tsx:131-150`, and `detailOf` in `dev/make-fixtures.ts:37-52`, each projecting `itemId: run.itemId ?? null`; `npm run typecheck` passes.

### 5. The API handlers and the production wiring
- Role: builder-core
- After: 2, 3, 4
- Files: `src/worker/api.ts`, `src/worker/main.ts`, `tests/worker.test.ts`, `tests/json.test.ts`, `tests/windows.test.ts`
- Done when: exactly three read handlers are added, `items`, `item` and `events`, each with the runtime validation of Technical Plan §7.3, and no write handler is added; every existing handler keeps its behaviour; `ApiDeps` gains the two stores as required, and the production `createApi` call at `src/worker/main.ts:114` passes them, so the required change and its only production caller land together; `main.ts` builds the two stores from the state namespace and gives both the same change hook as the store, so an item write or an event append schedules the existing batched `changed` event with its `{ runs }` payload unchanged; the two projections that task 4 already updated are used as they are; every `createApi` call site compiles without the `as never` casts; the cases in target files items 16 and 18 are covered; `npm test -- tests/worker.test.ts tests/json.test.ts tests/windows.test.ts` and `npm run typecheck` pass.

### 6. The CLI commands
- Role: builder-core
- After: 5
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Done when: the `items` and `events` commands match Technical Plan §8 with the documented output shapes, the flag mapping, the `--<flag> needs a value.` failure and the continuation line; the cases in target files item 17 are covered; no existing command changes; `npm test -- tests/client.test.ts` and `npm run typecheck` pass.

### 7. The installed-version overlap and the change notification
- Role: builder-tests-docs
- After: 2, 3, 5
- Files: `tests/updates.test.ts`
- Done when: the cases in target files item 15 are covered: one real cross-process test: the existing child-process harness (the fork at `tests/updates.test.ts:261-263`) runs two workers against one state folder, both write, and no update is lost and no event id is reused; the deterministic contention cases live in `tests/work-lock.test.ts`, which does not need a second process; the `items`, `item` and `events` reads of one worker are made while the other holds the lock, and they resolve with the pre-write data, because F5's reads never take the lock; the `changed` notification is observed through a child fixture that records `panels.post` and triggers one item mutation and one event append in separate settled batches, and each batch posts a fresh `changed` with `{ runs: [] }`, so a missing hookup on either store fails; the managed-path matrix covers `items/`, `events/` and the lock owner path with a directory case and a file case, applied after activation so a missing point-of-use check is caught; it also includes a parent swap, where the namespace folder or a managed folder is replaced by a symlink after activation, and the read or write must refuse with the external sentinel bytes unchanged; `npm test -- tests/updates.test.ts` and `npm run typecheck` pass.

### 8. README
- Role: builder-tests-docs
- After: 6
- Files: `README.md`
- Done when: the two CLI commands, the state-folder paragraph and the manual lock recovery are in place, as in target files item 19.

### 9. Review
- Role: reviewer
- After: 7, 8
- Files: none
- Done when: every Acceptance item below is checked against the code and the test output; findings are sent back as tasks.

### 10. Gates, inventory and build (lead)
- Role: lead
- After: 9
- Files: `fork-inventory.json`; regenerate `dist/worker.mjs`, `dist/agent-team.cjs`, `dist/orca-conductor.cjs`, `dist/panel.html`, `dist/run-report.html` and `dist/team-editor.html`, and include only the byte-changed outputs
- Done when: the F019 entry, of kind `docs`, lists the plan file and both review records as `added`, exactly as target files item 20 describes, and any unrelated untracked file in the build worktree is reported rather than listed under F019; the separate feature entry with the next free F-number lists every changed implementation file, including `dev/make-fixtures.ts` and the generated bundles whose bytes changed against the post-F2/F4 build baseline; the lead records the implementation commit hashes in that feature entry's `commits` array, preserving any existing hashes, and reruns `node scripts/fork-inventory-check.mjs` (AGENTS.md's fork-inventory rule); `npm run typecheck`, `npm test`, `npm run build`, `node scripts/fork-inventory-check.mjs` and `codegraph cycles` (no cycle through `work-items.ts`, `work-lock.ts` or `event-log.ts`) pass; the lead confirms that no new UI behaviour was added, and that the only UI source change is the `itemId` projection named in target files item 11.

## Acceptance

1.  `npm run typecheck`, `npm test` and `npm run build` pass; `node scripts/fork-inventory-check.mjs` passes.
2.  `api.items()` returns the items newest-updated first with their kind, status, current stage and run count, and `api.item({ id })` returns one item with its stage history (tests in `tests/worker.test.ts` and `tests/work-items.test.ts`).
3.  `api.events({ limit })` returns the newest events with their kind, text, meta and item and run links; paging with `before` returns the next older page without repeating an event it already returned, and a cursor that does not match the current filter still returns an older matching event (tests in `tests/event-log.test.ts`).
4.  A run names the item it serves (`Run.itemId`), and a run file written before F5 loads with `itemId` null (tests in `tests/worker.test.ts`).
5.  An item file survives a failed write with its previous bytes intact, and a torn event line is diagnosed, skipped and preserved while the next append writes a complete record after a separator with the id of the next slot (tests in `tests/work-items.test.ts` and `tests/event-log.test.ts`).
6.  Two independent workers on one state directory never reuse an event id and never lose an item update; a lock that cannot be taken within the retry budget produces a typed busy error naming the lock path (tests in `tests/updates.test.ts` and `tests/work-lock.test.ts`).
7.  F5 adds exactly three read handlers and two read-only commands, and every handler and command the API and the CLI already had keeps working; none of the mutation methods on the two new stores is reachable through `api` or the CLI (tests in `tests/worker.test.ts` and `tests/client.test.ts`).
8.  The owner may run a read-only live CLI check against existing data. Creating and staging fixture data is verified by the isolated worker tests, because F5 ships no public write interface.

## Gates

1.  Owner approves this plan before the build starts.
2.  F2 and F4 are merged to `main` before task 1 starts: F4 for the atomic writer, F2 because both edit `Run` and `src/shared/views.ts`.
3.  Stop before any push, PR or merge: report to the owner and wait for go.

## Verification Plan

*   **Compilation/Build**: `npm run build`, `npm run typecheck`.
*   **Unit Tests**: `npm test` (focused: `npm test -- tests/work-items.test.ts tests/event-log.test.ts tests/work-lock.test.ts tests/updates.test.ts tests/worker.test.ts tests/client.test.ts`).
*   **Static Analysis & Linting**: none defined beyond typecheck; the owner runs `codegraph cycles` before opening the PR (AGENTS.md).
*   **Test Coverage Requirement**: none configured; every behaviour in Technical Plan §1 to §9 has a test in target files items 12 to 18.
*   **E2E/Integration**: the read-only CLI check in Acceptance 8. F5 has no UI, so there is no harness step.

--------------------------------------------------------------------------------

*Drafted with EGM*
