import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings, type FactorySettings } from "../src/shared/factory-settings";
import type { AppendFactoryEventInput, WorkItem } from "../src/shared/work-items";
import { EventLog } from "../src/worker/event-log";
import { createNotifier } from "../src/worker/notify";
import { quietNow, startHold } from "../src/worker/start-hold";

const start = Date.parse("2026-12-08T18:00:00.000Z");
const gate = (text = "A gate waits"): AppendFactoryEventInput => ({
  kind: "conductor", action: "gate-waiting", actor: "conductor", projectId: "p", text,
});
const swap = (itemId = "WI52"): AppendFactoryEventInput => ({
  kind: "conductor", action: "member-swapped", actor: "conductor", projectId: "p", itemId, text: "Moved",
  data: { cause: "limit", from: "model-a", to: "model-b", role: "reviewer" },
});
const escalation = (itemId = "WI52"): AppendFactoryEventInput => ({
  kind: "conductor", action: "escalated", actor: "conductor", projectId: "p", itemId, text: "Escalated",
  data: { code: "out-of-credits", reason: "No fallback has credits.", brief: "private brief", body: "private body", output: "private output" },
});

describe("notification outbox", () => {
  let dir: string;
  let events: EventLog;
  let clock: number;
  let settings: FactorySettings;
  let quiet: { active: boolean; until: string | null };
  let items: Map<string, WorkItem>;
  let notify = vi.fn<(title: string, body: string) => Promise<{ ok: true } | { ok: false; error: string }>>();
  let notifiers: { stop(): void }[];

  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), "notify-"));
    events = new EventLog(dir);
    clock = start;
    settings = defaultFactorySettings();
    quiet = { active: false, until: null };
    items = new Map();
    notify = vi.fn<(title: string, body: string) => Promise<{ ok: true } | { ok: false; error: string }>>().mockResolvedValue({ ok: true });
    notifiers = [];
  });
  afterEach(async () => {
    for (const notifier of notifiers) notifier.stop();
    await rm(dir, { recursive: true, force: true });
  });

  function make(writeState?: (file: string, text: string) => Promise<void>, readQuiet = async (_projectId: string, _now: Date) => quiet) {
    const notifier = createNotifier({
      adapter: { notify }, eventLog: events, store: { get: async (id) => items.get(id) },
      readSettings: async () => settings, quietNow: readQuiet,
      now: () => new Date(clock), stateDir: dir, ...(writeState ? { writeState } : {}),
    });
    notifiers.push(notifier);
    return notifier;
  }
  async function append(input: AppendFactoryEventInput) {
    return events.append(input, new Date(clock).toISOString());
  }
  async function initialize() {
    const notifier = make();
    await notifier.onEvents();
    return notifier;
  }
  const advance = (minutes: number) => { clock += minutes * 60_000; };

  function awaitingItem(status: "needs" | "escalated") {
    const at = new Date(clock).toISOString();
    const item = {
      version: 1, id: "WI52", title: "private title", details: "private issue body", kind: "feature",
      source: "github", sourceRef: { kind: "github", id: "52", url: null, label: null }, status,
      projectId: "p", projectName: "Project", projectPath: null, workspaceId: null, labels: [], goesTo: null,
      flow: { awaiting: { at } }, visits: [], createdAt: at, updatedAt: at,
    } as unknown as WorkItem;
    items.set(item.id, item);
    return item;
  }

  it("starts at existing history, then delivers each new event once across drains and restarts", async () => {
    await append(gate("Old gate"));
    const first = await initialize();
    expect(notify).not.toHaveBeenCalled();
    await append(gate("New gate"));
    await first.onEvents();
    await Promise.all([first.drain(), first.onEvents()]);
    first.stop();
    await make().drain();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toContain("New gate");
  });

  it("notifies once for an event written late into the previous month, also after a restart", async () => {
    await append(gate("Old gate"));
    const first = await initialize();
    clock = Date.parse("2027-01-01T00:00:01.000Z");
    await append({ ...gate(), action: "stage-moved" });
    await first.onEvents();
    await events.appendOnce("late", gate("Late gate"), "2026-12-31T23:59:59.000Z");
    await first.onEvents();
    first.stop();
    const second = make();
    await second.drain();
    expect(notify.mock.calls.map(([, body]) => body)).toEqual([expect.stringContaining("Late gate")]);
    await append(gate("January gate"));
    await second.onEvents();
    await events.appendOnce("later", gate("Second late gate"), "2026-12-31T23:59:59.500Z");
    await second.onEvents();
    await second.drain();
    expect(notify.mock.calls.map(([, body]) => body)).toEqual([
      expect.stringContaining("Late gate"), expect.stringContaining("January gate"), expect.stringContaining("Second late gate"),
    ]);
  });

  it("does not notify for manual run command records or lose a later gate notification", async () => {
    const notifier = await initialize();
    for (const action of ["started", "finished", "timed-out"] as const) {
      await append({ kind: "command", actor: "user", projectId: "p", itemId: "item1", runId: "R00000001", action, text: `Manual ${action}`, data: {
        trigger: "manual", from: "runs", commandId: "unit", invocationId: `manual-${action}`,
        ...(action !== "started" && { outcome: action === "finished" ? "failed" : "timed-out",
          exitCode: action === "finished" ? 1 : null, durationMs: 60_000 }),
      } });
    }
    await notifier.onEvents();
    notifier.stop();
    const restarted = make();
    await restarted.drain();
    expect(notify).not.toHaveBeenCalled();
    await append(gate("Actual gate waits"));
    await restarted.onEvents();
    expect(notify.mock.calls.map(([, body]) => body)).toEqual([expect.stringContaining("Actual gate waits")]);
  });

  it("reads switches per project and ignores held and limit-hit events", async () => {
    const notifier = await initialize();
    settings.notifications.gateWaits = false;
    settings.notifications.escalations = false;
    settings.notifications.limits = false;
    await append(gate());
    await append(escalation());
    await append(swap());
    await append({ ...gate(), action: "held" });
    await append({ ...gate(), action: "limit-hit" });
    await notifier.onEvents();
    expect(notify).not.toHaveBeenCalled();
    settings.notifications.gateWaits = true;
    await notifier.drain();
    expect(notify).not.toHaveBeenCalled();
  });

  it("defers during quiet hours and releases oldest first, but not for pause alone", async () => {
    const hold = {
      state: { isPaused: async () => ({ ok: true as const, paused: true, since: null, resume: null }) },
      quietHours: { enabled: true, from: "22:00", to: "07:00" },
    };
    const notifier = make(undefined, (projectId, at) => quietNow(hold, projectId, at));
    clock = new Date(2026, 11, 8, 21, 59).getTime();
    await notifier.drain();
    expect(await startHold(hold, "p", new Date(clock))).toEqual({ held: true, reason: "paused", until: null });
    await append(gate("Daytime gate"));
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(1);
    advance(1);
    expect(await startHold(hold, "p", new Date(clock))).toEqual({ held: true, reason: "paused", until: null });
    await append(gate("First night gate"));
    advance(1);
    await append(gate("Second night gate"));
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(1);
    clock = new Date(2026, 11, 9, 7).getTime();
    await notifier.drain();
    expect(notify.mock.calls.map((call) => call[1])).toEqual([
      expect.stringContaining("Daytime gate"), expect.stringContaining("First night gate"), expect.stringContaining("Second night gate"),
    ]);
  });

  it("sends immediately during quiet hours when the hold switch is off", async () => {
    const notifier = await initialize();
    settings.notifications.duringQuietHours = "send";
    quiet = { active: true, until: new Date(clock + 60_000).toISOString() };
    await append(gate());
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each([5, 20])("summarises %i due events in one notification", async (count) => {
    const notifier = await initialize();
    for (let i = 0; i < count; i++) await append(gate(`Gate ${i}`));
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toBe(`${count} things wait for you: ${count} gates. Open Approvals.`);
    await notifier.drain();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("retains a failed delivery, retries after five minutes, and records one failure after a day", async () => {
    const notifier = await initialize();
    notify.mockResolvedValue({ ok: false, error: "notification unavailable" });
    await append(gate());
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(1);
    advance(4);
    await notifier.drain();
    expect(notify).toHaveBeenCalledTimes(1);
    advance(1);
    await notifier.drain();
    expect(notify).toHaveBeenCalledTimes(2);
    advance(24 * 60);
    await notifier.drain();
    await notifier.drain();
    const failures = (await events.list()).events.filter((event) => event.action === "notify-failed");
    expect(failures).toHaveLength(1);
    expect(JSON.stringify(failures[0])).toContain("notification unavailable");
  });

  it("retries a failed delivery successfully after restart", async () => {
    const first = await initialize();
    notify.mockResolvedValueOnce({ ok: false, error: "offline" });
    await append(gate());
    await first.onEvents();
    first.stop();
    advance(5);
    const second = make();
    await second.drain();
    await second.drain();
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it.each(["same pass", "deferred"])("replaces an undelivered limit with its escalation: %s", async (mode) => {
    const notifier = await initialize();
    if (mode === "deferred") quiet = { active: true, until: new Date(clock + 60_000).toISOString() };
    await append(swap());
    if (mode === "deferred") await notifier.onEvents();
    awaitingItem("escalated");
    await append(escalation());
    await notifier.onEvents();
    if (mode === "deferred") {
      advance(1);
      quiet = { active: false, until: null };
      await notifier.drain();
    }
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toContain("No fallback has credits");
    expect(JSON.stringify(notify.mock.calls)).not.toMatch(/private brief|private body|private output/);
  });

  it("keeps an already delivered limit and sends its later escalation", async () => {
    const notifier = await initialize();
    await append(swap());
    await notifier.onEvents();
    awaitingItem("escalated");
    await append(escalation());
    await notifier.onEvents();
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("drops a deferred gate whose awaiting decision has since changed", async () => {
    const notifier = await initialize();
    const item = awaitingItem("needs");
    quiet = { active: true, until: new Date(clock + 60_000).toISOString() };
    await append({ ...gate(), itemId: "WI52" });
    await notifier.onEvents();
    items.set("WI52", { ...item, flow: { ...item.flow!, awaiting: { ...item.flow!.awaiting!, at: new Date(clock + 1000).toISOString() } } });
    advance(1);
    quiet = { active: false, until: null };
    await notifier.drain();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(["before replace", "after replace"])("recovers cursor and outbox after a crash %s", async (point) => {
    const first = await initialize();
    first.stop();
    await append(gate("Recovered gate"));
    let crashed = false;
    const writeState = async (file: string, text: string) => {
      const temp = `${file}.test-tmp`;
      if (!crashed && point === "before replace") {
        crashed = true;
        throw new Error("simulated crash before replace");
      }
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, file);
      if (!crashed && point === "after replace") {
        crashed = true;
        throw new Error("simulated crash after replace");
      }
    };
    const interrupted = make(writeState);
    await interrupted.onEvents().catch(() => undefined);
    interrupted.stop();
    expect(crashed).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    const restarted = make();
    await restarted.drain();
    await restarted.drain();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toContain("Recovered gate");
  });

  it("does not overwrite newer state when stopped during delivery", async () => {
    const notifier = await initialize();
    await append(gate("Stopped delivery"));
    let started!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    notify.mockImplementationOnce(async () => { started(); await blocked; return { ok: true }; });
    const pass = notifier.onEvents();
    try {
      await entered;
      notifier.stop();
      const file = join(dir, "notify-state.json");
      const newer = JSON.stringify({ lastEventId: null, outbox: [], comments: {}, digests: { cutoffs: { newer: "value" }, finishedSlots: {} } });
      await writeFile(file, newer);
      release();
      await pass;
      expect(await readFile(file, "utf8")).toBe(newer);
    } finally {
      release();
      await pass;
    }
  });

  it("accepts the documented duplicate window after delivery but before its state write", async () => {
    const first = await initialize();
    first.stop();
    await append(gate("Crash window"));
    let writes = 0;
    const interrupted = make(async (file, text) => {
      if (++writes === 2) throw new Error("crash after show");
      const temp = `${file}.test-tmp`;
      await writeFile(temp, text, { mode: 0o600 });
      await rename(temp, file);
    });
    await interrupted.onEvents().catch(() => undefined);
    interrupted.stop();
    expect(notify).toHaveBeenCalledTimes(1);
    await make().drain();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(await readFile(join(dir, "notify-state.json"), "utf8")).toContain("delivered");
  });
});
