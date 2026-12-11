import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { validateFactoryPaths, validateStateFile, workLockDir } from "../shared/paths";
import type { FactoryServiceError } from "../shared/views";
import { isTimestamp } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, type WorkLock } from "./work-lock";
import { holdsFlowLease, type FlowLease } from "./work-items";

const timestamp = z.string().refine(isTimestamp);
const operation = z.string().min(1);
const projectStateSchema = z.strictObject({
  paused: z.boolean(),
  since: timestamp.nullable(),
  updatedAt: timestamp,
  resume: z.strictObject({ operationId: operation, startedAt: timestamp }).nullable().default(null),
  completedResumeIds: z.array(operation).optional(),
}).refine(({ paused, since, resume }) => paused ? since !== null : since === null && resume === null);
const stateSchema = z.strictObject({ version: z.literal(1), projects: z.record(z.string().min(1), projectStateSchema) });
type State = z.infer<typeof stateSchema>;
type ProjectState = z.infer<typeof projectStateSchema>;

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

  constructor(private readonly root: string, private readonly namespace: string) {
    this.path = join(root, "factory-state.json");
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

  setPaused(projectId: string, paused: boolean, now: string): Promise<Change> {
    return this.update(projectId, now, (project) => {
      if ((project?.paused ?? false) === paused) return undefined;
      if (project?.resume) return this.failure("resume_pending");
      return { ...project, paused, since: paused ? now : null, updatedAt: now, resume: null };
    });
  }

  beginResume(projectId: string, operationId: string, now: string): Promise<Change> {
    operation.parse(operationId);
    return this.update(projectId, now, (project) => {
      if (project?.completedResumeIds?.includes(operationId) || project?.resume?.operationId === operationId) return undefined;
      if (project?.resume) return this.failure("resume_pending");
      if (!project?.paused) return this.failure("resume_mismatch");
      return { ...project, resume: { operationId, startedAt: now }, updatedAt: now };
    });
  }

  finishResume(projectId: string, operationId: string, now: string, lease?: FlowLease): Promise<Change> {
    operation.parse(operationId);
    return this.update(projectId, now, (project) => {
      if (project?.completedResumeIds?.includes(operationId)) return undefined;
      if (!project || project.resume?.operationId !== operationId) return this.failure("resume_mismatch");
      return { paused: false, since: null, updatedAt: now, resume: null, completedResumeIds: [...(project.completedResumeIds ?? []), operationId] };
    }, lease);
  }

  private async update(projectId: string, now: string, mutate: (project: ProjectState | null) => ProjectState | Failure | undefined,
    lease?: FlowLease): Promise<Change> {
    if (!projectId || !isTimestamp(now)) throw new Error("Project id and a valid state timestamp are required.");
    // Always take the namespace admission lock before the root lock. Different
    // namespaces share one state file and must serialize its read/modify/write.
    if (lease && !holdsFlowLease(lease, workLockDir(this.namespace))) throw new Error("Resume needs the live namespace admission lock.");
    const admissionLock = lease ? undefined : await acquireWorkLock(this.namespace, { stateRoot: this.root });
    let rootLock: WorkLock | undefined;
    try {
      rootLock = await acquireWorkLock(this.root);
      const current = await this.readFactoryState();
      if (!current.ok) return current;
      const { state } = current;
      const previous = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : null;
      const next = mutate(previous);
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
