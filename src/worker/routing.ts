import { resolveDecisionPoints } from "../shared/factory-settings";
import { describeRule, routeFacts, routeItem, type FlowIndex, type RouteFacts, type RouteOutcome, type RouteTargetOption } from "../shared/routing";
import type { FlowsView } from "../shared/views";
import type { WorkItem } from "../shared/work-items";
import { qualifyFlowTarget, type Flow } from "../shared/workstream-flow";
import type { FactoryRootResult, FactoryProject } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import type { FactoryWriter } from "./factory-writer";
import { RouteMutationError, type QueuedRouteEntry, type RouteOperation, type RouteReceipt, type WorkItems } from "./work-items";

type OwnerRoute = Extract<RouteOperation, { origin: "owner" }>;
interface RoutingDeps {
  items: WorkItems;
  writer: Pick<FactoryWriter, "recordOnce">;
  readSettings?: typeof readFactorySettings;
  readFlows: (project: FactoryProject) => Promise<FlowsView>;
  project: (projectId: string) => Promise<FactoryRootResult>;
  clock: () => string;
  log?: (message: string) => void;
}

type FlowCatalog = { flows: FlowIndex; routeTargets: RouteTargetOption[] };
export class RoutingReadError extends Error {
  constructor(readonly serviceError: { code: string; path: string; message: string }) {
    super(serviceError.message);
  }
}

const branchPriority = { next: 0, yes: 0, approved: 0, no: 1, changes: 1 };

