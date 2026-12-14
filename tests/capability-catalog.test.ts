import { describe, expect, it } from "vitest";
import { capabilityCatalog } from "../src/worker/capability-catalog";

describe("capability catalogue", () => {
  it("projects installed agents while leaving unavailable catalogues unchecked", async () => {
    const view = await capabilityCatalog({
      installedAgents: async () => ["claude", "pi", "opencode"],
      runCli: async () => { throw new Error("unsupported"); },
    });
    expect(view).toEqual({
      agents: [
        { id: "claude", chat: true },
        { id: "pi", chat: false },
        { id: "opencode", chat: true },
      ],
      skills: null,
      mcp: null,
    });
  });

  it("projects only MCP names and applicable installed agents from host metadata", async () => {
    const runCli = async <T>() => ({
      servers: [{ name: "codegraph", agentsOff: ["claude"], detail: "not for frames", headers: { authorization: "not for frames" } }],
    }) as T;
    const view = await capabilityCatalog({ installedAgents: async () => ["claude", "opencode2", "pi", "omp"], runCli });
    expect(view.mcp).toEqual([{ name: "codegraph", summary: expect.any(String), agents: ["opencode2", "pi"] }]);
  });

  it("does not report an unavailable agent list as an empty installation", async () => {
    await expect(capabilityCatalog({ installedAgents: async () => null, runCli: async () => { throw new Error("unsupported"); } }))
      .rejects.toThrow("Orca could not list installed agents.");
  });
});
