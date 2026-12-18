import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addTasks, claimPaths, createRun, endRun, stopSummary, upsertMember } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { createBoardOwner, type StopCleanupPort } from "../src/worker/board-owner";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { readFactorySettings } from "../src/worker/factory-settings";
import { createReturnToFactory } from "../src/worker/return-to-factory";
import { localStopCleanup } from "../src/worker/stop-cleanup";
import { createRoleStartCheck } from "../src/worker/role-start-check";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock } from "../src/worker/work-lock";

const at = "2026-12-08T15:00:00.000Z";
const later = "2026-12-08T17:00:00.000Z";
const runId = "R8D3B5E2A";
const leadId = "term_lead";
const projectId = "project-b";
const workspaceId = "ws-b";
const input = { runId };
const owner = (operationId: string, via: "panel" | "cli" = "panel") => ({ projectId, operationId, principal: { type: "owner", via, osUser: "owner" } as const });
let root: string;
let namespace: string;
let path: string;
let store: Store;
let items: WorkItems;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-stop-"));
  namespace = join(root, "conductor");
  path = join(root, "checkout");
  await mkdir(path);
  await reload();
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

async function reload() {
  store = new Store(namespace);
  await store.load();
  items = new WorkItems(namespace, { stateRoot: root });
}

function lead(overrides: Partial<LeadSession> = {}): LeadSession {
  return { terminalId: leadId, projectId, workspaceId, path, projectName: "Project B", source: { kind: "inline" },
    team: PRESET_TEAMS[0]!.team, mode: null, locked: "team", roles: [], brief: null, agentSessionId: "lead-session",
    launchId: "lead-launch", incarnationId: `incarnation-${leadId}`, createdAt: at, endedAt: null, ...overrides };
}

function services() {
  const gone = new Set<string>();
  const probe = vi.fn<StopCleanupPort["probe"]>(async ({ id }) => gone.has(id) ? "gone" : "live");
  const interrupt = vi.fn<StopCleanupPort["interrupt"]>(async ({ id }) => { gone.add(id); return "closed"; });
  const fenceAttached = vi.fn<StopCleanupPort["fenceAttached"]>(async () => "settled");
  const workspaces = vi.fn(async () => [{ id: workspaceId, projectId, path, hostId: "local", branch: "work-b", kind: "worktree" as const, name: "B" }]);
  const log = vi.fn();
  const board = () => createBoardOwner({ store, items, clock: () => later, cleanup: { probe, interrupt, fenceAttached }, workspaces, log });
  return { board, probe, interrupt, fenceAttached, workspaces, gone, log };
}

async function seed({ stage = false, bound = true, adopted = false } = {}) {
  const block = "qa";
  const workstream = "development";
  let itemId: string | undefined;
  if (stage) {
    const item = await items.create({ title: "Stage", kind: "feature", projectId, source: "manual" }, at);
    itemId = item.id;
    const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
    const { state } = step({ flows, settings: defaultFactorySettings(), itemId, projectId, at }, null,
      { type: "enter", workstream, block, receiptId: "entry", at });
    if (state?.pendingEffect?.type !== "start-stage" || !state.awaiting || !state.visit) throw new Error("Expected a stage launch");
    const effect = { ...state.pendingEffect, started: true as const };
    await items.setFlowState(itemId, { ...state, workspacePath: path, pendingEffect: effect,
      awaiting: { ...state.awaiting, runId } }, "working", at, { expectedRevision: 0, openVisit: { workstream, stage: block, runId },
      launch: { effectId: effect.id, visit: effect.visit, at, receipt: { kind: "stage", leadId, workspacePath: path } } });
  }
  await store.setLead(lead({ ...(itemId && { factory: { itemId, blockId: block, briefDigest: "bound", visitAt: at } }),
    ...(adopted && { launchId: undefined }) }));
  let run = createRun({ id: runId, leadAgentId: leadId, workspaceId, mode: "team", title: "Build", now: at,
    factoryLink: itemId ? { itemId, projectId, workstream, block, reworkRound: 1 } : undefined });
  run = { ...run, ...(bound && { leadCreatedAt: at }), ...(itemId && { factoryVisit: { blockId: block, visitAt: at } }) };
  run = upsertMember(run, { agentId: "member", title: "Builder", role: "build", task: "Build" }, at);
  run = addTasks(run, [{ title: "Verified work" }], "lead", at).run;
  run.tasks[0]!.state = "done";
  run = claimPaths(run, "member", ["draft.txt"], at).run;
  await store.setMember({ terminalId: "member", leadTerminalId: leadId, role: "build", agent: "codex", title: "Builder", createdAt: at,
    acceptedLaunch: true, incarnationId: "incarnation-member", launchedFor: { runId, runCreatedAt: at, leadCreatedAt: at, launchId: "member-launch" } });
  await store.create(run);
  return { run, itemId };
}

