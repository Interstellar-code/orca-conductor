import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { validateFactoryPaths, validateStateFile, workLockDir } from "../shared/paths";
import type { FactoryServiceError } from "../shared/views";
import { isTimestamp, type WorkItem } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { EventLog } from "./event-log";
import { FactoryWriter } from "./factory-writer";
import { acquireWorkLock, type WorkLock } from "./work-lock";
import { holdsFlowLease, WorkItems, type FlowLease } from "./work-items";

const timestamp = z.string().refine(isTimestamp);
const operation = z.string().min(1);
const auditSchema = z.strictObject({
  id: operation, action: z.enum(["paused", "resumed"]), at: timestamp, heldCount: z.int().nonnegative(),
  source: z.enum(["panel", "cli", "socket"]).optional(),
});
const projectStateSchema = z.strictObject({
  paused: z.boolean(),
  since: timestamp.nullable(),
  updatedAt: timestamp,
  resume: z.strictObject({ operationId: operation, startedAt: timestamp, source: z.enum(["panel", "cli", "socket"]).optional() }).nullable().default(null),
  completedResumeIds: z.array(operation).optional(),
  pauseGeneration: operation.optional(),
  outbox: z.array(auditSchema).optional(),
}).refine(({ paused, since, resume }) => paused ? since !== null : since === null && resume === null);
const stateSchema = z.strictObject({ version: z.literal(1), projects: z.record(z.string().min(1), projectStateSchema) });
type State = z.infer<typeof stateSchema>;
type ProjectState = z.infer<typeof projectStateSchema>;
export type FactoryControlGuard = (state: ProjectState | null) => Promise<void>;
export type ReviewedFactoryControl = { path: string; generation: string | null; guard: FactoryControlGuard };

export function factoryControlRevision(state: ProjectState | null): string {
  return JSON.stringify([state?.paused, state?.since, state?.updatedAt, state?.pauseGeneration, state?.resume]);
}

export function factoryResumeId(generation: string | null, operationId: string): string {
  return generation === null ? operationId : `factory-resume:${generation}:${operationId}`;
}

type Audit = z.infer<typeof auditSchema>;
interface AuditPorts {
  writer: Pick<FactoryWriter, "recordOnce">;
  items: Pick<WorkItems, "all">;
}

export function factoryHeldCount(items: readonly WorkItem[], projectId: string): number {
  return items.reduce((count, item) => count + Number(item.projectId === projectId && Boolean(item.flow?.held)), 0);
}

const messages = {
  state_unreadable: "Factory state is unreadable. Factory starts are paused.",
  state_write_failed: "Could not save factory state.",
  resume_pending: "A different resume operation is pending.",
  resume_mismatch: "No matching resume operation is pending.",
} as const;
type Failure<C extends keyof typeof messages = keyof typeof messages> = { ok: false; error: FactoryServiceError<C> };
type Change = { ok: true; changed: boolean; state: ProjectState | null } | Failure;

export class FactoryState {
  private readonly path: string;
  private readonly audit: AuditPorts;

  constructor(private readonly root: string, private readonly namespace: string, audit?: AuditPorts, private readonly waitMs?: number) {
    this.path = join(root, "factory-state.json");
    if (audit) this.audit = audit;
    else {
      const items = new WorkItems(namespace, { stateRoot: root, waitMs: this.waitMs });
      this.audit = { items, writer: new FactoryWriter(items, new EventLog(namespace, { stateRoot: root, waitMs: this.waitMs }), () => new Date().toISOString()) };
    }
  }

  private failure<C extends keyof typeof messages>(code: C): Failure<C> {
    return { ok: false, error: { code, path: this.path, message: messages[code] } };
  }

  async readFactoryState(): Promise<{ ok: true; state: State } | Failure<"state_unreadable">> {
    try {
      validateFactoryPaths(this.root, this.namespace);
      if (!validateStateFile(this.path)) return { ok: true, state: { version: 1, projects: {} } };
      const state = stateSchema.parse(JSON.parse(await readFile(this.path, "utf8")));
      return { ok: true, state };
    } catch {
      return this.failure("state_unreadable");
    }
  }

  async isPaused(projectId: string): Promise<
    { ok: true; paused: boolean; since: string | null; resume: ProjectState["resume"] }
    | (Failure<"state_unreadable"> & { paused: true; since: null; resume: null })
  > {
    const result = await this.readFactoryState();
    if (!result.ok) return { ...result, paused: true, since: null, resume: null };
    const project = Object.hasOwn(result.state.projects, projectId) ? result.state.projects[projectId] : undefined;
    return { ok: true, paused: project?.paused ?? false, since: project?.since ?? null, resume: project?.resume ?? null };
  }

  setPaused(projectId: string, paused: boolean, now: string, source: "panel" | "cli" | "socket" = "socket", guard?: FactoryControlGuard): Promise<Change> {
    return this.update(projectId, now, async (project) => {
      if (guard) await guard(project);
      if ((project?.paused ?? false) === paused) return undefined;
      if (project?.resume) return this.failure("resume_pending");
      const next = { ...project, paused, since: paused ? now : null, updatedAt: now, resume: null,
        ...(paused && { pauseGeneration: randomUUID() }) };
      return paused ? this.withAudit(next, projectId, randomUUID(), "paused", now, source) : next;
    });
  }

