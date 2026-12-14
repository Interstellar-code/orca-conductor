import { briefText, type Run } from "../../../shared/collab";

// A portable draft only: starting a linked run requires an owner-authorized handoff.
export function followUpDraft(run: Run, team: string | null): string {
  const unfinished = run.tasks.filter(task => task.state !== "done" && task.state !== "dropped");
  return [
    `Follow-up to run ${run.id}`,
    team ? `Original team: ${team}` : "Original team: not recorded",
    "Review and confirm this draft before starting a new run.",
    run.brief ? briefText(run.brief) : "No brief was recorded for the original run.",
    unfinished.length ? ["Unfinished tasks:", ...unfinished.map(task => `- ${task.title}${task.detail ? `: ${task.detail}` : ""}`)].join("\n") : "No unfinished tasks were recorded.",
  ].join("\n\n");
}
