# M5 F19: Skills scan
Template: conductor-plan v1
Status: approved (Rohit, 2026-12-16)
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m5-build.team.json

## Goal

G1: The worker scans the Mac's skills and MCP servers per agent with `orca skills installed` and `orca mcp list`, keeps the result with its scan time in a machine-wide cache, rescans on demand, serves it through `api.skills`, and says "could not read" (never "none found") when Orca cannot answer.
G2: Settings › Skills draws the design's Skills screen for the Mac only: the scan line ("Mac 2 min ago") and Rescan, an agent filter, the table (skill or tool, kind, agents that can use it, given to), the warning line, "How a member gets its skills" in words that match what the launch really does, and no Ubuntu column.
G3: A skill or MCP server a role names but the Mac lacks shows a warning in the role panel, and a skill a stage names but the Mac lacks shows on the stage block; both are warnings, never errors that stop a save.
G4: A stage start checks the stage's skills against the scan: one case stops the item with a readable reason, every other case only warns, and the plan states which is which.
G5: The run report shows each member's "Skills: ..." line, with a missing skill marked, from what the member was started with.
G6: Every new state ships a harness scenario and a Playwright test, the lead and candidate question left open by F14.2 is answered, and MCP servers can be dropped from the scan without touching the rest.

## Overview
Roadmap context: F19, milestone M5 "Runs unattended". Part of [M5: Runs unattended](./M5-RunsUnattended.md): section 4 "F19 Skills scan", section 3.4 (the per-member skills line), 3.6 (the role panel warning), 3.7 (stage skills warning), 3.8 (Settings › Skills), section 5.1 (the worker side can start now) and decisions 8 and 10. Builds on [M4F14.2-RolePanelCapabilities.md](./M4F14.2-RolePanelCapabilities.md) (`Role.skills` and `Role.mcp`, `capabilityPlan`, the `ENFORCEMENT` table, `api.capabilityCatalog`, which today reads `orca mcp list` through `runCli` and returns `skills: null`; no adapter call for skills exists), [M4F15.1-SettingsShellIntakeAutomations.md](./M4F15.1-SettingsShellIntakeAutomations.md) (the Settings tab and `HIDDEN_SECTIONS`), [M4F13.1-WorkstreamsDisplay.md](./M4F13.1-WorkstreamsDisplay.md) (block tags), [M2F8-WorkstreamEngine.md](./M2F8-WorkstreamEngine.md) (`blocks[].skills`, `StageRunner`, `flow-problems`), [M3F11.5-RunReportFactoryLine.md](./M3F11.5-RunReportFactoryLine.md) and [M4F12.3-RunsTab.md](./M4F12.3-RunsTab.md) (the run report, where the skills line was hidden for F19), and [M4S1-BoardSpike.md](./M4S1-BoardSpike.md) finding M6 (not run; Requirement 1 holds the shapes read on 2026-12-16). All of these are merged. Settings PR 1 (#250, merged to `origin/main` as `bffa18b`, read-only) delivers `src/ui/board/settings/sections/<id>.tsx` and `sections/index.ts`. Settings PR 2 (#251, merged to `origin/main` as `f4d9f55`, `docs/plans/BoardSettingsProposeConfirm.md`) delivers the save path, the path registry and `controls.tsx` (`Switch`, `Stepper`, `SelectField`, `TextField`, `FieldError`); its "Extension contract" rules every Settings task here. Settled by the owner: a control only edits a draft ("Not saved. Now: <old value>"), "Review changes" proposes all drafts of the project at once and the sidebar confirms or declines the whole; the board never saves directly. PR 2 is on the shared M5 branch. Task 1, then Task 2, can start now; Gates 2 and 3 say what each other task waits for. It is read by F16.3 only through the shared Settings shell; the other M5 features do not depend on it.

Today nothing lists skills: `OrcaAdapter.installedAgents` (`src/worker/adapter.ts`) runs `orca agent installed` through `runCli`. Members in `RunView` and `RunDetail` (`src/shared/views.ts`) carry no skills, and the report's member tile (`Members` in `src/ui/run/report.tsx`) has a native title.

Screens (design boards, read in detail):

1. `docs/designs/project/Factory.dc.html`, Settings › Skills (`ss_skillsOn`, `skillsUi`; line numbers in this list are of commit `a687b1b`, since D4 took the M5 screens off the board). Teal tile, title "Skills", sub "What each agent can use, as Orca finds it on each host with `orca skills installed`. Give one to a role with its Skills switch in Teams › role, or to a stage on the Workstreams canvas." Right of the title: "Mac 2 min ago · Ubuntu 3 min ago" and "Rescan" (then "Rescanned just now"). Chip row: All, Claude, Codex, Gemini, OpenCode, OMP, and a count ("10 of 10 found", "7 of 10 usable by Claude"). Table: Skill or tool (name, source line such as "Orca, bundled"), Kind ("MCP tool", "Plugin skill", "Skill"), Agents that can use it (a pill per agent, dashed grey when it cannot), Hosts (Mac and Ubuntu pills, "Mac: missing"), Given to (up to three links such as "plan-build · builder-core" or "stage Planning", "+N more", "Not given to anyone"). Under it an amber line "N skills missing on Ubuntu; M are in use: a and b. ... Install them on Ubuntu and rescan." Then "How a member gets its skills: every agent has them named in its brief, with the path to each SKILL.md · Claude and OMP also load them at launch · tools such as CodeGraph are offered as MCP servers through Orca."
2. `docs/designs/src/wsflow/app.tsx` role panel: `CapField` (`:747-770`) shows the red "bad" chip for a name the agent cannot use, and the line "⚠ {names} is missing on the Ubuntu server. A member started there runs without it." (`:766`, MCP only). Stage skills are teal `wf-tag` chips on the block (`:62`) and a "Stage skills" field in the inspector (`:888`), "added to every role in this stage, even a role set to Only these".
3. The report's member tooltip in `Factory.dc.html` (`:818`): a teal line "Skills: impeccable, codegraph" between the member's note and its footer, on every member including the replacement.

What changes from the design (umbrella 3.4, 3.6, 3.8, decision 8): no Hosts or Ubuntu text; a skill the Mac lacks shows as one dashed "Not installed" pill in the agents cell and in the warning line; the role panel's missing-name line says "this Mac" and covers skills as well as MCP; the "How a member gets its skills" sentence is rewritten from `ENFORCEMENT`, because "path to each SKILL.md" and "Claude and OMP also load them at launch" are not true of M4's launch (F14.2 Decision 5). One row is new: "When a stage's skill is missing" (Requirement 11). D5 updates the canvas.

## Requirements
1. Scan. Run `orca skills installed --json` once and `orca mcp list --json` once, through two adapter calls that Task 2 adds. Shapes on Orca 1.4.310: skills take no agent argument and return `{ skills: [{ id, name, description, providers[], sourceKind: "home" | "plugin" | "bundled", sourceLabel }] }`, where `providers` holds only `claude`, `codex` and `agent-skills` (the shared folder), names carry no plugin prefix and one name can appear in several rows (merge them); MCP returns `{ servers: [{ name, agentsOff[] }] }`, as `capability-catalog.ts` already parses. Unparseable output returns `unreadable` with a fixed diagnostic, never raw output, a thrown error or an empty list.
2. Result and cache. One `SkillsScan` object: `scannedAt` (ISO, null before the first scan), `scanning`, `cli` ("ok" or "missing" when the orca CLI is not found), per agent `skills` ("ok", "unreadable" or "unsupported" when no `providers` value stands for that agent: Gemini, OpenCode and OMP unless S2 finding C3 maps them) with an error text, `mcp` ("ok", "unreadable", "unsupported" for an agent outside `mcpAgents`, or "off" when MCP scanning is switched off, Decision 4), and `entries[]` of `{ name, kind: "skill" | "plugin-skill" | "mcp", source, agents[] }`. It is held in memory and written to `~/.orca-conductor/skills-scan.json` (machine-wide: what is installed belongs to the Mac, not to a project), read on worker start so the first screen has a time. One scan runs at a time (a second call returns the first's promise), each Orca call times out at 20 s, and a failed part keeps its previous entries and records its error, so a flaky call never blanks the table.
3. Names and labels only. Entries carry names, kind, Orca's own source label and agent ids. SKILL.md contents, MCP commands, URLs, environment and sign-ins never leave the scan; the cache file has none (the same rule as F14.2 Requirement 8).
4. Present, missing, unknown. For an agent and a name, the answer is `found` when that agent's list is `ok` and holds the name, `missing` when it is `ok` and does not, and `unknown` when it is `unreadable`, `unsupported`, `cli` missing or never scanned. A name listed under `agent-skills` but not for the agent itself is `unknown` for an agent that C3 does not say reads that folder, also when another agent has it. An MCP server Orca does not list is `unknown`: Orca lists only servers registered in Orca, not those in an agent's own settings. So is a stage skill in `STAGE_TOOLS` (`["codegraph"]`, the MCP tool the shipped workstreams name as a stage skill), unless that agent's list holds it. Names match case-insensitively and a plugin prefix ("my-plugin:my-skill") matches its bare name. Only `missing` ever produces a warning or a stop; `unknown` produces one quiet line ("Skills have not been scanned on this Mac" or the error) and nothing else, except at a stage start, where it adds the warning "could not check {agent}" (Requirement 11). This is `skillStatus(scan, agent, name)` in `src/shared/skills.ts`, the one function every screen and the stage check call.
5. When it scans: at worker start in the background (it never delays activation or a stage), on Rescan, and before a stage-start check when there is no scan or it is older than 30 minutes (budget 15 s, then the check runs on what it has). Settings › Skills reads the cache and never scans by itself.
6. `api.skills({ projectId? })` (project selector as F15.1) returns `{ scan, entries, givenTo, problems }`: `givenTo` maps each name to the roles and stages of that project that name it (Requirement 7), `problems` lists the warnings of Requirements 9 to 11; without a `projectId` both are empty and the scan is still served, which is all the role panel needs. `api.skillsRescan({ projectId? })` starts a scan, resolves with the finished view, and a rejected call is an error, not "nothing new". `orca-conductor skills` prints the same view (`--json`, `--project`) and `orca-conductor skills rescan` forces a scan. After every scan the worker posts the `changed` event.
7. Given to. A name is given to a role when it is in that role's `skills.names` or `mcp.names` in the project's team files, and to a stage when it is in a flow block's `skills` (a stage names skills for the whole team). The label is `<team> · <role>` or `stage <title>`; a link opens the team (Teams; its route has no role field) or the block (Workstreams) through F12.1's `go`. Teams come from the project's team files and the presets its flows resolve.
8. Settings › Skills is `skills` in the F15.1 registry (group "Agents and tools", id as the board's `skills`) and its `HIDDEN_SECTIONS` row is removed (the registry comes from Settings PR 1). It draws, in the board's order: header and sub (Mac only), the scan line and Rescan, the agent filter and count, the table, the warning line, the new row of Requirement 11, "How a member gets its skills". Texts of the design stay word for word except the Ubuntu and host parts named above. Never scanned: "Not scanned yet" and a Rescan button. A scan that failed after an earlier good one: "Could not read skills from Orca: {reason}. Showing the scan from {age}." The warning line reads "{N} skills are given to roles or stages but not installed on this Mac: a and b. A role starts without them and Activity says so; a stage where no agent of its team has one stops the item (Settings below). Install them, then Rescan."
9. Role panel warning. In F14.2's Skills and MCP fields, a name with status `missing` for the role's agent gets a line under the field, in the amber `tz-hint-warn` style (`src/ui/team/team.css`): "⚠ {names} is not installed on this Mac. A member started with this role runs without it." For an MCP server the line is "⚠ {names} is turned off for {agent} in Orca. A member started with this role runs without it." It is separate from F14.2's red chip (the agent cannot use the name at all) and never blocks Save; it follows the agent selector live. `unknown` shows nothing in the panel. The same sentences are the Review step's warnings (F14.2 Requirement 11), so both read `skillStatus`.
10. Stage block warning. A team block whose `skills` hold a `missing` name shows that tag in the warning tone with the title "Not installed on this Mac", and its inspector panel says which agents of the team lack it. The read-only inspector and the edit inspector show the same warning data; it never blocks saving a flow. "Missing" for a block is per Requirement 11's definition of "nobody": a skill missing for only some of the team's agents is a quieter amber tag.
11. Stage start. `StageRunner.start` calls `stageSkillProblems(scan, block, team, { stageCheck, replacement })` before it launches, with the launch's `model` (F16.2b) already applied to the team's lead.
    - It **stops the item** (escalation code `skill-missing`, declared in F16.2 Task 2, with the reason "Stage {title}: skill {name} is not installed on this Mac for any agent in team {team}. Install it and Rescan, then retry.") only when all hold: the launch is not a replacement, `skills.stageCheck` is "escalate" (the default), the scan is `ok` for every agent the team uses, and `missing` is true for the lead and for every fixed role's agent. The card in Approvals offers Retry, which runs the check again, and Take over. A team with an agent that cannot be read therefore never stops (`m5-build` uses OMP, so today it only warns).
    - It **only warns** in every other case: the name is missing for some agents but not all, a role's own `skills` or `mcp` names are missing (Requirement 9), an MCP server is missing, the scan is stale, an agent's skills cannot be read (`unknown`: "could not check OMP"), the name itself is `unknown` for an agent that can be read ("could not check codegraph", once per name), or `skills.stageCheck` is "warn", or the launch is a replacement (`LaunchRequest.successorRunId` is set: a limit restart, or a Retry that goes through F16.2b's replacement intent). A stop there would leave the old lead's run open, and Retry would start a second lead beside it. The stage starts, the stage-start event carries `data.skillWarnings` (one joined string, as event data holds scalars only), and Activity shows one line, "Started Build with skills not installed on this Mac: codegraph", "Started Build; could not check OMP", or both joined by "; ". A stage that names no skill checks nothing and warns nothing.
    - Role-level skills and MCP names never stop anything (F14.2 Decision 6 and Q5: the scan can miss plugin skills, and the file is shared between machines).
    - The row "When a stage's skill is missing" in Settings › Skills is a `SelectField` that drafts `["skills", "stageCheck"]` for the Settings save path (`"escalate" | "warn"`, default `"escalate"`; labels "Stop the item (recommended)" and "Start anyway and warn"). It lives in `factory.json` section `skills`, added by F16.2's schema commit, which holds `stageCheck` only (no `rescanMinutes`; the 30-minute age is fixed here).
12. Member launch. Snapshot exact `block.skills` on the worker-held stage launch authority; initial lead creation consumes that structured snapshot plus its role names, never parses the brief. Fixed-role `dispatch` records role skills. Both record `skillsMissing` at launch, and the lead's note names missing skills; names stay in the brief. The lead's are `LeadSession.skills` and `skillsMissing` (`src/worker/store.ts`), since a run has no lead member; members keep theirs on `RunMember`; the report draws members only.
13. Run report. The member tile carries a teal "Skills: a, b" line from `members[].skills`; missing names read "(not installed)" in the warning tone. A member without skills shows no line or gap. Retired and replacement members both show the line; Task 6 proves replacement inherits the original's skills. The native title also carries the line for keyboard access.
14. Lead and candidates (F14.2 Q4). The lead's and candidates' panels keep no Skills or MCP switch.  The lead's panel gets one read-only line: "The lead uses whatever {Agent} has installed on this Mac. Stage skills reach it through its brief."
15. Hidden, not faked: Ubuntu or host text, the Hosts column, a skill installer button, Jev's skill row, SKILL.md paths or contents. A name the scan never listed appears as a row only when it is given to a role or stage, marked "Not installed".
16. Failures stay distinct: Orca CLI missing, a failing call, a timeout, unreadable output and the worker not answering each have their own sentence under `skills.*` in `src/ui/strings.ts`, in a `Banner` with Retry. All text is in `strings.ts`; styling uses kit tokens only.
17. Every new state has a harness scenario and a Playwright test (AGENTS.md "Rule for new UI"), at F12.1's three widths (1400, 1100, 800 px), light and dark, with a no-side-scroll check.

## Decisions
1. One scan module, one cache. F14.2's `api.capabilityCatalog` reads `skillsScan.snapshot()` instead of calling Orca itself, so Settings, the picker and the stage check agree; only `capability-catalog.ts` and `src/shared/capabilities.ts` change, and the catalogue's `skills: null` becomes the scan's list. `CapabilityFacts` and `CapabilityCatalogView` gain an optional list of unknown agents per kind (those whose list is not `ok`); `capabilityPlan` counts every name as usable for such an agent, also a name absent from the list, so it never marks a name red ("not found by Orca") from an `unknown`. A catalogue entry also gains optional `unknownFor` (agents whose `skillStatus` for that name is `unknown`), which `capabilityPlan` counts as usable; an MCP name with no entry is also usable, because Orca lists only its own servers, and it matches names with the same prefix rule as `skillStatus`. (applies to: 2, 3, 9)
2. The scan covers the Mac only (umbrella decision 8); `skills-scan.json` sits beside `limits.json` under `~/.orca-conductor/` because it describes the machine. (applies to: 2)
3. What blocks and what warns (Requirement 11). A stop is rare on purpose: a trusted scan and no agent on the team able to follow the stage. Everything the scan could have wrong, and everything per role, warns. The default is "escalate" because a stage that runs overnight without the skill the owner named is worse than a card in Approvals; one setting turns it to warn. The stop has its own code, `skill-missing`, with Retry and Take over, and an agent whose skills cannot be read never stops a stage: it starts with the warning "could not check {agent}". A replacement launch never stops either. Both settled by the owner (2026-12-16). (applies to: 1, 5, 7, 12)
4. MCP servers are their own task behind one constant: while it is off the scan reports `mcp: "off"` and the table and warnings show skills only. (applies to: 4)
5. Warnings, not errors, in the role panel and on blocks (F14.2 Q5); the names stay in the member's brief. (applies to: 6, 9, 10)
6. The "How a member gets its skills" text is built from `ENFORCEMENT` and `capabilityPlan`, so it cannot drift from the launch. F19 adds no enforcement; F14.2 owns what is held. (applies to: 8)
7. The lead and candidates keep no switches (Requirement 14, Q1). (applies to: 9)

## Design
### Scan module (applies to: 1, 2, 4)

`createSkillsScan({ adapter, now, file })` returns `{ snapshot(), scan({ force }), ensureFresh(maxAgeMs, budgetMs) }`; `adapter` is `Pick<OrcaAdapter, …>` as in `capabilityCatalog`, so tests inject fakes. A failed part merges with the old result, the cache is written through `atomic-write.ts`, and `changed` is posted. `src/shared/skills.ts` is pure: types, `skillStatus`, `stageSkillProblems`, `roleSkillWarnings`, the given-to builder.

### API, CLI, catalogue (applies to: 3)

`api.skills` joins the cache, the project's team files (`src/worker/teams.ts`), its flows (`blocks[].skills`) and `skillStatus`, through the handler module F14.1 uses; view types go in `src/shared/views.ts`. The CLI verbs are `case` lines in `src/worker/client.ts`; `src/shared/ipc.ts` is not edited.

### Stage check (applies to: 5)

`stageSkillProblems` returns `{ stop: string | null, warnings: string[] }`. `replacement` is true when `LaunchRequest.successorRunId` (F16.2b) is set. `StageRunner.start` runs `ensureFresh(30 min, 15 s)` first; on a stop it throws `StageRefused(reason, "skill-missing")` (a new member of its code union) before any launch, and the engine (`src/worker/engine.ts`) records the one `conductor/escalated` event as it does for other refusals. Otherwise it launches and the warnings travel on the `LaunchReceipt` into the engine's `stage-started` input and event data. The receipt is parsed at commit by the strict `flowLaunchSchema` (`src/worker/work-items.ts`), so its stage receipt gains optional `skillWarnings`.

Retry: for this refusal the engine also stores `awaiting.continuation = { kind: "same-stage", target }`. `retry` (`src/worker/gates.ts`) and `applyRetry` (`src/shared/engine.ts`) refuse the code until Task 5 adds it to the list F16.2b Task 2 extends; they then start the stage again with no rework try and no model. A model chosen on an earlier card is not kept: if the team's own lead cannot start, its card comes back and the owner chooses again. The card, its two actions and the Take over rule come from F16.2 Task 2. `flow-problems` is unchanged and still has no Retry. A Rescan alone restarts nothing.

### Settings section (applies to: 8)

`src/ui/board/settings/sections/skills.tsx` plus `skills-table.tsx`. Reads `api.skills` with the Settings tab's load pattern and `changed`; Rescan calls `api.skillsRescan` and shows "Scanning…" then the new time ("Mac just now"). Filter state is frame state. The stageCheck row drafts `["skills", "stageCheck"]` (a list of segments in PR 2's path registry: section `skills`, the row's title as card label, its choice labels as value text); it is saved after Review changes and the sidebar's confirmation. Strings under `skills.*`.

### Role panel, block, run report (applies to: 9, 10, 11)

F14.2's fields take an optional `warnings` prop fed by `roleSkillWarnings`: `CapabilityRow` (`src/ui/team/Panel.tsx`, the board's role panel) and `CapabilityField` (`src/ui/team/RoleFields.tsx`, the editor tab). `FlowBlock` (`src/ui/board/workstreams/flow-elements.tsx`) draws the block's skill tags from the same `problems` (today `tags` reaches only its accessible text); the report member tile reads `members[].skills` and `skillsMissing` and uses the existing tone helpers (`memberTone`, `src/ui/run/common.tsx`).

### Fixtures and harness scenarios (applies to: 7)

Board Settings, Teams and Workstreams scenarios use `dev/board-fixtures.ts` and `dev/fake-board-orca.js` with F12.1's `openBoardPage`: `skills-board`, `skills-never-scanned`, `skills-scanning`, `skills-rescan-failed-after-good`, `skills-cli-missing`, `skills-agent-unreadable`, `skills-mcp-off`, `skills-filtered-claude`, `skills-empty-given-to`, `skills-long-given-to`, `skills-on-missing-warn`; `role-skill-missing`, `role-mcp-missing`, `role-agent-changed-missing`, `role-unknown-scan`; `ws-block-skill-missing`, `ws-block-skill-partial`; Activity `stage-skill-warned`, `stage-skill-unchecked` ("could not check OMP"); Approvals `skill-missing` (read-only on the board). The sidebar runs `skill-missing` too, with Retry and Take over (`openSidebar`, `?approvals=worker:<key>`). Report scenarios `run-skills`, `run-skills-missing`, `run-skills-none`, `run-skills-replacement` use `dev/make-fixtures.ts`, `dev/fake-orca.js` and `openRun`. Editor-tab scenarios use `dev/fake-team-orca.js`; add no opener.

## Constraints
1. Follow AGENTS.md: two-space indentation, double quotes, named exports, `Store.mutate` for run changes, typed `call` in frames, explicit error handling at async boundaries, strings in `src/ui/strings.ts`, distinct transport, worker and host failures, and the design system (`src/ui/styles.css`, `kit.tsx`).
2. F19 edits `src/shared/views.ts`, `src/shared/capabilities.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/client.ts`, `src/worker/work-items.ts`, `src/worker/collab.ts` (the third M5 edit there, task 6: the `dispatch` and initial stage-lead record and note lines only, after F16.2's swap and F16.2b's lead path merge; umbrella 5.4 item 2 and Constraint 3 of F16.2 and F16.2b name it), `src/worker/stage-runner.ts` and `src/worker/capability-catalog.ts` with the smallest change each; it edits `src/shared/factory-settings.ts` not at all (F16.2 owns the one schema commit and includes `skills.stageCheck`).
3. D5 owns `Factory.dc.html` and `app.tsx`; F19 adds `FactorySkillsStates.dc.html` and its own `canvas.json` slot 4 entry (x 5920, y 6200) after D5 task 6, with no other design edits.
4. Builders do not run Orca or touch GitHub: the scan is tested against recorded and invented outputs; the live scan is the owner's gate.
5. Generated harness files are not committed; `dist/` is rebuilt, not hand-edited. `.conductor/` paths only.
6. Mac only: no Ubuntu, host or remote text in code, tests, fixtures or strings.

## Risks
K1 — the `orca skills installed` and `orca mcp list` shapes change from Requirement 1, or S2 finding C3 is not recorded in time, and the table is wrong or empty — level 3 — guard: tolerant parser, `unreadable` instead of empty, fixtures from the recorded output; task 2 reports any difference — task 2
K2 — the scan misses a skill the agent has (plugin or project skills) and a stage stops for nothing — level 3 — guard: a stop needs a trusted scan and `missing` for every agent, `skills.stageCheck: "warn"` is one switch, prefix matching — task 5
K3 — a stale or never-run scan is read as "nothing installed" and floods roles with warnings — level 4 — guard: `unknown` shows no warning, `skillStatus` is the only reader, a test per unknown source — task 1
K4 — the scan slows a stage start or hangs on Orca — level 3 — guard: 20 s per call, 15 s check budget, background scan, one scan in flight — task 2
K5 — the cache or a view leaks MCP commands, URLs or tokens — level 4 — guard: Requirement 3 and a fixture-with-secrets test on the cache and every view — task 2
K6 — the "How a member gets its skills" sentence promises enforcement the launch does not do — level 3 — guard: built from `ENFORCEMENT`, a test fails on disagreement — task 8
K7 — edits collide with F16.2 and F16.2b (`collab.ts`), F14.2 (`capability-catalog.ts`) or F8 (`StageRunner`) — level 3 — guard: smallest edits, the After order and Gates 1 to 3, rebase never overwrite — task 3
K8 — a replacement member after a limit swap loses its skills line, or the report tile has no tooltip yet — level 2 — guard: Requirement 13 (copy the record, native title fallback) and the `run-skills-replacement` state — task 6
## Open Questions
Q1 — Should the lead and candidates get the Skills switch as advice (F14.2 Q4)? — blocks: none — pick: no; the lead gets a read-only line and stage skills, candidates are formed per session, and neither has an enforcement path, so a switch would promise more than it does
Q2 — Should the stage stop be the default ("escalate") or should it warn (Requirement 11)? — blocks: none — pick: escalate, limited to the case where no agent on the team can use the skill and the scan is trusted; one setting turns it to warn
Q3 — Should the missing names stay in the member's brief (Requirement 12)? — blocks: none — pick: yes; the scan can be wrong, so the member is still told and the lead's note says the name was not found
Q4 — How does a plugin skill appear in Orca's list (prefix, separate field)? — blocks: none — pick: `sourceKind: "plugin"` with a `sourceLabel` and a bare `name`; match the bare name and the prefixed name
Q5 — Does `orca skills installed` take an agent argument, or list all agents at once? — blocks: none — pick: all at once, with no agent argument; each row's `providers` names who can use it, and S2 finding C3 says which agents those values cover

## Tasks
### 1. Shared contracts and pure logic
- Role: builder-core
- After: none
- Files: `src/shared/skills.ts`, `tests/skills.test.ts`
- Done when: `npm test -- tests/skills.test.ts` and `npm run typecheck` pass. Fixed-input tests cover `skillStatus` for found, missing and every unknown source (Requirement 4, including the plugin-prefix and case match, a name only another agent and `agent-skills` hold, an unlisted MCP server, and `codegraph` in no list, only in another agent's list (`unknown`) and in the agent's own list (`found`)), `stageSkillProblems` for each branch of Requirement 11 (stop; warn for partial, role-level, MCP, stale, `stageCheck: "warn"` and a replacement launch; one unreadable agent beside agents that all lack the skill starts with "could not check {agent}", as does a scan that never ran; no stage skill gives nothing; the shipped `bug-triage` and `docs-write` teams on their shipped `codegraph` stages, `ok` scan and `codegraph` in no list, do not stop), `roleSkillWarnings`, and the given-to builder (roles from two teams, a stage, none, more than three).
- Detail: Types `SkillsScan`, `SkillEntry`, `SkillsView`, `SkillProblem`; pure, no Orca or file calls. The reason sentence of Requirement 11 is built here from one string template so tests and UI read the same text.

### 2. Scan worker
- Role: builder-core
- After: 1
- Files: `src/worker/skills-scan.ts`, `src/worker/adapter.ts`, `tests/skills-scan.test.ts`
- Done when: fake `runCli` tests cover good, failing, missing, timeout, concurrent and stale-cache scans; unparseable output produces only a fixed diagnostic. A malformed MCP fixture containing commands, URLs and tokens exposes none in either cache or `api.skills`; `ensureFresh` respects its budget.
- Detail: Add `skillsInstalled()` and `mcpServers()` to `OrcaAdapter` next to `installedAgents`, over `runCli` with the 20 s timeout. The map from agent to `providers` values is one table, filled from S2 finding C3. The MCP part is behind one constant, off until task 4. Report any difference from Requirement 1's shapes. F16.2 also edits `adapter.ts` a little: add the two methods only, rebase never overwrite.

### 3. API, CLI and catalogue wiring
- Role: builder-core
- After: 2
- Files: `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/capability-catalog.ts`, `src/worker/client.ts`, `src/shared/views.ts`, `src/shared/capabilities.ts`, `tests/worker.test.ts`, `tests/capability-catalog.test.ts`, `tests/capabilities.test.ts`, `tests/client.test.ts`
- Done when: `api.skills` and `api.skillsRescan` answer with a fake Orca (cache view, given-to for a role and a stage, problems; a rejected rescan is an error); `orca-conductor skills` and `skills rescan` print the view (`tests/client.test.ts`); the background scan starts after activation without delaying it; `api.capabilityCatalog` returns the same lists as `api.skills` from one cache; `changed` is posted after a scan; an agent whose list could not be read gets no red name, also for a name no list holds, and an MCP name with no entry is usable (`tests/capabilities.test.ts`). `skills`, `skillsRescan` and `capabilityCatalog` are in `boardMethods`, and a worker test calls each with the board's panel context.
- Detail: Decision 1. Starts after F16.2 and F17.1's Task 2 (Gate 2). If F16.3 Task 4 landed first, `capabilityCatalog` is already in `boardMethods`. CLI verbs are `case` lines in `src/worker/client.ts`; `ipc.ts` and `src/cli/` stay unchanged. Views go in `views.ts` in this commit first (the umbrella's types-first rule).

### 4. MCP servers in the scan
- Role: builder-core
- After: 3
- Files: `src/worker/skills-scan.ts`, `src/shared/skills.ts`, `tests/skills-scan.test.ts`, `tests/skills.test.ts`
- Done when: entries of kind `mcp` appear with the agents each server is written for; MCP status uses `skillStatus` the same way; an unreadable `orca mcp list` is `mcp: "unreadable"` and leaves skills intact; a fixture server with a command and a token leaks neither into the cache nor `api.skills`; `mcp: "off"` is the result while the constant is off, and a test proves the rest of the suite passes with the constant off.
- Detail: Turning the constant off removes only MCP rows and MCP warnings.

### 5. Stage-start check
- Role: builder-core
- After: 4
- Files: `src/worker/stage-runner.ts`, `src/worker/work-items.ts`, `src/worker/engine.ts`, `src/shared/engine.ts`, `src/worker/gates.ts`, `src/shared/skills.ts`, `tests/stage-runner.test.ts`, `tests/engine-driver.test.ts`, `tests/engine-rework.test.ts`, `tests/approval-queue.test.ts`, `tests/approval-actions.test.ts`, `tests/approval-owner-actions.test.ts`, `tests/gates-service.test.ts`, `tests/work-items.test.ts`
- Done when: `npm test -- tests/stage-runner.test.ts tests/engine-driver.test.ts tests/engine-rework.test.ts tests/approval-queue.test.ts tests/approval-actions.test.ts tests/approval-owner-actions.test.ts tests/gates-service.test.ts tests/work-items.test.ts` passes: a stage whose skill is missing for every agent of the team, `ok` scan and `stageCheck` escalate, records one `conductor/escalated` event with code `skill-missing` and the reason text and launches nothing, and its card offers Retry and Take over; the same stage with `stageCheck: "warn"`, with the skill missing for only one role's agent, with one unreadable agent on the team (`data.skillWarnings` holds "could not check OMP"), with an unreadable scan, and with a stale scan older than 30 minutes that cannot be refreshed in budget, launches and carries `data.skillWarnings`; Retry through the real `retry` handler after a Rescan that now finds the skill starts the stage without spending a rework try, Retry with the skill still missing gives the card again, and Take over works (for this code `applyRetry` sets `startBypass: false`; a test proves the next failed try still meets the rework limit); a replacement launch whose new lead's agent lacks the skill starts with `data.skillWarnings`, writes no `skill-missing`, and leaves exactly one active run; a stage receipt with `skillWarnings` is saved and read back; a `flow-problems` card still has no Retry; a team with no stage skills adds no event data.
- Detail: `StageRunner` has no pre-start hook, so add one call in `begin` after the team is resolved and before any launch. F16.2b adds its own start check and Retry changes there; rebase on them. `skill-missing` must be in the code list first (F16.2 Task 2). `skills.stageCheck` reads as "escalate" when absent.

### 6. Member launch record and run view
- Role: builder-core
- After: 5
- Files: `src/worker/collab.ts`, `src/worker/store.ts`, `src/worker/stage-runner.ts`, `src/shared/views.ts`, `src/shared/collab.ts`, `tests/worker.test.ts`, `tests/stage-runner.test.ts`
- Done when: fixed-role dispatch records role skills; a separate initial stage-lead test proves the structured worker-held `block.skills` snapshot reaches `LeadSession.skills` along with role skills, and `skillsMissing` beside it. Missing skills are computed at launch, views carry both fields, old records read empty, and a real F16.2 replacement inherits the original skills.
- Detail: Start only after F16.2's swap and F16.2b's lead path merge. Snapshot the stage skills at launch authority creation and consume them at initial lead creation; no parsing the brief and no dispatch-only exception.

### 7. Fixtures and harness scenarios
- Role: builder-tests-docs
- After: 3
- Files: `dev/board-fixtures.ts`, `dev/fake-board-orca.js`, `dev/make-fixtures.ts`, `dev/fake-orca.js`, `dev/fake-team-orca.js`, `tests/fixtures/approvals-view.ts`, `docs/designs/project/FactorySkillsStates.dc.html`, `docs/designs/project/canvas.json`
- Done when: `node dev/build-board-harness.mjs` opens every scenario with no "fake orca: no handler" console error; board Settings, Teams, Workstreams, Activity and Approvals scenarios load through the board fixture and fake dispatcher; the sidebar `skill-missing` card loads through `dev/fake-orca.js`; report scenarios use the report harness and editor scenarios use its own fake. Fixed-clock fixtures contain no real paths or tokens. Register slot 4 (x 5920, y 6200) after D5 task 6.
- Screens: states board, never-scanned, scanning, rescan-failed-after-good, cli-missing, agent-unreadable, mcp-off, filtered-claude, empty-given-to, long-given-to, on-missing-warn, stage-skill-warned, stage-skill-unchecked, skill-missing (board and sidebar Approvals); board Factory.dc.html (Settings › Skills, Activity, Approvals) and FactorySkillsStates.dc.html
- Detail: Starts after F17.1's Tasks 4 and 6, which edit the same two board fixture files (Gate 3). The states board also draws the `skill-missing` card and the two Activity lines, which D5 does not. Fixture rows are the design's ten (codegraph to orca-conductor) without Ubuntu flags. Use `openBoardPage`; add no opener.

### 8. Strings and Settings › Skills section
- Role: builder-ui
- After: 7
- Files: `src/ui/strings.ts`, `src/ui/board/settings/sections/skills.tsx`, `src/ui/board/settings/sections/skills-table.tsx`, `src/ui/board/settings/sections/index.ts`, `src/shared/board-settings.ts`, `tests/board-settings.test.ts`, `tests/skills-help.test.ts`
- Done when: `npm run typecheck`, `npm test -- tests/board-settings.test.ts tests/skills-help.test.ts` and `npm run build` pass; the registry has `skills` and `HIDDEN_SECTIONS` does not; `SETTINGS_TITLES` gains "Skills"; `["skills", "stageCheck"]` is in the path registry with section, label and value text; choosing a value makes a draft, and Review changes sends one proposal, saved after it is confirmed; the "How a member gets its skills" text is built from `ENFORCEMENT` and the test fails when it disagrees with `capabilityPlan`; on every Settings scenario the page has no "Ubuntu", "Hosts" or "host".
- Screens: states board, never-scanned, scanning, rescan-failed-after-good, cli-missing, agent-unreadable, mcp-off, filtered-claude, empty-given-to, long-given-to, on-missing-warn; board `Factory.dc.html` Settings › Skills
- Detail: Requirements 6 to 8, 15, 16. Kit tokens only (`--wf-skill` teal for the tile, kind tones as the board). The new row uses the Settings save path. Starts after F17.1's Task 6 (Gate 3).

### 9. Role panel warning
- Role: builder-ui
- After: 8
- Files: `src/ui/team/App.tsx`, `src/ui/team/Editor.tsx`, `src/ui/team/Wizard.tsx`, `src/ui/board/teams/index.tsx`, `src/ui/team/Panel.tsx`, `src/ui/team/RoleFields.tsx`, `src/ui/team/validate.ts`, `src/ui/team/team.css`, `src/ui/strings.ts`
- Done when: on `role-skill-missing` the panel shows "⚠ impeccable is not installed on this Mac. A member started with this role runs without it." beside the unchanged chip and no error; on `role-mcp-missing` (a server Orca lists but has turned off for the role's agent) "⚠ {names} is turned off for {agent} in Orca. A member started with this role runs without it."; on `role-agent-changed-missing` the line follows the new agent; on `role-unknown-scan` no warning is drawn; Save stays enabled; the same states render in the editor-tab frame; the lead panel shows the read-only line of Requirement 14.
- Screens: states role-skill-missing, role-mcp-missing, role-agent-changed-missing, role-unknown-scan, lead panel read-only line; board PanelTeams.dc.html
- Detail: Requirement 9 and 14. Both frames read `api.skills` where they load `facts` today and pass the scan beside it; a failed read is `unknown` and shows nothing. They pass the catalogue's unknown agents on with `facts` (Decision 1). Only the `warnings` prop is added, in the existing `tz-hint-warn` style; the Review step's lines come from `validate.ts`; the switch, chips and picker are F14.2's.

### 10. Stage block warning
- Role: builder-ui
- After: 8
- Files: `src/ui/board/workstreams/flow-elements.tsx`, `src/ui/board/workstreams/model.ts`, `src/ui/board/workstreams/index.tsx` (read-only inspector), `src/ui/board/workstreams/inspector-shell.tsx` (edit inspector), `src/ui/board/workstreams/use-workstreams.ts`, `src/ui/board/workstreams/workstreams.css`, `src/ui/strings.ts`
- Done when: on `ws-block-skill-missing` the block's skill tag is in the warning tone with the title "Not installed on this Mac" and the read-only inspector names the agents that lack it; on `ws-block-skill-partial` the tag is the quieter tone; the edit inspector shows the same warning data and a flow with a missing skill still saves; no tag changes when the scan is unknown.
- Screens: states ws-block-skill-missing, ws-block-skill-partial, read-only inspector with lacking agents, and edit inspector with lacking agents; board Factory.dc.html Workstreams (block tags)
- Detail: Requirement 10. The block data join is F13.1's (`api.flows` with `api.workstreams`); add `api.skills` as one more independent read, so a failing scan never blanks the canvas. Share the derived warning data with both inspectors rather than recomputing divergent results.

### 11. Run report skills line
- Role: builder-ui
- After: 6, 8
- Files: `src/ui/run/report.tsx`, `src/ui/run/run.css`, `src/ui/strings.ts`
- Done when: on `run-skills` the member tile shows a teal "Skills: impeccable, codegraph" line; `run-skills-missing` shows "codegraph (not installed)" in the warning tone; `run-skills-none` shows no line and no gap; `run-skills-replacement` shows the line on the replacement and the retired member; a keyboard user can reach the text (native title).
- Screens: states run-skills, run-skills-missing, run-skills-none, run-skills-replacement; board Factory.dc.html (report member tooltip, at commit `a687b1b`) and RunReportOutcome.dc.html
- Detail: Requirement 13. Reuse `memberTone` and the tone variables; no new colours. The tile is `Members` in `report.tsx`, which the board's Runs tab shares.

### 12. Playwright tests
- Role: builder-tests-docs
- After: 5, 8, 9, 10, 11
- Files: `tests/ui/skills.pw.ts`, `tests/ui/approvals.pw.ts`, `tests/ui/board-approvals-view.pw.ts`, `tests/ui/board-activity.pw.ts`, `tests/ui/board-teams.pw.ts`, `tests/ui/team-editor.pw.ts`, `tests/ui/board-workstreams.pw.ts`, `tests/ui/board-workstreams-edit.pw.ts`, `tests/ui/run-report.pw.ts`, `tests/ui/board-settings.pw.ts`
- Done when: `npm run test:ui` passes for the files above: each applicable scenario of Design has a test that checks text, `toMatchAriaSnapshot`, `expectLook` (macOS only) and no-side-scroll at F12.1's three widths; assertions include that no page contains "Ubuntu" and that `never-scanned` offers Rescan; the references are in `tests/ui/__snapshots__/` and new PNGs are listed for the owner to review on the Mac. The edit suite proves its inspector shows the same lacking agents as read-only and missing skills do not block saving.
- Detail: On the sidebar's `skill-missing` card, Retry and Take over are clicked through the real worker handlers (pattern: `tests/ui/open-factory.pw.ts`); the board card shows the reason and its "open the sidebar" button; `stage-skill-unchecked` shows "could not check OMP" in Activity. Rescan tests click the button and assert "Scanning…" then the fixture's new time; the `rescan-failed-after-good` test asserts the old rows stay. Update `board-settings.pw.ts` where it expects no Skills section.

### 13. README and closing check
- Role: builder-tests-docs
- After: 12
- Files: `README.md`
- Done when: the README has a "Skills scan" section (what is scanned and cached, where, Rescan, the `orca-conductor skills` verbs, what blocks and what warns, `skills.stageCheck`, the "could not check" warning, Retry on a `skill-missing` card, MCP names only) and `rg -n "skills.stageCheck" README.md` matches; `npm test`, `npm run typecheck` and `npm run build` pass; `git diff --stat -- docs/designs` lists only `FactorySkillsStates.dc.html` (and its `canvas.json` entry).
- Detail: Do not edit AGENTS.md, other plans or the canvas.

### 14. Review against the design
- Role: reviewer
- After: 13
- Files: none
- Done when: a report compares the built Skills section, role panel warning, block tag, `skill-missing` card, Activity lines and report line at the harness scenarios with `Factory.dc.html` and `app.tsx`, lists each difference as intended (Mac only, new row, rewritten sentence) or as a defect, and confirms Requirements 3 and 15 by reading the cache file, `api.skills` output and the page text; every Requirement 11 branch is matched to a test by name.
- Detail: Read-only; no live Orca action.

## Acceptance
1. Scan, cache, failure kinds, no leaked command or token: `npm test -- tests/skills-scan.test.ts tests/skills.test.ts` (Requirements 1 to 4).
2. One cache for `api.skills`, `api.skillsRescan`, the CLI verbs and the catalogue: `npm test -- tests/worker.test.ts tests/capability-catalog.test.ts` (Requirements 5, 6).
3. Settings › Skills matches the board for the Mac: `npm run test:ui -- tests/ui/skills.pw.ts` and the reviewer's report (Requirements 8, 15).
4. The enforcement text matches the launch: `npm test -- tests/skills-help.test.ts` (Decision 6).
5. Role and block warnings never block a save and never show for `unknown`: the Playwright states of tasks 9 and 10; the edit inspector shows the same lacking-agent warning as read-only and saving remains possible (Requirements 9, 10).
6. Stage start, one stop branch (`skill-missing`), every warn branch ("could not check {agent}" included), Retry and Take over: the tests of Task 5 and the `skill-missing` and `stage-skill-*` states (Requirement 11).
7. Member record, note and report line: `npm test -- tests/worker.test.ts` and the `run-skills*` states (Requirements 12, 13).
8. No Ubuntu, Hosts or Jev text in any scenario: asserted in the Playwright tests; `rg -n "Ubuntu" src tests dev` shows nothing from this feature (Requirements 15, 16).
9. With the MCP constant off, `npm test` passes and no MCP row is drawn (Decision 4).
10. Owner live check in Orca on the Mac (Gate 7).

## Gates
1. Before task 2: S2 findings C1 to C3 are recorded; if not, task 2 starts against Requirement 1's shapes, treats Gemini, OpenCode and OMP as `unsupported`, and reports the difference (K1). (proves: G1)
2. Task 1, then task 2, can start now. Before task 3, and so task 4: F16.2 is on the shared M5 branch (`api.ts`, `main.ts`, `views.ts`, `tests/worker.test.ts`), and so is F17.1's Task 2 (`api.ts`, `main.ts`). Before task 5: F16.2's schema commit (`skills.stageCheck`), its code `skill-missing` (Task 2) and F16.2b's `StageRunner` and Retry changes are on the shared M5 branch, and so are the engine edits of F17.1b and F17.2 (umbrella 5.4 item 11); before task 6: F16.2's `collab.ts` swap and F16.2b's edits there are on it. (proves: G1, G4, G5)
3. Before task 7: F17.1's Tasks 4 and 6 (board fixtures) are on the shared M5 branch; its `canvas.json` entry waits for D5 task 6. Before task 8: F17.1's Task 6 (`board-settings.ts`, `sections/index.ts`); Settings PR 1 and PR 2 already are on it. Before task 10: F17.1's Task 5 (Workstreams files). Not at the same time as F16.3: task 8 with its Tasks 3 and 5, task 9 with its Task 9 (`Panel.tsx`), task 11 with its Task 7 (`report.tsx`). (proves: G2, G3, G5)
4. `npm test`, `npm run typecheck` and `npm run build` pass, and `npm run test:ui` passes for the files of task 12 (proves: G1, G2, G3, G4, G5)
5. The reviewer's report of task 14 shows the screens match the design and Requirement 11 matches the tests (proves: G2, G3, G4, G6)
6. The MCP-off path is demonstrated by the test of Acceptance 9 (proves: G6)
7. Owner live check, in Orca on the Mac, with the plugin loaded: (a) Settings › Skills shows "Mac" with a recent time, the real skills and MCP servers per agent, and Rescan updates the time; (b) a role naming a skill you remove from one agent shows the warning in its panel; (c) a stage whose skill no agent of its team has (a team of agents Orca can read) stops the item with the reason, Retry and Take over, and after installing, Rescan and Retry it starts; a team with OMP starts and Activity says "could not check OMP"; with the setting on "warn" it starts with the Activity line; (d) the run report shows "Skills: ..." for a member started from that role. The owner records the date and Orca version in the review file. (proves: G1, G2, G3, G4, G5)

## Not in scope
1. Installing, updating or removing skills or MCP servers, and server sign-ins: Orca owns them.
2. Enforcing skills or MCP servers at launch, and per-stage skill enforcement: F14.2 (a later feature if S1 M3 finds a flag).
3. Skills and MCP switches on the lead or candidates: none planned (Q1); revisit if the lead gets a launch setting.
4. Other hosts, Ubuntu text, per-host columns: dropped, Mac only (umbrella decision 8).
5. Editing `Factory.dc.html`, `app.tsx` or other boards, including the new row and the rewritten sentence: D5.
6. The `factory.json` schema commit with `skills.stageCheck`: F16.2.
7. Fallback model, out-of-credits states and the "replaced" chip: F16.3 (F19 only requires a replacement to keep its `skills`).
8. Jev rows: F22. Run command and Settings › Commands: F20. UI testing tools and evidence: F21.
9. Capacity, quiet hours, stall watch, notifications, digest: F17.1, F17.1b, F17.2, F18. The Language switch: no owner (umbrella 5.3 item 9).
