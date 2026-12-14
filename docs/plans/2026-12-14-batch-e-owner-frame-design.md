# Batch E: owner actions refused outside the sidebar panel (#185) — design

Date: 2026-12-14 · Issues: #185 (fix), #120 and #160 (close with evidence, no code) · Team: Bug fix team (`.conductor/teams/bug-fix.team.json`; reviewer pinned to Claude Opus 5.5, medium)

## Intent

On the installed plugin, "Confirm and start" on a brief card was refused with "This action requires owner verification. Use the Conductor panel or an interactive owner terminal." while the owner was in Conductor. The same refusal, written once per refused call, filled `~/.orca-conductor/<id>/approval-transitions/` with 21,000+ `audit-*.json` files (17,208 on 2026-12-12 alone). Fix the cause, keep real non-owners refused, and stop the audit flood.

## What we know (from v0.12.0 source and local state)

1. Every frame owner action passes `fromPanel(context)` first (`src/worker/approval-grants.ts`, `registerPanels`): `surface === "panel"` and `contributionId === "dashboard"`. A miss returns the bare default `GRANT_FORBIDDEN` message, exactly the #185 text.
2. The live sidebar panel passes it: approval `APR-806c8c8e` (2026-12-13 23:01Z) was granted with `principal.via: "panel"`. So #120's question is answered for the sidebar panel.
3. `approval-actions.tsx` and `grant-card.tsx` are shared parts, used by the sidebar panel and by the Factory Board's Approvals tab (`src/ui/board/approvals/index.tsx`, frame `surface: "editor"`, `contributionId: "factory-board"`). `grant-card.tsx` polls `api.pendingGrants`; each refused poll writes an audit row.
4. The Dec 12 flood predates the Factory Board, so at least one other caller fails `fromPanel`. Which one is not known yet (inferred candidates: a panel frame Orca reports differently, a second dev-loaded Conductor, a CLI or agent path). Finding it is the first task.
5. Other refusals reuse `GRANT_FORBIDDEN` with the same default text: `execute()` when the OS user is unavailable, `prepare()` for raw gate actions via CLI, missing `routeDraft`, unknown handler, and `ApprovalActionRefused` codes `not-owner` / `unsupported` / `note-required` mapped in `refusal()`.

## Goals

1. The owner can confirm a brief (and every other owner action) from the frame they are in, or that frame does not offer the button and says where to do it.
2. Each refusal says what actually failed: wrong frame, stale card, invalid request, not the owner, rate limited.
3. Refused read-only calls (`pendingGrants`, `boardGrantStatus`) write no audit file.
4. The caller that produced the Dec 12 flood is identified and stops producing refusals.

## Non-goals

1. Widening who counts as the owner: `factory-board` does not become an owner frame (that is a separate security decision, #120 / M2F7.5 Gate 8).
2. Deleting or archiving existing audit files (#118, owner decision).
3. Any change to approval record format, MAC, lockout or code-challenge flow.

## Approaches considered

1. Fix at the source (picked by Rohit): reproduce, show owner controls only where they can succeed, honest per-cause messages, no audit rows for refused reads.
2. Messages only: smaller, but the button still fails and audit files keep growing.
3. Allow `factory-board` as an owner frame: makes the button work there but widens owner authority; rejected without its own decision.

## Decided

1. Task 1 reproduces before fixing: log (worker `log`, at most once per minute per distinct shape) the `surface` and `contributionId` of refused frame calls, with no input payloads; add a fake-Orca test per refusing caller found; record the finding in the PR body.
2. Owner-action controls in shared parts take an explicit capability from their host frame. The sidebar panel passes "owner"; the Factory Board passes "view": its Approvals tab shows the cards with an "Open in the Conductor panel" action (`orca.panels` open of the `dashboard` panel) instead of action buttons, and does not mount the code-request card or poll `pendingGrants`.
3. New error codes beside `GRANT_FORBIDDEN` in `src/shared/approvals.ts`: `GRANT_WRONG_SURFACE` ("Owner actions work in the Conductor sidebar panel. Open it from the Conductor icon."). `GRANT_FORBIDDEN` keeps its meaning (not the owner) and its text loses "Use the Conductor panel". Invalid input keeps `APPROVAL_SCOPE_MISMATCH`-style messages that name the card or field; a stale card says "The card changed. Review it again."
4. `pendingGrants` and `boardGrantStatus` refused from a non-panel frame return an empty answer and write no audit row; mutating actions still audit every refusal.
5. UI copy goes in `src/ui/strings.ts`; Playwright harness state plus test for the board Approvals tab in view mode.

## Left to the builder

1. Exact prop name and plumbing for the capability.
2. Where the rate-limited diagnostic log lives (registry or `main.ts`).
3. Whatever the Task 1 reproduction shows about the Dec 12 caller; if it needs more than a small fix, report it instead of widening scope.

## #120 and #160 (no code)

1. #120: comment with the APR-806c8c8e evidence (sidebar panel sends `dashboard`) and close; the "disable until verified" switch is no longer needed.
2. #160: comment that `4c4513f` (v0.11.0+) tells a factory stage lead to close its own run; close after the next factory stage on 0.12.0 closes without a nudge.
