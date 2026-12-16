# M5 S2: Limits spike findings

- Source reading date: 2026-12-16. V1–V4 live probes: 2026-12-16; W and T probes still open.
- Live probes: 2026-12-16 on the Mac, synthetic text and unknown model ids only. Versions: 1.4.310; 2.1.347 (Claude Code); codex-cli 0.177.4; omp/19.7.0.
- Scope: source observations are not live Orca results. Owner records trimmed output, dates and verdicts below, without account names, email addresses, tokens or other secrets.

## Copy for F16.1, F16.2, F16.3, F18, F19

| Feature | Path and evidence | Verdict |
| --- | --- | --- |
| F16.1 | V1–V4: terminals through the CLI screen read (OMP is blank through `terminal.read`), chats through the last assistant entry; Claude and Codex need outcome `failure`, OMP text only; start failure is an early failed `done`, not a missing `working`. | works with limits |
| F16.2 | W1–W5, P1–P2, P6: retire plus staff if W2 and W3 work; otherwise hand-over or umbrella fallback. Claude session/weekly limits are shared across models, and Codex allowance may be shared: a same-account model switch need not restore access. | not tested |
| F16.3 | P6: built-in and owner phrase list, unknown reset and no-known-phrase states. | not tested |
| F18 | T1–T4: click/delivery, length, rate and sound determine toast wording and batching. | not tested |
| F19 | C1–C3: agent coverage remains untested for Claude, Codex, Gemini, OpenCode and OMP; preserve unscanned columns or file-scan question as the evidence requires. | not tested |

### Capture and cleanup

Never burn credits to force a limit. When a real limit occurs during normal work, save only a scrubbed screen as `scripts/spike-limits/samples/<agent>/<name>.txt`, with the first line `agent: <agent> | cli: <version> | date: <YYYY-MM-DD> | capture: live-limit | kind: limit`. Alternatively cite a public issue or document here and save only the short relevant excerpt, never the whole source; use `capture: public-issue <url>` or `capture: doc <url>`. Remove account names, emails, tokens and other secrets before saving. Include a scrubbed normal screen with `kind: normal` to check false matches. Run `node scripts/spike-limits/match-check.mjs`; inspect each match and unmatched sample. The email guard is not a substitute for scrubbing. Record a scrubbed status-log slice separately in this document, not in the sample folder.

Owner cleanup, not yet performed: unload with `orca plugin dev unload scripts/spike-limits/plugin`; close both scratch terminals, remove scratch workspaces and any temporary MCP server, and inspect every sample for account data. Record the date and result here after doing so.

## P1. Claude Code

