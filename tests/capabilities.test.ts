import { describe, expect, it } from "vitest";
import { agentChangeNote, capabilityPlan, capabilityProblems } from "../src/shared/capabilities";
import { RoleSchema, TeamSchema, serializeTeam } from "../src/shared/team";
import { memberSystemPrompt, roleHeader } from "../src/shared/prompt";

const role = RoleSchema.parse({ name: "builder", agent: "claude" });
const facts = { skills: [{ name: "review", agents: ["claude"] }], mcp: [{ name: "linear", agents: ["claude"] }] };
const team = () => TeamSchema.parse({ version: 1, lead: { agent: "claude" }, roles: [role] });

describe("role capabilities", () => {
  it("preserves old teams without capability keys and trims names", () => {
    expect(serializeTeam(team())).not.toMatch(/"(?:skills|mcp)"/);
    expect(RoleSchema.parse({ ...role, skills: { mode: "add", names: [" review "] } }).skills?.names).toEqual(["review"]);
  });
  it.each([
    ["skills", { mode: "only", names: [] }],
    ["skills", { mode: "add", names: ["a", "b", "c", "d"] }],
    ["mcp", { mode: "add", names: ["a", "b", "c", "d", "e"] }],
    ["mcp", { mode: "add", names: ["A", " a "] }],
    ["mcp", { mode: "other", names: ["a"] }],
  ])("rejects invalid %s settings", (key, value) => {
    const result = TeamSchema.safeParse({ version: 1, lead: { agent: "claude" }, roles: [{ ...role, [key]: value }] });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path.slice(0, 3)).toEqual(["roles", 0, key]);
  });
  it.each([["claude", "chat"], ["claude", "terminal"], ["codex", "terminal"]] as const)("reports advice for %s on %s", (agent, surface) => {
    const plan = capabilityPlan({ ...role, agent, surface, skills: { mode: "only", names: ["review"] }, mcp: { mode: "add", names: ["linear"] } }, { skills: null, mcp: null });
    expect(plan.skills.level).toBe("advice");
    expect(plan.mcp.level).toBe("advice");
    expect(plan.skills.names[0].usable).toBe(true);
    expect(capabilityPlan(role, facts).skills.level).toBe("own");
  });
  it("marks unavailable and unknown names without deleting them", () => {
    const configured = { ...role, skills: { mode: "add" as const, names: ["review", "missing"] }, mcp: { mode: "only" as const, names: ["linear"] } };
    const plan = capabilityPlan({ ...configured, agent: "codex" }, facts);
    expect(plan.skills.names.map((entry) => entry.usable)).toEqual([false, false]);
    expect(plan.mcp.names[0].usable).toBe(false);
    expect(agentChangeNote(configured, "codex", facts)).toContain("linear");
    const problems = capabilityProblems({ ...team(), roles: [{ ...configured, agent: "codex" }] }, facts);
    expect(problems.join(" ")).toContain("linear");
    expect(problems.join(" ")).toContain("missing");
    expect(configured.mcp.names).toEqual(["linear"]);
  });
  it("adds the correct capability advice to member and formed role prompts", () => {
    const configured = { ...role, skills: { mode: "add" as const, names: ["review"] }, mcp: { mode: "only" as const, names: ["linear"] } };
    expect(memberSystemPrompt(team(), configured)).toContain("Skills for this role: use review when they fit your task.");
    expect(memberSystemPrompt(team(), configured)).toContain("Use only these MCP servers: linear. Do not load or call other MCP servers.");
    expect(roleHeader(configured)).toContain("Skills for this role: use review");
    expect(memberSystemPrompt(team(), role)).not.toContain("Skills for this role:");
    const inverse = { ...role, skills: { mode: "only" as const, names: ["review"] }, mcp: { mode: "add" as const, names: ["linear"] } };
    expect(memberSystemPrompt(team(), inverse)).toContain("Use only these skills: review. Do not load or call other skills.");
    expect(memberSystemPrompt(team(), inverse)).toContain("MCP servers for this role: use linear when they fit your task.");
  });
});
