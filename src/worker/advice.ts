import { resolvePoint } from "../shared/jev";
import { currentVisit, type WorkItem } from "../shared/work-items";
import { cardDecisionKey, decisionReceipt, stillCurrent, type RunDecisions } from "./decision-effects";
import type { EngineProject } from "./engine";
import { modelKey } from "./fallback";
import type { createRetryModels } from "./gates";
import type { WorkItems } from "./work-items";

function pointFor(item: WorkItem, project: EngineProject) {
  const flow = item.flow;
  const wait = flow?.awaiting;
  if (!flow?.visit || flow.held || flow.takenOver || flow.terminal || !wait) return;
  if (item.status === "escalated" && wait.kind === "escalation" && ["out-of-credits", "rework-limit"].includes(wait.code)) return "stuck";
  const visit = currentVisit(item);
  if (item.status !== "needs" || wait.kind !== "gate" || wait.code !== "gate-waiting" || !flow.workstream
    || !visit || visit.at !== wait.at || visit.workstream !== flow.workstream || visit.stage !== flow.block
    || flow.gateOutcome?.visit === flow.visit || flow.pendingHandoff) return;
  const loaded = project.flows[flow.workstream];
  const gate = loaded && "flow" in loaded && loaded.flow.blocks.find(block => block.id === flow.block);
  if (!gate || gate.kind !== "gate" || gate.purpose === "release") return;
  if (gate.purpose === "plan") return project.settings.gates.planApproval ? "plan" : undefined;
  return "review";
}

export function createCardAdvice(deps: Pick<RunDecisions, "askDecision" | "record"> & {
  items: WorkItems; project(id: string): Promise<EngineProject | null | undefined>;
  retryModels: Pick<ReturnType<typeof createRetryModels>, "limitedLead" | "recommend">;
  clock(): string; log(message: string): void; live(projectId: string): Promise<boolean>;
}) {
  const busy = new Set<string>();
  let disposed = false;
  async function read(id: string) {
    const snapshot = await deps.items.routeSnapshot(id);
    const item = snapshot?.item;
    const projectId = item?.projectId;
    const wait = item?.flow?.awaiting;
    if (!snapshot || !item || !projectId || !wait || disposed) return;
    const project = await deps.project(projectId);
    const point = project && pointFor(item, project);
    if (!project || !point || resolvePoint(point, project.settings).mode === "off" || !await deps.live(projectId)) return;
    const key = cardDecisionKey(id, item.flow!.visit!, wait.at);
    if (busy.has(key)) return;
    busy.add(key);
    try {
      const retry = point === "stuck" ? await deps.retryModels.recommend(item, project, await deps.retryModels.limitedLead(item)) : null;
      const tasks = item.flow?.planImport?.tasks;
      const result = await deps.askDecision({ point, projectId, repoRoot: project.root, key, rule: null, adviceOnly: true,
        itemId: id, runId: wait.runId ?? undefined, facts: point === "stuck" ? { role: "lead", limit: wait.reason,
          retryModel: retry?.next ? modelKey(retry.next) : undefined } : { title: item.title,
          body: point === "plan" && tasks ? tasks.map(t => t.title).join("\n") : item.details, findings: wait.reason } });
      if (disposed || result.mode !== "advise" || !stillCurrent(result, key, point)) return;
      const fresh = await deps.project(projectId);
      if (!fresh || fresh.root !== project.root || pointFor(item, fresh) !== point || resolvePoint(point, fresh.settings).mode === "off"
        || !await deps.live(projectId) || disposed) return;
      const receipt = decisionReceipt({ projectId, point, itemId: id, runId: wait.runId ?? null,
        revision: snapshot.revision, commitSequence: snapshot.revision, at: deps.clock() }, result, { kind: "none" });
      if (await deps.items.saveAdvice(receipt)) await deps.record(receipt);
    } finally { busy.delete(key); }
  }
  const failed = (error: unknown) => deps.log(`Card advice: ${String(error)}`);
  let queued = false;
  function schedule() {
    if (queued || disposed) return;
    queued = true;
    void deps.items.all().then(items => {
      for (const item of items) if (item.status === "needs" || item.status === "escalated") void read(item.id).catch(failed);
    }).catch(failed).finally(() => { queued = false; });
  }
  return { read, schedule, dispose() { disposed = true; } };
}
