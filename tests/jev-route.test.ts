import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import { createAskDecision } from "../src/worker/ask-decision";
import { duplicateOwner } from "../src/worker/board-owner";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createDecisionLog } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import type { GithubIssue } from "../src/worker/github";
import { IntakeService } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, intakeRoutingReceipt } from "../src/worker/intake-sweep";
import { createRouting } from "../src/worker/routing";
import { WorkItems } from "../src/worker/work-items";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";

const at = "2026-03-30T10:00:00.000Z";
const clock = () => at;
const now = () => Date.parse(at);
const projectId = "one";
const repository = "acme/app";
let root: string;
const issue = (number: number, title = "Broken support queue"): GithubIssue => ({ number, title, body: "details", state: "open",
  url: `https://github.com/${repository}/issues/${number}`, labels: ["factory", "bug"], author: "octocat", createdAt: at });
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "jev-route-"));
  const flows = join(root, ".conductor", "workstreams");
  await mkdir(flows, { recursive: true });
  await writeFile(join(flows, "support.flow.json"), JSON.stringify(FLOW_PRESETS.find(p => p.id === "support")!.flow));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { enabled: true, repository } },
    jev: { enabled: true, model: "jev-latest" } }));
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function setup() {
  const dir = join(root, "worker");
  const items = new WorkItems(dir);
  const events = new EventLog(dir);
  const writer = new FactoryWriter(items, events, clock);
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  const effects = createDecisionEffects();
  const log = createDecisionLog({ stateRoot: root, clock: now, writer, audit: writer, items, onChange: vi.fn(),
    transition: fn => items.withFlowLock(fn), reopenAtPoint: effects.reopenAtPoint,
    receipts: { pending: id => items.pendingDecisions(id), complete: (id, key) => items.completeDecision(id, key) } });
  const ask = vi.fn(async (q: JevQuestion): Promise<JevResult> => ({ kind: "answer", score: 0.9, choice: q.point === "route" ? "support/tri" : "#2" }));
  const askDecision = createAskDecision({ model: { ask }, resolvePoint, status: async () => ({ mode: "on" }),
    settings: () => settings, now, byDecisionId: log.byDecisionId, log: vi.fn() });
  const routing = createRouting({ items, writer, clock, project: async () => ({ ok: true, projectId, root }),
    readFlows: project => listWorkstreamFlows(project, async () => true), decisions: { effects, askDecision, record: log.record } });
  const create = (kind: "bug" | "chore" = "chore") => items.create({ kind, title: "Support", source: "manual", projectId }, at);
  const route = (id: string) => routing.routeIntake(id, projectId, "op");
  const remote = new Map([issue(1), issue(2, "Broken queue"), issue(3)].map(row => [row.number, row]));
  const closeDuplicate = vi.fn(async (number: number) => { remote.get(number)!.state = "closed"; });
  const addComment = vi.fn(async () => {});
  const store = new IntakeStore(dir);
  const intake = new IntakeService({ items, store, writer, clock, isPaused: async () => ({ ok: true, paused: false, since: null, resume: null }),
    resolveProject: async () => ({ projectId, projectName: "Acme", projectPath: root }), github: () => ({
      listIssues: async () => [remote.get(3)!], getIssue: async n => remote.get(n) ?? null,
      findIssuesByMarkers: async () => new Map(), ensureLabel: vi.fn(), addLabel: vi.fn(), createIssue: vi.fn(),
      listComments: async () => [], addComment, closeDuplicate,
    }) });
  const sweep = new IntakeSweep({ intake, items, writer, beforeRoute: routing.beforeRoute, receipt: intakeRoutingReceipt(routing) });
  async function claim() {
    for (const n of [1, 2]) {
      const row = remote.get(n)!;
      await items.create({ kind: "bug", title: row.title, source: "github", projectId,
        sourceRef: { kind: "github", id: String(n), url: row.url, label: "factory" } }, at);
    }
    const result = await sweep.run({ projectId });
    expect(result.errors).toEqual([]);
    const itemId = result.claimed[0].itemId;
    return { itemId, operationId: "owner", expectedRevision: (await items.routeSnapshot(itemId))!.revision };
  }
  return { ask, settings, log, items, events, create, route, routing, remote, closeDuplicate, addComment, sweep, store, claim,
    answer: duplicateOwner(items, intake, routing, writer, clock) };
}

it("runs rules first, then binds the unmatched answer and route audit to one durable receipt", async () => {
  const f = setup();
  await f.route((await f.create("bug")).id);
  expect(f.ask).not.toHaveBeenCalled();
  const { id } = await f.create();
  const receipt = await f.route(id);
  expect(receipt).toMatchObject({ decisionId: `route:${id}:0`, event: { data: { decisionId: `route:${id}:0` } }, acknowledged: true });
  expect(await f.items.get(id)).toMatchObject({ route: { source: "jev", score: 0.9, jev: { answer: "support/tri", score: 0.9, threshold: 0.85 } },
    visits: [{ workstream: "support", stage: "tri" }] });
  const restarted = setup();
  expect(await restarted.route(id)).toEqual(receipt);
  expect(restarted.ask).not.toHaveBeenCalled();
  expect(await restarted.log.read(projectId)).toMatchObject([{ outcome: "decided", effect: { kind: "route" } }]);
});

