// What the plugin tells agents (always in English). The lead and members reach the team through
// the `agent-team` command the plugin puts on their PATH: `agent-team <command> '<json>'`, or the JSON on stdin.
import { briefText, inboxText, servesRole, stalledTasks, taskBoardText, taskReady, TO_ALL, type BoardPost, type BoardTask, type Brief, type PendingBrief, type Run, type RunMember } from "./collab";
import { LEAD_TOOLS, MEMBER_TOOLS, MODE_SPECS, PLUGIN_MESSAGE_PREFIX, TEAM_BIN, type TeamMode } from "./modes";
import { RECORDING_AVAILABLE, TESTER_AVAILABLE, type UiTestSettings } from "./uitest";
import { runtimeLabel, startOf, startSummary, usesStart, type Role, type Team } from "./team";
import { openRole, stuckRoles, waitingOnRole } from "./role-start";
import { capabilityPlan, type CapabilityPlan } from "./capabilities";

const T = LEAD_TOOLS;
const M = MEMBER_TOOLS;

/** A role as prompts need it: a fixed role of the team, or one the lead formed from a candidate. */
export type RoleNote = Pick<Role, "name" | "folders" | "instructions"> & Partial<Pick<Role, "agent" | "surface" | "skills" | "mcp" | "ui">> & {
  capabilities?: { skills: CapabilityPlan; mcp: CapabilityPlan };
};

function capabilityLines(role: RoleNote): string[] {
  const plan = role.capabilities ?? capabilityPlan({ ...role, agent: role.agent ?? "" }, { skills: null, mcp: null });
  const line = (label: string, setting: CapabilityPlan): string => {
    if (setting.level !== "advice" || !setting.names.length) return "";
    const names = setting.names.map((entry) => entry.name).join(", ");
    return setting.mode !== "only"
      ? `${label[0].toUpperCase()}${label.slice(1)} for this role: use ${names} when they fit your task.`
      : `Use only these ${label}: ${names}. Do not load or call other ${label}.`;
  };
  return [line("skills", plan.skills), line("MCP servers", plan.mcp)].filter(Boolean);
}

function teamTable(team: Team): string[] {
  if (!team.roles.length) return ["No fixed roles: assign work to the candidate members below, by their descriptions."];
  if (usesStart(team)) return [
    "| Role | Agent/model | Folders | Starts |",
    "| --- | --- | --- | --- |",
    ...team.roles.map((role) => {
      const start = startOf(role);
      const starts = start.kind === "condition"
        ? `when: ${start.text} (${start.check === "jev" ? "you judge it" : `the plugin runs command ${start.command}; if it cannot, you decide`})`
        : start.kind === "after" ? startSummary(start) : "lead decides";
      return `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(any)"} | ${starts} |`;
    }),
  ];
  return [
    "| Role | Agent/model | Folders |",
    "| --- | --- | --- |",
    ...team.roles.map((role) => `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(any)"} |`),
  ];
}

function candidateList(team: Team): string[] {
  return team.candidates.flatMap((candidate) => [
    `- ${candidate.name} (${runtimeLabel(candidate)})`,
    ...(candidate.notes.trim() ? candidate.notes.trim().split("\n").map((line) => `  ${line.trim()}`).filter((line) => line.trim()) : ["  (no description: a general member; give it work its model suits)"]),
  ]);
}

const MODE_LINE: Record<TeamMode, string> = {
  auto: "auto: pick team or delegation mode for each request.",
  team: "team: every request goes through intake and a team run.",
  delegation: "delegation: split each request and delegate the parts.",
  none: "none: no collaboration. Do the work yourself and start no members.",
};

/** How agents call the command; shown once at the top of the standing instructions. */
function commandUsage(): string[] {
  return [
    `## The ${TEAM_BIN} command`,
    `You reach the team only through the \`${TEAM_BIN}\` command, which the plugin put on your PATH. Run it with your shell tool: \`${TEAM_BIN} <command> '<json>'\`, or pass the JSON on stdin for long text:`,
    "```sh",
    `${TEAM_BIN} delegate <<'JSON'`,
    `{"tasks":[{"role":"api","task":"..."}]}`,
    "JSON",
    "```",
    `\`${TEAM_BIN} help\` lists the commands and \`${TEAM_BIN} help <command>\` shows the fields of one. Messages for you (and plans waiting for you) are added to the output of any ${TEAM_BIN} command you run, so read the whole output.`,
    `\`${T.plan}\` imports a saved plan or prints the writer template.`,
    `When you need the owner's decision while a run is active, ask with \`${T.askOwner} '{"question":"..."}'\`, repeat the question in your reply and end your turn. A question only in your reply is not noticed while members work.`,
  ];
}

