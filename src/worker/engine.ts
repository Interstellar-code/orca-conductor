import { compareAdmissions, step, type Effect, type EngineInput, type FlowSet, type StepResult } from "../shared/engine";
import type { PendingEngineEffect } from "../shared/item-flow";
import { compareTimestamps, type WorkItem } from "../shared/work-items";
import { CommandRefused } from "./commands";
import type { FactoryState } from "./factory-state";
import type { FactoryWriter } from "./factory-writer";
import type { EngineRouteEntry, FlowCommit, FlowLaunch, FlowSave, WorkItems } from "./work-items";

export type LaunchReceipt = NonNullable<FlowLaunch["receipt"]>;

type LaunchEffect = Extract<Effect, { type: "start-stage" | "run-command" }>;
export type EngineProject = Pick<FlowSet, "flows" | "settings"> & { root: string };
export interface LaunchRequest {
  item: WorkItem;
  effect: LaunchEffect;
  project: EngineProject;
  admittedAt: string;
}

export type LaunchLookup = { status: "accepted"; receipt: LaunchReceipt } | { status: "not-accepted" | "indeterminate" };
export interface EngineDeps {
  items: WorkItems;
  state: Pick<FactoryState, "isPaused" | "beginResume" | "finishResume">;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  project: (projectId: string) => Promise<EngineProject | null>;
  routing?: { drain(): Promise<void> };
  start?: (request: LaunchRequest) => Promise<LaunchReceipt>;
  lookup?: (request: LaunchRequest) => Promise<LaunchLookup>;
  observe?: (item: WorkItem, project: EngineProject, launch: FlowLaunch | undefined) => Promise<EngineInput | null>;
}

function launchEffect(effect: PendingEngineEffect | null | undefined): effect is LaunchEffect {
  return effect?.type === "start-stage" || effect?.type === "run-command";
}

function entryBlock(project: EngineProject, entry: EngineRouteEntry): string | null {
  const visit = entry.item.visits[entry.identity.ordinal];
  if (!visit || visit.leftAt || visit.workstream !== entry.target.workstream) return null;
  const loaded = project.flows[entry.target.workstream];
  // When the flow cannot load, step may report that error, but cannot start any host work.
  const block = entry.target.block ?? (loaded && "flow" in loaded ? loaded.flow.blocks.find(({ kind }) => kind === "start")?.id : visit.stage);
  return visit.stage === block ? block ?? null : null;
}