function firstTeamStage(flows: ReadonlyMap<string, Flow>, workstream: string, entry: string): string | null {
  const seen = new Set<string>();
  const stack = [{ workstream, block: entry }];
  while (stack.length) {
    const { workstream, block } = stack.pop()!;
    const key = `${workstream}/${block}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const flow = flows.get(workstream);
    const current = flow?.blocks.find(({ id }) => id === block);
    if (!current) continue;
    if (current.kind === "team") return current.title;
    const links = flow!.links.filter(({ from }) => from === block);
    const otherwise = current.kind === "decision" ? current.rule?.otherwise : undefined;
    links.sort((a, b) => {
      if (a.on === otherwise) return 1;
      if (b.on === otherwise) return -1;
      return branchPriority[b.on] - branchPriority[a.on];
    });
    for (const { to } of links) stack.push(qualifyFlowTarget(workstream, to));
  }
  return null;
}

function catalog(view: Extract<FlowsView, { ok: true }>): FlowCatalog {
  const flows = new Map<string, FlowIndex extends ReadonlyMap<string, infer Entry> ? Entry : never>();
  const valid = new Map(view.flows.map(({ id, flow }) => [id, flow]));
  const routeTargets: RouteTargetOption[] = [];
  for (const { id, message } of view.bad) flows.set(id, { state: "invalid", reason: message });
  for (const [id, flow] of valid) {
    // The catalog has already structurally validated the graph and its unique Start.
    const start = flow.blocks.find(({ kind }) => kind === "start")!.id;
    flows.set(id, {
      state: "valid", title: flow.name, start, blocks: new Set(flow.blocks.map(({ id }) => id)),
      firstTeamStage: (from) => firstTeamStage(valid, id, from),
    });
    routeTargets.push({ workstream: id, block: null, title: flow.name });
    for (const block of flow.blocks) {
      if (block.kind === "team") routeTargets.push({ workstream: id, block: block.id, title: `${flow.name} › ${block.title}` });
    }
  }
  return { flows, routeTargets };
}

export function createRouting({ items, writer, project, readFlows, readSettings = readFactorySettings, clock, log }: RoutingDeps) {
  async function loadFlows(project: FactoryProject) {
    const view = await readFlows(project);
    if (!view.ok) throw new RoutingReadError(view.error);
    return catalog(view);
  }

  async function load(project: FactoryProject) {
    const settings = await readSettings(project.root);
    if (!settings.ok) throw new RoutingReadError(settings.error);
    const fallback = resolveDecisionPoints(settings.settings).find(({ id }) => id === "route")!.fallback!;
    return { ...await loadFlows(project), rules: settings.settings.routing.rules, fallback, repository: settings.settings.intake.github.repository };
  }

  async function audit(receipt: RouteReceipt): Promise<RouteReceipt> {
    if (receipt.acknowledged) return receipt;
    await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
    await items.acknowledgeRoute(receipt);
    return { ...receipt, acknowledged: true };
  }

  async function routeWorkItem(id: string, operation: RouteOperation, admit?: () => Promise<void>): Promise<RouteReceipt> {
    const replay = await items.routeReceipt(id, operation);
    if (replay) return audit(replay);
    const snapshot = await items.routeSnapshot(id);
    if (!snapshot) throw new Error("Work item was not found or is damaged.");
    if (snapshot.item.projectId !== operation.projectId) throw new RouteMutationError("scope-mismatch", "The item belongs to a different project.");
    const request = operation.origin === "owner" ? operation.request : { mode: "use-stored-target" } as const;
    let resolvedProject: FactoryProject | undefined;
    if (operation.projectId !== null) {
      const resolved = await project(operation.projectId);
      if (!resolved.ok) throw new RoutingReadError(resolved.error);
      resolvedProject = resolved;
    }
    const checkUnderLock = request.mode === "force-rules" && request.expectedTarget !== undefined;
    const input = resolvedProject && !checkUnderLock ? await load(resolvedProject) : undefined;
    return audit(await items.route(id, operation, clock(), async (item) => {
      await admit?.();
      const current = resolvedProject && checkUnderLock ? await load(resolvedProject) : input;
      if (!current) return { outcome: { outcome: "escalated", code: "no-project", reason: "No project for this item" } };
      const { rules, flows, fallback, repository } = current;
      const outcome = routeItem(routeFacts(item, request, fallback, repository), rules, flows);
      if (outcome.outcome !== "routed") return { outcome };
      const entry = flows.get(outcome.target.workstream);
      if (entry?.state !== "valid") throw new Error("A routed outcome must name an indexed flow.");
      return { outcome, stage: outcome.target.block ?? entry.start };
    }));
  }

  let draining: Promise<void> | undefined;
  async function drain() {
    for await (const receipt of items.pendingRouteReceipts()) {
      try {
        await audit(receipt);
      } catch (error) {
        log?.(`Routing audit for ${receipt.event.itemId}: ${String(error)}`);
      }
    }
  }

  return {
    /** Only the intake worker and the verified owner registry hold the write entry points. */
    routeIntake: (itemId: string, projectId: string | null, operationId: string, admit?: () => Promise<void>) =>
      routeWorkItem(itemId, { origin: "intake", projectId, operationId }, admit),
    routeOwner: (itemId: string, operation: Omit<OwnerRoute, "origin">) => routeWorkItem(itemId, { ...operation, origin: "owner" }),
    drain: () => draining ??= drain().finally(() => { draining = undefined; }),
    queuedItems: (projectId: string): Promise<QueuedRouteEntry[]> => items.queuedRouteEntries(projectId),
    queuedItem: (itemId: string): Promise<QueuedRouteEntry | undefined> => items.queuedRouteEntry(itemId),
    targets: async (project: FactoryProject) => (await loadFlows(project)).routeTargets,
    list: async (project: FactoryProject) => {
      const { rules, flows, fallback } = await load(project);
      return { rules: rules.map((rule) => describeRule(rule, flows)), fallback };
    },
    previewRules: async (project: FactoryProject, item: WorkItem): Promise<RouteOutcome> => {
      const { rules, flows, fallback, repository } = await load(project);
      return routeItem(routeFacts(item, { mode: "force-rules" }, fallback, repository), rules, flows);
    },
    test: async (project: FactoryProject, facts: Pick<RouteFacts, "kind" | "labels" | "files">): Promise<RouteOutcome> => {
      const { rules, flows, fallback } = await load(project);
      return routeItem({ ...facts, projectKnown: true, request: { mode: "force-rules" }, fallback }, rules, flows);
    },
  };
}

export type RoutingService = ReturnType<typeof createRouting>;
