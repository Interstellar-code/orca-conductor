import { describe, expect, it } from "vitest";
import { createOverviewApi, type OverviewDeps } from "../src/worker/board-overview";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { FactoryEvent, WorkItem } from "../src/shared/work-items";
import type { WorkstreamsView } from "../src/shared/views";
import type { BoardRunRow } from "../src/worker/board-runs-api";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";

const at = "2026-12-08T17:00:00.000Z";
const event = (id: number, kind: FactoryEvent["kind"], action: string, data: FactoryEvent["data"] = null): FactoryEvent => ({
  id: `2026-12-${String(id).padStart(6, "0")}`, at, kind, action, data, text: "", meta: "", itemId: `item-${id}`, runId: null, projectId: "p", actor: "conductor",
});
const streams: WorkstreamsView = {
  teams: [
    { projectId: "p", teamKey: "alpha", stages: ["a", "a"].map((workstreamId, i) => ({ projectId: "p", workstreamId, workstream: "A", blockId: String(i), stageTitle: "Build" })) },
    { projectId: "p", teamKey: "shared", stages: ["a", "b"].map((workstreamId) => ({ projectId: "p", workstreamId, workstream: workstreamId, blockId: "1", stageTitle: "Build" })) },
    { projectId: "p", teamKey: "unused", stages: [] },
  ],
  workstreams: ["a", "b"].map((id) => ({ projectId: "p", projectName: "Project", id, name: id.toUpperCase(), color: "blue", digest: "", summary: { stages: 1, decisions: 0, commands: 0, gates: 0, inFlight: 1 }, problems: [],
    blocks: [{ id: "1", kind: "team" as const, stage: "1", title: "Build", team: id === "a" ? "alpha" : "shared", lead: null, roles: id === "a" ? 3 : 2, skills: [], exit: null, reworkMax: null, live: { items: 1, state: id === "a" ? "needs" as const : "idle" as const } }],
    running: id === "a" ? [{ projectId: "p", itemId: "i", label: "#1", title: "Item", blockId: "1", stageTitle: "Build", team: "alpha", state: "needs" as const, awaiting: "gate" as const, since: at, round: 2, rounds: 3, go: { to: "run" as const, id: "run", projectId: "p" } }] : [],
  })),
};
const escalatedItem = (code: "out-of-credits" | "agent-off"): WorkItem => ({
  version: 1, id: "i", title: "Item", details: "", kind: "feature", source: "manual", sourceRef: null,
  status: "escalated", projectId: "p", projectPath: null, projectName: null, workspaceId: null, labels: [], goesTo: null,
  flow: {
    workstream: "a", block: "1", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
    sendBackBypass: null, awaiting: { kind: "escalation", code, reason: "Cannot continue", at, runId: "run" },
    held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
  },
  visits: [], createdAt: at, updatedAt: at,
});

function deps(events: FactoryEvent[] = []): OverviewDeps {
  return {
    now: () => new Date(at),
    resolveScope: async () => ({ projectId: "p", projectName: "Project", root: "/root", allProjects: false, reason: null }),
    settings: async () => defaultFactorySettings(),
    workstreams: async () => streams,
    approvals: async () => ({ waitingOnYou: 5, approvedToday: { byYou: 2, byLeads: 0 } }),
    runs: async () => [{ id: "run", projectId: "p", tasks: { done: 4, total: 11 } }],
    boardRuns: async () => [],
    events: async ({ before, limit }) => { const start = before ? events.findIndex((e) => e.id === before) + 1 : 0; const page = events.slice(start, start + limit!); return { events: page, nextBefore: start + page.length < events.length ? page[page.length - 1].id : null }; },
    history: async () => [],
    items: async () => [],
    automation: async () => ({ name: "Intake sweep", state: "ran", reason: null, lastRunAt: "2026-12-08T16:59:00.000Z", nextAt: "2026-12-08T17:04:00.000Z", paused: false, hold: null }),
    ownerNeededCodes: new Set(),
  };
}

