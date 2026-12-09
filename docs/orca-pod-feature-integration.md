# Orca Pod: feature integration notes

Reviewed 2026-12-07 against `mrksoftware/orca-pod` at `afba1eb` (v0.5.0, MIT). This is input for later fork work; nothing here is decided yet.

## Summary

Pod is a small Orca plugin that queues single tasks for Claude or Codex agents, shows every agent on a board (Queued, Running, Waiting for you, Done), and alerts you on Telegram when an agent needs you. You can answer the agent from Telegram. It does not coordinate agents with each other, so it complements Ensemble rather than competing with it.

## How it was checked

1. Read the README, `orca-plugin.json`, `src/protocol.ts` (panel-to-worker contract) and `src/telegram.ts`, and skimmed `src/worker.ts`.
2. `orca plugin validate .` passed. `orca plugin test .` passed all 41 tests.
3. Not done: installing it in Orca or running it next to a Conductor team.

## What it does

1. Task queue. You type or dictate a task, then pick a target and Claude or Codex:
   1. A Git project gets a fresh worktree named `pod-<task>`, and the agent starts there.
   2. A folder runs the agent in that folder's existing workspace.
   3. An Orca bot gets the task as mail through `orca orchestration send --to bot:<name>`.
   4. An optional cap limits how many agents run at once; the rest wait in Queued.
2. Board of every agent. Agents started in Orca directly appear too, tagged `ORCA`; Pod's own are tagged `POD`.
   1. Each card shows the tab title, the last request, the agent's current action ("Running the unit tests") and how many Claude sub-agents are running.
   2. A Claude session waiting on `/loop` or a cron goes back to Queued with a countdown. An agent stopped by its usage limit shows the reset time instead of looking done.
3. Waiting for you. Questions and permission prompts move the card to that column and raise a desktop notification. Ctrl+Click opens the question, a reply box, the timeline and the live terminal.
4. Telegram remote control, the standout feature. You connect your own bot, and Pod messages you when an agent asks something, a launch fails or a usage limit hits. Answering works like this:
   1. Buttons for numbered options press that number in the agent's terminal.
   2. Replying to an alert types free text into the agent.
   3. Before sending, Pod checks the same question is still on screen. It refuses free text on permission prompts, ignores replies older than 10 minutes, and listens only to the chat it bound.
5. Extras: an English, Italian and Spanish interface, and a status bar item that jumps to the first agent waiting for you.

## How it works

1. A single worker file, `src/worker.ts` (2,223 lines), keeps the queue in plugin storage and follows Orca's `agent.status.changed` event. It also runs the `orca` CLI (`orca agent list` and others) as a child process.
2. To see what each agent is doing, it reads Claude Code's transcripts under `~/.claude/projects`, read only. It finds questions and usage limits by reading terminal text, for example matching "usage limit reached".
3. The panel is plain HTML and JS (`src/panel.js`, about 840 lines) with no build step. Orca loads `src/worker.ts` directly.
4. The Telegram token is stored in Orca's encrypted secret store (backed by the OS key store), never in plain settings.

## Limits

1. It answers agents only when they run in a terminal; a chat-mode agent (other than a bot) can't be read or answered. The rich view is Claude-only (transcripts, sub-agents). Codex gets basic tracking, and Telegram answers are only tested against Claude's prompts.
2. Reading screens and transcripts is fragile. A change in Claude Code's prompt layout or an Orca update can break question detection, the same coupling risk Ensemble has.
3. Telegram works only while the Mac is awake and Orca is running, because messages go out from the local machine.
4. Very young: 10 commits from one author between 2026-11-24 and 2026-12-05, with 0 stars and 0 forks.
5. Remote hosts: Pod records each project's `hostId` and passes it when launching, so it might start agents on a paired server such as Ubu 7of9. This is inferred from the code and untested.

## Candidate features for this fork

1. Telegram answer loop for Conductor. When a lead or member waits on a question, a permission or a brief confirmation, alert on Telegram and let the answer go back through the lead (`orca-ensemble say` / `confirm`) instead of typing into a member's terminal. Source to study: `src/telegram.ts` (85 lines) and the answer flow in `src/worker.ts`.
2. Same-question check before answering, so a stale answer is never typed into a newer prompt.
3. Usage-limit detection with a reset time, so a member stopped by its limit is shown as waiting, not finished or lost.
4. Live current action and sub-agent counts on member cards, read from Claude transcripts.
5. Loop and cron wake-ups shown as waiting with a countdown.

## Open questions

1. Run Pod next to Conductor as a separate plugin, or port its features into Conductor? Running both first shows whether Pod picks up Ensemble's lead and members as `ORCA` cards (untested).
2. How should Telegram confirmations respect the conductor's gates? A brief confirmation or a push or PR approval from a phone needs the same checks the conductor applies.
