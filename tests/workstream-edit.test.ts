import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { OrcaAdapter } from "../src/worker/adapter";
import { EventLog } from "../src/worker/event-log";
import { WorkItems } from "../src/worker/work-items";
import { reconcileFlows } from "../src/worker/flow-sync";
import { readWorkstreamCatalog } from "../src/worker/workstream-flows";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { WorkstreamDeletes } from "../src/worker/workstream-delete";
import { createWorkstreamEditApi } from "../src/worker/workstream-edit";

const at = "2026-12-14T12:00:00.000Z";
const flow = {
  version: 1, name: "Support", color: "#123456",
  blocks: [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "" },
    { id: "end", kind: "end", title: "Done", x: 1, y: 0, sub: "" },
  ],
  links: [{ id: "finish", from: "in", to: "end", on: "next" }],
};
let storage: string;
let file: string;
let api: ReturnType<typeof createWorkstreamEditApi>;
let items: WorkItems;
let events: EventLog;

beforeEach(async () => {
  storage = await mkdtemp(join(await realpath(tmpdir()), "workstream-edit-"));
  const root = join(storage, "project");
  const folder = join(root, ".conductor", "workstreams");
  await mkdir(folder, { recursive: true });
  file = join(folder, "support.flow.json");
  const namespace = join(storage, "state");
  const workItems = items = new WorkItems(namespace);
  const adapter = { orca: {
    host: { call: async () => ({ projects: [{ id: "p", path: root, hostId: "local" }] }) },
    storage: { get: async () => [] },
  } } as unknown as OrcaAdapter;
  events = new EventLog(namespace);
  api = createWorkstreamEditApi({ adapter, workItems, flowTeamResolver: () => async () => false,
    writes: { items: workItems, namespace, events, deletes: new WorkstreamDeletes(namespace, undefined, workItems, events), clock: () => at,
      reconcile: (id, save, scope) => reconcileFlows(id, save, { items: workItems, clock: () => at, load: async () => {
        const { files, bad } = await readWorkstreamCatalog(root);
        return { root, settings: defaultFactorySettings(), flows: Object.fromEntries([
          ...files.map(entry => [entry.id, { flow: entry.flow }]),
          ...bad.map(entry => [entry.id, { error: entry.message }]),
        ]) };
      } }, scope),
    },
  });
});
afterEach(async () => { await rm(storage, { recursive: true, force: true }); });

it("rejects stale delete confirmation, moves a taken-over item, and replays after the file is gone", async () => {
  const selector = { projectId: "p" };
  const op = { kind: "delete" as const, id: "support" };
  const root = dirname(dirname(dirname(file)));
  const worktreePath = join(root, "handoff");
  await writeFile(file, JSON.stringify(flow));
  const created = await items.create({ ...selector, projectPath: root, title: "Taken over before delete", kind: "bug", source: "manual" }, at);
  const parked = await items.setFlowState(created.id, {
    workstream: "support", block: "end", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
    sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: { at, worktreePath },
    clockFrom: null, lastResult: null, workspacePath: null,
  }, "needs", at, { expectedRevision: 0, openVisit: { workstream: "support", stage: "end", runId: "run" } });
  const first = await api.workstreamImpact({ ...selector, op });
  if (!first.ok) throw new Error(JSON.stringify(first));
  const original = JSON.stringify(flow, null, 2);
  await writeFile(file, original);
  const operationId = randomUUID();
  const stale = await api.deleteWorkstream({ ...selector, id: op.id, operationId, expect: first.token });
  expect(stale).toMatchObject({ ok: false, code: "impact-changed" });
  expect(await readFile(file, "utf8")).toBe(original);
  await expect(items.get(parked.id)).resolves.toEqual(parked);
  const latest = await api.workstreamImpact({ ...selector, op });
  if (!latest.ok) throw new Error(JSON.stringify(latest));
  const request = { ...selector, id: op.id, operationId, expect: latest.token };
  const deleted = await api.deleteWorkstream(request);
  if (!deleted.ok) throw new Error(JSON.stringify(deleted));
  await expect(readFile(deleted.keptAt, "utf8")).resolves.toBe(original);
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(latest.items).toMatchObject([{ itemId: parked.id, effect: "returns-to-inbox", takenOver: true }]);
  expect(deleted.returned).toMatchObject([{ itemId: parked.id }]);
  await expect(api.deleteWorkstream(request)).resolves.toEqual(deleted);
  await expect(items.get(parked.id)).resolves.toMatchObject({ flow: null, status: "open", workspacePath: worktreePath, visits: [{ runId: "run", leftAt: at }] });
  expect((await events.list({ itemId: parked.id })).events.filter(event => event.action === "returned-to-inbox")).toHaveLength(1);
});

