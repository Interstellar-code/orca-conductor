# M5 S2: Limits spike
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: R4 is answered per CLI: for Claude Code, Codex, Gemini, OpenCode and OMP, what each prints or reports when a usage limit is hit, whether and how it says when the limit resets, and which of those phrases are stable enough to match, each with a source (doc page, source file or a captured screen) and a date.
G2: It is known where the worker can see a limit: in a terminal member's screen (`adapter.readTerminal`), in a chat member's conversation (`orcaConversation`), and in Orca's status for a member that ends right after it started, with a verdict for each.
G3: It is known whether a member can be ended and a replacement started in the same worktree on another model, whether the open tasks reach the replacement through `agent-team`, and what the old member's agent does meanwhile, from code reading and one live test.
G4: It is known what `notifications.show` does on the Mac: whether a click opens anything, whether notifications reach the owner while Orca is closed, minimised or unfocused, and what the host does with long text and repeats.
G5: It is known what `orca skills installed` and `orca mcp list` return on the Mac, or S1 finding M6 is cited as the answer.
G6: `docs/plans/M5S2-LimitsSpike.findings.md` records each answer with evidence, a dated verdict and the decision it drives, and says for F16.1, F16.2, F16.3, F18 and F19 which path each takes, by Dec 18.

## Overview

Roadmap context: S2, milestone M5 "Runs unattended". Part of [M5: Runs unattended](./M5-RunsUnattended.md): section 4 (S2), risk 1 (detection is guesswork, R4), risk 2 (the member swap), risk 5 (notifications while Orca is closed) and section 5.1 (S2 can start now). R4 is due Dec 18; M5 is due Dec 23.

Dependencies: S2 needs no M2, M3 or M4 code. It reads on-main code only. It builds on the S1 findings of [M4S1-BoardSpike.md](./M4S1-BoardSpike.md) only for item 5 (finding M6 there, the `orca skills` and `orca mcp` call shapes), and follows the spike pattern of [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md) and M4S1: the team builds throwaway probes and a findings skeleton; every live run on the Mac is the owner's. Findings ids here use the prefixes P, V, W, T and C so they cannot be confused with S1's ids (B, F, M, N); a citation reads "S2 finding W2".

Unblocks: F16.1 (matchers and `limits.json`, reads P1 to P5 and V1 to V4), F16.2 (member swap, reads W1 to W5), F16.3 (limit messages list, reads P6), F18 (reads T1 to T4), F19 (reads C1 to C3). F16.1 may start on Dec 9 with a built-in list marked "unverified" and takes the P findings as they land (umbrella 5.1).

Facts the spike starts from (main, Dec 2026):

