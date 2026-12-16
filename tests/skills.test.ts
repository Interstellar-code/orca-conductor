import { describe, expect, it } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { buildSkillsGivenTo, roleSkillWarnings, skillStatus, stageSkillProblems, type SkillsScan } from "../src/shared/skills";
import type { Role, Team } from "../src/shared/team";
import type { Flow } from "../src/shared/workstream-flow";

const ready = { skills: "ok", mcp: "ok" } as const;
const scan: SkillsScan = {
  scannedAt: "2026-12-16T12:00:00.000Z",
  scanning: false,
  cli: "ok",
  agents: { claude: ready, codex: ready, gemini: { skills: "unsupported", mcp: "unsupported" } },
  entries: [
    { name: "Impeccable", kind: "plugin-skill", source: "Design", agents: ["claude"] },
    { name: "shared-only", kind: "skill", source: "Shared", agents: ["codex"] },
    { name: "ZeroAgentTool", kind: "mcp", source: "Orca", agents: [] },
    { name: "one-tool", kind: "mcp", source: "Orca", agents: ["codex"] },
  ],
  sharedSkillNames: ["shared-only"],
};

const member: Role = { name: "builder", agent: "codex", model: undefined, effort: undefined, folders: [], instructions: "" };
const team: Team = { version: 2, name: "Builders", goal: "", mode: "team", lead: { agent: "claude", model: undefined, effort: undefined }, roles: [member], candidates: [] };
const stage = { title: "Build", skills: ["review"] };

describe("skillStatus", () => {
  it("matches plugin prefixes and case, and keeps skill and MCP names separate", () => {
    expect(skillStatus(scan, "claude", "design:IMPECCABLE")).toBe("found");
    expect(skillStatus(scan, "codex", "impeccable")).toBe("missing");
    expect(skillStatus(scan, "codex", "one-tool")).toBe("missing");
    expect(skillStatus(scan, "codex", "ONE-TOOL", "mcp")).toBe("found");
    expect(skillStatus(scan, "claude", "zeroagenttool", "mcp")).toBe("missing");
  });

  it("does not infer absence from an unreadable or unsupported list, missing CLI, or no scan", () => {
    expect(skillStatus({ ...scan, agents: { claude: { ...ready, skills: "unreadable" } } }, "claude", "impeccable")).toBe("unknown");
    expect(skillStatus(scan, "gemini", "impeccable")).toBe("unknown");
    expect(skillStatus(scan, "unrecognised-agent", "impeccable")).toBe("unknown");
    expect(skillStatus({ ...scan, cli: "missing" }, "claude", "impeccable")).toBe("unknown");
    expect(skillStatus({ ...scan, scannedAt: null }, "claude", "impeccable")).toBe("unknown");
    expect(skillStatus(null, "claude", "impeccable")).toBe("unknown");
    expect(skillStatus({ ...scan, agents: { claude: { ...ready, mcp: "off" } } }, "claude", "zeroagenttool", "mcp")).toBe("unknown");
    expect(skillStatus({ ...scan, agents: { claude: { ...ready, mcp: "unreadable" } } }, "claude", "zeroagenttool", "mcp")).toBe("unknown");
    expect(skillStatus(scan, "claude", "unlisted", "mcp")).toBe("unknown");
  });

  it("does not assume another agent's shared-provider skill is absent here", () => {
    expect(skillStatus(scan, "claude", "some-plugin:Shared-Only")).toBe("unknown");
    expect(skillStatus(scan, "codex", "shared-only")).toBe("found");
  });

  it("never infers that stage tools are missing from Orca's list", () => {
    expect(skillStatus(scan, "claude", "codegraph")).toBe("unknown");
    const listed: SkillsScan = { ...scan, entries: [{ name: "codegraph", kind: "skill", source: "Orca", agents: ["codex"] }] };
    expect(skillStatus(listed, "claude", "codegraph")).toBe("unknown");
    expect(skillStatus(listed, "codex", "codegraph")).toBe("found");
    const registered: SkillsScan = { ...listed, entries: [{ ...listed.entries[0]!, kind: "mcp" }] };
    expect(skillStatus(registered, "codex", "codegraph")).toBe("found");
    expect(skillStatus(registered, "claude", "codegraph")).toBe("unknown");
  });
});

