import { describe, expect, it } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { Flow } from "../src/shared/workstream-flow";
import { branchLabels, canvasNodes, cloneDraft, duplicateBlock, freeId, fromCanvas, newBlock, newDraft, removeBlock, setLink, slugFor } from "../src/ui/board/workstreams/edit-model";

const flow = (): Flow => structuredClone(FLOW_PRESETS[0].flow);

describe("workstream draft mutations", () => {
  it("creates defaults with the lowest unused, including reserved, block id", () => {
    expect(newBlock("team", new Set(["team-1", "team-3"]), { x: 2, y: 3 })).toEqual({ id: "team-2", kind: "team", title: "New stage", x: 2, y: 3, team: "", exit: { by: "checks" }, skills: [] });
    expect(newBlock("command", new Set(), { x: 0, y: 0 })).toMatchObject({ kind: "command", mode: "check", onFail: "stop" });
    expect(newBlock("decision", new Set(), { x: 0, y: 0 })).toMatchObject({ question: "What should happen next?", by: "rules-then-jev" });
    expect(newBlock("gate", new Set(), { x: 0, y: 0 })).toMatchObject({ who: "owner", timeoutHours: 24 });
    expect(newBlock("end", new Set(), { x: 0, y: 0 })).toMatchObject({ title: "End", sub: "" });
  });

  it("duplicates a block without links or changing the original", () => {
    const original = flow();
    const result = duplicateBlock(original, "plan", new Set(original.blocks.map(b => b.id)), { x: 9, y: 10 });
    expect(result.blocks.at(-1)).toMatchObject({ id: "team-1", kind: "team", x: 9, y: 10, skills: ["egm-draft", "egm-review"] });
    expect(result.links).toEqual(original.links);
    expect(original.blocks).toHaveLength(10);
  });

  it("removes a block and all local links to or from it without mutating the draft", () => {
    const original = flow();
    const result = removeBlock(original, "plan");
    expect(result.blocks.some(b => b.id === "plan")).toBe(false);
    expect(result.links.some(l => l.from === "plan" || l.to === "plan")).toBe(false);
    expect(original.blocks.some(b => b.id === "plan")).toBe(true);
    expect(removeBlock(original, "in")).toBe(original);
  });

  it("replaces a handle's destination preserving its id and metadata, and unlinks it", () => {
    const original = flow();
    const result = setLink(original, "xcheck", "no", "qa");
    expect(result.links.find(l => l.id === "e8")).toEqual({ id: "e8", from: "xcheck", to: "qa", on: "no", label: "rework", max: 2 });
    expect(original.links.find(l => l.id === "e8")?.to).toBe("build");
    expect(setLink(result, "xcheck", "no", null).links.some(l => l.id === "e8")).toBe(false);
  });

  it("refuses invalid sources, handles, local targets and self links", () => {
    const original = flow();
    for (const [from, on, to] of [["done", "next", "plan"], ["plan", "yes", "qa"], ["plan", "next", "in"], ["plan", "next", "plan"], ["plan", "next", "missing"], ["missing", "next", "qa"]] as const) {
      expect(setLink(original, from, on, to)).toBe(original);
    }
  });

  it("accepts only each block's legal handles and cross-flow targets", () => {
    const original = flow();
    for (const [from, on] of [["in", "next"], ["plan", "next"], ["pcheck", "yes"], ["pcheck", "no"], ["pgate", "approved"], ["pgate", "changes"], ["xcheck", "yes"], ["xcheck", "no"]] as const) {
      expect(setLink(original, from, on, "support/tri").links.find(l => l.from === from && l.on === on)?.to).toBe("support/tri");
    }
    const run = structuredClone(FLOW_PRESETS[2].flow);
    expect(setLink(run, "links", "yes", "done")).toBe(run);
    expect(setLink(run, "links", "next", "support/tri").links.find(l => l.from === "links")?.to).toBe("support/tri");
  });

  it("allocates a link id without colliding and exposes branch labels", () => {
    const original = flow();
    const unlinked = { ...original, links: original.links.filter(l => l.id !== "e5b") };
    const linked = setLink(unlinked, "pgate", "changes", "plan");
    expect(new Set(linked.links.map(l => l.id)).size).toBe(linked.links.length);
    expect(branchLabels(original, "pcheck")).toEqual({ yes: "complete", no: "gaps · rework" });
  });

  it("preserves every preset through the canvas representation", () => {
    for (const preset of FLOW_PRESETS) {
      const model = canvasNodes(preset.flow);
      expect(fromCanvas(model)).toEqual(preset.flow);
    }
  });

  it("creates and clones independent unsaved drafts with unique ids", () => {
    const draft = newDraft(new Set(["new-workstream"]));
    expect(draft).toMatchObject({ id: "new-workstream-2", baseDigest: null, dirty: false, isNew: true, flow: { name: "New workstream", color: "#6d8cff", blocks: [{ id: "in", kind: "start" }, { id: "done", kind: "end" }], links: [{ from: "in", on: "next", to: "done" }] } });
    const copy = cloneDraft({ ...draft, id: "support", flow: { ...draft.flow, name: "Support" } }, new Set(["support-copy", "support-copy-2"]));
    expect(copy).toMatchObject({ id: "support-copy-3", baseDigest: null, isNew: true, flow: { name: "Support copy" } });
    copy.flow.blocks[0].title = "Changed";
    expect(draft.flow.blocks[0].title).toBe("Intake");
  });

  it("generates bounded unique workstream ids", () => {
    expect(slugFor(" Customer Support! ")).toBe("customer-support");
    expect(slugFor("✨")).toBe("workstream");
    expect(freeId("support", new Set(["support", "support-2"]))).toBe("support-3");
    expect(freeId("a".repeat(40), new Set(["a".repeat(40)]))).toBe(`${"a".repeat(38)}-2`);
  });
});
