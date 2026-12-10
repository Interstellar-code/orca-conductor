# M6 S3: Spike: evidence capture and the Jev API
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: R1 is closed for the Orca on the Mac (1.4.291 or later): it is known whether any plugin call lists or runs Orca quick commands, and the answer F20.1 inherits is recorded with the Orca version and date.
G2: It is known, per tool, whether a member working in a worktree can save a screenshot of the Orca browser, of Playwright (skill and MCP) and of Orca computer use to a file it names, and whether anything can record the browser or the screen, with exact commands, file formats and sizes.
G3: It is known what Orca computer use needs on the Mac (permissions) and whether its screenshots land as files a member can name.
G4: It is known how images get into a sandboxed frame: the largest `api.*` payload the frame call passes, whether data URLs for thumbnails fit, and whether the worker can open or reveal a file outside a workspace (a full-size screenshot, a recording, its folder) on the Mac.
G5: It is known how the worker starts an app under test from a worktree in an Orca terminal, detects that its address answers, stops it, and what two worktrees on one port do.
G6: It is known what the TypeSafe (Jev) API's request and response shape, authentication, limits and latency are, from whatever spec exists (or that none exists by the date), and whether the worker can keep the API key in the macOS keychain with `security`.
G7: `docs/plans/M6S3-EvidenceJevSpike.findings.md` records each answer with evidence, a dated verdict and the decision it drives, and says for F20.1, F21.1, F21.2, F21.3 and F22.1 which path each takes.

## Overview

Roadmap context: S3, milestone M6 "Evidence and Jev". Part of [M6: Evidence and Jev](./M6-EvidenceAndJev.md): section 4 (S3, items 1 to 6), risk 1 (the Jev API, spec and key not in the repo), risk 2 (capture is unproven), risk 3 (R1) and section 5.1 (S3 can start now). R1 was due Dec 10; M6 is due Dec 26.

Dependencies: S3 needs no M2 to M5 code. It reads on-main code only, and Orca, the CLIs and any Jev spec the owner can obtain. It follows the spike pattern of [M5S2-LimitsSpike.md](./M5S2-LimitsSpike.md), [M4S1-BoardSpike.md](./M4S1-BoardSpike.md) and [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md): the team builds throwaway probes and a findings skeleton; every live run on the Mac is the owner's. Finding ids use the prefixes R, X, U, I, A and J so they cannot be confused with S1 (B, F, M, N) or S2 (P, V, W, T, C); a citation reads "S3 finding X2".

Unblocks: F20.1 ([M6F20.1-CommandsSettings.md](./M6F20.1-CommandsSettings.md), reads R1), F21.1 ([M6F21.1-UiTestingSettings.md](./M6F21.1-UiTestingSettings.md), reads X1 to X5, U1, U2 and A2), F21.2 ([M6F21.2-EvidenceCapture.md](./M6F21.2-EvidenceCapture.md), reads X1 to X5, U2, A1 to A4), F21.3 ([M6F21.3-EvidenceOnScreen.md](./M6F21.3-EvidenceOnScreen.md), reads I1 to I3 and X1 to X5 for sizes and X2), F22.1 ([M6F22.1-JevClient.md](./M6F22.1-JevClient.md), reads J1 to J6) and F22.2 ([M6F22.2-JevDecisionPoints.md](./M6F22.2-JevDecisionPoints.md), reads A1 for the terminal output tail and J2 for image input). F20.1 also lists S3 in its Dependencies. F21.2 and F22.1 may start on Dec 9 (umbrella 5.1) against assumptions marked "S3 pending" and take the findings as they land (siblings cite finding ids, never item numbers); F22.1 builds the `DecisionModel` interface and its fake whatever J says (umbrella decision 7).

Facts the spike starts from (main, Dec 2026):

