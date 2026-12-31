import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRun, upsertMember } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { checkTeam } from "../src/shared/team";
import type { WorkItem } from "../src/shared/work-items";
import { createApprovalQueue, type ApprovalQueueScope } from "../src/worker/approval-queue";
import { createApprovalOwnerActions, prepareOwnerAction } from "../src/worker/approval-owner-actions";
import { ApprovalService } from "../src/worker/approvals";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { createEngine, type EngineDeps, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService, createRetryModels } from "../src/worker/gates";
import { createRouting } from "../src/worker/routing";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";

const projectId = "project-a";
const at = "2026-12-08T15:00:00.000Z";
const now = "2026-12-08T17:00:00.000Z";
const owner = (operationId: string) => ({ projectId, operationId, principal: { type: "owner", via: "panel", osUser: "owner" } as const });
let root: string;
let namespace: string;
let worktree: string;
let context: ApprovalQueueScope;
let selected: EngineProject;
let items: WorkItems;
let store: Store;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-owner-actions-"));
  namespace = join(root, "conductor");
  worktree = join(root, "item-worktree");
  const flows = join(root, ".conductor/workstreams");
  await mkdir(flows, { recursive: true });
  for (const { id, flow } of FLOW_PRESETS) await writeFile(join(flows, `${id}.flow.json`), JSON.stringify(flow));
  selected = { root, settings: defaultFactorySettings(), flows: Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }])) };
  context = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, path: root, name: "Project" }], projectsByPath: new Map([[root, projectId]]), leads: [] };
  items = new WorkItems(namespace, { stateRoot: root });
  store = new Store(namespace);
  await store.load();
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function services(terminals = { alive: vi.fn(async (_id: string) => true), close: vi.fn(async (_id: string): Promise<void> => undefined) },
  limitedLead?: (item: WorkItem) => Promise<LeadSession | undefined>,
  models: Partial<Pick<Parameters<typeof createRetryModels>[0], "stageLead" | "isLimited">> = {}, start?: EngineDeps["start"]) {
  const project = async (id: string) => id === projectId ? selected : null;
  const factoryProject = { ok: true, projectId, root } as const;
  const events = new EventLog(namespace, { stateRoot: root });
  const state = new FactoryState(root, namespace);
  const writer = new FactoryWriter(items, events, () => now);
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now, openVisit: async () => null });
  const retryModels = createRetryModels({ runs: store, isLimited: () => null,
    stageLead: async () => ({ agent: "codex", model: null, effort: null }), ...models });
  const gates = createGateService({ items, approvals, state, writer, project, clock: () => now, retryModels, runs: store });
  const routing = createRouting({ items, writer, project: async () => factoryProject, clock: () => now,
    readFlows: (resolved) => listWorkstreamFlows(resolved, async () => true) });
  const engine = createEngine({ items, routing, state, writer, project, start, clock: () => now });
  const journal = new ApprovalJournal(namespace, root);
  const log = vi.fn();
  const actions = createApprovalOwnerActions({ journal, items, store, gates, engine, routing, events, terminals, clock: () => now, log, limitedLead });
  const queue = createApprovalQueue({ items, store, events, project, retryModels, clock: () => now, targets: () => routing.targets(factoryProject),
    last: async () => (await journal.current())?.record ?? null });
  return { actions, engine, events, gates, journal, log, queue, routing, terminals, writer };
}

