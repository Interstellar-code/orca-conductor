# M5 S2: Limits spike
Template: conductor-plan v1
Status: approved (Rohit, 2026-12-16)
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m5-build.team.json

## Goal

G1: R4 is answered per CLI: for Claude Code, Codex, Gemini, OpenCode and OMP, what each prints or reports when a usage limit is hit, whether and how it says when the limit resets, and which of those phrases are stable enough to match, each with a source (doc page, source file or a captured screen) and a date.
G2: It is known where the worker can see a limit: in a terminal member's screen (`adapter.readTerminal`), in a chat member's conversation (`orcaConversation`), and in Orca's status for a member that ends right after it started, with a verdict for each.
G3: It is known whether a member can be ended and a replacement started in the same worktree on another model, whether the open tasks reach the replacement through `agent-team`, and what the old member's agent does meanwhile, from code reading and one live test.
G4: It is known what `notifications.show` does on the Mac: whether a click opens anything, whether notifications reach the owner while Orca is closed, minimised or unfocused, and what the host does with long text and repeats.
G5: It is known what `orca skills installed` and `orca mcp list` return on the Mac and which agents each covers (S1 finding M6 was not run).
G6: `docs/plans/M5S2-LimitsSpike.findings.md` records each answer with evidence, a dated verdict and the decision it drives, and says for F16.1, F16.2, F16.3, F18 and F19 which path each takes.

## Overview

Roadmap context: S2, milestone M5 "Runs unattended". Part of [M5: Runs unattended](./M5-RunsUnattended.md): section 4 (S2), risk 1 (detection is guesswork, R4), risk 2 (the member swap), risk 5 (notifications while Orca is closed) and section 5.1 (S2 can start now).

Dependencies: S2 reads on-main code only. [M4S1-BoardSpike.md](./M4S1-BoardSpike.md) left finding M6 (the `orca skills` and `orca mcp` call shapes) `not run`, so item 5 is answered here. S2 follows the spike pattern of [M2S0-AutomationsSpike.md](./M2S0-AutomationsSpike.md) and M4S1: the team builds throwaway probes and a findings skeleton; every live run on the Mac is the owner's. Findings ids here use the prefixes P, V, W, T and C so they cannot be confused with S1's ids (B, F, M, N); a citation reads "S2 finding W2".

Unblocks: F16.1 (matchers and `limits.json`, reads P1 to P5 and V1 to V4), F16.2 (member swap, reads W1 to W5), F16.3 (limit messages list, reads P6), F18 (reads T1 to T4), F19 (reads C1 to C3). F16.1 may start before S2 ends with a built-in list marked "unverified" and takes the P findings as they land (umbrella 5.1).

Facts the spike starts from (main, Dec 2026):