it("rejects stale bytes, wrong impact, an invalid draft and a create collision before writing", async () => {
  const request = { projectId: "p", id: "support", flow, baseDigest: null };
  await expect(api.saveWorkstream({ ...request, flow: { ...flow, links: [] } })).resolves.toMatchObject({ ok: false, code: "problems" });
  await expect(api.saveWorkstream(request)).resolves.toMatchObject({ ok: true, eventError: null });
  const original = await readFile(file, "utf8");
  await expect(api.saveWorkstream(request)).resolves.toMatchObject({ ok: false, code: "exists" });
  await expect(api.saveWorkstream({ ...request, baseDigest: "1".repeat(64) })).resolves.toMatchObject({ ok: false, code: "stale" });
  const context = await api.workstreamEditContext({ projectId: "p" });
  if (!context.ok) throw new Error(JSON.stringify(context));
  const rename = { ...request, flow: { ...flow, name: "Renamed" }, baseDigest: context.flows.support!.digest };
  await expect(api.saveWorkstream({ ...rename, expect: `sha256:${"1".repeat(64)}` })).resolves.toMatchObject({ ok: false, code: "impact-changed" });
  expect(await readFile(file, "utf8")).toBe(original);
  await expect(api.saveWorkstream(rename)).resolves.toMatchObject({ ok: true, view: { flow: { name: "Renamed" } }, returned: [], eventError: null });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ ...JSON.parse(original), name: "Renamed" });
  await writeFile(file, "{");
  await expect(api.saveWorkstream(rename)).resolves.toMatchObject({ ok: false, code: "damaged" });
  expect(await readFile(file, "utf8")).toBe("{");
});

it("keeps the original source bytes and digest when saving an untouched draft", async () => {
  const original = ` \n${JSON.stringify(flow)}\r\n`;
  await writeFile(file, original);
  const context = await api.workstreamEditContext({ projectId: "p" });
  if (!context.ok) throw new Error(JSON.stringify(context));
  const { digest: baseDigest, flow: draft } = context.flows.support!;
  await expect(api.saveWorkstream({ projectId: "p", id: "support", flow: draft, baseDigest })).resolves.toMatchObject({
    ok: true, view: { digest: baseDigest }, eventError: null,
  });
  await expect(readFile(file, "utf8")).resolves.toBe(original);
});

it("refuses a confirmed draft under a held lock or when the draft changed", async () => {
  const projectId = "p";
  const original = JSON.stringify(flow);
  await writeFile(file, original);
  const renamed = { ...flow, name: "Reviewed name" };
  const impact = await api.workstreamImpact({ projectId, op: { kind: "save", id: "support", flow: renamed } });
  if (!impact.ok) throw new Error(JSON.stringify(impact));
  const request = { projectId, id: "support", flow: renamed, baseDigest: impact.baseDigest, expect: impact.token };
  await items.withFlowLock(async () => {
    await expect(api.saveWorkstream(request)).resolves.toMatchObject({ ok: false, code: "busy" });
  });
  await expect(api.saveWorkstream({ ...request, flow: { ...renamed, name: "Unreviewed name" } })).resolves.toMatchObject({
    ok: false, code: "impact-changed",
  });
  await expect(readFile(file, "utf8")).resolves.toBe(original);
  await expect(api.saveWorkstream(request)).resolves.toMatchObject({ ok: true, view: { flow: { name: "Reviewed name" } } });
});

it("only a clean save resumes eligible flow-problems items on the repaired flow", async () => {
  const projectId = "p";
  const broken = { ...flow, links: [] };
  const brokenBytes = JSON.stringify(broken);
  const otherFile = join(dirname(file), "invalid.flow.json");
  await writeFile(file, brokenBytes);
  await writeFile(otherFile, "{");
  const waiting = async (workstream: string) => {
    const item = await items.create({ projectId, title: workstream, kind: "bug", source: "manual" }, at);
    return items.setFlowState(item.id, {
      workstream, block: "end", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
      sendBackBypass: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
      awaiting: { kind: "escalation", code: "flow-problems", reason: "Invalid flow", at,
        recovery: { kind: "entry", target: { workstream, block: "end" } } },
    }, "escalated", at, { expectedRevision: 0, openVisit: { workstream, stage: "end" } });
  };
  const repaired = await waiting("support");
  const unaffected = await waiting("invalid");
  const context = await api.workstreamEditContext({ projectId });
  if (!context.ok) throw new Error(JSON.stringify(context));
  const request = { projectId, id: "support", baseDigest: context.flows.support!.digest };
  await expect(api.saveWorkstream({ ...request, flow: broken })).resolves.toMatchObject({ ok: false, code: "problems" });
  await expect(items.get(repaired.id)).resolves.toEqual(repaired);
  await expect(readFile(file, "utf8")).resolves.toBe(brokenBytes);
  const saved = await api.saveWorkstream({ ...request, flow });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  expect(saved.eventError).toBeNull();
  await expect(items.get(repaired.id)).resolves.toMatchObject({ status: "shipped" });
  await expect(items.get(unaffected.id)).resolves.toEqual(unaffected);
  await expect(readFile(otherFile, "utf8")).resolves.toBe("{");
  await expect(api.saveWorkstream({ ...request, baseDigest: saved.view.digest, flow })).resolves.toMatchObject({ ok: true, eventError: null });
  const flush = () => items.replayFlowEvents((operationId, event, when) => events.appendOnce(operationId, event, when));
  await flush();
  await flush();
  expect((await events.list({ itemId: repaired.id })).events.filter(event => event.action === "shipped")).toHaveLength(1);
});