function nativeHost() {
  const terminals = new Map([leadId, "member", "second", "unrelated"].map((id) => [id, {
    incarnationId: `incarnation-${id}`, worktreePath: path, connected: true,
  }]));
  let dispatch = "running";
  const closeFailures = new Set<string>();
  const unconfirmedExit = new Set<string>();
  const staleAfterClose = new Set<string>();
  const runCli = vi.fn(async (args: string[]) => {
    const [noun, verb] = args;
    expect(args.slice(-2)).toEqual(["--environment", "local"]);
    const id = args[3]!;
    if (noun === "terminal") {
      const row = terminals.get(id);
      if (!row) throw Object.assign(new Error("Terminal handle not found."), { code: "terminal_handle_stale" });
      if (verb === "show") return { terminal: { ...row } };
      if (verb === "wait") return { wait: { status: row.connected || unconfirmedExit.has(id) ? "timeout" : "exited" } };
      if (verb === "close") {
        if (closeFailures.has(id)) return { close: { ptyKilled: false } };
        row.connected = false;
        if (staleAfterClose.has(id)) terminals.delete(id);
        return { close: { ptyKilled: true } };
      }
    }
    if (noun === "orchestration" && id === "ctx_second") {
      if (verb === "worker-show") return { dispatchId: id, runId: "orca-run", taskId: "task-second", state: dispatch };
      if (verb === "worker-abandon") { dispatch = "abandoned"; return {}; }
    }
    throw new Error(`Unexpected native command: ${args.join(" ")}`);
  });
  const cleanup = localStopCleanup({ runCli: async <T>(args: string[]) => await runCli(args) as T });
  const { workspaces } = services();
  const board = () => createBoardOwner({ store, items, workspaces, cleanup, clock: () => later });
  return { terminals, closeFailures, unconfirmedExit, staleAfterClose, runCli, cleanup, board };
}

it("uses native terminal receipts and closes only the verified lead and two members", async () => {
  const { itemId } = await seed({ stage: true });
  await store.mutate(runId, (run) => upsertMember(run, { agentId: "second", title: "Reviewer", role: "review", task: "Review" }, at));
  await store.setMember({ ...store.member("member")!, terminalId: "second", incarnationId: "incarnation-second", title: "Reviewer", dispatchId: "ctx_second",
    dispatchedFor: runId, orcaTaskId: "task-second", orcaRunId: "orca-run" });
  const host = nativeHost();
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("native"))).toMatchObject({ ok: true, closed: 3, failed: [] });
  expect(host.runCli.mock.calls.filter(([args]) => args[1] === "close").map(([args]) => args[3])).toEqual(["member", "second", leadId]);
  expect(host.runCli.mock.calls.some(([args]) => args.includes("unrelated") || args.includes("worker-stop"))).toBe(false);
  expect((await items.get(itemId!))?.flow?.takenOver?.cleanup?.finished).toBe(true);
  const close = host.runCli.mock.calls.findIndex(([args]) => args[1] === "close" && args[3] === "second");
  expect(host.runCli.mock.calls.findIndex(([args]) => args[1] === "worker-abandon")).toBeGreaterThan(close);
  expect(await host.cleanup.fenceAttached({ kind: "dispatch", id: "ctx_second", name: "Reviewer",
    agentId: "second", orcaRunId: "orca-run", taskId: "task-second" }, store.get(runId)!.stop!.binding)).toBe("settled");
  expect(host.runCli.mock.calls.filter(([args]) => args[1] === "worker-abandon")).toHaveLength(1);
});