- Frame payloads: `call` in `src/ui/orca.ts:33-36` sends `api.<name>` through `window.orca.plugin.request` with the input cut to plain JSON by `toJson` (`src/shared/json`), a default timeout of 60 s, and the answer typed `Awaited<ReturnType<Api[K]>>`. The frames are sandboxed; they hold no file access (AGENTS.md, "UI testing"). No size limit for a request or an answer is documented in this repo.
- Opening files: `OrcaAdapter.openFile(workspaceId, path)` calls host `editor.open` with a workspace id and a path (`src/worker/adapter.ts:660-662`); `rawCli(args, timeoutMs)` runs `orca <args>` and returns stdout with a 16 MiB buffer (`adapter.ts:257-262`). Whether either opens a file that is not in a workspace is unknown.
- Terminals: a worktree terminal is created with `orca terminal create --worktree path:<path> --title ... --command ...` (`adapter.ts:539`, the `mail` sender) and closed with host `terminal.close`, falling back to the CLI (`closeTerminal`, `adapter.ts:652-654`); `readTerminal(terminalId, maxLines = 400)` reads the screen (`adapter.ts:354-361`). `CommandRunner` and `adapter.runInTerminal(path, line, title)` are planned in M2F8 ([M2F8-WorkstreamEngine.md](./M2F8-WorkstreamEngine.md), task on `src/worker/commands.ts`), not on main; the probes use the terminal calls above directly. `CommandRunner` ends a command by reading a marker, which a server that never exits does not print (finding A1 says how F21.2 differs).
- Capabilities granted today (`orca-plugin.json:120-160`): `workspace:read/write/create`, `agent:read`, `agent:launch`, `terminal:send`, `terminal:read`, `notifications:show`, `storage:own`, `settings:own`. The manifest has no capability for keychain or for running `security`; the worker runs trusted (`"execution": "trusted-worker"`, `orca-plugin.json:4`) and already uses `execFile` for the `orca` CLI.
- Secrets: nothing in `src/` touches the macOS keychain today. The Jev key is to live there (umbrella decision 8).
- R1 so far: the M2 umbrella answers R1 with the commands slice's own list and a new Orca terminal (M2 3.3 and risk 3); that answer rests on the Orca version at that date, which S3 re-checks.

Hidden, not faked: S3 draws no product screen and writes no product code. Probes live under `scripts/spike-evidence/` (scripts and a throwaway plugin with its own id), outside `tsconfig.json`. This plan has no UI task, so no task needs a Screens line and `builder-ui` does not exist on its team.

## Requirements