it("does not hold the work lock or apply a late answer after an owner pick", async () => {
  const f = setup();
  const { id } = await f.create();
  f.ask.mockImplementationOnce(async () => {
    const snapshot = (await f.items.routeSnapshot(id))!;
    await f.routing.routeOwner(id, { projectId, operationId: "picked", expectedRevision: snapshot.revision, expectedVisit: null,
      request: { mode: "pick-target", target: { workstream: "support", block: null } } });
    return { kind: "answer", choice: "support/tri", score: 1 };
  });
  await expect(f.route(id)).rejects.toMatchObject({ code: "not-routable" });
  expect(await f.log.read(projectId)).toEqual([]);
  expect(await f.items.pendingDecisions(projectId)).toEqual([]);
  expect((await f.items.get(id))?.visits).toHaveLength(1);
});

it.each(["unsure", "failure"])("keeps the route fallback for %s", async kind => {
  const f = setup();
  const { id } = await f.create();
  f.ask.mockResolvedValueOnce(kind === "failure" ? { kind: "none", reason: "timeout" } : { kind: "answer", score: 0.3, choice: "support/tri" });
  await f.route(id);
  expect(await f.items.get(id)).toMatchObject({ status: "needs", route: { source: "fallback", score: kind === "failure" ? null : 0.3 } });
});

it.each(["none", "unsure-none", "unavailable", "advise"])("continues intake for duplicate %s", async kind => {
  const f = setup();
  if (kind === "advise") f.settings.decisions.dupe = { mode: "advise" };
  else f.ask.mockResolvedValueOnce(kind === "unavailable" ? { kind: "none", reason: "timeout" }
    : { kind: "answer", choice: "none", score: kind === "none" ? 1 : 0.3 });
  const { itemId } = await f.claim();
  expect((await f.items.get(itemId))?.visits).toHaveLength(1);
  expect(f.closeDuplicate).not.toHaveBeenCalled();
});

it("finishes a low-score duplicate claim without applying a Jev action and releases on rejection", async () => {
  const f = setup();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "#2", score: 0.4 });
  const input = await f.claim();
  expect(await f.items.get(input.itemId)).toMatchObject({ status: "needs", flow: { awaiting: { kind: "held", code: "duplicate-suspected" } },
    route: { jev: { answer: "#2", score: 0.4 } }, duplicate: { candidates: ["#1", "#2"] } });
  expect(await f.log.read(projectId)).toMatchObject([{ outcome: "sent-to-you", effect: { kind: "none" } }]);
  expect(await f.store.listClaims(projectId)).toEqual([]);
  expect(await f.sweep.run({ projectId })).toMatchObject({ claimed: [], routed: 0 });
  await f.answer({ ...input, answer: "not-a-duplicate" });
  expect((await f.items.get(input.itemId))?.visits).toHaveLength(1);
  expect(f.closeDuplicate).not.toHaveBeenCalled();
});

it.each([false, true])("closes a non-first candidate only on owner confirmation, lost reply=%s", async lost => {
  const f = setup();
  const input = { ...await f.claim(), answer: "duplicate" as const, ofRef: "#2" };
  expect(f.addComment).not.toHaveBeenCalled();
  await expect(f.answer({ ...input, expectedRevision: 0 })).rejects.toThrow();
  await expect(f.answer({ ...input, ofRef: "#9" })).rejects.toThrow();
  f.remote.get(2)!.title = "Different problem";
  await expect(f.answer(input)).rejects.toThrow();
  expect(f.addComment).not.toHaveBeenCalled();
  f.remote.get(2)!.title = "Broken queue";
  if (lost) f.closeDuplicate.mockRejectedValueOnce(new Error("lost reply"));
  if (lost) await expect(f.answer(input)).rejects.toThrow("lost reply");
  else await expect(f.answer(input)).resolves.toEqual({ ok: true });
  expect(f.addComment).toHaveBeenCalledExactlyOnceWith(3, expect.stringContaining("Duplicate of #2"));
  expect(f.closeDuplicate).toHaveBeenCalledExactlyOnceWith(3);
  const restart = setup();
  if (lost) await expect(restart.answer(input)).rejects.toThrow("not confirmed");
  else await expect(restart.answer(input)).resolves.toEqual({ ok: true });
  expect(restart.addComment).not.toHaveBeenCalled();
  expect(restart.closeDuplicate).not.toHaveBeenCalled();
});
