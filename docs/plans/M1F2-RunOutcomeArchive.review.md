# Consolidated review: M1F2 Run outcome, end time and archive

Target: `docs/plans/M1F2-RunOutcomeArchive.md` (FeatureRange 1–232, DetailedRange 233–415). Mode: consolidated, all rubrics. Date: 2026-12-08.

Verdict: not ready to build. 6 blockers, 16 majors, plus nits. 133 raw findings from 10 reviewer runs (stage 8 run twice, see Process notes).

Stage 8 (intermediate zoom-out) judged several critic fixes as over-engineering; the fixes below follow its simpler choices: a state sweep instead of a grace period or closing sub-state, `rename()` instead of sidecar/JSONL/gzip, one archive rule, a short Risks list instead of a template rewrite.

## Action items

| Id | Pri | Raw |
| --- | --- | --- |
| B1 | 🔴 | 8 |
| B2 | 🔴 | 9 |
| B3 | 🔴 | 3 |
| B4 | 🔴 | 8 |
| B5 | 🔴 | 4 |
| B6 | 🔴 | 3 |
| M1 | 🟡 | 7 |
| M2 | 🟡 | 2 |
| M3 | 🟡 | 6 |
| M4 | 🟡 | 4 |
| M5 | 🟡 | 4 |
| M6 | 🟡 | 2 |
| M7 | 🟡 | 2 |
| M8 | 🟡 | 1 |
| M9 | 🟡 | 1 |
| M10 | 🟡 | 2 |
| M11 | 🟡 | 1 |
| M12 | 🟡 | 1 |
| M13 | 🟡 | 1 |
| M14 | 🟡 | 2 |
| M15 | 🟡 | 1 |
| M16 | 🟡 | 0 |
| N | 🟢 | 61 |

### 🔴 B1

Problem: Lead-gone misses runs whose lead was ended by `workspace.removed` (`main.ts:108`) or before F2 shipped; the liveness loop skips leads with `endedAt` (`main.ts:181`), so Goal 2 fails.

Fix: On every liveness pass, end each active run whose lead session has `endedAt` (or no session) and no working member, reason `lead-gone`. Drop the after-mark hook; test both cases.

Raised by: zoom-out (s5), inventive-catalyst (s5), design (s7), structural (s7), zoom-out (s8), implementation-readiness (s9), codebase-details (s9), style (s9)

### 🔴 B2

Problem: `deriveOutcome` is ambiguous: an empty or all-dropped board reads `done`; delegation turns failed packets into `dropped` tasks (`collab.ts:536`); line 23 misstates member states (`MemberState` is `working|done|attention|failed`).

Fix: One ordered rule over `run.tasks` for both modes: counted = not dropped; done (≥1 counted, all done) → partial → failed (member failed or dropped result starts `failed:`) → cancelled (incl. empty). Truth-table tests.

Raised by: zoom-out (s5), comprehension (s6), design (s7), structural (s7), zoom-out (s8), implementation-readiness (s9), codebase-details (s9)

### 🔴 B3

