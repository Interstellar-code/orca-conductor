import { afterEach, expect, it, vi } from "vitest";
import {
  decisions, duplicateAnswer, jevDisconnect, jevModels, jevRecover, jevRefreshModels,
  jevSetKey, jevStatus, jevTest, undoJevDecision, type JevStatus,
} from "../src/ui/board/jev/data";
import { jevLive, scoreText, thresholdText, undoVisible } from "../src/ui/board/jev/model";

const generation = "c41781f9-f0cc-4fb4-bb36-79a5c64125a9";
const model = "jev-latest";
const on = {
  generation, model, keySaved: true, connected: true, enabled: true, mode: "on",
  blocked: undefined, freshness: "fresh", lastTest: undefined,
} as const satisfies JevStatus;

it("shows live controls only from an on status, not from saved settings or a prior connection", () => {
  expect(jevLive(on)).toBe(true);
  expect(jevLive(undefined)).toBe(false);
  expect(jevLive(null)).toBe(false);
  expect(jevLive({ ...on, mode: "off", enabled: false })).toBe(false);
  expect(jevLive({ ...on, mode: "not-connected", keySaved: false, connected: false })).toBe(false);
  expect(jevLive({ ...on, mode: "key-rejected", connected: false })).toBe(false);
  expect(jevLive({ ...on, mode: "off", model: "rules" })).toBe(false);
  expect(jevLive({ ...on, model: "rules" })).toBe(false);
});

it("uses two decimal places and keeps Undo tied to the projected verdict, not live status or time", () => {
  expect(scoreText(0.911)).toBe("0.91");
  expect(thresholdText(0.8)).toBe("0.80");
  expect(undoVisible({ state: "available" })).toBe(true);
  for (const state of ["pending-not-reopened", "expired", "final", "done", "none"] as const) {
    expect(undoVisible({ state })).toBe(false);
  }
});

function frame() {
  const request = vi.fn();
  vi.stubGlobal("window", { orca: { plugin: { request } } });
  return request;
}
afterEach(() => { vi.unstubAllGlobals(); });

it("reads the scoped status and keeps a missing catalogue distinct from failed reads", async () => {
  const request = frame();
  request.mockResolvedValueOnce(on);
  expect(await jevStatus("p")).toEqual(on);
  expect(request).toHaveBeenCalledWith("api.jevStatus", { projectId: "p" }, expect.anything());
  for (const reply of [
    { kind: "models", names: [model], freshness: "fresh" },
    { kind: "models", names: [], freshness: "missing" },
    { kind: "unavailable", names: [], freshness: "missing" },
    { kind: "state-unreadable", names: [], freshness: "missing" },
  ]) {
    request.mockResolvedValueOnce(reply);
    expect(await jevModels()).toEqual(reply);
    expect(request).toHaveBeenLastCalledWith("api.jevModels", {}, expect.anything());
  }
  request.mockRejectedValueOnce(new Error("offline"));
  await expect(jevModels()).rejects.toThrow("offline");
});

it("forwards the opaque cursor and original scope even after disconnect", async () => {
  const request = frame();
  const query = { scope: { projectId: "p" }, limit: 1, since: "2026-12-08T00:00:00Z", outcome: "decided" } as const;
  request.mockResolvedValueOnce({ enabled: false, nextBefore: "opaque" }).mockResolvedValueOnce({ nextBefore: null });
  const first = await decisions(query);
  const last = await decisions({ ...query, before: first.nextBefore! });
  expect(request).toHaveBeenLastCalledWith("api.decisions", { ...query, before: "opaque" }, expect.anything());
  expect(last.nextBefore).toBeNull();
});

it("scopes setup, preserves saved model, generation and row revisions, and never reuses an operation", async () => {
  const request = frame();
  const key = "test-key-not-real";
  const projectId = "p";
  const undo = { decisionId: "d", expectedRevision: 7 };
  const duplicate = { itemId: "i", expectedRevision: 3, answer: "duplicate", ofRef: "#33" } as const;
  const results = [
    { kind: "saved" }, { kind: "models", names: [model] }, { kind: "answer", choice: "blue", score: 0.91 },
    { kind: "disconnected" }, { kind: "recovered", generation },
  ].map(result => ({ result }));
  for (const reply of results) request.mockResolvedValueOnce(reply);
  expect(await Promise.all([
    jevSetKey(projectId, key), jevRefreshModels(projectId), jevTest(projectId, model),
    jevDisconnect(projectId), jevRecover(projectId, generation),
  ])).toEqual(results);
  await undoJevDecision(undo);
  await duplicateAnswer(duplicate);
  await undoJevDecision(undo);
  const ids = new Set<string>();
  expect(request.mock.calls.map(([name, { operationId, ...input }]) => {
    expect(operationId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    ids.add(operationId);
    return [name, input];
  })).toEqual([
    ["api.jevSetKey", { projectId, key }], ["api.jevRefreshModels", { projectId }],
    ["api.jevTest", { projectId, model }], ["api.jevDisconnect", { projectId }],
    ["api.jevRecover", { projectId, generation }], ["api.undoJevDecision", undo],
    ["api.duplicateAnswer", duplicate], ["api.undoJevDecision", undo],
  ]);
  expect(ids.size).toBe(8);
});

it("preserves setup issues, test reasons and event warnings but strips refusal and transport diagnostics", async () => {
  const request = frame();
  for (const kind of ["bad-key", "denied", "unavailable", "abandoned", "busy", "stopping", "state-unreadable", "id-used", "uncertain", "stale", "active", "nothing-to-recover"]) {
    request.mockResolvedValueOnce({ result: { kind } });
    expect(await jevRecover("p", generation)).toEqual({ result: { kind } });
  }
  const failure = { result: { kind: "none", reason: "timeout" }, eventFailed: true };
  request.mockResolvedValueOnce(failure);
  expect(await jevTest("p", model)).toEqual(failure);
  const key = "test-key-not-real";
  for (const code of ["GRANT_FORBIDDEN", "GRANT_WRONG_SURFACE"]) {
    request.mockResolvedValueOnce({ ok: false, code, error: key });
    expect(await jevSetKey("p", key)).toEqual({ refusal: code });
  }
  request.mockRejectedValueOnce(new Error(key));
  expect(await jevSetKey("p", key)).toEqual({ refusal: "transport" });
});
