import { gateRequiresApproval, gateTimedOut, stageTimedOut } from "../shared/gates";
import { isHeldForOwner, type ItemAwaiting, type ItemFlow } from "../shared/item-flow";
import { currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import type { EngineDeps, EngineProject } from "./engine";
import type { FactoryState } from "./factory-state";
import { startAllowed, type ReconcileQuiet } from "./start-hold";
import { isRoleAdmissionWaiting, roleWaitIntervals } from "./role-start-check";
import type { Store } from "./store";

export type GatePassDeps = Pick<EngineDeps, "items" | "writer" | "project" | "clock"> & {
  state: Pick<FactoryState, "isPaused">;
  reconcileQuiet?: ReconcileQuiet;
  runs?: Pick<Store, "get">;
  log?: (message: string) => void;
};

interface TimedVisit {
  projectId: string;
  flow: ItemFlow;
  visit: WorkItem["visits"][number];
  awaiting: ItemAwaiting;
  waitingGate: boolean;
}

function timedVisit(item: WorkItem): TimedVisit | undefined {
  const { projectId, flow, status } = item;
  const awaiting = flow?.awaiting;
  if (!projectId || !flow?.visit || !flow.block || !flow.workstream || !awaiting || flow.takenOver || flow.held
    || flow.pendingHandoff || flow.terminal || flow.replacement?.state === "pending" || isHeldForOwner(awaiting)) return;
  const visit = currentVisit(item);
  if (!visit || visit.workstream !== flow.workstream || visit.stage !== flow.block) return;
  const waitingGate = status === "needs" && awaiting.kind === "gate" && awaiting.code === "gate-waiting"
    && awaiting.at === visit.at && flow.gateOutcome?.visit !== flow.visit;
  if (!waitingGate && (awaiting.kind === "gate" || awaiting.kind === "escalation" || (status !== "working" && status !== "waiting"))) return;
  return { projectId, flow, visit, awaiting, waitingGate };
}

function overdueBlock(project: EngineProject, { visit, flow, waitingGate }: TimedVisit, now: number) {
  const loaded = project.flows[visit.workstream];
  const block = loaded && "flow" in loaded && loaded.flow.blocks.find(({ id }) => id === visit.stage);
  if (!block) return;
  const settings = project.settings.gates;
  const overdue = block.kind === "gate"
    ? waitingGate && gateRequiresApproval(block, settings) && gateTimedOut(block, visit.at, flow.clockFrom, now)
    : !waitingGate && stageTimedOut(settings, visit.at, flow.clockFrom, now);
  if (overdue) return block;
}

/** Runs only after the engine has recovered prepared gate decisions and Resume clock floors. */
export async function gatePass({ items, writer, project, state, reconcileQuiet, runs, clock, log }: GatePassDeps): Promise<void> {
  const projects = new Map<string, EngineProject | null>();
  let changed = false;

  async function check(item: WorkItem) {
    const before = timedVisit(item);
    if (!before) return;
    const { projectId } = before;
    if (!projects.has(projectId)) {
      projects.set(projectId, await project(projectId));
    }
    const selected = projects.get(projectId);
    if (!selected) return;
    await items.withFlowLock(async (save, lease) => {
      const current = selected.reload ? await selected.reload() : selected;
      if (!current) return;
      const at = clock();
      const now = new Date(at);
      const quietHours = current.settings.quietHours;
      if (reconcileQuiet) {
        if (!lease) throw new Error("Quiet hours need the live namespace admission lock.");
        await reconcileQuiet(projectId, now, quietHours, save, lease, false);
      }
      if (!await startAllowed({ state, quietHours }, projectId, now)) return;
      const snapshot = await items.routeSnapshot(item.id);
      if (!snapshot || snapshot.gateIntent) return;
      const fresh = timedVisit(snapshot.item);
      if (!fresh || fresh.projectId !== projectId || fresh.flow.visit !== before.flow.visit || fresh.visit.at !== before.visit.at) return;
      const { flow, visit, awaiting } = fresh;
      const effect = flow.pendingEffect;
      const launch = snapshot.launch;
      if (effect && !effect.started && launch?.effectId === effect.id && launch.visit === flow.visit
        && (launch.admissionWait || launch.admissionFence)) return;
      const runId = awaiting.runId ?? visit.runId;
      const run = runId && runs?.get(runId);
      if (runId && runs && !run) throw new Error("Stage run is unavailable for timeout evaluation.");
      if (run && (run.id !== runId || run.projectId !== projectId)) throw new Error("Stage run identity does not match its work item.");
      const floor = Math.max(Date.parse(visit.at), flow.clockFrom ? Date.parse(flow.clockFrom) : 0);
      if (run && Object.values(run.startChecks ?? {}).some(isRoleAdmissionWaiting)) return;
      const excluded = run ? roleWaitIntervals(run, floor, +now).reduce((sum, [start, end]) => sum + end - start, 0) : 0;
      const block = overdueBlock(current, fresh, +now - excluded);
      if (!block) return;
      const loaded = current.flows[visit.workstream];
      const invalid = loaded && "flow" in loaded && loaded.problems?.some(({ blockId, code }) =>
        blockId === visit.stage || (blockId === null && code === "NO_PATH_TO_END"));
      if (block.kind === "team" && !invalid && effect?.type === "start-stage" && !effect.started
        && effect.visit === flow.visit && (snapshot.launch?.effectId !== effect.id || snapshot.launch.visit !== effect.visit)) return;
      const gate = block.kind === "gate";
      const code = gate ? "gate-timeout" : "stage-time";
      const reason = gate ? `${block.title} has waited ${block.timeoutHours} hours for approval.`
        : `${block.title} has been open for more than ${current.settings.gates.escalateAfterHours} hours.`;
      await save(item.id, { ...flow, seq: flow.seq + 1, awaiting: { kind: "escalation", code, reason, at, runId } }, "escalated", at,
        { expectedRevision: snapshot.revision, events: [{ operationId: `timeout:${flow.visit}:${code}`, at, event: {
          kind: "conductor", action: "escalated", actor: "conductor", text: `Escalated ${itemLabel(snapshot.item)} to you`, meta: reason,
          runId, data: { code, reason, workstream: visit.workstream, blockId: visit.stage },
        } }] });
      changed = true;
    });
  }

  const errors: unknown[] = [];
  for (const item of await items.all()) {
    try {
      await check(item);
    } catch (error) {
      log?.(`Factory timeout check for ${item.id}: ${String(error)}`);
      errors.push(error);
    }
  }
  if (changed) {
    try {
      await items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at));
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Factory timeout pass had failures.");
}
