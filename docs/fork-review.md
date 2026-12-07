# Orca Ensemble: fork review

Reviewed 2026-12-07 against upstream `DueGin/orca-ensemble` at `be9e38d` (v0.5.15).

## Verdict

A good base to fork, with three weak spots to plan around: local-only design, deep coupling to Orca internals, and two large core files.

## How it was checked

1. Read the README, `orca-plugin.json`, `package.json` and the repo layout.
2. `npm ci`, `tsc --noEmit` and `vitest run` ran clean: 17 test files, 408 passed, 2 skipped.
3. Not done: a line-by-line read of `src/worker/collab.ts` (2,137 lines) and `src/shared/collab.ts` (1,127 lines), or a live team run. Judgements on code quality come from structure, tests and docs.

## What it is

1. An Orca plugin (MIT) where a lead agent runs a request with members, each on its own agent CLI, model and effort.
2. Two collaboration modes. Team mode has intake, a confirmed brief, a shared task board with claims and a review round, file claims, and optional plan approval. Delegation mode splits the request into packets, and members report only to the lead.
3. The plugin's `agent.launch.before` hook puts `agent-team` on each agent's PATH. Calls go over a Unix socket in `~/.orca-ensemble` to the plugin worker, which identifies the caller by `ORCA_TERMINAL_HANDLE`.
4. The `orca-ensemble` CLI (`start`, `wait`, `say`, `confirm`, `report`, `end`) is what the orca-conductor skill drives.

## Strengths

1. Clean layout: `src/worker` (hooks, socket server, runs), `src/shared` (run model, task board, prompts), `src/ui` (React panel, team editor, run report), and two CLIs.
2. Real tests, including a fake Orca that runs both modes end to end.
3. Small: about 15k lines of source and 22 release tags. `dist/` is committed, so a Git install needs no build.
4. Young and moving fast: first commit 2026-11-16, 48 commits in 3 weeks. DueGin made 43 of them, and three outside contributors landed PRs, including Windows Git Bash support.
5. Prompts are plain TS files (`src/shared/prompt.ts`, `prompt-zh.ts`), so behaviour can be tuned without touching the core.

## Weak spots

1. Local-only. The README says SSH and remote Orca servers are not supported yet, which is why the conductor skill needs a Mac-to-VM relay. Remote members are the highest-value fork feature and the hardest one, because the `agent-team` socket and the launch hook assume one host.
2. Deep coupling to Orca: `orca agent launch`, `orchestration task-create`/`dispatch`, `terminal send`, `agent models`, Orca status events, and parsing Claude transcripts for `end_turn`. Orca releases almost weekly, and every release can break the plugin. Several quirks the conductor skill already works around seem to come from this coupling: a false "worker lost without reporting" after `agent-team report`, member terminals left open after `end`, and the launch-hook rewrite colliding with context-mode.
3. The two `collab.ts` files are large. Most new features land inside them, so read them before committing to big changes.
4. The Chinese prompt is a full second copy (`prompt-zh.ts`, 363 lines, next to 350 in English), plus about 1,250 lines of UI strings. Every prompt change has to be made twice.
5. Blunt trust model. Terminal members always run with full access (`--dangerously-skip-permissions` or the Codex equivalent). Team-mode confirmation relies on finding the user's words in the lead's transcript, so a lead can claim an approval that was never given.

## Fork candidates for our use cases

1. Remote members on Orca Ubu 7of9 or the Windows VM, so the Mac stays idle and the conductor relay goes away.
2. Built-in gates: stop before push, PR, GitHub writes and live actions, enforced by the plugin instead of by request wording.
3. Built-in evidence folder (`.inbox/`) and baseline handling, which the conductor does by hand today.
4. Chains (trace, then fix, then PR) as a first-class session type.
5. Fixes for the known quirks: the false escalation, terminal cleanup after `end`, and a tested path for two sessions in one project at once.

## Open decisions

1. Keep the upstream remote and rebase on it, or hard-fork? Recommended: rebase on upstream and keep a small patch set, because upstream ships too fast for a hard fork to keep up. Contribute remote-host support upstream where it fits.
2. Drop the Chinese side, or keep it so changes can still merge upstream? Recommended: keep it until the first real conflict.
