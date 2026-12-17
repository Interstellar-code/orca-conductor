# M6 S3: Spike: evidence capture and the Jev API
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: R1 is closed for the Orca on the Mac: it is known whether any plugin call lists or runs Orca quick commands, and the answer F20.1 inherits is recorded with the Orca version and date.
G2: It is known, per tool, whether a member working in a worktree can get a screenshot of the Orca browser, of Playwright (skill and MCP) and of Orca computer use into a file it can hand over, and whether anything can record the browser or the screen, with exact commands, file formats, sizes and save folders.
G3: It is known what Orca computer use needs on the Mac (permissions) and whether its screenshots land as files.
G4: It is known how images get into a sandboxed frame: the largest `api.*` payload, whether data URLs for thumbnails render, whether the worker can make a small copy of an image, and whether macOS `open` from the worker opens or reveals a file outside a workspace.
G5: It is known how an app under test started through the shape of Conductor's own command runner behaves in a worktree: how the worker learns it is ready or dead, how it is stopped, and what two worktrees on one port do.
G6: The TypeSafe (Jev) API's request and response shape, authentication, limits and privacy terms are recorded from its published spec, latency and error bodies from a few calls with the owner's test key, and it is known whether the macOS keychain and Orca's own secret store can each hold the key.
G7: `docs/plans/M6S3-EvidenceJevSpike.findings.md` records each answer with evidence, a dated verdict and the decision it drives, and says for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2 and F22.4a which path each takes.

## Overview

Roadmap context: S3, milestone M6 "Evidence and Jev". Part of [M6: Evidence and Jev](./M6-EvidenceAndJev.md): section 4 (S3), risk 1 (the Jev API), risk 2 (capture is unproven), risk 3 (R1) and section 5.1 (S3 can start now). There is no deadline (umbrella decision 12, amended 2026-12-17).

Dependencies: none beyond `main` at 0.13.0, Orca, the CLIs, TypeSafe's public docs and, for live calls only, a test key from the owner. It follows the spike pattern of [M5S2-LimitsSpike.md](./M5S2-LimitsSpike.md), [M4S1-BoardSpike.md](./M4S1-BoardSpike.md) and [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md): the team builds throwaway probes and a findings skeleton; every live run on the Mac is the owner's. Finding ids use the prefixes R, X, U, I, A and J so they cannot be confused with S1 (B, F, M, N) or S2 (P, V, W, T, C); a citation reads "S3 finding X2".

Unblocks: F20.1 ([M6F20.1-CommandsSettings.md](./M6F20.1-CommandsSettings.md), reads R1), F21.1 ([M6F21.1-UiTestingSettings.md](./M6F21.1-UiTestingSettings.md), reads X1 to X5, U1, U2 and A2), F21.2 ([M6F21.2-EvidenceCapture.md](./M6F21.2-EvidenceCapture.md), reads X1 to X5, U2, I1 and A1 to A4), F21.3 ([M6F21.3-EvidenceOnScreen.md](./M6F21.3-EvidenceOnScreen.md), reads I1 to I3 and X1 to X5), F22.1 ([M6F22.1-JevClient.md](./M6F22.1-JevClient.md), reads J1 to J6), F22.2 ([M6F22.2-JevDecisionPoints.md](./M6F22.2-JevDecisionPoints.md), reads A1 for the terminal output tail and J2) and F22.4a ([M6F22.4a-DecisionsSettings.md](./M6F22.4a-DecisionsSettings.md), reads J2). Siblings cite finding ids, never item numbers.

Facts the spike starts from (main at 0.13.0 and Orca 1.4.311, read 2026-12-17; find code by symbol, line numbers move):

