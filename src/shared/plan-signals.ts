import { stalledTasks, type Run } from "./collab";
import { taskBoardReturn, taskPlanReturned, type FlowParty } from "./flow";
import { cutText } from "./text";

interface TaskAtRound {
  task: string;
  round: number;
}

interface Feedback extends TaskAtRound {
  by: FlowParty;
  text: string;
}

export interface PlanSignals {
  seeded: number;
  added: { member: number; lead: number };
  sentBack: number;
  sentBackTasks: string[];
  feedback: Feedback[];
  feedbackDropped: number;
  planReturns: number;
  drops: number;
  reassigns: number;
  roleChanges: number;
  stalled: TaskAtRound[];
  roundsPlanned: number;
  roundsEntered: number;
}

const MAX_FEEDBACK = 20;
const MAX_FEEDBACK_TEXT = 280;

export function emptySignals(): PlanSignals {
  return {
    seeded: 0, added: { member: 0, lead: 0 }, sentBack: 0, sentBackTasks: [], feedback: [], feedbackDropped: 0,
    planReturns: 0, drops: 0, reassigns: 0, roleChanges: 0, stalled: [], roundsPlanned: 0, roundsEntered: 0,
  };
}

/** Update recorded counters from state transitions, without reading or depending on trace events. */
export function diffSignals(before: (Run & { signals?: PlanSignals }) | null, after: Run, actor: FlowParty = "plugin"): PlanSignals | undefined {
  if (before && (!before.signals || before === after)) return before.signals;
  const previous = before?.signals ?? emptySignals();
  let next: PlanSignals | undefined;
  const update = () => next ??= { ...previous };
  if (previous.roundsPlanned !== after.rounds) update().roundsPlanned = after.rounds;
  if (previous.roundsEntered < after.round) update().roundsEntered = after.round;

  if (before?.tasks !== after.tasks) {
    const prior = new Map(before?.tasks.map((task) => [task.id, task]));
    for (const task of after.tasks) {
      const was = prior.get(task.id);
      if (!was) {
        if (!prior.size) update().seeded += 1;
        else {
          const added = update().added;
          if (added === previous.added) next!.added = { ...added };
          next!.added[task.createdBy === "lead" ? "lead" : "member"] += 1;
        }
        continue;
      }
      if (was === task) continue;
      const returned = taskBoardReturn(was, task, actor);
      if (returned === "drop") update().drops += 1;
      if (returned === "reassign") update().reassigns += 1;
      if (returned === "reject") {
        const signals = update();
        signals.sentBack += 1;
        if (!signals.sentBackTasks.includes(task.id)) {
          if (signals.sentBackTasks === previous.sentBackTasks) signals.sentBackTasks = [...signals.sentBackTasks];
          signals.sentBackTasks.push(task.id);
        }
        if (task.feedback) {
          if (signals.feedback === previous.feedback) signals.feedback = [...signals.feedback];
          signals.feedback.push({ task: task.id, round: after.round, by: actor, text: cutText(task.feedback, MAX_FEEDBACK_TEXT) });
        }
      }
      if (taskPlanReturned(was, task)) update().planReturns += 1;
      if (was.role !== null && was.role !== task.role) update().roleChanges += 1;
    }
  }
  if (next && next.feedback.length > MAX_FEEDBACK) {
    const dropped = next.feedback.length - MAX_FEEDBACK;
    next.feedback.splice(0, dropped);
    next.feedbackDropped += dropped;
  }
  if (before?.tasks !== after.tasks || before?.members !== after.members) {
    for (const task of stalledTasks(after)) {
      if (previous.stalled.some((entry) => entry.task === task.id)) continue;
      const signals = update();
      if (signals.stalled === previous.stalled) signals.stalled = [...signals.stalled];
      signals.stalled.push({ task: task.id, round: after.round });
    }
  }
  return next ?? previous;
}