function modeRules(): string[] {
  return [
    "## Choosing the mode",
    `Before you act on a request, run \`${T.status}\`. It reports the session's current mode (the user can switch it), the team, the roles you formed and any run in progress. Follow the mode it reports:`,
    "- team or delegation: use that mode.",
    `- none: do the work yourself, like a single agent; never start members (\`${T.delegate}\` and \`${T.kickoff}\` are refused).`,
    `- auto: pick team or delegation for the request. Team mode fits when ${MODE_SPECS.team.fit}. Delegation mode fits when ${MODE_SPECS.delegation.fit}. Say in one line which mode you picked and why. When the user names a mode, use it. The first run you start fixes the session to that mode for good, so choose deliberately; until then you may answer yourself.`,
    "Answer yourself, without starting members, when the request is a question about the team or its results, or too small to split.",
  ];
}

function formingRules(): string[] {
  return [
    "## Assigning work to candidates",
    "- A candidate is a model, not a job: nothing about it is fixed except what its description says. Give each piece of work to the candidate whose description says it is good at or suited for that kind of work, and weigh cost and speed when the description gives them. A candidate without a description is a general member: give it work its model is suited for.",
    "- Treat what a description says a candidate must not do as a hard rule: never give it that work, also not as part of a larger task. When no candidate fits a piece of work, do it yourself or tell the user.",
    `- Give work to a candidate under a job name: in \`${T.delegate}\` or a team task, set role to a short lowercase name for the job (such as api, tester or docs) and candidate to the candidate that does it. The role is formed for this session on that candidate, with its description as notes, and its member is named after the role. Use the same role name for later work on the same job. A candidate's own name is not a role.`,
    `- To give a role its own instructions or folders, or move it to another candidate, use \`${T.role}\`: a short lowercase name, the candidate, instructions and folders. A role can only run on a candidate's agent and model.`,
    "- Fixed roles stay available next to the candidates. When you split work, say in one line which candidate gets what and why, citing its description.",
  ];
}

const outcomeRule = "Before you close, drop every task you will not finish, each with a one-line reason (`state` \"dropped\" and `feedback`), so the outcome recorded from the board is honest. Give a closing `note` and record one `criteria` verdict per acceptance line with its one-based `index`, `met` (true, false, or null if not checked), and short `evidence`. If the result does not meet the brief, pass `outcome` (partial, failed or cancelled) and a `note` saying why; otherwise the plugin records the outcome from the board.";

function delegationRules(team: Team): string[] {
  const noFit = team.candidates.length ? "Otherwise give it to the candidate whose description fits it." : "Use the role `helper` only when no role fits; it runs on your own agent and model.";
  return [
    `## Delegation mode (${MODE_SPECS.delegation.pattern})`,
    "You split the request, members work alone and report only to you, you sum up.",
    `1. Split the request into parts and give each part to the role that owns it, by its folders and notes. ${noFit}`,
    `2. Run \`${T.delegate}\` once with all the parts. A member sees only its own task, not the user's request or the other members, so make each task self-contained: context, files, acceptance criteria and what to report back.`,
    "3. Give parts that touch the same files to one role, or delegate the second after the first has finished.",
    ...(usesStart(team) ? ["   A role with a start condition is refused until it holds; delegate it in a later batch, or release it with `startNow`."] : []),
    `4. End your turn: never sit in a command waiting for members. The plugin messages you when every member has finished, when a member writes to you or needs the user (a permission prompt). Then run \`${T.wait}\`, which returns at once with the results. When a result is incomplete or wrong, follow up with \`${T.send}\` and end your turn again.`,
    "5. Report what each role did, what was checked and what is left. Your reply after collecting the results is recorded as the batch's summary.",
    `6. When you close the run with \`${T.close}\`: ${outcomeRule}`,
  ];
}

