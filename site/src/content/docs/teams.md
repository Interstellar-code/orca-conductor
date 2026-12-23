---
title: "Teams"
description: "The team file format field by field, the eight included teams, and how team mode, delegation and auto differ."
lead: "A team is one JSON file: a lead, roles, candidates and a mode. This page lists every field, the eight included teams and the modes."
order: 4
---

A team lives in your project as `.conductor/teams/<name>.team.json` and is committed with the code. Orca opens it in a visual team editor, and its Source view still shows the JSON. The short introduction is [Teams](/teams/).

## Modes

A team's `mode` decides how its lead runs a request.

| Mode | How it works |
| --- | --- |
| `team` | Intake first: the lead restates the request, asks questions and records a brief and a task plan that you confirm. Members share a task board with dependencies, claim tasks and files, post on a team board, and review each other's finished work. |
| `delegation` | The lead splits the request into self-contained packets, one per role. Each member works alone and reports only to the lead, who sums up. |
| `auto` | The lead picks team or delegation for each request. The first run fixes the session to that mode. |
| `none` | No members. The lead works alone. |

You can change a session's mode with `orca-conductor mode <lead> <auto|team|delegation|none>` until `auto` has chosen. The plugin does the bookkeeping: the lead hands out work, then ends its turn, and the plugin messages it when it is needed. A member that goes idle has not necessarily finished its task.

Everything a team does is recorded as a data flow, which the run report shows live. See [Procedures](/docs/procedures/) for reading it.

## The team file

```json
{
  "version": 1,
  "name": "Web team",
  "goal": "Ship features in the web app end to end",
  "mode": "auto",
  "lead": { "agent": "claude", "model": "opus", "effort": "high" },
  "roles": [
    {
      "name": "frontend",
      "agent": "claude",
      "model": "sonnet",
      "surface": "chat",
      "folders": ["web/src"],
      "instructions": "Builds the React UI."
    },
    {
      "name": "backend",
      "agent": "codex",
      "model": "gpt-5.5-codex",
      "folders": ["api"],
      "instructions": "Owns the HTTP API.",
      "fallback": { "agent": "claude", "model": "sonnet" }
    },
    {
      "name": "reviewer",
      "agent": "claude",
      "model": "opus",
      "ownTab": true,
      "instructions": "Reviews finished tasks."
    }
  ],
  "candidates": [
    {
      "name": "researcher",
      "agent": "gemini",
      "model": "gemini-2.5-flash",
      "notes": "Good at: quick research, reading large files\nDo not give it: changes to the API"
    }
  ],
  "sessions": { "shareTabs": true, "lazyStart": true }
}
```

### Top level

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | 1 or 2 | Required. The editor writes 2 when a role uses `start`, else 1. |
| `name` | text | Shown in pickers. The file name when empty. |
| `goal` | text | What the team is for. Default empty. |
| `mode` | text | `auto`, `team`, `delegation` or `none`. Default `auto`. |
| `lead` | runtime | Required. The agent that talks to you. |
| `roles` | list | Fixed roles. Default empty. |
| `candidates` | list | A pool the lead gives work to. Default empty. |
| `sessions` | object | Tab use, see below. |
| `preset` | object | Set when the file was copied from a preset: `id` and `name`. |

A team needs at least one role or one candidate. Role names are unique, ignoring case. A candidate may not share a name with a role. Unknown keys are ignored, so a misspelt field has no effect.

### Runtime fields

The lead, every role and every candidate share these.

| Field | Type | Meaning |
| --- | --- | --- |
| `agent` | text | Required. The agent CLI Orca launches, such as `claude` or `codex`. |
| `model` | text | Optional. Any model id the agent accepts. Default: the CLI's own. |
| `effort` | text | Optional. For example `low`, `medium`, `high`, `xhigh` or `max`. |
| `surface` | text | `chat` or `terminal`. Default: a chat when the agent has a working one. |

