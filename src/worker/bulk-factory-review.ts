import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { z } from "zod";
import { ApprovalError } from "../shared/approvals";
import type { BulkFactoryResult, BulkFactoryReview } from "../shared/bulk-factory";
import type { OrcaWorker } from "./adapter";
import type { Api } from "./api";
import { fromPanel, type OwnerRegistry } from "./approval-grants";
import { boardProjectRoots, type BoardProjectRoot } from "./board-api";
import { factoryControlRevision, type FactoryState } from "./factory-state";

const proposal = z.strictObject({ action: z.enum(["pause", "resume"]), projectId: z.string().min(1).optional() });
const decision = z.strictObject({ token: z.uuid(), approve: z.boolean() });
const empty = z.strictObject({});
const lifetime = 60_000;
const stale = "This factory review expired or changed. Refresh and review the action again.";
const changedProject = "The project or its factory state changed after review.";
const expired = "The factory review expired. Nothing was changed.";
const wrongScope = "Focus the reviewed project or select All projects before approving.";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Action = BulkFactoryReview["action"];
type Catalog = BoardProjectRoot[];
type Snapshot = BulkFactoryReview["projects"][number] & { path: string; revision: string; generation: string | null };
type Pending = {
  action: Action;
  projectId: string | undefined;
  projects: Snapshot[];
  expiresAt: number;
  tokens: Map<string, string>;
  current(): boolean;
  clear(): void;
  resolve(value: BulkFactoryResult | null): void;
  reject(error: unknown): void;
};

function dashboard(context: unknown): string {
  if (fromPanel(context) && context && typeof context === "object" && "panel" in context) {
    const { panel } = context;
    if (panel && typeof panel === "object" && "id" in panel && typeof panel.id === "string" && panel.id) return panel.id;
  }
  throw new Error("Open the Conductor sidebar to review factory changes.");
}

async function sameProject(catalog: Catalog, bound: Snapshot): Promise<boolean> {
  const row = catalog.find(({ projectId }) => projectId === bound.projectId);
  return !!row && !row.ambiguous && row.name === bound.name && row.path === bound.path
    && await realpath(row.path).catch(() => null) === bound.root;
}

