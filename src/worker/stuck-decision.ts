import { addPost, canResumeMember, markMemberLimit, memberOf, type ModelRef, type Run, type SwapRecord } from "../shared/collab";
import type { AppendFactoryEventInput } from "../shared/work-items";
import type { FactorySettings } from "../shared/factory-settings";
import { resolvePoint } from "../shared/jev";
import type { MemberLimitsDeps } from "./collab";
import { decisionReceipt, stillCurrent, withRunDecision, type RunDecisions } from "./decision-effects";
import { leadRuntime, modelKey, resolveFallback } from "./fallback";
import type { LimitHit } from "./limits";
import { verifyStageBinding } from "./stage-runner";
import type { Store } from "./store";
import type { WorkItems } from "./work-items";

interface LimitContext {
  roleFallbackOf(run: Run, name: string): { agent: string; model: string } | undefined;
  triedFallbacks(run: Run, agentId: string): string[];
  sessionId?: string | null;
}
export type StuckDecision = (runId: string | null, hit: LimitHit, limits: MemberLimitsDeps, context: LimitContext) => Promise<boolean>;

function eligible(input: Parameters<typeof resolveFallback>[0]) {
  const choices: ModelRef[] = [];
  let pick = resolveFallback(input);
  while (pick.ok) {
    choices.push(pick.next);
    pick = resolveFallback({ ...input, tried: pick.tried });
  }
  return choices;
}

export function linkSwapEvent(store: Store, event: AppendFactoryEventInput): AppendFactoryEventInput {
  if (event.action !== "member-swapped" || !event.runId || !event.data) return event;
  const data = event.data;
  const run = store.get(event.runId);
  const matches = run?.projectId === event.projectId && run?.swaps?.filter(s => s.decisionId && s.to && s.toAgentId
    && s.fromAgentId === data.fromAgentId && s.toAgentId === data.toAgentId && modelKey(s.to) === data.to
    && modelKey(s.from) === data.from && s.from.selectedFallback === data.to);
  return matches && matches.length === 1 ? { ...event, data: { ...data, decisionId: matches[0].decisionId! } } : event;
}

