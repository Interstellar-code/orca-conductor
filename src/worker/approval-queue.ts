import { ApprovalError, approvalControls, digestBrief, selectApprovalCards, summarize } from "../shared/approvals";
import type { Run } from "../shared/collab";
import { isJevPoint } from "../shared/jev-points";
import type { DecisionReads } from "./decision-log";
import { comingUp } from "../shared/coming-up";
import { escalationWhy, reworkState } from "../shared/gates";
import { isCreditRetry, isHeldForOwner } from "../shared/item-flow";
import type { PlanImportProof } from "../shared/item-flow";
import { runCounts } from "../shared/run-counts";
import { teamTitle } from "../shared/team";
import type {
  ApprovalCard, ApprovalContinuation, ApprovalLink, ApprovalsQuery, ApprovalsView, EscalationReason, MemberPlanRun,
} from "../shared/views";
import { compareTimestamps, currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import type { Flow } from "../shared/workstream-flow";
import type { ApprovalJournalRecord } from "./approvals-log";
import type { EngineProject } from "./engine";
import type { EventLog } from "./event-log";
import { uiRevision } from "../shared/evidence";
import type { createUiCheck } from "./evidence";
import { leadRuntime, modelKey, NO_FREE_MODEL } from "./fallback";
import { inspectApprovalGate, type createRetryModels } from "./gates";
import { countApprovalsToday, type LeadSession, type Store } from "./store";
import type { StageBinding } from "./stage-runner";
import type { RouteSnapshot, WorkItems } from "./work-items";
import { mergeText, readWorktreeWork } from "./worktree-work";

export interface ApprovalGateVisit {
  itemId: string;
  workstream: string;
  block: string;
  visit: string;
  visitAt: string;
}

export type ReviewedGatePlan = Pick<PlanImportProof, "repo" | "canonicalPath" | "phase" | "digest" | "review">;

export type WaitingApprovalGate = ApprovalGateVisit & {
  projectId: string;
  awaitingAt: string;
  title: string;
  changes: boolean;
  continuation: ApprovalContinuation | null;
} & ({ purpose: "plan"; reviewed: ReviewedGatePlan | null } | { purpose: "release" | "review" | null; reviewed: null });

export type ApprovalGateExpectation = Pick<WaitingApprovalGate, "awaitingAt"> & (
  { purpose: "plan"; reviewed: ReviewedGatePlan | null } | { purpose: "release" | "review" | null; reviewed: null }
);

export interface ApprovalQueueScope {
  scope: ApprovalsView["scope"];
  projects: readonly { id: string; name: string; path: string }[];
  projectsByPath: ReadonlyMap<string, string | null>;
  /** Lead project IDs have already been resolved by the panel's project selector. */
  leads: readonly LeadSession[];
}

export interface ApprovalQueueDeps {
  items: Pick<WorkItems, "all" | "get" | "routeSnapshot">;
  store: Pick<Store, "allRuns">;
  events: Pick<EventLog, "list">;
  project(projectId: string): Promise<EngineProject | null>;
  targets(projectId: string): Promise<{ workstream: string; block: string | null; title: string }[]>;
  clock(): string;
  last?(): Promise<ApprovalJournalRecord | null>;
  uiCheckCards?: ReturnType<typeof createUiCheck>["uiCheckCards"];
  adviceFor?: DecisionReads["adviceFor"];
  retryModels?: Pick<ReturnType<typeof createRetryModels>, "limitedLead" | "recommend" | "select">;
}

export type ApprovalSource =
  | { card: ApprovalCard; ui: { runId: string; taskId: string }; planRoot: null }
  | { card: ApprovalCard; lead: LeadSession; planRoot: string | null }
  | { card: ApprovalCard; item: WorkItem; gate: WaitingApprovalGate | null; route: Pick<RouteSnapshot, "revision" | "visit"> | null; planRoot: string | null };

const escalationReasons: Record<EscalationReason, true> = {
  "rework-limit": true, "gate-timeout": true, "stage-time": true, "lead-never-started": true,
  "approval-missing": true, "flow-problems": true, "command-stopped": true, "handoff-capacity-cycle": true,
  "out-of-credits": true, "agent-off": true, stalled: true, "skill-missing": true, "ui-check-waiting": true,
};

function baseCard(at: string, since: string, required: Pick<ApprovalCard, "id" | "revision" | "kind" | "project" | "where" | "item" | "title" | "summary">): ApprovalCard {
  return {
    since, waitingSeconds: Math.max(0, Math.floor((Date.parse(at) - Date.parse(since)) / 1000)), ...required,
    brief: null, plan: null, continuation: null, escalation: null, decision: null, route: null, evidence: null, advice: null,
    run: null, worktreePath: null, links: [], actions: [], retryModel: null,
  };
}

function inScope({ scope }: ApprovalQueueScope, projectId: string | null) {
  return scope.allProjects || (scope.projectId !== null && scope.projectId === projectId);
}

export function approvalItemProject(item: WorkItem, { projectsByPath }: ApprovalQueueScope): string | null {
  return item.projectId ?? (item.projectPath ? projectsByPath.get(item.projectPath) : null) ?? null;
}

function projectFields(context: ApprovalQueueScope, id: string | null, path: string | null, name: string | null): ApprovalCard["project"] {
  const row = context.projects.find((project) => project.id === id);
  return { id, name: row?.name ?? name, path: row?.path ?? path };
}

function memberPlans(runs: readonly Run[], leadOf: (run: Run) => LeadSession | undefined, itemById: ReadonlyMap<string, WorkItem>): MemberPlanRun[] {
  const rows: MemberPlanRun[] = [];
  for (const run of runs) {
    if (run.status !== "active" || !run.planApproval) continue;
    const item = run.itemId ? itemById.get(run.itemId) : undefined;
    const row: MemberPlanRun = { runId: run.id, title: run.title, team: teamName(leadOf(run)),
      item: item ? { id: item.id, label: itemLabel(item) } : null, counts: { waiting: 0, sentBack: 0, approved: 0 }, plans: [] };
    for (const task of run.tasks) {
      if (!task.plan) continue;
      const { status, text, feedback, delivered } = task.plan;
      row.plans.push({ taskId: task.id, title: task.title, role: task.role, member: task.ownerTitle, status, text, verdict: feedback, delivered, updatedAt: task.updatedAt });
      row.counts[status === "pending" ? "waiting" : status === "approved" ? "approved" : "sentBack"]++;
    }
    rows.push(row);
  }
  return rows;
}

function teamName(lead: LeadSession | undefined): string | null {
  return lead ? teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined) : null;
}

