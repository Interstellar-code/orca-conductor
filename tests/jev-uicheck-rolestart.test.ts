import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import { roleGate } from "../src/shared/role-start";
import { createAskDecision } from "../src/worker/ask-decision";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createRoleDecisions, createRoleStartCheck } from "../src/worker/role-start-check";
import { createUiCheckDecision } from "../src/worker/ui-check-decision";
import { Store } from "../src/worker/store";

const id = "RDEADBEEF";
const answer = { kind: "answer", choice: "holds", score: 0.9 } as const;
async function fixture(check: "jev" | "command" = "jev") {
  const dir = await mkdtemp(join(tmpdir(), "jev-roles-"));
  let time = Date.parse("2026-03-08T06:00:00Z");
  const now = () => time;
  const at = new Date(time).toISOString();
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  settings.commands = [{ id: "unit", name: "Unit", line: "test", timeoutMinutes: 1, scope: null }];
  const ask = vi.fn(async (_input: JevQuestion): Promise<JevResult> => answer);
  const live = vi.fn(async () => true);
  const record = vi.fn(async () => {});
  const advance = vi.fn(async () => {});
  let store: Store;
  let observer: ReturnType<typeof createRoleDecisions>;
  const decisions = () => ({ store, record, effects: createDecisionEffects(), askDecision: createAskDecision({ settings: () => settings,
    resolvePoint, now, model: { ask }, status: async () => ({ mode: await live() ? "on" : "off" }), byDecisionId: async () => null, log: vi.fn() }) });
  const restart = async () => {
    observer?.dispose();
    store = new Store(dir);
    await store.load();
    observer = createRoleDecisions({ ...decisions(), live, settings: async () => ({ root: dir, settings }), now, advance, log: vi.fn() });
  };
  await restart();
  onTestFinished(async () => { observer.dispose(); await rm(dir, { recursive: true, force: true }); });
  const run = createRun({ id, mode: "team", leadAgentId: "lead", workspaceId: "workspace", title: "Roles", now: at });
  await store!.create({ ...addTasks(run, [{ title: "Test", role: "qa" }], "lead", at).run, projectId: "repo",
    roleStart: { qa: { kind: "condition", text: "Ready?", check, command: check === "command" ? "unit" : undefined } } });
  const current = () => store.get(id)!;
  const tick = async () => { observer.schedule(id); await observer.drain(); };
  const changeBoard = () => store.mutate(id, run => ({ ...run, tasks: run.tasks.map(task => ({ ...task, title: `${task.title}!` })) }));
  async function command(exitCode: number | null) {
    const checker = createRoleStartCheck({ store, advance, now, settings: async () => ({ ok: true, settings, source: "file", path: dir, revision: "1" }),
      commands: { start: async () => ({ terminalId: "terminal", token: "token", line: "test", timeoutMinutes: 1, startedAt: time }),
        poll: async () => ({ exitCode, durationMs: 42, timedOut: exitCode === null }), roleProject: async () => "repo", close: async () => {} } });
    const location = { path: dir, projectRoot: dir };
    await checker.evaluate(current(), "qa", location);
    await checker.poll(current(), location);
  }
  return { ask, live, record, current, tick, restart, changeBoard, command, settings, decisions,
    get observer() { return observer; }, get store() { return store; }, advanceTime: (ms: number) => { time += ms; } };
}

it("opens a role once and retains the receipt across restart", async () => {
  const f = await fixture();
  await f.tick();
  expect(roleGate(f.current(), "qa")).toEqual({ state: "open" });
  expect(f.current().decisionReceipts).toMatchObject([{ point: "rolestart", commitSequence: 1, effect: { kind: "rolestart" } }]);
  await f.restart();
  await f.tick();
  expect(f.ask).toHaveBeenCalledTimes(1);
});