export function createStuckDecision(deps: RunDecisions & {
  store: Store; items: WorkItems; now(): number; live(projectId: string): Promise<boolean>;
  settings(projectId: string): Promise<{ root: string; settings: FactorySettings }>;
}): StuckDecision {
  const { store, items } = deps;
  deps.effects.register("stuck", async (effect, { record, save, visitAt }) => {
    if (effect.kind !== "stuck") throw new Error("Missing limit decision.");
    if (record.itemId && effect.before.role === "lead" && record.answer !== "wait") {
      const snapshot = await items.routeSnapshot(record.itemId);
      const flow = snapshot?.item.flow;
      if (!snapshot || !flow || !save || flow.visit !== effect.visitId || flow.takenOver) throw new Error("Limit visit changed.");
      if (flow.awaiting?.token === record.id) return { reopenedAt: flow.awaiting.at };
      if (flow.replacement?.decisionId !== record.id) throw new Error("Replacement already released.");
      const { replacement, ...rest } = flow;
      await save(record.itemId, { ...rest, pendingEffect: null, seq: flow.seq + 1, awaiting: { kind: "escalation",
        code: "out-of-credits", reason: "Limit decision undone. Choose a replacement.", token: record.id, at: visitAt,
        runId: record.runId, continuation: { kind: "same-stage", target: { workstream: flow.workstream!, block: flow.block! } } } },
      "escalated", visitAt, { expectedRevision: snapshot.revision });
    } else {
      if (!record.runId) throw new Error("Limit run unavailable.");
      await store.mutate(record.runId, run => {
        const swap = run.swaps?.find(row => row.decisionId === record.id);
        if (!swap || run.status !== "active" || run.stop || swap.toAgentId) throw new Error("Limit decision changed.");
        if (swap.outcome === "asked") return run;
        const id = swap.fromAgentId;
        if (swap.outcome === "waiting" && !run.limitWait?.some(row => row.agentId === id)) throw new Error("Wait already released.");
        const roleRuntime = { ...run.roleRuntime };
        if (swap.role && swap.outcome === "swapped") delete roleRuntime[swap.role.trim().toLowerCase()];
        return addPost({ ...run, roleRuntime, limitWait: run.limitWait?.filter(row => row.agentId !== id),
          swaps: run.swaps!.map(row => row === swap ? { ...row, outcome: "asked", to: null } : row),
          members: run.members.map(m => m.agentId === id && m.limit ? { ...m, retired: false, limit: { ...m.limit, outcome: "asked" } } : m) },
        { kind: "note", author: "plugin", agentId: "plugin", to: ["lead"], files: [], text: "Limit decision undone. Waiting for the owner." }, visitAt).run;
      });
    }
    return { reopenedAt: visitAt };
  });

  return async (runId, hit, limits, context) => {
    const isLead = hit.role === "lead";
    const run = runId ? store.get(runId) : isLead ? store.leadRun(hit.sessionId, true) : undefined;
    const lead = store.lead(run?.leadAgentId ?? hit.sessionId);
    const member = run && memberOf(run, hit.sessionId);
    const projectId = run?.projectId ?? lead?.projectId;
    if (!projectId || !lead || lead.endedAt || runId && !run || run && (run.stop || run.restarting || run.status !== "active")
      || (isLead ? lead.terminalId !== hit.sessionId || !lead.factory || !limits.leadLimited
        : !member || member.retired || member.limit || run?.leadAgentId === hit.sessionId)) return false;
    // An unreadable project must not bypass the normal limit handler and its defaults.
    const config = await deps.settings(projectId).catch(() => null);
    if (!config) return false;
    const { root, settings } = config;
    const policy = resolvePoint("stuck", settings);
    if (policy.mode === "off" || !await deps.live(projectId).catch(() => false)) return false;
    const mark = isLead ? await verifyStageBinding(store.dir, lead) : null;
    const snapshot = mark && await items.routeSnapshot(mark.itemId);
    if (isLead && (!mark || !snapshot || snapshot.item.flow?.visit !== mark.visit || snapshot.item.flow.replacement
      || run?.limitWait?.some(w => w.agentId === hit.sessionId))) return false;
    const role = isLead ? "lead" : member!.role;
    const from = { agent: hit.agent, model: hit.model, effort: isLead ? leadRuntime(lead).effort : store.member(hit.sessionId)?.effort ?? null };
    const list = (config: FactorySettings, subject = run) => eligible({ from, settings: config, isLimited: limits.isLimited,
      roleFallback: !isLead && subject ? context.roleFallbackOf(subject, role) : undefined,
      tried: subject ? context.triedFallbacks(subject, hit.sessionId) : [] });
    const models = list(settings);
    if (!models.length) return false;
    const key = `${run?.id ?? mark!.visit}:${hit.sessionId}:${hit.key}:${hit.since}`;
    const resetsAt = run && (isLead || canResumeMember(run, hit.sessionId)) && hit.resetsAt && Date.parse(hit.resetsAt) > deps.now() ? hit.resetsAt : null;
    const result = await deps.askDecision({ projectId, repoRoot: root, key, point: "stuck", rule: null,
      runId: run?.id, itemId: mark?.itemId ?? run?.itemId ?? undefined, facts: { role, limit: hit.key, eligibleModels: models.map(modelKey), resetsAt } });
    if (result.mode === "off") return false;
    if (result.reused) return result.mode === "decide";
    const fresh = await deps.settings(projectId).catch(() => null);
    if (!fresh) return false;
    const currentPolicy = resolvePoint("stuck", fresh.settings);
    if (currentPolicy.mode === "off" || !await deps.live(projectId).catch(() => false)) return false;
    const currentLead = store.lead(lead.terminalId);
    if (!currentLead || currentLead.endedAt || currentLead.createdAt !== lead.createdAt || currentLead.projectId !== lead.projectId) return true;
    const valid = stillCurrent(result, key, "stuck") && fresh.root === root && JSON.stringify(currentPolicy) === JSON.stringify(policy);
    if (!valid && currentPolicy.mode !== "decide") return false;
    const choice = result.answer?.startsWith("switch:") ? models[Number(result.answer.slice(7)) - 1] : undefined;
    const eligibleNow = (subject = run) => valid && (!choice || list(fresh.settings, subject).some(row => modelKey(row) === modelKey(choice)))
      && (result.answer !== "wait" || !!resetsAt && Date.parse(resetsAt) > deps.now() && !!subject && (isLead || canResumeMember(subject, hit.sessionId)));
    const apply = eligibleNow();
    let selected = apply ? choice : undefined;
    let until = apply && result.answer === "wait" ? resetsAt : null;
    const at = new Date(deps.now()).toISOString();
    const effect = (revision: number) => result.by !== "jev" ? { kind: "none" as const } : deps.effects.describeEffect({ kind: "stuck",
      revision, visitId: mark?.visit ?? run!.id, afterId: result.decisionId, startedRunId: null,
      before: { role, agentId: hit.sessionId, model: hit.model, escalationId: key } });
    if (mark && snapshot && !until && currentPolicy.mode === "decide") {
      const revision = snapshot.revision + 1;
      const decision = apply ? decisionReceipt({ projectId, point: "stuck", itemId: mark.itemId, runId: run?.id ?? null, revision,
        commitSequence: revision, at }, result, effect(revision)) : undefined;
      await limits.leadLimited!(mark.itemId, { type: "lead-limited", leadId: hit.sessionId, runId: run?.id ?? null,
        visit: mark.visit, effectId: mark.effectId, successorRunId: mark.successorRunId, from, to: selected ?? null, at,
        hold: currentPolicy.fallback === "hold", reason: "The lead reached its usage limit. Choose how to continue.", decision });
      if (decision && (await items.pendingDecisions(projectId)).some(r => r.decisionId === decision.decisionId)) await deps.record(decision);
      return true;
    }
    if (!run) return false;
    let handled = false;
    const saved = await store.mutate(run.id, current => {
      const active = memberOf(current, hit.sessionId);
      if (current.stop || current.restarting || current.status !== "active" || !isLead && (!active || active.retired)) return current;
      if (current.leadAgentId !== lead.terminalId || current.swaps?.some(row => row.decisionId === result.decisionId)
        || current.limitWait?.some(row => row.agentId === hit.sessionId)
        || current.decisionReceipts?.some(row => row.decisionId === result.decisionId)
        || !isLead && (active?.limit || active?.role !== role)) {
        handled = true;
        return current;
      }
      const publish = apply && eligibleNow(current);
      if (!publish) {
        if (isLead || currentPolicy.mode !== "decide") return current;
        selected = undefined;
        until = null;
      }
      let next = current;
      if (currentPolicy.mode === "decide") {
        if (isLead && until) {
          const swap: SwapRecord = { id: key, at, scope: "lead", role: null, cause: "limit", source: hit.source, from, to: null,
            fromAgentId: hit.sessionId, toAgentId: null, resetsAt: until, taskIds: [], strategy: "replace", outcome: "waiting", decisionId: result.decisionId };
          next = { ...current, updatedAt: at, swaps: [...current.swaps ?? [], swap],
            limitWait: [...current.limitWait ?? [], { agentId: hit.sessionId, modelKey: hit.key, until }] };
        } else {
          next = markMemberLimit(current, { agentId: hit.sessionId, modelKey: hit.key, from, source: hit.source,
            resetsAt: hit.resetsAt, strategy: selected ? "replace" : "lead-reassign", sessionId: context.sessionId ?? undefined },
          until ? { outcome: "waiting", until } : { outcome: selected ? "stopping" : "asked" }, at);
          if (next === current) return current;
          const swap = next.swaps!.at(-1)!;
          if (publish) swap.decisionId = result.decisionId;
          if (selected) swap.from = { ...from, selectedFallback: modelKey(selected) };
          else if (!until) next = addPost(next, { kind: "note", author: "plugin", agentId: "plugin", to: ["lead"], files: [],
            text: currentPolicy.fallback === "hold" ? `${role} is held for an owner decision.` : `${role} reached its usage limit. Escalated to the owner.` }, at).run;
        }
      }
      handled = currentPolicy.mode === "decide";
      return publish ? withRunDecision(next, { projectId, point: "stuck", at }, result, effect((current.decisionSequence ?? 0) + 1)) : next;
    });
    const receipt = saved.decisionReceipts?.find(row => row.decisionId === result.decisionId);
    if (receipt) {
      await deps.record(receipt);
      if (until) await limits.appendEvent({ kind: "conductor", actor: "conductor", action: "limit-wait", projectId,
        runId: saved.id, itemId: saved.itemId, text: `${role} waits for ${hit.key} to reset`, data: { role, modelKey: hit.key, until, decisionId: receipt.decisionId } }, at);
    }
    return handled;
  };
}
