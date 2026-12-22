import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EventLog } from "../src/worker/event-log";
import { boardActivity } from "../src/worker/board-activity-api";
import type { FactoryEvent, LimitEventData, WorkItem } from "../src/shared/work-items";

const itemId = "W12345678";
const event = (n: number, patch: Partial<FactoryEvent> = {}): FactoryEvent => ({
  id: `2026-01-${String(n).padStart(6, "0")}`, at: "2026-01-01T00:00:00Z", kind: "command", action: "finished",
  text: `event ${n}`, meta: "detail", itemId: null, runId: null, projectId: "p1", data: null, actor: "user", ...patch,
});
function fixture(events: FactoryEvent[], items: Record<string, WorkItem> = {}, runs: Record<string, "active" | "ended"> = {}, countOnly = false) {
  const ordered = [...events].reverse();
  return boardActivity({
    eventLog: { async hasJevDecisions(projectId) {
      return ordered.some(row => (!projectId || row.projectId === projectId) && row.actor === "jev" && row.kind === "decision");
    }, async scan({ before, budget, limit, include }) {
      if (countOnly) throw new Error("Count-only requests should not load an event page.");
      const start = before ? ordered.findIndex((e) => e.id === before) + 1 : 0;
      const events: FactoryEvent[] = [];
      let index = start;
      for (; index < ordered.length && index < start + budget && events.length < limit; index++) {
        if (include(ordered[index])) events.push(ordered[index]);
      }
      return { events, nextBefore: index < ordered.length ? ordered[index - 1].id : null };
    },
    async countItem(id, scope, include) {
      return ordered.filter((row) => row.itemId === id && (!scope.projectId || scope.projectId === row.projectId) && include(row)).length;
    },
    async countRun(id, scope, include) {
      return ordered.filter((row) => row.runId === id && (!scope.projectId || scope.projectId === row.projectId) && include(row)).length;
    } },
    store: { get: (id) => runs[id] ? { status: runs[id] } : undefined, archivedRuns: () => [] },
    workItems: { get: async (id) => items[id] },
    resolveProject: async ({ projectId }) => projectId ?? "p1",
    approvalCards: async (_scope, items) => new Map(items.map((item) => [item.id, `card:${item.id}`])),
  });
}
const item = (status: WorkItem["status"], extra: Partial<WorkItem> = {}): WorkItem => ({
  version: 1, id: itemId, title: "Issue", details: "", kind: "bug", source: "github", sourceRef: { kind: "github", id: "52", url: null, label: null },
  status, projectId: "p1", workspaceId: null, labels: [], goesTo: null, flow: null, projectPath: null, projectName: null,
  visits: [], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", ...extra,
});