- Terminal read: `OrcaAdapter.readTerminal(terminalId, maxLines = 400)` calls host `terminal.read` and returns `[]` for a chat handle and on any error (`src/worker/adapter.ts:354-361`). The manifest grants `terminal:read` and `notifications:show` (`orca-plugin.json:120-160`).
- Chat read: `orcaConversation(cli, orcaSessionId)` runs `orca agent read orca_session_id:<id> --limit 100` and keeps only `message` entries with role user or assistant, so tool output and errors are dropped (`src/worker/transcripts.ts:199-213`). The lead path uses it at `src/worker/collab.ts:119`.
- Status: the worker listens to `agent.status.changed`, records it with `adapter.noteStatus` and calls `onAgentStatus` (`src/worker/main.ts:161-171`). `AgentState` is `working | blocked | waiting | done` (`src/worker/adapter.ts:29`). `outcomeOf` maps `mainAgent.outcome` to completed, failed or canceled (`src/worker/collab.ts:850-852`); a failed member ends through `finishMember` with a "(stopped with an error)" post (`src/shared/collab.ts:603-615`).
- Member lifecycle: `dispatch` reuses an idle member of the role or launches one (title `ui`, then `ui 2` through `memberTitle`, `src/shared/collab.ts:257-264`) with `orca().launch` into the lead's workspace path (`src/worker/collab.ts:263-305`). `staff` starts a member for each role with a ready task and no live member and sends `teamKickoffPrompt` (`collab.ts:509-545`). `retireRole` marks the role's members retired, returns their `doing` tasks to `todo` and drops their file claims (`src/shared/collab.ts:947-957`); the lead's form-role move calls it and then `advance` (`collab.ts:1274-1277`). Nothing there closes the retired member's terminal; `notReached` fails a member whose agent is gone and returns its tasks to the board (`collab.ts:733-745`).
- Models: `modelChoices` takes Orca's list first, then the CLI list for pi and omp, then `MODEL_SUGGESTIONS` for claude, codex and gemini (`src/worker/model-choices.ts:19-32`, `src/shared/team.ts:22-26`); `OrcaModels` runs `orca agent models --agent <id>` (`src/worker/orca-models.ts:56-78`). Orca's list is the source for what a fallback chain may offer.
- Notify: `adapter.notify(title, body)` calls host `notifications.show` with the body cut to 1000 characters and swallows every error (`adapter.ts:656-658`); two callers exist (`src/worker/api.ts:313`, `collab.ts:933`). Because errors are swallowed, today's code cannot tell the owner or the plugin whether a toast was shown.

Hidden, not faked: S2 draws no product screen and writes no product code. Probes live under `scripts/spike-limits/` (scripts and a throwaway plugin with its own id), outside `tsconfig.json`. This plan has no UI task, so `builder-ui` stays idle and no task needs a Screens line.

## Requirements

