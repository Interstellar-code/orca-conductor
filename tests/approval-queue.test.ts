import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { PlanImportProof } from "../src/shared/item-flow";
import { currentVisit } from "../src/shared/work-items";
import type { Flow } from "../src/shared/workstream-flow";
import { createApprovalQueue, type ApprovalQueueScope } from "../src/worker/approval-queue";
import { ApprovalService } from "../src/worker/approvals";
import type { EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService, createRetryModels } from "../src/worker/gates";
import { Store } from "../src/worker/store";
import { readPlanDigest } from "../src/worker/plan-import";
import { WorkItems } from "../src/worker/work-items";
import { gitWorktree } from "./fixtures/git-worktree";

const projectId = "conductor";
const at = "2026-12-08T15:00:00.000Z";
const defaultVisit = at;
const timeoutAt = "2026-12-08T16:00:00.000Z";
const now = "2026-12-08T17:00:00.000Z";
const presets = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, flow]));
const owner = (operationId: string) => ({ projectId, operationId, principal: { type: "owner", via: "panel", osUser: "owner" } as const });
let root: string;
let namespace: string;
let selected: EngineProject;
let items: WorkItems;
let context: ApprovalQueueScope;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-approvals-queue-"));
  namespace = join(root, "conductor");
  const settings = defaultFactorySettings();
  selected = { root, settings: { ...settings, gates: { ...settings.gates, planApproval: true, runReleaseStage: false } },
    flows: Object.fromEntries(Object.entries(presets).map(([id, flow]) => [id, { flow }])) };
  context = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, path: root, name: "Conductor" }], projectsByPath: new Map([[root, projectId]]), leads: [] };
  items = new WorkItems(namespace, { stateRoot: root });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function services(retryModels?: ReturnType<typeof createRetryModels>) {
  const events = new EventLog(namespace, { stateRoot: root });
  const state = new FactoryState(root, namespace);
  const writer = new FactoryWriter(items, events, () => now);
  const project = async (id: string) => id === projectId ? selected : null;
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (id, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === id && visit?.stage === blockId ? visit.at : null;
    } });
  return { gates: createGateService({ items, approvals, state, writer, project, clock: () => now }),
    queue: createApprovalQueue({ items, events, store: { allRuns: () => [] }, project, targets: async () => [], clock: () => now, retryModels }) };
}

