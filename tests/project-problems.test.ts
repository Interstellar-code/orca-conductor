import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrcaAdapter } from "../src/worker/adapter";
import { FactoryState } from "../src/worker/factory-state";
import { engineProjects } from "../src/worker/main";
import { ProjectProblems } from "../src/worker/project-problems";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-10T12:00:00.000Z";
let root: string;
let namespace: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-project-problems-"));
  namespace = join(root, "state");
  await mkdir(join(root, ".conductor"), { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function setup(projects: { id: string; path: string }[]) {
  const adapter = { orca: {
    host: { call: async () => ({ projects: projects.map((project) => ({ ...project, root: project.path, hostId: "local" })) }) },
    storage: { get: async () => [] },
  }, listWorkspaces: async () => [], focusedWorkspace: async () => null } as unknown as OrcaAdapter;
  const log = vi.fn();
  const problems = new ProjectProblems(log);
  const engine = engineProjects(adapter, new WorkItems(namespace), new FactoryState(root, namespace), () => at, problems);
  return { engine, problems, log };
}

it("records one diagnostic for an unreadable factory.json, repeats it silently, and clears it when the project loads again", async () => {
  const { engine, problems, log } = setup([{ id: "repo", path: root }]);
  await writeFile(join(root, ".conductor", "factory.json"), "{ not json");
  expect(await engine.project("repo")).toBeNull();
  expect(await engine.project("repo")).toBeNull();
  expect(problems.list()).toEqual([expect.objectContaining({ projectId: "repo", cause: "settings-unreadable", since: at })]);
  expect(log).toHaveBeenCalledTimes(1);
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1 }));
  expect(await engine.project("repo")).not.toBeNull();
  expect(problems.list()).toEqual([]);
  expect(log).toHaveBeenCalledTimes(2);
});

it("records a project whose checkout cannot be resolved", async () => {
  const { engine, problems } = setup([{ id: "repo", path: root }]);
  expect(await engine.project("moved")).toBeNull();
  expect(problems.list(new Set(["repo"]))).toEqual([]);
  expect(problems.list()).toEqual([expect.objectContaining({ projectId: "moved", cause: "root-missing" })]);
});