  async prepareResumeId(projectId: string, operationId: string): Promise<string | null> {
    operation.parse(operationId);
    const current = await this.readFactoryState();
    if (!current.ok) return null;
    const project = Object.hasOwn(current.state.projects, projectId) ? current.state.projects[projectId] : undefined;
    return factoryResumeId(project?.paused ? project.pauseGeneration ?? project.since : null, operationId);
  }

  beginResume(projectId: string, operationId: string, now: string, source?: "panel" | "cli" | "socket", guard?: FactoryControlGuard): Promise<Change> {
    operation.parse(operationId);
    return this.update(projectId, now, async (project) => {
      if (guard) await guard(project);
      if (project?.completedResumeIds?.includes(operationId) || project?.resume?.operationId === operationId) return undefined;
      if (project?.resume) return this.failure("resume_pending");
      if (!project?.paused || !operationId.startsWith(`factory-resume:${project.pauseGeneration ?? project.since}:`)) return this.failure("resume_mismatch");
      return { ...project, resume: { operationId, startedAt: now, ...(source && { source }) }, updatedAt: now };
    });
  }

  finishResume(projectId: string, operationId: string, now: string, lease?: FlowLease): Promise<Change> {
    operation.parse(operationId);
    return this.update(projectId, now, async (project) => {
      if (project?.completedResumeIds?.includes(operationId)) return undefined;
      if (!project || project.resume?.operationId !== operationId) return this.failure("resume_mismatch");
      return this.withAudit({ ...project, paused: false, since: null, updatedAt: now, resume: null,
        // Only the most recent 200 operations are replayable; older IDs are no longer recognized.
        completedResumeIds: [...(project.completedResumeIds ?? []), operationId].slice(-200) }, projectId, operationId, "resumed", now, project.resume.source);
    }, lease);
  }

  private async withAudit(project: ProjectState, projectId: string, operationId: string, action: Audit["action"], at: string, source?: Audit["source"]): Promise<ProjectState> {
    const row: Audit = { id: `factory:${JSON.stringify([projectId, action, operationId])}`, action, at,
      heldCount: factoryHeldCount(await this.audit.items.all(), projectId), ...(source && { source }) };
    return { ...project, outbox: [...(project.outbox ?? []), row] };
  }

  /** Append with the original identity and time, without holding either state lock. */
  async recoverAudit(): Promise<{ ok: true } | Failure> {
    const current = await this.readFactoryState();
    if (!current.ok) return current;
    for (const [projectId, { outbox }] of Object.entries(current.state.projects)) {
      for (const row of outbox ?? []) {
        const attribution = row.action === "paused" && row.source === "socket"
          ? { kind: "conductor", action: "paused", actor: "socket", text: "Factory paused by an unverified socket request" } as const
          : { kind: "you", action: row.action, actor: "user", text: row.action === "resumed" ? "Factory resumed"
            : row.source === "cli" ? "Factory paused from the CLI" : "Factory paused" } as const;
        await this.audit.writer.recordOnce(row.id, {
          ...attribution, projectId,
          meta: `${row.heldCount} held`, data: { heldCount: row.heldCount, ...(row.source && { source: row.source }) },
        }, row.at);
        const ack = await this.update(projectId, row.at, (project) => {
          if (!project?.outbox?.some(({ id }) => id === row.id)) return;
          const rest = project.outbox.filter(({ id }) => id !== row.id);
          return { ...project, outbox: rest.length ? rest : undefined };
        });
        if (!ack.ok) return ack;
      }
    }
    return { ok: true };
  }

  private async update(projectId: string, now: string,
    mutate: (project: ProjectState | null) => ProjectState | Failure | undefined | Promise<ProjectState | Failure | undefined>,
    lease?: FlowLease): Promise<Change> {
    if (!projectId || !isTimestamp(now)) throw new Error("Project id and a valid state timestamp are required.");
    // Always take the namespace admission lock before the root lock. Different
    // namespaces share one state file and must serialize its read/modify/write.
    if (lease && !holdsFlowLease(lease, workLockDir(this.namespace))) throw new Error("Resume needs the live namespace admission lock.");
    const admissionLock = lease ? undefined : await acquireWorkLock(this.namespace, { stateRoot: this.root, waitMs: this.waitMs });
    let rootLock: WorkLock | undefined;
    try {
      rootLock = await acquireWorkLock(this.root, { waitMs: this.waitMs });
      const current = await this.readFactoryState();
      if (!current.ok) return current;
      const { state } = current;
      const previous = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : null;
      const next = await mutate(previous);
      if (!next) return { ok: true, changed: false, state: previous };
      if ("error" in next) return next;
      try {
        state.projects = { ...state.projects, [projectId]: next };
        await writeAtomic(this.path, `${JSON.stringify(state, null, 2)}\n`);
      } catch {
        return this.failure("state_write_failed");
      }
      return { ok: true, changed: true, state: next };
    } finally {
      try {
        await rootLock?.release();
      } finally {
        await admissionLock?.release();
      }
    }
  }
}
