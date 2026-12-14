import { describe, expect, it } from "vitest";
import { addPost, addressedTo, addTasks, assignTasks, claimTask, createRun, dispatchPlan, homeRole, mayTake, servesRole, unstaffedRoles, upsertMember, type Brief, type Run } from "../src/shared/collab";
import { teamKickoffPrompt, assignmentPrompt } from "../src/shared/prompt";
import { checkTeam, sessionsOf, tabAliases, tabHome, type Team } from "../src/shared/team";

const AT = "2026-01-01T00:00:00.000Z";

const team = (roles: object[], sessions?: object): Team => {
  const checked = checkTeam({ version: 1, name: "t", mode: "team", lead: { agent: "omp" }, ...(sessions ? { sessions } : {}), roles });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

const build = { name: "builder-core", agent: "omp", model: "gpt", effort: "high" };
const docs = { name: "builder-tests-docs", agent: "omp", model: "gpt", effort: "high" };
const ui = { name: "builder-ui", agent: "omp", model: "gpt", effort: "medium" };
const reviewer = { name: "reviewer", agent: "antigravity" };

describe("tab sharing in a team file", () => {
  it("maps a role to the first role with the same agent, model, effort and surface", () => {
    const shared = team([build, ui, docs, reviewer]);
    expect(tabAliases(shared)).toEqual({ "builder-tests-docs": "builder-core" });
    expect(tabHome(shared, "builder-tests-docs")).toBe("builder-core");
    expect(tabHome(shared, "Builder-UI")).toBe("Builder-UI");
    expect(tabHome(shared, "reviewer")).toBe("reviewer");
  });

  it("treats a different surface or an unset model as a different runtime", () => {
    expect(tabAliases(team([{ name: "a", agent: "omp", surface: "terminal" }, { name: "b", agent: "omp" }]))).toEqual({});
    expect(tabAliases(team([{ name: "a", agent: "omp" }, { name: "b", agent: "omp", model: "x" }]))).toEqual({});
    expect(tabAliases(team([{ name: "a", agent: "omp" }, { name: "b", agent: "omp" }, { name: "c", agent: "omp" }]))).toEqual({ b: "a", c: "a" });
  });

  it("keeps a role with ownTab in a tab of its own", () => {
    const withReviewer = team([build, { name: "reviewer", agent: "omp", model: "gpt", effort: "high", ownTab: true }, docs]);
    expect(tabAliases(withReviewer)).toEqual({ "builder-tests-docs": "builder-core" });
    // An own-tab role doesn't lead a tab either: the next role with its runtime leads it.
    expect(tabAliases(team([{ name: "a", agent: "omp", ownTab: true }, { name: "b", agent: "omp" }, { name: "c", agent: "omp" }]))).toEqual({ c: "b" });
  });

  it("does not start a gated role through an ungated role sharing its runtime", () => {
    const gated = { ...build, start: { kind: "after", roles: [docs.name], result: "done" } };
    expect(tabHome(team([gated, docs]), docs.name)).toBe(docs.name);
    expect(tabHome(team([docs, gated]), build.name)).toBe(build.name);
  });

  it("keeps a capability assignment from becoming another role's standing instructions", () => {
    const restricted = { ...build, skills: { mode: "only", names: ["verification"] } };
    expect(tabHome(team([restricted, docs]), docs.name)).toBe(docs.name);
    expect(tabHome(team([docs, restricted]), build.name)).toBe(build.name);
  });

  it("is on unless the team turns it off, and a file without the block stays as written", () => {
    expect(sessionsOf(team([build]))).toEqual({ shareTabs: true, lazyStart: true });
    expect(sessionsOf(team([build], { shareTabs: false }))).toEqual({ shareTabs: false, lazyStart: true });
    expect(sessionsOf(team([build], { lazyStart: false }))).toEqual({ shareTabs: true, lazyStart: false });
    expect(tabAliases(team([build, docs], { shareTabs: false }))).toEqual({});
    expect(team([build]).sessions).toBeUndefined();
  });
});

function shared(): Run {
  let run = createRun({ id: "r1", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", tabs: { "builder-tests-docs": "builder-core" }, now: AT });
  run = addTasks(run, [
    { title: "code", role: "builder-core" },
    { title: "docs", role: "builder-tests-docs", after: [1] },
    { title: "review", role: "reviewer", after: [2] },
  ], "lead", AT).run;
  return run;
}

describe("a run whose roles share a tab", () => {
  it("keeps no field for a team without shared tabs", () => {
    expect(createRun({ id: "r", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", tabs: {}, now: AT }).tabs).toBeUndefined();
  });

  it("answers for a role through the role that leads the tab", () => {
    const run = shared();
    expect(homeRole(run, "Builder-Tests-Docs")).toBe("builder-core");
    expect(homeRole(run, "reviewer")).toBe("reviewer");
    expect(homeRole(run, null)).toBeNull();
    expect(servesRole(run, "builder-core", "builder-tests-docs")).toBe(true);
    expect(servesRole(run, "reviewer", "builder-tests-docs")).toBe(false);
  });

  it("asks for the leading role's member, never the covered one, and only when a task is ready", () => {
    let run = shared();
    expect(unstaffedRoles(run)).toEqual(["builder-core"]);
    run = upsertMember(run, { role: "builder-core", agentId: "t1", title: "builder-core", task: "" }, AT);
    expect(unstaffedRoles(run)).toEqual([]);
  });

  it("hands a covered role's task to the leading member and lets it claim one", () => {
    let run = upsertMember(shared(), { role: "builder-core", agentId: "t1", title: "builder-core", task: "" }, AT);
    run = { ...run, members: run.members.map((member) => ({ ...member, state: "done" as const })) };
    run = assignTasks(run, dispatchPlan(run), AT);
    const claimed = run.tasks.find((task) => task.id === "T1")!;
    expect(claimed.owner).toBe("t1");
    run = { ...run, tasks: run.tasks.map((task) => (task.id === "T1" ? { ...task, state: "done" as const } : task)), members: run.members.map((member) => ({ ...member, state: "done" as const })) };
    // T2 is for builder-tests-docs; the builder-core member takes it.
    expect(dispatchPlan(run)).toEqual([{ taskId: "T2", agentId: "t1" }]);
    const task = run.tasks.find((entry) => entry.id === "T2")!;
    expect(mayTake({ role: "builder-core" }, task, run)).toBe(true);
    expect(mayTake({ role: "builder-core" }, task)).toBe(false);
    expect(claimTask(run, "t1", undefined, AT).task?.id).toBe("T2");
  });

  it("delivers a post addressed to a covered role to the member that covers it", () => {
    const run = shared();
    const post = addPost(run, { author: "lead", agentId: "lead", kind: "note", text: "docs please", to: ["builder-tests-docs"], files: [] }, AT).run.posts[0]!;
    expect(addressedTo(post, { role: "builder-core", title: "builder-core" }, run)).toBe(true);
    expect(addressedTo(post, { role: "builder-core", title: "builder-core" })).toBe(false);
    expect(addressedTo(post, { role: "reviewer", title: "reviewer" }, run)).toBe(false);
  });

  it("tells the member which roles it also covers, in its kickoff and its task", () => {
    const run = shared();
    const brief: Brief = { title: "t", goal: "g", requirements: [], acceptance: [], constraints: [], outOfScope: [], userConfirmation: "y" };
    const prompt = teamKickoffPrompt(run, brief, [], { name: "builder-core", folders: [], instructions: "" });
    expect(prompt).toContain("You also cover builder-tests-docs");
    expect(prompt).toContain("Ready for you now: T1.");
    const solo = createRun({ id: "r2", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", now: AT });
    expect(teamKickoffPrompt(solo, brief, [], { name: "builder-core", folders: [], instructions: "" })).not.toContain("also cover");
    const owned = upsertMember(run, { role: "builder-core", agentId: "t1", title: "builder-core", task: "" }, AT);
    const task = { ...run.tasks[1]!, owner: "t1" };
    expect(assignmentPrompt(owned, task)).toContain("a role you cover");
    expect(assignmentPrompt(owned, { ...run.tasks[0]!, owner: "t1" })).not.toContain("a role you cover");
  });
});
