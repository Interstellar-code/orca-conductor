# Repository Guidelines

## Project Overview

Conductor is an Orca plugin that lets a lead agent coordinate members running their own agents and models. Team mode uses a user-confirmed brief, shared task board, file claims, and optional plan approval; delegation mode sends work packets to members that report back to the lead. The plugin also provides a live run report and a visual team editor.

The macOS Software Factory routes manual requests and labelled GitHub issues through project-defined workstreams with team stages, checks, and owner gates. Its sidebar shows intake, approvals, and runs; it does not merge or release on the owner's behalf.

## Architecture & Data Flow

- **Orca → worker:** `src/worker/main.ts` composes `OrcaAdapter`, `Store`, and `createApi`, then registers launch/prompt hooks and status listeners. `src/worker/collab.ts` drives sessions, dispatch, and turn handling; `src/worker/orchestra.ts` integrates with Orca's native orchestration. Use the adapter for live host state and operations.
- **CLI → worker:** the launch hook puts `agent-team` on new agents' `PATH`; `orca-conductor` is the external control CLI. Both speak newline-delimited JSON over a local Unix socket or Windows named pipe. Keep socket ownership checks and `src/shared/ipc.ts` compatible with both clients. The `agent-team` protocol can run Orca commands in the caller's shell so native handoffs retain caller identity. Existing Ensemble agent sessions are not retargeted; use a separate Conductor install or checkout and start new sessions.
- **Frames → worker:** the panel, team editor, and run report are sandboxed React frames. `src/ui/orca.ts` calls typed `api.*` handlers via `window.orca`, strips non-JSON values, and subscribes to worker `changed` events. Frames keep drafts and view state; the worker owns persisted sessions and runs.
- **Factory start holds:** one `startHold` read serves both pause and quiet hours for each start decision; stall watch runs on the engine tick and does not start work.
- **Manual command events:** `command/*` events with `data.trigger: "manual"` are records only, never engine inputs or stage decisions; readers that drive clocks, stalls or notifications must ignore them.
- **State:** the store persists runs and a session index under `~/.orca-conductor/`. The notification outbox and saved digests are machine state in the install's data directory, not in a repository. The `conductor` plugin ID has its own Orca settings and presets. Project team definitions are `.conductor/teams/*.team.json`; `.conductor/runs/*.team-run.json` are local report links, not run records. The worker reads `.conductor/factory.json` and `.conductor/workstreams/*.flow.json` from the Orca project's root checkout, never from a stage worktree. Per-project `paused` state lives in `~/.orca-conductor/factory-state.json`, outside the checkout.
- **Command state and recovery:** `src/worker/command-results.ts` keeps latest named results, execution and removal recovery in the install namespace's atomic `0600` `command-results.json`, not in settings or the event log. `src/worker/command-manual.ts` reconciles Settings executions without replay; an uncertain dispatch keeps its reservation. Writes share the namespace `work.lock`. `src/worker/work-lock.ts` alone sets aside a lock whose owner is proven gone; never take one because of its age, and never clear reservations by hand. `deactivate` waits for held locks because Orca exits the worker as soon as it settles. See README, "If a write was interrupted". Manual results are never engine inputs.
- **Command capabilities:** `src/worker/commands-api.ts` requires positive host proof and verified sidebar authority for launch. The installed adapter reports no proof. Activation of `dist/worker.mjs` also supplies no verified child runtime to `src/worker/command-result-file.ts`; saved file mode must fail closed, not fall back to exit code. Tests may inject both capabilities, but do not establish installed support.
- **UI evidence and app ownership:** `src/worker/evidence.ts` and `src/worker/app-under-test.ts` keep evidence, deletion recovery, and project app locks as machine state under `~/.orca-conductor/<ns>/`, not in a checkout. Keep evidence scoped to its run, task, and check attempt. Reconcile owned app invocations before passing the project lock to another run.
- **Jev decision history:** `src/worker/decision-log.ts` keeps the per-project log and Undo journal as machine state under `~/.orca-conductor/decisions/`, not in the checkout. The Activity audit joins the stored decision by ID. The owner Undo journal does not change `approvals undo` or authorize terminal cleanup without exact endpoint proof. Only a confirmed, durably reopened, audited Undo can finish with an unresolved cleanup warning after three attempts; unconfirmed stops and unpublished audits still fence archival.

