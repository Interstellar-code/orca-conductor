<p align="center"><img src="assets/logo.png" width="128" alt="Conductor logo: an ivory baton and two gold strokes on a dark rounded square"></p>

# Conductor for Orca

![Run report of a real team run: the five members and their agents, the plan and signals, and the live data flow from the lead and members to the brief, task board, plan approval, team board and file claims](assets/images/run-report.png)

---

**Conductor** runs a request with a team of coding agents in [Orca](https://github.com/stablyai/orca). A **lead** agent talks to you; **members** run in their own Orca terminals, each on its own agent CLI and model (Claude, Codex, Gemini, OpenCode, …). The lead works in one of two collaboration modes, or picks one per request:

| Mode | Pattern | How it goes |
| --- | --- | --- |
| **Team** | MA-08, shared board | Intake with you first (the lead restates the request and asks), then a brief and a task plan you confirm. Members share a task board (dependencies, atomic claims, the plugin hands ready tasks to idle members), post on a team board (questions, findings, answers), claim the files they edit, optionally get their plans approved, and review each other's done tasks in a review round. |
| **Delegation** | MA-04, orchestrator–workers | The lead splits the request into self-contained packets, one per role; each member works alone in its own context and reports only to the lead, who sums up. |
| **Auto** | | The lead picks team or delegation per request; the first run fixes the session to that mode. |
| **None** | | No members: the lead works alone. |

Everything the team does is recorded as a **data flow**: who wrote into which part of the mode (the brief, the task board, plan approval, the board, file claims; or the split, the sub-agent contexts, the reports and the summary) and what each part handed to whom. The plugin shows it live.

### Software Factory

On macOS, the Software Factory takes manual requests or labelled GitHub issues and routes each item through a workstream: a flow of team stages, decisions, checks, and approval gates. The owner still merges and releases the work; the factory does neither on its own. This platform limit applies to the factory, not to ordinary team runs.

1. In the Orca project's root checkout, put your team files in `.conductor/teams/`, your flow definitions in `.conductor/workstreams/`, and your settings in [`.conductor/factory.json`](#project-files-conductor). The worker reads these from the project root, not a stage worktree.
2. List built-in flows with `orca-conductor workstreams presets`. Install one with `orca-conductor workstreams install development`, then use `orca-conductor workstreams list` and `orca-conductor workstreams check development` to verify it. Supply the preset's required teams and commands in the project root and check again.
3. [Choose an intake source](#intake-manual-and-github-label): queue a manual request with `orca-conductor intake add "<title>"` (disable `intake.github.enabled` for a manual-only project), or configure `intake.github.repository` and label an issue with the configured factory label. Check what is waiting with `orca-conductor intake pending`.
4. The next sweep picks up eligible work. An explicit target wins; otherwise the first matching [routing rule](#routing-rules) selects the flow, or the configured fallback handles the item. Team stages use the item's worktree. Watch the stage reports and review items that stop at [gates](#gates-limits-and-pause).

The **Conductor sidebar** is live:

- **Overview** shows project counts, work waiting for you, live teams and up to five direct runs. Recent activity combines routine intake sweeps into one row; the Factory Board’s Activity tab keeps each sweep. Pause or resume the focused project from the header.
- **Inbox** shows pending manual requests and GitHub intake. Prepare actions in **Factory Board → Inbox** and confirm them in the Conductor sidebar.
- **Approvals** gathers briefs, gates, decisions, routes and escalations that need an owner action.
- **Runs** starts or adopts an ad hoc team, pins the run in this workspace, and lists scoped runs. Open a row for its run report, or use `orca-conductor report <lead|run> [--open]`.
- **Open factory**, **Open Teams**, and **Open Archive** open the corresponding factory pages.

See the [CLI reference](#drive-it-from-other-agents-orca-conductor) for worker-backed commands. To wait for an ad hoc team from the CLI, add `--wait [seconds]` to `orca-conductor start`, or use `orca-conductor wait <lead> [--timeout seconds]` for an existing session. Both launchers print general help offline (`help`, `--help`, `-h`, or no arguments); `agent-team help <command>` still needs Orca. `orca-conductor version` (or `--version`) reports this CLI bundle's version offline. The external CLI accepts `--json` for help and version too.

Select **Open factory** in the Conductor sidebar to open the [Factory Board](https://github.com/Interstellar-code/orca-conductor/blob/main/docs/designs/project/Factory.dc.html) in an Orca editor tab. It has Overview, Inbox, Approvals, Workstreams, Teams, Runs, Archive, Activity and Settings. Approvals are read-only on the board; Settings changes are proposed there and confirmed in the sidebar. Use the sidebar for owner actions and to start or adopt a run. Archive can open a report, export it, reopen an item to the Inbox, or draft a follow-up (starting a follow-up lead asks for confirmation). Remote and non-Mac factory operation, Telegram, and follow-on decision and AI features are outside v1.0.

In sidebar **Runs**, **Stop** is available when Conductor recorded and can verify the run’s dedicated local agent terminals. Confirming Stop closes only those terminals, keeps the worktree, and parks any linked factory item. If Orca cannot confirm a terminal exit, close the listed agents yourself and use **I closed these agents** to confirm cleanup and unblock **Return to factory**. Other runs keep **End**, which forgets the session without stopping its agents.

In **Workstreams**, drag the canvas background or use the pan and zoom buttons to navigate a wide flow. With the canvas focused, use the arrow keys to pan, **+** and **−** to zoom, and **Home** to restore **Fit**. Fit starts wide flows at the left edge without shrinking below 80%.

Choose **Edit flow** to unlock the canvas in place, or **New workstream** to start with Intake linked to End. Reopening the Board restores the latest backed-up draft for that project; **Discard** clears the backup without changing the saved flow.

Preview the save or delete impact, then request the change. In the Conductor sidebar, focus the same local project, select **This project**, and confirm within 60 seconds. Review lists items that will return to the Inbox. Running teams and their worktrees are kept. Deleting keeps a copy of the file and does not change routing rules or links from other workstreams.

In **Settings**, review the selected project's effective configuration. **Open factory.json** opens the existing file in the project-root workspace, including when its contents are invalid; if no file exists, Settings shows the defaults without creating it.

In **Settings › Capacity**, set the project's items-in-flight limit (across all workstreams, excluding one-off runs) and a separate cap for each workstream. In **Settings › Agents**, set each agent's **At once** limit. The lowest of these three limits wins; agent sessions are counted across this Mac, and At once is checked when a stage starts. A limit of zero prevents new starts. Select **Review changes** and confirm in the Conductor sidebar to save changes to the project-root `.conductor/factory.json`. The header and Overview show the count as **N of M slots**. Lowering a limit stops nothing already running; new starts wait until capacity is available. In **Workstreams**, queued items held by a limit appear under **Waiting to start** with the reason; a waiting hand-off shows its reason on its running row. If `factory.json` cannot be read, the factory starts nothing in that project, waiting items show that reason, and Settings shows the read error without changing the file.

### Settings › Decisions

Jev is optional and off by default. When connected and enabled with a published TypeSafe model, **Settings › Decisions** shows its connection status, default model, and each point’s **Mode**, **Sure at** (for advice and automatic decisions), and **Otherwise** fallback. **Settings › Agents** explains when Jev acts first on a usage limit. Board edits take effect only after you confirm them in the Conductor sidebar. When Jev is off or set to **Code rules only**, Decisions shows the fallbacks without the Mode and Sure at columns; the Agents setting keeps its existing rule.

From **Set up the API**, choose **Open Conductor sidebar** to open **Jev API connection** there. Since 0.15.1 the sidebar can save the key, refresh models, test the connection, disconnect and request recovery. Select a published model and test it before turning on **Use Jev for decisions**. Model and enable changes made in this sidebar sheet save there directly, without a separate board review. **Disconnect** asks for confirmation. The fake-provider tests do not establish that the real provider and installed app work together; that check is still pending.

The TypeSafe key belongs in the macOS Keychain, not in `.conductor/factory.json` or a CLI command. TypeSafe receives only the question and its allowlisted text fields, with recognized credentials and paths outside the repository scrubbed; never screenshots or recordings. A stranded request blocks model discovery and connection tests until it settles or a verified owner can recover it. Recovery is refused unless the worker can prove that the request holder is gone; restart or elapsed time is not proof. Abort and recovery cannot recall a sent request: TypeSafe may still process and bill it.

### Jev at the decision points

A definite rule wins. If the rule cannot decide, the worker can ask a connected Jev to choose from the options it supplies. In **Decide**, it applies a valid answer only when the score meets or exceeds **Sure at**. A lower score keeps the answer, score and note as advice and uses the existing fallback. With **Advise**, Jev's answer is never applied: the point's fallback applies. In a command check, that means a result Jev only advises on follows the Command check fallback (by default it goes to you), whatever the exit code. Missing input, an invalid reply or a provider failure uses the existing fallback. With Jev off, disconnected, set to the `rules` model, or disabled for the point, the factory behaves as it did in M5 for that point without asking TypeSafe.

| Point | When Jev can help |
| --- | --- |
| Route (`route`) | Suggest or pick an eligible workstream and block when no target or rule matches. An owner's pick takes precedence. |
| Duplicate check (`dupe`) | Flag a likely duplicate for owner review before routing. Only the owner can confirm and close the GitHub issue. |
| Plan check (`plancheck`) | Choose among several candidate plans. The selected plan still has to pass validation. |
| Stage exit (`exit`) | Resolve an unclear `checks-then-jev` exit. A definite pass or fail stands. |
| Command check (`cmdcheck`) | Judge the output of a check configured to use Jev. With `exit-then-jev`, exit zero passes without asking. Manual and run-mode commands never ask. |
| UI check (`uicheck`) | Pass or send back an undecided test attempt using only text labels, steps and failure flags. Advice stays with that attempt. |
| Docs check (`docscheck`) | Judge a docs decision with no rule, using changed file names and a bounded diff. |
| Role start (`rolestart`) | Decide whether a Jev condition holds or help when the role's command cannot decide. |
| Stuck (`stuck`) | On a usage limit, pick an eligible fallback model or wait for a known reset. On certain escalation cards, suggest retrying or taking over without acting. |
| Plan (`plan`) and review (`review`) | Offer advice after a Plan approval or other review gate card exists. Never advise on the Release gate. |

Jev cannot merge, release or ship, delete anything, or approve the Plan or Release gate. Passing a plan check or stage exit is not gate approval.

Decision history distinguishes `jev-decided`, `jev-advised`, `jev-below-threshold` and `jev-unavailable`. An applied decision and its consequence share a decision ID. An owner Undo is recorded separately as `jev-undone`.

### Jev in Approvals and Inbox

While Jev is connected and on, waiting plan gates, UI checks and escalations can show **Advice only** in the Factory Board and Conductor sidebar **Approvals**. The box shows the answer and score, and any note appears as a chip. Advice does not answer the card or change your actions.

Under **Waiting on you**, the board’s **Decided by Jev** list shows the latest two applied decisions and the full count. The sidebar’s **Decided by Jev today** line opens board Approvals. To undo, use **Undo** on an eligible decision in sidebar **Approvals**; the installed board directs you there. Undo is available for at most 24 hours and may close sooner, for example when dependent work has been released. The decision stays in the list if the worker refuses Undo. It is marked undone only after reopening is confirmed.

In the board’s **Inbox**, **Conductor decides (Jev)** leaves routing to the factory: intake rules still run first. A route picked by Jev can show its score. If an item is held as a suspected duplicate, review it in sidebar **Inbox**. **Not a duplicate** sends it on to routing. **Same as #33, close it** (using the candidate’s actual number) closes the GitHub issue with a comment only when you choose it. An unconfirmed close leaves the item held and shows a warning.

If Jev has never been connected, Approvals and Inbox show no Jev advice, history or routing options. Disconnecting hides live advice and the Jev routing option, but past decisions and route chips stay visible. Eligible Undo and any already-held duplicate reviews remain available in the sidebar. For a project with an existing connection or setup state, **API connection** in sidebar **Approvals** opens the connection sheet.

### Jev in Overview, Activity and Archive

When Jev is connected and on, select the **Conductor ⇄ Jev** node in Factory Board **Overview** to see recent questions, answers, scores and outcomes. The badge and popover show the same count of decisions made today. The popover links to **Settings › Decisions** and to **Activity** filtered to **Decisions**. Sidebar **Overview** shows how many more decisions Jev made today, advice on waiting checks, and recent activity. The daily digest adds **Jev decided N, you undid M** when Jev acted during that window, even if nothing else happened.

In **Activity**, the **Decisions** filter appears when there is a Jev event in scope. It shows the recorded decision, advice and any Undo status; ordinary engine decisions stay under **Conductor**. On current installs, use **Open Conductor sidebar** and go to **Approvals** for an eligible Undo. A refusal leaves the row visible with the reason. A pending Undo does not mean the item has reopened.

In **Workstreams**, live settings show **Rules, then Jev**, **Checks, then Jev** and the relevant **Sure at** score. In the Teams wizard and standalone team editor, **Checked by** offers **Jev** and **Command, then Jev**; only an unclear command result goes to Jev in the latter case. In **Settings › Commands**, **Pass or fail by** adds **Exit code, then Jev** and **Jev reads the output**.

When Jev is off or disconnected, live controls disappear without clearing saved choices. Workstreams shows **Team lead decides**, Commands shows **Exit code decides**, and role starts show **Command** or a disabled **Unavailable check** for a saved Jev-only check. After disconnect, Activity history and eligible Undo remain, as do saved command verdicts and the run’s decisions in **Archive › Decisions and checks** and its Markdown export.

Before the first connection, ordinary views show no Jev labels outside **Settings › Decisions** and the API setup sheet. **Local model** and the `order` and `inject` decision points are not offered.

### Jev decision history and Undo

```sh
orca-conductor decisions list
orca-conductor decisions list --all --outcome decided --limit 20 --json
orca-conductor decisions undo <id>
```

`decisions list` defaults to the current project. It shows the answer and score (if any) and whether Jev decided, gave advice, sent the choice to you, or returned no answer. Use `--json` to also see the question sent to TypeSafe. The decision log records what changed. The per-project files live under `~/.orca-conductor/decisions/` on this Mac, not in the repository. They do not contain the TypeSafe key, screenshots, or recordings. Turning Jev off or selecting `rules` stops new entries without hiding history or removing an available Undo.

To undo a decision, run `decisions undo <id>` in an interactive owner terminal outside an agent session. Enter the one-time code shown in the Conductor sidebar at the terminal prompt, not on the command line. Undo puts the item back at the decision point, waiting for you. It stops any run that decision started without resetting, cleaning, or deleting its worktree. If the run or a retired UI tester has not confirmed that it stopped, Undo stays pending and the item or check has not reopened yet.

Current installs do not supply the proof needed to close the original terminals for Jev Undo. The worker does not close them by ID alone. After a confirmed logical stop and reopen, automatic terminal cleanup is limited to three attempts in total. If cleanup is still incomplete, Undo keeps a warning naming the failures. The closed run can then be archived once the Undo audit is recorded; the warning does not mean the terminals were closed.

Only the newest standing decision that applied a change can be undone, within 24 hours of that decision. Undo is refused after an owner gate, after shipping, or if the same or a later UI check has released dependent work or handed off the stage. Decisions that did not apply a change have nothing to undo. `decisions list` shows the reason for a blocked or pending Undo. This is separate from `approvals undo` and its “until the next block starts” rule.

### Settings › Commands

In the Factory Board, select your local project and open **Settings › Commands**. Use **+ New command** or select an existing command. Enter a name, a terminal script (up to 2,000 characters), a scope (**Factory** or one workstream), and a timeout (1–120 minutes, default 10). Orca runs the script as typed in a new POSIX `sh` terminal on this Mac. A failing line does not necessarily stop the next line. Orca quick commands cannot be imported.

**Save** and **Remove** propose a change to the project root's `.conductor/factory.json`. In the Conductor sidebar, select **This project** for the same project, review the exact before and after (including the full script), and select **Confirm save**. Declining, cancelling, or letting the review expire does not write anything. If the file changed, **Reload** and review a fresh proposal. If `factory.json` is damaged, Settings shows the error and any last readable commands are read-only.

**Used by** lists workstream steps, team exit checks, role starts, and any UI-testing references already in the file. Clear all uses before removing a command; narrowing its scope is blocked if a use would fall outside the new scope. Removal is blocked while a command is running or if Conductor cannot check its uses. Workstream and role-start fields link back to Commands and show **Last run** when available. **Back to Workstreams** and **Back to Teams** restore the originating Board context; the Teams wizard keeps unapplied edits. The standalone team editor opens the root workspace's Board without a back chip and keeps its own draft.

**Run now is unavailable on current Orca installs**, including regular Git installs and development loads. The worker needs host-authenticated proof, bound to that worker instance, that the installed host excludes development impersonation of the sidebar (or independently verifies the owner outside that bridge). It also needs verified sidebar provenance whenever it issues or accepts a launch approval. Current Orca supplies no such proof; the worker refuses before issuing an approval or starting a terminal. A trusted test host exercises the path but is not evidence that an installed build supports it.

Where verified launch is supported, **Run now** requests a separate, one-minute sidebar review of the saved script, exact canonical project-root working directory, scope, timeout and result policy. Only **Run command** there can start it. A changed command, settings file, directory identity, or lost authority requires a fresh request; decline and expiry do not launch. Acceptance is not a pass. The requesting Board shows progress and the actual outcome; closing the editor does not cancel execution. A Settings launch is independent of Factory Pause and never moves a work item, answers a gate, or advances a stage. Factory block and exit commands run in the item's worktree. Named role-start checks use the team lead’s workspace.

**Last run** survives restart. Conductor keeps one latest completion per project and named command in the install's private `command-results.json`, including recorded start failures. Inline one-offs do not appear in that history. Removing a command clears its result, even if its ID is reused later. During recovery, a known Settings terminal is observed rather than relaunched. If Orca cannot confirm a launch outcome, the Board shows **interrupted**, not **running** or a pass. The command may still be running. Across restart, **Run now**, workstream command steps, stage exit checks, and role-start checks cannot run that same command again, and you cannot remove it. Checking or closing a terminal yourself does not clear the guard, and Conductor does not retry the launch. A past **interrupted** result without that warning is history, not a current block. A leftover namespace lock needs [owner-assisted recovery](#how-it-works); restart alone does not clear it.

```sh
orca-conductor commands list [--project <id|path>] [--json]
```

This lists the saved command ID, name, scope, last result, and use count for one local project (or reports when uses could not be checked), not the shell text or any approval token. There is no CLI launch, mutation, or owner-code route for commands.

**Result files.** Exit code decides by default. With a verified runtime, **Script writes a result file** opts in to a verdict from JSON with a boolean `ok` and optional text `summary`. Conductor passes the absolute path as `CONDUCTOR_RESULT_FILE`. For Settings runs, the sidebar previews a fresh private `result.json` under the install state directory, outside all checkouts. Automated commands use `.conductor/runs/<run>/result.json` inside the verified run worktree. A confirmed completion can use a valid file verdict instead of the exit code; missing or unsafe output is unclear, not a pass. Conductor checks its own file reads and cleanup. It does not sandbox the script or stop the script from writing elsewhere, including through an absolute path redirected by a concurrent checkout replacement.

Normal activation supplies no verified Node child runtime, so the file-mode switch is hidden even on installed builds. A saved file-mode command shows **This host cannot verify result files. This command cannot run here.** Automated block, exit and role-start consumers refuse that saved mode before terminal launch; they do not fall back to exit code. Injected Node tests prove the file protocol, not installed support. Positive installed results remain unverified.

### Run command on a run

In the Factory Board's **Runs** report or the standalone run report, open **▷ Run command** to see eligible commands from the project's current Settings › Commands list. Factory-wide commands appear on every run; workstream-scoped commands appear for a run's workstream. A run without an item sees factory-wide commands only. The list is read again when opened. Ended and archived runs cannot run commands.

**Run command is unavailable on current Orca installs.** Before a real launch is enabled, Orca must prove both owner and sidebar identity and reliable recovery of the command and its descendants. A Board or report selection only proposes the saved command; on a supported host, the Conductor sidebar alone reviews the complete script, canonical run worktree, scope, timeout and exit-code policy before approval. A changed run or command, a declined or expired review, or lost authority requires a fresh request. The CLI cannot launch or approve commands.

A confirmed command runs in that run's worktree, independently of Factory Pause. Only one manual command may run per run, and commands cannot run concurrently in the same worktree. A manual request that finds the worktree busy is refused; request it again after the work finishes. A zero exit code passes; a nonzero exit code fails, regardless of any saved result-file setting. A failed command's terminal remains open when it is safe to retain it; a pass or timeout closes it. The status shows the outcome, and **See it in Activity →** opens the run's Commands rows. Manual command rows are records only: they do not advance or fail the work item, answer a gate, or retry a stage.

If the run ends during execution, Conductor stops the command; cancellation is recorded only after termination is verified. An uncertain termination holds the command across restart until the host verifies the command and its descendants have stopped. Without installed journal proof, automated commands and Settings commands keep their released behaviour; only manual **Run command** is unavailable. When a witnessed command journal is configured and its state is unavailable or cannot be proven current, command starts are blocked and automated work waits. Do not replace the state or clear a reservation by hand; a restored backup alone is not proof of current state. Follow the [owner-assisted recovery guidance](#how-it-works).

**Mac QA (each check requires separate owner authorization):**

1. On a current install, add `e2e` and confirm Save in the sidebar. Verify the CLI listing, removal refusal for an in-use command, and picker links from Workstreams, Board Teams, and the standalone editor. Verify **Run now** is disabled. In an isolated test project with a saved file-mode command, verify the editor warning and that the automated check refuses before terminal launch without falling back to exit code.
2. Only with verified owner provenance, request **Run now**. Check the full script and canonical working directory in the sidebar, confirm once, and verify the outcome on the requesting Board and in the CLI.
3. Independently, only with a verified child runtime, exercise a file-mode automated command in a real run worktree. Verify `CONDUCTOR_RESULT_FILE` names the fixed `.conductor/runs/<run>/result.json` in that worktree. Use a file verdict opposite to the raw exit code and verify that **Last run** reflects the file verdict and retains the actual exit code. Without the required host proof, checks 2 and 3 are blocked, not passed.

**M6 settings compatibility.** `factory.json` stays at version 1. Unchanged saves preserve the file; unrelated writes do not insert absent M6 options or remove explicitly stored defaults. Absent command options mean `judge: "exit"` and `resultFile: false`. See [Settings › UI testing](#settings--ui-testing) for the UI-testing defaults. Missing `archive.evidence` means `"keep"`, not 30 days. Jev defaults to off with no model selected; `model: "rules"` is effectively off even if enabled. No `decisions.<point>.mode` or `.threshold` is filled in.

**Rolling back to a build before M6.** Before downgrading, settle outstanding command runs and reviews on the current build, then stop it and back up the project settings and private namespace. The preceding strict reader rejects M6 keys even when they hold default values. Use an untouched compatible settings backup or make a separate compatible copy without `commands[].judge`, `commands[].resultFile`, `uitest`, `jev`, `archive.evidence`, or M6 decision `mode` and `threshold` keys. Keep the existing named command IDs and references when carrying changes back. Removing `resultFile: true` changes how a script passes: review those uses and keep affected automation stopped until it is safe to judge by exit code. Validate the compatible settings on the older build before letting it start work. Preserve the upgraded copy and command state for re-upgrade; don't erase the journal or clear a reservation to force rollback. Do not run an older worker against upgraded intake state. This rollback does not move `.conductor/` back to `.agents/`.

### Settings › UI testing

On the Mac Factory Board, open **Settings › UI testing** for your project. **App under test** sets an optional HTTP(S) address, a factory-wide terminal start command, and a readiness wait. **UI testers** lists Orca browser and Orca computer use, plus the agent skills, MCP servers, and factory-wide terminal commands you mark and offer to roles. The app start command is not offered as a tester. Orca computer use needs Accessibility and Screen Recording permission for Orca on this Mac; Conductor cannot check those permissions. An in-use tester cannot be hidden or removed, even if the referencing team is set to **None**. Select **Review changes** and confirm in the Conductor sidebar. **Saved** appears only after the worker writes the settings.

In the Board's Teams wizard or the standalone team editor, turn **UI testing** on for a fixed role (not the lead or a candidate). In the standalone editor, select the project whose settings the team uses. A collaborative team with an enabled role gets a **UI testing** step with the shared app details and up to three offered testers per role. The team page's **UI testing · N** summary shows the picks. An enabled role without a tester blocks Next on that step and blocks Start and Save; a saved tester that is no longer offered warns without blocking. **Collaboration › None** hides the step and summary and skips the missing-tester check without removing the role's settings or picks. Switching back to Auto, Team or Delegation restores them and the check.

Skills or MCP servers brought in by testers appear as **Added by UI testing**, even with **Only these** selected. The role panel and the advice sent to the member use the same capability list; Conductor does not install these tools. Orca built-ins and command testers add no skills or MCP servers.

**Evidence** sets the screenshot preference and whether screenshots should appear on approval cards. The failed-test recording control is hidden when recording support is unavailable; there is no image-sharing switch or editable sharing limit.

The optional `uitest` key in `.conductor/factory.json` holds `app`, `testers`, and `evidence`. With no key, there is no address or start command, the wait is 60 seconds, only the built-in testers are offered, and the evidence choices are every step, recording off, and screenshots on the approval card. A fixed role's optional `Role.ui` in `.conductor/teams/*.team.json` stores `{ on: true, testers: [...] }`; saving the role with its switch off omits `ui`. Existing files without either key need no migration.

**Rollback:** back up the project settings and team files first. An older worker without `uitest` support rejects `factory.json` containing that key, so remove `uitest` from the copy the older worker will read. For a build before M6, also follow the broader rollback above. Older team editors drop `Role.ui` when saving; keep the upgraded team files if you want to restore the picks later.

### UI check and evidence

Only one UI-testing run per project uses the app at a time; the others wait before starting UI work. Conductor starts a configured app in that run's worktree, checks that the address responds and the owned app is still running, and stops it when the stage closes. With an address but no start command, it waits for the external app and leaves it running. With no address, the tester starts their own app.

A member launched for a UI-testing role can use:

```sh
agent-team evidence status
agent-team evidence add shot.png --attempt "<assignment binding>" --label "Menu opened" --step 2
```

Use `--failed` to mark a failing step. Save the original in the run worktree or the OS temporary directory; if `orca screenshot` returns a temporary path, add it promptly. Use the binding from the assignment for both `evidence add` and `agent-team task done T1 --attempt "<assignment binding>" --result "Checked the menu"`. Use the new binding if the task is sent back. Conductor copies the file without moving the original and keeps it with the run under `~/.orca-conductor/<ns>/evidence/<runId>/`, outside the checkout. Failed-step recordings are accepted only when supported on the Mac and enabled for the project. Supply `--seconds <n>` with the measured duration (over 0 and at most 60 seconds) for recordings only.

A finished testing task waits for a UI check before dependent work can start. A selected command tester can pass it with exit code 0 and no failed evidence on that attempt. Connected Jev in **Decide** mode can pass or send back an otherwise undecided attempt. If it does not decide, the default fallback makes the check wait for you. An undone attempt waits for your answer without asking Jev again; the worker never sends screenshots or recordings to Jev.

The **UI check card** appears in Factory Board and sidebar **Approvals**. It shows what happened, the screenshot count, and up to three labelled thumbnails, with text marking a failed step. If screenshots are hidden on approval cards, you see the count without thumbnails. A missing or unreadable image is labelled without blocking the other screenshots or actions. **Open run report** opens the report without answering the check. On the board, **Pass it** and **Send back to the team** take you to the sidebar to act. Only the owner can answer there: **Pass it** lets dependent work proceed; **Send back to the team** requires a note and reopens just that task.

The run report's **UI checks** section and the Factory Board's **Archive › Decisions and checks** show each task attempt separately, including retries and retired attempts. When retention deletes the files, the verdict and any known historical screenshot count stay in the record. Archive shows when the media was deleted.

**Export screenshots:** In the Archive, **Export › Screenshots (folder)** is for revealing retained evidence in Finder, not downloading a zip or writing into the checkout. The installed plugin does not yet reveal the folder in Finder or open full-size screenshots or recordings. Those two actions need separate visual checks on macOS. Thumbnails still display. The recording link is hidden when opening evidence is unavailable or no recording exists. Jev advice appears on waiting UI check cards, not in the run report or Archive evidence views. No screenshots or recordings are sent to Jev.

In **Settings › Archive › Evidence**, choose **30 days**, **90 days**, or **Keep with the run**, then review and confirm the change in the sidebar. The control says **Delete screenshots after** when recording is not supported. The impact line shows what the nightly clean-up would remove; it warns if runs are removed before their evidence retention period ends. A missing `archive.evidence` setting means **Keep with the run**. The nightly sweep does not remove evidence for a live run or one waiting for a UI check. Removing a run also removes its evidence, even with **Keep with the run**.

### What you get in Orca

- **Conductor panel** (right sidebar, robot icon): the scoped lists show the focused repository, including all its worktrees. Turn on **All projects** to include every repository. The panel remembers this choice when you reopen it.
  - **Approvals**: review cards oldest first with **All**, **Plans**, **UI** and **Escalations**. Waiting on you counts actionable briefs, plan, release and other gates, UI checks, escalations, decisions and routes. Use the actions on each card: confirm a brief, approve or send back with a note, retry or take over, answer a decision, or pick a route. After **Take over**, use **Open in editor** or **Copy path**. When offered, you can **Undo** until the next block starts. **Coming up** shows later approvals.
  - **Terminal approval requests** appear above the Approvals queue, regardless of project scope, and do not count as waiting cards. Select the **Terminal request** badge from any tab to see what the terminal asks to do, the code and its expiry, or choose **Deny**.
  - **Runs**: use **Start a run** to start a team or adopt an agent already running here. Choose a team file or preset, the mode, and this workspace or a **new worktree**. The pinned lead under **This workspace** shows the brief, mode and members; click a member to show its terminal or open the full run report.
  - **Overview**: see factory activity and what needs your attention.
  - **Inbox**: see incoming work and open the Factory Board for intake actions.
- **Factory Board**: use **Teams** for project team files and presets, and **Archive** to browse archived work and reports. The sidebar Runs tab's **All runs** view also lists closed runs.
- **Team editor**: `.conductor/teams/*.team.json` files open in a visual editor (Orca's Source view still shows the JSON). Select **Edit team** to change the name, goal, collaboration mode, lead, fixed roles or candidate pool, then **Save changes**. The team page keeps undo/redo, **Save as preset**, and **Start a session**.
  - **Chat or terminal**: for an agent Orca can open as a chat, each runtime (lead, role, candidate) has an **Opens as** choice: **Chat (GUI)**, Orca's own chat client, or **Terminal (CLI)**. claude, codex, grok, cursor, kimi and copilot default to a chat; pi and opencode default to a terminal, because a pi chat starts and stays idle on Orca 1.4.261; dsh (DeepSeek Harness) also starts in a terminal, and a dsh member with a model is started as its chat, the only place Orca passes dsh a model. Where Orca refuses a chat, the agent starts in a terminal instead and the run says so. A chat has no PATH from the launch hook, so its first message carries the `agent-team` command's full path, and the plugin's messages reach it as Orca mail.
  - **A model Orca won't pass**: when an agent can't take a model at launch (zcode, or dsh in a terminal), the plugin retries where the model works or without it, and the run says that the agent runs its own configured model instead.
  - **Models from Orca**: each model list offers the models Orca's own model picker shows for that agent, the ones of the account or gateway it runs on, with each model's name (for example `group/auto-claude-opus[1m]` · Claude Opus). The effort list follows the chosen model (Codex models that take `ultra` offer it). When Orca has no list for an agent yet, opening the list asks Orca to make one, as its picker does; an agent Orca can't list (not installed or signed in) keeps the plugin's suggestions, and the list says where it came from. Any model id can still be typed.
  - **pi models**: Orca passes pi only a `provider/id` model (`pi --list-models` lists them, with the provider). One provider's model can be written bare (`deepseek-v4.1-flash`) and is completed at start; the editor warns and names the choices otherwise. On an Orca that can't give pi a model at launch (before 1.4.261), a pi member starts in a terminal and the plugin adds pi's own `--model` and `--thinking` to its command line.
- **Run report**: a full-width tab per run: the data-flow diagram, members, a Kanban task board, the brief, plans, a chat-like team board with read progress, file claims; for delegation the split, sub-agent contexts, reports and summary.
- **`@team` in Orca's own new agent**: start any agent in terminal mode with a first prompt such as

  ```
  @team web auto
  Add a dark mode toggle to the settings page
  ```

  and it becomes the lead of the team `web` (a team file or preset name; optional when the project has one team), in the given mode (optional). Turn it off in Settings → Plugins → Conductor.
- **Status bar**: active runs, working members and briefs waiting for you; click to open the latest run report.

#### Sidebar preview with sample data

Build the panel and local harness:

```sh
npm run build
node dev/build-teams-harness.mjs
```

Open `dev/panel-harness.html?sidebar=runs` in a browser. The sidebar opens **Factory runs** when there are factory runs in scope, or **All runs** when only other active runs exist. A count below the Factory list links to **All runs** without counting the pinned run. A view you choose stays selected while the panel is open. **Ended today** counts runs that closed since local midnight, including the pinned run if it closed today, and shows up to 50. In Orca, **Open factory**, **Open Teams**, and **Open Archive** switch to the project's root workspace and open its Factory Board there. **Overview** shows the factory summary and pause/resume controls (use `&overview=board` to preview fixtures). To preview Approvals, add `&approvals=worker:factory` for worker fixtures or `&approvals=design:sidebar` for design examples, including a UI-check card. To preview the Inbox waiting list, open `dev/panel-harness.html?sidebar=shell-stubs&inbox=board`. In Orca, **Add in Factory Board** on the sidebar Inbox and **Add to inbox** on Overview open the focused project's Factory Board directly to Inbox.

### Drive it from other agents (`orca-conductor`)

Any agent or shell on the same host, inside Orca or not, can run tasks through a team with `orca-conductor`. Run **Conductor: Install the orca-conductor command** in Orca's command palette: it writes `~/.local/bin/orca-conductor`. The launcher follows the active Conductor installation after updates.

```sh
orca-conductor projects                                   # Orca's projects, their teams, the presets
orca-conductor presets                                    # the preset teams: lead, roles, candidates, mode
orca-conductor start ~/code/app --team web "Add a dark mode toggle to the settings page" --wait
orca-conductor start ~/code/app --preset "Fast pair" "Fix the flaky login test"
orca-conductor wait <lead>          # until the lead replies or asks you, a brief waits for a person, or it needs a permission
orca-conductor say <lead> "Keep the toggle in Appearance"     # answer the lead, as the person
orca-conductor confirm <lead>       # confirm a legacy non-factory team-mode brief
orca-conductor approve <plan> [--phase <k>] [--entry <ref>] [--ttl <4h>] [--project <id|path>]
orca-conductor approve --list [--project <id|path>]
orca-conductor revoke <id> [--project <id|path>] | undo <id> [--project <id|path>]
orca-conductor report <lead>        # the run: brief, tasks, what each member did
orca-conductor runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]
orca-conductor items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
orca-conductor events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
orca-conductor factory settings | pending [--project <id|path>]
orca-conductor commands list [--project <id|path>] [--json]
orca-conductor intake add|resume|issues|send|pending|sweep|automations [--project <id|path>]
orca-conductor sessions | status <lead> | mode <lead> <mode> | end <lead>
```

`start` takes `--preset` (a preset team, by name, id or a unique start of its name; it works in any project, even one without a team file), or `--team` (a team file of the project; a preset name also works when no team file has it), plus `--mode` and `--worktree <name>` (a new worktree). Without either it uses the project's only team, else the "Default team for @team" setting; `<lead>` is the id `start` prints, and a prefix is enough. Add `--json` to any command for JSON. Sessions started this way are ordinary sessions: they show in the Conductor panel and the run report. Worker-backed commands need Orca and the plugin running on the same host.

`runs` lists every run on this machine, whichever lead started it, live and archived: newest first, one line per run, ending with the `--cursor` to pass for the next page. `--scope` picks live (the default), archived or all; `--status`, `--outcome`, `--lead` and `--project` filter it; `--limit` sets the page size (1 to 200, default 50). An archived run needs no file read: the list comes from the live runs in memory and the archive's index.
`items` lists the factory's work items, newest first: one line with the item's label, status, title, current stage, project and run count; it takes `--status`, `--kind`, `--project <path>` and `--limit <n>`. `events` lists the factory's event log, newest first: one line with the kind, text, detail line, item and run; it takes `--limit`, `--item <id>`, `--run <id>`, `--kind <kind>` and `--before <id>`, and a page with more events ends with a `More: orca-conductor events …` line you can run to get the next page. Neither command writes.

### Skills scan

Conductor reads installed skills and Orca-registered MCP server names on this Mac. It keeps a machine-wide scan in `~/.orca-conductor/skills-scan.json`, including its scan time; it does not save skill contents, MCP commands, URLs, environment variables, or sign-ins. The worker scans in the background at startup. In **Factory Board › Settings › Skills**, see which agents can use each name and which roles or stages name it. Select **Rescan** after installing or changing a skill or server. A failed scan reports the problem and retains the previous entries rather than treating them as absent.

```sh
orca-conductor skills [--project <id|path>] [--json]
orca-conductor skills rescan [--project <id|path>] [--json]
```

Without `--project`, the commands show the machine scan without project assignments. MCP entries cover only servers registered in Orca: an unlisted server is unknown, not necessarily missing.

Before a stage with skills starts, Conductor refreshes a missing or older-than-30-minute scan, waiting up to 15 seconds. With `skills.stageCheck` set to `"escalate"` (the default), a trusted scan that shows a stage skill missing for every agent in the team stops the item with a `skill-missing` card in sidebar **Approvals**. Install the skill, **Rescan**, then choose **Retry** on the card; Rescan alone does not restart the item. **Take over** is also available. In **Settings › Skills**, choose **Start anyway and warn** to set `skills.stageCheck` to `"warn"`; select **Review changes** and confirm in the sidebar to save it.

A partially missing skill, an unreadable or stale scan, or a replacement launch warns instead of stopping. Activity says **could not check** when an agent or name cannot be checked. A role's own missing skills or MCP servers never stop a stage: the role warns, and the names remain in the member's instructions. The run report shows skills recorded when each member started and marks those known to be missing.

### Model usage limits

Conductor watches the visible terminal screen or latest assistant message when a lead or member stops working. The built-in phrases for Claude, Codex, Gemini, OpenCode and OMP come from [captured or documented CLI messages](https://github.com/Interstellar-code/orca-conductor/blob/main/docs/plans/M5S2-LimitsSpike.findings.md). Claude and Codex also need a failed turn for a phrase to count; a successful turn never counts. Two member start failures on the same model within 30 minutes can also flag a limit. That is a guess, not proof of exhausted credits.

Limits are shared across projects on this Mac and survive restarts in `~/.orca-conductor/limits.json`. A model limit affects that model; an account limit affects all models of that account. A limit expires at the reported reset time; if none is known, Conductor assumes it is free 60 minutes after the last hit. Add owner phrases in `agents.<agent>.limitPhrases` in the project's root `.conductor/factory.json`.

```sh
orca-conductor limits                    # active limits, earliest expiry first
orca-conductor limits --json             # details, including built-in phrases and verification status
orca-conductor limits clear <model|key>   # clear one recorded limit
```

Use the exact model name from launch, or the key `<agent>:<model>` (`<agent>:default` when no model was specified). If a model name matches more than one key, use the key. A damaged or unreadable state file is reported alongside any limits still known in memory. Clearing a record does not reset the provider's quota.

The member limit policy can wait, switch, or ask the lead. The current safe switch strategy waits until the member is proven idle, then leaves its tasks open and asks the lead to reassign them; it does not automatically start a replacement. Automatic replacement is available only after the owner verifies the required Orca shutdown and replacement checks and enables it.

For a factory lead, the policy can wait for a near reset or restart the stage on the next free model without spending a rework try. A restart waits for the old lead and its working members to stop before starting another team in the worktree. If the policy is `ask` or no model in the chain is free, Decisions › stuck (`decisions.stuck.fallback` in `factory.json`) decides whether to raise `out-of-credits` or hold the item for you. On either card, members can finish their current tasks, but the team takes no new tasks and the lead receives no notices until you choose Retry or Take over in Approvals. **Held for you** does not send a notification. An ad hoc lead is not restarted automatically: restart it by hand.

Before starting a stage, Conductor checks the lead and role agents in its team. If any are off in the project settings, the stage does not start and the item escalates as `agent-off`. An unreadable settings file also prevents a start.

### Fallback chains and limit messages on screen

On the Factory Board, **Settings › Agents** lists each agent's enabled models and default effort, its fallback chains, and the policy for a member that runs out. A chain has up to two fallbacks; **Limit messages** shows built-in phrases and lets you add or remove project-specific phrases. Changes remain drafts until **Review changes** proposes them and you confirm them in the Conductor sidebar. A damaged settings file cannot be edited this way.

The board header shows chips for up to three limited models, earliest reset first and unknown resets last; **+N more** indicates additional limits. Select a chip to open Settings › Agents. If limits cannot be read, it shows **Limits unknown** and Retry instead. In sidebar Approvals, **Retry on** names a model only when the worker supplies one; otherwise the action is **Retry**. Board Approvals are read-only and open the sidebar for action.

The run report shows recorded out-of-credits, waiting, and replacement states, including a replacement count when a member actually has a successor. With the current lead-reassign strategy it instead says the tasks returned to the lead, with no successor or replacement count. Activity records the move or return, and the Overview team card shows a reset wait or out-of-credits escalation.

In a team role, **Fallback model** optionally selects a model to try before the project's chain when automatic replacement is enabled; the default uses the chain in Settings. With the current lead-reassign strategy, the lead reassigns the open tasks instead. A team file without this setting is unchanged. The optional `Role.fallback` is stored as an agent and model in the team file. An older build strips that key when it saves the team; before rolling back, preserve a copy of the file if you want to restore the role fallback after upgrading again.

Capacity controls, quiet hours, notifications, command execution, UI evidence, and decision assistance are not part of this limits screen.

### Approvals queue

The queue lists owner briefs, gates, escalations, decisions and routes, oldest first. Member plans that team leads approve are shown separately; they are not owner actions. The `ui` filter is reserved for a later UI-check feature.

```sh
orca-conductor approvals [--filter all|plans|ui|escalations] [--project <id|path> | --all-projects] [--limit <n>] [--json]
orca-conductor approvals show <card-id> [--project <id|path> | --all-projects] [--json]
orca-conductor approvals approve <card-id> [--revision <r>]
orca-conductor approvals send-back <card-id> --note <text|->
orca-conductor approvals retry <card-id> [--model <key>]
orca-conductor approvals take-over <card-id>
orca-conductor approvals answer <card-id> yes|no
orca-conductor approvals route <card-id> <workstream>[/<block>]
orca-conductor approvals undo
orca-conductor factory summary [--project <id|path> | --all-projects] [--json]
```

`plans` includes briefs, gates, decisions and routes; `escalations` includes escalation cards. Filters change the displayed cards, not the counts. Waiting on you counts cards with an enabled owner action; an Open-only escalation still appears in the visible escalation count. `--limit` accepts 1–200 cards. The queue also shows the last action, coming-up items and member plans. `show` prints a card's revision and available actions; `--json` returns the full view.

For these CLI reads and actions, `--project` selects a project ID or workspace path, and `--all-projects` selects all projects. With neither, the CLI uses the project containing the current directory, or all projects if it cannot resolve one. The panel instead defaults to its focused project and remembers its All projects switch.

Actions require an interactive owner terminal outside an Orca agent session: request the action, inspect the details and one-time code in the Conductor panel, then enter the code at the terminal prompt. Actions accept the same project selectors; card actions also accept `--revision <r>` to require the revision from `show`. Retry can take `--model <key>` for an eligible model; disallowed, switched-off or currently limited models are refused. A send-back needs a note and is available only when the gate has a changes edge; `--note -` prompts for the note. A stale or unavailable card is refused. Legacy non-factory `confirm <lead>` remains separate.

`approvals undo` applies only to the last eligible gate approval or send-back, until the next block starts; shipping is final. A release approval follows its configured graph: a team-stage target ships immediately when `gates.runReleaseStage` is false and starts that team stage when true; command and End targets follow their graph. Take over stops factory work on the item, returns its worktree path and does not change or delete its files. `factory summary` reports Intake, automation status and last runs, In flight, Shipped this week, Escalations and Waiting on you for the same CLI project scope.

### Intake (manual and GitHub label)

Work enters the factory either as a manual request or as an open GitHub issue carrying the configured factory label. In **Factory Board → Inbox**, choose **This project**. Enter a title and details, choose a kind and optionally a destination, then submit. **Also open a GitHub issue** publishes the request to the displayed repository. To bring in existing issues, select them and send them to the factory. This adds the configured label. **Run sweep now** processes eligible intake without waiting for the next scheduled sweep.

Each Board action that changes data opens a one-minute review in the Conductor sidebar. Check the project, checkout, action, and exact request before choosing **Confirm action**. Open the sidebar manually if needed. **Decline** leaves the request unexecuted. Switching projects or changing the reviewed settings invalidates confirmation. Only one review can be pending at a time.

If you close the Board during a submission, reopen Inbox for the same project and check the result before submitting again. Use **Resume** to complete an existing request. If the worker never recorded it, **Return to draft** lets you edit it. The worker checks again before releasing the draft.

Review and acknowledge a completed batch. **Set batch aside** frees the Inbox for other issues when a label write is unresolved. It never retries the batch or clears the label reservations. Check GitHub before selecting the affected issues again. The sidebar Inbox list and **All projects** remain read-only.

Inbox flags similar open issue titles for review. **Not a duplicate** dismisses a suggestion. **Close as duplicate** asks you to confirm the issue numbers before closing anything on GitHub. **Open on GitHub** opens the repository’s issue list. Use **Copy GitHub link** if Orca cannot open it.

You can also use `orca-conductor` from any shell.

```sh
orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
orca-conductor intake resume <request-id> [--project <id|path>]
orca-conductor intake add|send --outcome <id> [--project <id|path>]
orca-conductor intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>] [--project <id|path>]
orca-conductor intake send <n…> [--project <id|path>]
orca-conductor intake pending [--project <id|path>]
orca-conductor intake sweep [--project <id|path>]
orca-conductor intake automations [--create] [--project <id|path>]
orca-conductor factory pending [--project <id|path>]
```

- **`intake add` / `intake resume`**: queues a manual request and prints its durable request id (`I` + 8 hex characters). `--details -` reads details from stdin; `--kind` defaults to `feature`; `--goes-to` accepts `conductor` or `<workstream>/<block>` (ids, or case-insensitive titles resolved to ids). With `--open-issue`, the request identity and original fields are persisted before creating the GitHub issue with the factory label; if creation is interrupted or fails, `intake resume <request-id>` resumes the same request in the same project without creating a second issue or accepting replacement fields. Use `intake add --outcome <id>` or `intake send --outcome <id>` to look up a durable operation outcome without resubmitting it.
- **`intake abandon <request-id> --project <id|path>`**: permanently stops reconciliation of an unresolved GitHub create in that project. It refuses a create still owned by an active worker. It does not create, edit, or close anything on GitHub: an issue may already exist or a previously sent create may still finish. The marked issue will not be admitted by intake. Abandon and lookup of the original Add both report `{ state: "abandoned", requestId, code, message }` with the last known create outcome.
- **`intake issues`**: lists open issues in the project's repository (`not-in-factory`, `next-sweep`, or `in-factory` with item id, status, and stage) with `--filter`, `--search`, and `--limit`. Counts (`notIn`, `in`, `all`) and title search cover every open issue across all pages before applying `--limit`. Read-only.
- **`intake send <n…>`**: adds the factory label to open issues (creating the label if absent, up to 50 issue numbers per call) and reports per-issue results (`labelled`, `already`, `not-open`, `not-found`, or `error`). It never removes labels or edits or closes issues.
- **`intake pending` / `factory pending`**: exhaust GitHub label pagination and report deduplicated pending counts (and Inbox lists for `intake pending`, plus blocked work separately). `factory pending` is the counts-only precheck used by automations. Both are read-only except for a deduplicated `sweep-ran` error event when a precheck fails. They show what is waiting, not what already happened: a request the sweep has already claimed is no longer listed, so neither command can tell you whether an earlier `intake add` or `intake send` committed. Use the `--outcome` lookup with the original operation ID for that.
- **`intake sweep`**: runs one intake sweep for the selected project: it discovers eligible intake, creates the item, routes it (the target stored on the item when it has one, otherwise the rule table) and records the route event. A claim only completes once that route receipt is acknowledged, so a routing failure leaves the work claimed and it is retried instead of lost. The worker runs the same sweep on its own for every project, so this is the manual entry point to the same path. It stays fail-closed: with both intake sources off, or with a routing receipt port that is not wired, the sweep only finishes work that is already committed (evidence-backed audit-only reconciliation) and never creates a new item. It then reports `skipped: "intake-off"` (both sources off) or `skipped: "receipt-unwired"` (sources on, routing not wired) and exits `4`, but only when there is no such audit work either; with committed work to reconcile it exits `0`, and `1` if that reconciliation or the routing failed.

**Exit codes (`orca-conductor`):**

| Code | Meaning |
| --- | --- |
| `0` | Success; for `intake pending` and `factory pending`, actionable work is waiting. |
| `1` | Error (`gh` missing or unauthenticated, no repository, network/rate-limit failure, damaged state, busy lock, invalid input, or partial sweep/send error). |
| `2` | Orca with the Conductor plugin is not running. |
| `3` | The plugin stopped answering during the command. The outcome of an `intake add` or `intake send` is then unknown: the command prints the original `attemptId` or `sendId` and a read-only `--outcome` command to look it up, in the same project and socket. Do not resubmit — a second `add` would create a second issue. |
| `4` | No work or skipped: nothing waiting, valid factory pause, quiet hours, intake off, or another sweep is already running. |

**GitHub CLI (`gh`) requirement.** GitHub intake calls `gh` with argument arrays (never through a shell), locating it via `ORCA_CONDUCTOR_GH`, then `PATH`, then `/opt/homebrew/bin` and `/usr/local/bin`. `gh` must be installed and logged in (`gh auth login`). Missing `gh`, missing authentication, missing repository configuration, network/rate-limit errors, and rejected labels stay distinct failures and are never reported as "no work" (exit 4): `intake issues`, `intake send` and `intake add --open-issue` exit `1` with the cause named, and `intake pending` / `factory pending` exit `1` when a GitHub failure leaves no actionable work of their own. When known actionable local work still waits, the pending commands exit `0` and report the GitHub error alongside it.

**Settings in `.conductor/factory.json`.** Read from the project's root checkout (not a stage worktree):

- `intake.manual.enabled` (default `true`): enable or disable manual intake.
- `intake.github.enabled` (default `true`): enable or disable GitHub label intake. Without `intake.github.repository`, pending checks and scheduled sweeps still work, and status reports GitHub `{ enabled: false, readiness: "unknown", error: null }`. Commands that explicitly require GitHub still report `no-repository`.
- `intake.github.label` (default `"factory"`): label that marks an issue for the factory.
- `intake.github.repository` (default `null`): `owner/repository` for GitHub intake.
- `intake.sweepMinutes` (default `5`, range `1`–`60`): how often the worker sweeps each project on its own, in minutes. The same interval is what the `intake automations` specification asks for.
- `gates.planApproval`, `gates.reworkLimit`, `gates.escalateAfterHours`, `gates.runReleaseStage`: the gate and guardrail settings, listed under [Gates, limits, and pause](#gates-limits-and-pause).

The following sections have defaults even when absent. Sections at their defaults are omitted when settings are saved. Older workers reject a file containing any of these keys; a file without them remains readable by older workers.

- `agents` (default `{}`): per-agent settings; an entry defaults to `on: true`, `models: []`, `defaultEffort: null`, `atOnce: null`, and `limitPhrases: []`.
- `fallbacks` (default `{}`): model keys mapped to up to two distinct fallback model keys; a chain cannot contain its own key.
- `onLimit` (default `{ "policy": "wait-or-switch", "waitMaxMinutes": 30 }`): `switch` switches immediately; `wait-or-switch` waits for a known reset within the limit, otherwise switches; `ask` leaves a member's decision to the lead and a factory lead's to Decisions › stuck. A model is waited on at most once per run. See [Model usage limits](#model-usage-limits) for member reassignment and lead restarts.
- `capacity` (default `{ "itemsInFlight": 6, "perWorkstream": {} }`).
- `quietHours` (default `{ "enabled": false, "from": "22:00", "to": "07:00" }`).
- `stallWatch` (default `{ "enabled": true, "silentMinutes": 15, "maxNudges": 2 }`).
- `digest` (default `{ "enabled": true, "at": "18:00" }`).
- `notifications` (default `{ "gateWaits": true, "escalations": true, "limits": true, "escalationIssueComment": false, "duringQuietHours": "hold" }`).
- `skills` (default `{ "stageCheck": "escalate" }`).

See [Notifications and daily digest](#notifications-and-daily-digest), [Skills scan](#skills-scan), and [Quiet hours and stall watch](#quiet-hours-and-stall-watch) for these settings.

Pause state is stored separately per project in `~/.orca-conductor/factory-state.json`. A valid pause stops claims and background audit replay. `intake pending`, `factory pending`, and `intake sweep` exit `4` ("The factory is paused, so the sweep waits."). Explicit Add and Send still work and can record their own confirmed effects. Corrupt or unreadable pause or settings state fails closed with exit `1`; a precheck may record an operational error without replaying intake audits.

**Upgrading intake state:** Stop the previous worker before starting the new one against the same state directory. Existing queue records and receipts remain readable in the new version. The first new Add binding places a format fence in `intake/` before checking legacy attempts, so an older worker refuses new Add bindings instead of risking duplicates. This does not cancel already dispatched operations. Do not downgrade against upgraded state or remove its fence: keep the upgraded state for recovery, and downgrade only using an untouched pre-upgrade backup after reconciling any GitHub effects since that backup.

**Automations (`Intake sweep` and `GitHub label trigger`).** Both automations come from one specification produced by `orca-conductor intake automations`:

1. **Worker creation (`orca-conductor intake automations --create`)**: asks the worker to create the automations through Orca when the host supports worker creation.
2. **Owner setup (`orca-conductor intake automations`, read-only)**: checks existing automations and prints S0-verified owner installation commands or exact Orca UI steps (with absolute executable path, project, repository, and cadence) when verified. Where S0 has not verified a working worker or owner installation path, the command explicitly reports setup as **unverified** rather than printing an unverified fallback.

### Gates, limits, and pause

A `gate` block parks an item for you to decide. Its states are:

| State | What it means |
| --- | --- |
| `waiting` | The item is `needs` and waits at that gate. |
| `approved` | You approved it; the item follows the gate's approved edge. |
| `sent-back` | You sent it back along the gate's changes edge. |
| `escalated` | The gate timed out. The item's status is `escalated` (the item view shows `timed-out`), it is still at that gate, and you can still approve or send it back. |
| `skipped` | Plan approval is switched off, so the gate was passed automatically. |

A gate that waits past its `timeoutHours` escalates: it never approves on its own, and no approval is recorded unless you grant one. Escalation never kills the work — the item stays where it is, and the team keeps running.

Approving a **release**-purpose gate ships the item only when its approved target is a team stage and `gates.runReleaseStage` is `false`. Any other approved target follows its own edge: Support's Release gate goes on to `End`, and a custom Release edge to a command runs that command. With `gates.runReleaseStage` set to `true`, the Release team stage runs first. Only the engine emits `shipped`, and only after the work actually shipped.

**Rework limit and Retry.** The rework limit counts the rounds for one workstream and block together: the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default `2`). A machine-driven loop that fails past the limit escalates the item instead of looping. On a `rework-limit` escalation, **Retry** adds exactly one extra round (shown as `extra`) on top of the base limit and says which round it starts ("Round 3, one past the limit"). Retry is also available for `command-stopped`, `out-of-credits`, `agent-off`, `skill-missing`, and **Held for you**; a limit, agent-off or skill-missing retry does not add a round. A Retry needs the owner's verified authority; a stale or direct Retry is refused without changing anything.

**Escalate after.** `gates.escalateAfterHours` (default `4`, range `1`–`168`) is how long an item may sit in one stage before the engine tick escalates it once (`stage-time`). The team is not stopped, and the escalation waits for you. [Stall watch](#quiet-hours-and-stall-watch) is a separate limit for a silent team.

**Pause and Resume.** The sidebar header pauses or resumes the focused project directly, including when All projects is selected; it does not pause all projects. The paused banner appears across tabs and shows held work. `orca-conductor factory pause [--project <id|path>]` can also pause one project, and `factory status` shows its state and held count. Activity records plain CLI pauses as unverified socket requests. To record a verified CLI pause, run `orca-conductor factory pause --owner [--project <id|path>]` from an interactive owner terminal and enter the one-time code shown in the panel. Resume is an owner action from the panel or `factory resume` with the one-time code. While paused, the factory starts no new stage, automated command, decision, or intake sweep, and running teams finish their current stage. A labelled issue or manual request is not lost: the first sweep after Resume takes it.

For a batch, select **All projects** on the Factory Board and choose **Pause all projects** or **Resume all projects**. The Conductor sidebar shows the local projects, checkout paths, and current states before you approve or decline. Each project is handled separately; the Board names any failure and shows a combined state only when it can read every project in the batch. **Retry** reads the state again without repeating a change.

**Gate settings in `.conductor/factory.json`.** Read from the project's root checkout, and a change applies on the next check without a restart:

- `gates.planApproval` (default `true`): when `false`, a gate whose `purpose` is `plan` is skipped automatically and records a `gate-skipped` event naming this setting. A `release` or `review` gate, or a gate with no `purpose`, ignores this switch.
- `gates.reworkLimit` (default `2`, range `1`–`5`): the base rework limit for blocks that set neither a link `max` nor a block `reworkMax`.
- `gates.escalateAfterHours` (default `4`, range `1`–`168`): how long an item may sit in one stage before it is escalated.
- `gates.runReleaseStage` (default `false`): when `false`, an approved release gate whose target is a team stage ships directly instead of running that stage.

Merge and release, and one item per worktree, are always on.

### Quiet hours and stall watch

In **Factory Board › Settings › Automations**, configure each project's quiet hours and stall watch. Changes are drafts until **Review changes** proposes them and you confirm in the Conductor sidebar. The settings are stored in the project root's `.conductor/factory.json`.

**Quiet hours** are off by default, with `22:00` to `07:00` prefilled. Times are local to the Mac, in `HH:MM`; a window can cross midnight, and equal times make it empty. During the window, new stages, rework, retries, decision blocks, commands, queued starts and intake sweep claims and routes wait. Manual requests and owner routing decisions can still be recorded. A sweep already admitted finishes its claim. Held work starts automatically after the window, in queue order; no Resume is needed. Pause takes precedence if both apply.

Running teams and commands continue, as do PR checks, staffing and limit recovery. Gates still wait for you: your decision can be recorded, but its continuation waits. The gate-timeout and stage escalate-after clocks do not run in quiet hours; after the window, unfinished items get a fresh clock from its end. Stall watch continues during quiet hours. Notifications are held until quiet hours end by default.

`orca-conductor intake pending` and `orca-conductor factory pending` exit `4` during quiet hours, reporting `paused: false` and `pausedReason: "quiet-hours"`; a paused project reports pause instead. `factory status` shows the hold and its end. The Board and sidebar show a quiet-hours banner, and Activity records the beginning and end of each window.

**Stall watch** runs as **Conductor · no agent** for factory teams, not ad hoc runs. It is on by default: after 15 minutes without progress it nudges the lead, again after 30 minutes, and escalates as `stalled` after 45 minutes. The silence window and number of nudges are project settings; a busy lead is not interrupted and an unsent nudge is retried. Progress includes board posts, task and member changes, file claims and meaningful screen or chat changes; a moving spinner or timer alone does not count. Progress resets the silence episode. Time paused, waiting for the owner or a model reset, or with the worker stopped does not count as watched silence.

A stalled escalation leaves the team running and offers **Take over**, not Retry. Each delivered nudge appears in Activity. The lead decides how to respond; stall watch does not restart or reassign the team.

### Notifications and daily digest

In **Factory Board › Settings › Notifications**, choose whether gate waits, escalations and credit limits send Orca notifications. Changes are drafts until you review them and confirm in the Conductor sidebar. By default, notifications wait until quiet hours end; turn off **Hold until the hours end** to send them during quiet hours. A paused factory outside quiet hours still sends notifications. Several due notifications can be combined into one summary.

The escalation row also offers **Also comment on the GitHub issue**. It is off by default because the comment is public; when enabled, an escalated GitHub item gets a fixed comment explaining why it needs a decision. Manual items do not get a comment. A comment failure does not block the Orca notification, and a comment still waiting for a retry is dropped when you turn the option off.

The daily digest includes shipped work and items waiting for you, grouped by project. Set its time and switch in **Settings › Automations**; the default is 18:00 local time. **Something ships** in Notifications controls the same digest switch. Open its Activity row to see the digest. `orca-conductor digest` prints the latest digest; `orca-conductor digest --send` builds and sends one now. The notification outbox and saved digests are machine state in this Conductor install's data directory under `~/.orca-conductor/`, not in a repository. The latest 14 digests are kept.

Notifications are nudges; Approvals and Activity are the records. A notification may be lost while Orca is closed, and neither a click target nor a sound is promised.

### Routing rules

Routing decides where an item enters the factory. Three paths, in order: a target you picked yourself or that is already stored on the item, then the first matching rule in the rule table, then the configured fallback when no rule matches. The table lives in `routing.rules` in `.conductor/factory.json` and is read from the project's root checkout on every routing call, so an edit applies at once.

**How a rule matches.** A rule pairs a `when` condition with a `goesTo` target. Inside one field the values are alternatives: `labels: ["bug", "crash"]` matches an item carrying either label. Across fields all of them must hold: `labels: ["ui"]` and `kinds: ["bug"]` matches only a bug carrying the `ui` label. Labels match on the whole label, trimmed and case-insensitive, so `Bug ` matches `bug` and `debug` does not. `filesUnder` matches a path the item's text mentions when it sits under that directory, so `src/ui/` matches `src/ui/panel/a.tsx` but not `src/uix/a.ts`.

**First match wins.** Rules are tried in the order they appear in the table, and the first active rule that matches decides. A rule whose workstream has no flow file, or a flow that fails validation, is inactive: it is skipped and never hides a later rule that does match.

**An explicit target wins.** A target you picked yourself is used as given and the table is not consulted. Automatic intake uses the target stored on the item when it has one; `--auto` ignores that stored target and forces the table. Routing records the entry — the workstream and the stage the item enters at — and the workstream engine runs the item from there; routing itself starts nothing.

**The default table.**

| When | Goes to | First stage |
| --- | --- | --- |
| label: bug | Support | Triage |
| label: feature or enhancement | Development | Planning |
| label: documentation | Docs | Write |
| kind: bug | Support | Triage |
| kind: feature | Development | Planning |

A manual request ("Conductor decides") runs the same table: it carries no labels, so the kind rules decide — a feature goes to Planning and a bug to Triage. A chore matches nothing and waits for you.

**The Route decision.** Support's preset flow starts with a decision that asks which kind of bug it is, and that decision is rule-driven: a `ui` label or a file under `src/ui/` means UI, everything else means code. **Yes is code** (the item continues to Triage) and **no is UI** (it goes to UI fix). An item with no signal at all answers yes and goes to Triage instead of waiting for you. A rule route enters Support at its Start block, so the item reaches that decision; a pick of Support › Triage enters at Triage and skips it. The engine evaluates the decision when it runs the item — the "First stage" column in the table above only names the first team stage the flow reaches from the entry, it does not run it. A custom rule table or a changed fallback can change any of these outcomes.

**When nothing matches.** The `route` decision point's fallback (`decisions.route.fallback` in `factory.json`, default `send-to-owner`) decides what happens next: the item stays in the Inbox as **needs** with the reason "No routing rule matched" until you pick a target for it, or it is **escalated** with the same code. An item that cannot be routed at all — no project, an unknown workstream, a flow that fails validation, or a block that is not in the flow — is escalated, with the reason recorded on the item.

**Edit rules in the project configuration.** Edit `routing.rules` directly in [`.conductor/factory.json`](#project-files-conductor). The CLI can only read and test the rule table.

```sh
orca-conductor routing list [--project <id|path> | --all-projects]
orca-conductor routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
orca-conductor intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
```

- **`routing list`**: prints the project's rules with their workstream, first stage and the fallback, and marks a rule whose workstream has no flow as inactive.
- **`routing test`**: evaluates the table against the facts you give and prints the outcome, so you can check a rule before you trust it. Read-only.
- **`intake route`**: routes one item, to the target you name (ids, or case-insensitive titles such as `Support/Triage`) or, with `--auto`, to whatever the table decides. It needs a verified owner: run it in an interactive owner terminal and enter the one-time code shown in the Conductor panel. The generic API and socket refuse routing overrides.

### Import a plan

A team can start from a written plan instead of a lead's own brief. A plan is one Markdown file in the [conductor-plan v1 template](https://github.com/Interstellar-code/orca-conductor/blob/main/docs/plans/conductor-plan-template.md). Both import paths validate it the same way, so the same file becomes the same brief and the same task board.

```sh
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md            # a single-phase plan
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md --phase 2  # one phase of a multi-phase plan
```

`start --plan` runs against an existing, named workspace and refuses `--worktree`, `--team` and `--preset`: the plan names its team, and the same bytes are what the run is bound to. A multi-phase plan requires `--phase <k>`; a later phase also requires `--entry <ref>`, a commit already in the workspace's `HEAD` history that proves the earlier phase's tasks are done. The default request is "Run the imported plan."

A lead that has to write the plan itself prints the template and fills it in, then imports the saved file:

```sh
agent-team plan '{"action":"template"}'                       # the template, to write docs/plans/<name>.md
agent-team plan '{"path":"docs/plans/dark-mode.md"}'           # import it into this lead's session
agent-team plan '{"path":"docs/plans/dark-mode.md","phase":2,"entry":"<commit>"}'
```

The import records the brief and the task plan; the lead shows them, the owner confirms, and `agent-team kickoff` starts the run. The lead never retypes an imported plan with `agent-team brief`.

**Phases.** A plan holds one `## Tasks` list, or one `## Phases` list with a team and an `Entry`/`Exit` pair per phase. Each phase is one confirmed run and one team; task numbers are global across the plan, and each phase brings only its own tasks to the board, renumbered from 1 with the global number in each task's detail. Nothing advances to the next phase automatically: its run starts with `--plan`/`plan` and an `--entry` that names the finished work.

**The review gate.** `Review: required` (forced for a multi-phase plan or for any task that touches a shared contract file or a path containing `approval`, even when the header says `optional`; factory Development plans must always be reviewed) imports only with one passing plan review. The reviewer must be someone who did not write the plan; no special skill is needed. The verdict is one line in `<plan>.review.jsonl` beside the plan:

```json
{"type":"verdict","reviewer":"review","result":"pass","digest":"sha256:<64 lowercase hex characters>"}
```

The digest is the SHA-256 of the exact plan bytes. A verdict for older bytes does not count, a failed verdict blocks, and a blocker or major finding must be resolved first. Conductor checks the recorded verdict, not who wrote it. Older plans that say `Review: egm-required` are read as `required`; their old `egm` and `readiness` passes never count, so such a plan needs a new review before import. An old failed verdict for the exact current bytes still blocks, one for older bytes is ignored, and a malformed old verdict line is refused like any other.

**Stops and refusals.** A risk at level 5 makes the lead stop before dispatching the affected task and ask the owner for risk-specific approval; kickoff confirmation alone is not that approval. A selected phase that an open question still blocks is refused before anything starts, naming the question; a question about another phase, or an advisory one, does not block. `Status:` in the plan is informational: it is never authorization, and only the owner's confirmation starts the run.

**What a run records.** An imported run keeps where the plan came from (path, digest, phase, source) and a set of planning signals recorded as the run changes: tasks seeded and added, send-backs and their feedback, plan returns, drops, reassigns, role changes, stalls and rounds. The run detail carries both for live and archived runs; a run without them has them as null, which means "not recorded" and never zero.

### Approval records

A plan run can be pre-approved with a signed, single-use approval record instead of confirming in chat. The Conductor panel is the primary route: click **Approve plan** on a pending plan brief to grant a record bound to that exact Orca project, workspace, plan path, phase and SHA-256 plan digest. A lead in another workspace can't use it, even with the same plan.

**Terminal route.** Owners working from an interactive terminal outside an Orca agent session can grant or withdraw records:

```sh
orca-conductor approve docs/plans/dark-mode.md --phase 1 --ttl 4h --project <id|path>
orca-conductor approve --list [--project <id|path>]
orca-conductor undo <id> [--project <id|path>]
orca-conductor revoke <id> [--project <id|path>]
```

Every terminal owner mutation opens a frozen request on the worker and prompts on the TTY for a six-digit one-time code shown only in Conductor's verified panel (valid for 120 seconds, three attempts, held in memory only and never written to disk, logs or events). Redemption sends only the request ID and code; altered payloads are refused. Five wrong codes in a row, across all requests, lock owner requests for 30 seconds (doubling up to 15 minutes) and drop every open request; at most four requests can be open and ten opened per five minutes (`GRANT_RATE_LIMITED`). The code is the owner's proof, so this limit is part of the boundary. Running without a TTY or with any Orca agent environment marker stops with `GRANT_FORBIDDEN`.

**Single use, expiry and fail-closed checks.** A `plan` record is consumed once at kickoff (recorded as `approvalId` on the run) and cannot be replayed. Direct `plan` (and dormant `brief`) grants expire after 24 hours by default (up to 7 days with `--ttl`; gate-issued plan grants receive 7 days). `gate` records have no clock expiry and stay valid only while the named gate visit remains open. Editing the plan by one byte, changing path or phase, revoking, letting it expire, or tampering with a record or store fails closed with a typed error and an `approval-refused` event — never falling back to chat confirmation. `Status: approved` in a plan header is never authorization. Unconsumed grants can be withdrawn with `undo` or `revoke`; consumed grants remain immutable (`APPROVAL_USED`).

**Legacy confirmation vs. verified brief card.** Only legacy non-factory `confirmBrief` and `orca-conductor confirm <lead>` remain unauthenticated for backwards compatibility with existing non-factory sessions. The verified brief card checks the exact brief revision and confirms only non-factory briefs. It reports whether the confirmation was saved, notified, or started and does not activate dormant `brief` records. You can confirm in the panel or run `orca-conductor approvals approve` and enter the one-time code shown in the panel. Conductor records which route you used.

**Using a granted approval.** Granting alone starts nothing: the run still begins at kickoff. For an ordinary launch the owner hands the approval ID to the lead, which passes it to `agent-team kickoff` as `approvalId`; the worker then consumes that exact record, binds it to the run and refuses a second use. `orca-conductor approve --list` shows the record IDs of the selected project. An approval granted with `orca-conductor approve` names no lead, so any lead in the project with that exact plan can use it; approve from the lead's plan card in the panel to bind it to that lead's workspace. Records from before this rule have no workspace and also work from the whole project.

**Storage and residual risk.** Records are stored one per file in `~/.orca-conductor/<namespace>/approvals/<id>.json` (`0700` folder, `0600` files) with an HMAC key in `approvals.key` (`0600`) and a durable terminal transition journal in `approval-transitions/`. Refusals and requests are kept there too, one `audit-*.json` file each; once a file is copied to the event history and is older than 90 days, it moves into `approval-audit-archive.jsonl`. Nothing is deleted. The HMAC authenticates the grant and terminal approval records, not the journal wrapper fields, including `publicationPending`, `boundOperation`, and `kickoff.run`. A failed kickoff can spend the single-use grant without starting a run; the plan approval card distinguishes that from a confirmed start and lets you approve again. If recovery is still pending, the card says so instead.

The owner-action journal retains the last 200 committed actions for replay and keeps any pending action separately for recovery. An operation outside that replay window must be submitted and verified again. Nothing about approvals is written to a project checkout or `.conductor/`. Owner mutations are verified through Conductor's own panel contribution (`caller.contributionId`) or by redeeming its one-time code. Same-OS-user access to the state directory or key, host compromise, or a process driving the Orca UI as the owner is an accepted residual risk.

### How it works

Orca plugins can't give agents new tools, so Conductor puts `agent-team` on the PATH of agents Orca starts (an `agent.launch.before` hook). The lead runs `agent-team status`, `agent-team delegate '<json>'`, `agent-team brief`, `agent-team kickoff`, `agent-team wait`, …; members run `agent-team read`, `task`, `post`, `claim`, `report`. The worker knows the caller by its Orca terminal (`ORCA_TERMINAL_HANDLE`) or chat session (`ORCA_AGENT_SESSION_ID`). Antigravity and Hermes chats share one tool process, so Conductor starts those agents in a terminal; from such a chat, `agent-team` asks Orca who the caller is (`orca status --json`) and says so when Orca can't tell. On Unix both CLIs connect only to sockets owned by the caller, normally under `~/.orca-conductor` or in a private folder under `/tmp` if the path is too long. On Windows the worker uses a named pipe. `agent-team help [command]` lists the commands and their JSON fields.

- Members start with `orca agent launch` (a chat or a terminal, the role's model and effort) in the lead's checkout; the launch hook ties each launch to its terminal and gives Claude its standing instructions as an appended system prompt (other agents get them in their first message).
- Messages to idle agents are typed with `orca terminal send`, never into an agent mid-turn. Messages to a busy agent arrive in the output of its next `agent-team` command.
- The lead never waits in a command for its members: after handing out work it ends its turn, so its terminal or chat stays free while they work. The plugin messages it when it is needed: every member of a delegation batch has reported, a team round has finished, a plan waits for approval, a member writes to it, or a member waits for you on a permission prompt (it then tells you which one). `agent-team wait` returns at once with what has come in; a notice the lead was too busy for is sent when its turn ends, or by the minute sweep.
- When the lead needs your decision during a run, it uses `agent-team ask-owner`. The question ends `orca-conductor wait` at once (outcome `question`), also while members work, and shows in `orca-conductor status` until you answer with `orca-conductor say`, or in the lead's chat or Claude terminal. In another agent's terminal, answer with `say`, or the lead closes the question itself. A question also goes away when its run closes or a new one starts. Only the lead can ask; members go through the lead.
- A member whose turn ends while it still holds a team-mode task (it waits for another member, or for a background command) keeps the task, and its last reply goes on the board as an update, not as "done". The plugin reminds it twice; after that the lead hears which task is still held and wakes the member or gives the task to someone else. The review round starts only once every task is done. `agent-team board '{"task":"T1"}'` (members: `agent-team read`) shows one task in full, with its whole result.
- Turn ends come from Orca's agent status and, for Claude, its session transcript (`stop_reason: end_turn`), so an agent's idle status while it starts up is not taken for a finished turn.
- Team mode's intake can't be skipped: `agent-team kickoff` needs your own words confirming the brief, found in the lead's Claude transcript, in its chat (any agent's, read with `orca agent read`) or on its screen after the brief was recorded, or your **Confirm** in the panel. Orca mail never counts as your confirmation.
- State lives under `~/.orca-conductor/`. Versions installed by Orca share a run store, so ordinary Conductor updates preserve existing Conductor runs and their agents can still reach the worker. Development checkouts have separate state. Team files still live in `.conductor/teams/*.team.json`; `.conductor/runs/*.team-run.json` are local report links, not run records.
- **Work items and the event log** live in that same namespace folder, beside the runs and the archive: one file per work item under `items/`, and the factory event log under `events/`, one JSON Lines file per month (`events/<yyyy-mm>.jsonl`). Conductor writes both under a `work.lock` directory in the same namespace, so two installed versions sharing it never write at once; reads never wait for it. The lock assumes Conductor is the only writer in that private folder: it checks that the lock is still its own before removing it, but the check and the removal are separate steps, so a folder moved or replaced by hand between them is not detected, and on a filesystem that reports no file identity (inode 0) the lock is left in place for the manual recovery below. `orca-conductor items` and `orca-conductor events` read them.
- **If a write was interrupted** (the machine lost power or the worker was killed mid-write), `work.lock` can be left behind. The next write recovers by itself when the owner is proven gone: the process named in the lock no longer exists on this computer, or the lock is older than the last system start. Conductor then renames it to `work.lock.stale-<id>` in the same folder, logs that, and carries on. Leave those small folders in place while Conductor runs: they stop two workers from recovering the same lock twice. A `work.lock.new-<id>` folder is an unfinished lock from a killed worker and blocks nothing. When Orca stops the plugin, Conductor also waits up to 1.5 seconds for a write in progress to release its lock. Conductor never takes a lock whose owner may still be running or that names another computer; writes then wait about 80 ms and fail with a message naming that lock, and command admissions and result writes fail closed too. If that message stays, clear it by hand: use the worker's ready log to identify the exact `~/.orca-conductor/<folder>` named after `data `, make sure no Conductor worker is running against that namespace, then delete only its `work.lock` directory. Do not remove `command-results.json` or other state. Restart Conductor and let it reconcile the existing records without replaying a launch. `<folder>` is a short hash of the plugin folder's path (`sha256` of it, first 12 hex characters). Every version Orca installs shares it, because the installed versions hash their common parent folder, not each version folder.
- **Run outcomes, end time and archive.** When a run ends, the plugin records `endedAt`, why it ended (`lead-closed`, `replaced` when a new run closes the previous one, or `lead-gone` when the lead's terminal or workspace is gone and members are idle) and a derived outcome (`done`, `partial`, `failed`, or `cancelled`) from the task board. The lead can override the outcome in `agent-team close` by passing `outcome` with a required `note`; the run keeps both the override and the derived outcome. Closed runs past the newest 80 move from `runs/` into `archive/` with an `archive/index.json` index instead of being deleted; archived runs stay read-only on disk and are never deleted by the plugin.

**Native delegation.** When the lead runs `agent-team delegate` or `kickoff`, the plugin has that command run `orca agent launch` in the lead's own shell, so Orca treats the lead as the one delegating: each member shows in the lead's chat as **Handed off to agent**, exactly as when an agent in Orca launches another one itself. In delegation mode each task is also an Orca task assigned to its member (`orchestration task-create` and `dispatch`, without injecting another turn); when the member runs `agent-team report`, the plugin sends Orca's `worker_done` from the member's own shell, so the result shows in the lead's chat as **Update from worker** and Orca settles the task. Team-mode members work many turns (claims, reviews, mentions) and are tracked by the plugin. On an older Orca without `orca orchestration`, the plugin launches and reads members itself.

**Permissions.** A member the plugin starts in a terminal runs with full access (`--dangerously-skip-permissions` for Claude, `--dangerously-bypass-approvals-and-sandbox` for Codex, the same arguments Orca's own Full access uses), so delegated work never waits on a prompt. A chat's permission is Orca's per-agent setting (Settings → Agents), which a launch can't change: set the agents you delegate to as chats to **Full access** there, or choose **Terminal (CLI)** for them in the team.

**Model lists.** Orca gives plugins no method for its model lists, so the worker asks Orca's own CLI: `orca agent models --agent <id>` (Orca 1.4.288+), run like any other Orca command. The plugin reads no file of Orca's and no token. On an older Orca the command does not exist, and the editor quietly falls back to the plugin's suggestions (and to pi or omp's own list).

**Agents.** claude, codex, omp and grok open as chats by default; pi always runs in a terminal (its chat starts and does nothing). omp takes its own `provider/model` ids and roles; the team editor lists their models from Orca, like every agent's. When Orca has no list for omp or pi, it asks the agent itself: `omp models --json` (OMP 19; `omp --list-models` before it) and `pi --list-models`.

### Requirements

- **Orca 1.4.259 or later** (plugin host API 1.9). Older Orca can't load this plugin.
- Node.js on the PATH for the `agent-team` command (Orca's bundled runtime is used as a fallback).
- Use terminal mode for `@team`: Orca chat sessions do not run the terminal launch hook. For agents Orca can launch as chat, choose **Chat (GUI)** or **Terminal (CLI)** in the team editor; the launch prompt tells chat agents how to find `agent-team` without the shell's PATH.
- Local workspaces. SSH and remote Orca servers are not supported yet.
- The Software Factory targets macOS. Team mode supports macOS, Linux and Windows. On Windows, set Orca's terminal shell to **Git Bash**: the plugin rewrites an agent's launch command as a POSIX shell command, and `agent-team` is a shell script, so neither runs in PowerShell or cmd yet. An agent that runs its own commands in PowerShell can't use `agent-team` yet either. Agents in WSL workspaces don't get `agent-team`, and the panel doesn't start teams there.

### Install

```sh
orca plugin install Interstellar-code/orca-conductor@install
```

Review and enable it: it asks for workspace, agent, terminal, notification and storage access. The `install` branch contains the built plugin, so there is no local build step. To pin an install, replace `@install` with `@<full commit id>` from the `install` branch.

From a folder (development):

```sh
npm install
npm run build
orca plugin dev load .        # asks you to approve its access once
```

### Team file

```json
{
  "version": 1,
  "name": "web",
  "goal": "Ship features in the web app end to end",
  "mode": "auto",
  "lead": { "agent": "claude", "model": "opus", "effort": "high" },
  "roles": [
    { "name": "frontend", "agent": "claude", "model": "sonnet", "folders": ["web/src"], "instructions": "Builds the React UI." },
    { "name": "backend", "agent": "codex", "model": "gpt-5.5-codex", "folders": ["api"], "instructions": "Owns the HTTP API." }
  ],
  "candidates": [
    { "name": "", "agent": "gemini", "model": "gemini-2.5-flash", "notes": "Good at: quick research, reading large files\nDo not give it: changes to the API" }
  ]
}
```

Roles own stable areas; candidates are a pool the lead assigns work to by their notes (and treats "do not give it" as a hard rule). Either may be empty, not both. `model` and `effort` are optional (the CLI's defaults).

**Tabs of a team run.** A team run opens one agent tab per *role that has work*, with two defaults you can switch off in an optional `sessions` block (an older build ignores the block and opens a tab per role):

```json
"sessions": { "shareTabs": true, "lazyStart": true }
```

- `shareTabs`: fixed roles with the same `agent`, `model`, `effort` and `surface` share one tab, led by the first of them in the file. That member does the tasks of each role and gets each role's notes and folders as standing instructions; a task still shows its own role on the board, and posts to a covered role reach the shared member. Roles that differ in any of the four (for example the same model at `high` and at `medium` effort) keep separate tabs. Give a role `"ownTab": true` to keep it out of any shared tab; do this for a reviewer on the same model as the builders, or it reviews from the builders' own context. Applies to team runs; delegation keeps one member per role. The run records the sharing when it starts, so editing the team file mid-run changes the next run.
- `lazyStart`: kickoff opens only the roles that have a ready task. A role whose tasks all wait for others opens when its first task is ready, so a reviewer or docs role isn't started, and doesn't read the repository, hours before its work exists. A role no task names still opens at kickoff.

Set either to `false` to get the earlier behaviour (a tab per role, every role at kickoff).

### Preset teams

Eight preset teams ship with the plugin, so every project has them without a file of its own:

| Slug | Team | What it is for |
| --- | --- | --- |
| `plan-review` | Plan review team | Draft a plan, then have a separate reviewer challenge it, check it is ready to build and give one verdict. |
| `plan-build` | Plan build team | Build an accepted plan from `docs/plans/`, with a review and a test pass. |
| `qa-live` | Live QA team | Check the change live in Orca and in the dev harnesses, and record the evidence. |
| `release` | Release team | Run the release steps in order and stop on any failure. |
| `bug-triage` | Bug triage team | Find the cause and the size of a bug. It does not fix it. |
| `bug-fix` | Bug fix team | Fix the bug the triage found, with a test that fails before the fix. |
| `ui-polish` | UI polish team | Fix UI bugs and polish against the design canvas. |
| `docs-write` | Docs team | Write or update the docs the request names, matched to the code as it is now. |

They are **seeded once into the plugin's own storage**, not into a checkout, so they are the same in every project. Seeding never overwrites what you did to one: edit a preset, rename it or delete it, and a restart leaves it as you left it. `orca-conductor presets` and the panel's **Teams** and **Start** tabs list them.

**Copy to project** writes `.conductor/teams/<slug>.team.json` (a second copy takes the first free numbered name, such as `bug-fix-2.team.json`). The copy is an ordinary team file: edit it, commit it, and it wins over the preset for that project.

When a team name can refer to a project file or a preset (`@team`, `start --team`, or a plan), a matching project file wins. `start --preset` looks only at presets. Preset selection tries an exact ID first, then a case-insensitive exact title. CLI starts and plans also accept a unique case-insensitive title prefix when there is no exact match. If several presets match at the same step, Conductor lists their titles and IDs; use one of those IDs. Existing presets with the same title remain editable individually in **Teams**; **Save as preset** won't overwrite one by an ambiguous title.

### Project files: `.conductor/`

Conductor keeps a project's own files in `.conductor/`:

| Path | What it holds | Shared |
| --- | --- | --- |
| `.conductor/teams/<name>.team.json` | team definitions | yes, committed |
| `.conductor/factory.json` | factory settings | yes, committed |
| `.conductor/workstreams/<id>.flow.json` | workstream definitions | yes, committed |
| `.conductor/runs/<run>.team-run.json` | local report links | no, ignored |

There is one canonical layout. Conductor reads and writes `.conductor/` only and never falls back to `.agents/`: a checkout is either migrated or not. The new build against an unmigrated checkout finds no teams, and the old build against a migrated checkout finds none either.

Factory settings and workstream definitions are read from the Orca project's root checkout, not from a stage worktree. `factory.json` uses `"version": 1` with optional `intake`, `routing`, `gates`, `decisions`, and `commands` sections. Omitted sections use defaults, and a missing file is not created on read. `paused` is per-project worker state in `~/.orca-conductor/factory-state.json`, not a key in `factory.json`.

| `orca-conductor` command | What it does |
| --- | --- |
| `factory settings` | Show effective settings and whether the factory is Running or Paused. |
| `factory status` | Show whether the project is running or paused, since when, and how many items are held. |
| `factory pause` | Pause automated starts and intake sweeps in the project; running teams finish their current stage. |
| `factory pending` | Check actionable intake counts for the project without listing rows (exits `0`, `4`, or `1`). |
| `workstreams list` | List project workstreams with block counts and problem totals. |
| `workstreams check [<id>]` | Show validation problems for one workstream or all workstreams. |
| `workstreams presets` | List Development, Support, and Docs with their required teams and commands. |
| `workstreams install <preset> [--as <id>]` | Copy a preset into the project without overwriting an existing file. |
| `workstreams show [<id>] [--project <id\|path> \| --all-projects] [--json]` | Show stages, live item counts, running items, team usage, and flow problems. |

Each command accepts `--project <id\|path>` to select the Orca project explicitly (`workstreams show` also accepts `--all-projects` and `--json`). The CLI does not edit factory settings or overwrite workstream definitions. Preset commands are not seeded; define the required commands in `factory.json` to clear missing-command problems.

### Workstream engine and commands

Workstream files live in `.conductor/workstreams/<id>.flow.json` in the project's root checkout and are always read from there, never from a stage worktree.

- **Block kinds:** `start` (entry), `team` (runs a team stage in one worktree per item, created on the first stage and reused on later stages), `decision` (routes by rule or Plan check), `gate` (parks for owner approval or skip), `command` (runs a project command in the item's worktree), and `end` (marks the item `shipped`).
- **Exit checks:** when a `team` stage run closes, the engine evaluates `exit.by`: `checks` (lead closed with outcome `done` and every non-dropped task `done`), `lead` (the lead's close outcome), `checks-then-jev` (definite pass progresses, definite fail reworks, unclear uses the `exit` fallback), `command` (runs the named project command), or `pr-checks` (requires CI checks reported on the branch's pull request). If there is no pull request or no checks yet, `pr-checks` waits up to two minutes from stage close, then uses the configured `exit` fallback. Checks already running stay pending under the existing stage deadline.
- **Decisions and fallbacks:** a `decision` block evaluates its `rule` (or the real plan importer for `plancheck`); an undecided rule or a block without a rule uses `decisions.<point>.fallback` (or the point's default): `send-to-owner` (parks a decision card), `escalate`, or `hold`. `team-lead` applies to Stage exit checks only; a decision block with `by: "lead"` or a `team-lead` fallback resolves to `send-to-owner`.
- **Rework limit:** counters and extra rounds are qualified per `<workstream>/<block>`. The base limit is the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default `2`). A machine-driven loop past the limit escalates instead of looping; an owner Retry adds one extra round and one start bypass without raising the base limit. Owner gate `changes` is counted and never blocked. See [Gates, limits, and pause](#gates-limits-and-pause) for the owner's view.
- **Queue, concurrency, and pause:** the default cap is one item in flight per workstream. Routed items queue by entry-visit time then item ID; waiting cross-workstream handoffs compete by enqueue time when destination capacity frees. While a project is paused, no new stages or automated commands start; Resume durably reconciles held transitions and time floors before admitting new work.
- **Release gate:** approving the Release gate means the owner merged or released the work themselves. The item ships directly only when the approved target is a team stage and `gates.runReleaseStage` is `false`; otherwise the approved edge is followed (Support's Release gate goes on to `End`, a custom edge to a command runs that command), and with `gates.runReleaseStage` set to `true` the Release team stage runs first. The factory never merges, pushes, or releases. See [Gates, limits, and pause](#gates-limits-and-pause) for the owner's view.
- **Commands:** command blocks and `command` exit checks resolve named command IDs from the project root's `.conductor/factory.json` `commands` (never from a worktree-local file) or run an inline `oneOff` line in the item's worktree in a new Orca terminal.
  - **Modes:** `check` (pass follows `yes`, fail follows `no`) and `run` (pass continues). Exit code supplies the verdict by default (`0` passes); a named command can opt into [result-file mode](#settings--commands) only on a verified runtime.
  - **Failure modes (`run`):** `stop` escalates with `command-stopped` so the owner can Retry; `warn` records `command/warned` and continues.
  - **Time limit:** exceeding `timeoutMinutes` (default `10` for `oneOff`) counts as unclear (`command/timed-out`), invoking the Command check fallback in `check` mode or `onFail` in `run` mode.
- **Archive retention:** Conductor keeps the newest 80 closed runs in memory and archives older ones, except closed runs linked to an open factory item (not `shipped` or `ended`), which stay active until their item finishes.

Example matching `orca-conductor help`:

```sh
orca-conductor workstreams show
orca-conductor workstreams show support --project /path/to/repo --json
orca-conductor workstreams show --all-projects
```

**Cutover (once per checkout, by hand).**

1. Stop using Conductor in that checkout: finish the planners and the file-backed lead sessions, then close the team editor and the Source tabs. An open editor keeps the old path and would save into a folder the new build ignores. Note the closed runs the History tab shows before the move — step 9 compares against that list.
2. Rehearse the move in an isolated checkout first, with the owner's approval. Save the bytes of any temporary local override separately and compare each intended release team definition against its tracked baseline; move only the approved files. Do not promote a local override.
3. Move the team files one by one: `git mv .agents/teams/<name>.team.json .conductor/teams/<name>.team.json`, for each approved team. Preflight first — check that every source exists and that nothing sits at the destination — and only then create the destination folder (`mkdir -p .conductor/teams`) and move. Stop on a missing source or a destination that already exists. Never move the folder wholesale: it may hold team files that are not part of the release.
4. Move the factory settings, if the checkout has one. The file is often untracked (local settings), so a plain copy is enough, but never over an existing file: first check that nothing sits at the destination (`[ ! -e .conductor/factory.json ] && [ ! -L .conductor/factory.json ]` — the `-L` test also catches a dangling symlink, which `-e` alone misses), then create the folder (`mkdir -p .conductor`) and copy without clobbering (`cp -n .agents/factory.json .conductor/factory.json`), compare the two byte for byte (`cmp .agents/factory.json .conductor/factory.json`), and only then remove the original. Stop if the destination exists, the copy differs, or the copy did not happen. Nothing reads the old location after the move, so a checkout with a legacy factory file written before the move migrates by hand the same way.
5. Copy the report links byte for byte, without overwriting an existing one. Inventory them first (`ls .agents/runs/*.team-run.json`), create `.conductor/runs/` (`mkdir -p .conductor/runs`), then copy each link with `cp -n .agents/runs/<run>.team-run.json .conductor/runs/<run>.team-run.json` and compare it against its original (`cmp .agents/runs/<run>.team-run.json .conductor/runs/<run>.team-run.json`); a link that differs is a stop. Check that the destination is free before each copy — `[ ! -e .conductor/runs/<run>.team-run.json ] && [ ! -L .conductor/runs/<run>.team-run.json ]` — and stop if it is taken, since `cp -n` exits non-zero when it skips an existing destination and that exit code alone does not tell you whether the copy happened. A link is `{ "agentTeamRun": "<run id>" }`, and the run itself stays in `~/.orca-conductor/`, so an old link and its new copy open the same stored run. Keep the old links for now; they are removed in step 10.
6. Add `.conductor/.gitignore` holding `runs/` and nothing else, so the links stay local while the teams and the settings stay shared.
7. Keep `.agents/.gitignore` and its `runs/` rule until the last old link is gone.
8. Fix the old path references inside the moved files — a team file's `goal` or `instructions` may name the old folder.
9. Switch that checkout to the compatible build. Then, during the owner's approved live check, reopen each report from both the old link and its new copy: both must show the same stored run, and a report that opens something else is a stop. Check every link on its own — an active run has no History entry yet, because History lists closed runs only, so only a run that was closed before the move has to appear there. For those, compare the History list with the closed-run list you took before the move; a closed run that is missing from History is a stop.
10. Remove an original only with the owner's authorization, and only after the affected tabs have been reopened from the new path. Keep the old links and their `.agents/.gitignore` rule until the last old link is gone; neither may go while the new build is still being checked.
11. Every other checkout in use migrates the same way, by hand, one checkout at a time: rehearse it, move only its approved team definitions, and keep the old copies until its reports reopen and verify.

**Rollback.**

1. Stop using the new build in that checkout.
2. Move the team definitions and the factory file back to `.agents/teams/` and `.agents/factory.json`, one file at a time. Preflight each destination first (`[ ! -e <destination> ] && [ ! -L <destination> ]`, so a dangling symlink counts as taken) and stop if anything is there: the move must not overwrite it, and the rollback stops on that collision. Keep both copies and let the owner decide which one wins. Restore the original path references inside the moved files.
3. Keep or restore `.agents/.gitignore` and the old report links; the copies under `.conductor/runs/` stay until the reports are reopened and verified.
4. Preserve whatever changed in the meantime: a team edited or created after the move goes back to its old place. Do not overwrite it; stop on a conflict instead of picking one.
5. Verify the old layout — the team files under `.agents/teams/`, the settings under `.agents/factory.json` — before restarting the old build.
6. If the move was already committed, the reversal is a separate revert and needs the owner's approval.

### Development

```sh
npm run typecheck && npm test   # unit tests, including a fake Orca that runs both modes end to end
npm run watch                    # rebuild dist/ on change; Orca reloads a development plugin
```

From the repository root:

- `npm run check:dist` rebuilds in a temporary directory and compares the output with `dist/` without changing it.
- `node scripts/check-links.mjs` checks local Markdown links and images in the guides, changelog and release notes without using the network.
- `node scripts/upgrade-check.mjs snapshot <state-copy> <snapshot.json>` records paths, sizes, digests and the keys of `index.json` from a copy of the saved state. Write snapshots outside the state copy. After an isolated upgrade, run `node scripts/upgrade-check.mjs compare <before.json> <after.json>` to report missing or changed files and lost index keys. New files are listed but do not fail the check. See the [draft upgrade notes](docs/releases/1.0.0.md#upgrade-notes).

Layout: `src/worker/` (the plugin worker: hooks, the `agent-team` server, runs, the panel API), `src/cli/agent-team.ts` (the command), `src/shared/` (run model, task board, data flow, prompts), `src/ui/` (panel, team editor and run report frames, React), `dev/` (static harnesses for the UI with a fake `window.orca`).

Versions: each release has the same version in `orca-plugin.json` and `package.json`. `main` holds the full source; Orca installs from the small `install` branch, which holds only the files the plugin needs, so it stays below Orca's limits (52,428,800 bytes, 2,000 files plus folders). For releases after 0.12.7, the tag `vX.Y.Z` names the commit on `install` and `source/vX.Y.Z` the commit on `main` it was built from.

Before the first release on the `install` branch (no `source/v*` tag exists yet), turn off any automation that deploys from `main`, before merging. To release, bump both versions, run `npm run build`, and merge to `main`. Then, with the merge commit:

```sh
node scripts/publish-install.mjs <main commit>                               # check only, pushes nothing
node scripts/publish-install.mjs <main commit> --candidate                   # push to the install-next branch
node scripts/publish-install.mjs <main commit> --release <candidate commit>  # after the candidate installed and started in a real Orca
```

The script builds the commit again, checks `dist/`, size and file count, and starts the plugin from the stripped files. `--release` pushes the branch and both tags together.

## License

MIT
