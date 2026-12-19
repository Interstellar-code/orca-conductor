import { afterEach, expect, it, vi } from "vitest";
import { decisionModel, none, type Reply } from "../src/worker/jev";
import type { JevQuestion } from "../src/shared/jev";

export const question: JevQuestion = { projectId: "local", repoRoot: "/repo", point: "route", text: "Which?", choices: ["a", "b"], fields: { title: "item" } };
export const answer = { kind: "answer", choice: "b", score: 0.8 } as const;
export function contract(send: (result: Reply, signal: AbortSignal) => Promise<Reply>) {
  function setup() {
    const ticket = { model: "jev-latest", connected: true, generation: "one", cooldown: 0 };
    const key = vi.fn(async () => "saved");
    const transport = vi.fn(send);
    let reply: Reply = answer;
    const model = decisionModel({
      now: () => Date.now(), admit: async () => ({ ...ticket }),
      async dispatch(_project, _ticket, _request, signal) {
        if (!await key()) return none("no-key");
        return transport(reply, signal);
      },
      async finish(_project, _ticket, _reply, cooldown) {
        if (cooldown !== undefined) ticket.cooldown = cooldown;
        return true;
      },
      test: async () => transport(reply, new AbortController().signal),
    });
    return { ...model, key, ticket, transport, set: (value: Reply) => { reply = value; } };
  }
  afterEach(() => { vi.useRealTimers(); });
  it("asks with a tested model independently of enablement and bounds the answer", async () => {
    const { ask, set } = setup();
    expect(await ask(question)).toEqual(answer);
    for (const score of [0, 1, -1, 1.1, NaN, Infinity]) {
      set({ ...answer, score, note: "untrusted" });
      expect(await ask(question)).toEqual(score === 0 || score === 1 ? { ...answer, score } : none("invalid-answer"));
    }
    set({ ...answer, choice: "c" });
    expect(await ask(question)).toEqual(none("invalid-answer"));
  });
  it("rejects unsafe or empty input and disconnected models before key access", async () => {
    const { ask, key, ticket } = setup();
    for (const point of ["merge", "release", "delete", "inject", "order", "plan-approval", "release-gate"]) {
      expect(await ask({ ...question, point } as JevQuestion)).toEqual(none("not-askable"));
    }
    for (const choices of [[], [""], ["a".repeat(81)], Array.from({ length: 13 }, (_, i) => String(i))]) {
      expect(await ask({ ...question, choices })).toEqual(none("no-input"));
    }
    expect(await ask({ ...question, fields: {} })).toEqual(none("no-input"));
    ticket.connected = false;
    expect(await ask(question)).toEqual(none("not-connected"));
    for (ticket.model of ["", "rules"]) expect(await ask(question)).toEqual(none("off"));
    expect(key).not.toHaveBeenCalled();
  });
  it("does not leak exceptions or guess", async () => {
    const { key, ask, set, transport } = setup();
    key.mockResolvedValueOnce("");
    expect(await ask(question)).toEqual(none("no-key"));
    for (const reason of ["refused", "rate-limited"] as const) {
      set(none(reason));
      expect(await ask(question)).toEqual(none(reason));
    }
    const other = setup();
    other.transport.mockRejectedValueOnce(new Error("private"));
    expect(await other.ask(question)).toEqual(none("unreachable"));
    expect(await other.ask(question)).toEqual(none("rate-limited"));
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it.each([true, false])("bounds abort=%s without retries and cools down only after deadline", async caller => {
    vi.useFakeTimers();
    const { ask, transport } = setup();
    const controller = new AbortController();
    transport.mockImplementationOnce(() => new Promise(() => {}));
    const result = ask(question, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(caller ? 1 : 20_000);
    if (caller) controller.abort();
    expect(await result).toEqual(none("timeout"));
    expect(transport.mock.calls[0]![1].aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
    if (!caller) {
      await vi.advanceTimersByTimeAsync(29_999);
      expect(await ask(question)).toEqual(none("rate-limited"));
      expect(transport).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(await ask({ ...question, projectId: "another-project" })).toEqual(answer);
  });
}