/** The commit the item's worktree started from, as its first stage recorded it. Display only: the signature is not checked. */
function itemBaseline(leads: readonly LeadSession[], itemId: string): string | undefined {
  return leads.filter((lead) => lead.factory?.itemId === itemId).sort((a, b) => compareTimestamps(a.createdAt, b.createdAt))
    .map(({ factory }) => (factory as Partial<StageBinding>).baseline).find(Boolean);
}

/** Read-only projection. Actions re-resolve the source, then validate the exact visit/revision under the owning lock. */
export function createApprovalQueue(deps: ApprovalQueueDeps) {
  async function collect(context: ApprovalQueueScope, at: string, {
    cardId, runId: requestedRun, activityItems,
  }: Pick<ApprovalsQuery, "cardId" | "runId"> & { activityItems?: readonly WorkItem[] } = {}) {
    const rows: ApprovalSource[] = [];
    const problems: string[] = [];
    const runsById = new Map<string, Run>();
    const runsByLead = new Map<string, Run>();
    const recentRuns = new Map<string, Run>();
    const graphs = new Map<string, Readonly<Record<string, Flow>>>();
    if (!context.scope.allProjects && !context.scope.projectId) return { rows, problems, items: [], runs: [], graphs };
    const leadById = new Map(context.leads.map((lead) => [lead.terminalId, lead]));
    const runs = deps.store.allRuns().filter((run) => inScope(context, run.projectId ?? leadById.get(run.leadAgentId)?.projectId ?? null));
    for (const run of runs) {
      runsById.set(run.id, run);
      if (!run.itemId) continue;
      const prior = runsByLead.get(run.leadAgentId);
      if (!prior || compareTimestamps(run.createdAt, prior.createdAt) > 0) runsByLead.set(run.leadAgentId, run);
      const previous = recentRuns.get(run.itemId);
      if (!previous || compareTimestamps(run.createdAt, previous.createdAt) > 0) recentRuns.set(run.itemId, run);
    }
    for (const lead of requestedRun || activityItems ? [] : context.leads) {
      const id = `brief:${lead.terminalId}`;
      if (cardId !== undefined && cardId !== id) continue;
      const pending = lead.brief;
      if (!pending || pending.confirmedBy || lead.endedAt || lead.factory || !inScope(context, lead.projectId)) continue;
      const team = teamName(lead);
      const card = baseCard(at, pending.at, { id, revision: digestBrief(pending), kind: "brief", project: projectFields(context, lead.projectId, lead.path, lead.projectName),
        where: { workstream: null, stage: null, text: team ? `ad-hoc run · ${team}` : "ad-hoc run" }, item: null,
        title: pending.brief.title, summary: pending.brief.goal });
      card.brief = { goal: pending.brief.goal, acceptance: pending.brief.acceptance.length, roles: pending.roles, tasks: pending.tasks?.length ?? 0 };
      if (pending.plan) card.plan = { path: pending.plan.path, digest: pending.plan.digest, phase: pending.plan.phase, review: pending.plan.review };
      Object.assign(card, approvalControls("brief", null, { links: ["lead"] }));
      rows.push({ card, lead, planRoot: lead.path });
    }
    const projects = new Map<string, Promise<EngineProject | null>>();
    function projectOf(id: string | null) {
      if (id === null) return null;
      let pending = projects.get(id);
      if (!pending) {
        pending = deps.project(id).then((project) => {
          if (project) graphs.set(id, Object.fromEntries(Object.entries(project.flows).flatMap(([name, entry]) => "flow" in entry ? [[name, entry.flow]] : [])));
          return project;
        }).catch((error) => { problems.push(`Project ${id}: ${String(error)}`); return null; });
        projects.set(id, pending);
      }
      return pending;
    }
    const requestedItem = requestedRun ? runsById.get(requestedRun)?.itemId : undefined;
    const items = (activityItems ?? (requestedRun
      ? requestedItem ? [await deps.items.get(requestedItem).catch((error) => { problems.push(`Work item: ${String(error)}`); return null; })] : []
      : await deps.items.all().catch((error) => { problems.push(`Work items: ${String(error)}`); return []; })))
      .filter((item): item is WorkItem => !!item && inScope(context, approvalItemProject(item, context)));
    const sources = new Map<string, Awaited<ReturnType<NonNullable<ApprovalQueueDeps["uiCheckCards"]>>>>();
    for (const run of runs) {
      if (run.status !== "active" || run.stop || requestedRun && requestedRun !== run.id) continue;
      const lead = leadById.get(run.leadAgentId);
      const projectId = run.projectId ?? lead?.projectId;
      if (!projectId) continue;
      const item = run.itemId ? items.find(entry => entry.id === run.itemId) : undefined;
      if ((activityItems && !item) || (run.itemId && (!item || item.flow?.takenOver || currentVisit(item)?.runId !== run.id
        || approvalItemProject(item, context) !== projectId))) continue;
      for (const task of run.tasks) {
        const hold = task.uiCheck;
        if (task.uiRetiring || hold?.state !== "waiting") continue;
        const escalated = hold.effective === "escalate";
        if (!escalated && hold.effective !== "send-to-owner") continue;
        const awaiting = item?.flow?.awaiting;
        if (escalated && item && (awaiting?.kind !== "escalation" || awaiting.code !== "ui-check-waiting" || awaiting.runId !== run.id)) continue;
        const kind = escalated ? "escalation" : "ui-check";
        const id = `${kind}:${run.id}:${task.id}:${hold.check}`;
        if (cardId !== undefined && cardId !== id) continue;
        if (!escalated && !sources.has(projectId) && deps.uiCheckCards) {
          sources.set(projectId, await deps.uiCheckCards(projectId).catch(error => {
            problems.push(`UI checks for ${projectId}: ${String(error)}`);
            return [];
          }));
        }
        const source = sources.get(projectId)?.find(entry => entry.id === id);
        if (!escalated && !source) continue;
        const workstream = item?.flow?.workstream ?? null;
        const stage = item?.flow?.block ?? null;
        const card = baseCard(at, hold.since, { id, kind, revision: source?.revision ?? uiRevision(run.id, task.id, hold),
          item: item ? { id: item.id, label: itemLabel(item), title: item.title } : null,
          project: projectFields(context, projectId, item?.projectPath ?? lead?.path ?? null, lead?.projectName ?? null),
          where: { workstream, stage, text: escalated ? (workstream ? `${workstream} › ${stage}` : run.title)
            : `${workstream ?? "One-off run"} · ${hold.role}` },
          title: `${task.id} · ${task.title}`, summary: source?.summary ?? `${hold.role} finished ${task.id}. Its UI check needs a decision.` });
        card.evidence = source?.evidence ?? null;
        if (deps.adviceFor) {
          card.advice = await deps.adviceFor(projectId, { runId: run.id, taskId: task.id, check: hold.check, itemId: item?.id }, "uicheck")
            .catch(error => { problems.push(`Decision advice: ${String(error)}`); return null; });
        }
        card.run = { id: run.id, leadAgentId: run.leadAgentId, team: teamName(lead), round: run.round, rounds: run.rounds, progress: runCounts(run).tasks };
        card.worktreePath = item?.flow?.workspacePath ?? lead?.path ?? null;
        if (escalated) card.escalation = { reason: "ui-check-waiting", round: run.round, retry: null, lastFinding: null };
        Object.assign(card, approvalControls(kind, card.escalation?.reason ?? null, { links: item ? ["run", "run-report", "item"] : ["run", "run-report"] }));
        rows.push({ card, ui: { runId: run.id, taskId: task.id }, planRoot: null });
      }
    }
    for (let item of items) {
      if (cardId !== undefined && !cardId.startsWith(`gate:${item.id}:`) && !cardId.startsWith(`escalation:${item.id}:`)
        && !cardId.startsWith(`held:${item.id}:`) && !cardId.startsWith(`decision:${item.id}:`) && !cardId.startsWith(`route:${item.id}:`)) continue;
      if (!item.flow || item.flow.takenOver || item.status === "shipped" || item.status === "ended") continue;
      try {
        const projectId = approvalItemProject(item, context);
        let route: Pick<RouteSnapshot, "revision" | "visit"> | null = null;
        if (item.flow.awaiting?.kind === "route") {
          const snapshot = await deps.items.routeSnapshot(item.id);
          if (!snapshot?.item.flow || snapshot.item.flow.awaiting?.kind !== "route"
            || snapshot.item.flow.takenOver || snapshot.item.status === "shipped" || snapshot.item.status === "ended"
            || approvalItemProject(snapshot.item, context) !== projectId) continue;
          item = snapshot.item;
          route = { revision: snapshot.revision, visit: snapshot.visit };
        }
        const project = await projectOf(projectId);
        const flow = item.flow!;
        const awaiting = flow.awaiting;
        if (!awaiting || awaiting.code === "ui-check-waiting") continue;
        const visit = currentVisit(item);
        const gateWait = awaiting.kind === "gate" || awaiting.code === "gate-timeout";
        const gate = gateWait && project && projectId ? inspectApprovalGate(item, projectId, project) : null;
        if (gateWait && !gate) { problems.push(`${itemLabel(item)}: waiting gate or its flow could not be resolved.`); continue; }
        const reason = awaiting.kind === "escalation" && Object.hasOwn(escalationReasons, awaiting.code) ? awaiting.code as EscalationReason : null;
        const loaded = flow.workstream ? project?.flows[flow.workstream] : undefined;
        const graph = loaded && "flow" in loaded ? loaded.flow : null;
        const block = graph?.blocks.find(({ id }) => id === flow.block);
        const held = item.status === "waiting" && isHeldForOwner(awaiting);
        const kind = held ? "held" : awaiting.code === "decision-held" ? null
          : awaiting.kind === "escalation" ? "escalation" : gate ? gate.purpose === "plan" ? "plan-gate" : gate.purpose === "release" ? "release-gate" : "generic-gate"
          : awaiting.kind === "decision" && awaiting.code === "decision-sent-to-you" ? "decision" : awaiting.kind === "route" ? "route" : null;
        if (!kind) continue;
        const since = gate && !reason ? gate.visitAt : awaiting.at;
        const id = gate && !reason ? `gate:${item.id}:${gate.block}:${gate.visitAt}` : `${kind}:${item.id}:${since}`;
        if (cardId !== undefined && cardId !== id) continue;
        const workstream = graph?.name ?? flow.workstream;
        const stage = block?.title ?? flow.block;
        const shownItem = { id: item.id, label: itemLabel(item), title: item.title };
        const target = awaiting.continuation?.target ?? (flow.workstream && flow.block ? { workstream: flow.workstream, block: flow.block } : null);
        const targetFlow = target && project?.flows[target.workstream];
        const targetBlock = targetFlow && "flow" in targetFlow ? targetFlow.flow.blocks.find(({ id }) => id === target?.block) : undefined;
        const credit = isCreditRetry(awaiting);
        const limited = credit || (awaiting.code === "lead-never-started" && flow.replacement?.state === "failed");
        const limitLead = limited ? await deps.retryModels?.limitedLead(item) : undefined;
        const runId = awaiting.runId ?? visit?.runId;
        const run = limited ? limitLead && runsByLead.get(limitLead.terminalId)
          : (runId ? runsById.get(runId) : undefined) ?? recentRuns.get(item.id);
        // A timed-out gate is still the gate the owner has been waiting on: its age counts from the gate visit,
        // not from the timeout. The escalation time stays the card identity and is shown as its own field (#141).
        const waitingFrom = gate && reason ? gate.visitAt : since;
        const card = baseCard(at, waitingFrom, { id, kind, item: shownItem, title: `${shownItem.label} ${item.title}`,
          revision: gate?.purpose === "plan" ? digestBrief({ visit: gate.visit, awaitingAt: gate.awaitingAt, reviewed: gate.reviewed }) : gate && !reason ? gate.visit : since,
          project: projectFields(context, projectId, item.projectPath, item.projectName),
          where: { workstream, stage, text: workstream ? `${workstream}${stage ? ` › ${stage}` : ""}` : "Intake" },
          summary: escalationWhy(awaiting, targetBlock?.title) || visit?.note || item.title });
        if (run) card.run = { id: run.id, leadAgentId: run.leadAgentId, team: teamName(leadById.get(run.leadAgentId)), round: run.round, rounds: run.rounds, progress: runCounts(run).tasks };
        if (waitingFrom !== since) card.escalatedAt = since;
        card.worktreePath = flow.workspacePath ?? item.workspacePath ?? null;
        card.continuation = gate?.continuation ?? null;
        if (gate?.reviewed) card.plan = { path: gate.reviewed.canonicalPath, digest: gate.reviewed.digest, phase: gate.reviewed.phase, review: gate.reviewed.review };
        const release = gate?.purpose === "release" && card.worktreePath
          ? await readWorktreeWork(card.worktreePath, itemBaseline(context.leads, item.id)) : undefined;
        if (release !== undefined && !release?.uncommitted.length) card.summary = `${card.summary} ${mergeText(release)}`.trim();
        if (reason) {
          const edge = awaiting.continuation?.kind === "edge" ? awaiting.continuation : null;
          const origin = edge && project?.flows[edge.source.workstream];
          const linkLimit = origin && "flow" in origin ? origin.flow.links.find(({ id }) => id === edge?.linkId)?.max : undefined;
          card.escalation = { reason, round: awaiting.round ?? run?.reworkRound ?? 1,
            ...(reason === "flow-problems" && flow.workstream ? { workstreamId: flow.workstream } : {}),
            retry: target && project && (reason === "rework-limit" || reason === "command-stopped")
              ? reworkState(flow, target, project.settings.gates, targetBlock?.kind === "team" ? targetBlock.reworkMax : undefined, linkLimit) : null,
            lastFinding: flow.lastResult?.failure ?? flow.lastResult?.note ?? null };
          if (reason === "rework-limit" && awaiting.continuation && project && deps.retryModels) {
            const lead = run && leadById.get(run.leadAgentId);
            const runtime = lead && leadRuntime(lead);
            if (runtime?.model) {
              const key = modelKey(runtime);
              try {
                const predecessor = await deps.retryModels.limitedLead(item);
                await deps.retryModels.select(key, item, project, predecessor);
                card.retryModel = key;
              } catch (error) {
                if (!(error instanceof ApprovalError) || error.code !== "APPROVAL_SCOPE_MISMATCH") {
                  problems.push(`${shownItem.label}: Could not check the retry model: ${String(error)}`);
                }
              }
            }
          }
        }
        if (kind === "decision" && block?.kind === "decision") card.decision = { point: awaiting.point ?? block.point ?? null, question: block.question };
        // A team exit or a check command can also wait for the owner's yes or no; the engine settles both (#327).
        else if (kind === "decision" && (block?.kind === "team" || (block?.kind === "command" && block.mode === "check"))) {
          card.decision = { point: awaiting.point ?? null, question: `Did ${block.title} pass? ${awaiting.reason}`.trim() };
        }
        if (route) {
          card.revision = digestBrief({ since, ...route });
          card.route = { code: awaiting.code, choices: projectId ? (await deps.targets(projectId)).map(({ workstream, block, title }) => ({ workstream, block, label: title })) : [] };
        }
        const links: ApprovalLink["kind"][] = ["item"];
        if (card.plan) links.push("plan");
        if (card.run) links.push("run", "run-report");
        Object.assign(card, approvalControls(kind, reason, { links, changes: gate?.changes }));
        if (credit && deps.retryModels) {
          const recommendation = project ? await deps.retryModels.recommend(item, project, limitLead) : null;
          card.retryModel = recommendation?.next ? modelKey(recommendation.next) : null;
          if (recommendation?.noneFree) {
            // Nothing to retry on: the card says why instead of showing a button that cannot work.
            card.actions = card.actions.filter(({ name }) => name !== "retry");
            card.summary = `${card.summary.replace(NO_FREE_MODEL, "").trim()} ${recommendation.why}`.trim();
          } else if (!card.retryModel) card.actions = card.actions.map((action) => action.name === "retry"
            ? { ...action, enabled: false, why: recommendation?.why ?? "The project's retry models are unavailable." } : action);
        }
        if ((gate?.purpose === "plan" && !gate.reviewed) || !item.projectId || (kind === "decision" && !card.decision)
          || (kind === "route" && !card.route?.choices.length)) {
          card.actions = card.actions.map((action) => action.name === "send-back" && item.projectId ? action : {
            ...action, enabled: false, why: gate?.purpose === "plan" && !gate.reviewed ? "The Plan visit has no reviewed provenance." : "The action target could not be resolved.",
          });
        }
        if (release?.uncommitted.length) card.actions = card.actions.map((action) => action.name === "approve"
          ? { ...action, enabled: false, why: mergeText(release) } : action);
        const point = gate ? gate.purpose === "plan" ? "plan" : gate.purpose === "release" ? null : "review"
          : card.decision?.point ?? awaiting.point ?? (kind === "route" ? "route"
            : credit || awaiting.code === "rework-limit" ? "stuck" : null);
        if (projectId && deps.adviceFor && isJevPoint(point) && point !== "uicheck") {
          card.advice = await deps.adviceFor(projectId, { itemId: item.id }, point)
            .catch(error => { problems.push(`Decision advice: ${String(error)}`); return null; });
        }
        rows.push({ card, item, gate, route, planRoot: card.worktreePath ?? project?.root ?? null });
      } catch (error) {
        problems.push(`${itemLabel(item)}: ${String(error)}`);
      }
    }
    return { rows, problems, items, runs, graphs };
  }

  return {
    async read(context: ApprovalQueueScope, query: ApprovalsQuery = {}): Promise<ApprovalsView> {
      const at = deps.clock();
      const { scope } = context;
      const data = await collect(context, at, { runId: query.runId });
      const cards = data.rows.map(({ card }) => card).filter((card) => !query.runId || card.run?.id === query.runId);
      const leads = new Map(context.leads.map((lead) => [lead.terminalId, lead]));
      const leadOf = (run: Run) => leads.get(run.leadAgentId);
      const runs = query.runId ? data.runs.filter(({ id }) => id === query.runId) : data.runs;
      const plans = memberPlans(runs, leadOf, new Map(data.items.map((item) => [item.id, item])));
      const eventScope = query.runId ? null : scope.allProjects ? { allProjects: true as const } : scope.projectId ? { projectId: scope.projectId } : null;
      const [approved, last] = await Promise.all([
        eventScope ? countApprovalsToday(deps.events, eventScope, new Date(at)).catch((error) => { data.problems.push(`Approval events: ${String(error)}`); return { byYou: 0, byLeads: 0 }; }) : { byYou: 0, byLeads: 0 },
        eventScope ? deps.last?.().catch((error) => { data.problems.push(`Last action: ${String(error)}`); return null; }) : null,
      ]);
      const limit = Math.min(200, Math.max(0, query.comingUpLimit ?? 5));
      const upcoming = query.runId ? { entries: [], total: 0 } : comingUp(data.items,
        item => data.graphs.get(approvalItemProject(item, context) ?? ""),
        runs.map(run => ({ run, team: teamName(leadOf(run)) })), limit);
      if (!query.runId) for (const run of runs) {
        if (run.status !== "active" || run.stop) continue;
        for (const task of run.tasks) {
          if (task.state !== "doing" || !task.uiAssignment || task.uiRetiring) continue;
          const item = data.items.find(row => row.id === run.itemId);
          upcoming.total++;
          if (limit > 0) upcoming.entries.unshift({ gateKind: "ui-check", gate: "UI check", after: task.title, uncertain: false, hops: 1,
            item: item ? { id: item.id, label: itemLabel(item), title: item.title } : { id: run.id, label: run.id, title: run.title },
            run: { id: run.id, team: teamName(leadOf(run)), progress: runCounts(run).tasks } });
        }
      }
      return { scope, at, filter: query.filter ?? "all", cards: selectApprovalCards(cards, query), counts: summarize(cards, plans, approved),
        last: last && inScope(context, last.projectId) ? last.last : null,
        comingUp: { entries: upcoming.entries.slice(0, limit), total: upcoming.total },
        memberPlans: plans, problems: data.problems };
    },
    async activityCards(context: ApprovalQueueScope, items: readonly WorkItem[]) {
      const { rows } = await collect(context, deps.clock(), { activityItems: items });
      return new Map(rows.flatMap(({ card }) => card.item ? [[card.item.id, card.id] as const] : []));
    },
    async resolve(context: ApprovalQueueScope, cardId: string): Promise<ApprovalSource | null> {
      const data = await collect(context, deps.clock(), { cardId });
      return data.rows.find(({ card }) => card.id === cardId) ?? null;
    },
  };
}