describe("board overview projection", () => {
  it("uses a single project decision page only while live and isolates read errors", async () => {
    const source = deps();
    const counts = { day: "2026-12-08", decided: 29, adviceOnly: 7, sentToYou: 3, noAnswer: 2, undone: 1, undoable: 4 };
    const roundTrips = [{ id: "d", at, point: "exit" as const, question: "Pass?", answer: "pass", score: 0.91,
      note: null, outcome: "decided" as const, latencyMs: 42, itemLabel: "#43" }];
    let reads = 0;
    source.decisions = async query => {
      expect(query.scope).toEqual({ projectId: "p" });
      reads++;
      return { enabled: true, counts, roundTrips, rows: [], total: 32, nextBefore: null };
    };
    source.jevLive = async () => true;
    const api = createOverviewApi(source);
    expect(await api.boardOverview()).not.toHaveProperty("jev");
    source.settings = async () => ({ ...defaultFactorySettings(), jev: { enabled: true, model: "jev-latest" } });
    expect((await api.boardOverview()).jev).toEqual({ live: true, counts, roundTrips });
    source.jevLive = async () => false;
    expect(await api.boardOverview()).not.toHaveProperty("jev");
    expect(reads).toBe(1);
    source.jevLive = async () => true;
    source.decisions = async () => { throw new Error("Decision log unavailable."); };
    expect(await api.boardOverview()).toMatchObject({ jev: { live: true, error: "Decision log unavailable." }, errors: { events: null } });
  });
  it("projects live stall settings and the authoritative hold, with pause taking precedence", async () => {
    const source = deps();
    source.settings = async () => ({ ...defaultFactorySettings(), stallWatch: { enabled: false, silentMinutes: 15, maxNudges: 2 } });
    const sweep = await source.automation({ projectId: "p", projectName: "Project", root: "/root" });
    source.automation = async () => ({ ...sweep, hold: { reason: "quiet-hours", until: "2026-12-09T07:00:00.000Z", heldCount: 2 } });
    let view = await createOverviewApi(source).boardOverview({});
    expect(view.automation).toMatchObject({ stallWatchEnabled: false, quietUntil: "2026-12-09T07:00:00.000Z", nextAt: null });
    source.settings = async () => ({ ...defaultFactorySettings(), stallWatch: { enabled: true, silentMinutes: 15, maxNudges: 2 } });
    source.automation = async () => ({ ...sweep, paused: true, hold: { reason: "quiet-hours", until: "2026-12-09T07:00:00.000Z", heldCount: 2 } });
    view = await createOverviewApi(source).boardOverview({});
    expect(view.automation).toMatchObject({ stallWatchEnabled: true, paused: true, quietUntil: null, nextAt: null });
  });

  it("retains a real shared workstream alongside the synthetic shared group", async () => {
    const source = deps();
    source.workstreams = async () => ({
      ...streams,
      workstreams: streams.workstreams.map((stream) => stream.id === "a" ? { ...stream, id: "shared" } : stream),
      teams: streams.teams.map((team) => ({ ...team, stages: team.stages.map((stage) => stage.workstreamId === "a" ? { ...stage, workstreamId: "shared" } : stage) })),
    });
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.groups.map((group) => [group.id, group.shared, group.teams.map((team) => team.name)])).toEqual([
      ["shared", false, ["alpha"]], ["shared", true, ["shared"]],
    ]);
  });

  it("joins current counts, groups, run progress and automation", async () => {
    const view = await createOverviewApi(deps([event(1, "github", "labeled"), event(2, "conductor", "routed"), event(3, "conductor", "stage-started", { team: "alpha" })])).boardOverview({});
    expect(view.intake.github.today).toBe(1);
    expect(view.conductor).toMatchObject({ routedToday: 1, handoffsToday: 2, reworkLimit: 2 });
    expect(view.you).toEqual({ waiting: 5, approvedToday: 2 });
    expect(view.groups.map((g) => [g.id, g.teams.map((t) => t.name)])).toEqual([["a", ["alpha"]], ["shared", ["shared"]]]);
    expect(view.groups[0].teams[0]).toMatchObject({ state: "needs", roles: 3, item: { tasks: { done: 4, total: 11 } } });
    expect(view.automation).toMatchObject({ everyMinutes: 5, nextAt: "2026-12-08T17:04:00.000Z" });
  });
  it("ignores older and other-project events and deduplicates routed items", async () => {
    const old = { ...event(1, "github", "labeled"), at: "2026-12-07T01:00:00.000Z" };
    const other = { ...event(2, "github", "labeled"), projectId: "other" };
    const routed = event(3, "conductor", "routed");
    const view = await createOverviewApi(deps([old, other, routed, { ...routed, id: "2026-12-000004" }])).boardOverview({});
    expect(view.intake.github.today).toBe(0);
    expect(view.conductor.routedToday).toBe(1);
  });
  it("preserves the most urgent state while showing the oldest item", async () => {
    const source = deps();
    source.workstreams = async () => {
      const copy = structuredClone(streams);
      copy.workstreams[0].running.push({ ...copy.workstreams[0].running[0], itemId: "new", title: "New", state: "escalated", since: "2026-12-08T17:01:00.000Z" });
      return copy;
    };
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.groups[0].teams[0]).toMatchObject({ state: "escalated", extra: 1, item: { title: "Item" } });
  });
  it.each(["working", "waiting"] as const)("shows a %s run waiting for its earliest reset and clears it when resumed", async (rowState) => {
    const source = deps();
    source.workstreams = async () => {
      const copy = structuredClone(streams);
      copy.workstreams[0].blocks[0].live!.state = rowState;
      copy.workstreams[0].running[0].state = rowState;
      return copy;
    };
    let waiting = true;
    source.runs = async () => [
      { id: "other", projectId: "p", tasks: { done: 0, total: 1 }, limitWait: [{ agentId: "other", modelKey: "other", until: "2026-12-08T17:05:00.000Z" }] },
      { id: "run", projectId: "p", tasks: { done: 4, total: 11 }, limitWait: waiting ? [
        { agentId: "a", modelKey: "claude:one", until: "2026-12-08T18:00:00.000Z" },
        { agentId: "b", modelKey: "claude:two", until: "2026-12-08T17:30:00.000Z" },
      ] : [] },
    ];
    const api = createOverviewApi(source);
    expect((await api.boardOverview({})).groups[0].teams[0]).toMatchObject({
      state: "limited", item: { title: "Item", resetsAt: "2026-12-08T17:30:00.000Z" },
    });
    waiting = false;
    const resumed = (await api.boardOverview({})).groups[0].teams[0];
    expect(resumed).toMatchObject({ state: rowState, item: { title: "Item" } });
    expect(resumed.item?.resetsAt).toBeUndefined();
  });

  it.each([
    ["out-of-credits", "out-of-credits"],
    ["agent-off", undefined],
  ] as const)("preserves escalation with awaiting code %s", async (code, reason) => {
    const source = deps();
    source.workstreams = async () => {
      const copy = structuredClone(streams);
      copy.workstreams[0].blocks[0].live!.state = "escalated";
      copy.workstreams[0].running[0].state = "escalated";
      return copy;
    };
    source.items = async () => [escalatedItem(code)];
    source.runs = async () => [{ id: "run", projectId: "p", tasks: { done: 4, total: 11 }, limitWait: [
      { agentId: "a", modelKey: "claude:one", until: "2026-12-08T18:00:00.000Z" },
    ] }];
    const team = (await createOverviewApi(source).boardOverview({})).groups[0].teams[0];
    expect(team.state).toBe("escalated");
    expect(team.item?.reason).toBe(reason);
  });

  it("prioritizes needs over a limited row and limited over waiting while retaining the oldest non-limit item", async () => {
    const source = deps();
    let needs = true;
    source.workstreams = async () => {
      const copy = structuredClone(streams);
      const first = copy.workstreams[0].running[0];
      first.state = needs ? "needs" : "waiting";
      copy.workstreams[0].blocks[0].live!.state = first.state;
      copy.workstreams[0].running.push({ ...first, itemId: "new", title: "New", state: "working", since: "2026-12-08T17:01:00.000Z", go: { to: "run", id: "limited-run", projectId: "p" } });
      return copy;
    };
    source.runs = async () => [
      { id: "run", projectId: "p", tasks: { done: 4, total: 11 } },
      { id: "limited-run", projectId: "p", tasks: { done: 0, total: 1 }, limitWait: [{ agentId: "a", modelKey: "claude:one", until: "2026-12-08T18:00:00.000Z" }] },
    ];
    const api = createOverviewApi(source);
    expect((await api.boardOverview({})).groups[0].teams[0]).toMatchObject({ state: "needs", extra: 1, item: { title: "Item" } });
    needs = false;
    expect((await api.boardOverview({})).groups[0].teams[0]).toMatchObject({ state: "limited", extra: 1 });
  });
  it("shows a previously shipped item using its last finished run", async () => {
    const source = deps();
    source.history = async () => [
      { ...event(7, "conductor", "shipped"), itemId: "i", at: "2026-12-07T10:00:00.000Z" },
      { ...event(6, "team", "finished", { team: "alpha" }), itemId: "i", runId: "run", at: "2026-12-07T09:00:00.000Z" },
    ];
    source.items = async () => [{ version: 1, id: "i", title: "Released", details: "", kind: "feature", source: "github", sourceRef: { kind: "github", id: "34", label: null, url: null }, status: "shipped", projectId: "p", projectPath: null, projectName: null, workspaceId: null, labels: [], goesTo: null, flow: null, visits: [], createdAt: at, updatedAt: at }];
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.groups[0].teams[0].last).toEqual({ label: "#34", title: "Released", at: "2026-12-07T10:00:00.000Z", runId: "run" });
  });
  it("attributes a shipped item card to its last finishing team, independently of the ship arrow", async () => {
    const finish = { ...event(6, "team", "finished", { team: "alpha" }), itemId: "i", runId: "alpha-run", at: "2026-12-08T15:00:00.000Z" };
    const ship = { ...event(7, "conductor", "shipped", { team: "shared" }), itemId: "i", at: "2026-12-08T16:00:00.000Z" };
    const source = deps([ship, finish]);
    source.history = async () => [ship, finish];
    source.items = async () => [{ version: 1, id: "i", title: "Released", details: "", kind: "feature", source: "github", sourceRef: { kind: "github", id: "34", label: null, url: null }, status: "shipped", projectId: "p", projectPath: null, projectName: null, workspaceId: null, labels: [], goesTo: null, flow: null, visits: [], createdAt: at, updatedAt: at }];
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.groups[0].teams[0].last).toEqual({ label: "#34", title: "Released", at: ship.at, runId: "alpha-run" });
    expect(view.groups[1].teams[0].last).toBeNull();
    expect(view.edges.find((edge) => edge.id === "back:shared:shipped")?.count).toBe(1);
  });
  it("logs an unattributed event once across refreshes", async () => {
    const row = event(8, "conductor", "escalated");
    const source = deps([row]);
    const logged: string[] = [];
    source.logUnattributed = (entry) => logged.push(entry.id);
    const api = createOverviewApi(source);
    await api.boardOverview({});
    await api.boardOverview({});
    expect(logged).toEqual([row.id]);
  });
  it("attributes a current escalation using a historical factory team key", async () => {
    const source = deps([{ ...event(7, "conductor", "escalated"), runId: "run" }]);
    source.history = async () => [
      { ...event(6, "team", "finished", { team: "alpha" }), runId: "run", at: "2026-12-07T09:00:00.000Z" },
    ];
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.edges.find((edge) => edge.id === "back:alpha:escalated")?.count).toBe(1);
  });
  it("shows a live item with no navigation target", async () => {
    const source = deps();
    source.workstreams = async () => {
      const copy = structuredClone(streams);
      copy.workstreams[0].running[0].go = null;
      return copy;
    };
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.groups[0].teams[0].item).toMatchObject({ title: "Item", go: null });
  });
  it("reports damaged workstream problems when no teams can be drawn", async () => {
    const source = deps();
    source.workstreams = async () => ({ teams: [], workstreams: [{ ...streams.workstreams[0], problems: [{ blockId: null, code: "invalid", text: "Damaged flow" }] }] });
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.errors.teams).toContain("Damaged flow");
  });
  it("lists live direct runs by urgency and age without changing factory teams", async () => {
    const source = deps();
    source.workstreams = async () => ({ ...streams, workstreams: streams.workstreams.map((stream) => ({
      ...stream, running: [], blocks: stream.blocks.map((block) => block.kind === "team" ? { ...block, live: null } : block),
    })) });
    const row = (id: string, attrs: Partial<BoardRunRow> = {}): BoardRunRow => ({
      id, team: "alpha", title: id, kind: "run", status: "working", startedAt: at, endedAt: null,
      leadId: id, projectId: "p", factory: null, archived: false, endReason: null,
      meta: { where: null, detail: null }, round: null, tasks: { done: 3, total: 8 }, ...attrs,
    });
    const rows = [
      row("alpha-older", { startedAt: "2026-12-08T16:00:00Z" }),
      row("factory", { factory: runWaitingOnChecks }),
      row("alpha-newer"),
      row("starting-factory", { kind: "starting", factoryStarted: true }),
      row("lead:starting", { kind: "starting", status: "needs", startedAt: "2026-12-08T14:00:00Z" }),
      row("outside-workstreams", { team: "unused", status: "needs", startedAt: "2026-12-08T15:00:00Z" }),
      row("closed", { status: "ended", endedAt: at }),
      row("foreign", { projectId: "other" }),
    ];
    source.boardRuns = async ({ projectId }) => rows.filter((candidate) => candidate.projectId === projectId);
    const api = createOverviewApi(source);
    const factory = await createOverviewApi({ ...source, boardRuns: async () => [] }).boardOverview({});
    const view = await api.boardOverview({});
    expect(view.directRuns.map(({ id, team, status }) => [id, team, status])).toEqual([
      ["outside-workstreams", "unused", "needs"], ["lead:starting", "alpha", "needs"],
      ["alpha-newer", "alpha", "working"], ["alpha-older", "alpha", "working"],
    ]);
    expect(view.directRuns[0]).toMatchObject({ title: "outside-workstreams", tasks: { done: 3, total: 8 } });
    expect(view.groups).toEqual(factory.groups);
    expect(view.groups[0].teams[0]).toMatchObject({ state: "idle", item: null });
    expect(view.edges).toEqual(factory.edges);
  });
  it.each([false, true])("reports a failed direct run read without losing factory state (shared failure: %s)", async (sharedFailure) => {
    const source = deps();
    source.boardRuns = async () => { throw new Error("Run storage is unavailable."); };
    if (sharedFailure) source.runs = source.boardRuns;
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.directRuns).toEqual([]);
    expect(view.errors.directRuns).toBe("Run storage is unavailable.");
    expect(view.groups[0].teams[0]).toMatchObject({ state: "needs", item: { tasks: sharedFailure ? null : { done: 4, total: 11 } } });
    expect(view.you.waiting).toBe(5);
  });
  it("reports an unreadable team source independently", async () => {
    const source = deps(); source.workstreams = async () => { throw new Error("broken flow"); };
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.errors.teams).toBe("broken flow");
    expect(view.you.waiting).toBe(5);
    expect(view.groups).toEqual([]);
  });
  it("draws the arrow to an inactive shared team without counting a hand-off", async () => {
    const view = await createOverviewApi(deps()).boardOverview({});
    expect(view.edges.map((e) => e.id)).toContain("start:alpha");
    expect(view.edges.find((e) => e.id === "start:shared")).toMatchObject({ from: "conductor", to: "team:shared", count: 0, lastAt: null });
  });
  it("reports unreadable events instead of presenting counts as reliable", async () => {
    const source = deps(); source.events = async () => { throw new Error("unreadable"); };
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.errors.events).toBe("unreadable");
    expect(view.edges).toEqual([]);
  });
  it("returns no-focused-project without reading project data", async () => {
    const source = deps(); source.resolveScope = async () => ({ projectId: null, projectName: null, root: null, allProjects: true, reason: "no-focused-project" });
    source.settings = source.boardRuns = async () => { throw new Error("unexpected read"); };
    const view = await createOverviewApi(source).boardOverview({ allProjects: true });
    expect(view.scope.reason).toBe("no-focused-project");
    expect(view.directRuns).toEqual([]);
    expect(view.errors).toEqual({ events: null, teams: null, directRuns: null });
  });
  it.each([[3000, false], [4000, false], [4001, true]])("caps %i events correctly", async (count, truncated) => {
    const view = await createOverviewApi(deps(Array.from({ length: count }, (_, i) => event(i + 1, "github", "labeled")))).boardOverview({});
    expect(view.intake.github.today).toBe(Math.min(count, 4000));
    expect(view.truncated).toBe(truncated);
  });
  it.each([4000, 4001])("excludes manual commands before the overview cap with %i workflow rows", async (count) => {
    const manual = Array.from({ length: 4201 }, (_, i) => ({
      ...event(i + 1, "command", "finished", { trigger: "manual", exitCode: 1 }), actor: "user",
    }));
    const workflow = Array.from({ length: count }, (_, i) => event(i + 4202, "github", "labeled"));
    const source = deps([...manual, ...workflow]);
    const read = source.events;
    source.events = async (query) => {
      expect(query.scope).toEqual({ projectId: "p" });
      return read(query);
    };
    const view = await createOverviewApi(source).boardOverview({});
    expect(view.intake.github.today).toBe(Math.min(count, 4000));
    expect(view.truncated).toBe(count > 4000);
    expect(view.errors.events).toBeNull();
  });
  it("does not report truncation when only manual commands follow the cap", async () => {
    const workflow = Array.from({ length: 4000 }, (_, i) => event(i + 1, "github", "labeled"));
    const manual = Array.from({ length: 201 }, (_, i) => ({
      ...event(i + 4001, "command", "finished", { trigger: "manual", exitCode: 1 }), actor: "user",
    }));
    const view = await createOverviewApi(deps([...workflow, ...manual])).boardOverview({});
    expect(view.intake.github.today).toBe(4000);
    expect(view.truncated).toBe(false);
  });
});