- **Question:** Limit output, reset format/time zone, exit or retry, machine signal, short versus plan limits, context/overload exclusions, transcript visibility?
- **Command or action:** Read [error reference](https://code.claude.com/docs/en/errors.md), [interactive mode](https://code.claude.com/docs/en/interactive-mode.md), [status line](https://code.claude.com/docs/en/statusline.md), [CLI reference](https://code.claude.com/docs/en/cli-reference.md), and `src/worker/transcripts.ts:25`; 2026-12-16. Docs are unversioned; interactive reset continuation is documented for v2.1.234 and later. No CLI was run.
- **Observed:** Error reference lists session, weekly, Opus and Sonnet limit messages, all unverified source-only candidates in `phrases.json`. Session and weekly limits are shared across models, so switching to another Claude model does not restore access; Opus and Sonnet limits are per family. A weekly example uses `resets Mon 12:00am`; reset time zone is not established. Eligible interactive subscription sessions can continue automatically, with exclusions for background, print and teammate sessions. Status-line JSON documents five-hour and seven-day reset epoch fields, not an established Orca event. The CLI reference documents print-mode `--output-format` values `text`, `json`, and `stream-json`; it warns `--help` is incomplete. Transient 429/overload and context-window errors are distinct; `/usage` display throttling does not itself mean work is limited. `claudeTranscript` retains non-meta user/assistant text only; whether a real limit is stored in that form is not found. Limit-specific exit code, complete short-vs-long rendering and changelog coverage are not established; no live sample.
- **Date:** 2026-12-16.
- **Paraphrase:** Claude source-only phrases and transcript visibility need live validation; a shared account limit cannot be solved by switching Claude models.
- **Affected F16.2 sentence:** `docs/plans/M5-RunsUnattended.md:164`: `A member that hits a limit is ended and replaced as "ui 2" on the next model with its open tasks; a lead that hits one restarts the stage on the next model, which is **not** a rework try (decision 4).`
- **Verdict:** works with limits — source only, no live sample.
- **Affected plan sentence:** `docs/plans/M5-RunsUnattended.md:160`: `Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model".`
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P2. Codex

- **Question:** Limit rendering, reset format/time zone, exit or retry, machine signal, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [Codex pricing](https://learn.chatgpt.com/docs/pricing.md) and [protocol error source](https://github.com/openai/codex/blob/58c431d48970ad6c3cbfba8098be01933634bbf7/codex-rs/protocol/src/error.rs), source revision `58c431d48970`, on 2026-12-16. No login or live CLI.
- **Observed:** Account usage and reset are shown in the dashboard and `/status`; five-hour and weekly windows depend on plan. Plus, Pro and Business may share ChatGPT/Codex allowance; switching models on the same account need not restore access. API-key billing is separate. Protocol source has multiple templates beginning `You’ve hit your usage limit`, an unverified candidate. Reset is local time without a zone: time alone on the same day, date plus time otherwise; without a reset, it says try again later. Internal `UsageLimitReached` carries an optional UTC reset and is not retried by its retry policy; transient `RateLimitExceeded`, context overflow and server overload are separate. User-visible exit code and treatment of every short throttle were not established.
- **Date:** 2026-12-16.
- **Paraphrase:** Codex's source-only candidate needs live validation and its local-time reset requires context; shared account allowances may survive model switching.
- **Verdict:** works with limits — source only, no live sample.
- **Affected plan sentence:** `docs/plans/M5-RunsUnattended.md:160`: `Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model".`
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P3. Gemini CLI

- **Question:** Limit output, reset format/time zone, exit or retry, machine signal, short versus plan limits, context/overload exclusions and automatic fallback?
- **Command or action:** Read [quota documentation](https://geminicli.com/docs/resources/quota-and-pricing/), [routing](https://geminicli.com/docs/cli/model-routing/), [headless mode](https://geminicli.com/docs/cli/headless/) and [quota hook](https://github.com/google-gemini/gemini-cli/blob/35d7eb307023e641a2b744feb4f4f1d6f6ec91ea/packages/cli/src/ui/hooks/useQuotaAndFallback.ts) at source revision `35d7eb307023`, on 2026-12-16.
- **Observed:** The hook constructs `Usage limit reached for <model>.` or `all Pro models`, optionally followed by reset clock time with a short time zone; it waits for a fallback dialog. This is an unverified Gemini CLI candidate, not Antigravity: the quota page says unpaid and Google One users moved to Antigravity CLI on 2026-06-18. High demand has separate text; spending-cap errors retain API text. Low-verbosity transient/capacity errors retry once; routing can request approval or silently fall back for internal calls. Daily and per-minute limits depend on authentication and plan. Headless JSON includes optional error and general/API failure exit 1, not a documented quota-specific exit. Context distinction and behavior of every provider remain unknown; no live sample.
- **Date:** 2026-12-16.
- **Paraphrase:** Gemini CLI's source-only candidate needs live validation and must not be generalized to Antigravity.
- **Verdict:** works with limits — source only, no live sample.
- **Affected plan sentence:** `docs/plans/M5-RunsUnattended.md:160`: `Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model".`
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P4. OpenCode

- **Question:** Provider quota rendering, resets, exit/retry, machine signals, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [OpenCode Go](https://opencode.ai/docs/console/go.md), [session errors](https://github.com/anomalyco/opencode/blob/55249ec4a438/packages/core/src/session/to-session-error.ts) and [retry policy](https://github.com/anomalyco/opencode/blob/55249ec4a438/packages/core/src/model-retry.ts), source revision `55249ec4a438`, on 2026-12-16.
- **Observed:** Free and workspace limit messages have fixed prefixes, added as unverified candidates. Go messages include an optional limit name; workspace and model budget limits have separate messages. Session error types distinguish `provider.quota`, `provider.rate-limit`, `provider.free-limit`, `provider.go-limit` and budget variants; context overflow maps separately to invalid request. Provider errors can carry `retryAfterMs`; retryable requests use bounded backoff and provider delay, not every quota error necessarily retries. Go's service-specific weekly reset is Monday 00:00 UTC, with five-hour and billing-cycle windows; it may use enabled balance or free models. CLI exit and generic provider reset rendering remain unknown; no captured screen.
- **Date:** 2026-12-16.
- **Paraphrase:** OpenCode's source-only candidates need live validation; provider-specific quota messages and resets remain variable.
- **Verdict:** works with limits — source only, no live sample.
- **Affected plan sentence:** `docs/plans/M5-RunsUnattended.md:160`: `Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model".`
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P5. OMP

- **Question:** Provider-limit output, reset, retry/fallback, machine signals, short versus plan limits and context/overload exclusions?
- **Command or action:** Read [OMP README](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/README.md), [rate-limit classifier](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/ai/src/error/rate-limit.ts), [quota status](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/interactive/status-quota.ts), [terminal event controller](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/controllers/event-controller.ts#L334-L348), [Claude slow mode](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/session/anthropic-slow-mode.ts), and `src/worker/model-choices.ts:1`, on 2026-12-16; source revision `b9a42ecc92b3`, not a CLI release.
- **Observed:** OMP is a Pi fork supporting many providers. Its classifier distinguishes quota exhaustion, transient rate limits, concurrency, capacity and server errors; structured Google error details and retry hints can affect classification. On a turn ending in a classified usage limit, the terminal pins `<Provider> account usage limit reached`, or `Account usage limit reached` without a known provider, optionally followed by `; resets in <compact duration>` ([controller](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/controllers/event-controller.ts#L2838-L2851)). The reset-bearing form is an unverified candidate; the bare subject is unsuitable alone because it also appears on retry rows and could be quoted. When no reset time is available the banner has only that bare subject, deliberately unmatched by the candidate. The start-failure rule covers only failures right after start, so an OMP limit reached mid-work in this form can be missed; F16.1 must plan for this gap, and V3 may reveal a usable status signal. Retry unpins the banner and fallback can switch models ([retry](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/controllers/event-controller.ts#L3600), [fallback](https://github.com/can1357/oh-my-pi/blob/b9a42ecc92b3e6c02490e3eba175cb0b4670337e/packages/coding-agent/src/modes/controllers/event-controller.ts#L3738)); either may hide or outlast a limit. Raw provider text stays in the transcript; whether Orca reads this terminal banner or chat exposes a limit remains V1/V2 owner tests. Exclude Claude slow-mode wrap-up and continuing-low-priority notices: the agent can still work. Status can hold provider-supplied `resetsAt` for five-hour, daily, weekly and monthly windows; availability depends on provider. Model choices use Orca's list first, then OMP/Pi CLI lists. Reset time zone, exit code, context exclusion and behavior for every provider remain unknown; no live sample.
- **Date:** 2026-12-16.
- **Paraphrase:** OMP's reset-bearing terminal banner is a source-only candidate, not proof of visibility via Orca or a universal provider message.
- **Verdict:** works with limits — source only, no live sample.
- **Affected plan sentence:** `docs/plans/M5-RunsUnattended.md:160`: `Match each member's screen or conversation against the limit phrases (built-in list per CLI from S2, plus the owner's phrases), and count "failed right after start, twice on the same model".`
- **Decision:** A fixed sentence plus reset time gets a built-in matcher and parsed `resetsAt`. A sentence without one gets a matcher with `resetsAt` unknown: F16.2 treats "Wait if reset is within 30 min" as "switch" and F16.3 shows "resets unknown". No stable phrase: no built-in matcher, start-failure rule and owner phrases apply, F16.3 shows "none known yet". `unverified` phrases ship labelled so. A machine-readable signal is preferred over text.

## P6. Synthesis

- **Question:** What built-in candidates, owner format, reset parser and additional signal should F16 use?
- **Command or action:** Compare P1–P5 with `scripts/spike-limits/phrases.json` and `scripts/spike-limits/samples/README.md`.
- **Observed:** Built-in candidates: Claude session, weekly, Opus and Sonnet; Codex usage; Gemini CLI usage; OpenCode free and workspace limits. All are `unverified` without live captures; OMP also has a reset-bearing terminal banner candidate, not a universal provider message. Claude session/weekly and some Codex allowances are shared, so switching models on the same account may not help. The check searches for reset text from the matched phrase onwards; preserves weekday/date and time, UTC/GMT offsets or listed zone abbreviations, compact or spaced durations (including `2h30m`) and ISO dates; does not convert to an absolute time. Unknown or ambiguous resets stay unknown. Candidate/owner format: `id`, `text`, regex `pattern`, `reset` (`clock-time`, `duration`, `date`, `none`), `cliVersions`, `verified`, `ref`, `sourceDate`, `sample`. Also counts: failed right after start, twice on the same model; V3 must establish its time window.
- **Date:** 2026-12-16.
- **Verdict:** not tested — source synthesis and owner samples pending.
- **Decision:** The list and format are what F16.1 stores in `src/shared/limits.ts` and F16.3 edits.

## V1. Terminal screen

- **Question:** Are limits returned in the 400-line window, including scrolled-off and full-screen redraw cases, per agent?
- **Command or action:** Owner prints a harmless synthetic marker in a scratch terminal and confirms `api.readScreen` returns it in the first 400-line read; then adds more than 400 lines, confirms the second read no longer returns it, and records the raw `truncated` field. This tests only the read window, not real-limit visibility. Check full-screen redraw separately; capture a real limit opportunistically.
- **Observed:** Synthetic text, no real limit. Plain shell: the host `terminal.read` returned the marker; after 600 more lines it returned the last 400 with `truncated: true` and the marker was gone. Claude Code (terminal) and Codex: their full-screen text, including a start error, came back complete. OMP: `terminal.read` returned one stray line for a failed start and for each of three idle OMP members, so a limit message would not be seen. `orca terminal read --screen --json` returned OMP's whole screen, including its error (`result.terminal.tail`). The typed host call takes only `terminalId` and `maxLines`, so it has no screen option.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — `terminal.read` is unusable for OMP; the CLI screen read works.
- **Decision:** F16.1 reads terminal members through the CLI screen read (`orca terminal read --screen --terminal <id> --json`), not `adapter.readTerminal`. It holds the current screen only, with no scrollback.

## V2. Chat conversation

- **Question:** Is the limit an assistant message retained by `orcaConversation`, or another entry dropped by it but returned by `orca agent read`?
- **Command or action:** Owner uses `api.readChat` and compares entry kinds with `src/worker/transcripts.ts`; use a harmless assistant message first.
- **Observed:** Claude chat (Haiku) told to reply with a candidate phrase: `orca agent read` returned it as a `message` entry with role `assistant`, and the chat's `done` carried outcome `success`. Which entry a real limit uses was not seen.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — synthetic reply only.
- **Decision:** F16.1 matches a chat's last assistant entry after a status event, never when the outcome is `success`. A real limit in a chat still needs a natural capture.

## V3. Status and early failure

- **Question:** What status and outcome sequence identifies a limit or two immediate failures on one model, and what is the early-failure window in seconds?
- **Command or action:** Owner records `api.statusLog` timestamps and raw status/outcome over both scenarios.
- **Observed:** An unknown model id was used as a harmless start failure. Claude Code terminal: `working`, then `done` with `mainAgent.outcome: failure` 1.3 s later. Codex terminal: `working`, then `done` with `failure` 3.4 s later. OMP: `working`, then `done` 0.1 s later with no outcome, error only on screen. All three stayed open at their prompt. A normal Claude terminal turn ended `done` with no outcome; a normal Claude chat turn ended with `success`. A normal turn whose reply contained a limit phrase looks the same on screen as a limit.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — start failures only; what a real limit reports is not tested.
- **Decision:** Claude and Codex terminals: `failure` is read first, text then names the model and reset. OMP has no outcome, so its screen text is the only signal. A start failure reports `working` first, so "never reported working" cannot define it: use `done` with `failure` (or, for OMP, a known error on screen) soon after launch.

## V4. Status delay

- **Question:** How long between visible limit and status change, and are status-event reads enough?
- **Command or action:** Owner compares `api.readScreen` capture time with `api.statusLog` event timestamps.
- **Observed:** For the start failures the status event arrived within 4 s of `working`, and the error was on screen when read later. The delay for a real limit, and whether an agent that retries stays `working`, was not seen.
- **Date:** 2026-12-16.
- **Verdict:** works with limits — start failures only.
- **Decision:** Status events are the default trigger. Keep polling of silent working members as a follow-up until a natural capture shows it is needed.

## W1. Swap code path

- **Question:** What do role retirement, staffing and dispatch change; what closes the old terminal?
- **Command or action:** Read `retireRole`, `staff`, `dispatch`, `notReached`, claims, `orchestra?.holds`, `abandon` and terminal close call sites.
- **Observed:** `src/worker/collab.ts:1750` rejects fixed roles and moves while working/attention; on a runtime change it persists the candidate, calls `retireRole` and `advance` (`:1797`). `src/shared/collab.ts:1105` marks members retired, reopens their doing tasks and removes claims. `unstaffedRoles` (`src/shared/collab.ts:1092`) and `staff` (`src/worker/collab.ts:932`) select ready work and use `teamKickoffPrompt`; `dispatch` (`src/worker/collab.ts:350`) reuses only a same-runtime idle member or launches in the lead's path with the selected model and numbered title. Failed delivery reaches `notReached` (`src/worker/collab.ts:1244`), which distinguishes a live busy member from a gone member and failed finish; claims and assignments are handled in `src/shared/collab.ts:518` and `:981`. For orchestration, `orchestra?.holds` and `abandon` are handled at `src/worker/collab.ts:1271` and `src/worker/orchestra.ts:94` (holds) and `src/worker/orchestra.ts:249`; the distinct `closeMemberTab` path (`src/worker/collab.ts:1004`) checks idleness, stops a held dispatch, then calls `closeTerminal`. The role move itself does not call that close path. This is code reading, not a live swap.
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
- **Observed:** `launchLead` accepts a model (`src/worker/stage-runner.ts:80`), but stage start chooses `team.lead.model` (`:255`) and calls it at `:257`; it stores a new `LeadSession` with terminal ID and launch ID at `:260`. Thus a stage-start model override is not provided (umbrella 5.2 Gap 2); a live lead restart and survival of old/new session IDs remain untested. Member `dispatch` passes the candidate model to launch (`src/worker/collab.ts:350`); delegation `attachWorker` (`:440`) associates an Orca run with the team run (`:458`) and records dispatch, task and Orca run IDs on the member (`:487`), but these paths do not establish a limit-triggered restart or preservation across one. `src/worker/model-choices.ts:1` is only model-list precedence.
- **Date:** 2026-12-16.
- **Verdict:** not tested — live restart not performed.
- **Decision:** If a lead restarts only by a new session, F16.2b records old and new session ids on the run (umbrella 5.2 Gaps 2 and 3).

## T1. Notification click

- **Question:** Does a toast click open the app, workspace or panel, and is a click target option accepted?
- **Command or action:** Owner uses `api.notify` and `api.hostMethods`, tries the workspace field and clicks the toast. Static host contract read in Orca source `docs/reference/plugin-host-api.md` at revision e65e2eb2a0ef6d27caf1920312e54a8baf9ab30d on 2026-12-16: `notifications.show` schema is documented with `title` and `body` only. This does not establish click behavior.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested. The owner chose the safe values instead (2026-12-16); F18 does not wait for this probe.
- **Decision:** A click that opens nothing means F18's toast says where to look ("Approvals") and promises no deep link; otherwise F18 plans the target as a Q. Toasts lost while Orca is closed or in Focus go in F18's Not in scope with no delivery promise (digest and Approvals stay the record); if Orca keeps them, F18 says "kept until you open Orca".

## T2. Notification delivery

- **Question:** What happens backgrounded, minimised, closed or in Focus, and are missed notifications kept?
- **Command or action:** For backgrounded and minimised delivery, the owner selects **T2 · Send in 5 seconds**, then switches apps or minimises Orca before it fires. Test Focus separately. For closed, send immediately then quit, check Notification Centre and reopen Orca. Record each result and whether missed notifications are kept.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested. The owner chose the safe values instead (2026-12-16); F18 does not wait for this probe.
- **Decision:** A click that opens nothing means F18's toast says where to look ("Approvals") and promises no deep link; otherwise F18 plans the target as a Q. Toasts lost while Orca is closed or in Focus go in F18's Not in scope with no delivery promise (digest and Approvals stay the record); if Orca keeps them, F18 says "kept until you open Orca".

## T3. Notification limits

- **Question:** What happens to empty titles, bodies over 1000 characters and ten rapid repeated calls?
- **Command or action:** Owner uses `api.notify` and `api.notifyBurst`, recording raw return/error, displayed length and duplicate handling.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested. The owner chose the safe values instead (2026-12-16); F18 does not wait for this probe.
- **Decision:** The measured length, rate, duplicates and sound become F18's batching rule: one toast per event cut to the measured length, a batch line above the measured rate.

## T4. Focus and sound

- **Question:** Does a toast appear and make a sound while Orca is focused?
- **Command or action:** Owner uses `api.notify` with Orca focused and records visual and sound behavior.
- **Observed:** No live output recorded.
- **Date:** not tested.
- **Verdict:** not tested. The owner chose the safe values instead (2026-12-16); F18 does not wait for this probe.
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
