import { describe, expect, it } from "vitest";
import type { WorkItem } from "../src/shared/work-items";
import type { Flow } from "../src/shared/workstream-flow";
import { planDelete, planSave } from "../src/shared/workstream-impact";

const project = { projectId: "p", projectPath: "/project" };
const old: Flow = { version: 1, name: "Support", color: "#123456", blocks: [
  { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "" },
  { id: "qa", kind: "team", title: "QA", x: 1, y: 0, team: "review", skills: [], exit: { by: "checks" } },
  { id: "done", kind: "end", title: "Done", x: 2, y: 0, sub: "" },
], links: [{ id: "l", from: "qa", to: "done", on: "next" }] };
const state = (block: string, takenOver = false): NonNullable<WorkItem["flow"]> => ({
  workstream: "support", block, seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
  sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null,
  takenOver: takenOver ? { at: "now", worktreePath: null } : null, clockFrom: null, lastResult: null, workspacePath: null,
});
const item = (id: string, overrides: Partial<WorkItem> = {}): WorkItem => ({
  version: 1, id, title: id, details: "", kind: "bug", source: "manual", sourceRef: null, status: "working",
  projectId: "p", projectPath: "/project", projectName: null, workspaceId: null, labels: [], goesTo: null,
  flow: state("qa"), visits: [{ workstream: "support", stage: "qa", at: "now", leftAt: null, runId: "run", note: "" }],
  createdAt: "now", updatedAt: "now", ...overrides,
});

describe("workstream impact", () => {
  it("classifies removed, taken over, and queued items only within the project", () => {
    const next = { ...old, blocks: old.blocks.filter(b => b.id !== "qa"), links: [] };
    const items = [item("1"), item("2", { flow: state("qa", true) }), item("3", { status: "waiting", flow: null, goesTo: { workstream: "support", block: "qa" }, visits: [] }), item("4", { projectId: "other" }), item("5", { projectId: null }), item("6", { projectId: null, projectPath: null })];
    const result = planSave(project, "support", old, next, items);
    expect(result.items.map(x => [x.itemId, x.effect, x.liveRunId])).toEqual([["1", "returns-to-inbox", "run"], ["2", "taken-over", "run"], ["3", "returns-to-inbox", null], ["5", "returns-to-inbox", "run"]]);
    expect(planSave(project, "support", old, next, [...items].reverse()).token).toBe(result.token);
    expect(planSave(project, "support", old, next, items.slice(1)).token).not.toBe(result.token);
  });

  it("ignores rename and layout but reports changed team configuration and links", () => {
    expect(planSave(project, "support", old, { ...old, name: "New", blocks: old.blocks.map(b => ({ ...b, x: b.x + 1 })) }, [item("1")]).items).toEqual([]);
    const next = { ...old, links: [{ ...old.links[0], to: "other/done" }] };
    expect(planSave(project, "support", old, next, [item("1")]).items[0].effect).toBe("edited-block");
  });

  it("distinguishes deletion resets from queued and active returns and lists dangling references", () => {
    const sibling: Flow = { ...old, name: "Development", links: [{ id: "cross", from: "qa", to: "support/qa", on: "next" }] };
    const rules = [{ id: "bug", when: { kinds: ["bug" as const] }, goesTo: { workstream: "support", block: null } }];
    const items = [item("1"), item("2", { flow: null, status: "waiting", goesTo: { workstream: "support", block: "qa" }, visits: [] }), item("3", { flow: null, status: "open", goesTo: { workstream: "support", block: null }, visits: [] }), item("4", { flow: state("qa", true) })];
    const result = planDelete(project, "support", old, items, rules, [{ id: "development", flow: sibling }]);
    expect(result.items.map(x => [x.itemId, x.effect])).toEqual([["1", "returns-to-inbox"], ["2", "returns-to-inbox"], ["3", "goes-to-resets"], ["4", "taken-over"]]);
    expect(result.rules).toEqual([{ ruleId: "bug", effect: "left-pointing-here" }]);
    expect(result.crossLinks).toEqual([{ workstream: "development", workstreamName: "Development", blockId: "qa", blockTitle: "QA", linkId: "cross", effect: "left-dangling" }]);
    expect(sibling.links[0].to).toBe("support/qa");
  });
});
