import { describe, expect, it } from "vitest";
import type { SkillsScan } from "../src/shared/skills";
import { capabilityCatalog } from "../src/worker/capability-catalog";

const scan: SkillsScan = {
  scannedAt: "2026-01-01T00:00:00.000Z",
  scanning: false,
  cli: "ok",
  agents: {
    claude: { skills: "ok", mcp: "ok" },
    codex: { skills: "unreadable", mcp: "unreadable" },
    opencode: { skills: "ok", mcp: "ok" },
    pi: { skills: "ok", mcp: "off" },
  },
  entries: [
    { name: "review", kind: "skill", source: "claude", agents: ["claude", "gemini"] },
    { name: "shared", kind: "skill", source: "agent-skills", agents: [] },
    { name: "codegraph", kind: "mcp", source: "orca", agents: ["claude", "opencode", "gemini"] },
  ],
  sharedSkillNames: ["shared"],
};

describe("capability catalogue", () => {
  it("projects cached entries for installed agents and preserves unknown providers", async () => {
    const view = await capabilityCatalog({ installedAgents: async () => ["claude", "codex", "opencode2", "pi"] }, scan);
    expect(view.agents).toEqual([
      { id: "claude", chat: true },
      { id: "codex", chat: true },
      { id: "opencode2", chat: true },
      { id: "pi", chat: false },
    ]);
    expect(view.skills).toContainEqual(expect.objectContaining({ name: "review", agents: ["claude"], unknownFor: expect.arrayContaining(["codex"]) }));
    expect(view.skills).toContainEqual(expect.objectContaining({ name: "shared", agents: [], unknownFor: expect.arrayContaining(["claude", "codex"]) }));
    expect(view.mcp).toContainEqual(expect.objectContaining({ name: "codegraph", agents: ["claude", "opencode2"], unknownFor: expect.arrayContaining(["codex"]) }));
    expect(view.unknownAgents?.skills).toContain("codex");
    expect(view.unknownAgents?.mcp).toContain("codex");
  });

  it("returns an empty MCP catalogue when scanning is off", async () => {
    const view = await capabilityCatalog({ installedAgents: async () => ["claude"] }, {
      ...scan, agents: { claude: { skills: "ok", mcp: "off" } }, entries: [], sharedSkillNames: [],
    });
    expect(view.mcp).toEqual([]);
  });

  it("does not report an unavailable agent list as an empty installation", async () => {
    await expect(capabilityCatalog({ installedAgents: async () => null }, scan))
      .rejects.toThrow("Orca could not list installed agents.");
    const view = await capabilityCatalog({ installedAgents: async () => [] }, scan);
    expect(view.agents).toEqual([]);
  });
});
