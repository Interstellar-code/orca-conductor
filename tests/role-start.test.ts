import { describe, expect, it } from "vitest";
import { addBatch, addTasks, attachPacket, claimTask, completeTask, createRun, finishMember, markCollected, nextStep, summarizeBatch, upsertMember, updateMember } from "../src/shared/collab";
import { TeamSchema, type Start } from "../src/shared/team";
import { closableMembers, openRole, roleGate, roleResult, startProblems, stuckRoles, waitingOnRole } from "../src/shared/role-start";

const now = "2026-01-01T00:00:00.000Z";
const after = (roles: string[], result: "done" | "passed" = "done"): Start => ({ kind: "after", roles, result });
const condition = (check: "jev" | "command", command?: string): Start => ({ kind: "condition", text: "Ready", check, command });
const team = (starts: Record<string, Start>, mode = "team") => TeamSchema.parse({
  version: 2, name: "team", goal: "", mode, lead: { agent: "claude" }, candidates: [],
  roles: ["fixer", "tester", "reviewer"].map((name) => ({ name, agent: "claude", start: starts[name] })),
});
function board(roles: string[]) {
  const run = createRun({ id: "R", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", now });
  return addTasks(run, roles.map((role) => ({ title: role, role })), "lead", now).run;
}

describe("start problems", () => {
  it("reports every invalid reference and condition with the design text", () => {
    expect(startProblems(team({ fixer: after([]), tester: after(["tester", "missing"]), reviewer: { kind: "condition", text: "", check: "command", command: undefined } }))).toEqual([
      { role: "fixer", code: "no-roles", message: "fixer waits for another role, but none is picked." },
      { role: "tester", code: "self-wait", message: "tester waits for itself." },
      { role: "tester", code: "unknown-role", message: "tester waits for missing, which is not a role in this team." },
      { role: "reviewer", code: "empty-condition", message: "reviewer starts when a condition holds, but the condition is empty." },
      { role: "reviewer", code: "no-command", message: "reviewer's start check has no command picked." },
    ]);
    expect(startProblems(team({ fixer: after([]) }, "none"))).toEqual([]);
  });

  it.each([
    [ { fixer: after(["tester"]), tester: after(["fixer"]) }, "fixer → tester → fixer" ],
    [ { fixer: after(["tester"]), tester: after(["reviewer"]), reviewer: after(["fixer"]) }, "fixer → tester → reviewer → fixer" ],
  ])("reports a wait cycle", (starts, path) => {
    expect(startProblems(team(starts))).toContainEqual({ role: "fixer", code: "cycle", message: `These roles wait on each other, so none of them starts: ${path}.` });
  });

  it("validates command ids only when supplied", () => {
    const input = team({ reviewer: condition("command", "unit") });
    expect(startProblems(input)).toEqual([]);
    expect(startProblems(input, { commandIds: ["unit"] })).toEqual([]);
    expect(startProblems(input, { commandIds: [] })).toEqual([{ role: "reviewer", code: "unknown-command", message: "reviewer's start check uses unit, which is not a command in this project." }]);
  });
});

describe("role results and gates", () => {
  it("distinguishes empty, pending, done, passed, failed and dropped tasks", () => {
    const run = board(["fixer"]);
    const task = run.tasks[0];
    expect(roleResult(run, "missing")).toBe("empty");
    expect(roleResult(run, "FIXER")).toBe("pending");
    expect(roleResult({ ...run, tasks: [{ ...task, state: "dropped" }] }, "fixer")).toBe("empty");
    expect(roleResult({ ...run, tasks: [{ ...task, state: "done" }] }, "fixer")).toBe("done");
    expect(roleResult({ ...run, tasks: [{ ...task, state: "done", verdict: "pass" }] }, "fixer")).toBe("passed");
    expect(roleResult({ ...run, tasks: [{ ...task, state: "done", verdict: "fail" }] }, "fixer")).toBe("failed");
  });

  it("opens after both prerequisites satisfy the requested result", () => {
    const run = board(["fixer", "tester", "reviewer"]);
    const roleStart = { reviewer: after(["fixer", "tester"], "passed") };
    const tasks = run.tasks.map((task) => task.role === "reviewer" ? task : { ...task, state: "done" as const, verdict: "pass" as const });
    expect(roleGate({ ...run, tasks, roleStart }, "reviewer")).toEqual({ state: "open" });
    const withoutVerdict = tasks.map((task) => task.role === "fixer" ? { ...task, verdict: undefined } : task);
    expect(roleGate({ ...run, tasks: withoutVerdict, roleStart }, "reviewer").state).not.toBe("open");
    expect(roleGate({ ...run, tasks: withoutVerdict, roleStart: { reviewer: after(["fixer", "tester"]) } }, "reviewer")).toEqual({ state: "open" });
    expect(roleGate({ ...run, roleStart, startReleased: ["REVIEWER"] }, "reviewer")).toEqual({ state: "open" });
    expect(roleGate(run, "fixer")).toEqual({ state: "open" });
    expect(openRole({ ...run, roleStart })("reviewer")).toBe(false);
    expect(waitingOnRole({ ...run, roleStart }, "FIXER")).toEqual([{ role: "reviewer", result: "passed" }]);
  });

  it("handles command and Jev conditions", () => {
    const run = { ...board(["reviewer"]), roleStart: { reviewer: condition("command", "unit") } };
    const checked = (state: "fail" | "pass" | "unclear", detail = "") => ({
      ...run, startChecks: { reviewer: { state, detail, tries: 1, at: now, boardSeq: 0 } },
    });
    expect(roleGate(run, "reviewer")).toEqual({ state: "checking", command: "unit" });
    expect(roleGate(checked("fail"), "reviewer")).toEqual({ state: "checking", command: "unit" });
    expect(roleGate(checked("pass"), "reviewer")).toEqual({ state: "open" });
    expect(roleGate(checked("unclear", "timed out"), "reviewer")).toMatchObject({ state: "lead-decides", reason: "timed out", text: "Ready" });
    expect(roleGate({ ...run, roleStart: { reviewer: condition("jev") } }, "reviewer")).toMatchObject({ state: "lead-decides", text: "Ready" });
    for (const held of [
      { ...run, roleStart: { reviewer: condition("jev") } },
      checked("unclear"),
    ]) {
      expect(roleGate(held, "reviewer", { fallback: "hold" })).toMatchObject({ state: "waiting", reason: expect.stringContaining("held") });
      expect(stuckRoles(held, { fallback: "hold" })).toEqual([]);
    }
  });

  it("reports cycle, empty and failed prerequisite deadlocks", () => {
    const cycle = { ...board(["fixer", "reviewer"]), roleStart: { fixer: after(["reviewer"]), reviewer: after(["fixer"]) } };
    expect(roleGate(cycle, "reviewer")).toMatchObject({ state: "lead-decides", reason: expect.stringMatching(/reviewer.*fixer.*reviewer/) });
    expect(stuckRoles(cycle).map((item) => item.role)).toEqual(["fixer", "reviewer"]);
    const empty = { ...board(["reviewer"]), roleStart: { reviewer: after(["fixer"]) } };
    expect(roleGate(empty, "reviewer")).toMatchObject({ state: "lead-decides", reason: expect.stringContaining("fixer has no task") });
    const run = board(["fixer", "reviewer"]);
    const failed = { ...run, tasks: run.tasks.map((task) => task.role === "fixer" ? { ...task, state: "done" as const, verdict: "fail" as const } : task), roleStart: { reviewer: after(["fixer"]) } };
    expect(roleGate(failed, "reviewer")).toMatchObject({ state: "lead-decides", reason: expect.stringContaining("fixer failed") });
  });

  it("treats attention as busy for results and deadlock detection", () => {
    let run = board(["fixer", "reviewer"]);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = updateMember(run, "a", { state: "attention" }, now);
    const waiting = { ...run, tasks: run.tasks.map((task) => task.role === "fixer" ? { ...task, state: "done" as const } : task), roleStart: { reviewer: after(["fixer"]) } };
    expect(roleResult(waiting, "fixer")).toBe("pending");
    expect(roleGate(waiting, "reviewer").state).toBe("waiting");
    expect(stuckRoles(waiting)).toEqual([]);
    const elsewhere = { ...waiting, tasks: waiting.tasks.filter((task) => task.role !== "fixer") };
    expect(roleGate(elsewhere, "reviewer").state).toBe("waiting");
  });
});

describe("role fallback scheduling", () => {
  it("uses the configured fallback before deciding whether to notify the lead", () => {
    const run = { ...board(["fixer"]), roleStart: { fixer: condition("jev") } };
    expect(nextStep(run, { fallback: "team-lead" }).kind).toBe("notify-lead");
    expect(nextStep(run, { fallback: "hold" }).kind).toBe("none");
  });

  it("leaves command-check notices to the role-specific lead message", () => {
    const run = { ...board(["fixer"]), roleStart: { fixer: condition("command", "verify") },
      startChecks: { fixer: { state: "unclear" as const, tries: 1, at: now, detail: "unavailable", boardSeq: 0 } } };
    expect(nextStep(run, { fallback: "team-lead", commandNotices: true }).kind).toBe("none");
  });
});

describe("closable members", () => {
  it("requires idle, collected, unretired members with no outstanding role work", () => {
    let run = board(["fixer"]);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = claimTask(run, "a", "T1", now).run;
    run = completeTask(run, "a", "T1", "Finished", now).run;
    run = markCollected(finishMember(run, "a", "completed", "Done", now), now);
    const member = run.members[0];
    const accepted = { ...run.tasks[0], acceptedAt: now };
    const ready = { ...run, tasks: [accepted] };
    expect(closableMembers(ready)).toEqual([member]);
    expect(closableMembers({ ...ready, members: [{ ...member, state: "working" }] })).toEqual([]);
    expect(closableMembers({ ...ready, members: [{ ...member, retired: true }] })).toEqual([]);
    expect(closableMembers({ ...ready, members: [{ ...member, collected: false }] })).toEqual([]);
    expect(closableMembers({ ...ready, tasks: [{ ...accepted, state: "todo" }] })).toEqual([]);
    expect(closableMembers({ ...ready, tasks: [{ ...accepted, acceptedAt: undefined }] })).toEqual([]);
  });

  it("keeps an accepted member available for ready shared work", () => {
    let run = board(["fixer"]);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = claimTask(run, "a", "T1", now).run;
    run = completeTask(run, "a", "T1", "Finished", now).run;
    run = markCollected(finishMember(run, "a", "completed", "Done", now), now);
    run = { ...run, tasks: run.tasks.map((task) => ({ ...task, acceptedAt: now })) };
    run = addTasks(run, [{ title: "Shared task" }], "lead", now).run;
    expect(closableMembers(run)).toEqual([]);
  });

  it("increments completion revisions after a task is reopened and completed again", () => {
    let run = board(["fixer"]);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = claimTask(run, "a", "T1", now).run;
    run = completeTask(run, "a", "T1", "First", now).run;
    expect(run.tasks[0].completionRevision).toBe(1);
    run = { ...run, tasks: [{ ...run.tasks[0], state: "doing" }] };
    run = completeTask(run, "a", "T1", "Second", now).run;
    expect(run.tasks[0].completionRevision).toBe(2);
  });

  it("does not close a member holding an unassigned task", () => {
    let run = board(["fixer"]);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = claimTask(run, "a", "T1", now).run;
    run = completeTask(run, "a", "T1", "Finished", now).run;
    run = addTasks(run, [{ title: "Shared task" }], "lead", now).run;
    run = claimTask(run, "a", "T2", now).run;
    run = markCollected(finishMember(run, "a", "completed", "Waiting", now), now);
    const accepted = { ...run, tasks: run.tasks.map((task) => task.id === "T1" ? { ...task, acceptedAt: now } : task) };
    expect(accepted.tasks[1]).toMatchObject({ role: null, state: "doing", owner: "a" });
    expect(closableMembers(accepted)).toEqual([]);
  });

  it("closes a delegation member only after its batch is summarized", () => {
    let run = createRun({ id: "D", leadAgentId: "lead", workspaceId: "w", mode: "delegation", title: "t", now });
    run = addBatch(run, { title: "Batch", reason: "Review", warnings: [], followUp: false }, now);
    run = upsertMember(run, { role: "fixer", agentId: "a", title: "fixer", task: "" }, now);
    run = addTasks(run, [{ title: "Packet", role: "fixer" }], "lead", now).run;
    run = attachPacket(run, "T1");
    run = claimTask(run, "a", "T1", now).run;
    run = markCollected(finishMember(run, "a", "completed", "Finished", now), now);
    expect(run.tasks[0]).toMatchObject({ state: "done", owner: "a", completionRevision: 1 });
    expect(closableMembers(run)).toEqual([]);
    run = summarizeBatch(run, "Reviewed", now);
    expect(closableMembers(run)).toEqual([run.members[0]]);
  });

  it.each(["constructor", "__proto__"])("handles prototype-named role %s with unrelated aliases", (role) => {
    let run = board([role]);
    run = upsertMember(run, { role, agentId: "a", title: role, task: "" }, now);
    const member = { ...run.members[0], state: "done" as const, collected: true };
    const task = { ...run.tasks[0], state: "done" as const, acceptedAt: now };
    const ready = { ...run, members: [member], tasks: [task], tabs: { tester: "fixer" } };
    expect(roleResult(ready, role)).toBe("done");
    expect(closableMembers(ready)).toEqual([member]);
    expect(closableMembers({ ...ready, tasks: [{ ...task, state: "todo" }] })).toEqual([]);
  });
});
