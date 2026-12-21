import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRun, endRun, type Run, type RunMember } from "../src/shared/collab";
import { checkTeam } from "../src/shared/team";
import { archiveFactoryRuns } from "../src/worker/main";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { createEvidenceStore } from "../src/worker/evidence";
import { mkdir, rmdir, writeFile } from "node:fs/promises";
import type { AppliedReceipt } from "../src/shared/decision-log";
import { createDecisionLog } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";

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
  it.each(["event", "log"] as const)("fences both archive paths until an independent %s publication failure recovers after restart", async failure => {
    const id = runId(900);
    const projectId = "project";
    const receipt: AppliedReceipt = {
      projectId, decisionId: "unpublished", itemId: null, runId: id, taskId: null, check: null, resolutionGeneration: null,
      point: "exit", pointLabel: "Stage exit", question: "Can the stage proceed?", answer: "pass", answerText: "Pass",
      score: 0.9, note: null, outcome: "decided", revision: 1, commitSequence: 1, at: T, latencyMs: 42,
      effect: { kind: "exit", visitId: T, afterId: "next", revision: 1, startedRunId: null,
        before: { workstream: "development", block: "qa", stageRunId: id } },
    };
    const now = "2026-12-03T00:00:00.000Z";
    const workItems = new WorkItems(store.dir, { stateRoot: root });
    const events = new EventLog(store.dir, { stateRoot: root });
    const writer = new FactoryWriter(workItems, events, () => now);
    const logFile = join(root, "decisions", `${createHash("sha256").update(projectId).digest("hex")}.json`);
    const open = (runStore: Store, interrupt: boolean) => createDecisionLog({
      stateRoot: root, clock: () => Date.parse(now), projects: async () => [projectId], store: runStore, runStore, onChange: () => {},
      writer: { async recordOnce(...args) {
        if (interrupt && failure === "event") throw new Error("event write failed");
        const saved = await writer.recordOnce(...args);
        if (interrupt && failure === "log") await mkdir(logFile, { recursive: true });
        return saved;
      } },
    });
    const log = open(store, true);
    await store.create({ ...closedRun(id, T), projectId, decisionReceipts: [receipt] });
    for (let index = 1; index <= 81; index++) {
      await store.create({ ...closedRun(runId(index), "2026-12-02T00:00:00.000Z"), leadAgentId: "other" });
    }
    await expect(log.resume(projectId)).rejects.toThrow();
    expect((await events.list({ scope: { projectId } })).events).toHaveLength(failure === "log" ? 1 : 0);
    await store.archiveEnded(now);
    expect(store.archivedRuns().map(row => row.id)).not.toContain(id);
    await expect(store.archiveRun(id)).rejects.toThrow();

    const fresh = new Store(store.dir);
    await fresh.load();
    const restarted = open(fresh, false);
    await expect(fresh.archiveRun(id)).rejects.toThrow();
    if (failure === "log") await rmdir(logFile);
    await restarted.resume(projectId);
    await restarted.resume(projectId);
    expect(await restarted.read(projectId)).toEqual([expect.objectContaining({ id: "unpublished" })]);
    expect((await events.list({ scope: { projectId } })).events).toEqual([
      expect.objectContaining({ action: "jev-decided", data: expect.objectContaining({ decisionId: "unpublished" }) }),
    ]);
    await fresh.archiveRun(id);
    expect(await fresh.readArchived(id)).toMatchObject({ id });
    expect(fresh.get(id)).toBeUndefined();
  });

  it("serializes an item-bound handoff before Stop and rejects a handoff after Stop", async () => {
    const id = runId(901);
    await store.setLead({ ...lead(root, "Race"), projectId: "repo" });
    await store.create({ ...createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Race", now: T }),
      leadCreatedAt: T, itemId: "W00000001" });
    const binding = { runId: id, runCreatedAt: T, leadId: "lead1", leadCreatedAt: T, leadSessionId: null,
      projectId: "repo", workspaceId: "w", worktreePath: root };
    const items = new WorkItems(store.dir, { stateRoot: root });
    let started!: () => void;
    let proceed!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { proceed = resolve; });
    const calls: string[] = [];
    const handoff = items.withFlowLock(async () => store.withActiveRun(id, async () => {
      started();
      await gate;
      calls.push("host");
    }));
    await entered;
    const stop = store.claimStop(binding, "stop", T, () => []);
    proceed();
    await Promise.all([handoff, stop]);
    expect(store.get(id)?.stop?.operationId).toBe("stop");
    await expect(items.withFlowLock(async () => store.withActiveRun(id, async () => { calls.push("host"); })))
      .rejects.toThrow("no longer active");
    expect(calls).toEqual(["host"]);
  });

  it("excludes unfinished Stop from both archive paths until cleanup completes", async () => {
    const id = runId(900);
    await store.setLead({ ...lead(root, "Archive"), projectId: "repo" });
    await store.create({ ...createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Stop", now: T }),
      leadCreatedAt: T });
    const binding = { runId: id, runCreatedAt: T, leadId: "lead1", leadCreatedAt: T, leadSessionId: null,
      projectId: "repo", workspaceId: "w", worktreePath: root };
    await store.claimStop(binding, "stop", T, () => []);
    await store.mutate(id, (run) => ({ ...endRun(run, { endReason: "stopped", now: T }), stop: { ...run.stop!, phase: "lead-ended" } }),
      { stopOperationId: "stop" });
    for (let index = 1; index <= 81; index++) await store.create({ ...closedRun(runId(index), "2026-12-02T00:00:00.000Z"), leadAgentId: "other" });
    await store.archiveEnded(T);
    expect(store.archivedRuns()).toHaveLength(1);
    expect(store.archivedRuns()[0]?.id).not.toBe(id);
    await expect(store.archiveRun(id)).rejects.toThrow("pending Stop cleanup");
    await store.mutate(id, (run) => ({ ...run, stop: { ...run.stop!, phase: "complete" } }), { stopOperationId: "stop" });
    await store.archiveEnded(T);
    const fresh = new Store(store.dir);
    await fresh.load();
    expect(fresh.archivedRuns().find((row) => row.id === id)).toMatchObject({ endReason: "stopped" });
    expect(await fresh.readArchived(id)).toMatchObject({ stop: { phase: "complete" } });
  });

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
    const persistedIndex = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { version: number; rows: { id: string; endedAt: string | null; outcome: string | null }[] };
    expect(persistedIndex.version).toBe(2);
    expect(persistedIndex.rows.map((row) => row.id).sort()).toEqual([runId(0), runId(1), runId(900)].sort());
    expect(persistedIndex.rows.find((row) => row.id === runId(0))).toMatchObject({ id: runId(0), endedAt: T, outcome: "cancelled" });
    expect(persistedIndex.rows.find((row) => row.id === runId(900))).toMatchObject({ id: runId(900), endedAt: null, outcome: null });
    expect(store.archivedRuns().map((row) => row.id)).toEqual([runId(1), runId(0), runId(900)]);
  });

  it("counts the 80 without closed runs of open items, then archives the linked run after shipping", async () => {
    const items = new WorkItems(store.dir);
    const item = await items.create({ title: "Keep my evidence", kind: "bug", source: "manual", projectId: "repo" }, T);
    const linked = { ...closedRun(runId(0), T), itemId: item.id };
    await store.create(linked);
    for (let index = 1; index < 82; index++) {
      await store.create(closedRun(runId(index), new Date(Date.parse(T) + index * 1_000).toISOString()));
    }

    await archiveFactoryRuns(store, items, T);
    expect(store.get(linked.id)).toBeDefined();
    expect(store.allRuns()).toHaveLength(81);
    expect(store.archivedRuns().map(({ id }) => id)).toEqual([runId(1)]);

    await items.setStatus(item.id, "shipped", T);
    await archiveFactoryRuns(store, items, T);
    expect(store.get(linked.id)).toBeUndefined();
    expect(store.archivedRuns().map(({ id }) => id)).toEqual([runId(1), linked.id]);
    expect(store.allRuns()).toHaveLength(80);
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
    expect(rows[0]).toMatchObject({ id: runId(2), mode: "team", status: "closed", leadAgentId: "lead1", team: "notes", projectPath: "/repo/one", projectName: "one", outcome: "cancelled", outcomeBy: "plugin", endReason: "lead-closed", tasks: { done: 0, total: 0 }, members: { total: 0, working: 0, attention: 0, failed: 0 } });
    expect(store.archivedRuns("/repo/one")).toHaveLength(3);
    expect(store.archivedRuns("/repo/other")).toEqual([]);
  });

  it("loads both a legacy archive row and a taken-over run from a restarted store", async () => {
    const legacy = preF2Run(runId(1), T);
    const id = runId(2);
    const takenOver = endRun(createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Interrupted", now: T }), { endReason: "taken-over", now: T });
    await store.create(legacy);
    await store.create(takenOver);
    await store.archiveRun(legacy.id);
    await store.archiveRun(id);
    const restarted = new Store(store.dir);
    await restarted.load();
    expect(restarted.archivedRuns()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: legacy.id, endReason: null, outcome: null }),
      expect.objectContaining({ id, endReason: "taken-over", outcome: "cancelled" }),
    ]));
    expect(await restarted.readArchived(id)).toMatchObject({ endReason: "taken-over" });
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

  it("archiving and mutation delete nothing from the archive", async () => {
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

  it("removes only archived runs and repairs the index", async () => {
    const id = runId(42);
    await store.create(closedRun(id, T));
    await expect(store.removeArchived(id)).rejects.toThrow();
    await expect(store.removeArchived("../index")).rejects.toThrow();
    await store.archiveRun(id);
    const changed: (string | null)[] = [];
    store.onChange = (run) => changed.push(run);
    await store.removeArchived(id);
    expect(existsSync(join(store.dir, "archive", `${id}.json`))).toBe(false);
    expect(store.archivedRuns()).toEqual([]);
    expect(changed).toEqual([id]);
    const reopened = new Store(store.dir);
    await reopened.load();
    expect(reopened.archivedRuns()).toEqual([]);
  });

  it("keeps the archived record on evidence failure and retries just that run even with keep", async () => {
    const id = runId(42), adjacent = runId(43);
    const evidence = createEvidenceStore({ root: store.dir, clock: () => new Date(T), log: message => logged.push(message) });
    await store.create(closedRun(id, T));
    await store.archiveRun(id);
    const folder = (run: string) => join(store.dir, "evidence", run);
    await mkdir(folder(adjacent), { recursive: true });
    await writeFile(folder(id), "unsafe");
    store.removeEvidence = evidence.removeRun;
    await expect(store.removeArchived(id)).rejects.toThrow("Unsafe evidence directory");
    expect(await store.readArchived(id)).toMatchObject({ id });
    rmSync(folder(id));
    await mkdir(folder(id));
    await store.removeArchived(id);
    expect(await store.readArchived(id)).toBeUndefined();
    expect(existsSync(folder(id))).toBe(false);
    expect(existsSync(folder(adjacent))).toBe(true);
  });

  it("serializes an archive move followed by retention removal", async () => {
    const id = runId(44);
    await store.create(closedRun(id, T));
    await Promise.all([store.archiveRun(id), store.removeArchived(id)]);
    expect(existsSync(join(store.dir, "runs", `${id}.json`))).toBe(false);
    expect(existsSync(join(store.dir, "archive", `${id}.json`))).toBe(false);
    expect(store.archivedRuns().some((row) => row.id === id)).toBe(false);
  });

  it("preserves the index when unlink fails", async () => {
    const id = runId(43);
    await store.create(closedRun(id, T));
    await store.archiveRun(id);
    rmSync(join(store.dir, "archive", `${id}.json`));
    await expect(store.removeArchived(id)).rejects.toThrow();
    expect(store.archivedRuns().map((row) => row.id)).toEqual([id]);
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
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify({ version: 2, rows: [] })}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns().map((row) => row.id)).toEqual([runId(1)]);
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { version: number; rows: { id: string }[] };
    expect(index.version).toBe(2);
    expect(index.rows.map((row) => row.id)).toEqual([runId(1)]);
  });

  it("repairs an index row with no archived file at load", async () => {
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify({ version: 2, rows: [{ id: runId(2), title: "Ghost", mode: "team", status: "closed", leadAgentId: "lead1", team: null, projectPath: null, projectName: null, createdAt: T, updatedAt: T, endedAt: T, endReason: "lead-closed", outcome: "done", outcomeBy: "plugin", tasks: { done: 1, total: 1 }, members: { total: 0, working: 0, attention: 0, failed: 0 } }] }, null, 2)}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns().map((row) => row.id)).toEqual([runId(1)]);
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { version: number; rows: { id: string }[] };
    expect(index.version).toBe(2);
    expect(index.rows.map((row) => row.id)).toEqual([runId(1)]);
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

