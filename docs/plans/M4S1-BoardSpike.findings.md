# M4 S1: Board spike findings

Date: 2026-12-14 (UTC)

Orca version: 1.4.309

Claude version (`claude --version`): not run; out of scope for this renderer evidence pass.

`@xyflow/react` version: 13.0.3; `@xyflow/system` 1.0.1. Node 24.22.2, esbuild 0.25.12, React 19.3.1.

Repository / checkout: main `a318ee8` in the isolated `m4s1-board-spike-scratch` worktree, with probe sources recovered from `d66abf5`. Only the scratch worker was fenced to this checkout and its manifest reduced to `workspace:read`. The probe frames and measurement scripts were unchanged.

Host OS: macOS, arm64.

These findings record isolated Mac runs, not an overall editor-tab or renderer verdict. The initial pass used `workspace:read`. The owner approved `workspace:write` for the throwaway plugin's scratch-only `editor.open` and paint measurement follow-up; this does not authorize product or Board owner actions. The worker and frame bytes were unchanged for the follow-up. Blank rows were not run. Raw outputs and cropped screenshots are under `build/frames/` in this scratch checkout. The plugin was unloaded and verified absent after each pass; both named synthetic links and the follow-up's scratch terminal were removed. The built manifest was returned to `workspace:read`; product source, bundles, dependencies and PR #226 were unchanged.

Archived 2026-12-15: the scratch checkout and both spike branches are removed. Their commits and the raw `build/frames/` evidence are in the owner's local archive, `_archive/orca-conductor-2026-12-15-m4-leftovers` (not in this repository).

## Owner run order

