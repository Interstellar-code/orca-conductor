import { expect, it } from "vitest";
import { decisionModel } from "../src/worker/jev";
import { answer, contract, question } from "./jev-contract";

contract(async result => result);

it("uses the same bounded choice snapshot while dispatch and answer are pending", async () => {
  const choices = ["a", "b"];
  let wire: readonly string[] | undefined;
  let admitted!: () => void;
  const gate = new Promise<void>(resolve => { admitted = resolve; });
  let sent!: () => void;
  const dispatched = new Promise<void>(resolve => { sent = resolve; });
  let respond!: (result: typeof answer) => void;
  const reply = new Promise<typeof answer>(resolve => { respond = resolve; });
  const model = decisionModel({
    now: () => 0,
    async admit() {
      await gate;
      return { model: "jev-latest", connected: true, generation: "one", cooldown: 0 };
    },
    dispatch(_project, _ticket, request) {
      wire = request.choices;
      sent();
      return reply;
    },
    finish: async () => true,
    test: async () => answer,
  });
  const result = model.ask({ ...question, choices });
  choices[1] = "ghp_example123";
  admitted();
  await dispatched;
  expect(wire).toEqual(["a", "b"]);
  choices.splice(0, choices.length, "merge");
  respond(answer);
  expect(await result).toEqual(answer);
});