async function seed(workstream: string, block: string, awaiting: NonNullable<ReturnType<typeof step>["state"]>["awaiting"], status: "needs" | "waiting" | "escalated") {
  const item = await items.create({ title: "Factory item", kind: "bug", source: "manual", projectId, projectPath: root }, at);
  const entered = step({ ...selected, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
  return items.setFlowState(item.id, { ...entered.state!, awaiting, workspacePath: worktree }, status, at,
    { expectedRevision: 0, openVisit: { workstream, stage: block, runId: awaiting?.runId } });
}

const primary = { agent: "claude", model: "sonnet", effort: null };

async function seedLegacyRetry(code: "rework-limit" | "command-stopped", model = primary.model) {
  const workstream = "development";
  const block = code === "rework-limit" ? "qa" : "xcheck";
  const target = { workstream, block };
  const runId = "R00000001";
  const leadId = "old-lead";
  const continuation = { kind: code === "rework-limit" ? "same-stage" : "command-retry", target } as const;
  const item = await seed(workstream, block, { kind: "escalation", code, reason: "Stopped", at, round: 2, limit: 2, continuation, runId }, "escalated");
  await items.setFlowState(item.id, { ...item.flow!, pendingEffect: null, tries: { [`${workstream}/${block}`]: 2 } }, "escalated", at);
  const valid = checkTeam({ version: 1, name: "QA", mode: "team", lead: { agent: primary.agent, model }, roles: [{ name: "qa", agent: primary.agent }] });
  if (!valid.ok) throw new Error(valid.errors.join(", "));
  const lead: LeadSession = { terminalId: leadId, workspaceId: "ws-item", path: worktree, projectId, projectName: "Project", source: { kind: "inline" },
    team: valid.team, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: at, endedAt: null };
  await store.setLead(lead);
  await store.create(createRun({ id: runId, leadAgentId: leadId, workspaceId: "ws-item", mode: "team", title: item.title, now: at, factoryLink: { itemId: item.id, projectId } }));
  context.leads = [lead];
  return { item, target, key: `${workstream}/${block}` };
}

describe("legacy Retry cards and owner actions", () => {
  it("passes the card's valid qualified model through Retry and buys exactly one round", async () => {
    const { item, key } = await seedLegacyRetry("rework-limit");
    const configuredLead = { ...primary, model: "opus" };
    selected.settings.fallbacks["claude:opus"] = ["claude:sonnet"];
    const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => ({
      kind: "stage", leadId: "new-lead", runId: "R00000002", workspacePath: worktree,
    }));
    const { actions, queue, engine } = services(undefined, undefined, { stageLead: async () => configuredLead }, start);
    const [card] = (await queue.read(context)).cards;
    expect(card.retryModel).toBe("claude:sonnet");
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision },
      { name: "retry", ...(card.retryModel !== null && { model: card.retryModel }) });
    const op = owner("rework-retry");
    expect(await actions.perform(prepared, op)).toMatchObject({ ok: true });
    expect(await actions.perform(prepared, op)).toMatchObject({ ok: true });
    await engine.tick();
    await engine.tick();
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      item: expect.objectContaining({ id: item.id }), effect: expect.objectContaining({ type: "start-stage", round: 3 }),
      model: primary, cause: "retry",
    }));
    const snapshot = await items.routeSnapshot(item.id);
    expect(snapshot?.item.flow).toMatchObject({ extraRounds: { [key]: 1 }, appliedRetryAuthorizationIds: ["rework-retry"] });
    expect(snapshot?.launch?.receipt).toMatchObject({ kind: "stage", leadId: "new-lead", runId: "R00000002" });
  });

  it.each(["off", "limited", "unlisted", "invalid key"] as const)("keeps rework Retry model-free when the prior model is %s", async (reason) => {
    await seedLegacyRetry("rework-limit", reason === "unlisted" ? "unlisted" : reason === "invalid key" ? "invalid key" : primary.model);
    if (reason === "off") {
      selected.settings.agents.claude = { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] };
    }
    const { queue } = services(undefined, undefined, {
      stageLead: async () => primary,
      isLimited: () => reason === "limited" ? { since: at, resetsAt: null } : null,
    });
    const [card] = (await queue.read(context)).cards;
    expect(card.retryModel).toBeNull();
    expect(card.actions).toContainEqual(expect.objectContaining({ name: "retry", enabled: true }));
  });

  it("passes no model to Retry for a command even when an earlier team run named a model", async () => {
    selected.settings.commands = [{ id: "unit", name: "Unit tests", line: "exit 0", timeoutMinutes: 5, scope: null }];
    const { item, key } = await seedLegacyRetry("command-stopped");
    const { actions, queue } = services(undefined, undefined, { stageLead: async () => primary });
    const [card] = (await queue.read(context)).cards;
    expect(card.retryModel).toBeNull();
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision },
      { name: "retry", ...(card.retryModel !== null && { model: card.retryModel }) });
    expect(await actions.perform(prepared, owner("command-retry"))).toMatchObject({ ok: true });
    const flow = (await items.get(item.id))?.flow;
    expect(flow).toMatchObject({ appliedRetryAuthorizationIds: ["command-retry"],
      pendingEffect: { type: "run-command", command: "unit" }, tries: { [key]: 2 } });
    expect(flow?.pendingEffect).not.toHaveProperty("model");
    expect(flow?.extraRounds).not.toHaveProperty(key);
  });
});

