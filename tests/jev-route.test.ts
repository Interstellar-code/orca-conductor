import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import { createAskDecision } from "../src/worker/ask-decision";
import { createBoardInboxApprovalsReads } from "../src/worker/board-inbox-approvals-api";
import { duplicateOwner } from "../src/worker/board-owner";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createDecisionLog } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { GithubError, type GithubIssue } from "../src/worker/github";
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
  const log = createDecisionLog({ stateRoot: root, clock: now, writer, audit: writer, items, onChange: vi.fn(), projects: async () => [projectId],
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
  const getIssue = vi.fn(async (n: number) => remote.get(n) ?? null);
  const store = new IntakeStore(dir);
  const intake = new IntakeService({ items, store, writer, clock, isPaused: async () => ({ ok: true, paused: false, since: null, resume: null }),
    resolveProject: async () => ({ projectId, projectName: "Acme", projectPath: root }), github: () => ({
      listIssues: async () => [remote.get(3)!], getIssue,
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
  return { ask, settings, log, items, events, create, route, routing, remote, closeDuplicate, addComment, getIssue, sweep, store, claim,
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

it.each(["decide", "advise"] as const)("keeps a low %s recommendation as context, not authority, on an owner pick", async mode => {
  const f = setup();
  f.settings.decisions.route = { mode };
  const { id } = await f.create();
  f.ask.mockResolvedValueOnce({ kind: "answer", score: 0.71, choice: "support/tri" });
  await f.route(id);
  const [record] = await f.log.read(projectId);
  expect(record).toMatchObject({ outcome: mode === "decide" ? "sent-to-you" : "advice", effect: { kind: "none" } });
  const snapshot = (await f.items.routeSnapshot(id))!;
  const pick = { projectId, operationId: "pick", expectedRevision: snapshot.revision, expectedVisit: snapshot.visit,
    request: { mode: "pick-target", target: { workstream: "support", block: null }, requireResolved: true } } as const;
  await expect(f.routing.routeOwner(id, { ...pick, expectedRevision: snapshot.revision - 1 })).rejects.toMatchObject({ code: "stale-item" });
  const receipt = await f.routing.routeOwner(id, pick);
  expect(receipt.event).toMatchObject({ actor: "user", action: "routed", data: null });
  expect(receipt).not.toHaveProperty("decisionId");
  expect(f.ask).toHaveBeenCalledOnce();

  const restarted = setup();
  const route = { source: "owner", score: null, jev: { answer: "support/tri", score: 0.71, threshold: 0.85 } };
  const item = await restarted.items.get(id);
  expect(item?.route).toEqual(route);
  expect(item?.visits).toMatchObject([{ workstream: "support", stage: "in" }]);
  const api = createBoardInboxApprovalsReads({
    items: restarted.items, approvals: { context: async () => ({ scope: { projectId, allProjects: false } }) } as never,
    settings: vi.fn(), project: vi.fn(), runReason: vi.fn(),
  });
  expect((await api.boardInboxItems({ projectId })).rows).toMatchObject([{ itemId: id, route }]);
  expect(await restarted.log.read(projectId)).toEqual([record]);
  expect(await restarted.log.undo({ decisionId: record.id, expectedRevision: record.revision, operationId: "undo" }, projectId))
    .toMatchObject({ kind: "not-undoable" });
  expect((await restarted.items.get(id))?.visits).toEqual(item?.visits);
});

it.each(["stale", "duplicate", "unrelated", "blank", "threshold", "above", "not-waiting", "rule"])(
  "does not attach a recommendation to an unrelated owner action: %s", async kind => {
    const f = setup();
    const { id } = await f.create();
    f.ask.mockResolvedValueOnce({ kind: "answer", choice: "support/tri", score: 0.71 });
    await f.route(id);
    const { item, revision } = (await f.items.routeSnapshot(id))!;
    const prior = item.route!;
    const score = kind === "threshold" ? 0.85 : kind === "above" ? 0.9 : 0.71;
    const decisionId = kind === "stale" ? `route:${id}:1` : kind === "unrelated" ? `route:another:0` : prior.decisionId!;
    await f.items.setFlowState(id, kind === "not-waiting" ? null : item.flow, item.status, at, {
      expectedRevision: revision,
      route: { ...prior, decisionId, score, jev: { answer: kind === "blank" ? " " : "support/tri", score, threshold: 0.85 } },
      ...(kind === "duplicate" && { duplicate: { decisionId, candidates: ["#33"] } }),
    });
    const target = { workstream: "support", block: null };
    if (kind === "rule") await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({
      version: 1, routing: { rules: [{ id: "chores", when: { kinds: ["chore"] }, goesTo: target }] },
    }));
    const current = (await f.items.routeSnapshot(id))!;
    await f.routing.routeOwner(id, { projectId, operationId: "pick", expectedRevision: current.revision, expectedVisit: current.visit,
      request: kind === "rule" ? { mode: "force-rules", expectedTarget: target } : { mode: "pick-target", target } });
    expect((await f.items.get(id))?.route).toEqual({ source: kind === "rule" ? "rule" : "owner", score: null, jev: null });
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
  f.settings.jev!.enabled = false;
  await f.answer({ ...input, answer: "not-a-duplicate" });
  const released = await f.items.get(input.itemId);
  expect(released?.visits).toHaveLength(1);
  expect(released?.route?.jev ?? null).toBeNull();
  expect(f.closeDuplicate).not.toHaveBeenCalled();
});

it("records a sure duplicate hold and Undo reopens the duplicate review", async () => {
  const f = setup();
  const { itemId } = await f.claim();
  const [record] = await f.log.read(projectId);
  expect(record).toMatchObject({ point: "dupe", outcome: "decided", effect: { kind: "dupe" } });
  expect(await f.items.get(itemId)).toMatchObject({ status: "needs", duplicate: { decisionId: record.id, candidates: ["#1", "#2"] } });
  expect(await f.log.undo({ decisionId: record.id, expectedRevision: record.revision, operationId: "undo-dupe" }, projectId))
    .toMatchObject({ kind: "ok" });
  expect(await f.items.get(itemId)).toMatchObject({ status: "needs", flow: { awaiting: { code: "duplicate-suspected", token: "undo-dupe" } },
    duplicate: { decisionId: record.id, candidates: ["#1", "#2"] } });
  expect(f.closeDuplicate).not.toHaveBeenCalled();
});

it("records a sure distinct answer without an undoable effect", async () => {
  const f = setup();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "none", score: 1 });
  const { itemId } = await f.claim();
  const [record] = await f.log.read(projectId);
  expect(record).toMatchObject({ point: "dupe", outcome: "advice", answer: "none", effect: { kind: "none" } });
  expect(await f.log.undoFor(record.id)).toMatchObject({ state: "none" });
  expect(await f.log.undo({ decisionId: record.id, expectedRevision: record.revision, operationId: "undo-none" }, projectId))
    .toMatchObject({ kind: "not-undoable" });
  expect((await f.items.get(itemId))?.visits).toHaveLength(1);
});

it("does not undo a route while its visit has a run", async () => {
  const f = setup();
  const { id } = await f.create();
  await f.route(id);
  const [record] = await f.log.read(projectId);
  await f.items.attachRun(id, "RDEADBEEF", at);
  expect(await f.log.undo({ decisionId: record.id, expectedRevision: record.revision, operationId: "undo-live" }, projectId))
    .toMatchObject({ kind: "final" });
  expect(await f.items.get(id)).toMatchObject({ visits: [{ runId: "RDEADBEEF" }] });
});

it.each([0, 13])("records an unavailable route without calling the model for %i targets", async count => {
  const f = setup();
  const flows = join(root, ".conductor", "workstreams");
  await rm(join(flows, "support.flow.json"));
  const flow = FLOW_PRESETS.find(p => p.id === "support")!.flow;
  for (let n = 0; n < count; n++) await writeFile(join(flows, `support${n}.flow.json`), JSON.stringify(flow));
  const { id } = await f.create();
  const receipt = await f.route(id);
  expect(receipt.acknowledged).toBe(true);
  expect(f.ask).not.toHaveBeenCalled();
  expect(await f.log.read(projectId)).toMatchObject([{ point: "route", outcome: "no-answer", reason: "no-input", effect: { kind: "none" } }]);
});

it("allows a new owner close after GitHub definitively rejected the comment", async () => {
  const f = setup();
  const input = { ...await f.claim(), answer: "duplicate" as const, ofRef: "#2" };
  f.addComment.mockRejectedValueOnce(new GithubError("rejected", "comment rejected"));
  await expect(f.answer(input)).rejects.toThrow("comment rejected");
  expect(f.closeDuplicate).not.toHaveBeenCalled();
  expect(await f.store.duplicateCloseState(repository, 3)).toBeNull();
  const restart = setup();
  const latest = (await restart.items.routeSnapshot(input.itemId))!;
  await expect(restart.answer({ ...input, operationId: "retry", expectedRevision: latest.revision })).resolves.toEqual({ ok: true });
  expect(restart.addComment).toHaveBeenCalledTimes(1);
  expect(restart.closeDuplicate).toHaveBeenCalledTimes(1);
  expect(await restart.items.get(input.itemId)).toMatchObject({ status: "ended", duplicate: { review: { phase: "closed" } } });
});

it("does not dispatch a duplicate close after the review revision changes", async () => {
  const f = setup();
  const input = { ...await f.claim(), answer: "duplicate" as const, ofRef: "#2" };
  const getIssue = f.getIssue.getMockImplementation()!;
  f.getIssue.mockImplementationOnce(async n => {
    await f.items.setStatus(input.itemId, "open", at);
    return getIssue(n);
  });
  await expect(f.answer(input)).rejects.toThrow();
  expect(f.addComment).not.toHaveBeenCalled();
  expect(f.closeDuplicate).not.toHaveBeenCalled();
});

it.each(["duplicate", "not-a-duplicate"] as const)("allows fresh %s when a crash reserved the item before a GitHub write", async next => {
  const f = setup();
  const input = { ...await f.claim(), answer: "duplicate" as const, ofRef: "#2" };
  const snapshot = (await f.items.routeSnapshot(input.itemId))!;
  const { itemId, ...answer } = input;
  await f.items.setFlowState(itemId, snapshot.item.flow!, "needs", at, {
    expectedRevision: snapshot.revision,
    duplicate: { ...snapshot.item.duplicate!, review: { ...answer, phase: "reserved" } },
  });
  const restart = setup();
  const latest = (await restart.items.routeSnapshot(itemId))!;
  await expect(restart.answer({ itemId, operationId: "recover", expectedRevision: latest.revision, answer: next,
    ...(next === "duplicate" && { ofRef: "#2" }) })).resolves.toEqual({ ok: true });
  const closes = next === "duplicate";
  expect(restart.addComment).toHaveBeenCalledTimes(closes ? 1 : 0);
  expect(restart.closeDuplicate).toHaveBeenCalledTimes(closes ? 1 : 0);
  expect(await restart.items.get(itemId)).toMatchObject({ duplicate: { review: { phase: closes ? "closed" : "released" } } });
});

it("commits one confirmed close across a concurrent item revision bump", async () => {
  const f = setup();
  const input = { ...await f.claim(), answer: "duplicate" as const, ofRef: "#2" };
  f.closeDuplicate.mockImplementationOnce(async number => {
    f.remote.get(number)!.state = "closed";
    await f.items.setStatus(input.itemId, "open", at);
  });
  await expect(f.answer(input)).resolves.toEqual({ ok: true });
  await expect(f.answer(input)).resolves.toEqual({ ok: true });
  expect(f.closeDuplicate).toHaveBeenCalledOnce();
  expect(await f.items.get(input.itemId)).toMatchObject({ status: "ended", duplicate: { review: { phase: "closed" } } });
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
  if (lost) {
    await expect(restart.answer(input)).rejects.toThrow();
    const latest = (await restart.items.routeSnapshot(input.itemId))!;
    await expect(restart.answer({ itemId: input.itemId, expectedRevision: latest.revision, operationId: "new",
      answer: "not-a-duplicate" })).rejects.toThrow();
    restart.remote.get(3)!.state = "closed";
  }
  await expect(restart.answer(input)).resolves.toEqual({ ok: true });
  expect(await restart.items.get(input.itemId)).toMatchObject({ status: "ended", duplicate: { review: { phase: "closed" } } });
  expect(restart.addComment).not.toHaveBeenCalled();
  expect(restart.closeDuplicate).not.toHaveBeenCalled();
});
