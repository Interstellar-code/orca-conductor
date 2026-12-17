import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { boardRouteSchema, type BoardProjectView, type BoardRoute } from "../shared/board-views";
import { PROJECT_DIR } from "../shared/team";
import type { ProjectSelector } from "../shared/views";
import type { OrcaAdapter } from "./adapter";
import { factoryRoot } from "./factory-root";

const inputSchema = z.strictObject({
  projectId: z.string().min(1).optional(),
  workspacePath: z.string().refine(isAbsolute).optional(),
  route: boardRouteSchema.optional(),
});
const relative = `${PROJECT_DIR}/runs/factory.factory-board.json`;

type BoardFailure = { ok: false; error: { code: string; path: string; message: string } };
type BoardOpenResult = { ok: true } | BoardFailure;

async function boardFile(root: string, projectId: string): Promise<void> {
  await mkdir(join(root, PROJECT_DIR, "runs"), { recursive: true });
  const writeOnce = async (path: string, contents: string) => {
    await writeFile(path, contents, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  };
  await writeOnce(join(root, PROJECT_DIR, ".gitignore"), "# Conductor plugin: run report links are local; team files are shared.\nruns/\n");
  await writeOnce(join(root, relative), JSON.stringify({ conductorBoard: "factory", projectId, note: "Opens the Conductor factory board." }, null, 2) + "\n");
}

export type BoardProjectRoot = BoardProjectView & { path: string; ambiguous: boolean };

export async function boardProjectRoots(orca: Pick<OrcaAdapter["orca"], "host">): Promise<BoardProjectRoot[]> {
  const { projects } = await orca.host.call<{ projects: { id: string; name?: string; path?: string | null; hostId: string; hidden?: boolean }[] }>("project.list", {});
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of projects) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return projects.flatMap((project) => project.hostId === "local" && !project.hidden && project.path && isAbsolute(project.path)
    ? [{ projectId: project.id, name: project.name || project.id, path: project.path, ambiguous: !project.id || duplicates.has(project.id) }] : []);
}

/** Navigation is a project-keyed, in-memory mailbox, not an authorization channel. */
export function createBoardApi({ adapter, changed }: { adapter: OrcaAdapter; changed: (projectId: string) => void }) {
  const routes = new Map<string, BoardRoute>();
  return {
    openBoard: async (input: ProjectSelector & { route?: BoardRoute } = {}): Promise<BoardOpenResult> => {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) return { ok: false, error: { code: "invalid_selector", path: "", message: "Select a project and a valid factory board route." } };
      const { route, ...selector } = parsed.data;
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) return project;
      try {
        const workspaces = await adapter.listWorkspaces();
        const workspace = workspaces.find((row) => row.projectId === project.projectId && row.path === project.root && (row.hostId === "local" || row.hostId === null));
        if (!workspace) return { ok: false, error: { code: "no_project", path: project.root, message: "The project's root workspace is not available in Orca." } };
        await boardFile(project.root, project.projectId);
        // The board lives in the root workspace: show it first, or a click from a worktree opens the tab out of sight.
        await adapter.orca.host.call("workspace.open", { workspaceId: workspace.id });
        await adapter.openFile(workspace.id, relative);
        if (route) {
          routes.set(project.projectId, route);
          changed(project.projectId);
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, error: { code: "host_failed", path: project.root, message: error instanceof Error ? error.message : String(error) } };
      }
    },
    boardProjects: async (): Promise<BoardProjectView[]> =>
      (await boardProjectRoots(adapter.orca)).map(({ projectId, name }) => ({ projectId, name })),
    boardRoute: async ({ projectId }: { projectId: string }): Promise<BoardRoute | null> => {
      const route = routes.get(projectId) ?? null;
      routes.delete(projectId);
      return route;
    },
  };
}
