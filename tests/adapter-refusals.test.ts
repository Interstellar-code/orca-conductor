// Two Orca refusals the adapter must absorb: a launch refused for its effort is retried without the effort (the model
// stays), and mail to a chat that belongs to an Orca bot is resent as a question, with unknown failures logged.
import { afterEach, describe, expect, it, vi } from "vitest";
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

const effortRefusal = "Agent opencode model aihub-glm/glm-5.4 does not support effort xhigh.";
const zcodeRefusal = "Agent zcode does not support launch-time model selection. Omit --model to run the model from its own config.";
const botRefusal = "A bot takes --type question (it answers you), --type handoff (it takes over the job) or --type status (information with no job), so send it again as one of those.";

afterEach(() => vi.restoreAllMocks());

describe("a launch refused for its effort", () => {
  function launchOrca(refuse: (args: string[]) => string | null) {
    const adapter = new OrcaAdapter(worker);
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      const message = refuse(args);
      if (message) throw new Error(message);
      return { outcome: { kind: "terminal", handle: "term_1" } };
    }) as never);
    return { adapter, calls };
  }

  it("knows the refusal", () => {
    expect(launchRefusal(effortRefusal)).toBe("effort");
  });

  it("retries without the effort, keeps the model and says so", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--effort") ? effortRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "opencode", model: "aihub-glm/glm-5.4", effort: "xhigh", prompt: "the task" });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain("--model");
    expect(calls[1]).not.toContain("--effort");
    expect(started.note).toBe("effort");
  });

  it("still drops the model when the retry is refused for it", async () => {
    const { adapter, calls } = launchOrca((args) => (args.includes("--effort") ? effortRefusal : args.includes("--model") ? zcodeRefusal : null));
    const started = await adapter.launch({ path: "/repo", agent: "opencode", model: "m", effort: "xhigh", prompt: "the task" });
    expect(calls).toHaveLength(3);
    expect(calls[2]).not.toContain("--model");
    expect(started.note).toBe("model");
  });
});

describe("a launch refused for its model outside a chat", () => {
  const dshRefusal = "Agent dsh only supports --model and --effort in chat mode.";
  it("retries as a chat without the effort when the chat refuses the effort, and keeps the model", async () => {
    const adapter = new OrcaAdapter(worker);
    const calls: string[][] = [];
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      calls.push(args);
      if (args.includes("terminal") || !args.includes("chat")) throw new Error(dshRefusal);
      if (args.includes("--effort")) throw new Error(effortRefusal);
      return { outcome: { kind: "structured", handle: "structured-agent-session-s1" } };
    }) as never);
    const started = await adapter.launch({ path: "/repo", agent: "dsh", model: "m", effort: "high", prompt: "the task", chatPrompt: "chat task" });
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("chat");
    expect(calls[2]).toContain("--model");
    expect(calls[2]).not.toContain("--effort");
    expect(started.surface).toBe("chat");
    expect(started.note).toBe("chat");
  });
});

describe("mail to a chat that belongs to a bot", () => {
  function mailOrca(fail: (args: string[]) => (Error & { code?: string }) | null) {
    const adapter = new OrcaAdapter(worker);
    const sends: string[][] = [];
    adapter.chatHome = () => "/repo";
    (adapter as unknown as { sender: () => Promise<string> }).sender = async () => "term_sender";
    vi.spyOn(adapter, "runCli").mockImplementation((async (args: string[]) => {
      sends.push(args);
      const error = fail(args);
      if (error) throw error;
      return { ok: true };
    }) as never);
    return { adapter, sends };
  }
  const refusal = (message: string, code: string) => Object.assign(new Error(message), { code });

  it("resends once as a question when the bot refuses an untyped message", async () => {
    const { adapter, sends } = mailOrca((args) => (args.includes("--type") ? null : refusal(botRefusal, "runtime_error")));
    expect(await adapter.mail("chat:session-1", "[x] hello")).toBe(true);
    expect(sends).toHaveLength(2);
    expect(sends[0]).not.toContain("--type");
    expect(sends[1]!.slice(-2)).toEqual(["--type", "question"]);
  });

  it("logs a failure with a code it does not handle", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { adapter } = mailOrca(() => refusal("boom", "runtime_error"));
    expect(await adapter.mail("chat:session-1", "hello")).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).toMatch(/^\[conductor\].*runtime_error.*boom/);
  });

  it("keeps the gone-chat handling and does not log it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { adapter } = mailOrca(() => refusal("no such session", "session_not_found"));
    expect(await adapter.mail("chat:session-1", "hello")).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
});
