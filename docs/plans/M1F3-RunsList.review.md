Status: resolved (auto accept, 2026-12-08: all 16 PROPOSE FIX edits applied; edits also carried into Technical Plan §1-§4 and the rollback NFR for consistency)

# Goldfish Annotated Review Report

**Target:** `docs/plans/M1F3-RunsList.md` (Detailed Implementation Plan to end, lines 243-381)
**Round:** 1 · Reviewers: implementation_readiness (completed), codebase_details (completed) · Standard: implementation-readiness-standard
**Totals (deduplicated):** 3 Blocker, 8 Major, 5 Nit · all PROPOSE FIX, none contested

## Prioritized Findings & AI Suggestions

### [Issue 1] [`implementation_readiness, codebase_details`] - Severity: Blocker
*   **Affected Scope:** Detailed Implementation item 5 (line 276); Task 3
*   **Discrepancy Description:** New CLI flags won't take values: parseArgs only reads a value for flags in VALUED (team, preset, mode, language, worktree, timeout).
*   **Rationale:** `runs --scope all --outcome failed` parses as flags.scope=true plus stray words; CUJ 3 and Acceptance 5 fail.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified: src/worker/client.ts:29.
*   ***Proposed Edit:*** Item 5: add scope, status, outcome, lead, project, limit, cursor to VALUED.

### [Issue 2] [`implementation_readiness, codebase_details`] - Severity: Blocker
*   **Affected Scope:** Item 3 (line 264); NFR rollback (line 224)
*   **Discrepancy Description:** Version 2 on-disk shape of archive/index.json is undefined; F2 never says if it is an array or object.
*   **Rationale:** Persisted-format decision left to the builder; rebuild trigger and rollback claim depend on it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Define `{ "version": 2, "rows": [ArchivedRunView...] }`; load() rebuilds when the top level is not an object with version === 2. Rollback: F2's reader finds an unknown shape, treats it as unreadable and rebuilds through its own path; NFR text updated.

### [Issue 3] [`codebase_details (B), implementation_readiness (M)`] - Severity: Blocker
*   **Affected Scope:** Item 5 --lead (line 276)
*   **Discrepancy Description:** --lead uses pickLead over api.state().leads, which keeps only the newest 40 leads and builds full lead views (Orca calls); matches by includes(), not prefix.
*   **Rationale:** Old ended leads, whose runs are archived, can't be resolved; every call pays full panel-state cost.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified: api.ts:203 slice(0, 40).
*   ***Proposed Edit:*** Query field `lead` (id or prefix) resolved inside listRuns against every lead id in store.leads() and archive rows: exact id wins, else a unique prefix; none → `No lead matches "x".`; several → `"x" matches N leads: id1, id2, … (first 5).` No --lead means no lead filter.

### [Issue 4] [`implementation_readiness`] - Severity: Major
*   **Affected Scope:** Item 2 (line 258)
*   **Discrepancy Description:** A run being archived is briefly in both allRuns() and the archive rows, so scope all can return it twice.
*   **Rationale:** Duplicates and a wrong total.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid given F2's archiveRun order.
*   ***Proposed Edit:*** listRuns de-duplicates by id, the live entry wins; test with the same id in both inputs.

### [Issue 5] [`implementation_readiness, codebase_details`] - Severity: Major
*   **Affected Scope:** Item 2 / item 5 (lines 258, 276)
*   **Discrepancy Description:** No validation for status, outcome, lead, project; uncaught Error from listRuns reaches serveShim as `Error: …` text.
*   **Rationale:** Error handling left to the builder; --json prints ok:false with text only.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** State messages: `Unknown status "x": use active or closed.`, `Unknown outcome "x": use done, partial, failed, cancelled or unknown.`; empty outcome list = no filter; empty lead/project string = error `--lead needs a value.` etc. The runs case catches the Error and returns fail(message).

### [Issue 6] [`implementation_readiness, codebase_details`] - Severity: Major
*   **Affected Scope:** Item 5 --project (lines 276, 294)
*   **Discrepancy Description:** "Resolved to an absolute path" has no base; worker cwd isn't the caller's; no realpath/~/trailing-slash rule though the match is exact.
*   **Rationale:** --project ~/code/app or a trailing slash silently matches nothing.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified placeOf uses normalized(realOr(expand())).
*   ***Proposed Edit:*** Resolve as normalized(realOr(resolve(request.cwd, expand(p)))), the same helpers as placeOf; test expects the resolved real path.

