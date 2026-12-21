import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { decisionLabels, type AppliedReceipt } from "../src/shared/decision-log";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { resolvePoint, type JevPoint, type JevRequest } from "../src/shared/jev";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi, createApprovalReads } from "../src/worker/api";
import { endRunByOwner } from "../src/worker/approval-actions";
import { handleClient } from "../src/worker/client";
import { createDecisionLog, jevDigestSection } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createTypeSafe, decisionModel, type RequestPath } from "../src/worker/jev";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const asked = new Date(2026, 11, 19, 10).getTime();
const at = new Date(asked).toISOString();
const now = new Date(asked + 60_000).toISOString();
const projectId = "project";
const scope = { projectId };
const runId = "RAAAA0001";
const fakeKey = "fixture-provider-key-01";
const workstream = "development";

async function fixture(scores: number[]) {
  const root = await mkdtemp(join(tmpdir(), "jev-flow-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, events, () => now);
  const store = new Store(dir);
  const jev = { enabled: true, model: "jev-latest" };
  const settings = { ...defaultFactorySettings(), jev };
  settings.decisions.plancheck = { mode: "advise" };
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const project = async (id: string) => id === projectId ? { root, settings, flows } : null;
  const disposable = () => ({ dispose() {} });
  const adapter = new OrcaAdapter({ api: { major: 1, minor: 9 },
    host: { has: () => true, async call<T>(method: string): Promise<T> {
      if (method === "project.list") return { projects: [{ id: projectId, name: "Project", path: root, hostId: "local" }] } as T;
      if (method === "workspace.list") return { workspaces: [] } as T;
      throw new Error(`Unexpected host method: ${method}`);
    } }, panels: { handle: disposable, post() {} }, storage: { get: async () => false, set: async () => {} },
    hooks: { on: disposable }, commands: { register: disposable }, events: { on: disposable }, settings: { get: async () => null }, log() {},
  } satisfies OrcaWorker);
  const pending = new Map<string, AppliedReceipt>();
  const log = createDecisionLog({ stateRoot: root, runStore: store, store, items, writer, audit: writer, clock: () => Date.parse(now),
    onChange: () => {}, projects: async () => [projectId], readSettings: async () => jev,
    transition: action => items.withFlowLock(action),
    events: async (_projectId, since) => (await events.list({ scope, since })).events,
    receipts: { pending: async () => [...pending.values()], async complete(_projectId, id) { pending.delete(id); } },
    async endRun(id, intent) {
      const stopped = await endRunByOwner(store, id, { ...intent, at: now });
      return { confirmed: stopped.status === "closed", failures: [], workspaceId: stopped.workspaceId, worktreePath: root };
    },
    reopenAtPoint: async (effect, { record, visitAt, save }) => {
      if (effect.kind !== "exit" || !record.itemId || !save) throw new Error("Missing injected exit reopen fixture");
      const item = (await items.get(record.itemId))!;
      await save(item.id, { ...item.flow!, pendingEffect: null, block: effect.before.block, awaiting: {
        kind: "decision", code: "decision-sent-to-you", point: "exit", at: visitAt, reason: "Waiting for you",
      } }, "needs", now);
      return { reopenedAt: now };
    },
  });
  const deps = { adapter, store, workItems: items, eventLog: events };
  const approvalReads = createApprovalReads(deps, { project, clock: () => now, adviceFor: log.adviceFor });
  const api = createApi({ ...deps, approvalReads, decisionLog: log, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  const cli = () => handleClient({ command: "decisions", client: true, input: { args: ["list", "--all"] }, cwd: root,
    terminalId: null, workspaceId: null, userDataPath: null }, { api, lastReply: async () => null, send: async () => false,
    state: () => null, workspaces: async () => [] });

  let turn = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as { model: string };
    const score = scores[turn++];
    return Response.json({ model: request.model, answers: { choice: { type: "choice", choice: "pass", probabilities: { pass: score } } } });
  });
  const provider = createTypeSafe(fetch, () => asked);
  const dispatch = vi.fn<RequestPath["dispatch"]>((_project, ticket, request, signal) => provider.ask(fakeKey, ticket.model, request, signal));
  const model = decisionModel({ now: () => asked,
    admit: async () => ({ model: "jev-latest", generation: "fixture-generation", connected: true, cooldown: 0 }),
    dispatch, finish: async () => true,
    test: async () => ({ kind: "none", reason: "not-askable" }),
  });

  async function ask(id: string, point: JevPoint, block: string, fields: Record<string, string>) {
    const item = await items.create({ title: `Fixture ${point}`, kind: "bug", source: "manual", projectId, projectPath: root }, at);
    const entered = step({ settings, flows, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
    await items.setFlowState(item.id, { ...entered.state!, pendingEffect: null, awaiting: {
      kind: "decision", code: "decision-sent-to-you", point, at, reason: "Waiting for you",
    } }, "needs", at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
    const answer = await model.ask({ projectId, repoRoot: root, point, text: "Can we proceed with /outside/fixture?", choices: ["pass", "fail"], fields });
    const sent: JevRequest | undefined = dispatch.mock.lastCall?.[2];
    if (answer.kind !== "answer" || !sent) throw new Error("Expected a fake Jev answer");
    const { text } = sent;
    expect(text).not.toContain("/outside/fixture");
    expect(text).toContain("Can we proceed");
    const { mode, threshold } = resolvePoint(point, settings);
    const result = mode === "advise" ? "advice" : answer.score < threshold ? "sent-to-you" : "decided";
    if (result === "decided") {
      await store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "qa-ws", mode: "team", title: "Jev-started QA", now: at }),
        projectId, itemId: item.id });
    }
    const receipt: AppliedReceipt = { projectId, decisionId: id, itemId: item.id, point, ...decisionLabels(point, answer.choice),
      runId: result === "decided" ? runId : null, taskId: null, check: null, resolutionGeneration: null, question: text,
      answer: answer.choice, score: answer.score, note: answer.note ?? null, outcome: result, effect: result === "decided" ? {
        kind: "exit", visitId: at, afterId: "qa", startedRunId: runId, revision: 1, before: { workstream, block, stageRunId: "RCCCC0000" },
      } : { kind: "none" }, commitSequence: fetch.mock.calls.length, at, revision: 1, latencyMs: 42 };
    pending.set(id, receipt);
    await log.record(receipt);
    return item.id;
  }
  return { ask, fetch, api, items, store, log, events, writer, cli };
}

it("runs three fake TypeSafe asks through the decision log, approvals card, CLI, owner Undo and digest", async () => {
  const f = await fixture([0.94, 0.92, 0.71]);
  const exitItem = await f.ask("first", "exit", "qa", { outcome: "passed" });
  const advised = await f.ask("second", "plancheck", "pcheck", { plans: "docs/plans/fixture.md" });
  await f.ask("third", "cmdcheck", "xcheck", { exitCode: "0" });
  expect(f.fetch).toHaveBeenCalledTimes(3);
  const page = await f.api.decisions({ scope });
  expect(page).toMatchObject({ enabled: true, total: 3, counts: { decided: 1, adviceOnly: 1, sentToYou: 1, noAnswer: 0, undone: 0 } });
  expect(page.rows.map(row => [row.id, row.outcome, row.score])).toEqual([
    ["third", "sent-to-you", 0.71], ["second", "advice", 0.92], ["first", "decided", 0.94],
  ]);
  expect((await f.api.approvals(scope)).cards.find(card => card.item?.id === advised)?.advice)
    .toMatchObject({ point: "plancheck", answer: "pass", score: 0.92 });
  expect((await f.cli()).data).toEqual(page);
  expect((await f.events.list({ scope })).events.map(row => row.action).sort())
    .toEqual(["jev-advised", "jev-below-threshold", "jev-decided"]);

  expect(await f.log.undo({ decisionId: "first", expectedRevision: 1, operationId: "undo-first" })).toMatchObject({ kind: "ok" });
  expect(f.store.get(runId)).toMatchObject({ status: "closed", endReason: "stopped", decisionStop: { phase: "complete", reason: "jev-undone" } });
  expect(await f.items.get(exitItem)).toMatchObject({ status: "needs", flow: { awaiting: { point: "exit", code: "decision-sent-to-you" } } });
  const undo = (await f.events.list({ scope })).events.filter(row => row.action === "jev-undone");
  expect(undo).toMatchObject([{ actor: "user", data: { decisionId: "first" } }]);
  const digest = await jevDigestSection(f.log).build({ since: new Date(asked - 1).toISOString(), until: now }, projectId);
  expect(digest).toEqual({ text: "Jev decided 1, you undid 1", counts: { decided: 1, undone: 1 } });
});

it("refuses after an owner gate even with the fake provider enabled", async () => {
  const f = await fixture([0.94]);
  const itemId = await f.ask("first", "exit", "qa", { outcome: "passed" });
  await f.writer.recordOnce("gate", { projectId, itemId, kind: "you", actor: "user", action: "gate-approved", text: "Approved" }, now);
  expect(await f.log.undo({ decisionId: "first", expectedRevision: 1, operationId: "undo-first" }))
    .toMatchObject({ kind: "final", reason: "passed-gate" });
  expect(f.store.get(runId)).toMatchObject({ status: "active" });
  expect((await f.events.list({ scope })).events.filter(row => row.action === "jev-undone")).toHaveLength(0);
});
