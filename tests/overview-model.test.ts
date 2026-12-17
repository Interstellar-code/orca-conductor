import { describe, expect, it, vi } from "vitest";
import type { WorkstreamBlockView, WorkstreamRunningItem, WorkstreamsView } from "../src/shared/views";
import type { FactoryEvent } from "../src/shared/work-items";
import { collectRecentActivity, groupDirectRuns, groupLiveByTeam } from "../src/ui/panel/overview-model";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";
import type { BoardRunRow } from "../src/worker/board-runs-api";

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

function sweep(n: number, projectId = "a", fields: Partial<FactoryEvent> = {}): FactoryEvent {
  return { ...event(n, "sweep-ran", "automation"), kind: "automation", projectId, meta: "Nothing new to route",
    data: { result: "ran", claimed: 0 }, ...fields };
}

const activity = (...pages: FactoryEvent[][]) => {
  const read = vi.fn(async (cursor: string | undefined) => {
    const index = Number(cursor ?? 0);
    return { events: pages[index], nextBefore: index + 1 < pages.length ? String(index + 1) : null };
  });
  return { read, rows: collectRecentActivity(read, new AbortController().signal) };
};

const run = (id: string, fields: Partial<BoardRunRow> = {}): BoardRunRow => ({
  id, title: id, projectId: "a", leadId: "lead", kind: "run", status: "working", factory: null,
  meta: { where: null, detail: null }, round: null, archived: false, endReason: null, endedAt: null,
  startedAt: at, team: "Alpha", tasks: { done: 0, total: 0 }, ...fields,
});

describe("Overview projection", () => {
  it("merges scheduled sweeps of a project with intake off, but keeps other skipped sweeps", async () => {
    const off = (n: number) => sweep(n, "a", { data: { result: "skipped", reason: "intake-off", claimed: 0 } });
    const unwired = sweep(5, "a", { data: { result: "skipped", reason: "receipt-unwired", claimed: 0 } });
    const { rows } = activity([off(1), off(2), off(3), sweep(4), unwired, event(6, "factory-paused", "owner")]);
    expect((await rows).map(({ id }) => id)).toEqual(["2026-01-1", "2026-01-5", "2026-01-6"]);
  });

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

  it("reports direct runs using Board urgency, omitting factory, archived and closed runs before the five-row cap", () => {
    const { groups, remaining } = groupDirectRuns([
      run("factory", { factory: runWaitingOnChecks }),
      run("archived", { archived: true }),
      run("closed", { status: "ended" }),
      run("factory-lead", { kind: "starting", factoryStarted: true }),
      run("ended", { endedAt: at }),
      run("recent-a"), run("recent-b", { projectId: "b" }), run("third"), run("fourth"),
      run("fifth"), run("sixth"),
      run("old-needs", { kind: "starting", startedAt: before, status: "needs" }),
    ], [{ projectId: "a", name: "A" }, { projectId: "b", name: "B" }]);
    expect([...groups].map(([id, group]) => [id, group.projectName, group.rows.map(({ title, status }) => [title, status])]))
      .toEqual([["a", "A", [["old-needs", "needs"], ["recent-a", "working"], ["third", "working"], ["fourth", "working"]]],
        ["b", "B", [["recent-b", "working"]]]]);
    expect(remaining).toBe(2);
  });

  it("filters bookkeeping and Jev before taking four eligible events in worker order", async () => {
    const hidden = ["approval-requested", "approval-granted", "approval-undone", "approval-revoked", "approval-used", "approval-refused", "approval-expired", "held"];
    const visible = [event(13, "shipped"), event(3, "future-worker-action"), event(2, "routed"), event(1, "resumed")];
    expect(await activity([visible[0], ...hidden.map((action, i) => event(12 - i, action)), event(4, "stage-started", "jev")],
      [...visible.slice(1), event(0, "shipped")]).rows).toEqual(visible);
  });

  it("keeps only the latest quiet sweep across projects and leaves space for work", async () => {
    const shipped = event(8, "shipped");
    const routed = event(3, "routed");
    const resumed = event(2, "resumed");
    const latest = sweep(7, "a");
    expect(await activity([shipped, latest, sweep(6, "b")], [sweep(5, "c"), sweep(4, "d"), routed, resumed]).rows)
      .toEqual([shipped, latest, routed, resumed]);
  });

  it("keeps failures, holds, claims and route-only work as separate events", async () => {
    const noteworthy = [
      sweep(9, "a", { data: { result: "error", reason: "github-cli", claimed: 0 } }),
      sweep(8, "a", { data: { result: "skipped", reason: "paused", claimed: 0 } }),
      sweep(7, "a", { data: { result: "ran", claimed: 1 }, meta: "1 new · 1 routed" }),
      sweep(6, "a", { meta: "0 new · 1 routed" }),
    ];
    expect(await activity(noteworthy).rows).toEqual(noteworthy);
  });

  it("keeps one quiet sweep and stops after six pages even if more history exists", async () => {
    const latest = sweep(10);
    const { rows, read } = activity([latest], ...Array.from({ length: 5 }, (_, i) => [sweep(9 - i)]), [event(1, "shipped")]);
    expect(await rows).toEqual([latest]);
    expect(read.mock.calls).toEqual([[undefined, 20], ...["1", "2", "3", "4", "5"].map((cursor) => [cursor, 200])]);
  });
});
