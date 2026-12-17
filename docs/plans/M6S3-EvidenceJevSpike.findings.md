# M6 S3: evidence capture and the Jev API — findings

## Header block

- Source-reading date: 2026-12-17 (team reading of help text, typings, repo code and public docs; no live owner probes were run).
- Orca: 1.4.311 (`node scripts/spike-evidence/probe-orca.mjs --yes`, 2026-12-17). macOS: 27.2.1 (`sw_vers`, 2026-12-17). Node: v24.22.2. Playwright: 1.65.2 (repo `@playwright/test`, `npx playwright --version`).
- TypeSafe spec: OpenAPI 0.2.0 at `https://api.typesafe.ai/openapi.json`, read 2026-12-17; docs index `https://docs.typesafe.ai/llms.txt`, same date.
- Owner ruling (2026-12-17, lead note): no-key path. J4 live latency and real error bodies are `not tested — deferred to final M6 QA just before deployment`. The probes stay in the repo for that run; this file is not evidence they ran.
- Scope: source observations are not live Orca results. The owner records trimmed output, dates and verdicts below, without account names, email addresses, tokens or other secrets.

## Copy for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2, F22.4a

One row per feature: the path it takes under Decision 7, the finding ids it reads, and whether the decision already has source evidence or awaits live evidence.

| Feature | Path (Decision 7) | Findings | Source-backed vs live |
| --- | --- | --- | --- |
| F20.1 | No plugin call exists for Orca quick commands: F20.1 builds its own list, no import action and no disabled control; explanatory text only. `jev.model` selection follows J2's published names and aliases (account availability not verified under the no-key ruling). | R1, J2 | Source-backed (help text and typings, no candidate invoked; J2 from the spec and docs, 2026-12-17). The original plan sentences in R1 are alignment references, not the recommended UI. |
| F21.1 | `TESTER_AVAILABLE` set per tool; "recommended" on the tool that works; recording switch only when `RECORDING_AVAILABLE`; measured permissions in the note; 60 s ready window kept unless A2 measures differently. | X1–X5, U1, U2, A2 | Live: X1–X5, U1, U2 and A2 all await the owner's run; only help text (agent-browser `screenshot`, `record start/stop`) is read so far. |
| F21.2 | Evidence roots, per-file and per-run size limits from measured sizes; thumbnail copy via `sips` only if resize works; app started through `CommandRunner`, dead server learned from the exit marker, no time limit ending a healthy server; one-tester lock kept. | X1–X5, U2, I1, A1–A4 | Live: all of these await the owner's run; I1's payload ceiling is untested without the plugin. |
| F21.3 | Thumbnails as data URLs if they render in the frame; `api.evidenceOpen`/`api.evidenceReveal` via `open` if it works; recording card only when `RECORDING_AVAILABLE`; thumbnail budget under half the largest passing answer. | I1–I3, X1–X5 | Live: I1–I3 await the owner's plugin run; X findings per F21.1. |
| F22.1 | Client built against the published OpenAPI 0.2.0 shape; `jev.model` holds a name from `GET /v1/models` (alias or versioned id), not `"typesafe"`; score read as the chosen option's probability, `note` stays empty; key in the macOS keychain until the owner chooses from J6. | J1–J6 | J1–J5 source-backed (spec and docs, 2026-12-17); J4 latency/error bodies deferred to final M6 QA; J6 storage awaits the owner's keychain/Orca test. |
| F22.2 | Terminal output tail of a finished command read via the wrapper marker and `terminal.read`; Jev asked with labels and flags only, text only (owner, 2026-12-17). | A1, J2 | J2 source-backed; A1's tail behaviour awaits the owner's app-probe run. |
| F22.4a | No "Jev reads the same screenshots" line (text only, owner, 2026-12-17); privacy line states only what TypeSafe's terms say. | J2, J5 | Source-backed (images page and legal pages, 2026-12-17). |

## Owner live checks (Mac only, owner runs each step)

