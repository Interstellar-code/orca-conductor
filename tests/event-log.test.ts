import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { eventMonthFile } from "../src/shared/paths";
import type { ApprovalCounts } from "../src/shared/views";
import { FACTORY_EVENT_ACTIONS, parseEventLine, type AppendFactoryEventInput } from "../src/shared/work-items";
import { EventLog } from "../src/worker/event-log";
import { buildFactorySummary } from "../src/worker/factory-summary";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, open: vi.fn(actual.open), readFile: vi.fn(actual.readFile) };
});

const actual = await vi.importActual<typeof fs>("node:fs/promises");

const T1 = "2026-12-08T18:00:00.000Z";
const T2 = "2026-12-08T19:00:00.000Z";
const T3 = "2026-12-08T20:00:00.000Z";
const NEXT_MONTH = "2027-01-02T08:00:00.000Z";

function eventInput(overrides: Partial<AppendFactoryEventInput> = {}): AppendFactoryEventInput {
  return {
    kind: "conductor",
    action: "routed",
    text: "Routed item",
    actor: "conductor",
    ...overrides,
  };
}

it("keeps the typed action vocabulary identical to the accepted design", async () => {
  const design = await actual.readFile(new URL("../docs/plans/M2F5.6-FactoryContracts.md", import.meta.url), "utf8");
  const table = design.slice(design.indexOf("### Event actions"), design.indexOf("### The writer facade"));
  const actions: Record<string, string[]> = {};
  for (const [, kind, cells] of table.matchAll(/^\| `([\w-]+)` \| ((?:`[\w-]+`(?:, )?)+) \|/gm)) {
    (actions[kind] ??= []).push(...[...cells.matchAll(/`([\w-]+)`/g)].map(([, action]) => action));
  }
  actions.conductor.push("limit-hit", "limit-cleared", "member-swapped", "stage-restarted", "limit-wait", "limit-resumed", "slot-wait", "quiet-started", "quiet-ended", "notify-failed");
  actions.automation.push("stall-nudged", "digest-built");
  actions.github.push("comment-failed", "issue-closed", "close-failed");
  actions.team.push("evidence-added");
  actions.conductor.push("app-started", "app-stopped", "app-failed", "ui-check-waiting", "ui-check-auto-passed", "evidence-deleted");
  actions.decision.push("jev-decided", "jev-advised", "jev-below-threshold", "jev-unavailable", "jev-undone");
  actions.you.push("jev-connected", "jev-disconnected");
  actions.you.push("duplicate-confirmed", "duplicate-rejected", "ui-check-passed", "ui-check-sent-back");
  expect(FACTORY_EVENT_ACTIONS).toEqual(actions);
});

