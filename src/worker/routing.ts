import { isDeepStrictEqual } from "node:util";
import { buildQuestion } from "../shared/decide-question";
import type { ItemFlow } from "../shared/item-flow";
import { resolvePoint } from "../shared/jev";
import type { AskDecision, AskedDecision } from "./ask-decision";
import { decisionReceipt, routingVisitMatches, stillCurrent, type DecisionEffects } from "./decision-effects";
import type { AppliedReceipt } from "../shared/decision-log";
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
  decisions?: {
    askDecision: AskDecision;
    effects: DecisionEffects;
    record(receipt: AppliedReceipt): Promise<unknown>;
  };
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

function routeChoices({ routeTargets, flows }: FlowCatalog) {
  return routeTargets.map(({ workstream, block }) => {
    const entry = flows.get(workstream);
    if (entry?.state !== "valid") throw new Error("Missing routing target.");
    return `${workstream}/${block ?? entry.start}`;
  });
}

function routingHold(at: string, point: "route" | "dupe", token: string): ItemFlow {
  return {
    workstream: null, block: null, seq: 0, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
    sendBackBypass: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
    awaiting: point === "route" ? { kind: "route", code: "no-rule", reason: "Choose a route.", point, at, token }
      : { kind: "held", code: "duplicate-suspected", reason: "Review the possible duplicate.", point, at, token },
  };
}

function metadata(result: AskedDecision): NonNullable<WorkItem["route"]> {
  const answer = result.answer ?? result.advice;
  return { source: result.by === "jev" ? "jev" : "fallback", score: result.score, decisionId: result.decisionId,
    jev: answer && result.score !== null ? { answer, score: result.score, threshold: result.threshold } : null };
}

