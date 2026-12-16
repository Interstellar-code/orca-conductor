# Move Conductor project files to .conductor
Template: conductor-plan v1
Status: approved (Rohit, 2026-12-16); done in this repo since 0.9.0 (`11beb6d`, 2026-12-09)
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: Plan build team

## Outcome
- Tasks 1 to 3 shipped in 0.9.0. On 2026-12-16 the acceptance suites passed (11 files, 454 tests), `git check-ignore` ignores only `.conductor/runs/`, and no `.agents` folder remains in this checkout.
- Still on the old layout: `hermes-switchui` (three teams) and `lifeplan42` (two teams, one run link). Gate 3 moves them only if they are still in use.

## Goal
G1: After one manual cutover, Conductor discovers and writes project files under `.conductor/`; team starts, team editing, plan imports, and existing run reports still work.

## Requirements
1. Use `.conductor/teams/` for team files, `.conductor/runs/` for local report links, and `.conductor/factory.json` for the existing settings reader and writer. Reserve `.conductor/workstreams/<slug>.flow.json` in current design material; no workstream implementation.
2. Move the five tracked team definitions in this project, fix the embedded old path, and keep only `runs/` ignored. Preserve report link contents and leave the underlying plugin run store untouched.
3. Keep team creation, copying, editing, Plan with AI, Start/adopt, `@team`, CLI, plan import, and report reopen functional after the move. Update current plan examples, command help, and design references before use with the new build.
4. Provide a manual cutover and rollback checklist. No old/new folder coexistence requirement: do not run the new build against an unmigrated checkout or the old build against migrated teams.

## Decisions
1. One user, coordinated cutover. Use a single canonical project path, with no fallback discovery, aliases, auto-migration, mixed-layout feature, or compatibility release. Finish affected sessions before moving files instead of translating their stored paths. (applies to: 1, 2, 3, 4)
2. Keep `.team.json`, `.team-run.json`, `agentTeamRun`, plugin identity, user settings, member CLI, and home state unchanged. Keep copies of old report links temporarily, not two sources of team configuration. (applies to: 1, 2, 3, 4)
3. Use the `Plan build team` for a path and documentation change. There is no UI build or verifier assignment; the owner checks the live Orca workflows after the move. (applies to: 1, 3, 4)

## Design
### Canonical project paths (applies to: 1, 2)
Define the `.conductor` project directory once and derive team discovery, team writes and planner destinations, report-link creation and ignore seeding, and factory settings paths from it. Keep the existing team-list API shape, team matching rules, document save flow, and factory path/atomic-write checks. There is no new filesystem error path in global project discovery. Update literal examples and expected canonical paths in the same change as their code; the checked-in plan template and `TEMPLATE_V1` must match byte-for-byte.

### Coordinated checkout move (applies to: 3, 4)
Test the compatible build and moved fixtures in an isolated checkout first. In affected real checkouts, finish planners and file-backed Conductor lead sessions, then close team editor and Source tabs before moving files. Pause use of Conductor until the checkout layout and build agree. Do not rely on an already-open editor, a stored old team path, or a remembered tab to follow a rename. Keep the old run-link copies and their ignore rule until reports are reopened and verified. Rollback restores the old team layout before restarting the old build.

## Constraints
1. No new dependencies. Preserve Windows path handling, existing report checkout fallback, and factory settings safety checks.
2. No changes to `fork-inventory.json`, historical release records, `~/.orca-conductor/`, or unrelated `.agents` files. Regenerate tracked bundles; do not hand-edit them.
3. Owner approval is required for the real checkout move, plugin switch, commits, pushes, or cleanup. This draft authorizes none of them.

## Risks
K1 — Running the wrong build for a checkout makes its teams disappear — level 4 — guard: test the matching build and layout in isolation and pause affected checkouts during the coordinated switch — task 3
K2 — Open editor tabs or active sessions retain an old backing path — level 4 — guard: finish planners and file-backed leads and close team editor and Source tabs before the move — task 4
K3 — Reports or teams are lost during rollback — level 4 — guard: keep old links and ignore rule and restore team files before restarting the old build — task 4

