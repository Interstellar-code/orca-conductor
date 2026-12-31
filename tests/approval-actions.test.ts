import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalError } from "../src/shared/approvals";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { PlanImportProof } from "../src/shared/item-flow";
import { currentVisit } from "../src/shared/work-items";
import { createApprovalActions, prepareGateAction } from "../src/worker/approval-actions";
import { createApprovalQueue, type ApprovalQueueScope } from "../src/worker/approval-queue";
import { ApprovalService } from "../src/worker/approvals";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { createEngine, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService } from "../src/worker/gates";
import { readPlanDigest } from "../src/worker/plan-import";
import { WorkItems } from "../src/worker/work-items";
import { SHARED_SAVE_WAIT_MS } from "../src/worker/work-lock";
import { holdWorkLock } from "./held-lock";

const projectId = "conductor";
const at = "2026-12-08T15:00:00.000Z";
const timeoutAt = "2026-12-08T16:00:00.000Z";
const now = "2026-12-08T17:00:00.000Z";
const canonicalPath = "docs/plans/feature.md";
const planText = "Reviewed plan v1\n";
const owner = (operationId: string, via: "panel" | "cli" = "panel") => ({ projectId, operationId, principal: { type: "owner", via, osUser: "owner" } as const });
let root: string;
let namespace: string;
let selected: EngineProject;
let items: WorkItems;
let context: ApprovalQueueScope;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-approvals-actions-"));
  namespace = join(root, "conductor");
  const settings = defaultFactorySettings();
  selected = { root, settings: { ...settings, gates: { ...settings.gates, planApproval: true, runReleaseStage: true } },
    flows: Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }])) };
  context = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, path: root, name: "Conductor" }], projectsByPath: new Map([[root, projectId]]), leads: [] };
  items = new WorkItems(namespace, { stateRoot: root });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function services({ waitMs, log }: { waitMs?: number; log?: (message: string) => void } = {}) {
  const events = new EventLog(namespace, { stateRoot: root, waitMs });
  const state = new FactoryState(root, namespace, undefined, waitMs);
  const writer = new FactoryWriter(items, events, () => now);
  const project = async (id: string) => id === projectId ? selected : null;
  const journal = new ApprovalJournal(namespace, root);
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (id, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === id && visit?.stage === blockId ? visit.at : null;
    } });
  const gates = createGateService({ items, approvals, state, writer, project, clock: () => now });
  const actions = createApprovalActions({ journal, gates, items, log });
  const queue = createApprovalQueue({ items, events, last: actions.last, store: { allRuns: () => [] }, project, targets: async () => [], clock: () => now });
  return { events, state, writer, project, journal, approvals, gates, actions, queue };
}

function restart() {
  items = new WorkItems(namespace, { stateRoot: root });
  return services();
}

