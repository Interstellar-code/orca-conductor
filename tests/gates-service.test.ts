import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ApprovalPrincipal } from "../src/shared/approvals";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService } from "../src/worker/gates";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-01T00:00:00.000Z";
const timeoutAt = "2026-12-11T00:00:00.000Z";
const decisionAt = "2026-12-11T01:00:00.000Z";
const projectId = "project-a";
const workstream = "development";
const block = "plan-approval";
const principal: ApprovalPrincipal = { type: "owner", via: "panel", osUser: "owner" };
const authorization = { projectId, operationId: "owner-send-back", principal };
const point = { x: 0, y: 0 };
const flow = FlowSchema.parse({ version: 1, name: "Development", color: "#123456", blocks: [
  { ...point, id: "start", kind: "start", title: "Start", sub: "" },
  { ...point, id: "planning", kind: "team", title: "Planning", team: "planner", skills: [], exit: { by: "checks" } },
  { ...point, id: block, kind: "gate", title: "Plan approval", who: "owner", purpose: "plan" },
  { ...point, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "start-plan", from: "start", to: "planning", on: "next" },
  { id: "check", from: "planning", to: block, on: "next" },
  { id: "accept", from: block, to: "end", on: "approved" },
  { id: "back", from: block, to: "planning", on: "changes" },
] });
const work = FlowSchema.parse({
  ...flow,
  blocks: [...flow.blocks, { ...point, id: "verify", kind: "command", title: "Verify", mode: "run", oneOff: "printf done" }],
  links: [...flow.links, { id: "verify-end", from: "verify", to: "end", on: "next" }],
});
const settings = defaultFactorySettings();
const project = { settings, flows: { [workstream]: { flow } } };

let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-gate-service-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = decisionAt;
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function service(writer: Pick<FactoryWriter, "recordOnce"> = new FactoryWriter(items, log, () => now), selected = project) {
  return createGateService({ items, state, writer, project: async () => selected, clock: () => now });
}

async function gate(timedOut = false) {
  const item = await items.create({ title: "A gate decision", kind: "bug", source: "manual", projectId }, at);
  const seeded = step({ ...project, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: "test-entry", workstream, block, at }).state!;
  const waiting = { ...seeded, tries: { ...seeded.tries, [`${workstream}/planning`]: 2 } };
  await items.setFlowState(item.id, timedOut ? {
    ...waiting, pendingEffect: null, awaiting: { kind: "escalation", code: "gate-timeout", reason: "The gate timed out", at: timeoutAt },
  } : waiting, timedOut ? "escalated" : "needs", at, {
    expectedRevision: 0, openVisit: { workstream, stage: block },
  });
  return { itemId: item.id, workstream, block, visit: waiting.visit!, visitAt: at, decision: "changes" as const, note: "Add the rollback." };
}

it("sends a timed-out gate back without a grant, counts the extra owner-led round, and replays its exact operation", async () => {
  const request = await gate(true);
  const updated = await service().decideGate(request, authorization);
  expect(updated).toMatchObject({ status: "working", flow: {
    block: "planning", tries: { [`${workstream}/planning`]: 3 },
    gateOutcome: { operationId: authorization.operationId, visit: request.visit, decision: "changes" },
  } });
  expect(await service().decideGate(request, authorization)).toEqual(updated);
  expect((await log.list({ itemId: request.itemId })).events.map(({ action }) => action)).toEqual(["stage-moved", "gate-sent-back"]);
});

