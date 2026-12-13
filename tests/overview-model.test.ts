import { describe, expect, it } from "vitest";
import type { WorkstreamBlockView, WorkstreamRunningItem, WorkstreamsView } from "../src/shared/views";
import type { FactoryEvent } from "../src/shared/work-items";
import { groupLiveByTeam, pickActivity } from "../src/ui/panel/overview-model";

const alpha = "/teams/alpha.team.json";
const beta = "preset:beta";
const at = "2026-01-02T00:00:00.000Z";
const before = "2026-01-01T00:00:00.000Z";

function block(id: string, team: string | null, title = id): WorkstreamBlockView {
  return { id, kind: team ? "team" : "gate", stage: "1", title, team, lead: null, roles: null, skills: [], exit: null,
    reworkMax: null, live: { items: 0, state: "idle" } };
}

function item(itemId: string, state: WorkstreamRunningItem["state"], fields: Partial<WorkstreamRunningItem> = {}): WorkstreamRunningItem {
  return { projectId: "a", itemId, label: `#${itemId}`, title: `Title ${itemId}`, blockId: "a1", stageTitle: "Review", team: alpha,
    state, awaiting: null, since: at, round: null, rounds: null, go: null, ...fields };
}

function flow(projectId: string, id: string, blocks: WorkstreamBlockView[], running: WorkstreamRunningItem[] = []): WorkstreamsView["workstreams"][number] {
  return { projectId, projectName: projectId.toUpperCase(), id, name: id, color: "", digest: "", blocks, problems: [], running,
    summary: { stages: blocks.length, decisions: 0, commands: 0, gates: 0, inFlight: running.length } };
}

function usage(projectId: string, teamKey: string, refs: [string, string, string][]): WorkstreamsView["teams"][number] {
  return { projectId, teamKey, stages: refs.map(([workstreamId, blockId, stageTitle]) => ({ projectId, workstreamId, workstream: workstreamId, blockId, stageTitle })) };
}

function event(n: number, action: string, actor = "conductor"): FactoryEvent {
  return { id: `2026-01-${n}`, at, kind: "conductor", action, text: action, meta: "", itemId: null, runId: null, projectId: null, data: null, actor };
}

describe("Overview projection", () => {
  it("groups by distinct workstream, keeps idle stages, and isolates identical IDs in different projects", () => {
    const view: WorkstreamsView = {
      workstreams: [
        flow("a", "dev", [block("a1", alpha), block("a2", alpha), block("b1", beta)]),
        flow("a", "support", [block("b1", beta)]),
        flow("b", "dev", [block("a1", alpha)], [item("b", "working", { projectId: "b", go: { to: "run", id: "run-b", projectId: "b" } })]),
      ],
      teams: [usage("a", beta, [["dev", "b1", "Triage"], ["support", "b1", "Support"]]),
        usage("b", alpha, [["dev", "a1", "Review"]]), usage("a", "preset:unused", []),
        usage("a", alpha, [["dev", "a1", "Build"], ["dev", "a2", "Review"]])],
    };
    const groups = groupLiveByTeam(view);
    expect(groups.map(({ projectId, projectName, workstreamId, rows }) =>
      [projectId, projectName, workstreamId, rows.map(({ teamLabel, stageTitle, item, others }) => [teamLabel, stageTitle, item?.itemId ?? null, others])])).toEqual([
      ["a", "A", "dev", [["alpha", "Build", null, 0]]],
      ["a", "A", null, [["beta", "Triage", null, 0]]],
      ["b", "B", "dev", [["alpha", "Review", "b", 0]]],
    ]);
    expect(groups[2].rows[0].item?.go).toEqual({ to: "run", id: "run-b", projectId: "b" });
  });

  it("uses urgency, age and item ID in that order; never counts teamless or duplicate-stage rows", () => {
    const chosen = item("first", "escalated", { since: before, blockId: "a2", go: { to: "approvals", id: "escalation:first", projectId: "a" } });
    const view: WorkstreamsView = {
      workstreams: [flow("a", "dev", [block("a1", alpha), block("gate", null), block("a2", alpha)], [
        item("newer", "escalated"), item("z-tie", "escalated", { since: before }), item("need", "needs", { since: before }),
        item("wait", "waiting", { since: before }), item("work", "working", { since: before }), chosen,
        item("gate", "escalated", { blockId: "gate", team: null, since: before }), item("wrong", "escalated", { team: beta }),
      ])],
      teams: [usage("a", alpha, [["dev", "a1", "Build"], ["dev", "a2", "Review"], ["dev", "a2", "Review"]])],
    };
    expect(groupLiveByTeam(view)[0].rows[0]).toEqual({ teamKey: alpha, teamLabel: "alpha", stageTitle: "Review", item: chosen, others: 5 });
  });

  it.each([null, { to: "run", id: "foreign", projectId: "b" }] as const)("keeps a selected item with %j noninteractive", (go) => {
    const view: WorkstreamsView = { workstreams: [flow("a", "dev", [block("a1", alpha)], [
      item("selected", "needs", { go }), item("other", "working", { go: { to: "run", id: "other", projectId: "a" } }),
    ])], teams: [usage("a", alpha, [["dev", "a1", "Build"]])] };
    expect(groupLiveByTeam(view)[0].rows[0].item).toMatchObject({ itemId: "selected", go: null });
  });

  it("does not report idle for a referenced stage whose live state is unknown", () => {
    const view: WorkstreamsView = { workstreams: [flow("a", "dev", [{ ...block("a1", alpha), live: null }])],
      teams: [usage("a", alpha, [["dev", "a1", "Build"]])] };
    expect(() => groupLiveByTeam(view)).toThrow();
  });

  it("filters all bookkeeping and Jev before taking the first eligible events in worker order", () => {
    const hidden = ["approval-requested", "approval-granted", "approval-undone", "approval-revoked", "approval-used", "approval-refused", "approval-expired", "held"];
    const events = [event(13, "shipped"), ...hidden.map((action, i) => event(12 - i, action)), event(4, "stage-started", "jev"),
      event(3, "future-worker-action"), event(2, "routed"), event(1, "resumed")];
    expect(pickActivity(events, 3).map(({ id }) => id)).toEqual(["2026-01-13", "2026-01-3", "2026-01-2"]);
    expect(pickActivity(events, 0)).toEqual([]);
  });
});
