# M5 S2: Limits spike findings

- Source reading date: 2026-12-16. Live probe date: not tested; owner runs it on the Mac.
- Orca version: not tested. CLI versions: see P1–P5; owner records installed versions with captures. No agent CLI was started for this spike.
- Scope: source observations are not live Orca results. Owner records trimmed output, dates and verdicts below, without account names, email addresses, tokens or other secrets.

## Copy for F16.1, F16.2, F16.3, F18, F19

| Feature | Path and evidence | Verdict |
| --- | --- | --- |
| F16.1 | P1–P6; terminal V1 and chat V2 visibility, status V3 and delay V4 await owner tests; choose event reads, start-failure fallback and timer only after those findings. | not tested |
| F16.2 | W1–W5, P6: retire plus staff if W2 and W3 work; otherwise hand-over or umbrella fallback. | not tested |
| F16.3 | P6: built-in and owner phrase list, unknown reset and no-known-phrase states. | not tested |
| F18 | T1–T4: click/delivery, length, rate and sound determine toast wording and batching. | not tested |
| F19 | C1–C3: agent coverage remains untested for Claude, Codex, Gemini, OpenCode and OMP; preserve unscanned columns or file-scan question as the evidence requires. | not tested |

### Capture and cleanup

Never burn credits to force a limit. When a real limit occurs during normal work, save only a scrubbed screen as `scripts/spike-limits/samples/<agent>/<name>.txt`, with the first line `agent: <agent> | cli: <version> | date: <YYYY-MM-DD> | capture: live-limit | kind: limit`. Alternatively cite a public issue or document here and save only the short relevant excerpt, never the whole source; use `capture: public-issue <url>` or `capture: doc <url>`. Remove account names, emails, tokens and other secrets before saving. Include a scrubbed normal screen with `kind: normal` to check false matches. Run `node scripts/spike-limits/match-check.mjs`; inspect each match and unmatched sample. The email guard is not a substitute for scrubbing. Record a scrubbed status-log slice separately in this document, not in the sample folder.

Owner cleanup, not yet performed: unload with `orca plugin dev unload scripts/spike-limits/plugin`; close both scratch terminals, remove scratch workspaces and any temporary MCP server, and inspect every sample for account data. Record the date and result here after doing so.

## P1. Claude Code

