Status: resolved (all PROPOSE FIX applied; M2 resolved as: drop the 24 h wait)

# Goldfish Annotated Review Report

**Target:** `docs/plans/M1F2-RunOutcomeArchive.md` (full file)

Source: consolidated items in `docs/plans/M1F2-RunOutcomeArchive.review.md` (raw findings in `.review.jsonl`). Resolved per consolidated item, not per raw finding.

Counts: 22 PROPOSE FIX, 1 ESCALATE, 1 CONTEST, 1 DECLINE.

## Prioritized Findings & AI Suggestions

### [Issue 1] B1 [`design, structural, zoom-out, catalyst, impl-readiness, codebase-details, style`] - Severity: Blocker
*   **Affected Scope:** lines 25–47, 138–140, 246–252
*   **Discrepancy Description:** Lead-gone misses leads ended by `workspace.removed` (`main.ts:108`) and leads already ended; the liveness loop only visits leads without `endedAt` (`main.ts:181`).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked in code: both lines exist as described. A state sweep covers every path with one rule, and waiting for idle members matches the refusal `closeTool` (`collab.ts:1691`) and `closeActive` (`collab.ts:461`) already apply, so the outcome is never frozen while work is in flight.
*   ***Proposed Edit:***
    *   Location: Problem §3 and Technical Plan §2.3, file items 2–3
    *   Change: Replace the hook with: "On every liveness pass, after the lead checks, `endOrphanedRuns()` ends each active run whose lead session has `endedAt` set or no longer exists and that has no working member, with end reason `lead-gone`. This covers the liveness timer, `workspace.removed` and leads ended before F2." Problem §3 lists `workspace.removed` as a fourth way a lead ends. Tests: lead ended by `workspace.removed`; lead already ended at start; lead gone with a member still working (run stays active until the member reports).

