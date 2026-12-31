import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import type { FactoryRootErrorCode, FactoryServiceError, ProjectSelector } from "../shared/views";
import type { OrcaAdapter } from "./adapter";

type ProjectRow = { id: string; path?: string | null; hostId: string };
/** `workspaceId` is set only when a workspace was selected and Orca lists it. */
export type FactoryProject = { ok: true; projectId: string; root: string; workspaceId?: string };
export type FactoryRootResult = FactoryProject | { ok: false; error: FactoryServiceError<FactoryRootErrorCode> };

type RootAdapter = Pick<OrcaAdapter, "orca" | "listWorkspaces" | "focusedWorkspace">;
const selectorSchema = z.object({
  projectId: z.string().min(1).optional(),
  workspacePath: z.string().refine(isAbsolute).optional(),
  allProjects: z.never().optional(),
});
const messages: Record<FactoryRootErrorCode, string> = {
  no_project: "No Orca project with a root checkout matches this selection.",
  remote_project: "Factory settings and workstreams require a local Orca project.",
  ambiguous: "More than one Orca project matches this selection. Select a project id.",
  invalid_selector: "Select one Orca project by id or absolute workspace path.",
  host_failed: "Could not resolve the project from the Orca host.",
};

function failure(code: FactoryRootErrorCode, path = ""): FactoryRootResult {
  return { ok: false, error: { code, path, message: messages[code] } };
}

export async function factoryRoot(adapter: RootAdapter, selector: ProjectSelector = {}): Promise<FactoryRootResult> {
  const parsed = selectorSchema.safeParse(selector);
  if (!parsed.success) return failure("invalid_selector");
  const { projectId, workspacePath } = parsed.data;
  try {
    const { projects } = await adapter.orca.host.call<{ projects: ProjectRow[] }>("project.list", {});
    let candidates: string[];
    if (projectId !== undefined) {
      candidates = [projectId];
    } else if (workspacePath !== undefined) {
      const workspaces = await adapter.listWorkspaces();
      const nearest = new Set<string>();
      let distance = Number.POSITIVE_INFINITY;
      for (const { projectId: id, path } of [
        ...projects.map((project) => ({ projectId: project.id, path: project.path })),
        ...workspaces,
      ]) {
        if (!id || !path || !isAbsolute(path)) continue;
        const child = relative(path, workspacePath);
        if (isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`)) continue;
        const depth = child === "" ? 0 : child.split(sep).length;
        if (depth > distance) continue;
        if (depth < distance) nearest.clear();
        distance = depth;
        nearest.add(id);
      }
      candidates = [...nearest];
    } else {
      const focused = (await adapter.focusedWorkspace())?.workspaceId;
      if (!focused) return failure("no_project");
      const delimiter = focused.indexOf("::");
      const hintedId = delimiter > 0 ? focused.slice(0, delimiter) : undefined;
      if (hintedId && projects.some((project) => project.id === hintedId)) {
        candidates = [hintedId];
      } else {
        const workspaces = await adapter.listWorkspaces();
        candidates = workspaces.flatMap((row) => row.id === focused && row.projectId ? [row.projectId] : []);
      }
    }
    const matches = projects.filter((project) => candidates.includes(project.id));
    if (matches.length > 1) return failure("ambiguous", workspacePath);
    const [project] = matches;
    if (!project) return failure("no_project", workspacePath);
    if (project.hostId !== "local") return failure("remote_project", project.path ?? workspacePath);
    if (!project.path || !isAbsolute(project.path)) return failure("no_project", project.path ?? workspacePath);
    return { ok: true, projectId: project.id, root: project.path };
  } catch {
    return failure("host_failed", workspacePath);
  }
}
