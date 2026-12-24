import { z } from "zod";
import { buildQuestion } from "../shared/decide-question";
import type { FactorySettings } from "../shared/factory-settings";
import {
  BUSY_LOCK_CODE, BUSY_LOCK_TEXT, intakeAddFieldsSchema, intakeIssueFiltersSchema, intakeRequestIdSchema, kindFromLabels, sourceKeyOf,
  type IntakeAddFields, type IntakeAddOutcome, type IntakeAddResult, type IntakeIssueFilters, type IntakeIssuesResult,
  type IntakeRequest, type IntakeSendOutcome, type IntakeSendResult, type IntakeSendRow, type IntakeSource,
} from "../shared/intake";
import type {
  AggregateIntakePendingView, BlockedIntakeRow, FactoryPendingView, IntakeAddInput, IntakeAddOutcomeInput,
  IntakeIssuesInput, IntakePendingView, IntakeReadSelector, IntakeResumeInput, IntakeSendInput,
  IntakeSendOutcomeInput, IntakeStatus, ProjectIntakeStatus, ProjectSelector,
} from "../shared/views";
import { currentVisit, type WorkItem } from "../shared/work-items";
import { readFactorySettings } from "./factory-settings";
import type { FactoryState } from "./factory-state";
import type { FactoryWriter } from "./factory-writer";
import { createGithubClient, GithubError, type GithubClient, type GithubIssue } from "./github";
import { IntakeStoreError, requestResult, trackIntakeOperation, type DuplicateCloseRecord, type IntakeClaim, type IntakeProject, type IntakeSendChunk, type IntakeSendIntent, type IntakeStore } from "./intake-store";
import { startHold, StartHoldError, type StartHold } from "./start-hold";
import { WorkLockBusyError } from "./work-lock";
import type { WorkItems } from "./work-items";

type AuditWriter = Pick<FactoryWriter, "recordOnce">;
type IntakeGithub = Pick<GithubClient, "listIssues" | "getIssue" | "findIssuesByMarkers" | "addLabel" | "ensureLabel" | "createIssue">
  & Partial<Pick<GithubClient, "listComments" | "addComment" | "closeDuplicate">>;
type DuplicateReview = { projectId: string; target: { repository: string; label: string }; number: number; original: number; decision: "dismiss" | "close" };
type ExpectedTarget = { repository: string; label: string } | null | undefined;

type SendAudit = { chunk: IntakeSendChunk; number: number; operationId: string; at: string; confirmed: boolean };
export interface SendLabelEvidence {
  operationId: string;
  actor: "user";
  repository: string;
  number: number;
  label: string;
}

export type IntakeServiceDeps = (
  | { startHold(projectId: string, now: Date, settings: FactorySettings): Promise<StartHold>; isPaused?: never }
  | { isPaused: FactoryState["isPaused"]; startHold?: never }
) & {
  store: IntakeStore;
  writer: AuditWriter;
  items: Pick<WorkItems, "all">;
  resolveProject(selector: ProjectSelector): Promise<IntakeProject>;
  listProjects?(): Promise<IntakeProject[]>;
  recoverProject?(project: IntakeProject): Promise<void>;
  readSettings?: typeof readFactorySettings;
  github?(repository: string, root: string): IntakeGithub;
  validateTarget?(root: string, target: NonNullable<IntakeAddFields["goesTo"]>): Promise<boolean>;
  stageName?(project: IntakeProject, workstream: string, stage: string): Promise<string | null>;
  sendEvidence?(input: SendLabelEvidence): Promise<SendLabelEvidence | null>;
  clock?(): string;
}

export type IntakeContext = { project: IntakeProject; settings: FactorySettings; revision: string; hold: StartHold; paused: boolean };
export type IntakeCandidate = IntakeClaim & { confirmCreate?: true };
export type IntakeInspection = {
  view: IntakePendingView;
  requestAudits: IntakeRequest[];
  sendAudits: SendAudit[];
  claimAudits: IntakeClaim[];
  candidates: IntakeCandidate[];
  discoveryError: { code: string; message: string } | null;
};

const selectorSchema = z.strictObject({ projectId: z.string().min(1).optional(), workspacePath: z.string().min(1).optional() })
  .refine(({ projectId, workspacePath }) => !projectId || !workspacePath, "Select a project ID or workspace path, not both.");
const readSelectorSchema = z.union([selectorSchema.safeExtend({ allProjects: z.literal(false).optional() }), z.strictObject({ allProjects: z.literal(true) })]);
const intakeMarker = /^<!-- conductor-intake:I[\dA-F]{8}:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12} -->$/;
const labelMatches = (labels: readonly string[], label: string) => labels.some((value) => value.toLowerCase() === label.toLowerCase());
export const sweepIntervalMinutes = (settings: FactorySettings): number => settings.intake.sweepMinutes;
export const nextSweepAt = (at: string, settings: FactorySettings): string => new Date(Date.parse(at) + sweepIntervalMinutes(settings) * 60_000).toISOString();
const linkOf = ({ number, url }: GithubIssue) => ({ number, url });

