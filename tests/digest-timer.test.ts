import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { handleClient, type ClientDeps } from "../src/worker/client";
import { createDigestReader, createDigester, dueSlots, type ScheduledDigestProject } from "../src/worker/digest";
import { EventLog } from "../src/worker/event-log";
import { createNotifier } from "../src/worker/notify";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const project = (projectId: string, at = "18:00", enabled = true): ScheduledDigestProject =>
  ({ projectId, name: projectId.toUpperCase(), digest: { enabled, at } });
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);

describe("digest slots", () => {
  beforeEach(() => vi.stubEnv("TZ", "America/New_York"));
  afterEach(() => vi.unstubAllEnvs());

  it("groups enabled projects by slot, observes finished slots, and skips old missed slots", () => {
    const projects = [project("a"), project("b"), project("c", "16:00"), project("off", "18:00", false)];
    const slots = dueSlots({ projects, now: local(8, 18) });
    expect(slots.map(({ id, slot, late, projects: group }) => [id, slot, late, group.map(p => p.projectId)]))
      .toEqual([["2026-12-08-1600", "16:00", true, ["c"]], ["2026-12-08-1800", "18:00", false, ["a", "b"]]]);
    expect(dueSlots({ projects: [project("a")], finishedSlots: { "2026-12-08-1800": local(8, 18).toISOString() }, now: local(8, 18) })).toEqual([]);
    expect(dueSlots({ projects: [project("a")], now: local(9, 7) })).toEqual([]);
    expect(dueSlots({ projects: [project("a")], now: local(8, 20) })).toMatchObject([{ id: "2026-12-08-1800", late: true }]);
    expect(dueSlots({ projects: [project("a")], now: local(9, 6) })).toEqual([]);
  });

  it("uses local wall time through the spring gap and the first autumn fold", () => {
    const spring = [project("a", "02:30")];
    expect(dueSlots({ projects: spring, now: new Date("2026-03-08T07:29:00Z") })).toEqual([]);
    expect(dueSlots({ projects: spring, now: new Date("2026-03-08T07:30:00Z") }))
      .toMatchObject([{ id: "2026-03-08-0230", at: "2026-03-08T07:30:00.000Z" }]);
    const fall = [project("a", "01:30")];
    expect(dueSlots({ projects: fall, now: new Date("2026-11-01T05:30:00Z") }))
      .toMatchObject([{ id: "2026-11-01-0130", at: "2026-11-01T05:30:00.000Z" }]);
    expect(dueSlots({ projects: fall, finishedSlots: { "2026-11-01-0130": "2026-11-01T05:30:00.000Z" }, now: new Date("2026-11-01T06:30:00Z") })).toEqual([]);
  });
});