- Frame payloads: `call` in `src/ui/orca.ts` sends `api.NAME` through `window.orca.plugin.request` as plain JSON with a 60 s default timeout. Frames are sandboxed and hold no file access. No size limit is documented in this repo.
- Opening files: host `editor.open` takes a workspace id and "opens a file of a workspace" (Orca's typings); `orca file open` takes "an absolute path inside that worktree" (its help). Neither is documented for a file outside a workspace, so only macOS `open` is left to test for the evidence folder.
- Commands: `CommandRunner` (`src/worker/commands.ts`), `wrapLine` and `parseMarker` (`src/shared/command-block.ts`) and `OrcaAdapter.runInTerminal` (`src/worker/adapter.ts`) are on main. The wrapper prints `[conductor:cmd:TOKEN] exit N` when the line ends, and `runInTerminal` appends `exec tail -f /dev/null`, so the terminal outlives the line. `CommandRunner.poll` reports a command as timed out at its time limit (10 minutes for a one-off) and by default closes its terminal, which would stop a healthy dev server.
- Capabilities: `orca-plugin.json` holds no `secrets:own`. The worker runs trusted and already uses `execFile` for the `orca` CLI. Nothing in `src/` touches the keychain.
- Orca's secret store: the typings offer `secrets.get`, `secrets.set`, `secrets.delete` (an encrypted file of the plugin) and `secrets.protection` (`os-keyring` or `unavailable`).
- Quick commands: the typings' host methods and Orca's help show none; host `commands.run` takes only a fixed list of Orca's own window actions.
- Capture: `orca screenshot` saves a file and prints its path, with no option to name it. `orca exec --command` runs "any agent-browser command"; the `agent-browser` bundled in Orca.app lists `screenshot [path]` and `record start PATH` (WebM or MP4, needs ffmpeg). Whether `record` works through `orca exec` is untested.
- TypeSafe publishes its API: OpenAPI 0.2.0 at `https://api.typesafe.ai/openapi.json`, docs index at `https://docs.typesafe.ai/llms.txt`. `POST /v1/systemone` takes `model`, `state` and named `questions`; `GET /v1/models` lists models; the key goes in `Authorization: Bearer`. A choice answer holds `choice`, `confidence` and `probabilities` (each 0 to 1).

Hidden, not faked: S3 draws no product screen and writes no product code. Probes live under `scripts/spike-evidence/` (scripts and a throwaway plugin with its own id), outside `tsconfig.json`. No task is a UI task, so none needs a Screens line and `builder-ui` stays idle.

## Requirements

1. A throwaway plugin under `scripts/spike-evidence/plugin/` has its own id (`conductor-spike-evidence`), the capabilities `workspace:read`, `workspace:write` (which `editor.open` needs) and `secrets:own` only, one panel with a button per probe of Decisions 3 and 6, `"execution": "trusted-worker"` and `manifestVersion: 2` as in `orca-plugin.json`, and a worker whose probes return the host's raw answer or error. A `capability_denied` error is a fault of the probe, never a verdict. The owner loads it with `orca plugin dev load` and unloads it after the run.
2. `scripts/spike-evidence/file-check.mjs --worktree PATH FILE...` prints, for each named file, its size in bytes, its format from the first bytes (PNG, JPEG, WebP, GIF, MP4, MOV, WebM, other), the pixel size of a PNG or JPEG, the duration of a recording when its header holds it, and whether its real path lies under that worktree or the OS temp folder (the two roots F21.2 accepts). It reads only the named paths and makes no network call.
3. `scripts/spike-evidence/probe-orca.mjs` collects help text only: `orca --version`, `orca --help`, the `--help` of `exec`, `screenshot`, `file open`, `ports`, `computer` and each `computer` subcommand, plus any listed subcommand whose name contains `quick` or `record`, and `--help` of the `agent-browser` binary inside Orca.app. It also runs `orca plugin types` into a temp folder and prints the host method names. It has `--dry-run`, needs `--yes` to run, and reads nothing of the owner's configuration.
4. `scripts/spike-evidence/app-probe.mjs --worktree PATH --start "LINE" --url ADDRESS [--wait 60] [--second PATH]` starts the line in a new Orca terminal with the same command text as `wrapLine` plus `runInTerminal`, then polls the address and prints, with seconds since the start, the first successful connect, the first HTTP answer with its status and the first 2xx. It then closes the terminal and prints whether the port is free and which of its processes survive. `--until-exit` instead waits for the line to end and prints the exit marker and the last lines read from the terminal. It refuses with `busy` if the address already answers or the port is bound (never take over the owner's own dev server), stops only processes of its own terminal on every exit path, has `--dry-run` and `--self-test`, and needs `--yes`. With `--second` it starts a second worktree while the first is up, prints each start's exit marker if it failed, every port either one listens on and the working directory of the process that listens on the address (so it is known whose app answered); then it stops both, starts the second again and prints the same.
5. `scripts/spike-evidence/jev-ping.mjs --body-file FILE [--url https://api.typesafe.ai] [--yes]` calls `GET /v1/models`, sends the fixed body five times to `POST /v1/systemone`, and sends it once with an invalid key to see the error body. The key comes only from the environment variable `JEV_SPIKE_KEY`. It prints status, median and slowest time, the names (not values) of response headers, the model names and the response bodies, which hold nothing private because the body is fixed. The body is `scripts/spike-evidence/jev-body.json`: one harmless choice question, text only. `--dry-run` prints the requests with the key as `***`; a body file that holds a path or an email is refused.
6. The findings file has one section per finding id (21: R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J1 to J6), each with Question, Command or action, Observed (trimmed, no secrets, no account data), Date, Verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason), Source (`docs`, `help`, `code` or `live`) and Decision, and a top table that names for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2 and F22.4a the path each takes (Decision 7).
7. The spike changes no product behaviour: nothing under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`, and no new dependency.
8. The probes leave nothing behind: the plugin is unloaded, scratch worktrees, terminals, dev servers, the test keychain item and the test secret are removed, and findings and samples hold no key, account name, email or user path outside the repo.

## Decisions

1. R1 closure. R1: can a plugin list or run Orca quick commands through a host method, an `orca` subcommand or a manifest capability? It is answered from the help text and typings that `probe-orca.mjs` collects, with the Orca version and date. No candidate method is ever called, so none of the owner's quick commands can run. The team can close R1 without the owner.
   (applies to: 3, 4)
2. Capture by tool. For each tool: started from a member in a worktree, does a screenshot or recording end up in a file the member can pass to `agent-team evidence add`? Printing a path the member can pass on or copy counts; naming the path is not required. Record the exact command, format, size, time, save folder and whether F21.2 accepts that folder. X1 Orca browser screenshot, both `orca screenshot` and `orca exec --command "screenshot PATH"`. X2 Orca browser recording: one live try of `orca exec --command "record start PATH"` and its stop, with and without ffmpeg if it is missing; `does not work` needs that live result. X3 Playwright through its skill: browser install needed, headless or headed, run time. X4 Playwright through its MCP server: a file, or only inline image data a member cannot save. X5 Playwright recording (`recordVideo`, a trace or a GIF): format, size per 10 seconds, and whether the file exists only after the page closes. A tool is `works` only when a member, given only its prompt and the tool, produced the file; running the command by hand is `works with limits`.
   (applies to: 3)
3. Computer use and the frame. U1 what a member needs on the Mac for Orca computer use (Accessibility and Screen Recording, which app is granted), what happens with a permission missing, and whether the note in M6 section 3.6 is complete. U2 whether a computer-use screenshot lands as a file or only as inline data (same test as Decision 2). I1 the largest answer the frame path passes: `api.echoBytes(n)` for 64 KiB, 256 KiB, 1 MiB, 4 MiB and 16 MiB, the first size that fails and how; and whether the worker can make a 320-pixel copy of a PNG and a JPEG with macOS `sips` through `execFile`, with the time and size. I2 whether an `img` with a data URL renders in the sandboxed frame, the time to draw nine 40 KiB thumbnails from one answer, and whether a `blob:` URL works instead. I3 whether `open PATH` and `open -R PATH` through `execFile` from the worker open a PNG and a recording and reveal the folder, for a file outside any workspace; `editor.open` is tried once on the same file and its raw answer recorded.
   (applies to: 1)
4. App under test. A1 start through the shape `CommandRunner` uses: how the worker sees that the server is alive, that the exit marker appears when the server dies, and whether the output tail of a finished command can be read (F22.2 Q1). A1 also records the time-limit conflict of `poll` and the F21.2 sentence it changes. A2 ready check: any HTTP status, only 2xx, or connect only; seconds to ready for a cold and a warm start on the owner's app; umbrella 3.8's 60 s is kept or changed. A3 stop: whether closing the terminal ends the server and frees the port, or a forked child survives and a process-group stop is needed. A4 two worktrees on one port: the second start fails, silently picks another port, or the first server answers the second's check; and whether stopping A and starting B serves B's files.
   (applies to: 2)
5. Jev API. J1 the published spec and docs: URL, version, date. J2 request and response shape, models, answer types and images. J3 authentication: the header, and what the docs say of rotation and scopes ("not found" is an answer). J2 names the fixture for F22.1 task 4, `scripts/spike-evidence/jev-fixture.json`: a request, a choice answer and one documented error built from the spec's schemas and examples. J4 limits, documented errors, and from `jev-ping.mjs` latency and real error bodies; with a key, the recorded bodies replace the fixture's. J5 privacy: what TypeSafe's terms say of retention and training; the privacy line of the API sheet states only that. J1, J2, J3, J5 and the documented part of J4 come from public pages, read by the team. Without a key, latency and real error bodies are `not tested` and nothing else waits.
   (applies to: 2)
6. Key storage. J6 tests two stores with a random value that is not a real key and holds `+`, `/` and `=`. Keychain: `security -i` through `execFile`, no shell, the command on piped standard input so the value never shows in `ps`: add, find and delete the item `conductor-spike-jev`; record any prompt and the exit code for "not found" (the code for a denied prompt is recorded if a prompt appears, else `not tested`). Orca: `secrets.protection`, then `secrets.set`, `get` and `delete`; record the answers and what approval `secrets:own` asks for. For both stores the value is stored, the plugin is restarted, and only then read back and deleted: a match (by hash, the value is never shown) proves the key survives. S3 picks neither: umbrella decision 8 (keychain) stands until the owner chooses from this finding.
   (applies to: 1)
7. Decision rules: what each verdict changes. Task 4 reads them in this file and copies the matching rule into each Decision line.
   - R1: no plugin call (expected): F20.1 builds its own list and no import; the finding lists the sentence of F20.1, D6 or the umbrella to align, because F20.1 hides the "not available yet" line and D6 draws it. A call exists: an open question to the owner; no import in M6.
   - X1, X3, X4, U2 set F21.1's `TESTER_AVAILABLE`. The Orca browser `works`: F21.1 marks it `recommended` and F21.2's member instruction names its command. Only Playwright works: Playwright is `recommended` and the Orca browser is shown as unavailable. Neither works: only Command testers, the card says "no screenshots", and umbrella exit step 2 is reported against that. A save folder outside F21.2's two roots: the instruction adds a copy step, or the finding names the root F21.2 must add.
   - X2 and X5 set `RECORDING_AVAILABLE`, read by F21.1, F21.2 and F21.3. True when one tool records to an MP4, WebM or MOV file (what F21.2 accepts) that a member can hand over; a trace or a GIF alone leaves it false. The finding names any install it needs, such as ffmpeg. False: umbrella decision 5 applies and every recording element stays hidden.
   - Sizes: F21.2's per-file and per-run limits come from the measured sizes.
   - U1: the measured permissions go into F21.1's note.
   - I1: F21.3's thumbnail budget stays under half of the largest passing answer. Resize works: F21.2 stores the small copy; it does not: F21.2 serves originals below the limit and `too-large` above it.
   - I2: data URLs render: F21.3 uses them. Blocked: an open question to the owner.
   - I3: `open` works: F21.3 uses it for `api.evidenceOpen` and `api.evidenceReveal`, only for a real path inside the evidence folder (owner, 2026-12-17). It fails: F21.3 hides the links (its Q1).
   - A1 to A3: F21.2 starts the app through `CommandRunner`, learns of a dead server from the exit marker, and does not let the command time limit end a healthy server; the finding lists the sentence of its Requirement 8 that says so. A surviving child means a process-group stop. A2's seconds replace 60 only if they differ.
   - A4: F21.2's lock is kept and other runs wait; if the ready check can pass for the wrong app, F21.2 also compares the stage's worktree with the one that started the server and keeps waiting until it matches.
   - J1 to J5: the published shape is the contract F22.1's tests follow. The score is the chosen option's probability, not `confidence`. There is no free-text answer, so F22.1's `note` stays empty. `jev.model` holds a name from `GET /v1/models` instead of `"typesafe"`. Documented errors F22.1 does not handle are listed for its plan.
   - J2, images: M6 sends text only (owner, 2026-12-17). Whatever the docs allow, F22.2 sends labels and flags, and F22.4a does not draw "Jev reads the same screenshots".
   - J6: the finding compares both stores (prompts, approval, where the value rests) and asks the owner; until then F22.1 uses the keychain. Neither works: F22.1 reports `unavailable`; no plain file.
8. Not a model or account test. The spike never sends work data, a repo path, issue text or a secret to any API, sends Jev only the fixed body, never uses another person's account, key or screen, and never reads the owner's CLI configuration, transcripts or keychain beyond the one test item it creates and deletes.
   (applies to: 5)

## Design

### Capture checks (applies to: 3)

`file-check.mjs` is pure: paths in, a table out. It recognises a file by its first bytes, not its extension, so a member that saved JPEG data under `.png` shows up. For PNG and JPEG it reads the pixel size from the header; for MP4 (`mvhd` box) and WebM (the duration element) it reads the duration when present, else prints "unknown". Each row also prints the size in KiB. The findings keep the table lines, not the files.

### Probe plugin (applies to: 1)

The worker registers `api.echoBytes(n)` and `api.resize(path)` (I1), `api.thumbPage(count, kib)` (data URLs generated in memory, I2), `api.openPath(path)` (I3: `open`, `open -R`, then `editor.open` raw, each with its own result), and for J6, for each store, `api.storeKey(store)`, `api.readAndDeleteKey(store)` (deletes in a `finally`, reports whether the hash matches the one kept in `~/.orca-conductor-spike/`) and `api.cleanupKeys()`, which deletes from both stores and reports each as absent. `api.resize` and `api.openPath` take only a real path under `~/.orca-conductor-spike/` with an image or video extension. `execFile` and the host call are passed in, so `self-test.mjs` drives the probes with fakes. The panel shows one button per probe, a results table, and an `img` row for the data URL and the `blob:` URL. It writes nothing outside `os.tmpdir()` and `~/.orca-conductor-spike/` and never touches `~/.orca-conductor/`.

### Live tests for the owner (applies to: 4)

All on the Mac, in Orca, with the owner's own logins. R1, J1, J2, J3 and J5 need none of them.

1. X1 to X5: in a scratch worktree of a small web app (or a throwaway page, never the `dev/` harness: its fixtures can hold run data), start a plain agent per tool and ask it in one prompt to open the page, save a screenshot and print its path; for a recording, ask for 10 seconds of a click. Run `file-check.mjs --worktree PATH` with the scratch worktree on the results. Repeat X1, X3 and X4 once on the owner's app.
2. U1, U2: turn on Orca computer use for the scratch agent, take a screenshot of a scratch window, record the permission prompts and where the file goes.
3. I1 to I3: load the plugin and press "Payload", "Resize", "Thumbnails" and "Open path"; "Resize" and "Open path" use a scratch screenshot saved under `~/.orca-conductor-spike/`.
4. A1 to A4: run `app-probe.mjs` on the owner's app twice (cold, then warm); once with `--until-exit` and a start line that ends by itself after a few seconds (`sh -c "echo up; sleep 5; exit 3"`), which shows the marker and the output tail; then with `--second` on a second worktree.
5. J4: with a test key, `read -rs JEV_SPIKE_KEY; export JEV_SPIKE_KEY; node scripts/spike-evidence/jev-ping.mjs --body-file scripts/spike-evidence/jev-body.json --yes; unset JEV_SPIKE_KEY`. J6: press "Store" for both stores, restart its worker with `orca plugin restart` and the key `orca plugin list` shows for it, press "Read and delete" for both, then "Clean up keys"; if a keychain prompt appears, allow it and record the match first, then store again, restart and deny it once.
6. Press "Clean up keys" and see both stores absent, then unload the plugin, delete the scratch worktrees, remove `~/.orca-conductor-spike/`, and confirm `security find-generic-password -s conductor-spike-jev` finds nothing.

### Findings file (applies to: 4)

The findings file opens with a header block (dates, `orca --version`, Playwright version, macOS version, TypeSafe spec version) and the table "Copy for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2, F22.4a" with one row per feature, the path it takes and the finding ids cited, then exactly 21 sections `## R1.`, `## X1.` to `## X5.`, `## U1.`, `## U2.`, `## I1.` to `## I3.`, `## A1.` to `## A4.` and `## J1.` to `## J6.`.

### Where it hands over (applies to: 4)

F20.1 reads R1; F21.1 reads X1 to X5, U1, U2 and A2; F21.2 reads X1 to X5, U2, I1 and A1 to A4; F21.3 reads I1 to I3 and X1 to X5; F22.1 reads J1 to J6; F22.2 reads A1 and J2; F22.4a reads J2. S3 edits no M6 feature plan: when a finding changes one, the findings list the sentence and that plan's own review applies it.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`. Code lives under `scripts/spike-evidence/`, which `tsconfig.json` does not include.
2. `orca plugin dev load`, any agent or CLI login, any key, the keychain and secrets tests, the app probe's real run and every call to the Jev API are the owner's, on the Mac. The team may run `probe-orca.mjs --yes` (help text and typings only) and read public docs pages. It does not load a plugin, start an agent CLI, run `security`, push or open a PR.
3. Findings and samples contain no key, token, account name, email or path outside the repo; `jev-ping.mjs` reads the key only from the environment and prints it never.
4. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons; Node 22.12+; no Bun. Mac only; no SSH, remote or WSL.
5. Public docs are cited, not copied: findings summarise and name the URL or path and date.
6. No UI task, harness or Playwright test of this repo's UI; the Playwright of finding X3 to X5 is the tool being measured, run by the owner.

## Risks

K1 — a capture result is taken from docs or from running the tool by hand, and F21.1 recommends a tester a member cannot drive — level 3 — guard: Decision 2 counts a tool as works only when a member produced the file; Source says docs, help, code or live — task 4
K2 — the published API differs from what the service does — level 2 — guard: the spec version is recorded, jev-ping.mjs compares real answers, and Jev ships off — task 4
K3 — a key, a screenshot with account data or a user path lands in the findings or a sample — level 3 — guard: the key comes only through JEV_SPIKE_KEY, file-check.mjs prints metadata only, and the reviewer scans the findings — task 4
K4 — the storage test leaves an item behind, since the value must outlive a restart — level 2 — guard: it is random and not a real key, the read deletes in a finally, the cleanup button clears both stores, and the owner's last step checks it — task 1
K5 — the app probe leaves a dev server on the owner's port or stops one it did not start — level 2 — guard: the busy refusal and the stop on every exit path, both in the self-test — task 2
K6 — I2 or I3 works in the probe's frame but not in Conductor's own — level 2 — guard: the findings record the manifest and frame fields used, and F21.3's live check repeats both steps — task 4

## Open Questions

Q1 — Who supplies the TypeSafe test key? — blocks: none — pick: the owner, when the live tests run; without it only latency and real error bodies stay not tested
Q2 — Should the Playwright tests use the owner's app or a throwaway page? — blocks: none — pick: both, the throwaway page first, then the owner's app once
Q3 — May U2 and I3 use a real screenshot? — blocks: none — pick: only of a scratch window, because findings and samples hold no account data

## Tasks

### 1. Throwaway probe plugin
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/plugin/orca-plugin.json`, `scripts/spike-evidence/plugin/worker.mjs`, `scripts/spike-evidence/plugin/panel.html`, `scripts/spike-evidence/plugin/self-test.mjs`
- Done when: `orca plugin validate scripts/spike-evidence/plugin` passes; `node scripts/spike-evidence/plugin/self-test.mjs` exits 0 and proves with a fake `execFile` and host that for both stores a stored value is read back by a new worker instance, `api.readAndDeleteKey` deletes it when the read throws, `api.cleanupKeys` reports both absent, that the test value is never in an argument list, a file or a printed line, and that `api.resize` and `api.openPath` refuse a path outside `~/.orca-conductor-spike/`, a symlink that leaves it and a wrong extension; the manifest has the id, capabilities and execution of Requirement 1.
- Detail: Requirement 1, Decisions 3 and 6, Design "Probe plugin". The self-test points the spike folder at a temp folder. At exit the worker prints the cleanup list: the unload command and `~/.orca-conductor-spike/`.

### 2. App and Jev API probes
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/app-probe.mjs`, `scripts/spike-evidence/jev-ping.mjs`, `scripts/spike-evidence/jev-body.json`
- Done when: `node scripts/spike-evidence/app-probe.mjs --self-test` exits 0 and proves, with a fake `orca` and a local `node:http` server, the `busy` refusal, the stop after a thrown error and after SIGINT, the separate connect, 503 and 200 times of a server that answers 503 first, the marker and tail of a line that exits 3, the listener's working directory with two servers from two temp folders, the stop-first-then-start-second step, and that its command text equals `wrapLine` plus the `runInTerminal` suffix; `node scripts/spike-evidence/app-probe.mjs --dry-run --worktree /tmp/x --start "npm run dev" --url http://localhost:5173` and `node scripts/spike-evidence/jev-ping.mjs --dry-run --body-file scripts/spike-evidence/jev-body.json` exit 0, print their plan (the key as `***`) and start and send nothing; without `--yes` both real runs exit non-zero; `jev-ping.mjs` refuses a body file that holds a path or an email.
- Detail: Requirements 4 and 5, Decisions 4 and 5. The self-test loads `src/shared/command-block.ts` through the repo's installed `esbuild` to compare the command text. The five calls run one after another.

### 3. File check and Orca help probe
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/file-check.mjs`, `scripts/spike-evidence/probe-orca.mjs`
- Done when: `node scripts/spike-evidence/file-check.mjs --self-test` exits 0 using synthetic PNG, JPEG, GIF, WebM, MP4 and MOV headers it creates in a temp folder and deletes, reports a PNG saved as `.jpg` as PNG, and, with two temp folders passed in as the roots and a third as neither, reports files as inside and outside them; `node scripts/spike-evidence/probe-orca.mjs --dry-run` prints its calls and runs none; without `--yes` the real run exits non-zero; `node scripts/spike-evidence/probe-orca.mjs --yes` exits 0 and its output holds `record start` and the host method `editor.open`.
- Detail: Requirements 2 and 3. Keep each script under 150 lines, with pure functions for the header parsing. A failed help call is printed as a failure, never skipped.

### 4. Source reading and findings skeleton
- Role: builder-tests-docs
- After: 1, 2, 3
- Files: `docs/plans/M6S3-EvidenceJevSpike.findings.md`, `scripts/spike-evidence/jev-fixture.json`
- Done when: the file has the header block, the copy table and exactly one section each for R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J1 to J6 (the ids from `grep -oE "^## [RXUIAJ][0-9]+\." docs/plans/M6S3-EvidenceJevSpike.findings.md` equal that set, with no duplicate), each with the lines of Requirement 6; R1, J1, J2, J3 and J5 hold a verdict from sources with URL or command, version and date; the other sections hold what sources already answer and say `not tested` for what needs a live run; each Decision line holds the matching rule of Decision 7; `jev-fixture.json` parses, holds every field the spec's `SystemOneRequest`, `SystemOneResponse` and `ChoiceAnswer` require, and J2 names it; no section claims a live result.
- Detail: Requirement 6; read Decisions 2 to 7 and Design in this plan file, `docs/plans/M6S3-EvidenceJevSpike.md`. Sources: `probe-orca.mjs --yes` (R1, X, U), Playwright and Playwright MCP docs (X3 to X5), `src/ui/orca.ts`, `src/worker/commands.ts` and `src/worker/adapter.ts` (I, A), and for J the OpenAPI spec plus the models, images, errors and legal pages from TypeSafe's docs index. Name the live probe each open section waits for. A field not seen in a source is "unknown"; quote no source at length.

### 5. Review
- Role: reviewer
- After: 4
- Files: none
- Done when: the reviewer reports that the 21 findings cover the S3 item of the umbrella; that no probe can run an owner quick command or take over a running dev server; that the copy table names all seven features with a finding id per row; that every Jev API statement has a spec or docs reference; that every self-test and dry-run passes; that nothing writes outside `os.tmpdir()` and `~/.orca-conductor-spike/`; that the findings hold no key, email or user path; and that `git diff --stat main...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` and `git status --short -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` both print nothing. Any gap goes back.

## Acceptance

1. Tasks 1 to 4 are done as above and `git diff --stat main...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` and `git status --short -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` both print nothing (checked by those commands).
2. The self-tests of tasks 1, 2 and 3 and the dry-runs of tasks 2 and 3 exit 0 and send, run and start nothing live (checked by the commands and their printed plans).
3. Owner, on the Mac with Orca running: the live tests of Design "Live tests for the owner" are run, and X1 to X5, U1, U2, I1 to I3, A1 to A4 and J6 each hold output, a date and a verdict; J4 holds latency and error bodies, or `not tested` without a key (checked by reading the findings).
4. Each X finding says which tool produced a file, its format, size and save folder; the table says which tool F21.1 marks recommended and whether any recording exists (checked by reading and by the `file-check.mjs` lines).
5. The plugin is unloaded, scratch worktrees, terminals and dev servers are gone, `~/.orca-conductor-spike/`, the test keychain item and the test secret are gone, and no finding holds a key, email or outside path (checked by the owner and by the reviewer's scan).
6. The copy table names, for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2 and F22.4a, the path each takes under Decision 7, with finding ids per row (checked by reading).
7. Where a verdict changes a sentence of the M6 umbrella or a feature plan, the findings list that sentence (checked by reading).

## Gates

1. The self-tests of tasks 1, 2 and 3 and the dry-runs of tasks 2 and 3 exit 0, and `node scripts/spike-evidence/probe-orca.mjs --yes` exits 0 (proves: G1, G2, G4, G5, G6)
2. The ids from `grep -oE "^## [RXUIAJ][0-9]+\." docs/plans/M6S3-EvidenceJevSpike.findings.md` equal exactly R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J1 to J6, with no duplicate (proves: G1, G2, G3, G4, G5, G6, G7)
3. `git diff --stat main...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` and `git status --short -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` both print nothing (proves: G7)
4. Owner on the Mac: the findings carry dated live verdicts for X1 to X5, U1, U2, I1 to I3, A1 to A4 and J6, and J4 or its reason; the copy table names all seven paths; the plugin is unloaded and the test keychain item and secret are removed (proves: G2, G3, G4, G5, G6, G7)

## Not in scope

1. Building the commands list, Run now or Settings › Commands: F20.1 (R1 is answered here; its screen is not).
2. Building Run command on runs: F20.2.
3. The UI testing settings, `Role.ui`, the wizard step and the tester picker: F21.1.
4. `agent-team evidence`, the evidence store, the app-under-test worker, the one-tester lock, the UI check and retention: F21.2.
5. Thumbnails, the card, the archive strip and Export screenshots on screen: F21.3.
6. The Jev client, the `DecisionModel` interface, the keychain module and `factory.json` `jev` keys: F22.1; the decision points: F22.2; the log and Undo: F22.3; the screens: F22.4.
7. Any change to `docs/designs/`: D6 ([M6D6-DesignPass.md](./M6D6-DesignPass.md)).
8. Remote hosts, Windows, WSL and Telegram (v2); a per-worktree port (umbrella decision 4); the `inject` point and a local model (umbrella decision 9).
9. Editing the M6 umbrella, an M2 to M5 plan or another M6 feature plan.