1. A throwaway plugin under `scripts/spike-evidence/plugin/` has its own id (`conductor-spike-evidence`), the capabilities `workspace:read`, `terminal:read`, `terminal:send` and `storage:own` only, one panel with a button per probe of Decisions 3 and 4, and `"execution": "trusted-worker"` and `manifestVersion: 2` copied from `orca-plugin.json` (so `execFile` behaves as it will for Conductor), and a worker whose probe calls return the host's raw answer or error (not a swallowed one). The owner loads it with `orca plugin dev load` and unloads it after the run.
2. `scripts/spike-evidence/file-check.mjs <file>...` reads files a member saved and prints, for each, the size in bytes, the format from its first bytes (PNG, JPEG, WebP, GIF, MP4, WebM, other), the pixel size of a PNG or JPEG, and the duration of a recording when its header holds it. It reads only the named paths and makes no network call.
3. `scripts/spike-evidence/probe-orca.mjs` runs the read-only calls of R1, X1 and U1: `orca --version`, `orca --help` and the `--help` of each listed subcommand whose name contains `browser`, `computer`, `screenshot`, `record`, `command` or `quick`, and prints which exist and whether any lists or runs quick commands. It has `--dry-run` that prints the calls and runs none, needs `--yes` to run, and records help text and version only, nothing from the owner's configuration.
4. `scripts/spike-evidence/app-probe.mjs --worktree <path> --start "<line>" --url <address> [--wait 60] [--second <path>]` starts the line in the worktree in a new Orca terminal (as `adapter.ts:539` does), polls the address until it answers or the wait ends, prints seconds to ready, then closes the terminal and checks that the port is free again; with `--second` it repeats for a second worktree on the same address while the first is up and prints what happened. It refuses with `busy` if the address already answers or the port is bound (never take over the owner's own dev server), stops only processes of its own terminal, has `--dry-run` and needs `--yes`.
5. `scripts/spike-evidence/jev-ping.mjs --url <endpoint> --body-file <json> [--yes]` sends one fixed, harmless request to an endpoint the owner names, with the key read from the environment variable `JEV_SPIKE_KEY` (never a file or argument), and prints status, round-trip time over five calls, the names (not values) of response headers and the keys of the response body. `--dry-run` prints the request with the key shown as `***`. It sends nothing else and refuses a body file that names a path or an email.
6. The findings file has one section per finding id of Decisions 1 to 5 (21: R1, X1 to X5, U1, U2, I1 to I3, A1 to A4, J1 to J6; Decision 6 holds dates), each with Question, Command or action, Observed (trimmed, no secrets, no account data), Date, Verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason) and Decision, and a top table that names for F20.1, F21.1, F21.2, F21.3 and F22.1 the path each takes (Decision 7).
7. The spike changes no product behaviour: nothing under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`, and no new dependency.
8. The probes leave nothing behind: the throwaway plugin is unloaded, scratch worktrees, terminals, dev servers and the test keychain entry are removed, and findings and saved samples hold no key, account name, email or user path outside the repo (K3).

## Decisions

1. R1 closure. R1: with the Orca on the Mac (version and date recorded, 1.4.291 or later), is there any plugin-reachable way to list or run Orca quick commands: a host method (the probe plugin's `api.hostMethods` lists what `orca.host.call` accepts), an `orca` subcommand, or a manifest capability? Evidence: `probe-orca.mjs` help output, Orca's plugin docs or typings, and one attempted host call per candidate name that only lists, gets or describes (names that run, exec, send or start are recorded from help text and typings, never called, so none of the owner's quick commands runs). The answer F20.1 inherits is one sentence for Settings › Commands ("Import from Orca quick commands: not available yet"), kept or changed. R1 needs no live run on the Mac beyond the help probe, so it is delivered alone by Dec 11 (F20.1: Dec 21).
   (applies to: 1, 3)
2. Capture by tool. For each tool the question is the same: from a member in a worktree (a real team member or a plain agent started the way `dispatch` does), can it save to a path it names, in what format and size, how long it takes, and what it needs. X1 Orca browser screenshot (the `orca-cli` skill and the `orca` CLI: open a page, screenshot to a file; record the exact command and any flag for the path). X2 Orca browser recording, or any Orca call that records the browser (video, trace, frame sequence); a `does not work` here is expected to be common and is recorded without effort beyond the help text and docs. X3 Playwright through its skill: screenshot to a named path, whether it needs a browser install (`npx playwright install chromium`), headless or headed, run time. X4 Playwright through its MCP server: the same, plus whether a screenshot comes back as a file or only as inline image data a member cannot save. X5 Playwright recording: `recordVideo`, a trace or a GIF from a member's test; format (WebM, MP4), size per 10 seconds and whether the file exists only after the page or context closes. Each finding records the format, typical size of a full-window screenshot, and whether the same step works on the app of A1 to A3 at the owner's address. A tool is `works` only when a member, given only its own prompt and the tool, produced the file; running the command by hand is `works with limits`. X1 and X3 also record whether a file can be saved outside the worktree (F21.2 Q4).
   (applies to: 3)
3. Computer use and the frame. U1 Orca computer use: what a member needs on the Mac (Accessibility and Screen Recording permissions, which app is granted: Orca or the agent's terminal), what happens with a permission missing, and whether the permission note in M6 section 3.6 is complete. U2 whether a computer-use screenshot lands as a file a member can name, or only as inline image data in its own session. I1 the largest `api.*` request and answer the frame path passes: `api.echoBytes(n)` returns n bytes of text for n = 64 KiB, 256 KiB, 1 MiB, 4 MiB, 16 MiB and records the first size that fails and how (error text, timeout, frozen frame); F21.3's `api.evidenceImage({ size })` is the call it will use. I2 thumbnails as data URLs: whether an `<img src="data:image/...">` renders in the sandboxed frame (the frame's content security policy may block it), the time to draw nine 40 KiB thumbnails from one answer, and whether a `blob:` URL or a file path works instead (record any content security policy that blocks data URLs, F21.3 Q1). I3 opening files: whether `adapter.openFile` (`editor.open`) opens a path outside any workspace (the evidence folder under `~/.orca-conductor/`), a file in a worktree that was deleted, or only workspace files; whether `rawCli` with `orca` has an open-file call; and whether the folder can be revealed (Export needs it), and the fallback of the macOS `open` command through `execFile` from the worker (the Preview app for a PNG, the default player for a recording), with the capability it needs; no answer means F21.3 Q1 hides the links, not a new capability.
   (applies to: 1)
4. App under test. A1 start: `app-probe.mjs` and one live run through the probe plugin, starting a dev server in a worktree terminal that never exits, so the marker pattern of F8's `CommandRunner` cannot end it; record how the worker knows the terminal is alive and how it learns the server died. A2 ready check: "the address answers" by HTTP status (any status counts, or only 2xx), by connect only, a start line that prints the address first, and the seconds to ready for a cold and a warm start on the owner's app; 60 s is umbrella 3.8's rule and is kept or changed. A3 stop (only the probe's own terminal's processes, never a process that was running before): `closeTerminal` ends the server and frees the port, or a child process survives (a dev server that forks); record which stop works, and whether the stage-close stop of F21.2 needs a process-group kill. A4 two worktrees on one port: the second start fails with an address-in-use error, silently picks another port, or the first server answers the second's check (so the ready check passes for the wrong app); whether a server started from worktree A serves A's files, so the check is the right app, and whether stopping A and starting B from B's worktree frees the port and serves B's files (U6: F21.2 starts the app in the lock holder's run worktree and restarts it when the lock passes). A1 also records whether `readTerminal` returns the output tail of a finished command (F22.2 Q1).
   (applies to: 1, 2)
5. Jev API and keychain. J1 what spec exists, where, its date and who holds it: the owner asks for it first (the TypeSafe contact, a link, a file); Dec 12 is when the owner reports back on it; if none by Dec 17, S3 closes J1 to J5 as `not tested`, and a later spec is a dated addendum (Decision 7). J2 request and response shape: endpoint, method, body fields for a question with a list of choices and a context, response fields for answer and score (is the score a 0 to 1 number, as the board draws "0.91"), error shape, streaming or not, whether it takes image input (F22.2 Q2) and lists models (F22.1 Q3). J3 authentication: key header or token, rotation, scopes, test and live keys. J4 limits and latency: requests per minute, body size limit, timeout, median and slowest of five calls (`jev-ping.mjs`), what a rate limit and a server error look like, whether a ping endpoint exists (F22.1 Requirement 10), and a redacted response fixture for F22.1 task 4, so `DecisionModel` can tell "no answer" from "answer below the threshold". J5 privacy: what the provider keeps of a request and for how long, and whether a request can carry a "do not retain" flag; the privacy line of the API sheet states only what this finding supports. J6 keychain from the worker: through the probe plugin, run `security -i` with `execFile`, no shell and no TTY, writing the command on piped standard input (as F22.1 does, so the value never shows in `ps`): `add-generic-password -U -s conductor-spike-jev -a spike -w <value>` (random, containing `+`, `/` and `=`, not a real key), then `find-generic-password ... -w` and `delete-generic-password` the same way. Record whether a prompt appears (again after a restart), whether the worker needs a capability, that the value is absent from `ps`, and the exit codes for "not found" (44) and "denied" so F22.1 can tell them apart. If `security -i` does not work from the worker, the fallback is F22.1's `unavailable` state and its Q1, not a file.
   (applies to: 1, 2)
6. Dates. Today is Dec 9. R1 is delivered alone by Dec 11; the other probes are built by Dec 11; the owner runs the live tests Dec 12 to 16 (X1 to X5, U1, U2, I1 to I3, A1 to A4, J1 to J6 and R1); the findings merge by Dec 17. Source reading (R1 docs, X docs, J1) may finish earlier and is not blocked by the probes. F22.1 task 4 stays open until Dec 24 for a late spec. A finding with no live result by Dec 17 is delivered as `works with limits` (source only) or `not tested`, and the feature takes the path of its rule below: S3's date is a decision date, and F21.2 and F22.1 start on Dec 9 anyway.
   (applies to: 3)
7. Decision rules. Each rule says what a verdict changes for F20.1, F21.1, F21.2, F21.3 and F22.1; the findings copy the matching rule into their Decision line.
   - R1: no plugin call exists (expected): F20.1 keeps the line "Import from Orca quick commands: not available yet. Orca does not let plugins list or run them." and its own list in `factory.json`. A call exists: F20.1 adds the import as an open question to the owner, builds no import in M6, and the line changes to say what is possible.
   - X1 to X5, which tools can produce screenshots (F21.1's `TESTER_AVAILABLE` table is set from X1, X3, X4, U2): if the Orca browser screenshot `works`, F21.1 marks it `recommended` in the UI tester picker (as drawn) and F21.2's member instruction names its command. If only Playwright works, F21.1 marks Playwright `recommended` and the Orca browser entry reads as unavailable or is hidden, and F21.2's instruction names Playwright; risk 2's fallback applies. If neither works, F21.1 offers only Command testers (a command whose output file `evidence add` copies), F21.2 keeps `evidence add` but the card says "no screenshots" and the umbrella exit step 2 is reported against that.
   - X2 and X5, recording: if one tool records to a file a member can name, F21.1 shows the "Short screen recording when a UI test fails" switch, F21.2 accepts `--recording <file> --seconds n` and the quota in its retention pass counts recordings, and F21.3 draws "▶ N s recording" on the card; with none, umbrella decision 5 applies: F21.1 hides the switch, F21.2 has no recording field and F21.3 hides every recording element.
   - X, format and size: F21.2's per-file and per-run limits come from the measured sizes (screenshots per run and bytes); an unmeasured size gets the ceiling of the largest measured file, and F21.3's thumbnail rule follows I2.
   - U1, U2: permissions measured go into F21.1's note; if computer-use screenshots land as files, F21.1 lists Orca computer use as a tester and F21.2 treats it as the others; if they stay inline, F21.1 lists it as "no screenshots for the card" or hides it (where U and X findings conflict, the X finding wins).
   - I1: the first failing size sets F21.3's thumbnail budget (a card's worth of data URLs stays under half of the largest passing answer) and F21.2's rule of no image in a poll answer; below 1 MiB F21.3 serves thumbnails one at a time through `api.evidenceImage({ size })`.
   - I2, I3: if data URLs render and the budget holds, F21.3 uses them for thumbnails as the umbrella assumes. If the frame blocks them, F21.3 needs a different path and records it as an open question to the owner (a plan change). If `editor.open` and `rawCli` cannot open a file outside a workspace, F21.3 opens screenshots and recordings with `open` from the worker through the owner channel (an extra capability line in F21.3's plan, flagged as a manifest change owned by F21.3 and approved by the owner), and "Export screenshots" reveals the folder in Finder the same way.
   - A1 to A3: F21.2's app-under-test start uses the terminal path measured (a start with no marker, ready by A2's check, stop by A3's method); a surviving child process means F21.2 stops by process group. A2's seconds replace 60 in F21.1's "Start it with" wording only if they differ.
   - A4: a collision is detected as the second start's own failure: F21.2's lock (umbrella decision 4) is kept; if the ready check can pass for the wrong app, F21.2 compares the stage's worktree with the one that started the server and refuses a second UI-testing session; F21.1 shows the fixed sentence "One UI-testing run per project uses the app at a time; the others wait".
   - J1 to J5: no spec by Dec 17 (F22.1 task 4 stays open until Dec 24; a later spec is an addendum): F22.1 builds the `DecisionModel` interface, the fake and the settings with the TypeSafe client as a stub that returns "no answer", Jev ships off, and the umbrella exit step 4 is recorded against the fake (umbrella decision 7); the API sheet's privacy line is not written until J5. A spec: the findings give F22.1 the request and response shape, the score range, the timeout, the rate limit and the error classes as the contract its tests follow; a score that is not 0 to 1 makes F22.1 own a mapping and say so in its plan.
   - J6: if the round trip works without a repeated prompt and the value stays out of `ps`, F22.1 uses `security` from the worker as the umbrella assumes. If `security -i` from `execFile` does not work, F22.1 reports `unavailable` (its Q1); no file fallback is chosen here.
   (applies to: 4)
8. Not a model or account test. The spike never calls a Jev model with real work data, never sends a repo path, issue text or secret to any API, never uses another person's account, key or screen, and never reads the owner's CLI configuration, transcripts or keychain beyond the one test item it creates and deletes.
   (applies to: 5)

## Design

### Capture checks (applies to: 3)

`file-check.mjs` is pure: paths in, a table out. It recognises a file by its first bytes, not its extension, so a member that saved JPEG data under `.png` shows up. For PNG and JPEG it reads the pixel size from the header; for MP4 (`mvhd` box) and WebM (the duration element) it reads the duration when present, else prints "unknown". Each row also prints the size in KiB. The findings keep the table lines, not the files.

### Probe plugin (applies to: 1)

The throwaway worker registers `api.hostMethods` (the names `orca.host.call` accepts, to the extent the host lists them, and one attempt per R1 candidate with the raw answer or error), `api.echoBytes(n)` (I1), `api.thumbPage(count, kib)` (a map of data URLs for I2, generated in memory), `api.openPath(path)` (I3: `editor.open` raw, then `rawCli`, then `open` through `execFile`, each reporting its own result; `open` takes only a realpath under `~/.orca-conductor-spike/` with an image or video extension, and a folder reveal is checked), `api.appStart`, `api.appReady`, `api.appStop` (A1 to A4 through the terminal calls of `adapter.ts:539` and `652-654`), and `api.keychainRoundTrip` (J6, with a random test value and a final delete in a `finally`). The panel shows one button per probe, a results table, and an `img` row that tries the data URL, a `blob:` URL and a `file:` URL. It writes nothing outside `os.tmpdir()` and `~/.orca-conductor-spike/` (removed by the cleanup list) and never touches `~/.orca-conductor/`.

### Live tests for the owner (applies to: 4)

All on the Mac, in Orca, with the owner's own logins:

1. R1 (by Dec 11): run `node scripts/spike-evidence/probe-orca.mjs --yes`; load the plugin and press "Host methods".
2. X1 to X5: in a scratch worktree of a small web app (or a throwaway static page, never the `dev/` harness: its fixtures can hold run data), start a plain agent of each tool and ask it in one prompt to open the app's page and save a screenshot to a path in the scratch worktree; for a recording, ask for 10 seconds of a click. Run `file-check.mjs` on the results. Repeat X1, X3 and X4 once against the app started by A1.
3. U1, U2: turn on Orca computer use for the scratch agent, take a screenshot, record the permission prompts and where it goes.
4. I1 to I3: press the plugin's "Payload", "Thumbnails" and "Open path" buttons, the last with a real screenshot saved under `~/.orca-conductor-spike/`.
5. A1 to A4: run `app-probe.mjs` on the owner's app, then with `--second` on a second worktree; then repeat A1 to A3 through the plugin buttons.
6. J1, J4: ask the TypeSafe contact for the spec and a test key; with a key, `read -rs JEV_SPIKE_KEY; export JEV_SPIKE_KEY; node scripts/spike-evidence/jev-ping.mjs --url ... --body-file ... --yes; unset JEV_SPIKE_KEY`. J6: press "Keychain round trip", restart the plugin and press it again.
7. Unload the plugin, delete the scratch worktrees, remove `~/.orca-conductor-spike/`, confirm `security find-generic-password -s conductor-spike-jev` finds nothing.

### Findings file (applies to: 4)

The findings file opens with a header block (dates, `orca --version`, Playwright version, macOS version, whether a Jev spec was obtained) and the table "Copy for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2" with one row per feature, the path it takes and the finding ids cited, then 21 sections `## R1.`, `## X1.` to `## X5.`, `## U1.`, `## U2.`, `## I1.` to `## I3.`, `## A1.` to `## A4.` and `## J1.` to `## J6.`. The table has one line per rule of Decision 7 that the evidence selects.