async function park(workstream: string, block: string, options: { timedOut?: boolean; proof?: PlanImportProof; visitAt?: string } = {}) {
  const at = options.visitAt ?? defaultVisit;
  const item = await items.create({ title: "Approval needed", kind: "feature", source: "manual", projectId, projectPath: root }, at);
  const result = step({ ...selected, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
  if (!result.state) throw new Error("Failed to seed a gate visit");
  const { timedOut, proof } = options;
  await items.setFlowState(item.id, {
    ...result.state,
    ...(proof && { planImport: proof, workspacePath: root }),
    ...(timedOut && { awaiting: { kind: "escalation", code: "gate-timeout", reason: "The gate timed out", at: timeoutAt }, pendingEffect: null }),
  }, timedOut ? "escalated" : "needs", at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
  return { itemId: item.id, workstream, block, visit: result.state.visit!, visitAt: at };
}

function withFlow(workstream: string, flow: Flow) {
  selected = { ...selected, flows: { ...selected.flows, [workstream]: { flow } } };
}

describe("worker approvals queue", () => {
  it("reads only advice for the current gate purpose and keeps approval with the owner", async () => {
    const plan = await park("development", "pgate");
    const docs = await park("docs", "dgate");
    await park("development", "rgate");
    const calls = new Map<string, string>();
    const queue = createApprovalQueue({ items, events: new EventLog(namespace, { stateRoot: root }), store: { allRuns: () => [] },
      project: async () => selected, targets: async () => [], clock: () => now,
      adviceFor: async (_, target, point) => { calls.set(target.itemId!, point); return null; } });
    expect((await queue.read(context)).cards).toHaveLength(3);
    expect(calls).toEqual(new Map([[plan.itemId, "plan"], [docs.itemId, "review"]]));
    expect((await items.get(docs.itemId))?.flow?.awaiting?.kind).toBe("gate");
  });

  it("keeps Retry disabled if a held card has no verified predecessor even when the stage model is free", async () => {
    const workstream = "development";
    const block = "qa";
    const { itemId } = await park(workstream, block);
    const item = (await items.get(itemId))!;
    await items.setFlowState(itemId, { ...item.flow!, pendingEffect: null, awaiting: { kind: "decision", code: "decision-held", point: "stuck", at,
      reason: "Usage limit", continuation: { kind: "same-stage", target: { workstream, block } } } }, "waiting", at);
    const retryModels = createRetryModels({ runs: new Store(namespace),
      stageLead: async () => ({ agent: "claude", model: "sonnet", effort: null }),
      isLimited: () => null,
    });
    const { queue } = services(retryModels);
    expect((await queue.read(context)).cards).toMatchObject([{ kind: "held", retryModel: null, actions: [
      { name: "retry", enabled: false, why: expect.stringContaining("could not be verified") }, { name: "take-over", enabled: true },
    ] }]);
  });

  it("offers Retry and Take over for a missing required skill", async () => {
    const workstream = "development";
    const block = "qa";
    const { itemId } = await park(workstream, block);
    const item = (await items.get(itemId))!;
    await items.setFlowState(itemId, {
      ...item.flow!, pendingEffect: null,
      awaiting: { kind: "escalation", code: "skill-missing", at, reason: "Required skill review is missing.",
        continuation: { kind: "same-stage", target: { workstream, block } } },
    }, "escalated", at);
    const { queue } = services();
    const view = await queue.read(context, { filter: "escalations" });
    expect(view.cards).toMatchObject([{
      id: `escalation:${itemId}:${at}`, kind: "escalation", summary: "Required skill review is missing.",
      escalation: { reason: "skill-missing" },
      actions: [{ name: "retry", enabled: true }, { name: "take-over", enabled: true }],
    }]);
    expect(await queue.resolve(context, view.cards[0].id)).toMatchObject({ card: { id: view.cards[0].id } });
  });

  it("shows a generic escalation when an awaiting escalation code has no specialized card", async () => {
    const { itemId } = await park("development", "pgate");
    const item = (await items.get(itemId))!;
    await items.setFlowState(itemId, {
      ...item.flow!, pendingEffect: null, awaiting: { kind: "escalation", code: "invalid-flow", at, reason: "The linked flow could not be read." },
    }, "escalated", at);
    const view = await services().queue.read(context, { filter: "escalations" });
    expect(view.cards).toEqual([expect.objectContaining({
      kind: "escalation", id: `escalation:${itemId}:${at}`, escalation: null,
      summary: "The linked flow could not be read.", actions: [], links: [{ kind: "item", label: "Open item" }],
    })]);
    expect(view.counts).toMatchObject({ escalated: 1, waitingOnYou: 0 });
  });

  it.each([
    ["stuck", true, "waiting", true],
    ["stuck", false, "waiting", false],
    ["plancheck", true, "waiting", false],
    ["stuck", true, "escalated", false],
  ] as const)("projects a held card for %s / same-stage=%s / %s only when eligible", async (point, continuation, status, visible) => {
    const { itemId } = await park("development", "pgate");
    const item = (await items.get(itemId))!;
    await items.setFlowState(itemId, {
      ...item.flow!, pendingEffect: null,
      awaiting: { kind: "decision", code: "decision-held", at, point, reason: "Held until you choose.",
        ...(continuation && { continuation: { kind: "same-stage", target: { workstream: "development", block: "pgate" } } }) },
    }, status, at);
    const { queue } = services();
    const id = `held:${itemId}:${at}`;
    const view = await queue.read(context, { filter: "escalations" });
    expect(view.cards).toHaveLength(visible ? 1 : 0);
    expect(view.counts).toMatchObject({ escalated: 0, byFilter: { escalations: visible ? 1 : 0 } });
    if (visible) {
      expect(view.cards[0]).toMatchObject({ id, kind: "held", actions: [{ name: "retry", enabled: true }, { name: "take-over", enabled: true }] });
      expect(await queue.resolve(context, id)).toMatchObject({ card: { id } });
    } else {
      expect(await queue.resolve(context, id)).toBeNull();
    }
  });

  it.each([
    ["development", false, false, "ship", "rel"],
    ["development", true, false, "team", "rel"],
    ["support", false, false, "end", "done"],
    ["support", true, true, "end", "done"],
    ["docs", false, false, "command", "links"],
  ] as const)("projects %s's F9-approved destination (release stage %s, timeout %s)", async (workstream, runReleaseStage, timedOut, kind, destination) => {
    selected.settings.gates.runReleaseStage = runReleaseStage;
    if (workstream === "docs") withFlow("docs", { ...presets.docs, blocks: presets.docs.blocks.map((block) =>
      block.kind === "gate" ? { ...block, purpose: "release" }
        : block.kind === "command" ? { ...block, command: undefined, oneOff: "printf done" } : block) });
    const request = await park(workstream, workstream === "docs" ? "dgate" : "rgate", { timedOut });
    const { gates, queue } = services();
    const view = await queue.read(context);
    expect(view.problems).toEqual([]);
    expect(view.cards).toHaveLength(1);
    expect(view.cards[0]).toMatchObject({ kind: timedOut ? "escalation" : "release-gate", since: at, ...(timedOut && { escalatedAt: timeoutAt }),
      continuation: kind === "ship" ? { kind } : { kind, workstream, block: destination } });
    expect(view.counts.waitingOnYou).toBe(1);
    const outcome = await gates.approve(request, owner("approve"));
    if (kind === "ship") expect(outcome).toMatchObject({ status: "shipped", flow: { terminal: "shipped" } });
    else expect(outcome.flow?.block).toBe(destination);
    if (kind === "command") expect(outcome.flow?.pendingEffect).toMatchObject({ type: "run-command" });
    expect((await queue.read(context)).cards).toEqual([]);
  });

  it.each([false, true])("refuses a release with uncommitted work, then names the branch to merge (timeout %s)", async (timedOut) => {
    const tree = gitWorktree(join(root, "item"));
    const request = await park("support", "rgate", { timedOut });
    const item = (await items.get(request.itemId))!;
    await items.setFlowState(item.id, { ...item.flow!, workspacePath: tree.path }, item.status, at);
    context = { ...context, leads: [{ terminalId: "lead", createdAt: at, factory: { itemId: item.id, baseline: tree.baseline } } as never] };
    tree.write("fix.ts", "fixed");
    const { gates, queue } = services();
    const why = expect.stringContaining("uncommitted changes: fix.ts");
    const blocked = await queue.read(context);
    expect(blocked.problems).toEqual([]);
    expect(blocked.cards[0]!.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "approve", enabled: false, why }), expect.objectContaining({ name: "send-back", enabled: true })]));
    await expect(gates.approve(request, owner("early"))).rejects.toThrow("uncommitted changes: fix.ts");
    expect((await items.get(item.id))?.flow?.block).toBe("rgate");
    tree.commit("Fix");
    const [card] = (await queue.read(context)).cards;
    expect(card).toMatchObject({ summary: expect.stringContaining("Branch to merge: factory-item (1 commit).") });
    expect(card!.actions.find(({ name }) => name === "approve")).toMatchObject({ enabled: true });
    const shipped = await gates.approve(request, owner("ship"));
    expect(shipped.status).toBe("shipped");
    // A replay of the recorded approval is not judged again by later edits.
    tree.write("later.ts", "x");
    expect(await gates.approve(request, owner("ship"))).toMatchObject({ status: "shipped" });
  });

  it("keeps a timed-out gate's age from its gate visit, so it sorts ahead of a gate that has waited less", async () => {
    // Waiting since 15:00, timed out at 16:00; a second gate began waiting at 16:30.
    const older = await park("docs", "dgate", { timedOut: true });
    const newer = await park("docs", "dgate", { visitAt: "2026-12-08T16:30:00.000Z" });
    const view = await services().queue.read(context);
    expect(view.cards.map((card) => card.item?.id)).toEqual([older.itemId, newer.itemId]);
    expect(view.cards[0]).toMatchObject({ kind: "escalation", since: at, waitingSeconds: 7200, escalatedAt: timeoutAt });
    expect(view.cards[1]).toMatchObject({ since: "2026-12-08T16:30:00.000Z", waitingSeconds: 1800 });
    expect(view.cards[1]!.escalatedAt).toBeUndefined();
    expect(view.counts.oldestSince).toBe(at);
  });

  it.each([undefined, "review"] as const)("projects %s purpose as a generic gate and honors scope and filters", async (purpose) => {
    withFlow("docs", { ...presets.docs,
      blocks: presets.docs.blocks.map((block) => block.kind === "gate" ? { ...block, purpose } : block),
      links: presets.docs.links.filter(({ on }) => on !== "changes"),
    });
    await park("docs", "dgate");
    const { queue } = services();
    const view = await queue.read(context, { filter: "ui" });
    expect(view.cards).toEqual([]);
    expect(view.counts).toMatchObject({ byKind: { "generic-gate": 1 }, byFilter: { plans: 1 }, waitingOnYou: 1 });
    expect((await queue.read(context, { filter: "plans" })).cards[0]).toMatchObject({ kind: "generic-gate", actions: [{ name: "approve" }] });
    const outside = { ...context, scope: { ...context.scope, projectId: "other" } };
    expect((await queue.read(outside)).counts.waitingOnYou).toBe(0);
    expect(await queue.resolve(outside, (await queue.read(context)).cards[0].id)).toBeNull();
    const noFocus = { ...context, scope: { projectId: null, allProjects: false, reason: "no-focused-project" as const } };
    expect(await queue.read(noFocus)).toMatchObject({ scope: noFocus.scope, cards: [], counts: { waitingOnYou: 0, oldestSince: null } });
  });

  it("only projects a new approval after restart invalidates the exact rejected Build and obtains reviewed bytes", async () => {
    const canonicalPath = "docs/plans/feature.md";
    await mkdir(join(root, "docs/plans"), { recursive: true });
    await writeFile(join(root, canonicalPath), "Reviewed v1\n");
    const proof: PlanImportProof = { repo: projectId, canonicalPath, phase: null, review: "required-passed",
      digest: await readPlanDigest(root, canonicalPath), tasks: [{ title: "Build v1" }], labels: [1] };
    const request = await park("development", "pgate", { proof });
    const initial = services();
    const [old] = (await initial.queue.read(context)).cards;
    expect(old).toMatchObject({ kind: "plan-gate", plan: { digest: proof.digest }, continuation: { kind: "team", block: "build" } });
    const build = await initial.gates.approve(request, owner("approve-v1"));
    expect((await initial.queue.read(context)).cards).toEqual([]);
    expect(build.flow?.pendingEffect).toMatchObject({ type: "start-stage", block: "build" });
    const effectId = build.flow!.pendingEffect!.id;
    await writeFile(join(root, canonicalPath), "Reviewed v2\n");
    const reviewed = { ...proof, digest: await readPlanDigest(root, canonicalPath), tasks: [{ title: "Build v2" }] };
    items = new WorkItems(namespace, { stateRoot: root });
    const restarted = services();
    expect((await restarted.queue.read(context)).cards).toEqual([]);
    const rejected = { itemId: request.itemId, projectId, effectId, visit: build.flow!.visit!, detail: "The approved bytes changed." };
    await restarted.gates.recoverRejectedBuild({ ...rejected, effectId: "sibling" }, async () => { throw new Error("Unexpected re-review of wrong effect"); });
    expect((await restarted.queue.read(context)).cards).toEqual([]);
    const reopened = await restarted.gates.recoverRejectedBuild(rejected, async () => ({ proof: reviewed, detail: "New bytes reviewed." }));
    const [fresh] = (await restarted.queue.read(context)).cards;
    expect(fresh).toMatchObject({ kind: "plan-gate", plan: { digest: reviewed.digest }, continuation: { kind: "team", block: "build" } });
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.revision).not.toBe(old.revision);
    expect(reopened).toMatchObject({ status: "needs", flow: { block: "pgate", pendingEffect: { type: "park" } } });
    await expect(restarted.gates.approve(request, owner("stale-retry"))).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    const resumed = await restarted.gates.approve({ ...request, visit: reopened!.flow!.visit!, visitAt: currentVisit(reopened!)!.at }, owner("approve-v2"));
    expect(resumed.flow?.pendingEffect).toMatchObject({ type: "start-stage", block: "build" });
    expect(resumed.flow?.gateOutcome?.approvalId).not.toBe(build.flow?.gateOutcome?.approvalId);
  });
});
