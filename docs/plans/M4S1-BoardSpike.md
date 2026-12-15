# M4 S1: Board host, React Flow and MCP limits spike
Template: conductor-plan v1
Status: findings [recorded](./M4S1-BoardSpike.findings.md); editor tab works with limits on the tested same-checkout Mac path, with authoritative state in the worker. B4 observed frame-local state loss; installed draft recovery, native lease enforcement and token isolation remain unproven. No renderer verdict. B2, B7–B11, M1–M6, N2 and N4 were not run; B4–B6, F1–F6, N1/N3 and A1 retain documented limits or open checks.
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: It is known whether the factory board can open in an Orca editor tab from a link file the way the run report does today, with measured answers to: does a second open of the same file reuse the first tab, do two checkouts get two tabs, how long does a tab take to show, and does the frame keep its state and live data.
G2: It is known what `@xyflow/react` costs in a sandboxed, self-contained frame (bytes added, CSS layering against the existing stylesheet, network use, and whether pan, zoom, drag, link and keyboard delete work inside Orca's frame), with a go or no-go against fixed budgets.
G3: R3 and R2 (which take different launch paths) are answered with evidence: whether `claude --strict-mcp-config --mcp-config <file>` gives a member only its listed MCP servers, whether "Only these" skills can be held for Claude at launch, and which launch path (terminal command line only, or chat too) the plugin can use to apply either.
G4: It is known how the board frame and the sidebar frame ask each other to switch tab: through the worker's existing `changed` event, or a new `navigate` event, with measured delivery and the limits of each.
G5: `docs/plans/M4S1-BoardSpike.findings.md` records each answer with its evidence, a verdict and the fallback the umbrella names for a no, and states for F12.1 (BoardShell), F13.1 (WorkstreamsDisplay), F12.4, F12.6 and F14.2 (RolePanelCapabilities) which path each takes.
G6: It is known whether five host features later plans lean on work from a frame: a download, `shell.openExternal` (and the manifest capability it needs), `clipboard.writeText`, bringing a workspace to the front, and the call shapes of `orca mcp list` and a skills list.
G7: A harmless authenticated-caller probe determines whether Orca supplies the worker a trustworthy principal that distinguishes the board editor from the verified sidebar and untrusted callers; its evidence and limitations are recorded for an explicit owner approval decision.

## Overview

Part of [M4: Full board](./M4-FullBoard.md): section 4 (S1), section 3.1 (first row, "Board in an Orca editor tab"), 3.5 (Workstreams canvas), 3.6 (role panel Skills and MCP rows), risks 2 and 3, decisions 1 and 6 ("subject to S1's size check"). S1 can start now and depends on no M2 or M3 code. It unblocks [F12.1](./M4F12.1-BoardShell.md) (link file, `customEditors` entry, router, "Open factory"), [F13.1](./M4F13.1-WorkstreamsDisplay.md) (React Flow in the build), [F14.2](./M4F14.2-RolePanelCapabilities.md) (Skills and MCP switches "enforced where S1 proved it") and, through the router, every F12.x tab that links to another tab; [F12.4](./M4F12.4-ArchiveTab.md) (Export) and [F12.6](./M4F12.6-BoardInboxApprovals.md) ("Open on GitHub") read B8 to B11. Siblings: D4 ([M4D4-DesignPass.md](./M4D4-DesignPass.md), does not wait for S1), F12.x, F13.x, F14.x, F15.x. Spike pattern: [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md) (the team builds probes and a findings skeleton; the live run is the owner's).

Owns: the umbrella's S1 items 1 to 4, risks 2 and 3, the "S1 answers R2 and R3" note on the 3.6 Skills and MCP row, and feasibility only for 3.1 "Board in an Orca editor tab". It builds none of those rows.

Hidden, not faked: S1 draws no product screen. Everything is a throwaway frame in a throwaway plugin under `scripts/spike-board/` (own manifest and id), loaded only by the owner with `orca plugin dev load` and then unloaded. No change to `src/`, `dist/`, `orca-plugin.json`, `build.mjs` or `package.json`. This plan has no UI task, so `builder-ui` stays idle and no task needs a Screens line.

Facts the spike starts from (main, Dec 2026):

- Run report as editor tab: `orca-plugin.json:48-64` declares `customEditors` `team` (`.team.json`, `dist/team-editor.html`) and `run` (`.team-run.json`, `dist/run-report.html`), both `"priority": "default"`. `runReportFile` writes `.conductor/runs/<runId>.team-run.json` (`wx`) plus a `.conductor/.gitignore` holding `runs/` (`src/worker/api.ts:163-175`); `adapter.openFile` calls host `editor.open { workspaceId, path }` (`src/worker/adapter.ts:660-662`); `openReport` tries each workspace id form and falls back to the main checkout or focused workspace (`api.ts:437-476`); the palette command goes through the same path (`src/worker/main.ts:206-211`). Nothing asks Orca whether the file is already open, so the second-open behaviour is unknown.
- Frame data: `window.orca.document` (`get`, `onDidChange`, `session`, `applyEdit`; `src/ui/orca.ts:11-17`); the report parses its id from the link file (`src/ui/run-report.tsx:17-24`) and refreshes on `changed` (`src/ui/run/data.ts:4,47`). The worker answers `api.<name>` through `orca.panels.handle` and posts one event, `changed`, debounced 400 ms (`src/worker/main.ts:120-141`); frames subscribe with `window.orca.plugin.on` (`src/ui/orca.ts:39-42`). Whether `panels.post` reaches editor frames as well as the sidebar, and whether a frame can post anything but `plugin.request`, is what N1 to N3 measure.
- Build: `build.mjs:30-46` bundles three frames as IIFEs (`es2022`, minified) and inlines script and the shared `allCss()` stylesheet (`build.mjs:6-18`) into `dist/<name>.html`: `panel` 599,096 B, `team-editor` 513,215 B, `run-report` 443,879 B. `package.json` has no `@xyflow/react`.
- React Flow in the design: `docs/designs/src/wsflow/app.tsx:4-8` imports `ReactFlow`, `ReactFlowProvider`, `Background`, `Controls`, `MiniMap`, `Handle`, `useNodesState`, `useEdgesState`, `addEdge`, `useReactFlow`, `MarkerType`, `useNodesInitialized`, `ConnectionMode`; it renders `<ReactFlow colorMode="dark" ... connectionMode={ConnectionMode.Loose}>` (`app.tsx:1105`). Its `package.json` pins `@xyflow/react ^13.0.3` (lock 13.0.3, `@xyflow/system` 1.0.1); its `build.mjs` makes one IIFE (`WorkstreamFlow.js`, 718,934 B for the whole prototype) and its stylesheet `xyflow-layer.css` (18,299 B) is wrapped in `@layer xyflow { ... }` so the board's unlayered rules win. That layer is what F2 tests.
- Launch: the hook splices `cliArgs`, `--append-system-prompt` and full-access flags into a terminal command before the prompt (`src/worker/hooks.ts:205-226`; `src/shared/agents.ts:127-175`); a chat launch has no command line. `Role` names no skills or MCP servers today. `claude` 2.1.341 on the build host lists `--mcp-config`, `--strict-mcp-config`, `--disable-slash-commands`, `--setting-sources`, `--bare`, `--plugin-dir`.

Refines the umbrella: (1) the output keeps the name `docs/plans/M4S1-BoardSpike.findings.md`. (2) Umbrella S1 item 3 pairs "R3 ... R2" in one line; they take different launch paths (`--strict-mcp-config` needs a terminal command line, a chat has none), so this plan splits it into M1 to M6 with a launch-path question (M5). The umbrella should say so when next edited (this plan does not edit it); F14.2 reads M5 before it promises the switch in a chat. (3) The umbrella gives no numeric bundle budget; Decision 6 proposes one (Q1). (4) The umbrella names fallbacks only for React Flow and for scope (risk 1); the editor tab and navigation fallbacks are "proposed by S1" (Decision 5, Q2). (5) Section 3.1's page "scales to fit" is now "fluid" (F12.1 Decision 4), so F6 no longer measures page scale.

The team builds the throwaway plugin, measurement script, Claude probe and findings skeleton. The live run in Orca on the Mac and the Claude runs that need the owner's login are the owner's (as the plan-build team file says).

## Requirements

1. A throwaway plugin under `scripts/spike-board/plugin/` has its own manifest (id `conductor-spike-board`, so it never collides with the real `conductor` plugin or its `~/.orca-conductor/` store) with one `customEditors` entry for `.spike-board.json`, one panel, one command, and the capabilities the real plugin has (`workspace:read`) and no more, and a worker that opens the link file with `editor.open` exactly as `adapter.openFile` does. Loaded only with `orca plugin dev load scripts/spike-board/plugin`; the owner unloads it after the run.
2. The editor-tab and host-call probe (questions B1 to B11) runs from the throwaway worker and its panel buttons, records for each call the host's answer and timing, and a counter and a timestamp inside the board frame show whether a tab was reused, duplicated, reloaded or kept.
3. The React Flow probe (F1 to F6) builds the throwaway board frame with the same esbuild options and the same one-file inlining as `build.mjs:30-46` (IIFE, `es2022`, minified, script and CSS inlined in one HTML), with `@xyflow/react` taken from the version locked in `docs/designs/src/wsflow/package-lock.json`, and reports raw and gzip bytes for the frame with and without React Flow against the three real frames.
4. The navigation probe (N1 to N4) makes the board frame and the sidebar-panel frame each ask the other to switch tab through (a) the existing `changed` event with a payload field and (b) a second named event (`navigate`), and records delivery, latency and what is lost when the target frame is closed or hidden.
5. A Claude probe (M1 to M6) runs `claude` non-interactively against fixture MCP servers and fixture skills in a scratch directory, with and without `--strict-mcp-config`, `--mcp-config`, `--disable-slash-commands`, `--setting-sources` and `--bare`, and records which MCP servers, tools and skills the session reports; M6 also records the output shape of `orca mcp list` and a skills list when the `orca` CLI is on `PATH` (read-only calls).
6. The findings file has one section per question (28: B1–B11, F1–F6, M1–M6, N1–N4 and A1), each with the exact command or action, observed output (trimmed, no secrets), date, verdict and decision it drives; a go/no-go table names the path for each affected feature.
7. The spike changes no product behaviour: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json` or `build.mjs`, and no new dependency in the Conductor repo. React Flow is resolved from the design folder's own `node_modules` (owner runs `npm ci` there once, which is not the repo's `npm ci`), never added to the root `package.json`.
8. The probes leave nothing behind: the throwaway plugin is unloaded, `.conductor/runs/*.spike-board.json` link files are removed, and the Claude probe works only in a scratch directory it creates and deletes.
9. Probe A1 uses a throwaway handler with no owner action or persisted mutation. Invoke it from the real throwaway sidebar and editor frames and an untrusted caller, including spoofed sidebar/board labels and payloads. Record the host-supplied handler context and whether it is authenticated, stable and unforgeably distinguishes each caller; do not infer identity from request data. If unavailable, ambiguous or untested, the verdict is no direct board authorization. Do not log secrets.

## Decisions

1. Editor-tab questions, each a row of the findings (the id is used in the findings headings):
   - B1: does opening the same link file twice with `editor.open` reuse the open tab (focus it), open a second tab, or error? Evidence: tab count, and the frame's load counter.
   - B2: does the same relative path in two checkouts of one repo (the main checkout and a worktree) open two tabs? And does opening from the lead's worktree and from the main checkout name the same file or two?
   - B3: how long from the host call to the first paint of the frame (ms, median of 5, cold and warm)?
   - B4: does the frame keep its state when its tab is switched away and back (counter, scroll, a selected node), and when the window is reloaded?
   - B5: does the frame receive live data: `window.orca.plugin.on("changed")` from the worker and `orca.document.onDidChange` when the worker rewrites the link file, and does `document.get()` return a read-only text document?
   - B6: can the worker, or the plugin command, tell whether the tab is open or close it (`host.has("editor.close")`-style probe: list `window.orca.host.has` and the host methods the worker's `host.call` accepts for `editor.*`)?
   - B7: does the palette command (`commands.register`) open the tab with the focused workspace when no workspace is passed, and what happens with no workspace focused?
   - B8: can a frame start a download (anchor with a blob URL, or any `window.orca` call) and where does the file go? (F12.4 Export, its Q2.)
   - B9: does `window.orca.shell.openExternal` open a URL from a frame, and does it need a manifest capability the throwaway manifest (`workspace:read` only) lacks? Record the error text. (F12.6 "Open on GitHub", its Q2; `orca-plugin.json` lists no such capability today.)
   - B10: does `navigator.clipboard.writeText` or a host clipboard call work in a frame? (the F12.4 and F12.6 fallbacks)
   - B11: can the worker or a frame bring a given workspace to the front (a `workspace.*` or `editor.*` host call, tried by name through `host.has`)? (F12.3 Q2)
   (applies to: 1)
2. React Flow questions:
   - F1: raw and gzip bytes of the board frame with React Flow, against the same frame without it and against `dist/run-report.html`, `dist/team-editor.html`, `dist/panel.html`.
   - F2: does `xyflow-layer.css` (`@layer xyflow`) coexist with the plugin's unlayered stylesheet: nodes, edges, handles, minimap and controls styled right in light and dark, no rule of `src/ui/styles.css` overridden by the layer, and no layout change in the three existing frames when the 18 KB layer sits in `allCss()`?
   - F3: does the built frame make any network request (a script scan for `fetch(`, `XMLHttpRequest`, `WebSocket`, `import(`, `new Worker`, `src="http`, `href="http`, font and image URLs, with the `http://www.w3.org/` namespace URIs every React bundle carries allow-listed, plus the browser's network log) and does the "React Flow" attribution link need hiding (`proOptions`) or routing through `window.orca.shell.openExternal`?
   - F4: inside Orca's sandboxed frame, do pan, wheel zoom, node drag, dragging from a handle to link, selecting a link and pressing Delete, the minimap and `fitView` work, with the host's keyboard focus rules?
   - F5: does the canvas stay usable at 50 nodes and 80 edges (frame time while dragging, median fps, first paint) and at the editor tab's real size?
   - F6: do `light-dark()` and `ResizeObserver` work in the frame, and does a fluid layout (no page scale; F12.1 Decision 4) resize cleanly in an editor tab?
   (applies to: 3)
3. MCP and skills questions:
   - M1 (R3): with `--strict-mcp-config --mcp-config <file>` and two servers in the file, does Claude list exactly those two (and no server from the user, project or local config)?
   - M2: do the listed servers' tools actually load and answer, and does a server in the file that fails to start show as failed and not block the session?
   - M3 (R2): can "Only these" skills be held for Claude at launch: with `--disable-slash-commands` all skills go; with `--setting-sources` or a project `.claude/skills` layout and `--plugin-dir` only a chosen set loads. Which exact flag set leaves only the listed skills, and is there a flag that does it for the user-level skills in `~/.claude/skills`?
   - M4: do "Own setup" (no flag) and "Add to its own" (the plugin adds `--mcp-config` without `--strict-mcp-config`, or a `--plugin-dir` for extra skills) behave as the three-mode switch needs, and is anything the session reports different from the files given?
   - M5: how does the plugin apply any of it at launch: terminal only (the hook splices words, `src/worker/hooks.ts:205-226`), or chat too? And for a non-Claude agent (codex, gemini, opencode): what do their `--help` and docs say, so the role panel can label it "advice" there?
   - M6: what do `orca mcp list` and a skills list return (call shape and fields, trimmed), so F14.2 can show which servers and skills exist? (F14.2 Q1)
   (applies to: 4)
4. Navigation questions:
   - N1: does the existing `changed` event reach the editor frame as well as the sidebar panel, and the reverse?
   - N2: can a frame send a message to another frame at all, other than through `plugin.request` to the worker (the worker then posts)? Evidence: the `window.orca` surface listed by the probe.
   - N3: round-trip latency frame A to worker to frame B for (a) `changed` with a `nav` field, (b) a new `navigate` event; what each does when frame B is not open or its tab is hidden; and whether the worker should hold the pending target (`api.navTarget`) for a frame that opens later.
   - N4: how does "Open factory" from the sidebar both open the tab and land on a given board tab (link file content, a `navigate` after open, or `api.navTarget` read at mount)?
   - A1: Can the handler authenticate and distinguish the editor-board principal from the sidebar and untrusted callers using host-supplied context, including attempts to spoof labels? Record the exact context fields, provenance, observations and limits; owner approval is separate from feasibility.
   (applies to: 1, 2)
5. Go/no-go table, one row per decision, with the fallback. The umbrella names the React Flow fallback; the others are proposed by S1 and need the owner's yes on Q2.

   The completed findings and explicit editor-tab go/no-go verdict must be on main before editor implementation begins. A no-go blocks all editor-dependent merges until a separately approved fallback surface and its proof exist; the proposed sidebar fallback is not itself approval. React Flow no-go selects static SVG for Workstreams display only, with editing deferred and editor-dependent work still gated separately.

   | Area | Go when | No-go when | Fallback | Named by |
   | --- | --- | --- | --- | --- |
   | Editor tab (B1 to B7) | B1: reuse or a harmless second tab (state in the worker, frames are stateless); B3 under 1500 ms warm; B5: `changed` or `onDidChange` reaches the frame | B1 loses unsaved board state on reopen and B5 fails (no live data), or `editor.open` errors for a non-JSON link | Reuse: F12.1 opens one tab per project and keeps its draft state in the worker (`api.boardState`). Duplicates: F12.1 accepts two tabs, no draft in the frame. Else: board stays in the sidebar's wider frame, tab deferred | Risk 2; fallbacks proposed by S1 |
   | React Flow (F1 to F6) | F1 under the budget of Decision 6; F2, F3, F4 all work; F5 median at least 30 fps | F1 over the hard cap, or F3 shows a network call that cannot be removed, or F4 fails (cannot link or delete) | Static SVG canvas for display mode only, editing deferred (F13.2 slips out of M4) | Risk 3 (named) |
   | MCP and skills (M1 to M6) | M1 yes and M3 yes for Claude in a terminal launch | M1 no, or M3 has no flag combination that leaves only the listed skills | "Only these" is labelled advice (a line added to the role's instructions), not enforced; the switch keeps its three modes | Section 3.6, risk 1 (named) |
   | Host calls (B8 to B11) | each works from a frame without a new capability, or the capability is known | a call is refused and no capability fixes it | F12.4 Export and F12.6 "Open on GitHub" ship "Copy" only (clipboard, else a text box); F12.3 skips "bring to front" | F12.4 Q2, F12.6 Q2, F12.3 Q2 |
   | Navigation (N1 to N4) | N1 yes: `changed` carries a `nav` field | N1 no and N2 no (no route between frames) | A new `navigate` event posted by the worker; else the worker holds `api.navTarget` and each frame polls it on `changed` and on focus | Section 4 S1 item 4 (named) |
   | Board principal (A1) | Authenticated host context distinguishes board from sidebar and untrusted callers, including spoof attempts; owner explicitly approves its use | Missing, ambiguous, forgeable or untested identity, or approval withheld | Owner controls hand off to the verified sidebar; never widen socket access | F12.1, F12.3, F12.6 |

   (applies to: 5)
6. Budgets (proposed by S1, confirm in Q1): React Flow plus its CSS adds at most 300 KB raw and 100 KB gzip to the frame (target), 600 KB raw (hard cap). The real frames are 444 to 599 KB, so the board frame (React, kit, shell, React Flow) may reach 1.2 MB raw in `dist/factory-board.html`; the whole prototype `WorkstreamFlow.js` is 718,934 B including apps the board does not carry. Tracked `dist/` grows by the frame on every release, hence the cap. A number between target and cap is `works with limits`, telling F13.1 to import only the used parts and lazy-load nothing (single inline script).
   (applies to: 3, 5)
7. Safety and cleanliness: the throwaway plugin has its own id and manifest; probes create files only under `scripts/spike-board/`, `build/frames/spike-board-plugin/` (ignored: `build/frames/`) and a scratch directory under `os.tmpdir()`; the only thing written into the owner's `.conductor/` is `runs/*.spike-board.json` link files, removed at the end. No `.claude/` file is edited; the Claude probe never touches `~/.claude`.
   (applies to: 1, 4)
8. The Claude runs call a real model, so they use the cheapest model and the smallest prompt (`claude -p` with the prompt "reply with the word ok", or `--output-format stream-json` and read the `system` init message that lists servers, tools and skills without asking the model anything that costs more). The init message is the evidence; a model's answer about its tools is not (Q3).
   (applies to: 4)
9. Findings are evidence, not authorization. They never record a token, a login, a webhook URL or a full path under a user's home; ids and paths are trimmed. The findings file is Markdown, not a conductor-plan, and is not imported by `--plan`.
   (applies to: 5)
10. Verdict vocabulary is `works`, `works with limits`, `does not work`, or `not tested` with a reason; section headings are fixed (`## B1.` through `## N4.` plus `## A1.`), so dependent plans can link to them.
   (applies to: 5)
11. The throwaway frames carry no product copy or design tokens and are matched against no design board. If S1 shows the real frame needs a different base, that is a finding for F12.1, not a change here.
   (applies to: 1, 2)

## Design

### Throwaway plugin (applies to: 1)

`scripts/spike-board/plugin/` is built into `build/frames/spike-board-plugin/` by `scripts/spike-board/build.mjs` and loaded from there with `orca plugin dev load build/frames/spike-board-plugin`. It holds:

- `orca-plugin.json`: manifest version 2, `execution: "trusted-worker"`, id `conductor-spike-board`, `main: "worker.mjs"`, one panel (`panel.html`), `customEditors` (id `board`, `.spike-board.json`, `board.html`, `priority: "default"`), command `spike.openBoard`, capability `workspace:read` only (so B9 shows whether `shell.openExternal` needs more). Schema URL and `engines.orca >=1.4.259` copied from the real manifest.
- `worker.mjs`: registers `api.openBoard`, `api.openBoardTwice`, `api.openBoardIn` (a path), `api.hostMethods` (calls `host.has` for the `editor.*`, `workspace.*` and `shell.*` names it knows and returns what answers; B11), `api.touchLink` (rewrites the link file with a new counter), `api.postNav` (posts `changed` with a `nav` field and a `navigate` event, each with `sentAt`), `api.navTarget`, and `api.log` (appends probe lines to `os.tmpdir()/spike-board.log`). It writes `.conductor/runs/spike.spike-board.json` (`{ "spikeBoard": "<n>" }`) beside the real run links and opens it with `editor.open { workspaceId, path }`, the same call as `src/worker/adapter.ts:660-662`.
- `panel.html`: one button per probe (Open, Open twice, Open in worktree, Touch link, Send nav) and a results table with the host's answer and `Date.now()` stamps.
- `board.html`: shows a load counter (incremented in `sessionStorage` and also sent to the worker), a mount timestamp, the document text and `readOnly`, every `changed` and `navigate` received with its `sentAt` and latency, a React Flow canvas with 3 nodes, a button "Make 50 nodes", a frame-time meter, and buttons "Download a text file" (B8), "Open example.com" through `shell.openExternal` (B9) and "Copy text" (B10), each showing the call's result or error text.

### Frame sources and build (applies to: 2, 3)

`scripts/spike-board/build.mjs` builds `frames/board.tsx` and `panel.tsx` with the options of `build.mjs:30-46` (`bundle`, `platform: "browser"`, `format: "iife"`, `target: "es2022"`, `jsx: "automatic"`, `minify`, `process.env.NODE_ENV` defined), resolving `@xyflow/react` through an `alias` to `docs/designs/src/wsflow/node_modules/@xyflow/react`, and inlines script and CSS as `writeFrames` does, in two variants: `board-noflow.html` and `board.html` (with React Flow plus `xyflow-layer.css`). It refuses to run if the alias target is missing and prints the `npm ci` command, never installing anything.

`scripts/spike-board/measure.mjs` prints a JSON report: raw and gzip bytes of both variants and of the three real frames; the size of `xyflow-layer.css`; the scan of both variants (F3: `fetch(`, `XMLHttpRequest`, `WebSocket`, `import(`, `new Worker`, `@import`, `url(`, `src="http`, `href="http`, each hit with 60 characters around it) plus a count of `http(s)://` strings outside `http://www.w3.org/` (the namespace URIs all three tracked frames carry; expected zero); and whether `@layer xyflow` precedes the unlayered rules. F2 is checked by the owner in the browser (computed styles of `.react-flow__node`, `.react-flow__handle`, `.react-flow__edge-path`) and, for "does the layer disturb the three real frames", by `measure.mjs --css-into-frames`, which builds copies of the real frames into `build/frames/spike-board-plugin/frames-check/` with the layer appended and counts rules whose selector also appears in `xyflow-layer.css` (zero expected); the layout look in Orca is the owner's. `src/ui/**/*.css` is never edited.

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

Each run prints `{ id, command, exitCode, init: { mcpServers, toolCount, skills }, durationMs, stderrTail }`; `--dry-run` prints the commands and runs nothing; the script refuses to run without `--yes` because it starts the real `claude`. The user-level skills check (M3b, "no flag does it for `~/.claude/skills`") reads `~/.claude/skills` only to count entries and prints the count, never names or contents. With `orca` on `PATH` it also runs the read-only `orca mcp list` and the skills list command (found from `orca --help`), printing the output's keys and entry count only (M6). For other agents the script prints `<agent> --help` lines that mention `mcp`, `skill`, `config` for each of `codex`, `gemini`, `opencode` found on `PATH`, as evidence for M5's "advice" labels; it never starts them.

M5's launch-path answer is a code reading recorded in the findings: the hook splices words into a terminal command before the prompt (`src/worker/hooks.ts:205-226`), so Claude flags apply to a terminal launch; a chat launch has no command line, so the role panel must say "terminal only" next to an enforced mode, and "advice" otherwise.

### Navigation probe (applies to: 2)

The throwaway worker's `api.postNav({ to })` posts two things at once with `orca.panels.post`: `"changed"` with `{ runs: [], nav: { to, id, sentAt } }` and `"navigate"` with `{ to, id, sentAt }`. Both frames subscribe to both, show each receipt with `Date.now() - sentAt`, and each has buttons "Ask the other frame to switch to tab X" which call `plugin.request("api.postNav", ...)`. Cases: both frames open; only the board open; board tab hidden behind another tab; panel closed; the target opened after the post (does it get the last message, or must it read `api.navTarget` at mount). `api.navTarget` stores the last target so N4's "open then land" can be compared with "link file content" (`{ "spikeBoard": "n", "tab": "approvals" }` read by `document.get()`).

### Findings file (applies to: 5)

`docs/plans/M4S1-BoardSpike.findings.md`: header (date, Orca version, `claude --version`, `@xyflow/react` version, repo, host OS); the go/no-go matrix of Decision 5 as the first table with a verdict and the path F12.1, F13.1 and F14.2 take; sections `## B1.` to `## B11.`, `## F1.` to `## F6.`, `## M1.` to `## M6.`, `## N1.` to `## N4.`, each with Command, Output, Verdict, Decision; a "Copy for F12.1, F13.1, F14.2" block holding the exact `customEditors` entry, link-file content, esbuild alias and CSS order, and `claude` flag sets the later plans will use; and an "Open after the spike" list. The team writes the skeleton with every section present and verdict `not tested`; the owner fills it from the live run.

### Where it hands over (applies to: 5)

[F12.1](./M4F12.1-BoardShell.md) reads B1 to B7, N1 to N4 (editor tab behaviour, link file content, router transport) and F2/F3 (CSS order, network-free check); it still owns the real `customEditors` entry, the `build.mjs` frame and `orca-plugin.json` (including any capability B9 shows is needed). [F13.1](./M4F13.1-WorkstreamsDisplay.md) reads F1 to F6 (go, or the static SVG fallback) and edits the build to add `@xyflow/react`. [F14.2](./M4F14.2-RolePanelCapabilities.md) reads M1 to M6 and decides which of the three modes are enforced (Claude, terminal) and which are labelled advice; it reads M5 before it promises the switch in a chat. F12.3, F12.4 and F12.6 read B8 to B11 for their fallbacks. D4 needs nothing from S1.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`; code files live under `scripts/spike-board/` only. `scripts/` is not in `tsconfig.json` (`include` lists `src`, `tests` and `build.mjs`), so the spike's files are plain `.mjs` and `.tsx` built by esbuild, not typechecked.
2. Live Orca, `orca plugin dev load` and the `claude` runs are the owner's, on the Mac. The team does not load a plugin, start `claude`, push, or open a PR, and does not run `npm ci` (members never install; the owner runs `npm ci` in `docs/designs/src/wsflow` once).
3. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons in the scripts; Node 22.12+ (no Bun). Findings contain no secrets and no home-directory contents.
4. The Claude probe starts a real model session: it needs `--yes`, uses one prompt word and the cheapest model, and cannot run in CI. `--dry-run` is the only mode the team runs.
5. No UI task, harness or Playwright work; the throwaway frames are not product UI.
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
- Done when: `node --check scripts/spike-board/plugin/worker.mjs` exits 0 and the manifest parses, has id `conductor-spike-board`, declares `.spike-board.json` editor, panel and `spike.openBoard`; the worker registers `api.openBoard`, `api.openBoardTwice`, `api.openBoardIn`, `api.hostMethods`, `api.touchLink`, `api.postNav`, `api.navTarget`, `api.log` and the harmless A1 caller-context probe. The probe records host-provided context separately from request labels, has no owner action or persisted mutation, and the worker prints the cleanup list; no product files change.
- Detail: Mirror `adapter.openFile`, `runReportFile` (the `wx` link write) and `openFileAt` (`src/worker/adapter.ts:660-662`, `src/worker/api.ts:163-176,466-476`). `api.postNav` posts `changed` (with a `nav` field) and `navigate` through `orca.panels.post`, each with `sentAt = Date.now()`. `api.openBoardTwice` calls `editor.open` twice on one path and returns both answers with timings; `api.openBoardIn` takes a workspace id and path (same relative path from a worktree). `api.hostMethods` returns, for each of `editor.open`, `editor.close`, `editor.focus`, `editor.list`, `editor.isOpen`, `commands.run` and the `workspace.*` focus names it tries, whether `host.has` or a harmless call answers. Write nothing outside the checkout's `.conductor/runs/` and `os.tmpdir()`; never touch `~/.orca-conductor/`.

### 2. Throwaway frames: board with React Flow, and the sidebar panel
- Role: builder-core
- After: 1
- Files: `scripts/spike-board/frames/board.tsx`, `scripts/spike-board/frames/board-noflow.tsx`, `scripts/spike-board/frames/panel.tsx`
- Done when: the three files exist and `board.tsx` imports `ReactFlow`, `Background`, `Controls`, `MiniMap`, `Handle`, `addEdge`, `useNodesState`, `useEdgesState` and `ConnectionMode` from `@xyflow/react` (the same names `docs/designs/src/wsflow/app.tsx:4-8` uses), while `board-noflow.tsx` imports nothing from it; `grep -c "@xyflow/react" scripts/spike-board/frames/board-noflow.tsx` prints 0; `board.tsx` shows the load counter, mount time, the document text and `readOnly`, every `changed` and `navigate` receipt with latency, a canvas of 3 nodes, a "Make 50 nodes" button and a frame-time meter and the B8 to B10 buttons; `panel.tsx` has one button per probe of task 1 and a results table; nothing under `src/` or `docs/designs/` changed.
  For A1, both frames invoke the same harmless handler; the untrusted test sends forged board and sidebar labels. Capture host context and results, never secrets.
- Detail: Type `window.orca` as `src/ui/orca.ts:3-42` does and list every key of it in a "frame surface" block (N2). Use `colorMode="dark"` and `proOptions={{ hideAttribution: false }}` first so F3 sees the attribution link; the frame never calls `fetch`. No design tokens or product copy (Decision 11).

### 3. Frame build and measurement script
- Role: builder-core
- After: 2
- Files: `scripts/spike-board/build.mjs`, `scripts/spike-board/measure.mjs`
- Done when: `node scripts/spike-board/build.mjs --dry-run` prints the esbuild options (equal to `build.mjs:30-46` for the frame target), the `@xyflow/react` alias target and the output folder `build/frames/spike-board-plugin/` and exits 0 without writing; without the design folder's `node_modules` the real run exits non-zero and prints "run npm ci in docs/designs/src/wsflow" and writes nothing; `node scripts/spike-board/measure.mjs --help` lists `--css-into-frames`; with a built output it prints a JSON report with raw and gzip bytes for `board.html`, `board-noflow.html`, `dist/panel.html`, `dist/team-editor.html` and `dist/run-report.html`, the size of `docs/designs/src/wsflow/xyflow-layer.css`, the network-scan hits (w3.org namespaces allow-listed) and the resolved `@xyflow/react` and `@xyflow/system` versions; `git diff --stat -- build.mjs src dist package.json package-lock.json` is empty.
- Detail: Reuse the one-file inlining of `writeFrames` (`build.mjs:36-45`) in the spike's own script; do not import from or edit `build.mjs` or `allCss()`. Append `xyflow-layer.css` to the board variant only. Output only under `build/frames/spike-board-plugin/` (ignored by `.gitignore`), with `orca-plugin.json` and `worker.mjs` copied in so one `orca plugin dev load build/frames/spike-board-plugin` loads it. `--css-into-frames` writes the three real frames with the layer added into `frames-check/` and prints how many selectors of the layer also occur in `src/ui/**/*.css`; never into `dist/`. Resolve versions by reading `docs/designs/src/wsflow/node_modules/@xyflow/*/package.json`; install nothing.

### 4. Claude probe for MCP servers and skills
- Role: builder-core
- After: 1
- Files: `scripts/spike-board/probe-claude.mjs`, `scripts/spike-board/fixtures/echo-mcp.mjs`
- Done when: `node scripts/spike-board/probe-claude.mjs --dry-run` prints the full command list of runs baseline, M1, M1b, M1c, M1d, M2, M3a to M3e, the M6 `orca` list calls and the `--help` greps for codex, gemini and opencode, runs no `claude` and exits 0; without `--yes` the real mode refuses with a message naming the flag; `node scripts/spike-board/fixtures/echo-mcp.mjs` answers an `initialize`, `tools/list` and `tools/call` request piped on stdin with valid JSON-RPC (check with one `printf ... | node ...` line the script prints); `grep -n "claude/skills\|\.claude" scripts/spike-board/probe-claude.mjs` shows `~/.claude/skills` is only counted (an entry count), never read or printed by name; `git diff --stat -- src dist package.json` is empty.
- Detail: Parse the first `system` line with subtype `init` of `claude -p "ok" --output-format stream-json --verbose --model <cheapest>`; print the MCP, tool and skill fields the installed `claude` has, plus the whole init keys list so a renamed field shows. Build the scratch directory under `os.tmpdir()` and delete it in a finally path. `echo-mcp.mjs` is dependency-free (newline-delimited JSON-RPC over stdio); `spike-broken` points at a command that does not exist. Record `claude --version` first. Flags are in the Design table; check `claude --help` first and mark a missing flag `not tested`. Never start any agent other than `claude`.

### 5. Findings skeleton
- Role: builder-tests-docs
- After: 3, 4
- Files: `docs/plans/M4S1-BoardSpike.findings.md`
- Done when: the findings skeleton has the go/no-go matrix and sections B1–B11, F1–F6, M1–M6, N1–N4 and A1, each with empty Command, Output, Verdict and Decision lines; no section claims a result.
- Detail: Take wording, thresholds and fallbacks from Decisions 1 to 6; per section name the script or panel button that produces the evidence (`api.openBoardTwice` for B1, the B8 to B10 buttons, `measure.mjs` for F1 and F3, `probe-claude.mjs` for M1 to M4 and M6, "Send nav" for N1 to N3). Fill no verdict.

### 6. Review
- Role: reviewer
- After: 5
- Files: none
- Done when: the reviewer checks all 28 questions including A1, the authenticated provenance and spoof tests, dry-run safety, scratch isolation, throwaway identity and no product-file changes; any gap is sent back.

## Acceptance

1. Tasks 1 to 5 are done as above, and `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs` is empty.
2. Owner, once: `npm ci` in `docs/designs/src/wsflow`, then `node scripts/spike-board/build.mjs` and `node scripts/spike-board/measure.mjs`; the JSON is pasted into findings F1 and F3 (bytes against the Decision 6 budgets, network-scan hits, versions).
3. Owner, on the Mac with Orca running: `orca plugin dev load build/frames/spike-board-plugin`; the panel's probes are run and results pasted into B1 to B11 (including the same path opened from a worktree), F2, F4 to F6 (a screenshot of the canvas and the fps meter at 50 nodes) and N1 to N4 (latency table for `changed` and `navigate`, with the board tab visible, hidden and closed).
4. Owner: `node scripts/spike-board/probe-claude.mjs --yes` runs and its output is pasted into M1 to M4 and M6; M5 holds the code reading (`src/worker/hooks.ts:205-226`) and the `--help` lines for the other agents; every Claude verdict cites the init message, the `claude --version` and the date.
5. Owner: the throwaway plugin is unloaded, `.conductor/runs/*.spike-board.json` are removed, and the scratch directory is gone; the findings note the cleanup.
6. Every verdict in the findings is `works`, `works with limits`, `does not work`, or `not tested` with a reason; the go/no-go matrix at the top is filled and names, for F12.1, F13.1 and F14.2, the path each takes (Decision 5 fallbacks for any no).
7. The answers cover the umbrella's four S1 items: the second-open question (B1), React Flow size, CSS layer and no network (F1 to F3), R3 and R2 (M1 to M5), and the frame-to-frame tab switch (N1 to N4); where the answer is a no, the findings list the plan text that changes (F12.1, F13.1, F14.2, section 3.6 rows).
8. A1 contains dated sidebar, board and untrusted/spoofed-call evidence and the exact host identity contract, or `not tested` with a reason. The findings say direct board actions require separate owner approval; otherwise the sidebar handoff is mandatory.

## Gates

1. `node scripts/spike-board/build.mjs --dry-run` and `node scripts/spike-board/probe-claude.mjs --dry-run` exit 0 and write or run nothing (proves: G1, G2, G3)
2. The findings skeleton contains all 28 sections including A1, with the caller-provenance and spoof cases, and the existing B1, B9, F1, M1, M3, M6 and N1 rows. (proves: G1, G2, G3, G4, G6, G7)
3. `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs` is empty (proves: G5)
4. Owner on the Mac: findings carry dated verdicts and output for B1 to N4 and A1, name each fallback, and record a separate approval or refusal for any proposed board principal; the throwaway plugin is unloaded. (proves: G1, G2, G3, G4, G5, G6, G7)

## Not in scope

1. Building the board shell, the real `customEditors` entry, the link file writer, the router, "Open factory" or the palette command (F12.1), and any change to `orca-plugin.json` or `build.mjs`.
2. Adding `@xyflow/react` to `package.json` or `dist/` (F13.1), or any canvas feature, node type or flow data.
3. Adding `Role` fields for skills or MCP servers, changing the launch hook, or enforcing "Only these" (F14.2).
4. Testing a chat launch, other agents' flags beyond reading their `--help`, Windows or WSL, or a remote host.
5. Any `src/ui/`, `docs/designs/` or design-canvas change (D4), and any screen matched to a design board.
6. Editing the umbrella plan or any M2 or M3 plan.