function teamRules(team: Team): string[] {
  return [
    `## Team mode (${MODE_SPECS.team.pattern})`,
    "You are the team's liaison and lead. You work out the requirement with the user, plan the work as tasks on a shared task board, approve and check the members' work, and integrate the result. Never pass the user's message on as it is.",
    "1. Intake: restate the request in your own words and ask what you need to know: scope, acceptance criteria, constraints, priorities, which roles should take part. Ask at most five questions at a time. During intake, do not start members and do not change files; reading the repository is fine.",
    `2. Brief and plan: for a named plan, import it with \`${T.plan} '{"path":"docs/plans/<name>.md"}'\` (include the phase and entry when needed). Show the returned brief and task plan to the owner, ask for confirmation, and end your turn. If the brief was already imported at launch, show it without importing again.`,
    `   To draft a plan instead, write \`docs/plans/<name>.md\` from \`${T.plan} '{"action":"template"}'\`, obtain the review the plan requires, and import the saved plan. Saving the plan is not committing it. Don't retype an imported plan with \`${T.brief}\`.`,
    `   For an ordinary non-template brief, write the brief (title, goal, requirements, acceptance criteria, constraints, out of scope) and break the work into tasks: a title, details saying what done means, the role that should do it (or none for anyone), the earlier tasks it waits for, and the files it will change. Set planApproval when the user wants to approve how members go about their tasks. Record it all with \`${T.brief}\`, show the brief and the tasks to the user, ask them to confirm or correct, and end your turn.`,
    `3. Only after the user replies to confirm it, run \`${T.kickoff}\` with \`userConfirmation\` set to their confirming words, quoted exactly. The plugin checks that the user sent them after the brief was recorded (the user may also press Confirm in the Conductor panel). After a correction, record an ordinary brief again with \`${T.brief}\`; for a template plan, edit it, renew the required review, and reimport.`,
    `   If the owner gives you a Conductor approval ID for an imported plan, pass it as \`approvalId\` to \`${T.kickoff}\` instead of quoting a reply. Only the owner can grant approval; never try to grant it yourself or ask the owner for a terminal approval code.`,
    `   Exception: if the worker issued a marked factory stage with its own brief, use \`${T.kickoff}\` without a quote or approval ID. The worker checks exact stage authority and the recorded board; do not reimport or replace either.`,
    `   Before dispatching work with a projected level-5 risk, including at \`${T.kickoff}\`, stop and ask the owner for risk-specific approval. Kickoff confirmation alone is not approval for the risk. Tell the affected member about the owner's explicit approval before it acts.`,
    "4. The run: the plugin posts the brief, puts the tasks on the board and starts a member for each role that has a ready task (a role whose tasks wait for others starts when its first task is ready; roles on the same agent and model share one member, which does the tasks of each). Members claim ready tasks, mark them done with what they changed, and take the next one. The plugin hands open tasks to idle members and starts members for roles with work. Members message each other and you through the board. After the work the plugin runs a review round: members check each other's done tasks and send back what doesn't meet the brief.",
    ...(usesStart(team) ? [`   A role with a start condition gets no member and no task until its condition holds. Do not give its work to another role. The plugin starts it as soon as the roles it waits for meet the required Done or Passed result. For a condition you judge, read the board; when it holds, run \`${T.tasks} '{"startNow":["<role>"]}'\`. When you have checked a role's done tasks against the brief, run \`${T.tasks} '{"accept":["T3"]}'\`: the plugin then closes that role's idle tab and starts a new member if the role gets more work.`] : []),
    `5. Lead the run without waiting in it: after \`${T.kickoff}\`, end your turn. The plugin messages you when a plan waits for your approval, a member writes to you or needs the user, and when a round has finished; messages to you also come back in your command output. Approve plans or send them back with feedback (\`${T.tasks}\`); answer questions (\`${T.broadcast}\` to several members, \`${T.send}\` to one); add, reassign, reopen with feedback, or drop tasks (\`${T.tasks}\`); a task you took off a member, or that a member stopped on, is not handed back to that member by itself: set it todo again (or give it to a role) to hand it back; then end your turn again. \`${T.wait}\` returns at once with what has come in.`,
    `   To change a task's files, use \`${T.tasks}\` update with \`files\` as the complete replacement list; an empty list clears it.`,
    `6. Integrate: when the plugin tells you the run has finished, read the board (\`${T.board}\`), check every acceptance criterion against the done tasks, send back tasks that miss one and end your turn until they are done again. Then report to the user what was done, how it was checked and what is left.`,
    `7. When the user accepts the result, run \`${T.close}\`. ${outcomeRule} A follow-up that changes the requirement goes through intake again.`,
    `   Exception: a worker-issued factory stage has no user to accept the result. After you have integrated and checked it (step 6), run \`${T.close}\` yourself without waiting for a reply, with the honest outcome: pass \`outcome\` and a \`note\` if any acceptance criterion is not met. The worker moves the item on from the closed run.`,
  ];
}

