import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { isEventMonth, isWorkItemId, WORK_ITEM_ID } from "../src/shared/factory-ids";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import {
  compareTimestamps,
  currentVisit,
  eventFileName,
  isTimestamp,
  itemLabel,
  newWorkItemId,
  normalizeCreateInput,
  normalizeEventInput,
  normalizeStageInput,
  normalizeWorkItem,
  parseEventLine,
  timestampOf,
  type WorkItem,
} from "../src/shared/work-items";
import { FlowRevisionMismatchError, WorkItems, type RouteDecision, type RouteOperation } from "../src/worker/work-items";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, rename: vi.fn(actual.rename) };
});
import { eventMonthFile, workItemFile } from "../src/shared/paths";
import { EventLog } from "../src/worker/event-log";

const T1 = "2026-12-08T18:00:00.000Z";
const T2 = "2026-12-08T19:00:00.000Z";

function sampleItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    version: 1,
    id: "W1A2B3C4D",
    title: "Fix login redirect",
    details: "",
    kind: "bug",
    source: "github",
    sourceRef: { kind: "github", id: "51", url: "https://github.com/org/repo/issues/51", label: "#51" },
    status: "open",
    projectPath: "/repo/app",
    projectName: "app",
    projectId: null,
    workspaceId: null,
    labels: [],
    goesTo: null,
    flow: null,
    visits: [],
    createdAt: T1,
    updatedAt: T1,
    ...overrides,
  };
}