### Where it hands over (applies to: 4)

F20.1 reads R1; F21.1 reads X1 to X5, U1, U2 and A2; F21.2 reads X1 to X5, U2 and A1 to A4; F21.3 reads I1 to I3 and X1 to X5 (sizes, X2); F22.1 reads J1 to J6; F22.2 reads A1 and J2. S3 edits no M6 feature plan: when a finding changes one, the findings list the sentence and that plan's own EGM round applies it.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`. Code lives under `scripts/spike-evidence/`, which `tsconfig.json` does not include.
2. Live Orca, `orca plugin dev load`, any CLI login, any key, the keychain test and every call to the Jev API are the owner's, on the Mac. The team does not load a plugin, start an agent CLI, run `security`, call an external API, push or open a PR.
3. Findings and samples contain no key, token, account name, email or path outside the repo; `jev-ping.mjs` reads the key only from the environment and prints it never.
4. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons; Node 22.12+; no Bun. Mac only; no SSH, remote or WSL.
5. Public docs are cited, not copied: findings summarise and name the URL or path and date.
6. No UI task, harness or Playwright test of this repo's UI; the Playwright of finding X3 to X5 is the tool being measured, run by the owner.

## Risks

none
<!-- K1 — a capture result is taken from a tool's docs or from running it by hand, and F21.1 recommends a tester that a member cannot actually drive, so the exit's UI check has no screenshots — level 3 — guard: Decision 2 counts a tool `works` only when a member produced the file itself; by-hand runs are `works with limits`; Requirement 2 — task 3 -->
<!-- K2 — the Jev spec never arrives, so J1 to J5 stay `not tested` and F22.1 builds against a guess at the shape — level 3 — guard: Decision 7 (J rule) makes F22.1 ship the interface, the fake and a stub client with Jev off and writes no shape the spec has not shown; the findings say "unknown" — task 4 -->
<!-- K3 — a key, screenshot with account data or user path lands in the findings or a sample — level 3 — guard: Requirement 5 and 8, the key only through `JEV_SPIKE_KEY`, `file-check.mjs` prints metadata not contents, and the reviewer scans the findings for keys and emails — task 4 -->
<!-- K4 — the keychain test leaves an item behind, or the app probe leaves a dev server on the owner's port — level 2 — guard: `finally` deletes in `api.keychainRoundTrip`, `app-probe.mjs` stops and checks the port on every path, and the cleanup list of Design "Live tests for the owner" step 7 is checked by Acceptance 5 — tasks 1, 2 -->
<!-- K5 — the probe plugin is mistaken for Conductor or left loaded, or `~/.orca-conductor/` is touched — level 2 — guard: its own id and title "Spike", writes only to `os.tmpdir()` and `~/.orca-conductor-spike/`, and the worker prints the unload command at exit — task 1 -->
<!-- K6 — the data-URL or open-file path appears to work in the plugin's frame but not in Conductor's own frames (different sandbox settings, different manifest) — level 2 — guard: the findings record which frame attributes and manifest fields the probe used and F21.3's live check on the Mac repeats the I2 and I3 steps with the real frame; I2 and I3 are `works with limits` until then — task 5 -->

