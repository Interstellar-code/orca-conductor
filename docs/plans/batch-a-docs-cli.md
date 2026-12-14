# Batch A: docs and CLI quick fixes
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 1
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: Both launchers provide general help offline, the external launcher reports its own bundle version, and help attributes intake exit 4 only to the commands that can return it.
G2: Sidebar chip and age copy comes from the shared strings catalog with no visible or accessible output change.
G3: The README, contributor overview, F11.1 delivery record and 1.0.0 release draft describe verified behavior rather than planned behavior.
G4: The lockfile refreshes exactly two existing development typings within range, and the packaged plugin reflects the source changes.
G5: One PR against latest `origin/main` references all ten fixes; the owner retains merge and release authority.

## Requirements

1. #83: `help`, `--help`, `-h` and no arguments print general usage and exit 0 for both launchers even with Orca closed; ordinary worker-backed commands retain their existing unavailable error and exit 2.
2. #79: `orca-conductor version` and `orca-conductor --version` report the version embedded from `package.json` when the CLI bundle is built, work offline, and appear in help.
3. #159: document exit 4 for no actionable work absent an overriding error under `intake pending` and `factory pending`. For `intake sweep`, errors exit 1; otherwise a skip exits 4 and a completed sweep exits 0, even with no items. Remove the note from `intake automations`. Help only; no exit-code change.
4. #176: put the seven `StateChip` labels and the three `age()` unit templates in `src/ui/strings.ts` without changing the displayed labels, thresholds, or tones.
5. #85 and #114: replace the old planned-factory README section and restore the Teams bullet's two-space indent. Outside that section, only correct the contradictory Inbox/help sentences identified in Task 4. #87: mention the factory in the contributor overview; don't rewrite the test coverage inventory. #83 separately corrects the AGENTS help command row.
6. #177: record F11.1's delivered and deferred work; the F11.5 `openSidebar` example is already fixed and must not be edited.
7. #86: draft `docs/releases/1.0.0.md` in the style of the 0.9.x notes: changes since 0.9.1, upgrade and rollback, and v1.0 limitations. Align it with the changelog; no release action.
8. #80: move lockfile pins `@types/node` 22.20.5 → 22.20.7 and `@types/react` 19.3.0 → 19.3.3 without broad updates. Record deferred TypeScript 7, Vitest 5, esbuild 0.28 and `@types/node` 26 in the PR evidence.

## Decisions

1. Pending owner review at the Plan gate: keep general help local, but preserve `agent-team help <command>` as worker-backed role-specific help, including implicit piped topics. Topic requests retain their existing worker/caller errors when unavailable. Bundling dynamic tool schemas into the launcher would expand scope for a requirement limited to static help. (applies to: 2)
2. Pending owner review at the Plan gate: compile the CLI version from a named JSON import of `package.json` using the existing esbuild bundle. No `build.mjs` change, extra runtime manifest read, or fallback to the running worker's version. Default output is the bare version plus newline; `--json` produces `{ "ok": true, "version": "<version>" }`. Only local launcher help advertises it; old launchers that ask the worker for help cannot run it. (applies to: 2)
3. Pending owner review at the Plan gate: preserve `age(createdAt, now): string`, moving the fixed text into catalog templates consumed through the existing `t` helper. Returning parts or injecting formatters would churn all callers without adding behavior. (applies to: 3)
4. Pending owner review at the Plan gate: use an undated `Unreleased` changelog entry linked to the explicitly draft 1.0.0 notes; the owner establishes the tag and date later. Cite source PRs or commits for existing facts; reference the Batch A issue IDs as pending until the actual Batch A PR can be cited. (applies to: 4, 5)

## Design

The CLI handles only static queries before transport. Worker and launcher help share portable command copy; the launcher alone adds its bundle version entry. UI formatting keeps the same interface and text. The Build lead installs dependencies before kickoff, then installs from the finalized lock, regenerates tracked bundles and gathers integrated evidence after source review. No Build member publishes a PR. Tasks mark new files as Create; all other claimed paths are modifications.

## Constraints