- Terminal read: `OrcaAdapter.readTerminal(terminalId, maxLines = 400, strict = false)` (`src/worker/adapter.ts`) calls host `terminal.read` and, unless `strict`, returns `[]` for a chat handle and on any error. The manifest grants `terminal:read` and `notifications:show` (`orca-plugin.json`).
- Chat read: `orcaConversation(cli, orcaSessionId)` runs `orca agent read orca_session_id:<id> --limit 100` and keeps only `message` entries with role user or assistant, so tool output and errors are dropped (`src/worker/transcripts.ts`). The lead path in `src/worker/collab.ts` uses it.
- Status: the worker listens to `agent.status.changed`, records it with `adapter.noteStatus` and calls `onAgentStatus` (`src/worker/main.ts`). `AgentState` is `working | blocked | waiting | done` (`src/worker/adapter.ts`). `outcomeOf` maps `mainAgent.outcome` to completed, failed or canceled (`src/worker/collab.ts`); a failed member ends through `finishMember` with a "(stopped with an error)" post (`src/shared/collab.ts`).
- Member lifecycle: `dispatch` reuses an idle member of the role or launches one (title `ui`, then `ui 2` through `memberTitle`, `src/shared/collab.ts`) with `orca().launch` into the lead's workspace path (`src/worker/collab.ts`). `staff` starts a member for each role with a ready task and no live member and sends `teamKickoffPrompt`. `retireRole` marks the role's members retired, returns their `doing` tasks to `todo` and drops their file claims (`src/shared/collab.ts`); the lead's form-role move in `src/worker/collab.ts` calls it and then `advance`; the tool refuses a fixed role, and refuses the move while a member of the role is working or needs attention. Nothing in that move closes the retired member's terminal; a separate member close in the same file calls `closeTerminal`, only for an idle agent. `notReached` fails a member whose agent is gone and returns its tasks to the board.
- Models: `modelChoices` takes Orca's list first, then the CLI list for pi and omp, then `MODEL_SUGGESTIONS` for claude, codex and gemini (`src/worker/model-choices.ts`, `src/shared/team.ts`); `OrcaModels` runs `orca agent models --agent <id>` (`src/worker/orca-models.ts`). Orca's list is the source for what a fallback chain may offer.
- Notify: `adapter.notify(title, body)` calls host `notifications.show` with the body cut to 1000 characters and swallows every error; three callers exist (`finishPlanner` in `collab.ts`, `noteLaunchAdjustment` in `stage-runner.ts`, `notifyTeamProblem` in `main.ts`). Because errors are swallowed, today's code cannot tell the owner or the plugin whether a toast was shown.
- Skills and MCP (Orca 1.4.310 on the Mac, 2026-12-16): `orca skills installed --json` takes no agent argument and returns `{ skills: [{ id, name, description, providers[], sourceKind, sourceLabel }] }`; `providers` held only `claude`, `codex` and `agent-skills`. `orca mcp list --json` returned `{ servers: [] }`; `src/worker/capability-catalog.ts` reads `name` and `agentsOff[]` from each server.

Hidden, not faked: S2 draws no product screen and writes no product code. Probes live under `scripts/spike-limits/` (scripts and a throwaway plugin with its own id), outside `tsconfig.json`. This plan has no UI task, so `builder-ui` stays idle and no task needs a Screens line.

## Requirements