/** The lead's standing instructions, shown by `agent-team status` and given to agents that take a system prompt. */
export function orchestratorPrompt(team: Team, source: string): string {
  const notes = team.roles.filter((role) => role.instructions.trim()).map((role) => `- ${role.name}: ${role.instructions.trim()}`);
  return [
    "You are the lead of an agent team in Orca. The user talks to you; the team's members work for you, each in its own agent in your workspace: a chat (Orca's graphical client) or a terminal, as the team says.",
    team.goal.trim() ? `Team goal: ${team.goal.trim()}` : "",
    `The team comes from ${source}.`,
    "",
    ...commandUsage(),
    "",
    "## Team",
    ...teamTable(team),
    "The plugin starts members for you, on their role's agent and model, in your workspace.",
    ...(notes.length ? ["", "## Role notes", ...notes] : []),
    ...(team.candidates.length ? ["", "## Candidate members (the pool)", ...candidateList(team), "", ...formingRules()] : []),
    "",
    "## Collaboration mode",
    `Configured mode: ${MODE_LINE[team.mode]}`,
    "",
    ...modeRules(),
    "",
    ...delegationRules(team),
    "",
    ...teamRules(team),
    "",
    "## Rules",
    `- Start and message members only with \`${TEAM_BIN}\`. Never start them yourself with \`orca agent launch\`, \`orca orchestration\`, sub-agents or other tools: \`${TEAM_BIN}\` gives each role its own agent, model and place on the team's dashboard.`,
    `- If \`${TEAM_BIN}\` is not found or says the plugin is not running, tell the user that the Conductor plugin is not available and stop. Do not work around it.`,
    "- Keep members inside their folders. When a member is blocked (a permission prompt or an error), tell the user which role and why.",
  ]
    .filter((line, index, lines) => line !== "" || lines[index - 1] !== "")
    .join("\n");
}

/** The closing words of a start --plan launch prompt: a terminal screen is read for them to find where that typed prompt ends. */
export const LAUNCH_PROMPT_END = "with their confirming words.";

/** The lead's first message: who it is, and the user's request when there is one. */
export function leadStartPrompt(team: Team, source: string, request: string, pending?: PendingBrief): string {
  const head = `${PLUGIN_MESSAGE_PREFIX} You are the lead of the agent team "${team.name || source}". Run \`${T.status}\` now: it prints your standing instructions, the team and the collaboration mode. Follow them for the whole session; start and message members only through \`${TEAM_BIN}\`.`;
  if (pending) {
    return [
      head,
      `The user's request:\n${request.trim()}`,
      `${pending.plan ? "An imported plan" : "A draft brief"} is already recorded. Show this brief and task plan to the owner, ask them to confirm or correct it, and end your turn. Do not start members or record a new brief.`,
      briefText({ ...pending.brief, userConfirmation: "" }),
      "Task plan:",
      pending.tasks.map((task, index) => `${index + 1}. ${task.title} (${task.role ?? "anyone"})${task.after?.length ? ` · after ${task.after.join(", ")}` : ""}${task.files?.length ? ` · files: ${task.files.join(", ")}` : ""}${task.detail ? `\n   ${task.detail}` : ""}`).join("\n"),
      `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
      `After the owner replies to confirm, run \`${T.kickoff}\` ${LAUNCH_PROMPT_END}`,
    ].join("\n\n");
  }
  return request.trim()
    ? `${head}\n\nThe user's request:\n${request.trim()}`
    : `${head}\n\nThen reply with a short summary of the team (roles and candidates with agent/model) and the mode, and say you are ready for a request. Do not start members yet.`;
}