it("rejects missing changes, empty note, stale visit, and wrong project before saving anything", async () => {
  const request = await gate(true);
  const before = await items.routeSnapshot(request.itemId);
  const withoutChanges = { ...project, flows: { [workstream]: { flow: { ...flow, links: flow.links.filter(({ on }) => on !== "changes") } } } };
  for (const [candidate, scope, gates] of [
    [request, authorization, service(undefined, withoutChanges)],
    [{ ...request, note: "  " }, authorization, service()],
    [{ ...request, visit: "previous-visit" }, authorization, service()],
    [{ ...request, visitAt: timeoutAt }, authorization, service()],
    [request, { ...authorization, projectId: "project-b" }, service()],
  ] as const) await expect(gates.decideGate(candidate, scope)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect(await items.routeSnapshot(request.itemId)).toEqual(before);
  expect((await log.list()).events).toEqual([]);
});

it("cannot pass an Approve payload through the grantless Send back path", async () => {
  const request = await gate();
  const before = await items.routeSnapshot(request.itemId);
  const unapproved = { ...request, decision: "approved" } as unknown as typeof request;
  await expect(service().decideGate(unapproved, authorization)).rejects.toMatchObject({ code: "GRANT_FORBIDDEN" });
  expect(await items.routeSnapshot(request.itemId)).toEqual(before);
  expect((await log.list()).events).toEqual([]);
});

it("holds an authenticated gate decision during a pending Resume without opening the next visit", async () => {
  const request = await gate();
  await state.setPaused(projectId, true, timeoutAt);
  await state.beginResume(projectId, "resume-1", decisionAt);
  const updated = await service().decideGate(request, authorization);
  expect(updated).toMatchObject({ status: "open", visits: [{ stage: block, at, leftAt: null }], flow: {
    held: { reason: "paused", next: { workstream, block: "planning" } }, pendingEffect: null,
    gateOutcome: { operationId: authorization.operationId, visit: request.visit, decision: "changes" },
  } });
});

it("recovers after the first audit append, with the original timestamp and a distinct persisted key per row", async () => {
  const request = await gate(true);
  const crashing: Pick<FactoryWriter, "recordOnce"> = { recordOnce: async (id, event, time) => {
    await log.appendOnce(id, event, time!);
    throw new Error("crash after append, before acknowledgement");
  } };
  await expect(service(crashing).decideGate(request, authorization)).rejects.toThrow("crash after append");
  expect((await log.list({ itemId: request.itemId })).events.map(({ action }) => action)).toEqual(["gate-sent-back"]);
  const pending = [];
  for await (const { entry } of items.pendingFlowEvents()) pending.push([entry.operationId, entry.at]);
  expect(pending).toEqual([[`gate:${authorization.operationId}:0`, decisionAt], [`gate:${authorization.operationId}:1`, decisionAt]]);
  items = new WorkItems(namespace, { stateRoot: root });
  now = "2026-12-12T00:00:00.000Z";
  await service().recover();
  await service().recover();
  const events = (await log.list({ itemId: request.itemId })).events;
  expect(events.map(({ action, at, projectId, itemId, data }) => [action, at, projectId, itemId, data?.operationId])).toEqual([
    ["stage-moved", decisionAt, projectId, request.itemId, authorization.operationId],
    ["gate-sent-back", decisionAt, projectId, request.itemId, authorization.operationId],
  ]);
});

it("hands the exact stopped command to F8 once while paused and fences stale or stage-time retries", async () => {
  const command = "verify";
  const selected = { ...project, flows: { [workstream]: { flow: work } } };
  const item = await items.create({ title: "Stopped command", kind: "bug", source: "manual", projectId }, at);
  const seeded = step({ ...selected, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: "test-entry", workstream, block: command, at }).state!;
  const target = { workstream, block: command };
  const continuation = { kind: "command-retry", target } as const;
  const escalation = { kind: "escalation", code: "stage-time", at: timeoutAt, reason: "Slow stage" } as const;
  const waiting = { ...seeded, pendingEffect: null, awaiting: escalation };
  await items.setFlowState(item.id, waiting, "escalated", timeoutAt, {
    expectedRevision: 0, openVisit: { workstream, stage: command },
  });
  const request = { itemId: item.id, ...target, visit: seeded.visit!, visitAt: timeoutAt, escalatedAt: timeoutAt };
  const retry = { ...authorization, operationId: "owner-retry" };
  await expect(service(undefined, selected).retry(request, retry)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect((await items.get(item.id))?.flow).toEqual(waiting);
  await items.setFlowState(item.id, { ...waiting, awaiting: {
    ...escalation, code: "command-stopped", reason: "Verify stopped", continuation,
  } }, "escalated", timeoutAt);
  await expect(service(undefined, selected).retry({ ...request, escalatedAt: at }, retry))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  await state.setPaused(projectId, true, timeoutAt);
  const result = await service(undefined, selected).retry(request, retry);
  expect(result).toMatchObject({ status: "open", flow: {
    awaiting: { code: "paused" }, appliedRetryAuthorizationIds: [retry.operationId],
    retry: { authorizationId: retry.operationId, continuation, startBypass: true },
    held: { next: target, move: { source: target, target, linkId: null, spendTry: false } },
    pendingEffect: null,
  } });
  items = new WorkItems(namespace, { stateRoot: root });
  expect(await service(undefined, selected).retry(request, retry)).toEqual(result);
  expect((await log.list({ itemId: item.id })).events.map(({ action }) => action)).toEqual(["held", "retried"]);
});
