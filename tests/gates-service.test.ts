import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApprovalPrincipal } from "../src/shared/approvals";
import { createRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { currentVisit } from "../src/shared/work-items";
import { ApprovalService } from "../src/worker/approvals";
import { createEngine } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService, createRetryModels, skipOpenPlanGate } from "../src/worker/gates";
import { Store } from "../src/worker/store";
import { readPlanDigest } from "../src/worker/plan-import";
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
const advance = { ...project, flows: { [workstream]: { flow: {
  ...flow, links: flow.links.map((link) => link.id === "accept" ? { ...link, to: "planning" } : link),
} } } };
const approval = { ...authorization, operationId: "owner-approve" };
const undo = { ...authorization, operationId: "owner-reopen" };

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

function approvalService() {
  return new ApprovalService(namespace, {
    stateRoot: root, writer: new FactoryWriter(items, log, () => now), clock: () => now,
    openVisit: async (repo, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === repo && visit?.stage === blockId ? visit.at : null;
    },
  });
}

function service(writer: Pick<FactoryWriter, "recordOnce"> = new FactoryWriter(items, log, () => now),
  selected = project, approvals = approvalService()) {
  return createGateService({ items, state, writer, project: async () => ({ ...selected, root }), approvals, clock: () => now });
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

async function reviewedGate() {
  const request = await gate();
  const canonicalPath = "docs/plans/feature.md";
  await mkdir(join(root, "docs", "plans"), { recursive: true });
  await writeFile(join(root, canonicalPath), "Reviewed plan\n");
  const item = (await items.get(request.itemId))!;
  const planImport = { canonicalPath, repo: projectId, phase: null, digest: await readPlanDigest(root, canonicalPath),
    review: "required-passed" as const, labels: [1], tasks: [{ title: "Build" }] };
  await items.setFlowState(item.id, { ...item.flow!, planImport, workspacePath: root }, "needs", at);
  return { request, planImport };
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
  await state.beginResume(projectId, (await state.prepareResumeId(projectId, "resume-1"))!, decisionAt);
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

it.each(["agent-off", "rework-limit"] as const)(
  "carries an allowed Retry model through Pause and applies exactly the retry allowance for %s", async (code) => {
    const stage = "planning";
    const target = { workstream, block: stage };
    const selected = { ...project, root, settings: defaultFactorySettings(), flows: { [workstream]: { flow: {
      ...flow, blocks: flow.blocks.map((block) => block.kind === "team" ? { ...block, reworkMax: 1 } : block),
    } } } };
    selected.settings.agents.claude = { on: true, models: ["sonnet", "haiku"], defaultEffort: null, atOnce: null, limitPhrases: [] };
    const item = await items.create({ title: "Retry model", kind: "bug", source: "manual", projectId }, at);
    const context = { ...selected, itemId: item.id, projectId, at };
    const seeded = step(context, null, { type: "enter", receiptId: "enter", ...target, at }).state!;
    const retry = { ...authorization, operationId: "model-retry" };
    const request = { itemId: item.id, ...target, visit: seeded.visit!, visitAt: timeoutAt, escalatedAt: timeoutAt };
    const snapshot = await items.setFlowState(item.id, { ...seeded, pendingEffect: null, awaiting: {
      kind: "escalation", code, reason: "Retry stage", at: timeoutAt, continuation: { kind: "same-stage", target }, round: 1, limit: 1,
    } }, "escalated", timeoutAt, { expectedRevision: 0, openVisit: { workstream, stage } });
    const runs = new Store(namespace);
    const retryModels = createRetryModels({ runs, stageLead: async () => ({ agent: "omp", model: "fast", effort: null }),
      isLimited: (_agent, model) => model === "haiku" ? { since: at, resetsAt: null } : null });
    const writer = new FactoryWriter(items, log, () => now);
    const gates = createGateService({ items, state, writer, project: async () => selected, approvals: approvalService(), clock: () => now, retryModels, runs });
    await expect(gates.retry({ ...request, model: "claude:unapproved" }, retry)).rejects.toThrow("not allowed in this project");
    await expect(gates.retry({ ...request, model: "claude:haiku" }, retry)).rejects.toThrow("is limited now");
    expect(await items.get(item.id)).toEqual(snapshot);
    await state.setPaused(projectId, true, now);
    const accepted = await gates.retry({ ...request, model: "claude:sonnet" }, retry);
    const rework = code === "rework-limit";
    const cause = rework ? "retry" : "agent-off";
    expect(accepted.flow?.retry).toMatchObject({ model: { agent: "claude", model: "sonnet" }, cause, startBypass: rework });
    const resumedAt = new Date(Date.parse(now) + 60_000).toISOString();
    const persisted = await new WorkItems(namespace, { stateRoot: root }).get(item.id);
    const opened = step({ ...context, at: resumedAt }, persisted!.flow!, { type: "resume" }).state!;
    const effect = opened.pendingEffect!;
    expect(effect).toMatchObject({ type: "start-stage", round: rework ? 2 : 1, model: { agent: "claude", model: "sonnet" }, cause });
    const closed = step(context, opened, { type: "stage-closed", effectId: effect.id, visit: effect.visit, runId: "R00000001",
      outcome: "failed", by: "lead", endReason: "lead-closed", tasks: [], note: "Failed again", at: resumedAt }).state!;
    expect(step(context, closed, { type: "exit-result", effectId: closed.pendingEffect!.id, visit: closed.visit!,
      result: "fail", detail: "Failed again" })).toMatchObject({ status: "escalated", state: { awaiting: { code: "rework-limit" } } });
  },
);

it("retries a missing-skill stage without granting rework and still rejects flow problems", async () => {
  const stage = "planning";
  const target = { workstream, block: stage };
  const item = await items.create({ title: "Missing skill", kind: "bug", source: "manual", projectId }, at);
  const context = { ...project, itemId: item.id, projectId, at };
  const seeded = step(context, null, { type: "enter", receiptId: "enter", ...target, at }).state!;
  const continuation = { kind: "same-stage", target } as const;
  const waiting = { ...seeded, pendingEffect: null, awaiting: {
    kind: "escalation" as const, code: "flow-problems" as const, reason: "Repair the flow", at: timeoutAt, continuation,
  } };
  await items.setFlowState(item.id, waiting, "escalated", timeoutAt, {
    expectedRevision: 0, openVisit: { workstream, stage },
  });
  const request = { itemId: item.id, ...target, visit: seeded.visit!, visitAt: timeoutAt, escalatedAt: timeoutAt };
  const retry = { ...authorization, operationId: "skill-retry" };
  await expect(service().retry(request, retry)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect((await items.get(item.id))?.flow).toEqual(waiting);

  await items.setFlowState(item.id, { ...waiting, awaiting: {
    ...waiting.awaiting, code: "skill-missing", reason: "Skill is not installed",
  } }, "escalated", timeoutAt);
  const accepted = await service().retry(request, retry);
  expect(accepted.flow).toMatchObject({
    tries: seeded.tries, extraRounds: seeded.extraRounds,
    retry: null, appliedRetryAuthorizationIds: [retry.operationId],
    pendingEffect: { type: "start-stage", workstream, block: stage, round: 1 },
  });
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

it("binds a Plan approval to its exact authenticated operation and visit, then revokes only the unused grant on Undo", async () => {
  const { request, planImport } = await reviewedGate();
  const grants = approvalService();
  const visit = { itemId: request.itemId, blockId: block, visitAt: request.visitAt };
  const foreign = await grants.grantPlanApproval({
    principal, scope: { repo: projectId, planPath: planImport.canonicalPath, phase: null },
    planDigest: planImport.digest, workspaceRoot: root, factoryGrant: visit, operationId: "some-other-decision",
  });
  const gates = service(undefined, advance, grants);
  await expect(gates.decideGate({ ...request, decision: "approved", approvalId: foreign.id }, approval))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  await expect(gates.approve({ ...request, visitAt: timeoutAt }, approval))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  await state.setPaused(projectId, true, timeoutAt);
  const approved = await gates.approve(request, approval);
  const approvalId = approved.flow?.gateOutcome?.approvalId;
  expect(approved).toMatchObject({ status: "open", flow: { held: { next: { workstream, block: "planning" } },
    gateOutcome: { decision: "approved", operationId: approval.operationId, approvalId: expect.stringMatching(/^APR-/) } } });
  expect(await grants.readApprovalRecords()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: approvalId, kind: "plan", status: "granted", factoryGrant: visit, planDigest: planImport.digest }),
  ]));
  const reopen = { ...request, actionId: approval.operationId };
  await expect(gates.reopen({ ...reopen, actionId: "some-other-decision" }, undo))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  const reopened = await gates.reopen(reopen, undo);
  expect(reopened.flow?.tries).toEqual(approved.flow?.tries);
  expect(reopened).toMatchObject({ status: "needs", flow: {
    awaiting: { code: "gate-waiting" }, held: null, pendingHandoff: null, block,
  } });
  expect(reopened.flow?.visit).not.toBe(request.visit);
  expect(reopened.flow?.gateOutcome).toBeUndefined();
  expect(await grants.readApprovalRecords()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: approvalId, status: "revoked" }), expect.objectContaining({ id: foreign.id, status: "granted" }),
  ]));
  expect(await service(undefined, advance).reopen(reopen, undo)).toEqual(reopened);
  expect((await log.list({ itemId: request.itemId })).events.filter(({ action }) => action === "reopened")).toHaveLength(1);
});