it.each(["worktree", "missing", "unrecorded", "launch", "role-check"] as const)("refuses %s before it claims or parks a run", async (reason) => {
  const { itemId } = await seed({ stage: true });
  const host = nativeHost();
  if (reason === "worktree") host.terminals.get("member")!.worktreePath = root;
  else if (reason === "missing") host.terminals.delete("member");
  else if (reason === "unrecorded") await store.patchLead(leadId, { incarnationId: undefined });
  else if (reason === "launch") await store.admitAgentEffect(store.get(runId)!, { kind: "launch", id: "pending", name: "Pending launch" });
  else await store.mutate(runId, (run) => ({ ...run, startChecks: { review: { state: "running", at, tries: 1, detail: "Checking", boardSeq: 0 } } }));
  await expect(host.board().prepare(input)).rejects.toThrow({
    worktree: "different worktree", missing: "Terminal handle not found", unrecorded: "No terminal identity was recorded at launch",
    launch: "still in progress", "role-check": "still running",
  }[reason]);
  expect(store.get(runId)).toMatchObject({ status: "active" });
  expect(store.get(runId)?.stop).toBeUndefined();
  expect((await items.get(itemId!))?.flow?.takenOver).toBeFalsy();
  expect(host.runCli.mock.calls.some(([args]) => args[1] === "close")).toBe(false);
});

it("rejects a replaced terminal after review before it claims the run", async () => {
  const { itemId } = await seed({ stage: true });
  const host = nativeHost();
  const action = host.board();
  const prepared = await action.prepare(input);
  host.terminals.get("member")!.incarnationId = "replacement";
  expect(await action.execute(prepared, owner("replaced"))).toMatchObject({ ok: false, code: "refused" });
  expect(store.get(runId)?.stop).toBeUndefined();
  expect((await items.get(itemId!))?.flow?.takenOver).toBeFalsy();
  expect(host.runCli.mock.calls.some(([args]) => args[1] === "close")).toBe(false);
});

it("keeps cleanup pending on an unconfirmed close and recognizes manual exit after restart", async () => {
  const { itemId } = await seed({ stage: true });
  const host = nativeHost();
  host.closeFailures.add("member");
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("native-partial"))).toMatchObject({
    ok: true, failed: [{ name: "Builder", reason: "Orca did not confirm terminal exit." }],
  });
  expect((await items.get(itemId!))?.flow?.takenOver?.cleanup?.finished).toBe(false);
  await reload();
  const row = host.terminals.get("member")!;
  host.terminals.set("member", { ...row, incarnationId: "replacement", connected: false });
  await host.board().recover();
  expect(store.get(runId)?.stop?.targets.find(({ id }) => id === "member")?.failure).toMatch(/incarnation changed/);
  host.terminals.set("member", { ...row, connected: false });
  await host.board().recover();
  expect(store.get(runId)?.stop?.phase).toBe("complete");
  expect((await items.get(itemId!))?.flow?.takenOver?.cleanup?.finished).toBe(true);
  expect(host.runCli.mock.calls.filter(([args]) => args[1] === "close" && args[3] === "member")).toHaveLength(1);
});

it("requires a nested exit receipt even when the close returned ptyKilled and show is disconnected", async () => {
  await seed();
  const host = nativeHost();
  host.unconfirmedExit.add("member");
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("no-exit"))).toMatchObject({
    ok: true, failed: [{ name: "Builder", reason: "Orca did not confirm terminal exit." }], canConfirmCleanup: true,
  });
  await action.recover();
  expect(store.get(runId)?.stop?.phase).toBe("lead-ended");
  host.unconfirmedExit.clear();
  await action.recover();
  expect(store.get(runId)?.stop?.phase).toBe("complete");
});

it("leaves a stale terminal unconfirmed until the owner attests, then allows Return", async () => {
  const { itemId } = await seed({ stage: true });
  const host = nativeHost();
  host.staleAfterClose.add("member");
  const action = host.board();
  expect(await action.confirmCleanup(input)).toMatchObject({ ok: false, code: "refused" });
  expect(await action.execute(await action.prepare(input), owner("stale"))).toMatchObject({
    ok: true, failed: [{ name: "Builder", reason: "Terminal handle not found." }], canConfirmCleanup: true,
  });
  const log = new EventLog(namespace, { stateRoot: root });
  const sendBack = createReturnToFactory({ items, writer: new FactoryWriter(items, log, () => later), clock: () => later,
    project: async () => ({ root, settings: defaultFactorySettings(), flows: { development: { flow: FLOW_PRESETS.find(({ id }) => id === "development")!.flow } } }) });
  const takeBack = async () => sendBack({ itemId: itemId!, projectId, seq: (await items.get(itemId!))!.flow!.seq });
  expect(await takeBack()).toMatchObject({ ok: false, reason: "cleanup-pending" });
  expect(await action.confirmCleanup(input)).toMatchObject({ ok: true, failed: [] });
  await reload();
  expect(store.get(runId)?.stop?.targets.find(({ id }) => id === "member")?.receipt).toBe("owner-confirmed");
  expect(await takeBack()).toMatchObject({ ok: true });
});