it.each([
  { takenOver: false, projectId: "p" },
  { takenOver: true, projectId: "p" },
  { takenOver: true, projectId: null },
])("reconciles confirmed removals once (takenOver=$takenOver, projectId=$projectId) and leaves unrelated items alone", async ({ takenOver, projectId }) => {
  const selector = { projectId: "p" };
  const root = dirname(dirname(dirname(file)));
  const old = {
    ...flow,
    blocks: [...flow.blocks, { id: "qa", kind: "team", title: "QA", x: 1, y: 1, team: "Review", skills: [], exit: { by: "checks" } }],
    links: [{ id: "enter", from: "in", to: "qa", on: "next" }, { id: "leave", from: "qa", to: "end", on: "next" }],
  };
  await writeFile(file, JSON.stringify(old));
  await writeFile(join(dirname(file), "invalid.flow.json"), "{");
  const worktreePath = join(root, "handoff");
  const open = async (workstream: string, block = "qa", itemProjectId = projectId) => {
    const item = await items.create({ projectId: itemProjectId, projectPath: root, title: workstream, kind: "bug", source: "manual" }, at);
    const status = workstream === "invalid" ? "escalated" : takenOver ? "needs" : "working";
    return items.setFlowState(item.id, {
      workstream, block, seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
      sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: takenOver ? { at, worktreePath } : null,
      clockFrom: null, lastResult: null, workspacePath: worktreePath,
    }, status, at, {
      expectedRevision: 0, openVisit: { workstream, stage: block, runId: "run", note: "" },
    });
  };
  const active = await open("support");
  const unrelated = await open("invalid");
  const alreadyMissing = await open("support", "missing");
  const otherProject = await open("support", "qa", "other");
  const preview = await api.workstreamImpact({ ...selector, op: { kind: "save", id: "support", flow } });
  if (!preview.ok) throw new Error(JSON.stringify(preview));
  expect(preview.items).toMatchObject([{ itemId: active.id, effect: "returns-to-inbox", ...(takenOver && { takenOver: true }) }]);
  const request = { ...selector, id: "support", flow, baseDigest: preview.baseDigest };
  await expect(api.saveWorkstream(request)).resolves.toMatchObject({ ok: false, code: "impact-changed" });
  await expect(items.get(active.id)).resolves.toEqual(active);
  const arrived = await open("support");
  const changed = await api.saveWorkstream({ ...request, expect: preview.token });
  if (changed.ok || !("impact" in changed) || !changed.impact) throw new Error(JSON.stringify(changed));
  expect(changed.code).toBe("impact-changed");
  expect(changed.impact.items.map(row => row.itemId).sort()).toEqual([active.id, arrived.id].sort());
  await expect(readFile(file, "utf8")).resolves.toBe(JSON.stringify(old));
  await expect(items.get(active.id)).resolves.toEqual(active);
  await expect(items.get(arrived.id)).resolves.toEqual(arrived);
  const saved = await api.saveWorkstream({ ...request, expect: changed.impact.token });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  expect(saved.eventError).toBeNull();
  expect(saved.returned.map(row => row.itemId).sort()).toEqual([active.id, arrived.id].sort());
  const flush = () => items.replayFlowEvents((operationId, event, when) => events.appendOnce(operationId, event, when));
  await flush();
  await flush();
  expect((await events.list({ itemId: active.id })).events.filter(event => event.action === "returned-to-inbox")).toHaveLength(1);
  await expect(items.get(active.id)).resolves.toMatchObject({ status: "open", flow: null, workspacePath: worktreePath, visits: [{ runId: "run", leftAt: at }] });
  await expect(items.get(unrelated.id)).resolves.toEqual(unrelated);
  await expect(items.get(alreadyMissing.id)).resolves.toEqual(alreadyMissing);
  await expect(items.get(otherProject.id)).resolves.toEqual(otherProject);
});
