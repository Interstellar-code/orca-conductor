import { afterEach, expect, it, vi } from "vitest";
import type { OrcaWorker } from "../src/worker/adapter";
import type { SettingsReview } from "../src/shared/settings-review";
import { registerSettingsReview } from "../src/worker/settings-review";

const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } };
const sidebar = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
type Context = Parameters<Handler>[1];
let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); });

function setup() {
  const handlers = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  const scope = vi.fn(async () => true);
  const execute = vi.fn(async (_snapshot, recheck: () => Promise<void>) => { await recheck(); return { ok: true }; });
  const review = registerSettingsReview({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; }, post },
    (panel) => panel === board.panel, async (command) => ({ command, projectId: command.projectId, projectName: "project", root: "/project", file: "factory.json", changes: [] }), scope, execute);
  stop = review.stop;
  const call = (name: string, input: unknown, context: unknown) => Promise.resolve(handlers.get(name)!(input, context as Context));
  return { call, post, scope, execute, async propose() {
    const result = call("api.settingsReview", { projectId: "p", revision: "defaults", patches: [{ path: ["gates", "planApproval"], value: false }] }, board);
    void result.catch(() => {});
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
    return result;
  }, async token() {
    expect(await call("api.settingsReview", {}, sidebar)).toBe(true);
    return (post.mock.calls.findLast(([name]) => name === "settings-review")![1] as SettingsReview).token;
  } };
}

it("rejects wrong scope, project and non-sidebar answers", async () => {
  const r = setup();
  // Keep the pending promise unawaited until a response arrives.
  const result = r.propose();
  await vi.waitFor(() => expect(r.post).toHaveBeenCalled());
  r.scope.mockResolvedValueOnce(false);
  expect(await r.call("api.settingsReview", {}, sidebar)).toBe(false);
  const token = await r.token();
  await expect(r.call("api.answerSettingsReview", { projectId: "other", token, approve: true }, sidebar)).rejects.toThrow();
  await expect(r.call("api.answerSettingsReview", { projectId: "p", token, approve: true }, {})).rejects.toThrow();
  r.scope.mockResolvedValue(false);
  await expect(r.call("api.answerSettingsReview", { projectId: "p", token, approve: true }, sidebar)).rejects.toThrow();
  await expect(result).rejects.toThrow();
  expect(r.execute).not.toHaveBeenCalled();
});

it("expires unanswered reviews without saving", async () => {
  vi.useFakeTimers();
  const r = setup();
  const result = r.call("api.settingsReview", { projectId: "p", revision: "defaults", patches: [{ path: ["gates", "planApproval"], value: false }] }, board);
  const expired = expect(result).rejects.toThrow(/expired/i);
  await vi.advanceTimersByTimeAsync(0);
  const token = await r.token();
  await vi.advanceTimersByTimeAsync(60_000);
  await expired;
  await expect(r.call("api.answerSettingsReview", { projectId: "p", token, approve: true }, sidebar)).rejects.toThrow();
  expect(r.execute).not.toHaveBeenCalled();
});

it("declines and cancels without saving", async () => {
  const r = setup();
  const result = r.propose();
  await vi.waitFor(() => expect(r.post).toHaveBeenCalled());
  const token = await r.token();
  await r.call("api.answerSettingsReview", { projectId: "p", token, approve: false }, sidebar);
  await expect(result).rejects.toThrow(/declined/i);
  expect(r.execute).not.toHaveBeenCalled();
  const next = r.propose();
  await vi.waitFor(() => expect(r.post.mock.calls.filter(([name]) => name === "settings-review-changed").length).toBeGreaterThan(2));
  await r.call("api.cancelSettingsReview", { projectId: "p" }, board);
  await expect(next).rejects.toThrow(/cancelled/i);
});
