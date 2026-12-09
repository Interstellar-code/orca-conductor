# M1F2: Run outcome, end time and archive

*   **Author:** Rohit Sharma
*   **Status:** Approved by the owner 2026-12-08 (EGM review resolved 2026-12-08)
*   **Date:** 2026-12-08
*   **Layout:** EGM design doc; Tasks, Acceptance and Gates follow the conductor-plan v1 draft ([draft-conductor-plan-template.md](./draft-conductor-plan-template.md))
*   **Roadmap:** F2, milestone M1 "Foundations" (Factory roadmap dashboard)
*   **Team:** `.agents/teams/plan-build.team.json` · Mode: team · Rounds: 2 · Member plan approval: no
*   **UI completion:** the owner approved finishing F2 in the current panel and run report as part of M1, superseding the 2026-12-08 deferral. Use [the UI build team](../../.agents/teams/ui-build.team.json) for the UI tasks only, after separate kickoff confirmation. The original worker and README work shipped.
*   **Build after:** F1 (Conductor rename, [conductor-rename.md](./conductor-rename.md)) is merged to `main`

--------------------------------------------------------------------------------

## Overview

A run is one team or delegation session: a lead, its members, the brief and the task board, saved as one JSON file in the plugin's state folder. Today a run ends without saying how it went or when it stopped, and the plugin deletes old runs to keep the folder small. This plan makes every run record its outcome and end time when it ends, and moves old runs to an archive that the panel can list, instead of deleting them.

F2 is a foundation for the software factory: the factory's Runs and Archive views, its retry and escalation rules (F9) and its run history all need to know how each run ended.

### Terms

1.  **Lead session**: one per lead terminal, stored by the plugin with an `endedAt` once the terminal is gone. `store.leadRun(leadId, true)` finds that lead's active run; a lead has at most one.
2.  **Team and delegation mode**: in team mode, members take tasks from a shared board; in delegation mode, the lead sends each member a task (a "packet") and the member reports back. Both modes keep their tasks on `run.tasks`.
3.  **Dropped task**: a task the lead removed, or, in delegation mode, a task whose member failed or was cancelled (`finishMember` drops it with a result starting `failed:` or `canceled:`, and the lead sends the work again as a new task).
4.  **Claims**: files a member has reserved while it works; closing a run releases them.
5.  **F and M numbers**: features (F1 to F24) and milestones (M1 to M5) on the factory roadmap. F1 is the Conductor rename, F9 retry and escalation, F12 the factory Archive tab, F15 Settings.

## The Problem

Checked in the source on 2026-12-08, on `main` before F1. F1 keeps `agent-team`, the API method names and `.agents/` paths; it renames the public CLI and moves the state root to `~/.orca-conductor`. F1 also edits `main.ts`, `store.ts`, `collab.ts` and `panel.tsx`, so F2's edits are made on F1's versions of those files.

1.  **No outcome.** A run's `status` is only `active` or `closed` (`Run` in `src/shared/collab.ts`). A run that delivered everything, one that delivered half, and one the lead gave up on all end as `closed`. Members have a state (`working`, `done`, `attention` or `failed`), but the run as a whole has none.
2.  **No end time.** A run has `createdAt` and `updatedAt`, but no `endedAt`. `updatedAt` moves on any later change, so it cannot tell when the run ended or how long it took.
3.  **Four ways a run's lead stops, none recorded.**
    1.  The lead's `agent-team close` sets `closed`.
    2.  Starting a new run closes the lead's previous one (`closeActive` in `src/worker/collab.ts`).
    3.  The liveness timer in `src/worker/main.ts` marks a lead session ended when its terminal is gone.
    4.  The `workspace.removed` handler in the same file marks the leads of a removed workspace ended.

    In cases 3 and 4 the run stays `active` until that lead starts another run, which a dead terminal never does.
4.  **Old runs are deleted.** Every two minutes, `Store.prune(80)` (`src/worker/store.ts`, called from the liveness timer) deletes the files of closed runs beyond the newest 80, ordered by `updatedAt`. Their brief, task board, results and data flow are gone, and nothing tells the user.

The proposed solution: record `outcome`, `endedAt` and why the run ended at the moment a run closes; close runs whose lead is gone once their members are idle; and move closed runs past the newest 80 to an archive instead of deleting them.

## Who decides the outcome (decision)

Decision (2026-12-08):

1.  **The plugin derives the outcome from the board when the run closes**, so every run gets one, including runs nobody closed by hand. Counted tasks are the tasks on `run.tasks` that are not dropped, in both modes. The rules are checked in this order, and the first that matches wins:
    1.  `done`: at least one counted task, and every counted task is done.
    2.  `partial`: at least one counted task is done.
    3.  `failed`: no counted task is done, and a member is `failed` or a dropped task's result starts with `failed:`.
    4.  `cancelled`: anything else, including a board with no counted tasks.

    A delegated task that failed and was sent again is dropped and replaced by the new task, so "failed, then sent again, then done" gives `done`.
