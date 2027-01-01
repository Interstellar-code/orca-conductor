# Changelog

All notable changes to Orca Conductor are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

See the [draft 1.0.0 release notes](docs/releases/1.0.0.md) for upgrade from 0.15.6, rollback and known limits.

## [0.15.13] - 2027-01-01
### Changed

- **Plan approvals belong to one workspace:** approving a lead's plan in the panel now ties the approval to that lead's workspace. A lead in another workspace of the same project is refused, even with the same plan, and its card asks for its own approval. Approvals given with `orca-conductor approve` name no lead and still work from any workspace of the project, as do approvals given before this change. Going back to 0.15.12 or older after such an approval exists, even a used or withdrawn one, stops those versions from listing approvals or recovering unfinished ones; restore a copy of the Conductor state taken before the update ([#121](https://github.com/Interstellar-code/orca-conductor/issues/121)).

### Fixed

- Retry, Take over, Answer, Route and Confirm brief no longer show a failure when the action was saved but some follow-up work was not finished. The message says if work is still pending. Conductor finishes late activity records on its next check, and an unfinished Take over cleanup or brief record on its next start. Take over now also closes the old run and terminals in that case, and an answer is no longer forgotten while its activity record is late ([#350](https://github.com/Interstellar-code/orca-conductor/issues/350)).

- Two intake tests no longer race a short lock wait or read the sweep result before it is saved on a busy machine ([#341](https://github.com/Interstellar-code/orca-conductor/issues/341)).

See the [0.15.13 release notes](docs/releases/0.15.13.md).

## [0.15.12] - 2026-12-31
### Added

- **Questions to you during a run:** a lead can ask you something with `agent-team ask-owner`. The question ends `orca-conductor wait` at once, also while members work, with the outcome `question`. `orca-conductor status` shows it until you answer with `orca-conductor say`, or in the lead's chat or Claude terminal. Members can't ask you directly; they go through the lead ([#296](https://github.com/Interstellar-code/orca-conductor/issues/296)).

See the [0.15.12 release notes](docs/releases/0.15.12.md).

## [0.15.11] - 2026-12-31
### Added

- **Changing a task's files:** a lead can now replace the file list of an existing task with `agent-team tasks` (`update` with `files`; an empty list clears it). File claims follow the new list, and a list that overlaps another working member's files is refused without changing the task. A member that is working on the task is told its new files and which ones it no longer holds ([#294](https://github.com/Interstellar-code/orca-conductor/issues/294)).

### Fixed
- Approve, Send back and Undo no longer show a failure when the action was saved but its activity record was not written yet. The message says some records are still pending, and Conductor writes them on a later check ([#326](https://github.com/Interstellar-code/orca-conductor/issues/326)).
- Owner actions in the sidebar wait up to 60 seconds for Conductor's answer, like other requests, before they say the outcome is unknown ([#326](https://github.com/Interstellar-code/orca-conductor/issues/326)).
- Plan selections, factory settings, model limits and Inbox actions wait up to two seconds for another save instead of failing after 80 ms. The busy message no longer blames another worker when the same worker holds the lock ([#326](https://github.com/Interstellar-code/orca-conductor/issues/326)).

See the [0.15.11 release notes](docs/releases/0.15.11.md).

## [0.15.10] - 2026-12-31
### Fixed
- Factory pause and approval saves wait for ordinary shared-lock contention instead of failing after 80 ms. Full-speed test fixtures also allow time for socket requests and drain command recovery before deleting their state ([#300](https://github.com/Interstellar-code/orca-conductor/issues/300)).
- When Orca stops Conductor, manual commands, notifications and team decisions still being saved also get time to finish ([#342](https://github.com/Interstellar-code/orca-conductor/pull/342)).

See the [0.15.10 release notes](docs/releases/0.15.10.md).

## [0.15.9] - 2026-12-28
### Added
- The plan-build team checks a plan's file limits before the build starts ([#295](https://github.com/Interstellar-code/orca-conductor/issues/295)).

### Fixed
- Reading or saving command results waits up to two seconds for another save, like other saves do. Before, it failed after 80 ms ([#314](https://github.com/Interstellar-code/orca-conductor/issues/314)).
- A rejected plan that moves on to a gate while Build recovers now sends the "waiting" notification ([#290](https://github.com/Interstellar-code/orca-conductor/issues/290)).
- When Orca stops Conductor, writes still in progress get up to 1.5 seconds to finish before the worker ends ([#292](https://github.com/Interstellar-code/orca-conductor/issues/292)).
- The sidebar and Factory Board no longer reread the whole event log on every refresh. Conductor reads each month once and then only new events, which cuts its CPU use with a long history.
- Conductor starts faster when many old approval audit files exist: it delivers them after start-up instead of before. Nothing is deleted.

See the [0.15.9 release notes](docs/releases/0.15.9.md).

## [0.15.8] - 2026-12-28
### Changed
- Approval actions no longer reread every old audit file. Each delivered file is read once per start, and delivered files older than 90 days move into one archive file, `approval-audit-archive.jsonl`. Nothing is deleted, and undelivered files never move ([#118](https://github.com/Interstellar-code/orca-conductor/issues/118)).

See the [0.15.8 release notes](docs/releases/0.15.8.md).

## [0.15.7] - 2026-12-28
### Fixed
- An item that waited in the queue longer than the Escalate-after limit is no longer escalated as soon as it gets a slot. The limit now counts from when the item enters its first block ([#323](https://github.com/Interstellar-code/orca-conductor/issues/323)).
- When a team's lead stops or a check command times out, **Answer yes** and **Answer no** on the approval card work again. Before, both were off and the item could not move on ([#327](https://github.com/Interstellar-code/orca-conductor/issues/327)).

See the [0.15.7 release notes](docs/releases/0.15.7.md).

## [0.15.6] - 2026-12-27
### Fixed
- A factory stage can no longer finish as done, and an item can no longer pass the Release gate, while its worktree has uncommitted changes. The lead is told which files to commit, and the Release gate names the branch to merge ([#313](https://github.com/Interstellar-code/orca-conductor/issues/313), [#318](https://github.com/Interstellar-code/orca-conductor/pull/318)).
- `orca-conductor help` lists `skills` and `skills rescan` ([#291](https://github.com/Interstellar-code/orca-conductor/issues/291), [#317](https://github.com/Interstellar-code/orca-conductor/pull/317)).

See the [0.15.6 release notes](docs/releases/0.15.6.md).

## [0.15.5] - 2026-12-24
### Fixed
- Saves no longer collide because of a large history file. Adding a factory event read the whole month's file while holding the state lock; it now reads only what was added since the last event ([#306](https://github.com/Interstellar-code/orca-conductor/pull/306)).
- A scheduled intake sweep that finds nothing no longer writes a history event. The Board still shows when the last sweep ran ([#306](https://github.com/Interstellar-code/orca-conductor/pull/306)).
- A busy state lock no longer shows as "Intake sweep failed". Intake, work item and history saves wait up to two seconds for another save, and Settings says that the next sweep tries again ([#306](https://github.com/Interstellar-code/orca-conductor/pull/306)).

### Changed
- Removed unused internal code ([#307](https://github.com/Interstellar-code/orca-conductor/pull/307), [#308](https://github.com/Interstellar-code/orca-conductor/pull/308), [#311](https://github.com/Interstellar-code/orca-conductor/pull/311)).

See the [0.15.5 release notes](docs/releases/0.15.5.md).

## [0.15.4] - 2026-12-24
### Fixed
- The Factory Board Inbox loads routes and duplicate checks again. The worker refused that request from the Board, and a test now compares the requests in the built Board with the worker's list ([#304](https://github.com/Interstellar-code/orca-conductor/pull/304)).
- The Inbox waits up to two seconds for a save in progress, and checks again after a few seconds instead of five minutes when the queue is still locked ([#304](https://github.com/Interstellar-code/orca-conductor/pull/304)).

See the [0.15.4 release notes](docs/releases/0.15.4.md).

## [0.15.3] - 2026-12-24
### Changed
- The plugin is now named **Conductor for Orca**, with a corrected description and author ([#297](https://github.com/Interstellar-code/orca-conductor/pull/297)).
- **End** on the pinned run is now **Stop tracking** and asks for confirmation ([#299](https://github.com/Interstellar-code/orca-conductor/pull/299)).

### Fixed
- The factory no longer stays blocked by "The intake queue is locked" after Orca quits or kills the plugin during a save. Shutdown waits for a save in progress, a lock always carries its owner, and a lock whose owner is proven gone is set aside automatically ([#301](https://github.com/Interstellar-code/orca-conductor/issues/301), [#302](https://github.com/Interstellar-code/orca-conductor/pull/302)).
- The run report shows a message when Orca cannot show an agent's terminal ([#299](https://github.com/Interstellar-code/orca-conductor/pull/299)).
- Factory Board labels have enough contrast, the Workstreams block panel shows plain values, and Overview, Activity, Runs, Teams, Settings and Archive have smaller fixes ([#298](https://github.com/Interstellar-code/orca-conductor/pull/298)).

See the [0.15.3 release notes](docs/releases/0.15.3.md).

## [0.15.2] - 2026-12-22
### Added
- Offline release checks: `npm run check:dist` (rebuilds `dist/` in isolation and compares against tracked bundles), `node scripts/check-links.mjs` (local Markdown links and images), and `node scripts/upgrade-check.mjs` (saved-state snapshot and compare before/after an upgrade) ([#285](https://github.com/Interstellar-code/orca-conductor/pull/285)).
- This repository's Software Factory setup: Docs workstream (`.conductor/workstreams/docs.flow.json`), `links` and `demo` commands, demo app address, capacity of at most 4 items in flight (2 development, 1 support, 1 docs), and quiet hours (`22:00` to `07:00`) ([#285](https://github.com/Interstellar-code/orca-conductor/pull/285)).
- Playwright browser tests for five more Factory Board Overview states (`needs-you`, `many-teams`, `teams-error`, `events-error`, `dismissed-tip`) ([#285](https://github.com/Interstellar-code/orca-conductor/pull/285)).

### Fixed
- `orca-conductor` no longer treats a factory team's brief as waiting for a person's confirmation ([#285](https://github.com/Interstellar-code/orca-conductor/pull/285)).
- Worker collaboration and command failures now go through Orca's host logger ([#285](https://github.com/Interstellar-code/orca-conductor/pull/285)).

See the [0.15.2 release notes](docs/releases/0.15.2.md).

## [0.15.1] - 2026-12-22
### Changed
- **Jev API setup in Conductor sidebar:** enabled live Jev setup (`jevSetKey`, `jevRefreshModels`, `jevTest`, `jevDisconnect`, `jevRecover`) and direct Jev settings saves (`api.jevSaveSettings` for `jev.model` and `jev.enabled`) in the Conductor sidebar using the same sidebar panel check (`fromPanel`) that Approvals and Settings reviews trust.
- **Board-to-sidebar setup hand-off:** clicking **Set up the API → Open Conductor sidebar** in Factory Board › Settings › Decisions now opens the Conductor sidebar and launches the Jev API setup dialog automatically.

See the [0.15.1 release notes](docs/releases/0.15.1.md).

## [0.15.0] - 2026-12-22
### Added
- **Project commands (`F20.1`, `F20.2`):** named commands in `.conductor/factory.json` with exit-code and fail-closed result-file modes, Settings › Commands editor and sidebar review, manual command execution records (never engine inputs), and Workstreams/Teams command pickers ([#272](https://github.com/Interstellar-code/orca-conductor/pull/272), [#273](https://github.com/Interstellar-code/orca-conductor/pull/273)).
- **UI testing and evidence (`F21.1`, `F21.2`, `F21.3`):** UI-testing role settings, app-under-test lifecycle locks, run/task/check-scoped evidence capture and retention under `~/.orca-conductor/`, and evidence viewers across sidebar Approvals, the run report, and Factory Board Approvals, Activity, and Archive ([#274](https://github.com/Interstellar-code/orca-conductor/pull/274), [#277](https://github.com/Interstellar-code/orca-conductor/pull/277), [#279](https://github.com/Interstellar-code/orca-conductor/pull/279)).
- **Jev decision assistance (`F22.1`, `F22.2`, `F22.3`, `F22.4a`–`c`):** rule-first `askDecision` seam, TypeSafe AI Jev integration and fallback wiring, per-project decision log with owner Undo journal and digest section, Settings › Decisions & API sheet, Approvals/Inbox advice, routing chips and duplicate checks, and Jev read-outs across Overview, Activity, Workstreams, role start, Commands, Archive (including Markdown export), and Digest ([#276](https://github.com/Interstellar-code/orca-conductor/pull/276), [#278](https://github.com/Interstellar-code/orca-conductor/pull/278), [#280](https://github.com/Interstellar-code/orca-conductor/pull/280), [#281](https://github.com/Interstellar-code/orca-conductor/pull/281), [#282](https://github.com/Interstellar-code/orca-conductor/pull/282), [#283](https://github.com/Interstellar-code/orca-conductor/pull/283), [#284](https://github.com/Interstellar-code/orca-conductor/pull/284)).
- **M6 foundations (`S3`, `D6`):** shared factory decision & UI-testing foundations and design-canvas specifications ([#269](https://github.com/Interstellar-code/orca-conductor/pull/269), [#270](https://github.com/Interstellar-code/orca-conductor/pull/270)).

See the [0.15.0 release notes](docs/releases/0.15.0.md).

## [0.14.1] - 2026-12-17
### Fixed
- Runs whose lead has ended and whose worktree was removed now close by themselves, instead of staying "working" because Orca no longer knows their members' terminals.

See the [0.14.1 release notes](docs/releases/0.14.1.md).

## [0.14.0] - 2026-12-17
### Added
- Factory Board Overview: Pause and Resume for a single project with a review in the sidebar, a closable intro tip and a status legend ([#266](https://github.com/Interstellar-code/orca-conductor/pull/266)).
- Workstreams: stage blocks show the lead's agent and model, effort, number of roles and rework limit ([#266](https://github.com/Interstellar-code/orca-conductor/pull/266)).
- Sidebar Overview lists active runs started outside a workstream as direct runs.

### Changed
- The sidebar Inbox links to the Factory Board instead of showing switched-off forms, and Runs opens on the list that has the active runs.
- Intake sweeps that found nothing share one row in the sidebar's Recent activity, also for projects with intake off.

### Fixed
- Notification state and sweep events are no longer written after the plugin stops ([#266](https://github.com/Interstellar-code/orca-conductor/pull/266)).
- A failed team preset read in Workstreams shows an error with Retry ([#266](https://github.com/Interstellar-code/orca-conductor/pull/266)).

See the [0.14.0 release notes](docs/releases/0.14.0.md).

## [0.13.0] - 2026-12-17
### Added
- Software Factory runs unattended: limit detection, capacity and quiet-hour holds, stall watch, a skill check at stage start, and notifications with a daily digest ([#263](https://github.com/Interstellar-code/orca-conductor/pull/263), [#264](https://github.com/Interstellar-code/orca-conductor/pull/264)).

See the [0.13.0 release notes](docs/releases/0.13.0.md).

## [0.12.9] - 2026-12-16
### Fixed
- The Factory flow on the Overview draws arrows from Conductor to idle Shared teams and to direct runs, like those to workstream teams ([#261](https://github.com/Interstellar-code/orca-conductor/pull/261)).

See the [0.12.9 release notes](docs/releases/0.12.9.md).

## [0.12.8] - 2026-12-16
### Changed
- Orca downloads only the files the plugin needs: 45 files and about 10.6 MB instead of the full repository at about 49 MB. Releases are published to a small `install` branch; `main` stays the full source. From this release the tag `vX.Y.Z` names the commit on `install` and `source/vX.Y.Z` the commit on `main` ([#259](https://github.com/Interstellar-code/orca-conductor/pull/259)).

No change to how Conductor works. See the [0.12.8 release notes](docs/releases/0.12.8.md).

## [0.12.7] - 2026-12-16
### Changed
- The Factory Board Archive follows its approved design: one filter line, a full-height list and detail, clearer actions, and empty states that say what to do ([#257](https://github.com/Interstellar-code/orca-conductor/pull/257)).

### Fixed
- Orca can install and update the plugin again: the repository had grown past Orca's 52,428,800-byte limit, so 0.12.6 could not be installed. Tracked PNGs are recompressed losslessly, and a test now fails before the limit is reached.
- Archive notes show bold text, lists and headings instead of raw Markdown, and no longer repeat the run's title ([#257](https://github.com/Interstellar-code/orca-conductor/pull/257)).

See the [0.12.7 release notes](docs/releases/0.12.7.md).

## [0.12.6] - 2026-12-16
Orca cannot install this version; use 0.12.7.

### Added
- Edit Intake, Archive, Gates and guardrails, and Decisions settings on the Factory Board. The sidebar shows old and new values and must confirm before anything is saved ([#251](https://github.com/Interstellar-code/orca-conductor/pull/251)).
- Direct runs on the Overview: live runs started outside a workstream, each opening in the Runs tab ([#253](https://github.com/Interstellar-code/orca-conductor/pull/253)).
- Teams page actions: edit teams, presets and sessions, delete safely, and pick a team ([#246](https://github.com/Interstellar-code/orca-conductor/pull/246)).
- Factory flow badges on the Overview filter the diagram to one group ([#254](https://github.com/Interstellar-code/orca-conductor/pull/254)).
- `npm run demo`: a clickable demo of the sidebar and board with an Old/New switch ([#248](https://github.com/Interstellar-code/orca-conductor/pull/248)).

### Changed
- Plan review is one pass by a separate reviewer who did not write the plan. It replaces the two EGM verdicts and needs no extra skill. The plan header is now `Review: required`; `egm-required` is still read as the same. Import needs one passing `review` verdict for the exact plan bytes, so plans with only the old `egm` and `readiness` verdicts need a new review. Old passes never count; an old failed verdict for the exact current bytes still blocks, and a malformed old verdict line is refused. The Plan review team no longer has an `egm-check` role, and the Development workstream's Planning stage no longer names the EGM skills.
- Projects with their own copy of the Plan review team (`.conductor/teams/plan-review.team.json`) or the Development workstream (`.conductor/workstreams/development.flow.json`) must update those copies: remove the `egm-check` role and the `egm-draft` and `egm-review` skills, and have the reviewer return the single `review` verdict. Conductor does not change project copies.
- Teams, Runs, Settings and Activity on the Factory Board follow their approved designs ([#245](https://github.com/Interstellar-code/orca-conductor/pull/245), [#247](https://github.com/Interstellar-code/orca-conductor/pull/247), [#250](https://github.com/Interstellar-code/orca-conductor/pull/250), [#252](https://github.com/Interstellar-code/orca-conductor/pull/252)).
- The board's project switch sits at the right of the badge row, and the Workstreams block palette has the design's markers and help text ([#254](https://github.com/Interstellar-code/orca-conductor/pull/254)).
- This repository tracks its own stage teams ([#249](https://github.com/Interstellar-code/orca-conductor/pull/249)).

### Fixed
- Open factory, Open Teams and Open Archive switch to the workspace the board opens in; from a worktree the click seemed to do nothing ([#248](https://github.com/Interstellar-code/orca-conductor/pull/248)).
- The header and Overview counts refresh on changes and every 15 seconds, so "Waiting on you" no longer stays after an approval ([#251](https://github.com/Interstellar-code/orca-conductor/pull/251)).
- Workstreams Fit shows the whole flow; "All projects" keeps the project you were viewing; the automations count includes only those switched on; the last approval message goes away after 5 minutes unless it can be undone ([#254](https://github.com/Interstellar-code/orca-conductor/pull/254)).
- Shortened text no longer cuts an emoji in half, which made `orca-conductor sessions --json` unreadable for strict JSON readers such as `jq` ([#255](https://github.com/Interstellar-code/orca-conductor/pull/255)).

See the [0.12.6 release notes](docs/releases/0.12.6.md).

## [0.12.5] - 2026-12-15
### Added
- Stop eligible local runs from the sidebar without deleting their worktree. Runs without verified dedicated terminals keep End ([#238](https://github.com/Interstellar-code/orca-conductor/pull/238), [#240](https://github.com/Interstellar-code/orca-conductor/pull/240)).
- Pause or resume all local Factory Board projects after reviewing the exact projects in the Conductor sidebar. Partial failures are reported by project ([#239](https://github.com/Interstellar-code/orca-conductor/pull/239)).
- Factory Board Inbox actions: prepare a request, publish an optional GitHub issue, send issues, sweep, and review duplicates, each confirmed in the sidebar ([#220](https://github.com/Interstellar-code/orca-conductor/pull/220), [#225](https://github.com/Interstellar-code/orca-conductor/pull/225)).
- Edit Workstreams on the Factory Board with an impact preview and recoverable drafts. Save and Delete need sidebar confirmation ([#226](https://github.com/Interstellar-code/orca-conductor/pull/226), [#237](https://github.com/Interstellar-code/orca-conductor/pull/237)).
- Keyboard navigation and named pan and zoom controls on the Workstreams canvas ([#223](https://github.com/Interstellar-code/orca-conductor/pull/223)).
- Open a member's pending question from the run report ([#235](https://github.com/Interstellar-code/orca-conductor/pull/235)).

### Changed
- Workstreams uses one canvas for viewing and editing ([#222](https://github.com/Interstellar-code/orca-conductor/pull/222), [#241](https://github.com/Interstellar-code/orca-conductor/pull/241)).
- Teams and History moved from the sidebar to the Factory Board; the sidebar keeps four tabs ([#236](https://github.com/Interstellar-code/orca-conductor/pull/236)).
- Polished the Board's Overview and Approvals tabs ([#243](https://github.com/Interstellar-code/orca-conductor/pull/243)).
- Compressed tracked PNGs losslessly to fit Orca's plugin size limit ([#242](https://github.com/Interstellar-code/orca-conductor/pull/242)).

### Fixed
- The Factory Board follows scope changes made in the sidebar and asks before discarding an unsaved team draft ([#221](https://github.com/Interstellar-code/orca-conductor/pull/221)).
- Scheduled factory and intake sweeps hold the work lock for less time and no longer overlap ([#224](https://github.com/Interstellar-code/orca-conductor/pull/224)).
- Board Teams, Runs, Settings, Archive, and Activity: selection, refresh, error, and navigation fixes ([#227](https://github.com/Interstellar-code/orca-conductor/pull/227), [#228](https://github.com/Interstellar-code/orca-conductor/pull/228), [#229](https://github.com/Interstellar-code/orca-conductor/pull/229), [#230](https://github.com/Interstellar-code/orca-conductor/pull/230), [#231](https://github.com/Interstellar-code/orca-conductor/pull/231)).
- Workstreams camera jumps and focus in the team summary dialog ([#232](https://github.com/Interstellar-code/orca-conductor/pull/232)).

See the [0.12.5 release notes](docs/releases/0.12.5.md).

## [0.12.1] - 2026-12-14
### Added
- Factory Board Archive reopen backend (`WorkItems.reopen`, `reopenArchivedItem`), per-project protection locking (`acquireProjectProtectionLock`), and board team-file editing (`readBoardTeamFile`, `saveBoardTeamFile`, `deleteBoardTeamFile`) ([#216](https://github.com/Interstellar-code/orca-conductor/pull/216)).
- Wired Factory Board Archive reopen and follow-up workflows, Teams editing wizard with unsaved draft guards on project scope changes, and background retention service (`src/worker/retention.ts`) ([#217](https://github.com/Interstellar-code/orca-conductor/pull/217)).
- Diagnostic logging (rate-limited once per minute per handler, surface, and contribution ID, without payloads) for owner calls sent from outside the sidebar panel ([#218](https://github.com/Interstellar-code/orca-conductor/pull/218)).

### Changed
- Factory Board Approvals tab is now explicitly view-only with an "Open in the Conductor panel" action (`openConductorPanel`), keeping owner authority in the sidebar panel and owner-terminal code flow; updated `Factory.dc.html` design canvas ([#218](https://github.com/Interstellar-code/orca-conductor/pull/218), `docs/plans/2026-12-14-batch-e-owner-frame.md`).
- Polished Factory Board Archive, Settings, Overview, and other controls with desktop screenshot references, and required fresh owner confirmation after revising a follow-up brief while preserving formed roles ([#217](https://github.com/Interstellar-code/orca-conductor/pull/217)).

### Fixed
- Refused owner calls outside the sidebar panel now return distinct errors (`GRANT_WRONG_SURFACE` for wrong frame, `GRANT_FORBIDDEN` for non-owner, and specific messages for invalid input or stale cards), and refused `pendingGrants` reads no longer write audit files ([#185](https://github.com/Interstellar-code/orca-conductor/issues/185), [#218](https://github.com/Interstellar-code/orca-conductor/pull/218)).

See the [0.12.1 release notes](docs/releases/0.12.1.md).

## [0.12.0] - 2026-12-14
### Added
- The Factory Board: a custom editor with nine tabs, opened with the "Conductor: Open Factory Board" command, with scoped reads and deep links; owner-only writes stay on verified surfaces; live acceptance in Orca is still pending ([#189](https://github.com/Interstellar-code/orca-conductor/pull/189), [#195](https://github.com/Interstellar-code/orca-conductor/pull/195), [#199](https://github.com/Interstellar-code/orca-conductor/pull/199), [#202](https://github.com/Interstellar-code/orca-conductor/pull/202), [#204](https://github.com/Interstellar-code/orca-conductor/pull/204), [#206](https://github.com/Interstellar-code/orca-conductor/pull/206)).
- Board Activity, Settings, Teams wizard and Archive retention models, and the role start conditions and gate model ([#196](https://github.com/Interstellar-code/orca-conductor/pull/196), [#197](https://github.com/Interstellar-code/orca-conductor/pull/197), [#198](https://github.com/Interstellar-code/orca-conductor/pull/198), [#200](https://github.com/Interstellar-code/orca-conductor/pull/200), [#203](https://github.com/Interstellar-code/orca-conductor/pull/203), [#205](https://github.com/Interstellar-code/orca-conductor/pull/205)).
- Archive keeps run-close evidence, shows validated retention settings and which lead and item actions are allowed, and links archived items and runs to filtered Activity ([#207](https://github.com/Interstellar-code/orca-conductor/pull/207), [#211](https://github.com/Interstellar-code/orca-conductor/pull/211), [#212](https://github.com/Interstellar-code/orca-conductor/pull/212), [#213](https://github.com/Interstellar-code/orca-conductor/pull/213), [#214](https://github.com/Interstellar-code/orca-conductor/pull/214)).
- Parked work returns through verified sidebar Approvals; a run's worktree opens from the board; the team editor uses the wizard ([#208](https://github.com/Interstellar-code/orca-conductor/pull/208), [#209](https://github.com/Interstellar-code/orca-conductor/pull/209), [#210](https://github.com/Interstellar-code/orca-conductor/pull/210)).
- `orca-conductor version` and `--version` report the bundle version, also with Orca closed ([#79](https://github.com/Interstellar-code/orca-conductor/issues/79), [#201](https://github.com/Interstellar-code/orca-conductor/pull/201)).
- `orca-conductor intake abandon <request-id>` clears a request stuck in flight and keeps a durable record ([#192](https://github.com/Interstellar-code/orca-conductor/pull/192)).

### Fixed
- Factory approvals, routing and stage checks are hardened, and CLI factory pause records a verified owner ([#190](https://github.com/Interstellar-code/orca-conductor/pull/190)).
- Intake recovers, persists and looks up GitHub issues more reliably, and `agent-team` passes exit codes through ([#192](https://github.com/Interstellar-code/orca-conductor/pull/192)).
- The preset store handles failures, seeding and ambiguous names ([#191](https://github.com/Interstellar-code/orca-conductor/pull/191)).
- Factory Pause is honoured before members launch ([#193](https://github.com/Interstellar-code/orca-conductor/pull/193)).
- Both launchers show general help with Orca closed, and help documents exit 4 under the intake and factory pending commands ([#83](https://github.com/Interstellar-code/orca-conductor/issues/83), [#159](https://github.com/Interstellar-code/orca-conductor/issues/159), [#201](https://github.com/Interstellar-code/orca-conductor/pull/201)).

### Changed
- The Factory canvas uses the waiting-on-checks status token throughout ([#194](https://github.com/Interstellar-code/orca-conductor/pull/194)).
- README factory section, contributor guidance and plan status were updated; sidebar chip and age copy moved into `strings.ts`; development typings refreshed ([#85](https://github.com/Interstellar-code/orca-conductor/issues/85), [#114](https://github.com/Interstellar-code/orca-conductor/issues/114), [#87](https://github.com/Interstellar-code/orca-conductor/issues/87), [#177](https://github.com/Interstellar-code/orca-conductor/issues/177), [#176](https://github.com/Interstellar-code/orca-conductor/issues/176), [#80](https://github.com/Interstellar-code/orca-conductor/issues/80), [#201](https://github.com/Interstellar-code/orca-conductor/pull/201)).

See the [0.12.0 release notes](docs/releases/0.12.0.md).

## [0.11.2] - 2026-12-13
### Fixed
- Panel owner actions (Approve, factory settings, routing rules) are recognised as coming from the panel again, instead of being refused with GRANT_FORBIDDEN ([#187](https://github.com/Interstellar-code/orca-conductor/pull/187)).
- The sidebar picks up a changed poll reader, clears a launch pin that never appears, and covers the Teams tab and team editor with Playwright tests ([#186](https://github.com/Interstellar-code/orca-conductor/pull/186)).

See the [0.11.2 release notes](docs/releases/0.11.2.md).

## [0.11.1] - 2026-12-13
### Fixed
- Prevent bursts of factory updates from overwhelming Orca's sidebar request limit. Refresh and Retry still work immediately ([#183](https://github.com/Interstellar-code/orca-conductor/pull/183)).

See the [0.11.1 release notes](docs/releases/0.11.1.md).

## [0.11.0] - 2026-12-13
### Added
- **M3 sidebar shell and live Runs tab (F11.1):** Staged the sidebar shell and live Runs tab ([#171](https://github.com/Interstellar-code/orca-conductor/pull/171), `docs/plans/M3F11.1-SidebarShellRuns.md`).
- **Sidebar activation and Approvals tab (F11.2):** Activated the sidebar and added the Approvals tab ([#178](https://github.com/Interstellar-code/orca-conductor/pull/178), `docs/plans/M3F11.2-ApprovalsTab.md`).
- **Read-only Inbox sidebar tab (F11.3):** Staged the read-only Inbox sidebar tab ([#180](https://github.com/Interstellar-code/orca-conductor/pull/180), `docs/plans/M3F11.3-InboxTab.md`). Production Inbox intake is read-only (Add, Send, Resume, and Sweep are disabled in Orca); this release does not claim M3 exit.
- **Sidebar Overview tab and factory controls (F11.4):** Added the sidebar Overview tab and factory pause/resume controls ([#181](https://github.com/Interstellar-code/orca-conductor/pull/181), `docs/plans/M3F11.4-OverviewTabPause.md`).
- **Factory context in run reports and Runs (F11.5):** Showed Factory context in run reports and Runs ([#179](https://github.com/Interstellar-code/orca-conductor/pull/179), `docs/plans/M3F11.5-RunReportFactoryLine.md`).
### Fixed
- Close factory stage runs without waiting for user acceptance ([#161](https://github.com/Interstellar-code/orca-conductor/pull/161)).
- Stop `tests/updates.test.ts` leaking `ECONNRESET` errors ([#162](https://github.com/Interstellar-code/orca-conductor/pull/162)).
- Keep the factory summary working when one project's `factory.json` is unreadable ([#163](https://github.com/Interstellar-code/orca-conductor/pull/163)).
- Count a timed-out gate's age from its gate visit ([#164](https://github.com/Interstellar-code/orca-conductor/pull/164)).
- Accept a stage result that arrives after the Escalate-after limit ([#165](https://github.com/Interstellar-code/orca-conductor/pull/165)).
- Report why the engine skips a project instead of stalling it silently ([#166](https://github.com/Interstellar-code/orca-conductor/pull/166)).
- Retry a stage launch that failed before the host saw it ([#167](https://github.com/Interstellar-code/orca-conductor/pull/167)).
- Skip a stray file in the approval folders and report a busy lock separately ([#168](https://github.com/Interstellar-code/orca-conductor/pull/168)).
- Keep the owner-code lockout across worker restarts ([#169](https://github.com/Interstellar-code/orca-conductor/pull/169)).
- Keep `api.state` under the host's 1 MiB limit ([#170](https://github.com/Interstellar-code/orca-conductor/pull/170)).
### Changed
- Factory settings and workstreams for the M2 exit walk ([#158](https://github.com/Interstellar-code/orca-conductor/pull/158)).
See the [0.11.0 release notes](docs/releases/0.11.0.md).

## [0.10.1] - 2026-12-11
### Fixed
- Approvals: a failed owner action releases its hold instead of blocking later approvals, a stuck approvals journal no longer stops the queue, one bad approval file no longer stops the engine or plugin start, and Undo of a try now refunds the rework try ([#155](https://github.com/Interstellar-code/orca-conductor/pull/155)).
- Engine: tick hooks run after a failed sweep, a brief read error no longer closes a running command, and recovery failures no longer halt the factory ([#156](https://github.com/Interstellar-code/orca-conductor/pull/156)).
### Changed
- Roadmap: M2 F5.7 to F10 marked done in 0.9.3 and 0.10.0; S0 results noted; M2 awaits its exit walk ([#134](https://github.com/Interstellar-code/orca-conductor/pull/134)).
See the [0.10.1 release notes](docs/releases/0.10.1.md).

## [0.10.0] - 2026-12-11
### Added
- **Routing rules and scheduled intake (M2 F7):** Pure routing matcher, default rule table, target resolution, and decision-rule evaluation; shared revision-guarded `.conductor/factory.json` rule validation; atomic item routing receipts, visit identities, and audit replay before admission; scoped `routing list|test|targets` reads, frame-only revisioned rule edits, and verified panel/CLI `intake route` actions; and scheduled intake sweep wired to the verified routing receipt port ([#126](https://github.com/Interstellar-code/orca-conductor/pull/126)).
- **Workstream engine and live views (M2 F8):** Pure workstream transition engine, stage exit checks, decision and stage-exit fallbacks, bounded rework counters, cross-flow handoffs, command-block shell marker parsing, and factory stage/Planning brief composition ([#127](https://github.com/Interstellar-code/orca-conductor/pull/127)); durable engine driver with admission locking, launch receipts, outbox replay, Orca terminal command runner, signed stage launches in item worktrees, fail-closed kickoff with single-grant reservation, unified 30 s sweep + 120 s liveness cadence, decision driver and PR checks port, flow-sync reconciliation, project-qualified `api.workstreams` / `orca-conductor workstreams show`, and Support & Development preset walk-throughs ([#128](https://github.com/Interstellar-code/orca-conductor/pull/128)).
- **Gates, rework limit, escalation, and pause (M2 F9):** Pure gate, rework-limit, and timer rules; authenticated gate service (`Approve`, `Send back`, `Retry`, and `Undo`/reopen under `work.lock`); engine pause/resume fencing and held starts; overdue gate and stage-time escalation; pause-enforced intake sweep and precheck; and scoped pause/gate API, CLI, and views ([#131](https://github.com/Interstellar-code/orca-conductor/pull/131)).
- **Unified Approvals queue and factory summary (M2 F10):** Unified Approvals queue contracts, forward `Coming up` gate walk, durable member plan vote events and `taken-over` end reason, serialized last-action authority journal, bound owner actions (`Approve`, `Send back`, `Undo`, `Retry`, `Take over`, `Answer`, `Route`), scoped read API, code-gated `orca-conductor approvals` and `factory summary` CLI commands, and `api.factorySummary` ([#132](https://github.com/Interstellar-code/orca-conductor/pull/132)).
### Changed
- Guided `plan-build` builders to use subagent helpers on 3+ file tasks (`e0682d9`, [#132](https://github.com/Interstellar-code/orca-conductor/pull/132)).
See the [0.10.0 release notes](docs/releases/0.10.0.md).

## [0.9.4] - 2026-12-10
### Fixed
- Terminal owner requests now lock out after five wrong codes across all requests (including unknown request IDs) for 30 s, doubling per lockout up to 15 min, dropping every open request, and decaying failures spaced more than 15 min apart; open requests are capped at 4 and requests at 10 per 5 min, rate-limited refusals write no audit row while the lockout itself writes one (`GRANT_RATE_LIMITED`). Plan approval scopes now record `entry` and refuse a start with a different entry; legacy records without `entry` match only plans without one (M2 F7.5 follow-up, [#95](https://github.com/Interstellar-code/orca-conductor/pull/95)).
### Changed
- Trimmed `.conductor/teams/` definitions (`plan-build`, `plan-build-omp`, `plan-draft`, `ui-build`) to open fewer tabs, add a `"Tabs this run opens:"` summary line to briefs, assign chained test/docs rows to `builder-core`, switch `reviewer` to a single diff-based review (`ownTab: true` on `plan-build-omp`), and streamline `plan-draft` to two roles ([#92](https://github.com/Interstellar-code/orca-conductor/pull/92)).
See the [0.9.4 release notes](docs/releases/0.9.4.md).

## [0.9.3] - 2026-12-10
### Added
- Manual and GitHub label intake (`intake add|resume|issues|send|pending|sweep|automations` and `factory pending`), durable source-keyed claims with interrupted-write recovery, argument-array `gh` client, intake sweep (fail-closed autonomous claims until routing receipt integration lands), and automation specifications (M2 F6, [#88](https://github.com/Interstellar-code/orca-conductor/pull/88)).
- Eight built-in Conductor preset teams seeded once on startup, preset copy-to-project by slug, and precedence/resolution wiring (M2 F5.7, [#90](https://github.com/Interstellar-code/orca-conductor/pull/90)).
- Signed approval records with private authenticated storage, journaled transitions and audit delivery, owner-only panel approval cards and interactive terminal CLI redemption, and approval-bound plan kickoff recovery (M2 F7.5, [#91](https://github.com/Interstellar-code/orca-conductor/pull/91)).
- Team-mode shared tabs for same-runtime fixed roles (`agent`, `model`, `effort`, `surface`) with `ownTab: true` opt-out, lazy role startup when tasks become ready, and optional `sessions: { shareTabs, lazyStart }` team-file settings ([#89](https://github.com/Interstellar-code/orca-conductor/pull/89)).
### Fixed
- Post-merge M2 F6 intake fixes: distinct `receipt-unwired` vs `intake-off` sweep skip reasons, resilient audit-append failure handling on `add`/`resume`/`pending`, repository-URL-derived claim/item keys for renamed repos, audit-time Send history checks to prevent double `labeled` events, 60 s `gh` timeout classified as an uncertain interruption, and optional `ApiDeps.intake` ([#93](https://github.com/Interstellar-code/orca-conductor/pull/93)).
### Changed
- Updated `plan-build` team configuration (`485d00f`, `0e6d799`) and recorded M2 plan review verdicts and S0 automations spike live findings (`613a5a1`, `6742f33`, `7e289a6`).
See the [0.9.3 release notes](docs/releases/0.9.3.md).

## [0.9.2] - 2026-12-10
### Fixed
- Regenerated `package-lock.json` so `npm ci` succeeds with the locked `esbuild` dependencies ([#72](https://github.com/Interstellar-code/orca-conductor/pull/72)).
### Changed
- Retired legacy fork tracking: removed the frozen `fork-inventory.json` and stale fork-tracking instructions from `AGENTS.md` and `.conductor/teams/*.team.json`, while preserving original `DueGin/orca-ensemble` attribution and keeping the inventory in Git history (`97aba11`).
- Docs-only updates to Milestone 2–7 plans, crosscheck reviews, and roadmap timeline ([#65](https://github.com/Interstellar-code/orca-conductor/pull/65)–[#71](https://github.com/Interstellar-code/orca-conductor/pull/71), [#73](https://github.com/Interstellar-code/orca-conductor/pull/73), [#74](https://github.com/Interstellar-code/orca-conductor/pull/74), and `9dd0242`).
See the [0.9.2 release notes](docs/releases/0.9.2.md).

## [0.9.1] - 2026-12-10
### Added
- Factory item and event contracts, serialized writer facade, project-scoped settings (`.conductor/factory.json`) and per-project pause state (`~/.orca-conductor/factory-state.json`), workstream flow schemas and graph validation, built-in flow presets (`Development`, `Support`, `Docs`), worker API handlers, and read-only/create-only `factory settings` and `workstreams` CLI commands (M2 F5.6, [#62](https://github.com/Interstellar-code/orca-conductor/pull/62)).
- Owner-operated Orca Automations spike probe kit (`scripts/spike-automations.mjs`) and findings template (`docs/plans/M2S0-AutomationsSpike.findings.md`) (M2 S0, [#63](https://github.com/Interstellar-code/orca-conductor/pull/63)).
### Changed
- Milestone 2–7 plans, reviews, and roadmap updates ([#41](https://github.com/Interstellar-code/orca-conductor/pull/41)–[#61](https://github.com/Interstellar-code/orca-conductor/pull/61)), M2 bootstrap team definition (`.conductor/teams/m2-bootstrap.team.json`), and removal of the retired `.agents/.gitignore`.
See the [0.9.1 release notes](docs/releases/0.9.1.md).

## [0.9.0] - 2026-12-09
### Changed
- Project team definitions, factory settings, and run-report links now use `.conductor/`. Existing checkouts need a one-time manual move; the plugin no longer reads project files from `.agents/`.
See the [0.9.0 release notes](docs/releases/0.9.0.md).

## [0.8.5] - 2026-12-09
### Changed
- README and catalog screenshots are real Orca captures; a new "Planned: Software Factory (designs)" section shows design-canvas boards, kept in `assets/images/` ([#39](https://github.com/Interstellar-code/orca-conductor/pull/39)).
- Roadmap and shipped plans note what each phase must do about project scope ([#38](https://github.com/Interstellar-code/orca-conductor/pull/38)).
See the [0.8.5 release notes](docs/releases/0.8.5.md).

## [0.8.4] - 2026-12-09
### Changed
- With **All projects** on, the Session tab's dropdown prefixes each session with its project name; an unknown project shows "Unknown project" ([#37](https://github.com/Interstellar-code/orca-conductor/pull/37)).
- README and catalog screenshots replaced with current Conductor screens; remaining Ensemble wording removed from the docs ([#36](https://github.com/Interstellar-code/orca-conductor/pull/36)).
See the [0.8.4 release notes](docs/releases/0.8.4.md).

## [0.8.3] - 2026-12-09
### Fixed
- A `start --plan` brief typed on a lead without a prompt marker (non-Claude agents) is confirmed ([#34](https://github.com/Interstellar-code/orca-conductor/pull/34)).
- The run report falls back to a workspace inside the lead's project when the lead's folder is gone (#34).
### Changed
- The panel's **Archive** tab is renamed **History**; rows whose record moved to the archive folder carry an **Archived** tag (#34).
- The **Session** and **History** tabs are scoped to the focused project, with a remembered **All projects** switch; sessions from deleted worktrees keep their project ([#35](https://github.com/Interstellar-code/orca-conductor/pull/35)).
- Ensemble names removed; the upstream fork link is cut and `fork-inventory.json` is frozen ([#33](https://github.com/Interstellar-code/orca-conductor/pull/33)).
See the [0.8.3 release notes](docs/releases/0.8.3.md).

## [0.8.2] - 2026-12-09
### Fixed
- The panel's **Archive** tab lists every closed run, live and archived, newest first. Runs reach the on-disk archive only after 80 newer closed runs, so the tab used to stay empty ([#31](https://github.com/Interstellar-code/orca-conductor/pull/31)).
- The **Session** tab no longer hides ended sessions when none is open: it shows "No open team session. N ended." with the **Show ended** toggle, and ended sessions in other workspaces can be picked (#31).
### Changed
- The fork repository is renamed to [Interstellar-code/orca-conductor](https://github.com/Interstellar-code/orca-conductor); links in the docs, manifest and team files point to it (GitHub redirects the old URL) (#31).
See the [0.8.2 release notes](docs/releases/0.8.2.md).

## [0.8.1] - 2026-12-09
### Fixed
- State kept across updates: the fork's install folder (`plugins/interstellar-code.conductor`) was not recognised, so each installed version kept its own `~/.orca-conductor` folder and an update started with no sessions or runs. All versions now share one folder, and the first start adopts the old per-version folders (session indexes merged, old folders kept) ([#29](https://github.com/Interstellar-code/orca-conductor/pull/29)).
- Leads whose terminal has closed now end: Orca reports a closed terminal without a status, so leads stayed open, their runs stayed active, and the panel showed the lead and members as "unknown". A lead ends after two missed liveness checks; members of an ended lead show "ended" (#29).
- Dependent tasks no longer stall: a task a member released while it could not start yet barred the only member of its role for good, so rounds finished with ready tasks left to do and runs ended partial. A sole member now gets a self-released task back once, never after being stopped or after a lead take-off (#29).
### Changed
- The lead drops every task it will not finish, with a reason, before closing a run, so the outcome is honest; a replaced run records the run that superseded it (`supersededBy`) (#29).
- Playwright tests for the panel's Archive tab, and the ui-build team's builder picks the harness opener per screen (#29).
See the [0.8.1 release notes](docs/releases/0.8.1.md).

## [0.8.0] - 2026-12-09
### Added
- Conductor plan template (`conductor-plan v1`) import via `orca-conductor start --plan` and `agent-team plan`, with single- and multi-phase support, `--phase` / `--entry` validation, `Review: egm-required` digest-bound verdict checks, level-5 risk stops, and blocking open-question checks (M2 F5.5, [#26](https://github.com/Interstellar-code/orca-conductor/pull/26)).
- Plan provenance (`path`, `digest`, `phase`, `source`) and persisted planning signals (seeded/added tasks, send-backs and retained feedback, plan returns, drops, reassigns, role changes, stalls, rounds) on live and archived runs (M2 F5.5, [#26](https://github.com/Interstellar-code/orca-conductor/pull/26)).
- **Plan and signals** panel in the standalone run report showing plan provenance, signal counters, retained send-back feedback disclosure, and distinct zero, legacy (not recorded), and non-template states (M2 F5.5, [#26](https://github.com/Interstellar-code/orca-conductor/pull/26)).
- Published `docs/plans/conductor-plan-template.md` and `docs/plans/shared-approval-contract.md` ([#26](https://github.com/Interstellar-code/orca-conductor/pull/26)).
### Changed
- Updated `docs/designs/project/RoadmapFeatures.dc.html` to link F5.5 to its merged plan (`d3b7ecf`).
See the [0.8.0 release notes](docs/releases/0.8.0.md).

## [0.7.5] - 2026-12-09
### Added
- Cross-lead runs list (`api.runs` and `orca-conductor runs`) listing live and archived runs with filters and cursor paging (F3, [#22](https://github.com/Interstellar-code/orca-conductor/pull/22)).
- Durable work items (`items/`), an append-only monthly event log (`events/<yyyy-mm>.jsonl`), `work.lock` write locking, `api.items`/`item`/`events` handlers, and read-only `orca-conductor items` and `events` commands (F5, [#23](https://github.com/Interstellar-code/orca-conductor/pull/23)).
- Run outcome, actual end time, and lead-override details in the Session view and standalone run report, plus an **Archive** tab in the Conductor panel with cursor paging and read-only archived reports (F2 UI, [#24](https://github.com/Interstellar-code/orca-conductor/pull/24)).
- Team files `.agents/teams/ui-build.team.json` and `.agents/teams/plan-draft.team.json`.
### Changed
- Replaced the release team with `.agents/teams/ship.team.json` and updated team routing and lead reply rules across project team files.
- Updated `src/ui/orca.ts` to infer frame call inputs for both required and optional handler parameters.
See the [0.7.5 release notes](docs/releases/0.7.5.md).

## [0.7.0] - 2026-12-08
### Added
- Runs record `endedAt`, `endReason` and an `outcome` derived from the task board; closing a run can override the outcome with a note (F2).
- Ended runs beyond the newest 80 move to `archive/` with an index instead of being deleted, and `archivedRuns` lists them (F2).
- Runs whose lead is gone close once their members are idle (F2).
- `.agents/factory.json` with a strict v1 schema and worker-internal read and atomic save (F4).
- `.agents/teams/plan-build-omp.team.json`, a plan-build team on OMP models.
### Changed
- The atomic file writer moved from the run store to `src/worker/atomic-write.ts` (F4).
See the [0.7.0 release notes](docs/releases/0.7.0.md).
## [0.6.0] - 2026-12-08

### Changed

- Ensemble is now Conductor in Orca, with new artwork and plugin ID `conductor`.
- `orca-conductor` replaces the public `orca-ensemble` command. Update scripts and use `ORCA_CONDUCTOR_SOCKET` for explicit socket overrides. `agent-team` and its wire format are unchanged.
- Conductor starts with fresh state under `~/.orca-conductor/` and fresh Orca settings and presets. Shared team files and local report-link paths are unchanged, but Conductor cannot reopen Ensemble runs.

Disable Ensemble before enabling a separate Conductor installation or development checkout, then start new agent sessions. See the [0.6.0 release notes](docs/releases/0.6.0.md).

## [0.5.16] - 2026-12-08

The fork's first release, on top of upstream v0.5.15 (`be9e38d`).

### Added

- Fork setup: `AGENTS.md` and `CLAUDE.md` agent guidelines, including the `upstream-fork` mirror branch rule.
- `fork-inventory.json` and its check, `scripts/fork-inventory-check.mjs`.
- Ensemble team files for plan builds and releases in `.agents/teams/`.
- Documentation: design canvas sources of the current UI, a fork review and Orca Pod feature notes (proposals, not features).

### Changed

- English only: the plugin's UI, agent instructions and tool text are no longer selectable by language ([#11](https://github.com/Interstellar-code/orca-conductor/pull/11)).
- Antigravity and Hermes agents always start in a terminal, whatever a team file says ([#9](https://github.com/Interstellar-code/orca-conductor/pull/9), [DueGin/orca-ensemble#13](https://github.com/DueGin/orca-ensemble/issues/13)).
- The README install command and the plugin's repository field (`orca-plugin.json`) now point at [Interstellar-code/orca-conductor](https://github.com/Interstellar-code/orca-conductor).

### Removed

- Chinese language support ([#11](https://github.com/Interstellar-code/orca-conductor/pull/11)): the Chinese prompts and UI strings, the **Agent language** setting, the language controls in the panel, team editor and run report, the Chinese README section and screenshots.
- The team file `language` key. Old team files that still have it load, and the key is ignored.
- The `orca-ensemble start --language` option: it now fails with the error `--language was removed: agents always work in English.`

### Fixed

- `agent-team` resolves its caller in a chat whose tool process several chats share (Antigravity, Hermes), and explains what to do when Orca can't tell which chat ran it ([#9](https://github.com/Interstellar-code/orca-conductor/pull/9), [DueGin/orca-ensemble#13](https://github.com/DueGin/orca-ensemble/issues/13)).
- Mail to a chat that belongs to an Orca bot is resent as `--type question` when Orca refuses the untyped send; send failures the plugin doesn't handle are logged ([#9](https://github.com/Interstellar-code/orca-conductor/pull/9), [DueGin/orca-ensemble#14](https://github.com/DueGin/orca-ensemble/issues/14)).
- A launch Orca refuses because the agent doesn't support the effort is retried without `--effort`, keeping the model, and the run says so ([#9](https://github.com/Interstellar-code/orca-conductor/pull/9), [DueGin/orca-ensemble#15](https://github.com/DueGin/orca-ensemble/issues/15)).
- A chat lead that isn't Claude can confirm a team-mode brief in its chat. Orca mail is never counted as the user's confirmation ([#9](https://github.com/Interstellar-code/orca-conductor/pull/9), [DueGin/orca-ensemble#16](https://github.com/DueGin/orca-ensemble/issues/16)).