async function park(block: "pgate" | "rgate", timedOut = false) {
  const workstream = "development";
  const item = await items.create({ title: "Approval needed", kind: "feature", source: "manual", projectId, projectPath: root }, at);
  const result = step({ ...selected, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
  if (!result.state) throw new Error("Failed to seed a gate visit");
  let proof: PlanImportProof | undefined;
  if (block === "pgate") {
    await mkdir(join(root, "docs/plans"), { recursive: true });
    await writeFile(join(root, canonicalPath), planText);
    proof = { repo: projectId, canonicalPath, phase: null, review: "required-passed", digest: await readPlanDigest(root, canonicalPath), tasks: [{ title: "Build" }], labels: [1] };
  }
  await items.setFlowState(item.id, {
    ...result.state,
    ...(proof && { planImport: proof, workspacePath: root }),
    ...(timedOut && { awaiting: { kind: "escalation", code: "gate-timeout", reason: "The gate timed out", at: timeoutAt }, pendingEffect: null }),
  }, timedOut ? "escalated" : "needs", at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
  return item.id;
}

async function prepare(queue: ReturnType<typeof createApprovalQueue>, name: "approve" | "send-back" = "approve", note?: string) {
  const [card] = (await queue.read(context)).cards;
  return prepareGateAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, name, note);
}

describe("revision-bound owner gate actions", () => {
  it("rejects an old timed-out Plan card and its prepared CLI payload if reviewed provenance changes on the same visit", async () => {
    const itemId = await park("pgate", true);
    const { actions, approvals, queue } = services();
    const old = await prepare(queue);
    const before = (await items.get(itemId))!;
    await writeFile(join(root, canonicalPath), "Reviewed v2\n");
    await items.setFlowState(itemId, { ...before.flow!, planImport: { ...before.flow!.planImport!, digest: await readPlanDigest(root, canonicalPath) } }, before.status, now);
    const source = await queue.resolve(context, old.cardId);
    expect(source).not.toBeNull();
    expect(() => prepareGateAction(source, old, "approve")).toThrow(expect.objectContaining({ code: "stale" }));
    expect(await actions.perform(old, owner("old-cli", "cli"))).toMatchObject({ ok: false, error: "stale" });
    const fresh = await prepare(queue);
    expect(await actions.perform({ ...fresh, gate: { ...fresh.gate, visit: "sibling-visit" } }, owner("wrong-visit"))).toMatchObject({ ok: false, error: "stale" });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { visit: before.flow!.visit, awaiting: { code: "gate-timeout" } } });
    expect(await actions.perform(fresh, owner("fresh"))).toMatchObject({ ok: true });
    expect(await approvals.readApprovalRecords()).toMatchObject([{ kind: "plan", factoryGrant: { visitAt: at }, status: "granted" }]);
  });

  it.each([false, true])("replays only the exact grant after interruption (binding committed: %s)", async (issued) => {
    const id = await park("pgate");
    const first = services();
    const input = await prepare(first.queue);
    const pass = first.approvals.grantAndPassFactoryGate.bind(first.approvals);
    const snapshot = (await items.get(id))!;
    const sibling = await items.withFlowLock(async (_, lease) => pass(lease!, {
      at, scope: { repo: projectId, itemId: id, blockId: "pgate", visitAt: at }, principal: owner("sibling").principal, operationId: "sibling",
      plan: { scope: { repo: projectId, planPath: canonicalPath, phase: null }, workspaceRoot: root, digest: snapshot.flow!.planImport!.digest },
    }));
    let boundId: string | undefined;
    vi.spyOn(first.approvals, "grantAndPassFactoryGate").mockImplementationOnce(async (...args) => {
      if (issued) boundId = (await pass(...args)).id;
      throw new Error("Interrupted between gate preparation and item commit");
    });
    expect(await first.actions.perform(input, owner("actual"))).toMatchObject({ ok: false, error: "failed" });
    expect((await items.routeSnapshot(id))?.gateIntent?.action.operationId).toBe("actual");
    const next = restart();
    await next.actions.recover();
    await next.actions.recover();
    expect(await next.actions.perform(input, owner("actual"))).toMatchObject({ ok: true });
    const grantId = (await items.get(id))!.flow!.gateOutcome!.approvalId;
    expect(grantId).not.toBe(sibling.id);
    if (issued) expect(grantId).toBe(boundId);
    expect(await next.approvals.readApprovalRecords()).toHaveLength(2);
    expect((await next.events.list({ itemId: id })).events.filter(({ action }) => action === "gate-approved")).toHaveLength(1);
  });

  it.each(["during-mint", "restart", "unreadable", "issued"] as const)("keeps the gate waiting on changed bytes (%s)", async (when) => {
    const id = await park("pgate");
    const first = services();
    const input = await prepare(first.queue);
    const pass = first.approvals.grantAndPassFactoryGate.bind(first.approvals);
    vi.spyOn(first.approvals, "grantAndPassFactoryGate").mockImplementationOnce(async (...args) => {
      if (when === "during-mint") {
        await writeFile(join(root, canonicalPath), "Changed\n");
        return pass(...args);
      }
      if (when === "issued") await pass(...args);
      throw new Error("Interrupted before item commitment");
    });
    expect(await first.actions.perform(input, owner("stale"))).toMatchObject({ ok: false, error: when === "during-mint" ? "stale" : "failed" });
    const restored = restart();
    await writeFile(join(root, canonicalPath), "Changed\n");
    if (when === "unreadable") vi.spyOn(restored.approvals, "hasFactoryGateBinding").mockRejectedValueOnce(new ApprovalError("APPROVAL_UNREADABLE"));
    if (when === "unreadable" || when === "issued") {
      await expect(restored.actions.recover()).rejects.toMatchObject({ code: when === "unreadable" ? "APPROVAL_UNREADABLE" : "APPROVAL_DIGEST_MISMATCH" });
      expect((await items.routeSnapshot(id))?.gateIntent?.action.operationId).toBe("stale");
    } else {
      await restored.actions.recover();
      expect((await items.routeSnapshot(id))?.gateIntent).toBeUndefined();
    }
    expect(await items.get(id)).toMatchObject({ status: "needs", flow: { block: "pgate", awaiting: { code: "gate-waiting" } } });
    expect(await restored.approvals.readApprovalRecords()).toHaveLength(when === "issued" ? 1 : 0);
    if (when === "unreadable") await restored.actions.recover();
    if (when !== "issued") {
      const item = (await items.get(id))!;
      await items.setFlowState(id, { ...item.flow!, planImport: { ...item.flow!.planImport!, digest: await readPlanDigest(root, canonicalPath) } }, item.status, now);
      expect(await restored.actions.perform(await prepare(restored.queue), owner("new"))).toMatchObject({ ok: true });
    }
  });

  it("replays Send back without a grant and Undo reopens a fresh visit", async () => {
    const id = await park("rgate", true);
    const { queue, actions, approvals, events } = services();
    const [card] = (await queue.read(context)).cards;
    const source = await queue.resolve(context, card.id);
    expect(() => prepareGateAction(source, { cardId: card.id, revision: card.revision }, "send-back", "   ")).toThrow(expect.objectContaining({ code: "note-required" }));
    const input = await prepare(queue, "send-back", "  Add detail.  ");
    expect(await actions.perform(input, owner("back"))).toMatchObject({ ok: true, last: { undoable: true } });
    expect(await actions.perform(input, owner("back"))).toMatchObject({ ok: true });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    expect((await events.list({ itemId: id })).events.filter(({ action }) => action === "gate-sent-back")).toHaveLength(1);
    const undo = await actions.prepareUndo("back", projectId);
    expect(await actions.perform(undo, owner("undo"))).toMatchObject({ ok: true, last: { undoable: false } });
    expect((await items.get(id))?.flow?.visit).not.toBe(input.gate.visit);
  });

  it("clears a prepared entry after an unexpected failure so the next owner action is not blocked", async () => {
    const id = await park("rgate", true);
    const { queue, actions, gates, journal } = services();
    const input = await prepare(queue, "send-back", "Add detail.");
    vi.spyOn(gates, "decideGate").mockRejectedValueOnce(new Error("EBUSY: transient filesystem error"));
    expect(await actions.perform(input, owner("first"))).toMatchObject({ ok: false, error: "failed" });
    await expect(journal.transact(async (tx) => tx.pending())).resolves.toBeNull();
    expect(await actions.perform(input, owner("second"))).toMatchObject({ ok: true });
    expect((await items.get(id))?.flow?.block).not.toBe(input.gate.block);
  });

  it("an Undo that wins cancels Release startup without touching its consumed grant", async () => {
    const id = await park("rgate", true);
    const { queue, actions, approvals, project, state, writer, gates } = services();
    const input = await prepare(queue);
    expect(await actions.perform(input, owner("release"))).toMatchObject({ ok: true, last: { undoable: true } });
    const [used] = await approvals.readApprovalRecords();
    expect(used).toMatchObject({ kind: "gate", status: "used", usedBy: { operationId: "release" } });
    const undo = await actions.prepareUndo("release", projectId);
    const start = vi.fn(async () => { throw new Error("An undone stage must not start"); });
    const engine = createEngine({ items, state, writer, project, clock: () => now, start, gateRecovery: { recover: gates.recover, rejectedBuild: async () => undefined } });
    expect(await actions.perform(undo, owner("undo-release"))).toMatchObject({ ok: true, last: { undoable: false } });
    await engine.tick();
    expect(start).not.toHaveBeenCalled();
    expect(await approvals.readApprovalRecords()).toEqual([used]);
    expect(await items.get(id)).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { code: "gate-waiting" } } });
  });

  it("a start admitted under the flow lock prevents an already prepared Undo and refreshes the affordance", async () => {
    const id = await park("rgate");
    const { queue, actions } = services();
    await actions.perform(await prepare(queue), owner("release"));
    const undo = await actions.prepareUndo("release", projectId);
    await items.withFlowLock(async (save) => {
      const snapshot = (await items.routeSnapshot(id))!;
      const effect = snapshot.item.flow!.pendingEffect!;
      await save(id, snapshot.item.flow, snapshot.item.status, now, { expectedRevision: snapshot.revision, launch: { effectId: effect.id, visit: effect.visit, at: now } });
    });
    expect(await actions.perform(undo, owner("too-late"))).toMatchObject({ ok: false, error: "final" });
    expect((await queue.read(context)).last).toMatchObject({ actionId: "release", undoable: false });
    expect(await items.get(id)).toMatchObject({ flow: { block: "rel" } });
  });

  it("a committed Undo with a failed audit append counts as saved and is not offered again", async () => {
    const id = await park("pgate");
    const { queue, actions, approvals, writer } = services();
    await actions.perform(await prepare(queue), owner("plan"));
    const undo = await actions.prepareUndo("plan", projectId);
    const append = writer.recordOnce.bind(writer);
    vi.spyOn(writer, "recordOnce").mockImplementation(async (id, event, at) => {
      if (event.action === "undone") throw new Error("Audit unavailable");
      return append(id, event, at);
    });
    expect(await actions.perform(undo, owner("undo"))).toMatchObject({
      ok: true, message: "Gate action undone; some activity records are still pending", last: { actionId: "undo", undoable: false },
    });
    expect((await queue.read(context)).last).toMatchObject({ actionId: "undo", undoable: false });
    expect(await items.get(id)).toMatchObject({ flow: { block: "pgate", awaiting: { code: "gate-waiting" } } });
    expect(await approvals.readApprovalRecords()).toMatchObject([{ kind: "plan", status: "revoked" }]);
    const next = restart();
    await next.gates.recover();
    await next.actions.recover();
    expect((await next.events.list({ itemId: id })).events.filter(({ action }) => action === "undone")).toHaveLength(1);
    await expect(next.actions.prepareUndo("plan", projectId)).rejects.toMatchObject({ code: "final" });
  });
});