const triage = { workstream: "support", block: "tri" };

describe("scoped owner mutations", () => {
  it("persists the selected retry model in the prepared journal and passes the same model to the real gate", async () => {
    const workstream = "development";
    const block = "qa";
    const item = await seed(workstream, block, { kind: "escalation", code: "agent-off", reason: "Agent refused at start", at,
      continuation: { kind: "same-stage", target: { workstream, block } } }, "escalated");
    const { actions, queue, gates } = services();
    const [card] = (await queue.read(context)).cards;
    const model = card.retryModel;
    expect(model).toBe("codex:default");
    const ref = { cardId: card.id, revision: card.revision };
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id), ref, { name: "retry", ...(model !== null && { model }) });
    expect(prepared).toMatchObject({ name: "retry", revision: card.revision, awaitingAt: at, model });
    const retry = gates.retry.bind(gates);
    vi.spyOn(gates, "retry").mockImplementation(async (request, operation) => {
      const journal = JSON.parse(await readFile(join(namespace, "approval-journal.json"), "utf8"));
      expect(journal.pending).toEqual({ operationId: "model-retry", payload: prepared });
      expect(request).toMatchObject({ itemId: item.id, escalatedAt: at, model });
      return retry(request, operation);
    });
    expect(await actions.perform(prepared, owner("model-retry"))).toMatchObject({ ok: true });
    const journal = JSON.parse(await readFile(join(namespace, "approval-journal.json"), "utf8"));
    expect(journal.committed.at(-1).payload).toEqual(prepared);
    expect((await items.get(item.id))?.flow?.appliedRetryAuthorizationIds).toContain("model-retry");
  });

  it("takes over a stuck hold and closes its pre-kickoff lead after the launch receipt was cleared", async () => {
    const workstream = "development";
    const block = "qa";
    const item = await seed(workstream, block, { kind: "decision", code: "decision-held", point: "stuck", reason: "Limit reached", at,
      continuation: { kind: "same-stage", target: { workstream, block } } }, "waiting");
    const valid = checkTeam({ version: 1, name: "QA", mode: "team", lead: { agent: "codex" }, roles: [{ name: "qa", agent: "codex" }] });
    if (!valid.ok) throw new Error(valid.errors.join(", "));
    await store.setLead({ terminalId: "limited-lead", workspaceId: "ws-item", path: worktree, projectId, projectName: "Project", source: { kind: "inline" },
      team: valid.team, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: at, endedAt: null });
    expect((await items.routeSnapshot(item.id))?.launch?.receipt).toBeUndefined();
    const limitedLead = vi.fn(async () => store.lead("limited-lead"));
    const { actions, queue, terminals } = services(undefined, limitedLead);
    const [card] = (await queue.read(context)).cards;
    expect(card.kind).toBe("held");
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, { name: "take-over" });
    expect(await actions.perform(prepared, owner("held-take-over"))).toMatchObject({ ok: true, workspaceId: "ws-item", worktreePath: worktree });
    expect(limitedLead).toHaveBeenCalledWith(expect.objectContaining({ id: item.id }));
    expect(store.lead("limited-lead")?.endedAt).toBe(now);
    expect(terminals.close).toHaveBeenCalledWith("limited-lead");
    expect(await items.get(item.id)).toMatchObject({ status: "needs", flow: { takenOver: { cleanup: {
      runId: null, leadId: "limited-lead", finished: true,
    } } } });
  });

  it("takes over a stage blocked by a missing required skill", async () => {
    const workstream = "development";
    const block = "qa";
    const item = await seed(workstream, block, { kind: "escalation", code: "skill-missing",
      reason: "Required skill review is missing.", at,
      continuation: { kind: "same-stage", target: { workstream, block } } }, "escalated");
    const { actions, queue } = services();
    const [card] = (await queue.read(context)).cards;
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id),
      { cardId: card.id, revision: card.revision }, { name: "take-over" });
    expect(await actions.perform(prepared, owner("skill-take-over"))).toMatchObject({ ok: true, worktreePath: worktree });
    expect(await items.get(item.id)).toMatchObject({
      status: "needs", flow: { takenOver: { worktreePath: worktree, cleanup: { finished: true } } },
    });
    expect((await queue.read(context)).cards).toEqual([]);
  });

  it("does not allow Take over on a decision held at another point", async () => {
    const workstream = "development";
    const block = "qa";
    const item = await seed(workstream, block, { kind: "decision", code: "decision-held", point: "route", reason: "Held", at,
      continuation: { kind: "same-stage", target: { workstream, block } } }, "waiting");
    const { actions, queue } = services();
    expect((await queue.read(context)).cards).toEqual([]);
    expect(await actions.perform({ name: "take-over", cardId: `held:${item.id}:${at}`, revision: at, awaitingAt: at,
      projectId, itemId: item.id, runId: null }, owner("wrong-hold"))).toMatchObject({ ok: false });
    expect(await items.get(item.id)).toMatchObject({ status: "waiting", flow: { awaiting: { code: "decision-held", point: "route" } } });
  });

  it("rejects a stale F7 revision and a substituted route destination, preserving the original receipt", async () => {
    const { actions, queue, routing } = services();
    const item = await items.create({ title: "No rule", kind: "chore", source: "manual", projectId }, at);
    await routing.routeIntake(item.id, projectId, "intake");
    const [card] = (await queue.read(context)).cards;
    const source = await queue.resolve(context, card.id);
    const ref = { cardId: card.id, revision: card.revision };
    expect(() => prepareOwnerAction(source, ref, { name: "route", destination: { workstream: "missing", block: null } })).toThrow(expect.objectContaining({ code: "unsupported" }));
    const prepared = prepareOwnerAction(source, ref, { name: "route", destination: triage });
    if (prepared.name !== "route") throw new Error("Wrong payload");
    const snapshot = (await items.routeSnapshot(item.id))!;
    await items.setFlowState(item.id, { ...snapshot.item.flow!, awaiting: { kind: "route", code: "no-rule", at: card.since, reason: "Replacement wait" } }, snapshot.item.status, card.since);
    expect(await actions.perform(prepared, owner("stale-route"))).toMatchObject({ ok: false, error: "stale" });
    const refreshed = await queue.resolve(context, card.id);
    expect(refreshed?.card.revision).not.toBe(card.revision);
    expect(() => prepareOwnerAction(refreshed, ref, { name: "route", destination: triage })).toThrow(expect.objectContaining({ code: "stale" }));
    const fresh = prepareOwnerAction(refreshed, { ...ref, revision: refreshed!.card.revision }, { name: "route", destination: triage });
    if (fresh.name !== "route") throw new Error("Wrong payload");
    expect(await actions.perform(fresh, owner("pick-triage"))).toMatchObject({ ok: true });
    expect(await actions.perform({ ...fresh, destination: { workstream: "development", block: "plan" } }, owner("pick-triage"))).toMatchObject({ ok: false });
    expect(await items.get(item.id)).toMatchObject({ visits: [{ workstream: "support", stage: "tri" }] });
  });

  it("answers only the current owner waiting revision and reconciles the exact F8 event", async () => {
    const item = await seed("support", "route", { kind: "decision", code: "decision-sent-to-you", point: "route", reason: "Owner decision", at }, "needs");
    const { actions, queue, events } = services();
    const [card] = (await queue.read(context)).cards;
    const source = await queue.resolve(context, card.id);
    const input = prepareOwnerAction(source, { cardId: card.id, revision: card.revision }, { name: "answer", answer: "no" });
    expect(input.name).toBe("answer");
    expect(await actions.perform({ ...input, awaitingAt: now }, owner("stale-answer"))).toMatchObject({ ok: false, error: "stale" });
    expect((await events.list({ itemId: item.id })).events).toEqual([]);
    expect(await actions.perform(input, owner("answer-no"))).toMatchObject({ ok: true });
    expect(await items.get(item.id)).toMatchObject({ flow: { block: "ui" } });
    expect((await events.list({ itemId: item.id, kind: ["decision"] })).events).toMatchObject([
      { action: "decided", data: { operationId: "answer-no", answer: "no" } },
    ]);
  });

  it.each([
    { block: "build", point: "exit", answer: "yes" },
    { block: "build", point: "exit", answer: "no" },
    { block: "xcheck", point: "cmdcheck", answer: "yes" },
    { block: "xcheck", point: "cmdcheck", answer: "no" },
  ] as const)("lets the owner answer $answer when $block could not settle its own result (#327)", async ({ block, point, answer }) => {
    const workstream = "development";
    const reason = "The stage did not close normally with its lead.";
    const item = await seed(workstream, block, { kind: "decision", code: "decision-sent-to-you", point, reason, at }, "needs");
    await items.setFlowState(item.id, { ...item.flow!, pendingEffect: null }, "needs", at);
    const { actions, queue, events } = services();
    const [card] = (await queue.read(context)).cards;
    const loaded = selected.flows[workstream];
    if (!("flow" in loaded)) throw new Error("Missing flow");
    const title = loaded.flow.blocks.find(({ id }) => id === block)!.title;
    expect(card.decision).toEqual({ point, question: `Did ${title} pass? ${reason}` });
    expect(card.actions).toMatchObject([{ name: "answer-yes", enabled: true }, { name: "answer-no", enabled: true }]);
    const input = prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, { name: "answer", answer });
    expect(await actions.perform(input, owner("settle"))).toMatchObject({ ok: true });
    const link = loaded.flow.links.find(({ from, on }) => from === block && on === (point === "exit" ? "next" : answer));
    const flow = (await items.get(item.id))?.flow;
    expect(flow?.block).toBe(point === "exit" && answer === "no" ? block : link!.to);
    expect(flow?.awaiting?.code).not.toBe("decision-sent-to-you");
    expect((await events.list({ itemId: item.id, kind: ["decision"] })).events).toMatchObject([
      { action: "decided", data: { operationId: "settle", answer } },
    ]);
  });

  it("clears a prepared entry after an unexpected failure so the next owner action is not blocked", async () => {
    const workstream = "development";
    const block = "xcheck";
    const item = await seed(workstream, block, { kind: "escalation", code: "rework-limit", reason: "Failed twice", at, round: 2, limit: 2,
      continuation: { kind: "same-stage", target: { workstream, block } } }, "escalated");
    const { actions, queue, gates, journal } = services();
    const [card] = (await queue.read(context)).cards;
    const prepared = prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, { name: "retry" });
    vi.spyOn(gates, "retry").mockRejectedValueOnce(new Error("EBUSY: transient filesystem error"));
    expect(await actions.perform(prepared, owner("first"))).toMatchObject({ ok: false, error: "failed" });
    await expect(journal.transact(async (tx) => tx.pending())).resolves.toBeNull();
    expect(await actions.perform(prepared, owner("second"))).toMatchObject({ ok: true });
    expect((await items.get(item.id))?.flow?.appliedRetryAuthorizationIds).toContain("second");
  });

  it("never advertises or accepts Retry on stage-time", async () => {
    const workstream = "development";
    const block = "xcheck";
    const item = await seed(workstream, block, { kind: "escalation", code: "stage-time", reason: "Slow stage", at }, "escalated");
    const { actions, queue } = services();
    const [card] = (await queue.read(context)).cards;
    const ref = { cardId: card.id, revision: card.revision };
    expect(() => prepareOwnerAction(null, ref, { name: "retry" })).toThrow(expect.objectContaining({ code: "gone" }));
    const source = await queue.resolve(context, card.id);
    expect(() => prepareOwnerAction(source, ref, { name: "retry" })).toThrow(expect.objectContaining({ code: "unsupported" }));
    expect(await actions.perform({ ...ref, name: "retry", projectId, itemId: item.id, awaitingAt: at,
      visit: { itemId: item.id, workstream, block, visit: item.flow!.visit!, visitAt: at } }, owner("refuse-stage-time"))).toMatchObject({ ok: false, error: "stale" });
    expect((await items.get(item.id))?.flow?.awaiting?.code).toBe("stage-time");
  });

  it("leaves a durable Stop marker to Stop recovery, not Take over's less restrictive terminal cleanup", async () => {
    const item = await seed("development", "qa", { kind: "escalation", code: "stage-time", reason: "Slow stage", at }, "escalated");
    const flow = item.flow!;
    await items.setFlowState(item.id, { ...flow, takenOver: { at, reason: "stopped", worktreePath: worktree,
      cleanup: { operationId: "stop-op", runId: "R00000001", leadId: "lead", workspaceId: "ws",
        terminals: ["legacy-shared-terminal"], closed: [], finished: false },
    } }, "needs", at);
    const { actions, terminals } = services();
    await actions.recover();
    expect(terminals.alive).not.toHaveBeenCalled();
    expect(terminals.close).not.toHaveBeenCalled();
    expect((await items.get(item.id))?.flow?.takenOver?.cleanup?.finished).toBe(false);
  });

  it("commits the stop marker before closure, resumes cleanup once and does not touch worktree files", async () => {
    const runId = "R00000001";
    await mkdir(worktree);
    const file = join(worktree, "uncommitted.txt");
    await writeFile(file, "Keep this work\n");
    const item = await seed("development", "qa", { kind: "escalation", code: "stage-time", reason: "Slow stage", at, runId }, "escalated");
    const valid = checkTeam({ version: 1, name: "QA", mode: "team", lead: { agent: "codex" }, roles: [{ name: "qa", agent: "codex" }] });
    if (!valid.ok) throw new Error(valid.errors.join(", "));
    await store.setLead({ terminalId: "qa-lead", workspaceId: "ws-item", path: worktree, projectId, projectName: "Project", source: { kind: "inline" },
      team: valid.team, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: at, endedAt: null });
    let run = createRun({ id: runId, leadAgentId: "qa-lead", workspaceId: "ws-item", mode: "team", title: item.title, now: at, factoryLink: { itemId: item.id, projectId } });
    run = upsertMember(run, { role: "qa", agentId: "qa-member", title: "qa", task: "Test" }, at);
    await store.create(run);
    const original = services();
    const [card] = (await original.queue.read(context)).cards;
    const takeover = prepareOwnerAction(await original.queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, { name: "take-over" });
    const withLock = items.withFlowLock.bind(items);
    const crash = vi.spyOn(items, "withFlowLock").mockImplementation((task) => withLock((save, lease) => task(async (...args) => {
      const stopped = await save(...args);
      if (stopped.flow?.takenOver) {
        // The worker dies here: it can't read the marker back or go on to the cleanup.
        vi.spyOn(items, "routeSnapshot").mockRejectedValueOnce(new Error("Interrupted after stop marker"));
        throw new Error("Interrupted after stop marker");
      }
      return stopped;
    }, lease)));
    expect(await original.actions.perform(takeover, owner("take-over"))).toMatchObject({ ok: false, error: "failed" });
    crash.mockRestore();
    expect(store.get(runId)?.status).toBe("active");
    expect(original.terminals.close).not.toHaveBeenCalled();
    expect(await items.get(item.id)).toMatchObject({ status: "needs", visits: item.visits, flow: { seq: item.flow!.seq, block: "qa",
      takenOver: { worktreePath: worktree, cleanup: { runId, leadId: "qa-lead", workspaceId: "ws-item", terminals: ["qa-member", "qa-lead"] } } } });

    items = new WorkItems(namespace, { stateRoot: root });
    store = new Store(namespace);
    await store.load();
    const resume = services();
    const mutate = store.mutate.bind(store);
    vi.spyOn(store, "mutate").mockImplementation(async (...args) => {
      expect((await items.get(item.id))?.flow?.takenOver?.cleanup?.operationId).toBe("take-over");
      return mutate(...args);
    });
    resume.terminals.close.mockImplementation(async (id) => { if (id === "qa-member") throw new Error("Host unavailable"); });
    expect(await resume.actions.perform(takeover, owner("take-over"))).toMatchObject({ ok: true, cleanupFailures: ["Terminal qa-member: Error: Host unavailable"],
      workspaceId: "ws-item", worktreePath: worktree });
    expect(store.get(runId)).toMatchObject({ status: "closed", endReason: "taken-over" });
    expect((await resume.queue.read(context)).last).toMatchObject({ worktreePath: worktree, workspaceId: "ws-item", undoable: false });
    expect(resume.terminals.close.mock.calls).toEqual([["qa-member"], ["qa-lead"]]);

    items = new WorkItems(namespace, { stateRoot: root });
    const after = services();
    await after.actions.recover();
    await after.actions.recover();
    expect(after.terminals.close.mock.calls).toEqual([["qa-member"]]);
    expect((await items.get(item.id))?.flow?.takenOver?.cleanup?.finished).toBe(true);
    expect(await readFile(file, "utf8")).toBe("Keep this work\n");
    expect((await after.events.list({ itemId: item.id })).events.filter(({ action }) => action === "taken-over")).toHaveLength(1);
  });
});