/** Namespace writes serialize item/visit transitions; host effects and audit mirrors never run under that lock. */
export function createEngine({ items, state, writer, project, routing, start, lookup, observe, clock }: EngineDeps) {
  const listeners = new Map<string, () => void | Promise<void>>();
  let mirroring: Promise<void> | undefined;
  let ticking: Promise<void> | undefined;
  const inFlight = new Set<string>();

  function mirror() {
    return mirroring ??= items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at)).finally(() => { mirroring = undefined; });
  }

  async function commitStep(save: FlowSave,
    item: WorkItem, revision: number, at: string, result: StepResult, extra?: Pick<FlowCommit, "launch" | "attachRunId">) {
    const events = result.events.map(({ operationId, at, ...event }) => ({ operationId, at, event }));
    return save(item.id, result.state, result.status, at, { expectedRevision: revision, ...result.visit, events, ...extra });
  }

  async function transition(id: string, selected: EngineProject, input: EngineInput, resumeId?: string): Promise<WorkItem | undefined> {
    return items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(id);
      if (!snapshot?.item.projectId) return;
      const { item, revision } = snapshot;
      const projectId = item.projectId!;
      if (item.status === "ended" || item.status === "shipped") return item;
      const pause = await state.isPaused(projectId);
      if (resumeId && pause.resume?.operationId !== resumeId) return item;
      if (pause.resume && !resumeId && (input.type === "gate-resolved" || input.type === "retry" || input.type === "returned")) return item;
      const admission = input.type === "enter" || input.type === "handoff-admitted" || input.type === "returned";
      if ((admission && pause.paused) || (input.type === "resume" && pause.paused && !resumeId)) return item;
      const at = input.at ?? clock();
      const related = admission || input.type === "resume" ? await items.all() : undefined;
      const queued: { workstream: string; itemId: string; at: string }[] = [];
      if (admission || resumeId) {
        const entries = await items.engineRouteEntries(projectId);
        if (input.type === "enter") {
          const entry = entries.find(({ item }) => item.id === id);
          if (!entry || entry.operationId !== input.receiptId || entry.target.workstream !== input.workstream
            || entryBlock(selected, entry) !== input.block || entry.item.visits[entry.identity.ordinal]?.at !== input.at) return item;
        }
        for (const entry of entries) if (entryBlock(selected, entry)) {
          queued.push({ workstream: entry.target.workstream, itemId: entry.item.id, at: entry.item.visits[entry.identity.ordinal]!.at });
        }
      }
      if ((input.type === "stage-closed" || input.type === "command-result") && !item.flow?.pendingEffect?.started) return item;
      // While Resume is recorded, in-flight operations may finish, but no host effect may reserve.
      // Their new held target/clock is prepared at the same floor as the explicit reconciliation.
      const context: FlowSet = { ...selected, itemId: id, projectId, at, paused: pause.paused && !pause.resume,
        previousSeq: revision, workspacePath: item.workspacePath, items: related, queued };
      const result = step(context, item.flow, input);
      const floor = pause.resume?.startedAt;
      if (floor && result.state && !result.state.takenOver && (resumeId || result.state !== item.flow)
        && (!result.state.clockFrom || compareTimestamps(result.state.clockFrom, floor) < 0)) {
        result.state = { ...result.state, clockFrom: floor };
      }
      if (result.state === item.flow && !result.events.length && !result.visit) return item;
      return commitStep(save, item, revision, at, result, input.type === "stage-closed" ? { attachRunId: input.runId } : undefined);
    });
  }

  async function handle(id: string, input: EngineInput) {
    if (input.type === "stage-started" || input.type === "command-started") throw new Error("Launch acknowledgments must come from an engine reservation.");
    await mirror();
    const item = await items.get(id);
    const selected = item?.projectId ? await project(item.projectId) : null;
    if (!selected) return item;
    const updated = await transition(id, selected, input);
    await mirror();
    return updated;
  }

  async function applyLaunch(id: string, selected: EngineProject, recoverOnly = false) {
    if (!start || inFlight.has(id)) return;
    inFlight.add(id);
    try {
      const reservation = await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(id);
        if (!snapshot?.item.projectId || !snapshot.item.flow) return;
        const { item, revision, launch } = snapshot;
        const flow = item.flow!;
        const effect = flow.pendingEffect;
        if (item.status === "shipped" || item.status === "ended" || flow.takenOver || flow.held || flow.pendingHandoff
          || !launchEffect(effect) || effect.started || flow.visit !== effect.visit) return;
        if (launch?.effectId === effect.id && launch.visit === effect.visit) {
          return { item, effect, project: selected, admittedAt: launch.at, recovering: true };
        }
        if (recoverOnly || (await state.isPaused(item.projectId!)).paused) return;
        const at = clock();
        await save(id, flow, item.status, at, { expectedRevision: revision, launch: { effectId: effect.id, visit: effect.visit, at } });
        return { item, effect, project: selected, admittedAt: at, recovering: false };
      });
      if (!reservation) return;
      const { effect } = reservation;
      const known = reservation.recovering ? await lookup?.(reservation) ?? { status: "indeterminate" as const } : { status: "not-accepted" as const };
      let receipt: LaunchReceipt | undefined;
      let refusal: string | undefined;
      if (known.status === "accepted") receipt = known.receipt;
      else if (known.status === "indeterminate") {
        refusal = `Orca launch acceptance is indeterminate for ${effect.type === "start-stage" ? "this stage" : "this command"}; no second launch was attempted.`;
      } else {
        try {
          receipt = await start(reservation);
        } catch (error) {
          if (!(error instanceof CommandRefused)) throw error; // may already have reached the host
          refusal = error.message;
        }
      }
      await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(id);
        const current = snapshot?.item.flow;
        if (!snapshot || !current || current.takenOver || current.visit !== effect.visit || current.pendingEffect?.id !== effect.id
          || current.pendingEffect?.started || snapshot.launch?.effectId !== effect.id || snapshot.launch.visit !== effect.visit) return;
        const { item, revision, launch } = snapshot;
        const at = clock();
        if (receipt && (receipt.kind === "stage") === (effect.type === "start-stage")) {
          const input = receipt.kind === "stage" ? { type: "stage-started" as const, runId: receipt.runId } : { type: "command-started" as const };
          const result = step({ ...selected, itemId: id, projectId: item.projectId, at }, current, { ...input, effectId: effect.id, visit: effect.visit });
          if (!result.state || result.state === current) return;
          if (receipt.kind === "stage") result.state.workspacePath = receipt.workspacePath;
          else for (const event of result.events) if (event.kind === "command" && event.action === "started") {
            event.data = { ...event.data, line: receipt.handle.line };
          }
          await commitStep(save, item, revision, at, result, { launch: { ...launch, receipt },
            ...(receipt.kind === "stage" && receipt.runId ? { attachRunId: receipt.runId } : {}) });
        } else {
          const reason = refusal ?? "Orca returned a launch receipt for a different effect type.";
          const code = effect.type === "start-stage" ? "lead-never-started" : "flow-problems";
          const seq = current.seq + 1;
          await save(id, { ...current, seq, pendingEffect: null, awaiting: { kind: "escalation", code, reason, at } }, "escalated", at,
            { expectedRevision: revision, events: [{ operationId: `engine:${id}:${seq}:0`, at,
              event: { kind: "conductor", action: "escalated", actor: "conductor", text: reason, data: { code, reason, blockId: current.block } } }] });
        }
      });
      await mirror();
    } finally {
      inFlight.delete(id);
    }
  }

  async function resume(projectId: string, operationId: string) {
    await mirror();
    const begun = await state.beginResume(projectId, operationId, clock());
    if (!begun.ok || begun.state?.resume?.operationId !== operationId) return begun;
    const selected = await project(projectId);
    if (!selected) throw new Error("Project is unavailable; its factory remains paused.");
    for (const item of await items.all()) if (item.projectId === projectId && item.flow && !item.flow.takenOver) {
      await transition(item.id, selected, { type: "resume" }, operationId);
    }
    await mirror();
    return state.finishResume(projectId, operationId, clock());
  }

  async function sweep() {
    await mirror();
    await routing?.drain();
    const all = await items.all();
    const projects = new Map<string, EngineProject | null>();
    for (const { projectId } of all) if (projectId && !projects.has(projectId)) projects.set(projectId, await project(projectId));
    const errors: unknown[] = [];
    async function attempt(action: () => Promise<void>): Promise<boolean> {
      try {
        await action();
        return true;
      } catch (error) {
        errors.push(error);
        return false;
      }
    }
    const interrupted = new Set<string>();
    for (const { id, projectId, flow } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!selected || !launchEffect(flow?.pendingEffect) || flow.pendingEffect.started) continue;
      if (!await attempt(() => applyLaunch(id, selected, true))) interrupted.add(id);
    }
    // Recover durable admissions before selecting new ones, then observe their current results.
    for (const { id, projectId, flow, status } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!selected || !flow || flow.takenOver || status === "ended" || status === "shipped" || interrupted.has(id)) continue;
      await attempt(async () => {
        await mirror();
        if (launchEffect(flow.pendingEffect)) await applyLaunch(id, selected);
        if (!observe) return;
        const snapshot = await items.routeSnapshot(id);
        if (!snapshot) return;
        const signal = await observe(snapshot.item, selected, snapshot.launch);
        if (!signal) return;
        await transition(id, selected, signal);
        await mirror();
        await applyLaunch(id, selected);
      });
    }
    for (const [projectId, selected] of projects) {
      if (!selected) continue;
      const pause = await state.isPaused(projectId);
      if (pause.resume) {
        await attempt(async () => { await resume(projectId, pause.resume!.operationId); });
        continue;
      }
      if (pause.paused) continue;
      const contenders: { id: string; at: string; input: EngineInput }[] = [];
      for (const { id, projectId: owner, flow } of all) if (owner === projectId && flow && !flow.takenOver) {
        const handoff = flow.pendingHandoff;
        if (handoff && flow.visit) contenders.push({ id, at: handoff.at, input: { type: "handoff-admitted", visit: flow.visit, linkId: handoff.linkId } });
      }
      for (const entry of await items.engineRouteEntries(projectId)) {
        const block = entryBlock(selected, entry);
        if (!block) continue;
        const at = entry.item.visits[entry.identity.ordinal]!.at;
        contenders.push({ id: entry.item.id, at, input: { type: "enter", receiptId: entry.operationId, workstream: entry.target.workstream, block, at } });
      }
      contenders.sort((a, b) => compareAdmissions({ at: a.at, itemId: a.id }, { at: b.at, itemId: b.id }));
      for (const { id, input } of contenders) await attempt(async () => {
        await mirror();
        await transition(id, selected, input);
        await mirror();
        await applyLaunch(id, selected);
      });
    }
    await mirror();
    for (const listener of listeners.values()) await attempt(async () => { await listener(); });
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Workstream tick had failures.");
  }

  return {
    handle, resume,
    tick: () => ticking ??= sweep().finally(() => { ticking = undefined; }),
    onTick(name: string, listener: () => void | Promise<void>) {
      listeners.set(name, listener);
      return () => { if (listeners.get(name) === listener) listeners.delete(name); };
    },
  };
}