// Title-only matching deliberately favors precision over finding every duplicate.
function duplicateCandidates(issues: GithubIssue[]) {
  const words = new Map(issues.map((issue) => [issue.number, new Set(issue.title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]));
  // Compare only the displayed page or the one issue being reviewed.
  return (number: number) => {
    const left = words.get(number);
    if (!left || left.size < 3) return [];
    const candidates: Array<{ number: number; title: string; score: number }> = [];
    for (const original of issues) {
      if (original.number >= number) continue;
      const right = words.get(original.number)!;
      if (right.size < 3) continue;
      let common = 0;
      for (const word of left) if (right.has(word)) common++;
      const score = 2 * common / (left.size + right.size);
      if (score >= 0.85) candidates.push({ number: original.number, title: original.title, score: Math.round(score * 100) });
    }
    candidates.sort((a, b) => b.score - a.score || a.number - b.number);
    return candidates;
  };
}

export function intakeError(error: unknown): { code: string; message: string } {
  if (error instanceof GithubError || error instanceof IntakeStoreError || error instanceof StartHoldError) return { code: error.code, message: error.message };
  if (error instanceof WorkLockBusyError) return { code: BUSY_LOCK_CODE, message: BUSY_LOCK_TEXT };
  if (error instanceof z.ZodError) return { code: "invalid-input", message: error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") };
  return { code: "intake-failed", message: error instanceof Error ? error.message : String(error) };
}

/** Durable evidence can finish an audit for a disabled source, never admission. */
export function intakeEligibility(context: IntakeContext, source: IntakeSource, phase: "admission" | "committed-audit"): boolean {
  return !context.hold.held && (phase === "committed-audit" || (context.settings.intake[source].enabled
    && (source === "manual" || context.settings.intake.github.repository !== null)));
}

function verifiedMarker(matches: readonly GithubIssue[] | undefined, marker: string): GithubIssue | undefined {
  if (matches?.length !== 1) return undefined;
  const markers = matches[0].body.split(/\r?\n/).filter((line) => intakeMarker.test(line));
  if (markers.length === 1 && markers[0] === marker) return matches[0];
}

/** Compare the repository as well as the issue number: repositories can reuse numbers. */
/** The repository an issue URL names. Keys derive from it, so a renamed or aliased repository still matches its item. */
function issueRepository(link: { url: string } | null | undefined, fallback: string): string {
  const match = link ? /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+\/?$/i.exec(link.url) : null;
  return match ? match[1] : fallback;
}

export function issueKeyForItem(item: WorkItem): string | null {
  const { projectId, sourceRef } = item;
  if (!projectId || sourceRef?.kind !== "github" || !sourceRef.url) return null;
  const match = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/(\d+)\/?$/i.exec(sourceRef.url);
  return match && match[2] === sourceRef.id ? sourceKeyOf(projectId, { kind: "github", repository: match[1], number: Number(match[2]) }) : null;
}

export class IntakeService {
  readonly store: IntakeStore;
  readonly now: () => string;
  onChange?: () => void;
  private readonly readiness = new Map<string, NonNullable<IntakeStatus["github"]["error"]> | null>();

  constructor(private readonly deps: IntakeServiceDeps) {
    this.store = deps.store;
    this.now = deps.clock ?? (() => new Date().toISOString());
  }

  async contextFor(project: IntakeProject): Promise<IntakeContext> {
    const settings = await (this.deps.readSettings ?? readFactorySettings)(project.projectPath);
    if (!settings.ok) throw new IntakeStoreError(settings.error.code, settings.error.message);
    const now = new Date(this.now());
    const hold = this.deps.startHold ? await this.deps.startHold(project.projectId, now, settings.settings)
      : await startHold({ state: { isPaused: this.deps.isPaused }, quietHours: settings.settings.quietHours }, project.projectId, now);
    return { project, settings: settings.settings, revision: settings.revision, hold, paused: hold.held && hold.reason === "paused" };
  }

  resolveProject(selector: ProjectSelector = {}): Promise<IntakeProject> {
    return this.deps.resolveProject(selectorSchema.parse(selector));
  }

  async context(selector: ProjectSelector = {}): Promise<IntakeContext> {
    return this.contextFor(await this.resolveProject(selector));
  }

  recoverProject(project: IntakeProject): Promise<void> | undefined {
    return this.deps.recoverProject?.(project);
  }

  async actionContext(selector: ProjectSelector): Promise<IntakeContext> {
    const project = await this.resolveProject(selector);
    await this.recoverProject(project);
    return this.contextFor(project);
  }

  private async contexts(scope: IntakeReadSelector): Promise<IntakeContext[]> {
    const input = readSelectorSchema.parse(scope);
    if (input.allProjects) {
      if (!this.deps.listProjects) throw new IntakeStoreError("invalid-selector", "All-project reads are unavailable.");
      return Promise.all((await this.deps.listProjects()).map((project) => this.contextFor(project)));
    }
    const { allProjects: _, ...selector } = input;
    return [await this.context(selector)];
  }

  private github(context: IntakeContext, repository = context.settings.intake.github.repository): IntakeGithub {
    if (!repository) throw new GithubError("no-repository", "No GitHub repository is configured for this project.");
    const root = context.project.projectPath;
    return this.deps.github ? this.deps.github(repository, root) : createGithubClient({ repository, cwd: root });
  }

  private setReadiness(context: IntakeContext, error: IntakeStatus["github"]["error"], repository = context.settings.intake.github.repository): void {
    const key = JSON.stringify([context.project.projectId, repository?.toLowerCase()]);
    const old = this.readiness.get(key);
    if (old === error || (old && error && old.code === error.code && old.message === error.message)) return;
    this.readiness.set(key, error);
    this.onChange?.();
  }

  private async statusFor(context: IntakeContext): Promise<ProjectIntakeStatus> {
    const { project, settings, paused, hold } = context;
    const sweep = await this.store.sweepState(project.projectId);
    const { manual, github } = settings.intake;
    const enabled = github.enabled && github.repository !== null;
    const readiness = enabled ? this.readiness.get(JSON.stringify([project.projectId, github.repository?.toLowerCase()])) : undefined;
    return {
      projectId: project.projectId, projectName: project.projectName,
      manual: { enabled: manual.enabled }, github: {
        enabled, readiness: readiness === undefined ? "unknown" : readiness === null ? "ready" : "failed",
        error: readiness ?? null,
      },
      paused, pausedReason: hold.held ? hold.reason : !manual.enabled && !enabled ? "intake-off" : null,
      hold: hold.held ? hold.reason === "paused" ? { reason: "paused", until: null } : { reason: hold.reason, until: hold.until } : null,
      sweepMinutes: sweepIntervalMinutes(settings), lastSweepAt: sweep?.at ?? null,
      nextSweepAt: sweep ? nextSweepAt(sweep.at, settings) : null, sweepResult: sweep?.result ?? null, sweepReason: sweep?.reason ?? null,
    };
  }

  async status(scope: IntakeReadSelector = {}): Promise<IntakeStatus | ProjectIntakeStatus[]> {
    const rows = await Promise.all((await this.contexts(scope)).map((context) => this.statusFor(context)));
    if (scope.allProjects) return rows;
    const { projectId: _id, projectName: _name, ...status } = rows[0];
    return status;
  }

  async add({ projectId, workspacePath, attemptId, ...fields }: IntakeAddInput, expectedTarget?: ExpectedTarget, guard?: () => void): Promise<IntakeAddResult> {
    const input = intakeAddFieldsSchema.parse(fields);
    const context = await this.actionContext({ projectId, workspacePath });
    const { project, settings } = context;
    // A replay of already-persisted fields uses the original binding even if routing changed.
    const prior = await this.store.addOutcome(project.projectId, attemptId);
    if (prior.state === "not-seen" && input.goesTo && this.deps.validateTarget && !await this.deps.validateTarget(project.projectPath, input.goesTo)) {
      throw new IntakeStoreError("invalid-routing-target", "The selected workstream or block was not found.");
    }
    const request = await this.store.bindRequest(project, attemptId, input, settings.intake.github.repository, this.now(), guard);
    return this.finishAdd(context, request, expectedTarget);
  }

  async resume({ requestId, ...scope }: IntakeResumeInput, expectedTarget?: ExpectedTarget): Promise<IntakeAddResult> {
    const id = intakeRequestIdSchema.parse(requestId);
    const context = await this.actionContext(scope);
    const request = await this.store.getRequest(context.project.projectId, id);
    if (!request?.openIssue) throw new IntakeStoreError("request-not-found", `Open-issue request ${id} was not found in this project.`);
    return this.finishAdd(context, request, expectedTarget);
  }

  async abandon({ requestId, ...scope }: IntakeResumeInput) {
    const id = intakeRequestIdSchema.parse(requestId);
    const { project } = await this.actionContext(scope);
    return this.store.abandon(project.projectId, id);
  }

  async addOutcome({ attemptId, ...scope }: IntakeAddOutcomeInput): Promise<IntakeAddOutcome> {
    const project = await this.deps.resolveProject(selectorSchema.parse(scope));
    return this.store.addOutcome(project.projectId, attemptId);
  }

  private async validateWriteTarget(context: IntakeContext, expected: ExpectedTarget, repository: string, label: string): Promise<void> {
    if (expected === undefined) return;
    const settings = await (this.deps.readSettings ?? readFactorySettings)(context.project.projectPath);
    if (!settings.ok) throw new IntakeStoreError(settings.error.code, settings.error.message);
    const current = settings.settings.intake.github;
    if (!expected || !current.enabled || !current.repository || expected.repository.toLowerCase() !== repository.toLowerCase()
      || current.repository.toLowerCase() !== repository.toLowerCase()
      || expected.label.toLowerCase() !== label.toLowerCase() || current.label.toLowerCase() !== label.toLowerCase()) {
      throw new IntakeStoreError("stale-target", "The GitHub target changed. Refresh the Inbox and try again.");
    }
  }

  private async finishAdd(context: IntakeContext, request: IntakeInspection["requestAudits"][number], expectedTarget: ExpectedTarget): Promise<IntakeAddResult> {
    const { project, settings } = context;
    const { projectId } = project;
    let create: ReturnType<typeof trackIntakeOperation> | undefined;
    try {
      // The request is already durable and its audit sits in the outbox, which the sweep and startup replay.
      // A failed append must not turn a stored request into a failure whose "Resume" advice cannot work.
      await this.auditRequest(request).catch(() => undefined);
      if (!request.openIssue || request.issue) return { ok: true, request: requestResult(request) };
      create = trackIntakeOperation();
      const grant = await this.store.reserveCreate(projectId, request.id, create.owner);
      const original = grant.request;
      if (original.issue) return { ok: true, request: requestResult(original) };
      const { repository, marker } = original.openIssue!;
      const gh = this.github(context, repository);
      if (!grant.granted) {
        const issue = verifiedMarker((await gh.findIssuesByMarkers([marker])).get(marker), marker);
        if (!issue) return {
          ok: false, code: "uncertain-create", message: "The original GitHub issue is not verified; no second create was sent.", requestId: request.id,
        };
        return { ok: true, request: requestResult(await this.store.confirmCreate(projectId, original.id, linkOf(issue), issue.labels)) };
      }
      let issue: GithubIssue;
      let createStarted = false;
      try {
        await this.validateWriteTarget(context, expectedTarget, repository, settings.intake.github.label);
        await gh.ensureLabel(settings.intake.github.label);
        await this.validateWriteTarget(context, expectedTarget, repository, settings.intake.github.label);
        createStarted = true;
        issue = await gh.createIssue(original.title, `${original.details}\n\n${marker}`, settings.intake.github.label);
      } catch (error) {
        const { code, message } = intakeError(error);
        const saved = await this.store.recordCreateFailure(projectId, original.id, code, message,
          !createStarted || (error instanceof GithubError && !error.uncertain));
        if (saved.issue) return { ok: true, request: requestResult(saved) };
        if (code !== "stale-target") this.setReadiness(context, { code, message }, repository);
        return { ok: false, code, message, requestId: request.id };
      }
      this.setReadiness(context, null, repository);
      return { ok: true, request: requestResult(await this.store.confirmCreate(projectId, original.id, linkOf(issue), issue.labels)) };
    } catch (error) {
      return { ok: false, ...intakeError(error), requestId: request.id };
    } finally {
      create?.release();
    }
  }

  async auditRequest(request: IntakeInspection["requestAudits"][number]): Promise<void> {
    const { operationId, event, acknowledged, at } = request.outbox;
    if (acknowledged) return;
    await this.deps.writer.recordOnce(operationId, event, at);
    await this.store.acknowledgeRequest(request.projectId, request.id, operationId);
  }

  async sendOutcome({ sendId, ...scope }: IntakeSendOutcomeInput): Promise<IntakeSendOutcome> {
    const project = await this.deps.resolveProject(selectorSchema.parse(scope));
    return this.store.sendOutcome(project.projectId, sendId);
  }

  async send({ sendId, numbers, ...scope }: IntakeSendInput, expectedTarget?: ExpectedTarget, guard?: () => void): Promise<IntakeSendResult> {
    const context = await this.actionContext(scope);
    const { projectId } = context.project;
    const { repository, label } = context.settings.intake.github;
    if (!repository) throw new GithubError("no-repository", "No GitHub repository is configured for this project.");
    await this.validateWriteTarget(context, expectedTarget, repository, label);
    const chunk = await this.store.bindSend(projectId, sendId, repository, label, numbers);
    await this.validateWriteTarget(context, expectedTarget, chunk.repository, chunk.label);
    const gh = this.github(context, chunk.repository);
    const transient = new Map<number, string>();
    for (const { outcome, intent } of chunk.rows) {
      const { number } = outcome;
      if (outcome.result === "uncertain" && intent) {
        if (await this.hasSendEvidence(chunk, number, intent.operationId)) {
          await this.auditSend({ chunk, number, operationId: intent.operationId, at: intent.at, confirmed: false });
        }
        continue;
      }
      if (outcome.result === "labelled" && intent && !intent.acknowledged) {
        await this.auditSend({ chunk, number, operationId: intent.operationId, at: intent.at, confirmed: true });
        continue;
      }
      if (outcome.result !== "unattempted") continue;
      let reservation: IntakeSendIntent | null = null;
      let labelStarted = false;
      try {
        for (let observation = 0; ; observation++) {
          const generation = await this.store.sendGeneration(chunk, number);
          const issue = await gh.getIssue(number);
          this.setReadiness(context, null);
          if (!issue || issue.state !== "open") {
            await this.store.recordSendResult(chunk, { number, result: issue ? "not-open" : "not-found" });
            break;
          }
          try {
            reservation = await this.store.reserveSend(chunk, number, labelMatches(issue.labels, chunk.label), this.now(), generation, guard);
            break;
          } catch (error) {
            // Repeat only the GET, once. A second race leaves this issue unattempted.
            if (observation !== 0 || !(error instanceof IntakeStoreError) || error.code !== "send-observation-stale") throw error;
          }
        }
        if (!reservation) continue;
        await this.validateWriteTarget(context, expectedTarget, chunk.repository, chunk.label);
        await gh.ensureLabel(chunk.label);
        await this.validateWriteTarget(context, expectedTarget, chunk.repository, chunk.label);
        labelStarted = true;
        await gh.addLabel(number, chunk.label);
      } catch (error) {
        const { code, message } = intakeError(error);
        if (error instanceof GithubError) this.setReadiness(context, { code, message });
        transient.set(number, message);
        if (code !== "send-observation-stale" && (!labelStarted || (error instanceof GithubError && !error.uncertain))) {
          await this.store.recordSendResult(chunk, { number, result: "error", error: message }, reservation?.operationId);
        }
        continue;
      }
      await this.store.recordSendResult(chunk, { number, result: "labelled" }, reservation.operationId);
      await this.auditSend({ chunk, number, operationId: reservation.operationId, at: reservation.at, confirmed: true });
    }
    const outcome = await this.store.sendOutcome(projectId, sendId);
    if (outcome.state === "not-seen") throw new IntakeStoreError("send-not-found", "The durable Send disappeared.");
    const results = outcome.results.map((row): IntakeSendRow => {
      const { number, result } = row;
      if (result === "error") return row;
      if (result !== "uncertain" && result !== "unattempted") return { number, result };
      return { number, result: "error", error: transient.get(number) ?? (result === "uncertain"
        ? "Label attribution is uncertain; this Send was not retried." : "This issue was not attempted; another Send may be unresolved.") };
    });
    return { results, labelled: results.filter(({ result }) => result === "labelled").length };
  }

  private async hasSendEvidence(chunk: IntakeSendChunk, number: number, operationId: string): Promise<boolean> {
    if (!this.deps.sendEvidence) return false;
    const expected = { operationId, actor: "user" as const, repository: chunk.repository, number, label: chunk.label };
    const evidence = await this.deps.sendEvidence(expected);
    return evidence !== null && evidence.operationId === operationId && evidence.actor === "user"
      && evidence.repository === chunk.repository && evidence.number === number && evidence.label === chunk.label;
  }

  async auditSend({ chunk, number, operationId, at, confirmed }: SendAudit): Promise<void> {
    if (!confirmed) await this.store.recordSendResult(chunk, { number, result: "labelled" }, operationId);
    await this.deps.writer.recordOnce(operationId, {
      kind: "github", action: "labeled", text: `#${number} labeled ${chunk.label}`,
      projectId: chunk.projectId, actor: "user", meta: "by you, from the Inbox · the next sweep routes it",
    }, at);
    await this.store.acknowledgeSend(chunk, number, operationId);
  }

  private async issuesFor(context: IntakeContext, query: Required<IntakeIssueFilters>): Promise<IntakeIssuesResult> {
    const { project, settings } = context;
    const { repository, label } = settings.intake.github;
    let issues: GithubIssue[];
    try {
      issues = await this.github(context).listIssues({ state: "open" });
      this.setReadiness(context, null);
    } catch (error) {
      this.setReadiness(context, intakeError(error));
      throw error;
    }
    const [items, sends] = await Promise.all([this.deps.items.all(), this.store.listSends(project.projectId)]);
    const itemByKey = new Map<string, WorkItem>();
    for (const item of items) {
      if (item.projectId !== project.projectId) continue;
      const key = issueKeyForItem(item);
      if (key && !itemByKey.has(key)) itemByKey.set(key, item);
    }
    const labeledAt = new Map<number, string>();
    for (const send of sends) if (send.repository === repository!.toLowerCase() && labelMatches([send.label], label)) {
      for (const { outcome, intent } of send.rows) if (outcome.result === "labelled" && intent) {
        const previous = labeledAt.get(outcome.number);
        if (!previous || previous < intent.at) labeledAt.set(outcome.number, intent.at);
      }
    }
    const openByNumber = new Map(issues.map((issue) => [issue.number, issue]));
    const unresolvedCloses = await this.reconcilePendingDuplicateCloses(context, repository!, openByNumber);
    const duplicates = duplicateCandidates(issues);
    const result: IntakeIssuesResult = { repository: repository!, label, counts: { all: issues.length, in: 0, notIn: 0 }, issues: [] };
    const search = query.search.toLowerCase();
    for (const issue of issues) {
      const item = itemByKey.get(sourceKeyOf(project.projectId, { kind: "github", repository: issueRepository(issue, repository!), number: issue.number }));
      const state = item ? "in-factory" : labelMatches(issue.labels, label) ? "next-sweep" : "not-in-factory";
      const inFactory = state !== "not-in-factory";
      result.counts[inFactory ? "in" : "notIn"]++;
      if (result.issues.length >= query.limit || (query.filter === "in" && !inFactory) || (query.filter === "not-in" && inFactory)
        || (search && !issue.title.toLowerCase().includes(search))) continue;
      const visit = item && currentVisit(item);
      let duplicate: { number: number; title: string; score: number } | undefined;
      const close = unresolvedCloses.get(issue.number) ?? await this.store.duplicateCloseState(repository!, issue.number);
      if (close) {
        if (close.phase !== "closed" && close.projectId === project.projectId) {
          const matched = duplicates(issue.number).find((candidate) => candidate.number === close.original);
          const originalIssue = openByNumber.get(close.original);
          duplicate = matched ?? { number: close.original, title: originalIssue?.title ?? `#${close.original}`, score: 100 };
        }
      } else {
        for (const candidate of duplicates(issue.number)) {
          if (!await this.store.duplicateState(project.projectId, repository!, issue.number, candidate.number)) {
            duplicate = candidate;
            break;
          }
        }
      }
      result.issues.push({
        number: issue.number, title: issue.title, labels: issue.labels, author: issue.author, createdAt: issue.createdAt,
        ...(duplicate ? { duplicate } : {}),
        url: issue.url, labeledAt: labelMatches(issue.labels, label) ? labeledAt.get(issue.number) ?? null : null, state,
        item: item ? { id: item.id, status: item.status, stage: visit ? await this.deps.stageName?.(project, visit.workstream, visit.stage) ?? null : null } : null,
      });
    }
    return result;
  }

  private async reconcilePendingDuplicateCloses(
    context: IntakeContext,
    repository: string,
    openIssues: ReadonlyMap<number, GithubIssue>,
  ): Promise<Map<number, DuplicateCloseRecord>> {
    const pending = await this.store.listUnresolvedDuplicateCloses(repository);
    const unresolved = new Map<number, DuplicateCloseRecord>();
    if (!pending.length) return unresolved;
    const gh = this.github(context, repository);
    for (const record of pending) {
      if (openIssues.has(record.number)) {
        unresolved.set(record.number, record);
        continue;
      }
      // The issue is absent from the open-only list (e.g. a lost-reply PATCH closed it).
      // Reconcile independently under the per-issue claim without another GitHub mutation.
      try {
        await this.store.withDuplicateClaim(repository, record.number, async () => {
          const current = await this.store.duplicateCloseState(repository, record.number);
          if (!current || current.phase === "closed") return;
          const remote = await gh.getIssue(record.number);
          if (remote?.state === "closed") {
            await this.store.transitionDuplicateClose(repository, record.number,
              { phase: current.phase, original: current.original },
              { original: current.original, projectId: current.projectId, phase: "closed" });
            return;
          }
          unresolved.set(record.number, current);
        });
      } catch {
        // Leave the durable record intact for the next refresh if busy or lookup fails.
        unresolved.set(record.number, record);
      }
    }
    return unresolved;
  }

  async issues({ filter, search, limit, ...scope }: IntakeIssuesInput): Promise<IntakeIssuesResult | (IntakeIssuesResult & Pick<IntakeProject, "projectId" | "projectName">)[]> {
    const query = intakeIssueFiltersSchema.parse({ filter, search, limit });
    const contexts = await this.contexts(scope);
    if (!scope.allProjects) return this.issuesFor(contexts[0], query);
    return Promise.all(contexts.map(async ({ project, ...rest }) => ({
      ...await this.issuesFor({ project, ...rest }, query), projectId: project.projectId, projectName: project.projectName,
    })));
  }

  async reviewDuplicate(input: DuplicateReview): Promise<{ ok: true }> {
    return this.store.withDuplicateClaim(input.target.repository, input.number, () => this.reviewClaimedDuplicate(input));
  }

  /** Only the panel owner handler can supply the locked item reservation. Never read it from Inbox input. */
  async closeHeldDuplicate(item: WorkItem, ofRef: string, reserve: () => Promise<void>,
    operation: { key: string; action: "close" | "release" | "reconcile" }) {
    const { sourceRef, projectId } = item;
    const repository = sourceRef?.url && issueRepository({ url: sourceRef.url }, "");
    const number = Number(sourceRef?.id);
    const original = Number(ofRef.slice(1));
    if (!projectId || !repository || !issueKeyForItem(item) || !sourceRef?.label || !/^#[1-9]\d*$/.test(ofRef)
      || !Number.isSafeInteger(number) || !Number.isSafeInteger(original) || original === number
      || item.flow?.awaiting?.code !== "duplicate-suspected" || !item.duplicate?.candidates.includes(ofRef)) {
      throw new IntakeStoreError("duplicate-stale", "The held issue or selected duplicate changed.");
    }
    const target = { repository, label: sourceRef.label };
    return this.store.withDuplicateClaim(repository, number, async () => {
      const close = await this.store.duplicateCloseState(repository, number);
      if (operation.action === "reconcile") {
        // Never repeat a write on replay. A lost close reply needs positive proof on this exact operation.
        if (close?.heldOperation !== operation.key || close.projectId !== projectId || close.original !== original
          || close.number !== number || close.repository !== repository.toLowerCase() || close.phase === "closing") {
          throw new IntakeStoreError("duplicate-uncertain", "Check the previous close on GitHub.");
        }
        if (close.phase === "dispatching") {
          const context = await this.actionContext({ projectId });
          await this.validateWriteTarget(context, target, repository, target.label);
          const issue = await this.github(context).getIssue(number);
          if (issue?.number !== number || issue.state !== "closed" || issueRepository(issue, "").toLowerCase() !== repository.toLowerCase()) {
            throw new IntakeStoreError("duplicate-uncertain", "The close was not confirmed on GitHub.");
          }
          await this.store.transitionDuplicateClose(repository, number, { phase: "dispatching", original },
            { original, projectId, phase: "closed", heldOperation: operation.key });
        }
        return { ok: true as const };
      }
      if (close) throw new IntakeStoreError("duplicate-uncertain", "Check the previous close on GitHub.");
      if (operation.action === "release") {
        await reserve();
        return { ok: true as const };
      }
      return this.reviewClaimedDuplicate({ projectId, target, number, original, decision: "close" }, reserve, operation.key);
    });
  }

  private async reviewClaimedDuplicate(input: DuplicateReview, reserveHeld?: () => Promise<void>, heldOperation?: string): Promise<{ ok: true }> {
    const { projectId, target, number, original, decision } = input;
    const context = await this.actionContext({ projectId });
    const configured = context.settings.intake.github;
    if (!configured.enabled || configured.repository?.toLowerCase() !== target.repository.toLowerCase() || configured.label !== target.label) {
      throw new IntakeStoreError("target-changed", "The Inbox GitHub target has changed.");
    }
    const gh = this.github(context);
    const close = await this.store.duplicateCloseState(target.repository, number);
    if (close && (reserveHeld || close.heldOperation)) throw new IntakeStoreError("duplicate-uncertain", "Check the previous close on GitHub.");
    const eligible = (issue: GithubIssue, reference: GithubIssue) => {
      if (!reserveHeld) return duplicateCandidates([issue, reference])(number).some(candidate => candidate.number === original);
      return issue.number === number && reference.number === original && issue.state === "open" && reference.state === "open"
        && [issue, reference].every(row => issueRepository(row, "").toLowerCase() === target.repository.toLowerCase())
        && !!buildQuestion("dupe", { projectId, repoRoot: context.project.projectPath, title: issue.title,
          candidates: [{ ref: `#${original}`, title: reference.title }] });
    };
    if (close) {
      if (close.phase === "closed") {
        if (decision === "close" && close.original === original) return { ok: true };
        throw new IntakeStoreError("duplicate-stale", "This duplicate was already closed.");
      }
      if (!gh.listComments || !gh.addComment || !gh.closeDuplicate) throw new IntakeStoreError("unavailable", "Duplicate review is unavailable.");
      // A crash or lost PATCH reply must be reconciled before dismissal or retry.
      // A closed issue needs no second comment or PATCH.
      if (close.phase === "dispatching") {
        const current = await gh.getIssue(number);
        if (!current) throw new IntakeStoreError("duplicate-uncertain", "Check the issue on GitHub before retrying.");
        if (current.state === "closed") {
          await this.store.transitionDuplicateClose(target.repository, number, { phase: "dispatching", original: close.original },
            { original: close.original, projectId: close.projectId, phase: "closed" });
          if (decision === "close" && close.original === original) return { ok: true };
          throw new IntakeStoreError("duplicate-stale", "This duplicate was already closed.");
        }
      }
      // Keep unresolved close state fenced at repository+issue scope: a conflicting
      // review (different original or project) cannot bypass the uncertain outcome.
      if (close.original !== original || close.projectId !== projectId) {
        throw new IntakeStoreError("duplicate-uncertain",
          `Issue #${number} has an unresolved duplicate close for #${close.original}. Reconcile or dismiss that suggestion first.`);
      }
      if (decision === "dismiss") {
        // A lost comment reply or verified-open lost PATCH is retired without another GitHub mutation.
        await this.store.dismissDuplicate(projectId, target.repository, number, original, { phase: close.phase, original });
        return { ok: true };
      }
      const marker = `<!-- conductor-duplicate:${number}:${original} -->`;
      const comments = await gh.listComments(number);
      if (!comments.some((comment) => comment.body.split(/\r?\n/).includes(marker))) {
        throw new IntakeStoreError("duplicate-uncertain", "Check GitHub for the duplicate comment. You can dismiss this suggestion without closing the issue.");
      }
      let phase: "closing" | "dispatching" = close.phase;
      const [issue, reference] = await Promise.all([gh.getIssue(number), gh.getIssue(original)]);
      if (!issue || (issue.state === "open" && (!reference || reference.state !== "open"
        || !duplicateCandidates([issue, reference])(number).some((candidate) => candidate.number === original)))) {
        await this.store.dismissDuplicate(projectId, target.repository, number, original, { phase, original });
        throw new IntakeStoreError("duplicate-stale", "The issues changed. Review them on GitHub.");
      }
      if (issue.state === "open") {
        await this.validateWriteTarget(context, target, target.repository, target.label);
        if (phase === "closing") {
          await this.store.transitionDuplicateClose(target.repository, number, { phase: "closing", original },
            { original, projectId, phase: "dispatching" });
          phase = "dispatching";
        }
        await gh.closeDuplicate(number);
      }
      await this.store.transitionDuplicateClose(target.repository, number, { phase, original },
        { original, projectId, phase: "closed" });
      return { ok: true };
    }
    const pairState = await this.store.duplicateState(projectId, target.repository, number, original);
    if (pairState === "dismissed") {
      if (decision === "dismiss") return { ok: true };
      throw new IntakeStoreError("duplicate-stale", "This duplicate suggestion was dismissed.");
    }
    if (!gh.listComments || !gh.addComment || !gh.closeDuplicate) throw new IntakeStoreError("unavailable", "Duplicate review is unavailable.");
    if (reserveHeld) {
      const [issue, reference] = await Promise.all([gh.getIssue(number), gh.getIssue(original)]);
      if (!issue || !reference || !eligible(issue, reference)) throw new IntakeStoreError("duplicate-stale", "The issues changed. Review them on GitHub.");
    } else {
      const issues = await gh.listIssues({ state: "open" });
      const candidates = duplicateCandidates(issues)(number);
      let current: typeof candidates[number] | undefined;
      for (const candidate of candidates) {
        if (!await this.store.duplicateState(projectId, target.repository, number, candidate.number)) { current = candidate; break; }
      }
      if (!current || current.number !== original) throw new IntakeStoreError("duplicate-stale", "This duplicate suggestion is no longer current.");
    }
    if (decision === "dismiss") {
      await this.store.dismissDuplicate(projectId, target.repository, number, original, null);
      return { ok: true };
    }
    await this.validateWriteTarget(context, target, target.repository, target.label);
    await reserveHeld?.();
    const identity = { original, projectId, heldOperation };
    await this.store.transitionDuplicateClose(target.repository, number, null, { ...identity, phase: "closing" });
    const marker = `<!-- conductor-duplicate:${number}:${original} -->`;
    try {
      await gh.addComment(number, `Duplicate of #${original}\n\n${marker}`);
    } catch (error) {
      if (error instanceof GithubError && !error.uncertain) {
        await this.store.transitionDuplicateClose(target.repository, number, { phase: "closing", original }, null);
      }
      throw error;
    }
    let phase: "closing" | "dispatching" = "closing";
    const [issue, reference] = await Promise.all([gh.getIssue(number), gh.getIssue(original)]);
    if (!issue || (issue.state === "open" && (!reference || reference.state !== "open" || !eligible(issue, reference)))) {
      if (!heldOperation) await this.store.dismissDuplicate(projectId, target.repository, number, original, { phase, original });
      throw new IntakeStoreError("duplicate-stale", "The issues changed. Review them on GitHub.");
    }
    if (issue.state === "open") {
      await this.validateWriteTarget(context, target, target.repository, target.label);
      await this.store.transitionDuplicateClose(target.repository, number, { phase: "closing", original },
        { ...identity, phase: "dispatching" });
      phase = "dispatching";
      await gh.closeDuplicate(number);
    }
    await this.store.transitionDuplicateClose(target.repository, number, { phase, original },
      { ...identity, phase: "closed" });
    return { ok: true };
  }

  async inspect(context: IntakeContext, { discover = true }: { discover?: boolean } = {}): Promise<IntakeInspection> {
    const { project, settings, paused, hold } = context;
    const holdReason = hold.held ? hold.reason : null;
    const { projectId } = project;
    const { github } = settings.intake;
    const [{ requests, sends, claims }, items] = await Promise.all([
      this.store.snapshot(projectId), this.deps.items.all(),
    ]);
    const view: IntakePendingView = { work: false, count: 0, paused, pausedReason: holdReason, manual: [], github: [], blocked: [], githubError: null };
    const state: IntakeInspection = { view, candidates: [], requestAudits: [], sendAudits: [], claimAudits: [], discoveryError: null };
    const stage = new Set<string>();
    const blocked = new Map<string, BlockedIntakeRow>();
    const manualRows = new Set<string>();
    const itemKeys = new Set<string>();
    for (const item of items) if (item.projectId === projectId) {
      const key = issueKeyForItem(item) ?? (item.sourceRef?.kind === "manual" ? sourceKeyOf(projectId, { kind: "manual", requestId: item.sourceRef.id }) : null);
      if (key) itemKeys.add(key);
    }
    const addManual = (request: IntakeInspection["requestAudits"][number], key: string, issue = request.issue) => {
      if (manualRows.has(key)) return;
      manualRows.add(key);
      view.manual.push({ source: "manual", requestId: request.id, title: request.title, kind: request.kind, goesTo: request.goesTo, issue, createdAt: request.createdAt });
    };
    const knownLabels = new Map<string, string>();
    for (const chunk of sends) for (const { outcome, intent } of chunk.rows) {
      if (!intent || (outcome.result !== "labelled" && outcome.result !== "uncertain")) continue;
      const number = outcome.number;
      const key = sourceKeyOf(projectId, { kind: "github", repository: chunk.repository, number });
      const confirmed = outcome.result === "labelled";
      if (confirmed && labelMatches([chunk.label], github.label) && (!knownLabels.has(key) || knownLabels.get(key)! < intent.at)) knownLabels.set(key, intent.at);
      if (intent.acknowledged) continue;
      if (intakeEligibility(context, "github", "committed-audit") && (confirmed || await this.hasSendEvidence(chunk, number, intent.operationId))) {
        stage.add(key);
        state.sendAudits.push({ chunk, number, operationId: intent.operationId, at: intent.at, confirmed });
      } else {
        blocked.set(key, { source: "github", key, title: `#${number}`, reason: confirmed && hold.held ? hold.reason : "uncertain-send", since: intent.at });
      }
    }
    for (const claim of claims) {
      if (intakeEligibility(context, claim.source, "committed-audit") && !claim.auditAcknowledged && itemKeys.has(claim.key)) {
        stage.add(claim.key);
        state.claimAudits.push(claim);
      }
      if (intakeEligibility(context, claim.source, "admission")) {
        stage.add(claim.key);
        state.candidates.push(claim);
      } else if (!blocked.has(claim.key)) {
        blocked.set(claim.key, { source: claim.source, key: claim.key, title: claim.title, reason: holdReason ?? "source-off", since: claim.at });
      }
    }
    const claimKeys = new Set(claims.map(({ key }) => key));
    const manualAllowed = intakeEligibility(context, "manual", "admission");
    const githubAllowed = intakeEligibility(context, "github", "admission");
    const unresolved = new Map<string, IntakeRequest[]>();
    const failedRepositories = new Set<string>();
    const failDiscovery = (error: unknown, repository: string) => {
      if (!(error instanceof GithubError)) throw error;
      const failure = intakeError(error);
      state.discoveryError ??= failure;
      view.githubError ??= failure.message;
      failedRepositories.add(repository);
      this.setReadiness(context, failure, repository);
    };
    const manualCandidate = (request: IntakeRequest, key: string, issue = request.issue, labels: string[] = []): IntakeCandidate => ({
      key, projectId, source: "manual", requestId: request.id, repository: request.openIssue ? issueRepository(issue, request.openIssue.repository) : null, issue,
      title: request.title, details: request.details, kind: request.kind, goesTo: request.goesTo, labels, at: request.createdAt,
      itemId: null, auditAcknowledged: false, routeAcknowledged: false,
    });
    const admitManual = (request: IntakeRequest, key: string, labels: string[]) => {
      stage.add(key);
      addManual(request, key);
      if (!claimKeys.has(key)) state.candidates.push(manualCandidate(request, key, request.issue, labels));
    };
    for (const request of requests) {
      const key = request.issue && request.openIssue ? sourceKeyOf(projectId, { kind: "github", repository: issueRepository(request.issue, request.openIssue.repository), number: request.issue.number })
        : sourceKeyOf(projectId, { kind: "manual", requestId: request.id });
      if (!request.outbox.acknowledged && intakeEligibility(context, "manual", "committed-audit")) {
        stage.add(key);
        state.requestAudits.push(request);
      }
      if (request.openIssue?.state === "abandoned") continue;
      if (request.openIssue && !request.issue) {
        blocked.set(key, { source: "manual", key, title: request.title, reason: holdReason ?? (manualAllowed ? "uncertain-create" : "source-off"), since: request.createdAt, resumeRequestId: request.id });
        if (discover && manualAllowed && request.openIssue.state === "in-flight") {
          const { repository } = request.openIssue;
          let group = unresolved.get(repository);
          if (!group) unresolved.set(repository, group = []);
          group.push(request);
        }
      } else if (manualAllowed) {
        if (!request.issue || request.issueLabels || claimKeys.has(key)) admitManual(request, key, request.issueLabels ?? []);
        else if (discover) {
          // Legacy confirmations predate the label snapshot; a failed refresh must not strand the request.
          const repository = request.openIssue!.repository;
          let labels: string[] = [];
          try {
            labels = (await this.github(context, repository).getIssue(request.issue.number))?.labels ?? [];
          } catch (error) {
            failDiscovery(error, repository);
          }
          admitManual(request, key, labels);
        }
      } else if (!blocked.has(key)) {
        blocked.set(key, { source: "manual", key, title: request.title, reason: holdReason ?? "source-off", since: request.createdAt });
      }
    }
    for (const [repository, group] of unresolved) {
      try {
        const matches = await this.github(context, repository).findIssuesByMarkers(group.map((request) => request.openIssue!.marker));
        for (const request of group) {
          const marker = request.openIssue!.marker;
          const issue = verifiedMarker(matches.get(marker), marker);
          if (!issue) continue;
          const requestKey = sourceKeyOf(projectId, { kind: "manual", requestId: request.id });
          const key = sourceKeyOf(projectId, { kind: "github", repository: issueRepository(issue, repository), number: issue.number });
          if (manualRows.has(key) || claimKeys.has(key)) continue;
          blocked.delete(requestKey);
          stage.delete(requestKey);
          stage.add(key);
          addManual(request, key, linkOf(issue));
          state.candidates.push({ ...manualCandidate(request, key, linkOf(issue), issue.labels), confirmCreate: true });
        }
      } catch (error) {
        failDiscovery(error, repository);
      }
    }
    if (discover && githubAllowed) {
      const repository = github.repository!.toLowerCase();
      try {
        const gh = this.github(context, repository);
        const labelIssues = await gh.listIssues({ state: "open", label: github.label });
        if (!failedRepositories.has(repository)) this.setReadiness(context, null, repository);
        const discovered = new Set<string>();
        for (const issue of labelIssues) {
          if (issue.state !== "open" || !labelMatches(issue.labels, github.label)) continue;
          const issueRepo = issueRepository(issue, repository);
          const key = sourceKeyOf(projectId, { kind: "github", repository: issueRepo, number: issue.number });
          if (itemKeys.has(key) || claimKeys.has(key) || manualRows.has(key) || discovered.has(key)) continue;
          discovered.add(key);
          // Unowned, copied or retired Conductor markers must not become ordinary GitHub work.
          if (issue.body.split(/\r?\n/).some((line) => intakeMarker.test(line))) {
            if (!blocked.has(key)) blocked.set(key, { source: "manual", key, title: issue.title, reason: "unverified-claim", since: issue.createdAt });
            continue;
          }
          stage.add(key);
          view.github.push({ ...linkOf(issue), source: "github", title: issue.title, labels: issue.labels, labeledAt: knownLabels.get(key) ?? null });
          state.candidates.push({
            key, projectId, source: "github", requestId: null, repository: issueRepo, issue: linkOf(issue), title: issue.title,
            details: issue.body, kind: kindFromLabels(issue.labels), goesTo: null, labels: issue.labels, at: issue.createdAt,
            itemId: null, auditAcknowledged: false, routeAcknowledged: false,
          });
        }
      } catch (error) {
        failDiscovery(error, repository);
      }
    }
    view.count = stage.size;
    view.work = view.count > 0;
    view.blocked = [...blocked.values()];
    if (!hold.held && !manualAllowed && !githubAllowed && !view.work) view.pausedReason = "intake-off";
    return state;
  }

  async recordPrecheckError(projectId: string, error: { code: string; message: string }): Promise<void> {
    // Another save was running. That is no fault of the sweep, and the next check is a minute away.
    if (error.code === BUSY_LOCK_CODE) return;
    const at = this.now();
    const hour = at.slice(0, 13);
    await this.deps.writer.recordOnce(JSON.stringify(["intake-precheck", projectId, error.code, hour]), {
      kind: "automation", action: "sweep-ran", text: "Intake sweep ran", meta: error.message, projectId, actor: "automation",
      data: { result: "error", reason: error.code, claimed: 0, automation: "Intake sweep" },
    }, at);
  }

  private async pendingFor(project: IntakeProject): Promise<IntakePendingView> {
    let inspection: IntakeInspection;
    try {
      inspection = await this.inspect(await this.contextFor(project));
    } catch (error) {
      await this.recordPrecheckError(project.projectId, intakeError(error)).catch(() => undefined);
      throw error;
    }
    // A failed audit append must not replace the precheck result (exit 0 with `githubError` stays exit 0).
    if (inspection.discoveryError) await this.recordPrecheckError(project.projectId, inspection.discoveryError).catch(() => undefined);
    return inspection.view;
  }

  async pending(scope: IntakeReadSelector = {}): Promise<IntakePendingView | AggregateIntakePendingView> {
    const input = readSelectorSchema.parse(scope);
    if (!input.allProjects) {
      const { allProjects: _, ...selector } = input;
      return this.pendingFor(await this.deps.resolveProject(selector));
    }
    if (!this.deps.listProjects) throw new IntakeStoreError("invalid-selector", "All-project reads are unavailable.");
    const projects = await this.deps.listProjects();
    const aggregate: AggregateIntakePendingView = { work: false, count: 0, paused: projects.length > 0, pausedReason: null, manual: [], github: [], blocked: [], githubError: null };
    let allHeld = projects.length > 0;
    for (const { projectId, projectName, projectPath } of projects) {
      const view = await this.pendingFor({ projectId, projectName, projectPath });
      aggregate.count += view.count;
      aggregate.paused &&= view.paused;
      allHeld &&= view.pausedReason === "paused" || view.pausedReason === "quiet-hours";
      aggregate.githubError ??= view.githubError;
      for (const row of view.manual) aggregate.manual.push({ ...row, projectId, projectName });
      for (const row of view.github) aggregate.github.push({ ...row, projectId, projectName });
      for (const row of view.blocked) aggregate.blocked.push({ ...row, projectId, projectName });
    }
    aggregate.work = aggregate.count > 0;
    aggregate.pausedReason = aggregate.paused ? "paused" : allHeld ? "quiet-hours" : null;
    return aggregate;
  }

  async factoryPending(scope: ProjectSelector = {}): Promise<FactoryPendingView> {
    const { manual: _manual, github: _github, ...view } = await this.pending(selectorSchema.parse(scope));
    return view;
  }
}
