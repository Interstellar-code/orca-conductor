# M4 S1: Board host, React Flow and MCP limits spike
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: It is known whether the factory board can open in an Orca editor tab from a link file the way the run report does today, with measured answers to: does a second open of the same file reuse the first tab, do two checkouts get two tabs, how long does a tab take to show, and does the frame keep its state and live data.
G2: It is known what `@xyflow/react` costs in a sandboxed, self-contained frame (bytes added, CSS layering against the existing stylesheet, network use, and whether pan, zoom, drag, link and keyboard delete work inside Orca's frame), with a go or no-go against fixed budgets.
G3: R3 and R2 are answered with evidence: whether `claude --strict-mcp-config --mcp-config <file>` gives a member only its listed MCP servers, whether "Only these" skills can be held for Claude at launch, and which launch path (terminal command line only, or chat too) the plugin can use to apply either.
G4: It is known how the board frame and the sidebar frame ask each other to switch tab: through the worker's existing `changed` event, or a new `navigate` event, with measured delivery and the limits of each.
G5: `docs/plans/M4S1-BoardSpike.findings.md` records each answer with its evidence, a verdict and the fallback the umbrella names for a no, and states for F12.1, F13.1 and F14.2 which path each takes.

## Overview

Roadmap context: S1, milestone M4 "Full board", can start now (umbrella section 5). Part of [M4: Full board](./M4-FullBoard.md) section 4 (S1), section 3.1 (board header and navigation, first row: "Board in an Orca editor tab"), section 3.5 (Workstreams canvas) and section 3.6 (role panel Skills and MCP rows), risk 2 (the editor tab may behave unlike the run report), risk 3 (React Flow in a plugin frame) and decisions 1 (link file and `customEditors` entry) and 6 (`@xyflow/react`, "subject to S1's size check"). S1 depends on no M2 or M3 code. It unblocks F12.1 (shell: link file, `customEditors` entry, board router, "Open factory"), F13.1 (adds React Flow to the build), F14.2 (Skills and MCP server switches, "enforced where S1 proved it") and, through the router, every F12.x tab that links to another tab. Siblings, same milestone: D4 (design pass, does not wait for S1), F12.1 to F12.6, F13.x, F14.x, F15.x. Spike pattern: [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md) (the team builds probes and a findings skeleton; the live run is the owner's).

Owns rows: section 3.1 "Board in an Orca editor tab" (feasibility only), the umbrella's S1 items 1 to 4, risks 2 and 3, and the "S1 answers R2 and R3" note on the section 3.6 Skills and MCP row. It does not build any of those rows.

Hidden, not faked: S1 draws no product screen and ships nothing a user sees. Everything it builds is a throwaway frame in a throwaway plugin under `scripts/spike-board/`, with its own manifest and id, loaded only by the owner with `orca plugin dev load` and then unloaded. No change to `src/`, `dist/`, `orca-plugin.json`, `build.mjs` or `package.json`; the real Conductor plugin is untouched. The board's own tabs, header and strip are not drawn.

Today (main, Dec 2026), the facts the spike starts from:

- The run report is an editor tab. `orca-plugin.json` declares two `customEditors` (`orca-plugin.json:48-64`): `team` for `.team.json` (`dist/team-editor.html`) and `run` for `.team-run.json` (`dist/run-report.html`), both `"priority": "default"`. The plugin needs no new capability to open them.
- Opening: `runReportFile` writes `.conductor/runs/<runId>.team-run.json` (`{ "agentTeamRun": "<id>", "note": ... }`, flag `wx`, so an existing link is kept) and a `.conductor/.gitignore` holding `runs/` (`src/worker/api.ts:163-175`). `adapter.openFile(workspaceId, path)` calls the host method `editor.open` with `{ workspaceId, path }` (`src/worker/adapter.ts:660-662`). `openReport` tries each workspace id form until one works (`src/worker/api.ts:437-451`); when the lead's folder is gone it falls back to the project's main checkout, else the focused workspace (`reportFallback`, `src/worker/api.ts:455-465`); `openFileAt(root, file)` finds the workspace by path and returns `{ ok, error }` (`src/worker/api.ts:466-476`). The palette command `conductor.openLatestReport` goes through the same path (`src/worker/main.ts:206-211`). No code path asks Orca whether the file is already open; the second-open behaviour is unknown.
- The frame reads its file through `window.orca.document` (`get`, `onDidChange`, `session`, `applyEdit`; `src/ui/orca.ts:11-17`), and the run report parses the id out of the link file (`runIdOf`, `src/ui/run-report.tsx:17-24`) and refreshes on the worker's `changed` event (`src/ui/run/data.ts:4,47`). It never edits the file.
- The worker answers frames through `orca.panels.handle("api.<name>")` for every handler in `createApi` (`src/worker/main.ts:120-126`) and pushes one event, `orca.panels.post("changed", { runs })`, debounced 400 ms (`src/worker/main.ts:128-141`). Frames subscribe with `window.orca.plugin.on("changed", ...)` (`src/ui/orca.ts:39-42`); the panel does so at `src/ui/panel.tsx:47`, the run report through `use-run-detail`. Whether `panels.post` reaches editor frames as well as the sidebar panel, and whether a frame can post anything back except through `plugin.request`, is what questions N1 to N3 measure. A frame can already call `window.orca.on("workspace.changed", ...)` (`src/ui/panel.tsx:51`) and `window.orca.host.call`/`has` (`src/ui/orca.ts:8`).
- Build: `build.mjs:30-46` lists three frames (`panel`, `team-editor`, `run-report`), bundles each as an IIFE with esbuild (`target es2022`, minified), then inlines the one script and one shared stylesheet into `dist/<name>.html`. `allCss()` (`build.mjs:6-18`) concatenates every `.css` under `src/ui` into every frame. Sizes today: `dist/panel.html` 599,096 B, `dist/team-editor.html` 513,215 B, `dist/run-report.html` 443,879 B. `package.json` has `react`, `react-dom` and `esbuild` but no `@xyflow/react`.
- React Flow in the design: `docs/designs/src/wsflow/app.tsx` imports `ReactFlow`, `ReactFlowProvider`, `Background`, `BackgroundVariant`, `Controls`, `MiniMap`, `Handle`, `Position`, `useNodesState`, `useEdgesState`, `addEdge`, `useReactFlow`, `MarkerType`, `useNodesInitialized`, `ConnectionMode` from `@xyflow/react` (`app.tsx:4-8`) and renders `<ReactFlow colorMode="dark" ... connectionMode={ConnectionMode.Loose}>` (`app.tsx:1105`). Its own `package.json` pins `@xyflow/react ^13.0.3` (lock: 13.0.3, `@xyflow/system` 1.0.1) and `esbuild ^0.28.2`. `docs/designs/src/wsflow/build.mjs` builds one minified IIFE (`WorkstreamFlow.js`, 718,934 B for the whole prototype) and its stylesheet is `xyflow-layer.css` (18,299 B), whose rules are wrapped in `@layer xyflow { ... }` so the board's own unlayered rules win. That is the CSS-layer approach the question tests.
- The launch hook adds command-line words to a terminal launch: `cliArgs` and, for Claude, `--append-system-prompt`, then full-access flags, spliced before the prompt (`src/worker/hooks.ts:205-226`); `withFullAccess` and `FULL_ACCESS_ARGS` (`src/shared/agents.ts:127-175`). A chat launch has no command line the plugin can extend. Nothing in `Role` or `src/shared/team.ts` names skills or MCP servers today. `claude` 2.1.341 on the build host lists `--mcp-config`, `--strict-mcp-config`, `--disable-slash-commands`, `--setting-sources`, `--bare` and `--plugin-dir`.

Refines the umbrella: (1) S1's output was named `docs/plans/M4S1-BoardSpike.findings.md` and stays so. (2) Umbrella S1 item 3 says "R3 ... R2"; this plan splits it into questions M1 to M5 and adds the launch-path question (M5), because `--strict-mcp-config` is only reachable from a terminal launch (the hook adds words to a terminal command; a chat has none). (3) The umbrella gives no numeric budget for "bundle size"; this plan proposes budgets (Decision 6) and asks the owner to confirm them (Q1) before the live run. (4) The umbrella names fallbacks only for React Flow (a static SVG canvas for display mode, editing deferred) and for scope (MCP "Only these" moves first, risk 1); for the editor tab and the navigation it names none, so this plan proposes them and marks each "proposed by S1".

The team builds the throwaway plugin, the measurement script, the Claude probe and the findings skeleton. The live run in Orca on the Mac, and the Claude runs that need the owner's login, are the owner's (as the plan-build team file says). This plan has no UI task: its frames are throwaway and live under `scripts/spike-board/`, not `src/ui/` or `docs/designs/`, so `builder-ui` stays idle and no task needs a Screens line.

## Requirements

1. A throwaway plugin under `scripts/spike-board/plugin/` has its own manifest (id `conductor-spike-board`, so it never collides with the real `conductor` plugin or its `~/.orca-conductor/` store) with one `customEditors` entry for `.spike-board.json`, one panel, one command, and a worker that opens the link file with `editor.open` exactly as `adapter.openFile` does. Loaded only with `orca plugin dev load scripts/spike-board/plugin`; the owner unloads it after the run.
2. The editor-tab probe (questions B1 to B7) runs from the throwaway worker and its panel buttons, records for each call the host's answer and timing, and a counter and a timestamp inside the board frame show whether a tab was reused, duplicated, reloaded or kept.
3. The React Flow probe (F1 to F6) builds the throwaway board frame with the same esbuild options and the same one-file inlining as `build.mjs:30-46` (IIFE, `es2022`, minified, script and CSS inlined in one HTML), with `@xyflow/react` taken from the version locked in `docs/designs/src/wsflow/package-lock.json`, and reports raw and gzip bytes for the frame with and without React Flow against the three real frames.
4. The navigation probe (N1 to N4) makes the board frame and the sidebar-panel frame each ask the other to switch tab through (a) the existing `changed` event with a payload field and (b) a second named event (`navigate`), and records delivery, latency and what is lost when the target frame is closed or hidden.
5. A Claude probe (M1 to M5) runs `claude` non-interactively against fixture MCP servers and fixture skills in a scratch directory, with and without `--strict-mcp-config`, `--mcp-config`, `--disable-slash-commands`, `--setting-sources` and `--bare`, and records which MCP servers, tools and skills the session reports.
6. The findings file has one section per question, each with the exact command or action, the observed output (trimmed, no secrets), the date, a verdict (`works`, `works with limits`, `does not work`, or `not tested` with a reason) and the decision it drives; a go/no-go table per area at the top states, for F12.1, F13.1 and F14.2, the path each takes (Decisions 1 to 4).
7. The spike changes no product behaviour: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json` or `build.mjs`, and no new dependency in the Conductor repo. React Flow is resolved from the design folder's own `node_modules` (owner runs `npm ci` there once, which is not the repo's `npm ci`), never added to the root `package.json`.
8. The probes leave nothing behind: the throwaway plugin is unloaded, `.conductor/runs/*.spike-board.json` link files are removed, and the Claude probe works only in a scratch directory it creates and deletes.

## Decisions

1. Editor-tab questions, each a row of the findings (the id is used in the findings headings):
   - B1: does opening the same link file twice with `editor.open` reuse the open tab (focus it), open a second tab, or error? Evidence: tab count, and the frame's load counter.
   - B2: does the same relative path in two checkouts of one repo (the main checkout and a worktree) open two tabs? And does opening from the lead's worktree and from the main checkout name the same file or two?
   - B3: how long from the host call to the first paint of the frame (ms, median of 5, cold and warm)?
   - B4: does the frame keep its state when its tab is switched away and back (counter, scroll, a selected node), and when the window is reloaded?
   - B5: does the frame receive live data: `window.orca.plugin.on("changed")` from the worker and `orca.document.onDidChange` when the worker rewrites the link file, and does `document.get()` return a read-only text document?
   - B6: can the worker, or the plugin command, tell whether the tab is open or close it (`host.has("editor.close")`-style probe: list `window.orca.host.has` and the host methods the worker's `host.call` accepts for `editor.*`)?
   - B7: does the palette command (`commands.register`) open the tab with the focused workspace when no workspace is passed, and what happens with no workspace focused?
   (applies to: 1)
2. React Flow questions:
   - F1: raw and gzip bytes of the board frame with React Flow, against the same frame without it and against `dist/run-report.html`, `dist/team-editor.html`, `dist/panel.html`.
   - F2: does `xyflow-layer.css` (`@layer xyflow`) coexist with the plugin's unlayered stylesheet: nodes, edges, handles, minimap and controls styled right in light and dark, no rule of `src/ui/styles.css` overridden by the layer, and no layout change in the three existing frames when the 18 KB layer sits in `allCss()`?
   - F3: does the built frame make any network request (a script scan for `http`, `fetch`, `XMLHttpRequest`, `import(`, `new Worker`, `WebSocket`, font and image URLs, plus the browser's network log) and does the "React Flow" attribution link need hiding (`proOptions`) or routing through `window.orca.shell.openExternal`?
   - F4: inside Orca's sandboxed frame, do pan, wheel zoom, node drag, dragging from a handle to link, selecting a link and pressing Delete, the minimap and `fitView` work, with the host's keyboard focus rules?
   - F5: does the canvas stay usable at 50 nodes and 80 edges (frame time while dragging, median fps, first paint) and at the editor tab's real size?
   - F6: does `light-dark()`, `ResizeObserver` and the page-scales-to-fit-window behaviour (umbrella section 3.1) work in the frame, and does the board's page scale correctly at 1280 and 1920 px wide?
   (applies to: 3)
3. MCP and skills questions:
   - M1 (R3): with `--strict-mcp-config --mcp-config <file>` and two servers in the file, does Claude list exactly those two (and no server from the user, project or local config)?
   - M2: do the listed servers' tools actually load and answer, and does a server in the file that fails to start show as failed and not block the session?
   - M3 (R2): can "Only these" skills be held for Claude at launch: with `--disable-slash-commands` all skills go; with `--setting-sources` or a project `.claude/skills` layout and `--plugin-dir` only a chosen set loads. Which exact flag set leaves only the listed skills, and is there a flag that does it for the user-level skills in `~/.claude/skills`?
   - M4: do "Own setup" (no flag) and "Add to its own" (the plugin adds `--mcp-config` without `--strict-mcp-config`, or a `--plugin-dir` for extra skills) behave as the three-mode switch needs, and is anything the session reports different from the files given?
   - M5: how does the plugin apply any of it at launch: terminal only (the hook splices words, `src/worker/hooks.ts:205-226`), or chat too? And for a non-Claude agent (codex, gemini, opencode): what do their `--help` and docs say, so the role panel can label it "advice" there?
   (applies to: 4)
4. Navigation questions:
   - N1: does the existing `changed` event reach the editor frame as well as the sidebar panel, and the reverse?
   - N2: can a frame send a message to another frame at all, other than through `plugin.request` to the worker (the worker then posts)? Evidence: the `window.orca` surface listed by the probe.
   - N3: round-trip latency frame A to worker to frame B for (a) `changed` with a `nav` field, (b) a new `navigate` event; what each does when frame B is not open or its tab is hidden; and whether the worker should hold the pending target (`api.navTarget`) for a frame that opens later.
   - N4: how does "Open factory" from the sidebar both open the tab and land on a given board tab (link file content, a `navigate` after open, or `api.navTarget` read at mount)?
   (applies to: 1, 2)
5. Go/no-go table, one row per decision, with the fallback. The umbrella names the React Flow fallback; the others are proposed by S1 and need the owner's yes on Q2.

   | Area | Go when | No-go when | Fallback | Named by |
   | --- | --- | --- | --- | --- |
   | Editor tab (B1 to B7) | B1: reuse or a harmless second tab (state in the worker, frames are stateless); B3 under 1500 ms warm; B5: `changed` or `onDidChange` reaches the frame | B1 loses unsaved board state on reopen and B5 fails (no live data), or `editor.open` errors for a non-JSON link | Reuse: F12.1 opens one tab per project and keeps its draft state in the worker (`api.boardState`). Duplicates: F12.1 accepts two tabs, no draft in the frame. Else: board stays in the sidebar's wider frame, tab deferred | Risk 2; fallbacks proposed by S1 |
   | React Flow (F1 to F6) | F1 under the budget of Decision 6; F2, F3, F4 all work; F5 median at least 30 fps | F1 over the hard cap, or F3 shows a network call that cannot be removed, or F4 fails (cannot link or delete) | Static SVG canvas for display mode only, editing deferred (F13.2 slips out of M4) | Risk 3 (named) |
   | MCP and skills (M1 to M5) | M1 yes and M3 yes for Claude in a terminal launch | M1 no, or M3 has no flag combination that leaves only the listed skills | "Only these" is labelled advice (a line added to the role's instructions), not enforced; the switch keeps its three modes | Section 3.6, risk 1 (named) |
   | Navigation (N1 to N4) | N1 yes: `changed` carries a `nav` field | N1 no and N2 no (no route between frames) | A new `navigate` event posted by the worker; else the worker holds `api.navTarget` and each frame polls it on `changed` and on focus | Section 4 S1 item 4 (named) |

   (applies to: 5)
6. Budgets (proposed by S1, confirm in Q1): for F1, React Flow plus its CSS adds at most 300 KB raw and 100 KB gzip to the frame (target), 600 KB raw (hard cap). The three real frames are 444 to 599 KB each, so the board frame (React, kit, shell, React Flow) is allowed up to 1.2 MB raw in `dist/factory-board.html`; the prototype's whole `WorkstreamFlow.js` is 718,934 B, which includes the Teams, Archive, Settings and Commands apps, so React Flow's share is expected to be well under that. Tracked `dist/` grows by the frame's size on every release, which is why a cap exists. A number between target and cap is a `works with limits` verdict that tells F13.1 to import only the used parts and to lazy-load nothing (single inline script).
   (applies to: 3, 5)
7. Safety and cleanliness: the throwaway plugin has its own id and manifest; the probes create files only under `scripts/spike-board/`, `build/frames/spike-board-plugin/` (ignored by `.gitignore`: `build/frames/`) and the scratch directory the Claude probe makes under `os.tmpdir()`; nothing is written into the owner's real `.conductor/` except `runs/*.spike-board.json` link files (the folder `.conductor/.gitignore` already ignores), removed at the end. No `.claude/` file of the owner's is edited; the Claude probe never touches `~/.claude`.
   (applies to: 1, 4)
8. The Claude runs call a real model, so they use the cheapest model and the smallest prompt (`claude -p` with the prompt "reply with the word ok", or `--output-format stream-json` and read the `system` init message that lists servers, tools and skills without asking the model anything that costs more). The init message is the evidence; a model's answer about its tools is not (Q3).
   (applies to: 4)
9. Findings are evidence, not authorization. They never record a token, a login, a webhook URL or a full path under a user's home; ids and paths are trimmed. The findings file is Markdown, not a conductor-plan, and is not imported by `--plan`.
   (applies to: 5)
10. Verdict vocabulary and decision matrix are fixed (as S0): `works`, `works with limits`, `does not work`, `not tested` with a reason; section headings are fixed (`## B1.` to `## N4.`) so the F12.1, F13.1 and F14.2 plans can link to them.
   (applies to: 5)
11. The throwaway frames carry no product copy and no design tokens; they are not matched against any design board and are deleted with the plugin. If S1 shows the board's real frame needs a different base (for example the page scale), that is a finding for F12.1, not a change here.
   (applies to: 1, 2)

## Design

### Throwaway plugin (applies to: 1)

`scripts/spike-board/plugin/` is built into `build/frames/spike-board-plugin/` by `scripts/spike-board/build.mjs` and loaded from there with `orca plugin dev load build/frames/spike-board-plugin`. It holds:

- `orca-plugin.json`: manifest version 2, `execution: "trusted-worker"`, id `conductor-spike-board`, `main: "worker.mjs"`, `contributes.panels` (one panel, `entry: "panel.html"`), `contributes.customEditors` (id `board`, `extensions: [".spike-board.json"]`, `entry: "board.html"`, `priority: "default"`), `contributes.commands` (`spike.openBoard`), and the capabilities the real plugin needs to open files (`workspace:read`), nothing else. The schema URL and `engines.orca >=1.4.259` are copied from the real manifest.
- `worker.mjs`: registers `api.openBoard`, `api.openBoardTwice`, `api.openBoardIn` (a path), `api.hostMethods` (calls `host.has` for the `editor.*` names it knows and returns what answers), `api.touchLink` (rewrites the link file with a new counter), `api.postNav` (posts `changed` with a `nav` field and a `navigate` event, each with `sentAt`), `api.navTarget`, and `api.log` (appends probe lines to `os.tmpdir()/spike-board.log`). It writes `.conductor/runs/spike.spike-board.json` (`{ "spikeBoard": "<n>" }`) beside the real run links and opens it with `editor.open { workspaceId, path }`, the same call as `src/worker/adapter.ts:660-662`.
- `panel.html`: buttons for each probe (Open, Open twice, Open in worktree, Touch link, Send nav) and a table of results, each with the host's answer and `Date.now()` stamps.
- `board.html`: shows a load counter (incremented in `sessionStorage` and also sent to the worker), a mount timestamp, the document text and `readOnly`, every `changed` and `navigate` received with its `sentAt` and latency, a React Flow canvas with 3 nodes, a button "Make 50 nodes", and a frame-time meter.

### Frame sources and build (applies to: 2, 3)

`scripts/spike-board/frames/board.tsx` and `panel.tsx` are plain React frames written for the probe (React and `react-dom` from the repo's `node_modules`). `scripts/spike-board/build.mjs` builds each with the options of `build.mjs:30-46` (`bundle`, `platform: "browser"`, `format: "iife"`, `target: "es2022"`, `jsx: "automatic"`, `minify`, `define process.env.NODE_ENV "production"`), resolving `@xyflow/react` through an `alias` to `docs/designs/src/wsflow/node_modules/@xyflow/react` (the owner has run `npm ci` in that folder). It inlines the script and CSS into one HTML file as `writeFrames` does, in two variants of `board.html`: `board-noflow.html` (the same frame without React Flow) and `board.html` (with it, plus `docs/designs/src/wsflow/xyflow-layer.css`). It refuses to run if the alias target is missing and prints the command to run (`npm ci` in `docs/designs/src/wsflow`), never installing anything itself.

`scripts/spike-board/measure.mjs` prints a JSON report: raw and gzip bytes of both variants and of `dist/panel.html`, `dist/team-editor.html`, `dist/run-report.html`; the size of `xyflow-layer.css`; a scan of both variants for `http://`, `https://`, `fetch(`, `XMLHttpRequest`, `WebSocket`, `import(`, `new Worker`, `@import`, `url(` (listing each hit with 60 characters around it); and the order of the stylesheet cascade (is `@layer xyflow` before the unlayered rules). F2 is checked in the browser by the owner on the board frame (computed styles of `.react-flow__node`, `.react-flow__handle`, `.react-flow__edge-path` against the layer) and, for the "does the layer disturb the three real frames" half, by a second run of `scripts/spike-board/measure.mjs --css-into-frames`, which builds copies of the three real frames' HTML into `build/frames/spike-board-plugin/frames-check/` with the layer appended to `allCss()` output and diffs the number of CSS rules whose selector also appears in `xyflow-layer.css` (zero expected); the layout check itself is the owner's look at the three frames in Orca. `src/ui/**/*.css` is never edited.

### Claude probe (applies to: 4)

`scripts/spike-board/probe-claude.mjs` (Node, no dependencies) makes a scratch directory under `os.tmpdir()` holding: `.mcp.json` with a project server `proj-echo`; `.claude/skills/spike-skill-a/SKILL.md` and `spike-skill-b` (one-line descriptions); `fixtures/echo-mcp.mjs` (a hand-written stdio MCP server speaking JSON-RPC `initialize`, `tools/list`, `tools/call`, tool `echo`, no dependency); and two config files `only-a.json` (server `spike-a`) and `a-and-b.json` (`spike-a`, `spike-b`, and `spike-broken` whose command does not exist). It runs, with `--output-format stream-json --verbose`, `-p "ok"` and a cheap model, and parses the first `system`/`init` line (its `mcp_servers`, `tools`, and `skills` or `slash_commands` fields; the script prints whichever names the installed `claude` reports):

| Run | Flags | Question |
| --- | --- | --- |
| baseline | none | what a member sees today (project and user servers, all skills) |
| M1 | `--strict-mcp-config --mcp-config a-and-b.json` | only `spike-a`, `spike-b`; `spike-broken` shown failed; no `proj-echo` |
| M1b | `--strict-mcp-config --mcp-config only-a.json` | exactly one server |
| M1c | `--mcp-config a-and-b.json` (no strict) | "Add to its own": project server plus the two |
| M1d | `--strict-mcp-config` with no `--mcp-config` | none (the "no MCP" case) |
| M2 | M1 plus a `tools/call` of `echo` through the model's tool list shown in the init message | tools load |
| M3a | `--disable-slash-commands` | all skills gone |
| M3b | `--setting-sources project` | user-level skills gone, project skills kept |
| M3c | `--setting-sources project` with `.claude/skills` holding only the allowed skill (a per-member scratch copy) | only the allowed skills |
| M3d | `--plugin-dir <dir with one skill>` plus `--disable-slash-commands` | extra skill added, or not |
| M3e | `--bare` | what a bare session lists |

Each run prints `{ id, command, exitCode, init: { mcpServers, toolCount, skills }, durationMs, stderrTail }`; `--dry-run` prints the commands and runs nothing; the script refuses to run without `--yes` because it starts the real `claude`. The user-level skills check (M3b, "no flag does it for `~/.claude/skills`") reads `~/.claude/skills` only to count entries and prints the count, never names or contents. For other agents the script prints `<agent> --help` lines that mention `mcp`, `skill`, `config` for each of `codex`, `gemini`, `opencode` found on `PATH`, as evidence for M5's "advice" labels; it never starts them.

The script also reads `src/worker/hooks.ts` is not needed at run time; M5's launch-path answer is a code reading recorded in the findings: the hook splices words into a terminal command before the prompt (`src/worker/hooks.ts:205-226`), so Claude flags apply to a terminal launch; a chat launch has no command line, so the role panel must say "terminal only" next to an enforced mode, and "advice" otherwise.

### Navigation probe (applies to: 2)

The throwaway worker's `api.postNav({ to })` posts two things at once with `orca.panels.post`: `"changed"` with `{ runs: [], nav: { to, id, sentAt } }` and `"navigate"` with `{ to, id, sentAt }`. Both frames subscribe to both, show each receipt with `Date.now() - sentAt`, and each has buttons "Ask the other frame to switch to tab X" which call `plugin.request("api.postNav", ...)`. Cases: both frames open; only the board open; board tab hidden behind another tab; panel closed; the target opened after the post (does it get the last message, or must it read `api.navTarget` at mount). `api.navTarget` stores the last target so N4's "open then land" can be compared with "link file content" (`{ "spikeBoard": "n", "tab": "approvals" }` read by `document.get()`).

### Findings file (applies to: 5)

`docs/plans/M4S1-BoardSpike.findings.md`: header (date, Orca version, `claude --version`, `@xyflow/react` version, repo, host OS); the go/no-go matrix of Decision 5 as the first table with a verdict and the path F12.1, F13.1 and F14.2 take; sections `## B1.` to `## B7.`, `## F1.` to `## F6.`, `## M1.` to `## M5.`, `## N1.` to `## N4.`, each with Command, Output, Verdict, Decision; a "Copy for F12.1, F13.1, F14.2" block holding the exact `customEditors` entry, link-file content, esbuild alias and CSS order, and `claude` flag sets the later plans will use; and an "Open after the spike" list. The team writes the skeleton with every section present and verdict `not tested`; the owner fills it from the live run.

### Where it hands over (applies to: 5)

F12.1 reads B1 to B7 and N1 to N4 (editor tab behaviour, link file content, router transport) and F2/F3 for the frame's CSS order and network-free check; it still owns the real `customEditors` entry, `build.mjs` frame and `orca-plugin.json`. F13.1 reads F1 to F6 (go, or the static SVG fallback) and edits the build to add `@xyflow/react`. F14.2 reads M1 to M5 and decides which of the three modes are enforced (Claude, terminal) and which are labelled advice. D4 needs nothing from S1.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`; code files live under `scripts/spike-board/` only. `scripts/` is not in `tsconfig.json` (`include` lists `src`, `tests` and `build.mjs`), so the spike's files are plain `.mjs` and `.tsx` built by esbuild, not typechecked.
2. Live Orca, `orca plugin dev load` and the `claude` runs are the owner's, on the Mac. The team does not load a plugin, start `claude`, push, or open a PR, and does not run `npm ci` (members never install; the owner runs `npm ci` in `docs/designs/src/wsflow` once).
3. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons in the scripts; Node 22.12+ (no Bun). Findings contain no secrets and no home-directory contents.
4. The Claude probe starts a real model session: it needs `--yes`, uses one prompt word and the cheapest model, and cannot run in CI. `--dry-run` is the only mode the team runs.
5. No UI task: nothing under `src/ui/` or `docs/designs/` is touched, so there is no harness or Playwright work, and `builder-ui` takes no task. The throwaway frames are not product UI.
6. Leave nothing behind: the plugin is unloaded, link files and the scratch directory removed (Acceptance 5).

## Risks

none
<!-- K1 — the throwaway plugin's id or `.spike-board.json` extension collides with a real plugin or the real `conductor` store — level 2 — guard: its own id `conductor-spike-board`, its own extension, and it writes nothing to `~/.orca-conductor/` — task 1 -->
<!-- K2 — React Flow resolved from the design folder is a different version from the one F13.1 will install, so the sizes mislead — level 2 — guard: the build prints the resolved `@xyflow/react` and `@xyflow/system` versions from the lock and the findings header records them; F13.1 pins the same — task 3 -->
<!-- K3 — a verdict is written from the Claude model's own answer about its tools, or from memory of an older `claude` — level 3 — guard: only the `system` init message and the printed `claude --version` count as evidence; unrun items stay `not tested` — task 4 -->
<!-- K4 — the Claude probe reads or leaks the owner's `~/.claude` skills or logins — level 3 — guard: it counts entries and prints the count only, never names or contents, and runs in a scratch directory with `--yes` required — task 4 -->
<!-- K5 — a link file or loaded throwaway plugin is left in the owner's Orca — level 2 — guard: `build.mjs` and the worker print a cleanup list (link files and the unload command) at the end of the run and Acceptance 5 checks it — task 1 -->

## Open Questions

none
<!-- Q1 — Confirm the size budgets of Decision 6 (React Flow adds at most 300 KB raw and 100 KB gzip as target, 600 KB raw hard cap; board frame up to 1.2 MB raw)? The umbrella gives none — blocks: none — pick: yes; the cap is about one existing frame (444 to 599 KB), and tracked `dist/` grows by the frame on every release, so a number is better than judging F1 afterwards -->
<!-- Q2 — Accept the fallbacks S1 proposes for the editor tab (one tab per project with state in the worker; duplicates accepted; else the board stays in the sidebar), since the umbrella names none? — blocks: none — pick: yes; they keep F12.1 reviewable whichever way B1 answers, and risk 2 asks for an answer before F12.1's review -->
<!-- Q3 — Is the `system` init message of `claude -p --output-format stream-json --verbose` an acceptable evidence for M1 to M4 (servers, tools, skills the session loaded), instead of asking the model what it has? — blocks: none — pick: yes; it is what the CLI reports before any model turn, costs one prompt word, and a model's answer about its tools can be wrong -->
<!-- Q4 — Should M5 also test a chat launch (a Claude chat has no command line)? — blocks: none — pick: read only: the hook splices words only into a terminal command (`src/worker/hooks.ts:205-226`), so the findings say "terminal only" for enforced modes; a chat test needs a plugin change this spike does not make -->

## Tasks

### 1. Throwaway plugin: manifest and worker
- Role: builder-core
- After: none
- Files: `scripts/spike-board/plugin/orca-plugin.json`, `scripts/spike-board/plugin/worker.mjs`
- Done when: `node --check scripts/spike-board/plugin/worker.mjs` exits 0; `node -e 'JSON.parse(require("fs").readFileSync("scripts/spike-board/plugin/orca-plugin.json","utf8"))'` exits 0; the manifest id is `conductor-spike-board`, declares a `customEditors` entry for `.spike-board.json` (entry `board.html`), one panel (`panel.html`) and the command `spike.openBoard`; the worker registers `api.openBoard`, `api.openBoardTwice`, `api.openBoardIn`, `api.hostMethods`, `api.touchLink`, `api.postNav`, `api.navTarget` and `api.log`, and prints at exit a cleanup list (link files written, unload command); `git diff --stat -- src dist package.json orca-plugin.json build.mjs` is empty.
- Detail: Mirror `adapter.openFile` (`src/worker/adapter.ts:660-662`: `host.call("editor.open", { workspaceId, path })`), `runReportFile` (`src/worker/api.ts:163-175`) for the link file and its `wx` write, and `openFileAt` (`src/worker/api.ts:466-476`) for finding the workspace by path. `api.postNav` posts `changed` (with a `nav` field) and `navigate` through `orca.panels.post`, each with `sentAt = Date.now()`, as the real worker posts `changed` (`src/worker/main.ts:128-141`). `api.openBoardTwice` calls `editor.open` twice in a row on the same path and returns both host answers with timings; `api.openBoardIn` takes a workspace id and a path so the owner can open the same relative path from a worktree. `api.hostMethods` returns, for each of `editor.open`, `editor.close`, `editor.focus`, `editor.list`, `editor.isOpen`, `commands.run`, whether `host.has` or a harmless call answers. Write no file outside the checkout's `.conductor/runs/` and `os.tmpdir()`. Never touch `~/.orca-conductor/`.

### 2. Throwaway frames: board with React Flow, and the sidebar panel
- Role: builder-core
- After: 1
- Files: `scripts/spike-board/frames/board.tsx`, `scripts/spike-board/frames/board-noflow.tsx`, `scripts/spike-board/frames/panel.tsx`
- Done when: the three files exist and `board.tsx` imports `ReactFlow`, `Background`, `Controls`, `MiniMap`, `Handle`, `addEdge`, `useNodesState`, `useEdgesState` and `ConnectionMode` from `@xyflow/react` (the same names `docs/designs/src/wsflow/app.tsx:4-8` uses), while `board-noflow.tsx` imports nothing from it; `grep -c "@xyflow/react" scripts/spike-board/frames/board-noflow.tsx` prints 0; `board.tsx` shows the load counter, mount time, the document text and `readOnly`, every `changed` and `navigate` receipt with latency, a canvas of 3 nodes, a "Make 50 nodes" button and a frame-time meter; `panel.tsx` has one button per probe of task 1 and a results table; nothing under `src/` or `docs/designs/` changed.
- Detail: Read `window.orca` the way `src/ui/orca.ts:3-42` types it (`plugin.request`, `plugin.on`, `on`, `host.has`, `document.get`, `document.onDidChange`) and list every key of `window.orca` in a "frame surface" block for N2. Use `colorMode="dark"` and `proOptions={{ hideAttribution: false }}` first so F3 sees the attribution link; the frame never calls `fetch`. The load counter uses `sessionStorage` and also calls `api.log`. No design tokens, no product copy (Decision 11). This is a throwaway frame, not product UI, so no Screens line is needed.

### 3. Frame build and measurement script
- Role: builder-core
- After: 2
- Files: `scripts/spike-board/build.mjs`, `scripts/spike-board/measure.mjs`
- Done when: `node scripts/spike-board/build.mjs --dry-run` prints the esbuild options (equal to `build.mjs:30-46` for the frame target), the `@xyflow/react` alias target and the output folder `build/frames/spike-board-plugin/` and exits 0 without writing; without the design folder's `node_modules` the real run exits non-zero and prints "run npm ci in docs/designs/src/wsflow" and writes nothing; `node scripts/spike-board/measure.mjs --help` lists `--css-into-frames`; with a built output it prints a JSON report with raw and gzip bytes for `board.html`, `board-noflow.html`, `dist/panel.html`, `dist/team-editor.html` and `dist/run-report.html`, the size of `docs/designs/src/wsflow/xyflow-layer.css`, the network-scan hits and the resolved `@xyflow/react` and `@xyflow/system` versions; `git diff --stat -- build.mjs src dist package.json package-lock.json` is empty.
- Detail: Reuse the one-file inlining of `writeFrames` (`build.mjs:36-45`) in the spike's own script rather than importing from `build.mjs` (do not edit it, and do not change `allCss()`); append `xyflow-layer.css` to the board variant only. Output only under `build/frames/spike-board-plugin/` (ignored by `.gitignore`), where it also copies `orca-plugin.json` and `worker.mjs` from task 1, so that `orca plugin dev load build/frames/spike-board-plugin` is the one load command. `--css-into-frames` writes the three real frames with the layer added to the CSS into `frames-check/` and prints how many selectors of the layer also occur in `src/ui/**/*.css`; it never writes into `dist/`. Do not run `npm ci` or install anything; resolve versions by reading `docs/designs/src/wsflow/node_modules/@xyflow/*/package.json`.

### 4. Claude probe for MCP servers and skills
- Role: builder-core
- After: 1
- Files: `scripts/spike-board/probe-claude.mjs`, `scripts/spike-board/fixtures/echo-mcp.mjs`
- Done when: `node scripts/spike-board/probe-claude.mjs --dry-run` prints the full command list of runs baseline, M1, M1b, M1c, M1d, M2, M3a to M3e and the `--help` greps for codex, gemini and opencode, runs no `claude` and exits 0; without `--yes` the real mode refuses with a message naming the flag; `node scripts/spike-board/fixtures/echo-mcp.mjs` answers an `initialize`, `tools/list` and `tools/call` request piped on stdin with valid JSON-RPC (check with one `printf ... | node ...` line the script prints); `grep -n "claude/skills\|\.claude" scripts/spike-board/probe-claude.mjs` shows `~/.claude/skills` is only counted (an entry count), never read or printed by name; `git diff --stat -- src dist package.json` is empty.
- Detail: Parse the first `system` line with subtype `init` of `claude -p "ok" --output-format stream-json --verbose --model <cheapest>`; print the fields the installed `claude` actually has for MCP servers, tools and skills, and print the whole init keys list too so a renamed field is visible. Build the scratch directory under `os.tmpdir()` and delete it in a finally path. `echo-mcp.mjs` is dependency-free (newline-delimited JSON-RPC over stdio). `spike-broken` points at a command that does not exist. Record `claude --version` first. Flags to cover are in the Design table; do not add any flag the installed `claude --help` does not list (the script checks `--help` first and marks a missing flag `not tested`). Never start any agent other than `claude`.

### 5. Findings skeleton
- Role: builder-tests-docs
- After: 3, 4
- Files: `docs/plans/M4S1-BoardSpike.findings.md`
- Done when: the file has the header block, the go/no-go matrix of Decision 5 with one row per area and a verdict column set to `not tested`, a section for each of B1 to B7, F1 to F6, M1 to M5 and N1 to N4 with empty Command, Output, Verdict and Decision lines, the "Copy for F12.1, F13.1, F14.2" block and the "Open after the spike" list; `grep -c "^## [BFMN][1-7]\." docs/plans/M4S1-BoardSpike.findings.md` prints 22; no section claims a result.
- Detail: Take the question wording, thresholds and fallbacks from this plan's Decisions 1 to 6. For each section name the script and the owner's manual step that produces its evidence (`api.openBoardTwice` for B1, `measure.mjs` for F1 and F3, `probe-claude.mjs` for M1 to M4, the panel's "Send nav" for N1 to N3). Do not fill any verdict; the owner does that from the live run.

### 6. Review
- Role: reviewer
- After: 5
- Files: none
- Done when: the reviewer reports that each question B1 to N4 maps to one of the umbrella's S1 items 1 to 4, risks 2 and 3 or decisions 1 and 6, that `--dry-run` of tasks 3 and 4 writes and runs nothing, that the Claude probe never reads `~/.claude` contents, that the throwaway manifest id differs from `conductor`, and that `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty; any gap is sent back.

## Acceptance

1. Tasks 1 to 5 are done as above, and `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs` is empty.
2. Owner, once: `npm ci` in `docs/designs/src/wsflow`, then `node scripts/spike-board/build.mjs` and `node scripts/spike-board/measure.mjs`; the JSON is pasted into findings F1 and F3 (bytes against the Decision 6 budgets, network-scan hits, versions).
3. Owner, on the Mac with Orca running: `orca plugin dev load build/frames/spike-board-plugin`; the panel's probes are run and results pasted into B1 to B7 (including the same path opened from a worktree), F2, F4 to F6 (a screenshot of the canvas and the fps meter at 50 nodes) and N1 to N4 (latency table for `changed` and `navigate`, with the board tab visible, hidden and closed).
4. Owner: `node scripts/spike-board/probe-claude.mjs --yes` runs and its output is pasted into M1 to M4; M5 holds the code reading (`src/worker/hooks.ts:205-226`) and the `--help` lines for the other agents; every Claude verdict cites the init message, the `claude --version` and the date.
5. Owner: the throwaway plugin is unloaded, `.conductor/runs/*.spike-board.json` are removed, and the scratch directory is gone; the findings note the cleanup.
6. Every verdict in the findings is `works`, `works with limits`, `does not work`, or `not tested` with a reason; the go/no-go matrix at the top is filled and names, for F12.1, F13.1 and F14.2, the path each takes (Decision 5 fallbacks for any no).
7. The answers cover the umbrella's four S1 items: the second-open question (B1), React Flow size, CSS layer and no network (F1 to F3), R3 and R2 (M1 to M5), and the frame-to-frame tab switch (N1 to N4); where the answer is a no, the findings list the plan text that changes (F12.1, F13.1, F14.2, section 3.6 rows).

## Gates

1. `node scripts/spike-board/build.mjs --dry-run` and `node scripts/spike-board/probe-claude.mjs --dry-run` exit 0 and write or run nothing (proves: G1, G2, G3)
2. `grep -c "^## [BFMN][1-7]\." docs/plans/M4S1-BoardSpike.findings.md` prints 22, and rows exist for B1 (second open), F1 (size), M1 (strict MCP), M3 (skills) and N1 (event reach) (proves: G1, G2, G3, G4)
3. `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs` is empty (proves: G5)
4. Owner on the Mac: the findings carry a dated verdict and output for B1 to N4, the go/no-go matrix names the F12.1, F13.1 and F14.2 paths, and the throwaway plugin is unloaded (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Building the board shell, the real `customEditors` entry, the link file writer, the router, "Open factory" or the palette command (F12.1), and any change to `orca-plugin.json` or `build.mjs`.
2. Adding `@xyflow/react` to `package.json` or `dist/` (F13.1), or any canvas feature, node type or flow data.
3. Adding `Role` fields for skills or MCP servers, changing the launch hook, or enforcing "Only these" (F14.2).
4. Testing a chat launch, other agents' flags beyond reading their `--help`, Windows or WSL, or a remote host.
5. Any `src/ui/`, `docs/designs/` or design-canvas change (D4), and any screen matched to a design board.
6. Editing the umbrella plan or any M2 or M3 plan.

<!-- M2/M3 fixes needed: none for S1 itself. Notes for the umbrella when next edited: (1) section 4 S1 item 3 pairs R3 and R2 in one line; they have different launch paths (terminal command words only), so F14.2 should read S1's M5 before it promises the switch in a chat. (2) section 4 S1 and risk 2 name no fallback for the editor tab and none for navigation; this plan proposes them (Decision 5) and asks Rohit to confirm in Q2. No M2 or M3 plan needs a change. -->