Suggested agents are `claude`, `claude-agent-teams`, `codex`, `omp`, `gemini`, `opencode`, `pi`, `copilot`, `cursor`, `kimi`, `qwen-code`, `droid`, `grok`, `kiro`, `hermes`, `codebuddy`, `antigravity`, `dsh` and `zcode`. Agents with no chat client, and a few whose chat does not work, always use a terminal whatever `surface` says. In the team editor each runtime has an **Opens as** choice. When Orca refuses a chat, the agent starts in a terminal and the run says so.

Members that Conductor starts in a terminal run with full access, for example `--dangerously-skip-permissions` for Claude and `--dangerously-bypass-approvals-and-sandbox` for Codex. They do not ask before they run commands or edit files. A chat uses the permission set for that agent in Orca, Settings, Agents.

### Role fields

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | text | Required. |
| `folders` | list | Areas the role owns. Default empty. |
| `instructions` | text | Standing instructions. Default empty. |
| `ownTab` | true or false | Keeps the role out of a shared tab. |
| `start` | object | When the role starts: `{ "kind": "lead" }` (default) or `{ "kind": "after", "roles": ["builder"], "result": "done" }`. `result` is `done` or `passed`. Or `{ "kind": "condition", "text": "...", "check": "command", "command": "<id>" }`, where the command needs Factory scope. |
| `skills` | object | `mode` is `add` or `only`; `names` has up to 3 skills. `only` needs a name. |
| `mcp` | object | The same, with up to 4 names. |
| `fallback` | object | `agent` and `model` to try before the project's fallback chain. It must differ from the role's own model. |

A role's missing skills or MCP servers never stop a stage. The role warns, and the names stay in the member's instructions.

### Candidate fields

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | text | A short handle. Filled from the model or agent when left empty. |
| `notes` | text | What it is good at and what it must never be given. The lead treats the "do not give it" lines as a hard rule. |

Roles own stable areas. Candidates are a pool: the lead gives them work by reading their notes.

### Tabs: `sessions`

Both switches are on when the block is absent. Set either to `false` to get a tab per role, with every role started at kickoff.

1. `shareTabs`: fixed roles with the same agent, model, effort and surface share one tab, led by the first of them in the file. That member does each role's tasks. Roles that differ in any of the four keep separate tabs. A role with its own `skills`, `mcp`, or a `start` other than `lead` never shares a tab. Give a role `"ownTab": true` for a reviewer that runs on the same model as the builders, or it reviews from the builders' own context. Delegation keeps one member per role.
2. `lazyStart`: kickoff opens only the roles with a ready task. A role that waits for others opens when its first task is ready.

The run records the sharing when it starts, so editing the file mid-run changes the next run.

## The eight included teams

They are stored by the plugin, not in your repository, so every project has them. Seeding never overwrites a preset you edited, renamed or deleted.

| Slug | Title | Roles | Use it to |
| --- | --- | --- | --- |
| `plan-review` | Plan review team | planner, reviewer | Draft a plan and have a separate reviewer check it. |
| `plan-build` | Plan build team | builder, builder-2, reviewer, tester | Build an accepted plan. |
| `qa-live` | Live QA team | tester, evidence, reviewer | Check a change live and record evidence. |
| `release` | Release team | releaser | Run release steps in order and stop on a failure. |
| `bug-triage` | Bug triage team | tracer, sizer | Find a bug's cause and size. It does not fix it. |
| `bug-fix` | Bug fix team | fixer, reviewer, tester | Fix the bug with a test that fails first. |
| `ui-polish` | UI polish team | designer, builder, checker | Fix UI bugs against the design. |
| `docs-write` | Docs team | writer, reviewer | Write docs that match the code. |

All run in team mode except `release`, which runs in delegation mode. `bug-triage` also lists a candidate, `debugger`.

### Agents and models in each preset

These are the presets as shipped. A preset you edited keeps your version; `orca-conductor presets` prints what you have. Each agent CLI in a preset must be installed and signed in. Claude and Codex roles open as chats, and Gemini roles in a terminal.