### [Issue 2] B2 [`comprehension, structural, design, catalyst, impl-readiness, zoom-out`] - Severity: Blocker
*   **Affected Scope:** lines 23, 34–38, 133
*   **Discrepancy Description:** Outcome rule: empty or all-dropped board reads `done`; delegation failures become `dropped` tasks (`collab.ts:536`); line 23 misstates member states.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: `finishMember` sets delegation tasks to `dropped` with result `failed: …`/`canceled: …`; `MemberState` is `working|done|attention|failed`.
*   ***Proposed Edit:***
    *   Location: "Who decides the outcome" items 1.1–1.4, line 23, §2.1
    *   Change: Counted tasks = tasks on `run.tasks` that are not dropped (both modes). Checked in order: `done` (≥1 counted, all done); `partial` (some done); `failed` (none done, and a member is `failed` or a dropped task's result starts with `failed:`); `cancelled` (everything else, including an empty board). A re-delegated task replaces the dropped one, so retry-then-done gives `done`. Line 23: members record `working`, `done`, `attention` or `failed`; `finishMember` receives `completed`, `failed` or `canceled`. Drop `batches[].taskIds` from §2.1. Tests: a truth table with these cases.

### [Issue 3] B3 [`impl-readiness, codebase-details, style, comprehension`] - Severity: Blocker
*   **Affected Scope:** lines 8, 315–323, 352–368
*   **Discrepancy Description:** Task 7 and task 5's full `npm test` give inventory, build and `dist/` to `builder-tests-docs`; `plan-build.team.json` reserves them for the lead.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: the team goal says the lead alone edits `fork-inventory.json` and runs the gates.
*   ***Proposed Edit:***
    *   Location: Header line 8; Tasks 5 and 7
    *   Change: Header: `Team: .agents/teams/plan-build.team.json`. Task 5 done-when: focused tests pass. Task 7 keeps canvas and README only. New step after review, owned by the lead: inventory entry, `npm run typecheck`, `npm test`, `npm run build` (regenerates `dist/`), harness builds, `node scripts/fork-inventory-check.mjs`.

### [Issue 4] B4 [`impl-readiness, comprehension, style, structural, zoom-out`] - Severity: Blocker
*   **Affected Scope:** lines 61–65, 141, 156, 288
*   **Discrepancy Description:** Open Questions are still open while the body decides them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Q2 is answered by B1, and Q3 by the body as already written. Q1 depends on M2 (escalated).
*   ***Proposed Edit:***
    *   Location: Open Questions
    *   Change: Replace with a "Decisions (settled 2026-12-08)" list: Q2, lead-gone waits for idle members and leaves terminals alone; Q3, archived runs are read-only in F2 (reopen is Future Improvements); Q1, per your answer on M2.

### [Issue 5] B5 [`codebase-details`] - Severity: Blocker
*   **Affected Scope:** lines 358–362, 279–283
*   **Discrepancy Description:** UI done-condition can't be met: `build-harness.mjs` doesn't render the panel; no screenshot tool; mount point for `archive.tsx` undecided (`panel.tsx` tabs `session|start|teams`).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked `panel.tsx:16`. `dev/build-teams-harness.mjs` already renders a panel tab.
*   ***Proposed Edit:***
    *   Location: Files item 8, Task 6, Verification
    *   Change: Archive is a fourth panel tab: add `src/ui/panel.tsx` (Modify) and the tab label in `strings.ts`. Extend `dev/build-teams-harness.mjs` to render the Archive tab and session rows from fixtures. Screenshots with headless Chrome `--screenshot` into `.inbox/<date>-M1F2/` (one per outcome chip, one Archive list).

### [Issue 6] B6 [`design, structural`] - Severity: Blocker
*   **Affected Scope:** lines 224–229
*   **Discrepancy Description:** No Risks & Mitigations section.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The standard requires it. Stage 8's short list is enough.
*   ***Proposed Edit:***
    *   Location: New section after NFRs
    *   Change: Five items: (1) `readArchived` validates the id format (`^R[0-9A-F]+$`-style, as created) before building a path; (2) disk grows ~75 KB per run without limit (accepted; F15 may add retention); (3) a false lead-gone closes a run: the same false signal already ends the lead session for good today, and B1 waits for idle members; (4) an archive failure leaves the run in `runs/`, logged through `orca.log`; (5) an index mismatch triggers one rebuild at load only.

### [Issue 7] M1 [`catalyst, design, impl-readiness, zoom-out ×2`] - Severity: Major
*   **Affected Scope:** lines 153–156, 226, 380
*   **Discrepancy Description:** Archiving races `Store.mutate`; copy, then delete needs duplicate repair; index load and writes are unserialised.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `runs/` and `archive/` share a parent, so `rename` is atomic. Chaining on the run's queue removes the race.
*   ***Proposed Edit:***
    *   Location: §3.3–3.5, NFR 1, Acceptance 3
    *   Change: Archive one run: chained on the run's mutate queue, `rename(runs/<id>.json, archive/<id>.json)`, then append its row to the in-memory index and write `index.json` through one queue; remove it from memory. The index is loaded once in `load()`; a mismatch with the folder triggers one rebuild there. `mutate` on an archived id logs and does nothing. Remove duplicate resolution. Catalyst's sidecar, JSONL and gzip: CONTEST (rebuild runs only at load after a mismatch).

### [Issue 8] M2 [`zoom-out ×2`] - Severity: Major
*   **Affected Scope:** lines 63, 89, 107, 153, 157, 227
*   **Discrepancy Description:** Two archive triggers (24 h and past-80); the 24 h wait has no stated purpose.
*   ***AI Suggestion:*** ESCALATE
*   ***Justification:*** The 24 h wait was in the Technical Plan you approved, so changing it is your call. Its only effect is that ended runs leave the session list after a day rather than when 80 closed runs pile up. Memory is bounded by the 80 rule either way.
*   ***Proposed Edit:***
    *   Location: §3.2, Open Question 1, CUJ 4
    *   Change: Recommended: drop the 24 h rule, keep one rule "closed runs past the newest 80 (sorted `endedAt ?? updatedAt`) move to the archive", and remove `ARCHIVE_AFTER_MS`. Alternative: keep 24 h and state its purpose (keeps the session list short).

### [Issue 9] M3 [`zoom-out ×2, impl-readiness, codebase-details, style ×2, comprehension`] - Severity: Major
*   **Affected Scope:** lines 39, 78, 114, 134, 138, 246
*   **Discrepancy Description:** New `reason` input duplicates the existing `note` (`collab.ts:1683`); `reason` also means the end reason.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked `closeTool` input schema.
*   ***Proposed Edit:***
    *   Location: §1, §2, CUJ 2, file item 2
    *   Change: `close` gains `outcome` only; `note` becomes required when `outcome` is given (`fail("Give a note saying why the outcome differs.")`) and is stored as `outcomeNote` (and posted to the board in team runs, as today). `endRun(run, { endReason, now, lead? })`; rename the end reason `closed` to `lead-closed`. Equal lead and derived values still record `outcomeBy: "lead"`. `endRun` sets `updatedAt`.

### [Issue 10] M4 [`structural, style, zoom-out, design`] - Severity: Major
*   **Affected Scope:** lines 32, 97, 186–220
*   **Discrepancy Description:** "Option A" vs "Alternative A" clash; "Rejected by author" with no link.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Text fix.
*   ***Proposed Edit:***
    *   Location: Storage decision, Alternatives
    *   Change: Storage decision: "Chosen: archive folder plus index." Alternatives keep letters; strip "Rejected by author:" and keep the reasons; line 32 becomes "Decision (2026-12-08):".

### [Issue 11] M5 [`comprehension, structural, impl-readiness, codebase-details, zoom-out`] - Severity: Major
*   **Affected Scope:** lines 152, 162, 282
*   **Discrepancy Description:** `archivedRuns({ projectPath? })` filters on a field the row lacks; paging and `members` type unclear; unused row fields.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Text check.
*   ***Proposed Edit:***
    *   Location: §3.1, §4.2, file item 8
    *   Change: Row: `{ id, title, mode, projectPath, projectName, createdAt, endedAt, endReason, outcome, tasks: { done, total } }`. `archivedRuns({ projectPath? }): ArchiveRow[]`, newest first, all rows; the panel pages 50 at a time on the client.

### [Issue 12] M6 [`impl-readiness, codebase-details, design`] - Severity: Major
*   **Affected Scope:** lines 162, 264–271, 288
*   **Discrepancy Description:** `openReport` needs `store.lead()` and `lead.path`; `RunDetail` has no archived flag; hidden actions unnamed.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Lead sessions are never deleted from the store; `lead.path` can be a removed worktree.
*   ***Proposed Edit:***
    *   Location: §4.2, file items 5–6, 9
    *   Change: `RunDetail.archived: boolean`. `openReport` on an archived run whose lead or `lead.path` is gone returns `fail("This run's workspace no longer exists.")`; test it. The read-only report hides Close, Send and Approve plan.

### [Issue 13] M7 [`all stage 9 reviewers, comprehension, zoom-out`] - Severity: Major
*   **Affected Scope:** lines 332–344
*   **Discrepancy Description:** Tasks 2 and 3 both edit `main.ts` in parallel.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid as stated.
*   ***Proposed Edit:***
    *   Location: Task 3
    *   Change: Task 3: After 2.

### [Issue 14] M8 [`codebase-details, style, impl-readiness`] - Severity: Major
*   **Affected Scope:** lines 303–307, 376–382
*   **Discrepancy Description:** Test gaps; Acceptance 3's crash test isn't doable in Vitest.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid as stated.
*   ***Proposed Edit:***
    *   Location: File item 12, Acceptance 3–4
    *   Change: Add named tests: pre-F2 file loads as Unknown; 80-cap order; `archivedRuns` filter and order; archived `openReport`; B1 and B2 cases. Acceptance 3: "an index row with no file, or a file with no row, is repaired at load".

### [Issue 15] M9 [`codebase-details`] - Severity: Major
*   **Affected Scope:** lines 297–301, 318, 361
*   **Discrepancy Description:** `dev/fixtures.js` is gitignored output.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked `dev/.gitignore`.
*   ***Proposed Edit:***
    *   Location: File item 10, Task 6
    *   Change: Edit only `dev/make-fixtures.ts` with synthetic runs per outcome, an override and archived rows; drop `fixtures.js`.

### [Issue 16] M10 [`impl-readiness, codebase-details, style`] - Severity: Major
*   **Affected Scope:** lines 309–313, 367–368
*   **Discrepancy Description:** Canvas and inventory targets are folders.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Canvas pages present: DesignSystem.dc.html, Factory.dc.html, Main.dc.html, PanelStart.dc.html, PanelTeams.dc.html, RoadmapFeatures.dc.html, RoadmapRisks.dc.html, RoadmapTimeline.dc.html, SidebarApprovals.dc.html, SidebarInbox.dc.html, SidebarOverview.dc.html, SidebarRuns.dc.html.
*   ***Proposed Edit:***
    *   Location: File item 13, Task 7
    *   Change: Name the pages to edit from the list above, and the `dist/` bundles (`dist/worker.mjs`, `dist/panel.html`, `dist/run-report.html`). "Matches" means the same outcome chips and Archive tab states.

### [Issue 17] M11 [`impl-readiness, codebase-details, style`] - Severity: Major
*   **Affected Scope:** lines 273–277
*   **Discrepancy Description:** Delegation rules have no close step to extend.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked: only team step 7 in `prompt.ts` mentions close.
*   ***Proposed Edit:***
    *   Location: File item 7
    *   Change: Team step 7 gains: "If the result does not meet the brief, pass `outcome` (partial, failed, cancelled) and a `note` saying why." Delegation rules gain the same sentence as a new last rule.

### [Issue 18] M12 [`catalyst`] - Severity: Major
*   **Affected Scope:** lines 153
*   **Discrepancy Description:** Archive failures are swallowed (`main.ts:187`).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid as stated.
*   ***Proposed Edit:***
    *   Location: File item 3
    *   Change: Replace `.catch(() => undefined)` with `.catch((error) => orca.log(`liveness: ${String(error)}`))`. Per-run back-off and a panel counter: DECLINE.

### [Issue 19] M13 [`structural`] - Severity: Major
*   **Affected Scope:** lines 6, 402
*   **Discrepancy Description:** The template claim doesn't match the layout.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid as stated.
*   ***Proposed Edit:***
    *   Location: Header, Additional Resources
    *   Change: "Layout: EGM design doc; Tasks, Acceptance and Gates follow conductor-plan v1."

### [Issue 20] M14 [`style, design, catalyst, zoom-out`] - Severity: Major
*   **Affected Scope:** lines 25, 47, 84, 97, 241
*   **Discrepancy Description:** Inaccurate claims: one liveness check, three hand-written updates, scans all on each lookup, active forever.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked `main.ts:183`.
*   ***Proposed Edit:***
    *   Location: Goal 2, CUJ 3, Storage decision, file item 1
    *   Change: "within about two liveness checks (about four minutes)"; "two hand-written updates and one path that never closes the run"; "several lookups (lead run, member run, active runs) scan every loaded run"; "stays active until that lead starts another run, which a dead terminal never does".

### [Issue 21] M15 [`comprehension`] - Severity: Major
*   **Affected Scope:** lines 21
*   **Discrepancy Description:** Names cited pre-F1.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Checked `conductor-rename.md`: F1 keeps `agent-team`, API method names and `.agents/` paths; it renames the public CLI and the state root, and touches `main.ts`, `store.ts`, `collab.ts` and `panel.tsx`.
*   ***Proposed Edit:***
    *   Location: Problem intro
    *   Change: Add that sentence, plus: "rebase file edits onto F1's versions of these files".

### [Issue 22] M16 [`comprehension`] - Severity: Major
*   **Affected Scope:** lines 15–140
*   **Discrepancy Description:** Insider terms undefined.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Only terms a builder needs.
*   ***Proposed Edit:***
    *   Location: After Overview
    *   Change: Short glossary: lead session (one per lead terminal; its active run found by `store.leadRun`), team vs delegation mode, dropped task, claims, F/M roadmap ids.

### [Issue 23] N1 [`various`] - Severity: Nit
*   **Affected Scope:** lines various
*   **Discrepancy Description:** `canceled`/`cancelled`; `archiveEnded` signature; `Plan approval` header; lifecycle diagram; F12 vs panel list; override after non-lead close; rollback note; `derivedOutcome` in views; "archive" word collision.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Cheap clarity fixes.
*   ***Proposed Edit:***
    *   Location: various
    *   Change: One sentence on the spelling; `archiveEnded(now)` everywhere; `Member plan approval: no`; diagram transition per M2; "F12's Archive tab replaces the panel list"; Non-Goal: no lead override after a replaced or lead-gone close; rollback: pre-F2 `prune(80)` resumes on `runs/` only; keep `derivedOutcome` in views (the hover shows it); note that `archiveMembers` on `close` means closing terminals.

### [Issue 24] N2 [`various`] - Severity: Nit
*   **Affected Scope:** lines various
*   **Discrepancy Description:** Reason length limit, colour tokens per outcome, codegraph/PR line, EGM acronym, `.inbox` convention, 75 KB sample, index row size, "Why" pointers, "file 12" wording, alternatives for lead-gone handling.
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** Low value for the build; the builder follows repo conventions.
*   ***Proposed Edit:***
    *   Location: —
    *   Change: —

### [Issue 25] C1 [`design, catalyst`] - Severity: Major
*   **Affected Scope:** lines —
*   **Discrepancy Description:** Grace period for lead-gone; closing sub-state; re-deriving the outcome; user-only folder permissions; archive size in the panel.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** B1's idle-member rule removes the frozen-outcome case. A false gone signal already ends the lead session for good today (`main.ts` never clears `endedAt`). `runs/` already holds the same data with the same permissions, so these are not new to F2.
*   ***Proposed Edit:***
    *   Location: —
    *   Change: No change beyond B1 and B6.