## Open Questions
none

## Tasks
### 1. Move team discovery, writes, and plan references
- Role: builder-core
- After: none
- Files: src/shared/team.ts, src/worker/teams.ts, src/worker/api.ts, src/worker/client.ts, src/shared/plan-template.ts, docs/plans/conductor-plan-template.md, dev/teams-harness.tsx, tests/worker.test.ts, tests/client.test.ts, tests/plan-import.test.ts, tests/plan-parity.test.ts, tests/plan-tool.test.ts, tests/plan-template-doc.test.ts, tests/prompt.test.ts, tests/updates.test.ts
- Done when: `npm test -- tests/worker.test.ts tests/client.test.ts tests/plan-import.test.ts tests/plan-parity.test.ts tests/plan-tool.test.ts tests/plan-template-doc.test.ts tests/prompt.test.ts tests/updates.test.ts` proves canonical team discovery, create/copy, Plan with AI, terminal/chat `@team`, CLI, Start/adopt, plan import, and byte-for-byte template parity. Run `npm run build` then `node dev/build-teams-harness.mjs` with the canonical fixture.
- Detail: Add the canonical project folder constant in `src/shared/team.ts`, derive `TEAMS_DIR`, and switch team ignore seeding and CLI help. Update caller fixtures, the Teams harness path literal, and live template examples. Preserve exact-path matching, `teamOfLead` snapshot behavior, and unqualified named or preset resolution. Use a canonical-path lead fixture for the plan tool's active-team comparison; old file-backed leads are drained, not migrated. Do not change the generic `check-team` path argument or any UI behavior. Leave the historical `M2F5.5` fixture and its unchanged parser assertions paired.

### 2. Move report-link and factory paths
- Role: builder-core
- After: 1
- Files: src/worker/api.ts, src/worker/factory-settings.ts, tests/worker.test.ts, tests/archive.test.ts, tests/factory-settings.test.ts
- Done when: `npm test -- tests/worker.test.ts tests/archive.test.ts tests/factory-settings.test.ts` proves canonical report opening, unchanged pre-existing link bytes, checkout fallback, and the runs-only ignore rule. Factory tests prove unchanged defaults, validation failures, directory/file safety checks, and writes under the new path.
- Detail: Reuse the canonical project folder constant; do not overwrite a report link or user-authored ignore content. Retain the old link parser and custom editor suffix. There are no production factory settings callers to wire in.

### 3. Document cutover and align current design references
- Role: builder-tests-docs
- After: 2
- Files: README.md, AGENTS.md, docs/plans/draft-conductor-plan-template.md, docs/plans/draft-software-factory-concept.md, docs/designs/project, docs/designs/src/wsflow/app.tsx, docs/designs/src/wsflow/out/app.js, docs/designs/src/wsflow/test/WorkstreamFlow.js
- Screens: PanelTeams.dc.html and Main.dc.html — populated Teams path copy; RoadmapFeatures.dc.html and Factory.dc.html — settings/workstreams path copy; DesignSystem.dc.html, PanelSession.dc.html, RoadmapRisks.dc.html, and SidebarRuns.dc.html — related path copy. Keep layout unchanged.
- Done when: the README gives forward and rollback order; live templates and canvas examples use canonical paths. After the lead completes the nested dependency setup in gate 1, run `node docs/designs/src/wsflow/build.mjs` and verify both generated outputs. Run `npm test -- tests/plan-template-doc.test.ts tests/plan-template.test.ts`.
- Detail: Update the two draft documents listed here, keeping the draft template's six writer rules verbatim. Keep `docs/plans/M2F5.5-PlanTemplate.md` unchanged as a historical parser fixture even though its status says draft; leave dated release records untouched. Treat mockup-only output paths as examples, not current plugin contracts. Do not stage the ignored preview or build intermediate. Document a manual move for legacy factory files in other checkouts.

