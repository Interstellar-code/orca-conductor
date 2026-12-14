# Batch E: owner actions refused outside the sidebar panel (#185)
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/bug-fix.team.json

## Goal

G1: The owner can run every owner action (confirm brief, approve, send back, retry, take over, answer, route, undo, plan grants) from the Conductor sidebar panel, and no other Conductor frame offers an owner button that is then refused.
G2: Each owner-action refusal names its real cause (wrong frame, not the owner, stale card, invalid request, rate limited) instead of the single "requires owner verification" text.
G3: Refused read-only owner calls (`pendingGrants`, `boardGrantStatus`) write no audit file, and the caller behind the 2026-12-12 audit flood is identified and fixed or reported.
G4: Owner authority is not widened: only the sidebar panel (`surface: "panel"`, `contributionId: "dashboard"`) and the existing owner-terminal code flow can perform owner actions.

## Requirements

1. Reproduce first: before changing behaviour, find every caller that reaches `OwnerRegistry` panel handlers and fails `fromPanel(context)` in `src/worker/approval-grants.ts`, and record each (frame `surface`, `contributionId`, handler name) in the final report. Known: the Factory Board Approvals tab (`src/ui/board/approvals/index.tsx`, `surface: "editor"`, `contributionId: "factory-board"`) mounts the shared `src/ui/panel/approval-actions.tsx` and `src/ui/panel/grant-card.tsx`. The 2026-12-12 flood (17,208 refusal audits) predates the board, so at least one other caller exists.
2. Add a worker diagnostic: a refused frame call logs `owner action refused outside the panel: <handler> surface=<surface> contributionId=<id>` through the registry's injected `log`, at most once per minute per distinct (handler, surface, contributionId), never including the input payload.
3. Add error code `GRANT_WRONG_SURFACE` to `approvalErrors` in `src/shared/approvals.ts` with message "Owner actions work in the Conductor sidebar panel. Open it from the Conductor icon in Orca's sidebar." Every `fromPanel` refusal in `registerPanels` uses it.
4. Change the `GRANT_FORBIDDEN` message to "Only the owner can do this." (no mention of the panel). Keep it for: OS user unavailable in `execute()`, raw gate actions via CLI, unknown handler or panel-only handler via CLI, `ApprovalActionRefused` code `not-owner`.
5. `ApprovalActionRefused` codes `unsupported` and `note-required`, and schema failures in `prepare()`/`prepareQueue()`, return `APPROVAL_SCOPE_MISMATCH` with the refusal's own message instead of `GRANT_FORBIDDEN`; a stale card keeps "The card changed. Review it again." wording via the existing `stale` path.
6. `pendingGrants` refused from a non-panel frame returns `[]` and writes no audit row; `boardGrantStatus` already returns `null` without audit and must stay so. All mutating owner actions still audit every refusal.
7. Shared parts take an explicit capability from their host frame: `ApprovalActions` and the grant card accept `ownerControls: "owner" | "view"`. The sidebar panel passes `"owner"` (today's behaviour). The Factory Board Approvals tab passes `"view"`: cards render without action buttons, with one "Open in the Conductor panel" button per card that opens the `dashboard` panel through the frame API already used for panel opening; the grant card and its `pendingGrants` polling are not mounted.
8. UI copy goes in `src/ui/strings.ts`; the CLI shows the new messages unchanged.

## Decisions

1. Owner authority stays sidebar-panel only; `factory-board` is not added as an owner frame (separate security decision, #120 and M2F7.5 Gate 8). (applies to: 2, 4)
2. The board shows approvals view-only rather than hiding them, so the owner still sees what waits on them there. (applies to: 4)
3. If Task 1 finds a refusing caller whose fix is more than a small change in the files listed, report it with evidence instead of widening scope. (applies to: 1)

## Design

### Root cause and fix (applies to: 1, 2, 3, 4)
Design doc: docs/plans/2026-12-14-batch-e-owner-frame-design.md (approved 2026-12-14). Evidence: approval APR-806c8c8e (2026-12-13T23:01Z) was granted from the sidebar panel with `principal.via: "panel"`, so the sidebar panel passes `fromPanel`. Refusals come from frames that are not the sidebar panel but mount owner parts.

## Constraints

1. Build on latest `origin/main` (v0.12.0 or later). Record the base commit in the report.
2. No change to approval record format, MAC, lockout, code-challenge flow, `CONDUCTOR_PANEL_CONTRIBUTION_ID`, or the set of frames allowed to perform owner actions.
3. Do not delete, move or rewrite existing files under `~/.orca-conductor/` (audit retention is #118, an owner decision).
4. Tests use fake Orca contexts and temporary storage, per AGENTS.md; no live Orca needed for tests.
5. Stop before any push, PR, GitHub write or live Orca action and report for Rohit's go. Never `git checkout` or `git stash` to undo work.
6. Every new UI state ships with harness data in `dev/board-fixtures.ts` / `dev/fake-board-orca.js` and a Playwright test; screenshots are refreshed on the Mac only.

## Risks

K1 — Changing error codes breaks a caller or test that matches `GRANT_FORBIDDEN` for a refusal that now returns `GRANT_WRONG_SURFACE` or `APPROVAL_SCOPE_MISMATCH` — level 2 — guard: rg for GRANT_FORBIDDEN across src and tests and update each match deliberately — task 2
K2 — The unknown 2026-12-12 caller is not reproducible from source alone — level 2 — guard: report the candidates with evidence instead of guessing a fix — task 1

## Open Questions

none

## Tasks

### 1. Find and log the refusing callers
- Role: fixer
- After: none
- Files: src/worker/approval-grants.ts, tests/approval-grants.test.ts
- Done when: `npx vitest run tests/approval-grants.test.ts` passes, including new tests that a fake `factory-board` editor context calling `confirmBriefCard` and `pendingGrants` is refused and logs one diagnostic line per minute per shape; the report lists every refusing caller found with file:line.
- Detail: Implement Requirement 2 (rate-limited diagnostic, no payload). Trace callers of `callOwner` in `src/ui` and every frame that mounts `approval-actions.tsx` or `grant-card.tsx` (`src/ui/board/approvals/index.tsx`, `src/ui/panel/approvals.tsx`, `src/ui/panel/pinned-run.tsx`, `src/ui/panel/staged-shell.tsx`), plus non-frame callers of `refuseDirect`, `request` and `redeem`. For the pre-board 2026-12-12 flood, check which refusals write `audit-*.json` (`refusal()` with `audit = true`) and which caller could repeat on a timer. Report candidates with evidence; do not guess a fix (Decision 3).

### 2. Honest refusal codes and messages
- Role: fixer
- After: 1
- Files: src/shared/approvals.ts, src/worker/approval-grants.ts, src/worker/approval-actions.ts, tests/approval-grants.test.ts, tests/approval-boundary.test.ts
- Done when: `npx vitest run tests/approval-grants.test.ts tests/approval-boundary.test.ts tests/approvals.test.ts` passes with tests asserting: a non-panel frame gets `GRANT_WRONG_SURFACE`; an unavailable OS user gets `GRANT_FORBIDDEN` "Only the owner can do this."; an invalid queue request gets `APPROVAL_SCOPE_MISMATCH` with its own message; a stale brief gets the stale message; a refused `pendingGrants` returns `[]` and writes no audit file while a refused `approveCard` still writes one.
- Detail: Implement Requirements 3, 4, 5 and 6 in `approvalErrors`, `registerPanels`, `refusal()`, `prepare()` and `prepareQueue()`. `src/worker/approval-actions.ts` maps `GRANT_FORBIDDEN` to `not-owner`; add the matching mapping for `GRANT_WRONG_SURFACE` so card results stay typed. Run `rg -n GRANT_FORBIDDEN src tests` and update each match on purpose (Risk K1).

### 3. View-only approvals on the Factory Board
- Role: fixer
- After: 2
- Files: src/ui/panel/approval-actions.tsx, src/ui/panel/grant-card.tsx, src/ui/panel/approvals.tsx, src/ui/board/approvals/index.tsx, src/ui/strings.ts, dev/board-fixtures.ts, dev/fake-board-orca.js, tests/ui/board-approvals-view.pw.ts
- Screens: Factory.dc.html (Factory · Approvals tab) — loaded state with a brief card and a gate card in view mode, and empty state
- Done when: `npm run build && node dev/build-board-harness.mjs && npx playwright test tests/ui/board-approvals-view.pw.ts` passes, asserting the board Approvals tab shows no Confirm/Approve/Send back buttons, shows "Open in the Conductor panel" per card, and the fake Orca records zero `pendingGrants` and zero owner-action calls; existing `tests/ui/approvals.pw.ts` and `tests/ui/approval-grant.pw.ts` still pass unchanged in the sidebar panel.
- Detail: Implement Requirement 7 with prop `ownerControls: "owner" | "view"` (sidebar panel passes "owner"; board passes "view"). Reuse kit components and tokens from `src/ui/kit.tsx` and `src/ui/styles.css`; copy in `src/ui/strings.ts`. Open the panel with the same frame call the board already uses to open Conductor surfaces; if none exists, use `window.orca`'s panel-open call and add it to `dev/fake-board-orca.js`.

### 4. Full verification
- Role: tester
- After: 3
- Files: none
- Done when: `npm run typecheck`, `npm run build`, `npx vitest run` and `npm run test:ui` all exit 0 on the integrated branch (a known flaky failure in `tests/intake-api.test.ts` or `tests/updates.test.ts` passes on rerun alone); report the counts and any refreshed snapshot paths.

### 5. Security review
- Role: reviewer
- After: 4
- Files: none
- Done when: the reviewer reports APPROVE or numbered findings with file:line, after checking that no frame other than the sidebar panel can perform an owner action, every mutating refusal is still audited, no input payload reaches the diagnostic log, and the Task 1 caller report is backed by evidence.

## Acceptance

1. Sidebar panel owner actions still work: `tests/ui/approvals.pw.ts` and `tests/ui/approval-grant.pw.ts` pass and the worker tests for panel-context owner actions pass.
2. A non-panel frame is refused with `GRANT_WRONG_SURFACE` and its new message: worker test from Task 2.
3. Refused `pendingGrants` writes no audit file; refused mutating actions do: worker test from Task 2.
4. The board Approvals tab is view-only with an "Open in the Conductor panel" action and makes no owner or `pendingGrants` calls: Playwright test from Task 3.
5. The refusing callers, including the 2026-12-12 source or the evidence for why it is still unknown, are listed in the final report: Task 1 report.
6. Typecheck, build, Vitest and UI tests pass: Task 4 output.

## Gates

1. Reviewer approval of the security properties (Task 5) (proves: G4)
2. Task 4 test output with Acceptance 1, 2 and 4 green (proves: G1)
3. Task 2 tests for each refusal code (proves: G2)
4. Task 1 caller report and Task 2 audit test (proves: G3)
5. Rohit live-checks on the installed build: confirm a brief from the sidebar panel, and see the board Approvals tab view-only, before merge (proves: G1)

## Not in scope

1. Making `factory-board` or any other frame an owner frame.
2. Deleting, archiving or rewriting existing audit files (#118).
3. Closing #120 and #160 (done by the orchestrator, not the team).
4. Pushing, opening a PR, merging or releasing.