describe("work item pure helpers", () => {
  it("currentVisit returns the open visit, or null when every visit is closed or there are none", () => {
    expect(currentVisit(sampleItem({ visits: [] }))).toBeNull();
    expect(currentVisit(sampleItem({
      visits: [
        { workstream: "delivery", stage: "plan", at: T1, leftAt: T2, runId: "R11111111", note: "" },
      ],
    }))).toBeNull();

    const open = { workstream: "delivery", stage: "build", at: T2, leftAt: null, runId: "R22222222", note: "building" };
    expect(currentVisit(sampleItem({
      visits: [
        { workstream: "delivery", stage: "plan", at: T1, leftAt: T2, runId: "R11111111", note: "" },
        open,
      ],
    }))).toEqual(open);
  });

  it("itemLabel uses #id for any item with a GitHub reference, including manual items, and item id otherwise", () => {
    expect(itemLabel(sampleItem())).toBe("#51");
    expect(itemLabel(sampleItem({
      source: "manual",
      sourceRef: { kind: "github", id: "51", url: null, label: null },
    }))).toBe("#51");
    expect(itemLabel(sampleItem({
      source: "manual",
      sourceRef: null,
    }))).toBe("W1A2B3C4D");
    expect(itemLabel(sampleItem({
      source: "dart",
      sourceRef: { kind: "dart", id: "DART-12", url: null, label: null },
    }))).toBe("W1A2B3C4D");
  });

  it("newWorkItemId matches ^W[0-9A-F]{8}$ for a fixed random source", () => {
    expect(newWorkItemId(() => 0)).toBe("W00000000");
    expect(newWorkItemId(() => 0.5)).toBe("W80000000");
    const generated = newWorkItemId(() => 0.123456789);
    expect(generated).toMatch(WORK_ITEM_ID);
    expect(isWorkItemId(generated)).toBe(true);
    expect(isWorkItemId("R1A2B3C4D")).toBe(false);
    expect(isWorkItemId("../W1A2B3C4D")).toBe(false);
    expect(isEventMonth("2026-12")).toBe(true);
    expect(isEventMonth("../2026-12")).toBe(false);
    expect(() => workItemFile("/tmp/state", "../W1A2B3C4D")).toThrow(/Invalid work item id/);
    expect(() => eventMonthFile("/tmp/state", "../2026-12")).toThrow(/Invalid event month/);
  });

  it("timestamp grammar accepts valid offset timestamps and rejects zone-less, rolled-over, and out-of-range values", () => {
    expect(isTimestamp("2026-12-08T18:00:00.000Z")).toBe(true);
    expect(isTimestamp("2026-12-31T23:30:00-01:00")).toBe(true);
    expect(timestampOf("2026-12-08T18:00:00.000Z")).toBe(timestampOf("2026-12-08T19:00:00+01:00"));

    expect(isTimestamp("2026-12-08T18:00:00")).toBe(false);
    expect(isTimestamp("2026-02-30T12:00:00Z")).toBe(false);
    expect(isTimestamp("9999-12-31T23:30:00-01:00")).toBe(false);
    expect(isTimestamp("1970-01-01T00:30:00+01:00")).toBe(false);
    expect(isTimestamp("not-a-timestamp")).toBe(false);
  });

  it("compareTimestamps orders by instant, keeping digits past the millisecond", () => {
    expect(compareTimestamps("2026-12-08T18:00:00.1234Z", "2026-12-08T18:00:00.1239Z")).toBeLessThan(0);
    expect(compareTimestamps("2026-12-08T18:00:00.1234560Z", "2026-12-08T18:00:00.123456Z")).toBe(0);
    expect(compareTimestamps("2026-12-08T19:00:00+01:00", "2026-12-08T18:00:00.000Z")).toBe(0);
    expect(compareTimestamps("2026-12-08T18:00:00.124Z", "2026-12-08T18:00:00.1239Z")).toBeGreaterThan(0);
  });

  it("eventFileName returns the UTC yyyy-mm for a timestamp", () => {
    expect(eventFileName("2026-12-08T18:00:00.000Z")).toBe("2026-12");
    expect(eventFileName("2026-12-31T23:30:00-01:00")).toBe("2027-01");
    expect(() => eventFileName("2026-02-30T12:00:00Z")).toThrow(/Invalid timestamp/);
  });

  it("normalizeWorkItem rejects malformed records, fills missing optional fields, and keeps unknown keys", () => {
    expect(normalizeWorkItem(null)).toBeNull();
    expect(normalizeWorkItem("nope")).toBeNull();
    expect(normalizeWorkItem([])).toBeNull();

    const base = {
      version: 1,
      id: "W1A2B3C4D",
      title: "Add work items",
      kind: "feature",
      source: "manual",
      status: "open",
      createdAt: T1,
      updatedAt: T1,
    };

    expect(normalizeWorkItem({ ...base, version: 2 })).toBeNull();
    expect(normalizeWorkItem({ ...base, id: undefined })).toBeNull();
    expect(normalizeWorkItem({ ...base, title: "" })).toBeNull();
    expect(normalizeWorkItem({ ...base, title: "   " })).toBeNull();
    expect(normalizeWorkItem({ ...base, kind: "epic" })).toBeNull();
    expect(normalizeWorkItem({ ...base, details: 42 })).toBeNull();
    expect(normalizeWorkItem({ ...base, projectPath: 123 })).toBeNull();
    expect(normalizeWorkItem({ ...base, projectId: 123 })).toBeNull();
    expect(normalizeWorkItem({ ...base, workspaceId: false })).toBeNull();
    expect(normalizeWorkItem({ ...base, flow: { seq: "1" } })).toBeNull();
    expect(normalizeWorkItem({ ...base, visits: null })).toBeNull();
    expect(normalizeWorkItem({ ...base, visits: [{ workstream: "w", stage: "", at: T1 }] })).toBeNull();
    expect(normalizeWorkItem({ ...base, visits: [{ workstream: "w", stage: "build", at: "2026-02-30T00:00:00Z" }] })).toBeNull();
    expect(normalizeWorkItem({ ...base, visits: [{ workstream: "w", stage: "build", at: T1, leftAt: 7 }] })).toBeNull();
    expect(normalizeWorkItem({ ...base, sourceRef: { id: "51" } })).toBeNull();
    expect(normalizeWorkItem({ ...base, sourceRef: { kind: "github", id: "   " } })).toBeNull();
    expect(normalizeWorkItem({ ...base, sourceRef: { kind: "github", id: "51", url: 123 } })).toBeNull();

    const normalized = normalizeWorkItem({
      ...base,
      sourceRef: { kind: "github", id: "51" },
      futureField: "keep-me",
    });
    expect(normalized).toEqual({
      ...base,
      details: "",
      sourceRef: { kind: "github", id: "51", url: null, label: null },
      projectPath: null,
      projectName: null,
      projectId: null,
      workspaceId: null,
      labels: [],
      goesTo: null,
      flow: null,
      visits: [],
      futureField: "keep-me",
    });

    // Only null marks an open visit; any other string closes it, even one that is not a timestamp.
    for (const leftAt of ["", "not-a-timestamp"]) {
      const closed = normalizeWorkItem({ ...base, visits: [{ workstream: "w", stage: "build", at: T1, leftAt }] });
      expect(closed?.visits).toEqual([{ workstream: "w", stage: "build", at: T1, leftAt, runId: null, note: "" }]);
      expect(currentVisit(closed!)).toBeNull();
    }
  });

  it("normalizeWorkItem drops malformed reopen notes, measures notes in code points and keeps the newest ten", () => {
    const base = {
      version: 1, id: "W1A2B3C4D", title: "Add work items", kind: "feature", source: "manual", status: "open", createdAt: T1, updatedAt: T1,
    };
    const good = (index: number) => ({ runId: `R0000000${index}`, at: T1, note: `note ${index}` });
    const mixed = normalizeWorkItem({ ...base, reopenNotes: [
      good(1),
      { runId: "bad-run", at: T1, note: "bad run" },
      { runId: "R00000002", at: "yesterday", note: "bad time" },
      { runId: "R00000003", at: T1, note: 7 },
      { ...good(4), operationId: 42 },
      "not an entry",
      { ...good(5), operationId: "op-5" },
    ] });
    expect(mixed?.reopenNotes).toEqual([good(1), { ...good(5), operationId: "op-5" }]);
    expect(normalizeWorkItem({ ...base, reopenNotes: "nope" })).not.toBeNull();
    expect(normalizeWorkItem({ ...base, reopenNotes: "nope" })).not.toHaveProperty("reopenNotes");
    // 400 code points that are 800 UTF-16 units still fit; 401 code points do not.
    const astral = "\u{1F600}".repeat(400);
    expect(normalizeWorkItem({ ...base, reopenNotes: [{ ...good(1), note: astral }] })?.reopenNotes).toEqual([{ ...good(1), note: astral }]);
    expect(normalizeWorkItem({ ...base, reopenNotes: [{ ...good(1), note: astral + "a" }] })).not.toHaveProperty("reopenNotes");
    const many = Array.from({ length: 12 }, (_, index) => ({ ...good(0), runId: `R000000${String(index).padStart(2, "0")}` }));
    expect(normalizeWorkItem({ ...base, reopenNotes: many })?.reopenNotes).toEqual(many.slice(-10));
  });

  it("parseEventLine validates JSON Lines records and fills defaults", () => {
    const line = JSON.stringify({
      id: "2026-12-000001",
      at: T1,
      kind: "conductor",
      action: "routed",
      text: "Routed item",
      actor: "conductor",
    });
    expect(parseEventLine(line)).toEqual({
      id: "2026-12-000001",
      at: T1,
      kind: "conductor",
      action: "routed",
      text: "Routed item",
      meta: "",
      itemId: null,
      runId: null,
      projectId: null,
      data: null,
      actor: "conductor",
    });
    expect(parseEventLine("{truncated")).toBeNull();
    expect(parseEventLine(JSON.stringify({ id: "bad", at: T1, kind: "conductor", action: "a", text: "t", actor: "u" }))).toBeNull();
    expect(parseEventLine(JSON.stringify({ id: "2026-12-000001", at: T1, kind: "other", action: "a", text: "t", actor: "u" }))).toBeNull();
    expect(parseEventLine(JSON.stringify({ id: "2026-12-000001", at: T1, kind: "conductor", action: " ", text: "t", actor: "u" }))).toBeNull();
  });

  it("input normalizers apply defaults and name rejected fields", () => {
    expect(normalizeCreateInput({ title: "Ship F5", kind: "feature", source: "manual" })).toEqual({
      ok: true,
      value: {
        title: "Ship F5",
        details: "",
        kind: "feature",
        source: "manual",
        sourceRef: null,
        projectPath: null,
        projectName: null,
        projectId: null,
        workspaceId: null,
        labels: [],
        goesTo: null,
        flow: null,
      },
    });
    expect(normalizeCreateInput({ title: " ", kind: "feature", source: "manual" })).toEqual({
      ok: false,
      error: expect.stringMatching(/title/i),
    });

    expect(normalizeStageInput({ workstream: "delivery", stage: "build" })).toEqual({
      ok: true,
      value: {
        workstream: "delivery",
        stage: "build",
        runId: null,
        note: "",
        status: "working",
      },
    });
    expect(normalizeStageInput({ workstream: "delivery", stage: " " })).toEqual({
      ok: false,
      error: expect.stringMatching(/stage/i),
    });

    expect(normalizeEventInput({ kind: "team", action: "started", text: "Started run", actor: "lead" })).toEqual({
      ok: true,
      value: {
        kind: "team",
        action: "started",
        text: "Started run",
        meta: "",
        itemId: null,
        runId: null,
        projectId: null,
        data: null,
        actor: "lead",
      },
    });
    expect(normalizeEventInput({ kind: "team", action: "", text: "Started run", actor: "lead" })).toEqual({
      ok: false,
      error: expect.stringMatching(/action/i),
    });
  });
});

