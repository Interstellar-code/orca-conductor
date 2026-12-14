import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as atomic from "../src/worker/atomic-write";
import { EventLog } from "../src/worker/event-log";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { IntakeStore } from "../src/worker/intake-store";
import { WorkItems, type FlowLease } from "../src/worker/work-items";
import { workstreamDeleteKey } from "../src/worker/work-lock";
import { WorkstreamDeletes } from "../src/worker/workstream-delete";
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
  it("distinguishes confirmed queues from route preferences and excludes terminal and unrelated items", () => {
    const next = { ...old, blocks: old.blocks.filter(b => b.id !== "qa"), links: [] };
    const target = { workstream: "support", block: "qa" };
    const items = [item("1"), item("2", { flow: state("qa", true) }),
      item("3", { status: "waiting", flow: null, goesTo: null, visits: [] }),
      item("4", { projectId: "other" }), item("5", { projectId: null }), item("6", { projectId: null, projectPath: null }),
      item("7", { status: "ended" }), item("8", { status: "waiting", flow: null, goesTo: target, visits: [] }),
      item("9", { flow: state("already-missing") })];
    const queued = new Map([["3", target]]);
    const result = planSave(project, "support", old, next, items, queued);
    expect(result.items.map(x => [x.itemId, x.effect, x.liveRunId, x.takenOver])).toEqual([
      ["1", "returns-to-inbox", "run", undefined], ["2", "returns-to-inbox", "run", true],
      ["3", "returns-to-inbox", null, undefined], ["5", "returns-to-inbox", "run", undefined],
    ]);
    const beforeTakeover = [items[0], { ...items[1], flow: state("qa") }, ...items.slice(2)];
    expect(planSave(project, "support", old, next, beforeTakeover, queued).token).not.toBe(result.token);
    expect(planSave(project, "support", old, next, [...items].reverse(), queued).token).toBe(result.token);
    expect(planSave(project, "support", old, next, items.slice(1), queued).token).not.toBe(result.token);
    const revisited = { ...items[0], visits: [
      { ...items[0].visits[0], leftAt: "then" }, { ...items[0].visits[0], at: "later" },
    ] };
    expect(planSave(project, "support", old, next, [revisited, ...items.slice(1)], queued).token).not.toBe(result.token);
  });

  it("ignores rename and layout but reports changed team configuration and links", () => {
    const queued = new Map();
    expect(planSave(project, "support", old, { ...old, name: "New", blocks: old.blocks.map(b => ({ ...b, x: b.x + 1 })) }, [item("1")], queued).items).toEqual([]);
    const next = { ...old, links: [{ ...old.links[0], to: "other/done" }] };
    expect(planSave(project, "support", old, next, [item("1"), item("2", { flow: state("qa", true) })], queued).items.map(row => row.effect))
      .toEqual(["edited-block", "taken-over"]);
    const gate: Flow = { ...old, blocks: old.blocks.map(b => b.id === "qa" ? {
      id: b.id, kind: "gate", title: b.title, x: b.x, y: b.y, who: "owner", timeoutHours: 24,
    } : b) };
    const changed: Flow = { ...gate, blocks: gate.blocks.map(b => b.kind === "gate" ? { ...b, timeoutHours: 48 } : b) };
    expect(planSave(project, "support", gate, changed, [item("1")], queued).items[0].effect).toBe("edited-block");
  });

  it("distinguishes deletion resets from queued and active returns and lists dangling references", () => {
    const sibling: Flow = { ...old, name: "Development", links: [{ id: "cross", from: "qa", to: "support/qa", on: "next" }] };
    const rules = [{ id: "bug", when: { kinds: ["bug" as const] }, goesTo: { workstream: "support", block: null } }];
    const items = [item("1"), item("2", { flow: null, status: "waiting", goesTo: { workstream: "support", block: "qa" }, visits: [] }),
      item("3", { flow: { ...state("qa"), workstream: null, block: null }, status: "needs", goesTo: { workstream: "support", block: null }, visits: [] }),
      item("4", { flow: state("qa", true) })];
    const result = planDelete(project, "support", old, items, new Map([["2", { workstream: "support", block: "qa" }]]), rules, [{ id: "development", flow: sibling }]);
    expect(result.items.map(x => [x.itemId, x.effect])).toEqual([["1", "returns-to-inbox"], ["2", "returns-to-inbox"], ["3", "goes-to-resets"], ["4", "returns-to-inbox"]]);
    expect(result.items[3]).toMatchObject({ takenOver: true, liveRunId: "run" });
    expect(result.rules).toEqual([{ ruleId: "bug", effect: "left-pointing-here" }]);
    expect(result.crossLinks).toEqual([{ workstream: "development", workstreamName: "Development", blockId: "qa", blockTitle: "QA", linkId: "cross", effect: "left-dangling" }]);
    expect(sibling.links[0].to).toBe("support/qa");
  });
});

