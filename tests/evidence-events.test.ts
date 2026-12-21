import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { step } from "../src/shared/engine";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { EVIDENCE_EVENTS } from "../src/shared/evidence";
import { createOwnerRegistry, type ApprovalQueueRegistry } from "../src/worker/approval-grants";
import { createApprovalQueue } from "../src/worker/approval-queue";
import { ApprovalService } from "../src/worker/approvals";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { createEvidenceStore, createUiCheck } from "../src/worker/evidence";
import { FactoryWriter } from "../src/worker/factory-writer";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const runId = "RDEADBEEF";
const projectId = "project";
const at = "2026-12-19T00:00:00.000Z";
const owner = { panel: { surface: "panel", contributionId: "dashboard" } };

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "check-owner-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const clock = () => at;
  const writer = new FactoryWriter(items, events, clock);
  return { root, dir, items, events, clock, writer };
}

it("retains every canonical UI event once across a writer restart", async () => {
  const { root, dir, items, events, clock, writer } = await sandbox();
  const restarted = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), clock);
  for (const [kind, actions] of Object.entries(EVIDENCE_EVENTS)) for (const action of actions) {
    const actor = kind === "you" ? "user" : kind === "team" ? "qa" : "conductor";
    const event = { projectId, runId, action, actor, kind, text: action,
      data: action.startsWith("ui-check-") ? { taskId: "T1", check: 1 } : {} } as Parameters<FactoryWriter["recordOnce"]>[1];
    const first = await writer.recordOnce(action, event, at);
    expect(await restarted.recordOnce(action, event, at)).toEqual(first);
    expect(first).toMatchObject(event);
  }
  expect((await events.list({ runId })).events.map(row => row.action).sort()).toEqual(Object.values(EVIDENCE_EVENTS).flat().sort());
});

it.each(["owner", "linked", "one-off"])("routes %s checks only through the panel, once per attempt after restart", async mode => {
  const { root, dir, items, events, clock, writer } = await sandbox();
  const settings = defaultFactorySettings();
  if (mode !== "owner") settings.decisions.uicheck = { fallback: "escalate" };
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  let itemId: string | undefined;
  if (mode === "linked") {
    const item = await items.create({ title: "Linked", kind: "bug", source: "manual", projectId, projectPath: root }, at);
    itemId = item.id;
    const workstream = "development", block = "qa";
    const enter = step({ settings, flows, itemId, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
    await items.setFlowState(itemId, { ...enter.state!, pendingEffect: null, awaiting: { kind: "stage-run", code: "stage-run", runId, at, reason: "QA" } },
      "working", at, { expectedRevision: 0, openVisit: { workstream, stage: block, runId } });
  }
  const context = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, name: "Project", path: root }], projectsByPath: new Map(), leads: [] };
  async function boot() {
    const store = new Store(dir);
    await store.load();
    const ui = createUiCheck({ store, workItems: items, evidence: createEvidenceStore({ root: dir, clock: () => new Date(at), log: vi.fn() }),
      settings: async () => ({ settings, root }), eventLog: writer, clock: () => Date.parse(at), advance: vi.fn(), log: vi.fn(),
      app: { ensure: async () => ({ state: "not-managed" }), ready: () => true },
    } as unknown as Parameters<typeof createUiCheck>[0]);
    const queue = createApprovalQueue({ store, items, events, project: async () => ({ root, settings, flows }), targets: async () => [], clock, uiCheckCards: ui.uiCheckCards });
    const approvals = new ApprovalService(dir, { stateRoot: root, writer, clock, openVisit: async () => null });
    const registry = createOwnerRegistry({ approvals, store, notify: async () => true, changed: vi.fn(), resolveTeam: async () => null,
      workspace: async () => ({ ok: true, projectId, root }), queue: { ui: { ...ui, panelOnly: true }, journal: new ApprovalJournal(dir, root),
        reads: { resolve: (_selector: unknown, cardId: string) => queue.resolve(context, cardId) } } as unknown as ApprovalQueueRegistry });
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } });
    onTestFinished(() => { registry.dispose(); ui.stop(); });
    return { store, ui, registry, read: () => queue.read(context), handlers };
  }
  const first = await boot();
  const run = addTasks(createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", title: "Test", mode: "team", now: at }),
    [{ title: "UI", role: "qa" }], "lead", at).run;
  const task = run.tasks[0];
  await first.store.create({ ...run, projectId, itemId, tasks: [{ ...task, state: "doing", owner: "qa",
    uiAssignment: { binding: "secret", member: "qa", generation: 1, check: 1, launchId: "qa" } }] });
  expect((await first.read()).comingUp.entries[0]).toMatchObject({ gateKind: "ui-check", run: { id: runId } });
  await first.store.mutate(runId, current => ({ ...current, tasks: [{ ...current.tasks[0], state: "done", result: "private result", uiHighWater: 1,
    uiCheck: { state: "waiting", check: 1, since: at, evidenceCount: 0, role: "qa", resolutionGeneration: 0, undoneResolution: null } }] }));
  expect((await first.read()).cards).toEqual([]);
  await first.ui.recover(runId);
  if (itemId) expect((await items.get(itemId))?.flow?.awaiting).toMatchObject({ kind: "escalation", code: "ui-check-waiting", runId });
  const f = await boot();
  await f.ui.recover(runId);
  const { cards } = await f.read();
  expect(cards).toHaveLength(1);
  const [card] = cards;
  expect(card.kind).toBe(mode === "owner" ? "ui-check" : "escalation");
  expect(card.summary).not.toContain("private result");
  expect(card.actions).toMatchObject([{ label: "Pass it" }, { label: "Send back to the team", needsNote: true }]);
  expect(await f.ui.uiCheckCards(projectId)).toHaveLength(mode === "owner" ? 1 : 0);
  const input = { projectId, cardId: card.id, revision: card.revision };
  const approve = f.handlers.get("api.approveCard")!;
  const send = f.handlers.get("api.sendBackCard")!;
  expect(f.handlers.has("api.resolveUiCheck")).toBe(false);
  expect(await f.registry.request({ action: "approveCard", input })).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
  expect(await approve(input, {})).toMatchObject({ ok: false });
  expect(await approve({ ...input, revision: "old" }, owner)).toMatchObject({ ok: false });
  expect(await send({ ...input, note: "  " }, owner)).toMatchObject({ ok: false });
  const back = mode === "one-off";
  const note = "  Fix the menu  ";
  expect(await (back ? send({ ...input, note }, owner) : approve(input, owner))).toMatchObject({ ok: true });
  await f.ui.recover(runId);
  if (itemId) expect((await items.get(itemId))?.flow?.awaiting?.code).toBe("stage-run");
  expect((await f.read()).cards).toEqual([]);
  expect(await approve(input, owner)).toMatchObject({ ok: false });
  const terminal = (await events.list({ runId })).events.filter(row => row.kind === "you");
  expect(terminal).toMatchObject([{ actor: "user", action: back ? "ui-check-sent-back" : "ui-check-passed",
    text: back ? "UI check sent back" : "UI check passed", data: { taskId: "T1", check: 1, resolutionGeneration: 1, screenshotCount: 0, note: back ? note : "" } }]);
});
