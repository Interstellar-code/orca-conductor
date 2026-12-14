import { z } from "zod";
import { CHAT_OFFERED } from "../shared/agents";
import type { CapabilityCatalogView } from "../shared/capabilities";
import type { OrcaAdapter } from "./adapter";

// Orca exposes host registrations and agent exclusions, not private or repository MCP configuration.
const mcpList = z.object({ servers: z.array(z.object({ name: z.string().min(1), agentsOff: z.array(z.string()) })) });
const mcpAgents = new Set(["claude", "codex", "opencode", "copilot", "pi", "amp", "grok", "cursor", "droid", "antigravity"]);
const mcpAgentId = (id: string) => id === "opencode2" ? "opencode" : id;

export async function capabilityCatalog(adapter: Pick<OrcaAdapter, "installedAgents" | "runCli">): Promise<CapabilityCatalogView> {
  const [agents, listing] = await Promise.all([
    adapter.installedAgents(),
    adapter.runCli<unknown>(["mcp", "list"], 5_000).then((value) => mcpList.safeParse(value), () => null),
  ]);
  if (agents === null) throw new Error("Orca could not list installed agents.");
  return {
    agents: agents.map((id) => ({ id, chat: CHAT_OFFERED.has(id) })),
    skills: null,
    mcp: listing?.success ? listing.data.servers.map(({ name, agentsOff }) => ({
      name, summary: "Configured in Orca. Workspace settings may restrict access.",
      agents: agents.filter((id) => mcpAgents.has(mcpAgentId(id)) && !agentsOff.includes(mcpAgentId(id))),
    })) : null,
  };
}