describe("stageSkillProblems", () => {
  it("stops a new stage only when every agent lacks a required skill", () => {
    expect(stageSkillProblems(scan, stage, team)).toEqual({
      stop: "Stage Build: skill review is not installed on this Mac for any agent in team Builders. Install it and Rescan, then retry.", warnings: [],
    });
  });

  it.each([{ stageCheck: "warn" } as const, { replacement: true }, { stale: true }])("warns rather than stopping with %j", (options) => {
    expect(stageSkillProblems(scan, stage, team, options)).toMatchObject({
      stop: null, warnings: expect.arrayContaining(["with skills not installed on this Mac: review"]),
    });
  });

  it("warns when one team agent has the stage skill and another lacks it", () => {
    expect(stageSkillProblems(scan, { ...stage, skills: ["impeccable"] }, team)).toEqual({
      stop: null, warnings: ["with skills not installed on this Mac: impeccable"],
    });
  });

  it("warns for role-only missing skills and disabled MCP servers, with no warning on unknown names", () => {
    const role: Role = { ...member, skills: { mode: "only", names: ["review", "shared-only"] }, mcp: { mode: "add", names: ["ZeroAgentTool", "unlisted"] } };
    expect(roleSkillWarnings(scan, role)).toEqual({ skill: ["review"], mcp: ["ZeroAgentTool"] });
    const off = { ...scan, agents: { ...scan.agents, [role.agent]: { ...ready, mcp: "off" as const } } };
    expect(roleSkillWarnings(off, role)).toEqual({ skill: ["review"], mcp: [] });
    expect(roleSkillWarnings({ ...scan, scannedAt: null }, role)).toEqual({ skill: [], mcp: [] });
    const withRole = { ...team, roles: [role] };
    const withKnownStage: SkillsScan = { ...scan, entries: [...scan.entries, { name: "present", kind: "skill", source: "Orca", agents: ["claude", "codex"] }] };
    expect(stageSkillProblems(withKnownStage, { ...stage, skills: ["present"] }, withRole)).toEqual({
      stop: null, warnings: ["with skills not installed on this Mac: review", "ZeroAgentTool is turned off for Codex in Orca"],
    });
    expect(stageSkillProblems(scan, { ...stage, skills: [] }, withRole)).toEqual({ stop: null, warnings: [] });
  });

  it("does not stop with an unreadable agent even when every readable agent lacks the skill", () => {
    const mixed = { ...team, roles: [member, { ...member, name: "review", agent: "omp" }] };
    const unreadable: SkillsScan = { ...scan, agents: { ...scan.agents, omp: { skills: "unreadable", mcp: "unsupported" } } };
    expect(stageSkillProblems(unreadable, stage, mixed)).toEqual({
      stop: null, warnings: ["with skills not installed on this Mac: review", "could not check OMP"],
    });
    expect(stageSkillProblems({ ...unreadable, scannedAt: null }, stage, mixed)).toEqual({
      stop: null, warnings: ["could not check Claude", "could not check Codex", "could not check OMP"],
    });
  });

  it.each([["support", "bug-triage"], ["docs", "docs-write"]])("does not stop the shipped %s flow's %s stage", (flowId, teamId) => {
    const preset = PRESET_TEAMS.find(({ id }) => id === teamId)!;
    const block = FLOW_PRESETS.find(({ id }) => id === flowId)!.flow.blocks.find((block) => block.kind === "team" && block.team === teamId);
    if (block?.kind !== "team") throw new Error("Missing shipped team block");
    const agents = Object.fromEntries([preset.team.lead, ...preset.team.roles].map(({ agent }) => [agent, ready]));
    expect(stageSkillProblems({ ...scan, agents, entries: [] }, block, preset.team)).toEqual({ stop: null, warnings: ["could not check codegraph"] });
  });
});

it("lists every role and stage using a name, with direct board destinations", () => {
  const usesReview: Role = { ...member, skills: { mode: "add", names: ["Review", "build-only"] } };
  const flow = FLOW_PRESETS.find(({ id }) => id === "docs")!.flow;
  const projectFlow: Flow = { ...flow, blocks: flow.blocks.map((block) => block.kind === "team" ? { ...block, skills: ["plugin:review"] } : block) };
  const givenTo = buildSkillsGivenTo("project", [
    { file: "one", team: { ...team, roles: [usesReview, { ...usesReview, name: "tester" }] } },
    { file: "two", team: { ...team, name: "Reviewers", roles: [{ ...member, mcp: { mode: "add", names: ["REVIEW"] } }] } },
  ], [{ id: "docs", flow: projectFlow }]);
  expect(givenTo.review).toEqual([
    { label: "Builders · builder", route: { tab: "teams", projectId: "project", team: "one" } },
    { label: "Builders · tester", route: { tab: "teams", projectId: "project", team: "one" } },
    { label: "Reviewers · builder", route: { tab: "teams", projectId: "project", team: "two" } },
    { label: "stage Write", route: { tab: "workstreams", projectId: "project", workstream: "docs", block: "write" } },
  ]);
  expect(givenTo.unused).toBeUndefined();
  expect(buildSkillsGivenTo("project", [], [])).toEqual({});
});
