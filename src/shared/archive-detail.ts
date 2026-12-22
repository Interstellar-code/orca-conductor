// Pure archive projections. Inputs are structural so the M2 F5.6/F8 models and
// the optional M4 F12.4 close fields can be used without storage or host access.
import type { ArchiveCriterion, ArchiveDecision, ArchiveDetail, ArchiveRow, ArchiveTimelineEntry, ItemNow } from "./board-views";
import { isManualCommandEvent } from "./run-command";
import { jevOutcome } from "./board-activity";
import type { WorkItemStatus } from "./work-items";

// Run fields in M2 F8 and the optional close fields in M4 F12.4.
interface ClosingRun {
  closingNote?: string;
  outcomeNote: string;
  outcomeBy: "lead" | "plugin" | null;
  posts: readonly { author: string; kind: string; text: string }[];
  batches: readonly { summary: string }[];
}

export function closingOf(run: ClosingRun): ArchiveDetail["closing"] {
  const note = run.closingNote?.trim();
  if (note) return { text: note, source: "lead" };
  const outcome = run.outcomeNote.trim();
  if (outcome) return { text: outcome, source: run.outcomeBy === "plugin" ? "plugin" : "lead" };
  for (let i = run.posts.length - 1; i >= 0; i--) {
    const post = run.posts[i];
    if (post.author === "lead" && post.kind === "note" && post.text.trim()) return { text: post.text.trim(), source: "lead" };
  }
  for (let i = run.batches.length - 1; i >= 0; i--) {
    const summary = run.batches[i].summary.trim();
    if (summary) return { text: summary, source: "lead" };
  }
  return { text: "No closing note.", source: run.outcomeBy === "plugin" ? "plugin" : "lead" };
}

// Older runs may have acceptance criteria without recorded verdicts.
export function criteriaOf(run: { brief: { acceptance: readonly string[] } | null; criteria?: readonly { index: number; met: boolean | null; evidence: string }[] }): ArchiveCriterion[] {
  const acceptance = run.brief?.acceptance ?? [];
  const verdicts = new Map<number, { met: boolean | null; evidence: string }>();
  for (const verdict of run.criteria ?? []) {
    if (Number.isInteger(verdict.index) && verdict.index >= 1 && verdict.index <= acceptance.length && !verdicts.has(verdict.index)) {
      verdicts.set(verdict.index, { met: verdict.met, evidence: verdict.evidence });
    }
  }
  return acceptance.map((text, i) => ({ index: i + 1, text, verdict: verdicts.get(i + 1) ?? null }));
}

export function journeyOf(rows: readonly ArchiveRow[], itemId: string): ArchiveRow[] {
  return rows.filter((row) => row.itemId === itemId).sort((a, b) => Date.parse(a.endedAt ?? a.createdAt) - Date.parse(b.endedAt ?? b.createdAt) || a.id.localeCompare(b.id));
}

// WorkItem and Run identities/statuses from M2 F5.6 and F8.
export function itemNowOf(item: { id: string; status: WorkItemStatus; flow: { workstream: string | null; block: string | null } | null } | null, liveRuns: readonly { id: string; itemId?: string | null; status: "active" | "closed" }[]): ItemNow {
  if (!item) return { kind: "gone", runId: null };
  const location = { status: item.status, workstream: item.flow?.workstream ?? null, stage: item.flow?.block ?? null };
  const live = liveRuns.find((run) => run.itemId === item.id && run.status === "active");
  if (live) return { kind: "live", runId: live.id, ...location };
  if (item.status === "shipped") return { kind: "shipped", runId: null, ...location };
  if (item.status === "ended") return { kind: "ended", runId: null, ...location };
  if (item.status === "open" && !item.flow) return { kind: "inbox", runId: null, ...location };
  return { kind: "moved", runId: null, ...location };
}