1. A throwaway plugin under `scripts/spike-limits/plugin/` has its own id (`conductor-spike-limits`), the capabilities `terminal:read`, `agent:read`, `workspace:read` and `notifications:show` only, a panel with one button per probe of Decisions 2 and 4, and a worker whose probe calls use the host directly and return the host's raw answer or error (not `adapter.notify`'s swallowed result). The owner loads it with `orca plugin dev load` and unloads it after the run.
2. A matcher check `scripts/spike-limits/match-check.mjs` reads captured screens from `scripts/spike-limits/samples/<agent>/*.txt` (written by the owner, each with a header line holding agent, CLI version, date and how it was captured) and candidate phrases from `scripts/spike-limits/phrases.json`, and prints for each sample which phrases matched, which reset text parsed, and which samples matched nothing. It reads no other file and makes no network call.
3. A capture note for the owner (in the findings skeleton) says exactly how to capture a limit screen without causing one: the owner does not burn credits on purpose; the sample is saved the next time a real limit appears, or comes from a public issue or doc quoted in the findings by reference, never pasted whole.
4. A probe script `scripts/spike-limits/probe-orca.mjs` runs the read-only `orca` calls of C1 to C3, with `--dry-run` that prints the calls and runs none, and records the output shape (keys and counts) and the `orca` version, not file contents or secrets.
5. The findings file has one section per finding id of Decision 1 to 5 (22), each with Question, Command or action, Observed (trimmed, no secrets, no account data), Date, Verdict (`works`, `works with limits`, `does not work`, `not tested` with a reason) and Decision, and a top table that names for F16.1, F16.2, F16.3, F18 and F19 the path each takes (Decision 6).
6. The spike changes no product behaviour: nothing under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`, and no new dependency.
7. The probes leave nothing behind: the throwaway plugin is unloaded, any scratch workspace the owner made is removed, and samples hold no account name, email or token (the owner scrubs them; K3).

## Decisions

1. R4 phrases. P1 Claude Code, P2 Codex, P3 Gemini, P4 OpenCode, P5 OMP; P6 is the synthesis (the built-in list F16.1 ships, the "also counts" rule, the owner-phrase format). Each P finding records the CLI version read and answers:
   - What does the CLI show at a plan or rate limit: one fixed sentence, several, or a template? Does it say when the limit resets (clock time, duration, date, or not; time zone)? Does it exit, stay at its prompt or retry? Is there a machine-readable signal (exit code, status field, JSON event)? How does a short rate limit (seconds) differ from a plan or credit limit (hours)? Does a context-window or overloaded message look the same and need excluding?
   - Claude Code: usage and rate-limit docs, changelog, `--help`, `--output-format`; does a limit appear in the transcript `claudeTranscript` reads (`src/worker/transcripts.ts`)?
   - Codex: public repository and docs: how limit errors render, and whether a reset time shows.
   - Gemini: public repository and docs: quota handling, above all whether it retries or switches model itself and so hides the limit.
   - OpenCode: public docs and source: how a provider's quota error renders (the text may be the provider's).
   - OMP: README and source (pi family, `model-choices.ts`): how it reports a provider limit; its own retry or fallback.
   - Sources are cited by URL or path and date; a phrase from a model's memory or a forum post is `unverified` (`verified: false`) and F16.1 ships it as such. No phrase is invented: every `phrases.json` entry has a `ref` (URL or sample path) or a `sample`.
   (applies to: 2, 4)
2. Where the worker can see a limit. V1: does a limit shown on a terminal member's screen come back in `readTerminal` (400-line window, scrolled-off text, redrawing full-screen UIs), per agent the owner can reach? V2: does a limit appear in a chat member's `orcaConversation` (message entries only) or only in entries it drops, and does `orca agent read` return those with a kind the worker could read? V3: what do `agent.status.changed` states and `mainAgent.outcome` say, over time, when a member hits a limit and when it fails right after start, so that "failed right after start, twice on the same model" can be counted from `onAgentStatus` alone (and how many seconds is "right after")? V4: how long after the limit appears does status change; is polling the screen on a status event enough or must the worker poll working members on a timer?
   (applies to: 1, 4)
3. The member swap. W1: code reading, file:line, of what ending a member and starting its replacement touches (`retireRole`, `staff`, `dispatch`, `notReached`, claims, `orchestra?.holds`, `abandon`) and which closes the old terminal. W2: live, does the form-role move, made after the member's turn was interrupted with its task still open (the tool refuses while it works), retire the old member and start `<role> 2` on another model in the same worktree, and how long does it take? W3: does the replacement get the open tasks and board through `agent-team` and `teamKickoffPrompt` without the lead, with the old claims released? W4: what does the old agent do after retirement (running, editing, writing to the board) and does `adapter.closeTerminal` stop it cleanly? W5: can a lead and a delegation-mode member restart on another model, and what record survives (lead session, run id)? Code reading plus: does `adapter.launch` accept a model that differs from the team's (`dispatch`)?
   (applies to: 4)
4. Notifications. T1: does clicking a `notifications.show` toast open anything (app, workspace, plugin panel), and does the call take an option for it (try fields; check `window.orca` typings)? T2: does the toast reach the owner with Orca in the background, minimised, closed or Mac Focus on, and is a missed toast kept? T3: what does the host return or throw for an empty title, a body over 1000 characters and ten calls in a second; are duplicates merged or stacked? T4: does a toast show while Orca is focused, and is there a sound, so "During quiet hours" means what it says?
   (applies to: 1, 4)
5. Skills and MCP lists. C1: the output of `orca skills installed` on the Mac (shape: keys, one row's fields, whether it names an agent per skill, counts), checked against the shape in the Overview. C2: the same for `orca mcp list`, with at least one server configured. C3: whether each agent's skills and MCP servers are visible per agent, and which agents (Claude, Codex, Gemini, OpenCode, OMP) the commands cover, because the Skills table has an "agents that can use it" column. The question for skills is which agents each `providers` value stands for: above all, which of them read the shared `agent-skills` folder.
   (applies to: 3)
6. Decision rules. Each rule says what a verdict changes downstream; the findings copy the matching rule into their Decision line.
   - P1 to P5: a fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.
   - P6: the list and format are what F16.1 stores in `src/shared/limits.ts` and F16.3 edits.
   - V1, V2: if the screen (V1) or a chat's last assistant entry (V2) shows the limit, F16.1 matches there after each status event; if not, it relies on V3 and says so (chats: "detected by start failure").
   - V3, V4: a distinct state or outcome is read first, text only names model and reset; with none, "twice on the same model" is the only signal, its window fixed from V3's seconds. A delay in V4 means F16.1 polls working members silent for a set time on the engine tick.
   - W1 to W3: if W2 and W3 work, F16.2 builds the swap as retire plus `staff` with `cause: "limit"`, no new tool; if W3 fails it adds the hand-over; if W2 fails the umbrella fallback applies (end the member, tasks open, the lead reassigns; risk 2).
   - W4: if the retired agent keeps running, F16.2 closes its terminal before staffing (a step in `collab.ts`); if unsafe, it waits for idle.
   - W5: if a lead restarts only by a new session, F16.2 records old and new session ids on the run (umbrella 5.2 Gaps 2 and 3).
   - T1, T2: a click that opens nothing means F18's toast says where to look ("Approvals") and promises no deep link; otherwise F18 plans the target as a Q. Toasts lost while Orca is closed or in Focus go in F18's Not in scope with no delivery promise (digest and Approvals stay the record); if Orca keeps them, F18 says "kept until you open Orca".
   - T3, T4: the measured length, rate, duplicates and sound become F18's batching rule: one toast per event cut to the measured length, a batch line above the measured rate.
   - C1 to C3: per-agent answers go into F19's table as is; Claude-only answers make other columns "not scanned"; an absent or failing command makes F19 plan a file scan Q (blocks: none) and hide its worker side until answered.
   (applies to: 4)
7. No deadline (Rohit, 2026-12-16): quality decides when the spike is done, and no date applies. P1 to P5 reading is not blocked by the probes. A P finding with no live sample when the other findings are complete is delivered as `works with limits` (source only, `unverified` phrases).
   (applies to: 1)
8. Not a model test. The spike never calls a model on purpose to exhaust credit, never uses another person's account, and never reads the owner's CLI config or transcripts beyond the sample header and a scrubbed screen.
   (applies to: 1, 2)

## Design

### Questions per source (applies to: 2)

`phrases.json` holds, per agent, an array of `LimitMatcher` entries as F16.1 defines them: `{ id, text, pattern, reset, cliVersions, verified, ref, sample }`, where `text` is a short phrase, `pattern` the matcher candidate (a regex source), `reset` the reset format (clock time, duration, date or none), `cliVersions` the versions it was read at, `ref` the URL or sample path, and `sample` the documented text of an unverified entry (a phrase with no captured sample is kept, marked `verified: false`, not dropped). Each entry also records the source date. `match-check.mjs` loads it, runs every regex against each sample (case-insensitive, whole screen joined with newlines), and reports matches per sample, the first reset text it can parse (a clock time, a duration or a date; the format name goes in `reset`), and false-match checks against samples labelled `normal` (a screen without a limit) so the list is tested for false positives, not only hits. The script is pure: input files in, a table out.

### Probe plugin (applies to: 1)

The throwaway worker registers `api.readScreen(terminalId)` (host `terminal.read`, raw lines and the call time), `api.readChat(sessionId)` (the same `orca agent read` call as `orcaConversation`, returning all entries with their kinds), `api.statusLog` (records every `agent.status.changed` payload with a timestamp, for V3 and V4), `api.notify(title, body)` (host `notifications.show` raw), `api.notifyBurst` and `api.hostMethods`. The panel has a button for each and a results table. It mirrors the adapter calls (`readTerminal`, `notify`) but never swallows an error.

### Live tests for the owner (applies to: 1)

All on the Mac, in Orca, with the owner's own logins, and none needs a real limit except the opportunistic captures:

1. Load the probe plugin (`orca plugin dev load scripts/spike-limits/plugin`). Start one terminal member of each agent in a scratch workspace and keep the status log running.
2. V1, V3, V4: in a scratch terminal, print a harmless fake limit line (an `echo` of a candidate phrase) and read it back with `readScreen`, to prove the read path and the 400-line window; then, whenever a real limit hits during the spike, save the screen with the capture note, write the status log slice beside it, and scrub it. A real limit also tells V3 what Orca's state and outcome were.
3. V2: do the same in a chat member (the nearest safe equivalent is a chat whose last assistant message carries the candidate phrase; the owner says whether a real limit message is an assistant message or another entry).
4. W2 to W4: in a scratch repo, run a small team run whose team has two candidates on different models and no fixed `ui` role; the lead forms `ui` on the cheap one and gives it two tasks. Mid-task, try the form-role move once and record the refusal; then interrupt the member's turn, check that its task is still open, and move the role to the other candidate; record the new member's title, the time to first activity, what the old terminal does, whether the claimed files are released and whether the second member got the open task without the lead typing anything. Close the old terminal by hand once to see W4's clean-stop behaviour.
5. T1 to T4: press the panel's notify buttons with Orca focused, then in the background, then minimised, then after quitting Orca (the worker is gone, so for T2 the owner schedules nothing: the owner fires a toast and quits Orca at once, then looks at the Mac's notification centre and reopens Orca); with Focus mode on, once. Note the click result each time.
6. C1 to C3: add one harmless MCP server in Orca's settings, run `node scripts/spike-limits/probe-orca.mjs --yes` (read-only `orca` calls), paste the shapes, then remove the server.
7. Unload the plugin, remove the scratch workspaces and any sample that has account data.

### Findings file (applies to: 4)

The findings file opens with a header block (dates, `orca --version`, CLI versions) and the table "Copy for F16.1, F16.2, F16.3, F18, F19", then 22 sections `## P1.` to `## C3.`. The F16.1 row names which of V1 to V4 each member surface uses; F16.2 says "retire plus staff" or the fallback; F18 gives the toast rules; F19 says per agent covered or not.