it("recovers a committed gate consume when saving the item fails, without issuing or using another grant", async () => {
  const request = await gate(true);
  const otherPurpose = { ...advance, flows: { [workstream]: { flow: { ...advance.flows[workstream].flow,
    blocks: flow.blocks.map((candidate) => candidate.kind === "gate" ? { ...candidate, purpose: "review" as const } : candidate),
  } } } };
  const invokeLock = items.withFlowLock.bind(items);
  let fail = true;
  const fault = vi.spyOn(items, "withFlowLock").mockImplementation((task) => invokeLock((save, lock) =>
    task(async (...args) => {
      if (fail && args[1]?.gateOutcome?.decision === "approved") {
        fail = false;
        throw new Error("crash before item commit");
      }
      return save(...args);
    }, lock)));
  await expect(service(undefined, otherPurpose).approve(request, approval)).rejects.toThrow("crash before item commit");
  fault.mockRestore();
  expect((await items.get(request.itemId))?.status).toBe("escalated");
  items = new WorkItems(namespace, { stateRoot: root });
  now = "2026-12-12T00:00:00.000Z";
  await service(undefined, otherPurpose).recover();
  const after = await items.get(request.itemId);
  expect(after).toMatchObject({ status: "working", flow: { gateOutcome: { decision: "approved", visit: request.visit } } });
  expect(await service(undefined, otherPurpose).approve(request, approval)).toEqual(after);
  expect(await approvalService().readApprovalRecords()).toEqual([expect.objectContaining({
    id: after?.flow?.gateOutcome?.approvalId, kind: "gate", status: "used",
    usedBy: expect.objectContaining({ operationId: approval.operationId, visitAt: request.visitAt }),
  })]);
  const events = (await log.list({ itemId: request.itemId })).events;
  expect(events.filter(({ action }) => action === "gate-approved")).toMatchObject([{ at: decisionAt, projectId }]);
});