## Key Directories

| Path | Start here for |
| --- | --- |
| `src/worker/` | Host integration, persistence, lifecycle hooks, dispatch, and command/API handlers; `src/worker/run-command.ts` owns manual run-command lifecycle, `capacity.ts` holds capacity rules and views, `start-hold.ts` handles pause and quiet hours, `stall-watch.ts` watches factory teams, and `src/worker/notify.ts` and `src/worker/digest.ts` handle notifications and digests |
| `src/worker/evidence.ts`, `src/worker/app-under-test.ts` | Evidence capture, UI-check resolution, retention, and managed app lifecycle |
| `src/worker/decision-log.ts` | Jev decision history, standing advice, owner Undo and recovery, and the digest section |
| `src/shared/decide.ts`, `src/worker/ask-decision.ts` | Every decision point asks through `askDecision`; `decide` owns the pure rule, threshold and fallback order. The seam writes nothing. Callers verify the answer is still current, commit the receipt with the subject transition, then publish idempotently. |
| `src/shared/` | Run transitions, team schema, IPC contracts, flow events, and prompts; `src/shared/uitest.ts` defines UI-testing rules for roles, tester picks, and added capabilities |
| `src/cli/`, `bin/` | CLI protocol clients and shell launchers for the built bundles |
| `src/ui/panel/`, `src/ui/team/`, `src/ui/run/` | Panel, team editing, and run-report views |
| `src/ui/limits/` | Limit data and display models shared across frames |
| `src/ui/board/jev/` | Typed Jev reads and owner actions, the shared live-status hook and display rules |
| `src/ui/evidence/` | Evidence display models, thumbnail loading, and history strips shared by the run report and Archive |
| `tests/`, `dev/` | Vitest suites and separate browser harnesses with fake Orca APIs |
| `dist/` | Tracked install artifacts; regenerate from source, never hand-edit |
| `site/` | The project website (Astro, static) with its own `package.json`; see `site/README.md` |

`site/` needs Node 22.23.4 or newer (or Node 24) and the root `npm ci`, because its demo is built from `src/`, `dev/`, `dist/panel.html` and `tests/fixtures/`. From `site/`: `npm run check`, `npm run build`, `npm run test:static` (`tests/*.check.mjs`), `npm run test:ui` (Playwright, `tests/*.pw.ts`), `npm run launch-check` (exits 1 while stand-in pictures remain) and, by hand only, `npm run publish:site` (see `site/LAUNCH.md`). Its tests are named so the root `npm test` never runs them. Never add `site/` to `INSTALL_PATHS` in `scripts/publish-install.mjs`.