### Where it hands over (applies to: 4)

F16.1 reads P1 to P6 and V1 to V4; F16.2 W1 to W5 and P6; F16.3 P6; F18 T1 to T4; F19 C1 to C3. S2 edits no M5 feature plan: when a finding changes one, the findings list the sentence and the plan's own EGM round applies it.

## Constraints

1. Spike only: no change under `src/`, `dist/`, `package.json`, `package-lock.json`, `orca-plugin.json`, `build.mjs`, `docs/designs/` or `.conductor/`. Code lives under `scripts/spike-limits/`, which `tsconfig.json` does not include.
2. Live Orca, `orca plugin dev load`, any CLI login and every real limit capture are the owner's, on the Mac. The team does not load a plugin, start an agent CLI, push or open a PR.
3. Findings and samples contain no secrets, account names, emails or tokens; samples are scrubbed by the owner and the matcher reads only `samples/` and `phrases.json`.
4. Follow `AGENTS.md`: two-space indentation, double quotes, semicolons; Node 22.12+; no Bun. Mac only.
5. Public sources are cited, not copied: a phrase in `phrases.json` is a short matcher candidate with its source, and the findings summarize docs rather than quote them at length.
6. No UI task, harness or Playwright work.
7. `<base>` in a command is the base branch named in the run request.