Numbered, in order; each step names the findings it feeds. J4 is not here: its latency and real error bodies are deferred to final M6 QA just before deployment (owner ruling, 2026-12-17); the probe stays in the repo for that run. No step is a team action.

1. **X1–X5 — capture by tool.** In a scratch worktree of a small web app (never the `dev/` harness), start a plain agent per tool (Orca browser, Playwright skill, Playwright MCP) and ask in one prompt to open the page, save a screenshot and print its path; ask for 10 seconds of a click for the recordings (X2 `orca exec --command "record start PATH"` and its stop, X5 `recordVideo`/trace/GIF). For X2, if ffmpeg is missing when `record start` runs, install it and repeat the try once; record both results. Run `node scripts/spike-evidence/file-check.mjs --worktree <scratch worktree> <file>` on each result. Repeat X1, X3 and X4 once on the owner's app. Record each tool's format, size, time and save folder, and whether F21.2 accepts the folder.
2. **U1–U2 — computer use.** Turn on Orca computer use for the scratch agent, take a screenshot of a scratch window, record the permission prompts (which app is granted), what happens with a permission missing, and where the file goes.
3. **I1–I3 — frame and worker.** Load the spike plugin (`orca plugin dev load scripts/spike-evidence/plugin`), press "Payload" (64 KiB to 16 MiB, first failure and how). Press "Resize" once on a scratch PNG and once on a scratch JPEG saved under `~/.orca-conductor-spike/`, recording each resize's time and output size (the probe accepts image and video extensions; a recording passed to it exercises `sips` on video, which is expected to fail — record the raw error). Press "Open path" once on the PNG and once on a recording while a scratch Orca workspace is focused, recording the opened app and Finder. Press "Thumbnails" and record both the data-URL render result and the `blob:` URL result, with the time to draw nine 40 KiB thumbnails. Record the raw answers, including `editor.open`.
4. **A1–A4 — app under test.** Base invocation on the owner's app: `node scripts/spike-evidence/app-probe.mjs --worktree "$TREE" --start "$LINE" --url "$URL" --yes`. Run it cold and warm (`--wait 60`), once with `--until-exit` and a start line that ends by itself (`--start 'sh -c "echo up; sleep 5; exit 3"'`), then with `--second <second worktree>`. Record connect/first-answer/first-2xx seconds, the exit marker and output tail, what survives the terminal close, and whose app answers on a shared port.
5. **J6 — key storage.** Press "Store" for both stores, restart the plugin worker (`orca plugin restart <key from orca plugin list>`), press "Read and delete" for both, record any macOS prompt and the approval `secrets:own` asks for. If a prompt appears, allow it, record the match, then store again, restart and deny it once.
6. **Cleanup.** Press "Clean up keys" and see both stores absent; unload the plugin (`orca plugin dev unload scripts/spike-evidence/plugin`); delete the scratch worktrees and terminals; remove `~/.orca-conductor-spike/`; confirm `security find-generic-password -s conductor-spike-jev` finds nothing; remove the test secret. Record the date and result here after doing so.

## R1. Quick commands through a plugin, CLI or capability