it.each([true, false])("invalidates only the rejected Build effect and checks the current reviewed bytes (valid=%s)", async (valid) => {
  const { request, planImport } = await reviewedGate();
  const planCheck = "plan-check";
  const checked = { ...advance, flows: { [workstream]: { flow: FlowSchema.parse({
    ...flow,
    blocks: [...flow.blocks, {
      ...point, id: planCheck, kind: "decision", title: "Check plan", question: "Is the plan reviewed?", by: "rules-then-jev", point: "plancheck",
    }],
    links: [
      ...advance.flows[workstream].flow.links.filter(({ id }) => id !== "check"),
      { id: "check-plan", from: "planning", to: planCheck, on: "next" },
      { id: "verified", from: planCheck, to: block, on: "yes" },
      { id: "revise", from: planCheck, to: "planning", on: "no", max: 2 },
    ],
  }) } } };
  const gates = service(undefined, checked);
  const approved = await gates.approve(request, approval);
  const effect = approved.flow!.pendingEffect!;
  await writeFile(join(root, planImport.canonicalPath), "Changed plan bytes\n");
  const latest = { ...planImport, digest: await readPlanDigest(root, planImport.canonicalPath) };
  const refused = { itemId: request.itemId, projectId, effectId: effect.id, visit: effect.visit, detail: "Build refused the old digest." };
  const check = async () => ({ proof: valid ? latest : null, detail: valid ? "Reviewed the new bytes" : "The new bytes have no passing review" });
  expect(await gates.recoverRejectedBuild({ ...refused, effectId: "stale-effect" }, check)).toEqual(approved);
  const recovered = await gates.recoverRejectedBuild(refused, check);
  expect(recovered?.flow?.gateOutcome).toBeUndefined();
  expect(recovered?.flow?.pendingEffect?.id).not.toBe(effect.id);
  if (valid) {
    expect(recovered).toMatchObject({ status: "needs", flow: { block, awaiting: { code: "gate-waiting" }, planImport: latest } });
  } else {
    expect(recovered).toMatchObject({ status: "escalated", flow: { block: planCheck, awaiting: { code: "rework-limit" } } });
    expect(recovered?.flow?.planImport).toBeUndefined();
  }
  expect(await gates.recoverRejectedBuild(refused, check)).toEqual(recovered);
});

