import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { workItemFile } from "../src/shared/paths";
import type { WorkItemKind } from "../src/shared/work-items";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, fromPanel } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleOwnerAction } from "../src/worker/client";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createRouting } from "../src/worker/routing";
import { WorkItems } from "../src/worker/work-items";
import { Store } from "../src/worker/store";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";
import { routeTargetsByProject } from "./fixtures/route-targets";

const original = "2026-03-30T10:00:00Z";
const later = "2026-04-02T10:00:00Z";
const projectId = "project-a";
const target = { workstream: "support", block: "tri" };
let root: string;
let dir: string;
let factory: string;

function services(at = original) {
  const items = new WorkItems(dir);
  const events = new EventLog(dir);
  const writer = new FactoryWriter(items, events, () => at);
  const project = { ok: true, root, projectId } as const;
  const routing = createRouting({
    items, writer, project: async () => project, clock: () => at,
    readFlows: (project) => listWorkstreamFlows(project, async () => true),
  });
  return { items, events, writer, routing, project };
}

const create = (items: WorkItems, kind: WorkItemKind, scope: string | null = projectId) =>
  items.create({ kind, title: "Factory item", source: "manual", projectId: scope }, original);

async function ownerPick(items: WorkItems, id: string, operationId: string) {
  const snapshot = await items.routeSnapshot(id);
  if (!snapshot) throw new Error("Missing test item.");
  return { projectId, operationId, request: { mode: "pick-target", target } as const, expectedRevision: snapshot.revision, expectedVisit: snapshot.visit };
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "routing-worker-"));
  dir = join(root, "state");
  const projectDir = join(root, ".conductor");
  factory = join(projectDir, "factory.json");
  const flows = join(projectDir, "workstreams");
  await mkdir(flows, { recursive: true });
  for (const { id, flow } of FLOW_PRESETS) {
    if (id !== "docs") await writeFile(join(flows, `${id}.flow.json`), JSON.stringify(flow));
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

describe("routing worker receipts", () => {
  it("uses the configured repository for both preview and persisted routing", async () => {
    const { items, routing, project } = services();
    await writeFile(factory, JSON.stringify({ version: 1, intake: { github: { repository: "example/project" } },
      routing: { rules: [{ id: "ui", when: { filesUnder: ["src/ui"] }, goesTo: target }] } }));
    const own = await items.create({ kind: "chore", title: "https://github.com/example/project/blob/main/src/ui/panel.tsx",
      source: "manual", projectId }, original);
    const other = await items.create({ kind: "chore", title: "https://github.com/other/project/blob/main/src/ui/panel.tsx",
      source: "manual", projectId }, original);
    expect(await routing.previewRules(project, own)).toMatchObject({ outcome: "routed", target });
    expect(await routing.previewRules(project, other)).toMatchObject({ outcome: "needs" });
    expect((await routing.routeIntake(own.id, projectId, "own")).outcome).toMatchObject({ outcome: "routed", target });
    expect((await routing.routeIntake(other.id, projectId, "other")).outcome).toMatchObject({ outcome: "needs" });
  });

  it.each([
    ["intake", "before append"], ["intake", "after append"],
    ["owner pick", "before append"], ["owner pick", "after append"],
  ] as const)("replays %s after restart %s without reading settings", async (origin, failurePoint) => {
    const { items, events, writer, routing } = services();
    const item = await create(items, "bug");
    const owner = await ownerPick(items, item.id, "pick-1");
    const run = (service: typeof routing) => origin === "intake"
      ? service.routeIntake(item.id, projectId, "intake-1") : service.routeOwner(item.id, owner);
    const append = writer.recordOnce.bind(writer);
    vi.spyOn(writer, "recordOnce").mockImplementationOnce(async (...args) => {
      if (failurePoint === "after append") await append(...args);
      throw new Error("crash before acknowledgement");
    });
    await expect(run(routing)).rejects.toThrow("crash before acknowledgement");
    expect(await routing.queuedItems(projectId)).toEqual([]);
    expect((await events.list()).events).toHaveLength(failurePoint === "after append" ? 1 : 0);
    await writeFile(factory, "settings are now unreadable");
    const restarted = services(later);
    const replay = await run(restarted.routing);
    expect(replay).toMatchObject({ acknowledged: true, visitOrdinal: 0, at: original, outcome: { outcome: "routed" } });
    await restarted.routing.drain();
    expect(await run(restarted.routing)).toEqual(replay);
    const stage = origin === "intake" ? "in" : "tri";
    expect(await restarted.routing.queuedItems(projectId)).toMatchObject([{
      identity: { itemId: item.id, ordinal: 0 }, operationId: replay.operation.operationId,
      item: { flow: null, status: "open", visits: [{ workstream: "support", stage }] },
    }]);
    expect((await restarted.events.list()).events).toEqual([expect.objectContaining({
      id: "2026-03-000001", kind: "conductor", action: "routed", at: original, projectId, itemId: item.id,
      actor: origin === "intake" ? "conductor" : "user", ...(origin === "owner pick" && { meta: "You picked it" }),
    })]);
  });

  it("acknowledges a failed direct append on the next drain without an intake claim", async () => {
    const { items, events, writer, routing } = services();
    const { id } = await create(items, "chore");
    vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("log unavailable"));
    await expect(routing.routeOwner(id, await ownerPick(items, id, "owner"))).rejects.toThrow("log unavailable");
    expect(await routing.queuedItem(id)).toBeUndefined();
    await writeFile(factory, "settings are now unreadable");
    await routing.drain();
    expect(await routing.queuedItem(id)).toMatchObject({ identity: { itemId: id, ordinal: 0 }, operationId: "owner" });
    expect((await events.list()).events).toEqual([expect.objectContaining({ action: "routed", actor: "user", itemId: id, projectId })]);
  });

  it("records the default needs, configured escalation, and missing project with a single event each", async () => {
    const { items, events, routing } = services();
    const waiting = await create(items, "chore");
    const heldFallback = await create(items, "chore");
    const escalate = await create(items, "chore");
    const unscoped = await create(items, "bug", null);
    await routing.routeIntake(waiting.id, projectId, "wait");
    await writeFile(factory, JSON.stringify({ version: 1, decisions: { route: { fallback: "hold" } } }));
    await routing.routeIntake(heldFallback.id, projectId, "hold");
    await writeFile(factory, JSON.stringify({ version: 1, decisions: { route: { fallback: "escalate" } } }));
    await routing.routeIntake(escalate.id, projectId, "escalate");
    await routing.routeIntake(unscoped.id, null, "unscoped");
    await routing.drain();
    expect(await items.get(waiting.id)).toMatchObject({ status: "needs", flow: { awaiting: { code: "no-rule", reason: "No routing rule matched" } }, visits: [] });
    expect(await items.get(heldFallback.id)).toMatchObject({ status: "needs", flow: { awaiting: { kind: "route", code: "no-rule" }, held: null }, visits: [] });
    expect(await items.get(escalate.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "no-rule" } }, visits: [] });
    expect(await items.get(unscoped.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "no-project" } }, visits: [] });
    expect(await routing.queuedItems(projectId)).toEqual([]);
    expect((await events.list()).events).toEqual([
      expect.objectContaining({ kind: "conductor", action: "escalated", itemId: unscoped.id, projectId: null, actor: "conductor", data: { code: "no-project" } }),
      expect.objectContaining({ kind: "conductor", action: "escalated", itemId: escalate.id, projectId, actor: "conductor", data: { code: "no-rule" } }),
      expect.objectContaining({ kind: "conductor", action: "needs-route", itemId: heldFallback.id, projectId, actor: "conductor" }),
      expect.objectContaining({ kind: "conductor", action: "needs-route", itemId: waiting.id, projectId, actor: "conductor" }),
    ]);
  });

  it("reloads both default Start entries and an explicit stage in FIFO order", async () => {
    const { items, routing } = services();
    const { id: bug } = await create(items, "bug");
    const { id: feature } = await create(items, "feature");
    const { id: picked } = await create(items, "chore");
    await routing.routeIntake(feature, projectId, "feature");
    await routing.routeIntake(bug, projectId, "bug");
    const after = services(later);
    await after.routing.routeOwner(picked, await ownerPick(after.items, picked, "pick"));
    const queue = await services().routing.queuedItems(projectId);
    expect(queue.map(({ identity }) => identity.itemId)).toEqual([[bug, feature].sort(), picked].flat());
    expect(queue).toEqual(expect.arrayContaining([
      expect.objectContaining({ identity: { itemId: bug, ordinal: 0 }, operationId: "bug", item: expect.objectContaining({ flow: null, visits: [expect.objectContaining({ workstream: "support", stage: "in" })] }) }),
      expect.objectContaining({ identity: { itemId: feature, ordinal: 0 }, operationId: "feature", item: expect.objectContaining({ flow: null, visits: [expect.objectContaining({ workstream: "development", stage: "in" })] }) }),
      expect.objectContaining({ identity: { itemId: picked, ordinal: 0 }, operationId: "pick", item: expect.objectContaining({ flow: null, visits: [expect.objectContaining({ workstream: "support", stage: "tri" })] }) }),
    ]));
  });

  it("requeues returned items without making a prior acknowledged visit current again", async () => {
    const { items, routing } = services();
    const { id } = await create(items, "bug");
    await routing.routeIntake(id, projectId, "intake");
    const path = workItemFile(dir, id);
    const record = JSON.parse(await readFile(path, "utf8"));
    record.item.visits[0].leftAt = original;
    await writeFile(path, JSON.stringify(record));
    expect(await routing.queuedItem(id)).toBeUndefined();
    await routing.routeOwner(id, await ownerPick(items, id, "return-pick"));
    expect(await services().routing.queuedItem(id)).toMatchObject({ identity: { itemId: id, ordinal: 1 }, operationId: "return-pick" });
  });

  it("computes the first stage from the valid flow and distinguishes invalid from missing flows", async () => {
    const { items, routing, project } = services();
    const view = await routing.list(project);
    expect(view.rules).toEqual(expect.arrayContaining([
      expect.objectContaining({ workstream: "Support", active: true, firstStage: "Triage" }),
      expect.objectContaining({ workstream: "Development", active: true, firstStage: "Planning" }),
      expect.objectContaining({ workstreamId: "docs", active: false, firstStage: null }),
    ]));
    await writeFile(join(root, ".conductor", "workstreams", "support.flow.json"), "not a flow");
    const { id } = await create(items, "chore");
    expect(await routing.routeOwner(id, await ownerPick(items, id, "invalid"))).toMatchObject({ outcome: { outcome: "escalated", code: "invalid-flow" } });
    expect(await routing.test(project, { kind: "feature", labels: ["bug"], files: [] })).toMatchObject({ outcome: "routed", target: { workstream: "development" }, ruleIndex: 4 });
  });
});

