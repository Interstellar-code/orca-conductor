import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { blankTeam, serializeTeam } from "../src/shared/team";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createWorkstreamEditApi } from "../src/worker/workstream-edit";

let dir: string;
let root: string;
let workspace: string;
let api: { workstreamEditContext(selector: { projectId?: string; workspacePath?: string }): Promise<unknown> };

beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), "edit-context-"));
  root = join(dir, "root");
  workspace = join(dir, "worktree");
  await mkdir(join(root, ".conductor", "workstreams"), { recursive: true });
  await mkdir(join(root, ".conductor", "teams"));
  await mkdir(workspace);
  const adapter = {
    orca: {
      host: { call: async () => ({ projects: [{ id: "p", path: root, hostId: "local" }, { id: "remote", path: "/remote", hostId: "remote" }] }) },
      storage: { get: async () => [{ id: "p-one", team: blankTeam("Preset team") }] },
    },
    listWorkspaces: async () => [{ path: workspace, projectId: "p" }],
  } as unknown as OrcaAdapter;
  api = createWorkstreamEditApi({ adapter });
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("reads the root flow catalog, team choices and validation settings, keeping damaged files separate", async () => {
  await writeFile(join(root, ".conductor", "workstreams", "development.flow.json"), JSON.stringify(FLOW_PRESETS[0].flow));
  await writeFile(join(root, ".conductor", "workstreams", "broken.flow.json"), "{");
  await writeFile(join(root, ".conductor", "teams", "build.team.json"), serializeTeam(blankTeam("Build team")));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, gates: { planApproval: false, reworkLimit: 3, escalateAfterHours: 6 }, decisions: { route: { fallback: "hold" } }, commands: [{ id: "check", name: "Check", line: "npm test", scope: "development" }] }));
  const result = await api.workstreamEditContext({ workspacePath: workspace });
  expect(result).toMatchObject({
    ok: true, projectId: "p", root,
    flows: { development: { flow: { name: "Development" }, digest: expect.any(String), modifiedAt: expect.any(String) } },
    bad: [{ id: "broken", code: "invalid_json" }],
    teams: [
      { name: "Build team", source: "file", file: ".conductor/teams/build.team.json" },
      { name: "Preset team", source: "preset", id: "p-one" },
    ],
    commands: [{ id: "check", name: "Check", line: "npm test", scope: "development" }],
    gates: { planApproval: false, reworkLimit: 3, escalateAfterHours: 6 },
    decisionPoints: expect.arrayContaining([{ id: "route", label: "Inbox routing", fallback: "hold" }]),
  });
});

it("preserves typed project and settings failures and rejects invalid selectors", async () => {
  expect(await api.workstreamEditContext({ projectId: "remote" })).toMatchObject({ ok: false, error: { code: "remote_project" } });
  await writeFile(join(root, ".conductor", "factory.json"), "{");
  expect(await api.workstreamEditContext({ projectId: "p" })).toMatchObject({ ok: false, error: { code: "invalid_json" } });
  await expect(api.workstreamEditContext({ workspacePath: "relative" })).rejects.toThrow();
});