export function createRouting({ items, writer, project, readFlows, readSettings = readFactorySettings, clock, log, decisions }: RoutingDeps) {
  for (const point of ["route", "dupe"] as const) {
    decisions?.effects.register(point, async (effect, { record, save, visitAt, operationId, run }) => {
      const current = record.itemId && await items.routeSnapshot(record.itemId);
      if (!current || !save || current.item.projectId !== record.projectId || effect.kind !== point) throw new Error("Missing routing subject.");
      const { item, revision } = current;
      if (item.flow?.awaiting?.token === operationId) return { reopenedAt: item.flow.awaiting.at };
      if (item.status === "ended" || item.status === "shipped" || item.flow?.takenOver || !routingVisitMatches(item, effect, run)
        || effect.startedRunId && (run?.status !== "closed" || run.decisionStop?.operationId !== operationId
          || run.decisionStop.decisionId !== record.id || run.decisionStop.phase !== "closed")
        || point === "dupe" && record.answer === "none"
        || (point === "route" ? item.route?.decisionId !== record.id : item.duplicate?.decisionId !== record.id || item.duplicate.review)) {
        throw new Error("Routing subject changed.");
      }
      await save(item.id, routingHold(visitAt, point, operationId), "needs", visitAt, {
        expectedRevision: revision, closeNote: "Decision undone", route: { source: "fallback", score: null, jev: null },
        ...(effect.kind === "dupe" && { duplicate: { decisionId: record.id, candidates: effect.before.candidateIds } }),
      });
      return { reopenedAt: visitAt };
    });
  }
  async function loadFlows(project: FactoryProject) {
    const view = await readFlows(project);
    if (!view.ok) throw new RoutingReadError(view.error);
    return catalog(view);
  }

  async function load(project: FactoryProject) {
    const settings = await readSettings(project.root);
    if (!settings.ok) throw new RoutingReadError(settings.error);
    const fallback = resolveDecisionPoints(settings.settings).find(({ id }) => id === "route")!.fallback!;
    return { ...await loadFlows(project), rules: settings.settings.routing.rules, fallback, repository: settings.settings.intake.github.repository,
      jev: settings.settings.jev, policy: settings.settings.decisions.route };
  }

  async function audit(receipt: RouteReceipt): Promise<RouteReceipt> {
    if (receipt.decisionId && receipt.operation.projectId && decisions) {
      const committed = (await items.pendingDecisions(receipt.operation.projectId)).find(r => r.decisionId === receipt.decisionId);
      if (committed) await decisions.record(committed);
    }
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
    let result: AskedDecision | undefined;
    const key = `${id}:${snapshot.item.visits.length}`;
    if (decisions && resolvedProject && input && !snapshot.item.flow?.awaiting?.token) {
      const rule = routeItem(routeFacts(snapshot.item, request, input.fallback, input.repository), input.rules, input.flows);
      if (rule.outcome !== "routed" && rule.code === "no-rule") {
        const { title, details, labels } = snapshot.item;
        const decision = await decisions.askDecision({ point: "route", projectId: resolvedProject.projectId, repoRoot: resolvedProject.root,
          itemId: id, key, rule: "undecided", facts: { title, body: details, labels: labels.join(", "), targets: routeChoices(input) } });
        if (decision.mode !== "off" && !decision.reused) result = decision;
      }
    }
    const at = clock();
    const receipt = await items.route(id, operation, at, async (item, revision) => {
      await admit?.();
      const current = resolvedProject && (checkUnderLock || result) ? await load(resolvedProject) : input;
      if (!current) return { outcome: { outcome: "escalated", code: "no-project", reason: "No project for this item" } };
      const { rules, flows, fallback, repository } = current;
      const outcome = routeItem(routeFacts(item, request, fallback, repository), rules, flows);
      if (result && decisions && input && item.projectId) {
        if (revision !== snapshot.revision || !stillCurrent(result, `${id}:${item.visits.length}`, "route")
          || outcome.outcome === "routed" || outcome.code !== "no-rule" || !isDeepStrictEqual(current.jev, input.jev)
          || !isDeepStrictEqual(current.policy, input.policy) || !isDeepStrictEqual(current.rules, input.rules)
          || !isDeepStrictEqual(routeChoices(input), routeChoices(current))) {
          throw new RouteMutationError("stale-item", "The item or its routing options changed.");
        }
        const target = current.routeTargets[routeChoices(current).indexOf(result.answer ?? "")];
        const decision = decisionReceipt({ point: "route", projectId: item.projectId, itemId: id, at,
          revision: revision + 1, commitSequence: revision + 1 }, result, target ? decisions.effects.describeEffect({
          kind: "route", visitId: key, afterId: result.answer!, startedRunId: null, revision: revision + 1, before: { target: null },
        }) : { kind: "none" });
        const route = metadata(result);
        if (!target) return { outcome, decision, route };
        const { workstream, block } = target;
        return { outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: `Jev chose ${target.title}` },
          stage: result.answer!.slice(workstream.length + 1), decision, route };
      }
      if (outcome.outcome !== "routed") return { outcome };
      const entry = flows.get(outcome.target.workstream);
      if (entry?.state !== "valid") throw new Error("A routed outcome must name an indexed flow.");
      const prior = item.route;
      const wait = item.flow?.awaiting;
      // The recommendation is context only. The new route has no Jev score or decision identity.
      const recommendation = request.mode === "pick-target" && wait?.kind === "route" && wait.code === "no-rule"
        && prior?.source === "fallback" && prior.decisionId === `route:${item.id}:${item.visits.length}`
        && prior.decisionId !== item.duplicate?.decisionId && prior.jev?.answer.trim() && prior.jev.score < prior.jev.threshold
        ? prior.jev : null;
      return { outcome, stage: outcome.target.block ?? entry.start,
        ...(prior && { route: { source: outcome.via === "explicit" ? "owner" as const : "rule" as const, score: null, jev: recommendation } }) };
    });
    return audit(receipt);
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
    async beforeRoute(item: WorkItem, admit: () => Promise<void>): Promise<"go" | "hold"> {
      if (item.flow?.awaiting?.code === "duplicate-suspected") return "hold";
      if (!decisions || !item.projectId || item.duplicate || item.visits.length || item.flow || item.status !== "open") return "go";
      const { id, title, details, projectId } = item;
      const root = await project(projectId);
      if (!root.ok) throw new RoutingReadError(root.error);
      const config = await readSettings(root.root);
      if (!config.ok) throw new RoutingReadError(config.error);
      if (resolvePoint("dupe", config.settings).mode === "off") return "go";
      const snapshot = await items.routeSnapshot(id);
      if (!snapshot || !isDeepStrictEqual(snapshot.item, item)) throw new RouteMutationError("stale-item", "Intake item changed.");
      const repository = item.sourceRef?.url?.match(/^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+\/?$/i)?.[1];
      const candidates = (await items.all()).filter(other => other.projectId === projectId && other.id !== id
        && other.status !== "ended" && other.status !== "shipped"
        && (!repository || (other.sourceRef?.kind === "github" && other.sourceRef.id !== item.sourceRef?.id
          && other.sourceRef.url?.toLowerCase().endsWith(`/${repository}/issues/${other.sourceRef.id}`.toLowerCase()))))
        .map(other => ({ ref: repository ? `#${other.sourceRef!.id}` : other.id, title: other.title, body: other.details }));
      const facts = { title, body: details, candidates };
      const choices = buildQuestion("dupe", { ...facts, projectId, repoRoot: root.root })?.choices;
      if (!choices) return "go";
      const key = `${id}:${item.visits.length}`;
      const result = await decisions.askDecision({ point: "dupe", key, itemId: id, projectId, repoRoot: root.root, rule: null, facts });
      if (result.mode === "off" || result.reused) return "go";
      const choice = result.answer ?? result.advice;
      const hold = result.mode === "decide" && !!choice && choice !== "none";
      const at = clock();
      const revision = snapshot.revision + 1;
      const candidateIds = choices.filter(ref => ref !== "none");
      // "none" leaves intake unchanged; there is no duplicate hold to undo.
      const audit = result.answer === "none" ? { ...result, outcome: "advised" as const, answer: null, advice: "none", by: "fallback" as const } : result;
      const decision = decisionReceipt({ point: "dupe", projectId, itemId: id, at, revision, commitSequence: revision }, audit,
        audit.by === "jev" ? decisions.effects.describeEffect({ kind: "dupe", visitId: key, afterId: choice!, startedRunId: null,
          revision, before: { candidateIds } }) : { kind: "none" });
      await items.withFlowLock(async save => {
        await admit();
        const current = await readSettings(root.root);
        if (!current.ok || !isDeepStrictEqual(current.settings.jev, config.settings.jev)
          || !isDeepStrictEqual(current.settings.decisions.dupe, config.settings.decisions.dupe)) {
          throw new RouteMutationError("stale-item", "Duplicate settings changed.");
        }
        await save(id, hold ? routingHold(at, "dupe", result.decisionId) : item.flow, hold ? "needs" : item.status, at, {
          expectedRevision: snapshot.revision, decision, duplicate: { candidates: candidateIds, decisionId: result.decisionId },
          ...(hold && { route: metadata(result) }),
        });
      });
      await decisions.record(decision);
      return hold ? "hold" : "go";
    },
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