describe("routing API and verified owner actions", () => {
  const context = { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };

  function boundary(other?: string) {
    const { items, events, writer, project, routing } = services();
    const hostProjects = [
      { id: projectId, path: root, hostId: "local" },
      ...(other ? [{ id: "docs-demo", path: other, hostId: "local" }] : []),
    ];
    const openFile = vi.fn(async () => {});
    const otherWorkspaces = [
      { id: "other-project", projectId: "project-b", path: root, hostId: "local" },
      { id: "remote-checkout", projectId, path: root, hostId: "remote-host" },
      { id: "stage", projectId, path: join(root, "stage"), hostId: "local" },
    ];
    const listWorkspaces = vi.fn(async () => [...otherWorkspaces, { id: "root-checkout", projectId, path: root, hostId: "local" }]);
    const adapter = {
      orca: { host: { call: async () => ({ projects: hostProjects }) } },
      listWorkspaces,
      openFile,
    } as unknown as OrcaAdapter;
    const store = new Store(dir);
    const api = createApi({
      adapter, store, workItems: items, eventLog: events, factoryWriter: writer, routing,
      authorizeFactoryWrite: async (_action, hostContext) => fromPanel(hostContext),
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
    });
    const registry = createOwnerRegistry({
      approvals: new ApprovalService(dir, { writer, clock: () => original, openVisit: async () => null }),
      store, workspace: async () => project, resolveTeam: async () => null, ownerUser: () => "owner",
      changed: () => {}, notify: async () => false,
      routeDraft: { snapshot: (id) => items.routeSnapshot(id), targets: (projectId) => api.routeTargets({ projectId }) },
      actions: {
        routeCard: {
          execute: async ({ itemId, request, expectedRevision, expectedVisit }, { projectId, operationId }) => ({
            outcome: (await routing.routeOwner(itemId, { projectId, operationId, request, expectedRevision, expectedVisit })).outcome,
          }),
        },
      },
    });
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    registry.registerPanels({ handle: (name, handler) => {
      handlers.set(name, handler);
      return { dispose: () => { handlers.delete(name); } };
    } });
    const panel = (name: string, input: unknown, hostContext: unknown = context) => handlers.get(`api.${name}`)!(input, hostContext);
    const wire = (command: string, input: unknown, terminalId: string | null = null) => handleOwnerAction({
      command, input, terminalId, workspaceId: null, userDataPath: null, cwd: root, client: true,
    }, registry);
    return { items, api, panel, wire, registry, openFile, listWorkspaces, otherWorkspaces };
  }

  it("opens the existing malformed root file without creating or replacing config", async () => {
    const { api, registry, openFile, listWorkspaces, otherWorkspaces } = boundary();
    try {
      const selector = { projectId };
      expect(await api.settingsOpenFile(selector)).toMatchObject({ ok: false });
      await expect(readFile(factory, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(factory, "{malformed");
      expect(await api.factorySettings(selector)).toMatchObject({ ok: false, error: { code: "invalid_json", path: factory } });
      expect(await api.settingsOpenFile(selector)).toEqual({ ok: true });
      expect(openFile).toHaveBeenCalledExactlyOnceWith("root-checkout", ".conductor/factory.json");
      listWorkspaces.mockResolvedValueOnce(otherWorkspaces);
      expect(await api.settingsOpenFile(selector)).toMatchObject({ ok: false });
      expect(await readFile(factory, "utf8")).toBe("{malformed");
      await rm(factory);
      const outside = join(root, "outside.json");
      await writeFile(outside, "unrelated");
      await symlink(outside, factory);
      expect(await api.settingsOpenFile(selector)).toMatchObject({ ok: false });
      expect(openFile).toHaveBeenCalledOnce();
    } finally {
      registry.dispose();
    }
  });

  it("scopes eligible Start and team stages and never mixes in non-team blocks or another project's flows", async () => {
    const other = join(root, "docs");
    const flows = join(other, ".conductor", "workstreams");
    await mkdir(flows, { recursive: true });
    const docs = FLOW_PRESETS.find(({ id }) => id === "docs")!;
    await writeFile(join(flows, "docs.flow.json"), JSON.stringify(docs.flow));
    await writeFile(join(flows, "support.flow.json"), "invalid");
    const { api, registry, items } = boundary(other);
    try {
      const { id } = await create(items, "chore");
      const scoped = await api.routeTargets({ projectId, itemId: id });
      expect(scoped).toMatchObject({
        ok: true, options: expect.arrayContaining([...routeTargetsByProject["factory-demo"]]),
        item: { expectedRevision: 0, expectedVisit: null },
      });
      if (!scoped.ok) throw new Error(scoped.error.message);
      expect(scoped.options.map(({ block, workstream }) => `${workstream}/${block}`)).not.toContain("support/route");
      expect(await api.routeTargets({ workspacePath: other })).toEqual({ ok: true, projectId: "docs-demo", options: routeTargetsByProject["docs-demo"] });
      expect(await api.routeTargets({ projectId: "docs-demo", itemId: id })).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await api.routing({ allProjects: true })).toMatchObject({ ok: true, projects: [{ projectId }, { projectId: "docs-demo" }] });
    } finally {
      registry.dispose();
    }
  });

  it("rejects direct, foreign-frame and revision-stale overrides and accepts a verified panel pick", async () => {
    const { items, api, panel, registry } = boundary();
    try {
      const { id } = await create(items, "bug");
      const { operationId: _operation, ...intent } = await ownerPick(items, id, "ignored");
      const input = { ...intent, itemId: id };
      expect(await api.routeItem(input)).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
      expect(await panel("routeCard", input, { panel: { surface: "panel", contributionId: "not-conductor" } })).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      await items.setStatus(id, "needs", original);
      expect(await panel("routeCard", input)).toMatchObject({ ok: false, code: "APPROVAL_SCOPE_MISMATCH" });
      expect(await items.get(id)).toMatchObject({ visits: [], status: "needs" });
      expect(await panel("routeCard", { ...input, expectedRevision: 1 })).toMatchObject({ ok: true, outcome: { outcome: "routed", target } });
      expect(await items.get(id)).toMatchObject({ status: "open", flow: null, visits: [{ stage: "tri" }] });
    } finally {
      registry.dispose();
    }
  });

  it("resolves case-insensitive CLI titles before showing the code and binds it to the picked target and mode", async () => {
    const { items, panel, wire, registry } = boundary();
    try {
      const { id } = await create(items, "feature");
      const request = (args: string[], terminalId: string | null = null) => wire("owner-action-request", { verb: "intake-route", args }, terminalId);
      expect(await request(["route", id, "Support/Route", "--project", projectId])).toMatchObject({ isError: true });
      expect(await request(["route", id, "Support/Triage"], "agent-terminal")).toMatchObject({ isError: true });
      const opened = await request(["route", id, "sUpPoRt/TRIAGE", "--project", projectId]);
      expect(opened).toMatchObject({ isError: false });
      const [challenge] = await panel("pendingGrants", {}) as { requestId: string; code: string; detail: string }[];
      expect(challenge.detail).toContain("Route: support / tri");
      const proof = { requestId: challenge.requestId, code: challenge.code };
      expect(await wire("owner-action-redeem", { ...proof, request: { mode: "force-rules" } })).toMatchObject({ isError: true });
      expect(await wire("owner-action-redeem", { ...proof, target: { workstream: "development", block: "plan" } })).toMatchObject({ isError: true });
      expect(await items.get(id)).toMatchObject({ visits: [] });
      expect(await wire("owner-action-redeem", proof)).toMatchObject({ isError: false, data: { outcome: { outcome: "routed", target } } });

      const automatic = await items.create({ kind: "feature", title: "Auto overrides stored support", source: "manual", projectId, goesTo: target }, original);
      expect(await request(["route", automatic.id, "--auto", "--project", projectId])).toMatchObject({ isError: false });
      const [autoProof] = await panel("pendingGrants", {}) as { requestId: string; code: string }[];
      expect(await wire("owner-action-redeem", { requestId: autoProof.requestId, code: autoProof.code })).toMatchObject({
        isError: false, data: { outcome: { outcome: "routed", target: { workstream: "development", block: null }, via: "rule" } },
      });
    } finally {
      registry.dispose();
    }
  });

  it("keeps tests read-only and applies frame edits under the same settings revision", async () => {
    const { api, registry } = boundary();
    try {
      const scope = { projectId };
      const initial = await api.factorySettings(scope);
      if (!initial.ok) throw new Error(initial.error.message);
      expect(await api.routing(scope)).toMatchObject({
        ok: true, fallback: "send-to-owner", manual: { when: "Manual request", workstream: "Use the selected target, otherwise the first matching rule", firstStage: "Stage of the target" },
      });
      expect(await api.routingTest({ ...scope, labels: ["Bug "], kind: "feature" })).toMatchObject({ ok: true, outcome: { outcome: "routed", target: { workstream: "support" } } });
      expect(await api.routingTest({ ...scope, kind: "epic" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      await expect(readFile(factory, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      const rule = { id: "custom", when: { labels: ["custom"] }, goesTo: { workstream: "support", block: "tri" } };
      expect(await api.routingAdd({ ...scope, rule })).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
      expect(await api.routingAdd({ ...scope, rule: { ...rule, goesTo: { workstream: "support", block: "missing" } } }, context))
        .toMatchObject({ ok: false, error: { code: "invalid_routing_target" } });
      expect(await api.routingAdd({ ...scope, rule }, context)).toMatchObject({ ok: true, revision: expect.any(String) });
      expect(await api.routingMove({ ...scope, id: rule.id, toIndex: 0 }, context)).toMatchObject({
        ok: true, settings: { routing: { rules: [rule, ...initial.settings.routing.rules] } },
      });
      expect(await api.routingRemove({ ...scope, id: "docs-label" }, context)).toMatchObject({ ok: true });
      const before = await readFile(factory, "utf8");
      expect(await api.saveFactorySettings({ ...scope, expectedRevision: initial.revision, settings: initial.settings }, context))
        .toMatchObject({ ok: false, error: { code: "stale_revision" } });
      expect(await readFile(factory, "utf8")).toBe(before);
    } finally {
      registry.dispose();
    }
  });
});