it("records one gate-waiting event when a rejected Build's plan check lands on a gate, and one on the yes path", async () => {
  const planCheck = "plan-check";
  const reviewGate = "review-gate";
  const gated = { ...advance, flows: { [workstream]: { flow: FlowSchema.parse({
    ...flow,
    blocks: [...flow.blocks,
      { ...point, id: planCheck, kind: "decision", title: "Check plan", question: "Is the plan reviewed?", by: "rules-then-jev", point: "plancheck" },
      { ...point, id: reviewGate, kind: "gate", title: "Review gate", who: "owner", purpose: "review" }],
    links: [
      ...advance.flows[workstream].flow.links.filter(({ id }) => id !== "check"),
      { id: "check-plan", from: "planning", to: planCheck, on: "next" },
      { id: "verified", from: planCheck, to: block, on: "yes" },
      { id: "revise", from: planCheck, to: reviewGate, on: "no" },
      { id: "review-end", from: reviewGate, to: "end", on: "approved" },
    ],
  }) } } };
  const gates = service(undefined, gated);
  for (const valid of [true, false]) {
    const { request, planImport } = await reviewedGate();
    const approved = await gates.approve(request, { ...approval, operationId: `approve-${valid}` });
    const effect = approved.flow!.pendingEffect!;
    await writeFile(join(root, planImport.canonicalPath), "Changed plan bytes\n");
    const latest = { ...planImport, digest: await readPlanDigest(root, planImport.canonicalPath) };
    const refused = { itemId: request.itemId, projectId, effectId: effect.id, visit: effect.visit, detail: "Build refused the old digest." };
    const recovered = await gates.recoverRejectedBuild(refused, async () => valid
      ? { proof: latest, detail: "Reviewed the new bytes" }
      : { proof: null, detail: "The new bytes have no passing review" });
    expect(recovered).toMatchObject({ status: "needs", flow: {
      block: valid ? block : reviewGate, awaiting: { code: "gate-waiting" } } });
    const waits = (await log.list({ itemId: request.itemId })).events.filter(({ action }) => action === "gate-waiting");
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ itemId: request.itemId, projectId, text: expect.stringContaining(valid ? "Plan approval" : "Review gate") });
  }
});

