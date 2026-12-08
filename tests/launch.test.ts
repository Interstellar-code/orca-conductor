// Launches Orca refuses: a model it can't pass at launch is retried where it works (a chat, for dsh) or without it, so a
// member or lead still starts and the lead learns why its model was ignored; and the agents a host has, for suggestions.
import { describe, expect, it, vi } from "vitest";
import { plannerPrompt } from "../src/shared/planner";
import { OrcaAdapter, launchRefusal, type OrcaWorker } from "../src/worker/adapter";

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};

const dshRefusal = "Agent dsh only supports --model and --effort in Chat mode. Switch dsh to Chat mode (or pass --surface chat), or omit --model.";
const zcodeRefusal = "Agent zcode does not support launch-time model selection. Omit --model to run the model from its own config.";
const chatRefusal = "This agent can't open as a chat here.";

/** A launch that answers like Orca: refusals are errors, anything else starts a chat or a terminal. */
function launchOrca(refuse: (args: string[]) => string | null) {
  const adapter = new OrcaAdapter(worker);
  const calls: string[][] = [];
  vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
    calls.push(args);
    const message = refuse(args);
    if (message) throw new Error(message);
    const chat = args.includes("chat");
    return { outcome: { kind: chat ? "structured" : "terminal", handle: chat ? "structured-agent-session-1" : "term_1" } };
  }) as never);
  return { adapter, calls };
}

describe("launch refusals", () => {
  it("knows the three refusals: as a chat, a model it can't pass, and dsh's model only in chat", () => {
    expect(launchRefusal(chatRefusal)).toBe("chat");
    expect(launchRefusal(zcodeRefusal)).toBe("model");
    expect(launchRefusal(dshRefusal)).toBe("model-chat");
    expect(launchRefusal("something else")).toBeNull();
  });

  it("starts dsh as a chat when that is the only surface that takes its model", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--model") && args.includes("terminal") ? dshRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "dsh", model: "deepseek-v4-flash", prompt: "[conductor:L00000001]\nthe task", chatPrompt: "the chat task", surface: "terminal" });
    expect(calls[0]).toContain("terminal");
    expect(calls[1]).toContain("chat");
    expect(calls[1]).toContain("--model");
    // The chat gets the chat's prompt: the launch marker means nothing there.
    expect(calls[1]).toContain("the chat task");
    expect(calls[1]).not.toContain("[conductor:L00000001]\nthe task");
    expect(started.surface).toBe("chat");
    expect(started.note).toBe("chat");
  });

  it("keeps the model out of a terminal when no chat prompt is at hand", async () => {
    const { adapter, calls } = launchOrca(() => null);
    await adapter.launch({ path: "/repo", agent: "dsh", model: "deepseek-v4-flash", prompt: "the task" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("terminal");
  });

  it("starts zcode without its model and says so", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--model") ? zcodeRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "zcode", model: "glm-5.4", effort: "high", prompt: "the task" });
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain("--model");
    expect(calls[1]).not.toContain("--effort");
    expect(calls[1]).toContain("terminal");
    expect(started.surface).toBe("terminal");
    expect(started.note).toBe("model");
  });

  it("falls back to a terminal without the model when dsh can't be a chat there", async () => {
    const { adapter, calls } = launchOrca((args) => {
      if (args.includes("--model") && args.includes("terminal")) return dshRefusal;
      if (args.includes("--model") && args.includes("chat")) return chatRefusal;
      return null;
    });
    const started = await adapter.launch({ path: "/repo", agent: "dsh", model: "deepseek-v4-flash", prompt: "the task", chatPrompt: "the chat task" });
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("terminal");
    expect(calls[2]).not.toContain("--model");
    expect(started.surface).toBe("terminal");
    expect(started.note).toBe("model");
  });

  it("keeps a chat refusal for the caller, which retries in a terminal", async () => {
    const { adapter } = launchOrca((args) => (args.includes("chat") ? chatRefusal : null));
    await expect(adapter.launch({ path: "/repo", agent: "claude", prompt: "x", surface: "chat" })).rejects.toMatchObject({ reason: "chat" });
  });
});

describe("the agents a host has", () => {
  it("reads `orca agent installed`, keeping its ids, and caches them", async () => {
    const adapter = new OrcaAdapter(worker);
    const run = vi.spyOn(adapter, "runCli").mockResolvedValue({ agents: [{ id: "claude" }, { id: "dsh" }, { id: "zcode" }] } as never);
    expect(await adapter.installedAgents()).toEqual(["claude", "dsh", "zcode"]);
    expect(await adapter.installedAgents()).toEqual(["claude", "dsh", "zcode"]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toEqual(["agent", "installed"]);
  });

  it("answers null when the CLI can't list them, so suggestions fall back to the built-in list", async () => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockRejectedValue(new Error("no CLI"));
    expect(await adapter.installedAgents()).toBeNull();
  });

  it("gives the planner the host's agents when it has them", () => {
    expect(plannerPrompt("goal", "team.json", ["claude", "antigravity", "dsh"])).toContain("for a in claude antigravity dsh;");
    expect(plannerPrompt("goal", "team.json")).toContain("for a in claude claude-agent-teams codex");
  });
});
