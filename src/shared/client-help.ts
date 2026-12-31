export const CLIENT_BIN = "orca-conductor";

export const CLIENT_HELP = `${CLIENT_BIN}: run tasks with a Conductor agent team in Orca, from any shell.

  ${CLIENT_BIN} projects                         Orca's projects, their team files, and the presets
  ${CLIENT_BIN} presets                          The preset teams: lead, roles, candidates, mode
  ${CLIENT_BIN} start <path> [options] <request> Start a team session on the request; prints the lead's id
      --preset <name|id>          a preset team (from \`presets\`), in this project or any other
      --team <name|file>          a team file of the project (name or .conductor/teams/… path); a preset name works
                                  too when no team file has it. Default: the project's only team, else the
                                  "Default team" setting
      --mode auto|team|delegation|none   this session's mode (default: the team's)
      --worktree <name>           run in a new worktree of the project instead of <path> itself
  ${CLIENT_BIN} start <workspace> --plan <file> [--phase <k>] [--entry <ref>] [<request>]
      --plan <file>               validate a plan relative to an existing workspace (no --worktree, --team or --preset)
      --phase <k>                 select a phase for a multi-phase plan
      --entry <ref>               earlier-phase evidence: a commit already in the workspace's HEAD history
      --wait [seconds]            then wait as \`wait\` does
  ${CLIENT_BIN} sessions                         Team sessions and their state
  ${CLIENT_BIN} runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]
                                                 Runs of every lead, newest first
  ${CLIENT_BIN} status <lead>                    A session: mode, run, members, pending brief, open question, last reply
  ${CLIENT_BIN} wait <lead> [--timeout seconds]  Wait until the lead stops working (default 540 s): it replied,
                                                 a brief waits for a person to confirm it, or it needs a permission.
                                                 A question from the lead to you ends the wait at once
  ${CLIENT_BIN} say <lead> <message>             Send the lead a message, as the person it works for;
                                                 it also answers the lead's open question
  ${CLIENT_BIN} confirm <lead>                   Confirm the brief and task plan waiting in team mode (as the panel's Confirm)
  ${CLIENT_BIN} approve <plan> [--phase <k>] [--entry <ref>] [--ttl 4h] [--project <id|path>]
  ${CLIENT_BIN} approve --list [--project <id|path>]  List approval records in the selected project
  ${CLIENT_BIN} revoke <id> | undo <id> [--project <id|path>]
                                                 In an owner terminal, enter the code shown in the Conductor panel
  ${CLIENT_BIN} approvals [--filter all|plans|ui|escalations] [--project <id|path> | --all-projects] [--limit n]
  ${CLIENT_BIN} approvals show <card-id>              Read one card in the same project scope
  ${CLIENT_BIN} approvals approve <card-id> [--revision <r>]
  ${CLIENT_BIN} approvals send-back <card-id> --note <text|->
  ${CLIENT_BIN} approvals retry <card-id> [--model <agent:model>]
  ${CLIENT_BIN} approvals take-over <card-id>
  ${CLIENT_BIN} approvals answer <card-id> yes|no
  ${CLIENT_BIN} approvals route <card-id> <workstream>[/<block>]
  ${CLIENT_BIN} approvals undo                       Undo the last eligible action
                                                 Changes need the panel-shown code in an owner terminal
  ${CLIENT_BIN} decisions list [--outcome decided|advice|sent-to-you|no-answer] [--limit n] [--all] [--json]
  ${CLIENT_BIN} decisions undo <id>                  Undo a Jev decision with the sidebar code in an owner terminal
  ${CLIENT_BIN} mode <lead> <auto|team|delegation|none>   Switch the session's mode (until auto has chosen)
  ${CLIENT_BIN} items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
                                                 Work items: label, status, title, stage, project, runs
  ${CLIENT_BIN} events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
                                                 Factory events: kind, text, item and run, newest first
  ${CLIENT_BIN} digest [--send] [--json]         Print the latest digest; --send builds and queues one now
  ${CLIENT_BIN} commands list [--project <id|path>] [--json]
                                                 Named commands: id, name, scope, last result and use count
  ${CLIENT_BIN} skills [--project <id|path>] [--json]
                                                 Show scanned skills and MCP servers, with project assignments if selected
  ${CLIENT_BIN} skills rescan [--project <id|path>] [--json]
                                                 Refresh and show the machine's skills and MCP server scan
  ${CLIENT_BIN} limits [--json]                  List this machine's active model limits, earliest expiry first
  ${CLIENT_BIN} limits clear <model|key>         Clear one limit by its exact launch model or agent:model key
                                                 Model aliases are not merged
  ${CLIENT_BIN} factory settings [--project <id|path>]  Read the project's current factory settings
  ${CLIENT_BIN} factory status|pause [--project <id|path>]  Read or pause one factory
  ${CLIENT_BIN} factory summary [--project <id|path> | --all-projects]  Read the factory header counts
  ${CLIENT_BIN} factory pause --owner [--project <id|path>]   Pause with the one-time owner code and record verified CLI attribution
  ${CLIENT_BIN} factory resume [--project <id|path>]   Resume with the one-time owner code shown in the panel
  ${CLIENT_BIN} factory pending [--project <id|path>]   Check actionable intake without listing it
                                                 Exits 4 when there is no actionable work and no overriding error.
  ${CLIENT_BIN} intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
  ${CLIENT_BIN} intake resume <request-id> [--project <id|path>]   Resume the original open-issue request, not a second Add
  ${CLIENT_BIN} intake abandon <request-id> --project <id|path>    Stop reconciling an unresolved create; the GitHub issue may exist
  ${CLIENT_BIN} intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>] [--project <id|path>]
  ${CLIENT_BIN} intake send <n…> [--project <id|path>]   Add the factory label to open issues
  ${CLIENT_BIN} intake add|send --outcome <id> [--project <id|path>]   Look up the original operation without resubmitting
  ${CLIENT_BIN} intake pending [--project <id|path> | --all-projects]
                                                 Exits 4 when there is no actionable work and no overriding error.
  ${CLIENT_BIN} intake sweep [--project <id|path>]
                                                 Sweep exits 1 if it reports any errors, even when skipped.
                                                 Otherwise it exits 4 if skipped (e.g. paused, quiet hours, off, busy or receipt-unwired), or 0 if completed, even with zero items.
  ${CLIENT_BIN} intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
                                                 Route with a one-time code from the Conductor panel
  ${CLIENT_BIN} routing list [--project <id|path> | --all-projects]
  ${CLIENT_BIN} routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
  ${CLIENT_BIN} intake automations [--create] [--project <id|path>]
  ${CLIENT_BIN} workstreams list|check [<id>]|presets|install <preset> [--as <id>] [--project <id|path>]
                                                 List, check or install project flows without overwriting existing files
  ${CLIENT_BIN} workstreams show [<id>] [--project <id|path> | --all-projects] [--json]
                                                 Show stages, live item counts and flow problems
  ${CLIENT_BIN} report <lead|run> [--open]       The run: brief, tasks, members and their results; --open shows it in Orca
  ${CLIENT_BIN} end <lead>                       End the session (its agents keep running in Orca)

  Add --json to any command for JSON. <path> is a project or workspace folder Orca knows; <lead> is the id \`start\`
  printed (a prefix is enough).

A typical run, for an agent driving it:
  ${CLIENT_BIN} start ~/code/app --team web "Add a dark mode toggle to the settings page" --wait
  ${CLIENT_BIN} start ~/code/app --preset "Fast pair" "Fix the flaky login test"
  # team mode: the lead first asks questions and records a brief; answer with \`say\`, confirm with \`confirm\`
  ${CLIENT_BIN} wait <lead>        # until the lead reports
  ${CLIENT_BIN} report <lead>      # what each member did`;
