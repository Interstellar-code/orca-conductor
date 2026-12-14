import { randomUUID } from "node:crypto";
import type { InboxSweepBinding } from "../shared/inbox-actions";
import type { IntakeSweepResult } from "../shared/intake";
import { sourceKeyOf } from "../shared/intake";
import type { ProjectSelector } from "../shared/views";
import type { CreateWorkItemInput, WorkItem } from "../shared/work-items";
import type { FactoryWriter } from "./factory-writer";
import { intakeEligibility, intakeError, issueKeyForItem, nextSweepAt, type IntakeCandidate, type IntakeContext, type IntakeService } from "./intake";
import { IntakeStoreError, type IntakeClaim, type IntakeProject } from "./intake-store";
import { RoutingReadError, type RoutingService } from "./routing";
import type { WorkItems } from "./work-items";

/** Routing owns the durable item receipt; a sweep advances its claim only after the receipt audit. */
export interface IntakeReceiptPort {
  route(item: WorkItem, operation: { id: string; useStoredTarget: true }): Promise<"routed" | "needs" | "escalated">;
}

export function intakeRoutingReceipt(routing: Pick<RoutingService, "routeIntake">): IntakeReceiptPort {
  return {
    route: async (item, operation) => {
      try {
        const receipt = await routing.routeIntake(item.id, item.projectId, operation.id);
        if (!receipt.acknowledged) throw new IntakeStoreError("invalid-receipt", "Routing did not acknowledge the receipt.");
        return receipt.outcome.outcome;
      } catch (error) {
        if (error instanceof RoutingReadError) throw new IntakeStoreError(error.serviceError.code, error.message);
        throw error;
      }
    },
  };
}

type SweepDeps = {
  intake: IntakeService;
  writer: Pick<FactoryWriter, "createItemOnce" | "recordOnce">;
  items: Pick<WorkItems, "all" | "get">;
  /** Without a receipt the worker may only reconcile already committed intake evidence. */
  receipt?: IntakeReceiptPort;
  beforeRoute?(item: WorkItem): Promise<"go" | "hold">;
};

function itemMatchesClaim(item: WorkItem, claim: IntakeClaim): boolean {
  if (item.projectId !== claim.projectId) return false;
  if (claim.issue) return issueKeyForItem(item) === claim.key;
  return item.sourceRef?.kind === "manual" && item.sourceRef.id === claim.requestId;
}

function matchesSweepBinding(context: IntakeContext, binding?: InboxSweepBinding, checkPaused = false): boolean {
  if (!binding) return true;
  const { github } = context.settings.intake;
  const repository = github.enabled ? github.repository : null;
  return context.project.projectPath === binding.root
    && context.revision === binding.revision
    && (checkPaused && binding.paused !== undefined ? context.paused === binding.paused : true)
    && (repository?.toLowerCase() ?? null) === (binding.repository?.toLowerCase() ?? null)
    && github.label === binding.label;
}

function staleSweepTarget(): IntakeStoreError {
  return new IntakeStoreError("stale-target", "The GitHub target or factory settings changed. Refresh the Inbox and try again.");
}

export class IntakeSweep {
  private readonly active = new Set<string>();

  constructor(private readonly deps: SweepDeps) {}

  isRunning(projectId: string): boolean {
    return this.active.has(projectId);
  }

  async run(selector: ProjectSelector = {}, binding?: InboxSweepBinding): Promise<IntakeSweepResult> {
    const project = await this.deps.intake.resolveProject(selector);
    if (binding && project.projectPath !== binding.root) throw staleSweepTarget();
    return this.runProject(project, false, binding);
  }

