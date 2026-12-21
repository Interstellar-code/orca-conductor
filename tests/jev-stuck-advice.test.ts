import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, claimTask, createRun, upsertMember } from "../src/shared/collab";
import type { AppliedReceipt } from "../src/shared/decision-log";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import { checkTeam } from "../src/shared/team";
import { createCardAdvice } from "../src/worker/advice";
import { createAskDecision } from "../src/worker/ask-decision";
import { createDecisionEffects } from "../src/worker/decision-effects";
import type { LimitHit } from "../src/worker/limits";
import { createStuckDecision, linkSwapEvent } from "../src/worker/stuck-decision";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-01T10:00:00.000Z";
const now = () => Date.parse(at);
const runId = "RDEADBEEF";
const projectId = "repo";
const answer = { kind: "answer", score: 0.9, choice: "switch:1" } as const;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "jev-stuck-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "data");
  const items = new WorkItems(dir, { stateRoot: root });
  const store = new Store(dir);
  await store.load();
  const parsed = checkTeam({ version: 1, name: "team", mode: "team", lead: { agent: "claude", model: "haiku", surface: "terminal" },
    roles: [{ name: "builder", agent: "claude", model: "haiku", surface: "terminal", instructions: "Write code", folders: ["src"] }] });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  await store.setLead({ terminalId: "lead", workspaceId: "w", path: root, projectId, projectName: "Project", source: { kind: "inline" },
    team: parsed.team, mode: null, locked: null, roles: [], brief: null, agentSessionId: null, createdAt: at, endedAt: null });
  const run = createRun({ id: runId, mode: "team", leadAgentId: "lead", workspaceId: "w", title: "Build", now: at });
  const member = upsertMember(run, { role: "builder", agentId: "m", title: "Builder", task: "" }, at);
  const board = addTasks(member, [{ role: "builder", title: "Implement" }], "lead", at).run;
  await store.create({ ...claimTask(board, "m", "T1", at).run, projectId });
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  settings.gates.planApproval = true;
  settings.onLimit.policy = "ask";
  settings.fallbacks = { "claude:haiku": ["omp:blocked", "codex:fast"] };
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const project = { root, settings, flows };
  const ask = vi.fn(async (_input: JevQuestion): Promise<JevResult> => answer);
  const rows: AppliedReceipt[] = [];
  const record = async (row: AppliedReceipt) => { rows.push(row); };
  const effects = createDecisionEffects();
  const live = async () => true;
  const askDecision = createAskDecision({ settings: () => settings, resolvePoint, now, model: { ask }, status: async () => ({ mode: "on" }),
    byDecisionId: async (_, id) => rows.find(r => r.decisionId === id) ?? null, log: vi.fn() });
  const readSettings = vi.fn(async () => project);
  const isLive = vi.fn(live);
  let time = now();
  const hook = createStuckDecision({ store, items, record, effects, live: isLive, settings: readSettings, now: () => time, askDecision });
  const hit: LimitHit = { role: "member", agent: "claude", model: "haiku", sessionId: "m", projectId, runId, memberRole: "builder",
    source: "screen", workspaceId: "w", scope: "model", matcherId: null, quote: null, key: "claude:haiku", since: at, expiresAt: at,
    resetsAt: null, firstForKey: true };
  const appendEvent = vi.fn();
  const limited = vi.fn((agent: string) => agent === "omp" ? { since: at, resetsAt: null } : null);
  const decide = () => hook(runId, hit, { settings: async () => ({ ok: true, settings }), appendEvent,
    isLimited: limited }, { roleFallbackOf: () => undefined, triedFallbacks: () => [] });
  const advice = createCardAdvice({ items, live, record, askDecision, project: async () => project, clock: () => at, log: vi.fn(),
    retryModels: { limitedLead: async () => undefined, recommend: async () => ({ next: { agent: "codex", model: "fast", effort: null }, why: null }) } });
  async function park(block: string, escalation?: "out-of-credits" | "rework-limit") {
    const workstream = block === "dgate" ? "docs" : "development";
    const item = await items.create({ title: "Plan", source: "manual", kind: "feature", projectId, projectPath: root }, at);
    const result = step({ ...project, itemId: item.id, at, projectId }, null, { type: "enter", receiptId: "seed", workstream, block, at });
    const flow = result.state!;
    if (escalation) flow.awaiting = { kind: "escalation", code: escalation, at, reason: "Interrupted" };
    await items.setFlowState(item.id, flow, escalation ? "escalated" : "needs", at, { openVisit: { workstream, stage: block }, expectedRevision: 0 });
    return item.id;
  }
  return { store, ask, rows, decide, appendEvent, settings, hit, advice, items, park, effects,
    readSettings, isLive, limited, advanceTime: (ms: number) => { time += ms; }, current: () => store.get(runId)! };
}

