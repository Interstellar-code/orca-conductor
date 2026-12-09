# M1F3: Runs list across all leads

*   **Author:** Rohit Sharma
*   **Status:** Approved by the owner 2026-12-08 (EGM review loop stopped after round 4)
*   **Date:** 2026-12-08
*   **Layout:** EGM design doc; Tasks, Acceptance and Gates follow the conductor-plan v1 draft ([draft-conductor-plan-template.md](./draft-conductor-plan-template.md))
*   **Roadmap:** F3, milestone M1 "Foundations" (Factory roadmap dashboard). Needs F2. Used by F11 (sidebar Runs tab) and F12 (board Runs and Archive pages).
*   **Build after:** F1 ([conductor-rename.md](./conductor-rename.md)) and F2 ([M1F2-RunOutcomeArchive.md](./M1F2-RunOutcomeArchive.md)) are merged to `main`

--------------------------------------------------------------------------------

## Overview

A run is one team or delegation session: a lead, its members, the brief and the task board, saved as one JSON file in the plugin's state folder. Today the panel can only ask the worker for the runs of one lead at a time. The software factory views need the opposite question: every run on this machine, whichever lead started it, live or ended, in one list they can sort, filter and page.

F3 adds that list as one worker API call with a small, fixed entry shape. It delivers data only. The sidebar Runs tab (F11) and the board's Runs and Archive pages (F12) draw it later.

### Terms

