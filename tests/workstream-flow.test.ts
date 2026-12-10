import { describe, expect, it } from "vitest";
import { FlowSchema, parseFlow, stageNumbers, type FlowBlock } from "../src/shared/workstream-flow";

const data = {
  version: 1, name: "Example", color: "#60a5fa",
  blocks: [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "Features" },
    { id: "build", kind: "team", title: "Build", x: 1, y: 0, team: "", skills: [], stage: "99", exit: { by: "command" } },
    { id: "choose", kind: "decision", title: "Any checks?", x: 2, y: 0, question: "Passed?", by: "rules-then-jev", point: "", rule: { when: [{ kinds: ["bug"] }], answer: "no", otherwise: "undecided" } },
    { id: "gate", kind: "gate", title: "Approve", x: 3, y: 0, who: "owner", purpose: "plan" },
    { id: "check", kind: "command", title: "Check", x: 4, y: 0, mode: "check" },
    { id: "done", kind: "end", title: "Shipped", x: 5, y: 0, sub: "Done" },
  ],
  links: [
    { id: "1", from: "in", to: "build", on: "next" },
    { id: "2", from: "build", to: "choose", on: "next" },
    { id: "3", from: "choose", to: "gate", on: "yes" },
    { id: "4", from: "gate", to: "check", on: "approved" },
    { id: "5", from: "check", to: "docs/write", on: "yes" },
    { id: "6", from: "check", to: "build", on: "no", max: 2 },
  ],
};

const parsed = (value: unknown) => parseFlow(JSON.stringify(value));

const team = (id: string, y: number): FlowBlock => ({ id, kind: "team", title: id, x: 0, y, team: "build", skills: [], exit: { by: "lead" } });

describe("workstream flow schema", () => {
  it("loads all kinds, preserves drafts and recomputes obsolete stage copies", () => {
    const result = parsed(data);
    expect(result).toMatchObject({ ok: true, flow: { blocks: [
      data.blocks[0], { ...data.blocks[1], stage: "1" }, data.blocks[2],
      { ...data.blocks[3], timeoutHours: 24 }, { ...data.blocks[4], onFail: "stop" }, data.blocks[5],
    ], links: data.links } });
    const absent = data.blocks.map((block) => block.kind === "decision" ? { ...block, point: undefined } : block);
    expect(parsed({ ...data, blocks: absent })).toMatchObject({ ok: true });
  });

  it.each([
    ["both sources", { blocks: data.blocks.map((block) => block.kind === "command" ? { ...block, command: "unit", oneOff: "npm test" } : block) }, "blocks.4"],
    ["noninteger position", { blocks: [{ ...data.blocks[0], x: 0.1 }, ...data.blocks.slice(1)] }, "blocks.0.x"],
    ["second start", { blocks: [...data.blocks, { ...data.blocks[0], id: "another" }] }, "blocks"],
    ["no end", { blocks: data.blocks.slice(0, -1) }, "blocks"],
    ["duplicate id", { blocks: [...data.blocks, data.blocks[1]] }, "blocks.6.id"],
    ["duplicate link", { links: [...data.links, { ...data.links[0], from: "gate", on: "changes" }] }, "links.6.id"],
    ["ambiguous branch", { links: [...data.links, { ...data.links[0], id: "other" }] }, "links.6.on"],
    ["absent source", { links: [{ ...data.links[0], from: "absent" }] }, "links.0.from"],
    ["absent local target", { links: [{ ...data.links[0], to: "absent" }] }, "links.0.to"],
    ["start target", { links: [{ ...data.links[0], to: "in" }] }, "links.0.to"],
    ["invalid branch", { links: [{ ...data.links[0], on: "yes" }] }, "links.0.on"],
    ["limit on next", { links: [{ ...data.links[0], max: 2 }] }, "links.0.max"],
    ["limit above five", { links: [...data.links.slice(0, -1), { ...data.links[5], max: 6 }] }, "links.5.max"],
  ])("rejects %s at the structural error's path", (_label, patch, path) => {
    expect(parsed({ ...data, ...patch })).toMatchObject({ ok: false, code: "invalid_flow", path });
  });

  it("distinguishes malformed JSON from an oversized UTF-8 flow", () => {
    expect(parseFlow("{")).toMatchObject({ ok: false, code: "invalid_json" });
    expect(parseFlow(JSON.stringify({ ...data, blocks: [{ ...data.blocks[0], sub: "é".repeat(150_000) }, ...data.blocks.slice(1)] })))
      .toMatchObject({ ok: false, code: "invalid_flow" });
  });
});

describe("stage numbering", () => {
  it("numbers detached and sibling-entry blocks, resolves ties by id, and continues suffixes past z", () => {
    const peers = Array.from({ length: 28 }, (_, index) => team(`p-${String(index).padStart(2, "0")}`, index === 1 ? 0 : index));
    const flow = FlowSchema.parse({ ...data, blocks: [data.blocks[0], team("after", 0), ...peers.toReversed(), data.blocks[5]], links: [
      { id: "a", from: "p-00", to: "after", on: "next" },
      { id: "b", from: "after", to: "sibling/entry", on: "next" },
    ] });
    expect(stageNumbers(flow)).toMatchObject({ "p-00": "1a", "p-01": "1b", "p-08": "1i", "p-25": "1z", "p-26": "1aa", "p-27": "1ab", after: "2" });
  });

  it("ignores DFS back-edges and uses the longest remaining route through nonteam blocks", () => {
    const flow = FlowSchema.parse({ ...data, blocks: [data.blocks[0], data.blocks[2], team("first", 0), team("second", 10), team("join", 0), data.blocks[5]], links: [
      { id: "a", from: "in", to: "choose", on: "next" },
      { id: "b", from: "choose", to: "first", on: "yes" },
      { id: "c", from: "choose", to: "second", on: "no" },
      { id: "d", from: "first", to: "join", on: "next" },
      { id: "e", from: "second", to: "join", on: "next" },
      { id: "f", from: "join", to: "choose", on: "next" },
    ] });
    expect(stageNumbers(flow)).toEqual({ first: "1a", second: "1b", join: "2" });
  });
});