1. A throwaway plugin under `scripts/spike-limits/plugin/` has its own id (`conductor-spike-limits`), the capabilities `terminal:read`, `agent:read`, `workspace:read` and `notifications:show` only, a panel with one button per probe of Decisions 2 and 4, and a worker whose probe calls use the host directly and return the host's raw answer or error (not `adapter.notify`'s swallowed result). The owner loads it with `orca plugin dev load` and unloads it after the run.
2. A matcher check `scripts/spike-limits/match-check.mjs` reads captured screens from `scripts/spike-limits/samples/<agent>/*.txt` (written by the owner, each with a header line holding agent, CLI version, date and how it was captured) and candidate phrases from `scripts/spike-limits/phrases.json`, and prints for each sample which phrases matched, which reset text parsed, and which samples matched nothing. It reads no other file and makes no network call.
3. A capture note for the owner (in the findings skeleton) says exactly how to capture a limit screen without causing one: the owner does not burn credits on purpose; the sample is saved the next time a real limit appears, or comes from a public issue or doc quoted in the findings by reference, never pasted whole.
4. A probe script `scripts/spike-limits/probe-orca.mjs` runs the read-only `orca` calls of C1 to C3 and V3, with `--dry-run` that prints the calls and runs none, and records the output shape (keys and counts) and the `orca` version, not file contents or secrets.
5. The findings file has one section per finding id of Decision 1 to 5 (21), each with Question, Command or action, Observed (trimmed, no secrets, no account data), Date, Verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason) and Decision, and a top table that names for F16.1, F16.2, F16.3, F18 and F19 the path each takes (Decision 6).
6. The spike changes no product behaviour: nothing under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`, and no new dependency.
7. The probes leave nothing behind: the throwaway plugin is unloaded, any scratch workspace the owner made is removed, and samples hold no account name, email or token (the owner scrubs them; K3).

## Decisions

1. R4 phrases. P1 to P5 are one finding per agent: P1 Claude Code, P2 Codex, P3 Gemini, P4 OpenCode, P5 OMP. P6 is the synthesis: the built-in list F16.1 ships, the "also counts" rule, and the owner-phrase format. For each agent the finding answers the same questions, from the sources named here, and records the version it was read at.
   - Questions per agent: What does the CLI show in its terminal screen or its chat when a plan or rate limit is hit, and is it one fixed sentence, several, or built from a template? Does it say when the limit resets, as a clock time, a duration, a date, or not at all, and in what format and time zone? Does it exit, stay at its prompt, or keep retrying? Is there a machine-readable signal (an exit code, a status field, a JSON event) apart from the text? How does it tell a short rate limit (retry in seconds) from a plan or credit limit that waits hours (the two need different policy in F16.2)? Does a context-window or an overloaded-server message look the same and must be excluded?
   - Claude Code: read its public documentation on usage and rate limits, its changelog, and its `--help` and `--output-format` options, to learn the limit message and any reset text in terminal and in headless output. Question: does a limit appear in the session transcript the worker already reads with `claudeTranscript` (`src/worker/transcripts.ts:29`)?
   - Codex: read the Codex CLI's public repository and docs for how usage-limit and rate-limit errors are rendered and whether a reset time is shown.
   - Gemini: read the Gemini CLI's public repository and docs for quota and rate-limit handling, in particular whether it retries or switches model by itself, which would hide the limit from the screen.
   - OpenCode: read its public docs and source for how a provider's rate-limit or quota error from the underlying API is rendered, since the text may come from the provider and not from OpenCode.
   - OMP: read its README and source (the same family as pi, which the worker already lists with `omp --list-models`, `model-choices.ts:15`) for how it reports a provider limit, and whether it has a retry or fallback setting of its own.
   - Sources are cited by URL or file path and date; a phrase seen only in a model's memory or a forum post is marked `unverified` and F16.1 ships it as such. No phrase is invented: every entry in `phrases.json` has a source or a sample.
   (applies to: 1, 2, 3)
2. Where the worker can see a limit. V1: does a limit message that appears on a terminal member's screen come back in `readTerminal`'s lines (the 400-line window, scrolled-off text, a full-screen UI that redraws), for each agent whose screen the owner can reach? V2: does a limit appear in a chat member's `orcaConversation` entries (message entries only, `transcripts.ts:208-212`), or only in entries of another kind that the function drops, and does `orca agent read` return those entries with a kind the worker could read? V3: what does Orca's status say when a member hits a limit and when it fails right after start: `agent.status.changed` states and `mainAgent.outcome` values over time, to decide whether "failed right after it started, twice on the same model" can be counted from `onAgentStatus` alone (and what "right after" means in seconds). V4: how long after the limit appears does the status change, and is polling the screen on a status event enough, or must the worker poll a working member on a timer?
   (applies to: 1, 2)
3. The member swap. W1: code reading, with file:line, of what ending a member and starting its replacement touches: `retireRole`, `staff`, `dispatch`, `notReached`, claims, the `orchestra` dispatch (`orchestra?.holds`, `abandon`), and which of them closes the old terminal. W2: live, does the existing form-role move (`collab.ts:1274-1277`) on a role in a real team run, mid-task, end the old member and start `<role> 2` on another model in the same worktree, and how long does it take? W3: does the replacement receive the open tasks and the board through `agent-team` and `teamKickoffPrompt` without the lead's help, with the old member's claimed files released? W4: what does the old member's agent do after retirement (still running, still editing, still writing to the board) and does ending its terminal (`closeTerminal`, `adapter.ts:649`) stop it cleanly? W5: for a lead and for a delegation-mode member, can the stage restart on another model, and what record survives (the lead's session, the run id)? W5 is code reading plus the answer to "does `adapter.launch` accept a model that differs from the team's" (the `model` argument at `collab.ts:293`).
   (applies to: 3)
4. Notifications. T1: does clicking a toast from `notifications.show` open anything (the app, a workspace, a plugin panel), and does the call take any option for it (read the host's accepted fields by trying them, and `window.orca`'s typings if present)? T2: does the toast reach the owner when Orca is in the background, minimised, closed, or the Mac's Focus mode is on, and is a missed toast kept anywhere afterwards? T3: what does the host return or throw (a result, an error code, a rate limit), for an empty title, a body over 1000 characters, and ten calls in a second, and are duplicates merged or stacked? T4: does a toast show while the owner is looking at Orca, and does it have a sound, so F18's "During quiet hours" setting means what it says?
   (applies to: 4)
5. Skills and MCP lists. C1: the output of `orca skills installed` on the Mac (shape: keys, one row's fields, whether it names an agent per skill, counts), or "see S1 finding M6" if that finding recorded it. C2: the same for `orca mcp list`. C3: whether each agent's skills and MCP servers are visible per agent, and which agents (Claude, Codex, Gemini, OpenCode, OMP) the commands cover, because the Skills table has an "agents that can use it" column. If the S1 findings file does not exist yet, S2 records the shapes itself and S1 cites S2.
   (applies to: 5)
6. Decision rules. Each rule says what a verdict changes downstream; the findings copy the matching rule into its Decision line.
   - P1 to P5: a CLI with a fixed sentence and a reset time gets a built-in matcher and a parsed `resetsAt`. A CLI with a sentence and no reset time gets a matcher and `resetsAt` unknown: F16.2 then treats "Wait if reset is within 30 min" as "switch" for it (it cannot wait for an unknown time) and F16.3 shows "resets unknown". A CLI with no stable phrase gets no built-in matcher and relies on the start-failure rule and owner phrases; F16.3's Limit messages shows "none known yet" for it. A phrase that is `unverified` ships behind a label "unverified" in the list.
   - P6: the list and format are what F16.1 stores in `src/shared/limits.ts` and F16.3 edits. If any CLI has a machine-readable signal, F16.1 prefers it over the text.
   - V1: if the terminal screen shows the limit, F16.1 matches on `readTerminal` after each status event. If not, F16.1 relies on V3 and says so for terminals.
   - V2: if a chat's limit is in `orcaConversation`, the same matcher runs on its last assistant entry. If it is not, chat members get detection from V3 only, and F16.1's Not in scope says "limits in chats are detected by start failure".
   - V3 and V4: if V3 shows a distinct state or outcome for a limited member, F16.1 reads that first and uses text only to name the model and the reset. If it shows none, the "twice on the same model" rule is the only signal and F16.1 fixes the time window from V3's measured seconds. If V4 shows a delay or no event, F16.1 polls working members on the engine tick (cost: one `readTerminal` per member per tick, which F16.1 limits by reading only members silent for a set time).
   - W1 to W3: if W2 and W3 work, F16.2 builds the swap as retire plus `staff` (the existing path) with a `cause: "limit"` marker and no new tool. If W3 fails because the replacement is not handed the tasks, F16.2 must add the hand-over and its estimate grows; if W2 fails, the umbrella's fallback applies: end the member, mark its tasks open and let the lead reassign them on the next model (risk 2).
   - W4: if the retired agent keeps running, F16.2 closes its terminal as part of the swap (a new step in `collab.ts`, the only M5 edit there) before staffing; if closing is unsafe, F16.2 waits for the member to idle first.
   - W5: if a lead can restart on another model only by launching a new session, F16.2's lead restart records the old and new session ids on the run (this is Gap 2 and Gap 3 of umbrella 5.2 and does not need S2 to confirm the gaps themselves).
   - T1: if a click opens nothing, F18's toast text must say where to look ("Approvals") and F18 does not promise a deep link. If it can open something, F18 plans the target as a Q.
   - T2: if toasts are lost while Orca is closed or in Focus mode, F18's Not in scope says so, the digest and Approvals stay the record (umbrella risk 5), and F18's notification setting copy does not promise delivery while the app is closed. If Orca keeps them, F18 says "kept until you open Orca".
   - T3 and T4: the measured limits (length, rate, duplicate handling, sound) become F18's batching rule: one toast per event with the body cut to the measured length, and a batch line when more than the measured rate is queued.
   - C1 to C3: if the commands answer per agent, F19's table uses the answer as is; if they answer for Claude only, F19 shows other agents' columns as "not scanned" and does not invent coverage. If a command is absent or fails on this Orca, F19 plans a file scan Q (blocks: none) and its worker side is hidden until answered.
   (applies to: 5)
7. Dates. Today is Dec 9. Probes are built by Dec 11; the owner runs the live tests Dec 12 to 16 (W2, T1 to T4, V1 to V4, C1 to C3); the findings merge by Dec 17; Dec 18 is the margin for R4. P1 to P5 reading may finish earlier and is not blocked by the probes. A P finding with no live sample by Dec 18 is delivered as `works with limits` (source only, `unverified` phrases), because R4's due date is a decision date, not a date to catch every CLI in a real limit.
   (applies to: 1, 4)
8. Not a model test. The spike never calls a model on purpose to exhaust credit, never uses another person's account, and never reads the owner's CLI config or transcripts beyond the sample header and a scrubbed screen.
   (applies to: 1, 3)

## Design

### Questions per source (applies to: 4)

`phrases.json` holds, per agent, an array of entries `{ source, version, date, text, regex, resetFormat, verified }` where `text` is a short phrase and `regex` the matcher candidate. `match-check.mjs` loads it, runs every regex against each sample (case-insensitive, whole screen joined with newlines), and reports matches per sample, the first reset text it can parse (a clock time, a duration or a date; the format name goes in `resetFormat`), and false-match checks against samples labelled `normal` (a screen without a limit) so the list is tested for false positives, not only hits. The script is pure: input files in, a table out.

### Probe plugin (applies to: 1, 2, 3)

The throwaway worker registers `api.readScreen(terminalId)` (host `terminal.read`, raw lines and the call time), `api.readChat(sessionId)` (the same `orca agent read` call as `orcaConversation`, returning all entries with their kinds), `api.statusLog` (records every `agent.status.changed` payload with a timestamp, for V3 and V4), `api.notify(title, body)` (host `notifications.show` raw), `api.notifyBurst` and `api.hostMethods`. The panel has a button for each and a results table. It mirrors the adapter calls (`adapter.ts:354-361`, `656-658`) but never swallows an error.

### Live tests for the owner (applies to: 3)

All on the Mac, in Orca, with the owner's own logins, and none needs a real limit except the opportunistic captures:

1. Load the probe plugin (`orca plugin dev load scripts/spike-limits/plugin`). Start one terminal member of each agent in a scratch workspace and keep the status log running.
2. V1, V3, V4: in a scratch terminal, print a harmless fake limit line (an `echo` of a candidate phrase) and read it back with `readScreen`, to prove the read path and the 400-line window; then, whenever a real limit hits during Dec 12 to 16, save the screen with the capture note, write the status log slice beside it, and scrub it. A real limit also tells V3 what Orca's state and outcome were.
3. V2: do the same in a chat member (the nearest safe equivalent is a chat whose last assistant message carries the candidate phrase; the owner says whether a real limit message is an assistant message or another entry).
4. W2 to W4: in a scratch repo, run a small team run (two tasks, role `ui` on a cheap model); mid-task, move the role to another model with the lead's form-role tool; record the new member's title, the time to first activity, what the old terminal does, whether the claimed files are released and whether the second member got the open task without the lead typing anything. Close the old terminal by hand once to see W4's clean-stop behaviour.
5. T1 to T4: press the panel's notify buttons with Orca focused, then in the background, then minimised, then after quitting Orca (the worker is gone, so for T2 the owner schedules nothing: the owner fires a toast and quits Orca at once, then looks at the Mac's notification centre and reopens Orca); with Focus mode on, once. Note the click result each time.
6. C1 to C3: run `node scripts/spike-limits/probe-orca.mjs --yes` (read-only `orca` calls) and paste the shapes.
7. Unload the plugin, remove the scratch workspaces and any sample that has account data.

### Findings file (applies to: 5)

`docs/plans/M5S2-LimitsSpike.findings.md` opens with the header block (dates, `orca --version`, each CLI's version) and a table named "Copy for F16.1, F16.2, F16.3, F18, F19", then the 21 sections `## P1.` to `## C3.` (P1 to P6, V1 to V4, W1 to W5, T1 to T4, C1 to C3). The F16.1 row names which of V1 to V4 each member surface uses; the F16.2 row says "retire plus staff" or the fallback; the F18 row gives the toast rules; the F19 row says per agent covered or not.