2.  **The lead may override it** when it runs `agent-team close`, with an outcome and a note saying why, because only the lead can judge the brief's acceptance criteria (they are free text, which the plugin cannot check). The run records who set the outcome (`plugin` or `lead`) and keeps the derived value next to an override, so a disagreement stays visible.
3.  **Why it ended** is recorded separately from the outcome: `lead-closed` (the lead closed it), `replaced` (a new run closed it), `lead-gone` (the lead's terminal or workspace ended).

The four outcome names match the design mock's `Outcome` type (`docs/designs/src/wsflow/app.tsx`), so the factory board can use them as they are. The run outcome is spelled `cancelled`, as in the mock; the member outcome `canceled` that `finishMember` receives is a separate value and stays as it is.

## Goals

1.  Every run that ends, by any path, has `outcome`, `endedAt` and an end reason saved in its run file at that moment.
2.  A run whose lead has ended (terminal gone or workspace removed) is closed with end reason `lead-gone` within about two liveness checks (about four minutes) after its last working member reports.
3.  No closed run is deleted by count. Closed runs past the newest 80 move to an archive and stay readable by the panel and the run report.
4.  Archived runs are never deleted by the plugin. Disk use grows by an estimated 75 KB per run (measured: 13 runs, 992 KB on the author's Mac); this is accepted (decision, 2026-12-08).
5.  The panel shows a run's outcome and end time, and lists archived runs so one can be opened in the run report.
6.  Run files written before F2 still load: a closed run without an outcome shows as "Unknown", not as an error. F1 starts with an empty state folder, so this covers only runs written between the F1 and F2 merges; defaulting the fields is enough.

## Non-Goals

1.  The factory board's Archive tab (search, outcome chips, Journey, Brief against result, Export, cost): roadmap F12 (M4) builds it on F2's data and replaces F2's panel History tab (now the name of the panel tab; see README).
2.  Importing runs from `~/.orca-ensemble`: F1 starts Conductor's state fresh and does not migrate Ensemble data.
3.  Checking the brief's acceptance criteria automatically: the lead's override covers it.
4.  Work items, stage history and the factory event log: F5.
5.  Deleting a member's terminal or evidence files when a run is archived.
6.  A lead override after a `replaced` or `lead-gone` close: those runs keep the derived outcome.
7.  Stopping members' Orca workers when a lead is gone.

## Decisions (settled 2026-12-08)

1.  **Archive trigger**: one rule, as `prune` has today: closed runs past the newest 80 move to the archive. There is no time-based wait.
2.  **Lead gone with members still working**: the run stays active until its members are idle, then closes with `lead-gone`. Members' terminals are left running; closing them is the user's call.
3.  **Reopening**: archived runs are read-only in F2. Reopening or a follow-up run is under Future Improvements.

## Critical User Journeys (CUJs)

### CUJ 1: The lead closes a finished run

*   **Given**: a team run whose tasks are all done, and the user has accepted the result.
*   **When**: the lead runs `agent-team close`.
*   **Then**: the run is closed with outcome `done` (set by the plugin), end reason `lead-closed` and `endedAt` set; the panel shows "Done · ended 14:32".

### CUJ 2: The lead overrides the outcome

*   **Given**: every task is done, but the lead found that one acceptance criterion is not met.
*   **When**: the lead runs `agent-team close '{"outcome":"partial","note":"Export to PDF still missing"}'`.
*   **Then**: the run's outcome is `partial`, set by `lead`, with the note; the derived value `done` is kept beside it.

### CUJ 3: The lead's terminal dies mid-run

*   **Given**: an active run whose lead terminal is closed or crashed.
*   **When**: a liveness check marks the lead ended, and its members are idle (now, or once the last one reports).
*   **Then**: the next liveness pass closes the run with end reason `lead-gone` and the outcome derived from the board (often `partial` or `cancelled`); it no longer shows as active.

### CUJ 4: An old run is archived and opened later

*   **Given**: more than 80 closed runs.
*   **When**: the liveness pass runs.
*   **Then**: the oldest closed runs past the newest 80 move to the archive and leave the in-memory run list; the panel's History tab still shows them (with an Archived tag), and opening one shows the full run report, read-only.

## Technical Plan (Architecture)

### Storage decision

Chosen: **archive folder plus index**. Archived runs move to an `archive/` folder with a summary index (the rejected options are under Alternatives Considered). Reason: the store loads every run file into memory at start, and several lookups (lead run, member run, active runs) scan every loaded run; runs average about 75 KB (13 runs = 992 KB on the author's Mac), so keeping every closed run loaded would grow memory and start-up time without limit on hosts that run all day.

### Run lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: kickoff / delegate
  Active --> Closed: close (lead)
  Active --> Closed: new run (replaced)
  Active --> Closed: lead gone, members idle
  Closed --> Archived: past newest 80
```

### 1. New fields on a run (`src/shared/collab.ts`)

```ts
type RunOutcome = "done" | "partial" | "failed" | "cancelled";
type EndReason = "lead-closed" | "replaced" | "lead-gone";

interface Run {
  // existing fields …
  endedAt: string | null;         // set once, when status becomes "closed"
  endReason: EndReason | null;
  outcome: RunOutcome | null;     // what the run is shown as
  outcomeBy: "plugin" | "lead" | null;
  derivedOutcome: RunOutcome | null; // the plugin's reading, kept when the lead overrides
  outcomeNote: string;            // the lead's note on an override, "" when none
}
```

`normalizeRun` fills these with `null` / `""` for run files written before F2, so old closed runs load and show as "Unknown".

### 2. One way to end a run (`src/shared/collab.ts`)

Two pure functions, with no Orca calls, so they are tested with fixed inputs:

1.  `deriveOutcome(run): RunOutcome`: applies the ordered rule in "Who decides the outcome" to `run.tasks` and the members' states.
2.  `endRun(run, { endReason, now, lead?: { outcome, note } }): Run`: returns the run unchanged when it is already closed (so two paths racing never end it twice); otherwise sets `status: "closed"`, `claims: []`, `updatedAt`, `endedAt`, `endReason`, `derivedOutcome`, and `outcome` / `outcomeBy` / `outcomeNote` from the lead's override when given (`outcomeBy: "lead"` even when it equals the derived value), else from the derived value.

Every end path calls `endRun` through `Store.mutate`, so the change is serialized and traced in the run's data flow like every other change:

1.  `agent-team close` (`closeTool` in `src/worker/collab.ts`): gains one optional input, `outcome` (one of the four). Its existing `note` input becomes required when `outcome` is given, and is stored as `outcomeNote` (in team runs it is still posted to the board, as today). End reason `lead-closed`. Its reply states the outcome it recorded and, on an override, the derived one. It keeps its refusal while members still work.
2.  `closeActive` (same file): end reason `replaced`; keeps its refusal while members still work.
3.  Lead gone: on every liveness pass, after the lead checks, `endOrphanedRuns()` ends each active run whose lead session has `endedAt` set (by the liveness timer, by `workspace.removed`, or before F2) or no longer exists, and which has no working member. End reason `lead-gone`. A run with a working member is left for a later pass. The members' terminals are left as they are.

Note: `closeTool` already has an `archiveMembers` input that means "close the members' terminals". It is unrelated to the run archive below; `prompt.ts` keeps the two apart.

### 3. The archive (`src/worker/store.ts`)

```text
<state root>/                 (~/.orca-conductor/<host> after F1)
├── runs/<id>.json            active runs and the newest 80 closed runs (loaded at start)
└── archive/
    ├── <id>.json             archived runs (read only when opened)
    └── index.json            one summary row per archived run
```

1.  Summary row (`ArchivedRunView`): `{ id, title, mode, projectPath, projectName, createdAt, endedAt, endReason, outcome, tasks: { done, total } }`, where `total` counts tasks that are not dropped.
2.  `Store.archiveEnded(now)` replaces `Store.prune(80)` in the liveness timer. It archives the closed runs past the newest 80, sorted by `endedAt ?? updatedAt`.
3.  `Store.archiveRun(id)` archives one run inside that run's `mutate` queue, so no queued change can race it. It renames `runs/<id>.json` to `archive/<id>.json` (`runs/` and `archive/` share a parent folder, so the rename is atomic), adds the row to the in-memory index, writes `index.json` through one index queue (atomic write), and removes the run from memory.
4.  The index is loaded once in `load()` and kept in memory. If `index.json` is missing or unreadable, or its ids differ from the files in `archive/`, `load()` rebuilds it by reading every archived file once. This also repairs a crash between the rename and the index write.
5.  `Store.readArchived(id)` reads one archived file on demand (through `normalizeRun`), after checking that `id` matches the format `createRun` produces. Archived runs are read-only: a `mutate` on an archived id logs and changes nothing.
6.  No retention: archived runs are never deleted by the plugin (decision, 2026-12-08). `KEEP_CLOSED_IN_MEMORY = 80` is the only constant.

### 4. Reading runs from the panel (`src/shared/views.ts`, `src/worker/api.ts`)

1.  `RunView` and `RunDetail` gain `endedAt`, `endReason`, `outcome`, `outcomeBy`, `derivedOutcome` and `outcomeNote`; `RunDetail` also gains `archived: boolean`.
2.  F2 shipped `archivedRuns({ projectPath? }): ArchivedRunView[]`. The panel instead uses F3's shipped [`runs` cursor API](./M1F3-RunsList.md#critical-user-journeys-cujs): `call("runs", { scope: "archived", limit: 50 })` returns `{ entries, total, nextCursor }`; subsequent requests pass the previous `nextCursor` as `cursor`. Do not change either worker handler or add a cross-lead Runs screen.
3.  `runDetail` and `openReport` fall back to `readArchived(id)` when `store.get(id)` has no such run. Lead sessions are never deleted from the store, so `store.lead()` still finds the lead; when the lead's `path` no longer exists, `openReport` fails with "This run's workspace no longer exists."

### 5. What the user sees (`src/ui/panel.tsx`, `src/ui/panel/`, `src/ui/run-report.tsx`, `src/ui/run/`, `src/ui/strings.ts`)

1.  Closed runs in Session and the report header show an outcome badge (Done, Partly done, Failed, Cancelled, Unknown) and the actual `endedAt` when present. Active runs show neither; legacy closed runs without `endedAt` do not substitute `updatedAt` as an end time. The report also shows `endReason` when present and uses `endedAt` for closed duration when available, retaining the existing duration fallback for legacy records. A lead override shows "set by the lead" and its note, with the derived outcome available on hover and keyboard focus.
2.  Add Archive beside Session, Start and Teams. Show outcome, title, project, end time and tasks done of total, newest first as returned by the worker. **Load more** appends the next 50 while a cursor exists; disable it while loading. An initial list error is retryable; a later-page error preserves the current rows and cursor. A row opens the report using `openReport`; show its returned error in the panel, including when the original workspace no longer exists.
3.  An archived report shows a read-only notice. Do not expose Close, Send or Approve plan as run actions; the current standalone report already omits them.
4.  Use `src/ui/strings.ts` for copy and reuse `Badge` and other components from `kit.tsx` with existing tokens from `styles.css`. Match the current panel and report in the canvas. No sidebar redesign, separate cross-lead Runs screen, or F4/F5 UI.

### Data flow

```mermaid
flowchart LR
  L[Lead close] --> E[endRun]
  N[New run] --> E
  G[Lead gone] --> E
  E --> R[runs/id.json]
  R -->|past newest 80| A[archive/id.json]
  A --> I[archive/index.json]
  I --> P[Panel History tab]
  A --> V[Run report]
```

## Alternatives Considered

### Alternative A: Keep archived runs in `runs/` with an `archived` flag

*   **Pros**: the smallest change; the run report and every lookup keep working untouched; no index to keep in step.
*   **Cons**: every archived run is still read into memory at start and scanned by lookups. At about 75 KB per run, 1,000 runs is about 75 MB on disk and more once parsed, on hosts that run all day; with no retention, nothing would ever bound it.
*   **Reason for Rejection**: memory and start-up time would grow with the archive without limit.

### Alternative B: Shrink a run to a summary when archiving

*   **Pros**: the archive stays small enough to load whole; no load-on-open path.
*   **Cons**: drops the data flow, the board posts and why tasks were sent back, which are most of a run's size and the history F2 exists to keep; the factory's later Journey and Timeline tabs (F12) could not show archived runs.
*   **Reason for Rejection**: loses the full report.

### Alternative C: Raise the prune limit instead of archiving

*   **Pros**: a one-line change (`prune(80)` to, say, `prune(500)`).
*   **Cons**: old runs are still deleted without notice, only later; all kept runs stay in memory; nothing records outcome or end time.
*   **Reason for Rejection**: does not meet Goals 1 to 3.

### Alternative D: Store the archive in SQLite

*   **Pros**: search and filters by outcome, date or project without reading files; no hand-kept index.
*   **Cons**: adds a native dependency to a plugin whose worker targets Node 20 and also runs on Windows, and a second storage format beside the run JSON files; Node's built-in `node:sqlite` needs Node 22.5 or later, which the worker's target does not guarantee.
*   **Reason for Rejection**: a JSON index, rebuilt from the archived files when it disagrees with them, covers F2's list at the cost of that check; F12's search can revisit storage if the index becomes the bottleneck.

### Alternative E: Only the lead sets the outcome

*   **Pros**: the lead is the one that can judge the brief's acceptance criteria.
*   **Cons**: runs that end by replacement or because the lead died have no lead verdict; a lead that forgets leaves no outcome; nothing to compare a lead's claim against.
*   **Reason for Rejection**: the plugin derives an outcome for every run, and the lead may override it (see "Who decides the outcome").

### Alternative F: Only the plugin sets the outcome

*   **Pros**: consistent and testable; no new input on `close`.
*   **Cons**: it can only count tasks, so a run with every task done but an acceptance criterion missed shows `done`.
*   **Reason for Rejection**: the lead's override covers what task counts cannot see.

### Alternative G: Archive closed runs after a time wait (for example 24 hours)

*   **Pros**: ended runs leave the session list after a day.
*   **Cons**: a second trigger beside the 80-run rule, a constant to tune and a fallback for runs without `endedAt`; memory is bounded by the 80-run rule either way.
*   **Reason for Rejection**: adds rules without changing the memory bound.

### Alternative H: A grace period or "closing" state for a lead that is gone

*   **Pros**: guards against a false "gone" signal; the outcome could settle after members finish.
*   **Cons**: more state and tests. Waiting for idle members (Technical Plan §2.3) already settles the outcome after the last report, and a false signal already ends the lead session for good today.
*   **Reason for Rejection**: the idle-members rule covers the same case with less code.

--------------------------------------------------------------------------------

## Non-Functional Requirements

1.  **Data safety**: no single crash during archiving loses a run. The move is one atomic rename; a crash before the index write leaves a file with no row, which the next `load()` repairs by rebuilding the index.
2.  **Memory and start-up**: the in-memory run list holds active runs plus at most 80 closed runs, as today. The archive index is one short row per run.
3.  **Rollout and rollback**: run files gain fields only; `normalizeRun` keeps unknown fields (it spreads the stored run), so a run written by F2 still loads in a build without F2. Rolling back leaves `archive/` on disk unread, and the old `prune(80)` resumes deleting closed runs in `runs/` only.
4.  **Compatibility**: builds on F1's state root and paths (`dataDir` in `src/shared/paths.ts`); no code path names `~/.orca-ensemble` or `~/.orca-conductor` directly.

## Risks and Mitigations

1.  **Path built from a client id**: `readArchived(id)` takes an id from the panel. It checks the id against the run id format before building a path, and refuses anything else.
2.  **Disk growth**: about 75 KB per archived run, without limit. Accepted; F15 may offer optional retention.
3.  **False "lead gone"**: a wrong liveness reading closes the run. The same reading already ends the lead session for good today; F2 also waits until members are idle.
4.  **Archive failure** (disk full, permissions): the run stays in `runs/`, which is safe, and the error is logged through `orca.log` instead of the silent `.catch(() => undefined)` in the liveness timer.
5.  **Index rebuild cost**: a rebuild reads every archived file, but only at `load()` and only when the index and the folder disagree.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `src/shared/collab.ts` (Modify)

*   **Type / Scope**: shared domain model and transitions.
*   **Proposed Changes**: add `RunOutcome`, `EndReason` and the six run fields (Technical Plan §1); default them in `normalizeRun` and `createRun`; add pure `deriveOutcome(run)` and `endRun(run, { endReason, now, lead? })` (§2). `endRun` returns the same object for an already-closed run.
*   **Why**: one tested place decides how a run ends, instead of two hand-written `status: "closed"` updates and one path that never closes the run.

#### 2. `src/worker/collab.ts` (Modify)

*   **Type / Scope**: worker tools and run lifecycle.
*   **Proposed Changes**: `closeTool` gains optional `outcome` (`z.enum` of the four); when `outcome` is given without a non-empty `note`, it fails with "Give a note saying why the outcome differs."; it calls `endRun` with `lead-closed` and stores the note as `outcomeNote`; its reply names the recorded outcome and, on an override, the derived one. `closeActive` calls `endRun` with `replaced`. Both keep their refusal while members work. New exported `endOrphanedRuns()` ends every active run whose lead session has `endedAt` or is missing and which has no working member, with `lead-gone`.
*   **Why**: every end path records outcome and end time.

#### 3. `src/worker/main.ts` (Modify)

*   **Type / Scope**: worker activation and timers.
*   **Proposed Changes**: in the liveness timer, after the lead checks, call `endOrphanedRuns()`, then `store.archiveEnded(now)` in place of `store.prune()`; the timer's `.catch(() => undefined)` logs the error through `orca.log` instead.
*   **Why**: closes orphaned runs from every source (Goal 2), stops deletion by count (Goal 3), and makes failures visible.

#### 4. `src/worker/store.ts` (Modify)

*   **Type / Scope**: persistence.
*   **Proposed Changes**: create `archive/` beside `runs/`; add `archiveEnded(now)`, `archiveRun(id)` (in the run's queue, rename, then index), the in-memory index loaded and rebuilt in `load()`, an index write queue, `archivedRuns()` and `readArchived(id)` (id format check); `mutate` on an archived id logs and returns; remove `prune`. Constant `KEEP_CLOSED_IN_MEMORY = 80`; nothing deletes from `archive/`.
*   **Why**: keeps closed runs without loading them all at start (Technical Plan §3).

#### 5. `src/shared/views.ts` (Modify)

*   **Type / Scope**: worker-to-UI contracts.
*   **Proposed Changes**: add the outcome and end fields to `RunView` and `RunDetail`, and `archived: boolean` to `RunDetail`; add `ArchivedRunView` (the index row).
*   **Why**: the panel and run report read them.

#### 6. `src/worker/api.ts` (Modify)

*   **Type / Scope**: frame API handlers.
*   **Proposed Changes**: project the new fields in `runView` / `runDetail`; add `archivedRuns({ projectPath? })`; make `runDetail` and `openReport` fall back to `store.readArchived(id)`, with `archived: true`; `openReport` fails with "This run's workspace no longer exists." when the lead's `path` is gone.
*   **Why**: the panel lists archived runs, and the run report opens them unchanged.

#### 7. `src/shared/prompt.ts` (Modify)

*   **Type / Scope**: agent-facing text.
*   **Proposed Changes**: team rules step 7 ("When the user accepts the result, run close") gains: "If the result does not meet the brief, pass `outcome` (partial, failed or cancelled) and a `note` saying why; otherwise the plugin records the outcome from the board." The delegation rules gain the same sentence as a new last rule, starting "When you close the run, …".
*   **Why**: the lead must know the override exists.

#### 8. `src/ui/panel.tsx`, `src/ui/panel/session.tsx`, `src/ui/panel/archive.tsx` (Modify, Modify, Create)

*   **Type / Scope**: panel UI.
*   **Proposed Changes**: add `"archive"` to `Tab` and `Segmented`; show closed-run metadata in Session; use `runs` and `openReport` in History as in Technical Plan §4–5.
*   **Why**: Goal 5.

#### 9. `src/ui/run-report.tsx`, `src/ui/run/run-end.tsx` (Modify, Create)

*   **Type / Scope**: standalone run report and shared outcome presentation.
*   **Proposed Changes**: implement Technical Plan §5 in the header; share the outcome badge and end metadata presentation with Session and Archive, consuming their existing view fields. Keep note and derived-outcome disclosure on detail surfaces that already receive them; do not fetch detail for each Archive row.
*   **Why**: Goal 5.

#### 10. `src/ui/strings.ts`, `src/ui/styles.css` (Modify)

*   **Type / Scope**: UI copy and tokens.
*   **Proposed Changes**: outcome labels (Done, Partly done, Failed, Cancelled, Unknown), end reasons, the History tab label and list copy; outcome chip colours from existing status tokens (no new colours).
*   **Why**: AGENTS.md: UI copy lives in `strings.ts`; reuse the design system.

#### 11. `dev/make-fixtures.ts`, `dev/build-teams-harness.mjs`, `dev/teams-harness.tsx`, `dev/fake-orca.js` (Modify)

*   **Type / Scope**: browser harness data and build.
*   **Proposed Changes**: retain the Teams harness coverage and extend its build to exercise the real panel's Session and Archive states through a fake worker. Add synthetic report fixtures for the states in task 6.2 and synthetic paged list and error responses for task 6.3. Never read real `archive/` files for these fixtures. `dev/fixtures.js` is generated and gitignored.
*   **Why**: the harness must show the new states.

#### 12. `tests/task-board.test.ts`, `tests/archive.test.ts`, `tests/worker.test.ts` (Modify, Create, Modify)

*   **Type / Scope**: Vitest.
*   **Proposed Changes**:
    1.  `task-board.test.ts`: `deriveOutcome` truth table (all done; some done; none done with a failed member; none done with a `failed:` dropped task; empty board; all dropped; delegation failed then sent again then done); `endRun` is idempotent and keeps the override beside the derived value; `normalizeRun` gives a pre-F2 closed run outcome `null` (shown as Unknown).
    2.  `archive.test.ts`: `archiveEnded` moves only closed runs past the newest 80, oldest by `endedAt ?? updatedAt` first; an archived file with no index row, and a row with no file, are repaired at `load()`; `archivedRuns` filter and order; `mutate` on an archived id changes nothing; `readArchived` refuses a malformed id; nothing is deleted from `archive/`; a `mutate` queued on a run while `archiveRun` is moving it either applies before the move (and the archived file holds the change) or is dropped with a log line, and never writes the run back into `runs/` (no file for that id in `runs/` after both settle).
    3.  `worker.test.ts`: `close` with and without override, and `outcome` without `note` fails; `closeActive` records `replaced`; `endOrphanedRuns` ends a run whose lead was ended by the liveness timer, by `workspace.removed` and before start, and leaves a run with a working member active; `runDetail` reads an archived run with `archived: true`; `openReport` on an archived run whose workspace is gone fails with the stated message.
*   **Why**: AGENTS.md test placement rules.

#### 13. `docs/designs/project/PanelSession.dc.html`, `docs/designs/project/PanelArchive.dc.html`, `docs/designs/project/RunReportOutcome.dc.html`, `docs/designs/project/canvas.json` (Create, Create, Create, Modify)

*   **Type / Scope**: design canvas for the current panel and report.
*   **Proposed Changes**: add and register canvas boards for the Session outcome, Archive and run-report header states named in tasks 6.2 and 6.3. Reuse `DesignSystem.dc.html`. Leave the future `SidebarRuns.dc.html` layout alone.
*   **Why**: AGENTS.md: update the canvas when the UI changes.

#### 14. `README.md`, `fork-inventory.json`, `dist/worker.mjs`, `dist/panel.html`, `dist/run-report.html` (Modify, regenerate)

The UI completion pass does not edit the shipped README or worker source. Regenerate the tracked panel and report bundles through `npm run build`.

*   **Type / Scope**: docs, fork record, built bundles.
*   **Proposed Changes**: README describes outcome, end time and the archive; a new inventory entry lists every file above by exact path (`node scripts/fork-inventory-check.mjs` passes); `npm run build` regenerates the three bundles.
*   **Why**: AGENTS.md fork-inventory and tracked-`dist/` rules.

#### 15. `src/ui/orca.ts` (Modify)

*   **Type / Scope**: typed frame client.
*   **Proposed Changes**: derive `Input<K>` for both required and optional first parameters, preserving `Record<string, never>` for handlers with no parameters. `call("runs", { scope: "archived", limit: 50 })` must typecheck without a cast. Preserve runtime JSON serialization and handler signatures.

## Tasks

Roles are from `.agents/teams/plan-build.team.json`: `builder-core` (`src/shared`, `src/worker`, `src/cli`), `builder-ui` (`src/ui`, `dev`), `builder-tests-docs` (`tests`, `README.md`, `docs/designs`), `reviewer`. As that team file says, members run only their own focused tests; the lead alone edits `fork-inventory.json` and runs the full gates and `npm run build`.

Tasks 1–5 and the original worker review, gates and README are shipped; do not assign them again. For the UI pass use `.agents/teams/ui-build.team.json`, with the open tasks below. The verifier checks each UI task against its named canvas board before the reviewer signs off; the lead alone runs the final gates and edits the inventory.

### 1. Run outcome model and endRun
- Role: builder-core
- After: none
- Files: `src/shared/collab.ts`
- Done when: the six fields exist and default in `normalizeRun`/`createRun`; `deriveOutcome` and `endRun` follow "Who decides the outcome" and Technical Plan §2.
- Detail: pure functions only; no Orca calls.

### 2. Every end path calls endRun
- Role: builder-core
- After: 1
- Files: `src/worker/collab.ts`, `src/worker/main.ts`, `src/shared/prompt.ts`
- Done when: `close` takes `outcome` and requires `note` with it; `closeActive` records `replaced`; `endOrphanedRuns` runs on every liveness pass as in Technical Plan §2.3; the liveness catch logs; the lead's rules carry the target files item 7 text.
- Detail: `closeTool` and `closeActive` keep their refusal while members work; `endOrphanedRuns` skips runs with a working member instead of refusing.

### 3. Archive in the store
- Role: builder-core
- After: 2
- Files: `src/worker/store.ts`, `src/worker/main.ts`
- Done when: `archiveEnded` replaces `prune`; archiving, index load and rebuild, and read-only behaviour follow Technical Plan §3; no code path deletes an archived run.
- Detail: atomic index writes through the existing `writeAtomic`.

### 4. Views and API
- Role: builder-core
- After: 3
- Files: `src/shared/views.ts`, `src/worker/api.ts`
- Done when: run views carry the new fields; `archivedRuns` lists and filters rows; `runDetail` and `openReport` open an archived run as in Technical Plan §4.

### 5. Tests
- Role: builder-tests-docs
- After: 4
- Files: `tests/task-board.test.ts`, `tests/archive.test.ts`, `tests/worker.test.ts`
- Done when: every case in target files item 12 is covered and the focused run `npm test -- tests/archive.test.ts tests/task-board.test.ts tests/worker.test.ts` passes.

### 6.1. Enable typed Archive requests
- Role: builder-wiring
- After: 4 (shipped)
- Files: `src/ui/orca.ts`
- Done when: target files item 15 is implemented; `npm run typecheck` passes without casts in the Archive caller or regressions in existing callers. Task 6.3 supplies the actual `runs` call.

### 6.2. Show run outcome and end details
- Role: builder-ui
- After: 4 (shipped), 7
- Files: `src/ui/panel/session.tsx`, `src/ui/run-report.tsx`, `src/ui/run/run-end.tsx`, `src/ui/strings.ts`, `src/ui/styles.css`, `dev/make-fixtures.ts`, `dev/build-teams-harness.mjs`, `dev/teams-harness.tsx`, `dev/fake-orca.js`
- Screens: Session and run report with an active run, each of the five outcomes, a lead override (hover and keyboard focus), a legacy run without an end timestamp, an archived read-only report, and narrow Session with a long note. Canvas: `PanelSession.dc.html`, `RunReportOutcome.dc.html`.
- Done when: Technical Plan §5.1 and §5.3–4 are visible in the real UI, with synthetic fixtures and instructions to open every state. `npm run build` and both harness builds pass. The verifier opens every captured state in Orca's browser, checks it against the canvas, and saves the screenshots under `.agents/runs/` without committing them; the reviewer passes the task.

### 6.3. Add Archive and cursor paging
- Role: builder-ui
- After: 6.1, 6.2
- Files: `src/ui/panel.tsx`, `src/ui/panel/archive.tsx`, `src/ui/strings.ts`, `src/ui/styles.css`, `dev/build-teams-harness.mjs`, `dev/teams-harness.tsx`, `dev/fake-orca.js`
- Screens: loading, empty, first 50 rows with Load more, final page without Load more, initial list error, next-page error with rows retained, and workspace-missing report-open error at panel width. Canvas: `PanelArchive.dc.html`.
- Done when: Technical Plan §4.2 and §5.2 are implemented; the harness proves row navigation, 50-row paging without repeats, and retry with the same cursor. `npm run typecheck`, `npm run build` and `node dev/build-teams-harness.mjs` pass. The verifier captures and inspects every state as in task 6.2; the reviewer passes the task.

### 7. Canvas for the current panel and report
- Role: builder-docs
- After: 5 (shipped)
- Files: `docs/designs/project/PanelSession.dc.html`, `docs/designs/project/PanelArchive.dc.html`, `docs/designs/project/RunReportOutcome.dc.html`, `docs/designs/project/canvas.json`
- Done when: the three boards cover the Screens lines in tasks 6.2 and 6.3 using the current layout and design system. The shipped README is not in this task.

### 8. Review the integrated UI
- Role: reviewer
- After: 6.3, 7
- Files: none
- Done when: review the combined change and screenshot evidence against Technical Plan §4–5 and Acceptance 5; send any discrepancies back as tasks. The owner performs the live portion separately.

### 9. Gates, inventory and build (lead)
- Role: lead
- After: 8
- Files: `fork-inventory.json`, `dist/panel.html`, `dist/run-report.html`
- Done when: the inventory lists every changed path; `npm run typecheck`, full `npm test`, `npm run build`, `node dev/build-teams-harness.mjs`, `node dev/build-harness.mjs` and `node scripts/fork-inventory-check.mjs` pass. Confirm that `prune(` has not returned and the liveness timer still calls `endOrphanedRuns` and `archiveEnded`. Report evidence before any live action.

## Acceptance

1.  `npm run typecheck`, `npm test` and `npm run build` pass; `node scripts/fork-inventory-check.mjs` passes.
2.  Each end path (close, close with override, replaced, lead gone by timer, lead gone by workspace removal) leaves a run file with `endedAt`, `endReason` and `outcome` set, shown by tests in `tests/worker.test.ts`.
3.  With more than 80 closed runs, the oldest past 80 are in `archive/` and the index, not in `runs/`; an archived file without a row, or a row without a file, is repaired at load (tests in `tests/archive.test.ts`).
4.  A run file from before F2 loads and shows outcome "Unknown" (test in `tests/task-board.test.ts`).
5.  Harness: inspect screenshots for all task 6.2 and 6.3 states, including all outcomes, override disclosure, the 50-row boundary, and errors. Owner's live Orca check: close one run without an override and one with, and confirm their saved `outcome`, `outcomeBy` and `endedAt` and the override note; check the corresponding badges, actual end time and override note in the UI. Open a known archived run from Archive and confirm the read-only notice; confirm that opening one whose workspace is gone produces a visible error. Use harness fixtures for paging; do not create live runs to fill the archive.

## Gates

1.  Owner approves this plan before the build starts; show the UI team brief and wait for separate kickoff confirmation.
2.  F1, the F2 worker pass and F3 Archive paging are already shipped.
3.  Stop before any push, PR, merge, plugin dev load or live Orca action: report to the owner and wait for go. The live check is the owner's.

## Verification Plan

*   **Compilation/Build**: `npm run build`, `npm run typecheck`.
*   **Unit Tests**: `npm test` (focused: `npm test -- tests/archive.test.ts tests/task-board.test.ts tests/worker.test.ts`).
*   **Static Analysis & Linting**: none defined beyond typecheck; the owner runs `codegraph cycles` (import cycle check, AGENTS.md) before opening the PR.
*   **Test Coverage Requirement**: none configured; every behaviour in Technical Plan §1 to §4 has a test in target files item 12.
*   **E2E/Integration**: synthetic panel and report harnesses verified in Orca's browser before review; owner's live Orca check after the lead gates (Acceptance 5).

--------------------------------------------------------------------------------

### Additional Resources

*   [draft-conductor-plan-template.md](./draft-conductor-plan-template.md): the draft template whose Tasks, Acceptance and Gates layout this plan uses.
*   [conductor-rename.md](./conductor-rename.md): F1, which this builds on.
*   [draft-software-factory-concept.md](./draft-software-factory-concept.md) and `docs/designs/factory-polish-brief.md` §8: the factory Archive tab F12 builds later.
*   `M1F2-RunOutcomeArchive.review.md` and `M1F2-RunOutcomeArchive.resolve.md` (same folder): the EGM review and how each finding was resolved.

### Future Improvements

*   **Archive search and filters**: F12's Archive tab (search, outcome chips, date range, group by work item).
*   **Optional retention**: F15, Settings › Archive, could offer deleting old archived runs, off by default.
*   **Reopen or follow-up from an archived run**: the factory design's "Follow-up run" action.
*   **Project scope (PR #35, 0.8.3)**: History lists closed runs of the focused Orca project only. An archived row's project is worked out when the list is read: from the lead session, else by matching `projectPath` against Orca's current workspaces. A row whose lead record is missing and whose worktree was deleted gets no project, and appears only under All projects. Stamp `projectId` and `workspaceId` on the archive row when a run is archived (an index version bump) to close this.

--------------------------------------------------------------------------------

*Drafted and reviewed with EGM (Elephant Goldfish Model)*
