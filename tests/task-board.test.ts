import { describe, expect, it } from "vitest";
import { openRole, roleResult, stuckRoles } from "../src/shared/role-start";
import { checksPass } from "../src/shared/exit-checks";
import {
  addPost, addTasks, assignTasks, claimTask, completeTask, createRun, deriveOutcome, dispatchPlan, endRun, finishMember, inboxOf, inboxText, leadInbox, markInbox,
  markPlansNotified, MAX_DISPATCHES, mayTake, nextStep, normalizeRun, pendingPlans, rejectTask, releaseTask, retireRole, reviewPlan, runFinished, startRound,
  submitPlan, taskBoardText, taskOf, taskReady, unstaffedRoles, updateMember, updateTasks, upsertMember, waitingOn, TO_ALL, type Run,
  claimPaths, markVerdictsDelivered, retireMember, touchMember, undeliveredVerdicts, memberName, memberTitle,
  MAX_REMINDERS, owingMembers, stalledTasks, taskDetail, wakeMembers, acceptTasks, releaseRoles, closeMember,
  linkSwapSuccessor, markMemberLimit, resumeLimitedMember, roleMovedAfterLimit, swapMember,
} from "../src/shared/collab";

const T = "2026-11-12T00:00:00.000Z";

function team(planApproval = false): Run {
  let run = createRun({ id: "R1", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", planApproval, now: T });
  run = upsertMember(run, { role: "api", agentId: "a", title: "api#1", task: "" }, T);
  run = upsertMember(run, { role: "ui", agentId: "u", title: "ui#1", task: "" }, T);
  return addTasks(run, [
    { title: "Schema", role: "api", files: ["src/api/schema.ts"] },
    { title: "Endpoint", role: "api", after: ["1"] },
    { title: "Page", role: "ui", after: ["2"] },
    { title: "Docs" },
  ], "lead", T).run;
}

const idle = (run: Run, ...ids: string[]) => ids.reduce((state, id) => updateMember(state, id, { state: "done" }, T), run);

it("withholds UI assignments including unassigned work and subsequent rounds until the app is ready", () => {
  const run = idle(team(), "a", "u");
  const mayDispatch = (member: Run["members"][number]) => member.agentId !== "u";
  expect(dispatchPlan(run)).toHaveLength(2);
  expect(nextStep(run, { mayDispatch })).toMatchObject({ kind: "dispatch", assignments: [{ agentId: "a" }] });
  const finished = { ...run, tasks: [], rounds: 2 };
  expect(nextStep(finished, { mayDispatch })).toEqual({ kind: "none" });
  expect(nextStep(finished)).toMatchObject({ kind: "next-round" });
});

it("holds an atomic UI completion across every dependency, close, role and lead transition", () => {
  let run = claimTask(team(), "a", "T1", T).run;
  run.tasks[0].uiAssignment = { binding: "private", launchId: "launch", member: "a", generation: 1, check: 1 };
  run.roleStart = { ui: { kind: "after", roles: ["api"], result: "done" } };
  run.tasks = run.tasks.slice(0, 2);
  run.tasks[1].role = "ui";
  run = idle(completeTask(run, "a", "T1", "result", T, "pass").run, "a", "u");
  expect(run.tasks[0]).toMatchObject({ state: "done", uiCheck: { state: "waiting", check: 1, since: T } });
  expect(taskReady(run, run.tasks[1])).toBe(false);
  expect(roleResult(run, "api")).toBe("pending");
  expect(openRole(run)("ui")).toBe(false);
  expect(stuckRoles(run)).toEqual([]);
  expect(deriveOutcome(run)).not.toBe("done");
  expect(nextStep(run)).toEqual({ kind: "none" });
  expect(runFinished(run)).toBe(false);
  expect(checksPass({ ...run, status: "closed", endReason: "lead-closed", outcome: "done" }).result).toBe("fail");
  expect(acceptTasks(run, ["T1"], T).errors).not.toEqual([]);
  expect(rejectTask(run, "T1", "do again", T).error).toMatch(/UI check/);
  for (const state of ["todo", "dropped"] as const) {
    expect(updateTasks(run, [{ id: "T1", state }], T).run).toBe(run);
  }
  run.tasks[0].uiCheck!.state = "passed";
  expect(nextStep(run)).toMatchObject({ kind: "dispatch", assignments: [{ taskId: "T2" }] });
});

describe("usage limit transitions", () => {
  const until = "2026-11-12T00:20:00.000Z";
  const hit = {
    agentId: "a", modelKey: "omp:provider/model", from: { agent: "omp", model: "provider/model", effort: "high" },
    source: "screen", resetsAt: until, strategy: "replace", sessionId: "chat-session",
  } as const;
  const to = { agent: "claude", model: "sonnet", effort: "low" };

  it.each(["completed", "failed"] as const)("fences claims through a %s turn until the swap is committed", (outcome) => {
    const running = claimTask(team(), "a", "T1", T).run;
    const fenced = markMemberLimit(running, hit, { outcome: "stopping" }, T);
    expect(fenced.members[0]).toMatchObject({ retired: true, limit: { outcome: "stopping", sessionId: "chat-session" } });
    expect(fenced.claims).toBe(running.claims);
    expect(fenced.tasks).toBe(running.tasks);
    expect(markMemberLimit(fenced, hit, { outcome: "stopping" }, T)).toBe(fenced);
    const settled = finishMember(normalizeRun(JSON.parse(JSON.stringify(fenced))), "a", outcome, null, T);
    expect(taskOf(settled, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(unstaffedRoles(settled)).not.toContain("api");
    expect(claimPaths(settled, "u", ["src/api"], T).conflicts).toEqual([{ path: "src/api", heldBy: "api", held: "src/api/schema.ts" }]);
    expect(updateTasks(settled, [{ id: "T1", role: "ui" }], T).run).toBe(settled);
    const blockedFiles = updateTasks(settled, [{ id: "T1", files: [] }], T);
    expect(blockedFiles.errors).toHaveLength(1);
    expect(blockedFiles.run).toBe(settled);
    expect(taskOf(blockedFiles.run, "T1")).toEqual(taskOf(settled, "T1"));
    expect(blockedFiles.run.claims).toEqual(settled.claims);

    const swap = swapMember(settled, "a", { outcome: "swapped", to }, T);
    expect(swap.claims).toEqual([]);
    expect(taskOf(swap, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a", returnedHow: "stopped" });
    expect(unstaffedRoles(swap)).toContain("api");
    expect(swap.roleRuntime).toEqual({ api: to });
    expect(swap.swaps).toEqual([expect.objectContaining({ id: "R1/a/omp:provider/model", outcome: "swapped", to, taskIds: ["T1"], toAgentId: null })]);
    expect(swapMember(swap, "a", { outcome: "swapped", to }, T)).toBe(swap);
    const joined = linkSwapSuccessor(upsertMember(swap, { agentId: "a2", role: "api", title: "api 2", task: "" }, T), "api", "a2", T);
    expect(joined.swaps?.[0].toAgentId).toBe("a2");
    expect(joined.members[0].replacedBy).toBe("a2");
    expect(joined.members.at(-1)?.replaces).toBe("a");
    expect(linkSwapSuccessor(joined, "api", "a2", T)).toBe(joined);
    expect(roleMovedAfterLimit(joined, "API", T).roleRuntime).toEqual({});
  });

  it.each(["lead-reassign", "asked", "exhausted"] as const)("does not restart an unclaimed role after %s until the lead moves it", (outcome) => {
    const initial = { ...team(), tabs: { docs: "api" } };
    const run = addTasks(initial, [{ title: "Guide", role: "docs" }], "lead", T).run;
    const stopping = outcome === "lead-reassign";
    const marked = markMemberLimit(run, hit, stopping ? { outcome: "stopping" } : { outcome }, T);
    const settled = stopping ? swapMember(marked, "a", { outcome }, T) : finishMember(marked, "a", "completed", null, T);
    expect(settled.roleRuntime).toBeUndefined();
    expect(taskOf(settled, "T1")).toMatchObject({ state: "todo", returnedBy: "a", returnedHow: "stopped" });
    expect(taskOf(settled, "T5")).toMatchObject({ state: "todo", returnedBy: "a", returnedHow: "stopped" });
    expect(unstaffedRoles(settled)).not.toContain("api");
    const moved = roleMovedAfterLimit(settled, "api", T);
    expect(taskOf(moved, "T5")).toMatchObject({ returnedBy: null, returnedHow: null });
    expect(unstaffedRoles(moved)).toContain("api");
  });

  it.each(["asked", "exhausted"] as const)("%s keeps a blocked member's work until the turn ends", (outcome) => {
    const blocked = updateMember(claimTask(team(), "a", "T1", T).run, "a", { state: "attention" }, T);
    const marked = markMemberLimit(blocked, hit, { outcome }, T);
    expect(marked.claims).toBe(blocked.claims);
    expect(marked.tasks).toBe(blocked.tasks);
    const settled = finishMember(marked, "a", "completed", null, T);
    expect(settled.claims).toEqual([]);
    expect(taskOf(settled, "T1")).toMatchObject({ state: "todo", returnedBy: "a" });
    expect(settled.members[0]).toMatchObject({ state: "failed", retired: true });
    expect(finishMember(settled, "a", "failed", null, T)).toBe(settled);
  });

  it("waits without dispatching, reminding, delivering a verdict or finishing the round", () => {
    const holding = claimTask(idle(team(true), "u"), "a", "T1", T).run;
    const plan = submitPlan(holding, "a", "T1", "Change schema", T).run;
    const verdict = reviewPlan(plan, "T1", true, "", T).run;
    const dropped = updateTasks(verdict, [{ id: "T4", state: "dropped" }], T).run;
    const started = markMemberLimit(dropped, hit, { outcome: "waiting", until }, T);
    const waiting = finishMember(normalizeRun(JSON.parse(JSON.stringify(started))), "a", "completed", null, T);
    expect(waiting.claims).toEqual(dropped.claims);
    expect(waiting.limitWait).toEqual([{ agentId: "a", modelKey: hit.modelKey, until }]);
    expect(waiting.swaps).toEqual([expect.objectContaining({ outcome: "waiting", from: hit.from, to: null })]);
    expect(dispatchPlan(waiting)).toEqual([]);
    expect(owingMembers(waiting)).toEqual([]);
    expect(undeliveredVerdicts(waiting)).toEqual([]);
    expect(nextStep(waiting)).toEqual({ kind: "none" });
    expect(startRound(waiting, T).members[0]).toBe(waiting.members[0]);
    expect(resumeLimitedMember(waiting, "a", T)).toBe(waiting);

    const resumed = resumeLimitedMember(waiting, "a", until);
    expect(resumed.limitWait).toEqual([]);
    expect(resumed.swaps).toBe(waiting.swaps);
    expect(resumed.members[0]).toMatchObject({ state: "working", limit: undefined });
    expect(resumeLimitedMember(resumed, "a", until)).toBe(resumed);
    expect(markMemberLimit(resumed, hit, { outcome: "stopping" }, until).swaps).toHaveLength(2);
  });

  it.each(["closed", "reassigned"] as const)("clears an expired wait without waking a %s member", (reason) => {
    const waiting = markMemberLimit(claimTask(team(), "a", "T1", T).run, hit, { outcome: "waiting", until }, T);
    const idleWait = finishMember(waiting, "a", "completed", null, T);
    const changed = reason === "closed" ? closeMember(idleWait, "a", T) : updateTasks(idleWait, [{ id: "T1", role: "ui" }], T).run;
    const elapsed = resumeLimitedMember(changed, "a", until);
    expect(elapsed.members[0]).toMatchObject({ state: "done", limit: undefined });
    expect(elapsed.limitWait).toEqual([]);
    expect(elapsed.swaps).toBe(waiting.swaps);
  });
});

describe("role start gates and acceptance", () => {
  it("stores verdicts and accepts only finished tasks atomically", () => {
    let run = claimTask(team(), "a", "T1", T).run;
    run = completeTask(run, "a", "T1", "checked", T, "pass").run;
    expect(taskOf(run, "T1")?.verdict).toBe("pass");
    expect(acceptTasks(run, ["T1", "T2"], T).errors).not.toEqual([]);
    expect(taskOf(acceptTasks(run, ["T1", "T2"], T).run, "T1")?.acceptedAt).toBeUndefined();
    expect(taskOf(acceptTasks(run, ["T1"], T).run, "T1")?.acceptedAt).toBe(T);
    const accepted = acceptTasks(run, ["T1"], T).run;
    const reopened = rejectTask(accepted, "T1", "Needs more work", T).run;
    expect(taskOf(reopened, "T1")).toMatchObject({ state: "todo", acceptedAt: undefined, verdict: undefined });
  });

  it("gates dispatch and staffing until released, without changing default dispatch", () => {
    let run = idle(team(), "a", "u");
    run = { ...run, roleStart: { api: { kind: "after", roles: ["ui"], result: "done" } } };
    expect(dispatchPlan(run).some((entry) => entry.taskId === "T1")).toBe(true);
    expect(dispatchPlan(run, (role) => role !== "api").some((entry) => entry.taskId === "T1")).toBe(false);
    expect(nextStep(run)).toEqual({ kind: "dispatch", assignments: [{ taskId: "T4", agentId: "u" }] });
    expect(taskBoardText(run)).toContain("waits for role start: after ui is done");
    run = releaseRoles(run, ["api"], T);
    expect(nextStep(run)).toMatchObject({ kind: "dispatch", assignments: [{ taskId: "T1", agentId: "a" }, { taskId: "T4", agentId: "u" }] });
    run = closeMember(run, "a", T);
    expect(unstaffedRoles(run, () => false)).toEqual([]);
    expect(unstaffedRoles(run)).toEqual(["api"]);
  });

  it("notifies the lead rather than starting a round with gated work", () => {
    let run = createRun({ id: "R", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", now: T });
    run = upsertMember(run, { role: "api", agentId: "a", title: "api", task: "" }, T);
    run = idle(run, "a");
    run = addTasks(run, [{ title: "Review", role: "ui" }], "lead", T).run;
    run = { ...run, roleStart: { ui: { kind: "after", roles: ["api"], result: "done" } } };
    expect(nextStep(run)).toEqual({ kind: "notify-lead" });
    expect(startRound(run, T).members[0].state).toBe("working");
    run = { ...run, roleStart: { api: { kind: "condition", text: "ready", check: "jev", command: undefined } } };
    expect(startRound(run, T).members[0].state).toBe("done");
  });

  it("normalizes legacy runs without start state", () => {
    const run = normalizeRun(team());
    expect(run.roleStart).toEqual({});
    expect(run.startReleased).toEqual([]);
    expect(run.startChecks).toEqual({});
  });
});

describe("adding tasks", () => {
  it("numbers tasks and resolves dependencies by position or id", () => {
    const run = team();
    expect(run.tasks.map((task) => [task.id, task.deps, task.role])).toEqual([["T1", [], "api"], ["T2", ["T1"], "api"], ["T3", ["T2"], "ui"], ["T4", [], null]]);
    const more = addTasks(run, [{ title: "Tests", after: ["T3", "t4"] }], "ui", T);
    expect(more.added[0]).toMatchObject({ id: "T5", deps: ["T3", "T4"], createdBy: "ui", state: "todo" });
  });

  it("refuses a dependency on a later or unknown task, so the board has no cycles", () => {
    const run = createRun({ id: "R", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T });
    expect(addTasks(run, [{ title: "A", after: ["2"] }, { title: "B" }], "lead", T).errors[0]).toMatch(/"2" is not an earlier task/);
    expect(addTasks(run, [{ title: "A", after: ["T9"] }], "lead", T).errors).toHaveLength(1);
    expect(addTasks(run, [{ title: "A", after: ["2"] }, { title: "B" }], "lead", T).run).toBe(run);
  });
});

describe("claiming and finishing tasks", () => {
  it("claims the next ready task for the member's role, its files too, and never one that waits", () => {
    let run = team();
    const first = claimTask(run, "a", undefined, T);
    expect(first.task).toMatchObject({ id: "T1", state: "doing", owner: "a", ownerTitle: "api#1" });
    expect(first.run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts"]);
    run = first.run;
    expect(claimTask(run, "a", "T2", T).error).toBe("T2 waits for T1.");
    expect(claimTask(run, "u", "T1", T).error).toMatch(/already taken by api#1/);
    expect(claimTask(run, "u", "T2", T).error).toBe("T2 is for the api role.");
    expect(claimTask(run, "u", undefined, T).task?.id).toBe("T4");
  });

  it("refuses a task for another role", () => {
    const run = team();
    expect(claimTask(run, "u", "T1", T).error).toBe("T1 is for the api role.");
    expect(mayTake({ role: "UI" }, taskOf(run, "T3")!)).toBe(true);
  });

  it("unlocks a waiting task when its dependency is done, and releases the finished task's files", () => {
    let run = claimTask(team(), "a", "T1", T).run;
    expect(taskReady(run, taskOf(run, "T2")!)).toBe(false);
    expect(completeTask(run, "a", "T1", "  ", T).error).toMatch(/what you changed/);
    expect(completeTask(run, "u", "T1", "x", T).error).toMatch(/not yours/);
    run = completeTask(run, "a", "T1", "schema added", T).run;
    expect(taskOf(run, "T1")).toMatchObject({ state: "done", result: "schema added" });
    expect(run.claims).toEqual([]);
    expect(waitingOn(run, taskOf(run, "T2")!)).toEqual([]);
    expect(taskReady(run, taskOf(run, "T3")!)).toBe(false);
  });

  it("puts a released task, or one whose owner failed, back on the board", () => {
    const run = claimTask(team(), "a", "T1", T).run;
    expect(releaseTask(run, "u", "T1", T).error).toBeDefined();
    expect(taskOf(releaseTask(run, "a", "T1", T).run, "T1")).toMatchObject({ state: "todo", owner: null });
    const failed = finishMember(run, "a", "failed", "crashed", T);
    expect(taskOf(failed, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a" });
    expect(failed.posts.some((post) => post.kind === "note" && /without finishing T1/.test(post.text))).toBe(true);
  });
});

describe("dispatching tasks to idle members", () => {
  it("hands each idle member one ready task for its role, or one for anyone", () => {
    const run = idle(team(), "a", "u");
    expect(dispatchPlan(run)).toEqual([{ taskId: "T1", agentId: "a" }, { taskId: "T4", agentId: "u" }]);
    expect(nextStep(run)).toEqual({ kind: "dispatch", assignments: [{ taskId: "T1", agentId: "a" }, { taskId: "T4", agentId: "u" }] });
  });

  it("claims the task for its member and puts the member back to work", () => {
    const run = assignTasks(idle(team(), "a", "u"), [{ taskId: "T1", agentId: "a" }], T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "working", dispatches: 1 });
    expect(dispatchPlan(run)).toEqual([{ taskId: "T4", agentId: "u" }]);
  });

  it("stops handing tasks to a member after MAX_DISPATCHES in a round", () => {
    const run = updateMember(idle(team(), "a", "u"), "a", { dispatches: MAX_DISPATCHES }, T);
    expect(dispatchPlan(run).map((entry) => entry.agentId)).toEqual(["u"]);
  });

  it("opens a new round when the lead had already been told the run finished", () => {
    let run = idle(team(), "a", "u");
    run = { ...run, round: 2, rounds: 2, notifiedRound: 2 };
    run = assignTasks(run, [{ taskId: "T1", agentId: "a" }], T);
    expect(run.round).toBe(3);
    expect(run.rounds).toBe(3);
  });

  it("dispatches before it starts the review round, and the run isn't finished while tasks wait for idle members", () => {
    const run = idle(team(), "a", "u");
    expect(runFinished({ ...run, round: 2 })).toBe(false);
    const empty = { ...run, tasks: [] };
    expect(nextStep(empty)).toEqual({ kind: "next-round", round: 2 });
    const held = { ...empty, initialStaffing: ["reviewer"] };
    expect(nextStep(held)).toEqual({ kind: "none" });
    expect(runFinished({ ...held, round: 2 })).toBe(false);
    expect(nextStep({ ...run, initialStaffing: held.initialStaffing })).toMatchObject({ kind: "dispatch" });
  });

  it("names roles with ready work but no member, for the plugin to staff", () => {
    let run = createRun({ id: "R2", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", now: T });
    run = upsertMember(run, { role: "api", agentId: "a", title: "api#1", task: "" }, T);
    run = addTasks(run, [{ title: "A", role: "api" }, { title: "B", role: "qa" }, { title: "C", role: "docs", after: ["1"] }, { title: "D" }], "lead", T).run;
    expect(unstaffedRoles(run)).toEqual(["qa"]);
    expect(unstaffedRoles({ ...run, mode: "delegation" })).toEqual([]);
  });
});

describe("plan approval", () => {
  it("makes the owner submit a plan and wait for the lead before it may finish", () => {
    let run = claimTask(team(true), "a", "T1", T).run;
    expect(completeTask(run, "a", "T1", "done", T).error).toMatch(/needs an approved plan/);
    run = submitPlan(run, "a", "T1", "add zod schema", T).run;
    expect(pendingPlans(run).map((task) => task.id)).toEqual(["T1"]);
    run = idle(run, "a", "u");
    expect(nextStep({ ...run, tasks: run.tasks.map((task) => (task.id === "T4" ? { ...task, state: "dropped" } : task)) })).toEqual({ kind: "plans", taskIds: ["T1"] });
    const told = markPlansNotified(run, ["T1"], true, T);
    const noDispatch = { ...told, tasks: told.tasks.map((task) => (task.id === "T4" ? { ...task, state: "dropped" as const } : task)) };
    expect(nextStep(noDispatch)).toEqual({ kind: "none" });
    expect(runFinished({ ...noDispatch, round: 2 })).toBe(false);
    expect(reviewPlan(told, "T1", false, "", T).error).toMatch(/Say what to change/);
    const verdictAt = "2026-12-08T17:00:00.000Z";
    const rejected = reviewPlan(told, "T1", false, "use the shared types", verdictAt).run;
    expect(taskOf(rejected, "T1")!.plan).toMatchObject({ status: "rejected", feedback: "use the shared types", decidedAt: verdictAt });
    const resubmitted = submitPlan(rejected, "a", "T1", "new plan", T).run;
    expect(taskOf(resubmitted, "T1")?.plan).toMatchObject({ status: "pending", text: "new plan" });
    expect(taskOf(resubmitted, "T1")?.plan?.decidedAt).toBeUndefined();
    run = reviewPlan(resubmitted, "T1", true, "", verdictAt).run;
    expect(taskOf(run, "T1")!.plan).toMatchObject({ status: "approved", decidedAt: verdictAt });
    expect(completeTask(run, "a", "T1", "schema added", T).run.tasks[0]!.state).toBe("done");
  });

  it("keeps a task whose plan waits for the lead with its owner when the owner's turn ends", () => {
    let run = claimTask(team(true), "a", "T1", T).run;
    run = submitPlan(run, "a", "T1", "plan", T).run;
    run = finishMember(run, "a", "completed", "waiting", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
  });

  it("isn't asked for in a run without plan approval", () => {
    const run = claimTask(team(), "a", "T1", T).run;
    expect(submitPlan(run, "a", "T1", "plan", T).error).toMatch(/doesn't need plan approval/);
  });
});

describe("sending tasks back", () => {
  it("reopens a done task for its role with the reason, which the next owner reads", () => {
    let run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", "first try", T).run;
    expect(rejectTask(run, "T2", "x", T).error).toMatch(/only a done task/);
    expect(rejectTask(run, "T1", " ", T).error).toMatch(/what is wrong/);
    run = rejectTask(run, "T1", "missing the email field", T).run;
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, role: "api", feedback: "missing the email field", result: "previous attempt: first try" });
    expect(taskBoardText(run)).toContain("sent back: missing the email field");
  });

  it("replaces and normalizes files while preserving shared and unrelated claims", () => {
    let run = addTasks(team(), [{ title: "Shared", role: "api", files: ["src/api/schema.ts"] }], "lead", T).run;
    run = claimTask(run, "a", "T1", T).run;
    run = claimTask(run, "a", "T5", T).run;
    run = claimPaths(run, "a", ["notes.txt"], T).run;
    const changed = updateTasks(run, [{ id: "T1", files: [" ./src/new.ts ", "src/new.ts"] }], T);
    expect(changed.errors).toEqual([]);
    expect(taskOf(changed.run, "T1")?.files).toEqual(["src/new.ts"]);
    expect(changed.run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts", "notes.txt", "src/new.ts"]);
    const omitted = updateTasks(changed.run, [{ id: "T1", title: "Changed" }], T);
    expect(taskOf(omitted.run, "T1")?.files).toEqual(["src/new.ts"]);
    expect(omitted.run.claims).toEqual(changed.run.claims);
    const cleared = updateTasks(omitted.run, [{ id: "T1", files: [] }], T);
    expect(taskOf(cleared.run, "T1")?.files).toEqual([]);
    expect(cleared.run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts", "notes.txt"]);
  });

  it("keeps a folder or file that another task of the same member still needs", () => {
    let run = addTasks(team(), [{ title: "Folder", role: "api", files: ["lib"] }, { title: "File", role: "api", files: ["lib/a.ts"] }], "lead", T).run;
    run = claimTask(run, "a", "T5", T).run;
    run = claimTask(run, "a", "T6", T).run;
    const narrowed = updateTasks(run, [{ id: "T5", files: ["lib/b.ts"] }], T);
    expect(narrowed.errors).toEqual([]);
    expect(narrowed.run.claims.map((claim) => claim.path).sort()).toEqual(["lib/a.ts", "lib/b.ts"]);
    const widened = updateTasks(narrowed.run, [{ id: "T5", files: ["lib"] }], T);
    expect(widened.errors).toEqual([]);
    expect(widened.run.claims.map((claim) => claim.path).sort()).toEqual(["lib", "lib/a.ts"]);
  });

  it("rejects a conflicting file update without partially changing the task or claims", () => {
    let run = claimTask(team(), "a", "T1", T).run;
    run = claimPaths(run, "u", ["src/ui"], T).run;
    const changed = updateTasks(run, [{ id: "T1", title: "Changed", files: ["src/new.ts", "src/ui/page.ts"] }], T);
    expect(changed.errors).toHaveLength(1);
    expect(changed.errors[0]).toContain("src/ui/page.ts");
    expect(changed.run).toBe(run);
    expect(taskOf(changed.run, "T1")).toEqual(taskOf(run, "T1"));
    expect(changed.run.claims).toEqual(run.claims);
  });

  it("lets the lead reassign, reopen with feedback or drop tasks", () => {
    let run = claimTask(team(), "u", "T4", T).run;
    run = updateTasks(run, [{ id: "T4", role: "api", feedback: "api knows the endpoints" }], T).run;
    expect(taskOf(run, "T4")).toMatchObject({ role: "api", state: "todo", owner: null, feedback: "api knows the endpoints" });
    run = updateTasks(run, [{ id: "T3", state: "dropped" }], T).run;
    expect(taskOf(run, "T3")!.state).toBe("dropped");
    expect(updateTasks(run, [{ id: "T1", after: ["T3"] }], T).errors[0]).toMatch(/only wait for earlier tasks/);
    expect(updateTasks(run, [{ id: "T9", title: "x" }], T).errors).toEqual(["There is no task T9."]);
  });
});

describe("mail", () => {
  it("delivers posts addressed to a member's role, or to all, once; never its own", () => {
    let run = team();
    run = addPost(run, { author: "ui", agentId: "u", kind: "question", text: "Which route?", to: ["api"], files: [] }, T).run;
    run = addPost(run, { author: "lead", agentId: "lead", kind: "note", text: "Freeze the API", to: [TO_ALL], files: [] }, T).run;
    run = addPost(run, { author: "api", agentId: "a", kind: "update", text: "public", to: [], files: [] }, T).run;
    expect(inboxOf(run, "a").map((post) => post.text)).toEqual(["Which route?", "Freeze the API"]);
    expect(inboxOf(run, "u").map((post) => post.text)).toEqual(["Freeze the API"]);
    expect(inboxText(inboxOf(run, "a"))).toMatch(/^📬 2 new messages for you:/);
    run = markInbox(run, "a", 2, T);
    expect(inboxOf(run, "a")).toEqual([]);
  });

  it("gives the lead the posts addressed to it", () => {
    let run = addPost(team(), { author: "ui", agentId: "u", kind: "question", text: "Scope?", to: ["lead"], files: [] }, T).run;
    expect(leadInbox(run).map((post) => post.text)).toEqual(["Scope?"]);
    run = markInbox(run, "lead", 1, T);
    expect(leadInbox(run)).toEqual([]);
  });
});

describe("replacing members", () => {
  it("retires a role's members and frees their tasks when the role moves to another model", () => {
    let run = claimTask(team(), "a", "T1", T).run;
    run = retireRole(run, "API", T);
    expect(run.members.find((member) => member.agentId === "a")!.retired).toBe(true);
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null });
    expect(run.claims).toEqual([]);
    expect(unstaffedRoles(run)).toEqual(["api"]);
    expect(claimTask(run, "a", "T1", T).error).toMatch(/replaced/);
    expect(dispatchPlan(idle(run, "a", "u")).some((entry) => entry.agentId === "a")).toBe(false);
    expect(startRound(idle(run, "a", "u"), T).members.find((member) => member.agentId === "a")!.state).toBe("done");
  });
});

describe("old run files", () => {
  it("gain an empty task board and default fields", () => {
    const old = { ...createRun({ id: "R3", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }) } as Partial<Run>;
    delete old.tasks;
    delete old.planApproval;
    const normalized = normalizeRun({ ...(old as Run), members: [{ role: "a", agentId: "x", title: "a#1", task: "", state: "done", result: null, collected: true, doneRound: 0, readSeq: 0, nudges: 0, dispatchedAt: T } as never] });
    expect(normalized.tasks).toEqual([]);
    expect(normalized.planApproval).toBe(false);
    expect(normalized.members[0]).toMatchObject({ dispatches: 0, inboxSeq: 0, retired: false });
  });
});

describe("review fixes", () => {
  it("keeps a decided plan with its owner until the verdict reaches it, then wakes the idle owner with it", () => {
    let run = claimTask(team(true), "a", "T1", T).run;
    run = submitPlan(run, "a", "T1", "plan", T).run;
    run = reviewPlan(run, "T1", true, "", T).run;
    // The owner's turn ended before it got the verdict: the task stays with it, files claimed.
    run = finishMember(run, "a", "completed", "waiting", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts"]);
    expect(undeliveredVerdicts(run).map((task) => task.id)).toEqual(["T1"]);
    run = updateMember(run, "u", { state: "working" }, T);
    expect(nextStep(run)).toEqual({ kind: "verdicts", taskIds: ["T1"] });
    run = markVerdictsDelivered(run, ["T1"], true, T);
    // Delivered, but the owner's turn ended again before it finished: it keeps the task and is reminded of it.
    run = finishMember(updateMember(run, "a", { state: "working" }, T), "a", "completed", "stopped", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(nextStep(run)).toEqual({ kind: "remind", agentIds: ["a"] });
  });

  it("doesn't hand a new task to a member that still holds one", () => {
    let run = claimTask(team(true), "a", "T1", T).run;
    run = submitPlan(run, "a", "T1", "plan", T).run;
    run = idle(run, "a", "u");
    run = addTasks(run, [{ title: "More api", role: "api" }], "lead", T).run;
    expect(dispatchPlan(run).map((entry) => entry.agentId)).not.toContain("a");
  });

  it("gives a member a fresh dispatch budget when a task is sent back after the lead was told", () => {
    let run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", "done", T).run;
    run = { ...idle(run, "a", "u"), round: 2, rounds: 2, notifiedRound: 2, tasks: run.tasks.map((task) => (task.id === "T1" ? task : { ...task, state: "done" as const })) };
    run = updateMember(run, "a", { dispatches: MAX_DISPATCHES }, T);
    run = rejectTask(run, "T1", "missing a field", T).run;
    expect(dispatchPlan(run)).toEqual([{ taskId: "T1", agentId: "a" }]);
    expect(assignTasks(run, dispatchPlan(run), T).round).toBe(3);
  });

  it("marks a member that calls a tool while idle as working, with a dispatch time safely in the past", () => {
    const run = touchMember(idle(team(), "a"), "a", T);
    const member = run.members.find((entry) => entry.agentId === "a")!;
    expect(member.state).toBe("working");
    expect(Date.parse(member.dispatchedAt)).toBeLessThan(Date.parse(T));
    expect(touchMember(updateMember(run, "u", { state: "failed" }, T), "u", T).members.find((entry) => entry.agentId === "u")!.state).toBe("failed");
  });

  it("doesn't hand a returned task straight back to the member that returned it", () => {
    let run = upsertMember(team(), { role: "api", agentId: "a2", title: "api#2", task: "" }, T);
    run = releaseTask(claimTask(run, "a", "T1", T).run, "a", "T1", T).run;
    run = idle(run, "a", "a2", "u");
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toEqual({ taskId: "T1", agentId: "a2" });
    // With a2 gone, a is the role's only member: the task goes back to it, or it would stay open for good.
    expect(dispatchPlan(retireMember(run, "a2", T)).find((entry) => entry.taskId === "T1")).toEqual({ taskId: "T1", agentId: "a" });
    expect(claimTask(run, "a", "T1", T).task?.returnedBy).toBeNull();
  });

  it("frees an archived member's tasks, even one waiting for a verdict", () => {
    let run = submitPlan(claimTask(team(true), "a", "T1", T).run, "a", "T1", "plan", T).run;
    run = retireMember(run, "a", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, plan: null });
    expect(run.claims).toEqual([]);
    expect(pendingPlans(run)).toEqual([]);
  });

  it("delivers a post addressed to a member's title", () => {
    const run = addPost(team(), { author: "lead", agentId: "lead", kind: "note", text: "Stop T1", to: ["API#1"], files: [] }, T).run;
    expect(inboxOf(run, "a").map((post) => post.text)).toEqual(["Stop T1"]);
    expect(inboxOf(run, "u")).toEqual([]);
  });

  it("doesn't plan a dispatch whose files another working member holds", () => {
    let run = claimPaths(team(), "u", ["src/api"], T).run;
    run = idle(run, "a");
    expect(dispatchPlan(run).map((entry) => entry.taskId)).not.toContain("T1");
  });

  it("lets a dropped dependency stop holding its dependents back", () => {
    const run = updateTasks(team(), [{ id: "T1", state: "dropped" }], T).run;
    expect(taskReady(run, taskOf(run, "T2")!)).toBe(true);
  });

  it("drops a delegated task whose turn failed or was canceled", () => {
    let run = createRun({ id: "R9", leadAgentId: "lead", workspaceId: "w", mode: "delegation", title: "t", now: T });
    run = upsertMember(run, { role: "docs", agentId: "d", title: "docs#1", task: "x" }, T);
    run = addTasks(run, [{ title: "x", role: "docs" }], "lead", T).run;
    run = { ...run, tasks: run.tasks.map((task) => ({ ...task, state: "doing" as const, owner: "d", ownerTitle: "docs#1" })) };
    expect(taskOf(finishMember(run, "d", "canceled", "stopped", T), "T1")).toMatchObject({ state: "dropped", result: "canceled: stopped" });
    expect(taskOf(finishMember(run, "d", "completed", "ok", T), "T1")).toMatchObject({ state: "done", result: "ok" });
  });
});

describe("member names", () => {
  it("are the role's name, numbered when the lead already has a member of that name", () => {
    expect(memberTitle(" tester ")).toBe("tester");
    expect(memberTitle("tester", ["api", "Tester"])).toBe("tester 2");
    expect(memberTitle("tester", ["tester", "tester 2", "tester 4"])).toBe("tester 3");
  });

  it("read as the title alone when it is the role, else with the role", () => {
    expect(memberName({ title: "tester", role: "tester" })).toBe("tester");
    expect(memberName({ title: "tester 2", role: "tester" })).toBe("tester 2 (tester)");
  });
});

describe("waking the lead instead of making it wait", () => {
  const delegation = () => upsertMember(createRun({ id: "R9", leadAgentId: "lead", workspaceId: "w", mode: "delegation", title: "Docs", now: T }), { role: "docs", agentId: "d1", title: "docs", task: "write" }, T);

  it("tells the lead once about posts addressed to it, unless it already read them", () => {
    let run = delegation();
    run = addPost(run, { author: "docs", agentId: "d1", kind: "question", text: "Which tone?", to: ["lead"], files: [] }, T).run;
    expect(nextStep(run)).toEqual({ kind: "tell-lead", mail: 1, attention: [] });
    expect(nextStep({ ...run, leadMailNotified: 1 })).toEqual({ kind: "none" });
    expect(nextStep(markInbox(run, "lead", 1, T))).toEqual({ kind: "none" });
  });

  it("tells the lead once per piece of work that a member waits for a person", () => {
    let run = updateMember(delegation(), "d1", { state: "attention" }, T);
    expect(nextStep(run)).toEqual({ kind: "tell-lead", mail: 0, attention: ["d1"] });
    run = updateMember(run, "d1", { attentionTold: run.members[0]!.dispatchedAt }, T);
    expect(nextStep(run)).toEqual({ kind: "none" });
  });

  it("comes before the task board's quiet periods in team runs, and old run files read as told about nothing", () => {
    const run = addPost(team(), { author: "api", agentId: "a", kind: "question", text: "Auth?", to: ["lead"], files: [] }, T).run;
    // Nothing to dispatch (both members busy): the lead still hears about the question.
    const busy = assignTasks(run, [{ taskId: "T1", agentId: "a" }, { taskId: "T4", agentId: "u" }], T);
    expect(nextStep(busy)).toEqual({ kind: "tell-lead", mail: 1, attention: [] });
    const old = normalizeRun({ ...run, leadMailNotified: undefined, members: run.members.map(({ attentionTold: _told, ...member }) => member) } as unknown as Run);
    expect([old.leadMailNotified, old.members[0]!.attentionTold]).toEqual([0, ""]);
  });
});

describe("a member whose turn ends before its work does", () => {
  // Both members idle except `a`, which holds T1: the round is otherwise over (T4, for anyone, is dropped).
  const holding = () => {
    let run = claimTask(updateTasks(team(), [{ id: "T4", state: "dropped" }], T).run, "a", "T1", T).run;
    run = idle(run, "u");
    return finishMember(run, "a", "completed", "Waiting for my background build.", T);
  };

  it("keeps its task and files, posts nothing as done, and is reminded instead", () => {
    const run = holding();
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts"]);
    expect(run.posts.filter((post) => post.agentId === "a")).toEqual([]);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "done", result: "Waiting for my background build.", collected: false });
    expect(owingMembers(run)).toEqual(["a"]);
    expect(nextStep(run)).toEqual({ kind: "remind", agentIds: ["a"] });
    expect(runFinished({ ...run, round: 2 })).toBe(false);
  });

  it("is reminded MAX_REMINDERS times, then the task stays with it and the lead decides", () => {
    let run = holding();
    for (let reminder = 1; reminder <= MAX_REMINDERS; reminder += 1) {
      run = updateMember(run, "a", { state: "working", reminders: reminder }, T);
      run = finishMember(run, "a", "completed", "Still waiting.", T);
      expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    }
    expect(owingMembers(run)).toEqual([]);
    expect(stalledTasks(run).map((task) => task.id)).toEqual(["T1"]);
    // No review round while T1 is open: the lead hears about it instead.
    expect(nextStep(run)).toEqual({ kind: "notify-lead" });
    // A message from the lead puts it back to work with fresh reminders; finishing the task ends the hold.
    run = wakeMembers(run, ["a"], T);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "working", reminders: 0 });
    run = completeTask(run, "a", "T1", "Built and checked.", T).run;
    run = finishMember(run, "a", "completed", "T1 done.", T);
    expect(stalledTasks(run)).toEqual([]);
    expect(run.posts.at(-1)).toMatchObject({ author: "api", kind: "update" });
  });

  it("doesn't hand a task the lead took off its stalled owner straight back to that owner", () => {
    let run = holding();
    run = updateMember(run, "a", { reminders: MAX_REMINDERS }, T);
    run = upsertMember(run, { role: "api", agentId: "a2", title: "api#2", task: "" }, T);
    run = updateTasks(run, [{ id: "T1", state: "todo" }], T).run;
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a" });
    // Another member of the role exists but is busy: the task waits for it rather than going back to a.
    expect(dispatchPlan(run)).toEqual([]);
    expect(dispatchPlan(idle(run, "a2"))).toEqual([{ taskId: "T1", agentId: "a2" }]);
    run = retireMember(run, "a2", T);
    // Given to another role, anyone of it may take it.
    run = updateTasks(run, [{ id: "T1", role: "ui" }], T).run;
    expect(taskOf(run, "T1")?.returnedBy).toBeNull();
    expect(dispatchPlan(run)).toEqual([{ taskId: "T1", agentId: "u" }]);
  });

  it("hands a task back to the member that returned it when no other member of its role exists", () => {
    // A dependent task whose dependency finished stayed open forever when its only role member had given it back.
    let run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", "Done.", T).run;
    run = idle(releaseTask(claimTask(run, "a", "T2", T).run, "a", "T2", T).run, "a");
    expect(taskOf(run, "T2")).toMatchObject({ state: "todo", returnedBy: "a" });
    expect(taskReady(run, taskOf(run, "T2")!)).toBe(true);
    expect(dispatchPlan(run)).toEqual([{ taskId: "T2", agentId: "a" }]);
    const assigned = assignTasks(run, dispatchPlan(run), T);
    expect(taskOf(assigned, "T2")).toMatchObject({ state: "doing", owner: "a", returnedBy: null });
  });

  it("still passes over the member that returned a task while another of its role could take it", () => {
    let run = upsertMember(team(), { role: "api", agentId: "a2", title: "api#2", task: "" }, T);
    run = completeTask(claimTask(run, "a", "T1", T).run, "a", "T1", "Done.", T).run;
    run = releaseTask(claimTask(run, "a", "T2", T).run, "a", "T2", T).run;
    run = idle(run, "a", "a2");
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T2")).toEqual({ taskId: "T2", agentId: "a2" });
  });

  it("doesn't restart a sole member the user stopped on its task", () => {
    const run = idle(finishMember(claimTask(team(), "a", "T1", T).run, "a", "canceled", "", T), "a");
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", returnedBy: "a", returnedHow: "stopped" });
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toBeUndefined();
  });

  it("keeps a task the lead took off its sole member away from it until the lead sets it todo again", () => {
    let run = idle(claimTask(team(), "a", "T1", T).run, "a");
    run = updateTasks(run, [{ id: "T1", state: "todo" }], T).run;
    expect(taskOf(run, "T1")).toMatchObject({ returnedBy: "a", returnedHow: "lead" });
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toBeUndefined();
    run = updateTasks(run, [{ id: "T1", state: "todo" }], T).run;
    expect(taskOf(run, "T1")).toMatchObject({ returnedBy: null, returnedHow: null });
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toEqual({ taskId: "T1", agentId: "a" });
  });

  it("gives a sole member's self-released task back once, then waits for the lead", () => {
    let run = idle(releaseTask(claimTask(team(), "a", "T1", T).run, "a", "T1", T).run, "a");
    expect(taskOf(run, "T1")).toMatchObject({ returnedHow: "self", returns: 1 });
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toEqual({ taskId: "T1", agentId: "a" });
    run = idle(releaseTask(assignTasks(run, dispatchPlan(run), T), "a", "T1", T).run, "a");
    expect(taskOf(run, "T1")?.returns).toBe(2);
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toBeUndefined();
    run = updateTasks(run, [{ id: "T1", state: "todo" }], T).run;
    expect(taskOf(run, "T1")?.returns).toBe(0);
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T1")).toEqual({ taskId: "T1", agentId: "a" });
  });

  it("puts no hold on a task released while a dependency was reopened", () => {
    // T2 was taken while T1 was done; the lead sent T1 back, so T2 isn't ready: giving it back is no refusal.
    let run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", "Done.", T).run;
    run = claimTask(run, "a", "T2", T).run;
    run = rejectTask(run, "T1", "Redo it.", T).run;
    run = releaseTask(run, "a", "T2", T).run;
    expect(taskOf(run, "T2")).toMatchObject({ state: "todo", returnedBy: null, returnedHow: null, returns: 0 });
    run = idle(completeTask(claimTask(run, "a", "T1", T).run, "a", "T1", "Fixed.", T).run, "a");
    expect(dispatchPlan(run).find((entry) => entry.taskId === "T2")).toEqual({ taskId: "T2", agentId: "a" });
  });

  it("records which run replaced a run, and defaults it for older runs", () => {
    const old = normalizeRun(createRun({ id: "R1", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }));
    expect(old.supersededBy).toBeNull();
    expect(normalizeRun({ ...old, supersededBy: "R2" }).supersededBy).toBe("R2");
  });

  it("still gives its tasks back when it failed or was stopped", () => {
    const run = finishMember(claimTask(team(), "a", "T1", T).run, "a", "canceled", "", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a" });
  });

  it("posts an idle member's reply as an update while a task for its role waits, and as done once none does", () => {
    // ui's only task (T3) waits for T2: ui has nothing to do yet, which is not "done".
    let run = finishMember(team(), "u", "completed", "Waiting for the api.", T);
    expect(run.posts.at(-1)).toMatchObject({ author: "ui", kind: "update", text: "Waiting for the api." });
    run = { ...run, tasks: run.tasks.map((task) => (task.id === "T3" ? { ...task, state: "done" as const } : task)) };
    run = finishMember(updateMember(run, "u", { state: "working" }, T), "u", "completed", "Page done.", T);
    expect(run.posts.at(-1)).toMatchObject({ author: "ui", kind: "done", text: "Page done." });
    expect(run.members.find((member) => member.agentId === "u")?.doneRound).toBe(run.round);
  });

  it("gets a round's prompt that missed it once its own turn ends, and the round waits for it", () => {
    let run = idle({ ...team(), tasks: [] }, "a", "u");
    run = startRound(run, T);
    run = updateMember(run, "a", { roundOwed: run.round }, T);
    run = idle(run, "u");
    run = finishMember(run, "a", "completed", "Background job done.", T);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "done", roundOwed: 2 });
    expect(run.posts.filter((post) => post.agentId === "a")).toEqual([]);
    expect(nextStep(run)).toEqual({ kind: "remind", agentIds: ["a"] });
    // A new round clears what an old one owed.
    expect(startRound(run, T).members.every((member) => member.roundOwed === 0)).toBe(true);
  });

  it("doesn't start the review round while a task is still open", () => {
    let run = idle(team(), "a", "u");
    run = { ...run, tasks: run.tasks.map((task) => (task.id === "T4" ? task : { ...task, state: "done" as const })) };
    run = updateTasks(run, [{ id: "T4", role: "designer" }], T).run;
    expect(dispatchPlan(run)).toEqual([]);
    expect(nextStep(run)).toEqual({ kind: "notify-lead" });
    run = updateTasks(run, [{ id: "T4", state: "dropped" }], T).run;
    expect(nextStep(run)).toEqual({ kind: "next-round", round: 2 });
  });
});

describe("reading a task in full", () => {
  it("keeps a member's whole result on the task, shows it shortened on the board, and in full on request", () => {
    const long = `Found ${"src/file.ts, ".repeat(40)}end.`;
    const run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", long, T).run;
    expect(taskOf(run, "T1")?.result).toBe(long.trim());
    const board = taskBoardText(run, `agent-team board '{"task":"T1"}'`);
    expect(board).toContain("…");
    expect(board).toContain(`Read one task in full: agent-team board '{"task":"T1"}'`);
    expect(taskBoardText(run)).not.toContain("Read one task in full");
    expect(taskBoardText(team(), "x")).not.toContain("Read one task in full");
    const detail = taskDetail(run, taskOf(run, "T1")!);
    expect(detail).toContain(long.trim());
    expect(detail.split("\n").slice(0, 2)).toEqual(["T1 [done] Schema", `Role: api · Owner: api#1 · files: src/api/schema.ts · Added by: lead · Updated: ${T}`]);
  });
});

describe("task dependencies by position or id", () => {
  it("takes positions and ids in a new list, and a bare number as that task's id when editing", () => {
    const added = addTasks(createRun({ id: "R", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }), [{ title: "A" }, { title: "B", after: [1] }, { title: "C", after: ["T2", "1"] }], "lead", T);
    expect(added.errors).toEqual([]);
    expect(added.added.map((task) => task.deps)).toEqual([[], ["T1"], ["T2", "T1"]]);
    const run = updateTasks(team(), [{ id: "T4", after: [2, "t3"] }], T);
    expect(run.errors).toEqual([]);
    expect(taskOf(run.run, "T4")?.deps).toEqual(["T2", "T3"]);
    expect(updateTasks(team(), [{ id: "T2", after: [3] }], T).errors[0]).toContain("can only wait for earlier tasks, not T3");
  });

  it("reads a bare number that is no earlier position in the list as a task id, and still refuses a later task", () => {
    // team() has T1..T4: one task added "after 2" waits for T2.
    const one = addTasks(team(), [{ title: "Tests", after: [2] }], "lead", T);
    expect(one.added[0]).toMatchObject({ id: "T5", deps: ["T2"] });
    // In a list, a position wins: the second new task waits for the first new one.
    const two = addTasks(team(), [{ title: "A" }, { title: "B", after: [1] }], "lead", T);
    expect(two.added.map((task) => task.deps)).toEqual([[], ["T5"]]);
    const later = addTasks(createRun({ id: "R", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }), [{ title: "A", after: [2] }, { title: "B" }], "lead", T);
    expect(later.errors[0]).toContain('"2" is not an earlier task (use a task id such as T2, or the position of an earlier task in this list, counted from 1)');
  });
});

describe("run outcomes and endRun", () => {
  const baseRun = (mode: "team" | "delegation" = "team") =>
    upsertMember(
      createRun({ id: "R_out", leadAgentId: "lead", workspaceId: "w", mode, title: "Outcome", now: T }),
      { role: "api", agentId: "a", title: "api#1", task: "" },
      T,
    );

  it("derives the outcome from the board in priority order", () => {
    // Empty board -> cancelled.
    expect(deriveOutcome(baseRun())).toBe("cancelled");

    // All dropped without a failed: result -> cancelled.
    let droppedOnly = addTasks(baseRun(), [{ title: "A", role: "api" }, { title: "B", role: "api" }], "lead", T).run;
    droppedOnly = updateTasks(droppedOnly, [{ id: "T1", state: "dropped" }, { id: "T2", state: "dropped" }], T).run;
    expect(deriveOutcome(droppedOnly)).toBe("cancelled");

    // All counted tasks done (even alongside dropped tasks) -> done.
    let allDone = addTasks(baseRun(), [{ title: "A", role: "api" }, { title: "B", role: "api" }], "lead", T).run;
    allDone = completeTask(claimTask(allDone, "a", "T1", T).run, "a", "T1", "ok", T).run;
    allDone = updateTasks(allDone, [{ id: "T2", state: "dropped" }], T).run;
    expect(deriveOutcome(allDone)).toBe("done");

    // Some counted tasks done -> partial.
    let partial = addTasks(baseRun(), [{ title: "A", role: "api" }, { title: "B", role: "api" }], "lead", T).run;
    partial = completeTask(claimTask(partial, "a", "T1", T).run, "a", "T1", "ok", T).run;
    expect(deriveOutcome(partial)).toBe("partial");

    // None done with a failed member -> failed.
    let failedMember = addTasks(baseRun(), [{ title: "A", role: "api" }], "lead", T).run;
    failedMember = updateMember(failedMember, "a", { state: "failed" }, T);
    expect(deriveOutcome(failedMember)).toBe("failed");

    // None done with a failed: dropped task -> failed.
    let failedDropped = addTasks(baseRun("delegation"), [{ title: "A", role: "api" }], "lead", T).run;
    failedDropped = { ...failedDropped, tasks: failedDropped.tasks.map((task) => ({ ...task, state: "doing" as const, owner: "a", ownerTitle: "api#1" })) };
    failedDropped = finishMember(failedDropped, "a", "failed", "crash", T);
    // Reset member state to done so only the failed: dropped task triggers failed.
    failedDropped = updateMember(failedDropped, "a", { state: "done" }, T);
    expect(taskOf(failedDropped, "T1")).toMatchObject({ state: "dropped", result: "failed: crash" });
    expect(deriveOutcome(failedDropped)).toBe("failed");

    // Delegation: failed once (dropped with failed:), sent again as a new task, then done -> done.
    let retried = addTasks(baseRun("delegation"), [{ title: "A", role: "api" }], "lead", T).run;
    retried = { ...retried, tasks: retried.tasks.map((task) => ({ ...task, state: "doing" as const, owner: "a", ownerTitle: "api#1" })) };
    retried = finishMember(retried, "a", "failed", "first try failed", T);
    retried = addTasks(retried, [{ title: "A retry", role: "api" }], "lead", T).run;
    retried = { ...retried, tasks: retried.tasks.map((task) => (task.id === "T2" ? { ...task, state: "doing" as const, owner: "a", ownerTitle: "api#1" } : task)) };
    retried = finishMember(retried, "a", "completed", "fixed", T);
    expect(deriveOutcome(retried)).toBe("done");
  });

  it("ends a run idempotently, clears claims, and keeps a lead override beside the derived outcome", () => {
    const T2 = "2026-11-12T00:05:00.000Z";
    const T3 = "2026-11-12T00:10:00.000Z";
    let run = addTasks(baseRun(), [{ title: "A", role: "api", files: ["src/a.ts"] }], "lead", T).run;
    run = completeTask(claimTask(run, "a", "T1", T).run, "a", "T1", "ok", T).run;
    run = claimPaths(run, "a", ["src/b.ts"], T).run;
    expect(run.claims).toHaveLength(1);

    const pluginClosed = endRun(run, { endReason: "lead-closed", now: T2 });
    expect(pluginClosed).toMatchObject({
      status: "closed",
      claims: [],
      updatedAt: T2,
      endedAt: T2,
      endReason: "lead-closed",
      derivedOutcome: "done",
      outcome: "done",
      outcomeBy: "plugin",
      outcomeNote: "",
    });

    // Idempotent: a second endRun returns the exact same closed run unchanged.
    const again = endRun(pluginClosed, { endReason: "replaced", now: T3, lead: { outcome: "failed", note: "too late" } });
    expect(again).toBe(pluginClosed);

    // Lead override keeps derivedOutcome alongside the lead's outcome and note.
    const overridden = endRun(run, { endReason: "lead-closed", now: T2, lead: { outcome: "partial", note: "Acceptance criterion 2 was skipped." } });
    expect(overridden).toMatchObject({
      status: "closed",
      claims: [],
      endedAt: T2,
      endReason: "lead-closed",
      derivedOutcome: "done",
      outcome: "partial",
      outcomeBy: "lead",
      outcomeNote: "Acceptance criterion 2 was skipped.",
    });
  });

  it("normalizes a pre-F2 closed run with outcome null (Unknown)", () => {
    const old = {
      ...createRun({ id: "R_pre_f2", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "Legacy", now: T }),
      status: "closed" as const,
    } as Partial<Run>;
    delete old.endedAt;
    delete old.endReason;
    delete old.outcome;
    delete old.outcomeBy;
    delete old.derivedOutcome;
    delete old.outcomeNote;
    const normalized = normalizeRun(old as Run);
    expect(normalized).toMatchObject({
      status: "closed",
      endedAt: null,
      endReason: null,
      outcome: null,
      outcomeBy: null,
      derivedOutcome: null,
      outcomeNote: "",
      swaps: [],
      roleRuntime: {},
      limitWait: [],
    });
  });
});