describe("factory event log", () => {
  let dir: string;
  const log = vi.fn();
  let events: EventLog;

  beforeEach(async () => {
    vi.mocked(fs.open).mockImplementation(actual.open);
    dir = await actual.mkdtemp(join(await actual.realpath(tmpdir()), "event-log-"));
    log.mockClear();
    events = new EventLog(dir, { log });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await actual.rm(dir, { recursive: true, force: true });
  });

  it("retries a failed Jev index read, shares one cold load and tracks backdated appends without rescanning", async () => {
    await events.append(eventInput({ projectId: "a" }), NEXT_MONTH);
    const reads = vi.mocked(fs.readFile);
    reads.mockClear().mockRejectedValueOnce(new Error("history unavailable"));
    await expect(events.hasJevDecisions("a")).rejects.toThrow("history unavailable");
    expect(await Promise.all([events.hasJevDecisions("a"), events.hasJevDecisions("b"), events.hasJevDecisions()]))
      .toEqual([false, false, false]);
    expect(reads).toHaveBeenCalledTimes(2);
    await events.append(eventInput({ projectId: "a" }), T1);
    expect(await events.hasJevDecisions("a")).toBe(false);
    expect(await events.hasJevDecisions("b")).toBe(false);
    await events.append(eventInput({ projectId: "a", kind: "decision", actor: "jev", action: "jev-unavailable" }), T2);
    reads.mockClear();
    expect(await events.hasJevDecisions("a")).toBe(true);
    expect(await events.hasJevDecisions("b")).toBe(false);
    expect(await events.hasJevDecisions()).toBe(true);
    expect(reads).not.toHaveBeenCalled();
  });

  it("summarizes the latest scoped stall nudge from live settings, including backfills", async () => {
    const settings = defaultFactorySettings();
    const context = {
      scope: { projectId: "a", allProjects: false, reason: null } as const,
      projects: [{ id: "a", name: "A", path: "/a" }],
      projectsByPath: new Map<string, string | null>(),
      leads: [],
    };
    const queue = { at: T3, counts: { escalated: 0, waitingOnYou: 0 } as ApprovalCounts };
    const summary = async () => (await buildFactorySummary(context, [], queue, {
      events, settings: async () => settings,
    })).automations.find(({ name }) => name === "Stall watch");

    expect(await summary()).toMatchObject({ enabled: true, state: "never", lastRunAt: null, detail: "No nudges" });
    await events.append({ kind: "automation", action: "stall-nudged", text: "Nudged", actor: "conductor", projectId: "a" }, T2);
    await events.append({ kind: "automation", action: "stall-nudged", text: "Older", actor: "conductor", projectId: "a" }, T1);
    await events.append({ kind: "automation", action: "stall-nudged", text: "Other", actor: "conductor", projectId: "b" }, T3);
    const future = await events.append({ kind: "automation", action: "stall-nudged", text: "Future", actor: "conductor", projectId: "a" }, NEXT_MONTH);
    const sweep = await events.append({ kind: "automation", action: "sweep-ran", text: "A sweep", actor: "automation", projectId: "a" }, T3);
    const github = await events.append({ kind: "automation", action: "sweep-ran", text: "A label trigger", actor: "automation", projectId: "a",
      data: { automation: "GitHub label trigger" } }, T1);
    settings.stallWatch.enabled = false;
    expect(await summary()).toMatchObject({ enabled: false, state: "ran", lastRunAt: T2, detail: "1 nudge" });
    events = new EventLog(dir);
    expect(await summary()).toMatchObject({ enabled: false, state: "ran", lastRunAt: T2, detail: "1 nudge" });
    expect((await events.latestAutomations(NEXT_MONTH)).filter(({ projectId }) => projectId === "a"))
      .toEqual(expect.arrayContaining([future, sweep, github]));
  });

  it("loads old action slugs with null project/data and retains new typed facts", async () => {
    const legacy = { ...eventInput({ action: "legacy-slug" }), id: "2026-12-000001", at: T1 };
    await actual.mkdir(join(dir, "events"), { recursive: true });
    await actual.writeFile(eventMonthFile(dir, "2026-12"), `${JSON.stringify(legacy)}\n`);
    const data = { exitCode: 1, durationMs: 42, allowed: false, note: null };
    const current = await events.append(eventInput({ projectId: "project-a", data }), T2);
    expect((await events.list()).events).toEqual([current, { ...legacy, meta: "", itemId: null, runId: null, projectId: null, data: null }]);
    expect(current).toMatchObject({ projectId: "project-a", data });
    expect(parseEventLine(JSON.stringify({ ...legacy, projectId: 2 }))).toBeNull();
    expect(parseEventLine(JSON.stringify({ ...legacy, data: { nested: [] } }))).toBeNull();
  });

  it("waits for a replacement automation backfill before resolving overlapping summary times", async () => {
    await events.append({ kind: "automation", action: "sweep-ran", text: "Early", actor: "automation", projectId: "a" }, T1);
    await events.append({ kind: "automation", action: "sweep-ran", text: "Late", actor: "automation", projectId: "a" }, T3);
    const target = events as unknown as { rows(month: string): Promise<unknown> };
    const lines = target.rows.bind(events);
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let secondStarted!: () => void;
    const first = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const second = new Promise<void>((resolve) => { releaseSecond = resolve; });
    const started = new Promise<void>((resolve) => { secondStarted = resolve; });
    vi.spyOn(target, "rows").mockImplementationOnce(async (month) => { await first; return lines(month); })
      .mockImplementationOnce(async (month) => { secondStarted(); await second; return lines(month); });
    const middle = events.latestAutomations(T2);
    const earlier = events.latestAutomations(T1);
    const later = events.latestAutomations(T3);
    releaseFirst();
    await started;
    releaseSecond();
    expect((await middle).map(({ text }) => text)).toEqual(["Early"]);
    expect((await earlier).map(({ text }) => text)).toEqual(["Early"]);
    expect((await later).map(({ text }) => text)).toEqual(["Late"]);
  });

  it("resumes a bounded scan after an invalid record without skipping older events", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => JSON.stringify({
      ...eventInput(), id: `2026-12-${String(i + 1).padStart(6, "0")}`, at: T1,
    }));
    rows[1] = "invalid";
    await actual.mkdir(join(dir, "events"), { recursive: true });
    await actual.writeFile(eventMonthFile(dir, "2026-12"), rows.join("\n") + "\n");
    const options = { limit: 200, budget: 200, include: () => true };
    const first = await events.scan(options);
    expect(first.nextBefore).toBe("2026-12-000002");
    expect(first.events).toHaveLength(199);
    const second = await events.scan({ ...options, before: first.nextBefore! });
    expect(second.events.map((event) => event.id)).toEqual(["2026-12-000001"]);
    expect(second.nextBefore).toBeNull();
  });

  it("accepts a valid cursor older than the since boundary", async () => {
    const old = await events.append(eventInput(), T1);
    await events.append(eventInput(), NEXT_MONTH);
    expect(await events.list({ before: old.id, since: NEXT_MONTH })).toEqual({ events: [], nextBefore: null });
  });

  it("preserves original event positions on duplicate retries across months and restart", async () => {
    const first = await events.appendOnce("operation#0", eventInput({ text: "First row" }), T1);
    const second = await events.appendOnce("operation#1", eventInput({ text: "Second row" }), T2);
    const january = await events.append(eventInput(), NEXT_MONTH);
    const file = eventMonthFile(dir, "2026-12");
    const original = await actual.readFile(file, "utf8");
    const reopened = new EventLog(dir);
    expect(await reopened.appendOnce("operation#0", eventInput({ text: "Changed after restart" }), NEXT_MONTH)).toEqual(first);
    expect(await actual.readFile(file, "utf8")).toBe(original);
    expect(await reopened.list({ limit: 2 })).toEqual({ events: [january, second], nextBefore: second.id });
    expect(await reopened.list({ before: second.id })).toEqual({ events: [first], nextBefore: null });
  });

  it("does not append when shutdown overtakes the read under the event lock", async () => {
    const before = await events.append(eventInput({ text: "Before shutdown" }), T1);
    const target = events as unknown as { monthIndex(month: string): Promise<unknown> };
    const monthIndex = target.monthIndex.bind(target);
    let stopped = false;
    const read = vi.spyOn(target, "monthIndex").mockImplementationOnce(async (month) => {
      const result = await monthIndex(month);
      stopped = true;
      return result;
    });
    try {
      await events.appendUnlessStopped(eventInput({ text: "Cancelled" }), T2, () => stopped);
      expect((await events.list()).events).toEqual([before]);
    } finally { read.mockRestore(); }
  });

  it("appends without reading the month again, and still sees rows and operations another process added", async () => {
    const file = eventMonthFile(dir, "2026-12");
    await events.appendOnce("first", eventInput({ text: "First" }), T1);
    await events.append(eventInput({ text: "Second" }), T1);
    const other = new EventLog(dir);
    const theirs = await other.appendOnce("theirs \"quoted\"", eventInput({ text: "Theirs" }), T2);
    vi.mocked(fs.readFile).mockClear();
    const fourth = await events.appendOnce("fourth", eventInput({ text: "Fourth" }), T2);
    expect(fourth.id).toBe("2026-12-000004");
    expect(vi.mocked(fs.readFile)).not.toHaveBeenCalled();
    expect(await events.appendOnce("theirs \"quoted\"", eventInput({ text: "Again" }), T3)).toEqual(theirs);
    expect((await events.list()).events).toHaveLength(4);

    // A replaced or edited file is read again in full, so slots and operations follow its new rows.
    const rows = (await actual.readFile(file, "utf8")).trimEnd().split("\n");
    await actual.writeFile(file, `${rows[0]}\n\n\n\n\n${"x".repeat(2_000)}\n`, "utf8");
    expect((await events.appendOnce("fourth", eventInput({ text: "Fourth again" }), T3)).id).toBe("2026-12-000007");
    await actual.rm(file);
    expect((await events.append(eventInput({ text: "Fresh" }), T3)).id).toBe("2026-12-000001");
  });

  it("reads and parses a month once, then only added rows, and never hands out its own copy", async () => {
    await events.append(eventInput({ text: "First", data: { team: "a" } }), T1);
    const reads = vi.mocked(fs.readFile);
    reads.mockClear();
    const reader = new EventLog(dir);
    const [one, two] = await Promise.all([reader.list(), reader.scan({ limit: 5, budget: 5, include: () => true })]);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(one.events).toEqual(two.events);
    one.events[0]!.text = "Changed by a caller";
    (one.events[0]!.data as Record<string, unknown>).team = "changed";
    expect((await reader.list()).events).toMatchObject([{ text: "First", data: { team: "a" } }]);

    await events.appendOnce("second", eventInput({ text: "Second" }), T2);
    reads.mockClear();
    const listed = (await reader.list()).events;
    expect(listed.map(({ text }) => text)).toEqual(["Second", "First"]);
    expect(listed[0]).not.toHaveProperty("dedupKey");
    expect(reads).not.toHaveBeenCalled();
  });

  it("sees a month edited in place at the same size", async () => {
    await events.append(eventInput({ text: "Aaaa" }), T1);
    await events.append(eventInput({ text: "Last" }), T2);
    expect((await events.list()).events).toHaveLength(2);
    const file = eventMonthFile(dir, "2026-12");
    await actual.writeFile(file, (await actual.readFile(file, "utf8")).replace("Aaaa", "Bbbb"), "utf8");
    await actual.utimes(file, new Date(), new Date(Date.now() + 5_000));
    expect((await events.list()).events.map(({ text }) => text)).toEqual(["Last", "Bbbb"]);
  });

  it("appends sequential ids in one month file, separates months, and reads newest first", async () => {
    const e1 = await events.append(eventInput({ text: "First" }), T1);
    const e2 = await events.append(eventInput({ text: "Second" }), T2);
    const e3 = await events.append(eventInput({ text: "Third" }), T3);
    expect([e1.id, e2.id, e3.id]).toEqual(["2026-12-000001", "2026-12-000002", "2026-12-000003"]);

    const decLines = (await actual.readFile(eventMonthFile(dir, "2026-12"), "utf8")).trimEnd().split("\n");
    expect(decLines).toHaveLength(3);

    const e4 = await events.append(eventInput({ text: "January" }), NEXT_MONTH);
    expect(e4.id).toBe("2027-01-000001");
    expect(await actual.readdir(join(dir, "events"))).toEqual(["2026-12.jsonl", "2027-01.jsonl"]);

    const page1 = await events.list({ limit: 2 });
    expect(page1.events.map((e) => e.id)).toEqual(["2027-01-000001", "2026-12-000003"]);
    expect(page1.nextBefore).toBe("2026-12-000003");

    const page2 = await events.list({ limit: 2, before: page1.nextBefore! });
    expect(page2.events.map((e) => e.id)).toEqual(["2026-12-000002", "2026-12-000001"]);
    expect(page2.nextBefore).toBeNull();
  });

  it("writes no separator into an existing zero-byte month file", async () => {
    await actual.mkdir(join(dir, "events"), { recursive: true });
    const file = eventMonthFile(dir, "2026-12");
    await actual.writeFile(file, "", "utf8");

    const first = await events.append(eventInput({ text: "First in empty file" }), T1);
    expect(first.id).toBe("2026-12-000001");
    const raw = await actual.readFile(file, "utf8");
    expect(raw.startsWith("{")).toBe(true);
    expect((await events.list()).events).toEqual([first]);
  });

  it("counts matching item events across months without counting other items or projects", async () => {
    const itemId = "W00000001";
    await events.append(eventInput({ itemId, projectId: "app" }), T1);
    await events.append(eventInput({ itemId, projectId: "app", action: "held" }), T2);
    await events.append(eventInput({ itemId: "W00000002", projectId: "app" }), T3);
    await events.append(eventInput({ itemId, projectId: "app" }), NEXT_MONTH);
    await events.append(eventInput({ itemId, projectId: "other" }), NEXT_MONTH);
    const include = (event: { action: string }) => event.action !== "held";
    expect(await events.countItem(itemId, { projectId: "app" }, include)).toBe(2);
    expect(await events.countItem(itemId, { allProjects: true }, include)).toBe(3);
  });

  it("counts run events across months, including itemless events and project scope", async () => {
    await events.append(eventInput({ runId: "R11111111", projectId: "app" }), T1);
    await events.append(eventInput({ runId: "R11111111", itemId: "W00000001", projectId: "app" }), NEXT_MONTH);
    await events.append(eventInput({ runId: "R11111111", projectId: "other" }), NEXT_MONTH);
    await events.append(eventInput({ runId: "R22222222", projectId: "app" }), NEXT_MONTH);
    expect(await events.countRun("R11111111", { projectId: "app" }, () => true)).toBe(2);
    expect(await events.countRun("R11111111", { allProjects: true }, () => true)).toBe(3);
  });

  it("filters by itemId, runId and kind, rejects unknown before, and pages from a filtered-out valid cursor", async () => {
    const older = await events.append(eventInput({ kind: "team", itemId: "W00000001", runId: "R11111111", text: "Older" }), T1);
    const cursor = await events.append(eventInput({ kind: "github", itemId: "W00000002", runId: "R22222222", text: "Middle" }), T2);
    const newer = await events.append(eventInput({ kind: "team", itemId: "W00000001", runId: "R11111111", text: "Newer" }), T3);

    expect((await events.list({ itemId: "W00000001" })).events.map((e) => e.id)).toEqual([newer.id, older.id]);
    expect((await events.list({ runId: "R22222222" })).events.map((e) => e.id)).toEqual([cursor.id]);
    expect((await events.list({ kind: ["github"] })).events.map((e) => e.id)).toEqual([cursor.id]);
    expect((await events.list({ kind: [] })).events).toEqual([]);

    await expect(events.list({ before: "2026-12-000099" })).rejects.toThrow(/2026-12-000099/);

    // Valid cursor excluded by the filter still pages to the older matching record.
    const paged = await events.list({ kind: ["team"], before: cursor.id });
    expect(paged).toEqual({ events: [older], nextBefore: null });

    // Separate fixture with no older matching event yields an empty page.
    const emptyDir = await actual.mkdtemp(join(await actual.realpath(tmpdir()), "event-log-empty-"));
    try {
      const other = new EventLog(emptyDir);
      const nonMatching = await other.append(eventInput({ kind: "github", text: "Cursor" }), T1);
      await other.append(eventInput({ kind: "team", text: "Newer match" }), T2);
      expect(await other.list({ kind: ["team"], before: nonMatching.id })).toEqual({ events: [], nextBefore: null });
    } finally {
      await actual.rm(emptyDir, { recursive: true, force: true });
    }
  });

  it("diagnoses and skips malformed middle lines, wrong-slot records, and blank lines without reusing slots", async () => {
    await actual.mkdir(join(dir, "events"), { recursive: true });
    const file = eventMonthFile(dir, "2026-12");
    const valid1 = JSON.stringify({ id: "2026-12-000001", at: T1, kind: "conductor", action: "a", text: "One", meta: "", itemId: null, runId: null, actor: "c" });
    const wrongSlot = JSON.stringify({ id: "2026-12-000099", at: T2, kind: "conductor", action: "a", text: "Wrong", meta: "", itemId: null, runId: null, actor: "c" });
    const valid4 = JSON.stringify({ id: "2026-12-000004", at: T3, kind: "conductor", action: "a", text: "Four", meta: "", itemId: null, runId: null, actor: "c" });
    await actual.writeFile(file, `${valid1}\n{bad-json\n${wrongSlot}\n${valid4}\n`, "utf8");

    const listed = await events.list();
    expect(listed.events.map((e) => e.id)).toEqual(["2026-12-000004", "2026-12-000001"]);
    expect(log).toHaveBeenCalledTimes(2);

    const next = await events.append(eventInput({ text: "Five" }), T3);
    expect(next.id).toBe("2026-12-000005");

    // Blank line between records consumes slot 2 so the next record is slot 3.
    const blankDir = await actual.mkdtemp(join(await actual.realpath(tmpdir()), "event-log-blank-"));
    try {
      await actual.mkdir(join(blankDir, "events"), { recursive: true });
      await actual.writeFile(eventMonthFile(blankDir, "2026-12"), `${valid1}\n\n`, "utf8");
      const blankLog = new EventLog(blankDir);
      const third = await blankLog.append(eventInput({ text: "Slot 3" }), T2);
      expect(third.id).toBe("2026-12-000003");
    } finally {
      await actual.rm(blankDir, { recursive: true, force: true });
    }
  });

  it("handles a torn last line and a valid unterminated final line cleanly", async () => {
    await actual.mkdir(join(dir, "events"), { recursive: true });
    const file = eventMonthFile(dir, "2026-12");
    const valid1 = JSON.stringify({ id: "2026-12-000001", at: T1, kind: "conductor", action: "a", text: "One", meta: "", itemId: null, runId: null, actor: "c" });
    await actual.writeFile(file, `${valid1}\n{"id":"2026-12-000002","torn`, "utf8");

    expect((await events.list()).events.map((e) => e.id)).toEqual(["2026-12-000001"]);
    const afterTorn = await events.append(eventInput({ text: "After torn" }), T2);
    expect(afterTorn.id).toBe("2026-12-000003");
    const raw = await actual.readFile(file, "utf8");
    expect(raw).toContain('{"id":"2026-12-000002","torn\n{"id":"2026-12-000003"');
    expect((await events.list()).events.map((e) => e.id)).toEqual(["2026-12-000003", "2026-12-000001"]);

    // Valid final line without trailing newline is readable and next append starts on a new line.
    const noNlDir = await actual.mkdtemp(join(await actual.realpath(tmpdir()), "event-log-nonl-"));
    try {
      await actual.mkdir(join(noNlDir, "events"), { recursive: true });
      const noNlFile = eventMonthFile(noNlDir, "2026-12");
      await actual.writeFile(noNlFile, valid1, "utf8");
      const noNlLog = new EventLog(noNlDir);
      expect((await noNlLog.list()).events.map((e) => e.id)).toEqual(["2026-12-000001"]);
      const second = await noNlLog.append(eventInput({ text: "Second" }), T2);
      expect(second.id).toBe("2026-12-000002");
      expect((await noNlLog.list()).events.map((e) => e.id)).toEqual(["2026-12-000002", "2026-12-000001"]);
    } finally {
      await actual.rm(noNlDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid inputs before touching disk and preserves physical append order over timestamps", async () => {
    await expect(events.append(eventInput({ action: "  " }), T1)).rejects.toThrow(/action/);
    await expect(events.append({ ...eventInput(), kind: "bogus" as never }, T1)).rejects.toThrow(/kind/);
    await expect(events.append(eventInput(), "2026-02-30T00:00:00Z")).rejects.toThrow(/now/);
    await expect(actual.stat(join(dir, "events"))).rejects.toThrow(/ENOENT/);
    const first = await events.append(eventInput({ text: "Later first" }), T3);
    const second = await events.append(eventInput({ text: "Earlier second" }), T1);
    expect([first.id, second.id]).toEqual(["2026-12-000001", "2026-12-000002"]);
    expect((await events.list()).events).toEqual([second, first]);
  });

  it("preserves exact bytes and slot numbering across append failures", async () => {
    const base = await events.append(eventInput({ text: "Base" }), T1);
    const file = eventMonthFile(dir, "2026-12");
    const baseBytes = await actual.readFile(file);
    // 1. Failure before any byte is written leaves exact bytes unchanged.
    const openFailure = new Error("open failed");
    let failedOnce = false;
    vi.mocked(fs.open).mockImplementation(async (path, ...rest) => {
      if (path === file && !failedOnce) {
        failedOnce = true;
        throw openFailure;
      }
      return actual.open(path, ...rest);
    });
    await expect(events.append(eventInput({ text: "Pre-write fail" }), T2)).rejects.toBe(openFailure);
    vi.mocked(fs.open).mockImplementation(actual.open);
    expect(await actual.readFile(file)).toEqual(baseBytes);
    const afterPreWrite = await events.append(eventInput({ text: "Slot 2" }), T2);
    expect(afterPreWrite.id).toBe("2026-12-000002");

    // 2. Failure after a known partial write leaves a torn tail and the next append takes the next slot.
    const beforePartial = await actual.readFile(file, "utf8");
    const partialPrefix = '{"id":"2026-12-000003","partial":';
    const partialError = new Error("short write");
    let partialOnce = false;
    vi.mocked(fs.open).mockImplementation(async (path, ...rest) => {
      const handle = await actual.open(path, ...rest);
      if (path !== file || partialOnce) return handle;
      partialOnce = true;
      return {
        ...handle,
        writeFile: async () => {
          await handle.writeFile(partialPrefix, "utf8");
          throw partialError;
        },
        close: () => handle.close(),
      } as typeof handle;
    });
    await expect(events.append(eventInput({ text: "Partial fail" }), T2)).rejects.toBe(partialError);
    vi.mocked(fs.open).mockImplementation(actual.open);
    expect(await actual.readFile(file, "utf8")).toBe(`${beforePartial}${partialPrefix}`);
    const afterPartial = await events.append(eventInput({ text: "Slot 4" }), T2);
    expect(afterPartial.id).toBe("2026-12-000004");

    // 3. Failure at close after writing a complete line leaves a readable record and the next append takes the next slot.
    const closeError = new Error("close failed");
    const beforeCloseFail = await actual.readFile(file, "utf8");
    let closeOnce = false;
    vi.mocked(fs.open).mockImplementation(async (path, ...rest) => {
      const handle = await actual.open(path, ...rest);
      if (path !== file || closeOnce) return handle;
      closeOnce = true;
      return {
        ...handle,
        writeFile: (data: Parameters<typeof handle.writeFile>[0], opts?: Parameters<typeof handle.writeFile>[1]) =>
          handle.writeFile(data, opts),
        close: async () => {
          await handle.close();
          throw closeError;
        },
      } as typeof handle;
    });
    await expect(events.append(eventInput({ text: "Slot 5 written" }), T3)).rejects.toBe(closeError);
    vi.mocked(fs.open).mockImplementation(actual.open);
    const afterCloseRaw = await actual.readFile(file, "utf8");
    const slot5 = `${JSON.stringify({ id: "2026-12-000005", at: T3, kind: "conductor", action: "routed", text: "Slot 5 written", meta: "", itemId: null, runId: null, projectId: null, data: null, actor: "conductor" })}\n`;
    expect(afterCloseRaw).toBe(`${beforeCloseFail}${slot5}`);
    expect((await events.list()).events[0].id).toBe("2026-12-000005");
    const afterClose = await events.append(eventInput({ text: "Slot 6" }), T3);
    expect(afterClose.id).toBe("2026-12-000006");
    expect(base.id).toBe("2026-12-000001");
  });
});