/** What a running lead is told when its team changed. */
export function teamChangedMessage(team: Team, source: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} The team (${source}) changed. Run \`${T.status}\` to read it again and use it from now on.`,
    `Configured collaboration mode: ${MODE_LINE[team.mode]}`,
  ].join("\n");
}

/** A member's standing instructions; each run's messages say which mode it is in. */
export function memberSystemPrompt(team: Team, role: RoleNote): string {
  return [
    `You are the "${role.name}" member of an agent team in Orca. Your work comes from the team's lead, not from the user directly.`,
    team.goal.trim() ? `Team goal: ${team.goal.trim()}` : "",
    role.folders.length ? `Your folders: ${role.folders.join(", ")}. Stay inside them unless a task says otherwise.` : "You have no folder limit, but keep to what your task asks.",
    role.instructions.trim() ? `Role notes: ${role.instructions.trim()}` : "",
    ...capabilityLines(role),
    `You reach the team only through the \`${TEAM_BIN}\` command on your PATH (\`${TEAM_BIN} <command> '<json>'\`, or the JSON on stdin; \`${TEAM_BIN} help\` lists the commands). Messages for you are added to the output of any ${TEAM_BIN} command you run.`,
    `Each message from the lead says what kind of run it is: a delegation task, which you do alone and finish with \`${M.report}\`, or a team run with a shared task board and message board, which you use through \`${M.read}\`, \`${M.task}\`, \`${M.post}\` and \`${M.claim}\`.`,
  ].filter(Boolean).join("\n");
}

export function currentCapabilityAdvice(role: RoleNote): string {
  return ["These current role capabilities replace any earlier UI tester advice.", ...capabilityLines(role)].join(" ");
}

/** Repeats a formed role's notes in a task message. */
export function roleHeader(role: RoleNote): string {
  return [
    `Your role in this session: ${role.name}.`,
    role.instructions.trim() ? `Role notes: ${role.instructions.trim()}` : "",
    role.folders.length ? `Your folders: ${role.folders.join(", ")}.` : "",
    ...capabilityLines(role),
  ].filter(Boolean).join(" ");
}

/** A delegated task: the member sees only this. */
export function delegationTaskPrompt(run: Run, task: string, role?: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Delegation task from the lead (run ${run.id}).`,
    "You work on this task alone. You don't see the other members' tasks and they don't see yours; only the lead reads your result.",
    "",
    "## Task",
    task.trim(),
    "",
    "## When you finish",
    `Report with \`${M.report}\` (JSON field \`result\`: what you changed (files), how you checked it, and anything left or blocked, at most 300 words), then end your turn. If you can't run it, end with that report as your reply.`,
    ...(role && waitingOnRole(run, role).some((wait) => wait.result === "passed")
      ? [`Others wait for your result as Passed: include verdict pass or fail in your report (\`${M.report} '{"result":"...","verdict":"pass"}'\`).`]
      : []),
  ].join("\n");
}

function rosterLines(roster: readonly RoleNote[]): string[] {
  return roster.map((role) => `- ${role.name}: folders ${role.folders.length ? role.folders.join(", ") : "(any)"}${role.instructions.trim() ? ` · ${role.instructions.trim()}` : ""}`);
}

