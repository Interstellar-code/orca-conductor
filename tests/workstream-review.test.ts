import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkstreamProposal, WorkstreamReview } from "../src/shared/workstream-review";
import type { OrcaWorker } from "../src/worker/adapter";
import { registerWorkstreamReview } from "../src/worker/workstream-review";

const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } };
const dashboard = { panel: { id: "sidebar-1", surface: "panel", contributionId: "dashboard" } };
const otherDashboard = { panel: { ...dashboard.panel, id: "sidebar-2" } };
const command: WorkstreamProposal = {
  kind: "delete", projectId: "p", id: "support", baseDigest: "a".repeat(64),
  expect: `sha256:${"b".repeat(64)}`, operationId: "00000000-0000-4000-8000-000000000001",
};
const decision = { projectId: command.projectId, approve: true };
type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
type Context = Parameters<Handler>[1];

function setup() {
  const handlers = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  const write = vi.fn();
  const inScope = vi.fn(async () => true);
  const execute = vi.fn(async (_snapshot, admission: { recheck(): Promise<void>; admit(): void }) => {
    await admission.recheck();
    admission.admit();
    write();
    return { ok: true };
  });
  const review = registerWorkstreamReview({
    handle(name, handler) {
      handlers.set(name, handler);
      return { dispose() { handlers.delete(name); } };
    },
    post,
  }, (panel) => {
    const caller = panel as typeof board.panel | undefined;
    return caller?.surface === "editor" && caller.contributionId === "factory-board";
  }, async (proposal) => ({
    command: proposal, root: "/checkout", name: "Support", file: ".conductor/workstreams/support.flow.json",
    impact: { items: [], rules: [], crossLinks: [], token: proposal.expect },
  }), inScope, execute);
  const read = async (input: unknown, context: typeof board) => handlers.get("api.workstreamReview")!(input, context as unknown as Context);
  const answer = async (input: unknown, context: typeof board = dashboard) => handlers.get("api.answerWorkstream")!(input, context as unknown as Context);
  return {
    stop: review.stop, execute, write, inScope, answer, read,
    async propose() {
      const result = read(command, board);
      await Promise.race([vi.waitFor(() => expect(post).toHaveBeenCalledWith("workstream-review-changed", null)), result]);
      return { result };
    },
    async token(context = dashboard) {
      expect(await read({}, context)).toBe(true);
      const delivery = post.mock.calls.findLast(([name]) => name === "workstream-review");
      expect(delivery?.[2]).toEqual({ panel: context.panel.id });
      const payload = delivery?.[1] as WorkstreamReview;
      return payload.token;
    },
  };
}

let review: ReturnType<typeof setup>;
beforeEach(() => { review = setup(); });
afterEach(() => {
  review.stop();
  vi.useRealTimers();
});

it("requires a token issued to the answering dashboard and rejects Board answers", async () => {
  const { result } = await review.propose();
  void result.catch(() => {}); // Cleanup cancels the proposal if an assertion fails before it is answered.
  const token = await review.token();
  await expect(review.answer(decision)).rejects.toThrow(/token/);
  await expect(review.answer({ ...decision, token }, otherDashboard)).rejects.toThrow(/expired or changed/);
  await expect(review.answer({ ...decision, token }, board)).rejects.toThrow(/open the Conductor sidebar/i);
  expect(review.execute).not.toHaveBeenCalled();
  await expect(review.answer({ ...decision, token })).resolves.toEqual({ ok: true });
  await expect(result).resolves.toEqual({ ok: true });
});

it("expires the review and rejects its issued token without invoking the write", async () => {
  vi.useFakeTimers();
  const { result } = await review.propose();
  const expired = expect(result).rejects.toThrow(/expired or changed/);
  const token = await review.token();
  await vi.advanceTimersByTimeAsync(60_000);
  await expired;
  await expect(review.answer({ ...decision, token })).rejects.toThrow(/expired or changed/);
  await expect(review.read({}, dashboard)).resolves.toBe(false);
  expect(review.execute).not.toHaveBeenCalled();
});

it("consumes all issued tokens on the first answer", async () => {
  const { result } = await review.propose();
  void result.catch(() => {});
  const token = await review.token();
  const otherToken = await review.token(otherDashboard);
  await expect(review.answer({ ...decision, token })).resolves.toEqual({ ok: true });
  await expect(result).resolves.toEqual({ ok: true });
  await expect(review.answer({ ...decision, token })).rejects.toThrow(/expired or changed/);
  await expect(review.answer({ ...decision, token: otherToken }, otherDashboard)).rejects.toThrow(/expired or changed/);
  expect(review.execute).toHaveBeenCalledOnce();
});

it("refuses a second proposal and rechecks sidebar scope at write admission", async () => {
  const { result } = await review.propose();
  const refused = expect(result).rejects.toThrow(/expired or changed/);
  const token = await review.token();
  await expect(review.read(command, board)).rejects.toThrow(/pending workstream change/i);
  review.inScope.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(review.answer({ ...decision, token })).rejects.toThrow(/expired or changed/);
  await refused;
  expect(review.write).not.toHaveBeenCalled();
});