it("refuses owner confirmation of a terminal that Orca still reports as live", async () => {
  await seed();
  const host = nativeHost();
  host.closeFailures.add("member");
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("still-live"))).toMatchObject({ ok: true, canConfirmCleanup: true });
  expect(await action.confirmCleanup(input)).toMatchObject({ ok: false, code: "refused", error: /Builder is still live/ });
  expect(store.get(runId)?.stop?.targets.find(({ id }) => id === "member")?.receipt).toBeUndefined();
  expect(host.runCli.mock.calls.filter(([args]) => args[1] === "close" && args[3] === "member")).toHaveLength(1);
});

it.each(["returned", "restarted"] as const)("stops a run whose launch stayed unresolved after the host call %s, then lets the owner account for it", async (how) => {
  await seed();
  const host = nativeHost();
  await store.admitAgentEffect(store.get(runId)!, { kind: "launch", id: "lost", name: "Lost builder launch" });
  await expect(host.board().prepare(input)).rejects.toThrow("still in progress");
  if (how === "returned") store.leaveAgentEffectUnresolved("lost");
  else await reload();
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("lost-launch"))).toMatchObject({
    ok: true, closed: 2, failed: [{ kind: "launch", name: "Lost builder launch" }], canConfirmCleanup: true,
  });
  expect(await action.confirmCleanup(input)).toMatchObject({ ok: true, failed: [] });
  expect(store.get(runId)).toMatchObject({ stop: { phase: "complete" } });
  expect(store.get(runId)?.pendingAgentEffects).toBeUndefined();
});

it("refuses owner confirmation while Orca cannot say whether the terminal is live", async () => {
  await seed();
  const host = nativeHost();
  host.closeFailures.add("member");
  const action = host.board();
  expect(await action.execute(await action.prepare(input), owner("unreachable"))).toMatchObject({ ok: true, canConfirmCleanup: true });
  const answer = host.runCli.getMockImplementation()!;
  for (const reply of [async () => { throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }); }, async () => ({}) as never]) {
    host.runCli.mockImplementation(reply);
    expect(await action.confirmCleanup(input)).toMatchObject({ ok: false });
    expect(store.get(runId)?.stop?.targets.find(({ id }) => id === "member")?.receipt).toBeUndefined();
  }
  host.runCli.mockImplementation(answer);
  host.terminals.delete("member");
  expect(await action.confirmCleanup(input)).toMatchObject({ ok: true, failed: [] });
});

it("stops a working one-off, releases claims, preserves derived outcome and only closes its agents", async () => {
  const { run } = await seed();
  expect(run.claims).toHaveLength(1);
  const file = join(path, "draft.txt");
  const head = join(path, "HEAD.fixture");
  await writeFile(file, "uncommitted\n");
  await writeFile(head, "ref: refs/heads/work-b\n");
  const other = { ...run, id: "R8D3B5E2B", leadAgentId: "term_other", leadCreatedAt: undefined };
  await store.create(other);
  const { board, interrupt } = services();
  const action = board();
  expect(await action.execute(await action.prepare(input), owner("stop-once"))).toEqual({ ok: true, worktreePath: path, closed: 2, failed: [] });
  expect(store.get(runId)).toMatchObject({ status: "closed", endReason: "stopped", endedAt: later, outcome: "cancelled", outcomeBy: "lead",
    outcomeNote: "Stopped by you", derivedOutcome: "done", claims: [], stop: { phase: "complete", operationId: "stop-once" } });
  expect(store.lead(leadId)?.endedAt).toBe(later);
  expect(store.get(other.id)?.status).toBe("active");
  expect(interrupt.mock.calls.map(([endpoint]) => endpoint.id)).toEqual(["member", leadId]);
  expect(await readFile(file, "utf8")).toBe("uncommitted\n");
  expect(await readFile(head, "utf8")).toBe("ref: refs/heads/work-b\n");
  expect(await items.all()).toEqual([]);
  await expect(action.prepare(input)).rejects.toThrow("already ended");
});

