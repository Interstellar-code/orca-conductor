import { describe, expect, it } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { stageNumbers } from "../src/shared/workstream-flow";
import { buildFlowModel, itemMeta } from "../src/ui/board/workstreams/model";
import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import type { WorkstreamRunningItem } from "../src/shared/views";
import { deriveHandles } from "../src/ui/board/workstreams/edge-layout";
import { fixtureTeamFiles, flowFixtures } from "../dev/board-workstreams-fixtures";

describe("workstream flow model", () => {
  it("keeps preset positions and stage numbers", () => {
    const expected = [
      { plan: "1", build: "2", qa: "3", rel: "4" },
      { tri: "1a", ui: "1b", fix: "2", qa: "3" },
      { write: "1" },
    ];
    for (const [index, preset] of FLOW_PRESETS.entries()) {
      const model = buildFlowModel({ flow: preset.flow });
      expect(model.stageOf).toEqual(stageNumbers(preset.flow));
      expect(model.stageOf).toEqual(expected[index]);
      for (const block of preset.flow.blocks) {
        expect(model.nodes.find((node) => node.id === block.id)).toMatchObject({ x: block.x, y: block.y });
      }
      const overlaps = model.nodes.flatMap((a, i) => model.nodes.slice(i + 1)
        .filter(b => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y)
        .map(b => `${a.id} overlaps ${b.id}`));
      expect(overlaps).toEqual([]);
    }
  });

  it("shows setup for file and preset teams, omitting unavailable model, effort or team data", () => {
    const input = flowFixtures.development;
    const planning = input.flow.blocks.find(block => block.id === "plan");
    if (planning?.kind !== "team") throw new Error("Missing planning stage in fixture");
    const [{ file, team }] = fixtureTeamFiles;
    const preset = { source: "preset" as const, id: "scratch", name: "Scratch", lead: { agent: "codex", model: undefined, effort: undefined }, roles: [team.roles[0], { ...team.roles[0], name: "reviewer" }] };
    const teams = [
      { source: "file" as const, file, name: team.name, lead: team.lead, roles: team.roles },
      preset,
      { source: "file" as const, file: "broken.team.json", name: "broken" },
    ];
    const blocks = [file, "preset:scratch", "missing", "broken"].map((reference, i) => ({ ...planning, id: `stage${i}`, team: reference }));
    const model = buildFlowModel({ ...input, flow: { ...input.flow, blocks, links: [] }, teams });
    expect(model.nodes.map(node => node.setup)).toEqual([
      { runtime: "claude/sonnet", details: "high · 1 role" }, { runtime: "codex", details: "2 roles" }, undefined, undefined,
    ]);
    const draft = { ...input.flow, blocks: [{ ...planning, team: "preset:scratch" }], links: [] };
    const edited = buildFlowModel({ ...input, flow: draft, teams, draftTeams: [{ ...preset, lead: { agent: "gemini", model: "gemini-3.1-pro", effort: undefined } }] });
    expect(edited.nodes[0].setup).toEqual({ runtime: "gemini/gemini-3.1-pro", details: "2 roles" });
  });

  it("keeps the stage or settings limit on the block and the incoming override only on its link", () => {
    const input = flowFixtures.development;
    const planning = input.flow.blocks.find(block => block.id === "plan");
    if (planning?.kind !== "team") throw new Error("Missing planning stage in fixture");
    const flow = { ...input.flow, blocks: input.flow.blocks.map(block => block.id === "plan" ? { ...planning, reworkMax: 1 } : block) };
    const nodeLimit = (model: ReturnType<typeof buildFlowModel>, id: string) => model.nodes.find(node => node.id === id)?.reworkLimit;
    const settings = { decisions: [], settings: { commands: [], gates: { reworkLimit: 4 } } };
    expect(nodeLimit(buildFlowModel({ ...input, settings }), "plan")).toBe(4);
    expect(nodeLimit(buildFlowModel({ ...input, flow, settings }), "plan")).toBe(1);
    expect(nodeLimit(buildFlowModel({ ...input, flow, settings: null }), "plan")).toBe(1);
    expect(nodeLimit(buildFlowModel({ ...input, settings: null }), "plan")).toBeUndefined();
    const overridden = { ...flow, links: flow.links.map(link => link.id === "e5b" ? { ...link, max: 3 } : link) };
    const model = buildFlowModel({ ...input, flow: overridden, settings });
    expect(nodeLimit(model, "plan")).toBeUndefined();
    expect(model.edges.find(edge => edge.id === "e5b")?.label).toBe("changes · up to 3 rounds");
    expect(nodeLimit(model, "build")).toBeUndefined();
    expect(model.edges.find(edge => edge.id === "e8")?.label).toBe("rework · up to 2 rounds");
  });

  it("matches all prototype edge handles", () => {
    const golden = [
      ["out/in", "out/in", "yes/in", "no/back/s/d", "yes/in", "no/back/s/d", "out/in", "yes/top/s", "no/back/s/d", "out2/in2", "out2/in2", "no/back/s/d", "out2/top/s"],
      ["out/in", "yes/in", "no/in/s", "out/in", "out/in", "out/in", "yes/top/s", "no/back/s/d", "out/in", "yes/in", "no/back/s/d"],
      ["out/in", "out/in", "yes/in", "no/back/s/d", "yes/in", "no/back/s/d", "out/in"],
    ];
    FLOW_PRESETS.forEach(({ flow }, index) => {
      const blocks = new Map(flow.blocks.map((block) => [block.id, block]));
      expect(flow.links.map((link) => {
        const edge = deriveHandles(link, blocks.get(link.from), blocks.get(link.to));
        return `${edge.fromHandle}/${edge.toHandle}${edge.type === "smoothstep" ? "/s" : ""}${edge.dashed ? "/d" : ""}`;
      })).toEqual(golden[index]);
    });
  });

  it("joins live state by id and suppresses it for problem flows", () => {
    const fixture = flowFixtures.development;
    const model = buildFlowModel(fixture);
    expect(model.summaryLine).toBe("4 stages · 1 decision · 1 command · 2 gates · 3 items in flight");
    expect(model.running.map((row) => row.id)).toEqual(["plan", "pgate", "build"]);
    expect(model.nodes.find((node) => node.id === "pcheck")?.tone).toBe("primary");
    const broken = buildFlowModel({ ...fixture, problems: [{ blockId: null, code: "missing_team", text: "Missing team" }] });
    expect(broken.liveAvailable).toBe(false);
    expect(broken.running).toEqual([]);
    expect(broken.nodes.every((node) => !node.live)).toBe(true);
  });

  it("derives exit, decision and gate text without leaking internal vocabulary", () => {
    const original = FLOW_PRESETS[0].flow;
    const team = original.blocks.find((block) => block.kind === "team")!;
    if (team.kind !== "team") throw new Error("expected team");
    const decisions = resolveDecisionPoints(defaultFactorySettings());
    const blocks = [
      ...(["checks", "checks-then-jev", "lead", "command", "pr-checks"] as const).map((by, index) => ({ ...team, id: `stage${index}`, exit: { by } })),
      ...FLOW_PRESETS[1].flow.blocks.filter((block) => block.kind === "decision" || block.kind === "gate"),
      ...original.blocks.filter((block) => block.kind === "decision" || block.kind === "gate"),
    ];
    const model = buildFlowModel({ flow: { ...original, blocks, links: [] }, settings: { decisions, settings: { commands: [] } } });
    expect(model.nodes.slice(0, 5).map((node) => node.lines[1])).toEqual(["Checks pass", "Team lead decides", "Team lead", "Command", "PR checks pass"]);
    expect(model.nodes.find((node) => node.id === "route")?.lines[1]).toBe("Rules, then you");
    expect(model.nodes.find((node) => node.id === "pcheck")?.lines[1]).toBe("Sent to you");
    expect(model.nodes.find((node) => node.kind === "gate")?.lines[0]).toBe("You · 1 day");
    expect(JSON.stringify(model)).not.toMatch(/jev/i);
  });

  it("formats item metadata and suppresses hidden or stale live rows", () => {
    const fixture = flowFixtures.development;
    const gate = fixture.flow.blocks.find((block) => block.id === "pgate")!;
    const row: WorkstreamRunningItem = { projectId: "p", itemId: "i", label: "", title: "An item", blockId: "pgate", stageTitle: "Plan approval", team: null, state: "needs", awaiting: "gate", since: "2026-12-08T16:20:00Z", round: 2, rounds: 2, go: null };
    expect(itemMeta(row, gate, Date.parse("2026-12-08T17:00:00Z"))).toBe("needs you · at Plan approval · round 2 of 2 · 40 min");
    expect(itemMeta({ ...row, state: "working", round: null, rounds: null }, gate, Date.parse("2026-12-08T17:00:00Z"))).toBe("working · 40 min");
    expect(itemMeta({ ...row, state: "waiting", round: null, rounds: null }, gate, Date.parse("2026-12-08T17:00:00Z"))).toBe("waiting · 40 min");
    const live = fixture.live!;
    const model = buildFlowModel({ ...fixture, now: Date.parse("2026-12-08T17:00:00Z"), live: { ...live, blocks: [...live.blocks, { id: "removed", stage: null, live: { items: 9, state: "working" } }], running: [row] } });
    expect(model.items[0]).toMatchObject({ title: "An item", meta: "needs you · at Plan approval · round 2 of 2 · 40 min" });
    expect(model.running.map((entry) => entry.id)).toEqual(["plan", "pgate", "build"]);
    const hidden = buildFlowModel({ ...fixture, showRuns: false });
    expect(hidden.running).toEqual([]);
    expect(hidden.nodes.every((node) => !node.live)).toBe(true);
    expect(hidden.edges.every((edge) => !edge.animated)).toBe(true);
  });

  it("uses live stage numbers when present and ignores unknown rows", () => {
    const fixture = flowFixtures.development;
    const live = fixture.live!;
    const model = buildFlowModel({ ...fixture, live: { ...live, blocks: [{ id: "plan", stage: "9", live: { items: 1, state: "working" } }, { id: "missing", stage: "99", live: { items: 1, state: "working" } }] } });
    expect(model.stageOf.plan).toBe("9");
    expect(model.stageOf.missing).toBeUndefined();
    expect(model.running.map((row) => row.id)).toEqual(["plan"]);
  });

  it("leaves a decision fallback absent until settings are available", () => {
    const flow = FLOW_PRESETS[0].flow;
    const decision = flow.blocks.find((block) => block.kind === "decision")!;
    expect(buildFlowModel({ flow }).nodes.find((node) => node.id === decision.id)?.lines).toEqual(["Is the plan complete?"]);
    if (decision.kind !== "decision") throw new Error("expected decision");
    const model = buildFlowModel({ flow: { ...flow, blocks: [{ ...decision, by: "lead" }], links: [] } });
    expect(model.nodes[0].lines).toEqual(["Is the plan complete?", "Team lead"]);
  });

  it("omits a zero command count", () => {
    const flow = FLOW_PRESETS[2].flow;
    const model = buildFlowModel({ flow: { ...flow, blocks: flow.blocks.filter((block) => block.kind !== "command"), links: [] } });
    expect(model.summaryLine).toBe("1 stage · 1 decision · 1 gate");
  });

  it("returns empty bounds for an empty flow", () => {
    const flow = FLOW_PRESETS[0].flow;
    const model = buildFlowModel({ flow: { ...flow, blocks: [], links: [] } });
    expect(model.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(model.nodes).toEqual([]);
  });

  it("places external links next to their source", () => {
    const flow = FLOW_PRESETS[2].flow;
    const model = buildFlowModel({ flow: { ...flow, links: [...flow.links, { id: "cross", from: "write", to: "development/plan", on: "next" }] } });
    expect(model.nodes.find((node) => node.kind === "external")).toMatchObject({ x: 460, y: 40 });
    expect(model.edges.find((edge) => edge.id === "cross")).toMatchObject({ tone: "cross", dashed: true });
  });
});
