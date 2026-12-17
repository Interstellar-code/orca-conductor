import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BoardProjectView } from "../src/shared/board-views";
import type { OrcaWorker } from "../src/worker/adapter";
import { registerBulkFactoryReview } from "../src/worker/bulk-factory-review";
import { FactoryState } from "../src/worker/factory-state";
import { fixtureFor, type BoardScenario } from "./board-fixtures";

type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
type Surface = "board" | "sidebar";

/** Actual review handlers with an addressed fake host and recorded writes to isolated factory state. */
export async function factoryReviewHost(root: string, scenario: BoardScenario,
  post: OrcaWorker["panels"]["post"], beforeRead?: () => Promise<void>) {
  const fixture = fixtureFor(scenario);
  const projects = fixture.projects.map(({ projectId, name }: BoardProjectView) => ({
    id: projectId, name, path: join(root, projectId), hostId: "local",
  }));
  const stateRoot = join(root, "state");
  const state = new FactoryState(stateRoot, join(stateRoot, "plugin"));
  const writes: { projectId: string; paused: boolean }[] = [];
  const at = "2026-12-08T17:00:00Z";
  for (const { id, path } of projects) {
    await mkdir(path, { recursive: true });
    const status = fixture.status(id);
    if (status.ok && status.paused) {
      const seeded = await state.setPaused(id, true, at, "panel");
      if (!seeded.ok) throw new Error(seeded.error.message);
    }
  }
  const handlers = new Map<string, Handler>();
  const board = { id: "board", surface: "editor", contributionId: "factory-board" };
  const sidebar = { id: "sidebar", surface: "panel", contributionId: "dashboard" };
  let focused = "web";
  let all = fixture.allProjects;
  const review = registerBulkFactoryReview({
    host: {
      has: (method) => method === "project.list",
      async call<T>(method: string): Promise<T> {
        if (method !== "project.list") throw new Error(`Unknown host call: ${method}`);
        return { projects } as T;
      },
    },
    panels: { post, handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } },
  }, state, {
    async executeReviewedFactoryControl(action, projectId, _context, { guard }) {
      const paused = action === "pauseAsOwner";
      const changed = await state.setPaused(projectId, paused, at, "panel", guard);
      if (!changed.ok) throw new Error(changed.error.message);
      if (changed.changed) writes.push({ projectId, paused });
      return { ok: true };
    },
  }, {
    async panelScope() { return all; },
    async factoryStatus({ projectId } = {}) {
      if (!projectId) throw new Error("Missing fixture project ID.");
      await beforeRead?.();
      const [status, saved] = [fixture.status(projectId), await state.isPaused(projectId)];
      return status.ok && saved.ok ? { ...status, paused: saved.paused, pausedSince: saved.since } : !saved.ok ? saved : status;
    },
  }, (panel) => panel === board, async () => focused);

  return {
    writes,
    scope(allProjects: boolean, projectId: string) {
      if (all && !allProjects) review.leaveAllProjects();
      all = allProjects;
      focused = projectId;
    },
    request(name: string, input: unknown, surface: Surface) {
      const handler = handlers.get(name);
      if (!handler) throw new Error(`Unknown factory review request: ${name}`);
      return handler(input, { panel: surface === "board" ? board : sidebar } as unknown as Parameters<Handler>[1]);
    },
    stop: review.stop,
  };
}