it("parks the exact item visit before the closure observer sees the save and replays one owner event", async () => {
  const { itemId } = await seed({ stage: true });
  const before = (await items.get(itemId!))!;
  const { board } = services();
  const action = board();
  const markers: Promise<unknown>[] = [];
  store.onChange = (id) => { if (id === runId && store.get(id)?.status === "closed") markers.push(items.get(itemId!).then((item) => item?.flow?.takenOver)); };
  expect(await action.execute(await action.prepare(input), owner("stop-stage"))).toMatchObject({ ok: true, closed: 2 });
  const observed = await Promise.all(markers);
  expect(observed.length).toBeGreaterThan(0);
  expect(observed).not.toContain(null);
  expect(observed[0]).toMatchObject({ reason: "stopped", cleanup: { finished: false, runId } });
  expect(await items.get(itemId!)).toMatchObject({ status: "needs", visits: before.visits, flow: { ...before.flow, takenOver: {
    reason: "stopped", worktreePath: path, cleanup: { finished: true, runId, leadId, workspaceId, operationId: "stop-stage" },
  } } });
  const events = new EventLog(namespace, { stateRoot: root });
  for (let i = 0; i < 2; i++) await items.replayFlowEvents((id, event, stamp) => events.appendOnce(id, event, stamp));
  expect((await events.list({ itemId })).events).toEqual([expect.objectContaining({ action: "stopped", actor: "user", runId })]);
});

it.each(["claim", "park", "close", "lead index", "host reply"])("restarts safely after interruption at %s", async (phase) => {
  const { itemId } = await seed({ stage: true });
  const host = services();
  const action = host.board();
  const prepared = await action.prepare(input);
  const fault = new Error(`Interrupted after ${phase}`);
  if (phase === "claim") {
    const claim = store.claimStop.bind(store);
    vi.spyOn(store, "claimStop").mockImplementation(async (...args) => { await claim(...args); throw fault; });
  } else if (phase === "park") {
    const lock = items.withFlowLock.bind(items);
    vi.spyOn(items, "withFlowLock").mockImplementation((task) => lock((save, lease) => task(async (...args) => { await save(...args); throw fault; }, lease)));
  } else if (phase === "close") {
    store.onChange = (id) => { if (id === runId && store.get(id)?.status === "closed") throw fault; };
  } else if (phase === "lead index") {
    const end = store.endStopLead.bind(store);
    vi.spyOn(store, "endStopLead").mockImplementation(async (...args) => { await end(...args); throw fault; });
  } else {
    const interrupt = host.interrupt.getMockImplementation()!;
    host.interrupt.mockImplementationOnce(async (...args) => {
      const receipt = await interrupt(...args);
      // Fail before acknowledgment: the host did close the endpoint, but no receipt reached disk.
      vi.spyOn(store, "mutate").mockRejectedValueOnce(fault);
      return receipt;
    });
  }
  const result = await action.execute(prepared, owner("replay"));
  expect(result.ok).toBe(["close", "lead index", "host reply"].includes(phase));
  if (!result.ok) expect(result.code).toBe("status-unknown");
  await reload();
  expect(store.get(runId)?.stop?.operationId).toBe("replay");
  const recovery = host.board();
  await recovery.recover();
  await recovery.recover();
  expect(store.get(runId)).toMatchObject({ endReason: "stopped", endedAt: later, stop: { phase: "complete", approvedAt: later, operationId: "replay" } });
  expect(store.lead(leadId)?.endedAt).toBe(later);
  expect((await items.get(itemId!))?.flow?.takenOver?.cleanup?.finished).toBe(true);
  expect(host.interrupt.mock.calls.map(([endpoint]) => endpoint.id)).toEqual(["member", leadId]);
});