it("keeps a disabled Plan gate's skip distinct from approval and defers the skip while paused", async () => {
  const request = await gate();
  const item = (await items.get(request.itemId))!;
  const context = { ...advance, itemId: item.id, projectId, at: decisionAt,
    settings: { ...settings, gates: { ...settings.gates, planApproval: false } } };
  expect(skipOpenPlanGate({ ...context, paused: true }, item)).toBeNull();
  const skipped = skipOpenPlanGate(context, item)!;
  expect(skipped.state?.gateOutcome).toMatchObject({ decision: "skipped", visit: request.visit });
  expect(skipped.state?.gateOutcome?.approvalId).toBeUndefined();
  expect(skipped.events.map(({ action }) => action)).toEqual(["gate-skipped", "stage-moved"]);
  expect(await approvalService().readApprovalRecords()).toEqual([]);
});

it("does not undo a terminal shipment or an already admitted continuation", async () => {
  const { request } = await reviewedGate();
  const gates = service();
  await expect(gates.approve(request, approval)).resolves.toMatchObject({ status: "shipped" });
  await expect(gates.reopen({ ...request, actionId: approval.operationId }, undo))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  const other = await reviewedGate();
  const second = { ...approval, operationId: "another-approval" };
  const running = service(undefined, advance);
  const admitted = await running.approve(other.request, second);
  const effect = admitted.flow!.pendingEffect!;
  let entered!: () => void;
  const acquired = new Promise<void>((ready) => { entered = ready; });
  let proceed!: () => void;
  const release = new Promise<void>((ready) => { proceed = ready; });
  const reserve = items.withFlowLock(async (save) => {
    const snapshot = (await items.routeSnapshot(admitted.id))!;
    entered();
    await release;
    return save(admitted.id, admitted.flow, admitted.status, decisionAt, {
      expectedRevision: snapshot.revision, launch: { effectId: effect.id, visit: effect.visit, at: decisionAt },
    });
  });
  await acquired;
  const reopen = running.reopen({ ...other.request, actionId: second.operationId }, undo);
  proceed();
  await reserve;
  await expect(reopen).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect((await items.routeSnapshot(admitted.id))?.launch?.effectId).toBe(effect.id);
});

it("leaves an already consumed Plan grant immutable and refuses to undo its kickoff", async () => {
  const { request, planImport } = await reviewedGate();
  await state.setPaused(projectId, true, timeoutAt);
  const grants = approvalService();
  const gates = service(undefined, advance, grants);
  const approved = await gates.approve(request, approval);
  const record = await grants.consumePlanApproval({
    approvalId: approved.flow!.gateOutcome!.approvalId!, repo: projectId, workspaceRoot: root,
    factoryGrant: { itemId: request.itemId, blockId: block, visitAt: request.visitAt },
    run: createRun({ id: "R00000001", leadAgentId: "lead", workspaceId: "worktree", mode: "team", title: "Build", now,
      plan: { template: "conductor-plan v1", path: planImport.canonicalPath, digest: planImport.digest,
        phase: null, phases: null, entry: null, source: "lead-draft", labels: [1], review: "required-passed" },
    }),
  });
  await expect(gates.reopen({ ...request, actionId: approval.operationId }, undo)).rejects.toMatchObject({ code: "APPROVAL_USED" });
  expect(await grants.readApprovalRecords()).toEqual([record]);
  expect(await items.get(request.itemId)).toEqual(approved);
});