// FactoryEvent fields and action names from M2 F5.6.
export function decisionsOf(events: readonly { at: string; runId?: string | null; actor: string; kind: string; action: string; text: string; data: { [key: string]: string | number | boolean | null } | null }[], runId?: string): ArchiveDecision[] {
  const result: ArchiveDecision[] = [];
  for (const event of events) {
    if (runId !== undefined && event.runId !== runId) continue;
    if (event.actor === "jev") {
      const outcome = jevOutcome(event);
      if (outcome) {
        const score = event.data?.score;
        result.push({ at: event.at, by: "jev", text: event.text, outcome, score: typeof score === "number" ? score : null,
          result: outcome === "sent-to-you" ? "unsure" : outcome === "no-answer" ? "no answer" : outcome });
      }
      continue;
    }
    let verdict: Exclude<ArchiveDecision, { by: "jev" }>["result"] | null = null;
    let by: ArchiveDecision["by"] = "you";
    if (event.kind === "you") {
      if (event.action === "gate-approved") verdict = "approved";
      else if (event.action === "gate-sent-back") verdict = "sent back";
      else if (event.action === "taken-over") verdict = "cancelled";
    } else if (event.kind === "conductor" && event.action === "escalated") verdict = "escalated";
    else if (event.kind === "command") {
      if (isManualCommandEvent({ kind: "command", data: event.data })) continue;
      const { fileVerdict, exitCode } = event.data ?? {};
      by = fileVerdict === undefined ? "exit code" : "result file";
      if (event.action === "warned") verdict = "warned";
      else if (event.action === "timed-out") verdict = "cancelled";
      else if (event.action === "finished") {
        if (fileVerdict === "pass" || fileVerdict === "fail" || fileVerdict === "unclear") verdict = fileVerdict;
        else if (fileVerdict === undefined && typeof exitCode === "number") verdict = exitCode === 0 ? "pass" : "fail";
      }
    }
    if (verdict) result.push({ at: event.at, text: event.text, result: verdict, by });
  }
  return result;
}

// BoardTask.files from M2 F8.
export function changesOf(tasks: readonly { files: readonly string[] }[]): string[] {
  return [...new Set(tasks.flatMap((task) => task.files))].sort();
}

// Run, BoardTask and FactoryEvent fields from M2 F8 and F5.6.
export function timelineOf(run: { createdAt: string; endedAt: string | null; endReason: string | null; tasks: readonly { id: string; title: string; state: string; updatedAt: string }[] }, events: readonly { at: string; actor: string; kind: string; text: string; runId: string | null }[], runId: string): ArchiveTimelineEntry[] {
  const entries: ArchiveTimelineEntry[] = [{ at: run.createdAt, text: "Run started" }];
  for (const task of run.tasks) if (task.state === "done") entries.push({ at: task.updatedAt, text: task.title });
  for (const event of events) if (event.runId === runId && event.actor !== "jev" && event.kind !== "decision") entries.push({ at: event.at, text: event.text });
  if (run.endedAt) entries.push({ at: run.endedAt, text: run.endReason ? `Run closed: ${run.endReason}` : "Run closed" });
  return entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function archiveMarkdown(detail: ArchiveDetail): string {
  const lines = [`# ${detail.row.itemTitle ?? detail.row.title}`, "", `Run: ${detail.row.id}`, `Outcome: ${detail.row.outcome ?? "unknown"}`, `Team: ${detail.row.team ?? "unknown"}`, "", "## What happened", "", detail.closing.text, "", "## Journey", ""];
  for (const row of detail.journey) lines.push(`- ${row.endedAt ?? row.createdAt} · ${row.stage ?? row.title} · ${row.outcome ?? "unknown"} (${row.id})`);
  if (detail.now) lines.push(`- Now: ${detail.now.kind}${detail.now.runId ? ` (${detail.now.runId})` : ""}`);
  lines.push("", "## Brief against result", "");
  if (!detail.hasBrief) lines.push("This run had no brief.");
  for (const criterion of detail.criteria) {
    const verdict = !criterion.verdict ? "no verdict" : criterion.verdict.met === null ? "not checked" : criterion.verdict.met ? "met" : "not met";
    lines.push(`- ${criterion.text}: ${verdict}${criterion.verdict?.evidence ? ` — ${criterion.verdict.evidence}` : ""}`);
  }
  lines.push("", "## Members", "");
  for (const member of detail.members) lines.push(`- ${member.role}${member.agent ? ` · ${member.agent}` : ""}${member.model ? ` · ${member.model}` : ""}: ${member.state}${member.result ? ` — ${member.result}` : ""}`);
  lines.push("", "## Tasks", "");
  for (const task of detail.tasks) lines.push(`- ${task.id} ${task.title}: ${task.state}${task.owner ? ` · ${task.owner}` : ""}${task.sentBack ? " · sent back" : ""}${task.result ? ` — ${task.result}` : ""}`);
  lines.push("", "## Decisions and checks", "");
  for (const decision of detail.decisions) {
    if (decision.by === "jev") {
      const score = decision.score === null ? "" : ` · ${decision.score.toFixed(2)}`;
      lines.push(`- ${decision.at} · ${decision.text} (by Jev${score} · ${decision.result})`);
    } else lines.push(`- ${decision.at} · ${decision.text}: ${decision.result} (by ${decision.by})`);
  }
  lines.push("", "## Changes", "");
  if (detail.changes.length) for (const path of detail.changes) lines.push(`- ${path}`);
  else lines.push("No files changed.");
  lines.push("", "## Timeline", "");
  for (const entry of detail.timeline) lines.push(`- ${entry.at} · ${entry.text}`);
  for (const problem of detail.problems) lines.push(`\nCould not load ${problem.part}: ${problem.message}`);
  return `${lines.join("\n")}\n`;
}