## Open Questions

none
<!-- Q1 — Who supplies the TypeSafe spec and a test key, and by when? — blocks: none — pick: the owner asks on Dec 9 and reports back on Dec 12; no spec by Dec 17 closes J1 to J5 as `not tested`; the spike does not wait, and F22.1 builds against the fake either way -->
<!-- Q2 — Should the Playwright tests (X3 to X5) use the app of A1 to A3, or a throwaway page? — blocks: none — pick: both, the throwaway page first (it isolates the tool) and the owner's app once, because the exit runs on the owner's app and a tool that fails there is not usable even if it works on a toy page -->
<!-- Q3 — May the owner use a real screenshot with the owner's own screen content for U2 and I3? — blocks: none — pick: only a scratch window, because findings and samples must hold no account data or paths -->
<!-- Q4 — If the keychain needs an extra Orca capability, does the spike ask Orca for it? — blocks: none — pick: no, record the need; F22.1's plan owns any manifest change and the owner approves it -->

## Tasks

### 1. Throwaway probe plugin
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/plugin/orca-plugin.json`, `scripts/spike-evidence/plugin/worker.mjs`, `scripts/spike-evidence/plugin/panel.html`
- Done when: `node --check scripts/spike-evidence/plugin/worker.mjs` exits 0; the manifest parses, has id `conductor-spike-evidence`, only the capabilities of Requirement 1 and one panel; the worker registers `api.hostMethods`, `api.echoBytes`, `api.thumbPage`, `api.openPath`, `api.appStart`, `api.appReady`, `api.appStop` and `api.keychainRoundTrip`; the manifest has `execution`; `api.hostMethods` calls list, get or describe names only; `api.openPath` takes only media paths under `~/.orca-conductor-spike/`; the keychain probe runs `security -i` on piped stdin and deletes its item in a `finally`; at exit the worker prints the cleanup list (unload command, scratch terminals, `~/.orca-conductor-spike/`); `git diff --stat -- src dist package.json orca-plugin.json build.mjs` is empty.
- Detail: Design "Probe plugin". Mirror the adapter's terminal calls (`adapter.ts:354-361`, `652-654`) and `openFile` (`adapter.ts:660-662`) but return raw answers and errors. The keychain value is generated with `crypto.randomUUID()` and printed never.

### 2. App and keychain probes outside Orca
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/app-probe.mjs`, `scripts/spike-evidence/jev-ping.mjs`
- Done when: `node scripts/spike-evidence/app-probe.mjs --dry-run --worktree /tmp/x --start "npm run dev" --url http://localhost:5173` prints the terminal calls and the polling plan and runs none, and exits 0; `node scripts/spike-evidence/jev-ping.mjs --dry-run --url https://example.invalid/x --body-file <fixture>` prints the request with `***` for the key and sends nothing; without `--yes` both real runs exit non-zero; `app-probe.mjs` refuses with `busy` when the address answers; `jev-ping.mjs` refuses a body file that names a path or an email; neither writes a file; `node --check` passes on both.
- Detail: Requirements 4 and 5. `app-probe.mjs` stops and checks the port on every exit path, including a thrown error and SIGINT. Round-trip times come from five sequential calls; print the median and the slowest.

