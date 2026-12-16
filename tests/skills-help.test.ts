import { expect, it } from "vitest";
import { SURFACES } from "../src/shared/agents";
import { capabilityPlan } from "../src/shared/capabilities";
import { memberSystemPrompt } from "../src/shared/prompt";
import { KNOWN_AGENTS, TeamSchema } from "../src/shared/team";
import { skillsHelpText } from "../src/ui/board/settings/sections/skills";

it("describes enforcement only where the launch plan actually enforces it", () => {
  const team = TeamSchema.parse({ version: 1, name: "Help check", lead: { agent: "claude" }, roles: [{ name: "Tester", agent: "codex" }] });
  const help = skillsHelpText();
  let enforced = false;
  for (const agent of KNOWN_AGENTS) for (const surface of SURFACES) {
    const role = { ...team.roles[0]!, agent, surface, skills: { mode: "only" as const, names: ["example-skill"] }, mcp: { mode: "only" as const, names: ["example-server"] } };
    const plan = capabilityPlan(role, { skills: null, mcp: null });
    const brief = memberSystemPrompt(team, role);
    expect(brief.includes("Use only these skills: example-skill.")).toBe(plan.skills.level === "advice");
    expect(brief.includes("Use only these MCP servers: example-server.")).toBe(plan.mcp.level === "advice");
    enforced ||= plan.skills.level === "enforced" || plan.mcp.level === "enforced";
  }
  expect(help).toMatch(/names are included in .*brief/);
  expect(help).toMatch(enforced ? /is enforced where the agent and launch surface support it/ : /does not install or enforce them/);
});