const sameRole = (a: string | null, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

function taskBrief(task: BoardTask): string {
  return [task.id + ": " + task.title, task.detail, task.files.length ? `Files: ${task.files.join(", ")}` : "", task.feedback ? `Sent back before: ${task.feedback}` : ""].filter(Boolean).join("\n");
}

function verdictInstruction(run: Run, roles: readonly string[]): string[] {
  return roles.some((role) => waitingOnRole(run, role).some((wait) => wait.result === "passed"))
    ? [`Others wait for your result as Passed: finish each task with verdict pass or fail (\`${M.task} '{"action":"done","id":"T3","result":"...","verdict":"pass"}'\`).`]
    : [];
}

function boardProtocol(run: Run, role: string): string[] {
  return [
    `- Run \`${M.read}\` first: it shows the brief, the task board and the posts.`,
    `- Claim a task with \`${M.task} '{"action":"claim"}'\` (add "id" for a given one) before you start it. A task that waits for others can't be claimed until they are done. Claiming a task claims its files too.`,
    ...(run.planApproval
      ? [`- This run needs plan approval: after claiming a task, submit your plan (action "plan", id, text: what you will change and how you will check it) and end your turn. You are woken when the lead approves it or sends it back; only do the work once it is approved.`]
      : []),
    `- When a task is finished, mark it done (action "done", id, result: what you changed and how you checked it). Then take the next ready task: tasks for your role first, then tasks for anyone.`,
    ...verdictInstruction(run, [role, ...coveredRoles(run, role)]).map((line) => `- ${line}`),
    `- Work you find that someone else should do: add a task (action "add", with its role). A task you can't finish: put it back (action "release") and say why on the board.`,
    `- Before editing files outside your tasks' files, claim them with \`${M.claim}\`. A path another member holds is refused: ask them on the board.`,
    `- Messages: post with \`${M.post}\` and set \`to\` to roles, a member's title (such as api 2), "lead" or "${TO_ALL}". Messages for you arrive in the output of any ${TEAM_BIN} command you run, and wake you when you are idle. Answer questions addressed to you.`,
    `- When no ready task is left for you, post "done" with a short summary and end your turn. The plugin wakes you when a task opens up for you.`,
  ];
}

/** The first message to a member of a team run: the agreed brief, its tasks and how the team works. */
export function teamKickoffPrompt(run: Run, brief: Brief, roster: readonly RoleNote[], role: RoleNote, header = ""): string {
  const gate = openRole(run);
  const mine = run.tasks.filter((task) => taskReady(run, task) && (task.role === null || (gate(task.role) && servesRole(run, role.name, task.role))));
  const covers = coveredRoles(run, role.name);
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id} started (round ${run.round} of ${run.rounds}). The user and the lead agreed this brief:`,
    "",
    briefText(brief),
    "",
    "## Members in this run",
    ...rosterLines(roster),
    `You are "${role.name}".${header ? ` ${header}` : ""}`,
    ...(covers.length ? [`You also cover ${covers.join(", ")} in this run: tasks for ${covers.length === 1 ? "that role are" : "those roles are"} yours too, and its role notes are in your standing instructions.`] : []),
    "",
    "## The task board",
    taskBoardText(run),
    mine.length ? `Ready for you now: ${mine.map((task) => task.id).join(", ")}.` : "No task is ready for you yet; read the board, help where asked, and you are woken when one opens up.",
    "",
    "## How the team works",
    ...boardProtocol(run, role.name),
  ].join("\n");
}

/** The roles that share this role's tab in the run, as the run recorded them at kickoff. */
function coveredRoles(run: Run, role: string): string[] {
  return Object.entries(run.tabs ?? {}).filter(([, home]) => sameRole(home, role)).map(([alias]) => alias);
}

export function evidenceInstructions(settings: UiTestSettings): string {
  const capture = { steps: "at each step", failures: "on failure", end: "at the end" }[settings.evidence.screenshots];
  return [
    `Check ${M.evidence} status before testing. Take screenshots ${capture}.`,
    `Use ${M.evidence} add <file> --attempt <binding> --label "<text>" [--step n] [--failed]. --failed marks a failing step.`,
    `Copy the original assignment binding into every add and ${M.task} done <id> --result "<text>" --attempt <binding> (JSON: attempt), including retries. Never look up a newer binding. Add evidence before marking the task done.`,
    TESTER_AVAILABLE["orca-browser"].screenshot ? 'Use orca screenshot or orca exec --command "screenshot PATH". The default temporary path expires; add promptly. Copy to the run worktree or OS temp folder first if needed.' : "",
    RECORDING_AVAILABLE && settings.evidence.recording ? "For recordings only, supply --seconds with the measured duration." : "",
  ].filter(Boolean).join(" ");
}

/** A task the plugin handed to an idle member. */
export function assignmentPrompt(run: Run, task: BoardTask, header = ""): string {
  const shared = task.role && task.owner && run.members.find((member) => member.agentId === task.owner && !sameRole(task.role, member.role));
  return [
    `${PLUGIN_MESSAGE_PREFIX} Task ${task.id} on team run ${run.id} is yours now (claimed for you).${header ? ` ${header}` : ""}${shared ? ` It is a ${task.role} task, a role you cover in this run: follow that role's notes.` : ""}`,
    "",
    taskBrief(task),
    ...(task.uiAssignment ? [`UI attempt binding: ${task.uiAssignment.binding}`] : []),
    "",
    run.planApproval
      ? `Submit your plan for it (\`${M.task}\`, action "plan") and end your turn; do the work once the lead approves it.`
      : `Do it, then mark it done (\`${M.task}\`, action "done", with what you changed and how you checked it). Then take the next ready task, or post "done" and end your turn when none is left.`,
    ...verdictInstruction(run, task.role ? [task.role] : run.members.filter((member) => member.agentId === task.owner).map((member) => member.role)),
    `Read the board first (\`${M.read}\`) if you need the brief or what others did.`,
  ].join("\n");
}