it.each([1, 2, 3, 4, 5])("retries the persisted delete after effect %i but before its checkpoint", async (failure) => {
  const namespace = await mkdtemp(join(tmpdir(), "workstream-delete-"));
  try {
    const projectPath = join(namespace, "project");
    const dir = join(projectPath, ".conductor", "workstreams");
    await mkdir(dir, { recursive: true });
    const target = join(dir, "support.flow.json");
    const original = JSON.stringify(old, null, 2) + "\n";
    await writeFile(target, original);
    const items = new WorkItems(namespace);
    const at = "2026-12-08T17:00:00Z";
    const active = await items.create({ title: "Active stage", kind: "bug", source: "manual", projectId: project.projectId, projectPath }, at);
    const workspacePath = join(namespace, "worktree");
    const live = await items.setFlowState(active.id, { ...state("qa"), takenOver: { at, worktreePath: workspacePath } }, "needs", at, {
      expectedRevision: 0, openVisit: { workstream: "support", stage: "qa", runId: "run", note: "" },
    });
    const unrelated = await items.create({ title: "Unrelated stage", kind: "bug", source: "manual", projectId: "other", projectPath }, at);
    const events = new EventLog(namespace);
    const write = atomic.writeAtomic;
    const checkpoint = vi.spyOn(atomic, "writeAtomic").mockImplementation(async (file, body, ...args) => {
      if (file.endsWith("/journal.json") && JSON.parse(body).step === failure) throw new Error("Interrupted before checkpoint");
      return write(file, body, ...args);
    });
    const request = { ...project, projectPath, id: "support", operationId: randomUUID(), at,
      original, expect: `sha256:${"1".repeat(64)}`, impact: planDelete({ ...project, projectPath }, "support", old, [live, unrelated], new Map(), [], []) };
    const run = <T>(task: (lease: FlowLease) => Promise<T>) =>
      items.withFlowLock(async (_save, lease) => {
        if (!lease) throw new Error("Expected namespace lease");
        return task(lease);
      });
    const first = new WorkstreamDeletes(namespace, undefined, items, events);
    try {
      await expect(run(lease => first.start(lease, request))).rejects.toThrow(`stopped at step ${failure}`);
    } finally {
      checkpoint.mockRestore();
    }
    if (failure < 5) expect(await readFile(target, "utf8")).toBe(original);
    await expect(items.setStatus(active.id, "needs", at)).rejects.toThrow("Retry pending workstream deletion");
    await expect(items.setStatus(unrelated.id, "needs", at)).resolves.toMatchObject({ status: "needs" });
    await expect(events.append({ kind: "you", action: "settings-changed", actor: "user", projectId: "other", text: "Unrelated write" }, at))
      .resolves.toMatchObject({ projectId: "other" });
    const replay = new WorkstreamDeletes(namespace, undefined, items, new EventLog(namespace));
    if (failure === 3) {
      const operation = workstreamDeleteKey([project.projectId, request.operationId]);
      const journal = join(namespace, "workstream-deletes", operation, "journal.json");
      const saved = await readFile(journal, "utf8");
      const marker = join(namespace, "workstream-deletes", operation, "pending", workstreamDeleteKey(["item", active.id]));
      await rm(marker);
      await mkdir(marker);
      await writeFile(journal, "{");
      await expect(run(lease => replay.replay(lease, async () => projectPath)))
        .rejects.toThrow(`Cannot read workstream deletion journal ${operation}`);
      await expect(items.setStatus(active.id, "needs", at)).rejects.toThrow(operation);
      await expect(items.setStatus(unrelated.id, "open", at)).resolves.toMatchObject({ status: "open" });
      const approval = new ApprovalJournal(namespace);
      await expect(approval.transact(async tx => {
        await tx.prepare("unrelated", { actionId: "unrelated" });
        return tx.commit("unrelated", null);
      })).resolves.toMatchObject({ sequence: 1 });
      await expect(new IntakeStore(namespace).bindRequest(
        { projectId: "other", projectPath, projectName: "Other" }, "unrelated",
        { title: "Unrelated intake", kind: "bug", details: "", goesTo: null, openIssue: false }, null, at,
      )).resolves.toBeDefined();
      await items.setStatus(unrelated.id, "needs", at);
      await writeFile(journal, saved);
      await run(lease => replay.replay(lease, async () => projectPath));
    } else await run(lease => replay.start(lease, request));
    await expect(readFile(target, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    const result = await run(lease => replay.retry(lease, request));
    if (!result) throw new Error("Expected the completed delete receipt");
    expect(await readFile(result.keptAt, "utf8")).toBe(original);
    const { events: audit } = await events.scan({ limit: 10, budget: 10, include: () => true });
    expect(audit.filter(event => event.projectId === project.projectId).map(event => event.action)).toEqual(["returned-to-inbox", "settings-changed"]);
    expect(await items.get(active.id)).toMatchObject({ status: "open", flow: null, workspacePath, visits: [{ runId: "run", leftAt: at }] });
    expect(await items.get(unrelated.id)).toEqual({ ...unrelated, status: "needs" });
    await expect(items.setStatus(active.id, "needs", at)).resolves.toMatchObject({ status: "needs" });
  } finally {
    await rm(namespace, { recursive: true, force: true });
  }
});
