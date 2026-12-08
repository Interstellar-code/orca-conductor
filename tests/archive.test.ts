import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRun, endRun, type Run } from "../src/shared/collab";
import { checkTeam } from "../src/shared/team";
import { Store, type LeadSession } from "../src/worker/store";

const T = "2026-12-01T00:00:00.000Z";

/** A closed run, as the store keeps it: ended, with an outcome the plugin derived. */
const closedRun = (id: string, endedAt: string): Run =>
  endRun(createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: `Run ${id}`, now: T }), { endReason: "lead-closed", now: endedAt });

/** A closed run written before F2: no end time, no outcome. */
const preF2Run = (id: string, updatedAt: string): Run => ({
  ...createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: `Run ${id}`, now: T }),
  status: "closed",
  updatedAt,
  endedAt: null,
  endReason: null,
  outcome: null,
  outcomeBy: null,
  derivedOutcome: null,
  outcomeNote: "",
});

/** A run id the store accepts: `R` and eight hex digits. */
const runId = (index: number): string => `R${index.toString(16).padStart(8, "0").toUpperCase()}`;

const lead = (path: string, projectName: string): LeadSession => {
  const checked = checkTeam({
    version: 1,
    name: "notes",
    mode: "team",
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    roles: [{ name: "writer", agent: "claude", model: "haiku", folders: [], instructions: "Writes notes.", surface: "terminal" }],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return {
    terminalId: "lead1",
    workspaceId: "w",
    path,
    projectId: null,
    projectName,
    source: { kind: "inline" },
    team: checked.team,
    mode: null,
    locked: null,
    roles: [],
    brief: null,
    agentSessionId: null,
    createdAt: T,
    endedAt: null,
  };
};

let root: string;
let store: Store;
const logged: string[] = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "oat-archive-"));
  logged.length = 0;
  store = new Store(join(root, ".data"), (message) => logged.push(message));
  await store.load();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("archiving ended runs", () => {
  it("moves only the closed runs past the newest 80, oldest by endedAt (falling back to updatedAt) first, and writes index.json", async () => {
    // 83 closed runs: 3 oldest go to the archive, newest 80 stay in runs/.
    const closed: Run[] = [];
    for (let index = 0; index < 82; index += 1) {
      const endedAt = new Date(Date.parse(T) + index * 60_000).toISOString();
      let run = closedRun(runId(index), endedAt);
      // Divergent updatedAt values so sorting by updatedAt alone would pick the wrong runs:
      // - runId(0) has the oldest endedAt (among F2 runs) but the newest updatedAt -> must still be archived.
      // - runId(81) has the newest endedAt but a very old updatedAt -> must stay in runs/.
      if (index === 0) run = { ...run, updatedAt: "2027-01-01T00:00:00.000Z" };
      if (index === 81) run = { ...run, updatedAt: "2025-01-01T00:00:00.000Z" };
      closed.push(run);
    }
    // A closed run written before F2 has no end time: it falls back to updatedAt and is oldest of all.
    closed.push(preF2Run(runId(900), "2026-01-01T00:00:00.000Z"));
    const active = createRun({ id: runId(999), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Active", now: T });
    for (const run of [...closed, active]) await store.create(run);

    await store.archiveEnded(T);

    // Exactly the 3 oldest by (endedAt ?? updatedAt) are archived: runId(900), runId(0), runId(1).
    expect(store.get(runId(900))).toBeUndefined();
    expect(store.get(runId(0))).toBeUndefined();
    expect(store.get(runId(1))).toBeUndefined();
    for (const archivedId of [runId(900), runId(0), runId(1)]) {
      expect(existsSync(join(root, ".data", "runs", `${archivedId}.json`))).toBe(false);
      expect(existsSync(join(root, ".data", "archive", `${archivedId}.json`))).toBe(true);
    }
    // The newest 80 closed runs (including runId(81) despite its old updatedAt) and the active run stay in runs/.
    expect(store.get(runId(2))).toBeDefined();
    expect(store.get(runId(81))).toBeDefined();
    expect(store.get(runId(999))!.status).toBe("active");
    expect(existsSync(join(root, ".data", "runs", `${runId(81)}.json`))).toBe(true);
    expect(readdirSync(join(root, ".data", "archive")).filter((name) => name.endsWith(".json") && name !== "index.json")).toHaveLength(3);

    // Persisted archive/index.json contains the exact archived rows.
    const persistedIndex = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { id: string; endedAt: string | null; outcome: string | null }[];
    expect(persistedIndex.map((row) => row.id).sort()).toEqual([runId(0), runId(1), runId(900)].sort());
    expect(persistedIndex.find((row) => row.id === runId(0))).toMatchObject({ id: runId(0), endedAt: T, outcome: "cancelled" });
    expect(persistedIndex.find((row) => row.id === runId(900))).toMatchObject({ id: runId(900), endedAt: null, outcome: null });
    expect(store.archivedRuns().map((row) => row.id)).toEqual([runId(1), runId(0), runId(900)]);
  });

  it("lists the archived runs newest first, and filters them by project", async () => {
    await store.setLead(lead("/repo/one", "one"));
    for (const [index, endedAt] of ["2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z", "2026-12-03T00:00:00.000Z"].entries()) {
      await store.create(closedRun(runId(index), endedAt));
    }
    await store.archiveEnded(T);
    // All three are inside the newest 80, so none is archived yet: archive them one by one.
    for (const index of [0, 1, 2]) await store.archiveRun(runId(index));

    const rows = store.archivedRuns();
    expect(rows.map((row) => row.id)).toEqual([runId(2), runId(1), runId(0)]);
    expect(rows[0]).toMatchObject({ id: runId(2), mode: "team", projectPath: "/repo/one", projectName: "one", outcome: "cancelled", endReason: "lead-closed", tasks: { done: 0, total: 0 } });
    expect(store.archivedRuns("/repo/one")).toHaveLength(3);
    expect(store.archivedRuns("/repo/other")).toEqual([]);
  });

  it("changes nothing when a run in the archive is mutated, and says so", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    const before = readFileSync(join(root, ".data", "archive", `${runId(1)}.json`), "utf8");

    const changed = await store.mutate(runId(1), (run) => ({ ...run, title: "Changed" }));

    expect(changed.title).toBe("Run R00000001");
    expect(readFileSync(join(root, ".data", "archive", `${runId(1)}.json`), "utf8")).toBe(before);
    expect(store.get(runId(1))).toBeUndefined();
    expect(logged.some((message) => message.includes("archived run"))).toBe(true);
  });

  it("refuses a malformed run id", async () => {
    const id = runId(1);
    await store.create(closedRun(id, T));
    // The file a traversal would reach: runs/<id>.json. Reading it as archived must still be refused.
    expect(existsSync(join(root, ".data", "runs", `${id}.json`))).toBe(true);
    await expect(store.readArchived(`../runs/${id}`)).resolves.toBeUndefined();
    await expect(store.readArchived("../../etc/passwd")).resolves.toBeUndefined();
    await expect(store.readArchived("Rnot-hex!")).resolves.toBeUndefined();
    await expect(store.readArchived("")).resolves.toBeUndefined();
  });

  it("deletes nothing from the archive", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    const archived = join(root, ".data", "archive", `${runId(1)}.json`);
    const before = readFileSync(archived, "utf8");

    await store.archiveEnded(T);
    await store.archiveEnded(T);
    await store.mutate(runId(1), (run) => ({ ...run, title: "Changed" })).catch(() => undefined);

    expect(existsSync(archived)).toBe(true);
    expect(readFileSync(archived, "utf8")).toBe(before);
  });

  it("never writes a run back into runs/ when a change is queued while it is archived", async () => {
    const id = runId(1);
    await store.create(closedRun(id, T));
    // The change is queued first: it applies, and the move takes the changed file with it.
    const change = store.mutate(id, (run) => ({ ...run, title: "Changed" }));
    const moved = store.archiveRun(id);
    await Promise.all([change, moved]);

    expect(existsSync(join(root, ".data", "runs", `${id}.json`))).toBe(false);
    expect(existsSync(join(root, ".data", "archive", `${id}.json`))).toBe(true);
    const archived = JSON.parse(readFileSync(join(root, ".data", "archive", `${id}.json`), "utf8")) as Run;
    expect(archived.title).toBe("Changed");
  });

  it("drops a change queued while the run is being archived, and never writes it back", async () => {
    const id = runId(3);
    await store.create(closedRun(id, T));
    logged.length = 0;

    // The move is queued first: the change lands while the run is on its way to the archive.
    const moved = store.archiveRun(id);
    const change = store.mutate(id, (run) => ({ ...run, title: "Changed" }));
    const [, after] = await Promise.all([moved, change]);

    expect(existsSync(join(root, ".data", "runs", `${id}.json`))).toBe(false);
    const archived = JSON.parse(readFileSync(join(root, ".data", "archive", `${id}.json`), "utf8")) as Run;
    expect(archived.title).toBe(`Run ${id}`);
    expect(after.title).toBe(`Run ${id}`);
    expect(logged.some((message) => message.includes("archived run"))).toBe(true);
  });

  it("keeps a change that lands before the move, and drops the one that lands after", async () => {
    const before = runId(1);
    const after = runId(2);
    await store.create(closedRun(before, T));
    await store.create(closedRun(after, T));

    // The change is queued first: it applies, and the archived file holds it.
    await store.mutate(before, (run) => ({ ...run, title: "Changed" }));
    await store.archiveRun(before);
    const moved = JSON.parse(readFileSync(join(root, ".data", "archive", `${before}.json`), "utf8")) as Run;
    expect(moved.title).toBe("Changed");

    // The run is archived first: the later change is dropped with a log line.
    await store.archiveRun(after);
    logged.length = 0;
    const dropped = await store.mutate(after, (run) => ({ ...run, title: "Changed" }));
    expect(dropped.title).toBe(`Run ${after}`);
    expect(logged.some((message) => message.includes("archived run"))).toBe(true);
    const untouched = JSON.parse(readFileSync(join(root, ".data", "archive", `${after}.json`), "utf8")) as Run;
    expect(untouched.title).toBe(`Run ${after}`);
  });
});

describe("the archive index", () => {
  it("repairs an archived file with no index row at load", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    // A crash between the move and the index write: the file is there, its row is not.
    writeFileSync(join(root, ".data", "archive", "index.json"), "[]\n");

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns().map((row) => row.id)).toEqual([runId(1)]);
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { id: string }[];
    expect(index.map((row) => row.id)).toEqual([runId(1)]);
  });

  it("repairs an index row with no archived file at load", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify([{ id: runId(2), title: "Ghost", mode: "team", projectPath: "", projectName: "", createdAt: T, endedAt: T, endReason: "lead-closed", outcome: "done", tasks: { done: 1, total: 1 } }], null, 2)}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns().map((row) => row.id)).toEqual([runId(1)]);
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { id: string }[];
    expect(index.map((row) => row.id)).toEqual([runId(1)]);
  });

  it("rebuilds the index when the file cannot be read", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    writeFileSync(join(root, ".data", "archive", "index.json"), "not json\n");

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns().map((row) => row.id)).toEqual([runId(1)]);
  });
});