it.each(["team-lead", "hold"] as const)("requires a board change and one minute, then applies the %s fallback after five", async fallback => {
  const f = await fixture();
  f.settings.decisions.rolestart = { fallback };
  f.ask.mockResolvedValue({ ...answer, choice: "not-yet" });
  await f.tick();
  await f.restart();
  await f.changeBoard();
  f.advanceTime(59_999);
  await f.tick();
  expect(f.ask).toHaveBeenCalledTimes(1);
  f.advanceTime(1);
  await f.tick();
  f.advanceTime(60_000);
  await f.tick();
  expect(f.ask).toHaveBeenCalledTimes(2);
  for (let n = 0; n < 5; n++) { await f.changeBoard(); f.advanceTime(60_000); await f.tick(); }
  expect(f.ask).toHaveBeenCalledTimes(5);
  expect(f.current().startChecks?.qa).toMatchObject({ state: "unclear", jev: { state: "settled", tries: 5 } });
  expect(roleGate(f.current(), "qa", { fallback }).state).toBe(fallback === "hold" ? "waiting" : "lead-decides");
  expect(f.current().posts.filter(post => post.text.includes(fallback === "hold" ? "role is held" : "team lead decides"))).toHaveLength(1);
  expect(f.current().decisionReceipts?.map(row => row.commitSequence)).toEqual([1, 2, 3, 4, 5]);
  await f.restart();
  await f.changeBoard();
  f.advanceTime(60_000);
  await f.tick();
  expect(f.ask).toHaveBeenCalledTimes(5);
});

it.each([0, 7])("does not ask after a definite command exit %i", async code => {
  const f = await fixture("command");
  await f.command(code);
  await f.tick();
  expect(f.current().startChecks?.qa.state).toBe(code ? "fail" : "pass");
  expect(f.ask).not.toHaveBeenCalled();
});

it.each(["off", "rules", "disconnected", "failure", "holds"])("orders command fallback after the decision: %s", async mode => {
  const f = await fixture("command");
  if (mode === "off") f.settings.jev!.enabled = false;
  if (mode === "rules") f.settings.jev!.model = "rules";
  if (mode === "disconnected") f.live.mockResolvedValue(false);
  if (mode === "failure") f.ask.mockRejectedValue(new Error("unavailable"));
  const active = mode === "failure" || mode === "holds";
  const notices = () => f.current().posts.filter(post => post.text.includes("team lead decides"));
  await f.command(null);
  expect(notices()).toHaveLength(active ? 0 : 1);
  await f.restart();
  await f.tick();
  await f.tick();
  expect(f.ask).toHaveBeenCalledTimes(active ? 1 : 0);
  expect(notices()).toHaveLength(mode === "holds" ? 0 : 1);
  expect(roleGate(f.current(), "qa").state).toBe(mode === "holds" ? "open" : "lead-decides");
});

it("does not apply a delayed answer after owner release; disposal cannot affect a different store", async () => {
  const f = await fixture();
  const other = await fixture();
  f.ask.mockImplementationOnce(async () => {
    await f.store.mutate(id, run => ({ ...run, startReleased: ["qa"] }));
    return answer;
  });
  await f.tick();
  expect(f.record).not.toHaveBeenCalled();
  expect(f.current().decisionReceipts).toBeUndefined();
  f.observer.dispose();
  expect(f.store.roleDecisionLive).toBeUndefined();
  expect(await other.store.roleDecisionLive!(other.current())).toBe(true);
});

it("rejects undone and superseded attempts before the model or receipt lookup", async () => {
  const f = await fixture();
  const reader = createUiCheckDecision(f.decisions());
  await f.store.mutate(id, run => ({ ...run, tasks: run.tasks.map(task => ({ ...task, uiCheck: { state: "waiting", role: "qa", since: run.createdAt,
    check: 2, evidenceCount: 1, resolutionGeneration: 1, undoneResolution: { decisionId: "previous", resolutionGeneration: 1 } } })) }));
  for (const check of [1, 2]) expect(await reader({ runId: id, taskId: "T1", check, resolutionGeneration: 2, point: "uicheck", rule: "undecided",
    evidence: [{ label: "Page", step: 1, failed: true }] }, "repo", "/repo")).toBeNull();
  expect(f.ask).not.toHaveBeenCalled();
});
