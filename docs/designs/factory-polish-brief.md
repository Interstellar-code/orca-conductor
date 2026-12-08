# Software factory design: polish review brief

For the Claude Code session (Fable 5.2) in Orca, working in /Users/rohits/Development/orca-conductor on branch design/software-factory. Sent by the Claude session that built the board, on Rohit's request.

## What this is

The "Software factory" is a design mockup, not plugin code. It shows how Orca Ensemble (this repo's Orca plugin) grows into a factory. Work items come in from GitHub issues or manual requests and are routed to a workstream (Development, Support, Docs). A workstream is a flow of stages, and each stage is run by a team: a lead agent plus roles on chosen agents and models. Gates stop for Rohit, and Jev (a small, fast decision model from TypeSafe) answers routine yes/no questions with how sure it is. Below a threshold, a question goes to its fallback.

## Your job: two rounds

1. **Round 1, review only (now).** Go through every part listed below and write a numbered list of suggested improvements to `docs/designs/factory-polish-review.md`. Do not edit anything else. Then tell Rohit in this chat that it is ready, with the top 10.
   1. Group the list by tab, then by part.
   2. Each item gives the part, the problem, the suggested change, and effort and impact (high, medium, low).
   3. Put the top 10 first.
   4. Mark anything that would break a settled decision (below) as such, rather than leaving it out.
2. **Round 2, polish (later, only on Rohit's go).** Rohit marks the items he agrees with. You make those changes, rebuild, check them in the test pages, and publish to the canvas. Then report. A separate review checks the result before anything is committed.

## Settled decisions (do not undo; you may question them in round 1)

1. Teams are created and changed only through the wizard. A team opens as a read-only page, and every Edit link opens the wizard at that step.
2. A role's Skills, MCP servers and UI testing are three separate switches. Skills and MCP servers offer "Own setup", "Add to its own" or "Only these". Turning UI testing on adds the wizard step "UI testing", where the role picks testers of four kinds: Orca built-ins, agent skills, MCP servers, commands.
3. Commands, UI testers and decision points are each listed once, in Settings, and picked from elsewhere. The same UI must not appear in two places.
4. Every Jev decision point has a threshold and a fallback (Settings › Decisions).
5. Runs is for live and recent runs; Archive holds ended runs.

## Where things are

1. Canvas: https://claude.ai/artifact/9dydTmQvnSth7KsutUMV93, page "Software factory". Use the claude-artifacts MCP tools: get_artifact, list_files, read_file, publish_files.
2. `docs/designs/project/Factory.dc.html`: the board. It is a design-canvas file with an `<x-dc>` template using `<sc-if>`, `<sc-for>` and `{{ }}` bindings, plus a DCLogic class in the `data-dc-script` script. The Overview, Inbox, Approvals, Runs, Activity and most Settings sections are here.
3. `docs/designs/src/wsflow/app.tsx` and `app.css`: the React source for the Workstreams canvas, the Teams tab (list, page, wizard, role panel), Archive, Settings › Commands, Settings › UI testing and Settings › Archive. They mount into `data-wf-root`, `data-teams-root`, `data-archive-root`, `data-commands-root`, `data-uitest-root` and `data-archset-root` on the board.
4. Build: in `docs/designs/src/wsflow`, run `npm ci` once, then `node build.mjs`. It writes `docs/designs/project/WorkstreamFlow.js` and a copy in `test/`. Never edit WorkstreamFlow.js by hand.
5. Tests: `test/*.html` are headless pages that click through the wizard, the role panel, Settings › UI testing and the Archive. Run them with Google Chrome headless, for example `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --virtual-time-budget=9000 --window-size=1440,1500 --screenshot=out.png file://…/test/u1.html`. Read the screenshot; `--dump-dom` shows a hidden `<pre id="res">` with the clicks and any errors.
6. Design system: `docs/designs/project/DesignSystem.dc.html`, `src/ui/styles.css` and `src/ui/kit.tsx`. Dark theme: background #0f1115, card #161a20, line #2a2f37, primary #6d8cff, Jev #c084fc, gate #f5a524, skills #2dd4bf, commands #fb923c.
7. Publish (round 2 only): call get_artifact for the live version, then publish_files with mode "patch", that version as base_version, and only `project/Factory.dc.html` and `project/WorkstreamFlow.js`. Other canvas pages may have newer edits; never overwrite them.

## Inventory: review every part

1. **Header:** factory name, status chips (running, in flight, need you, model limit), pause switch, "Waiting on you" button, refresh.
2. **Overview:** the flow diagram (intake, conductor, teams, gates), the stage strip, live counts.
3. **Inbox:** add a manual request; GitHub issues to label for intake; routing (Jev routing and duplicate check).
4. **Approvals:** stat tiles; "Waiting on you" cards (plan gate, UI check with screenshots, recording note and Jev's unsure answer, escalation); Jev advice boxes; "Plans inside runs" with a run picker.
5. **Workstreams** (React Flow canvas):
   1. workstream picker, display and edit modes (✎ Edit flow), live state chips;
   2. palette: team stage, decision diamond, approval, command block (Run and Check modes, last result, loop limit, "Sure at");
   3. a stage's panel: team, skills, exit check (code, Jev, team lead, command), retry; stage numbers, loop-back links, minimap;
   4. the team summary, with "Edit in Teams →".
6. **Teams:**
   1. list of teams, with usage ("used by" stages) and presets;
   2. Plan with AI (it opens at Review);
   3. read-only team page: blocks, Edit links, problems, Save as preset, Start a session, Copy as new team, Delete (blocked while a stage uses the team);
   4. wizard steps: Start (preset or blank), Goal (Enhance with AI: Use this, Try again, Keep mine), Collaboration (modes, agent language), Lead (custom instructions), Fixed roles, Candidates (optional), UI testing (only when a role has it on), Review; edit mode with changed markers, unsaved-changes bar, discard confirm;
   5. role panel: name, agent, model, effort, opens as (chat or terminal), fallback model, Skills switch, MCP servers switch (warnings for missing hosts), UI testing switch, folders, Starts when (lead decides, after another role Done or Passed, or a condition judged by Jev or a command first), instructions with Enhance; Duplicate, Remove, Apply.
7. **Runs:** run list with statuses, "▷ Run command" menu, the run report (Data flow, Brief, Task board, Team board, File claims), live pill.
8. **Archive:** search, workstream filter, outcome chips, date range, "Group by work item", count and cost; list rows; the selected run's header, actions (Open full report, Follow-up run, Reopen item, Export menu), What happened, Journey, Brief against result, and tabs (Members, Tasks, Decisions and checks with screenshots, Changes, Timeline).
9. **Activity:** filters (including Commands), factory events, hand-offs inside runs.
10. **Settings** (12 sections): Automations, Agents, Intake, Workstreams, Skills (scan per host, which agents can use what), Commands (list and editor: kind, scope, timeout, pass or fail by, result file, used by, Run now; Orca quick-commands import shown as not available), UI testing (app under test, offered testers by kind, Mark a skill, server or command, evidence, one tester per window), Gates and guardrails, Decisions (model choice; each point's mode, threshold and fallback, including Command check, UI check, Role start), Capacity and hosts, Notifications, Archive (retention, minimum kept, evidence deletion, where kept).

## What to look for in each part

1. Clarity: labels, helper text and terms a first-time user would not know.
2. Consistency with the design system: spacing, type sizes, colors, buttons, chips, switches.
3. States: empty, loading, error, disabled, long text, many items, a narrow window.
4. Links between tabs: does each "→" go where it says; can the user find their way back.
5. Duplicate or conflicting UI, and settings that contradict each other.
6. Missing actions a user would expect, and dead ends.
7. Accessibility: keyboard order, focus, labels on icon buttons, contrast, color-only meaning.
8. Density and layout at 1440 × 900 and wider.
9. Realism of the sample data: does it tell one consistent story across tabs (for example item #212 in Approvals, Runs and Archive).

## Rules

1. Round 1 writes only `docs/designs/factory-polish-review.md`. Round 2 edits only Factory.dc.html and files under `docs/designs/src/wsflow/`. Never touch `src/`, the plugin code.
2. Never run git checkout, stash, commit or push. The board's author commits after review.
3. Another Claude tab is researching the sidebar panel in this same folder, read-only. Leave Main.dc.html, PanelStart.dc.html, PanelTeams.dc.html and DesignSystem.dc.html alone.
4. Rohit's reply style is in ~/.claude/CLAUDE.md section 7; follow it. Section 6 applies too: when a tool fails, say so in one line, make up to 3 changed attempts, then report a blocker.