it("selects only eligible entries before the configured ask policy and scopes swap events to both endpoints", async () => {
  const f = await fixture();
  expect(await f.decide()).toBe(true);
  expect(f.ask.mock.calls[0][0].choices).toEqual(["switch:1"]);
  const decisionId = f.rows[0].decisionId;
  expect(f.current().swaps).toMatchObject([{ decisionId, from: { selectedFallback: "codex:fast" }, outcome: "stopping" }]);
  expect(f.rows[0].effect).toMatchObject({ kind: "stuck", before: { agentId: "m" } });
  const swap = { ...f.current().swaps![0], outcome: "swapped" as const, toAgentId: "new", to: { agent: "codex", model: "fast", effort: null } };
  await f.store.mutate(runId, run => ({ ...run, swaps: [swap] }));
  await f.store.create({ ...f.current(), id: "RABCDEF12", swaps: [{ ...swap, decisionId: "another" }] });
  const event = { projectId, runId, kind: "conductor" as const, actor: "conductor" as const, text: "Swapped", action: "member-swapped",
    data: { fromAgentId: "m", toAgentId: "new", from: "claude:haiku", to: "codex:fast" } };
  expect(linkSwapEvent(f.store, event).data).toMatchObject({ decisionId });
  expect(linkSwapEvent(f.store, { ...event, runId: "RABCDEF12" }).data).toMatchObject({ decisionId: "another" });
  for (const change of [{ fromAgentId: "other" }, { toAgentId: "other" }, { to: "codex:other" }]) {
    expect(linkSwapEvent(f.store, { ...event, data: { ...event.data, ...change } }).data).not.toHaveProperty("decisionId");
  }
});

it.each(["off", "advise", "empty"] as const)("keeps Agents policy for %s", async mode => {
  const f = await fixture();
  if (mode === "empty") f.settings.fallbacks = {};
  else f.settings.decisions.stuck = { mode };
  expect(await f.decide()).toBe(false);
  expect(f.ask).toHaveBeenCalledTimes(mode === "advise" ? 1 : 0);
  expect(f.current().swaps ?? []).toEqual([]);
  if (mode === "advise") expect(f.rows).toMatchObject([{ outcome: "advice", effect: { kind: "none" } }]);
});

it.each([{ ...answer, choice: "wait" }, { ...answer, choice: "switch:2" }, { ...answer, score: 0.4 }, { kind: "none", reason: "unreachable" }] as const)("escalates rather than switching on %o", async result => {
  const f = await fixture();
  f.settings.onLimit.policy = "switch";
  f.ask.mockResolvedValue(result);
  expect(await f.decide()).toBe(true);
  expect(f.current().swaps).toMatchObject([{ outcome: "asked", to: null }]);
  expect(f.rows[0]).toMatchObject({ fallback: "escalate", effect: { kind: "none" } });
});

it("lets the M5 limit policy run when disabled Jev settings cannot be read", async () => {
  const f = await fixture();
  f.settings.jev!.enabled = false;
  f.readSettings.mockRejectedValue(new Error("Cannot read factory settings"));
  expect(await f.decide()).toBe(false);
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.rows).toEqual([]);
  expect(f.current().swaps ?? []).toEqual([]);
});