## Risks

none
<!-- K1 — a limit phrase is taken from memory or a forum and ships as if verified, so detection matches nothing or something else — level 3 — guard: every phrases.json entry has a source and version or a sample, a `verified` flag, and the unverified ones show as such in F16.3; Requirement 2 and Decision 1 — task 2 -->
<!-- K2 — the matcher is tuned to samples and then matches ordinary output (a user prompt about "rate limits", a log line) — level 3 — guard: `match-check.mjs` also runs `normal` samples and the findings list any false match; F16.1 must restrict matching to the last lines of the member's screen or to its last assistant entry — task 2 -->
<!-- K3 — a sample screen or status log carries an account name, email or token into the repo — level 3 — guard: the capture note says to scrub before saving, `match-check.mjs` refuses a sample whose text matches an email pattern, and the reviewer checks the findings for account data — task 2 -->
<!-- K4 — the live swap test (W2) leaves a running agent editing a scratch repo, or a real repo, after retirement — level 2 — guard: scratch repo only, the owner closes the old terminal at the end of W4 and the cleanup list lists both terminals — task 1 -->
<!-- K5 — the notification probe is mistaken for a Conductor notification, or leaves the plugin loaded — level 2 — guard: its own plugin id and title text "Spike", the worker prints the unload command at exit and Acceptance 5 checks it — task 1 -->
<!-- K6 — a CLI never hits a limit during the test window, so R4 has no live sample — level 3 — guard: Decision 7 delivers source-only findings as `works with limits` and F16.1 ships those phrases as unverified; samples arrive later as updates to the findings — task 3 -->

