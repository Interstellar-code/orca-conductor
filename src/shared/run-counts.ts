// What a run looks like in a list: how many tasks it finished, how many members it has and how they are doing.
// Pure counts over a run, shared by the runs list and the archive rows.
import type { Run } from "./collab";

export interface RunCounts {
  tasks: { done: number; total: number };
  members: { total: number; working: number; attention: number; failed: number };
}

/** Counts a run's tasks and members: dropped tasks do not count, retired members do not either. */
export function runCounts(run: Run): RunCounts {
  let done = 0;
  let total = 0;
  for (const task of run.tasks) {
    if (task.state === "dropped") continue;
    total += 1;
    if (task.state === "done") done += 1;
  }
  let working = 0;
  let attention = 0;
  let failed = 0;
  let members = 0;
  for (const member of run.members) {
    if (member.retired) continue;
    members += 1;
    if (member.state === "working") working += 1;
    else if (member.state === "attention") attention += 1;
    else if (member.state === "failed") failed += 1;
  }
  return { tasks: { done, total }, members: { total: members, working, attention, failed } };
}