### 4. Review rollout and rollback evidence
- Role: reviewer
- After: 3
- Files: none
- Done when: the reviewer checks the path-only diff and test coverage; verifies that no aliases, directory merge, UI save guard, or state migration slipped in; and confirms the manual move and reversal order preserve the five team definitions and report links. Report any gaps before the owner gate.

## Acceptance
1. Run `npm test -- tests/worker.test.ts tests/client.test.ts tests/plan-import.test.ts tests/plan-parity.test.ts tests/plan-tool.test.ts tests/plan-template.test.ts tests/plan-template-doc.test.ts tests/prompt.test.ts tests/updates.test.ts tests/archive.test.ts tests/factory-settings.test.ts` and `npm run typecheck`. Canonical team paths, exact template parity, report fallback, and factory write safeguards pass.
2. Run `npm run build` and `node dev/build-teams-harness.mjs` as bundle checks. The owner performs the live Orca check after the staged migration; no separate UI reviewer or screenshot task.
3. After the staged move, five team files have the same basenames in `.conductor/teams/`; `git check-ignore` matches a sample run link but not a sample team, settings, or workstream file. An old and new copy of the same report link opens the same stored run.

## Gates
1. Lead gate: after owner confirmation and before task 3, provision the nested canvas package with `npm ci --prefix docs/designs/src/wsflow` if its dependencies are not already installed from the existing lockfile. Do not change dependencies or stage `node_modules/`. Integrate tasks 1–4, run the focused checks, regenerate tracked `dist/` from source, and hand the owner the proposed build and cutover checklist. Skip the team's standing fork-inventory workflow: do not run `scripts/fork-inventory-check.mjs` or edit `fork-inventory.json`. Coordinate the external `orca-skills/skills/orca-conductor` path update separately after cutover. (proves: G1)
2. Owner staging gate: rehearse in an isolated checkout with approval. Finish active planners and affected file-backed sessions, including review/build sessions using temporary team overrides, then close team tabs and pause Conductor. Save the temporary override bytes separately and compare each intended release team definition against its tracked baseline. Move only the owner-approved release payloads; do not promote the local Plan draft/Plan build run setup. Stop on unresolved payload differences or any missing source or destination collision. Move the five tracked definitions (`plan-build-omp`, `plan-build`, `plan-draft`, `ship`, `ui-build`, all `.team.json`) to `.conductor/teams/`; check role/model settings as well as basenames. Update the old team-path reference in the intended tracked `plan-draft` goal, not the temporary local override. Add tracked `.conductor/.gitignore` with `runs/` only, and refresh current explicit plan or CLI paths. For rehearsal, copy an existing readable report link from the main checkout if needed; keep its legacy copy and ignore rule. (proves: G1)
3. Owner live and release gate: after the staged migration, you verify Teams and Start, create/copy, team editor save and reopen, Plan with AI, `@team`, CLI and plan import, and report reopen from an old link and History. Use the compatible build and verify while the move is uncommitted; then authorize rollout. In every actual checkout, inventory all legacy `.team-run.json` links, copy each byte-for-byte to `.conductor/runs/` without overwriting, and verify each against its original. The isolated smoke test samples one link, not the whole migration. Migrate `hermes-switchui` (three teams) and `lifeplan42` (two teams, two links) separately if still in use. Remove an original only after verifying its destination and reopening affected tabs from the new path. Keep the legacy ignore rule until the last old link is gone; leave unrelated files alone. (proves: G1)
4. Rollback gate: if staging or live checks fail, stop using the new build. Restore team definitions and any moved factory file to their old locations, including original path references; keep or restore `.agents/.gitignore` and the old report links. Preserve any edits or newly created teams rather than overwriting them; stop on conflicts. Verify the old team layout before restarting the old build. If the file move was already committed, require owner approval for a separate revert. (proves: G1)

## Not in scope
1. A migration wizard, old-folder fallback, compatibility aliases, conflict UI, an editor save policy, or any persisted session or home-state rewrite.
2. Workstream storage, Factory state redesign, CLI/IPC rename, report or team schema changes, Ensemble data migration, or edits to historical provenance.
