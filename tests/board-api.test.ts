import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OrcaAdapter, WorkspaceRow } from "../src/worker/adapter";
import { createBoardApi } from "../src/worker/board-api";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "conductor-board-"));
  roots.push(root);
  const projects = [
    { id: "local", name: "Local", path: root, hostId: "local" },
    { id: "remote", name: "Remote", path: "/remote", hostId: "remote" },
  ];
  const workspaces = [{ id: "workspace", projectId: "local", path: root, hostId: "local" }] as unknown as WorkspaceRow[];
  const opened: Array<{ workspaceId: string; path: string }> = [];
  const shown: string[] = [];
  let rejectOpen = false;
  let notifications = 0;
  const adapter = {
    orca: { host: { call: async (method: string, input: { workspaceId: string }) => {
      if (method === "workspace.open") { shown.push(input.workspaceId); return { opened: true }; }
      if (method !== "project.list") throw new Error(`Unexpected host call: ${method}`);
      return { projects };
    } } },
    focusedWorkspace: async () => ({ workspaceId: "workspace" }),
    listWorkspaces: async () => workspaces,
    openFile: async (workspaceId: string, path: string) => {
      if (rejectOpen) throw new Error("Editor refused");
      opened.push({ workspaceId, path });
    },
  } as unknown as OrcaAdapter;
  const api = createBoardApi({ adapter, changed: () => { notifications++; } });
  return { root, api, opened, shown, workspaces, failOpen: () => { rejectOpen = true; }, notifications: () => notifications };
}

describe("factory board opener", () => {
  it("creates a local link once and opens it in the root workspace", async () => {
    const { api, root, opened } = await setup();
    expect(await api.openBoard()).toEqual({ ok: true });
    const file = join(root, ".conductor/runs/factory.factory-board.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ conductorBoard: "factory", projectId: "local" });
    expect(await readFile(join(root, ".conductor/.gitignore"), "utf8")).toContain("runs/\n");
    await writeFile(file, "preserve me");
    await writeFile(join(root, ".conductor/.gitignore"), "custom\n");
    expect(await api.openBoard()).toEqual({ ok: true });
    expect(await readFile(file, "utf8")).toBe("preserve me");
    expect(await readFile(join(root, ".conductor/.gitignore"), "utf8")).toBe("custom\n");
    expect(opened).toEqual([{ workspaceId: "workspace", path: ".conductor/runs/factory.factory-board.json" }, { workspaceId: "workspace", path: ".conductor/runs/factory.factory-board.json" }]);
  });

  it("returns host and project failures without navigating", async () => {
    const { api, failOpen } = await setup();
    expect(await api.openBoard({ projectId: "remote" })).toMatchObject({ ok: false, error: { code: "remote_project" } });
    expect(await api.openBoard({ projectId: "missing" })).toMatchObject({ ok: false, error: { code: "no_project" } });
    failOpen();
    expect(await api.openBoard({ route: { tab: "runs" } })).toMatchObject({ ok: false, error: { code: "host_failed", message: "Editor refused" } });
    expect(await api.boardRoute({ projectId: "local" })).toBeNull();
  });

  it("opens the root editor and delivers the stage route once to its project", async () => {
    const { api, opened, shown, notifications } = await setup();
    const route = { tab: "workstreams", workstream: "support", block: "qa" } as const;
    expect(await api.openBoard({ projectId: "local", route })).toEqual({ ok: true });
    expect(opened).toEqual([{ workspaceId: "workspace", path: ".conductor/runs/factory.factory-board.json" }]);
    expect(shown).toEqual(["workspace"]);
    expect(notifications()).toBe(1);
    expect(await api.boardRoute({ projectId: "missing" })).toBeNull();
    expect(await api.boardRoute({ projectId: "local" })).toEqual(route);
    expect(await api.boardRoute({ projectId: "local" })).toBeNull();
    expect(await api.openBoard({ route: { tab: "runs", run: 4 } } as never)).toMatchObject({ ok: false, error: { code: "invalid_selector" } });
  });

  it.each([{ command: "unit" }, { new: true as const }])("opens a standalone Commands link (%j) in the root workspace without an origin route", async selection => {
    const { api, root, workspaces, opened, shown } = await setup();
    workspaces.unshift({ ...workspaces[0]!, id: "stage-worktree", path: join(root, "stage") });
    const route = { tab: "settings", section: "commands", ...selection } as const;
    expect(await api.openBoard({ projectId: "local", route })).toEqual({ ok: true });
    expect(shown).toEqual(["workspace"]);
    expect(opened).toEqual([{ workspaceId: "workspace", path: ".conductor/runs/factory.factory-board.json" }]);
    expect(await api.boardRoute({ projectId: "local" })).toEqual(route);
    expect(await api.boardRoute({ projectId: "local" })).toBeNull();
    expect(await api.openBoard({ projectId: "local", route: { ...route, from: "teams" } } as never))
      .toMatchObject({ ok: false, error: { code: "invalid_selector" } });
    expect(opened).toHaveLength(1);
  });

  it("exposes the route only after the editor confirms it opened", async () => {
    const root = await mkdtemp(join(tmpdir(), "conductor-board-"));
    roots.push(root);
    let initial: unknown;
    const adapter = {
      orca: { host: { call: async () => ({ projects: [{ id: "local", name: "Local", path: root, hostId: "local" }] }) } },
      focusedWorkspace: async () => ({ workspaceId: "workspace" }),
      listWorkspaces: async () => [{ id: "workspace", projectId: "local", path: root, hostId: "local" }],
      openFile: async () => { initial = await api.boardRoute({ projectId: "local" }); },
    } as unknown as OrcaAdapter;
    const api = createBoardApi({ adapter, changed: () => undefined });
    expect(await api.openBoard({ route: { tab: "teams", team: "alpha" } })).toEqual({ ok: true });
    expect(initial).toBeNull();
    expect(await api.boardRoute({ projectId: "local" })).toEqual({ tab: "teams", team: "alpha" });
  });

  it("lists only visible local projects with usable roots", async () => {
    const { api } = await setup();
    expect(await api.boardProjects()).toEqual([{ projectId: "local", name: "Local" }]);
  });
});
