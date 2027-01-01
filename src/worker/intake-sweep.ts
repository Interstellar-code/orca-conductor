import { randomUUID } from "node:crypto";
import type { InboxSweepBinding } from "../shared/inbox-actions";
import { BUSY_LOCK_CODE, QUIET_SWEEP_META, sourceKeyOf, type IntakeSweepResult } from "../shared/intake";
import { quietWindow } from "../shared/quiet-hours";
import type { ProjectSelector } from "../shared/views";
import type { CreateWorkItemInput, WorkItem } from "../shared/work-items";
import type { FactoryWriter } from "./factory-writer";
import { intakeEligibility, intakeError, issueKeyForItem, nextSweepAt, type IntakeCandidate, type IntakeContext, type IntakeService } from "./intake";
import { IntakeStoreError, type IntakeClaim, type IntakeProject } from "./intake-store";
import { RoutingReadError, type RoutingService } from "./routing";
import type { StartHoldReason } from "./start-hold";
import type { WorkItems } from "./work-items";

/** Routing owns the durable item receipt; a sweep advances its claim only after the receipt audit. */
export interface IntakeReceiptPort {
  route(item: WorkItem, operation: { id: string; useStoredTarget: true }, admit: () => Promise<void>): Promise<"routed" | "needs" | "escalated">;
}