it("retains named uncertain and unsupported targets while continuing other endpoint cleanup", async () => {
  await seed({ adopted: true });
  await store.mutate(runId, (run) => upsertMember(run, { agentId: "structured-agent-session-test", title: "Chat reviewer", role: "review", task: "Review" }, at));
  const { board, probe, interrupt } = services();
  probe.mockImplementation(async ({ id }) => id === "member" ? { reason: "Orca inventory disconnected" } : "live");
  const action = board();
  expect(await action.execute(await action.prepare(input), owner("incomplete"))).toEqual({ ok: true, worktreePath: path, closed: 0, canConfirmCleanup: true, failed: [
    { kind: "terminal", name: "Builder", reason: "Orca inventory disconnected" },
    { kind: "chat", name: "Chat reviewer", reason: "No verified scoped interruption is available for this chat." },
    { kind: "terminal", name: "Team lead", reason: "This is not a verified dedicated agent endpoint for this run." },
  ] });
  expect(interrupt).not.toHaveBeenCalled();
  await reload();
  expect(stopSummary(store.get(runId)!.stop!).failed.map(({ name }) => name)).toEqual(["Builder", "Chat reviewer", "Team lead"]);
  await expect(store.archiveRun(runId)).rejects.toThrow("pending Stop cleanup");
});

it("fences an attached dispatch only after the terminal closes; failures do not skip other agents", async () => {
  await seed();
  await store.setMember({ ...store.member("member")!, dispatchedFor: runId, dispatchId: "worker", orcaRunId: "native-run", orcaTaskId: "native-task" });
  const { board, probe, interrupt, fenceAttached, gone } = services();
  probe.mockImplementation(async ({ id }) => id === "worker" ? "attached-dispatch" : gone.has(id) ? "gone" : "live");
  const successful = interrupt.getMockImplementation()!;
  interrupt.mockResolvedValueOnce({ reason: "Close timed out" });
  fenceAttached.mockImplementation(async () => { expect(gone.has("member")).toBe(true); return "settled"; });
  const action = board();
  expect(await action.execute(await action.prepare(input), owner("external"))).toMatchObject({ ok: true, closed: 1, failed: [
    { name: "Builder", reason: "Close timed out" }, { kind: "dispatch", reason: "The attached agent has not been confirmed gone." },
  ] });
  expect(fenceAttached).not.toHaveBeenCalled();
  interrupt.mockImplementation(successful);
  await action.recover();
  expect(fenceAttached).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "worker", orcaRunId: "native-run", taskId: "native-task" }),
    expect.objectContaining({ runId, workspaceId }));
  expect(stopSummary(store.get(runId)!.stop!)).toEqual({ worktreePath: path, closed: 2, failed: [] });
});

it("accepts only one of two concurrent confirmations", async () => {
  await seed();
  const { board, interrupt } = services();
  const action = board();
  const first = await action.prepare(input);
  const second = await action.prepare(input);
  const [accepted, denied] = await Promise.all([action.execute(first, owner("first")), action.execute(second, owner("second"))]);
  expect(accepted.ok).toBe(true);
  expect(denied).toMatchObject({ ok: false, code: "refused" });
  expect(interrupt).toHaveBeenCalledTimes(2);
});

it.each(["lead-closed", "replaced"] as const)("refuses an older prepared Stop when %s wins the run queue", async (reason) => {
  await seed();
  const { board, interrupt } = services();
  const action = board();
  const prepared = await action.prepare(input);
  const closing = store.mutate(runId, (run) => endRun(run, { endReason: reason, now: later }));
  expect(await action.execute(prepared, owner("too-late"))).toMatchObject({ ok: false, code: "refused" });
  expect((await closing).endReason).toBe(reason);
  expect(interrupt).not.toHaveBeenCalled();
});

it("accounts only for previously admitted late endpoints and never closes a replacement lead", async () => {
  const { run } = await seed();
  const { board, interrupt } = services();
  const action = board();
  expect(await store.admitAgentEffect(run, { kind: "launch", id: "pending", name: "Late builder" })).toBe(true);
  const prepared = await action.prepare(input);
  const claim = store.claimStop.bind(store);
  vi.spyOn(store, "claimStop").mockImplementationOnce(async (...args) => {
    const accepted = await claim(...args);
    expect((await store.mutate(runId, (current) => endRun(current, { endReason: "replaced", now: later }))).status).toBe("active");
    await expect(store.create({ ...run, id: "R8D3B5E2B" })).rejects.toThrow("run is stopping");
    await store.setLead(lead({ createdAt: later, agentSessionId: "new-session", launchId: undefined }));
    return accepted;
  });
  expect(await action.execute(prepared, owner("late"))).toMatchObject({ ok: true, failed: [
    { name: "Team lead", reason: expect.stringContaining("different lead") }, { name: "Late builder" },
  ] });
  expect(await store.admitAgentEffect(run, { kind: "launch", id: "not-admitted", name: "Unrelated" })).toBe(false);
  await reload();
  await store.settleAgentEffect(runId, "not-admitted", { kind: "terminal", id: "unrelated", name: "Unrelated", launchId: "unrelated" });
  await store.settleAgentEffect(runId, "pending", { kind: "terminal", id: "late-member", name: "Late builder", launchId: "pending" });
  await board().recover();
  expect(store.lead(leadId)).toMatchObject({ agentSessionId: "new-session", endedAt: null });
  expect(interrupt.mock.calls.map(([endpoint]) => endpoint.id)).toEqual(["member", "late-member"]);
});

