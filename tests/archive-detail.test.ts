import { describe, expect, it } from "vitest";
import { archiveMarkdown, changesOf, closingOf, criteriaOf, decisionsOf, itemNowOf, journeyOf, timelineOf } from "../src/shared/archive-detail";
import type { ArchiveDetail, ArchiveRow } from "../src/shared/board-views";

const run = { createdAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-03T00:00:00Z", endReason: "lead-closed" as const, outcomeBy: "lead" as const, outcomeNote: "outcome", posts: [{ author: "lead", kind: "note", text: "board" }], batches: [{ summary: "batch" }], tasks: [] };
const row = { id: "R1", itemId: "I1", itemLabel: "#1", itemTitle: "Item", title: "Run", createdAt: run.createdAt, endedAt: run.endedAt, outcome: "done", stage: "Build" } as ArchiveRow;

describe("archive detail projections", () => {
  it("chooses the first nonblank closing source", () => {
    expect(closingOf({ ...run, closingNote: " lead " })).toEqual({ text: "lead", source: "lead" });
    expect(closingOf(run)).toEqual({ text: "outcome", source: "lead" });
    expect(closingOf({ ...run, outcomeBy: "plugin" })).toEqual({ text: "outcome", source: "plugin" });
    expect(closingOf({ ...run, outcomeNote: "" }).text).toBe("board");
    expect(closingOf({ ...run, outcomeNote: "", posts: [] }).text).toBe("batch");
    expect(closingOf({ ...run, outcomeNote: "", posts: [], batches: [] }).text).toBe("No closing note.");
  });
  it("matches only first in-range one-based verdicts", () => {
    expect(criteriaOf({ brief: { acceptance: ["A", "B", "C"] }, criteria: [{ index: 0, met: true, evidence: "bad" }, { index: 2, met: false, evidence: "why" }, { index: 2, met: true, evidence: "duplicate" }, { index: 4, met: true, evidence: "bad" }] })).toEqual([
      { index: 1, text: "A", verdict: null }, { index: 2, text: "B", verdict: { met: false, evidence: "why" } }, { index: 3, text: "C", verdict: null },
    ]);
    expect(criteriaOf({ brief: null })).toEqual([]);
  });
  it("orders only the item's journey and describes current state", () => {
    expect(journeyOf([row, { ...row, id: "R0", createdAt: "2025-01-01", endedAt: null }, { ...row, id: "R2", itemId: "I2" }], "I1").map((r) => r.id)).toEqual(["R0", "R1"]);
    expect(itemNowOf(null, []).kind).toBe("gone");
    expect(itemNowOf({ id: "I1", status: "shipped", flow: null }, []).kind).toBe("shipped");
    expect(itemNowOf({ id: "I1", status: "ended", flow: null }, []).kind).toBe("ended");
    expect(itemNowOf({ id: "I1", status: "open", flow: null }, []).kind).toBe("inbox");
    expect(itemNowOf({ id: "I1", status: "working", flow: null }, [{ id: "R2", itemId: "I1", status: "active" }]).kind).toBe("live");
    expect(itemNowOf({ id: "I1", status: "waiting", flow: null }, []).kind).toBe("moved");
  });
  it("projects recorded decisions and omits unfinished commands", () => {
    const event = { at: "2026-01-01", actor: "conductor", text: "text", data: null };
    expect(decisionsOf([{ ...event, kind: "decision", action: "decided" }, { ...event, kind: "command", action: "started" }, { ...event, kind: "you", action: "gate-approved" }, { ...event, kind: "you", action: "gate-sent-back" }, { ...event, kind: "conductor", action: "escalated" }, { ...event, kind: "command", action: "finished", data: { exitCode: 0 } }, { ...event, kind: "command", action: "finished", data: { exitCode: 2 } }, { ...event, kind: "command", action: "warned" }, { ...event, kind: "command", action: "timed-out" }]).map((d) => d.result)).toEqual(["approved", "sent back", "escalated", "pass", "fail", "warned", "cancelled"]);
  });
  it("does not present manual results as workflow decisions", () => {
    const event = { at: "2026-01-01", actor: "user", kind: "command", action: "finished", text: "Manual failure" };
    expect(decisionsOf([
      { ...event, data: { trigger: "manual", exitCode: 1 } },
      { ...event, actor: "conductor", text: "Automated pass", data: { trigger: "block", exitCode: 0 } },
    ])).toEqual([{ at: event.at, text: "Automated pass", result: "pass", by: "exit code" }]);
  });
  it("deduplicates changed files and orders the timeline", () => {
    expect(changesOf([{ files: ["z", "a"] }, { files: ["a", "b"] }])).toEqual(["a", "b", "z"]);
    expect(timelineOf({ ...run, tasks: [{ id: "T1", title: "Done", state: "done", updatedAt: "2026-01-02T00:00:00Z" }] }, [{ at: "2026-01-02T12:00:00Z", actor: "conductor", kind: "team", text: "Event", runId: "R1" }, { at: "2026-01-02", actor: "conductor", kind: "team", text: "Other", runId: "R2" }], "R1").map((e) => e.text)).toEqual(["Run started", "Done", "Event", "Run closed: lead-closed"]);
  });
  it("retains scoped Jev decisions once in detail and Markdown without unrelated actions", () => {
    const event = { at: "2026-01-02T00:00:00Z", runId: "R1", data: null };
    const events = [
      { ...event, actor: "jev", kind: "decision", action: "jev-below-threshold", text: "UI check: Pass", data: { score: 0.62 } },
      { ...event, runId: "R2", actor: "jev", kind: "decision", action: "jev-advised", text: "Other run" },
      { ...event, actor: "jev", kind: "you", action: "gate-approved", text: "Jev approval" },
      { ...event, actor: "jev", kind: "command", action: "warned", text: "Jev warning" },
      { ...event, actor: "conductor", kind: "decision", action: "sent-to-you", text: "Hidden decision" },
      { ...event, actor: "you", kind: "you", action: "gate-approved", text: "Visible approval" },
      { ...event, actor: "conductor", kind: "command", action: "warned", text: "Visible warning" },
    ];
    const decisions = decisionsOf(events, "R1");
    const timeline = timelineOf(run, events, "R1");
    expect(decisions.map((entry) => entry.text)).toEqual(["UI check: Pass", "Visible approval", "Visible warning"]);
    expect(decisions[0]).toMatchObject({ by: "jev", score: 0.62, result: "unsure", outcome: "sent-to-you" });
    expect(timeline.map((entry) => entry.text)).toEqual(["Run started", "Visible approval", "Visible warning", "Run closed: lead-closed"]);
    const detail = { row, lead: null, closing: { text: "Finished", source: "lead" }, hasBrief: false, criteria: [], journey: [], now: null, members: [], tasks: [], decisions, changes: [], timeline, followUp: { ok: true }, reopen: { ok: true }, problems: [] } as ArchiveDetail;
    const markdown = archiveMarkdown(detail);
    expect(markdown).toContain("Visible approval");
    expect(markdown).toContain("Visible warning");
    expect(markdown).toContain("UI check: Pass (by Jev · 0.62 · unsure)");
    expect(markdown).not.toMatch(/Jev approval|Jev warning|Hidden decision|Other run/);
  });
  it("exports every detail part without invented cost", () => {
    const detail = { row, lead: null, closing: { text: "Finished", source: "lead" }, hasBrief: true, criteria: [{ index: 1, text: "Works", verdict: { met: true, evidence: "checked" } }, { index: 2, text: "Unknown", verdict: null }], journey: [row], now: { kind: "ended", runId: null }, members: [], tasks: [], decisions: [], changes: [], timeline: [], followUp: { ok: true }, reopen: { ok: true }, problems: [] } as ArchiveDetail;
    expect(archiveMarkdown(detail)).toBe(`# Item

Run: R1
Outcome: done
Team: unknown

## What happened

Finished

## Journey

- 2026-01-03T00:00:00Z · Build · done (R1)
- Now: ended

## Brief against result

- Works: met — checked
- Unknown: no verdict

## Members


## Tasks


## Decisions and checks


## Changes

No files changed.

## Timeline

`);
    expect(archiveMarkdown(detail)).not.toMatch(/cost/i);
  });
});
