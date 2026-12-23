---
title: "Getting started"
description: "Check the requirements, install Conductor, run your first team and send your first item through the factory."
lead: "From nothing to a first team run and a first factory item, with what you should see at each step."
order: 1
---

## Requirements

1. Orca 1.4.259 or later. Older versions cannot load the plugin.
2. Node.js on your PATH. The `agent-team` command that agents use needs it. If Node is missing, Conductor falls back to the runtime bundled with Orca.
3. The agent CLIs your team uses, installed and signed in. The included teams in this guide use Claude, Codex and Gemini. To use fewer, copy a preset and change its agents first.
4. A workspace on your own machine. SSH and remote Orca servers are not supported.
5. macOS, Linux or Windows for teams. On Windows, set Orca's terminal shell to Git Bash.
6. macOS for the software factory. Teams work without it.
7. Optional: the GitHub CLI `gh`, installed and signed in with `gh auth login`, if you want labelled GitHub issues to enter the factory.

## Before you start

1. Agent CLIs. The first run below uses the Bug fix team preset: a Codex lead and fixer, a Claude reviewer (`claude-fable-5-2` at effort `max`) and a Gemini tester. Other presets use other models; [Teams](/docs/teams/#agents-and-models-in-each-preset) lists them all.
2. Skills and tools. Conductor ships none. The `development` flow names `codegraph` and `orca-cli`, the `support` flow names `codegraph`, `orca-cli` and `impeccable`, and the `docs` flow names `codegraph`. All are not shipped with Conductor. See [Workstreams](/docs/workstreams/#the-included-workstreams) for what happens when one is missing, and [Teams](/docs/teams/#skills-the-presets-name) for the skills that preset instructions name, such as `orchestration` and `test-driven-development` (not shipped with Conductor either).
3. Full access. Members that Conductor starts in a terminal do not ask before they run commands or edit files. Use a folder or worktree where that is acceptable.

## Install the plugin

Install the released plugin with Orca's command line:

```sh
orca plugin install Interstellar-code/orca-conductor@install
```

Review the plugin and enable it. It asks for workspace, agent, terminal, notification and storage access. The `install` branch holds the built plugin, so nothing needs building. To stay on one version, replace `@install` with `@<full commit id>` from that branch.

What you should see: Conductor in the list of enabled plugins, and a Conductor icon in Orca's right sidebar.

## Add the shell command

In Orca's command palette, run **Conductor: Install the orca-conductor command**. It writes `orca-conductor` to `~/.local/bin`. Open a new shell and check that it reaches the plugin:

```sh
orca-conductor projects
```

What you should see: the projects Orca knows, the team files each one has, and the included presets. If you see `Orca with the Conductor plugin is not running`, open Orca and enable the plugin. See [Troubleshooting](/docs/troubleshooting/).

`orca-conductor version` and `orca-conductor help` work without Orca running.

## Run your first team

A team is a file, or one of the eight included presets. This run needs no setup in your project. It uses the Bug fix team preset. See [Teams](/docs/teams/) for the others.

1. Start the team on a request. The path is a project or workspace folder that Orca knows.

   ```sh
   orca-conductor start ~/code/app --preset "Bug fix team" "Fix the flaky login test" --wait
   ```

2. Read what it prints. It prints the id of the lead, the agent that talks to you. A prefix of that id is enough in later commands. The session also appears in the Conductor sidebar, under Runs.
3. Answer the lead. Team mode starts with intake: the lead restates the request, asks questions and records a brief. `--wait` returns when the lead replied, when a brief waits for you, or when the lead needs a permission. Answer with `say`:

   ```sh
   orca-conductor say <lead> "The test is in tests/login.test.ts"
   ```

4. Confirm the brief. When `wait` says a brief waits, read it with `orca-conductor status <lead>`, then confirm it. You can also use **Confirm and start** in the sidebar.

   ```sh
   orca-conductor confirm <lead>
   ```

5. Let the team work, then read the result.

   ```sh
   orca-conductor wait <lead>
   orca-conductor report <lead> --open
   ```

Members that Conductor starts in a terminal run with full access, for example `--dangerously-skip-permissions` for Claude and `--dangerously-bypass-approvals-and-sandbox` for Codex. They do not ask before they run commands or edit files. A chat uses the permission set for that agent in Orca, Settings, Agents.

What you should see: after you confirm, members start in their own Orca terminals or chats, and the run report shows the task board filling in. At the end, `report` lists the brief, the tasks and what each member did. `--open` shows it in an Orca tab.

When you are done with the session, `orca-conductor end <lead>` ends it. The agents keep running in Orca.

## Send your first item through the factory

On macOS, the factory sends requests through a [workstream](/docs/workstreams/), a flow of team stages, checks and gates. You approve at the gates. Conductor never merges or releases for you.

1. Copy the Development flow into your project, and see what it still needs.

   ```sh
   cd ~/code/app
   orca-conductor workstreams presets
   orca-conductor workstreams install development
   orca-conductor workstreams check development
   ```

   The first command lists Development, Support and Docs with the teams and commands each needs. The second writes `.conductor/workstreams/development.flow.json` and never overwrites an existing file. The third lists problems, such as missing commands.

2. Supply what is missing. The teams Development uses are included presets, so they work without copying. Use **Copy to project** only to change one. It also needs the commands `unit` and `release`: define them in `.conductor/factory.json`. [Settings](/docs/settings/) shows the format. Run `workstreams check development` again until it reports no problem.
3. Queue a request.

   ```sh
   cd ~/code/app
   orca-conductor intake add "Export reports to CSV" --kind feature
   orca-conductor intake pending
   ```

   `intake add` prints a request id: the letter I and eight hex characters. `intake pending` shows the request waiting in the Inbox.
4. Let the sweep take it. The worker sweeps every five minutes. To sweep now, run `orca-conductor intake sweep`. With the default rules, a feature goes to Development, and a request that no rule matches waits in the Inbox for you. See [Intake and routing](/docs/intake-and-routing/).
5. Watch it work. Run `orca-conductor items` to see the item and its stage, or open **Open factory** in the sidebar for the Factory Board.
6. Decide at the first gate. After Planning and the plan check, the item waits at the Plan approval gate. It shows in the sidebar under Approvals, and in the terminal:

   ```sh
   orca-conductor approvals
   ```

What you should see: the item at Planning, then a card waiting on you. [Procedures](/docs/procedures/) covers approving, sending back and everything after.
