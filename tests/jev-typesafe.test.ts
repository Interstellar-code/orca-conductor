import { expect, it, vi } from "vitest";
import { createTypeSafe, none, type Reply } from "../src/worker/jev";
import fixture from "../scripts/spike-evidence/jev-fixture.json";
import { contract } from "./jev-contract";

contract(async (reply: Reply, signal) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    if (reply.kind === "none") return new Response("private", { status: reply.reason === "refused" ? 401 : 429 });
    return Response.json({ model: "jev-latest", answers: { choice: { type: "choice", choice: reply.choice, confidence: 0.1,
      probabilities: { [reply.choice]: reply.score } } } });
  });
  return createTypeSafe(fetch, Date.now).ask("fake-canary-key", "jev-latest", { text: "Which?", choices: ["a", "b"], fields: { title: "item" } }, signal);
});
const signal = new AbortController().signal;
const key = "fake-canary-provider-key";
it("sends authenticated discovery without request body and exposes only published names", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ models: [{ name: "jev-latest", other: key }] }));
  const provider = createTypeSafe(fetch, () => 0);
  expect(await provider.list(key, signal)).toEqual({ kind: "models", names: ["jev-latest"] });
  const [url, options] = fetch.mock.calls[0]!;
  expect(String(url)).toBe("https://api.typesafe.ai/v1/models");
  expect(options).toEqual({ method: "GET", redirect: "error", signal, headers: { Authorization: `Bearer ${key}` }, body: undefined });
  fetch.mockResolvedValueOnce(Response.json({ models: [{ name: key }] }));
  expect(await provider.list(key, signal)).toEqual(none("invalid-answer"));
});
it("runs the fixed question for the selected name and accepts only exact or documented resolution", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const provider = createTypeSafe(fetch, () => 0);
  const base = { ...fixture.response, answers: { choice: fixture.response.answers.color } };
  for (const [resultModel, ok] of [["jev-latest", true], ["jev-1.14.0", true], ["jev-1.16.0", false], [undefined, false]] as const) {
    fetch.mockResolvedValueOnce(Response.json({ ...base, model: resultModel }));
    expect(await provider.test(key, "jev-latest", signal)).toEqual(ok ? { kind: "answer", choice: "blue", score: 0.8 } : none("invalid-answer"));
  }
  const [url, options] = fetch.mock.calls[0]!;
  expect(String(url)).toBe("https://api.typesafe.ai/v1/systemone");
  expect(JSON.parse(String(options?.body))).toEqual({ model: "jev-latest", state: { statement: fixture.request.state },
    questions: { choice: { type: "choice", instructions: fixture.request.questions.color.instructions, criteria: { blue: "blue", green: "green" } } } });
});
it.each([
  [400, "invalid-answer"], [413, "invalid-answer"], [415, "invalid-answer"], [422, "invalid-answer"],
  [401, "refused"], [403, "refused"], [429, "rate-limited"], [500, "unreachable"], [529, "unreachable"],
] as const)("maps HTTP %s without provider bodies", async (status, reason) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(JSON.stringify(fixture.error422.body), { status, headers: { "Retry-After": "70" } }));
  expect(await createTypeSafe(fetch, () => 0).test(key, "jev-latest", signal)).toEqual({ ...none(reason),
    ...(reason === "refused" ? { rejected: true } : reason === "rate-limited" ? { retryAfter: 70_000 } : {}) });
});
it("fails closed if the exact active key was pasted into a field", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  expect(await createTypeSafe(fetch, () => 0).ask(key, "jev-latest", { text: "Which?", choices: ["a"], fields: { title: key } }, signal)).toEqual(none("no-input"));
  expect(fetch).not.toHaveBeenCalled();
});