describe("a saved approval while the state is busy (#326)", () => {
  it("reports a saved approval as approved when its activity record fails, and recovery writes that record once", async () => {
    const id = await park("pgate");
    const logs: string[] = [];
    const { queue, actions, approvals, writer } = services({ log: (message) => logs.push(message) });
    const append = writer.recordOnce.bind(writer);
    vi.spyOn(writer, "recordOnce").mockImplementation(async (key, event, when) => {
      if (event.action === "gate-approved") throw new Error("Audit unavailable");
      return append(key, event, when);
    });
    const input = await prepare(queue);
    expect(await actions.perform(input, owner("plan"))).toMatchObject({
      ok: true, message: "Gate approved; some activity records are still pending", last: { actionId: "plan", message: "Gate approved", undoable: true },
    });
    expect(logs).toEqual([expect.stringContaining("Audit unavailable")]);
    expect(await approvals.readApprovalRecords()).toMatchObject([{ kind: "plan", status: "granted" }]);
    expect(await items.get(id)).toMatchObject({ flow: { block: "build" } });

    const next = restart();
    await next.gates.recover();
    expect((await next.events.list({ itemId: id })).events.filter(({ action }) => action === "gate-approved")).toHaveLength(1);
    expect(await next.actions.perform(input, owner("plan"))).toMatchObject({ ok: true, message: "Gate approved" });
    expect(await next.approvals.readApprovalRecords()).toHaveLength(1);
  });

  it("still reports a failure when the approval was not saved", async () => {
    const id = await park("pgate");
    const { queue, actions, approvals, gates } = services();
    const input = await prepare(queue);
    vi.spyOn(gates, "approve").mockRejectedValueOnce(new ApprovalError("APPROVAL_LOCK_BUSY"));
    expect(await actions.perform(input, owner("busy"))).toMatchObject({ ok: false, error: "grant-failed" });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    expect(await items.get(id)).toMatchObject({ flow: { block: "pgate" } });
  });

  it("reports a plain approval, and logs why, when only the last-action copy cannot be written", async () => {
    await park("pgate");
    const logs: string[] = [];
    const { queue, actions, journal } = services({ log: (message) => logs.push(message) });
    vi.spyOn(journal, "mirror").mockRejectedValueOnce(new Error("ENOSPC"));
    expect(await actions.perform(await prepare(queue), owner("plan"))).toMatchObject({
      ok: true, message: "Gate approved", last: { actionId: "plan" },
    });
    expect(logs).toEqual([expect.stringContaining("ENOSPC")]);
  });

  it("waits for another save before and after the approval is saved, and on Resume", async () => {
    items = new WorkItems(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
    const id = await park("pgate");
    const { queue, actions, state, writer, project, gates } = services({ waitMs: SHARED_SAVE_WAIT_MS });
    await state.setPaused(projectId, true, at);
    const input = await prepare(queue);
    const append = writer.recordOnce.bind(writer);
    let late: Awaited<ReturnType<typeof holdWorkLock>> | undefined;
    vi.spyOn(writer, "recordOnce").mockImplementation(async (key, event, when) => {
      const row = await append(key, event, when);
      // The incident: another save takes the lock while the saved approval's audit is being delivered.
      if (event.action === "approval-granted") late = await holdWorkLock(namespace, root);
      return row;
    });
    const early = await holdWorkLock(namespace, root);
    expect(await actions.perform(input, owner("plan"))).toMatchObject({ ok: true, message: "Gate approved" });
    expect(late).toBeDefined();
    await Promise.all([early.released, late!.released]);

    const engine = createEngine({ items, state, writer, project, clock: () => now, start: vi.fn(async () => { throw new Error("No stage starts here"); }),
      gateRecovery: { recover: gates.recover, rejectedBuild: async () => undefined } });
    const operationId = (await state.prepareResumeId(projectId, "resume"))!;
    const held = await holdWorkLock(namespace, root);
    expect(await engine.resume(projectId, operationId, false)).toMatchObject({ ok: true, changed: true });
    await held.released;
    expect(await state.isPaused(projectId)).toMatchObject({ paused: false });
    // Approved while paused: the gate stays approved and the item waits for the next sweep to move on.
    expect((await items.routeSnapshot(id))?.gateActions?.plan).toMatchObject({ kind: "approved" });
  });
});

describe("a gate that opens straight after an approved gate", () => {
  it("writes one gate-waiting event for the second gate, once across a replay", async () => {
    const dev = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
    selected = { ...selected, flows: { ...selected.flows, development: { flow: { ...dev,
      links: dev.links.map((link) => link.id === "e5" ? { ...link, to: "rgate" } : link) } } } };
    const id = await park("pgate");
    const first = services();
    const input = await prepare(first.queue);
    expect(await first.actions.perform(input, owner("chain"))).toMatchObject({ ok: true });
    expect(await items.get(id)).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { code: "gate-waiting" } } });
    const waits = (await first.events.list({ itemId: id })).events.filter(({ action }) => action === "gate-waiting");
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ kind: "conductor", actor: "conductor", projectId, itemId: id, text: expect.stringContaining("waits at Release gate") });
    const again = restart();
    await again.actions.recover();
    expect((await again.events.list({ itemId: id })).events.filter(({ action }) => action === "gate-waiting")).toHaveLength(1);
  });
});
