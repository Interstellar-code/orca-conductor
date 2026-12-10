import { describe, expect, it } from "vitest";
import { defaultFactorySettings, DECISION_POINT_IDS, resolveCommand, type FactoryCommand } from "../src/shared/factory-settings";
import { FlowSchema, type Flow, type FlowBlock, type FlowLink } from "../src/shared/workstream-flow";
import { resolveBlockCommand, validateFlow, type FlowContext } from "../src/shared/workstream-validate";

const position = { x: 0, y: 0 };
const intake = { ...position, id: "in", kind: "start", title: "Intake", sub: "" } as const;
const end = { ...position, id: "done", kind: "end", title: "Done", sub: "" } as const;
const build = { ...position, id: "build", kind: "team", title: "Build", team: "", skills: [], exit: { by: "command", command: "build" } } satisfies FlowBlock;
const decide = { ...position, id: "decide", kind: "decision", title: "Decide", by: "rules-then-jev", point: "", question: "Okay?" } as const;
const gate = { ...position, id: "gate", kind: "gate", title: "Approval", who: "owner", purpose: "plan", timeoutHours: 24 } as const;
const check = { ...position, id: "check", kind: "command", title: "Check", mode: "check", onFail: "stop" } as const;

function flow(blocks: FlowBlock[], links: [string, string, FlowLink["on"]][]): Flow {
  return FlowSchema.parse({ version: 1, name: "Fixture", color: "#60a5fa", blocks: [intake, ...blocks, end],
    links: links.map(([from, to, on], index) => ({ id: `e${index}`, from, to, on })) });
}

function context(workstreamId: string, flows: Record<string, Flow> = {}, commands: FactoryCommand[] = []): FlowContext {
  return { workstreamId, flows, hasTeam: (name) => name === "build-team", decisionPoints: new Set(DECISION_POINT_IDS),
    gates: defaultFactorySettings().gates, resolveCommand: (id, workstream) => resolveCommand(commands, id, workstream) };
}

describe("workstream flow problems", () => {
  it("reports the exact design language for incomplete and disconnected drafts", () => {
    const draft = flow([build, decide, gate, check], [["in", "choose/check", "next"], ["decide", "check", "yes"]]);
    expect(validateFlow(draft, context("development")).map(({ text }) => text)).toEqual([
      "Build: nothing leads here", "Build: it leads nowhere", "Build: pick a team", 'Build: exit command "build" is not defined',
      "Decide: nothing leads here", "Decide: pick a decision point", "Decide: needs a yes and a no branch",
      "Approval: nothing leads here", "Approval: it leads nowhere", "Approval: needs an approved link",
      "Check: it leads nowhere", "Check: pick a command", "Check: needs a yes and a no branch", "Done: nothing leads here",
      "Intake: a link goes to a block that does not exist", "No path from Intake to an End block",
    ]);
    const blankExit = flow([{ ...build, exit: { by: "command", command: " " } }], [["in", "build", "next"], ["build", "done", "next"]]);
    expect(validateFlow(blankExit, context("development"))).toContainEqual({ blockId: "build", code: "PICK_EXIT_COMMAND", text: "Build: pick an exit command" });
  });

  it("follows a cross-link to a real End and counts incoming sibling links", () => {
    const source = flow([decide], [["in", "decide", "next"], ["decide", "docs/done", "yes"], ["decide", "done", "no"]]);
    const docs = flow([], [["in", "development/done", "next"]]);
    const siblings = { development: source, docs };
    expect(validateFlow(docs, context("docs", siblings))).toEqual([]);
    expect(validateFlow(source, context("development", siblings)).map(({ code }) => code)).toEqual(["PICK_DECISION_POINT"]);
  });

  it("rejects an automatic decision cycle reachable only from a detached explicit entry", () => {
    const first = { ...decide, point: "route" };
    const second = { ...decide, id: "another", title: "Another", point: "route" };
    const graph = flow([first, second], [["in", "done", "next"], ["decide", "another", "yes"], ["decide", "done", "no"], ["another", "decide", "yes"], ["another", "done", "no"]]);
    expect(validateFlow(graph, context("development"))).toEqual([
      { blockId: "decide", code: "AUTOMATIC_CYCLE", text: "Decide: automatic cycle has no team entry or owner wait" },
    ]);
  });

  it("rejects a qualified automatic cycle without falsely counting a cross-link as an End", () => {
    function cycle(sibling: string): Flow {
      return flow([{ ...decide, point: "route" }], [["in", "decide", "next"], ["decide", `${sibling}/decide`, "yes"], ["decide", `${sibling}/decide`, "no"]]);
    }
    const siblings = { development: cycle("docs"), docs: cycle("development") };
    for (const [id, graph] of Object.entries(siblings)) {
      expect(validateFlow(graph, context(id, siblings)).map(({ code }) => code)).toEqual(["NOTHING_LEADS_HERE", "AUTOMATIC_CYCLE", "NO_PATH_TO_END"]);
    }
  });

  it("only treats an enabled Plan gate as an owner wait in an otherwise automatic cycle", () => {
    const graph = flow([{ ...decide, point: "route" }, gate], [["in", "decide", "next"], ["decide", "gate", "yes"], ["decide", "done", "no"], ["gate", "decide", "approved"]]);
    const enabled = context("development");
    expect(validateFlow(graph, enabled)).toEqual([]);
    expect(validateFlow(graph, { ...enabled, gates: { ...enabled.gates, planApproval: false } })).toContainEqual(
      expect.objectContaining({ code: "AUTOMATIC_CYCLE" }),
    );
  });

  it("uses the same exclusive command selection for validation and execution after handoff", () => {
    const unit = { id: "unit", name: "Unit", line: "npm test", scope: "development", timeoutMinutes: 10 };
    const step = { ...check, command: "unit" };
    const source = flow([], [["in", "docs/check", "next"]]);
    const docs = flow([step], [["in", "check", "next"], ["check", "done", "yes"], ["check", "done", "no"]]);
    const local = context("docs", { development: source, docs }, [unit]);
    expect(validateFlow(docs, local)).toEqual([{ blockId: "check", code: "PICK_COMMAND", text: "Check: pick a command" }]);
    expect(resolveBlockCommand(step, "docs", local.resolveCommand)).toBeUndefined();
    expect(resolveBlockCommand({ ...step, oneOff: "npm run docs" }, "docs", local.resolveCommand)).toBeUndefined();
    expect(resolveBlockCommand(step, "development", local.resolveCommand)).toEqual({ kind: "named", command: unit });
  });
});