- **Question:** Can a plugin list or run Orca quick commands through a host method, an `orca` subcommand or a manifest capability?
- **Command or action:** `node scripts/spike-evidence/probe-orca.mjs --yes` (2026-12-17, Orca 1.4.311): root `--help` verb list, `orca plugin types` host methods, generated `orca-host` typings. No candidate action was invoked.
- **Observed:** The root help lists no `quick` or `record` verb. Host methods include `commands.run`, whose params are a fixed union of Orca's own window actions (`worktree.history.back/forward`, sidebar and view toggles, `floatingWorkspace.maximize`, `tab.rename`, `workspace.rename`, `workspace.openBoard`, `view.tasks`, `sidebar.right/explorer/search/sourceControl/checks/ports.toggle`) — built-in window actions, not user quick commands. The plugin manifest capability enum (published schema in the spike manifest, `manifestVersion: 2`) carries no quick-command capability.
- **Date:** 2026-12-17.
- **Verdict:** does not work — no plugin call, `orca` subcommand or manifest capability lists or runs Orca quick commands (source-only; no candidate invoked).
- **Source:** help (Orca 1.4.311 help text and generated typings via `probe-orca.mjs --yes`).
- **Decision:** No plugin call (expected path): F20.1 builds its own list and no import; the finding lists the sentence of F20.1, D6 or the umbrella to align, because F20.1 hides the "not available yet" line and D6 draws it. A call exists: an open question to the owner; no import in M6.
- **Sentences to align:** `docs/plans/M6F20.1-CommandsSettings.md:25`: `"Import from Orca quick commands" (the drawn disabled line, R1 answer)`; `docs/plans/M6F20.1-CommandsSettings.md:237`: `4. "Ask an agent" commands, "Import from Orca quick commands" (R1: not available) and any command kind but a terminal line.`; `docs/plans/M6-EvidenceAndJev.md` 3.8 row: `Commands: "Import from Orca quick commands: not available yet." (R1 answer, as drawn)`. Handoff: explanatory text only; no import action in M6.

## X1. Orca browser screenshot

- **Question:** Started from a member in a worktree, does `orca screenshot` (and `orca exec --command "screenshot PATH"`) save a file the member can hand to `agent-team evidence add`? Exact command, format, size, time, save folder, and does F21.2 accept the folder?
- **Command or action:** Owner live test 1 (Design "Live tests for the owner"): plain agent in a scratch worktree, one prompt to open the page, save a screenshot and print its path; then `file-check.mjs --worktree PATH` on the result. Help text read so far: `orca screenshot` "Save a viewport screenshot of the active browser tab and print its path", `--format <png|jpeg>`, `--annotate`, `--if-changed`, `--worktree`; agent-browser `screenshot [path]`. No live run.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required.
- **Source:** help (Orca 1.4.311 help text).
- **Decision:** X1, X3, X4, U2 set F21.1's `TESTER_AVAILABLE`. The Orca browser `works`: F21.1 marks it `recommended` and F21.2's member instruction names its command. Only Playwright works: Playwright is `recommended` and the Orca browser is shown as unavailable. Neither works: only Command testers, the card says "no screenshots", and umbrella exit step 2 is reported against that. A save folder outside F21.2's two roots: the instruction adds a copy step, or the finding names the root F21.2 must add.

## X2. Orca browser recording

- **Question:** Does `orca exec --command "record start PATH"` and its stop produce an MP4/WebM a member can hand over, with and without ffmpeg?
- **Command or action:** Owner live test 1 (10 seconds of a click): attempt `orca exec --command "record start PATH"` and its stop; if ffmpeg is missing when it runs, install it and repeat the try once, recording both results. Help text read so far: bundled agent-browser lists `record start <path> [url]` "Start video recording (.webm/.mp4; supports cursor and contact sheets)" and `record stop` "Stop and save video"; the plan's Overview notes recording needs ffmpeg (unverified here). No live run.
- **Observed:** No live output recorded. Bundled agent-browser help documents record start/stop; that is not proof Orca exec produces a usable recording from a member worktree.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required; `does not work` needs that live result.
- **Source:** help (agent-browser help inside Orca.app 1.4.311).
- **Decision:** X2 and X5 set `RECORDING_AVAILABLE`, read by F21.1, F21.2 and F21.3. True when one tool records to an MP4, WebM or MOV file (what F21.2 accepts) that a member can hand over; a trace or a GIF alone leaves it false. The finding names any install it needs, such as ffmpeg. False: umbrella decision 5 applies and every recording element stays hidden.

## X3. Playwright through its skill

