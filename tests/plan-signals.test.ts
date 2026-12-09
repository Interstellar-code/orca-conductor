import { describe, expect, it } from "vitest";
import { addTasks, claimTask, completeTask, createRun, markVerdictsDelivered, rejectTask, releaseTask, reviewPlan, submitPlan, updateMember, upsertMember, type BoardTask, type Run } from "../src/shared/collab";
import { MAX_EVENTS, logEvents, type NewEvent } from "../src/shared/flow";
import { diffSignals, emptySignals, type PlanSignals } from "../src/shared/plan-signals";

const now = "2026-12-09T12:00:00Z";
type TrackedRun = Run & { signals: PlanSignals };

function start(planApproval = false): TrackedRun {
  const run = createRun({ id: "R1", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Build", rounds: 3, planApproval, now });
  const staffed = upsertMember(run, { role: "builder", agentId: "member-1", title: "Builder", task: "" }, now);
  return { ...staffed, signals: diffSignals(null, staffed)! };
}

function change(before: TrackedRun, after: Run, actor?: string): TrackedRun {
  return { ...after, signals: diffSignals(before, after, actor)! };
}

function taskChanges(run: Run, patch: Partial<BoardTask>, id = "T1"): Run {
  return { ...run, tasks: run.tasks.map((task) => task.id === id ? { ...task, ...patch } : task) };
}

describe("plan signals", () => {
  it("distinguishes kickoff seeds from later member and lead additions", () => {
    let run = start();
    run = change(run, addTasks(run, [{ title: "One" }, { title: "Two" }], "lead", now).run);
    run = change(run, addTasks(run, [{ title: "Follow-up" }], "builder", now).run, "member-1");
    run = change(run, addTasks(run, [{ title: "Recheck" }], "lead", now).run);
    expect(run.signals).toMatchObject({ seeded: 2, added: { member: 1, lead: 1 } });
  });

  it("counts repeated send-backs but distinct tasks once, keeps latest 20 clipped feedback entries and counts evictions", () => {
    let run = start();
    run = change(run, addTasks(run, [{ title: "One" }, { title: "Two" }], "lead", now).run);
    for (let attempt = 0; attempt < 22; attempt += 1) {
      const task = attempt === 21 ? "T2" : "T1";
      run = change(run, claimTask(run, "member-1", task, now).run, "member-1");
      run = change(run, completeTask(run, "member-1", task, "Done", now).run, "member-1");
      const feedback = `${attempt}: ${"x".repeat(300)}`;
      run = change(run, rejectTask(run, task, feedback, now).run, attempt === 21 ? undefined : "reviewer-2");
    }
    expect(run.signals).toMatchObject({ sentBack: 22, sentBackTasks: ["T1", "T2"], feedbackDropped: 2 });
    expect(run.signals.feedback).toHaveLength(20);
    expect(run.signals.feedback[0]).toMatchObject({ task: "T1", round: 1, by: "reviewer-2", text: expect.stringMatching(/^2: /) });
    expect(run.signals.feedback.at(-1)).toMatchObject({ task: "T2", round: 1, by: "plugin", text: expect.stringMatching(/^21: /) });
    expect(run.signals.feedback.every(({ text }) => text.length === 280)).toBe(true);
    const events = Array.from({ length: MAX_EVENTS + 1 }, (): NewEvent => ({ component: "board", action: "post", direction: "in", from: "lead", to: [], subject: "", note: "" }));
    const clipped = change(run, logEvents(run, events, now));
    expect(clipped.signals).toBe(run.signals);
  });

  it("does not keep blank feedback when a task is reopened", () => {
    let run = start();
    run = change(run, addTasks(run, [{ title: "One" }], "lead", now).run);
    run = change(run, taskChanges(run, { state: "done", owner: "member-1" }));
    const reopened = change(run, taskChanges(run, { state: "todo", feedback: "" }), "lead");
    expect(reopened.signals).toMatchObject({ sentBack: 1, sentBackTasks: ["T1"], feedback: [] });
  });

  it("shares release classification, counting only reassigns, non-null role changes, and transitions to dropped", () => {
    let run = start();
    run = change(run, addTasks(run, [{ title: "One", role: "builder" }], "lead", now).run);
    run = change(run, claimTask(run, "member-1", "T1", now).run, "member-1");
    const direct = change(run, taskChanges(run, { state: "todo", owner: null }), "member-1");
    const relayed = change(run, releaseTask(run, "member-1", "T1", now).run, "lead");
    expect(direct.signals.reassigns).toBe(0);
    expect(relayed.signals.reassigns).toBe(0);
    run = change(run, taskChanges(run, { state: "todo", owner: null, role: "reviewer" }), "lead");
    run = change(run, taskChanges(run, { role: null, state: "dropped" }), "lead");
    run = change(run, taskChanges(run, { role: "other" }), "lead");
    expect(run.signals).toMatchObject({ reassigns: 1, drops: 1, roleChanges: 2 });
  });

  it("counts a pending member-plan return and records the first true stall only", () => {
    let run = start(true);
    run = change(run, addTasks(run, [{ title: "One", role: "builder" }], "lead", now).run);
    run = change(run, claimTask(run, "member-1", "T1", now).run, "member-1");
    run = change(run, submitPlan(run, "member-1", "T1", "Build it", now).run, "member-1");
    run = change(run, updateMember(run, "member-1", { state: "done" }, now));
    expect(run.signals.stalled).toEqual([]);
    run = change(run, reviewPlan(run, "T1", false, "Revise it", now).run, "lead");
    expect(run.signals).toMatchObject({ planReturns: 1, stalled: [] });
    run = change(run, markVerdictsDelivered(run, ["T1"], true, now));
    expect(run.signals).toMatchObject({ planReturns: 1, stalled: [{ task: "T1", round: 1 }] });
    run = change(run, updateMember(run, "member-1", { state: "working" }, now));
    run = change(run, { ...updateMember(run, "member-1", { state: "done" }, now), round: 2 });
    expect(run.signals).toMatchObject({ planReturns: 1, stalled: [{ task: "T1", round: 1 }], roundsPlanned: 3, roundsEntered: 2 });
  });

  it("flags a stall the moment the owner goes idle, from the member change alone", () => {
    let run = start();
    run = change(run, addTasks(run, [{ title: "One", role: "builder" }], "lead", now).run);
    run = change(run, claimTask(run, "member-1", "T1", now).run, "member-1");
    const tasks = run.tasks;
    run = change(run, updateMember(run, "member-1", { state: "done" }, now));
    expect(run.tasks).toBe(tasks);
    expect(run.signals.stalled).toEqual([{ task: "T1", round: 1 }]);
    // A change that touches neither tasks nor members leaves the signals as they were.
    const same = diffSignals(run, run);
    expect(same).toBe(run.signals);
  });

  it("preserves no-op identity, legacy absence, and the highest entered round", () => {
    const run = start();
    expect(emptySignals()).toMatchObject({ seeded: 0, roundsPlanned: 0, roundsEntered: 0 });
    expect(diffSignals(run, run)).toBe(run.signals);
    expect(diffSignals(run, { ...run, title: "New title" })).toBe(run.signals);
    const { signals: _removed, ...legacy } = run;
    expect(diffSignals(legacy, { ...legacy, round: 2 })).toBeUndefined();
    const later = change(run, { ...run, round: 3 });
    expect(change(later, { ...later, round: 2 }).signals).toBe(later.signals);
    expect(later.signals).toMatchObject({ roundsPlanned: 3, roundsEntered: 3 });
  });
});
