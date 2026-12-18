import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { blankTeam, serializeTeam } from "../src/shared/team";
import type { OrcaAdapter } from "../src/worker/adapter";
import { EventLog } from "../src/worker/event-log";
import { CommandResults } from "../src/worker/command-results";
import { createWorkstreamEditApi } from "../src/worker/workstream-edit";
import { WorkItems } from "../src/worker/work-items";

let dir: string;
let root: string;
let workspace: string;
let workItems: WorkItems;
let commandResults: CommandResults;
let api: ReturnType<typeof createWorkstreamEditApi>;
const folder = () => join(root, ".conductor", "workstreams");
const valid = {
  version: 1, name: "Support", color: "#123456",
  blocks: [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "" },
    { id: "done", kind: "end", title: "Done", x: 1, y: 0, sub: "" },
  ],
  links: [{ id: "finish", from: "in", to: "done", on: "next" }],
};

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
  const namespace = join(dir, "worker");
  workItems = new WorkItems(namespace);
  commandResults = new CommandResults(namespace, () => Date.parse("2026-03-01T10:00:00Z"), dir);
  api = createWorkstreamEditApi({ adapter, workItems, flowTeamResolver: () => async () => false, commandResults });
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

it("projects the latest completion for a saved command used by a Workstream, but not a command that never ran", async () => {
  const block = { id: "test", kind: "command", title: "Run tests", x: 1, y: 0, mode: "run", command: "unit" };
  await writeFile(join(folder(), "support.flow.json"), JSON.stringify({
    ...valid, blocks: [valid.blocks[0], block, valid.blocks[1]],
    links: [{ id: "start", from: "in", to: "test", on: "next" }, { id: "finish", from: "test", to: "done", on: "next" }],
  }));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "unit", name: "Unit tests", line: "npm test" }, { id: "lint", name: "Lint", line: "npm run lint" },
  ] }));
  const command = { commandId: "unit", projectId: "p", trigger: "exit", actor: "conductor", resultPolicy: "exit-only" } as const;
  const completion = { exitCode: 0, timedOut: false, durationMs: 42, completedAt: "2026-03-01T10:00:01.000Z" };
  const newer = { ...command, invocationId: "newer" };
  const older = { ...command, invocationId: "older" };
  await commandResults.reserve(newer);
  await commandResults.onFinished(newer, completion);
  await commandResults.reserve(older);
  await commandResults.onFinished(older, { ...completion, exitCode: 1, completedAt: "2026-03-01T10:00:00.000Z" });
  expect(await api.workstreamEditContext({ workspacePath: workspace })).toMatchObject({
    ok: true, projectId: "p", commands: [
      { id: "unit", last: { at: completion.completedAt, outcome: "passed", exitCode: 0, trigger: "exit" },
        usedBy: [{ kind: "block", label: "Support › Run tests", flowId: "support", route: { tab: "workstreams", workstream: "support", block: "test" } }] },
      { id: "lint", last: null, usedBy: [] },
    ],
  });
});

it("preserves typed project and settings failures and rejects invalid selectors", async () => {
  expect(await api.workstreamEditContext({ projectId: "remote" })).toMatchObject({ ok: false, error: { code: "remote_project" } });
  await writeFile(join(root, ".conductor", "factory.json"), "{");
  expect(await api.workstreamEditContext({ projectId: "p" })).toMatchObject({ ok: false, error: { code: "invalid_json" } });
  await expect(api.workstreamEditContext({ workspacePath: "relative" })).rejects.toThrow();
});

it("binds the impact to the draft and root file bytes even with no affected items", async () => {
  const path = join(folder(), "support.flow.json");
  const bytes = JSON.stringify(valid);
  const draft = { ...valid, name: "Renamed" };
  const input = { workspacePath: workspace, op: { kind: "save" as const, id: "support", flow: draft } };
  await writeFile(path, bytes);
  const original = await api.workstreamImpact(input);
  if (!original.ok) throw new Error(JSON.stringify(original));
  expect(original).toMatchObject({ baseDigest: createHash("sha256").update(bytes).digest("hex"), items: [] });
  expect(await api.workstreamImpact({ ...input, op: { ...input.op, flow: { ...draft, color: "#123457" } } })).toMatchObject({
    ok: true, baseDigest: original.baseDigest, token: expect.not.stringMatching(original.token),
  });
  await writeFile(path, `${bytes}\n`);
  expect(await api.workstreamImpact({ ...input, baseDigest: original.baseDigest })).toMatchObject({ ok: false, code: "stale" });
  expect(await api.workstreamImpact({ ...input, baseDigest: null })).toMatchObject({ ok: false, code: "exists" });
  expect(await readFile(path, "utf8")).toBe(`${bytes}\n`);
});