it.each(["off", "disconnected", "model-limited", "expired-reset", "member-retired"] as const)(
  "does not swallow the limit hit when %s changes during the model request", async change => {
    const f = await fixture();
    f.hit.resetsAt = new Date(now() + 60_000).toISOString();
    f.ask.mockImplementationOnce(async () => {
      if (change === "off") f.settings.jev!.enabled = false;
      if (change === "disconnected") f.isLive.mockResolvedValue(false);
      if (change === "model-limited") f.limited.mockReturnValue({ since: at, resetsAt: null });
      if (change === "expired-reset") {
        f.advanceTime(60_000);
        return { ...answer, choice: "wait" };
      }
      if (change === "member-retired") await f.store.mutate(runId, current => ({
        ...current, members: current.members.map(member => ({ ...member, retired: true })),
      }));
      return answer;
    });
    const ownerFallback = change === "model-limited" || change === "expired-reset";
    expect(await f.decide()).toBe(ownerFallback);
    expect(f.ask).toHaveBeenCalledOnce();
    expect(f.rows).toEqual([]);
    const swaps = f.current().swaps ?? [];
    if (ownerFallback) {
      expect(swaps).toMatchObject([{ outcome: "asked", to: null, fromAgentId: "m" }]);
      expect(swaps[0]).not.toHaveProperty("decisionId");
      expect(f.current().posts).toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("Escalated to the owner") })]));
    } else expect(swaps).toEqual([]);
    expect(f.current().limitWait ?? []).toEqual([]);
    expect(f.appendEvent).not.toHaveBeenCalled();
  },
);

it("waits only for an identified reset with work left", async () => {
  const f = await fixture();
  f.ask.mockResolvedValue({ ...answer, choice: "wait" });
  f.hit.resetsAt = new Date(now() + 60_000).toISOString();
  await f.decide();
  expect(f.current().limitWait).toMatchObject([{ agentId: "m", until: f.hit.resetsAt }]);
  expect(f.appendEvent.mock.calls[0][0]).toMatchObject({ action: "limit-wait", data: { decisionId: f.rows[0].decisionId } });
});

it.each([["pgate", "plan"], ["dgate", "review"], ["rgate", null]] as const)("advises on %s only once without deciding a gate", async (block, point) => {
  const f = await fixture();
  const id = await f.park(block);
  const before = await f.items.routeSnapshot(id);
  f.ask.mockResolvedValue({ ...answer, choice: "approve" });
  await f.advice.read(id);
  await f.advice.read(id);
  expect(f.ask).toHaveBeenCalledTimes(point ? 1 : 0);
  if (point) expect(f.rows).toMatchObject([{ point, outcome: "advice", effect: { kind: "none" }, itemId: id }]);
  expect(await f.items.routeSnapshot(id)).toEqual(before);
});

it.each(["out-of-credits", "rework-limit"] as const)("offers retry advice but never retries %s", async code => {
  const f = await fixture();
  const id = await f.park("qa", code);
  f.ask.mockResolvedValue({ ...answer, choice: "take-over" });
  await f.advice.read(id);
  expect(f.ask.mock.calls[0][0].choices).toEqual(["retry:codex:fast", "take-over"]);
  expect(f.rows).toMatchObject([{ point: "stuck", outcome: "advice", effect: { kind: "none" } }]);
  expect((await f.items.get(id))?.flow?.awaiting?.code).toBe(code);
});

it("does not gate or overwrite an owner action while plan advice is in flight", async () => {
  const f = await fixture();
  const id = await f.park("pgate");
  let reply!: (result: JevResult) => void;
  f.ask.mockReturnValue(new Promise(resolve => { reply = resolve; }));
  const pending = f.advice.read(id);
  await vi.waitFor(() => expect(f.ask).toHaveBeenCalledOnce());
  const item = (await f.items.get(id))!;
  expect(item.flow?.awaiting?.kind).toBe("gate");
  await f.items.setFlowState(id, { ...item.flow!, awaiting: null }, "working", at);
  reply({ ...answer, choice: "approve" });
  await pending;
  expect(f.rows).toEqual([]);
});