## Open Questions

none
<!-- Q1 — May the owner fake a limit line with `echo` for V1 and V2, instead of waiting for a real limit? — blocks: none — pick: yes; it proves the read path and window size, and the real captures only refine the phrase list -->
<!-- Q2 — Should the team read public sources itself when it has network access, or leave P1 to P5 to the owner? — blocks: none — pick: the team reads public sources and fills the source-reading part of each P finding as `works with limits`; the owner adds only live samples, because the reading needs no login and the owner's time is for the Mac tests -->
<!-- Q3 — Should W2 use a real project run? — blocks: none — pick: no, a scratch repo with a two-task throwaway team, because a swap mid-task is the thing under test and a bad swap in a real run would cost work -->
<!-- Q4 — Does S1 finding M6 answer C1 and C2? — blocks: none — pick: no, it was not run; S2 records the shapes and the per-agent coverage C3 -->

## Tasks

### 1. Throwaway probe plugin
- Role: builder-core
- After: none
- Files: `scripts/spike-limits/plugin/orca-plugin.json`, `scripts/spike-limits/plugin/worker.mjs`, `scripts/spike-limits/plugin/panel.html`
- Done when: `node --check scripts/spike-limits/plugin/worker.mjs` exits 0; the manifest parses, has id `conductor-spike-limits`, only the capabilities of Requirement 1 and one panel; the worker registers `api.readScreen`, `api.readChat`, `api.statusLog`, `api.notify`, `api.notifyBurst`, `api.hostMethods`; at exit it prints the cleanup list (the unload command, scratch terminals); `git diff --stat <base>...HEAD -- src dist package.json orca-plugin.json build.mjs` is empty.
- Detail: Mirror `adapter.readTerminal` and `adapter.notify` but return the raw answer or error. `api.readChat` returns every entry with its `kind`, not only messages. `statusLog` keeps timestamps from the `agent.status.changed` event. Write nothing outside `os.tmpdir()`; never touch `~/.orca-conductor/`.

### 2. Matcher check and phrase list skeleton
- Role: builder-core
- After: none
- Files: `scripts/spike-limits/match-check.mjs`, `scripts/spike-limits/phrases.json`, `scripts/spike-limits/samples/README.md`
- Done when: `node scripts/spike-limits/match-check.mjs --self-test` exits 0 using two synthetic samples under a temp folder it creates and deletes; the script refuses a sample containing an email pattern, prints false matches against `normal` samples, and reads only `samples/` and `phrases.json`; `phrases.json` has an array per agent (claude, codex, gemini, opencode, omp), empty, with the `LimitMatcher` entry fields of Design "Questions per source"; `samples/README.md` holds the capture note of Requirement 3 and the scrub rule.
- Detail: Entries are added by the findings task from sources, none here. Keep the script under 150 lines; pure functions, no network.

### 3. Orca read-only probe
- Role: builder-core
- After: 1
- Files: `scripts/spike-limits/probe-orca.mjs`
- Done when: `node scripts/spike-limits/probe-orca.mjs --dry-run` prints the `orca skills installed`, `orca mcp list` and `orca --version` calls and runs none, and exits 0; without `--yes` the real run exits non-zero; output prints keys and counts, not file contents.
- Detail: Just the three calls, with `--json` on the two lists. It never installs or edits anything.