| Preset | Role | Agent and model | Effort |
| --- | --- | --- | --- |
| `plan-review` | lead | `claude` `claude-opus-5-5` | high |
| `plan-review` | planner | `claude` `claude-opus-5-5` | high |
| `plan-review` | reviewer | `claude` `claude-fable-5-2` | max |
| `plan-build` | lead | `claude` `claude-opus-5-5` | medium |
| `plan-build` | builder | `codex` `gpt-5.5-codex` | medium |
| `plan-build` | builder-2 | `codex` `gpt-5.5-codex` | medium |
| `plan-build` | reviewer | `claude` `claude-fable-5-2` | max |
| `plan-build` | tester | `gemini` `gemini-2.5-pro` | CLI default |
| `qa-live` | lead | `claude` `claude-sonnet-5-5` | medium |
| `qa-live` | tester | `gemini` `gemini-2.5-pro` | CLI default |
| `qa-live` | evidence | `claude` `claude-sonnet-5-5` | medium |
| `qa-live` | reviewer | `claude` `claude-opus-5-5` | high |
| `release` | lead | `claude` `claude-opus-5-5` | medium |
| `release` | releaser | `claude` `claude-opus-5-5` | medium |
| `bug-triage` | lead | `claude` `claude-sonnet-5-5` | medium |
| `bug-triage` | tracer | `claude` `claude-sonnet-5-5` | medium |
| `bug-triage` | sizer | `claude` `claude-haiku-5-5` | low |
| `bug-triage` | debugger (candidate) | `claude` `claude-opus-5-5` | high |
| `bug-fix` | lead | `codex` `gpt-5.5-codex` | medium |
| `bug-fix` | fixer | `codex` `gpt-5.5-codex` | medium |
| `bug-fix` | reviewer | `claude` `claude-fable-5-2` | max |
| `bug-fix` | tester | `gemini` `gemini-2.5-pro` | CLI default |
| `ui-polish` | lead | `claude` `claude-sonnet-5-5` | medium |
| `ui-polish` | designer | `claude` `claude-sonnet-5-5` | medium |
| `ui-polish` | builder | `codex` `gpt-5.5-codex` | medium |
| `ui-polish` | checker | `claude` `claude-haiku-5-5` | low |
| `docs-write` | lead | `claude` `claude-sonnet-5-5` | low |
| `docs-write` | writer | `claude` `claude-sonnet-5-5` | low |
| `docs-write` | reviewer | `claude` `claude-haiku-5-5` | low |

### Skills the presets name

Some preset instructions tell a member to use a skill or tool. Conductor does not ship any of them, so install what you need or edit a copy of the preset.

| Skill or tool | Shipped with Conductor | Presets that name it |
| --- | --- | --- |
| `orchestration` (Orca's own skill) | not shipped with Conductor | `plan-review`, `plan-build` |
| CodeGraph | not shipped with Conductor | `plan-review`, `plan-build`, `qa-live`, `bug-triage`, `bug-fix`, `docs-write` |
| `test-driven-development` | not shipped with Conductor | `plan-build` |
| `orca-cli` (Orca's own skill) | not shipped with Conductor | `plan-build`, `qa-live` |
| `impeccable` | not shipped with Conductor | `ui-polish` |

**Copy to project** in the sidebar's Teams tab writes `.conductor/teams/<slug>.team.json`. A second copy takes the first free numbered name, such as `bug-fix-2.team.json`. The copy is an ordinary file. When a name could mean a project file or a preset, the project file wins, except in `start --preset`, which looks only at presets. A preset is found by id first, then by exact title ignoring case, and for the CLI by a unique start of its title.

## Use a team

1. Sidebar: Runs, **Start a run**. Choose a team file or preset, the mode, and this workspace or a **new worktree**.
2. Shell: `orca-conductor start <path> --team <name|file>` or `--preset <name|id>`, with `--mode` and `--worktree <name>` if you want them. Without either, it uses the project's only team.
3. In Orca's own new-agent prompt, start an agent in terminal mode with a first prompt like this. It becomes the lead of the team `web` in `auto` mode. Both the name and the mode are optional.

   ```text
   @team web auto
   Add a dark mode toggle to the settings page
   ```

4. For a factory item, a [workstream](/docs/workstreams/) names the team in a team block.

The sidebar's Teams tab can also plan a team with AI: an agent reads the project, checks which agent CLIs you have and writes the team file.