Problem: Task 7 (and task 5's full `npm test`) give `fork-inventory.json`, `npm run build` and `dist/` to `builder-tests-docs`; `plan-build.team.json` reserves them for the lead. Header `Team: to be chosen at kickoff` contradicts line 323.

Fix: Move inventory, build, `dist/` and full gates to a lead-owned step; set the Team header to `plan-build.team.json`.

Raised by: implementation-readiness (s9), codebase-details (s9), style (s9)

### 🔴 B4

Problem: Open Questions 1–3 are still open while the body already decides them (24 h constant, read-only archive) or depends on them (member handling on lead-gone). Fails the zero-decision rule.

Fix: Decide all three: drop the 24 h wait (see M2), lead-gone waits for idle members (B1), archive read-only in F2 with the list of hidden controls.

Raised by: comprehension (s6), style (s7), zoom-out (s8), implementation-readiness (s9), style (s9)

### 🔴 B5

Problem: UI done-condition can't be met: `dev/build-harness.mjs` renders only the run report and sidebar, not the panel; no screenshot tool named; where `archive.tsx` mounts (panel tabs in `src/ui/panel.tsx`) is undecided.

Fix: Decide tab vs section, add `src/ui/panel.tsx`, add or extend a panel harness, name the screenshot tool and output paths.

Raised by: comprehension (s6), codebase-details (s9), style (s9)

### 🔴 B6

Problem: No Risks & Mitigations section (feature-spec standard): id → path validation in `readArchived`, unbounded disk, false lead-gone, archive failures.

Fix: Add a short Risks list (4–6 lines); validate run id format before building a path. Skip size display and folder permissions (stage 8).

Raised by: design (s7), structural (s7), zoom-out (s8)

### 🟡 M1

Problem: Archiving races `Store.mutate` (copy→index→delete outside the run queue); a late change can resurrect `runs/<id>.json` and be discarded. Index write/rebuild timing and serialisation undefined.

Fix: Move with `rename()` chained on the run's queue; load the index once in `load()`, rebuild only there, write through one queue. Drop duplicate repair and its test; reject sidecar/JSONL/gzip.

Raised by: zoom-out (s5), inventive-catalyst (s5), design (s7), zoom-out (s8), implementation-readiness (s9)

### 🟡 M2

Problem: Two archive triggers (24 h and past-80) add a constant, Open Question 1, a fallback and ambiguous wording, with no stated purpose.

Fix: Keep one rule: closed runs past the newest 80 (sorted `endedAt ?? updatedAt`) move to `archive/`.

Raised by: style (s7), style (s9)

### 🟡 M3

Problem: New `close` input `reason` duplicates the existing `note` (`collab.ts:1683`) and clashes with `endRun`'s end reason; validation and error text unspecified.

Fix: Require `note` when `outcome` is given, store as `outcomeNote`; name `endRun`'s field `endReason`; state schema, error text, `outcomeBy` on equal values, `updatedAt`.

Raised by: zoom-out (s5), structural (s7), style (s7), zoom-out (s8), codebase-details (s9), style (s9)

### 🟡 M4

Problem: "Option A" (chosen) vs "Alternative A" (rejected) clash; every rejection is "by author" with no link; line 32 gives no reason.

Fix: Name the chosen design; drop the attributions and keep the technical reasons.

Raised by: zoom-out (s5), design (s7), structural (s7), style (s7)

### 🟡 M5

Problem: `archivedRuns({ projectPath? })` filters on a field the summary row lacks; paging for "Load more after 50" unassigned; `members` type unclear; row carries fields F2 doesn't use.

Fix: Pick one filter key; keep only fields the F2 list uses; state client-side vs server paging.

Raised by: comprehension (s6), structural (s7), implementation-readiness (s9), codebase-details (s9)

### 🟡 M6

Problem: Opening an archived run: `openReport` needs `store.lead()` and `lead.path` (`api.ts:353`); `RunDetail` has no `archived` flag; hidden actions not listed.

Fix: Add `archived` to `RunDetail`; define behaviour when lead or path is gone; list hidden controls.

Raised by: implementation-readiness (s9), codebase-details (s9)

### 🟡 M7

Problem: Tasks 2 and 3 both edit `src/worker/main.ts` and both run after task 1.

Fix: Make task 3 run after task 2, or give the `main.ts` edits to one task.

Raised by: implementation-readiness (s9), codebase-details (s9)

### 🟡 M8

Problem: Test gaps: Acceptance 4 (Unknown), the 80-cap, `updatedAt` fallback, filter/order, archived `openReport`, delegation outcomes; Acceptance 3's crash method can't be done in Vitest.

Fix: Name each test case in item 12; restate Acceptance 3 as an arranged on-disk state.

Raised by: style (s9)

### 🟡 M9

Problem: `dev/fixtures.js` is generated and gitignored, yet listed as Modify and in the inventory; `make-fixtures.ts` never reads archived runs.

Fix: Edit only `dev/make-fixtures.ts` with synthetic outcome/override/archived fixtures.

Raised by: codebase-details (s9)

### 🟡 M10

Problem: Canvas and inventory targets are folders, not files; "canvas matches the harness" is not checkable.

Fix: Name each `.dc.html` page and `dist/` bundle; name the states to match.

Raised by: implementation-readiness (s9), codebase-details (s9)

### 🟡 M11

Problem: `prompt.ts` delegation rules have no close step to extend; only team step 7 mentions close.

Fix: Give the exact new text and its place for both rule lists.

Raised by: codebase-details (s9)

### 🟡 M12

Problem: Archive failures are swallowed by `.catch(() => undefined)` at `main.ts:187`.

Fix: Log through `orca.log`; the run stays safely in `runs/`.

Raised by: inventive-catalyst (s5)

### 🟡 M13

Problem: Header claims `conductor-plan v1`, but the plan uses different sections and that template is an unapproved concept.

Fix: Correct the template claim; don't restructure.

Raised by: structural (s7)

### 🟡 M14

Problem: Inaccurate claims: "within one liveness check" (≈ two, `main.ts:183`); "three hand-written updates" (two); "scans all on each lookup"; "stays active forever".

Fix: Calibrate each statement.

Raised by: style (s7), style (s9)

### 🟡 M15

Problem: Cites names as of `main` before F1, though the build runs after F1; unclear which identifiers change.

Fix: List F1 renames that affect this plan, or state only the state root changes.

Raised by: comprehension (s6)

### 🟡 M16

Problem: Insider terms undefined (lead session↔run, team vs delegation, dropped task, claims, F/M ids).

Fix: Add a four-term glossary and one-line roadmap id glosses.

Raised by: —

### 🟢 N

Problem: Nits: `canceled`/`cancelled` spelling note; `archiveEnded` signature; `derivedOutcome`/`outcomeBy` in views; "archive" word collision; rollback note (prune resumes); `Plan approval` header field; heading numbering; lifecycle diagram; F12 vs panel list; override after non-lead close as Non-Goal; reason length limit; status/CLI summary; "Why" pointers; codegraph/PR gate; 75 KB sample; index row size; `.inbox` convention; outcome colour tokens; alternatives for lead-gone handling and archive timing.

Fix: Apply as one cleanup pass.

Raised by: zoom-out (s5), inventive-catalyst (s5), comprehension (s6), design (s7), structural (s7), style (s7), zoom-out (s8), implementation-readiness (s9), codebase-details (s9), style (s9)

## Traceability matrix

Each raw finding, with its id, is in `docs/plans/M1F2-RunOutcomeArchive.review.jsonl` (field `consolidated`). Matching was done by keyword, so a few raw findings may sit under a neighbouring item.

| Item | Raw finding ids |
| --- | --- |
| B1 | zoom-out-s5-1, inventive-catalyst-s5-1, design-s7-1, structural-s7-5, zoom-out-s8-1, implementation-readiness-s9-4, codebase-details-s9-1, style-s9-5 |
| B2 | zoom-out-s5-2, zoom-out-s5-9, comprehension-s6-1, design-s7-2, structural-s7-7, zoom-out-s8-4, implementation-readiness-s9-1, implementation-readiness-s9-9, codebase-details-s9-12 |
| B3 | implementation-readiness-s9-2, codebase-details-s9-7, style-s9-2 |
| B4 | comprehension-s6-3, comprehension-s6-5, style-s7-4, zoom-out-s8-2, zoom-out-s8-9, implementation-readiness-s9-3, implementation-readiness-s9-6, style-s9-6 |
| B5 | comprehension-s6-7, codebase-details-s9-2, codebase-details-s9-3, style-s9-10 |
| B6 | design-s7-5, structural-s7-1, zoom-out-s8-6 |
| M1 | zoom-out-s5-3, inventive-catalyst-s5-2, inventive-catalyst-s5-4, design-s7-3, design-s7-6, zoom-out-s8-3, implementation-readiness-s9-5 |
| M2 | style-s7-6, style-s9-8 |
| M3 | zoom-out-s5-4, structural-s7-2, style-s7-2, zoom-out-s8-5, codebase-details-s9-11, style-s9-3 |
| M4 | zoom-out-s5-5, design-s7-7, structural-s7-3, style-s7-1 |
| M5 | comprehension-s6-2, structural-s7-6, implementation-readiness-s9-8, codebase-details-s9-4 |
| M6 | implementation-readiness-s9-7, codebase-details-s9-5 |
| M7 | implementation-readiness-s9-11, codebase-details-s9-6 |
| M8 | style-s9-7 |
| M9 | codebase-details-s9-8 |
| M10 | implementation-readiness-s9-10, codebase-details-s9-9 |
| M11 | codebase-details-s9-10 |
| M12 | inventive-catalyst-s5-6 |
| M13 | structural-s7-4 |
| M14 | style-s7-5, style-s9-1 |
| M15 | comprehension-s6-6 |
| M16 |  |
| N | zoom-out-s5-6, zoom-out-s5-7, zoom-out-s5-8, zoom-out-s5-10, inventive-catalyst-s5-3, inventive-catalyst-s5-5, inventive-catalyst-s5-7, inventive-catalyst-s5-8, comprehension-s6-4, comprehension-s6-8, comprehension-s6-9, comprehension-s6-10, comprehension-s6-11, comprehension-s6-12, comprehension-s6-13, comprehension-s6-14, design-s7-4, design-s7-8, design-s7-9, design-s7-10, design-s7-11, design-s7-12, structural-s7-8, structural-s7-9, structural-s7-10, structural-s7-11, style-s7-3, style-s7-7, style-s7-8, style-s7-9, style-s7-10, style-s7-11, style-s7-12, style-s7-13, style-s7-14, style-s7-15, zoom-out-s8-7, zoom-out-s8-8, zoom-out-s8-10, zoom-out-s8-11, zoom-out-s8-12, zoom-out-s8-13, implementation-readiness-s9-12, implementation-readiness-s9-13, implementation-readiness-s9-14, implementation-readiness-s9-15, codebase-details-s9-13, codebase-details-s9-14, codebase-details-s9-15, codebase-details-s9-16, style-s9-4, style-s9-9, style-s9-11, style-s9-12, style-s9-13, style-s9-14, style-s9-15, style-s9-16, style-s9-17, style-s9-18, style-s9-19 |

## Stage reports

Full reviewer text for every stage is in `docs/plans/M1F2-RunOutcomeArchive.review-state.json` under `stages`.

1. Stage 5, initial zoom-out: zoom-out and inventive catalyst (catalyst: false compromises found, not "No false compromise detected").
2. Stage 6, comprehension: paraphrases of both ranges plus findings.
3. Stage 7, critics: design, structural, style on 1–232.
4. Stage 8, intermediate zoom-out: re-run after stages 5–7.
5. Stage 9, implementation readiness: readiness, codebase details, style on 233–415.

## Process notes

1. The Agent tool launched every reviewer asynchronously, so stages 5, 6, 7 and 9 ran in parallel rather than in sequence. No remediation runs between stages in this mode, so only stage 8 depended on order; it was re-run once the stage 5–7 reports existed. The first stage 8 run is kept as `stages.8_early`.
2. The codebase-details reviewer could not read three baseline files (`draft-software-factory-concept.md`, `draft-conductor-plan-template.md`, `conductor-rename.md`). It states no stage 9 finding depends on them; this is unverified.
3. All reviewers ran on the inherited model (Opus 5.5) at session effort.
