import { describe, expect, it } from "vitest";
import { createRun, endRun, type Run } from "../src/shared/collab";
import { checkTeam, type Team } from "../src/shared/team";
import type { ArchivedRunView } from "../src/shared/views";
import { listRuns, type LeadLike } from "../src/worker/runs-list";

/** Two moments: the list is newest first. */
const T = "2026-12-01T00:00:00.000Z";
const T2 = "2026-12-02T00:00:00.000Z";

const teamOf = (name: string): Team => {
  const checked = checkTeam({
    version: 1,
    name,
    mode: "team",
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    roles: [{ name: "writer", agent: "claude", model: "haiku", folders: [], instructions: "Writes notes.", surface: "terminal" }],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

const leadSession = (over: Partial<LeadLike> = {}): LeadLike => ({
  terminalId: "lead1",
  path: "/code/app",
  projectId: "project-a",
  projectName: "app",
  source: { kind: "inline" },
  team: teamOf("web"),
  ...over,
});

/** A run id the plugin accepts: `R` and eight hex digits. */
const runId = (index: number): string => `R${index.toString(16).padStart(8, "0").toUpperCase()}`;

const liveRun = (id: string, over: Partial<Run> = {}): Run => ({
  ...createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: `Run ${id}`, now: T2 }),
  ...over,
});

const closedRun = (id: string, over: Partial<Run> = {}): Run => ({ ...endRun(liveRun(id), { endReason: "lead-closed", now: T2 }), ...over });

/** The row an archived run leaves in the index, as the store writes it. */
const archivedRow = (over: Partial<ArchivedRunView> = {}): ArchivedRunView => ({
  id: runId(2),
  title: "Archived run",
  mode: "team",
  status: "closed",
  leadAgentId: "lead1",
  team: "web",
  projectPath: "/code/app",
  projectName: "app",
  createdAt: T,
  updatedAt: T,
  endedAt: T,
  endReason: "lead-closed",
  outcome: "done",
  outcomeBy: "plugin",
  tasks: { done: 0, total: 0 },
  members: { total: 0, working: 0, attention: 0, failed: 0 },
  ...over,
});

/** Live runs, one per index, each a second newer than the last. */
const manyRuns = (count: number, over: Partial<Run> = {}): Run[] =>
  Array.from({ length: count }, (_, index) => {
    const at = new Date(Date.parse(T) + index * 1000).toISOString();
    return liveRun(runId(index + 1), { createdAt: at, updatedAt: at, ...over });
  });

describe("the runs list", () => {
  it("covers live runs by default, archived runs under their scope, and both under all", () => {
    const live = liveRun(runId(1));
    const row = archivedRow({ id: runId(2) });
    const leads = [leadSession()];

    expect(listRuns([live], [row], leads).entries.map((entry) => entry.id)).toEqual([runId(1)]);
    expect(listRuns([live], [row], leads, { scope: "archived" }).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    expect(listRuns([live], [row], leads, { scope: "all" }).entries.map((entry) => entry.id)).toEqual([runId(1), runId(2)]);
  });

  it("orders newest first, and breaks a tie by id", () => {
    const older = liveRun(runId(1), { createdAt: T, updatedAt: T });
    const newer = liveRun(runId(3), { createdAt: T2, updatedAt: T2 });
    const sameTime = liveRun(runId(2), { createdAt: T2, updatedAt: T2 });

    expect(listRuns([older, newer, sameTime], [], [leadSession()]).entries.map((entry) => entry.id)).toEqual([runId(3), runId(2), older.id]);
  });

  it("puts older active runs ahead of closed runs across Activity pages", () => {
    const oldActive = liveRun(runId(100), { createdAt: T, updatedAt: T2 });
    const newActive = liveRun(runId(101), { createdAt: T2, updatedAt: T });
    const runs = [...manyRuns(55).map((run) => closedRun(run.id, { createdAt: run.createdAt })), oldActive, newActive];
    const query = { order: "activity", limit: 1 } as const;
    const first = listRuns(runs, [], [leadSession()], query);
    expect(first.entries.map((entry) => entry.id)).toEqual([oldActive.id]);
    const second = listRuns(runs, [], [leadSession()], { ...query, cursor: first.nextCursor! });
    expect(second.entries.map((entry) => entry.id)).toEqual([newActive.id]);
    const third = listRuns(runs, [], [leadSession()], { ...query, cursor: second.nextCursor! });
    expect(third.entries.map((entry) => entry.id)).toEqual([runId(55)]);
    expect(() => listRuns(runs, [], [leadSession()], { cursor: second.nextCursor! })).toThrow("cursor");
  });

  it("filters by status, outcome, lead and project, alone and together", () => {
    const active = liveRun(runId(1));
    const done = closedRun(runId(2), { outcome: "done", outcomeBy: "plugin" });
    const failed = closedRun(runId(3), { outcome: "failed", outcomeBy: "lead" });
    const other = liveRun(runId(4), { leadAgentId: "lead2" });
    const leads = [leadSession(), leadSession({ terminalId: "lead2", path: "/code/other", projectName: "other" })];

    expect(listRuns([active, done, failed, other], [], leads, { status: "active" }).entries.map((entry) => entry.id)).toEqual([runId(4), runId(1)]);
    expect(listRuns([active, done, failed, other], [], leads, { status: "closed" }).entries.map((entry) => entry.id)).toEqual([runId(3), runId(2)]);
    expect(listRuns([active, done, failed, other], [], leads, { outcome: ["failed"] }).entries.map((entry) => entry.id)).toEqual([runId(3)]);
    expect(listRuns([active, done, failed, other], [], leads, { lead: "lead2" }).entries.map((entry) => entry.id)).toEqual([runId(4)]);
    expect(listRuns([active, done, failed, other], [], leads, { projectPath: "/code/other" }).entries.map((entry) => entry.id)).toEqual([runId(4)]);
    expect(listRuns([active, done, failed, other], [], leads, { status: "closed", outcome: ["failed"], lead: "lead1" }).entries.map((entry) => entry.id)).toEqual([runId(3)]);
  });

  it("filters both live and archived runs by repository before paging, independently of checkout", () => {
    const leads = [
      leadSession(),
      leadSession({ terminalId: "lead2", path: "/code/worktree" }),
      leadSession({ terminalId: "lead3", projectId: "project-b" }),
    ];
    const live = [
      liveRun(runId(1)),
      liveRun(runId(2), { leadAgentId: "lead2" }),
      liveRun(runId(3), { leadAgentId: "lead3" }),
      liveRun(runId(4), { leadAgentId: "missing" }),
    ];
    const archived = [archivedRow({ id: runId(5), leadAgentId: "lead2" }), archivedRow({ id: runId(6), leadAgentId: "missing" })];
    const first = listRuns(live, archived, leads, { scope: "all", projectId: "project-a", limit: 1 });
    const second = listRuns(live, archived, leads, { scope: "all", projectId: "project-a", limit: 1, cursor: first.nextCursor! });
    expect(first.total).toBe(3);
    expect(second.total).toBe(3);
    expect([first.entries[0]!.id, second.entries[0]!.id]).toEqual([runId(2), runId(1)]);
    expect(listRuns(live, archived, leads, { scope: "all", projectId: "project-a", projectPath: "/code/worktree" }).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    expect(listRuns(live, archived, leads, { scope: "archived", projectId: "project-a" }).entries[0]).toMatchObject({ id: runId(5), projectId: "project-a" });
  });

  it("filters by inclusive end time before paginating across live and archived runs", () => {
    const live = [
      closedRun(runId(1), { createdAt: T, endedAt: "2026-12-02T00:01:00Z" }),
      closedRun(runId(2), { endedAt: "2026-12-01T23:59:00Z" }),
      closedRun(runId(3), { endedAt: null }),
      liveRun(runId(4)),
      closedRun(runId(5), { leadAgentId: "other" }),
    ];
    const archived = [archivedRow({ id: runId(6), endedAt: T2 })];
    const leads = [leadSession(), leadSession({ terminalId: "other", projectId: "project-b" })];
    const query = { scope: "all", status: "closed", projectId: "project-a", endedAfter: T2, limit: 1 } as const;

    const first = listRuns(live, archived, leads, query);
    expect(first.entries.map(({ id }) => id)).toEqual([runId(6)]);
    expect(first.nextCursor).not.toBeNull();
    const second = listRuns(live, archived, leads, { ...query, cursor: first.nextCursor! });
    expect(second.entries.map(({ id }) => id)).toEqual([runId(1)]);
    expect(second.nextCursor).toBeNull();
    expect([first.total, second.total]).toEqual([2, 2]);
    expect(listRuns(live, archived, leads, { endedAfter: T2, status: "active" }).entries).toEqual([]);
  });

  it("rejects an unparsable end-time filter", () => {
    const query = { endedAfter: "not a date" };
    expect(() => listRuns([], [], [], query)).toThrow('Invalid endedAfter "not a date": use an ISO date.');
  });

  it("resolves orphaned archive paths only when their workspace project is unambiguous", () => {
    const rows = [
      archivedRow({ id: runId(1), leadAgentId: "missing", projectPath: "/code/app" }),
      archivedRow({ id: runId(2), leadAgentId: "missing", projectPath: "/code/ambiguous" }),
      archivedRow({ id: runId(3), leadAgentId: "lead1", projectPath: "/code/other" }),
      archivedRow({ id: runId(4), leadAgentId: "missing", projectPath: "/code/app" }),
    ];
    const workspaces = [
      { path: "/code/app", projectId: "project-a" },
      { path: "/code/app", projectId: "project-a" },
      { path: "/code/ambiguous", projectId: "project-a" },
      { path: "/code/ambiguous", projectId: "project-b" },
      { path: "/code/other", projectId: "project-b" },
    ];
    const live = [liveRun(runId(4))];
    const first = listRuns(live, rows, [leadSession()], { scope: "archived", projectId: "project-a", limit: 1 }, workspaces);
    const second = listRuns(live, rows, [leadSession()], { scope: "archived", projectId: "project-a", limit: 1, cursor: first.nextCursor! }, workspaces);
    expect(first.total).toBe(2);
    expect([first.entries[0]?.id, second.entries[0]?.id]).toEqual([runId(3), runId(1)]);
    expect(second.entries[0]).toMatchObject({ projectId: "project-a" });
    expect(listRuns(live, rows, [leadSession()], { scope: "archived", projectId: "project-b" }, workspaces).entries).toEqual([]);
    expect(listRuns(live, rows, [leadSession()], { scope: "archived", projectPath: "/code/ambiguous" }, workspaces).entries[0]?.projectId).toBeNull();
  });

  it("matches a closed run with no outcome under unknown, and never matches an active one", () => {
    const active = liveRun(runId(1));
    const unknown = closedRun(runId(2), { outcome: null, outcomeBy: null, derivedOutcome: null });

    expect(listRuns([active, unknown], [], [leadSession()], { outcome: ["unknown"] }).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    expect(listRuns([active], [], [leadSession()], { outcome: ["unknown"] }).entries).toEqual([]);
  });

  it("finds a lead by its id or by a unique prefix of one, and refuses an unknown or an ambiguous one", () => {
    const one = liveRun(runId(1), { leadAgentId: "lead1" });
    const two = liveRun(runId(2), { leadAgentId: "lead2" });
    const leads = [leadSession(), leadSession({ terminalId: "lead2" })];

    expect(listRuns([one, two], [], leads, { lead: "lead1" }).entries.map((entry) => entry.id)).toEqual([runId(1)]);
    expect(listRuns([one, two], [], leads, { lead: "lead2" }).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    expect(() => listRuns([one, two], [], leads, { lead: "lead3" })).toThrow('No lead matches "lead3".');
    expect(() => listRuns([one, two], [], leads, { lead: "lead" })).toThrow('"lead" matches 2 leads: lead1, lead2.');
  });

  it("marks rows from the archive folder as archived and live rows as not, in every scope", () => {
    const live = closedRun(runId(1));
    const row = archivedRow({ id: runId(2) });
    const leads = [leadSession()];
    const all = listRuns([live], [row], leads, { scope: "all" }).entries;
    expect(Object.fromEntries(all.map((entry) => [entry.id, entry.archived]))).toEqual({ [runId(1)]: false, [runId(2)]: true });
    expect(listRuns([live], [row], leads, { scope: "live" }).entries.every((entry) => !entry.archived)).toBe(true);
    expect(listRuns([live], [row], leads, { scope: "archived" }).entries.every((entry) => entry.archived)).toBe(true);
  });

  it("finds a lead by a prefix that only an archived run's lead has", () => {
    const row = archivedRow({ id: runId(2), leadAgentId: "lead-archived" });

    expect(listRuns([], [row], [], { scope: "archived", lead: "lead-arch" }).entries.map((entry) => entry.id)).toEqual([runId(2)]);
  });

  it("names the first five leads of an ambiguous prefix, and how many more there are", () => {
    const leads = Array.from({ length: 7 }, (_, index) => leadSession({ terminalId: `lead${index + 1}` }));

    expect(() => listRuns([], [], leads, { lead: "lead" })).toThrow('"lead" matches 7 leads: lead1, lead2, lead3, lead4, lead5 and 2 more.');
  });

  it("leaves team, project path and project name empty when the lead session is gone", () => {
    const entry = listRuns([liveRun(runId(1))], [], []).entries[0]!;

    expect(entry.team).toBeNull();
    expect(entry.projectPath).toBeNull();
    expect(entry.projectName).toBeNull();
  });

  it("shows a run that is live and archived once, as the live entry", () => {
    const id = runId(1);
    const page = listRuns([liveRun(id)], [archivedRow({ id })], [leadSession()], { scope: "all" });

    expect(page.entries.map((entry) => entry.id)).toEqual([id]);
    expect(page.entries[0]!.archived).toBe(false);
  });

  it("leaves a run that is live and archived out of the archived scope", () => {
    const id = runId(1);

    expect(listRuns([liveRun(id)], [archivedRow({ id })], [leadSession()], { scope: "archived" }).entries).toEqual([]);
  });

  it("counts every match before the cursor and the limit", () => {
    const runs = manyRuns(120);
    const page = listRuns(runs, [], [leadSession()], { limit: 50 });

    expect(page.total).toBe(120);
    expect(page.entries).toHaveLength(50);
    expect(page.nextCursor).not.toBeNull();
  });

  it("lists closed runs from both places newest first, pages across them, and shows a run in both places once as live", () => {
    const at = (second: number): string => new Date(Date.parse(T2) + second * 1000).toISOString();
    const live = [1, 2, 3].map((index) => closedRun(runId(index), { createdAt: at(index), updatedAt: at(index), endedAt: at(index) }));
    const running = liveRun(runId(9));
    const old = (second: number): string => new Date(Date.parse(T) + second * 1000).toISOString();
    const rows = [4, 5, 6].map((index) => archivedRow({ id: runId(index), createdAt: old(index), updatedAt: old(index), endedAt: old(index) }));
    rows.push(archivedRow({ id: runId(1), createdAt: old(9), updatedAt: old(9), endedAt: old(9) }));
    const query = { scope: "all", status: "closed", limit: 2 } as const;
    const first = listRuns([...live, running], rows, [leadSession()], query);
    const second = listRuns([...live, running], rows, [leadSession()], { ...query, cursor: first.nextCursor! });
    const third = listRuns([...live, running], rows, [leadSession()], { ...query, cursor: second.nextCursor! });

    const all = [...first.entries, ...second.entries, ...third.entries];
    expect(all.map((entry) => entry.id)).toEqual([runId(3), runId(2), runId(1), runId(6), runId(5), runId(4)]);
    expect(all.map((entry) => entry.archived)).toEqual([false, false, false, true, true, true]);
    expect(first.total).toBe(6);
    expect(third.nextCursor).toBeNull();
  });

  it("pages through 120 entries without repeating or skipping one", () => {
    const runs = manyRuns(120);
    const first = listRuns(runs, [], [leadSession()], { limit: 50 });
    const second = listRuns(runs, [], [leadSession()], { limit: 50, cursor: first.nextCursor! });
    const third = listRuns(runs, [], [leadSession()], { limit: 50, cursor: second.nextCursor! });

    expect(first.entries).toHaveLength(50);
    expect(second.entries).toHaveLength(50);
    expect(third.entries).toHaveLength(20);
    expect(third.nextCursor).toBeNull();
    const ids = [...first.entries, ...second.entries, ...third.entries].map((entry) => entry.id);
    expect(new Set(ids).size).toBe(120);
    expect(ids).toEqual(runs.map((run) => run.id).reverse());
  });

  it("gives the same next page when a run starts between the calls", () => {
    const runs = manyRuns(120);
    const first = listRuns(runs, [], [leadSession()], { limit: 50 });
    const withNew = [...runs, liveRun(runId(999), { createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z" })];

    const second = listRuns(runs, [], [leadSession()], { limit: 50, cursor: first.nextCursor! });
    const afterNew = listRuns(withNew, [], [leadSession()], { limit: 50, cursor: first.nextCursor! });

    expect(afterNew.entries.map((entry) => entry.id)).toEqual(second.entries.map((entry) => entry.id));
  });

  it("neither repeats nor skips a run that moved from live to the archive between the calls", () => {
    const runs = manyRuns(10);
    const first = listRuns(runs, [], [leadSession()], { limit: 4 });
    const moved = runs[5]!;
    const remaining = runs.filter((run) => run.id !== moved.id);
    const row = archivedRow({ id: moved.id, title: moved.title, createdAt: moved.createdAt, updatedAt: moved.updatedAt, endedAt: moved.endedAt });

    const second = listRuns(remaining, [row], [leadSession()], { scope: "all", limit: 4, cursor: first.nextCursor! });
    const third = listRuns(remaining, [row], [leadSession()], { scope: "all", limit: 4, cursor: second.nextCursor! });

    const ids = [...first.entries, ...second.entries, ...third.entries].map((entry) => entry.id);
    expect(ids.filter((id) => id === moved.id)).toHaveLength(1);
    expect(new Set(ids).size).toBe(10);
  });

  it("still gives the right next page under live when the cursor's own entry was archived", () => {
    const runs = manyRuns(10);
    const first = listRuns(runs, [], [leadSession()], { limit: 5 });
    const cursorEntry = first.entries[first.entries.length - 1]!;
    const remaining = runs.filter((run) => run.id !== cursorEntry.id);

    const second = listRuns(remaining, [], [leadSession()], { limit: 5, cursor: first.nextCursor! });

    expect(second.entries).toHaveLength(5);
    expect(second.entries.map((entry) => entry.id)).toEqual(runs.slice(0, 5).map((run) => run.id).reverse());
  });

  it("counts and pages only closed runs waiting on checks before slicing away newer unrelated rows", () => {
    const runs = manyRuns(80, { status: "closed" });
    const waits = ({ id }: Run) => id === runId(3) || id === runId(7);
    const query = { scope: "live", status: "closed", waitingOn: "checks", limit: 1 } as const;
    const first = listRuns(runs, [], [leadSession()], query, [], waits);
    expect(first).toMatchObject({ entries: [{ id: runId(7) }], total: 2, nextCursor: expect.any(String) });
    expect(listRuns(runs, [], [leadSession()], { ...query, cursor: first.nextCursor! }, [], waits))
      .toMatchObject({ entries: [{ id: runId(3) }], total: 2, nextCursor: null });
    expect(() => listRuns(runs, [], [], { waitingOn: "gate" } as never)).toThrow('waitingOn must be "checks".');
  });

  it("gives the last page no cursor when the entries run out", () => {
    const runs = manyRuns(100);
    const first = listRuns(runs, [], [leadSession()], { limit: 50 });
    const second = listRuns(runs, [], [leadSession()], { limit: 50, cursor: first.nextCursor! });

    expect(second.entries).toHaveLength(50);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses a bad scope, status, outcome, limit or cursor, and says which one", () => {
    expect(() => listRuns([], [], [], { scope: "x" } as never)).toThrow('Unknown scope "x": use live, archived or all.');
    expect(() => listRuns([], [], [], { status: "x" } as never)).toThrow('Unknown status "x": use active or closed.');
    expect(() => listRuns([], [], [], { outcome: ["x"] } as never)).toThrow('Unknown outcome "x": use done, partial, failed, cancelled or unknown.');
    expect(() => listRuns([], [], [], { outcome: "done" } as never)).toThrow("outcome must be a list.");
    expect(() => listRuns([], [], [], { limit: 0 })).toThrow("limit must be a whole number from 1 to 200.");
    expect(() => listRuns([], [], [], { limit: 201 })).toThrow("limit must be a whole number from 1 to 200.");
    expect(() => listRuns([], [], [], { limit: Number.NaN })).toThrow("limit must be a whole number from 1 to 200.");
    expect(() => listRuns([], [], [], { cursor: "!!!" })).toThrow("This cursor is not valid: start from the first page.");
    const noKey = Buffer.from(JSON.stringify({ id: "R00000001" }), "utf8").toString("base64url");
    expect(() => listRuns([], [], [], { cursor: noKey })).toThrow("This cursor is not valid: start from the first page.");
    const noId = Buffer.from(JSON.stringify({ createdAt: "2026-12-01T00:00:00.000Z" }), "utf8").toString("base64url");
    expect(() => listRuns([], [], [], { cursor: noId })).toThrow("This cursor is not valid: start from the first page.");
    const numberId = Buffer.from(JSON.stringify({ createdAt: "2026-12-01T00:00:00.000Z", id: 7 }), "utf8").toString("base64url");
    expect(() => listRuns([], [], [], { cursor: numberId })).toThrow("This cursor is not valid: start from the first page.");
    const emptyId = Buffer.from(JSON.stringify({ createdAt: "2026-12-01T00:00:00.000Z", id: "" }), "utf8").toString("base64url");
    expect(() => listRuns([], [], [], { cursor: emptyId })).toThrow("This cursor is not valid: start from the first page.");
  });

  it("refuses a field that is not text, and names it", () => {
    expect(() => listRuns([], [], [], { scope: 1 } as never)).toThrow("scope must be text.");
    expect(() => listRuns([], [], [], { status: 1 } as never)).toThrow("status must be text.");
    expect(() => listRuns([], [], [], { lead: 1 } as never)).toThrow("lead must be text.");
    expect(() => listRuns([], [], [], { projectPath: 1 } as never)).toThrow("projectPath must be text.");
    expect(() => listRuns([], [], [], { cursor: 1 } as never)).toThrow("cursor must be text.");
    expect(() => listRuns([], [], [], { outcome: [1] } as never)).toThrow("outcome must be text.");
  });

  it("carries no board posts, no events and no task list", () => {
    const entry = listRuns([liveRun(runId(1))], [], [leadSession()]).entries[0]!;

    expect(Object.keys(entry)).not.toContain("posts");
    expect(Object.keys(entry)).not.toContain("events");
    expect(Array.isArray(entry.tasks)).toBe(false);
    expect(entry.tasks).toEqual({ done: 0, total: 0 });
  });

  it("carries the run's own counts, and the team and project of its lead", () => {
    const run = liveRun(runId(1), {
      members: [
        { role: "writer", agentId: "term_a", title: "writer", task: "", state: "working", result: null, collected: false, doneRound: 0, readSeq: 0, nudges: 0, dispatchedAt: T2, dispatches: 0, inboxSeq: 0, retired: false, attentionTold: "", reminders: 0, roundOwed: 0 },
        { role: "checker", agentId: "term_b", title: "checker", task: "", state: "attention", result: null, collected: false, doneRound: 0, readSeq: 0, nudges: 0, dispatchedAt: T2, dispatches: 0, inboxSeq: 0, retired: false, attentionTold: "", reminders: 0, roundOwed: 0 },
        { role: "old", agentId: "term_c", title: "old", task: "", state: "failed", result: null, collected: false, doneRound: 0, readSeq: 0, nudges: 0, dispatchedAt: T2, dispatches: 0, inboxSeq: 0, retired: true, attentionTold: "", reminders: 0, roundOwed: 0 },
      ],
    });

    const entry = listRuns([run], [], [leadSession()]).entries[0]!;

    expect(entry.team).toBe("web");
    expect(entry.projectPath).toBe("/code/app");
    expect(entry.projectName).toBe("app");
    expect(entry.members).toEqual({ total: 2, working: 1, attention: 1, failed: 0 });
    expect(entry.status).toBe("active");
    expect(entry.archived).toBe(false);
  });
});