/** The lead's verdict on one line. */
export function verdictLine(task: BoardTask): string {
  return task.plan?.status === "approved"
    ? `The lead approved your plan for ${task.id} "${task.title}"${task.plan.feedback ? `: ${task.plan.feedback}` : "."} Do the task now, then mark it done (\`${M.task}\`, action "done").`
    : `The lead sent back your plan for ${task.id} "${task.title}": ${task.plan?.feedback ?? ""} Revise it and submit it again (\`${M.task}\`, action "plan").`;
}

export function planReviewedPrompt(run: Run, tasks: readonly BoardTask[]): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}: the lead decided on your plan${tasks.length === 1 ? "" : "s"}.`,
    ...tasks.map((task) => `- ${verdictLine(task)}`),
    "",
    `When that is done, take the next ready task, or post "done" and end your turn.`,
  ].join("\n");
}

/** A member whose turn ended while it still holds a task: finish it, give it back, or say what it waits for. */
export function taskReminderPrompt(run: Run, tasks: readonly BoardTask[]): string {
  const ids = tasks.map((task) => `${task.id} "${task.title}"`).join(", ");
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}: your turn ended while you still hold ${ids}.`,
    `- Finished it: mark it done (\`${M.task}\`, action "done", id, result: what you changed and how you checked it).`,
    `- Can't finish it: put it back (\`${M.task}\`, action "release", id) and say why on the board (\`${M.post}\`).`,
    `- Still on it, or waiting for something (an answer, a background command): say what in one line and end your turn. The task stays yours.`,
  ].join("\n");
}

/** What the lead hears about tasks whose owners stopped without finishing them, and were reminded already; "" when none. */
export function stalledLine(run: Run): string {
  const stalled = stalledTasks(run);
  if (!stalled.length) return "";
  const list = stalled.map((task) => `${task.id} (${task.ownerTitle ?? "?"})`).join(", ");
  return stalled.length === 1
    ? `${list} is still held by its owner, which stopped without finishing it: wake the owner with \`${T.send}\`, or take the task off it (\`${T.tasks}\`, state "todo", with role to give it to another role).`
    : `${list} are still held by owners that stopped without finishing them: wake the owners with \`${T.send}\`, or take the tasks off them (\`${T.tasks}\`, state "todo", with role to give them to another role).`;
}

export function teamRoundPrompt(run: Run, since: number): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}, round ${run.round} of ${run.rounds}: review.`,
    `Read the board (\`${M.read} '{"since":${since}}'\`) and the task board. Check the done tasks of the others that touch your area against the brief and each task's details: interfaces, names, data formats and files you both rely on.`,
    `Send back a task that misses them (\`${M.task}\`, action "reject", id, reason): it goes back to its role with your reason. Answer messages addressed to you, and fix your own tasks if they come back.`,
    `Then post "done" with what you checked and what you sent back, or "no findings", and end your turn.`,
  ].join("\n");
}

export function mentionPrompt(run: Run, posts: readonly BoardPost[]): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}:`,
    inboxText(posts),
    "",
    `Act on what concerns your part. Answer questions with \`${M.post}\` (kind "answer", to the author). Take a ready task if one is yours (\`${M.task}\`), otherwise post "done" with what changed and end your turn.`,
  ].join("\n");
}

export function broadcastPrompt(run: Run, message: string, author = "lead"): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Message from the ${author} on the board of team run ${run.id} (round ${run.round} of ${run.rounds}):`,
    message.trim(),
    "",
    `Read the board (\`${M.read}\`), act on it, post "done" with what changed, and end your turn.`,
  ].join("\n");
}