- **Question:** Started from a member in a worktree, can Playwright (its skill) save a screenshot file a member can hand over? Browser install needed, headless or headed, run time?
- **Command or action:** Owner live test 1: plain agent per tool, one prompt, `file-check.mjs` on the result. Docs read so far (playwright.dev, 2026-12-17): `npx playwright install` fetches browsers; tests run headless by default (`--headed` for headed); no Playwright skill was found on this machine, so the skill path is itself unconfirmed.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required.
- **Source:** docs (playwright.dev, 2026-12-17).
- **Decision:** X1, X3, X4, U2 set F21.1's `TESTER_AVAILABLE`. The Orca browser `works`: F21.1 marks it `recommended` and F21.2's member instruction names its command. Only Playwright works: Playwright is `recommended` and the Orca browser is shown as unavailable. Neither works: only Command testers, the card says "no screenshots", and umbrella exit step 2 is reported against that. A save folder outside F21.2's two roots: the instruction adds a copy step, or the finding names the root F21.2 must add.

## X4. Playwright through its MCP server

- **Question:** Does the Playwright MCP server produce a screenshot file a member can save, or only inline image data?
- **Command or action:** Owner live test 1. Docs read so far (playwright.dev/mcp, README of microsoft/playwright-mcp, 2026-12-17): `browser_take_screenshot` saves the PNG in the MCP server's output directory unless a `filename` is passed; the response can also carry the image inline. The output dir is set by how the server is launched, so whether a member can reach it is the open question.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required.
- **Source:** docs (playwright.dev/mcp and microsoft/playwright-mcp README, 2026-12-17).
- **Decision:** X1, X3, X4, U2 set F21.1's `TESTER_AVAILABLE`. The Orca browser `works`: F21.1 marks it `recommended` and F21.2's member instruction names its command. Only Playwright works: Playwright is `recommended` and the Orca browser is shown as unavailable. Neither works: only Command testers, the card says "no screenshots", and umbrella exit step 2 is reported against that. A save folder outside F21.2's two roots: the instruction adds a copy step, or the finding names the root F21.2 must add.

## X5. Playwright recording

- **Question:** Does Playwright recording (`recordVideo`, a trace or a GIF) produce an MP4/WebM/MOV file, what is its size per 10 seconds, and does the file exist only after the page closes?
- **Command or action:** Owner live test 1 (10 seconds of a click). Docs read so far (playwright.dev/docs/videos and class-video, 2026-12-17): `recordVideo: { dir }` records `.webm`; the video is finalised on `context.close()` and `video.path()` is available after close, so the file exists only after the context closes. Size per 10 s unmeasured.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required; size per 10 s feeds F21.2's limits.
- **Source:** docs (playwright.dev, 2026-12-17).
- **Decision:** X2 and X5 set `RECORDING_AVAILABLE`, read by F21.1, F21.2 and F21.3. True when one tool records to an MP4, WebM or MOV file (what F21.2 accepts) that a member can hand over; a trace or a GIF alone leaves it false. The finding names any install it needs, such as ffmpeg. False: umbrella decision 5 applies and every recording element stays hidden.

## U1. Computer use permissions on the Mac

- **Question:** What does a member need on the Mac for Orca computer use (Accessibility and Screen Recording, which app is granted), what happens with a permission missing, and is the note in M6 section 3.6 complete?
- **Command or action:** Owner live test 2: computer use on for the scratch agent, record the prompts. Help text read so far: `orca computer permissions` "Open computer-use permission setup", `--id <accessibility|screenshots>`. The M6 umbrella 3.6 note names Accessibility and Screen Recording.
- **Observed:** No live output recorded; the help names the two permission ids but not which app must be granted or what happens when one is missing.
- **Date:** not tested.
- **Verdict:** not tested — owner live check required.
- **Source:** help (Orca 1.4.311 `orca computer permissions --help`).
- **Decision:** U1: the measured permissions go into F21.1's note.

## U2. Computer use screenshot as a file