### [Issue 7] [`implementation_readiness, codebase_details`] - Severity: Major
*   **Affected Scope:** Item 5 text output (line 276)
*   **Discrepancy Description:** Age format, null outcome, null team/project, and the More: line's flags and quoting are unspecified; More: hardcodes orca-conductor.
*   **Rationale:** Builder and test author must guess the same way.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Exact template: `<id>  <outcome|active|unknown>  <title> · <team|-> · <projectName|-> · <age>`; age from endedAt ?? createdAt in the existing `ago` style (s/min/h/d, whole units) via a new helper in client.ts; More line: `More: ${CLIENT_BIN} runs` + the given valued flags in fixed order (scope,status,outcome,lead,project,limit) each value quoted with JSON.stringify when it holds a space, + `--cursor <c>`.

### [Issue 8] [`implementation_readiness, codebase_details`] - Severity: Major
*   **Affected Scope:** Tasks 1-2 (lines 313-324); item 1
*   **Discrepancy Description:** Task 1 widens ArchivedRunView before store.ts and tests fill it, so typecheck fails between tasks; dev/make-fixtures.ts (F2) builds archived rows and isn't in the file list.
*   **Rationale:** Phases must leave the code buildable; file boundary incomplete.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Move the ArchivedRunView widening into Task 2 with store.ts; add a builder-ui task for dev/make-fixtures.ts (fill the new fields) after Task 2.

### [Issue 9] [`codebase_details`] - Severity: Major
*   **Affected Scope:** Item 5 --json (lines 276, 294)
*   **Discrepancy Description:** --json never reaches handleClient: src/cli/orca-ensemble.ts strips it and prints { ok, ...data }.
*   **Rationale:** Plan misdescribes the mechanism; test can't pass --json.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified: orca-ensemble.ts:88-128.
*   ***Proposed Edit:*** Drop --json from the case's flags; the ok() data argument is the RunListPage, so the CLI prints { ok, entries, total, nextCursor }; the client test asserts on response.data.

### [Issue 10] [`codebase_details`] - Severity: Major
*   **Affected Scope:** Item 3 team (line 264); item 2
*   **Discrepancy Description:** teamTitle(lead.team) without the file falls back to "team" for unnamed file teams; the panel passes the file.
*   **Rationale:** Archived rows keep a wrong title forever.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Verified: team.ts:150.
*   ***Proposed Edit:*** Use teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined) in both runEntry and the archive row builder.

### [Issue 11] [`codebase_details, implementation_readiness (nit)`] - Severity: Major
*   **Affected Scope:** Item 8 (line 294)
*   **Discrepancy Description:** client.test harness() has no runs stub; worker test doesn't say how to make archived runs or an ended lead.
*   **Rationale:** Test setup left to the builder.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** harness() gains runs(query) that records the query and returns a fixed two-entry page with nextCursor "c1"; worker tests close runs, then call store.archiveRun(id) (F2) directly; an ended lead via store.patchLead(id, { endedAt }).

### [Issue 12] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** Items 2-3
*   **Discrepancy Description:** Member/task counts computed in two places.
*   **Rationale:** Copies can drift.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Cheap and worth it.
*   ***Proposed Edit:*** Export runCounts(run) from runs-list.ts; store.ts imports it.

### [Issue 13] [`implementation_readiness, codebase_details`] - Severity: Nit
*   **Affected Scope:** Item 10 (line 306)
*   **Discrepancy Description:** dist/worker.mjs lacks a change line; how to record tests/archive.test.ts (added by F2) is unsaid.
*   **Rationale:** Lead in Task 7 guesses.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Add dist/worker.mjs to the change-line list; tests/archive.test.ts stays under F2's entry and F3's notes name it.

### [Issue 14] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** Item 3 / item 4 (lines 252, 270)
*   **Discrepancy Description:** Widening ArchivedRunView changes what F2's archivedRuns returns, contradicting "unchanged"; F2 already has store archivedRuns(), so archivedRows() may be redundant.
*   **Rationale:** Inaccurate claim; possible duplicate accessor.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Say archivedRuns returns the widened rows (additive only); drop archivedRows() and use F2's store.archivedRuns().

### [Issue 15] [`implementation_readiness, codebase_details`] - Severity: Nit
*   **Affected Scope:** Item 4 (line 270)
*   **Discrepancy Description:** "after await store.load()" is ambiguous.
*   **Rationale:** Minor.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** Write the handler body: `runs: async (query) => { await store.load(); return listRuns(...); }`.

### [Issue 16] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** Item 3 (line 264)
*   **Discrepancy Description:** The rebuild needs lead sessions for team; load order not stated.
*   **Rationale:** Rebuild could run before leads load.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:*** State the archive rebuild runs after the lead index is read in load().
