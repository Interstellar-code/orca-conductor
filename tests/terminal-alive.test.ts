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
  it("keeps the error path: not found means gone, other errors mean alive", async () => {
    const adapter = new OrcaAdapter(worker);
    const run = vi.spyOn(adapter, "runCli");
    run.mockRejectedValueOnce(new Error("terminal not found"));
    expect(await adapter.terminalAlive("term_1")).toBe(false);
    run.mockRejectedValueOnce(new Error("timeout"));
    expect(await adapter.terminalAlive("term_1")).toBe(true);
  });
});