- **Question:** Does a computer-use screenshot land as a file a member can hand over, or only as inline data?
- **Command or action:** Owner live test 2 (same test as Decision 2): take a screenshot of a scratch window, record where the file goes. No live run.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live capture required.
- **Source:** help (Orca 1.4.311 `orca computer get-app-state --help`: `--screenshot-format <png|jpeg>`, `--no-screenshot`, `--screenshot-max-edge <px>`; capture is optional and the help does not state where a screenshot is saved).
- **Decision:** X1, X3, X4, U2 set F21.1's `TESTER_AVAILABLE`. The Orca browser `works`: F21.1 marks it `recommended` and F21.2's member instruction names its command. Only Playwright works: Playwright is `recommended` and the Orca browser is shown as unavailable. Neither works: only Command testers, the card says "no screenshots", and umbrella exit step 2 is reported against that. A save folder outside F21.2's two roots: the instruction adds a copy step, or the finding names the root F21.2 must add.

## I1. Largest frame payload and sips resize

- **Question:** What is the largest `api.*` answer the frame path passes (64 KiB, 256 KiB, 1 MiB, 4 MiB, 16 MiB; first failure and how), and can the worker make a 320-pixel copy of a PNG and a JPEG with macOS `sips` through `execFile`, with time and size?
- **Command or action:** Owner live test 3: load the spike plugin, press "Payload", then "Resize" once on a scratch PNG and once on a scratch JPEG (Decision 3: both formats, each with its time and size; a recording is not a resize input). Code read so far: `src/ui/orca.ts` `call()` sends `api.NAME` through `window.orca.plugin.request` as plain JSON with a 60 s default timeout; no size limit is documented in this repo. The spike worker's `api.echoBytes(n)` serves the listed sizes; `api.resize` runs `/usr/bin/sips -Z 320` via `execFile` on a path under `~/.orca-conductor-spike/`.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live plugin probe required.
- **Source:** code (`src/ui/orca.ts`, spike `scripts/spike-evidence/plugin/worker.mjs`).
- **Decision:** I1: F21.3's thumbnail budget stays under half of the largest passing answer. Resize works: F21.2 stores the small copy; it does not: F21.2 serves originals below the limit and `too-large` above it.

## I2. Data URLs in the sandboxed frame

- **Question:** Does an `img` with a data URL render in the sandboxed frame, how long to draw nine 40 KiB thumbnails from one answer, and does a `blob:` URL work instead?
- **Command or action:** Owner live test 3: press "Thumbnails"; the spike worker generates nine 40 KiB data-URL PNG thumbnails in memory. Record both the data-URL render result and whether a `blob:` URL works instead, with the time to draw the nine thumbnails. Frames are sandboxed and hold no file access (`src/ui/orca.ts` header comment).
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live plugin probe required.
- **Source:** code (`src/ui/orca.ts`; spike `worker.mjs` `thumbPage`).
- **Decision:** I2: data URLs render: F21.3 uses them. Blocked: an open question to the owner.

## I3. macOS open and reveal from the worker

- **Question:** Do `open PATH` and `open -R PATH` through `execFile` from the worker open a PNG and a recording and reveal the folder, for a file outside any workspace? What does `editor.open` answer for the same file?
- **Command or action:** Owner live test 3: press "Open path" (the spike worker runs `/usr/bin/open`, `/usr/bin/open -R`, then host `editor.open` raw). Help text read so far: `orca file open <path>` takes a path relative to the worktree or "an absolute path inside that worktree"; Orca's typings say `editor.open` "opens a file of a workspace". Neither is documented for a file outside a workspace.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live plugin probe required.
- **Source:** help (Orca 1.4.311 `file open --help`, generated typings).
- **Decision:** I3: `open` works: F21.3 uses it for `api.evidenceOpen` and `api.evidenceReveal`, only for a real path inside the evidence folder (owner, 2026-12-17). It fails: F21.3 hides the links (its Q1).

## A1. Starting an app under test through CommandRunner