it.each([false, true])("replays Undo across item commitment (already committed=%s) and cancels an occupied handoff", async (committed) => {
  const { request } = await reviewedGate();
  const support = "support";
  const capacity = { ...advance, flows: { [workstream]: { flow: {
    ...flow, links: flow.links.map((link) => link.id === "accept" ? { ...link, to: `${support}/planning` } : link),
  } }, [support]: { flow } } };
  const occupant = await items.create({ title: "Occupies destination", kind: "bug", source: "manual", projectId }, at);
  const busy = step({ ...capacity, at, itemId: occupant.id, projectId }, null,
    { type: "enter", receiptId: "occupied", workstream: support, block: "planning", at }).state!;
  await items.setFlowState(occupant.id, busy, "working", at, {
    expectedRevision: 0, openVisit: { workstream: support, stage: "planning" },
  });
  const gates = service(undefined, capacity);
  expect(await gates.approve(request, approval)).toMatchObject({
    flow: { pendingHandoff: { target: { workstream: support, block: "planning" }, linkId: "accept" } },
  });
  const invokeLock = items.withFlowLock.bind(items);
  const fault = vi.spyOn(items, "withFlowLock").mockImplementation((task) => invokeLock((save, lock) =>
    task(async (...args) => {
      const commit = args[4]?.gate;
      if (commit?.kind === "complete" && commit.receipt.kind === "reopen") {
        if (committed) await save(...args);
        throw new Error("crash after grant revocation");
      }
      return save(...args);
    }, lock)));
  const reopen = { ...request, actionId: approval.operationId };
  await expect(gates.reopen(reopen, undo)).rejects.toThrow("crash after grant revocation");
  fault.mockRestore();
  items = new WorkItems(namespace, { stateRoot: root });
  const restored = service(undefined, capacity);
  await restored.recover();
  const reopened = await restored.reopen(reopen, undo);
  expect(reopened).toMatchObject({ status: "needs", flow: { awaiting: { code: "gate-waiting" }, pendingHandoff: null, held: null, block } });
  await items.returnToInbox(occupant.id, "Free destination", now);
  const start = vi.fn(async () => { throw new Error("The cancelled continuation must not start."); });
  const engine = createEngine({ items, state, writer: new FactoryWriter(items, log, () => now), clock: () => now,
    project: async () => ({ ...capacity, root }),
    start,
  });
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  expect(await items.get(request.itemId)).toEqual(reopened);
  for (const action of ["reopened", "approval-revoked"]) {
    expect((await log.list({ itemId: request.itemId })).events.filter((event) => event.action === action)).toHaveLength(1);
  }
});

it("gives back the try a Send back spent when the owner undoes it", async () => {
  const request = await gate();
  const before = (await items.get(request.itemId))!.flow!.tries;
  const sentBack = await service().decideGate(request, authorization);
  expect(sentBack.flow?.tries[`${workstream}/planning`]).toBe((before[`${workstream}/planning`] ?? 0) + 1);
  const reopened = await service().reopen({ ...request, actionId: authorization.operationId }, undo);
  expect(reopened).toMatchObject({ status: "needs", flow: { block, awaiting: { code: "gate-waiting" } } });
  expect(reopened.flow?.tries).toEqual(before);
  expect(await service().reopen({ ...request, actionId: authorization.operationId }, undo)).toEqual(reopened);
  expect((await items.get(request.itemId))!.flow!.tries).toEqual(before);
});

it("gives back the try an Approve spent when the owner undoes it before the next block starts", async () => {
  const { request } = await reviewedGate();
  const gates = service(undefined, advance, approvalService());
  const before = (await items.get(request.itemId))!.flow!.tries;
  const approved = await gates.approve(request, approval);
  expect(approved.flow?.tries[`${workstream}/planning`]).toBe((before[`${workstream}/planning`] ?? 0) + 1);
  const reopened = await gates.reopen({ ...request, actionId: approval.operationId }, undo);
  expect(reopened.flow?.tries).toEqual(before);
});