### 3. File check and Orca help probe
- Role: builder-core
- After: none
- Files: `scripts/spike-evidence/file-check.mjs`, `scripts/spike-evidence/probe-orca.mjs`
- Done when: `node scripts/spike-evidence/file-check.mjs --self-test` exits 0 using synthetic PNG, JPEG, GIF, WebM and MP4 headers it creates in a temp folder and deletes; a PNG saved as `.jpg` is reported as PNG; `node scripts/spike-evidence/probe-orca.mjs --dry-run` prints the `orca --version`, `orca --help` and `--help` calls and runs none, exits 0; without `--yes` the real run exits non-zero; neither script reads anything but the paths it is given.
- Detail: Requirements 2 and 3. Keep each script under 150 lines; pure functions for the header parsing. The help probe never installs or edits anything.

### 4. Source reading and findings skeleton
- Role: builder-tests-docs
- After: 1, 2, 3
- Files: `docs/plans/M6S3-EvidenceJevSpike.findings.md`
- Done when: the file has the header block, the table "Copy for F20.1, F21.1, F21.2, F21.3, F22.1, F22.2" with a verdict column set to `not tested`, and one section each for R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J1 to J6 (`grep -c "^## [RXUIAJ][0-9]*\." docs/plans/M6S3-EvidenceJevSpike.findings.md` prints 21), each with Question, Command or action, Observed, Date, Verdict, Decision lines; each X, U and R section lists the docs or typings read (URL or path, date, version) and their answers, or "not found"; I1 to I3 hold a code reading of `src/ui/orca.ts:33-36`, `adapter.ts:257-262` and `adapter.ts:660-662`; each Decision line copies the matching Decision 7 rule; J1 says the repo has no spec and what the owner was asked; nothing claims a live result.
- Detail: Name the evidence source per section (`probe-orca.mjs` R1, X and U help text; `file-check.mjs` X; plugin buttons I1 to I3, A1 to A4 and J6; `app-probe.mjs` A; `jev-ping.mjs` J4). Mark any unverified claim. Quote no source at length. Invent nothing about the TypeSafe API: a field not seen in a spec is "unknown".