- **Question:** Started through the shape `CommandRunner` uses, how does the worker see the server is alive, does the exit marker appear when the server dies, and can the output tail of a finished command be read (F22.2 Q1)? What is the time-limit conflict of `poll`?
- **Command or action:** Owner live test 4: `app-probe.mjs` on the owner's app, once with `--until-exit` and a start line that ends by itself. Code read so far: `src/shared/command-block.ts` `wrapLine` prints `[conductor:cmd:TOKEN] exit N`; `CommandRunner.poll` reports a command as timed out at its time limit (10 minutes default, `timeoutMinutes` min 1 max 120 in `src/shared/factory-settings.ts`) and by default closes its terminal, which would stop a healthy dev server; `OrcaAdapter.runInTerminal` appends `exec tail -f /dev/null`, so the terminal outlives the line; `readTerminal` reads screen lines through host `terminal.read` (max 400 lines).
- **Observed:** No live output recorded. Offline: the app-probe dry-run (post #13) prints the wrapper-shaped command ending in `exec tail -f /dev/null` and creates no terminal.
- **Date:** not tested.
- **Verdict:** not tested — owner live app-probe run required.
- **Source:** code (`src/worker/commands.ts`, `src/shared/command-block.ts`, `src/worker/adapter.ts`).
- **Decision:** A1 to A3: F21.2 starts the app through `CommandRunner`, learns of a dead server from the exit marker, and does not let the command time limit end a healthy server; the finding lists the sentence of its Requirement 8 that says so. A surviving child means a process-group stop. A2's seconds replace 60 only if they differ.
- **Sentence to align:** `docs/plans/M6F21.2-EvidenceCapture.md:38` (Requirement 8): `release(projectId, runId) stops it when the stage closes (run ended, run archived or the stage's last UI-testing member finished), by ending the terminal the runner created.` — `poll`'s default close and 10-minute limit must not end a healthy server.

## A2. Ready check and seconds to ready

- **Question:** Ready check: any HTTP status, only 2xx, or connect only? Seconds to ready for a cold and a warm start on the owner's app; is umbrella 3.8's 60 s kept or changed?
- **Command or action:** Owner live test 4: `app-probe.mjs` twice (cold, then warm); it prints the first successful connect, first HTTP answer with status and first 2xx, each with seconds since the start.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live app-probe run required.
- **Source:** code (`scripts/spike-evidence/app-probe.mjs` probe logic; offline dry-run only).
- **Decision:** A1 to A3: F21.2 starts the app through `CommandRunner`, learns of a dead server from the exit marker, and does not let the command time limit end a healthy server; the finding lists the sentence of its Requirement 8 that says so. A surviving child means a process-group stop. A2's seconds replace 60 only if they differ.

## A3. Stopping the app

- **Question:** Does closing the terminal end the server and free the port, or does a forked child survive so a process-group stop is needed?
- **Command or action:** Owner live test 4: `app-probe.mjs` closes its terminal and prints whether the port is free and which of its processes survive.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live app-probe run required.
- **Source:** code (`scripts/spike-evidence/app-probe.mjs` stop logic; offline self-test only).
- **Decision:** A1 to A3: F21.2 starts the app through `CommandRunner`, learns of a dead server from the exit marker, and does not let the command time limit end a healthy server; the finding lists the sentence of its Requirement 8 that says so. A surviving child means a process-group stop. A2's seconds replace 60 only if they differ.

## A4. Two worktrees on one port

- **Question:** With two worktrees on one port: does the second start fail, silently pick another port, or does the first server answer the second's check? And does stopping A and starting B serve B's files?
- **Command or action:** Owner live test 4: `app-probe.mjs --second PATH`; it prints each start's exit marker if it failed, every port either one listens on, and the working directory of the process that listens on the address.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live app-probe run required.
- **Source:** code (`scripts/spike-evidence/app-probe.mjs` second-worktree logic; offline self-test only).
- **Decision:** A4: F21.2's lock is kept and other runs wait; if the ready check can pass for the wrong app, F21.2 also compares the stage's worktree with the one that started the server and keeps waiting until it matches.

## J1. Published spec and docs

- **Question:** What is the TypeSafe (Jev) API's published URL, version and date?
- **Command or action:** Read `https://api.typesafe.ai/openapi.json` and the docs index `https://docs.typesafe.ai/llms.txt`, 2026-12-17.
- **Observed:** OpenAPI `info.title` "TypeSafe", `info.version` "0.2.0"; server `https://api.typesafe.ai`; paths `GET /v1/models` and `POST /v1/systemone`. Docs index lists API pages (`/api/system-one`, `/api/list-models`, `/api/errors`), models, images, legal and SDK pages.
- **Date:** 2026-12-17.
- **Verdict:** works — the spec and docs are published and were read; URL `https://api.typesafe.ai`, OpenAPI version 0.2.0, read 2026-12-17.
- **Source:** docs (`https://api.typesafe.ai/openapi.json`, `https://docs.typesafe.ai/llms.txt`, 2026-12-17).
- **Decision:** J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan.

## J2. Request and response shape, models, answer types, images

- **Question:** What are the request and response shapes, the models, the answer types and the image support?
- **Command or action:** Read the OpenAPI 0.2.0 schemas (`SystemOneRequest`, `SystemOneResponse`, `Question`/`Answer` oneOf, `ChoiceAnswer`, `Usage`, `ModelMetadata`, `Asset`) and the docs pages (models, images, confidence), 2026-12-17. Fixture: `scripts/spike-evidence/jev-fixture.json` — a request, a choice answer and one documented error built from the spec's schemas and examples; this is the fixture for F22.1 task 4. Its `response.model` is the documented concrete id `jev-1.14.0` (the resolved target of the request alias `jev-latest`), explicitly synthetic and not account-verified under the no-key ruling.
- **Observed:** `SystemOneRequest` requires `model`, `state` (string | object | array) and `questions` (1+ named questions; `noul`, `choice`, `score`, `box`), optional `assets` (images). `SystemOneResponse` requires `model`, `answers` (keyed by question name, type-matched) and `usage` (`input_tokens`, `output_tokens`). `ChoiceAnswer` requires `type`, `choice`, `confidence`, `probabilities` (each 0–1). `NoulAnswer` is `type` + `noul` (0–1); `ScoreAnswer` adds `score`, `confidence`, `legend`, `probabilities`; `BoxAnswer` gives edges and nullable `confidence`. Models page (2026-12-17): `jev-1.16.0` (LTSafe, Choice/Score/Noul/Box), `jev-1.14.0`, `jev-1.13.0`; aliases `jev-latest` → `jev-1.14.0`, `jev-preview` → `jev-1.16.0`; response `model` returns the versioned id that answered. Images: PNG/JPEG anywhere text can go, via top-level `assets` map with `data_base64`, behind header `TypeSafe-Danger-Zone-Images: true`; "Dreamer-ready" (format can change between releases). There is no free-text answer type.
- **Date:** 2026-12-17.
- **Verdict:** works — the shape is published and read; F22.1's tests follow it (fixture `scripts/spike-evidence/jev-fixture.json`).
- **Source:** docs (`https://api.typesafe.ai/openapi.json` 0.2.0; `docs.typesafe.ai/models`, `/images`, `/confidence`, 2026-12-17).
- **Decision:** J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan. J2, images: M6 sends text only (owner, 2026-12-17). Whatever the docs allow, F22.2 sends labels and flags, and F22.4a does not draw "Jev reads the same screenshots".

## J3. Authentication

- **Question:** What is the auth header, and what do the docs say of key rotation and scopes?
- **Command or action:** Read the OpenAPI `securitySchemes` and `security`, and the docs pages (quickstart, models, SDK ENV), 2026-12-17.
- **Observed:** `securitySchemes.HTTPBearer` (`http`, scheme `bearer`); spec description: "Send your API key in the Authorization header as `Bearer <API_KEY>`." Keys are created in the TypeSafe console (`console.typesafe.ai/keys`). Rotation and scopes: not found in the docs index, the search endpoint (`docs.typesafe.ai/.well-known/search`, queries "rotate API key security", "key scopes console", 2026-12-17) or the pages read; the SDK reads `TYPESAFE_API_KEY`. Errors page: `401 Unauthorized` for a missing or invalid key.
- **Date:** 2026-12-17.
- **Verdict:** works with limits — the header is documented (`Authorization: Bearer <API_KEY>`); rotation and scopes are not documented ("not found" is the answer).
- **Source:** docs (`https://api.typesafe.ai/openapi.json` 0.2.0; `docs.typesafe.ai/api/errors`, `/introduction/quickstart`, `/sdk/javascript/api/variables/ENV`, 2026-12-17).
- **Decision:** J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan.

## J4. Limits, documented errors, latency and real error bodies

- **Question:** What are the documented limits and errors, and what are the measured latency and real error bodies?
- **Command or action:** Documented part read from `docs.typesafe.ai/api/errors` and `/models` (2026-12-17). Measured part: owner final M6 QA, `jev-ping.mjs` with the owner's test key (the probe stays in the repo; no call was made, per the 2026-12-17 owner ruling).
- **Observed:** Documented: body at most 32 MiB (`413` over it); UTF-8 JSON without BOM; at most 64 nesting levels; finite numbers only (`400` breaks a rule, including `max_tokens_exceeded` over the context length); gzip/zstd one layer (`415` unsupported, window ≤ 8 MiB); `401` missing/invalid key; `422` validation failure with a `detail` array (`loc`, `msg`, `type`, `input`); `429` rate limit (per organisation, tokens/s and requests/s, `retry-after` header, exponential backoff); `529` overloaded. Context: 64k per-request / 32k per-question (Jev 1.16/1.14/1.13); `TypeSafe-Danger-Zone-Long-Context: true` raises both to 262k. OpenAPI also documents `400 HTTPBadRequestError` (`detail` string or object). Latency and real error bodies: not measured.
- **Date:** 2026-12-17 (documented part); measured part not tested.
- **Verdict:** not tested — `not tested — deferred to final M6 QA just before deployment` (owner ruling 2026-12-17); the documented limits and errors above are recorded now.
- **Source:** docs (`docs.typesafe.ai/api/errors`, `/models`, `https://api.typesafe.ai/openapi.json` 0.2.0, 2026-12-17).
- **Decision:** J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan.

## J5. Privacy: retention and training

- **Question:** What do TypeSafe's terms say of retention and training?
- **Command or action:** Read `docs.typesafe.ai/legal`, the models page "Data handling" section, and `https://typesafe.ai/legal/privacy-policy`, 2026-12-17.
- **Observed:** Legal index: Data Processing Agreement (retention), Master Customer Agreement, Privacy Policy "including our commitment not train models on user data"; zero data retention (ZDR) for enterprise customers. Models page: "Jev is not trained on customer requests or responses." Privacy Policy (read 2026-12-17): "We will not train or fine tune any artificial intelligence or machine learning models on your prompts or other Input"; retention "for as long as reasonably necessary to provide you with the Services". Exact retention periods: not stated on the pages read.
- **Date:** 2026-12-17.
- **Verdict:** works with limits — the no-training commitment is documented; retention periods are not stated.
- **Source:** docs (`docs.typesafe.ai/legal`, `/models#data-handling`, `https://typesafe.ai/legal/privacy-policy`, 2026-12-17).
- **Decision:** J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan.

## J6. Key storage: keychain vs Orca secret store

- **Question:** Can the macOS keychain and Orca's own secret store each hold the key (store, plugin restart, read back, delete, hash match)?
- **Command or action:** Owner live test 5: spike plugin panel "Store" for both stores, `orca plugin restart`, "Read and delete", "Clean up keys"; keychain via `security -i` through `execFile` (value on piped stdin, never in `ps`), Orca via host `secrets.protection`/`set`/`get`/`delete`. Typings read so far (Orca 1.4.311): host methods `secrets.get`, `secrets.set`, `secrets.delete`, `secrets.protection` (`os-keyring` or `unavailable`). No keychain or secrets call was made by the team.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live keychain/secret-store test required.
- **Source:** help (Orca 1.4.311 generated typings host-method list).
- **Decision:** J6: the finding compares both stores (prompts, approval, where the value rests) and asks the owner; until then F22.1 uses the keychain. Neither works: F22.1 reports `unavailable`; no plain file.