describe("board activity", () => {
  it("uses durable terminal counts after deletion and hides internal and automated decision consequences", async () => {
    const runId = "R00000001";
    const common = { runId, itemId, kind: "conductor", actor: "conductor" } as const;
    const pass = { ...common, kind: "you", actor: "user", action: "ui-check-passed",
      data: { taskId: "T1", check: 1, screenshotCount: 9, resolutionGeneration: 2, role: "ui" } } as const;
    const activity = fixture([
      event(1, { ...common, action: "ui-check-waiting" }),
      event(2, { ...pass, action: "ui-check-sent-back" }),
      event(3, { ...pass, actor: "jev" }), event(4, { ...pass, actor: "jev", action: "ui-check-sent-back" }),
      event(5, pass), event(6, { ...common, action: "ui-check-auto-passed" }),
      event(7, { ...common, action: "evidence-deleted", data: { count: 17 } }),
      ...["app-started", "app-stopped", "app-failed", "evidence-added"].map((action, i) => event(i + 8, { ...common, action })),
    ], { [itemId]: item("ended") }, { [runId]: "ended" });
    const { rows } = await activity({ projectId: "p1" });
    expect(rows.map(row => [row.kind, row.text])).toEqual([
      ["conductor", "Screenshots deleted for #52"], ["conductor", "UI check passed by exit code"],
      ["you", "UI check passed · 9 screenshots"], ["you", "UI check sent back to ui"], ["conductor", "UI check waits for you"],
    ]);
    for (const row of rows) expect(row).toMatchObject({ meta: "#52 · UI check", target: { tab: "archive", run: runId } });
  });
  it("keeps polling bounded with old, absent and newly appended decisions outside the requested page", async () => {
    const dir = await mkdtemp(join(tmpdir(), "activity-presence-"));
    try {
      await mkdir(join(dir, "events"));
      const rows = Array.from({ length: 2002 }, (_, i) => event(i + 1, { projectId: i % 2 ? "p1" : "p2" }));
      rows[0] = event(1, { kind: "decision", actor: "jev", action: "jev-advised", projectId: "p1" });
      await writeFile(join(dir, "events", "2026-01.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
      const eventLog = new EventLog(dir);
      const scan = vi.spyOn(eventLog, "scan");
      await eventLog.append({ kind: "decision", actor: "jev", action: "jev-advised", projectId: "p1", text: "Old decision" },
        "2025-12-01T00:00:00.000Z");
      const read = boardActivity({ eventLog, store: { get: () => undefined, archivedRuns: () => [] },
        workItems: { get: async () => undefined }, resolveProject: async ({ projectId }) => projectId!,
        approvalCards: async () => new Map() });
      const range = { before: event(2002).id, through: event(1990).id, limit: 1 };
      for (let poll = 0; poll < 2; poll++) {
        expect(await read({ ...range, projectId: "p1" })).toMatchObject({ hasDecisions: true });
        expect(await read({ ...range, projectId: "p2" })).not.toHaveProperty("hasDecisions");
        expect(await read({ ...range, allProjects: true })).toMatchObject({ hasDecisions: true });
      }
      await eventLog.append({ kind: "decision", actor: "jev", action: "jev-decided", projectId: "p2", text: "Routing: Support" },
        "2026-02-01T00:00:00.000Z");
      expect(await read({ ...range, projectId: "p2" })).toMatchObject({ hasDecisions: true, rows: [{ id: event(2001).id }] });
      expect(await read({ ...range, projectId: "p1" })).toMatchObject({ hasDecisions: true });
      expect(scan).toHaveBeenCalledTimes(8);
      expect(scan.mock.calls.every(([query]) => query.budget === 2000)).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("bounds sparse mixed-project scans and resumes without losing visible rows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "activity-scan-"));
    try {
      const rows = Array.from({ length: 2102 }, (_, i) => event(i + 1,
        i === 0 ? { itemId } : i === 1 ? { itemId, kind: "team" } :
        i % 2 ? { projectId: "p2", itemId } : { itemId, kind: "team" }));
      await mkdir(join(dir, "events"));
      await writeFile(join(dir, "events", "2026-01.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
      const read = boardActivity({
        eventLog: new EventLog(dir), store: { get: () => undefined, archivedRuns: () => [] },
        workItems: { get: async () => undefined }, resolveProject: async () => "p1",
        approvalCards: async () => new Map(),
      });
      const first = await read({ itemId, filter: "command", limit: 1 });
      expect(first.rows).toEqual([]);
      expect(first.nextBefore).toBe(event(103).id);
      expect(first.count).toBe(1052);
      const bounded = await read({ itemId, filter: "command", limit: 1, before: first.nextBefore!, through: event(50).id });
      expect(bounded.rows).toEqual([]);
      expect(bounded.nextBefore).toBe(event(50).id);
      const older = await read({ itemId, filter: "command", limit: 1, before: bounded.nextBefore!, through: event(1).id });
      expect(older.rows.map((row) => row.id)).toEqual([event(1).id]);
      expect(older.nextBefore).toBeNull();
      expect(older.count).toBe(1052);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("filters and counts itemless run events independently of pagination and project", async () => {
    const rows = [event(1, { runId: "run-1" }), event(2, { runId: "run-1", itemId }),
      event(3, { runId: "run-2" }), event(4, { runId: "run-1", projectId: "p2" })];
    const read = fixture(rows);
    const first = await read({ runId: "run-1", filter: "command", limit: 1 });
    expect(first.rows.map((row) => row.id)).toEqual([event(2).id]);
    expect(first.count).toBe(2);
    const second = await read({ runId: "run-1", filter: "command", limit: 1, before: first.nextBefore! });
    expect(second.rows.map((row) => row.id)).toEqual([event(1).id]);
    expect(second.count).toBe(2);
    expect((await read({ runId: "run-1", itemId })).count).toBe(1);
  });

  it("pages visible events without duplicates or losing the last page", async () => {
    const events = Array.from({ length: 500 }, (_, i) => event(i + 1, i % 5 < 2 ? { action: "held" } : {}));
    const read = fixture(events); const ids: string[] = []; let before: string | undefined;
    do { const page = await read({ limit: 50, before }); ids.push(...page.rows.map((row) => row.id)); before = page.nextBefore ?? undefined; } while (before);
    expect(ids).toEqual(events.filter((_, i) => i % 5 >= 2).reverse().map((e) => e.id));
  });
  it("continues after the scan budget when hidden events fill it", async () => {
    const events = Array.from({ length: 2100 }, (_, i) => event(i + 1, { action: "held" }));
    const page = await fixture(events)({ limit: 50 });
    expect(page.rows).toEqual([]); expect(page.nextBefore).toBe(event(101).id);
  });
  it("reports Jev beyond the page in scope, keeping owner Undo separate from engine decisions", async () => {
    const jev = { kind: "decision", actor: "jev", action: "jev-decided", itemId, runId: "run" } as const;
    const read = fixture([event(1), event(2, { kind: "decision", action: "decided", actor: "conductor" }),
      event(3, { ...jev, data: { point: "route", answerText: "Support/Triage", score: 0.91 } }),
      event(4, { ...jev, action: "jev-advised", data: { point: "plan", answerText: "Approve", score: 0.82 } }),
      event(5, { ...jev, action: "jev-below-threshold", data: { answerText: "Fix", score: 0.71, threshold: 0.85 } }),
      event(6, { ...jev, actor: "user", action: "jev-undone", text: "You undid Routing" }),
      event(7, { ...jev, projectId: "p2" })], { [itemId]: item("ended") });
    expect(await read({ limit: 1 })).toMatchObject({ hasDecisions: true, rows: [{ actor: "user", kind: "decision" }] });
    expect(await read({ filter: "decision" })).toMatchObject({ rows: [
      { actor: "user", text: "You undid Routing" }, { meta: "Jev said Fix at 0.71, below 0.85" },
      { text: "Jev advised: approve #52's plan · 0.82" }, { text: "Jev routed #52 to Support › Triage · 0.91" },
    ] });
    expect(await read({ projectId: "other" })).not.toHaveProperty("hasDecisions");
    expect(await read({ runId: "other" })).not.toHaveProperty("hasDecisions");
    expect(await read({ itemId, runId: "run", limit: 0 })).toMatchObject({ count: 4, hasDecisions: true });
    expect((await read({ filter: "command" })).rows.map((r) => r.id)).toEqual([event(1).id]);
    expect((await read({ filter: "conductor" })).rows.map((r) => r.id)).toEqual([event(2).id]);
  });
  it("opens a digest from automation Activity without falling back to a run for a missing digest id", async () => {
    const digestId = "2026-12-08-1800";
    const row = { kind: "automation", action: "digest-built", runId: "live", text: "Daily digest: 3 shipped, 1 waiting" } as const;
    const read = fixture([event(1, { ...row, data: { digestId } }), event(2, { ...row, data: null })], {}, { live: "active" });
    expect((await read({ filter: "automation", tabs: ["activity", "runs"] })).rows.map(({ text, target }) => ({ text, target }))).toEqual([
      { text: row.text, target: null },
      { text: row.text, target: { tab: "activity", digest: digestId } },
    ]);
    expect((await read({ filter: "automation", tabs: ["runs"] })).rows.every(({ target }) => target === null)).toBe(true);
  });

  it("projects stall nudges and quiet edges with only their intended targets", async () => {
    const nudge = (n: number, after?: string) => event(n, {
      kind: "automation", action: "stall-nudged", actor: "conductor", itemId, runId: "live",
      text: "Stall watch nudged bug-fix",
      meta: `#52 · no progress for 15 min${after ? ` after ${after}` : ""}`,
      data: { runId: "live", team: "bug-fix", nudge: n, silentMinutes: 15, ...(after && { after }) },
    });
    const quiet = (n: number, action: "quiet-started" | "quiet-ended") => event(n, {
      kind: "conductor", action, actor: "conductor", itemId, runId: "live",
      text: action === "quiet-started" ? "Quiet hours began: nothing new starts until 07:00" : "Quiet hours ended: held work starts",
      meta: "", data: { heldCount: 2 },
    });
    const read = fixture([nudge(1, "the e2e failure"), nudge(2), quiet(3, "quiet-started"), quiet(4, "quiet-ended")],
      { [itemId]: item("open") }, { live: "active" });
    const rows = (await read()).rows;
    expect(rows.map(({ filter, text, meta, target }) => ({ filter, text, meta, target }))).toEqual([
      { filter: "conductor", text: "Quiet hours ended: held work starts", meta: "", target: null },
      { filter: "conductor", text: "Quiet hours began: nothing new starts until 07:00", meta: "", target: null },
      { filter: "automation", text: "Stall watch nudged bug-fix", meta: "#52 · no progress for 15 min", target: { tab: "runs", run: "live" } },
      { filter: "automation", text: "Stall watch nudged bug-fix", meta: "#52 · no progress for 15 min after the e2e failure", target: { tab: "runs", run: "live" } },
    ]);
    expect((await read({ filter: "automation", tabs: ["inbox"] })).rows.every((row) => row.target === null)).toBe(true);
    const unavailable = fixture([nudge(1)], { [itemId]: item("open") });
    expect((await unavailable()).rows[0].target).toBeNull();
    expect((await read({ filter: "conductor" })).rows).toHaveLength(2);
  });
  it("projects member swap events with their actual causes and destinations", async () => {
    const resetsAt = new Date(2026, 0, 1, 15, 0).toISOString();
    const swap: LimitEventData["member-swapped"] = {
      role: "ui", from: "claude:haiku-5.5", to: "claude:sonnet-5.5",
      cause: "limit", source: "screen", resetsAt, taskIds: "task-1,task-2",
      fromAgentId: "old", toAgentId: "new", strategy: "replace", chain: "project",
    };
    const cases: { data: LimitEventData["member-swapped"]; text: string; meta: string }[] = [
      { data: swap, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · usage limit, resets 15:00 · fallback chain" },
      { data: { ...swap, source: "conversation" }, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · usage limit, resets 15:00 · fallback chain" },
      { data: { ...swap, source: "start-failure" }, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · failed twice at start · fallback chain" },
      { data: { ...swap, source: "agent-off", cause: "agent-off" }, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · agent off · fallback chain" },
      { data: { ...swap, source: "retry", cause: "retry", chain: "role" }, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · retry · role fallback" },
      { data: { ...swap, resetsAt: null }, text: "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", meta: "#52 · usage limit, reset time unknown · fallback chain" },
      { data: { ...swap, to: null, toAgentId: null, strategy: "lead-reassign", chain: null }, text: "ui stopped on Claude · Haiku 5.5; its tasks went back to the lead", meta: "#52 · usage limit, resets 15:00" },
    ];
    const events = cases.map(({ data }, i) => event(i + 1, {
      kind: "conductor", action: "member-swapped", actor: "conductor", itemId, runId: "live",
      text: "ui switched from claude:haiku-5.5 to claude:sonnet-5.5", meta: "", data,
    }));
    const read = fixture(events, { [itemId]: item("working") }, { live: "active" });
    const rows = (await read({ filter: "conductor" })).rows;
    expect(rows).toHaveLength(cases.length);
    for (const [index, expected] of [...cases].reverse().entries()) {
      expect(rows[index]).toMatchObject({
        kind: "conductor", text: expected.text, meta: expected.meta, target: { tab: "runs", run: "live" },
      });
    }
    expect((await read({ filter: "command" })).rows).toEqual([]);
  });
  it("projects limit waits and preserves incomplete legacy events", async () => {
    const until = new Date(2026, 0, 1, 15, 0).toISOString();
    const wait: LimitEventData["limit-wait"] = { role: "ui", modelKey: "claude:haiku-5.5", until };
    const read = fixture([
      event(1, { kind: "conductor", action: "limit-wait", actor: "conductor", itemId, runId: "live",
        text: "ui waits for claude:haiku-5.5 to reset", meta: "", data: wait }),
      event(2, { kind: "conductor", action: "member-swapped", actor: "conductor", itemId, runId: "live",
        text: "legacy swap", meta: "legacy detail", data: { role: "ui" } }),
    ], { [itemId]: item("working") }, { live: "active" });
    const rows = (await read({ filter: "conductor" })).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: "conductor", text: "legacy swap", meta: "legacy detail", target: { tab: "runs", run: "live" } });
    expect(rows[1]).toMatchObject({
      kind: "conductor", text: "ui is waiting for Claude · Haiku 5.5 to reset",
      meta: "#52 · waiting, resets 15:00", target: { tab: "runs", run: "live" },
    });
  });
  it("renders each limit-cleared event once without coalescing distinct clears", async () => {
    const clear = (n: number) => event(n, {
      kind: "conductor", action: "limit-cleared", actor: "conductor", itemId, runId: "live",
      text: "Claude · Haiku 5.5 is available again", meta: "",
      data: { key: "claude:haiku-5.5", reason: "expired" },
    });
    const read = fixture([clear(1), clear(2)], { [itemId]: item("working") }, { live: "active" });
    const rows = (await read({ filter: "conductor" })).rows;
    expect(rows.map((row) => row.id)).toEqual([clear(2).id, clear(1).id]);
    for (const row of rows) expect(row).toMatchObject({
      kind: "conductor", text: "Claude · Haiku 5.5 is available again", target: { tab: "runs", run: "live" },
    });
    expect((await read({ filter: "command" })).rows).toEqual([]);
  });
  it("counts all visible item events regardless of page and filter", async () => {
    const rows = [event(1, { itemId }), event(2, { itemId, action: "held" }), event(3, { itemId, kind: "team" })];
    const page = await fixture(rows, { [itemId]: item("open") }, {}, true)({ itemId, filter: "command", limit: 0 });
    expect(page).toEqual({ rows: [], nextBefore: null, count: 2, item: { id: itemId, label: "#52", title: "Issue" } });
    expect((await fixture(rows)({})).count).toBeNull();
  });
  it("resolves current targets and respects visible tabs", async () => {
    const visit = { workstream: "flow", stage: "build", at: "2026-01-01T00:00:00Z", leftAt: null, runId: "live", note: "" };
    const read = fixture([event(1, { itemId, runId: "gone" })], { [itemId]: item("working", { visits: [visit] }) }, { live: "active" });
    expect((await read({ tabs: ["runs"] })).rows[0].target).toEqual({ tab: "runs", run: "live" });
    expect((await read({ tabs: ["archive"] })).rows[0].target).toBeNull();
    expect((await fixture([event(1, { itemId })], { [itemId]: item("needs") })({ tabs: ["approvals"] })).rows[0].target).toEqual({ tab: "approvals", card: `card:${itemId}` });
    expect((await fixture([event(1, { runId: "done" })], {}, { done: "ended" })({ tabs: ["archive"] })).rows[0].target).toEqual({ tab: "archive", run: "done" });
  });
  it("limits events to the selected project unless all projects is explicit", async () => {
    const read = fixture([event(1), event(2, { projectId: "p2" })]);
    expect((await read({ projectId: "p1" })).rows.map((r) => r.id)).toEqual([event(1).id]);
    expect((await read({ allProjects: true })).rows.map((r) => r.id)).toEqual([event(2).id, event(1).id]);
    await expect(read({ allProjects: true, projectId: "p1" })).rejects.toThrow();
  });
  it("avoids project-specific destinations in all-project activity while preserving run targets", async () => {
    const visit = { workstream: "flow", stage: "build", at: "2026-01-01T00:00:00Z", leftAt: null, runId: null, note: "" };
    const read = fixture([
      event(1, { kind: "you", action: "settings-changed", projectId: "p2" }),
      event(2, { kind: "github", action: "labeled", itemId, projectId: "p2" }),
      event(3, { kind: "github", action: "labeled", itemId, runId: "live", projectId: "p2" }),
      event(4, { kind: "automation", action: "sweep-ran", projectId: "p2" }),
      event(5, { kind: "you", action: "settings-changed", projectId: "p2", data: { section: "intake" } }),
    ], { [itemId]: item("working", { projectId: "p2", visits: [visit] }) }, { live: "active" });
    expect((await read({ allProjects: true })).rows.map((row) => row.target)).toEqual([
      null, null, { tab: "runs", run: "live" }, null, null,
    ]);
    expect((await read({ projectId: "p2" })).rows.map((row) => row.target)).toEqual([
      { tab: "settings", section: "intake" },
      { tab: "settings", section: "automations" },
      { tab: "workstreams", workstream: "flow", block: "build" },
      { tab: "workstreams", workstream: "flow", block: "build" },
      null,
    ]);
  });
  it("isolates failed item and run lookups to affected rows", async () => {
    const events = [event(2, { itemId, runId: "live" }), event(1, { runId: "broken" }), event(3, { runId: "live" })];
    const read = boardActivity({
      eventLog: { scan: async () => ({ events, nextBefore: null }), countItem: async () => 0, countRun: async () => 0, hasJevDecisions: async () => false },
      store: { get: (id) => { if (id === "broken") throw new Error("broken run"); return { status: "active" }; }, archivedRuns: () => [] },
      workItems: { get: async () => { throw new Error("broken item"); } },
      resolveProject: async () => "p1",
      approvalCards: async () => new Map(),
    });
    const page = await read({});
    expect(page.rows.map((row) => row.target)).toEqual([null, null, { tab: "runs", run: "live" }]);
    expect(page.rows.map((row) => row.id)).toEqual(events.map((e) => e.id));
  });
  it("opens item locations including the last archived run or workstream", async () => {
    const visit = { workstream: "flow", stage: "build", at: "2026-01-01T00:00:00Z", leftAt: "2026-01-02T00:00:00Z", runId: "done", note: "" };
    const source = [event(1, { itemId })];
    expect((await fixture(source, { [itemId]: item("open") })({})).rows[0].target).toEqual({ tab: "inbox" });
    expect((await fixture(source, { [itemId]: item("shipped", { visits: [visit] }) }, { done: "ended" })({})).rows[0].target).toEqual({ tab: "archive", run: "done" });
    expect((await fixture(source, { [itemId]: item("shipped", { visits: [visit] }) })({})).rows[0].target).toEqual({ tab: "workstreams", workstream: "flow", block: "build" });
  });
  it("rejects invalid input and propagates log errors", async () => {
    const read = fixture([]);
    for (const query of [{ limit: -1 }, { limit: 101 }, { limit: 1.5 }, { before: "bad" }, { through: "bad" }, { itemId: "bad" }, { filter: "bad" }, { tabs: ["bad"] }]) await expect(read(query as never)).rejects.toThrow();
    const broken = boardActivity({ eventLog: { scan: async () => { throw new Error("locked"); }, countItem: async () => 0, countRun: async () => 0, hasJevDecisions: async () => false }, store: { get: () => undefined, archivedRuns: () => [] }, workItems: { get: async () => undefined }, resolveProject: async () => "p1", approvalCards: async () => new Map() });
    await expect(broken({})).rejects.toThrow("locked");
  });
});