describe("work item storage", () => {
  const input = { title: "Ship F5", kind: "feature", source: "manual" } as const;
  let dir: string;
  const log = vi.fn();
  let items: WorkItems;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(await fs.realpath(tmpdir()), "work-items-"));
    log.mockClear();
    items = new WorkItems(dir, { log });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("loads a legacy item file without project or engine state", async () => {
    const { projectId, workspaceId, labels, goesTo, flow, ...legacy } = sampleItem();
    await fs.mkdir(join(dir, "items"));
    await fs.writeFile(workItemFile(dir, legacy.id), JSON.stringify(legacy));
    expect(await items.get(legacy.id)).toEqual({ ...legacy, projectId, workspaceId, labels, goesTo, flow });
    await items.setStatus(legacy.id, "waiting", T2);
    expect(await new WorkItems(dir).get(legacy.id)).toMatchObject({ status: "waiting", flow: null });
  });

  it("serializes concurrent flow saves and binds only the winning audit to the persisted item and project", async () => {
    const item = await items.create({ ...input, projectId: "project-a" }, T1);
    const snapshot = (await items.routeSnapshot(item.id))!;
    const attempts = ["plan", "release"].map((stage) => items.setFlowState(item.id, null, "needs", T2, {
      expectedRevision: snapshot.revision,
      openVisit: { workstream: "development", stage },
      events: [{
        operationId: `${stage}:0`, at: T2,
        event: { kind: "conductor", action: "gate-waiting", text: stage, itemId: "W99999999", projectId: "wrong", actor: "conductor" },
      }],
    }));
    const results = await Promise.allSettled(attempts);
    const [winner] = results.filter((result) => result.status === "fulfilled");
    const [loser] = results.filter((result) => result.status === "rejected");
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(loser?.reason).toBeInstanceOf(FlowRevisionMismatchError);
    const reloaded = new WorkItems(dir);
    const saved = await reloaded.get(item.id);
    expect(saved).toEqual(winner?.value);
    expect(saved?.visits).toHaveLength(1);
    const stage = saved?.visits[0].stage;
    const rows = [];
    for await (const row of reloaded.pendingFlowEvents()) rows.push(row);
    expect(rows).toEqual([{
      itemId: item.id,
      entry: { operationId: `${stage}:0`, at: T2, event: {
        kind: "conductor", action: "gate-waiting", text: stage, itemId: item.id, projectId: "project-a", actor: "conductor",
      } },
    }]);
  });

  it("persists project, routing and full flow state and retains a visit link", async () => {
    const target = { workstream: "development", block: "build" };
    const continuation = { kind: "same-stage", target } as const;
    const item = await items.create({
      ...input, projectId: "project-a", workspaceId: "project-a::/repo/stage",
      labels: ["bug", "factory"], goesTo: target,
      flow: {
        ...target, seq: 3, tries: { "development/build": 2 }, extraRounds: { "development/build": 1 },
        retry: { authorizationId: "retry-id", continuation, authorized: true },
        appliedRetryAuthorizationIds: ["retry-id"],
        sendBackBypass: { operationId: "send-back-id", gateVisitId: "gate-id" },
        awaiting: { kind: "escalation", code: "rework-limit", reason: "Build reached its limit", at: T1, continuation, round: 2, limit: 2 },
        held: { reason: "paused", since: T1, next: target },
        pendingHandoff: { source: target, linkId: "docs-next", target: { workstream: "docs", block: "write" }, at: T2 },
        takenOver: { at: T2, worktreePath: "/repo/stage" }, clockFrom: T1,
        lastResult: { outcome: "failed", note: "Fix test", planPath: null, files: ["src/index.ts"], failure: null },
        workspacePath: "/repo/stage",
      },
    }, T1);
    await items.setStage(item.id, { workstream: "development", stage: "build", via: "start-build" }, T2);
    const reloaded = await new WorkItems(dir).get(item.id);
    expect(reloaded).toMatchObject({
      projectId: "project-a", workspaceId: "project-a::/repo/stage", labels: ["bug", "factory"], goesTo: target, flow: item.flow,
      visits: [{ workstream: "development", stage: "build", via: "start-build" }],
    });
    expect(reloaded?.flow?.pendingHandoff?.target).toEqual({ workstream: "docs", block: "write" });
  });

  it("persists stage receipt skill warnings across reloads", async () => {
    const item = await items.create(input, T1);
    const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
    const entered = step({ settings: defaultFactorySettings(), flows, itemId: item.id, projectId: "project-a", at: T1 },
      null, { type: "enter", receiptId: "seed", workstream: "development", block: "build", at: T1 });
    const effect = entered.state!.pendingEffect!;
    const launch = {
      effectId: effect.id, visit: effect.visit, at: T1,
      receipt: { kind: "stage" as const, leadId: "lead", workspacePath: "/repo/stage", runId: "R11111111",
        skillWarnings: "Optional skill lint is missing.\nSkill review could not be checked." },
    };
    await items.setFlowState(item.id, entered.state!, "working", T1, { expectedRevision: 0, launch });
    expect((await new WorkItems(dir).routeSnapshot(item.id))?.launch).toEqual(launch);
  });

  it("preserves admission wait metadata across work item reload and update", async () => {
    const item = await items.create(input, T1);
    const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
    const entered = step({ settings: defaultFactorySettings(), flows, itemId: item.id, projectId: "project-a", at: T1 },
      null, { type: "enter", receiptId: "seed", workstream: "development", block: "build", at: T1 });
    const effect = entered.state!.pendingEffect!;
    const launch = { effectId: effect.id, visit: effect.visit, at: T1, admissionWait: { invocationId: "invocation", since: T1 } };
    await items.setFlowState(item.id, entered.state!, "working", T1, { expectedRevision: 0, launch });
    const restarted = new WorkItems(dir);
    const snapshot = (await restarted.routeSnapshot(item.id))!;
    expect(snapshot.launch).toEqual(launch);
    await restarted.setFlowState(item.id, snapshot.item.flow, "waiting", T2, { expectedRevision: snapshot.revision });
    expect((await new WorkItems(dir).routeSnapshot(item.id))?.launch).toEqual(launch);
  });

  it("creates an open record and closes the previous visit when staging", async () => {
    const item = await items.create(input, T1);
    expect(item).toMatchObject({ status: "open", createdAt: T1, updatedAt: T1, visits: [] });
    expect(await items.get(item.id)).toEqual(item);
    await items.setStage(item.id, { workstream: "Delivery", stage: "Plan", runId: "R11111111" }, T1);
    const updated = await items.setStage(item.id, { workstream: "Delivery", stage: "Build" }, T2);
    expect(updated).toMatchObject({ status: "working", updatedAt: T2, visits: [
      { stage: "Plan", leftAt: T2, at: T1, runId: "R11111111" },
      { stage: "Build", leftAt: null, at: T2, runId: null },
    ] });
    expect(await new WorkItems(dir).get(item.id)).toEqual(updated);
  });

  it("retries occupied ids and sorts by instant then descending id", async () => {
    const random = vi.spyOn(Math, "random");
    random.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValueOnce(0.75);
    const first = await items.create(input, T1);
    const second = await items.create(input, "2026-12-08T19:00:00+01:00");
    const third = await items.create(input, T2);
    expect([first.id, second.id, third.id]).toEqual(["W00000000", "W80000000", "WC0000000"]);
    expect(await items.all()).toEqual([third, second, first]);
    expect(await items.get(first.id)).toEqual(first);
  });

  it("diagnoses damaged JSON and mismatched ids without staging or overwriting them", async () => {
    await fs.mkdir(join(dir, "items"));
    const badJson = workItemFile(dir, "W00000000");
    const wrongId = workItemFile(dir, "W11111111");
    const badRecord = workItemFile(dir, "W22222222");
    const mismatch = JSON.stringify(sampleItem());
    await fs.writeFile(badJson, "{");
    await fs.writeFile(wrongId, mismatch);
    await fs.writeFile(badRecord, '{"id":"W22222222"}');
    const wronglyNamed = join(dir, "items", "junk.json");
    await fs.writeFile(wronglyNamed, mismatch);
    const stage = { workstream: "Delivery", stage: "Build" };
    expect(await items.all()).toEqual([]);
    await expect(items.setStage("W00000000", stage, T2)).rejects.toThrow(/damaged/);
    await expect(items.setStage("W11111111", stage, T2)).rejects.toThrow(/damaged/);
    await expect(items.setStage("W22222222", stage, T2)).rejects.toThrow(/damaged/);
    await expect(items.setStage("W55555555", stage, T2)).rejects.toThrow("Work item W55555555 was not found.");
    expect(log).toHaveBeenCalledTimes(4);
    vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    const created = await items.create(input, T1);
    expect(created.id).toBe("W80000000");
    expect(await fs.readFile(badJson, "utf8")).toBe("{");
    expect(await fs.readFile(wrongId, "utf8")).toBe(mismatch);
    expect(await fs.readFile(badRecord, "utf8")).toBe('{"id":"W22222222"}');
    // A file whose basename is not a canonical id is diagnosed once by all(), left on disk, and never reused.
    expect((await items.all()).map((entry) => entry.id)).toEqual(["W80000000"]);
    expect(log).toHaveBeenCalledTimes(4);
    expect(log.mock.calls.filter(([message]) => (message as string).includes("junk.json"))).toHaveLength(1);
    expect(await fs.readFile(wronglyNamed, "utf8")).toBe(mismatch);
  });

  it("never reuses an id that a misnamed file claims", async () => {
    await fs.mkdir(join(dir, "items"));
    const misnamed = join(dir, "items", "misnamed.json");
    const bytes = JSON.stringify(sampleItem({ id: "W00000000" }));
    await fs.writeFile(misnamed, bytes);
    vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    const created = await items.create(input, T1);
    expect(created.id).toBe("W80000000");
    expect((await fs.readdir(join(dir, "items"))).sort()).toEqual(["W80000000.json", "misnamed.json"]);
    expect(await items.all()).toEqual([created]);
    expect(log.mock.calls.filter(([message]) => (message as string).includes("misnamed.json"))).toHaveLength(1);
    expect(await fs.readFile(misnamed, "utf8")).toBe(bytes);
  });

  it("never reuses an id that a canonical-named file records", async () => {
    await fs.mkdir(join(dir, "items"));
    const wrongName = join(dir, "items", "W11111111.json");
    const bytes = JSON.stringify(sampleItem({ id: "W22222222" }));
    await fs.writeFile(wrongName, bytes);
    vi.spyOn(Math, "random").mockReturnValueOnce(0x11111111 / 0x100000000).mockReturnValueOnce(0x22222222 / 0x100000000).mockReturnValueOnce(0.5);
    const created = await items.create(input, T1);
    expect(created.id).toBe("W80000000");
    expect((await fs.readdir(join(dir, "items"))).sort()).toEqual(["W11111111.json", "W80000000.json"]);
    expect(await fs.readFile(wrongName, "utf8")).toBe(bytes);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("rejects create when an item file cannot be read, instead of reusing the id it may hold", async () => {
    await fs.mkdir(join(dir, "items"));
    const unreadable = join(dir, "items", "misnamed.json");
    await fs.writeFile(unreadable, JSON.stringify(sampleItem({ id: "W00000000" })));
    await fs.chmod(unreadable, 0o000);
    try {
      vi.spyOn(Math, "random").mockReturnValue(0);
      await expect(items.create(input, T1)).rejects.toThrow(/EACCES/);
      expect(await fs.readdir(join(dir, "items"))).toEqual(["misnamed.json"]);
    } finally {
      await fs.chmod(unreadable, 0o600);
    }
  });

  it("sorts by the full sub-millisecond instant before falling back to the id", async () => {
    vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    const later = await items.create(input, "2026-12-08T18:00:00.1239Z");
    const earlier = await items.create(input, "2026-12-08T18:00:00.1234Z");
    expect([later.id, earlier.id]).toEqual(["W00000000", "W80000000"]);
    expect((await items.all()).map((item) => item.id)).toEqual([later.id, earlier.id]);
  });

  it("preserves destination bytes and does not notify on a failed atomic replacement", async () => {
    const item = await items.create(input, T1);
    const path = workItemFile(dir, item.id);
    const original = await fs.readFile(path);
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    const failure = new Error("replacement failed");
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === path) throw failure;
      await rename(from, to);
    });
    items.onChange = vi.fn();
    const stage = { workstream: "Delivery", stage: "Build" };
    await expect(items.setStage(item.id, stage, T2)).rejects.toBe(failure);
    vi.mocked(fs.rename).mockImplementation(rename);
    expect(await fs.readFile(path)).toEqual(original);
    expect(await fs.readdir(join(dir, "items"))).toEqual([`${item.id}.json`]);
    expect(items.onChange).not.toHaveBeenCalled();
    await items.setStage(item.id, stage, T2);
    expect(await items.get(item.id)).toMatchObject({ updatedAt: T2, visits: [{ stage: "Build" }] });
    expect(items.onChange).toHaveBeenCalledTimes(1);
  });

  const projectId = "project-a";
  const target = { workstream: "support", block: "tri" };
  const picked: RouteDecision = { outcome: { outcome: "routed", target, via: "explicit", reason: "You picked it" }, stage: "tri" };
  const unmatched: RouteDecision = { outcome: { outcome: "needs", code: "no-rule", reason: "No routing rule matched" } };
  const automatic = (operationId: string): RouteOperation => ({ origin: "intake", operationId, projectId });

  async function pick(itemId: string, operationId: string): Promise<RouteOperation> {
    const snapshot = await items.routeSnapshot(itemId);
    if (!snapshot) throw new Error("Missing test item.");
    return {
      origin: "owner", projectId, operationId, request: { mode: "pick-target", target },
      expectedRevision: snapshot.revision, expectedVisit: snapshot.visit,
    };
  }

  async function returnToInbox(itemId: string) {
    const path = workItemFile(dir, itemId);
    const record = JSON.parse(await fs.readFile(path, "utf8"));
    record.item.visits.at(-1).leftAt = T1;
    await fs.writeFile(path, JSON.stringify(record));
    await items.setFlowState(itemId, null, "open", T1);
  }

  it("serializes concurrent picks and replays the original operation before route guards", async () => {
    const { id } = await items.create({ ...input, projectId }, T1);
    const first = await pick(id, "first");
    const second = await pick(id, "second");
    const results = await Promise.allSettled([
      items.route(id, first, T1, () => picked),
      new WorkItems(dir).route(id, second, T1, () => picked),
    ]);
    expect(results.filter((result) => result.status === "rejected")).toMatchObject([{ reason: { code: "stale-item" } }]);
    const winner = results.find((result) => result.status === "fulfilled");
    if (!winner) throw new Error("No pick committed.");
    expect(await items.get(id)).toMatchObject({ status: "open", flow: null, visits: [{ workstream: "support", stage: "tri", at: T1, leftAt: null }] });
    await items.setStatus(id, "shipped", T1);
    const reloaded = new WorkItems(dir);
    expect(await reloaded.route(id, winner.value.operation, T2, () => { throw new Error("Must not recompute receipt"); })).toEqual(winner.value);
    const binding = winner.value.operation;
    if (binding.origin !== "owner") throw new Error("Expected an owner receipt.");
    await expect(reloaded.route(id, { ...binding, request: { mode: "force-rules" } }, T1, () => picked)).rejects.toMatchObject({ code: "route-conflict" });
    await expect(reloaded.route(id, { ...binding, projectId: "another" }, T1, () => picked)).rejects.toMatchObject({ code: "scope-mismatch" });
  });

  it.each([
    ["shipped without a visit", "shipped", false],
    ["shipped with a closed visit", "shipped", true],
    ["ended without a visit", "ended", false],
    ["ended with a closed visit", "ended", true],
  ] as const)("refuses %s even with fresh owner authority", async (_label, status, hasVisit) => {
    const { id } = await items.create({ ...input, projectId }, T1);
    if (hasVisit) {
      await items.setStage(id, { workstream: "support", stage: "tri" }, T1);
      await returnToInbox(id);
    }
    await items.setStatus(id, status, T1);
    const before = await items.get(id);
    await expect(items.route(id, await pick(id, status), T1, () => picked)).rejects.toMatchObject({ code: "not-routable" });
    expect(await items.get(id)).toEqual(before);
  });

  it("rejects an open visit or active flow (including takeover)", async () => {
    const { id } = await items.create({ ...input, projectId }, T1);
    await items.setStage(id, { workstream: "support", stage: "tri" }, T1);
    await expect(items.route(id, await pick(id, "open"), T1, () => picked)).rejects.toMatchObject({ code: "not-routable" });
    await returnToInbox(id);
    await items.route(id, automatic("waiting"), T1, () => unmatched);
    const waiting = await items.get(id);
    if (!waiting?.flow) throw new Error("Expected flow awaiting routing");
    await items.setFlowState(id, { ...waiting.flow, ...target, takenOver: { at: T1, worktreePath: null } }, "open", T1);
    await expect(items.route(id, await pick(id, "takeover"), T1, () => picked)).rejects.toMatchObject({ code: "not-routable" });
  });

  it("does not commit either the waiting outcome or receipt if replacement fails", async () => {
    const { id } = await items.create({ ...input, projectId }, T1);
    const path = workItemFile(dir, id);
    const before = await fs.readFile(path);
    const operation = automatic("unmatched");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === path) throw new Error("route replacement failed");
      await rename(from, to);
    });
    await expect(items.route(id, operation, T1, () => unmatched)).rejects.toThrow("route replacement failed");
    vi.mocked(fs.rename).mockImplementation(rename);
    const reloaded = new WorkItems(dir);
    expect(await fs.readFile(path)).toEqual(before);
    expect(await reloaded.routeReceipt(id, operation)).toBeUndefined();
    expect(await reloaded.route(id, operation, T1, () => unmatched)).toMatchObject({ acknowledged: false, visitOrdinal: null, outcome: unmatched.outcome });
    expect(await reloaded.get(id)).toMatchObject({
      status: "needs", visits: [], flow: { awaiting: { kind: "route", code: "no-rule", reason: "No routing rule matched", at: T1 } },
    });
    await expect(reloaded.route(id, automatic("another-intake"), T1, () => picked)).rejects.toMatchObject({ code: "not-routable" });
  });

  it("merges an old audit acknowledgement into a newer pick", async () => {
    const { id } = await items.create({ ...input, projectId }, T1);
    const receipt = await items.route(id, automatic("unmatched"), T1, () => unmatched);
    const events = new EventLog(dir);
    await events.appendOnce(receipt.auditKey, receipt.event, receipt.at);
    const owner = await pick(id, "pick");
    const committed = await new WorkItems(dir).route(id, owner, T1, () => picked);
    await items.acknowledgeRoute(receipt);
    const reloaded = new WorkItems(dir);
    expect(await reloaded.routeReceipt(id, receipt.operation)).toMatchObject({ acknowledged: true, outcome: unmatched.outcome });
    expect(await reloaded.routeReceipt(id, owner)).toEqual(committed);
    expect(await reloaded.get(id)).toMatchObject({ flow: null, status: "open", visits: [{ stage: "tri", leftAt: null }] });
    expect(await reloaded.queuedRouteEntries(projectId)).toEqual([]);
    await reloaded.acknowledgeRoute(committed);
    expect(await items.queuedRouteEntries(projectId)).toMatchObject([{ identity: { itemId: id, ordinal: 0 }, operationId: "pick" }]);
  });

  it("distinguishes visits at the same instant and refuses an outdated item revision", async () => {
    const { id } = await items.create({ ...input, projectId }, T1);
    const first = await items.route(id, await pick(id, "first"), T1, () => picked);
    await items.acknowledgeRoute(first);
    const queuedFirst = await items.queuedRouteEntry(id);
    expect(queuedFirst).toMatchObject({ identity: { itemId: id, ordinal: 0 }, operationId: "first" });
    await returnToInbox(id);
    const stale = await pick(id, "stale");
    await items.setStatus(id, "needs", T1);
    await expect(items.route(id, stale, T1, () => picked)).rejects.toMatchObject({ code: "stale-item" });
    const second = await items.route(id, await pick(id, "second"), T1, () => picked);
    expect(second).toMatchObject({ visitOrdinal: 1 });
    const reloaded = new WorkItems(dir);
    expect(await reloaded.queuedRouteEntry(id)).toBeUndefined();
    await reloaded.acknowledgeRoute(second);
    expect(await items.queuedRouteEntry(id)).toMatchObject({ identity: { itemId: id, ordinal: 1 }, operationId: "second" });
    expect(await items.get(id)).toMatchObject({ visits: [{ at: T1, leftAt: T1 }, { at: T1, leftAt: null }] });
  });

  it("assigns an existing legacy visit its ordinal and tracks all later item mutations", async () => {
    const legacy = sampleItem({ projectId, visits: [{ workstream: "support", stage: "old", at: T1, leftAt: T1, runId: null, note: "" }] });
    await fs.mkdir(join(dir, "items"));
    await fs.writeFile(workItemFile(dir, legacy.id), JSON.stringify(legacy));
    expect(await items.routeSnapshot(legacy.id)).toMatchObject({ revision: 0, visit: { itemId: legacy.id, ordinal: 0 } });
    await items.setStatus(legacy.id, "needs", T1);
    expect(await items.routeSnapshot(legacy.id)).toMatchObject({ revision: 1 });
    const committed = await items.route(legacy.id, await pick(legacy.id, "legacy"), T1, () => picked);
    await items.setFlowState(legacy.id, null, "open", T1);
    const recovered = new WorkItems(dir);
    expect(await recovered.routeSnapshot(legacy.id)).toMatchObject({ revision: 3, visit: { itemId: legacy.id, ordinal: 1 } });
    expect(await recovered.routeReceipt(legacy.id, committed.operation)).toEqual(committed);
  });
});