it.each(["immediate", "deferred", "owner-confirmed"] as const)("settles the unstarted role-check target after Stop and dispatch contention (%s)", async cleanup => {
  await seed();
  const run = await store.mutate(runId, current => ({ ...addTasks(current, [{ title: "Test", role: "qa" }], "lead", at).run,
    projectId, roleStart: { qa: { kind: "condition", text: "ready", command: "qa", check: "command" } } }));
  await mkdir(join(root, ".conductor"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1,
    commands: [{ id: "qa", name: "QA", line: "exit 0", timeoutMinutes: 1, scope: null }] }));
  const journal = new CommandResults(namespace, () => Date.parse(at), root);
  const adapter = { runInTerminal: vi.fn(async () => "command-terminal"), readTerminal: async () => [],
    terminalAlive: async () => true, closeTerminal: vi.fn(async () => {}) };
  const host = services();
  host.probe.mockImplementation(async ({ kind }) => kind === "role-check" ? "live" : "gone");
  const board = host.board();
  const whileLocked = async (attempt: () => Promise<void>) => {
    const lock = await acquireWorkLock(namespace, { stateRoot: root });
    try { await attempt(); } finally { await lock.release(); }
  };
  if (cleanup !== "immediate") {
    const cancel = journal.cancelPrepared.bind(journal);
    vi.spyOn(journal, "cancelPrepared")
      .mockImplementationOnce((context, claim) => whileLocked(() => cancel(context, claim)))
      .mockImplementationOnce((context, claim) => whileLocked(() => cancel(context, claim)));
  }
  const dispatch = journal.dispatch.bind(journal);
  vi.spyOn(journal, "dispatch").mockImplementationOnce(async context => {
    expect(await board.execute(await board.prepare(input), owner("stop-before-command"))).toMatchObject({
      ok: true, failed: [{ kind: "role-check", name: "Role start check: qa" }],
    });
    await whileLocked(() => dispatch(context));
  });
  const commands = new CommandRunner(adapter, () => Date.parse(at), journal);
  const advance = vi.fn(async () => {});
  const check = createRoleStartCheck({ store, commands, settings: readFactorySettings, advance, now: () => Date.parse(at) });
  await check.evaluate(run, "qa", { path, projectRoot: root });
  const stopTarget = () => store.get(runId)?.stop?.targets.find(target => target.kind === "role-check");
  let receipt = "gone";
  if (cleanup !== "immediate") {
    const recover = () => journal.recoverAutomated({ store, items, runner: commands, log: vi.fn() });
    expect(stopTarget()).toBeDefined();
    expect(stopTarget()?.receipt).toBeUndefined();
    await recover();
    expect(stopTarget()?.receipt).toBeUndefined();
    expect(await journal.executions()).toMatchObject([{ phase: "prepared", dispatching: false }]);
    if (cleanup === "owner-confirmed") {
      host.probe.mockImplementation(async ({ kind }) => kind === "role-check" ? { reason: "Terminal handle not found." } : "gone");
      expect(await board.confirmCleanup(input)).toMatchObject({ ok: true, failed: [] });
      receipt = "owner-confirmed";
      expect(stopTarget()?.receipt).toBe(receipt);
    }
    await recover(); // The Stop fence blocks re-evaluation; only automated recovery can finish cancellation.
    await recover();
  }
  await reload();
  expect(store.get(runId)).toMatchObject({ status: "closed", stop: { operationId: "stop-before-command" } });
  expect(stopTarget()?.receipt).toBe(receipt);
  await host.board().recover();
  expect(store.get(runId)?.stop?.phase).toBe("complete");
  expect(await journal.executions()).toEqual([]);
  expect(await journal.lastResult(projectId, "qa")).toBeNull();
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
  expect(adapter.closeTerminal).not.toHaveBeenCalled();
  expect(host.interrupt).not.toHaveBeenCalled();
  expect(advance).not.toHaveBeenCalled();
});

