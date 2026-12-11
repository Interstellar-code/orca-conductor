import { ApprovalError, type ApprovalPrincipal } from "../shared/approvals";
import { step, type StepResult } from "../shared/engine";
import { roundLabel } from "../shared/gates";
import { currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import type { EngineProject } from "./engine";
import type { FactoryState } from "./factory-state";
import type { FactoryWriter, FactoryWriteEvent } from "./factory-writer";
import { startHold } from "./gates-settings";
import type { RouteSnapshot, WorkItems } from "./work-items";

type GateProject = Pick<EngineProject, "flows" | "settings" | "reload">;

interface GateServiceDeps {
  items: WorkItems;
  state: Pick<FactoryState, "isPaused">;
  writer: Pick<FactoryWriter, "recordOnce">;
  project(projectId: string): Promise<GateProject | null>;
  clock(): string;
}

interface GateVisit {
  itemId: string;
  workstream: string;
  block: string;
  visit: string;
  visitAt: string;
}

interface OwnerOperation {
  projectId: string;
  operationId: string;
  principal: ApprovalPrincipal;
}

interface SendBack extends GateVisit {
  decision: "changes";
  note: string;
}

interface Retry extends GateVisit {
  escalatedAt: string;
}

function assertVisit(item: WorkItem, { workstream, block, visit, visitAt }: GateVisit) {
  const flow = item.flow;
  const open = currentVisit(item);
  if (!flow || flow.terminal || flow.takenOver || flow.workstream !== workstream || flow.block !== block || flow.visit !== visit
    || open?.workstream !== workstream || open.stage !== block || open.at !== visitAt) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return flow;
}

type Transition = { result: StepResult; audit: FactoryWriteEvent };

export function createGateService({ items, state, writer, project, clock }: GateServiceDeps) {
  function recover() {
    return items.replayFlowEvents((key, event, at) => writer.recordOnce(key, event, at));
  }

  /** The operation comes from the authenticated owner registry, never a request payload. */
  async function transact(request: GateVisit, { projectId, operationId, principal }: OwnerOperation,
    apply: (snapshot: RouteSnapshot, current: GateProject, at: string, paused: boolean) => Transition | null) {
    if (!operationId || principal.type !== "owner" || !principal.osUser) throw new ApprovalError("GRANT_FORBIDDEN");
    const { itemId } = request;
    await recover();
    const selected = await project(projectId);
    if (!selected) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
    const updated = await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(itemId);
      if (!snapshot || snapshot.item.projectId !== projectId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      const { item, revision } = snapshot;
      const at = clock();
      const paused = await startHold(state, projectId, at) !== null;
      const current = selected.reload ? await selected.reload() : selected;
      if (!current) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
      const transition = apply(snapshot, current, at, paused);
      if (!transition) return item;
      const { result, audit } = transition;
      const events = [audit];
      if (result.state?.held) events.push({
        kind: "conductor", action: "held", actor: "conductor", text: `${itemLabel(item)} is held: the factory is paused`,
        data: { workstream: result.state.held.next.workstream, blockId: result.state.held.next.block },
      });
      for (const { operationId: _key, at: _at, ...event } of result.events) events.push(event);
      return save(itemId, result.state, result.state?.held ? "open" : result.status, at, {
        expectedRevision: revision, ...result.visit,
        events: events.map((event, ordinal) => ({ operationId: `gate:${operationId}:${ordinal}`, at,
          event: { ...event, data: { ...event.data, operationId } },
        })),
      });
    });
    await recover();
    return updated;
  }

  async function decideGate(request: SendBack, { operationId, projectId, ...owner }: OwnerOperation) {
    const { itemId, workstream, block, visit, visitAt, decision } = request;
    if (decision !== "changes") throw new ApprovalError("GRANT_FORBIDDEN");
    const note = request.note.trim();
    if (!note) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "Add a note before sending the item back.");
    return transact(request, { operationId, projectId, ...owner }, ({ item }, current, at, paused) => {
      const prior = item.flow?.gateOutcome;
      if (prior?.operationId === operationId) {
        if (prior.visit === visit && prior.decision === decision && prior.note === note
          && item.visits.some((entry) => entry.workstream === workstream && entry.stage === block && entry.at === visitAt)) return null;
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      const flow = assertVisit(item, request);
      const awaiting = flow.awaiting;
      const waiting = item.status === "needs" && awaiting?.kind === "gate" && awaiting.code === "gate-waiting" && awaiting.at === visitAt;
      const timedOut = item.status === "escalated" && awaiting?.kind === "escalation" && awaiting.code === "gate-timeout";
      if (flow.held || flow.pendingHandoff || prior?.visit === visit || (!waiting && !timedOut)) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      const loaded = current.flows[workstream];
      if (!loaded || "error" in loaded) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
      const gate = loaded.flow.blocks.find(({ id }) => id === block);
      if (gate?.kind !== "gate" || !loaded.flow.links.some(({ from, on }) => from === block && on === "changes")) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This gate has no Send back path.");
      }
      // F8 accepts its gate input against a parked gate. The timeout projection is never written.
      const parked = timedOut ? { ...flow, awaiting: { kind: "gate" as const, code: "gate-waiting" as const, reason: gate.title, at: visitAt } } : flow;
      const result = step({ ...current, itemId, projectId, at, paused }, parked,
        { type: "gate-resolved", authority: "worker", visit, operationId, decision, note });
      if (result.state?.gateOutcome?.operationId !== operationId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      return { result, audit: {
        kind: "you", action: "gate-sent-back", actor: "user", text: `You sent ${itemLabel(item)} back from ${gate.title}`,
        meta: note, data: { blockId: block },
      } };
    });
  }

  async function retry(request: Retry, operation: OwnerOperation) {
    const { itemId, block, escalatedAt } = request;
    const { projectId, operationId } = operation;
    return transact(request, operation, ({ item }, current, at, paused) => {
      const flow = assertVisit(item, request);
      if (flow.appliedRetryAuthorizationIds.includes(operationId)) return null;
      const awaiting = flow.awaiting;
      if (item.status !== "escalated" || awaiting?.kind !== "escalation" || awaiting.at !== escalatedAt
        || !awaiting.continuation || (awaiting.code !== "rework-limit" && awaiting.code !== "command-stopped")) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This escalation cannot be retried.");
      }
      const result = step({ ...current, itemId, projectId, at, paused }, flow, { type: "retry", authorizationId: operationId });
      if (!result.state?.appliedRetryAuthorizationIds.includes(operationId)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      const { round, limit } = awaiting;
      const label = round !== undefined && limit !== undefined
        ? `runs ${roundLabel(round + 1, limit).toLowerCase()}${round >= limit ? ` of ${limit}` : ""}`
        : `continues ${awaiting.continuation.target.block}`;
      return { result, audit: {
        kind: "you", action: "retried", actor: "user", text: `Retry: ${itemLabel(item)} ${label}`, meta: awaiting.reason,
        data: { blockId: block, linkId: awaiting.continuation.kind === "edge" ? awaiting.continuation.linkId : null },
      } };
    });
  }

  return { decideGate, recover, retry };
}
