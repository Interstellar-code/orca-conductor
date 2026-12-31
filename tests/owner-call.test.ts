import { afterEach, expect, it, vi } from "vitest";
import { call, callOwner } from "../src/ui/orca";

afterEach(() => { vi.unstubAllGlobals(); });

it("gives owner actions the same time limit as other requests (#326)", async () => {
  const request = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("window", { orca: { plugin: { request } } });
  await callOwner("resume", { projectId: "alpha" });
  await call("state");
  expect(request.mock.calls).toEqual([
    ["api.resume", { projectId: "alpha" }, { timeoutMs: 60_000 }],
    ["api.state", {}, { timeoutMs: 60_000 }],
  ]);
});