describe("an owner action that was saved before its follow-up failed (#350)", () => {
  const pending = "; some follow-up work is still pending";
  const retryable = { kind: "escalation", code: "rework-limit", reason: "Failed twice", at, round: 2, limit: 2,
    continuation: { kind: "same-stage", target: { workstream: "development", block: "xcheck" } } } as const;

  async function only(queue: ReturnType<typeof services>["queue"], action: Parameters<typeof prepareOwnerAction>[2]) {
    const [card] = (await queue.read(context)).cards;
    return prepareOwnerAction(await queue.resolve(context, card.id), { cardId: card.id, revision: card.revision }, action);
  }

  it("keeps an answer whose activity record is late, and writes that record once later", async () => {
    const item = await seed("support", "route", { kind: "decision", code: "decision-sent-to-you", point: "route", reason: "Owner decision", at }, "needs");
    const { actions, queue, events, engine, writer, journal, log } = services();
    const input = await only(queue, { name: "answer", answer: "no" });
    const record = vi.spyOn(writer, "recordOnce").mockRejectedValue(new Error("Event log is busy"));
    expect(await actions.perform(input, owner("late"))).toMatchObject({ ok: true, message: `Decision answered${pending}`, last: { actionId: "late", message: "Decision answered" } });
    expect(await items.get(item.id)).toMatchObject({ flow: { block: "ui" } });
    expect((await events.list({ itemId: item.id, kind: ["decision"] })).events).toEqual([]);
    expect((await journal.current())?.operationId).toBe("late");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Event log is busy"));

    record.mockRestore();
    await engine.recover();
    await engine.recover();
    expect((await events.list({ itemId: item.id, kind: ["decision"] })).events).toMatchObject([{ action: "decided", data: { operationId: "late", answer: "no" } }]);
    expect(await actions.perform(input, owner("late"))).toMatchObject({ ok: true, message: "Decision answered" });
  });

  it("reports a saved Retry as accepted", async () => {
    const item = await seed("development", "xcheck", retryable, "escalated");
    const { actions, queue, gates, log } = services();
    const input = await only(queue, { name: "retry" });
    const retry = gates.retry.bind(gates);
    vi.spyOn(gates, "retry").mockImplementation(async (...args) => { await retry(...args); throw new Error("Old run is busy"); });
    expect(await actions.perform(input, owner("saved-retry"))).toMatchObject({ ok: true, message: `Retry accepted${pending}` });
    expect((await items.get(item.id))?.flow?.appliedRetryAuthorizationIds).toContain("saved-retry");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Old run is busy"));
  });

  it("reports a saved Route as routed, and a route that was not accepted as refused", async () => {
    const { actions, queue, routing, events, writer } = services();
    const item = await items.create({ title: "No rule", kind: "chore", source: "manual", projectId }, at);
    await routing.routeIntake(item.id, projectId, "intake");
    const input = await only(queue, { name: "route", destination: triage });
    const record = vi.spyOn(writer, "recordOnce").mockRejectedValue(new Error("Event log is busy"));
    expect(await actions.perform(input, owner("saved-route"))).toMatchObject({ ok: true, message: `Item routed${pending}` });
    expect(await items.get(item.id)).toMatchObject({ visits: [{ workstream: "support", stage: "tri" }] });
    record.mockRestore();
    await routing.drain();
    expect((await events.list({ itemId: item.id })).events.filter(({ action }) => action === "routed")).toHaveLength(1);

    // A refused route stays refused, also when its own activity record is late.
    const other = await items.create({ title: "No rule either", kind: "chore", source: "manual", projectId }, at);
    await routing.routeIntake(other.id, projectId, "intake-2");
    const refused = await only(queue, { name: "route", destination: triage });
    const receipt = items.routeReceipt.bind(items);
    vi.spyOn(items, "routeReceipt").mockImplementation(async (...args) => {
      const saved = await receipt(...args);
      return saved && { ...saved, outcome: { outcome: "escalated", code: "no-rule", reason: "No rule matches" } };
    });
    vi.spyOn(writer, "recordOnce").mockRejectedValue(new Error("Event log is busy"));
    expect(await actions.perform(refused, owner("refused-route"))).toMatchObject({ ok: false, error: "unsupported", message: "No rule matches" });
  });

  it("finishes the Take over cleanup in the same request", async () => {
    const { item } = await seedLegacyRetry("rework-limit");
    const { actions, queue, terminals, log } = services();
    const input = await only(queue, { name: "take-over" });
    const withLock = items.withFlowLock.bind(items);
    vi.spyOn(items, "withFlowLock").mockImplementationOnce(async (task) => { await withLock(task); throw new Error("Lock release failed"); });
    expect(await actions.perform(input, owner("saved-take-over"))).toMatchObject({ ok: true, message: "Item taken over", worktreePath: worktree });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Lock release failed"));
    expect(store.get("R00000001")).toMatchObject({ status: "closed", endReason: "taken-over" });
    expect(terminals.close).toHaveBeenCalledExactlyOnceWith("old-lead");
    expect((await items.get(item.id))?.flow?.takenOver?.cleanup?.finished).toBe(true);
  });

  it("only logs when the copy of the last action cannot be written", async () => {
    await seed("development", "xcheck", retryable, "escalated");
    const { actions, queue, journal, log } = services();
    vi.spyOn(journal, "mirror").mockRejectedValueOnce(new Error("ENOSPC"));
    expect(await actions.perform(await only(queue, { name: "retry" }), owner("no-copy"))).toMatchObject({ ok: true, message: "Retry accepted" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("ENOSPC"));
  });
});