## Development Commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install from the npm lockfile |
| `npm run build` | Bundle the worker, CLI clients, and self-contained HTML frames |
| `npm run check:dist` | Rebuild in a temporary directory and compare with tracked `dist/`; does not change `dist/` |
| `node scripts/check-links.mjs` | Check local Markdown links and images in the guides, changelog and release notes offline |
| `node scripts/upgrade-check.mjs snapshot <state-copy> <out.json>` / `node scripts/upgrade-check.mjs compare <before.json> <after.json>` | Check state preservation on a copy: list added files and fail on missing or changed files or lost index keys |
| `orca plugin dev load .` | Load this checkout in Orca after building; approve access when prompted |
| `npm run watch` | Rebuild for a development-loaded plugin |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`); no lint script is defined |
| `npm test` | Run Vitest; scope with `npm test -- tests/task-board.test.ts` |
| `npm run test:ui` | Build the plugin and the run-report, panel, and team editor harnesses, then run the Playwright browser tests in `tests/ui/`; a missing reference fails; refresh with `-- --update-snapshots=changed` after a reviewed UI change |
| `npm run demo -- --compare main` | Serve the clickable demo (real sidebar and board in a fake Orca) with an Old/New switch; see UI testing |
| `./bin/orca-conductor help` | Show CLI help offline; worker-backed commands need Orca and the plugin running |

## Code Conventions & Common Patterns

- Match nearby TypeScript: two-space indentation, double quotes, semicolons, named exports, and type-only imports where appropriate. Tests use `*.test.ts`; React entry points use `.tsx`.
- Pass host and storage dependencies through `activate`, `createApi`, and hook dependency objects. Keep shared domain transitions independent of Orca calls and validate team files with the Zod schema in `src/shared/team.ts`.
- Update runs through `Store.mutate`: changes serialize per run and generate trace events. Return the original run for a no-op; don't mutate it in place. Keep long-lived work event-driven: the lead yields its turn after dispatch and the worker notifies it when action is needed. A member going idle is not by itself task completion.
- Preserve distinct transport, worker, and host failures. Use explicit error handling at async hook/listener boundaries; don't turn rejected commands into success. Agent-facing prompts live in `src/shared/prompt.ts`, and UI copy in `src/ui/strings.ts`.
- UI work (panel, team editor, run report) follows the design system on the design canvas (https://claude.ai/artifact/9dydTmQvnSth7KsutUMV93; source in `docs/designs/project/`, design system in `DesignSystem.dc.html`): reuse its tokens, type scale and components from `src/ui/styles.css` and `kit.tsx`, and update the canvas when the UI changes.

## Important Files

- `orca-plugin.json` — worker entry point, contributions, capabilities, and minimum Orca version; keep the version aligned with `package.json` when releasing.
- `build.mjs`, `tsconfig.json` — esbuild targets and TypeScript checks. The build inlines CSS and scripts for `panel.tsx`, `team-editor.tsx`, and `run-report.tsx`; Git installs use the tracked `dist/` bundles.
- `src/shared/collab.ts`, `src/shared/flow.ts`, `src/shared/views.ts` — run model and task-board transitions, trace events, and worker-to-UI view contracts. `src/worker/api.ts` projects worker state for clients.
- `README.md` documents the current workflow; `docs/fork-review.md` and `docs/orca-pod-feature-integration.md` contain research and proposals, not supported features. `scripts/brand-icons.py` generates `src/shared/brand-icons.ts`.

## Project folder layout

Conductor keeps a project's own files under `.conductor/`, one canonical layout with no fallback to `.agents/`: `.conductor/teams/<name>.team.json` (team definitions), `.conductor/factory.json` (factory settings), `.conductor/workstreams/<id>.flow.json` (workstream definitions), and `.conductor/runs/<run>.team-run.json` (local report links, ignored by the tracked `.conductor/.gitignore`, which holds `runs/` only). A checkout is either migrated or not: the new build against an unmigrated checkout finds no teams, and the old build against a migrated checkout finds none either. The README's "Project files: `.conductor/`" section has the cutover and rollback order.

## Runtime/Tooling Preferences

- Use Node.js and npm, not Bun. Node 22.12+ on the 22.x line or Node 24 LTS works with the locked test tooling. esbuild targets Node 20 for the worker and Node 18 for the CLI bundles; those output targets are not the development tool requirements. The wrappers prefer Node on `PATH` and fall back to Orca's runtime via `AGENT_TEAM_NODE`.
- Orca 1.4.259+ is required. Target local workspaces; don't assume SSH/remote or WSL support. Windows terminal launchers require Git Bash. Preserve distinct chat and terminal launch paths rather than assuming terminal hooks run in chats.

## Testing & QA

- Add or update behavior assertions beside the matching suite: `tests/task-board.test.ts` for domain transitions, `tests/worker.test.ts` for team/delegation flows with fake Orca, and `tests/socket.test.ts`, `tests/client.test.ts`, or `tests/windows.test.ts` for transport and platform behavior.
- `tests/check-dist.test.ts`, `tests/check-links.test.ts`, and `tests/upgrade-check.test.ts` exercise the three checks against temporary fixtures. `tests/factory-config.test.ts` validates project files, command references and routing targets with the real schemas.
- `tests/ui/board-overview-fixtures.pw.ts` covers the Board Overview's needs-you, many-teams, teams-error, events-error, and dismissed-tip states. Needs-you and many-teams have macOS reference pictures; many-teams also checks for overflow at 800 px.
- Use fixed inputs for shared logic, inject fake Orca dependencies for worker tests, and clean up temporary storage, sockets, and environment stubs. Run focused tests and `npm run typecheck` for source changes. No coverage threshold is configured.
- For UI changes, build first, then run `node dev/build-harness.mjs` (run report and report column demos), `node dev/build-teams-harness.mjs` (panel and Teams tab), or `node dev/make-team-harness.mjs` (editor) from the repository root and open the generated HTML. Harnesses do not prove live Orca integration; exercise the plugin in Orca for changes to host behavior. Run-report fixtures can include local run data; don't commit generated harness output.
- Run-report UI states have Playwright tests in `tests/ui/*.pw.ts` (Vitest ignores them): each opens a harness state with `openRun` from `tests/ui/harness.ts` on a fixed clock, then checks text, structure (`toMatchAriaSnapshot`), look (`toHaveScreenshot`) and narrow-width overflow. Add a test for every new UI state. References live in `tests/ui/__snapshots__/`; screenshots are macOS-only (`-darwin.png`, skipped on other systems by `expectLook`, while ARIA snapshots run everywhere), so refresh them on the Mac and review every changed PNG before committing it. A new host needs `npx playwright install chromium` once.

## UI testing

- **How the UI gets data.** The panel, team editor and run report are React pages (`dist/*.html`) that Orca loads in plugin frames. They hold no data: every read goes through `window.orca`, an object Orca injects into the frame, whose `api.*` calls Orca relays to the plugin worker (which owns `~/.orca-conductor/`), and whose `changed` events keep views live (`src/ui/orca.ts`). There is no HTTP server, so `dist/run-report.html` opened in a plain browser shows nothing.
- **Harnesses.** A harness is a test page under `dev/` that runs the real built page with a stand-in `window.orca` (`dev/fake-orca.js`, `dev/fake-team-orca.js`) answering from sample data (`dev/make-fixtures.ts` → `dev/fixtures.js`). From the repository root, after `npm run build`, `node dev/build-harness.mjs` builds the run report and report column demos (`dev/run-harness.html`), `node dev/build-teams-harness.mjs` builds the panel and Teams harness (`dev/panel-harness.html`), and `node dev/make-team-harness.mjs` builds the editor harness. Open `file://…/dev/run-harness.html?run=<fixture id>&theme=dark|light` for the report or `file://…/dev/panel-harness.html?sidebar=runs` for the staged sidebar preview. Harness pages are generated and gitignored; they also run in Playwright.
- **Clickable demo.** `npm run demo` serves `http://127.0.0.1:47831/` (`dev/demo.mjs`, `dev/demo.html`): the real built sidebar and Factory Board beside two sample workspaces. `--compare <git ref>` adds an Old/New switch; page options are `?scenario=<board scenario>`, `?sidebar=<sidebar scenario>` and `?theme=dark|light`. `openBoard` runs the real worker handler from `src/worker/board-api.ts`; every other request gets sample data. When a change depends on another handler, connect that handler in `dev/demo.mjs` too. In Orca, open it with `orca tab create --url http://127.0.0.1:47831/ --focus`. It rebuilds `dist/` and the harness pages, so don't start it while `npm run test:ui` runs; `--skip-build` reuses the pages of the last build. Stop the server when the review is over.
- **Three checks, three different proofs.** (1) Playwright on a harness (`npm run test:ui`) proves what the screen shows and how it behaves for each state, with sample data. (2) Vitest with a fake Orca (`npm test`) proves the worker logic behind it. (3) A live check in Orca (desktop app, or Orca's web interface, not yet verified with Conductor) proves the real worker, real runs and the frame wiring; it stays with the user.
- **Rule for new UI.** Every new screen or state (including the Software Factory board and sidebar tabs) ships with its harness state, the sample data and any new fake `window.orca` calls it needs, and Playwright tests for each state in `tests/ui/*.pw.ts`. Playwright output goes to `tests/ui/.output/` (gitignored); references to `tests/ui/__snapshots__/`.
- **Review before merge.** For every UI change: (1) the plan lists each main button and what the user sees after the click, including which workspace they end up in; (2) a Playwright test covers each of those clicks, and a button that acts in Orca is tested through its real worker handler against a fake host that records the result, not only that a request was sent (pattern: `tests/ui/open-factory.pw.ts`); (3) while the PR is open, start the demo with `--compare main`, open it in an Orca browser tab and show the user old and new; (4) merge only after the user's OK. The demo does not prove live Orca behaviour: buttons that open or start something still get a short live check by the user after the plugin updates.
- **Terms.** Closed runs are available from the sidebar Runs tab's All runs view and the Factory Board Archive. The archive API and folder names are internal storage details and keep their names.
- **Commands.** `node dev/build-board-harness.mjs` builds `dev/board-harness.html`; use `?scenario=commands-open` for the Settings editor and `dev/panel-harness.html?review=command&file=1` for the sidebar preview fixture. `tests/ui/board-commands.pw.ts` and `tests/ui/board-settings-review.pw.ts` cover validation, review, refusals and outcomes; the latter records real worker actions against a fake host. `tests/ui/board-workstreams-edit.pw.ts`, `tests/ui/board-teams-wizard.pw.ts` and `tests/ui/team-editor.pw.ts` cover picker links, draft/focus restoration and the standalone root workspace destination. Review against `docs/designs/project/FactoryCommandsStates.dc.html`. Serialize builds and harness writers; installed Mac QA is a separate owner-authorized check.
- **Covered so far.** The Factory Board's capacity states (`tests/ui/board-capacity.pw.ts`), limits states (`tests/ui/board-limits.pw.ts`), and notification and digest states (`tests/ui/board-notify.pw.ts`), the run report (`tests/ui/run-report.pw.ts`, `openRun`), run-command proposals and status (`tests/ui/run-command.pw.ts`), the Factory Board Archive (`tests/ui/board-archive.pw.ts`, with export, follow-up and reopen in `tests/ui/board-archive-*.pw.ts`), the sidebar shell and Runs tab (`tests/ui/shell.pw.ts` and `tests/ui/runs*.pw.ts`), and the Approvals tab (`tests/ui/approvals.pw.ts`, `openSidebar` with `?approvals=worker:<key>` or `?approvals=design:<key>`). Overview uses `tests/ui/overview.pw.ts` and `openOverview`; open `dev/panel-harness.html?sidebar=runs-none&overview=board` for its fixture. The staged Inbox uses `tests/ui/inbox.pw.ts` and `openInbox` (wrapping `openSidebar`); open `dev/panel-harness.html?sidebar=shell-stubs&inbox=board` for the board or change `inbox` for other scenarios. The Teams tab uses the panel harness; the team editor uses the standalone editor harness. Both have loaded and empty Playwright scenarios. Quiet hours and stall watch scenarios cover automation settings and three-limit Gates (`tests/ui/board-settings.pw.ts`), the Overview node (`board-overview.pw.ts`), banners and pause precedence (`board-shell.pw.ts`), sidebar banner and Inbox reason (`overview.pw.ts`), stalled cards (`approvals.pw.ts`, `board-approvals-view.pw.ts`), and nudge and quiet-window Activity rows (`board-activity.pw.ts`). **UI testing** settings, role panels, wizard and team states use `tests/ui/board-uitest.pw.ts` and `tests/ui/team-editor.pw.ts`; compare with `docs/designs/project/FactoryUiTestingStates.dc.html`.

  **Evidence.** `tests/ui/board-evidence.pw.ts` covers board Approvals, Activity and Archive retention settings; `tests/ui/approvals.pw.ts`, `tests/ui/run-report.pw.ts` and `tests/ui/board-archive.pw.ts` cover the sidebar, report and Archive states. Compare with `docs/designs/project/FactoryEvidenceStates.dc.html`. The fake host covers full-size open and Finder reveal independently; neither is proof of installed Mac support.

  **Jev settings.** `tests/ui/board-jev-settings.pw.ts` covers Decisions, the API sheet, Agents, text-only UI testing and the Jev-off sweeps. Compare with `docs/designs/project/FactoryJevStates.dc.html#settings`. On the installed board, **Set up the API** hands off to the Conductor sidebar (`api.openConductorPanel({ jevSetup: true })`) where sidebar panel identity authorizes Jev setup (`jev.verify: fromPanel`, `api.jevSaveSettings`). Board-side setup scenarios require Playwright's verified dashboard fixture.

  **Jev Approvals and Inbox.** `tests/ui/jev-approvals.pw.ts` covers advice, history, Undo, routing chips, held duplicate review, and installed board-to-sidebar hand-offs, including after disconnect. Compare with `docs/designs/project/FactoryJevStates.dc.html#approvals-inbox`. Open `dev/board-harness.html?scenario=advice-ui-below` for waiting advice or `dev/panel-harness.html?scenario=side-disconnected-owner-actions&sidebar=runs-none&approvals=worker:empty&inbox=board` and choose **Approvals** or **Inbox** for the owner actions. Installed sidebar panels open the Jev setup dialog via **API connection** in Approvals or via the board's **Open Conductor sidebar** hand-off.

  **Jev read-outs.** `tests/ui/jev-readouts.pw.ts` covers board and sidebar Overview, the digest, Activity and sidebar Undo hand-off, Workstreams, command judges and verdicts, Archive, and the never-connected sweep. `tests/ui/board-teams-wizard.pw.ts` and `tests/ui/team-editor.pw.ts` cover both role-start editors. Compare with `docs/designs/project/FactoryJevStates.dc.html#read-outs`. Open `dev/board-harness.html?scenario=overview-jev-popover` and select **Jev** for recent rounds, or use `?scenario=activity-jev-history-off` for saved history. Direct board Undo requires the verified dashboard fixture; the installed board hands off to sidebar Approvals.

## Origin

- Conductor began as a fork of [DueGin/orca-ensemble](https://github.com/DueGin/orca-ensemble) (MIT; keep its copyright notice in `LICENSE`). It has been independent since 0.8.2: no upstream remote, mirror branch, or inventory tracking. Evaluate useful upstream fixes or features individually and port them here by hand. The former inventory remains in Git history.
- Conductor is tailored to Rohit's workflow: members on a remote Orca host, built-in approval gates, evidence and baseline handling, chained sessions, and features from Orca Pod. Research and candidates are in `docs/fork-review.md` and `docs/orca-pod-feature-integration.md`; treat them as proposals until a plan in `docs/plans/` picks one up.

## Code Navigation (CodeGraph)

- The repo is indexed by CodeGraph (`.codegraph/`, local to each machine and not tracked in git; run `codegraph init` once on a new host). Use `codegraph_explore` (MCP) or `codegraph explore "<symbols or question>"` before grep or file reads to find symbols, callers and call paths.
- Run `codegraph impact <symbol>` before changing shared contracts (`src/shared/ipc.ts`, `src/shared/collab.ts`, `src/shared/team.ts`, `Store`), and `codegraph cycles` before opening a PR.
- CodeGraph can stop at the socket and IPC boundary or string-dispatched handlers; follow up with `rg` and `npm run typecheck` there.

## Branches and pull requests

- Work done directly on `main` (in this checkout, on the `main` branch) is committed and pushed to `origin/main`; it needs no PR.
- Work on any other branch reaches `main` through a PR on this repository (`gh pr create --repo Interstellar-code/orca-conductor`), merged with a merge commit (not squash), so commit hashes cited in plans and release notes stay valid.
- After every PR merge, delete its branch on GitHub and locally (`gh pr merge <n> --repo Interstellar-code/orca-conductor --merge --delete-branch`, or `git push origin --delete <branch>` and `git branch -d <branch>`), then switch to `main` and `git pull --ff-only`.
- `install` and `install-next` hold only the plugin files Orca downloads. Only `scripts/publish-install.mjs` writes them; never commit to them, merge them into `main`, or create a tag named `install`. For releases after 0.12.7, `vX.Y.Z` points to `install` and `source/vX.Y.Z` to `main`, so use the `source/` tag for commit ranges. A new file the plugin needs at runtime goes in `INSTALL_PATHS` in that script. Release steps: README, "Development", and `docs/plans/PluginInstallBranch.md`.

## Decisions and options

- Whenever you offer options for the user to choose from (architecture, storage, scope, next step), name your recommended option and why in one or two lines, then let the user choose.
- Present the choice with the interactive options picker (`AskUserQuestion`) where the harness has one, with the recommended option first and marked "(Recommended)"; plain chat otherwise.

## Plans and review files

- Plans live in `docs/plans/<name>.md`. Every plan gets a separate review by an agent that did not write it before a team builds from it.
- Review files for a plan go in the same folder, named after it, never in the repo root: `<name>.review.jsonl` (one finding per line: round, reviewer, severity, lines, issue, verdict, edit, outcome). Prefer JSON or JSONL over Markdown reports. A brief or draft for a document still being written takes the name the document will have.