### Where it hands over (applies to: 5)

F16.1 reads P1 to P6 and V1 to V4; F16.2 reads W1 to W5 and P6 (reset parsing for "wait if reset within 30 min"); F16.3 reads P6 and the "unknown reset" rule; F18 reads T1 to T4; F19 reads C1 to C3. S2 edits none of the M5 feature plans; when a finding changes a plan, the findings list the plan sentence and the owner or the plan's own EGM round applies it (umbrella decision 9 pattern).

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`. Code lives under `scripts/spike-limits/`, which `tsconfig.json` does not include.
2. Live Orca, `orca plugin dev load`, any CLI login and every real limit capture are the owner's, on the Mac. The team does not load a plugin, start an agent CLI, push or open a PR.
3. Findings and samples contain no secrets, account names, emails or tokens; samples are scrubbed by the owner and the matcher reads only `samples/` and `phrases.json`.
4. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons; Node 22.12+; no Bun. Mac only.
5. Public sources are cited, not copied: a phrase in `phrases.json` is a short matcher candidate with its source, and the findings summarize docs rather than quote them at length.
6. No UI task, harness or Playwright work.

## Risks

none
<!-- K1 — a limit phrase is taken from memory or a forum and ships as if verified, so detection matches nothing or something else — level 3 — guard: every phrases.json entry has a source and version or a sample, a `verified` flag, and the unverified ones show as such in F16.3; Requirement 2 and Decision 1 — task 2 -->
<!-- K2 — the matcher is tuned to samples and then matches ordinary output (a user prompt about "rate limits", a log line) — level 3 — guard: `match-check.mjs` also runs `normal` samples and the findings list any false match; F16.1 must restrict matching to the last lines of the member's screen or to its last assistant entry — task 2 -->
<!-- K3 — a sample screen or status log carries an account name, email or token into the repo — level 3 — guard: the capture note says to scrub before saving, `match-check.mjs` refuses a sample whose text matches an email pattern, and the reviewer checks the findings for account data — task 2 -->
<!-- K4 — the live swap test (W2) leaves a running agent editing a scratch repo, or a real repo, after retirement — level 2 — guard: scratch repo only, the owner closes the old terminal at the end of W4 and the cleanup list lists both terminals — task 1 -->
<!-- K5 — the notification probe is mistaken for a Conductor notification, or leaves the plugin loaded — level 2 — guard: its own plugin id and title text "Spike", the worker prints the unload command at exit and Acceptance 5 checks it — task 1 -->
<!-- K6 — R4 slips past Dec 18 because a CLI never hits a limit during the test window — level 3 — guard: Decision 7 delivers source-only findings as `works with limits` and F16.1 ships those phrases as unverified; samples arrive later as updates to the findings — task 3 -->

## Open Questions

none
<!-- Q1 — May the owner fake a limit line with `echo` for V1 and V2, instead of waiting for a real limit? — blocks: none — pick: yes; it proves the read path and window size, and the real captures only refine the phrase list, so waiting for a real limit would put the Dec 18 date at risk -->
<!-- Q2 — Should the team read public sources itself when it has network access, or leave P1 to P5 to the owner? — blocks: none — pick: the team reads public sources and fills the source-reading part of each P finding as `works with limits`; the owner adds only live samples, because the reading needs no login and the owner's time is for the Mac tests -->
<!-- Q3 — Should W2 use a real project run? — blocks: none — pick: no, a scratch repo with a two-task throwaway team, because a swap mid-task is the thing under test and a bad swap in a real run would cost work -->
<!-- Q4 — If S1's findings file already holds C1 and C2 (finding M6), skip them here? — blocks: none — pick: yes, cite "S1 finding M6" and only record the per-agent coverage question C3, so the shapes are asked once -->

## Tasks

### 1. Throwaway probe plugin
- Role: builder-core
- After: none
- Files: `scripts/spike-limits/plugin/orca-plugin.json`, `scripts/spike-limits/plugin/worker.mjs`, `scripts/spike-limits/plugin/panel.html`
- Done when: `node --check scripts/spike-limits/plugin/worker.mjs` exits 0; the manifest parses, has id `conductor-spike-limits`, only the capabilities of Requirement 1 and one panel; the worker registers `api.readScreen`, `api.readChat`, `api.statusLog`, `api.notify`, `api.notifyBurst`, `api.hostMethods`; at exit it prints the cleanup list (the unload command, scratch terminals); `git diff --stat -- src dist package.json orca-plugin.json build.mjs` is empty.
- Detail: Mirror `adapter.readTerminal` and `adapter.notify` but return the raw answer or error. `api.readChat` returns every entry with its `kind`, not only messages. `statusLog` keeps timestamps from `main.ts:161-171`'s event. Write nothing outside `os.tmpdir()`; never touch `~/.orca-conductor/`.

### 2. Matcher check and phrase list skeleton
- Role: builder-core
- After: none
- Files: `scripts/spike-limits/match-check.mjs`, `scripts/spike-limits/phrases.json`, `scripts/spike-limits/samples/README.md`
- Done when: `node scripts/spike-limits/match-check.mjs --self-test` exits 0 using two synthetic samples under a temp folder it creates and deletes; the script refuses a sample containing an email pattern, prints false matches against `normal` samples, and reads only `samples/` and `phrases.json`; `phrases.json` has an array per agent (claude, codex, gemini, opencode, omp), empty, with the entry fields of Design "Questions per source"; `samples/README.md` holds the capture note of Requirement 3 and the scrub rule.
- Detail: Entries are added by the findings task from sources, none here. Keep the script under 150 lines; pure functions, no network.

### 3. Orca read-only probe
- Role: builder-core
- After: 1
- Files: `scripts/spike-limits/probe-orca.mjs`
- Done when: `node scripts/spike-limits/probe-orca.mjs --dry-run` prints the `orca skills installed`, `orca mcp list` and `orca --version` calls and runs none, and exits 0; without `--yes` the real run exits non-zero; output prints keys and counts, not file contents.
- Detail: Reuse the call shapes S1 finding M6 expects if its probe exists; otherwise just the three calls. It never installs or edits anything.

### 4. Source reading and findings skeleton
- Role: builder-tests-docs
- After: 1, 2, 3
- Files: `docs/plans/M5S2-LimitsSpike.findings.md`
- Done when: the file has the header block, the table "Copy for F16.1, F16.2, F16.3, F18, F19" with a verdict column set to `not tested`, and one section each for P1 to P6, V1 to V4, W1 to W5, T1 to T4 and C1 to C3 (`grep -c "^## [PVWTC][0-9]*\." docs/plans/M5S2-LimitsSpike.findings.md` prints 21), each with Question, Command or action, Observed, Date, Verdict, Decision lines; W1 holds the code reading with file:line for each step listed in Decision 3 and a verdict from reading only; every P section lists the sources read (URL or path, date, version) and the answers to the Decision 1 questions that the sources give, or says "not found"; nothing claims a live result.
- Detail: Per section name the probe button or script that gives the evidence (`api.readScreen` for V1, `api.statusLog` for V3 and V4, `api.notify` for T1 to T4, `probe-orca.mjs` for C1 to C3, the live swap steps for W2 to W4). Copy each Decision 6 rule into the matching Decision line. Quote no source at length; mark unverified phrases.

### 5. Review
- Role: reviewer
- After: 4
- Files: none
- Done when: the reviewer reports that the five umbrella S2 items map to P, V, W, T and C, that no phrase in `phrases.json` or the findings lacks a source or sample, that the probes write nothing outside `os.tmpdir()`, that the manifest id differs from `conductor`, that no sample or finding has account data, that the findings name finding ids for F16.1, F16.2, F16.3, F18 and F19, and that `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty; any gap goes back.