- **Question:** Limit output, reset format/time zone, exit or retry, machine signal, short versus plan limits, context/overload exclusions, transcript visibility?
- **Command or action:** Read [error reference](https://code.claude.com/docs/en/errors.md), [interactive mode](https://code.claude.com/docs/en/interactive-mode.md), [status line](https://code.claude.com/docs/en/statusline.md), [CLI reference](https://code.claude.com/docs/en/cli-reference.md), and `src/worker/transcripts.ts:25`; 2026-12-16. Docs are unversioned; interactive reset continuation is documented for v2.1.234 and later. No CLI was run.
- **Observed:** Error reference lists distinct session, weekly, Opus and Sonnet limit messages; the first two are unverified source-only matcher candidates in `phrases.json`. Interactive documentation describes reset clock times and eligible interactive subscription sessions continuing automatically, with exclusions for background, print and teammate sessions; reset time zone is not established. Status-line JSON documents five-hour and seven-day reset epoch fields, not an established Orca event. The CLI reference documents print-mode `--output-format` values `text`, `json`, and `stream-json`; it warns `--help` is incomplete. Transient 429/overload and context-window errors are distinct; `/usage` display throttling does not itself mean work is limited. `claudeTranscript` retains non-meta user/assistant text only; whether a real limit is stored in that form is not found. Limit-specific exit code, complete short-vs-long rendering and changelog coverage are not established; no live sample.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — source only, no live sample. Umbrella §4 F16.1 sentence to qualify: "Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count 'failed right after start, twice on the same model'."
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P2. Codex

- **Question:** Limit rendering, reset format/time zone, exit or retry, machine signal, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [Codex pricing](https://learn.chatgpt.com/docs/pricing.md) and [protocol error source](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/error.rs) on 2026-12-16; docs and upstream main are unversioned. No login or live CLI.
- **Observed:** Account usage and reset are shown in the dashboard and `/status`; five-hour and weekly windows depend on plan. Protocol source has multiple usage-limit templates beginning `You’ve hit your usage limit`, with optional reset timestamp converted to local time; this is an unverified candidate, not a live capture. Internal `UsageLimitReached` carries an optional UTC reset and is not retried by its retry policy; transient `RateLimitExceeded` is separate. Context window and server overload have separate errors. API-key quota and spend errors differ. User-visible exit code and exact treatment of every short throttle were not established.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — source only, no live sample. Umbrella §4 F16.1 sentence to qualify: "Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count 'failed right after start, twice on the same model'."
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P3. Gemini CLI

- **Question:** Limit output, reset format/time zone, exit or retry, machine signal, short versus plan limits, context/overload exclusions and automatic fallback?
- **Command or action:** Read [quota documentation](https://geminicli.com/docs/resources/quota-and-pricing/), [routing documentation](https://geminicli.com/docs/cli/model-routing/) and [headless mode](https://geminicli.com/docs/cli/headless/) on 2026-12-16; CLI version not specified by pages.
- **Observed:** Daily and per-minute limits depend on authentication and plan; no universal reset time or time zone found. Routing documents fallback after quota or server errors, normally requesting approval; internal utility calls can silently use another model. Headless JSON has an optional error and general/API failure exit 1, not a documented quota-specific exit code. Exact limit sentence, plan-versus-short error text, context distinction and overload exclusion not found. No captured screen.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — source only, no live sample. Umbrella §4 F16.1 sentence to qualify: "Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count 'failed right after start, twice on the same model'."
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P4. OpenCode

- **Question:** Provider quota rendering, resets, exit/retry, machine signals, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [OpenCode Go](https://opencode.ai/docs/console/go.md) and [providers](https://opencode.ai/docs/providers.md) on 2026-12-16; CLI version not specified by pages.
- **Observed:** Go describes service-specific five-hour, weekly and billing-cycle limits, with weekly reset Monday 00:00 UTC; those are not universal provider limits. Go can use enabled balance or free models after a limit. Provider docs describe retrying timeouts, not necessarily quota errors. Fixed rendered quota phrase, CLI exit, general structured quota signal, provider reset representation and context/overload distinctions not found. No captured screen.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — source only, no live sample. Umbrella §4 F16.1 sentence to qualify: "Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count 'failed right after start, twice on the same model'."
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P5. OMP

- **Question:** Provider-limit output, reset, retry/fallback, machine signals, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [OMP README](https://github.com/can1357/oh-my-pi), [rate-limit classifier](https://github.com/can1357/oh-my-pi/blob/main/packages/ai/src/error/rate-limit.ts), [quota status](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/modes/interactive/status-quota.ts), and `src/worker/model-choices.ts:1`, on 2026-12-16; upstream main is not a pinned CLI release.
- **Observed:** OMP is a Pi fork supporting many providers, not a single provider message. Its classifier distinguishes quota exhaustion, transient rate limits, concurrency, capacity and server errors, with different internal backoffs; structured Google error details and retry hints can affect classification. Its status code can hold provider-supplied `resetsAt` for five-hour, daily, weekly and monthly windows; availability and display depend on provider. The project's model choices use Orca's list first, then OMP/Pi CLI lists, not a runtime fallback guarantee. Stable universal terminal phrase, reset time zone, exit code, actual retry/fallback behavior per provider and context exclusion on screen were not established. No live sample.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — source only, no live sample. Umbrella §4 F16.1 sentence to qualify: "Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count 'failed right after start, twice on the same model'."
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P6. Synthesis

- **Question:** What built-in candidates, owner format, reset parser and additional signal should F16 use?
- **Command or action:** Compare P1–P5 with `scripts/spike-limits/phrases.json` and `scripts/spike-limits/samples/README.md`.
- **Observed:** Built-in candidates: Claude session and weekly limit and Codex usage limit, all `unverified` without a captured screen; Gemini, OpenCode and OMP currently have none. Sources and versions are P1–P5. The check recognizes numeric clock times, durations in seconds through days, ISO dates and month-name dates; unknown formats remain unknown and an absolute time without date/time zone must not be assumed unambiguous. Candidate/owner format: `id`, `text`, regex `pattern`, `reset` (`clock-time`, `duration`, `date`, `none`), `cliVersions`, `verified`, `ref`, `sourceDate`, `sample`; owner phrases must not be treated as verified without evidence. Also counts: failed right after start, twice on the same model; V3 must establish its time window.
- **Date:** 2026-12-16.
- **Verdict:** not tested — source synthesis and owner samples pending.
- **Decision:** The list and format are what F16.1 stores in `src/shared/limits.ts` and F16.3 edits.

## V1. Terminal screen

- **Question:** Are limits returned in the 400-line window, including scrolled-off and full-screen redraw cases, per agent?
- **Command or action:** Owner uses `api.readScreen` with harmless echoed candidate, checks window and later a real capture.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** If the screen (V1) or a chat's last assistant entry (V2) shows the limit, F16.1 matches there after each status event; if not, it relies on V3 and says so (chats: "detected by start failure").

## V2. Chat conversation

- **Question:** Is the limit an assistant message retained by `orcaConversation`, or another entry dropped by it but returned by `orca agent read`?
- **Command or action:** Owner uses `api.readChat` and compares entry kinds with `src/worker/transcripts.ts`; use a harmless assistant message first.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** If the screen (V1) or a chat's last assistant entry (V2) shows the limit, F16.1 matches there after each status event; if not, it relies on V3 and says so (chats: "detected by start failure").

## V3. Status and early failure

- **Question:** What status and outcome sequence identifies a limit or two immediate failures on one model, and what is the early-failure window in seconds?
- **Command or action:** Owner records `api.statusLog` timestamps and raw status/outcome over both scenarios.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** A distinct state or outcome is read first, text only names model and reset; with none, "twice on the same model" is the only signal, its window fixed from V3's seconds. A delay in V4 means F16.1 polls working members silent for a set time on the engine tick.

## V4. Status delay

- **Question:** How long between visible limit and status change, and are status-event reads enough?
- **Command or action:** Owner compares `api.readScreen` capture time with `api.statusLog` event timestamps.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** A distinct state or outcome is read first, text only names model and reset; with none, "twice on the same model" is the only signal, its window fixed from V3's seconds. A delay in V4 means F16.1 polls working members silent for a set time on the engine tick.

## W1. Swap code path

- **Question:** What do role retirement, staffing and dispatch change; what closes the old terminal?
- **Command or action:** Read `retireRole`, `staff`, `dispatch`, `notReached`, claims, `orchestra?.holds`, `abandon` and terminal close call sites.
- **Observed:** `src/worker/collab.ts:1750` rejects fixed roles and moves while working/attention; on a runtime change it persists the candidate, calls `retireRole` and `advance` (`:1797`). `src/shared/collab.ts:1105` marks members retired, reopens their doing tasks and removes claims. `unstaffedRoles` (`src/shared/collab.ts:1092`) and `staff` (`src/worker/collab.ts:932`) select ready work and use `teamKickoffPrompt`; `dispatch` (`src/worker/collab.ts:350`) reuses only a same-runtime idle member or launches in the lead's path with the selected model and numbered title. Failed delivery reaches `notReached` (`src/worker/collab.ts:1244`), which distinguishes a live busy member from a gone member and failed finish; claims and assignments are handled in `src/shared/collab.ts:514` and `:981`. For orchestration, `orchestra?.holds` and `abandon` are handled at `src/worker/collab.ts:1271` and `src/worker/orchestra.ts:210`; the distinct `closeMemberTab` path (`src/worker/collab.ts:1004`) checks idleness, stops a held dispatch, then calls `closeTerminal`. The role move itself does not call that close path. This is code reading, not a live swap.
- **Date:** 2026-12-16.
- **Verdict:** works — code-reading path identified; W2–W4 live behavior remains untested.
- **Decision:** If W2 and W3 work, F16.2 builds the swap as retire plus `staff` with `cause: "limit"`, no new tool; if W3 fails it adds the hand-over; if W2 fails the umbrella fallback applies (end the member, tasks open, the lead reassigns; risk 2).

## W2. Live role move

- **Question:** After interruption with the task open, does the role move start `<role> 2` on another model in the same worktree, and how long does it take?
- **Command or action:** Owner uses a scratch repo, two-model team and two tasks; attempt move while working, record refusal, interrupt, move and time first activity.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live swap required.
- **Decision:** If W2 and W3 work, F16.2 builds the swap as retire plus `staff` with `cause: "limit"`, no new tool; if W3 fails it adds the hand-over; if W2 fails the umbrella fallback applies (end the member, tasks open, the lead reassigns; risk 2).

## W3. Open tasks and claims

- **Question:** Does the replacement receive open tasks through `agent-team` and `teamKickoffPrompt` without lead intervention, and are old claims released?
- **Command or action:** Owner inspects the live W2 board, claims and replacement kickoff.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live swap required.
- **Decision:** If W2 and W3 work, F16.2 builds the swap as retire plus `staff` with `cause: "limit"`, no new tool; if W3 fails it adds the hand-over; if W2 fails the umbrella fallback applies (end the member, tasks open, the lead reassigns; risk 2).

## W4. Retired agent

- **Question:** Does the retired agent keep running, editing or writing to the board, and does closing its terminal stop it cleanly?
- **Command or action:** Owner observes W2's old terminal in the scratch workspace and closes it by hand.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live swap required.
- **Decision:** If the retired agent keeps running, F16.2 closes its terminal before staffing (a step in `collab.ts`); if unsafe, it waits for idle.

## W5. Lead and delegation restart

- **Question:** Can lead and delegation member restart on another model, and which run/session records survive? Does dispatch accept a model different from the team's?
- **Command or action:** Read launch, dispatch and stage-runner code; live confirmation belongs to owner.
- **Observed:** `src/worker/collab.ts:350` passes the resolved candidate's model to `orca().launch` (`:390`), rather than requiring the original role's model. `src/worker/model-choices.ts:1` is model-list precedence, not evidence of a lead restart. The observed role flow does not establish that lead and delegation restarts persist old and new session IDs; live behavior and record survival remain unknown.
- **Date:** 2026-12-16.
- **Verdict:** not tested — live restart not performed.
- **Decision:** If a lead restarts only by a new session, F16.2 records old and new session ids on the run (umbrella 5.2 Gaps 2 and 3).

## T1. Notification click

- **Question:** Does a toast click open the app, workspace or panel, and is a click target option accepted?
- **Command or action:** Owner uses `api.notify` and `api.hostMethods`, tries the workspace field and clicks the toast. Static host contract read in Orca source `docs/reference/plugin-host-api.md` at revision e65e2eb2a0ef6d27caf1920312e54a8baf9ab30d on 2026-12-16: `notifications.show` schema is documented with `title` and `body` only. This does not establish click behavior.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** A click that opens nothing means F18's toast says where to look ("Approvals") and promises no deep link; otherwise F18 plans the target as a Q. Toasts lost while Orca is closed or in Focus go in F18's Not in scope with no delivery promise (digest and Approvals stay the record); if Orca keeps them, F18 says "kept until you open Orca".

## T2. Notification delivery

- **Question:** What happens backgrounded, minimised, closed or in Focus, and are missed notifications kept?
- **Command or action:** Owner uses `api.notify` in each state; for closed, sends immediately then quits, checks Notification Centre and reopens.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** A click that opens nothing means F18's toast says where to look ("Approvals") and promises no deep link; otherwise F18 plans the target as a Q. Toasts lost while Orca is closed or in Focus go in F18's Not in scope with no delivery promise (digest and Approvals stay the record); if Orca keeps them, F18 says "kept until you open Orca".

## T3. Notification limits

- **Question:** What happens to empty titles, bodies over 1000 characters and ten rapid repeated calls?
- **Command or action:** Owner uses `api.notify` and `api.notifyBurst`, recording raw return/error, displayed length and duplicate handling.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** The measured length, rate, duplicates and sound become F18's batching rule: one toast per event cut to the measured length, a batch line above the measured rate.

## T4. Focus and sound

- **Question:** Does a toast appear and make a sound while Orca is focused?
- **Command or action:** Owner uses `api.notify` with Orca focused and records visual and sound behavior.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** The measured length, rate, duplicates and sound become F18's batching rule: one toast per event cut to the measured length, a batch line above the measured rate.

## C1. Skills list

- **Question:** What are the keys, row fields, agent indicators and counts; do they match the plan Overview?
- **Command or action:** Owner runs `node scripts/spike-limits/probe-orca.mjs --yes` and records only shape and counts.
- **Observed:** No live output recorded by this spike.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** Per-agent answers go into F19's table as is; Claude-only answers make other columns "not scanned"; an absent or failing command makes F19 plan a file scan Q (blocks: none) and hide its worker side until answered.

## C2. MCP list

- **Question:** What are the keys, row fields, agent indicators and counts with at least one server configured?
- **Command or action:** Owner temporarily configures one harmless server, runs `probe-orca.mjs --yes`, records shape and counts, then removes it.
- **Observed:** No live output recorded by this spike.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe required.
- **Decision:** Per-agent answers go into F19's table as is; Claude-only answers make other columns "not scanned"; an absent or failing command makes F19 plan a file scan Q (blocks: none) and hide its worker side until answered.

## C3. Per-agent coverage

- **Question:** Which of Claude, Codex, Gemini, OpenCode and OMP can use each skills provider, especially `agent-skills`, and each MCP server?
- **Command or action:** Owner runs `probe-orca.mjs --yes`; compare returned provider and `agentsOff` counts with each agent's documented behavior. Absence is not proof of shared-folder use.
- **Observed:** No live output recorded by this spike.
- **Date:** not tested.
- **Verdict:** not tested — owner live probe and provider mapping required.
- **Decision:** Per-agent answers go into F19's table as is; Claude-only answers make other columns "not scanned"; an absent or failing command makes F19 plan a file scan Q (blocks: none) and hide its worker side until answered.