it("refuses invalid drafts, duplicate names, and new dangling references without changing files", async () => {
  const bytes = JSON.stringify(valid);
  const path = join(folder(), "support.flow.json");
  await writeFile(path, bytes);
  await writeFile(join(folder(), "sibling.flow.json"), JSON.stringify({
    ...valid, name: "Other", links: [{ ...valid.links[0], to: "support/done" }],
  }));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({
    version: 1, routing: { rules: [{ id: "bug", when: { kinds: ["bug"] }, goesTo: { workstream: "support", block: "done" } }] },
  }));
  const save = (flow: unknown, id = "support") => api.workstreamImpact({ projectId: "p", op: { kind: "save", id, flow } });
  expect(await save({ ...valid, links: [] })).toMatchObject({
    ok: false, code: "problems", problems: expect.arrayContaining([expect.objectContaining({ code: "NO_PATH_TO_END" })]),
  });
  expect(await save({ ...valid, name: "oThEr" }, "new")).toMatchObject({ ok: false, code: "problems" });
  expect(await save({
    ...valid, blocks: [valid.blocks[0], { ...valid.blocks[1], id: "renamed" }],
    links: [{ ...valid.links[0], to: "renamed" }],
  })).toMatchObject({ ok: false, code: "problems", problems: expect.arrayContaining([
    expect.objectContaining({ text: expect.stringContaining("sibling") }),
    expect.objectContaining({ text: expect.stringContaining("bug") }),
  ]) });
  expect(await api.workstreamImpact({ projectId: "p", op: { kind: "delete", id: "support" } })).toMatchObject({
    ok: true, rules: [{ ruleId: "bug" }], crossLinks: [{ workstream: "sibling", linkId: "finish" }],
  });
  expect(await readFile(path, "utf8")).toBe(bytes);
});

it("names an acknowledged queued item even when it is open and has no explicit target preference", async () => {
  const path = join(folder(), "support.flow.json");
  const bytes = JSON.stringify(valid);
  await writeFile(path, bytes);
  const draft = { ...valid, blocks: [valid.blocks[0], { ...valid.blocks[1], id: "resolved" }],
    links: [{ ...valid.links[0], to: "resolved" }] };
  const input = { projectId: "p", op: { kind: "save" as const, id: "support", flow: draft } };
  const at = "2026-03-01T10:00:00Z";
  const { id } = await workItems.create({ title: "From intake", kind: "bug", source: "manual", projectId: "p", projectPath: root }, at);
  const receipt = await workItems.route(id, { origin: "intake", projectId: "p", operationId: "intake-1" }, at, () => ({
    outcome: { outcome: "routed", target: { workstream: "support", block: "done" }, via: "rule", reason: "Intake picked it" }, stage: "done",
  }));
  expect(await api.workstreamImpact(input)).toMatchObject({ ok: true, items: [] });
  await new EventLog(join(dir, "worker")).appendOnce(receipt.auditKey, receipt.event, receipt.at);
  await workItems.acknowledgeRoute(receipt);
  const before = await workItems.get(id);
  expect(before).toMatchObject({ status: "open", goesTo: null, flow: null });
  expect(await api.workstreamImpact(input)).toMatchObject({ ok: true, items: [
    { itemId: id, blockId: "done", effect: "returns-to-inbox", liveRunId: null },
  ] });
  expect(await workItems.get(id)).toEqual(before);
  expect(await readFile(path, "utf8")).toBe(bytes);
});

it("keeps new workstreams unsaved and never accepts a damaged target as a new id", async () => {
  const input = { projectId: "p", baseDigest: null, op: { kind: "save" as const, id: "new", flow: valid } };
  const path = join(folder(), "new.flow.json");
  expect(await api.workstreamImpact(input)).toMatchObject({ ok: true, baseDigest: null, items: [] });
  await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  await writeFile(path, "{");
  expect(await api.workstreamImpact(input)).toMatchObject({ ok: false, code: "damaged" });
  expect(await readFile(path, "utf8")).toBe("{");
});