1. Build on latest fetched `origin/main` in the factory Build checkout. Planning verified HEAD and `origin/main` at `4c106327ad1339096c86b8794056bd0d8e326b16` (PR #189); Build records its actual base and reconciles intervening changes without widening issue scope.
2. Node/npm per AGENTS; no new dependencies. Keep both versions in their current manifest ranges and leave other lockfile resolutions alone.
3. Factory v1.0 is Mac-only; do not imply this restriction applies to existing team-mode platforms. Do not describe design images or incomplete board-shell work as shipped UI.
4. Use the existing test fixtures and expected CLI JSON/text contracts. Never stop the user's running Orca to test offline behavior.
5. The Build lead runs normal setup `npm ci` before kickoff; members do not install. After all member tasks and source review, the lead separately runs #80's final clean install against the updated lock and the integrated gates. Do not insert manual setup between automatically dispatched board tasks. Build stops before push, PR, GitHub writes, or live plugin load; the PR is downstream owner-authorized work.

## Risks

K1 — Importing help from worker entry modules pulls runtime dependencies into shell bundles — level 3 — guard: extract the shared help text into a dependency-free module and keep CLI topic routing on the existing worker path — task 2
K2 — Release notes turn planned gates or screens into shipped claims — level 3 — guard: cite merged implementation, distinguish read-only Inbox from editable controls, and mark deferred items and the release draft explicitly — task 4
K3 — An unscoped npm refresh leaks unrelated changes — level 3 — guard: transfer only the exact two npm-produced lock records and compare against baseline — task 1

## Open Questions

none

## Acceptance

1. Every issue has an owning task and direct proof; Build hands off a PR-ready diff and body with exactly `Fixes #159`, `Fixes #114`, `Fixes #83`, `Fixes #79`, `Fixes #85`, `Fixes #86`, `Fixes #87`, `Fixes #177`, `Fixes #176` and `Fixes #80`, each on its own line. The owner or an explicitly authorized downstream actor opens the one PR against `main` outside Build.
2. Offline CLI tests distinguish success on local requests from unavailable worker operations and cover JSON and text output. UI copy-only checks leave existing screenshots and accessibility expectations unchanged.
3. Docs separate F11.1's staged delivery from the later mounted sidebar, and the 1.0.0 notes and changelog agree without asserting a tag or release exists.
4. npm clean install, focused checks, typecheck, requested full Vitest suite, and build pass. Record failed or unclear stage evidence rather than marking it green; use the configured Stage exit fallback for an unclear result.

## Gates

1. Bundled CLI subprocess tests and worker-help grouping assertions pass in `tests/client.test.ts`; release-built launchers show equivalent help and version without a connection (proves: G1)
2. `tests/runs-model.test.ts` and the Mac Runs, pinned run and Overview Playwright cases (`tests/ui/runs.pw.ts`, `tests/ui/runs-pinned.pw.ts`, `tests/ui/overview.pw.ts`) pass without replacement snapshots as part of the Build lead's UI gate (proves: G2)
3. Review the docs against current help, sidebar source, changelog and cited release evidence; verify changed local links and images (proves: G3)
4. Build lead after Task 5: run `npm ci` on the final lock, then `npm run typecheck`, `npm test`, and `npm run test:ui` on the Mac. Use `test:ui` as the sole build/UI command: it runs `build.mjs` once (the same build as `npm run build`), builds the panel and editor harnesses, and invokes Playwright with snapshot updates disabled. Record the build and harness results from this gate; do not rebuild or refresh snapshots. Claim and regenerate changed tracked install artifacts from the build only: `dist/agent-team.cjs`, `dist/orca-conductor.cjs`, `dist/panel.html`, `dist/run-report.html`, `dist/team-editor.html`, `dist/worker.mjs`. Smoke from a private temporary plugin root containing copies of the actual checkout wrappers and generated bundles, with a short isolated HOME, no Orca caller identity or shared-tool variables, and `AGENT_TEAM_SOCKET` and `ORCA_CONDUCTOR_SOCKET` unset. Run `./bin/agent-team help`, `./bin/orca-conductor help` and `./bin/orca-conductor version`: all exit 0 and version matches the manifest. Run `./bin/orca-conductor projects` and `./bin/agent-team check-team` in that same environment: both exit 2 with the unavailable message. The unique plugin root avoids connecting to the running checkout even if the socket path falls back outside HOME. Do not use the installed home dispatcher with no install metadata or stop the user's Orca. Record exact pins and check evidence, compare generated changes to the task diff, and omit unrelated outputs (proves: G1, G2, G4)
5. Review the source and lock diff against all tasks before integrated gates; Build hands off source, generated artifacts, verification output, dependency deferrals and the ten closing lines. The authorized downstream actor records the one PR against `main` with no merge or release (proves: G5)

## Not in scope

1. Merging, publishing, tagging, version bumps, or a release gate waiver.
2. Factory runtime, routing, exit codes, UI layout or activation changes; new screens, new screenshots, snapshot refreshes, and re-editing the F11.5 example.
3. A repository-wide docs rewrite, new dependencies, or the deferred major upgrades.

## Tasks

### 1. Refresh exactly the two development typings
- Role: builder-core
- After: none
- Files: package-lock.json
- Done when: a semantic comparison with the baseline shows that only the `version`, `resolved` and `integrity` values of the `@types/node` and `@types/react` lock records changed. The new versions are 22.20.7 and 19.3.3.
- Detail: In a temporary directory with copies of the manifest and lock, `cd` there, set the exact versions with `npm pkg set "devDependencies.@types/node=22.20.7" "devDependencies.@types/react=19.3.3"` and run `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`. Transplant only `packages["node_modules/@types/node"]` and `packages["node_modules/@types/react"]` from that generated file into the original lockfile. Do not copy the full generated lock: npm can prune unrelated Vitest optional peers. Keep root ranges `^22.20.4` and `^19.2.0` and all other resolutions, including `@types/react-dom`, `undici-types` 6.21.0 and `csstype` 3.2.3. This scratch command resolves a lock; do not install dependencies. The Build lead owns `npm ci` on the final lock. If later main already has either exact pin, don't churn it; if it advanced beyond the requested pin, stop, record the conflict for the Stage exit fallback and do not pass the pin or the relevant gate until the owner resolves it. Record the four deferred upgrades for the PR body.

### 2. Serve local CLI help and bundle version
- Role: builder-core
- After: 1
- Files: src/shared/client-help.ts, src/worker/client.ts, src/worker/main.ts, src/worker/client-install.ts, src/cli/orca-conductor.ts, src/cli/agent-team.ts, tests/client.test.ts, tests/approval-cli.test.ts, tests/socket.test.ts, tests/shared-tool-caller.test.ts
- Done when: `npm test -- tests/client.test.ts tests/approval-cli.test.ts tests/socket.test.ts tests/worker.test.ts tests/shared-tool-caller.test.ts` passes the offline requests, connected help topics and worker help checks, and `npm run typecheck` passes.
- Detail: Create `src/shared/client-help.ts` as a dependency-free module. Move `CLIENT_BIN` and `CLIENT_HELP` from `src/worker/client.ts`; migrate `CLIENT_BIN` imports in `src/worker/main.ts` and `src/worker/client-install.ts` and the `CLIENT_HELP` import in `tests/approval-cli.test.ts`; no worker/launcher behavior change there. Put separate exit-code wording directly below `intake pending|sweep`: `intake pending` and `factory pending` exit 4 when there is no actionable work and no overriding error; `intake sweep` exits 1 if it reports any errors, even when marked skipped; otherwise it exits 4 if skipped (for example, paused, off, busy or receipt-unwired), or 0 if completed, even with zero items. Remove the note from `intake automations`. Keep worker help dispatch and the response shape using the shared portable string for older client bundles. Do not include the local version command in worker help.
  In the external CLI, after existing global option parsing and before caller checks, stdin, or socket discovery, answer normalized `help`, `--help`, `-h`, empty/default, `version` and `--version`. Extend `CLIENT_HELP` locally with `orca-conductor version | --version`; preserve help's JSON `{ ok: true, help: <local help text> }`, text newline and exit 0. Use the `version` named import from `../../package.json` only in the external CLI, not a runtime file read.
  In `agent-team`, preserve the existing bounded non-TTY read for implicit topics (`help` or no args with piped input, 400 ms initial wait) and explicit `help -` (30 s initial wait). With no parsed topic (TTY, EOF or empty input), print a socket-free overview with `Lead commands` and `Member commands` headings using `LEAD_TOOLS` and `MEMBER_TOOLS` from `src/shared/modes.ts`, plus `check-team` and `help <command>`, before caller lookup, Orca commands or socket retry. Normalize `--help` and `-h` to `help` before parsing so plain or JSON topic input populates `input.command` consistently. Topics keep worker dispatch, existing caller failures and bounded help retries. No change to ordinary commands, socket protocol or launch scripts.
  Extend `tests/client.test.ts` using its `buildSync`/`spawnSync` pattern: bundle both CLI entries to CJS under a temp root, with fresh HOME/USERPROFILE, absent socket overrides, cleared Orca identity variables and unique bundle root. For both, run `help`, `--help`, `-h`, and no args with EOF; expect status 0, distinct usage and no stderr. Assert `agent-team` groups `brief` under Lead commands and `task` under Member commands. Assert external `help --json` preserves the envelope and includes the version entry; worker help omits the entry. Both version spellings print the exact package version plus newline and parsed `version --json` equals `{ ok: true, version: packageVersion }`. Check `orca-conductor projects` and `agent-team check-team` still exit 2 with an unavailable error. Assert that help documents exit 4 for no actionable work absent an overriding error for both pending commands, and for sweep documents the precedence: errors exit 1 even if skipped, an error-free skip exits 4, and successful completion exits 0 even with no items. Assert the note is absent from automations.
  Use the `tests/socket.test.ts` helper to verify that `agent-team help brief`, `agent-team --help '{"command":"brief"}'`, `agent-team -h brief`, `agent-team help` with a piped JSON topic, and `agent-team help -` with that JSON all reach the worker with normalized `help` and `command:"brief"`, and surface its reply. Keep existing role-specific field assertions in `tests/worker.test.ts`. In `tests/shared-tool-caller.test.ts`, change the ended-caller help test to assert bare help succeeds without invoking fake Orca or contacting the socket; use `help brief` to retain the ended-caller error and preserve the `check-team` assertion.

### 3. Centralize sidebar chip and age text
- Role: builder-ui
- After: 1
- Files: src/ui/kit.tsx, src/ui/strings.ts, src/ui/panel/runs-model.ts, tests/runs-model.test.ts
- Screens: SidebarRuns.dc.html and SidebarOverview.dc.html; loaded, narrow, and paused states, no intended visual or accessibility change.
- Done when: `npm test -- tests/runs-model.test.ts` and `npm run typecheck` pass. The Build lead performs Mac visual and accessibility checks at the gate without changing snapshots.
- Detail: Store `working`, `needs you`, `idle`, `paused`, `done`, `waiting`, `escalated` under `state` using existing chip keys (`needs` → `needs you`). In `kit.tsx` keep the existing tone map and the same tone source for `StateChip` and `ListRow`'s dot; get chip labels via `t`. Put `{{count}} min`, `{{count}} h`, `{{count}} d` under `runs.age.{min,hour,day}`. In `runs-model.ts`, call `t` at the existing branches; preserve future time clamping and current minute/hour/day rounding. This leaves `runs.tsx`, `overview.tsx` and `header-state.tsx` call sites unchanged. Update the age test for future, 59 min, 60 min, 23 h 59 min and 24 h with a fixed clock; retain existing output assertions. No canvas edits: no new or changed visible state.

### 4. Correct factory, contributor and release documentation
- Role: builder-tests-docs
- After: 2
- Files: README.md, AGENTS.md, docs/plans/M3F11.1-SidebarShellRuns.md, docs/releases/1.0.0.md, CHANGELOG.md
- Done when: check the edited docs against current help and sidebar, test changed local links and image paths, and compare the release draft's factual claims and its limitations with the changelog and cited source PRs/commits.
- Detail: In README, rewrite “Planned: Software Factory (designs)” only. Introduce the Mac-only factory; give setup steps for the Orca project's root (`.conductor/teams/`, `.conductor/workstreams/`, `.conductor/factory.json`), list/install/check a built-in flow and choose manual request or configured GitHub-label intake, then explain routing, stages, gates and run reports. Tour Overview, read-only Inbox, Approvals, Runs and More; distinguish the shipped sidebar from full board designs/foundations (#189). Link the existing `.conductor/factory.json` and CLI reference sections; `factory settings` and `workstreams list|check|presets|install` are already referenced. Check `CLIENT_HELP` against README at the Build base; add uncovered forms (including `report <lead|run> [--open]` if still abbreviated) plus offline help/version in this section only. Label any retained design images and verify their paths. State that remote and non-Mac factory operation, Telegram and follow-on decision/AI features are outside v1.0.
  Outside that replacement, restore the Teams bullet indent and make only three targeted sentence fixes if still needed: qualify the running-Orca requirement under “Drive it from other agents” as worker-backed commands only (baseline line 101); under “Intake (manual and GitHub label)” describe the shipped read-only Inbox and retain shell intake instructions (line 132); under “Routing rules” replace the misleading Settings heading and directions with a narrow correction: edit `routing.rules` directly in `.conductor/factory.json`, linking the existing configuration section, and state that the CLI can only read and test routing rules (line 237). Do not rewrite these sections.
  In AGENTS, add a short factory description to the overview and correct the `./bin/orca-conductor help` row to say help is offline; worker commands need Orca. Verify paths and commands without rewriting the existing coverage inventory. In F11.1, change the status to an approved-form historical marker (`Status: approved (F11.1 staged; activated in F11.2)`) and add a Delivered vs deferred section: PR #171 staged `staged-shell.tsx`, `runs-model.ts`, `start-card.tsx`, `pinned-run.tsx` and harness coverage; the `panel.tsx` mount and old Session/Start retirement were deferred at that merge, subsequently shipped in #178. Leave F11.5 and historical review artifacts untouched. Older review digests certify historical bytes only; this annotation is not a new approval to execute F11.1.
  Create `docs/releases/1.0.0.md`; follow `docs/releases/0.9.4.md` and compare against `v0.9.1`, using the subsequent `CHANGELOG.md` and implementation PRs for citations. Use the shipped Factory/Sidebar evidence (#126–#132, #171, #178–#181) and label partial work such as #189 accurately. Cover `intake`, `routing`, `gates`, `decisions`, `commands`, project-root layout and worker state: `~/.orca-conductor/factory-state.json`, `items/<id>.json` and `events/<month>.jsonl` under the plugin state namespace. Link the README's `.agents` → `.conductor` cutover only for legacy checkouts. Note Mac-only factory and v2/deferred and dropped features per `docs/plans/M7-V1Release.md` §2.2. For rollback: back up project config and worker state; verify compatibility with the chosen prior tag before the older binary can open newer state, and stop if unverified. Give the verified example `orca plugin install Interstellar-code/orca-conductor@v0.11.2` (#188); do not delete or overwrite newer state. Align the draft with an undated `Unreleased` changelog entry; cite shipped changes and limitations, marking Batch A additions pending with issue links rather than inventing PR or release identifiers. Owner reviews and publishes later.

### 5. Review the source batch
- Role: reviewer
- After: 1, 2, 3, 4
- Files: none
- Done when: the source and lock diff and member evidence account for all ten issues, with file and line references for discrepancies. The review does not certify artifacts that the lead has not built yet.
- Detail: Review read-only against the recorded `origin/main` base. Check CLI offline/online boundary and JSON, help grouping, UI copy parity, README/AGENTS scope, historical F11.1 record and unchanged F11.5, 1.0.0 draft citations, and the bounded lockfile. Report findings to the Build lead; do not install, rebuild, or run the integrated gates. The Build lead runs those gates and hands off a PR-ready diff and exact PR body afterward.
