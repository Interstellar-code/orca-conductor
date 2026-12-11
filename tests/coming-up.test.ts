import { describe, expect, it } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { comingUp } from "../src/shared/coming-up";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { ItemFlow } from "../src/shared/item-flow";
import { normalizeWorkItem, type WorkItem } from "../src/shared/work-items";
import type { Flow } from "../src/shared/workstream-flow";

const at = "2026-12-08T17:00:00.000Z";
const presets = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, flow]));
const flowsFor = () => presets;

function item(id: string, workstream: string, block: string, args: { item?: Partial<WorkItem>; flow?: Partial<ItemFlow> } = {}): WorkItem {
  const value = normalizeWorkItem({
    version: 1, id, title: "Rebrand Ensemble to Conductor", details: "", kind: "feature", source: "github",
    sourceRef: { kind: "github", id: "36", url: null, label: null }, status: "working", projectId: "conductor",
    projectPath: "/project/conductor", visits: [], createdAt: at, updatedAt: at,
    ...args.item,
    flow: { workstream, block, seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [], sendBackBypass: null,
      awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null, ...args.flow },
  });
  if (!value) throw new Error(`Invalid fixture ${id}`);
  return value;
}

describe("Coming up", () => {
  it("takes the nearest gate and marks a walk crossing a Decision as uncertain", () => {
    const result = comingUp([item("W00000036", "development", "plan")], flowsFor, []);
    expect(result).toEqual({ entries: [{
      item: { id: "W00000036", label: "#36", title: "Rebrand Ensemble to Conductor" }, gate: "Plan approval",
      gateKind: "plan-gate", after: "Plan check", hops: 2, uncertain: true, run: null,
    }], total: 1 });
  });

  it("follows Support's forward no branch even when yes takes longer", () => {
    const result = comingUp([item("W00000036", "support", "route")], flowsFor, []);
    expect(result.entries[0]).toMatchObject({ gate: "Release gate", gateKind: "release-gate", after: "QA", hops: 3, uncertain: true });
  });

  it("skips rework to an ancestor even if the edge is named yes", () => {
    const development: Flow = { ...presets.development, links: [
      ...presets.development.links.filter(({ id }) => id !== "e7" && id !== "e8"),
      { id: "back", from: "xcheck", to: "pcheck", on: "yes" },
    ] };
    expect(comingUp([item("W00000036", "development", "xcheck")], () => ({ development }), [])).toEqual({ entries: [], total: 0 });
  });

  it("follows a cross-workstream hand-off to a review-purpose gate", () => {
    const development: Flow = { ...presets.development, links: presets.development.links.map((link) =>
      link.id === "e9" ? { ...link, to: "docs/dgate" } : link) };
    const result = comingUp([item("W00000036", "development", "qa")], () => ({ ...presets, development }), []);
    expect(result.entries[0]).toMatchObject({ gate: "Review", gateKind: "generic-gate", after: "QA", hops: 1, uncertain: false });
  });

  it("projects the design's QA example with progress from the active run", () => {
    const work = item("W00000036", "development", "qa");
    let run = createRun({ id: "R00000036", leadAgentId: "lead", workspaceId: "w", mode: "team", title: work.title, now: at, factoryLink: { itemId: work.id } });
    run = addTasks(run, Array.from({ length: 11 }, (_, i) => ({ title: `Task ${i + 1}` })), "lead", at).run;
    run = { ...run, tasks: run.tasks.map((task, i) => i < 4 ? { ...task, state: "done" } : task) };
    const development: Flow = { ...presets.development, blocks: presets.development.blocks.map((block) =>
      block.id === "rgate" ? { ...block, title: "Merge and release" } : block) };
    const result = comingUp([work], () => ({ development }), [
      { run: { ...run, id: "R00000035", status: "closed" }, team: "previous" }, { run, team: "plan-build" },
    ]);
    expect(result.entries[0]).toMatchObject({ gate: "Merge and release", item: { label: "#36", title: work.title }, after: "QA", hops: 1,
      uncertain: false, run: { id: run.id, team: "plan-build", progress: { done: 4, total: 11 } } });
  });

  it("excludes items at a gate, waiting on the owner now, taken over, shipped, or past the last gate", () => {
    const rows = [
      item("W00000001", "development", "pgate"),
      item("W00000002", "development", "done"),
      item("W00000003", "development", "qa", { item: { status: "shipped" } }),
      item("W00000004", "development", "qa", { item: { status: "escalated" } }),
      item("W00000005", "development", "qa", { flow: { takenOver: { at, worktreePath: null } } }),
      item("W00000006", "support", "route", { item: { status: "waiting" }, flow: { awaiting: { kind: "decision", code: "decision-sent-to-you", reason: "Waiting for the owner", at } } }),
    ];
    expect(comingUp(rows, flowsFor, [])).toEqual({ entries: [], total: 0 });
  });

  it("orders by distance then oldest update, keeping the total before the five-entry cap", () => {
    const rows = [
      item("W00000007", "development", "plan"),
      ...[6, 5, 4, 3, 2, 1].map((n) => item(`W0000000${n}`, "development", "qa", { item: { updatedAt: `2026-12-08T17:00:0${n}.000Z` } })),
    ];
    const result = comingUp(rows, flowsFor, []);
    expect(result.total).toBe(7);
    expect(result.entries.map(({ item: { id } }) => id)).toEqual(["W00000001", "W00000002", "W00000003", "W00000004", "W00000005"]);
    expect(comingUp(rows, flowsFor, [], 2).entries.map(({ item: { id } }) => id)).toEqual(["W00000001", "W00000002"]);
  });
});