### 4. Source reading and findings skeleton
- Role: builder-tests-docs
- After: 1, 2, 3
- Files: `docs/plans/M5S2-LimitsSpike.findings.md`, `scripts/spike-limits/phrases.json`
- Done when: the file has the header block, the table "Copy for F16.1, F16.2, F16.3, F18, F19" with a verdict column set to `not tested`, and one section each for P1 to P6, V1 to V4, W1 to W5, T1 to T4 and C1 to C3 (`grep -c "^## [PVWTC][0-9]*\." docs/plans/M5S2-LimitsSpike.findings.md` prints 22), each with Question, Command or action, Observed, Date, Verdict, Decision lines; W1 holds the code reading with file:line for each step listed in Decision 3 and a verdict from reading only; every P section lists the sources read (URL or path, date, version) and the answers to the Decision 1 questions that the sources give, or says "not found"; nothing claims a live result.
- Detail: Per section name the evidence source (`api.readScreen` V1, `api.statusLog` V3 and V4, `api.notify` T1 to T4, `probe-orca.mjs` C1 to C3, live swap steps W2 to W4). Copy each Decision 6 rule into its Decision line. Quote no source at length; mark unverified phrases.

### 5. Review
- Role: reviewer
- After: 4
- Files: none
- Done when: the reviewer reports that the five umbrella S2 items map to P, V, W, T and C, that no phrase in `phrases.json` or the findings lacks a source or sample, that the probes write nothing outside `os.tmpdir()`, that the manifest id differs from `conductor`, that no sample or finding has account data, that the findings name finding ids for F16.1, F16.2, F16.3, F18 and F19, and that `git diff --stat <base>...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty; any gap goes back.

## Acceptance

1. Tasks 1 to 4 are done as above and `git diff --stat <base>...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (checked by that command).
2. `node scripts/spike-limits/match-check.mjs --self-test` and `node scripts/spike-limits/probe-orca.mjs --dry-run` exit 0 and run no agent and no `orca` call (checked by the commands and the printed call list).
3. Owner, on the Mac with Orca running: the probe plugin is loaded and the live tests of Design "Live tests for the owner" are run; V1 to V4, W2 to W4, T1 to T4 and C1 to C3 each hold output, a date and a verdict (checked by reading the findings).
4. Every P finding holds sources with versions and dates; any phrase without a verified source or sample is marked `unverified`; P6 names the built-in list and the reset-parsing rule (checked by reading, and `node scripts/spike-limits/match-check.mjs` run against the saved samples prints no false match).
5. The probe plugin is unloaded, scratch workspaces and terminals are gone and no sample holds account data; the findings note the cleanup (checked by the owner and by the reviewer's scan for emails).
6. The findings table names, for F16.1, F16.2, F16.3, F18 and F19, the path each takes, using the Decision 6 rules, with a finding id cited per row, and the findings are merged (checked by the file and its commit date).
7. Where a verdict is `does not work` or `works with limits`, the findings list the sentence of the M5 umbrella or the feature plan that changes (checked by reading).

## Gates

1. `node --check scripts/spike-limits/plugin/worker.mjs`, `node scripts/spike-limits/match-check.mjs --self-test` and `node scripts/spike-limits/probe-orca.mjs --dry-run` exit 0 and write or run nothing outside `os.tmpdir()` (proves: G1, G2, G5)
2. `grep -c "^## [PVWTC][0-9]*\." docs/plans/M5S2-LimitsSpike.findings.md` prints 22, with sections for P1 to P6 (phrases), V1 (screen), V2 (chat), V3 (status), W1 and W2 (swap), T1 (click), T2 (app closed) and C1 (skills list) present (proves: G1, G2, G3, G4, G5, G6)
3. `git diff --stat <base>...HEAD -- src dist package.json package-lock.json orca-plugin.json build.mjs docs/designs .conductor` is empty (proves: G6)
4. Owner on the Mac: the findings carry dated verdicts and output for V1 to V4, W2 to W4, T1 to T4 and C1 to C3, and P1 to P5 carry sources; the Copy table names the F16.1, F16.2, F16.3, F18 and F19 paths; the probe plugin is unloaded (proves: G1, G2, G3, G4, G5, G6)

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
