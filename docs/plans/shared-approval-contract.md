# Shared approval contract for plan imports (F8/F9)

- **Status:** specification only. F5.5 publishes this contract and implements none of it.
- **Roadmap:** M2. F8 "Workstream stages and exit checks" and F9 "Gates, retry cap, escalation" are the features that need it; F6 "Intake: manual and GitHub label", F7 "Routing rules", F8 and F9/F10 "Unified Approvals queue" must cite this document in their plans.
- **Source:** [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md), Design section "Approval contract for F8/F9".

## Purpose

F5.5 imports a plan and starts it only after the owner confirms the brief in chat. Later features need to start a plan **without** a chat confirmation, from a durable record instead. That record must be authenticated and bound to one exact plan revision, so an approval for one set of bytes can never start a different set of bytes.

This document defines that record and the rules around it. It is a contract for future plans to cite and implement, not a feature.

## The approval record

An approval is a single record:

```
{ principal, authority, scope: { repo, planPath, phase, workspaceId? }, planDigest, grantedAt, expiresAt, id }
```

| Field | Meaning |
|---|---|
| `principal` | The authenticated identity that granted the approval. Verifying this identity is what makes the record an authenticated grant rather than a self-assertion. |
| `authority` | What that principal is allowed to authorize, and under which policy. |
| `scope` | The one repository (`repo`), plan file (`planPath`) and phase (`phase`) the approval applies to. Project scope (0.8.3, PR #35): `scope.repo` is the Orca project id, not a checkout path, so one grant is found from any worktree of that repository. The Approvals queue follows the panel's project scope: by default only the focused project's items, honouring the saved All projects switch. Workspace (#121): `scope.workspaceId` is the Orca workspace of the lead the owner approved. It is absent when no lead was named (terminal `approve`), on factory gate grants, which bind to the gate visit instead, and on older records; such a record is usable from the whole project. |
| `planDigest` | The digest of the exact plan bytes the approval was granted against. |
| `grantedAt` | When the approval was granted. |
| `expiresAt` | When the approval stops being valid. |
| `id` | The record's own identifier, so grant, use, refusal and revocation can be tied to it in the audit trail. |

The concrete authentication mechanism and the `authority` vocabulary are decided by the plan that implements the contract (F8/F9). The fields, the binding rules and the failure behaviour below are fixed.

## Record kinds (amended for F7.5)

The record above is the `plan` kind. M2 adds two kinds that follow the same rules (single use, fail closed, audit, authenticated principal) and replace `planDigest` with the identity named here:

| Kind | Granted at | Scope | Bound to | Consumed by |
|---|---|---|---|---|
| `plan` | the Plan approval gate's Approve, or a direct grant | `{ repo, planPath, phase }` | `planDigest` | the start of the stage that builds from the plan |
| `gate` | the Release gate's Approve | `{ repo, itemId, blockId, visitAt }` | the item's visit of that block (`visitAt`), no plan digest | the gate's own resolution; it cannot be used for another item, block or visit |
| `brief` | the one-off "Brief to confirm" card | `{ repo, itemId?, briefDigest }` | `briefDigest` | the one-off run's kickoff |

A `gate` record has no clock expiry: it is valid for the visit it names and dies when that visit ends. A `plan` record granted at a gate lasts longer than a direct grant, so a stage that waits behind another item does not expire (the lengths are F7.5's).

**Worker-held stage briefs are not approvals.** A stage of a factory workstream starts from a brief the worker itself holds, marked `factory: { itemId, blockId, briefDigest }` on the pending launch. Agents cannot set that mark, and kickoff checks the digest. The owner is asked only at gates, so Triage, Fix, QA and the other stages do not each wait for the owner. This does not weaken rule 4: a start with a `factory` mark that fails the digest check, or that names an item the worker is not driving, fails closed.

## Binding identity

The approval binds to the **F5.5 provenance** of the imported plan: `path`, `digest` and `phase` (see "Provenance and signals" in [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md)). Those three values are the identity of a plan revision.

- `path` must equal `scope.planPath`.
- `phase` must equal `scope.phase`.
- When `scope.workspaceId` is present, it must equal the workspace of the lead that starts the plan.
- The digest of the plan bytes at start time must equal `planDigest` and the digest recorded in the plan's provenance.

## Rules

1. **One digest, one scope.** An approval authorizes exactly one plan digest in one scope. It does not authorize a plan, a path, a phase or a repository in general.
2. **Invalidation.** Any change to the bytes, the path or the phase invalidates the approval. Editing the plan after it was granted invalidates the approval; so does importing a different file or a different phase with it.
3. **Single use.** A start consumes the approval once, so an approval is single use: a replay is refused and never starts a second run.
4. **Fail closed.** Failure to verify the principal, the scope or the digest must fail closed with a typed error and an audit entry. An unverifiable or unverifiable-in-part approval never starts a run; it never degrades to a chat confirmation or to an unauthenticated start.
5. **Audit.** The audit trail records grant, use, refusal and revocation. Each entry names the approval `id` and the scope it was decided against, so a run can be traced back to the approval that started it.
6. **The Markdown `Status` header is never evidence of approval.** A plan whose header reads `Status: approved` is not approved. F5.5's importer reads that header only to emit an informational warning; it cannot replace review evidence or the owner confirmation, and it cannot satisfy this contract.

## Adoption

Plans that start a plan from a record instead of a chat confirmation cite this document by link and state which of the rules above they implement, which they extend, and how their typed errors and audit entries look. At minimum, the following plans cite it:

- **F6 "Intake: manual and GitHub label"** and **F7 "Routing rules"** — they follow F5.5's phase grammar and hand work to a plan-driven run, so any approval they accept has to obey this contract.
- **F8 "Workstream stages and exit checks"** — stage exit checks are a primary consumer of a pre-approved start.
- **F9 "Gates, retry cap, escalation"** and **F10 "Unified Approvals queue"** — the approvals queue is where grants, uses, refusals and revocations are issued and recorded.

A plan that cites this contract may add rules; it may not weaken any of these rules.

## What F5.5 does not do

F5.5 specifies this contract and implements none of it:

- No approval record type, storage, grant command or verification path exists in the codebase.
- No start path consumes an approval; F5.5 starts a plan only through the existing owner confirmation at kickoff.
- `Status:` in a plan header is informational and never authorizes anything.
- The F5.5 importer and kickoff check the exact bytes of the imported plan (digest binding, review evidence bound to the same digest) and the owner confirmation. Those checks are not an implementation of this contract and are not a substitute for it.

Implementation happens in [M2F7.5-ApprovalRecords.md](./M2F7.5-ApprovalRecords.md) (records, grants, consume, audit), with F8 (starting stages), F9 (gates) and F10 (the Approvals queue) as its consumers. Each of those plans must state which rules it implements and how its typed errors and audit entries look; the authentication mechanism and audit format are F7.5's.