1. Ensure root `node_modules` already contains the required dependencies, including esbuild and React. Team members do not install dependencies.
2. Owner only: run `npm ci` in `docs/designs/src/wsflow`.
3. From the repository root, run `node scripts/spike-board/build.mjs` and `node scripts/spike-board/measure.mjs`.
4. Owner only: run `orca plugin dev load build/frames/spike-board-plugin`, then perform the live probes and record their results.
5. Complete the cleanup checklist under [Open after the spike](#open-after-the-spike).

## Go/no-go matrix

Completed findings and an explicit editor-tab verdict must be on main before editor implementation begins. An editor no-go blocks editor-dependent merges until a separately approved fallback surface and its proof exist; the proposed sidebar fallback is not approval. Except for the named React Flow fallback, fallbacks are proposed and need the owner's yes on Q2.

| Area | Go when | No-go when | Fallback / affected path | Verdict |
| --- | --- | --- | --- | --- |
| Editor tab (B1–B7) | Reuse or harmless duplicate with state in worker; warm B3 < 1500 ms; B5 delivers `changed` or `onDidChange` | Reopen loses unsaved state and B5 fails, or `editor.open` errors for a non-JSON link | F12.1: reuse means one tab per project with `api.boardState`; duplicates mean two tabs with no frame draft. Otherwise proposed wider sidebar, tab deferred (Risk 2) | **Works with limits — go for the tested same-checkout Mac path, with authoritative state in the worker.** B1 reused one tab, B3 warm median was 223 ms, and B5 delivered live updates. B4 replaced the frame and lost its local counter; it did not test installed draft recovery. Second-checkout operation, installed draft recovery, native lease enforcement and token isolation remain unproven. Scroll, selection, window reload and palette opening were not tested. |
| React Flow (F1–F6) | F1 within budget; F2–F4 work; F5 median ≥ 30 fps | F1 exceeds hard cap, F3 has an unremovable network call, or F4 cannot link or delete | F13.1: static SVG display only; F13.2 editing deferred, editor gate still applies (Risk 3) |  |
| MCP and skills (M1–M6) | M1 and M3 yes for Claude terminal launch | M1 no or no M3 flag combination restricts skills | F14.2 / section 3.6: label “Only these” advice, not enforcement; retain three modes (Risk 1) |  |
| Host calls (B8–B11) | Each works without a new capability, or required capability is known | Refused and no capability fixes it | F12.4 and F12.6: Copy only, clipboard or text box; F12.3: omit bring to front |  |
| Navigation (N1–N4) | N1 yes: `changed` carries `nav` | N1 and N2 no | Worker-posted `navigate`, else worker holds `api.navTarget` and frames poll on `changed` and focus (section 4 S1 item 4) |  |
| Board principal (A1) | Authenticated host context distinguishes board, sidebar and untrusted callers including spoof attempts, and owner explicitly approves | Identity missing, ambiguous, forgeable or untested, or approval withheld | F12.1, F12.3, F12.6: hand owner controls to verified sidebar; never widen socket access | No direct Board authorization; see the A1 owner-review decision. |

React Flow plus CSS target: ≤ 300 KB raw and ≤ 100 KB gzip added; hard cap: 600 KB raw added. The complete board frame may reach 1.2 MB raw. Between target and cap is `works with limits`: import only used parts and lazy-load nothing, retaining one inline script.

Independent live evidence (2026-12-15, Mac): the deployed Factory Board opened and rendered as an Orca custom-editor tab. An earlier Board spike plugin also loaded and rendered its custom editor. B1 supplies the one-tab, load-counter-1 reuse evidence; B5 supplies live data delivery.

## B1. Reopening the same link
Evidence action: panel **Open twice** (`api.openBoardTwice`); record tab count and frame load counter.

Command: Worker `api.openBoard` followed by `api.openBoardTwice`, both with the exact scratch path; native AX snapshots and the frame mount log before and after the repeat opens.

Output: `workspace:read` alone refused `editor.open`. With the approved scratch grant, the initial call returned `{opened:true}` (38 ms), then both repeat calls returned `{opened:true}` (9 and 4 ms). AX still showed one synthetic editor tab; the mount log still contained only the original frame, with load counter 1. See `build/frames/s1-open-twice.json`, `s1-w-cold-1.json`, and `s1-w-reuse-{before,open,after}.json`.

Date: 2026-12-14.

Verdict: `works` for reuse of an already-visible tab opening the same path in one isolated workspace.

Decision: Evidence supports reuse for the tested path, not draft preservation across tab switches (B4), operation in a second checkout, or permission to enable writes in the product.

## B2. Two checkouts
Evidence action: panel **Open in worktree** and **Open** for the same relative path in each checkout; record file identity and tabs.

Verdict: `not run`. No command, output, date or decision recorded.

## B3. First paint
Evidence action: panel **Open** and **Open warm**; collect five cold and five warm samples, medians and missing paint receipts.

Command: With the scratch worktree selected, close only the synthetic editor tab and call worker `api.openBoard`. Correlate each native double-rAF receipt by open ID and start timestamp. Keep the worker warm for five remounts; restart only the throwaway worker before each of five cold remounts. The Orca desktop app itself stayed running.

Output: Warm, in ms: 165, 367, 156, 223, 682 (median **223**). Restarted worker, in ms: 239, 188, 260, 146, 212 (median **212**). The warm median is below 1,500 ms. Exclude stale correlations after the prior read-only rejection and the first write-enabled background open: Orca did not mount that tab until the scratch workspace was selected 29.15 s later. See `build/frames/s1-w-paint-summary.json` and the correlated `s1-w-*-result.json` receipts.

Date: 2026-12-14.

Verdict: `works` for the selected-workspace remount timing test. Not an app-cold start, compositor pixel timestamp, or initial paint with a 50-node graph.

Decision: Reused tabs did not remount; their worker response timings are B1 evidence, not warm first-paint timings. Do not equate opening a background workspace's tab with presenting it.

## B4. Frame state
Evidence action: change counter, scroll and selection; switch tabs and return, then reload the window.

Command: Increment the native scratch editor counter, switch to the scratch terminal tab, and select the existing editor tab again.

Output: The counter reset from 1 to 0 and the frame instance changed; the file tab was not closed. See `build/frames/s1-w-increment.json` and `s1-w-hidden-final.json`.

Date: 2026-12-14.

Verdict: `does not work` for retaining frame-local counter state across this tab switch. Scroll, selection and window reload were not tested.

Decision: A tab can be reused without preserving its frame state. Do not keep authoritative drafts only in the frame.

## B5. Live data and document
Evidence action: panel **Touch link**; observe `changed`, `orca.document.onDidChange` and `document.get()` read-only text document.

Command: `orca plugin dev request … api.touchLink` against the scratch link, `orca plugin shot … --editor`, and both frames' **Send nav** controls.

Output: In the follow-up, the same native frame received `changed` with touch counter 2 (1 ms) and `document.onDidChange` with version 2 and the new synthetic JSON. Before and after had the same frame instance and mount timestamp. The document is `{kind:"text"}` and **`readOnly: false`**. See `build/frames/s1-w-b5-{before,touch,after}.json`. The touch writes only the scratch fixture through its existing fenced file handler, not a host write call.

Date: 2026-12-14.

Verdict: `works with limits`; both signals delivered live, but Orca did not mark the document read-only.

Decision: Use the live signals as evidenced; do not assume Orca enforces an immutable document in this editor.

## B6. Open and close detection
Evidence action: panel **Worker host methods** and **Frame host methods**; record `editor.*` availability and accepted calls.

Command: `orca plugin dev request … api.hostMethods` for the isolated plugin.

Output: Worker `host.has` returned true for `editor.open`, `workspace.open`, and `commands.run`; false for `editor.close`, `editor.focus`, `editor.list`, and `editor.isOpen`. `editor.open` still rejected invocation without `workspace:write` (B1). Outputs: `build/frames/s1-host-methods.json` and `s1-open-twice.json`.

Date: 2026-12-14.

Verdict: `works with limits` for worker method discovery; no editor close/reuse contract established.

Decision: Don't equate `host.has` with invocation authorization.

## B7. Palette command
Evidence action: invoke **Spike: Open board** with a workspace focused, then without a focused workspace.

Verdict: `not run`. No command, output, date or decision recorded.

## B8. Download
Evidence action: frame download button; record host response and download location without disclosing home paths.

Verdict: `not run`. No command, output, date or decision recorded.

## B9. Open external URL
Evidence action: frame open-external button; record `window.orca.shell.openExternal` result, error text and any required capability beyond `workspace:read`.

Verdict: `not run`. No command, output, date or decision recorded.

## B10. Clipboard
Evidence action: frame **Copy text** and **Copy through host** buttons; record `navigator.clipboard.writeText` and host clipboard results.

Verdict: `not run`. No command, output, date or decision recorded.

## B11. Bring workspace forward
Evidence action: panel **Worker host methods**, **Frame host methods**, **Try worker workspace focus** and **Try frame workspace focus**.

Verdict: `not run`. No command, output, date or decision recorded.

## F1. Frame size
Evidence action: owner runs `node scripts/spike-board/build.mjs` and `node scripts/spike-board/measure.mjs`; paste raw and gzip sizes for both spike frames and three real frames, delta, versions and budget comparison.

Command: `npm ci --prefix docs/designs/src/wsflow --ignore-scripts --no-audit --no-fund`, `node scripts/spike-board/build.mjs`, then `node scripts/spike-board/measure.mjs --css-into-frames`.

Output: React Flow probe 522,162 raw / 168,160 gzip bytes; no-flow control 249,146 / 77,029; delta **273,016 / 91,131**. Panel 1,044,874 / 282,735; team editor 624,631 / 179,580; run report 526,684 / 148,032. The shipped SVG Factory Board is 1,130,030 raw bytes, so the isolated delta cannot establish the shipped React Flow Board's 1.2 MB ceiling. Full report: `build/frames/s1-measure.json`.

Date: 2026-12-14.

Verdict: `works` for the probe, within the 300,000 raw / 100,000 gzip added targets.

Decision: Re-measure the actual Board after renderer integration, not by adding this delta to the shipped SVG bundle.

## F2. CSS layering
Evidence action: run `node scripts/spike-board/measure.mjs --css-into-frames` and record `overlappingSelectorCount`; use board **Inspect styles and resources** and **Switch theme**. Inspect light and dark nodes, edges, handles, minimap and controls; compare existing frames with `xyflow-layer.css` in `allCss()` and check unlayered rule precedence.

Command: `measure.mjs --css-into-frames`, then native **Inspect styles and resources** before and after **Switch theme**.

Output: The 18,299-byte `@layer xyflow` precedes unlayered rules. The selector scan reports one `from` keyframe token, not a component collision. Dark nodes, handles, edges, minimap and controls rendered. The probe's unlayered swatch changed white to RGB(34, 34, 34), but the inspected edge stroke and minimap background stayed at RGB(62, 62, 62) and RGB(20, 20, 20) when the probe switched to light; Orca itself remained dark. Outputs: `build/frames/s1-inspect-{dark,light}.json`.

Date: 2026-12-14.

Verdict: `works with limits`.

Decision: Native light Orca and visual regression comparisons of the three layer-appended frame copies remain unverified. An isolated `orca plugin shot --theme light` request settled subscribed with no errors, but reported `themeApplied:false`: “the Orca window is visible; capturing in the current theme so the app is not repainted.” The actual capture was dark (`build/frames/s1-w-light-request.json`). No foreground takeover or theme setting change was attempted.

## F3. Network and attribution
Evidence action: `node scripts/spike-board/measure.mjs`, board **Inspect styles and resources** (resources list and `attributionHref`), **Hide attribution**, and browser network log; record scan hits, namespace allow-list, font/image URLs and attribution link handling.

Command: `measure.mjs --css-into-frames`; native **Inspect styles and resources**, **Hide attribution**, and re-inspect; Playwright Chromium request observer running the identical built HTML from a local file.

Output: Zero static `fetch`, XHR, WebSocket, dynamic import, Worker, `@import`, or remote `src`/`href` hits. Three `url()` strings are local SVG fragment references. Scanner counted 28 allow-listed namespaces and eight other HTTP strings (an additional XML namespace, diagnostics/attribution, and the intentional external-open probe). Native `performance` resource entries were empty in both probe modes and after hiding attribution; the link went from `reactflow.dev` to absent without clicking it. The standalone trace saw one `file:` document request and no HTTP(S) requests. Outputs: `build/frames/s1-measure.json`, `s1-inspect-hidden.json`, `s1-chromium.json`.

Date: 2026-12-14.

Verdict: `works with limits`.

Decision: Keep attribution external routing intentional; these observations are not a full native Orca DevTools network trace.

## F4. Canvas interactions
Evidence action: in Orca test pan, wheel zoom, drag, link, select and Delete, minimap and fitView with host focus rules.

Command: `orca computer` background drags/clicks and **Delete** in the isolated editor; **Fit View** on the 50-node graph.

Output: Native handle drag added an edge (2 → 3); click selected `xy-edge__0-2`, then Delete restored 2 edges and cleared selection. Pan and minimap drag visibly moved the graph; node drag and Fit View worked. Native background wheel input did not visibly change the canvas. Standalone Chromium wheel changed CSS scale 2 → 1.51572. Outputs: `build/frames/s1-f4-{link,select,delete}.json`, `s1-f4-{pan,wheel,minimap}.png`, `s1-chromium.json`.

Date: 2026-12-14.

Verdict: `works with limits`.

Decision: Confirm actual wheel/trackpad zoom in the native editor; the current result cannot distinguish a background input limitation from an Orca frame policy.

## F5. Canvas performance
Evidence action: use 50 nodes and 80 edges; capture canvas and fps meter, drag frame time, median fps and first paint at actual tab size.

Command: Native **Make 50 nodes**, **Fit View**, five background node drags, and read the existing frame-time meter.

Output: Orca 1.4.309, 1,800 × 638 CSS-pixel canvas, 50 nodes / 80 edges. Per-drag sample counts: 11, 11, 11, 13, 10. Median frame times: 9.90, 10.00, 10.00, 10.00, 10.00 ms (101.0, 100.0, 100.0, 100.0, 100.0 fps); longest interval 10.90 ms. Follow-up B3 open-to-paint medians cover the frame's default 3-node graph, not initial paint with a 50-node graph. Outputs: `build/frames/s1-drag50-{1,2,3,4,5}.json` and `s1-f5-orca.png`.

Date: 2026-12-14.

Verdict: `works with limits`; five short native runs cleared 30 fps. Initial paint at 50 nodes remains unmeasured.

Decision: Record native performance as measured rather than extrapolating from headless Chromium or treating a failed open as a timing sample.

## F6. Frame layout
Evidence action: test `light-dark()`, `ResizeObserver` and fluid resizing without page scale in an editor tab.

Command: Native probe **Switch theme**; `orca plugin open … --panel spike-sidebar` beside the live editor.

Output: `CSS.supports` reported `light-dark()`; the unlayered swatch changed with the probe toggle. The rendered canvas readout changed 1,800 × 638 → 1,044 × 638 when the sidebar opened, retaining graph state. Outputs: `build/frames/s1-inspect-{dark,light}.json` and `s1-a1-sidebar.json`.

Date: 2026-12-14.

Verdict: `works` for the tested sidebar resize and probe color-scheme switch.

## M1. Strict MCP configuration
Evidence action: owner runs `node scripts/spike-board/probe-claude.mjs --yes`; record dated Claude version and init message for strict configuration with two servers versus user, project and local servers.

Verdict: `not run`. No command, output, date or decision recorded.

## M2. MCP tools and failed server
Evidence action: `node scripts/spike-board/probe-claude.mjs --yes`; record Claude version, init message, tool answers and failed-start behavior.

Verdict: `not run`. No command, output, date or decision recorded.

## M3. Skill restrictions
Evidence action: `node scripts/spike-board/probe-claude.mjs --yes`; compare init messages and Claude version for `--disable-slash-commands`, `--setting-sources`, project skills, `--plugin-dir` and user-level skills.

Verdict: `not run`. No command, output, date or decision recorded.

## M4. Own and additive setup
Evidence action: `node scripts/spike-board/probe-claude.mjs --yes`; compare baseline and additive MCP/plugin configurations against init messages, files and Claude version.

Verdict: `not run`. No command, output, date or decision recorded.

## M5. Launch paths and other agents
Evidence action: inspect `src/worker/hooks.ts:205-226` and capture relevant `codex`, `gemini` and `opencode` help lines; include Claude version and applicable init evidence. Chat launch is out of scope.

Verdict: `not run`. No command, output, date or decision recorded.

## M6. MCP and skills inventory
Evidence action: `node scripts/spike-board/probe-claude.mjs --yes`; record `orca mcp list` and skills-list call shapes and trimmed fields, Claude version and applicable init message.

Verdict: `not run`. No command, output, date or decision recorded.

## N1. Changed delivery
Evidence action: **Send nav** from both frames via `changed`; record delivery to sidebar and editor.

Command: **Send nav to board / overview** from native sidebar, then **Send nav to sidebar / approvals** from editor with both frames visible.

Output: Both targets received `changed` and `navigate` and switched tabs; measured visible receipts were 0–3 ms. Also observed one pending target adopted at mount after posting while the board was not mounted. Outputs: `build/frames/s1-nav-to-{board,sidebar}.json` and `s1-orca-updated.png`.

Date: 2026-12-14.

Verdict: `works` for visible delivery. The full hidden/closed matrix remains untested.

Decision: Worker-mediated post and pending target at mount are evidenced under the tested conditions.

## N2. Frame messaging surface
Evidence action: **Send nav** and inspect the listed `window.orca` surface; distinguish direct messaging from worker-mediated `plugin.request`.

Verdict: `not run`. No command, output, date or decision recorded.

## N3. Navigation latency and absence
Evidence action: **Send nav** using `changed` and `navigate` in both directions; record latency and delivery for visible, hidden and closed target frames, and pending-target behavior.

Command: See N1 for visible delivery. With the board hidden behind the scratch terminal, call worker `api.postNav` targeting the board, then reselect its still-open tab. Close only the synthetic editor tab, post `route:"pending"`, and directly reopen the synthetic editor link.

Output: Visible bidirectional receipts: 0–3 ms. Behind the terminal, the board remounted on return (B4) and adopted the pending Approvals target after 2,545 ms including time spent switching. When closed, an explicit pending target was adopted at mount after 463 ms including the manual open. These are elapsed times to applying pending state, not hidden-frame transport latency. See `build/frames/s1-w-hidden-{nav,final}.json` and `s1-w-closed-{nav,final}.json`.

Date: 2026-12-14.

Verdict: `works with limits`; tested pending-target behavior for hidden and closed board; hidden/closed sidebar delivery and frame-to-frame route parity not tested.

Decision: Persist the pending target worker-side; navigation events alone are not sufficient for a frame that has unmounted.

## N4. Open and land
Evidence action: panel **Open then land via link**, **event**, and **pending**; compare link content, event after open and pending target read at mount.

Verdict: `not run`. No command, output, date or decision recorded.

## A1. Authenticated caller provenance
Evidence action: use **A1: Inspect caller**, **A1: Send sidebar labels**, **A1: Send board labels**, and **A1: Try untrusted frame** (`api.callerContext`) from the real throwaway sidebar and editor board, including spoofed labels and payloads. Record exact host-supplied context fields and provenance, authentication, stability, spoof resistance and limitations, without secrets. An absent child bridge or CSP silence is not an authenticated untrusted-caller result. Never infer identity from request data. Direct board actions require separate owner approval; if identity is unavailable, ambiguous or untested, verified-sidebar handoff is mandatory.

Command: The native editor sent sidebar labels and the native sidebar sent board labels; the scoped, approved dev CLI also invoked the harmless handler.

Output: Host second argument held `panel.{id,surface,contributionId}` and `signal` (`AbortSignal`). Actual editor remained `editor / board`; actual sidebar remained `panel / spike-sidebar` despite opposite request labels. The approved dev CLI came through as `panel / spike-sidebar`. The built-in isolated sandbox guest reported “no host bridge in sandbox child” for both labels; neither produced a host-context receipt. Outputs: `build/frames/s1-a1-{board-spoof,sidebar,cli}.json` and `s1-w-a1-guest.json`.

Date: 2026-12-14.

Verdict: `works with limits` for the two real frame surfaces. An absent guest bridge is not authenticated untrusted-caller evidence; no authorization decision.

Decision: Keep direct Board owner actions disabled; require verified sidebar handoff, separate owner approval for any principal expansion, and review of the dev-CLI provenance boundary.

## A1 owner-review decision

Ordinary real-frame evidence: approved scratch tree SHA-256 `fa6e9c0a677c1fcd6b09e449d93153d13f140cce3337a6f70284300aecd972ec`, host fingerprint `ap1-6fe1b77b434877f4685f2e0709f347ec`. The editor reported `editor/factory-board` and the sidebar reported `panel/dashboard`; both were denied `workspace.readContext` with `capability_denied`. This does not prove spoof resistance or authenticated human identity.

Board writes are proposal-only; the verified `dashboard` sidebar confirms, following [`src/worker/inbox-review.ts`](../../src/worker/inbox-review.ts).

## Copy for F12.1, F13.1, F14.2

Populate only with observed, approved paths after the spike:

- F12.1 exact `customEditors` entry and link-file content: not established.
- F13.1 esbuild alias and CSS order: no production renderer go.
- F14.2 Claude flag sets for each mode and launch path: not run.
- A1 authorization: see the owner-review decision above.

## Open after this run

- Mac background controls worked on the follow-up; no `screen_locked` blocker remained. For a native light capture, the owner can hide or minimize Orca so `plugin shot --theme light` can apply without changing their theme. Foreground wheel/trackpad and native DevTools remain unverified; no consent to take over the owner's foreground was inferred from the scratch write grant.
- S1 remains incomplete: native light/cascade comparisons, native network inspection, wheel input, full sidebar/board navigation and provenance matrices and rows marked `not run` remain open. No MCP/skills, system clipboard, download, or external-browser action was run. The limited editor-tab go does not establish an F13.2 renderer verdict.
- Any proposed direct Board principal requires separate owner approval even after successful untrusted-caller evidence. Until then, verified sidebar handoff only.
- Plugin unloaded and verified absent; generated manifest returned to `workspace:read`; the exact synthetic links and the isolated measurement terminal were removed. Scratch checkout removal is deferred until the coordinator collects the evidence.