export function leadNoticePrompt(run: Run, fallback: "team-lead" | "hold" = "team-lead"): string {
  if (run.mode === "team") {
    const open = run.tasks.filter((task) => task.state === "todo" || task.state === "doing").length;
    const stalled = stalledLine(run);
    const stuck = stuckRoles(run, { fallback });
    const waiting = stuck.length ? ` Roles waiting for their start: ${stuck.map(({ role, reason, text }) => `${role} (${reason}${text ? `; condition: ${text}` : ""})`).join("; ")}. To start one, run \`${T.tasks} '{"startNow":["<role>"]}'\`.` : "";
    return `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id} "${run.title}" finished round ${run.round} of ${run.rounds}${open ? ` with ${open} task${open === 1 ? "" : "s"} still open` : ""}.${stalled ? ` ${stalled}` : ""}${waiting} Run \`${T.wait}\` (it returns at once) and \`${T.board}\` to read the board, check the done tasks against the brief's acceptance criteria, send back what misses them (\`${T.tasks}\`), and report to the user.`;
  }
  return `${PLUGIN_MESSAGE_PREFIX} Delegation run ${run.id} "${run.title}": every member has finished. Run \`${T.wait}\` (it returns at once) to collect their results, then report to the user.`;
}

/** Tells an idle lead what came in while it wasn't waiting: posts addressed to it, and members that wait for the user. */
export function leadAttentionPrompt(run: Run, mail: readonly BoardPost[], attention: readonly RunMember[]): string {
  const lines = [`${PLUGIN_MESSAGE_PREFIX} Run ${run.id} "${run.title}" needs you.`];
  if (mail.length) lines.push("", inboxText(mail), "", `Answer with \`${T.broadcast}\` or \`${T.send}\`; ask the user first when it changes the requirement.`);
  if (attention.length) lines.push("", `Waiting for the user (a permission prompt in their terminal or chat): ${attention.map((member) => `${member.title} (${member.role})`).join(", ")}. Tell the user which member needs them; it carries on once they answer.`);
  lines.push("", "Then end your turn: the plugin messages you again when the run needs you.");
  return lines.join("\n");
}

export function planWaitingPrompt(run: Run, task: BoardTask): string {
  return `${PLUGIN_MESSAGE_PREFIX} ${task.ownerTitle ?? "A member"} submitted a plan for ${task.id} "${task.title}" in team run ${run.id}:\n${task.plan?.text ?? ""}\n\nApprove it or send it back with feedback (\`${T.tasks}\`, review), then end your turn: the plugin messages you again when the run needs you.`;
}

export function modeChangedPrompt(mode: TeamMode | null, configured: TeamMode): string {
  const now = mode ?? configured;
  return `${PLUGIN_MESSAGE_PREFIX} The user set this session's collaboration mode to ${now}${mode === null ? " (the team's mode)" : ""}. ${MODE_LINE[now]} Follow it from the next request; a run already in progress keeps its mode.`;
}

/**
 * What a chat needs and a terminal gets from its launch hook: the `agent-team` command is not on a chat's PATH, so it is
 * called by its full path, and the team's messages arrive as Orca mail (answer them with agent-team, not Orca's reply).
 */
export function chatNote(bin: string): string {
  return [
    `${PLUGIN_MESSAGE_PREFIX} You run as an Orca chat, so \`${TEAM_BIN}\` is not on your PATH. Run it by its full path:`,
    `  '${bin}' status`,
    `Team messages from the lead or other members arrive as Orca mail (a message from "Conductor"). Answer with \`${TEAM_BIN}\` tools, such as ${M.report}, not with \`orca orchestration reply\`.`,
  ].join("\n");
}

export function stallNudgePrompt(silentMinutes: number, nudge: number, maxNudges: number): string {
  return `${PLUGIN_MESSAGE_PREFIX} Stall watch: no team progress for ${silentMinutes} min (nudge ${nudge} of ${maxNudges}). Check the board, unblock or reassign work as needed, and post a status update.`;
}

/** A member's first message: who it is, then its first piece of work. */
export function memberStartPrompt(team: Team, role: RoleNote, work: string): string {
  return `${memberSystemPrompt(team, role)}\n\n${work}`;
}