## Acceptance

1. Tasks 1 to 4 are done as above and `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (checked by that command).
2. `node scripts/spike-limits/match-check.mjs --self-test` and `node scripts/spike-limits/probe-orca.mjs --dry-run` exit 0 and run no agent and no `orca` call (checked by the commands and the printed call list).
3. Owner, on the Mac with Orca running: the probe plugin is loaded and the live tests of Design "Live tests for the owner" are run; V1 to V4, W2 to W4, T1 to T4 and C1 to C3 each hold output, a date and a verdict (checked by reading the findings).
4. Every P finding holds sources with versions and dates; any phrase without a verified source or sample is marked `unverified`; P6 names the built-in list and the reset-parsing rule (checked by reading, and `node scripts/spike-limits/match-check.mjs` run against the saved samples prints no false match).
5. The probe plugin is unloaded, scratch workspaces and terminals are gone and no sample holds account data; the findings note the cleanup (checked by the owner and by the reviewer's scan for emails).
6. The findings table names, for F16.1, F16.2, F16.3, F18 and F19, the path each takes, using the Decision 6 rules, with a finding id cited per row, and the findings are merged by Dec 17 (checked by the file and its commit date).
7. Where a verdict is `does not work` or `works with limits`, the findings list the sentence of the M5 umbrella or the feature plan that changes (checked by reading).

## Gates

1. `node --check scripts/spike-limits/plugin/worker.mjs`, `node scripts/spike-limits/match-check.mjs --self-test` and `node scripts/spike-limits/probe-orca.mjs --dry-run` exit 0 and write or run nothing outside `os.tmpdir()` (proves: G1, G2, G5)
2. `grep -c "^## [PVWTC][0-9]*\." docs/plans/M5S2-LimitsSpike.findings.md` prints 21, with sections for P1 to P6 (phrases), V1 (screen), V2 (chat), V3 (status), W1 and W2 (swap), T1 (click), T2 (app closed) and C1 (skills list) present (proves: G1, G2, G3, G4, G5, G6)
3. `git diff --stat -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (proves: G6)
4. Owner on the Mac: the findings carry dated verdicts and output for V1 to V4, W2 to W4, T1 to T4 and C1 to C3, and P1 to P5 carry sources; the Copy table names the F16.1, F16.2, F16.3, F18 and F19 paths; the probe plugin is unloaded; delivered by Dec 17 for R4's Dec 18 (proves: G1, G2, G3, G4, G5, G6)

## Not in scope

1. Writing the matchers, `src/shared/limits.ts`, `src/worker/limits.ts` or `limits.json`: F16.1.
2. Building the swap, the `cause: "limit"` marker, chains, `agents`, `fallbacks`, `onLimit` or the schema commit: F16.2.
3. Any Settings screen, header chip, run-report or Activity text, and the role's "Fallback model": F16.3 (design restore: D5).
4. Capacity, quiet hours and stall watch: F17.1 and F17.2.
5. Building notifications, the quiet-hours deferral, the digest or the GitHub comment: F18.
6. Building the skills scan or warnings: F19.
7. Jev's "wait or switch" call (F22), Run command (F20) and UI testing evidence (F21): all M6.
8. Remote hosts, Windows and WSL, Telegram (v2), and deliberately causing a limit.
9. Editing the M5 umbrella, an M2 to M4 plan or another M5 feature plan.