/** A proposal carries intent only. The worker binds recipients; an addressed dashboard decides. */
export function registerBulkFactoryReview(orca: Pick<OrcaWorker, "host" | "panels">, state: FactoryState,
  owner: Pick<OwnerRegistry, "executeReviewedFactoryControl">,
  api: Pick<Api, "factoryStatus" | "panelScope">, fromBoard: (panel: unknown) => boolean,
  focusedProject: () => Promise<string | null>) {
  const { panels } = orca;
  let pending: Pending | undefined;
  let active = false;
  let stopped = false;
  let scopeGeneration = 0;
  const notify = () => {
    try { panels.post("bulk-factory-review-changed", null); } catch { /* Frames also read on mount. */ }
  };
  const cancel = (entry: Pending, reason = stale) => {
    if (pending !== entry) return;
    entry.clear();
    entry.reject(new Error(reason));
  };
  const requireBoard = (panel: unknown) => {
    if (!fromBoard(panel)) throw new Error("This operation is only available in the Factory Board.");
  };
  const catalog = () => boardProjectRoots(orca);
  const inScope = async (projectId: string | undefined) =>
    await api.panelScope() || (projectId !== undefined && await focusedProject() === projectId);
  const inspect = async (projectId: string | undefined) => {
    if (projectId === undefined && !await api.panelScope()) throw new Error("Select All projects before reviewing factory changes.");
    const rows = await catalog();
    const targets = projectId === undefined ? rows : rows.filter((row) => row.projectId === projectId);
    if (!targets.length) throw new Error(projectId === undefined ? "There are no local projects to review." : changedProject);
    const roots = new Set<string>();
    const selected = [];
    for (const { ambiguous, ...row } of targets.sort((a, b) => a.projectId.localeCompare(b.projectId))) {
      if (ambiguous) throw new Error(`The project identity for ${row.name} is ambiguous.`);
      const root = await realpath(row.path).catch(() => { throw new Error(`Could not resolve the project root for ${row.name}.`); });
      if (roots.has(root)) throw new Error(`More than one project uses the root ${root}.`);
      roots.add(root);
      selected.push({ ...row, root });
    }
    const saved = await state.readFactoryState();
    if (!saved.ok) throw new Error(saved.error.message);
    return selected.map((row): Snapshot => {
      const project = Object.hasOwn(saved.state.projects, row.projectId) ? saved.state.projects[row.projectId]! : null;
      if (project?.resume) throw new Error(`${row.name} already has a resume in progress.`);
      return { ...row, paused: project?.paused ?? false, revision: factoryControlRevision(project),
        generation: project?.paused ? project.pauseGeneration ?? project.since : null };
    });
  };

  const subscriptions = [
    panels.handle("api.bulkFactoryBusy", (input, context) => {
      requireBoard(context?.panel);
      empty.parse(input);
      return active;
    }),
    panels.handle("api.proposeBulkFactory", async (input, context) => {
      requireBoard(context?.panel);
      const { action, projectId } = proposal.parse(input);
      if (active) throw new Error("A factory review is already in progress in the Conductor sidebar.");
      const signal = context.signal;
      const generation = scopeGeneration;
      const current = () => !stopped && !signal?.aborted && (projectId !== undefined || generation === scopeGeneration);
      if (!current()) throw new Error(stale);
      active = true;
      notify();
      try {
        const projects = await inspect(projectId);
        if (!current()) throw new Error(stale);
        if (projects.every(({ paused }) => paused) !== (action === "resume")) throw new Error(stale);
        return await new Promise<BulkFactoryResult | null>((resolve, reject) => {
          const abort = () => cancel(entry);
          const expiresAt = Date.now() + lifetime;
          const timer = setTimeout(() => cancel(entry, projectId === undefined ? stale : expired), lifetime);
          timer.unref?.();
          const entry: Pending = {
            action, projectId, projects, expiresAt, tokens: new Map(), resolve, reject,
            current: () => current() && Date.now() < expiresAt,
            clear() {
              pending = undefined;
              clearTimeout(timer);
              signal?.removeEventListener("abort", abort);
              notify();
            },
          };
          pending = entry;
          signal?.addEventListener("abort", abort, { once: true });
          notify();
        });
      } finally {
        active = false;
        notify();
      }
    }),
    panels.handle("api.bulkFactoryReview", (input, context) => {
      const id = dashboard(context);
      empty.parse(input);
      const entry = pending;
      if (!entry?.current()) return false;
      const token = entry.tokens.get(id) ?? randomUUID();
      entry.tokens.set(id, token);
      const projects = entry.projects.map(({ projectId, name, root, paused }) => ({ projectId, name, root, paused }));
      panels.post("bulk-factory-review", { token, action: entry.action, projects, expiresAt: entry.expiresAt,
        ...(entry.projectId !== undefined && { projectId: entry.projectId }) } satisfies BulkFactoryReview, { panel: id });
      return true;
    }),
    panels.handle("api.answerBulkFactory", async (input, context) => {
      const id = dashboard(context);
      const { token, approve } = decision.parse(input);
      const entry = pending;
      if (!entry || entry.tokens.get(id) !== token) throw new Error(stale);
      entry.clear(); // All tokens are consumed before awaiting anything.
      const staleReason = () => entry.projectId !== undefined && Date.now() >= entry.expiresAt ? expired : stale;
      if (!entry.current()) {
        const error = new Error(staleReason());
        entry.reject(error);
        throw error;
      }
      if (!approve) { entry.resolve(null); return null; }
      try {
        const inspected = await inspect(entry.projectId);
        if (JSON.stringify(inspected) !== JSON.stringify(entry.projects)) {
          throw new Error(entry.projectId === undefined ? stale : changedProject);
        }
        if (!await inScope(entry.projectId)) throw new Error(entry.projectId === undefined ? stale : wrongScope);
        if (!entry.current()) throw new Error(staleReason());
        const result = await execute(entry, context);
        entry.resolve(result);
        return result;
      } catch (error) {
        entry.reject(error);
        throw error;
      }
    }),
  ];

  async function execute({ projects, action, projectId: target }: Pending, context: unknown): Promise<BulkFactoryResult> {
    const writeErrors = new Map<string, string>();
    for (const project of projects) {
      const { projectId, path, generation } = project;
      try {
        const result = await owner.executeReviewedFactoryControl(action === "pause" ? "pauseAsOwner" : "resume", projectId, context, {
          path, generation,
          // FactoryState calls this under its admission and state locks. Focus can refuse, never retarget.
          guard: async (current) => {
            if (factoryControlRevision(current) !== project.revision || !await sameProject(await catalog(), project)) {
              throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", changedProject);
            }
            if (target !== undefined && !await inScope(target)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", wrongScope);
          },
        });
        if (!result.ok) writeErrors.set(projectId, result.error);
      } catch (error) { writeErrors.set(projectId, message(error)); }
    }
    const reads = await Promise.allSettled(projects.map(async ({ projectId }) => api.factoryStatus({ projectId })));
    const latest = await catalog().catch(() => null);
    const matches = await Promise.all(projects.map((row) => latest ? sameProject(latest, row) : false));
    return {
      matchingCatalog: (target !== undefined || latest?.length === projects.length) && matches.every(Boolean),
      projects: projects.map(({ projectId, name, root }, index) => {
        const read = reads[index]!;
        const writeError = writeErrors.get(projectId) ?? null;
        const status = read.status === "fulfilled" ? read.value : null;
        const paused = matches[index] && status?.ok && status.projectId === projectId ? status.paused : null;
        const readError = read.status === "rejected" ? message(read.reason) : status && !status.ok ? status.error.message
          : paused === null ? "Could not verify the current state of the reviewed project."
          : paused !== (action === "pause") ? "The verified state does not match the requested action." : null;
        return { projectId, name, root, paused, writeError, readError };
      }),
    };
  }

  return {
    leaveAllProjects() { ++scopeGeneration; if (pending && pending.projectId === undefined) cancel(pending); },
    stop() {
      stopped = true;
      if (pending) cancel(pending);
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}