1.  **Lead**: the agent that starts and runs a run. Each lead has a lead session, stored by the plugin under its terminal id.
2.  **Live runs**: runs held in memory by the store: every active run plus the newest 80 closed runs (F2's `KEEP_CLOSED_IN_MEMORY`).
3.  **Archived runs**: closed runs past the newest 80, which F2 moves to `archive/` and lists as summary rows in `archive/index.json` (`ArchivedRunView`).
4.  **F and M numbers**: features and milestones on the factory roadmap. F1 is the Conductor rename, F2 run outcome and archive, F11 the factory sidebar, F12 the factory board.

## The Problem

Checked in the source on 2026-12-08, on `main` before F1 and F2. F1 renames the public CLI and moves state to `~/.orca-conductor`; F2 adds run outcome, end time and the archive. F3's edits are made on their versions of the files.

1.  **The only run list is per lead.** `leadRuns({ terminalId })` in `src/worker/api.ts` takes `store.allRuns()`, keeps the runs whose `leadAgentId` matches one terminal, sorts by `createdAt` and maps each through `runView`. There is no call that returns runs from more than one lead.
2.  **Removing the filter is not enough.** `store.allRuns()` already holds every lead's live runs, so a cross-lead list of those is a one-line change. The work is elsewhere:
    1.  **Two sources with different shapes.** After F2, live runs are full `Run` objects in memory, while archived runs exist only as `ArchivedRunView` summary rows until one is opened. A list that covers both must join them under one entry shape, one sort order and one paging scheme.
    2.  **`RunView` is too heavy for a list.** It carries the last 40 board posts, the last 60 data-flow events, every task and every member. Sending that for every run each time the list refreshes costs far more than a list row needs.
    3.  **The project and lead are not on the run.** A `Run` stores only `leadAgentId`. The project name and path live on the lead session (`LeadSession.path`, `projectName`), so every list entry needs that lookup; F2's archive rows already carry `projectPath` and `projectName`, live runs do not.
3.  **F2 already lists archived runs.** F2's `archivedRuns({ projectPath? })` returns all archived rows across leads, newest first, for its panel History tab. F3 must build on it, not add a second archive list, and must decide whether archived runs appear in the same list as live runs.
4.  **The consumers are not designed yet.** F11 and F12 have design canvas pages but no plans. Fixing filters and paging in F3 risks locking in choices before those plans read them; leaving them out risks each view building its own list. F3 should carry only what the canvas pages for Runs and Archive already show.

The proposed solution: one worker API call that returns run list entries from both sources in a single lightweight shape, sorted newest first, with paging and the filters the factory canvas pages show; the existing per-lead call keeps working.

## Goals

1.  One worker API call returns run list entries for every lead on this machine, including runs whose lead session has ended.
2.  Each entry carries the fields a list row needs (id, title, mode, status, outcome, start and end time, lead, project, task counts) and no board posts, events or full task lists. An entry for a live run and one for an archived run have the same shape.
3.  The list is ordered newest first by one documented rule, and pages so that a host with thousands of archived runs answers without reading any archived run file.
4.  The list can be filtered by status, outcome, lead and project, and the `orca-conductor` CLI can list runs with the same filters (see Decisions).
5.  `leadRuns` and F2's `archivedRuns` keep working unchanged for the current panel.

## Non-Goals

1.  Any UI: the sidebar Runs tab is F11, the board Runs and Archive pages are F12.
2.  Changing how runs end, how outcomes are derived, or when runs are archived: F2 owns those.
3.  Full-text search across run content (briefs, posts, results): F12's Archive search can add it later.
4.  Runs on other Orca hosts: the list covers this machine's state folder only.
5.  Work items, stage history and the factory event log: F5.
6.  Deleting or reopening runs.

## Decisions (settled 2026-12-08)

1.  **Archived runs**: one call, `runs()`, covers both sources, with a `scope` of `live`, `archived` or `all` (default `live`). Every entry has the same shape whichever source it comes from.
2.  **Order, paging, filters**: newest first by `createdAt`, ties broken by `id`; paging by cursor (the last entry's `createdAt` and `id`); filters for status, outcome, lead and project. View-level groupings such as the board's "Needs you" and "Working" chips stay in the caller; they are built on factory statuses (work items, gates) that runs do not have.
3.  **Live updates**: no new event. Callers fetch the first page again when the existing `changed` event fires.
4.  **CLI**: the `orca-conductor` control CLI gets a `runs` command with the same scope and filters.
5.  **Entry fields**: F2's archive row widened with status, lead, team, who set the outcome, last update and member counts. F3 adds those fields to the archive index and marks the index with a version; an index without it is rebuilt once at load. The F2 plan is not changed, and listing never reads a run file.

## Critical User Journeys (CUJs)

### CUJ 1: The sidebar shows every run that is going on

*   **Given**: two leads in different projects, each with an active run, and five closed runs in memory.
*   **When**: the sidebar Runs tab (F11) calls `runs({ scope: "live" })`.
*   **Then**: it gets seven entries, newest first, each naming its project, team and lead; no entry carries board posts or events.

### CUJ 2: The board pages through the archive

*   **Given**: 1,200 archived runs.
*   **When**: the board's Archive page (F12) calls `runs({ scope: "archived", limit: 50 })`, then calls again with the returned `nextCursor`.
*   **Then**: it gets the 50 newest, then the next 50, without the worker reading any file under `archive/`; a run archived between the two calls does not shift or repeat rows.

### CUJ 3: The conductor finds failed runs from the shell

*   **Given**: the orca-conductor skill running in an Orca tab.
*   **When**: it runs `orca-conductor runs --scope all --outcome failed --project ~/code/app --json`.
*   **Then**: it gets the matching entries as JSON, with a `nextCursor` when more remain, and can open one with `orca-conductor report <run id>`.

### CUJ 4: An archive written before F3 is upgraded

*   **Given**: an `archive/index.json` written by F2, without F3's version mark.
*   **When**: the worker starts.
*   **Then**: `load()` rebuilds the index once by reading each archived run file, and the archived entries carry lead and team from then on.

## Technical Plan (Architecture)

### 1. The list entry and query (`src/shared/views.ts`)

```ts
type RunScope = "live" | "archived" | "all";

interface RunListQuery {
  scope?: RunScope;               // default "live"
  status?: "active" | "closed";
  outcome?: (RunOutcome | "unknown")[]; // "unknown": closed with outcome null
  lead?: string;                  // a lead id or a unique prefix of one
  projectPath?: string;           // exact match on the lead's checkout path
  limit?: number;                 // 1 to 200, default 50
  cursor?: string;                // nextCursor from the previous page
}

interface RunListEntry {
  id: string;
  archived: boolean;
  mode: CollabMode;
  title: string;
  status: "active" | "closed";
  outcome: RunOutcome | null;
  outcomeBy: "plugin" | "lead" | null;
  endReason: EndReason | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  leadAgentId: string;
  team: string | null;            // the team's title, from the lead session
  projectPath: string | null;     // the lead's checkout
  projectName: string | null;
  tasks: { done: number; total: number };   // total excludes dropped tasks, as in F2
  members: { total: number; working: number; attention: number; failed: number };
}

interface RunListPage {
  entries: RunListEntry[];
  total: number;                  // entries matching scope and filters, before the cursor and limit
  nextCursor: string | null;      // null on the last page
}
```

F3 also widens F2's `ArchivedRunView`:

```ts
interface ArchivedRunView {
  // F2's fields: id, title, mode, projectPath, projectName, createdAt, endedAt, endReason, outcome, tasks
  projectPath: string | null;     // F2's field, now filled from the lead's checkout (§3.1)
  projectName: string | null;     // F2's field, from the lead session
  status: "closed";
  leadAgentId: string;
  team: string | null;
  outcomeBy: "plugin" | "lead" | null;
  updatedAt: string;
  members: { total: number; working: number; attention: number; failed: number };
}
```

`RunOutcome` and `EndReason` are F2's types. A list entry is a few hundred bytes; `RunView` stays as it is for the panel's session view.

### 2. Building entries (`src/worker/runs-list.ts`, new)

1.  `runEntry(run, lead)`: builds an entry from a live `Run` and its lead session, or `undefined` (`listRuns` builds a map of `leads` by `terminalId` and passes `map.get(run.leadAgentId)`). `team` is `teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined)`, from the copy of the team stored in the session when it started: no file is read, so `listRuns` stays pure, and the title can differ from the panel's (which re-reads the team file) after the file changes; `projectPath` and `projectName` come from `lead.path` and `lead.projectName`. With no lead session, the three are `null`.
2.  `archivedEntry(row)`: maps one widened archive row (section 3) to an entry with `archived: true`.
3.  `listRuns(liveRuns, archivedRows, leads, query: RunListQuery = {}): RunListPage`: a pure function; `leads` is every lead session (`store.leads()`). It validates the query, resolves `lead` to one lead id, builds entries from the sources the scope names, drops every archived entry whose id is in `liveRuns`, whatever the scope (a run being archived is briefly in both; under scope `all` the live entry wins, under scope `archived` a run still in memory is left out), applies the filters, sorts by `createdAt` descending then `id` descending using plain `<` / `>` string comparison (not `localeCompare`), keeps only entries after the cursor (see 4), and returns at most `limit` entries. `total` counts entries matching scope and filters, before the cursor and `limit` are applied. `nextCursor` is `encodeCursor(page[page.length - 1])` when more than `limit` entries remain after the cursor filter, else `null`.
4.  The cursor is `Buffer.from(JSON.stringify({ createdAt, id })).toString("base64url")` of the page's last entry. After sorting, `listRuns` keeps only entries with `e.createdAt < c.createdAt || (e.createdAt === c.createdAt && e.id < c.id)`; the cursor's own entry need not still be in the set. Because the cursor names a position by key and not an offset or an id to find, runs that start, close or move to the archive between calls do not repeat or skip rows. `decodeCursor` fails unless the decoded text parses to an object whose `createdAt` and `id` are non-empty strings (`Buffer` skips bad base64url characters instead of throwing, so the rejection comes from `JSON.parse` and this shape check); that, or a `limit` outside 1 to 200, fails with a message naming the bad input.
5.  Cost: every call works on data already in memory, the live runs and F2's in-memory archive index. Sorting 10,000 entries per call is a few milliseconds; no file is read.

### 3. Widening the archive row (`src/worker/store.ts`)

1.  F2's `ArchivedRunView` gains the fields an entry needs that the row lacks: `status` (always `closed`), `leadAgentId`, `team`, `outcomeBy`, `updatedAt`, and `members` counts. `archiveRun` fills them when it archives a run, taking `team` from the lead session at that moment, with the same `teamTitle` call as `runEntry`, `projectPath` and `projectName` from `lead?.path ?? null` and `lead?.projectName ?? null` (the same sources as `runEntry`, so `--project` filters live and archived runs alike), and task and member counts from `runCounts(run)` in `src/shared/run-counts.ts`. After the index write and the run's removal from memory, `archiveRun` calls `this.onChange(id)`, so a listener never sees the run in both places; F3 adds that call if F2's implementation lacks it.
2.  `archive/index.json` is written as `{ "version": 2, "rows": [ArchivedRunView, ...] }`. In `load()`, after the lead index is read (the rebuild needs lead sessions for `team`), an index whose top level is not an object with `version === 2` goes through F2's existing rebuild path: every archived file is read once and its row rebuilt, then the index is written with the version. For a version 2 index, F2's reader and its ids-versus-files check use `parsed.rows`. After that, rebuilds happen only for F2's own reasons (missing, unreadable, or ids out of step).
3.  `listRuns` reads F2's `store.archivedRuns()`. F2's `archivedRuns()` API handler then returns the widened rows: the change only adds fields, and its filter and order stay as F2 defines them.

### 4. The API and CLI

1.  `src/worker/api.ts`: new handler `runs: async (query: RunListQuery = {}): Promise<RunListPage>`, which awaits `store.load()` and calls `listRuns(store.allRuns(), store.archivedRuns(), store.leads(), query)`. `leadRuns` is unchanged; `archivedRuns` returns the widened rows (§3).
2.  `src/worker/client.ts`: new command `runs`, which builds a `RunListQuery` from its flags and calls `await api.runs(query)`, with `--scope`, `--status`, `--outcome` (comma-separated), `--lead` (an id or unique prefix, resolved by `listRuns`), `--project` (a path, resolved against the caller's working directory), `--limit` and `--cursor`. `--json` is handled by the `orca-conductor` launcher, which prints the command's data. Text output is one line per entry (id, outcome or status, title, team, project, age) and a last line with the `--cursor` to pass for the next page. The command is added to `CLIENT_HELP`.
3.  The shell launcher and `src/cli/` need no change: they pass words and flags to the worker, which parses them in `client.ts`.

### 5. Updates

The store already calls `onChange` for every run change and index change, and `src/worker/main.ts` batches those into one `changed` event every 400 ms. F2's plan does not promise that archiving fires `onChange`, so F3 makes `archiveRun` call it after the index write (§3). Callers fetch the first page again on `changed`; F3 adds no event and no change to `main.ts`.

### Data flow

```mermaid
flowchart LR
  M[Live runs] --> L[listRuns]
  X[Archive index] --> L
  S[Lead sessions] --> L
  L --> A[api.runs]
  A --> C[CLI runs]
  A --> F[F11 / F12 views]
  W[changed event] -.->|refetch| F
```

## Alternatives Considered

Each was weighed against the chosen option during drafting on 2026-12-08.

### Alternative A: Always return live and archived runs together

*   **Pros**: the simplest contract: one list, no scope.
*   **Cons**: the sidebar and the board's Runs page show only recent runs, so on a host with thousands of archived runs they would filter out almost every entry on each refresh; the board's separate Archive page has no way to ask for archived runs only.
*   **Reason for Rejection**: Rejected by author: a `scope` filter matches the views' split between Runs and Archive at no extra cost.

### Alternative B: List live runs only, leave the archive to F2's `archivedRuns`

*   **Pros**: least work; no change to the archive index.
*   **Cons**: two entry shapes and two pagers; any view that shows both, such as a lead's full history, joins them itself.
*   **Reason for Rejection**: Rejected by author: F3 exists to give the factory views one list.

### Alternative C: Offset paging

*   **Pros**: simpler to build and to call (`offset`, `limit`).
*   **Cons**: a run that starts, or moves to the archive, while a caller pages shifts every later row, so rows repeat or are skipped.
*   **Reason for Rejection**: Rejected by author: a cursor on `createdAt` and `id` is stable under those changes.

### Alternative D: No paging; return every matching entry

*   **Pros**: the smallest API; the caller sorts and pages.
*   **Cons**: at a few hundred bytes per entry, a host with thousands of archived runs sends hundreds of kilobytes on every `changed` refresh.
*   **Reason for Rejection**: Rejected by author: the cost grows with the archive, which F2 never deletes.

### Alternative E: Push list entries in the `changed` event, or a list version counter

*   **Pros**: pushing saves the refetch round trip; a version counter saves refetches when nothing in the list moved.
*   **Cons**: pushing sends every open frame entries it may not show and changes the event contract for all frames; a counter is extra state to keep in step with archiving and index writes.
*   **Reason for Rejection**: Rejected by author: refetching the first page on `changed`, already batched every 400 ms, is enough for lists of this size.

### Alternative F: No CLI command, or runs inside `sessions`

*   **Pros**: no new command, or no new command name.
*   **Cons**: without a command, agents driving the CLI (the orca-conductor skill) reach runs only through a lead id they already know; folded into `sessions`, the list stays grouped by lead and cannot page archived runs.
*   **Reason for Rejection**: Rejected by author: a `runs` command with the API's filters is small and serves the conductor.

### Alternative G: Amend the F2 plan, or keep F2's archive row as it is

*   **Pros**: amending F2 avoids the index version and the one-time rebuild; keeping the row avoids any archive change.
*   **Cons**: amending reopens an approved plan for another review; keeping the row means lead and team filters miss archived runs, and archived entries show no team.
*   **Reason for Rejection**: Rejected by author: F3 widens the row itself and upgrades older indexes once at load, leaving F2's plan untouched.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Performance**: `runs()` reads no file. It works on the live runs (active runs plus the newest 80 closed) and F2's in-memory archive index, so its cost is one filter and sort over every live run and archive row, a few milliseconds at 10,000. The one-time index rebuild for an F2-era archive reads each archived file once at start; at about 75 KB per run (F2's measurement), 1,000 archived runs is about 75 MB read once.
*   **Rollout and rollback**: the index version only adds fields. If F3 is rolled back, F2's reader meets the `{ version, rows }` object; F2's plan fixes no top-level shape, so task 1 checks F2's merged reader first. If it treats the object as unreadable, it rebuilds through its own path into F2 rows and rollback needs no step. If it would accept the object, the rollback step is to delete `archive/index.json` before starting the older build; F2 rebuilds a missing index. Either way a later F3 start sees no version 2 and rebuilds once more. Each rebuild reads the archived files once. No run file is deleted or moved.
*   **Security**: no new socket or file access. The CLI command goes through the existing client socket and its ownership checks.

--------------------------------------------------------------------------------

### Additional Resources

*   [M1F2-RunOutcomeArchive.md](./M1F2-RunOutcomeArchive.md): run outcome, end reason, the archive folder and its index, which F3 builds on.
*   [conductor-rename.md](./conductor-rename.md): F1, the CLI name and state root F3 assumes.
*   `docs/designs/project/Factory.dc.html` (Runs and Archive pages) and `docs/designs/project/SidebarRuns.dc.html`: the views F11 and F12 will build on this list.

### Future Improvements

*   **Project filter by Orca project id**: `projectPath` matches the lead's checkout exactly, so a run in a worktree does not match its project's main path. If the views need "all runs of a project, worktrees included", add the Orca project id to entries and archive rows. Partly done in PR #35 (0.8.3): `RunListQuery.projectId` filters by Orca project id, taken from the lead (its stored `projectId`, its `<projectId>::<path>` workspace id, else a workspace path lookup); the panel's History tab uses it. A live run whose lead is not in the session index never matches a project filter. Archive rows still carry no project id. `orca-conductor runs --project <path>` still matches one checkout exactly, so a run in a sibling worktree is missed; add a project-wide CLI filter that resolves the path to its Orca project.
*   **Search**: full-text search over titles and briefs, for F12's Archive page.
*   **Work-item status**: once F5 adds work items, entries can carry the work item and its stage, so the board's "Needs you" and "Working" chips can be filtered in the worker.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

All edits are made on `main` after F1 and F2 are merged, so file names and fields are theirs (the public CLI is `orca-conductor`, state is under `~/.orca-conductor`, `Run` has F2's outcome fields, and `Store` has F2's archive).

### Target Files to Create/Modify

#### 1. `src/shared/views.ts` (Modify)

*   **Type / Scope**: worker-to-UI contracts.
*   **Proposed Changes**: add `RunScope`, `RunListQuery`, `RunListEntry` and `RunListPage` as in Technical Plan §1. (`RunListQuery` has `lead`, an id or unique prefix, as in §1.) Widen F2's `ArchivedRunView` with `status`, `leadAgentId`, `team`, `outcomeBy`, `updatedAt` and `members: { total, working, attention, failed }`; the store fills them in the same task (item 3), so typecheck passes when the task ends.
*   **Why**: the API, the CLI and later the F11 and F12 views share one entry type.

#### 2. `src/worker/runs-list.ts`, `src/shared/run-counts.ts` (Create)

*   **Type / Scope**: worker module, pure functions with no Orca or file calls.
*   **Proposed Changes**: `runEntry(run, lead)`, `archivedEntry(row)`, `listRuns(liveRuns, archivedRows, leads, query)`, `encodeCursor(entry)` and `decodeCursor(text)` as in Technical Plan §2. `listRuns` de-duplicates by id as in Technical Plan §2.3: archived entries whose id is in `liveRuns` are dropped under every scope. `lead` is matched against every lead id in `leads`, in `liveRuns[].leadAgentId` and in the archived rows: an exact id wins, else a unique prefix; no `lead` means no lead filter. A non-empty `outcome` filter matches only closed entries: `unknown` matches `status: "closed"` with `outcome: null`, and an active run never matches an `outcome` filter. Validation errors are thrown as `Error` with messages naming the input: `Unknown scope "x": use live, archived or all.`, `Unknown status "x": use active or closed.`, `Unknown outcome "x": use done, partial, failed, cancelled or unknown.`, `No lead matches "x".`, `"x" matches N leads: id1, id2, id3, id4, id5 and N-5 more.` (ids de-duplicated across `leads`, live runs and archived rows, sorted ascending by plain string comparison, the first 5 shown; the `and … more` part only when N is over 5), `limit must be a whole number from 1 to 200.`, `This cursor is not valid: start from the first page.` An empty `outcome` list, an empty `lead` and an empty `projectPath` mean no filter; a frame sending an `outcome` that is not an array fails with `outcome must be a list.`, and a non-string `scope`, `status`, `lead`, `projectPath`, `cursor` or `outcome` item fails with `<field> must be text.` Member and task counts come from `runCounts(run: Run): { tasks: { done: number; total: number }; members: { total: number; working: number; attention: number; failed: number } }` in the new pure module `src/shared/run-counts.ts`, which imports only `Run` from `src/shared/collab.ts`; `tasks.done` counts tasks in state `done`; `runs-list.ts` and `store.ts` both import it, so neither imports the other's values. Member counts: `total` counts members that are not retired; `working`, `attention` and `failed` count those states among them. Task counts follow F2: `total` excludes dropped tasks.
*   **Why**: one tested place builds entries and pages them, for both the API and the CLI.

#### 3. `src/worker/store.ts` (Modify)

*   **Type / Scope**: persistence.
*   **Proposed Changes**: F2's archive row builder fills the widened `ArchivedRunView` fields (item 1): `team` is `teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined)` of the run's lead session, `null` without one; `projectPath` and `projectName` are `lead?.path ?? null` and `lead?.projectName ?? null`; task and member counts come from `runCounts(run)` imported from `src/shared/run-counts.ts`. After its index write and the run's removal from memory, `archiveRun` calls `this.onChange(id)` (added if F2's code lacks it), so list callers refetch. For a version 2 index, F2's reader and id check use `parsed.rows`. `archive/index.json` is written as `{ "version": 2, "rows": [...] }`; `load()` reads the lead index first, then sends an index whose top level is not an object with `version === 2` through F2's rebuild path, which now builds widened rows. No new accessor: `listRuns` uses F2's `store.archivedRuns()`, which returns the widened rows (an additive change to what F2's handler returns).
*   **Why**: archived entries need lead, team and member counts without reading run files (Decision 5).

#### 4. `src/worker/api.ts` (Modify)

*   **Type / Scope**: frame API handlers.
*   **Proposed Changes**: add `runs: async (query: RunListQuery = {}) => { await store.load(); return listRuns(store.allRuns(), store.archivedRuns(), store.leads(), query); }`. `leadRuns` is unchanged; `archivedRuns` returns the widened rows.
*   **Why**: Goal 1; frames reach it through `window.orca` like other handlers.

#### 5. `src/worker/client.ts` (Modify)

*   **Type / Scope**: control CLI commands, run inside the worker.
*   **Proposed Changes**: new `runs` case. Add `scope`, `status`, `outcome`, `lead`, `project`, `limit` and `cursor` to `VALUED`, so `parseArgs` reads their values. Flags: `--scope`, `--status`, `--outcome` (comma-separated), `--lead` (passed as the query's `lead`; `listRuns` resolves it, not `pickLead`, which sees only the newest 40 leads), `--project` (resolved as `normalized(realOr(resolve(request.cwd, expand(p))))`, the same helpers as `placeOf`, with the request's working directory as the base; add `import { resolve } from "node:path";` to `client.ts`), `--limit` (when given, passed as `Number(text(flags.limit))`, unchanged, so `listRuns` rejects `10x` or `0`), `--cursor`. A flag that is not given adds no key to the query, so a plain `runs` sends `{}` and `limit` defaults to 50. `--outcome` is split on `,`, each part trimmed, empty parts dropped. A valued flag whose value is `true` (given with no value) or blank fails with `--<flag> needs a value.` The case builds the `RunListQuery`, calls `await api.runs(query)`, and on a thrown `Error` returns `fail(error.message)`. Text output: one line per entry, `<id>  <outcome|active|unknown>  <title> · <team|-> · <projectName|-> · <age>` (`active` for an active run, `unknown` for a closed run with `outcome: null`); age is from `endedAt ?? createdAt`, through a new helper in `client.ts`: `age(at, now)` with `s = Math.max(0, Math.round((now - Date.parse(at)) / 1000))`; under 60 gives `${s}s`, under 3600 `${Math.floor(s / 60)}min`, under 48 × 3600 `${Math.floor(s / 3600)}h`, else `${Math.floor(s / 86400)}d`; `now` is `(deps.now ?? Date.now)()`. Then `More: ${CLIENT_BIN} runs` plus the valued flags that were given, in the fixed order scope, status, outcome, lead, project, limit, each value quoted with `JSON.stringify` when it holds a space, `--project` repeated as its resolved absolute path, `--outcome` as the parsed list joined with `,` (for example `--outcome failed,partial`), other flags as `text(flag)`, plus `--cursor <nextCursor>`, when `nextCursor` is set; `No runs match.` when the page is empty. The `ok()` data argument is the `RunListPage`, so `orca-conductor runs --json` prints `{ ok, entries, total, nextCursor }` (the launcher handles `--json`; the case does not). Add the command to `CLIENT_HELP` as `  ${CLIENT_BIN} runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]` on its own line, with the description `Runs of every lead, newest first` on the next line indented to the description column, as the `wait` entry's continuation line does.
*   **Why**: Decision 4; the conductor skill finds runs across leads from the shell.

#### 6. `tests/runs-list.test.ts` (Create)

*   **Type / Scope**: Vitest, fixed inputs.
*   **Proposed Changes**: `listRuns` cases: each scope; each filter alone and combined; `outcome: ["unknown"]` matches a closed run with `outcome: null`; order by `createdAt` then `id` when two runs share a `createdAt`; paging through 120 entries at `limit: 50` returns 50, 50, 20 with no repeats; a run added before the cursor between calls does not shift the next page; a run removed from live and added to archived between calls (scope `all`) is neither repeated nor skipped; under scope `live`, the cursor's own entry archived between calls still gives the correct next page; under scope `archived`, a run in both inputs is left out; `total` counts all matches; a lead session missing gives `team`, `projectPath`, `projectName` of `null`; a run present in both live and archived inputs appears once, as the live entry; `lead` by exact id, by unique prefix, unknown and ambiguous; bad scope, status, outcome (including a non-array), limit (`0`, `201`, `NaN`) and cursor (`!!!`, valid JSON without string `createdAt` or `id`) fail with the messages in item 2; a non-string field fails with `<field> must be text.`; 100 entries at `limit: 50` give a second page with `nextCursor: null`; `listRuns` with no query returns the first live page; `outcome: ["unknown"]` excludes an active run; entries carry no `posts`, `events` or task list.
*   **Why**: AGENTS.md: shared logic is tested with fixed inputs.

#### 7. `tests/archive.test.ts` (Modify; created by F2)

*   **Type / Scope**: Vitest.
*   **Proposed Changes**: archiving writes widened rows with lead, team, `outcomeBy` and member counts; an `index.json` in F2's shape is rebuilt at `load()` into widened rows and written as `{ "version": 2, "rows": [...] }`; a version 2 index is not rebuilt again; `archivedRuns()` returns the widened rows; archiving one run calls `onChange` with its id, after the run has left memory; an archived row's `projectPath` equals its lead's `path`. (Task 1, not task 3, updates F2's existing assertions that read `index.json` directly to read `.rows` and its `ArchivedRunView` literals to carry the new fields; task 3 adds the new cases.)
*   **Why**: Decision 5 and CUJ 4.

#### 8. `tests/worker.test.ts`, `tests/client.test.ts` (Modify)

*   **Type / Scope**: Vitest with fake Orca.
*   **Proposed Changes**: `worker.test.ts`: build the API with `createApi({ adapter: fake, store, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] } as never)` (`fake` is a `FakeOrca`, which already extends `OrcaAdapter`); two leads with runs in different projects, one ended lead (made with `store.patchLead(id, { endedAt })`), and archived runs (close each with `store.mutate(id, (run) => endRun(run, { endReason: "lead-closed", now }))`, then call F2's `store.archiveRun(id)` directly); `api.runs` with scope `all` returns runs of both leads and of the ended lead, and `leadRuns` still returns only its lead's runs. `client.test.ts`: `harness()` gains `runs(query)`, which records the query and returns a fixed two-entry page with `nextCursor: "c1"`; cases: `runs` text output, `response.data` is the page, the `More:` line with the cursor and the given flags, `--lead` with a prefix passed through as `lead`, `--outcome failed,partial`, `runs` with no flags records `{}` (no `limit` key), `--project` with a relative path (the case makes a temp dir with `mkdtemp`, creates `sub` in it, builds the harness with `cwd: dir`, runs `runs --project sub` and expects `projectPath === join(realpathSync(dir), "sub")`), `--limit 10x` passed through as `NaN`, a valued flag with no value, `runsError: new Error("x")` giving `isError: true` with text `x`, and one entry line with its age asserted exactly (harness `now: Date.parse("2026-12-08T12:00:00Z")`, entry `createdAt: "2026-12-08T11:58:00Z"`, `endedAt: null`, age `2min`). `harness()` options gain `now?: number` (the clock starts there), `cwd?: string` (used in `run`'s request) and `page?: RunListPage` (what the `runs` stub returns) and `runsError?: Error` (the stub throws it when set, else records the query and returns `page`); `harness()` returns `queries: RunListQuery[]` beside `run`, `started` and `sent`; `run` keeps its signature. The `More:` case asserts one exact string, for example `More: orca-conductor runs --scope all --outcome failed,partial --cursor c1`. The `--limit` range messages are tested in `tests/runs-list.test.ts`.
*   **Why**: AGENTS.md test placement: worker flows in `worker.test.ts`, CLI in `client.test.ts`.

#### 9. `README.md` (Modify)

*   **Type / Scope**: docs.
*   **Proposed Changes**: add `orca-conductor runs` to the CLI command list with its flags, and one paragraph saying the list covers every lead on this machine, live and archived.
*   **Why**: README documents the current workflow (AGENTS.md).

#### 10. `fork-inventory.json`, `dist/worker.mjs` (Modify, regenerate)

*   **Type / Scope**: fork record and built bundle.
*   **Proposed Changes**: a new inventory entry lists every file above by exact path, with `change` lines for modified upstream files (`src/shared/views.ts`, `src/worker/store.ts`, `src/worker/api.ts`, `src/worker/client.ts`, `tests/worker.test.ts`, `tests/client.test.ts`, `README.md`, `dist/worker.mjs`); the added files are `src/worker/runs-list.ts`, `src/shared/run-counts.ts` and `tests/runs-list.test.ts`; `tests/archive.test.ts` stays under F2's entry, and F3's notes name it; `node scripts/fork-inventory-check.mjs` passes. `npm run build` regenerates `dist/worker.mjs`; the CLI launcher bundle does not change, since commands are parsed in the worker.
*   **Why**: AGENTS.md fork-inventory and tracked-`dist/` rules.

## Tasks

Roles are from `.agents/teams/plan-build.team.json`. F3 has no UI work, so `builder-ui` gets no task; the harness fixtures are left as they are (F2's UI and fixtures are deferred to F11/F12), since no view shows the new fields until then. As that team file says, members run only their own focused tests; the lead alone edits `fork-inventory.json` and runs the full gates and `npm run build`.

### 1. Entry types, the list function and widened archive rows
- Role: builder-core
- After: none
- Files: `src/shared/views.ts`, `src/shared/run-counts.ts`, `src/worker/runs-list.ts`, `src/worker/store.ts`, `tests/archive.test.ts` (F2's existing cases only)
- Done when: the types, including the widened `ArchivedRunView`, match Technical Plan §1 and target files item 1; `listRuns`, `runCounts`, the cursor functions and the validation messages match item 2; archiving writes widened rows and calls `onChange`; an index that is not `{ "version": 2, "rows" }` is rebuilt once at load, after the lead index is read; F2's `ArchivedRunView` literals in `tests/archive.test.ts` carry the new fields and its direct `index.json` reads use `.rows`; `npm run typecheck` and `npm test -- tests/archive.test.ts` pass.
- Detail: first confirm in F2's merged code that its index reader treats an unknown top-level shape as unreadable (the rollback in Non-Functional Requirements depends on it); report to the lead whether it rejects `{ version, rows }`; the lead records the matching rollback step from Non-Functional Requirements in the PR description. Run `codegraph impact Store` and `codegraph impact ArchivedRunView` before editing and report callers outside the listed files to the lead. `runs-list.ts` and `run-counts.ts` are pure: no Orca or file calls.

### 2. API handler and CLI command
- Role: builder-core
- After: 1
- Files: `src/worker/api.ts`, `src/worker/client.ts`
- Done when: `api.runs` and the `runs` command behave as in target files items 4 and 5; `CLIENT_HELP` lists the command.

### 3. Tests
- Role: builder-tests-docs
- After: 2
- Files: `tests/runs-list.test.ts`, `tests/archive.test.ts`, `tests/worker.test.ts`, `tests/client.test.ts`
- Done when: every case in target files items 6 to 8 is covered and `npm test -- tests/runs-list.test.ts tests/archive.test.ts tests/worker.test.ts tests/client.test.ts` passes.

### 4. README
- Role: builder-tests-docs
- After: 2
- Files: `README.md`
- Done when: the CLI list and the paragraph in target files item 9 are in place.

### 5. Review
- Role: reviewer
- After: 3, 4
- Files: none
- Done when: every Acceptance item below is checked against the code and test output; findings sent back as tasks.

### 6. Gates, inventory and build (lead)
- Role: lead
- After: 5
- Files: `fork-inventory.json`, `dist/worker.mjs`
- Done when: the inventory entry lists every changed file; `npm run typecheck`, `npm test`, `npm run build`, `node scripts/fork-inventory-check.mjs` and `codegraph cycles` (no cycle through `runs-list.ts`, `run-counts.ts` or `store.ts`) pass.

## Acceptance

1.  `npm run typecheck`, `npm test` and `npm run build` pass; `node scripts/fork-inventory-check.mjs` passes.
2.  `api.runs({ scope: "all" })` returns runs of every lead, including ended leads and archived runs, newest first, in the `RunListEntry` shape (tests in `tests/worker.test.ts` and `tests/runs-list.test.ts`).
3.  Paging by cursor neither repeats nor skips entries when runs start or move to the archive between calls (tests in `tests/runs-list.test.ts`).
4.  An F2-era archive index is rebuilt once into widened rows; a version 2 index is not rebuilt (tests in `tests/archive.test.ts`).
5.  Live check in Orca, by the owner: with two leads that each ran at least one run, `orca-conductor runs --scope all` lists both leads' runs, and `--json` returns a page with `nextCursor` when `--limit 1` is given.

## Gates

1.  Owner approves this plan before the build starts.
2.  F1 and F2 are merged to `main` before task 1 starts.
3.  Stop before any push, PR or merge: report to the owner and wait for go.

## Verification Plan

*   **Compilation/Build**: `npm run build`, `npm run typecheck`.
*   **Unit Tests**: `npm test` (focused: `npm test -- tests/runs-list.test.ts tests/archive.test.ts tests/worker.test.ts tests/client.test.ts`).
*   **Static Analysis & Linting**: none defined beyond typecheck; the owner runs `codegraph cycles` before opening the PR (AGENTS.md).
*   **Test Coverage Requirement**: none configured; every behaviour in Technical Plan §1 to §4 has a test in target files items 6 to 8.
*   **E2E/Integration**: the live CLI check in Acceptance 5. F3 has no UI, so there is no harness step.

--------------------------------------------------------------------------------

*Drafted with EGM*