it("retains a late role-check receipt without interrupting the command terminal", async () => {
  await seed();
  const run = await store.mutate(runId, (current) => ({ ...addTasks(current, [{ title: "Test", role: "qa" }], "lead", at).run,
    roleStart: { qa: { kind: "condition", text: "ready", command: "qa", check: "command" } } }));
  let entered!: () => void;
  let reply!: () => void;
  const admitted = new Promise<void>((resolve) => { entered = resolve; });
  const returned = new Promise<void>((resolve) => { reply = resolve; });
  const settings = defaultFactorySettings();
  settings.commands.push({ id: "qa", name: "QA", line: "test", timeoutMinutes: 10, scope: null });
  const handle = { terminalId: "command-terminal", token: "check-marker", line: "test", startedAt: Date.parse(at), timeoutMinutes: 10 };
  const close = vi.fn(async () => {});
  const check = createRoleStartCheck({ store, advance: async () => {}, now: () => Date.parse(at),
    settings: async () => ({ ok: true, settings, path, source: "file", revision: "1" }),
    commands: { start: async (start) => { expect(await start.beforeLaunch?.()).toBe(true); entered(); await returned; return handle; },
      poll: async () => null, close },
  });
  const host = services();
  host.probe.mockImplementation(async ({ kind, id }) => kind === "role-check" && !host.gone.has(id) ? "live" : "gone");
  const pending = check.evaluate(run, "qa", { path, projectRoot: root });
  try {
    await Promise.race([admitted, pending.then(() => { throw new Error("The role check never reached its launch port."); })]);
    const action = host.board();
    expect(await action.execute(await action.prepare(input), owner("stop-check"))).toMatchObject({ ok: true,
      failed: [{ kind: "role-check", name: "Role start check: qa" }] });
    reply();
    await pending;
    await reload();
    const checkTarget = store.get(runId)?.stop?.targets.find((target) => target.kind === "role-check");
    expect(checkTarget?.token && JSON.parse(checkTarget.token).handle).toEqual(handle);
    host.gone.add(checkTarget!.id);
    await host.board().recover();
    expect(store.get(runId)?.stop?.phase).toBe("complete");
    expect(host.interrupt).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } finally { reply(); await pending; }
});

it("refuses spoofed selectors, starting, missing, archived and unbound runs without host cleanup", async () => {
  const { board, workspaces, probe } = services();
  const action = board();
  await expect(action.prepare({ runId: "../etc" })).rejects.toThrow("exact run id");
  await expect(action.prepare({ ...input, projectId })).rejects.toThrow("exact run id");
  await store.setLead(lead());
  await expect(action.prepare(input)).rejects.toThrow("not found");
  await seed({ bound: false });
  await expect(action.prepare(input)).rejects.toThrow("binding");
  await store.mutate(runId, (run) => endRun(run, { endReason: "lead-closed", now: later }));
  await store.archiveRun(runId);
  await expect(action.prepare(input)).rejects.toThrow("not found");
  expect(workspaces).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
});

it("rejects a stale item revision and CLI or cross-project execution before any Stop claim", async () => {
  const { itemId } = await seed({ stage: true });
  const { board, interrupt } = services();
  const action = board();
  const prepared = await action.prepare(input);
  expect(await action.execute(prepared, owner("cli", "cli"))).toMatchObject({ ok: false, code: "refused" });
  expect(await action.execute(prepared, { ...owner("other-project"), projectId: "project-a" })).toMatchObject({ ok: false, code: "refused" });
  const before = (await items.get(itemId!))!;
  await items.setFlowState(itemId!, { ...before.flow!, awaiting: { ...before.flow!.awaiting!, runId: "R8D3B5E2B" } }, "working", later);
  expect(await action.execute(prepared, owner("stale"))).toMatchObject({ ok: false, code: "refused" });
  expect(store.get(runId)?.stop).toBeUndefined();
  expect(interrupt).not.toHaveBeenCalled();
});
