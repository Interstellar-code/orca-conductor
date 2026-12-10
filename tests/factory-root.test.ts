import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrcaAdapter, WorkspaceRow } from "../src/worker/adapter";
import { factoryRoot } from "../src/worker/factory-root";
import { readFactorySettings } from "../src/worker/factory-settings";

function adapterFor(projects: { id: string; path?: string; hostId: string }[], workspaces: WorkspaceRow[], focusedId: string | null) {
  const call = vi.fn(async () => ({ projects }));
  const listWorkspaces = vi.fn(async () => workspaces);
  const focusedWorkspace = vi.fn(async () => focusedId ? { workspaceId: focusedId, branch: "stage", displayName: "Stage", terminals: [] } : null);
  const adapter = { orca: { host: { call } }, listWorkspaces, focusedWorkspace } as unknown as OrcaAdapter;
  return { adapter, call, listWorkspaces, focusedWorkspace };
}

describe("factory project root", () => {
  let dir: string;
  let root: string;
  let stage: string;
  let workspace: WorkspaceRow;

  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), "factory-root-"));
    root = join(dir, "project");
    stage = join(dir, "stage");
    workspace = { id: `project-a::${stage}`, projectId: "project-a", path: stage, hostId: "local", kind: "worktree", name: "Stage", branch: "stage" };
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses the project root for a focused worktree or explicit workspace path", async () => {
    for (const [checkout, label] of [[root, "root-only"], [stage, "do-not-read"]]) {
      await mkdir(join(checkout, ".conductor"), { recursive: true });
      await writeFile(join(checkout, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { label } } }));
    }
    const { adapter } = adapterFor([{ id: "project-a", path: root, hostId: "local" }], [workspace], workspace.id);
    for (const selector of [{}, { workspacePath: stage }, { workspacePath: join(stage, "src") }]) {
      const resolved = await factoryRoot(adapter, selector);
      expect(resolved).toEqual({ ok: true, projectId: "project-a", root });
      if (!resolved.ok) throw new Error(resolved.error.message);
      expect(await readFactorySettings(resolved.root)).toMatchObject({ ok: true, settings: { intake: { github: { label: "root-only" } } } });
    }
  });

  it("uses an explicit Orca id before considering a workspace or focus", async () => {
    const { adapter, listWorkspaces, focusedWorkspace } = adapterFor([{ id: "project-a", path: root, hostId: "local" }], [], null);
    expect(await factoryRoot(adapter, { projectId: "project-a", workspacePath: stage })).toEqual({ ok: true, projectId: "project-a", root });
    expect(listWorkspaces).not.toHaveBeenCalled();
    expect(focusedWorkspace).not.toHaveBeenCalled();
  });

  it("rejects remote, missing, ambiguous and aggregate targets without guessing a checkout", async () => {
    const listing = [{ id: "project-a", path: root, hostId: "local" }, { id: "remote", path: root, hostId: "ssh" }, { id: "missing", hostId: "local" }];
    const { adapter } = adapterFor(listing, [workspace], null);
    expect(await factoryRoot(adapter, { projectId: "remote" })).toMatchObject({ ok: false, error: { code: "remote_project" } });
    expect(await factoryRoot(adapter, { projectId: "missing" })).toMatchObject({ ok: false, error: { code: "no_project" } });
    expect(await factoryRoot(adapter, { workspacePath: root })).toMatchObject({ ok: false, error: { code: "ambiguous" } });
    expect(await factoryRoot(adapter)).toMatchObject({ ok: false, error: { code: "no_project" } });
    expect(await factoryRoot(adapter, { allProjects: true } as never)).toMatchObject({ ok: false, error: { code: "invalid_selector" } });
  });

  it("retains a project.list failure as a host error, not no_project", async () => {
    const { adapter, call } = adapterFor([], [], null);
    call.mockRejectedValueOnce(new Error("host disconnected"));
    expect(await factoryRoot(adapter, { projectId: "project-a" })).toMatchObject({ ok: false, error: { code: "host_failed" } });
  });
});