describe("digest timer and delivery", () => {
  let dir: string;
  let events: EventLog;
  let clock: Date;
  let projects: ScheduledDigestProject[];
  let notify: Mock<(title: string, body: string) => Promise<{ ok: true }>>;
  let quiet: Set<string>;
  let notifiers: { stop(): void }[];

  beforeEach(async () => {
    vi.stubEnv("TZ", "UTC");
    dir = await mkdtemp(join(await realpath(tmpdir()), "digest-timer-"));
    events = new EventLog(dir);
    clock = local(8, 18);
    projects = [project("a"), project("b")];
    quiet = new Set();
    notify = vi.fn<(title: string, body: string) => Promise<{ ok: true }>>().mockResolvedValue({ ok: true });
    notifiers = [];
  });
  afterEach(async () => {
    for (const notifier of notifiers) notifier.stop();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function make(appendOnce?: EventLog["appendOnce"]) {
    const notifier = createNotifier({
      adapter: { notify }, eventLog: events, store: { get: async () => undefined },
      readSettings: async () => defaultFactorySettings(),
      quietNow: async (id) => quiet.has(id) ? { active: true, until: local(8, 19).toISOString() } : { active: false, until: null },
      now: () => clock, stateDir: dir,
    });
    notifiers.push(notifier);
    const eventLog = appendOnce ? { appendOnce, list: events.list.bind(events) } : events;
    const digester = createDigester({ stateDir: dir, notifier, eventLog, store: { all: async () => [] },
      projects: async () => projects, now: () => clock });
    return { notifier, digester, reader: createDigestReader(dir) };
  }
  async function ship(projectId: string, id: string, at: Date) {
    await events.append({ kind: "conductor", action: "shipped", actor: "conductor", projectId, itemId: id,
      text: "Shipped", data: { title: id } }, at.toISOString());
  }
  async function built() {
    return (await events.list({ scope: { allProjects: true }, limit: 100 })).events.filter(e => e.action === "digest-built");
  }

  it("saves one grouped view, one activity event per project and notifies once across restart", async () => {
    await ship("a", "WI1", local(8, 16));
    await ship("b", "WI2", local(8, 17));
    const first = make();
    await first.digester.tick();
    const view = await first.reader.read("2026-12-08-1800");
    expect(view).toMatchObject({ id: "2026-12-08-1800", counts: { shipped: 2 }, projects: [{ projectId: "a" }, { projectId: "b" }] });
    expect((await built()).map(e => e.projectId).sort()).toEqual(["a", "b"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toContain("2 shipped");
    first.notifier.stop();
    const restarted = make();
    await restarted.digester.tick();
    await restarted.notifier.drain();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await built()).toHaveLength(2);
    expect(await restarted.reader.read("2026-12-07-1800")).toBeNull();
    expect(await restarted.reader.rows("a")).toMatchObject([{ id: "2026-12-08-1800" }]);
    expect((await stat(join(dir, "digests", "2026-12-08-1800.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "notify-state.json"))).mode & 0o777).toBe(0o600);
    const api = createApi({ adapter: {} as OrcaAdapter, store: new Store(dir), workItems: new WorkItems(dir), eventLog: events,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
    expect(await api.digest({ id: "2026-12-08-1800" })).toEqual({ ok: true, digest: view });
    expect(await api.digest({ id: "2026-12-07-1800" })).toEqual({ ok: false, error: "gone" });
  });

  it("recovers a saved digest after the first Activity append interrupted its checkpoint", async () => {
    await ship("a", "WI1", local(8, 16));
    await ship("b", "WI2", local(8, 17));
    const first = make(async (...args) => {
      await events.appendOnce(...args);
      throw new Error("interrupted publication");
    });
    await expect(first.digester.tick()).rejects.toThrow("interrupted publication");
    expect(await built()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    first.notifier.stop();
    projects = [project("elsewhere")];
    const restarted = make();
    await restarted.digester.tick();
    expect((await built()).map(({ projectId }) => projectId).sort()).toEqual(["a", "b"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await restarted.reader.latest())?.projects.map(({ projectId }) => projectId)).toEqual(["a", "b"]);
  });

  it("does not write or notify for an empty day, but marks the slot finished", async () => {
    const { digester, reader } = make();
    await digester.tick();
    expect(await reader.latest()).toBeNull();
    expect(await built()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    await ship("a", "WI1", local(8, 17));
    await digester.tick();
    expect(await reader.latest()).toBeNull();
  });

  it("holds a multi-project digest until every project's quiet hours end", async () => {
    quiet.add("b");
    await ship("a", "WI1", local(8, 17));
    await ship("b", "WI2", local(8, 17));
    const { digester, notifier } = make();
    await digester.tick();
    expect(await built()).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
    notifier.stop();
    const restarted = make();
    quiet.clear();
    clock = local(8, 19);
    await restarted.notifier.drain();
    await restarted.notifier.drain();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("keeps independent cutoffs when schedules change and manual sends do not advance them", async () => {
    projects = [project("a", "16:00"), project("b", "18:00")];
    clock = local(8, 16);
    const { digester, reader } = make();
    await ship("a", "WI1", local(8, 15));
    await ship("b", "WI2", local(8, 15));
    await digester.tick();
    clock = local(8, 18);
    await digester.tick();
    expect((await reader.read("2026-12-08-1600"))?.projects.map(p => p.projectId)).toEqual(["a"]);
    expect((await reader.read("2026-12-08-1800"))?.projects.map(p => p.projectId)).toEqual(["b"]);
    await ship("a", "WI3", local(9, 15));
    clock = local(9, 15, 30);
    const manual = await digester.command(true);
    expect(manual?.id).toMatch(/-manual$/);
    projects = [project("a", "17:00"), project("b", "18:00")];
    clock = local(9, 17);
    await digester.tick();
    const next = await reader.read("2026-12-09-1700");
    expect(next?.projects[0]).toMatchObject({ projectId: "a", since: local(8, 16).toISOString(), counts: { shipped: 1 } });
  });

  it("retains only the 14 newest saved digests", async () => {
    projects = [project("a")];
    const { digester, reader } = make();
    for (let day = 1; day <= 15; day++) {
      clock = local(day, 18);
      await ship("a", `WI${day}`, local(day, 17));
      await digester.tick();
    }
    const rows = await reader.rows();
    expect(rows).toHaveLength(14);
    expect(await reader.read("2026-12-01-1800")).toBeNull();
    expect(await reader.read("2026-12-15-1800")).not.toBeNull();
  });

  it("runs digest --send through handleClient and the real digester", async () => {
    await ship("a", "WI1", local(8, 17));
    const { digester } = make();
    const deps = { digest: digester } as unknown as ClientDeps;
    const result = await handleClient({ command: "digest", input: { args: ["--send"] }, terminalId: null,
      workspaceId: null, userDataPath: null, cwd: "/", client: true }, deps);
    expect(result.isError).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await readdir(join(dir, "digests"))).filter(name => name.endsWith("-manual.json"))).toHaveLength(1);
  });
});