export function intakeRoutingReceipt(routing: Pick<RoutingService, "routeIntake">): IntakeReceiptPort {
  return {
    route: async (item, operation, admit) => {
      try {
        const receipt = await routing.routeIntake(item.id, item.projectId, operation.id, admit);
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
  writer: Pick<FactoryWriter, "createItemOnce" | "recordOnce" | "recordUnlessStopped">;
  items: Pick<WorkItems, "all" | "get">;
  /** Without a receipt the worker may only reconcile already committed intake evidence. */
  receipt?: IntakeReceiptPort;
  beforeRoute?(item: WorkItem, admit: () => Promise<void>): Promise<"go" | "hold">;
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

class SweepHeld extends Error {
  constructor(readonly reason: StartHoldReason) { super(reason); }
}

class SweepSourceOff extends Error {}

function quietEndedSince(settings: IntakeContext["settings"], last: string, now: Date): boolean {
  const quiet = settings.quietHours;
  if (!quiet?.enabled || quiet.from === quiet.to) return false;
  const today = quietWindow(quiet, now);
  const end = today.end <= now ? today.end : quietWindow(quiet, now, -1).end;
  return end > new Date(last);
}

/** A busy lock is shown as a wait, so it must not hide a failure that needs attention. */
function shownError({ errors }: IntakeSweepResult) {
  return errors.find(({ code }) => code !== BUSY_LOCK_CODE) ?? errors[0];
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
    schedule: (run: () => Promise<void>) => Promise<void> = (run) => run()): () => Promise<void> {
    if (typeof this.deps.receipt?.route !== "function") return async () => {};
    let ticking = false;
    let stopped = false;
    const flights = new Set<Promise<void>>();
    const timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      const flight = (async () => {
        for (const project of await listProjects()) {
          if (stopped) return;
          await schedule(async () => {
            if (!stopped) await this.runProject(project, true, undefined, () => stopped);
          }).catch((error) => log(`Scheduled intake sweep for ${project.projectId}: ${String(error)}`));
        }
      })().catch((error) => log(`Scheduled intake sweep: ${String(error)}`)).finally(() => {
        ticking = false;
        flights.delete(flight);
      });
      // Keep the tick tracked until its sweep write settles so shutdown can wait for it.
      flights.add(flight);
      return flight;
    }, 60_000);
    timer.unref?.();
    return async () => {
      stopped = true;
      clearInterval(timer);
      await Promise.allSettled([...flights]);
    };
  }

  private async runProject(project: IntakeProject, scheduled = false, binding?: InboxSweepBinding, stopped?: () => boolean): Promise<IntakeSweepResult> {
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
      if (context.hold.held) {
        result.skipped = context.hold.reason;
        result.nextAt = context.hold.until ?? nextSweepAt(result.at, context.settings);
        record = !scheduled;
        return result;
      }
      // A quiet expiry releases work on the first timer tick, not on the old sweep cadence.
      if (scheduled) {
        const previous = await intake.store.sweepState(projectId);
        if (previous !== null && Date.parse(nextSweepAt(previous.at, context.settings)) > Date.parse(result.at)
          && !quietEndedSince(context.settings, previous.at, new Date(result.at))) {
          record = false;
          return result;
        }
      }
      await intake.recoverProject(project);
      result.nextAt = nextSweepAt(result.at, context.settings);
      await this.process(context, result, binding);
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
        if (record) await this.recordResult(projectId, result, true, stopped);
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
    if (fresh.hold.held) {
      result.skipped = fresh.hold.reason;
      return;
    }
    const inspection = await intake.inspect(fresh);
    result.ran = true;
    if (inspection.discoveryError) result.errors.push({ source: "github", ...inspection.discoveryError });
    for (const candidate of inspection.candidates) {
      if (failedKeys.has(candidate.key) || (candidate.requestId && failedRequests.has(candidate.requestId))) continue;
      try {
        await this.advance(fresh, candidate, result, receipt, binding);
      } catch (error) {
        if (error instanceof SweepSourceOff) continue;
        if (error instanceof SweepHeld) {
          if (!result.claimed.length && !result.routed && !result.errors.length) {
            result.ran = false;
            result.skipped = error.reason;
          }
          break;
        }
        if (error instanceof IntakeStoreError && error.code === "stale-target") throw error;
        result.errors.push({ source: candidate.source, ...intakeError(error) });
      }
    }
  }

  private async advance(context: IntakeContext, { confirmCreate, ...candidate }: IntakeCandidate, result: IntakeSweepResult,
    receipt: IntakeReceiptPort, binding?: InboxSweepBinding): Promise<void> {
    const { intake, items, writer, beforeRoute } = this.deps;
    const admit = async () => {
      const latest = await intake.contextFor(context.project);
      if (!matchesSweepBinding(latest, binding)) throw staleSweepTarget();
      if (latest.hold.held) throw new SweepHeld(latest.hold.reason);
      if (!intakeEligibility(latest, candidate.source, "admission")) throw new SweepSourceOff();
      return latest;
    };
    const request = candidate.requestId ? confirmCreate && candidate.issue
      ? await intake.store.confirmCreate(context.project.projectId, candidate.requestId, candidate.issue, candidate.labels)
      : await intake.store.getRequest(context.project.projectId, candidate.requestId) : null;
    if (candidate.requestId && !request) throw new IntakeStoreError("unverified-claim", "The original manual request could not be verified.");
    if (request?.issueLabels) candidate.labels = request.issueLabels;
    let admitted = context;
    const claim = await intake.store.bindClaim({ ...candidate, at: result.at }, async () => { admitted = await admit(); });
    if (request) await intake.auditRequest(request);
    let item: WorkItem;
    if (claim.itemId) {
      const existing = await items.get(claim.itemId);
      if (!existing || !itemMatchesClaim(existing, claim)) throw new IntakeStoreError("unverified-claim", "The saved intake item could not be verified.");
      item = existing;
    } else {
      const label = admitted.settings.intake.github.label;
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
    // Finish the already-bound claim, even when quiet hours began during item creation.
    // Preserve Pause's existing behavior of deferring the audit.
    if (latest.paused) throw new SweepHeld("paused");
    await this.auditClaim(latest, claim, item);
    if (!claim.routeAcknowledged) {
      if (latest.hold.held) throw new SweepHeld(latest.hold.reason);
      if (!intakeEligibility(latest, claim.source, "admission")) return;
      if (await beforeRoute?.(item, async () => { await admit(); }) === "hold") {
        // A temporary hold is retried; a durable duplicate handoff belongs to the owner.
        if ((await items.get(item.id))?.flow?.awaiting?.code === "duplicate-suspected") {
          await intake.store.acknowledgeClaim(claim.key, "routeAcknowledged");
          await intake.store.completeClaim(claim.key);
        }
        return;
      }
      const outcome = await receipt.route(item, { id: `intake-route:${claim.key}`, useStoredTarget: true }, async () => { await admit(); });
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

  private async recordResult(projectId: string, result: IntakeSweepResult, save: boolean, stopped?: () => boolean): Promise<void> {
    let saved = false;
    if (save && result.nextAt !== null && result.skipped !== "quiet-hours") {
      const outcome = result.errors.length ? "error" : result.skipped ? "skipped" : "ran";
      try {
        await this.deps.intake.store.recordSweep(projectId, { at: result.at, result: outcome, reason: shownError(result)?.code ?? result.skipped });
        saved = true;
      } catch (error) {
        const failure = intakeError(error);
        if (!result.errors.some(({ code, message }) => code === failure.code && message === failure.message)) {
          result.errors.push({ source: "sweep", ...failure });
        }
      }
    }
    if (stopped?.()) return;
    // Every project is swept every few minutes. The saved time above is enough when a scheduled sweep found nothing.
    if (stopped && saved && !result.errors.length && !result.claimed.length && !result.routed
      && (!result.skipped || result.skipped === "intake-off")) return;
    const outcome = result.errors.length ? "error" : result.skipped ? "skipped" : "ran";
    const failure = shownError(result);
    const reason = failure?.code ?? result.skipped;
    try {
      const event = {
        kind: "automation", action: "sweep-ran", text: "Intake sweep ran", projectId, actor: "automation",
        meta: failure?.message ?? (result.claimed.length || result.routed ? `${result.claimed.length} new · ${result.routed} routed` : QUIET_SWEEP_META),
        data: { result: outcome, reason, claimed: result.claimed.length, automation: "Intake sweep" },
      } as const;
      if (stopped) await this.deps.writer.recordUnlessStopped(event, result.at, stopped);
      else await this.deps.writer.recordOnce(`intake-sweep:${randomUUID()}`, event, result.at);
    } catch (error) {
      result.errors.push({ source: "sweep", ...intakeError(error) });
    }
  }
}
