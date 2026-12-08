Status: resolved (review loop stopped by the owner after round 4, accepted at cap; all findings applied except r2-15, contested; round 4 fixes not re-reviewed)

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

---

# Round 2

**Target:** `docs/plans/M1F3-RunsList.md` (Technical Plan to end, lines 90-393)
**Reviewers:** implementation_readiness (completed), codebase_details (completed) · Standard: implementation-readiness-standard
**Totals (deduplicated):** 0 Blocker, 7 Major, 12 Nit · 18 PROPOSE FIX, 1 CONTEST · not clean · churn: r2-1, r2-2 at the scope of r1-8

## Prioritized Findings & AI Suggestions

### [Issue 1] [`codebase_details`] - Severity: Major
*   **Affected Scope:** lines 252, 317-323 (Tasks 1-2)
*   **Discrepancy Description:** Task 1 builds archivedEntry/listRuns reading the widened ArchivedRunView fields that only Task 2 adds, so typecheck fails after Task 1 (r1-8's move caused it).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Merge Tasks 1 and 2 into one builder-core task (views.ts incl. the ArchivedRunView widening, runs-list.ts, run-counts.ts, store.ts); item 1 widens ArchivedRunView again; Done when typecheck passes. Churn on r1-8, settled by merging.

### [Issue 2] [`codebase_details (M), implementation_readiness (N)`] - Severity: Major
*   **Affected Scope:** lines 309-313, 332-336 (item 11, Task 3)
*   **Discrepancy Description:** The fixtures task checks nothing: dev/ is outside tsconfig include and esbuild doesn't typecheck; the stated reason is false.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Drop item 11 and Task 3: F3 has no UI and the harness does not show the new fields; F11/F12 add fixture fields when their views use them. builder-ui gets no task again; dev/make-fixtures.ts leaves item 10's list. Churn on r1-8.

### [Issue 3] [`codebase_details`] - Severity: Major
*   **Affected Scope:** lines 158 (§5), item 3, item 7
*   **Discrepancy Description:** §5 says archiving fires onChange, but F2's plan never promises it; archiveRun's rename and index queue bypass save()/updateIndex().
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Item 3: archiveRun calls this.onChange(id) after the index write; F3 adds the call if F2 lacks it. Item 7: test that archiving calls onChange with the id. §5 reworded.

### [Issue 4] [`implementation_readiness`] - Severity: Major
*   **Affected Scope:** lines 276, 294 (items 5, 8)
*   **Discrepancy Description:** The bad --limit CLI test can't fail: the harness runs() stub never validates; string-to-number rule unstated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Item 5: limit: Number(text(flags.limit)) passed unchanged. Item 8: client test checks a stub that throws new Error("x") gives isError with text x; limit validation stays in runs-list.test.ts.

### [Issue 5] [`implementation_readiness (M), codebase_details (N)`] - Severity: Major
*   **Affected Scope:** lines 258, 264
*   **Discrepancy Description:** Import cycle: store.ts imports runCounts from runs-list.ts, which imports LeadSession from store.ts.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Put runCounts in new pure module src/shared/run-counts.ts (imports only Run); store.ts and runs-list.ts import it; add to item 2, Task 1 files, item 10.

### [Issue 6] [`implementation_readiness (M), codebase_details (N)`] - Severity: Major
*   **Affected Scope:** lines 140-141 (§2), item 2, item 6
*   **Discrepancy Description:** Cursor skip method, encoding and decode validation are ambiguous; id-based slicing breaks when the cursor entry leaves the set.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Key comparison with plain < on createdAt then id (no localeCompare); cursor need not match an entry; base64url via Buffer; decode requires non-empty string createdAt and id. Test: cursor entry archived between calls under scope live.

### [Issue 7] [`implementation_readiness (M), codebase_details (N)`] - Severity: Major
*   **Affected Scope:** lines 276 (item 5), 294
*   **Discrepancy Description:** Age format misquotes the panel's ago (no day unit, i18n); thresholds, rounding and spacing open while tests assert exact text.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** age(at, now): s = max(0, round((now - Date.parse(at))/1000)); <60 → `${s}s`; <3600 → `${round(s/60)}min`; <48h → `${round(s/3600)}h`; else `${round(s/86400)}d`; now from deps.now ?? Date.now. Item 8 asserts one sample line with fixed now.

### [Issue 8] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 294
*   **Discrepancy Description:** --project relative path test needs a chosen cwd; harness run() hard-codes cwd "/"; /tmp is /private/tmp on macOS.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** run() gains optional cwd; test uses mkdtemp + realpathSync, creates sub, expects join(realpathSync(dir), "sub").

### [Issue 9] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 276, 153, data-flow diagram
*   **Discrepancy Description:** CLI path into listRuns implied; ClientDeps only gives api.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Item 5: builds a RunListQuery and calls await api.runs(query); catches Error → fail(message). Diagram: listRuns feeds the API, the API feeds the CLI.

### [Issue 10] [`codebase_details, implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 276
*   **Discrepancy Description:** Flag-to-query conversion unstated (outcome split, blank values); More: line repeats --project raw or resolved?
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** outcome split on ',' trimmed, empties dropped; a valued flag that is true or blank fails with `--<flag> needs a value.`; More: repeats --project as the resolved absolute path.

### [Issue 11] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 258
*   **Discrepancy Description:** lead matching skips ids that appear only on live runs with no lead session.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Match against ids in leads, liveRuns[].leadAgentId and archived rows.

### [Issue 12] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 138, 146, 264
*   **Discrepancy Description:** "as the panel does" is false: the panel re-reads the team file; the list uses the session's stored copy.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Say team comes from the session's stored team copy (no file read, listRuns stays pure) and can differ from the panel after the team file changes.

### [Issue 13] [`codebase_details, implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 223, 224, 258
*   **Discrepancy Description:** Perf says a few thousand objects vs §2's 10,000; rollback relies on unstated F2 behaviour; ambiguous ellipsis in the ambiguous-lead message.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Perf: one filter and sort over every live run and archive row (a few ms at 10,000). Rollback: depends on F2's reader treating a non-array index as unreadable; Task 1 checks this in F2's merged code first. Message: list 5 ids, then `and N more`.

### [Issue 14] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 294
*   **Discrepancy Description:** worker.test.ts has no API object; closing runs not described.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Build the API as tests/json.test.ts:79 does (createApi with OrcaAdapter over the fake); close with store.mutate(id, run => endRun(run, { endReason: "lead-closed", now })), then store.archiveRun(id).

### [Issue 15] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 306 (item 10)
*   **Discrepancy Description:** "change lines" don't exist in the inventory; risks not given.
*   ***AI Suggestion:*** CONTEST
*   ***Justification / Proposed Edit:*** change lines exist: AGENTS.md (Fork Inventory) requires a `change` line for modified files, and fork-inventory.json entries carry it (e.g. .gitignore: "appended lines…"). Risk values are defined in the inventory's fields block; the lead picks them at Task 7 as for every prior entry.

### [Issue 16] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 140
*   **Discrepancy Description:** De-duplication with scope archived is unclear.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** De-dup always uses liveRuns ids, whatever the scope; with scope archived a run still in memory is left out. Test case added.

### [Issue 17] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 258, 270
*   **Discrepancy Description:** Frame API input shape unchecked (outcome as a string, empty lead/projectPath).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Non-array outcome fails with `outcome must be a list.`; empty lead or projectPath means no filter (the CLI's own needs-a-value check covers the CLI).

### [Issue 18] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 276
*   **Discrepancy Description:** CLIENT_HELP wording not given.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** Give the help line: `runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]` — Runs of every lead, newest first.

### [Issue 19] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 138 vs 140
*   **Discrepancy Description:** Lead lookup described as store.lead() in §2.1 but listRuns is pure with a leads array.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification / Proposed Edit:*** listRuns builds Map(leads by terminalId) and passes map.get(run.leadAgentId) to runEntry.

---

# Round 3

**Target:** lines 90-375 · Reviewers: implementation_readiness (completed), codebase_details (completed)
**Totals (deduplicated):** 0 Blocker, 4 Major, 11 Nit · all PROPOSE FIX · not clean · churn: r3-1, r3-2 at round 2 fixes

### [Issue 1] [`codebase_details, implementation_readiness`] - Severity: Major
*   **Affected Scope:** lines 276, 294
*   **Discrepancy Description:** With no --limit, Number(text(undefined)) is NaN, so a plain `runs` fails every time (gap in r2-4's fix).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Only a given flag sets its query key; absent --limit leaves limit out (default 50). Client test: `runs` with no flags records `{}`.

### [Issue 2] [`codebase_details (M), implementation_readiness (N)`] - Severity: Major
*   **Affected Scope:** lines 294
*   **Discrepancy Description:** worker.test API setup wraps `fake` (already a FakeOrca extends OrcaAdapter) in another OrcaAdapter; `as never` hides it (error in r2-14's fix).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Use `createApi({ adapter: fake, store, ... } as never)`; note fake is already an OrcaAdapter.

### [Issue 3] [`codebase_details`] - Severity: Major
*   **Affected Scope:** lines 102, 146, 264, item 7
*   **Discrepancy Description:** Archived rows' projectPath/projectName have no fixed source; if F2 uses the project's main path, live and archived scopes filter differently.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Builder sets projectPath = lead?.path ?? null and projectName = lead?.projectName ?? null (same as runEntry); both become string | null. Item 7 test: an archived row's projectPath equals its lead's path.

### [Issue 4] [`codebase_details`] - Severity: Major
*   **Affected Scope:** lines 224, Task 1
*   **Discrepancy Description:** Rollback has no design if F2's reader would accept the {version, rows} object (zero-decision rule).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Keep the recorded decision (version 2 in the same index file). Task 1 checks F2's reader: if it rejects the object, rollback needs nothing; if it would accept it, the rollback step is to delete archive/index.json before starting the older build (F2 rebuilds a missing index). NFR states both cases.

### [Issue 5] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 129, 140
*   **Discrepancy Description:** `total` before or after the cursor is ambiguous.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** total counts entries matching scope and filters, before the cursor and limit are applied.

### [Issue 6] [`codebase_details, implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 247-307, 146, 258
*   **Discrepancy Description:** run-counts.ts has no Target Files entry and runCounts has no signature.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Item 2 covers both created files; give runCounts(run: Run): { tasks: { done, total }, members: { total, working, attention, failed } } with the counting rules.

### [Issue 7] [`codebase_details, implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 294
*   **Discrepancy Description:** Harness has no settable now; run(command, ...args) can't take an optional cwd.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** harness() options gain now?: number and page?: RunListPage; add runIn(cwd, command, ...args); age case: now 2026-12-08T12:00:00Z, createdAt 11:58:00Z → `2min`.

### [Issue 8] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 276
*   **Discrepancy Description:** Math.round gives 60min and 48h at the edges.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Math.floor at each step.

### [Issue 9] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 258
*   **Discrepancy Description:** Only outcome is type-checked for frame input.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Non-string lead, projectPath, cursor, status, scope or outcome item fails with `<field> must be text.`; cases in item 6.

### [Issue 10] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 141, 282
*   **Discrepancy Description:** Buffer base64url decoding doesn't throw; 'bad base64url' test input unclear.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Rejection comes from JSON.parse and the shape check; test input `!!!`.

### [Issue 11] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 276
*   **Discrepancy Description:** Help usage too long to align.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Usage on its own line, description on the next indented to the description column, as the wait continuation does.

### [Issue 12] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 130, 140
*   **Discrepancy Description:** When nextCursor is set is undefined.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** nextCursor = encodeCursor(last of page) when more than limit entries remain after the cursor filter, else null; test: 100 entries at limit 50 → second page nextCursor null.

### [Issue 13] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 288, Task 1
*   **Discrepancy Description:** F2's archive tests may read index.json as an array or build old ArchivedRunView literals, breaking typecheck in Task 1.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Item 7 updates F2's assertions to read .rows and fills new fields in literals; Task 1 reports typecheck failures confined to tests/archive.test.ts to the lead, Task 3 fixes them.

### [Issue 14] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 146, 252
*   **Discrepancy Description:** Widened ArchivedRunView given as names only.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add its TypeScript to §1: status: "closed"; leadAgentId: string; team: string | null; outcomeBy; updatedAt; members; projectPath/projectName string | null.

### [Issue 15] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 147, Task 1
*   **Discrepancy Description:** Reader of a v2 index must use .rows; codegraph impact required by AGENTS.md before changing Store.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** §3.2: for a version 2 index F2's reader and id check use parsed.rows. Task 1 Detail: run codegraph impact Store and ArchivedRunView first; report callers outside the listed files.

### Round 3 additions from AGY's parallel review

*   r3-16 (Nit): default `query: RunListQuery = {}` on `listRuns` and `api.runs`. Applied.
*   r3-17 (Nit): `archiveRun` fires `onChange` after the run leaves memory. Applied.
*   AGY's other three items duplicated r3-2, r3-6 and r3-7; its harness-options form was used for r3-7.

---

# Round 4

**Target:** lines 90-391 · Reviewers: implementation_readiness (completed), codebase_details (completed)
**Totals (deduplicated):** 0 Blocker, 1 Major, 9 Nit · all PROPOSE FIX · not clean (one Major, raised by both)

### [Issue 1] [`codebase_details, implementation_readiness`] - Severity: Major
*   **Affected Scope:** lines 333-334, 346
*   **Discrepancy Description:** Task 1 must pass typecheck but its widening breaks F2's ArchivedRunView literals and index.json reads in tests/archive.test.ts until task 3 (gap in r3-13's fix).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Task 1 also owns the mechanical F2 test updates: add tests/archive.test.ts to its Files; Done when adds that F2's literals gain the new fields, its index.json reads use .rows, and npm test -- tests/archive.test.ts passes. Drop the 'task 3 fixes it' sentence; task 3 adds only the new cases.

### [Issue 2] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 310
*   **Discrepancy Description:** No harness hook makes the runs stub throw.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** harness() option runsError?: Error; the stub throws it when set, else records the query and returns page.

### [Issue 3] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 137-140
*   **Discrepancy Description:** §1 block lists projectPath/projectName as F3 additions; F2's row already has them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Comment lists them among F2's fields; block keeps only their widened type string | null, with a note that F3 fills them from the lead.

### [Issue 4] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 292
*   **Discrepancy Description:** resolve is not imported in client.ts.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Add import { resolve } from "node:path".

### [Issue 5] [`codebase_details`] - Severity: Nit
*   **Affected Scope:** lines 156, 274
*   **Discrepancy Description:** Whether an outcome filter can match an active run is unstated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** A non-empty outcome filter matches only closed entries; test: unknown excludes an active run.

### [Issue 6] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 292
*   **Discrepancy Description:** More: line echo of --outcome unspecified.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** --outcome echoed as the parsed list joined with ','; others as text(flag); one exact More: string in the client test.

### [Issue 7] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 274, 298
*   **Discrepancy Description:** Order of ids in the ambiguous-lead message unspecified.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Ids de-duplicated across sources and sorted ascending by plain string comparison.

### [Issue 8] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 310
*   **Discrepancy Description:** Where the test reads recorded queries is unstated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** harness() returns queries: RunListQuery[] beside run, started, sent.

### [Issue 9] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 168, 286
*   **Discrepancy Description:** §4.1 signature reads synchronous; item 4 is async.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** §4.1: runs: async (query = {}): Promise<RunListPage>, awaiting store.load().

### [Issue 10] [`implementation_readiness`] - Severity: Nit
*   **Affected Scope:** lines 334, 240
*   **Discrepancy Description:** Who records Task 1's F2 reader finding is unstated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Task 1 reports whether F2's reader rejects {version, rows}; the lead records the matching rollback step in the PR description.
