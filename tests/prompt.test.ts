import { describe, expect, it } from "vitest";
import { addPost, addTasks, createRun, upsertMember, type BoardPost, type BoardTask, type Brief, type Run } from "../src/shared/collab";
import * as en from "../src/shared/prompt";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import { capabilityPlan } from "../src/shared/capabilities";
import { checkTeam, type Team } from "../src/shared/team";

const NOW = "2026-11-16T00:00:00.000Z";

function makeTeam(withRoles = true): Team {
  const result = checkTeam({
    version: 1,
    name: "web",
    goal: "Ship the login page",
    mode: "auto",
    lead: { agent: "claude", model: "opus" },
    roles: withRoles ? [{ name: "api", agent: "codex", model: "gpt-5.5", folders: ["src/api"], instructions: "Owns the HTTP API." }] : [],
    candidates: [{ name: "fast", agent: "claude", model: "haiku", effort: "low", notes: "Good at small edits.\nMust not touch migrations." }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.team;
}

it("keeps implicit added tools advisory and includes them in explicit Only lists", () => {
  const team = makeTeam();
  const role = { ...team.roles[0], mcp: { mode: "only" as const, names: ["docs"] } };
  const capabilities = capabilityPlan(role, { skills: null, mcp: null, added: { skills: ["browser"], mcp: ["chrome"] } });
  for (const prompt of [en.memberSystemPrompt(team, { ...role, capabilities }), en.currentCapabilityAdvice({ ...role, capabilities })]) {
    expect(prompt).toContain("Skills for this role: use browser when they fit your task.");
    expect(prompt).toContain("Use only these MCP servers: docs, chrome.");
    expect(prompt).not.toContain("only these skills");
  }
});

const brief: Brief = {
  title: "Login",
  goal: "Users can sign in with email.",
  requirements: ["POST /login"],
  acceptance: ["Wrong password shows an error"],
  constraints: ["No new dependencies"],
  outOfScope: ["Sign-up"],
  userConfirmation: "Yes, go ahead",
};

function makeRun(planApproval: boolean, mode: "team" | "delegation" = "team"): Run {
  let run = createRun({ id: "R1A2B3C4D", leadAgentId: "lead", workspaceId: "w", mode, title: "Login", planApproval, brief, now: NOW });
  run = upsertMember(run, { role: "api", agentId: "a1", title: "api", task: "" }, NOW);
  run = upsertMember(run, { role: "fast", agentId: "f1", title: "fast", task: "" }, NOW);
  return addTasks(run, [
    { title: "Schema", detail: "Add the users table.", role: "api", files: ["src/api/schema.ts"] },
    { title: "Page", role: "fast", after: ["1"] },
    { title: "Docs" },
  ], "lead", NOW).run;
}

const role = { name: "api", folders: ["src/api"], instructions: "Owns the HTTP API." };
const freeRole = { name: "fast", folders: [], instructions: "" };

function withPlan(task: BoardTask, status: "approved" | "rejected", feedback: string): BoardTask {
  return { ...task, state: "doing", owner: "a1", ownerTitle: "api", feedback: "Missing tests", plan: { text: "Add a migration, then test it.", status, feedback, notified: false, delivered: false } };
}

/** Every exported function, called with fixtures that cover its branches: [label, output]. */
function cases(): Array<[string, string]> {
  const team = makeTeam();
  const bare = makeTeam(false);
  const plain = makeRun(false);
  const gated = makeRun(true);
  const delegation = makeRun(false, "delegation");
  const task = plain.tasks[0];
  const approved = withPlan(task, "approved", "Looks good");
  const rejected = withPlan(task, "rejected", "Split the migration");
  const unnamed = { ...withPlan(task, "rejected", ""), ownerTitle: null };
  const post: BoardPost = addPost(plain, { author: "fast", agentId: "f1", kind: "question", text: "Which field holds the email?", to: ["api"], files: ["src/api/schema.ts"] }, NOW).post;
  // api (a1) holds T1 and stopped without finishing it, after its reminders.
  const stalled: Run = { ...plain, tasks: plain.tasks.map((entry, at) => (at === 0 ? { ...entry, state: "doing" as const, owner: "a1", ownerTitle: "api" } : entry)), members: plain.members.map((member) => (member.agentId === "a1" ? { ...member, state: "done" as const, reminders: 2 } : member)) };
  const call = <A extends unknown[]>(label: string, fn: (...args: A) => string, ...args: A): [string, string] => [label, fn(...args)];
  return [
    call("orchestratorPrompt", en.orchestratorPrompt, team, ".conductor/teams/web.team.json"),
    call("orchestratorPrompt (no roles)", en.orchestratorPrompt, bare, "preset web"),
    call("leadStartPrompt (request)", en.leadStartPrompt, team, "web", "Add a login page"),
    call("leadStartPrompt (no request)", en.leadStartPrompt, team, "web", "  "),
    call("teamChangedMessage", en.teamChangedMessage, team, "web.team.json"),
    call("memberSystemPrompt", en.memberSystemPrompt, team, role),
    call("memberSystemPrompt (no folders)", en.memberSystemPrompt, team, freeRole),
    call("roleHeader", en.roleHeader, role),
    call("currentCapabilityAdvice", en.currentCapabilityAdvice, role),
    call("evidenceInstructions", en.evidenceInstructions, UITEST_DEFAULTS),
    call("delegationTaskPrompt", en.delegationTaskPrompt, delegation, "Write the schema for users."),
    call("teamKickoffPrompt", en.teamKickoffPrompt, plain, brief, [role, freeRole], role, "Your role in this session: api."),
    call("teamKickoffPrompt (plan approval, nothing ready)", en.teamKickoffPrompt, gated, brief, [role, freeRole], freeRole),
    call("assignmentPrompt", en.assignmentPrompt, plain, { ...task, feedback: "Missing tests" }, "header"),
    call("assignmentPrompt (plan approval)", en.assignmentPrompt, gated, task),
    call("verdictLine (approved)", en.verdictLine, approved),
    call("verdictLine (rejected)", en.verdictLine, rejected),
    call("planReviewedPrompt", en.planReviewedPrompt, gated, [approved, rejected]),
    call("teamRoundPrompt", en.teamRoundPrompt, plain, 7),
    call("taskReminderPrompt", en.taskReminderPrompt, plain, [task]),
    call("stallNudgePrompt", en.stallNudgePrompt, 15, 2, 3),
    call("stalledLine", en.stalledLine, stalled),
    call("stalledLine (not stalled)", en.stalledLine, plain),
    call("leadNoticePrompt (stalled task)", en.leadNoticePrompt, stalled),
    call("mentionPrompt", en.mentionPrompt, plain, [post]),
    call("broadcastPrompt (lead)", en.broadcastPrompt, plain, "Use the new schema."),
    call("broadcastPrompt (role)", en.broadcastPrompt, plain, "Use the new schema.", "api"),
    call("leadNoticePrompt (team)", en.leadNoticePrompt, plain),
    call("leadNoticePrompt (delegation)", en.leadNoticePrompt, delegation),
    call("planWaitingPrompt", en.planWaitingPrompt, gated, approved),
    call("leadAttentionPrompt", en.leadAttentionPrompt, plain, [{ ...post, to: ["lead"] }], [{ ...plain.members[0]!, state: "attention" as const }]),
    call("leadAttentionPrompt (mail only)", en.leadAttentionPrompt, plain, [{ ...post, to: ["lead"] }], []),
    call("planWaitingPrompt (no owner title)", en.planWaitingPrompt, gated, unnamed),
    call("modeChangedPrompt (override)", en.modeChangedPrompt, "team", "auto"),
    call("modeChangedPrompt (team's mode)", en.modeChangedPrompt, null, "delegation"),
    call("memberStartPrompt", en.memberStartPrompt, team, role, "First work."),
    call("chatNote", en.chatNote, "/plugins/conductor/bin/agent-team"),
  ];
}

const HAN = /\p{Script=Han}/u;

describe("agent prompts", () => {
  it("have a case for every exported function", () => {
    const names = Object.entries(en).filter(([, value]) => typeof value === "function").map(([name]) => name).sort();
    const covered = new Set(cases().map(([label]) => label.split(" ")[0]));
    expect([...covered].sort()).toEqual(names);
  });

  it.each(cases())("%s has no Han characters", (_label, output) => {
    expect(output).not.toMatch(HAN);
  });

  it.each(cases())("%s says something, or nothing for a run with no stalled task", (label, output) => {
    if (label === "stalledLine (not stalled)") expect(output).toBe("");
    else expect(output.trim()).not.toBe("");
  });
});

describe("stall watch prompt", () => {
  it("tells the lead how long the team has stalled and how to respond", () => {
    const prompt = en.stallNudgePrompt(15, 2, 3);
    expect(prompt).toContain("no team progress for 15 min (nudge 2 of 3)");
    expect(prompt).toContain("Check the board, unblock or reassign work as needed, and post a status update.");
  });
});

describe("role start prompts", () => {
  it("explains gated starts and how the lead releases and accepts work", () => {
    const team = makeTeam();
    team.roles[0].start = { kind: "condition", text: "Tests pass", check: "command", command: "unit" };
    const prompt = en.orchestratorPrompt(team, "team");
    expect(prompt).toContain("| Role | Agent/model | Folders | Starts |");
    expect(prompt).toContain("when: Tests pass (the plugin runs command unit; if it cannot, you decide)");
    expect(prompt).toContain(`"startNow":["<role>"]`);
    expect(prompt).toContain(`"accept":["T3"]`);
    expect(prompt).toContain("delegate it in a later batch");
  });

  it("asks the lead to decide a condition unless the fallback holds it", () => {
    const run = makeRun(false);
    run.roleStart = { api: { kind: "condition", text: "Ready to ship", check: "jev", command: undefined } };
    expect(en.leadNoticePrompt(run)).toContain("condition: Ready to ship");
    expect(en.leadNoticePrompt(run)).toContain(`"startNow":["<role>"]`);
    expect(en.leadNoticePrompt(run, "hold")).not.toContain("Roles waiting for their start");
  });

  it("asks a prerequisite member for a verdict when another role waits for Passed", () => {
    const run = makeRun(false);
    run.roleStart = { fast: { kind: "after", roles: ["api"], result: "passed" } };
    expect(en.teamKickoffPrompt(run, brief, [role], role)).toContain("verdict pass or fail");
    expect(en.assignmentPrompt(run, run.tasks[0])).toContain("verdict pass or fail");
    expect(en.delegationTaskPrompt(run, "Do the work", "api")).toContain(`"verdict":"pass"`);
    expect(en.delegationTaskPrompt(run, "Do the work")).not.toContain("verdict");
    expect(en.teamKickoffPrompt(run, brief, [freeRole], freeRole)).not.toContain("verdict pass or fail");
  });
});

describe("lead plan intake", () => {
  const prompt = en.orchestratorPrompt(makeTeam(), ".conductor/teams/web.team.json");

  it("lists the plan command and shows how to import a named plan or draft and review a new one", () => {
    const [commands, rules] = prompt.split("## Team mode");
    expect(commands).toMatch(/agent-team plan.*(?:import|template)/i);
    expect(rules).toMatch(/named plan[\s\S]*agent-team plan[\s\S]*show[\s\S]*end your turn/i);
    expect(rules).toMatch(/docs\/plans\/<name>\.md[\s\S]*agent-team plan '\{"action":"template"\}'[\s\S]*review[\s\S]*import/i);
    expect(rules).toContain("Saving the plan is not committing it.");
  });

  it("stops before dispatching a level-5 risk without separate owner approval", () => {
    expect(prompt).toMatch(/before dispatching[\s\S]*level-5 risk[\s\S]*stop[\s\S]*ask the owner[\s\S]*risk-specific approval/i);
    expect(prompt).toMatch(/kickoff confirmation alone is not approval/i);
  });

  it("tells a worker-issued factory stage lead to close its own run without waiting for acceptance", () => {
    const [, rules] = prompt.split("## Team mode");
    expect(rules).toMatch(/7\. When the user accepts the result, run `agent-team close`/);
    expect(rules).toMatch(/Exception: a worker-issued factory stage has no user to accept[\s\S]*run `agent-team close` yourself without waiting[\s\S]*honest outcome/);
  });

  it("keeps the ordinary brief flow and launch request wording", () => {
    expect(prompt).toContain("Record it all with `agent-team brief`, show the brief and the tasks to the user, ask them to confirm or correct, and end your turn.");
    expect(prompt).toContain("Only after the user replies to confirm it, run `agent-team kickoff`");
    expect(en.leadStartPrompt(makeTeam(), "web", "Add a login page")).toContain("The user's request:\nAdd a login page");
  });
});