  startScheduled(listProjects: () => Promise<IntakeProject[]>, log: (message: string) => void,
    schedule: (run: () => Promise<void>) => Promise<void> = (run) => run()): () => void {
    if (typeof this.deps.receipt?.route !== "function") return () => {};
    let ticking = false;
    let stopped = false;
    const timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      void (async () => {
        for (const project of await listProjects()) {
          if (stopped) return;
          await schedule(async () => {
            if (!stopped) await this.runProject(project, true);
          }).catch((error) => log(`Scheduled intake sweep for ${project.projectId}: ${String(error)}`));
        }
      })().catch((error) => log(`Scheduled intake sweep: ${String(error)}`)).finally(() => { ticking = false; });
    }, 60_000);
    timer.unref?.();
    return () => { stopped = true; clearInterval(timer); };
  }

  private async runProject(project: IntakeProject, scheduled = false, binding?: InboxSweepBinding): Promise<IntakeSweepResult> {
    const { intake } = this.deps;
    const { projectId } = project;
    const result: IntakeSweepResult = { at: intake.now(), nextAt: null, ran: false, skipped: null, claimed: [], routed: 0, errors: [] };
    if (this.active.has(projectId)) {
      result.skipped = "busy";
      if (!scheduled) await this.recordResult(projectId, result, false);
      return result;
    }
    this.active.add(projectId);
    let record = true;
    try {
      const context = await intake.contextFor(project);
      if (binding && !matchesSweepBinding(context, binding, true)) {
        record = false;
        throw staleSweepTarget();
      }
      // Check durable progress even when a scheduled run is not yet due.
      const previous = await intake.store.sweepState(projectId);
      if (scheduled && (context.paused
        || (previous !== null && Date.parse(nextSweepAt(previous.at, context.settings)) > Date.parse(result.at)))) {
        record = false;
        return result;
      }
      if (!context.paused) await intake.recoverProject(project);
      result.nextAt = nextSweepAt(result.at, context.settings);
      if (context.paused) result.skipped = "paused";
      else await this.process(context, result, binding);
    } catch (error) {
      if (error instanceof IntakeStoreError && error.code === "stale-target") {
        if (record) result.errors.push({ source: "sweep", ...intakeError(error) });
        throw error;
      }
      result.errors.push({ source: "sweep", ...intakeError(error) });
      if (scheduled && result.nextAt === null) {
        record = false;
        await intake.recordPrecheckError(projectId, intakeError(error));
      }
    } finally {
      try {
        if (record) await this.recordResult(projectId, result, true);
      } finally {
        this.active.delete(projectId);
      }
    }
    return result;
  }

  private async process(context: IntakeContext, result: IntakeSweepResult, binding?: InboxSweepBinding): Promise<void> {
    const { intake, items, receipt } = this.deps;
    const { projectId } = context.project;
    const local = await intake.inspect(context, { discover: false });
    const failedKeys = new Set<string>();
    const failedRequests = new Set<string>();
    for (const request of local.requestAudits) {
      try {
        if (intakeEligibility(await intake.contextFor(context.project), "manual", "committed-audit")) await intake.auditRequest(request);
      } catch (error) {
        failedRequests.add(request.id);
        result.errors.push({ source: "manual", ...intakeError(error) });
      }
    }
    for (const audit of local.sendAudits) {
      try {
        if (intakeEligibility(await intake.contextFor(context.project), "github", "committed-audit")) await intake.auditSend(audit);
      } catch (error) {
        failedKeys.add(sourceKeyOf(projectId, { kind: "github", repository: audit.chunk.repository, number: audit.number }));
        result.errors.push({ source: "github", ...intakeError(error) });
      }
    }
    let persistedItems: WorkItem[] | undefined;
    for (const claim of local.claimAudits) {
      if (failedKeys.has(claim.key) || (claim.requestId && failedRequests.has(claim.requestId))) continue;
      try {
        if (!intakeEligibility(await intake.contextFor(context.project), claim.source, "committed-audit")) continue;
        const item = claim.itemId ? await items.get(claim.itemId) : (persistedItems ??= await items.all()).find((value) => itemMatchesClaim(value, claim));
        if (!item || !itemMatchesClaim(item, claim)) throw new IntakeStoreError("unverified-claim", "The committed intake item could not be verified.");
        await intake.store.recordClaimItem(claim.key, item.id);
        await this.auditClaim(context, claim, item);
      } catch (error) {
        failedKeys.add(claim.key);
        result.errors.push({ source: claim.source, ...intakeError(error) });
      }
    }
    const sourcesOff = !intakeEligibility(context, "manual", "admission") && !intakeEligibility(context, "github", "admission");
    if (!receipt || sourcesOff) {
      if (result.errors.length === 0 && !local.requestAudits.length && !local.sendAudits.length && !local.claimAudits.length) result.skipped = sourcesOff ? "intake-off" : "receipt-unwired";
      else result.ran = true;
      return;
    }
    const fresh = await intake.contextFor(context.project);
    if (binding && !matchesSweepBinding(fresh, binding)) throw staleSweepTarget();
    if (fresh.paused) {
      result.skipped = "paused";
      return;
    }
    const inspection = await intake.inspect(fresh);
    result.ran = true;
    if (inspection.discoveryError) result.errors.push({ source: "github", ...inspection.discoveryError });
    for (const candidate of inspection.candidates) {
      if (failedKeys.has(candidate.key) || (candidate.requestId && failedRequests.has(candidate.requestId))) continue;
      const current = await intake.contextFor(context.project);
      if (binding && !matchesSweepBinding(current, binding)) throw staleSweepTarget();
      try {
        if (!intakeEligibility(current, candidate.source, "admission")) continue;
        await this.advance(current, candidate, result, receipt, binding);
      } catch (error) {
        if (error instanceof IntakeStoreError && error.code === "stale-target") throw error;
        result.errors.push({ source: candidate.source, ...intakeError(error) });
      }
    }
  }

  private async advance(context: IntakeContext, { confirmCreate, ...candidate }: IntakeCandidate, result: IntakeSweepResult,
    receipt: IntakeReceiptPort, binding?: InboxSweepBinding): Promise<void> {
    const { intake, items, writer, beforeRoute } = this.deps;
    if (candidate.requestId) {
      const request = confirmCreate && candidate.issue
        ? await intake.store.confirmCreate(context.project.projectId, candidate.requestId, candidate.issue, candidate.labels)
        : await intake.store.getRequest(context.project.projectId, candidate.requestId);
      if (!request) throw new IntakeStoreError("unverified-claim", "The original manual request could not be verified.");
      if (request.issueLabels) candidate.labels = request.issueLabels;
      await intake.auditRequest(request);
    }
    if (binding && !matchesSweepBinding(await intake.contextFor(context.project), binding)) throw staleSweepTarget();
    const claim = await intake.store.bindClaim({ ...candidate, at: result.at });
    let item: WorkItem;
    if (claim.itemId) {
      const existing = await items.get(claim.itemId);
      if (!existing || !itemMatchesClaim(existing, claim)) throw new IntakeStoreError("unverified-claim", "The saved intake item could not be verified.");
      item = existing;
    } else {
      const label = context.settings.intake.github.label;
      const sourceRef: CreateWorkItemInput["sourceRef"] = claim.issue
        ? { kind: "github", id: String(claim.issue.number), url: claim.issue.url, label }
        : { kind: "manual", id: claim.requestId!, url: null, label: null };
      const saved = await writer.createItemOnce({
        ...context.project, title: claim.title, details: claim.details, kind: claim.kind, source: claim.source,
        goesTo: claim.goesTo, labels: claim.labels, sourceRef,
      }, (value) => itemMatchesClaim(value, claim), claim.at);
      item = saved.item;
      if (saved.created) result.claimed.push({ itemId: item.id, source: claim.source, issue: claim.issue, title: claim.title });
      await intake.store.recordClaimItem(claim.key, item.id);
    }
    const latest = await intake.contextFor(context.project);
    if (binding && !matchesSweepBinding(latest, binding)) throw staleSweepTarget();
    if (!intakeEligibility(latest, claim.source, "committed-audit")) return;
    await this.auditClaim(latest, claim, item);
    if (!intakeEligibility(latest, claim.source, "admission")) return;
    if (!claim.routeAcknowledged) {
      if (await beforeRoute?.(item) === "hold") return;
      const outcome = await receipt.route(item, { id: `intake-route:${claim.key}`, useStoredTarget: true });
      if (outcome !== "routed" && outcome !== "needs" && outcome !== "escalated") {
        throw new IntakeStoreError("invalid-receipt", "The intake route did not return a completed receipt.");
      }
      if (outcome === "routed") result.routed++;
      await intake.store.acknowledgeClaim(claim.key, "routeAcknowledged");
    }
    await intake.store.completeClaim(claim.key);
  }

  /** Read Send history at audit time, not at sweep start: a Send that lands during discovery must not also log a "by GitHub" label. */
  private async userLabelled(projectId: string, key: string): Promise<boolean> {
    for (const chunk of await this.deps.intake.store.listSends(projectId)) for (const { outcome, intent } of chunk.rows) {
      if (intent && (outcome.result === "labelled" || outcome.result === "uncertain")
        && sourceKeyOf(projectId, { kind: "github", repository: chunk.repository, number: outcome.number }) === key) return true;
    }
    return false;
  }

  private async auditClaim(context: IntakeContext, claim: IntakeClaim, item: WorkItem): Promise<void> {
    if (claim.auditAcknowledged) return;
    if (claim.source === "github" && claim.issue && !await this.userLabelled(claim.projectId, claim.key)) {
      const label = item.sourceRef?.label ?? context.settings.intake.github.label;
      await this.deps.writer.recordOnce(`intake-claim:${claim.key}`, {
        kind: "github", action: "labeled", text: `#${claim.issue.number} labeled ${label}`, meta: "by GitHub",
        itemId: item.id, projectId: claim.projectId, actor: "github",
      }, claim.at);
    }
    await this.deps.intake.store.acknowledgeClaim(claim.key, "auditAcknowledged");
  }

  private async recordResult(projectId: string, result: IntakeSweepResult, save: boolean): Promise<void> {
    if (save && result.nextAt !== null) {
      const outcome = result.errors.length ? "error" : result.skipped ? "skipped" : "ran";
      try {
        await this.deps.intake.store.recordSweep(projectId, { at: result.at, result: outcome, reason: result.errors[0]?.code ?? result.skipped });
      } catch (error) {
        const failure = intakeError(error);
        if (!result.errors.some(({ code, message }) => code === failure.code && message === failure.message)) {
          result.errors.push({ source: "sweep", ...failure });
        }
      }
    }
    const outcome = result.errors.length ? "error" : result.skipped ? "skipped" : "ran";
    const reason = result.errors[0]?.code ?? result.skipped;
    try {
      await this.deps.writer.recordOnce(`intake-sweep:${randomUUID()}`, {
        kind: "automation", action: "sweep-ran", text: "Intake sweep ran", projectId, actor: "automation",
        meta: result.errors[0]?.message ?? (result.claimed.length || result.routed ? `${result.claimed.length} new · ${result.routed} routed` : "Nothing new to route"),
        data: { result: outcome, reason, claimed: result.claimed.length, automation: "Intake sweep" },
      }, result.at);
    } catch (error) {
      result.errors.push({ source: "sweep", ...intakeError(error) });
    }
  }
}
