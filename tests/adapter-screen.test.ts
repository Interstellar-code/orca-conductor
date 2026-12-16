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

afterEach(() => vi.restoreAllMocks());

describe("readScreen", () => {
  it("reads the visible screen with the exact CLI arguments and timeout", async () => {
    const adapter = new OrcaAdapter(worker);
    const run = vi.spyOn(adapter, "runCli").mockResolvedValue({
      terminal: { source: "screen", tail: ["first", "second"] },
    } as never);

    expect(await adapter.readScreen("term_1")).toEqual(["first", "second"]);
    expect(run).toHaveBeenCalledExactlyOnceWith(["terminal", "read", "--screen", "--terminal", "term_1"], 15_000);
  });

  it("joins chains of wrapped rows using each preceding row's trailing spaces", async () => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: {
      source: "screen",
      tail: ["one", "two", "three", "separate", "end"],
      tailRows: [
        { wrapped: false, trailingSpaces: 2 },
        { wrapped: true, trailingSpaces: 1 },
        { wrapped: true, trailingSpaces: 4 },
        { wrapped: false, trailingSpaces: 3 },
        { wrapped: true, trailingSpaces: 0 },
      ],
    } } as never);

    expect(await adapter.readScreen("term_1")).toEqual(["one  two three", "separate   end"]);
  });

  it("accepts a limited screen", async () => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({
      terminal: { source: "screen", limited: true, tail: ["visible"] },
    } as never);
    expect(await adapter.readScreen("term_1")).toEqual(["visible"]);
  });

  it.each(["screen-unavailable", "stream"])("rejects source %s even when tail is present", async (source) => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: { source, tail: ["stale"] } } as never);
    await expect(adapter.readScreen("term_1")).rejects.toThrow();
  });

  it("rejects a screen without a tail", async () => {
    const adapter = new OrcaAdapter(worker);
    vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: { source: "screen" } } as never);
    await expect(adapter.readScreen("term_1")).rejects.toThrow();
  });

  it("propagates a failed CLI call", async () => {
    const adapter = new OrcaAdapter(worker);
    const failure = new Error("CLI failed");
    vi.spyOn(adapter, "runCli").mockRejectedValue(failure);
    await expect(adapter.readScreen("term_1")).rejects.toBe(failure);
  });
});