### 5. Review
- Role: reviewer
- After: 4
- Files: none
- Done when: the reviewer reports that the six umbrella S3 items map to R, X, U, I, A and J (21 findings), that no probe runs a name that could run an owner quick command or take over a running dev server, that the findings table names F20.1, F21.1, F21.2, F21.3 and F22.1 with a finding id per row, that no finding states a Jev API field, limit or price without a spec reference, that every probe has `--dry-run` or `--self-test`, that nothing writes outside `os.tmpdir()` and `~/.orca-conductor-spike/`, that the manifest id differs from `conductor`, that the findings hold no key, email or user path, and that `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty; any gap goes back.

## Acceptance

1. Tasks 1 to 4 are done as above and `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (checked by that command).
2. `node scripts/spike-evidence/file-check.mjs --self-test`, `node scripts/spike-evidence/probe-orca.mjs --dry-run`, `node scripts/spike-evidence/app-probe.mjs --dry-run ...` and the `jev-ping.mjs --dry-run` call of task 2 exit 0, and send, run and start nothing (checked by the commands and their printed plans).
3. Owner, on the Mac with Orca running: the probe plugin is loaded and the live tests of Design "Live tests for the owner" are run; R1, X1 to X5, U1, U2, I1 to I3 and A1 to A4 each hold output, a date and a verdict; J1 to J6 hold results or `not tested` with the reason (checked by reading the findings).
4. Each X finding says which tool produced a file by itself, its format and measured size; the table says which tool F21.1 marks recommended and whether any recording exists (checked by reading and by the `file-check.mjs` lines).
5. The probe plugin is unloaded, scratch worktrees, terminals and dev servers are gone, `~/.orca-conductor-spike/` is removed, the test keychain item is gone and no finding holds a key, email or outside path; the findings note the cleanup (checked by the owner and by the reviewer's scan).
6. The findings table names, for F20.1, F21.1, F21.2, F21.3 and F22.1, the path each takes, using the Decision 7 rules, with finding ids cited per row, and the findings are merged by Dec 17 (checked by the file and its commit date).
7. Where a verdict is `does not work`, `works with limits` or `not tested`, the findings list the sentence of the M6 umbrella or the feature plan that changes (checked by reading).

## Gates

1. `node --check scripts/spike-evidence/plugin/worker.mjs`, `node scripts/spike-evidence/file-check.mjs --self-test`, `node scripts/spike-evidence/probe-orca.mjs --dry-run` and the two dry-runs of task 2 exit 0 and write or run nothing outside `os.tmpdir()` (proves: G1, G2, G4, G5, G6)
2. `grep -c "^## [RXUIAJ][0-9]*\." docs/plans/M6S3-EvidenceJevSpike.findings.md` prints 21, with sections for all of R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J1 to J6 present (proves: G1, G2, G3, G4, G5, G6, G7)
3. `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (proves: G7)
4. Owner on the Mac: the findings carry dated verdicts and output for R1, X1 to X5, U1, U2, I1 to I3, A1 to A4 and J6, with J1 to J5 given or marked `not tested` for the missing spec; the Copy table names the F20.1, F21.1, F21.2, F21.3 and F22.1 paths; the probe plugin is unloaded and the keychain item removed; delivered by Dec 17 (proves: G1, G2, G3, G4, G5, G6, G7)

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

## Crosscheck findings gate

Design, Task 4 and Gate 2 all require exactly the same 21 IDs: R1, X1–X5, U1–U2, I1–I3, A1–A4 and J1–J6. Compare the extracted heading ID set to that exact set and reject duplicates and extra IDs; a count of 21 alone is insufficient.

The shared S3-derived capability is `RECORDING_AVAILABLE`, consumed by F21.1, F21.2 and F21.3. When false, stored evidence has no recording, the nullable card view carries `recording: null`, recording adds are refused and recording UI is absent.
