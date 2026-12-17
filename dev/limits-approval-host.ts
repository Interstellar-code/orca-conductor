import { createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digestBrief } from "../src/shared/approvals";
import { createRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { checkTeam } from "../src/shared/team";
import type { ApprovalsQuery } from "../src/shared/views";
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

const projectId = "project";
const at = "2026-12-08T16:55:00.000Z";
const now = "2026-12-08T17:00:00.000Z";
const model = "claude:claude-opus-5-5";

/** Real queue, owner action, gate and engine behind the sidebar fixture. */
export async function limitsApprovalHost(root: string, scenario: "out-of-credits" | "held-for-you" | "escalation-stalled" | "skill-missing") {
  const namespace = join(root, "conductor");
  const worktree = join(root, "worktree");
  const flows = join(root, ".conductor/workstreams");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(flows, { recursive: true });
  await mkdir(worktree, { recursive: true });
  for (const { id, flow } of FLOW_PRESETS) await writeFile(join(flows, `${id}.flow.json`), JSON.stringify(flow));
  const settings = defaultFactorySettings();
  settings.fallbacks["claude:claude-haiku-5-5"] = [model];
  const selected: EngineProject = { root, settings, flows: Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }])) };
  const items = new WorkItems(namespace, { stateRoot: root });
  const store = new Store(namespace);
  await store.load();
  const item = await items.create({ title: "Keep the factory running overnight", kind: "bug", source: "manual", projectId, projectPath: root }, at);
  const target = { workstream: "development", block: "build" };
  const entered = step({ ...selected, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", ...target, at });
  if (!entered.state) throw new Error("Could not enter the fixture stage");
  const awaiting = { kind: scenario === "held-for-you" ? "decision" as const : "escalation" as const,
    code: scenario === "held-for-you" ? "decision-held" as const : scenario === "escalation-stalled" ? "stalled" as const : scenario === "skill-missing" ? "skill-missing" as const : "out-of-credits" as const,
    ...(scenario === "held-for-you" && { point: "stuck" }),
    reason: scenario === "escalation-stalled" ? "No progress for 45 min; 2 nudges got no answer."
      : scenario === "skill-missing" ? "Stage Build: skill impeccable is not installed on this Mac for any agent in team web-app. Install it and Rescan, then retry."
      : "Claude · Haiku 5.5 hit its usage limit (resets 18:00). Your rule is Ask me.", at,
    continuation: { kind: "same-stage" as const, target }, runId: "R00000001" };
  const seeded = await items.setFlowState(item.id, { ...entered.state, awaiting, workspacePath: worktree, pendingEffect: null },
    scenario === "held-for-you" ? "waiting" : "escalated", at,
    { expectedRevision: 0, openVisit: { workstream: target.workstream, stage: target.block, runId: "R00000001" } });
  const valid = checkTeam({ version: 1, name: "Build", mode: "team", lead: { agent: "claude", model: "claude-haiku-5-5" }, roles: [{ name: "build", agent: "claude" }] });
  if (!valid.ok) throw new Error(valid.errors.join(", "));
  // Stage bindings are signed exactly as the production runner signs them.
  const brief = { title: item.title, goal: "Build", requirements: [], constraints: [], acceptance: [], outOfScope: [] };
  const pending = { brief, roles: [], rounds: 1, reason: "fixture", tasks: [], planApproval: false, seq: 0, at };
  const base = { terminalId: "old-lead", workspaceId: "ws-item", path: worktree, projectId, projectName: "web", source: { kind: "inline" as const },
    team: valid.team, mode: null, locked: "team" as const, roles: [], brief: pending, runLink: undefined, agentSessionId: null, createdAt: at, endedAt: null };
  const binding = { itemId: item.id, blockId: target.block, briefDigest: digestBrief(brief), visitAt: at,
    effectId: "fixture-effect", visit: seeded.flow!.visit!, workstream: target.workstream, baseline: "fixture" };
  const key = Buffer.alloc(32, 7);
  await writeFile(join(namespace, "factory-stage.key"), key, { mode: 0o600 });
  const signature = createHmac("sha256", key).update(JSON.stringify([base.path, base.projectId, base.runLink, base.brief, binding])).digest("hex");
  const lead = { ...base, factory: { ...binding, signature } } as unknown as LeadSession;
  await store.setLead(lead);
  await store.create(createRun({ id: "R00000001", leadAgentId: lead.terminalId, workspaceId: "ws-item", mode: "team", title: item.title, now: at, factoryLink: { itemId: item.id, projectId } }));
  const context: ApprovalQueueScope = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, name: "web", path: root }], projectsByPath: new Map([[root, projectId]]), leads: [lead] };
  const project = async (id: string) => id === projectId ? selected : null;
  const factoryProject = { ok: true, projectId, root } as const;
  const events = new EventLog(namespace, { stateRoot: root });
  const state = new FactoryState(root, namespace);
  const writer = new FactoryWriter(items, events, () => now);
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now, openVisit: async () => null });
  const retryModels = createRetryModels({ runs: store, stageLead: async () => ({ agent: "claude", model: "claude-haiku-5-5", effort: null }),
    isLimited: (_agent, name) => name === "claude-haiku-5-5" ? { since: at, resetsAt: null } : null });
  const gates = createGateService({ items, approvals, state, writer, project, clock: () => now, retryModels, runs: store });
  const routing = createRouting({ items, writer, project: async () => factoryProject, clock: () => now, readFlows: resolved => listWorkstreamFlows(resolved, async () => true) });
  const launches: Parameters<NonNullable<EngineDeps["start"]>>[0][] = [];
  const closed: string[] = [];
  const engine = createEngine({ items, routing, state, writer, project, clock: () => now,
    replacement: { runs: store, busy: async () => null, closeLead: async id => { closed.push(id); } },
    start: async input => { launches.push(input); return { kind: "stage", leadId: "new-lead", workspacePath: worktree, runId: input.successorRunId }; } });
  const journal = new ApprovalJournal(namespace, root);
  const actions = createApprovalOwnerActions({ journal, items, store, gates, engine, routing, events, clock: () => now,
    limitedLead: retryModels.limitedLead, terminals: { alive: async () => true, close: async id => { closed.push(id); } } });
  const queue = createApprovalQueue({ items, store, events, project, retryModels, clock: () => now, targets: () => routing.targets(factoryProject),
    last: async () => (await journal.current())?.record ?? null });
  let sequence = 0;
  const results: unknown[] = [];
  return {
    launches, closed, results, itemId: item.id,
    item: () => items.get(item.id), run: () => store.get("R00000001"),
    async request(name: string, input: unknown) {
      if (name === "api.approvals") return queue.read(context, input as ApprovalsQuery);
      if (name !== "api.retryCard" && name !== "api.takeOverCard") throw new Error(`Unknown limits request: ${name}`);
      const ref = input as { cardId: string; revision: string; model?: string };
      const prepared = prepareOwnerAction(await queue.resolve(context, ref.cardId), ref,
        name === "api.retryCard" ? { name: "retry", ...(ref.model && { model: ref.model }) } : { name: "take-over" });
      const result = await actions.perform(prepared, { projectId, operationId: `ui-${++sequence}`, principal: { type: "owner", via: "panel", osUser: "owner" } });
      results.push(result);
      if (result.ok && name === "api.retryCard") { await engine.tick(); await engine.tick(); }
      return result;
    },
  };
}