/** A member as the store keeps it, in the state a case needs. */
const member = (agentId: string, state: RunMember["state"], retired = false): RunMember => ({
  role: agentId, agentId, title: agentId, task: "", state, result: null, collected: false, doneRound: 0, readSeq: 0, nudges: 0,
  dispatchedAt: T, dispatches: 0, inboxSeq: 0, retired, attentionTold: "", reminders: 0, roundOwed: 0,
});

describe("the widened archive rows", () => {
  it("writes lead, team, outcomeBy and member counts when it archives a run", async () => {
    await store.setLead({ ...lead("/repo/one", "one"), source: { kind: "file", file: ".conductor/teams/notes.team.json" } });
    const run = {
      ...closedRun(runId(1), T),
    members: [member("term_a", "working"), member("term_b", "failed"), member("term_c", "done", true)],
    };
    await store.create(run);

    await store.archiveRun(run.id);

    const row = store.archivedRuns()[0]!;
    expect(row).toMatchObject({
      id: run.id,
      status: "closed",
      leadAgentId: "lead1",
      team: "notes",
      projectPath: "/repo/one",
      projectName: "one",
      outcomeBy: "plugin",
      members: { total: 2, working: 1, attention: 0, failed: 1 },
    });
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { rows: { members: unknown }[] };
    expect(index.rows[0]).toMatchObject({ members: { total: 2, working: 1, attention: 0, failed: 1 } });
  });

  it("takes an archived row's projectPath from its lead's path", async () => {
    await store.setLead(lead("/repo/checkout", "checkout"));
    await store.create(closedRun(runId(1), T));

    await store.archiveRun(runId(1));

    expect(store.archivedRuns()[0]!.projectPath).toBe("/repo/checkout");
  });

  it("calls onChange with the run's id once the run has left memory", async () => {
    await store.create(closedRun(runId(1), T));
    const seen: { id: string | null; stillThere: boolean }[] = [];
    store.onChange = (id) => seen.push({ id, stillThere: store.get(runId(1)) !== undefined });

    await store.archiveRun(runId(1));

    expect(seen).toContainEqual({ id: runId(1), stillThere: false });
  });

  it("rebuilds an F2-era index (a bare array) into widened rows marked version 2", async () => {
    await store.setLead(lead("/repo/one", "one"));
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    // F2 wrote the rows as a bare array, without status, lead, team, outcomeBy, updatedAt or members.
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify([{ id: runId(1), title: `Run ${runId(1)}`, mode: "team", projectPath: "", projectName: "", createdAt: T, endedAt: T, endReason: "lead-closed", outcome: "cancelled", tasks: { done: 0, total: 0 } }], null, 2)}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    const row = reopened.archivedRuns()[0]!;
    expect(row).toMatchObject({ id: runId(1), status: "closed", leadAgentId: "lead1", team: "notes", projectPath: "/repo/one", projectName: "one", outcomeBy: "plugin", members: { total: 0, working: 0, attention: 0, failed: 0 } });
    const index = JSON.parse(readFileSync(join(root, ".data", "archive", "index.json"), "utf8")) as { version: number; rows: unknown[] };
    expect(index.version).toBe(2);
    expect(index.rows).toHaveLength(1);
  });

  it("rebuilds an index whose rows lack F3's fields, then writes version 2", async () => {
    await store.setLead(lead("/repo/one", "one"));
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify({ version: 2, rows: [{ id: runId(1), title: "Old", mode: "team", projectPath: "", projectName: "", createdAt: T, endedAt: T, endReason: "lead-closed", outcome: "cancelled", tasks: { done: 0, total: 0 } }] }, null, 2)}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns()[0]).toMatchObject({ id: runId(1), projectPath: "/repo/one", team: "notes" });
  });

  it("backfills archive search fields without replacing existing index display fields", async () => {
    const run = { ...closedRun(runId(1), T), itemId: "I1", workstream: "flow", block: "review", workstreamName: "Flow", blockTitle: "Review", outcomeNote: "Finished work" };
    await store.create(run);
    await store.archiveRun(run.id);
    const path = join(root, ".data", "archive", "index.json");
    const index = JSON.parse(readFileSync(path, "utf8"));
    delete index.rows[0].archiveSummary;
    index.rows[0].title = "Saved title";
    writeFileSync(path, JSON.stringify(index));
    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();
    expect(reopened.archivedRuns()[0]).toMatchObject({ title: "Saved title", archiveSummary: { itemId: "I1", workstream: "flow", block: "review", workstreamName: "Flow", blockTitle: "Review", notes: "Finished work" } });
  });

  it("does not rebuild a version 2 index: it keeps the rows on disk", async () => {
    await store.setLead(lead("/repo/one", "one"));
    await store.create(closedRun(runId(1), T));
    await store.archiveRun(runId(1));
    // A row that differs from the archived file: a rebuild would take the file's title instead.
    const saved = store.archivedRuns()[0]!;
    writeFileSync(join(root, ".data", "archive", "index.json"), `${JSON.stringify({ version: 2, rows: [{ ...saved, title: "From the index" }] }, null, 2)}\n`);

    const reopened = new Store(join(root, ".data"), (message) => logged.push(message));
    await reopened.load();

    expect(reopened.archivedRuns()[0]!.title).toBe("From the index");
  });

  it("returns the widened rows from archivedRuns(), with their member counts", async () => {
    await store.setLead(lead("/repo/one", "one"));
    const run = { ...closedRun(runId(1), T), members: [member("term_a", "attention")] };
    await store.create(run);

    await store.archiveRun(run.id);

    expect(store.archivedRuns()[0]).toMatchObject({ status: "closed", leadAgentId: "lead1", team: "notes", outcomeBy: "plugin", members: { total: 1, working: 0, attention: 1, failed: 0 } });
  });
});
