// terminalAlive must read a closed terminal (Orca keeps showing it, with no status but orphaned) as gone.
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";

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

const alive = (terminal: Record<string, unknown>) => {
  const adapter = new OrcaAdapter(worker);
  vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal } as never);
  return adapter.terminalAlive("term_1");
};

afterEach(() => vi.restoreAllMocks());

describe("terminalAlive", () => {
  it("is false for a closed orphaned terminal with no status", async () => {
    expect(await alive({ orphaned: true, connected: false, writable: false, paneRuntimeId: -1 })).toBe(false);
  });
  it("is true for an orphaned terminal that is still connected and writable", async () => {
    expect(await alive({ orphaned: true, connected: true, writable: true })).toBe(true);
  });
  it("is false for a terminal that is neither connected nor writable", async () => {
    expect(await alive({ connected: false, writable: false })).toBe(false);
  });
  it("is true for a running terminal", async () => {
    expect(await alive({ status: "running", connected: true, writable: true, orphaned: false })).toBe(true);
  });
  it("is true for a terminal that shows no liveness fields", async () => {
    expect(await alive({ status: "running" })).toBe(true);
  });
  it("is false for status exited", async () => {
    expect(await alive({ status: "exited" })).toBe(false);
  });
  it.each([
    ["terminal not found", undefined, false],
    ["Terminal has exited.", undefined, false],
    ["Terminal term_1 has exited.", undefined, false],
    ["No such terminal.", undefined, false],
    ["not found", "terminal_not_found", false],
    ["terminal_handle_stale", "terminal_handle_stale", true],
    ["The orca CLI was not found: it is neither beside Orca nor named by PATH.", undefined, true],
    ["unknown command 'terminal'", undefined, true],
    ["Unknown terminal command.", undefined, true],
    ["Terminal CLI not found.", undefined, true],
    ["Terminal other not found.", undefined, true],
    ["spawn orca ENOENT", "ENOENT", true],
    ["timeout", undefined, true],
  ] as const)("classifies %s (%s) with alive=%s", async (message, code, present) => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockRejectedValue(Object.assign(new Error(message), { code }));
    expect(await adapter.terminalAlive("term_1")).toBe(present);
  });
});

describe("terminalStale", () => {
  it.each([["terminal_handle_stale", true], ["terminal_not_found", false], ["ENOENT", false], [undefined, false]] as const)(
    "reads a failure with code %s as stale=%s", async (code, stale) => {
      const adapter = new OrcaAdapter(worker);
      vi.spyOn(adapter, "runCli").mockRejectedValue(Object.assign(new Error("failed"), { code }));
      expect(await adapter.terminalStale("term_1")).toBe(stale);
    });
  it("is false for a terminal Orca can show", async () => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: { status: "running" } } as never);
    expect(await adapter.terminalStale("term_1")).toBe(false);
  });
});
