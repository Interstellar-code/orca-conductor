import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type * as FsPromises from "node:fs/promises";
import { chmod, cp, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addPost, addTasks, createRun } from "../src/shared/collab";
import { resultChipText } from "../src/shared/command-result";
import type { ItemFlow, PendingEngineEffect } from "../src/shared/item-flow";
import { workItemFile } from "../src/shared/paths";
import { CommandRunner, type CommandClaim, type CommandContext, type CommandHandle } from "../src/worker/commands";
import { ManualCommands } from "../src/worker/command-manual";
import { createCommandResultFiles, resultTarget } from "../src/worker/command-result-file";
import { CommandResults, createRoleCommandAdmission, type AutomatedRecoveryCapability } from "../src/worker/command-results";
import * as atomicWrite from "../src/worker/atomic-write";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { readFactorySettings } from "../src/worker/factory-settings";
import { createRoleStartCheck } from "../src/worker/role-start-check";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const base = { projectId: "repo", commandId: "verify", actor: "conductor" as const, resultPolicy: "exit-only" as const };
const context: CommandContext = { ...base, invocationId: "inv-1", trigger: "block" };
const claim = { kind: "engine" as const, itemId: "item-1", effectId: "effect-1", visit: "visit-1" };
const settings = JSON.stringify({ version: 1, commands: [{ id: "verify", name: "Verify", line: "exit 0", scope: null, timeoutMinutes: 1 }] });
const done = { exitCode: 0, timedOut: false, durationMs: 42, completedAt: "2026-03-01T10:00:00.000Z" };
let root: string;
let dir: string;
let now: number;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-results-")));
  dir = join(root, "work");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), settings);
  now = Date.parse(done.completedAt);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

function terminal() {
  const calls: string[] = [];
  return {
    calls,
    runInTerminal: vi.fn(async (_cwd: string, _line: string, _title: string) => "terminal-1"),
    readTerminal: vi.fn(async (): Promise<string[]> => { calls.push("read"); return []; }),
    terminalAlive: vi.fn(async () => { calls.push("alive"); return true; }),
    closeTerminal: vi.fn(async () => { calls.push("close"); }),
  };
}

const results = () => new CommandResults(dir, () => now, root);

it("waits for the shared save window when reading command results", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const lock = await acquireWorkLock(dir, { stateRoot: root });
  const released = delayed(150, () => lock.release());
  try {
    await expect(journal.lastResult("repo", "verify")).resolves.toBeNull();
  } finally {
    await released;
  }
});

it("reports a busy command-results lock after the shared save window", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const lock = await acquireWorkLock(dir, { stateRoot: root });
  try {
    // The lock stays held past the shared window, so the read fails with the busy error.
    await expect(journal.lastResult("repo", "verify")).rejects.toBeInstanceOf(WorkLockBusyError);
  } finally {
    await lock.release();
  }
});

function delayed(ms: number, release: () => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    setTimeout(() => { release().then(resolve, reject); }, ms);
  });
}

async function receiptless(options: { legacy?: boolean; noTarget?: boolean; prepared?: boolean } = {}) {
  const currency = { bootstrap: async () => true };
  const items = new WorkItems(dir, { stateRoot: root });
  const attest = vi.fn<AutomatedRecoveryCapability["attest"]>();
  const reserve = vi.fn<AutomatedRecoveryCapability["reserve"]>(async () => ({ generation: "generation-1" }));
  const launch = vi.fn(async () => {});
  const host = { authority: "fake-host", reserve, launch };
  const journal = new CommandResults(dir, () => now, root, undefined, currency, { ...host, attest });
  await journal.initialize();
  const item = await items.create({ projectId: "repo", title: "Run check", kind: "bug", source: "manual" }, done.completedAt);
  const owner = { ...claim, itemId: item.id };
  const flow: ItemFlow = {
    workstream: "verify", block: "test", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
    sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: done.completedAt,
    lastResult: null, workspacePath: root, visit: owner.visit,
    pendingEffect: { id: owner.effectId, visit: owner.visit, type: "run-command", command: "verify", line: "exit 0",
      source: "named", mode: "run", onFail: "stop", timeoutMin: 1 },
  };
  const fence = { effectId: owner.effectId, visit: owner.visit, at: done.completedAt,
    admissionFence: { invocationId: context.invocationId, since: done.completedAt } };
  await items.setFlowState(item.id, flow, "working", done.completedAt, { expectedRevision: 0, launch: fence });
  const processEvidence = { pid: 12345, descendantPids: [12346] };
  const recoveryContext = { ...context, resultPolicy: "configured" as const };
  const resultFile = { base: dir, baseDev: "1", baseIno: "2", dev: "1", ino: "3", segments: ["output"] };
  const binding = { version: 1 as const, context: recoveryContext, claim: owner, cwd: root, token: "token-1",
    target: { ...(options.noTarget ? {} : { resultFile }), command: "verify", line: "exit 0", configRevision: "rev-1" } };
  const identity = { ...binding, generation: "generation-1" };
  await items.withFlowLock(async (_save, lease) => {
    await journal.prepareFlowDispatch(recoveryContext, owner, root, lease!);
    if (!options.noTarget) await journal.reserveTarget(recoveryContext, resultTarget(resultFile), lease!);
    if (options.legacy) return journal.fenceFlowDispatch(recoveryContext, owner, lease!, { state: "fenced" });
    if (options.prepared) return;
    const handoff = journal.recoveryHandoff(recoveryContext, owner, lease!, async () => {}, () => true)!;
    await handoff.dispatch(await handoff.prepare(binding));
  });
  const proof = { version: 1 as const, authority: "fake-host", proofId: "proof-1", validUntil: new Date(now + 1000).toISOString(),
    identity, startedAt: done.completedAt, processEvidence, descendantsTerminated: true as const,
    targetVerified: true as const, irrevocable: true as const,
    outcome: { kind: "terminated" as const, finalEvidenceAbsent: true as const } };
  const attestOther = vi.fn<AutomatedRecoveryCapability["attest"]>();
  const other = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false }, { ...host, attest: attestOther });
  const config = { revision: "rev-1" };
  return { items, item, flow, fence, binding, identity, proof, reserve, launch, attest, attestOther, journal, other, config,
    settle: (consume?: Parameters<CommandResults["settleReceiptless"]>[3]) =>
      journal.settleReceiptless(items, context.invocationId, async () => config.revision, consume) };
}

it.each(["unknown", "expired", "authority", "generation", "descendants", "target", "revision", "legacy"] as const)(
  "keeps the receiptless reservation on %s", async failure => {
    const h = await receiptless({ legacy: failure === "legacy" });
    const proof = structuredClone(h.proof);
    if (failure === "expired") proof.validUntil = done.completedAt;
    if (failure === "authority") proof.authority = "other-host";
    if (failure === "generation") proof.identity.generation = "reused-pid";
    if (failure === "descendants") proof.processEvidence = { ...proof.processEvidence, descendantPids: [proof.processEvidence.pid] };
    if (failure === "target") proof.identity.target.resultFile!.segments = ["different-target"];
    h.attest.mockImplementation(async () => {
      if (failure === "revision") {
        const snapshot = (await h.items.routeSnapshot(h.item.id))!;
        await h.items.setFlowState(h.item.id, { ...h.flow, seq: 2 }, "working", done.completedAt,
          { expectedRevision: snapshot.revision, launch: h.fence });
      }
      return failure === "unknown" ? null : proof;
    });
    const status = failure === "legacy" ? "ineligible" : failure === "revision" ? "fence-changed"
      : failure === "expired" || failure === "unknown" ? failure : "mismatch";
    await expect(h.settle()).resolves.toBe(status);
    const [row] = await h.other.verifiedExecutions();
    expect(row).toMatchObject({ dispatching: true, phase: "dispatching" });
    expect(row.settlement).toBeUndefined();
    expect(h.attest).toHaveBeenCalledTimes(failure === "legacy" ? 0 : 1);
  },
);

it.each([
  ["held", false], ["workspace", false], ["taken-over", false], ["terminal", false], ["ended", false], ["shipped", false],
  ["workspace-window", true], ["config-window", true],
] as const)("keeps the dispatch on HOLD when recovery encounters %s (during proof window: %s)", async (failure, duringWindow) => {
  const h = await receiptless();
  const ineligible: Partial<ItemFlow> | undefined = ({
    held: { held: { since: done.completedAt, reason: "paused", next: { workstream: "verify", block: "test" } } },
    workspace: { workspacePath: dir },
    "taken-over": { takenOver: { at: done.completedAt, worktreePath: root } },
    terminal: { terminal: "shipped" },
    "workspace-window": { workspacePath: dir },
    "config-window": undefined,
  } as Record<string, Partial<ItemFlow> | undefined>)[failure];
  const status: "working" | "ended" | "shipped" = failure === "ended" ? "ended" : failure === "shipped" ? "shipped" : "working";
  const before = (await h.items.routeSnapshot(h.item.id))!;
  if (!duringWindow) {
    await h.items.setFlowState(h.item.id, { ...h.flow, ...ineligible }, status, done.completedAt,
      { expectedRevision: before.revision, launch: h.fence });
  }
  h.attest.mockImplementation(async () => {
    const proof = structuredClone(h.proof);
    const snapshot = (await h.items.routeSnapshot(h.item.id))!;
    expect(snapshot).toEqual(before);
    expect(h.config.revision).toBe(proof.identity.target.configRevision);
    if (failure === "workspace-window") {
      await h.items.setFlowState(h.item.id, { ...h.flow, workspacePath: dir }, "working", done.completedAt,
        { expectedRevision: before.revision, launch: h.fence });
    }
    if (failure === "config-window") h.config.revision = "rev-2";
    return proof;
  });
  await expect(h.settle()).resolves.toBe("fence-changed");
  expect(h.attest).toHaveBeenCalledTimes(duringWindow ? 1 : 0);
  const after = (await h.items.routeSnapshot(h.item.id))!;
  expect(after.launch).toEqual(h.fence);
  expect(after.item.status).toBe(status);
  expect(after.item.flow?.pendingEffect).toEqual(h.flow.pendingEffect);
  if (failure === "terminal" || failure === "shipped") {
    expect(after.item.flow?.terminal).toBe(failure === "terminal" ? "shipped" : undefined);
  }
  if (failure === "workspace-window") expect(after.item.flow?.workspacePath).toBe(dir);
  if (failure === "config-window") {
    expect(h.config.revision).toBe("rev-2");
    expect(after).toEqual(before);
  }
  expect((await h.other.verifiedExecutions())[0].settlement).toBeUndefined();
});

it("retains recovery-owned reservations against generic release, finish and cleanup", async () => {
  const h = await receiptless();
  const before = await h.journal.verifiedExecutions();
  await h.journal.release(context.invocationId);
  await h.journal.finish(h.identity.context, done, "passed");
  await h.journal.cleanup({ terminalId: "terminal", token: h.identity.token, line: "exit 0", startedAt: now,
    timeoutMinutes: 1, context: h.identity.context }, true);
  expect(await h.journal.verifiedExecutions()).toEqual(before);
  expect(await h.journal.lastResult("repo", "verify")).toBeNull();
});
it.each(["transport", "invalid-observation"] as const)("keeps the dispatch on HOLD for %s", async failure => {
  const h = await receiptless();
  if (failure === "invalid-observation") await expect(h.journal.revise(context.invocationId, row => { row.observation = done; })).rejects.toThrow();
  h.attest.mockImplementation(async () => {
    if (failure === "transport") throw new Error("host disconnected");
    return h.proof;
  });
  await expect(h.settle()).resolves.toBe(failure === "transport" ? "transport-failure" : "termination-only");
  expect((await h.other.verifiedExecutions())[0].settlement).toBeUndefined();
});

it("rejects a file verdict without a pinned target at proof and selection", async () => {
  const h = await receiptless({ noTarget: true });
  h.attest.mockResolvedValue({ ...h.proof, outcome: { kind: "result", result: { ...done, fileVerdict: "pass" } } });
  await expect(h.settle()).resolves.toBe("mismatch");
  expect((await h.other.verifiedExecutions())[0].settlement).toBeUndefined();
});
it("selects a concurrent authenticated final observation over host evidence and retains a later contradiction", async () => {
  const h = await receiptless();
  const finalResult = { ...done, fileVerdict: "pass" as const };
  const observed = { ...done, exitCode: 7, fileVerdict: "fail" as const };
  const finalProof = { ...h.proof, outcome: { kind: "result" as const, result: finalResult } };
  h.attestOther.mockResolvedValueOnce({ ...finalProof, outcome: { kind: "result", result: observed } });
  h.attest.mockImplementationOnce(async () => {
    await h.other.observeRecoveryFinal(h.items, h.identity.context.invocationId);
    return h.proof;
  });
  await expect(h.settle()).resolves.toBe("settled");
  h.attestOther.mockResolvedValueOnce({ ...finalProof, identity: { ...h.identity, token: "wrong-token" },
    outcome: { kind: "result", result: { ...finalResult, exitCode: 8 } } });
  await h.other.observeRecoveryFinal(h.items, h.identity.context.invocationId);
  h.attestOther.mockResolvedValue(finalProof);
  await h.other.observeRecoveryFinal(h.items, h.identity.context.invocationId);
  await h.other.observeRecoveryFinal(h.items, h.identity.context.invocationId);
  const [row] = await h.other.verifiedExecutions();
  expect(row.settlement).toMatchObject({ outcome: { kind: "result", result: observed }, contradictions: [finalResult] });
  expect(await h.other.lastResult("repo", "verify")).toBeNull();
  expect((await h.items.routeSnapshot(h.item.id))?.item.flow?.pendingEffect).toEqual(h.flow.pendingEffect);
});

it.each(["terminated", "result"] as const)("persists exact host %s evidence, retaining the reservation", async kind => {
  const h = await receiptless();
  const outcome = kind === "terminated" ? h.proof.outcome : { kind, result: { ...done, fileVerdict: "pass" as const } };
  h.attest.mockResolvedValue({ ...h.proof, outcome });
  await h.settle();
  await h.settle();
  expect(h.attest).toHaveBeenCalledTimes(2);
  const [row] = await h.other.verifiedExecutions();
  expect(row.dispatching).toBe(true);
  if (kind === "terminated") expect(row.settlement).toBeUndefined();
  else expect(row.settlement?.outcome).toEqual(outcome);
});

it.each(["pending", "journal", "committed"] as const)("keeps receiptless settlement fail-closed when %s write fails", async boundary => {
  const h = await receiptless();
  h.attest.mockResolvedValue({ ...h.proof, outcome: { kind: "result", result: { ...done, fileVerdict: "pass" } } });
  const original = atomicWrite.writeAtomic;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    const [path, body] = args;
    const value = JSON.parse(String(body));
    const phase = String(path).endsWith("command-results.json") ? "journal" : value.state;
    if (phase === boundary) throw new Error("settlement write interrupted");
    return original(...args);
  });
  try { await expect(h.settle()).rejects.toThrow("settlement write interrupted"); }
  finally { fault.mockRestore(); }
  if (boundary === "pending") {
    expect(await h.other.verifiedExecutions()).toMatchObject([{ dispatching: true }]);
    expect((await h.other.verifiedExecutions())[0].settlement).toBeUndefined();
  } else {
    await expect(h.other.verifiedExecutions()).rejects.toThrow(/unavailable/i);
  }
  expect((await h.items.routeSnapshot(h.item.id))?.item.flow?.pendingEffect).toEqual(h.flow.pendingEffect);
});
it("retries a lost reserve reply with the same frozen input and never redispatches after a lost launch reply", async () => {
  const h = await receiptless({ prepared: true });
  h.reserve.mockRejectedValueOnce(new Error("lost reserve reply"));
  const fence = vi.fn(async () => {});
  const attempt = (journal: CommandResults, binding = h.binding) => h.items.withFlowLock(async (_save, lease) => {
    const handoff = journal.recoveryHandoff(h.identity.context, h.identity.claim, lease!, fence, () => true)!;
    const bound = await handoff.prepare(binding);
    await handoff.dispatch(bound);
    await handoff.launch(bound);
  });
  await expect(attempt(h.journal)).rejects.toThrow("lost reserve reply");
  expect(fence).not.toHaveBeenCalled();
  await expect(attempt(h.other, { ...h.binding, token: "different" })).rejects.toThrow("preparation changed");
  expect(h.reserve).toHaveBeenCalledOnce();
  h.launch.mockRejectedValueOnce(new Error("lost launch reply"));
  await expect(attempt(h.other)).rejects.toThrow("lost launch reply");
  expect(h.reserve.mock.calls[0]).toEqual(h.reserve.mock.calls[1]);
  await expect(attempt(h.other)).rejects.toThrow("preparation changed");
  expect(fence).toHaveBeenCalledOnce();
  expect(h.launch).toHaveBeenCalledOnce();
  expect(await h.settle()).toBe("unknown");
  expect(await h.other.verifiedExecutions()).toMatchObject([{ dispatching: true, recoveryIdentity: h.identity }]);
});

it.each(["item", "retire", "clear"] as const)("keeps the correct recovery cutoff when %s persistence fails", async boundary => {
  const h = await receiptless();
  const final = { ...done, fileVerdict: "pass" as const };
  h.attest.mockResolvedValue({ ...h.proof, outcome: { kind: "result", result: final } });
  let committedAck: Parameters<WorkItems["clearRecoveryAck"]>[0] | undefined;
  const original = atomicWrite.writeAtomic;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    const [path, body] = args;
    const value = JSON.parse(String(body));
    const itemWrite = String(path).endsWith(`/items/${h.item.id}.json`);
    if ((boundary === "item" && itemWrite && value.recoveryAcks?.length)
      || (boundary === "clear" && itemWrite && !value.recoveryAcks)
      || (boundary === "retire" && value.state === "pending" && committedAck)) throw new Error("interrupted recovery");
    return original(...args);
  });
  try {
    await expect(h.settle(async (save, snapshot, ack) => {
      await save(h.item.id, null, "shipped", done.completedAt, { expectedRevision: snapshot.revision, recoveryAck: ack,
        events: [{ operationId: ack.operationId, at: done.completedAt, event: { kind: "command", action: "finished",
          actor: "conductor", text: "Recovered", data: { recovered: true, exitCode: done.exitCode, durationMs: done.durationMs } } }] });
      committedAck = ack;
      return true;
    })).rejects.toThrow("interrupted recovery");
  } finally { fault.mockRestore(); }
  const contrast = { ...final, fileVerdict: "fail" as const };
  h.attestOther.mockResolvedValue({ ...h.proof, outcome: { kind: "result", result: contrast } });
  await h.other.observeRecoveryFinals(h.items, invocationId => { throw new Error(`Unexpected integrity HOLD: ${invocationId}`); });
  if (boundary === "item") {
    expect(await h.items.get(h.item.id)).toMatchObject({ status: "working", flow: { pendingEffect: h.flow.pendingEffect } });
    expect(await h.settle()).toBe("row-changed");
    expect(await h.other.recoveryContradictions()).toMatchObject([{ beforeCommit: [contrast], afterCommit: [] }]);
    return;
  }
  expect(await h.items.get(h.item.id)).toMatchObject({ status: "shipped" });
  await h.items.withFlowLock(async (_save, lease) => {
    const ack = await h.items.recoveryAck(h.item.id, context.invocationId, lease!);
    expect(ack).toEqual(committedAck);
    expect(await h.other.retireRecovery(h.items, { ...ack!, binding: { ...ack!.binding, generation: "wrong" } }, lease!)).toBe("hold");
    expect(await h.other.retireRecovery(h.items, ack!, lease!)).toBe(boundary === "clear" ? "already-retired-exact" : "retired");
  });
  await h.other.replayRecoveryAcks(h.items);
  expect(await h.other.verifiedExecutions()).toEqual([]);
  expect(await h.other.recoveryContradictions()).toMatchObject([{ beforeCommit: [], afterCommit: [contrast] }]);
  await h.items.withFlowLock(async (_save, lease) => {
    expect(await h.items.recoveryAck(h.item.id, context.invocationId, lease!)).toBeUndefined();
  });
});

it("reports a durable outcome mismatch without changing either record or retiring the reservation", async () => {
  const h = await receiptless();
  const selected = { ...done, fileVerdict: "pass" as const };
  const committed = { ...done, fileVerdict: "fail" as const };
  const proof = { ...h.proof, outcome: { kind: "result" as const, result: selected } };
  h.attest.mockResolvedValue(proof);
  await h.settle(async (save, snapshot, ack) => {
    await save(h.item.id, null, "shipped", done.completedAt, {
      expectedRevision: snapshot.revision, recoveryAck: { ...ack, outcome: { kind: "result", result: committed } },
      events: [{ operationId: ack.operationId, at: done.completedAt, event: { kind: "command", action: "finished",
        actor: "conductor", text: "Recovered", data: { recovered: true, exitCode: done.exitCode, durationMs: done.durationMs } } }],
    });
    return true;
  });
  const rows = await h.other.verifiedExecutions();
  h.attestOther.mockResolvedValue(proof);
  const report = vi.fn();
  await h.other.observeRecoveryFinals(h.items, report);
  await h.other.replayRecoveryAcks(h.items);
  expect(report).toHaveBeenCalledExactlyOnceWith(context.invocationId);
  expect(await h.other.verifiedExecutions()).toEqual(rows);
  await h.items.withFlowLock(async (_save, lease) => {
    expect(await h.items.recoveryAck(h.item.id, context.invocationId, lease!)).toMatchObject({ outcome: { result: committed } });
  });
});

async function launch(journal: CommandResults, adapter: ReturnType<typeof terminal>, id = context.invocationId) {
  const receipt = await new CommandRunner(adapter, () => now, journal)
    .start({ path: root, projectRoot: root, commandId: "verify", context: { ...context, invocationId: id }, claim });
  adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${receipt.token}] exit 0\n`]);
  return receipt;
}

it.each(["journal", "witness"] as const)("refuses unreadable %s without replacing state", async kind => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const witness = (await readdir(root)).find(name => name.startsWith("command-witness-"));
  if (!witness) throw new Error("Missing witness");
  const target = kind === "journal" ? join(dir, "command-results.json") : join(root, witness);
  const before = await readFile(target);
  let hits = 0;
  vi.resetModules();
  vi.doMock("node:fs/promises", async importOriginal => {
    const fs = await importOriginal<typeof FsPromises>();
    return { ...fs, readFile: (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]) === target) { hits++; return Promise.reject(Object.assign(new Error("permission denied"), { code: "EACCES" })); }
      return fs.readFile(...args);
    } };
  });
  try {
    // A fresh module load is required to bind the test-only filesystem fault.
    const { CommandResults: IsolatedResults } = await import("../src/worker/command-results");
    const isolated = new IsolatedResults(dir, () => now, root, undefined, { bootstrap: async () => false });
    await expect(isolated.verifiedExecutions()).rejects.toMatchObject({ code: "EACCES" });
    await expect(isolated.reserve(context)).rejects.toMatchObject({ code: "EACCES" });
    const adapter = terminal();
    const runner = new CommandRunner(adapter, () => now, isolated);
    await expect(runner.start({ path: root, projectRoot: root, commandId: "verify", context, claim })).rejects.toThrow();
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(await readFile(target)).toEqual(before);
  } finally { vi.doUnmock("node:fs/promises"); vi.resetModules(); }
});

it("requires bootstrap proof and detects a restored journal across restart", async () => {
  const denied = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  await expect(denied.reserve(context)).rejects.toThrow("Command state is unavailable");
  const bootstrap = vi.fn(async ({ namespace, journal }: { namespace: string; journal: string | null }) => namespace === dir && journal === null);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.reserve(context);
  const old = await readFile(join(dir, "command-results.json"), "utf8");
  await journal.finish(context, done, "passed");
  await writeFile(join(dir, "command-results.json"), old);
  const restarted = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await expect(restarted.executions()).rejects.toThrow("Command state is unavailable");
  await expect(restarted.reserve({ ...context, invocationId: "inv-2" })).rejects.toThrow("Command state is unavailable");
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("rejects a restored entire namespace after an uncertain dispatch when the external witness is current", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const backup = join(root, "namespace-backup");
  await cp(dir, backup, { recursive: true });
  await journal.reserve(context, claim);
  await journal.dispatch(context);
  await journal.startFailed(context, false, true);
  await rm(dir, { recursive: true, force: true });
  await cp(backup, dir, { recursive: true });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  await expect(restarted.verifiedExecutions()).rejects.toThrow("Command state is unavailable");
  await expect(restarted.reserve({ ...context, invocationId: "another" }, claim))
    .rejects.toThrow("Command state is unavailable");
});

it("initializes a proven new journal before read and first reservation", async () => {
  const bootstrap = vi.fn(async ({ namespace, journal }: { namespace: string; journal: string | null }) => namespace === dir && journal === null);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.initialize();
  expect(await journal.executions()).toEqual([]);
  await journal.reserve(context);
  expect((await journal.executions())[0]?.context).toEqual(context);
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it.each([1, 2, 3])("fails closed after a journal write fault at boundary %i", async (boundary) => {
  const bootstrap = async () => true;
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.initialize();
  const write = atomicWrite.writeAtomic;
  let calls = 0;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    calls++;
    await write(...args);
    if (calls === boundary) throw new Error("injected crash");
  });
  await expect(journal.reserve(context)).rejects.toThrow("injected crash");
  fault.mockRestore();
  const restarted = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  if (boundary < 3) {
    await expect(restarted.executions()).rejects.toThrow("Command state is unavailable");
    await expect(restarted.reserve({ ...context, invocationId: "inv-2" })).rejects.toThrow("Command state is unavailable");
  } else {
    expect((await restarted.executions())[0]?.context).toEqual(context);
  }
});

it.each([1, 2, 3])("recovers safely after initialization write boundary %i", async (boundary) => {
  const bootstrap = vi.fn(async () => true);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  const write = atomicWrite.writeAtomic;
  let calls = 0;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    calls++;
    await write(...args);
    if (calls === boundary) throw new Error("injected crash");
  });
  await expect(journal.initialize()).rejects.toThrow("injected crash");
  fault.mockRestore();
  const restarted = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  if (boundary < 3) {
    await expect(restarted.initialize()).rejects.toThrow("Command state is unavailable");
    await expect(restarted.executions()).rejects.toThrow("Command state is unavailable");
  } else {
    await restarted.initialize();
    expect(await restarted.executions()).toEqual([]);
    await restarted.reserve(context);
  }
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it.each([1, 2])("fails safely after legacy migration witness boundary %i", async (boundary) => {
  await results().reserve(context);
  const saved = await readFile(join(dir, "command-results.json"), "utf8");
  const bootstrap = vi.fn(async (observed: { namespace: string; journal: string | null }) => observed.namespace === dir && observed.journal === saved);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  const write = atomicWrite.writeAtomic;
  let calls = 0;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    calls++;
    await write(...args);
    if (calls === boundary) throw new Error("injected crash");
  });
  await expect(journal.initialize()).rejects.toThrow("injected crash");
  fault.mockRestore();
  const restarted = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  if (boundary === 1) {
    await expect(restarted.executions()).rejects.toThrow("Command state is unavailable");
    await expect(restarted.initialize()).rejects.toThrow("Command state is unavailable");
  } else {
    await restarted.initialize();
    expect((await restarted.executions())[0]?.context).toEqual(context);
  }
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it.each(["journal", "witness"].flatMap(file => ["mode", "symlink", "hardlink", "corrupt"].map(damage => [file, damage] as const)))(
  "blocks verified reads and reservations on unsafe or corrupt %s (%s) after restart", async (file, damage) => {
    const bootstrap = vi.fn(async () => true);
    const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
    await journal.reserve(context, claim);
    const name = (await readdir(root)).find(entry => entry.startsWith("command-witness-"));
    if (!name) throw new Error("Missing witness.");
    const path = file === "journal" ? join(dir, "command-results.json") : join(root, name);
    if (damage === "mode") await chmod(path, 0o666);
    else if (damage === "hardlink") await link(path, join(root, "foreign-state"));
    else if (damage === "symlink") {
      const copy = join(root, "foreign-state");
      await cp(path, copy);
      await rm(path);
      await symlink(copy, path);
    } else await writeFile(path, "{broken");
    const before = await lstat(path);
    const contents = await readFile(path, "utf8");
    const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap });
    await expect(reopened.verifiedExecutions()).rejects.toThrow();
    await expect(reopened.reserve({ ...context, invocationId: "inv-2" }, claim)).rejects.toThrow();
    expect(await lstat(path)).toMatchObject({ mode: before.mode, ino: before.ino, nlink: before.nlink });
    expect(await readFile(path, "utf8")).toBe(contents);
    expect(bootstrap).toHaveBeenCalledTimes(1);
  },
);

it("does not recreate a missing initialized journal even with bootstrap proof available", async () => {
  const bootstrap = vi.fn(async () => true);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.reserve(context, claim);
  const path = join(dir, "command-results.json");
  await rm(path);
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await expect(reopened.initialize()).rejects.toThrow("Command state is unavailable");
  await expect(reopened.reserve({ ...context, invocationId: "inv-2" }, claim)).rejects.toThrow("Command state is unavailable");
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("does not attest a legacy journal with valid JSON but invalid schema", async () => {
  await results().reserve(context, claim);
  const path = join(dir, "command-results.json");
  const invalid = JSON.stringify({ version: 1, active: null, latest: [], removals: [] });
  await writeFile(path, invalid);
  const bootstrap = vi.fn(async ({ journal }: { journal: string | null }) => journal === invalid);
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await expect(reopened.initialize()).rejects.toThrow();
  await expect(reopened.reserve({ ...context, invocationId: "inv-2" }, claim)).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe(invalid);
  expect((await readdir(root)).some(name => name.startsWith("command-witness-"))).toBe(false);
});

it("serializes concurrent witness initialization without replacing the first journal", async () => {
  const bootstrap = vi.fn(async () => true);
  const first = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  const second = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  // A bounded lock attempt may legitimately return busy on a slow filesystem.
  const attempts = await Promise.allSettled([first.initialize(), second.initialize()]);
  expect(attempts.some(attempt => attempt.status === "fulfilled")).toBe(true);
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.status === "fulfilled") continue;
    expect(attempt.reason).toBeInstanceOf(WorkLockBusyError);
    await (index === 0 ? first : second).initialize();
  }
  await first.reserve(context);
  expect((await second.executions())[0]?.context).toEqual(context);
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("serializes a competing writer behind a live flow lease without losing either reservation", async () => {
  const bootstrap = async () => true;
  const first = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  const second = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  const items = new WorkItems(dir, { stateRoot: root });
  await first.initialize();
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    const competing = second.reserve({ ...context, invocationId: "inv-2" }, { ...claim, itemId: "item-2" });
    const rejected = expect(competing).rejects.toBeInstanceOf(WorkLockBusyError);
    await first.reserve(context, claim, lease);
    expect((await first.executions(lease)).map((row) => row.context.invocationId)).toEqual(["inv-1"]);
    await rejected;
  });
  await second.reserve({ ...context, invocationId: "inv-2" }, { ...claim, itemId: "item-2" });
  expect((await first.executions()).map((row) => row.context.invocationId).sort()).toEqual(["inv-1", "inv-2"]);
});

it("refuses a spawned witness writer while a flow lease owns the namespace", async () => {
  const bootstrap = async () => true;
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.initialize();
  const exe = join(root, "witness-contender.cjs");
  const source = fileURLToPath(new URL("../src/worker/command-results.ts", import.meta.url));
  await build({ stdin: { contents: `
    const { CommandResults } = require(${JSON.stringify(source)});
    const [dir, root, json] = process.argv.slice(2);
    const journal = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => true });
    const context = JSON.parse(json);
    journal.reserve(context).then(() => process.exit(3), error => {
      console.error(error.name);
      process.stdin.once("data", () => journal.reserve(context).then(() => process.exit(0), err => {
        console.error(err); process.exit(2);
      }));
    });
  `, resolveDir: dirname(source) }, bundle: true, platform: "node", format: "cjs", outfile: exe });
  const items = new WorkItems(dir, { stateRoot: root });
  let child!: ChildProcess;
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    child = spawn(process.execPath, [exe, dir, root, JSON.stringify({ ...context, invocationId: "inv-2" })],
      { stdio: ["pipe", "ignore", "pipe"] });
    const [error] = await once(child.stderr!, "data");
    expect(String(error)).toContain("WorkLockBusyError");
    await journal.reserve(context, claim, lease);
  });
  const exited = once(child, "exit");
  child.stdin!.end("retry");
  expect(await exited).toEqual([0, null]);
  expect((await journal.executions()).map((row) => row.context.invocationId).sort()).toEqual(["inv-1", "inv-2"]);
});

it.each(["waiting", "fenced"] as const)("resumes only a prepared flow reservation after a crash with the item %s", async (state) => {
  const currency = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, currency);
  const items = new WorkItems(dir, { stateRoot: root });
  await journal.initialize();
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {
      throw new Error("interrupted at item fence");
    } })).rejects.toThrow("interrupted at item fence");
    expect(await journal.executions(lease)).toMatchObject([{ context, claim, phase: "prepared", dispatching: false }]);
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, currency);
  const saved = vi.fn(async () => {});
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    const itemFence = state === "waiting" ? { state, persistFence: saved } as const : { state } as const;
    await expect(restarted.fenceFlowDispatch(context, { ...claim, visit: "different" }, lease, itemFence))
      .rejects.toThrow("preparation could not be verified");
    await restarted.fenceFlowDispatch(context, claim, lease, itemFence);
    await expect(restarted.fenceFlowDispatch(context, claim, lease, { state: "fenced" }))
      .rejects.toThrow("preparation could not be verified");
  });
  expect(saved).toHaveBeenCalledTimes(state === "waiting" ? 1 : 0);
  expect(await restarted.executions()).toMatchObject([{ context, phase: "dispatching", dispatching: true }]);
});

it("prepares a verified file before flow dispatch and never falls back to exit-code-only polling", async () => {
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "verify", name: "Verify", line: "exit 0", scope: null, timeoutMinutes: 1, resultFile: true },
  ] }));
  const files = await createCommandResultFiles({ dir, runtime: { nodeExecutable: process.execPath, supportsEval: true },
    checkouts: async () => [root], verifyRun: async () => true });
  if (!files) throw new Error("Missing verified file runtime.");
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, files, proof);
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const named = { ...context, runId: "R00000001", resultPolicy: "configured" as const };
  const cwd = join(root, "worktree");
  await mkdir(cwd);
  await journal.initialize();
  const input = { path: cwd, projectRoot: root, commandId: named.commandId, context: named };
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.prepareFlowDispatch(named, claim, cwd, lease);
    const runner = new CommandRunner(adapter, () => now, journal);
    await expect(runner.startAdmittedFlow(input, {
      reserveTarget: target => journal.reserveTarget(named, target, lease),
      dispatch: () => journal.fenceFlowDispatch(named, claim, lease, { state: "waiting", persistFence: async () => {
        expect(await journal.executions(lease)).toMatchObject([{ phase: "prepared", resultTarget: expect.any(String) }]);
        throw new Error("interrupted before item fence");
      } }), authorized: () => true, accepted: handle => journal.acceptFlowReceipt(named, handle, lease),
    })).rejects.toThrow("interrupted before item fence");
  });
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
  const restarted = new CommandResults(dir, () => now, root, files, proof);
  const runner = new CommandRunner(adapter, () => now, restarted);
  const handle = await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await restarted.prepareFlowDispatch(named, claim, cwd, lease);
    return runner.startAdmittedFlow(input, { reserveTarget: target => restarted.reserveTarget(named, target, lease),
      dispatch: () => restarted.fenceFlowDispatch(named, claim, lease, { state: "waiting", persistFence: async () => {} }),
      authorized: () => true, accepted: receipt => restarted.acceptFlowReceipt(named, receipt, lease) });
  });
  expect(adapter.runInTerminal).toHaveBeenCalledOnce();
  expect(handle.resultLocator).toBeDefined();
  adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
  expect(await runner.poll(handle, false)).toMatchObject({ exitCode: 0, fileVerdict: "unclear" });
});

it("reuses an exact prepared result target under the flow lease after restart", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  const items = new WorkItems(dir, { stateRoot: root });
  await journal.initialize();
  const target = join(root, "result.json");
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.prepareFlowDispatch(context, claim, root, lease);
    await journal.reserveTarget(context, target, lease);
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await restarted.prepareFlowDispatch(context, claim, root, lease);
    await expect(restarted.reserveTarget(context, join(root, "different.json"), lease)).rejects.toThrow("already reserved");
    await restarted.reserveTarget(context, target, lease);
    await restarted.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {
      expect(await restarted.executions(lease)).toMatchObject([{ phase: "prepared", resultTarget: target }]);
    } });
    await expect(restarted.prepareFlowDispatch(context, claim, root, lease)).rejects.toThrow("preparation could not be verified");
  });
});

it("holds an uncertain inline worktree and effect across restart without writing Settings history", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  const items = new WorkItems(dir, { stateRoot: root });
  const inline = { ...context, commandId: "inline:effect-1" };
  await journal.initialize();
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.prepareFlowDispatch(inline, claim, root, lease, "waiting", true);
    await journal.fenceFlowDispatch(inline, claim, lease, { state: "waiting", persistFence: async () => {} });
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(restarted.prepareFlowDispatch(inline, claim, root, lease, "fenced", true)).rejects.toThrow("preparation could not be verified");
    await expect(restarted.prepareFlowDispatch({ ...inline, invocationId: "next-inline" }, claim, join(root, "other"), lease,
      "waiting", true)).rejects.toMatchObject({ code: "already-running" });
    await expect(restarted.prepareFlowDispatch({ ...context, invocationId: "next-named" }, { ...claim, effectId: "named" }, root,
      lease)).rejects.toMatchObject({ code: "already-running" });
  });
  await restarted.finish(inline, { exitCode: null, timedOut: false, durationMs: 0 }, "interrupted", true);
  expect(await restarted.lastResult(inline.projectId, inline.commandId)).toBeNull();
});

it("reconciles only the exact durable flow receipt after restart without dispatch", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  const items = new WorkItems(dir, { stateRoot: root });
  const handle = { terminalId: "terminal", token: "receipt", line: "exit 0", startedAt: now, timeoutMinutes: 1, context };
  await journal.initialize();
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {} });
    expect(await journal.reconcileFlowReceipt(context.projectId, context.invocationId, claim, lease)).toBeNull();
    await journal.acceptFlowReceipt(context, handle, lease);
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    expect(await restarted.reconcileFlowReceipt("wrong-project", context.invocationId, claim, lease)).toBeNull();
    expect(await restarted.reconcileFlowReceipt(context.projectId, context.invocationId, { ...claim, visit: "wrong-visit" }, lease)).toBeNull();
    expect(await restarted.reconcileFlowReceipt(context.projectId, context.invocationId, claim, lease)).toEqual(handle);
    await expect(restarted.fenceFlowDispatch(context, claim, lease, { state: "fenced" })).rejects.toThrow("preparation could not be verified");
  });
});

it("atomically reserves a run and prevents same-run and same-worktree contention across restart", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "one" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    await expect(journal.reserveRun({ ...manual, invocationId: "two" }, join(root, "other"), { ...status, invocationId: "two" }, lease)).rejects.toMatchObject({ code: "already-running" });
    await expect(journal.reserveRun({ ...manual, invocationId: "three", runId: "R00000002" }, root,
      { ...status, invocationId: "three", runId: "R00000002" }, lease)).rejects.toMatchObject({ code: "already-running" });
    await journal.reserveRun({ ...manual, invocationId: "four", runId: "R00000002" }, join(root, "other"),
      { ...status, invocationId: "four", runId: "R00000002" }, lease);
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  expect(await restarted.verifiedRunStatus(manual.runId)).toEqual(status);
  expect(await restarted.verifiedExecutions()).toMatchObject([{ context: manual, cwd: root }, { context: { invocationId: "four" } }]);
});

it("rejects an operation replay after completion, a later run, and journal restart", async () => {
  const proof = { bootstrap: async () => true };
  let journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "once" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  const items = new WorkItems(dir, { stateRoot: root });
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    await journal.cancelPreparedRun(manual, lease);
    expect(await journal.verifiedRunStatus(manual.runId, lease)).toMatchObject({ state: "declined" });
    await expect(journal.reserveRun(manual, root, status, lease)).rejects.toThrow("already used");
    await expect(journal.reserveRun({ ...manual, projectId: "another-project" }, join(root, "other"), status, lease)).rejects.toThrow("already used");
    await journal.reserveRun({ ...manual, invocationId: "later" }, root, { ...status, invocationId: "later" }, lease);
    await journal.cancelPreparedRun({ ...manual, invocationId: "later" }, lease);
    await expect(journal.reserveRun(manual, root, status, lease)).rejects.toThrow("already used");
  });
  journal = new CommandResults(dir, () => now, root, undefined, proof);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.reserveRun(manual, root, status, lease)).rejects.toThrow("already used");
    await expect(journal.reserveRun({ ...manual, projectId: "another-project" }, join(root, "other"), status, lease)).rejects.toThrow("already used");
  });
});

it("runs the frozen command once and refuses operation replay after a worker restart", async () => {
  const proof = { bootstrap: async () => true };
  let journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "frozen" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Frozen", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  const checked = { id: "verify", name: "Frozen", line: "echo frozen", scope: null, timeoutMinutes: 1 };
  const host = terminal();
  const runner = new CommandRunner(host, () => now);
  const items = new WorkItems(dir, { stateRoot: root });
  const attempt = async () => items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    return runner.startAdmitted({ path: root, projectRoot: root, commandId: "verify", context: manual, checked }, {
      dispatch: () => journal.dispatch(manual, lease), authorized: () => true, accepted: handle => journal.acceptRun(manual, handle, lease),
    });
  });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [{ ...checked, line: "echo changed" }] }));
  await attempt();
  expect(host.runInTerminal).toHaveBeenCalledTimes(1);
  expect(host.runInTerminal.mock.calls[0]![1]).toContain("echo frozen");
  await expect(attempt()).rejects.toThrow("already used");
  journal = new CommandResults(dir, () => now, root, undefined, proof);
  await expect(attempt()).rejects.toThrow("already used");
  expect(host.runInTerminal).toHaveBeenCalledTimes(1);
});

it("retains the dispatch fence after receipt persistence fails and never replays the host call", async () => {
  const proof = { bootstrap: async () => true };
  let journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "uncertain" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Frozen", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  const checked = { id: "verify", name: "Frozen", line: "echo frozen", scope: null, timeoutMinutes: 1 };
  const host = terminal();
  const runner = new CommandRunner(host, () => now);
  const items = new WorkItems(dir, { stateRoot: root });
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    await expect(runner.startAdmitted({ path: root, projectRoot: root, commandId: "verify", context: manual, checked }, {
      dispatch: () => journal.dispatch(manual, lease), authorized: () => true, accepted: async () => { throw new Error("receipt write failed"); },
    })).rejects.toThrow("receipt write failed");
    await expect(journal.cancelPreparedRun(manual, lease)).rejects.toThrow("not provably unsent");
    await journal.release(manual.invocationId, lease);
  });
  journal = new CommandResults(dir, () => now, root, undefined, proof);
  expect(await journal.verifiedExecutions()).toMatchObject([{ context: manual, phase: "dispatching", runAdmission: true }]);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.reserveRun(manual, root, status, lease)).rejects.toThrow("already used");
    await expect(journal.reserveRun({ ...manual, invocationId: "another", runId: "R00000002" }, join(root, "other"),
      { ...status, invocationId: "another", runId: "R00000002" }, lease)).rejects.toMatchObject({ code: "already-running" });
  });
  expect(host.runInTerminal).toHaveBeenCalledTimes(1);
});

it("rejects invocation reuse while an unacknowledged terminated receipt remains", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const handle = { terminalId: "terminal", token: "token", line: "exit 0", startedAt: now, timeoutMinutes: 1, context };
  await journal.reserve(context, claim);
  await journal.dispatch(context);
  await journal.accepted(context, handle);
  await journal.observeFinal(context, done);
  await journal.onFinished(context, done);
  await journal.cleanup(handle, true);
  await journal.reserve({ ...context, invocationId: "later" }, { ...claim, effectId: "later" });
  await journal.finish({ ...context, invocationId: "later" }, { ...done, completedAt: "2026-03-01T11:00:00.000Z" }, "passed");
  await expect(journal.reserve(context, claim)).rejects.toMatchObject({ code: "already-running" });
  const manual = { ...context, trigger: "manual" as const, actor: "user" as const, from: "runs" as const, runId: "R00000001" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.reserveRun(manual, root, status, lease)).rejects.toMatchObject({ code: "already-running" });
  });
});

it("keeps a finished run reservation despite generic terminal cleanup and does not alter Settings results", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "finished-run" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  const handle = { terminalId: "terminal", token: "token", line: "exit 0", startedAt: now, timeoutMinutes: 1, context: manual };
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    await journal.dispatch(manual, lease);
    await journal.acceptRun(manual, handle, lease);
  });
  const parallel = { ...manual, runId: "R00000002", invocationId: "parallel-run" };
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(parallel, join(root, "other"), { ...status, runId: parallel.runId, invocationId: parallel.invocationId }, lease);
    await journal.cancelPreparedRun(parallel, lease);
  });
  await journal.finish(manual, { exitCode: 0, timedOut: false, durationMs: 5 }, "passed");
  await journal.cleanup(handle, true);
  expect(await journal.verifiedExecutions()).toMatchObject([{ context: manual, result: { outcome: "passed" } }]);
  expect(await journal.verifiedRunStatus(manual.runId)).toMatchObject({ state: "passed", exitCode: 0, durationMs: 5 });
  expect(await journal.lastResult(manual.projectId, manual.commandId)).toBeNull();
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(restarted.reserveRun({ ...manual, runId: "R00000002", invocationId: "another-run" }, join(root, "other"),
      { ...status, runId: "R00000002", invocationId: "another-run" }, lease)).rejects.toMatchObject({ code: "already-running" });
  });
});

it("persists an exact run receipt and running status together, and refuses a replay", async () => {
  const proof = { bootstrap: async () => true };
  const journal = new CommandResults(dir, () => now, root, undefined, proof);
  await journal.initialize();
  const manual = { ...base, actor: "user" as const, trigger: "manual" as const, from: "runs" as const, runId: "R00000001", invocationId: "receipt" };
  const status = { runId: manual.runId, invocationId: manual.invocationId, commandId: manual.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
    reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  const handle = { terminalId: "terminal", token: "token", line: "exit 0", startedAt: now, timeoutMinutes: 1, context: manual };
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await journal.reserveRun(manual, root, status, lease);
    await journal.release(manual.invocationId, lease);
    expect(await journal.executions(lease)).toMatchObject([{ runAdmission: true, phase: "prepared" }]);
    await expect(journal.acceptRun(manual, handle, lease)).rejects.toThrow("dispatch changed");
    await journal.dispatch(manual, lease);
    await expect(journal.cancelPreparedRun(manual, lease)).rejects.toThrow("not provably unsent");
    await expect(journal.acceptRun(manual, { ...handle, context: { ...manual, invocationId: "wrong" } }, lease)).rejects.toThrow("identity changed");
    await journal.acceptRun(manual, handle, lease);
    await expect(journal.acceptRun(manual, handle, lease)).rejects.toThrow("dispatch changed");
  });
  const restarted = new CommandResults(dir, () => now, root, undefined, proof);
  expect(await restarted.verifiedRunStatus(manual.runId)).toMatchObject({ state: "running", startedAt: done.completedAt, terminalOpen: true });
  expect(await restarted.verifiedExecutions()).toMatchObject([{ phase: "accepted", handle }]);
});

it("does not take a prepared flow reservation from another live dispatcher", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {
      throw new Error("crash before item fence");
    } })).rejects.toThrow("crash before item fence");
    await journal.revise(context.invocationId, row => { row.owner = process.ppid; }, lease);
    await expect(journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {} }))
      .rejects.toThrow("dispatcher is still active");
    expect(await journal.executions(lease)).toMatchObject([{ phase: "prepared", dispatching: false }]);
  });
});

it("does not dispatch a reservation with the same invocation but a different command context", async () => {
  const journal = new CommandResults(dir, () => now, root);
  await journal.reserve(context, claim);
  await expect(journal.dispatch({ ...context, commandId: "other" })).rejects.toThrow("Command reservation changed");
  expect(await journal.executions()).toMatchObject([{ context, phase: "prepared", dispatching: false }]);
});

it("never recreates an absent reservation for a dispatch-fenced item", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  await new WorkItems(dir, { stateRoot: root }).withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.fenceFlowDispatch(context, claim, lease, { state: "fenced" }))
      .rejects.toThrow("preparation could not be verified");
    expect(await journal.executions(lease)).toEqual([]);
  });
});

it("does not write a witness when a live lease belongs to a different state root", async () => {
  const otherRoot = join(root, "other");
  await mkdir(otherRoot);
  const bootstrap = vi.fn(async () => true);
  const journal = new CommandResults(dir, () => now, otherRoot, undefined, { bootstrap });
  const items = new WorkItems(dir);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    await expect(journal.reserve(context, claim, lease)).rejects.toThrow();
  });
  expect(bootstrap).not.toHaveBeenCalled();
  expect(await readdir(otherRoot)).toEqual([]);
  await expect(readFile(join(dir, "command-results.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("reserves with the live flow lease and refuses that lease after release", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  const items = new WorkItems(dir, { stateRoot: root });
  let expired: Parameters<CommandResults["reserve"]>[2];
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing flow lease.");
    expired = lease;
    await journal.reserve(context, claim, lease);
    await journal.dispatch(context, lease);
    expect((await journal.executions(lease))[0]).toMatchObject({ context, phase: "dispatching" });
  });
  expect((await journal.executions())[0]?.context).toEqual(context);
  await expect(journal.reserve({ ...context, invocationId: "inv-2" }, claim, expired)).rejects.toThrow("live namespace lock");
  await expect(journal.executions(expired)).rejects.toThrow("live namespace lock");
});

it("keeps an interrupted witness fence unavailable even if the journal still exists", async () => {
  const bootstrap = vi.fn(async () => true);
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await journal.reserve(context);
  const name = (await readdir(root)).find((entry) => entry.startsWith("command-witness-"));
  if (!name) throw new Error("Missing witness.");
  const witness = join(root, name);
  const committed = JSON.parse(await readFile(witness, "utf8"));
  await writeFile(witness, JSON.stringify({ ...committed, state: "pending" }));
  const restarted = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await expect(restarted.executions()).rejects.toThrow("Command state is unavailable");
  await expect(restarted.reserve({ ...context, invocationId: "inv-2" })).rejects.toThrow("Command state is unavailable");
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("migrates only the legacy journal bytes independently attested by bootstrap", async () => {
  const legacy = results();
  await legacy.reserve(context);
  const saved = await readFile(join(dir, "command-results.json"), "utf8");
  const bootstrap = vi.fn(async (observed: { namespace: string; journal: string | null }) => observed.namespace === dir && observed.journal === saved);
  const migrated = new CommandResults(dir, () => now, root, undefined, { bootstrap });
  await migrated.reserve({ ...context, invocationId: "inv-2" }, { ...claim, itemId: "item-2" });
  expect((await migrated.executions()).map((entry) => entry.context.invocationId)).toEqual(["inv-1", "inv-2"]);
  expect(bootstrap).toHaveBeenCalledWith({ namespace: dir, journal: saved });
});

it("persists a failed accepted handle before an immediate completion", async () => {
  const journal = results();
  await journal.reserve(context, claim);
  await journal.dispatch(context);
  const handle: CommandHandle = { terminalId: "terminal-1", token: "token", line: "exit 0", startedAt: now,
    timeoutMinutes: 1, context };
  const internals = journal as unknown as { update: (...args: unknown[]) => Promise<void> };
  const update = internals.update.bind(journal);
  vi.spyOn(internals, "update").mockRejectedValueOnce(new Error("disk unavailable")).mockImplementation(update);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await journal.accepted(context, handle);
  await journal.onFinished(context, done);
  expect((await results().executions())[0]).toMatchObject({ handle, phase: "accepted", result: { outcome: "passed" } });
});

it("retains a failed accepted-handle write ahead of later cleanup", async () => {
  const journal = results();
  const adapter = terminal();
  await journal.reserve(context, claim);
  await journal.dispatch(context);
  const handle: CommandHandle = { terminalId: "terminal-1", token: "token", line: "exit 0", startedAt: now,
    timeoutMinutes: 1, context };
  const internals = journal as unknown as { update: (...args: unknown[]) => Promise<void> };
  const update = internals.update.bind(journal);
  vi.spyOn(internals, "update").mockRejectedValueOnce(new Error("disk unavailable")).mockImplementation(update);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await journal.accepted(context, handle);
  await journal.cleanup(handle, false);
  expect((await journal.executions())[0]?.handle).toBeUndefined();
  await journal.recoverAutomated({ items: new WorkItems(dir), store: new Store(dir),
    runner: new CommandRunner(adapter, () => now, journal), log: () => {} });
  expect((await journal.executions())[0]).toMatchObject({ handle, phase: "accepted" });
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
});

it("publishes completion only after first observation is durable", async () => {
  const journal = results();
  const adapter = terminal();
  const receipt = await launch(journal, adapter);
  now += 100;
  expect(await journal.observation(context, receipt)).toBeUndefined();
  expect(await new CommandRunner(adapter, () => now, journal).poll(receipt)).toMatchObject({ exitCode: 0, durationMs: 100 });
  const restarted = results();
  expect(await restarted.observation(context, receipt)).toEqual({ exitCode: 0, timedOut: false, durationMs: 100, completedAt: new Date(now).toISOString() });
  expect(await restarted.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
});

it("never joins a manual command to a Jev verdict", async () => {
  const manual = { ...context, trigger: "manual", actor: "user", from: "settings" } as const;
  const journal = results();
  await journal.reserve(manual);
  await journal.finish(manual, done, "passed");
  const read = vi.fn(async () => []);
  const state = await results().snapshot("repo", ["verify"], read);
  expect(resultChipText(state.rows.get("verify")!.last)).toBe("passed · exit 0 · 0s");
  expect(read).not.toHaveBeenCalled();
});

it("refuses an identical claim while the first command remains active", async () => {
  const journal = results();
  await journal.reserve(context, claim);
  await expect(journal.reserve({ ...context, invocationId: "inv-2" }, claim)).rejects.toThrow("already reserved");
  await journal.release(context.invocationId);
  await journal.reserve({ ...context, invocationId: "inv-2" }, { ...claim, itemId: "item-2" });
  expect(await journal.running("repo", "verify")).toEqual({ since: new Date(now).toISOString() });
});

it("prunes only after thirty full days of confirmed absence; a damaged read cannot advance pruning", async () => {
  const journal = results();
  await journal.reserve(context);
  await journal.finish(context, done, "passed");
  await journal.snapshot("repo", ["other"]);
  const file = join(dir, "command-results.json");
  const saved = await readFile(file, "utf8");
  now += 30 * 86_400_000 - 1;
  await journal.snapshot("repo", ["other"]);
  expect(await journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  now++;
  await writeFile(file, "{");
  await expect(journal.snapshot("repo", ["other"])).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("{");
  await writeFile(file, saved);
  expect(await journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  await journal.snapshot("repo", ["other"]);
  expect(await journal.lastResult("repo", "verify")).toBeNull();
});

it.each(["block", "exit", "rolestart", "manual", "uitest"] as const)("persists %s results from the correct actor and project after restart", async trigger => {
  const journal = results();
  const actual: CommandContext = { ...base, invocationId: "saved", trigger,
    actor: trigger === "manual" ? "user" : "conductor", ...(trigger === "manual" && { from: "settings" }),
    ...(trigger === "exit" || trigger === "rolestart" || trigger === "uitest" ? { runId: "R00000001" } : {}) };
  await journal.reserve(actual, trigger === "uitest" ? {
    kind: "uitest", projectId: actual.projectId, commandId: actual.commandId, invocationId: actual.invocationId,
    runId: "R00000001", worktree: root, purpose: { type: "tester", taskId: "T1", check: 1 },
  } : undefined);
  await journal.finish(actual, done, "passed");
  expect(await results().lastResult("repo", "verify")).toEqual({
    ok: true, outcome: "passed", exitCode: 0, durationMs: 42, at: done.completedAt, trigger, actor: actual.actor,
    ...(actual.from && { from: actual.from }), ...(actual.runId && { runId: actual.runId }),
  });
  expect(await results().lastResult("other", "verify")).toBeNull();
});

it("a failed first publication retries only the original observation and cannot replace a newer result", async () => {
  const a = results();
  const adapter = terminal();
  const aHandle = await launch(a, adapter);
  const runner = new CommandRunner(adapter, () => now, a);
  const publish = vi.spyOn(a, "onFinished").mockRejectedValueOnce(new Error("persist failed"));
  now += 100;
  const firstObservation = new Date(now).toISOString();
  await expect(runner.poll(aHandle)).rejects.toThrow("persist failed");
  expect(await results().observation(context, aHandle)).toMatchObject({ completedAt: firstObservation, exitCode: 0 });
  now += 200;
  const b = { ...context, invocationId: "newer" };
  const bJournal = results();
  await bJournal.reserve(b, { ...claim, itemId: "another-item" });
  const newer = new Date(now).toISOString();
  await bJournal.finish(b, { ...done, exitCode: 7, completedAt: newer }, "failed");
  now += 300;
  expect(await runner.poll(aHandle)).toMatchObject({ completedAt: firstObservation, exitCode: 0 });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(await results().lastResult("repo", "verify")).toMatchObject({ at: newer, outcome: "failed", exitCode: 7 });
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
  expect(adapter.readTerminal).toHaveBeenCalledTimes(1);
});

it("protects pending history from legacy, live current, live foreign, and changed-revision removal intents", async () => {
  const results = () => new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  const journal = results();
  await journal.reserve(context);
  await journal.finish(context, done, "passed");
  const op = randomUUID();
  await journal.withRemoval("repo", "verify", "revision-1", op, async () => {
    await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
    await expect(results().settleRemoval("repo", "verify", true, randomUUID())).rejects.toThrow("History is protected");
  });
  await expect(results().releaseOrphans("repo", "stale")).rejects.toThrow("History is protected");
  expect(await results().pendingRemovals()).toEqual(["repo"]);
  expect(await results().lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  await results().releaseOrphans("repo", "revision-1");
  expect(await results().pendingRemovals()).toEqual([]);
  const exe = join(root, "foreign-removal.cjs");
  const source = fileURLToPath(new URL("../src/worker/command-results.ts", import.meta.url));
  await build({ stdin: { contents: `
    const { CommandResults } = require(${JSON.stringify(source)});
    const [dir, root] = process.argv.slice(2);
    const journal = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => true });
    journal.prepareRemoval("repo", "verify", "revision-1", ${JSON.stringify(randomUUID())})
      .then(() => process.stdout.write("ready\\n"), error => { console.error(error); process.exit(1); });
    process.stdin.resume();
  `, resolveDir: dirname(source) }, bundle: true, platform: "node", format: "cjs", outfile: exe });
  const child = spawn(process.execPath, [exe, dir, root], { stdio: ["pipe", "pipe", "inherit"] });
  try {
    const ready = await Promise.race([once(child.stdout!, "data").then(([chunk]) => String(chunk)),
      once(child, "exit").then(([code]) => { throw new Error(`Foreign writer exited: ${code}`); })]);
    expect(ready).toContain("ready");
    const kill = vi.spyOn(process, "kill").mockReturnValueOnce(true);
    await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
    kill.mockImplementationOnce(() => { throw Object.assign(new Error("denied"), { code: "EPERM" }); });
    await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
    kill.mockImplementationOnce(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
    await results().releaseOrphans("repo", "revision-1");
    kill.mockRestore();
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.stdin!.end();
      await exited;
    }
  }
  await results().prepareRemoval("repo", "verify", "revision-1");
  await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
  expect(await results().lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
});

async function replaceOwner(kind: "removals" | "active", owner: number) {
  const file = join(dir, "command-results.json");
  const document = JSON.parse(await readFile(file, "utf8"));
  document[kind][0].owner = owner;
  await writeFile(file, JSON.stringify(document));
}

async function deadOwner(journal: CommandResults, invocationId: string, legacy = false) {
  const deadPid = 31_999_999;
  await journal.revise(invocationId, row => {
    row.owner = deadPid;
    if (legacy) { delete row.phase; delete row.claim; }
  });
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === deadPid && signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    return kill(pid, signal);
  });
}

const recoveryCases = [
  ["prepared", null, false, 0],
  ["dispatching", "interrupted", true, 0],
  ["legacy", "interrupted", true, 0],
  ["orphan", "passed", false, 1],
  ["receipt", null, true, 0],
  ["observed", "passed", true, 0],
  ["missing", null, true, 0],
  ["unreadable", null, true, 0],
] as const;

for (const trigger of ["block", "exit", "rolestart"] as const) {
  it.each(recoveryCases)(`recovers ${trigger} %s journal boundary without replay or a second receipt poller`, async (boundary, outcome, guarded, polls) => {
    const journal = results();
    const store = new Store(dir);
    await store.load();
    const items = new WorkItems(dir, { stateRoot: root });
    const runId = "R00000001";
    const command: CommandContext = { ...context, trigger, ...(trigger !== "block" && { runId }) };
    const exactReceipt = boundary === "receipt" || boundary === "observed";
    const knownHandle = exactReceipt || boundary === "orphan";
    const handle: CommandHandle = { terminalId: "terminal", token: "mark", line: "exit 0",
      startedAt: now, timeoutMinutes: 1, context: command };
    let owner: CommandClaim;
    let ownerPath: string;
    if (trigger === "rolestart") {
      owner = { kind: "role", runId, role: "tester", tries: 1, at: done.completedAt };
      ownerPath = join(dir, "runs", `${runId}.json`);
      if (boundary !== "missing") await store.create({
        ...createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt }),
        projectId: "repo", startChecks: { tester: { state: "running", tries: 1, at: owner.at,
          token: JSON.stringify({ done: [], ...(exactReceipt && { handle }) }), detail: "", boardSeq: 0 } },
      });
    } else {
      const item = await items.create({ projectId: "repo", title: "Run check", kind: "bug", source: "manual" }, done.completedAt);
      ownerPath = workItemFile(dir, item.id);
      owner = { ...claim, itemId: item.id };
      const effectId = { id: owner.effectId, visit: owner.visit, ...(exactReceipt && { started: true as const }) };
      const effect: PendingEngineEffect = trigger === "exit" ? { ...effectId, type: "evaluate-exit", runId, how: "command" }
        : { ...effectId, type: "run-command", command: "verify", line: "exit 0", source: "named", mode: "run", onFail: "stop", timeoutMin: 1 };
      const flow: ItemFlow = {
        workstream: "verify", block: "test", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
        sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: done.completedAt,
        lastResult: null, workspacePath: root, visit: owner.visit, pendingEffect: effect,
      };
      if (boundary !== "missing") await items.setFlowState(item.id, flow, "working", done.completedAt, {
        expectedRevision: 0, launch: { effectId: owner.effectId, visit: owner.visit, at: done.completedAt,
          ...(exactReceipt && { receipt: { kind: "command", handle } }) },
      });
    }
    await journal.reserve(command, owner);
    if (boundary !== "prepared" && boundary !== "legacy") await journal.dispatch(command);
    if (knownHandle) await journal.accepted(command, handle);
    if (boundary === "observed") await journal.observeFinal(command, done);
    if (boundary === "unreadable") await writeFile(ownerPath, "{");
    const persistedOwner = await readFile(ownerPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    await deadOwner(journal, command.invocationId, boundary === "legacy");
    const adapter = terminal();
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
    adapter.terminalAlive.mockResolvedValueOnce(true).mockResolvedValue(false);
    const log = vi.fn();
    for (let restart = 0; restart < 2; restart++) {
      const reopened = results();
      const runner = new CommandRunner(adapter, () => now, reopened);
      await reopened.recoverAutomated({ items, store, runner, log });
      expect((await reopened.lastResult("repo", "verify"))?.outcome ?? null).toBe(outcome);
      expect((await reopened.running("repo", "verify")) !== null).toBe(guarded);
      if (boundary === "dispatching" || boundary === "legacy") {
        expect((await reopened.snapshot("repo")).rows.get("verify")).toMatchObject({
          guarded: true, running: null, last: { ok: false, outcome: "interrupted" },
        });
      }
    }
    if (persistedOwner !== null) expect(await readFile(ownerPath, "utf8")).toBe(persistedOwner);
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
    expect(adapter.readTerminal).toHaveBeenCalledTimes(polls);
    expect(adapter.closeTerminal).toHaveBeenCalledTimes(polls);
  });
}

it.each([false, true])("retires an unsent removed role command only after durable cancellation (write failure: %s)", async fail => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const runner = new CommandRunner(adapter, () => now, journal);
  const start = createRoleCommandAdmission(items, journal, runner, true);
  const roleContext = { ...base, resultPolicy: "configured" as const, trigger: "rolestart" as const, invocationId: "role-removed", runId: "R00000001" };
  const roleClaim = { kind: "role" as const, runId: roleContext.runId, role: "qa", tries: 1, at: done.completedAt };
  const prepare = journal.prepareFlowDispatch.bind(journal);
  vi.spyOn(journal, "prepareFlowDispatch").mockImplementationOnce(async (...args) => {
    await prepare(...args);
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [] }));
  });
  if (fail) vi.spyOn(journal, "cancelPreparedRole").mockRejectedValueOnce(new Error("write failed"));
  const input = { path: root, projectRoot: root, commandId: "verify", context: roleContext, claim: roleClaim };
  const wait = { state: "waiting" as const, persistFence: vi.fn(async () => true) };
  if (fail) {
    await expect(start(input, wait)).rejects.toThrow("write failed");
    expect(await journal.verifiedExecutions()).toMatchObject([{ phase: "prepared", context: roleContext }]);
    await expect(start(input, wait)).rejects.toMatchObject({ code: "unknown-command" });
  } else await expect(start(input, wait)).rejects.toMatchObject({ code: "unknown-command" });
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  expect(await reopened.verifiedExecutions()).toEqual([]);
  await expect(reopened.reserve(roleContext, roleClaim)).rejects.toThrow();
  const restartedPort = createRoleCommandAdmission(items, reopened, new CommandRunner(adapter, () => now, reopened), true);
  await expect(restartedPort({ ...input, path: "", projectRoot: "" }, wait)).rejects.toMatchObject({ code: "unknown-command" });
  expect(await restartedPort({ ...input, claim: { ...roleClaim, role: "other" } }, { ...wait, state: "fenced" })).toBeNull();
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
  await writeFile(join(root, ".conductor", "factory.json"), settings);
  const next = await createRoleCommandAdmission(items, reopened, new CommandRunner(adapter, () => now, reopened), true)(
    { ...input, context: { ...roleContext, invocationId: "role-next" } }, wait);
  expect(next?.context?.invocationId).toBe("role-next");
  expect(adapter.runInTerminal).toHaveBeenCalledOnce();
});

it("refuses stopped-role cancellation for fenced, mismatched, consumed, or unwitnessed identities", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const context = { ...base, resultPolicy: "configured" as const, trigger: "rolestart" as const, invocationId: "role-fenced", runId: "R00000001" };
  const claim = { kind: "role" as const, runId: context.runId, role: "qa", tries: 1, at: done.completedAt };
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing lease");
    await journal.prepareFlowDispatch(context, claim, root, lease);
    expect(await journal.cancelStoppedRole(context, { ...claim, role: "other" }, lease)).toBe(false);
    await journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {} });
    expect(await journal.cancelStoppedRole(context, claim, lease)).toBe(false);
    const used = { ...context, invocationId: "role-used" };
    expect(await journal.cancelStoppedRole(used, claim, lease)).toBe(true);
    expect(await journal.cancelStoppedRole(used, { ...claim, role: "other" }, lease)).toBe(false);
  });
  expect(await journal.verifiedExecutions()).toMatchObject([{ phase: "dispatching", context }]);
  const absentProof = new CommandResults(dir, () => now, root);
  await items.withFlowLock(async (_save, lease) => {
    if (!lease) throw new Error("Missing lease");
    await expect(absentProof.cancelStoppedRole({ ...context, invocationId: "unwitnessed" }, claim, lease)).rejects.toThrow();
  });
});

it("retains pre-fence role WAIT until cancellation is durable and replays proof after restart", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const runner = new CommandRunner(adapter, () => now, journal);
  const context = { ...base, resultPolicy: "configured" as const, trigger: "rolestart" as const, invocationId: "role-release", runId: "R00000001" };
  const claim = { kind: "role" as const, runId: context.runId, role: "qa", tries: 1, at: done.completedAt };
  const input = { path: root, projectRoot: root, commandId: "verify", context, claim };
  const wait = { state: "waiting" as const, persistFence: vi.fn(async () => false) };
  vi.spyOn(journal, "cancelPreparedRole").mockRejectedValueOnce(new Error("write failed"));
  await expect(createRoleCommandAdmission(items, journal, runner, true)(input, wait)).rejects.toThrow("write failed");
  expect(await journal.verifiedExecutions()).toMatchObject([{ phase: "prepared", dispatching: false, context }]);
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  const resumed = createRoleCommandAdmission(items, reopened, new CommandRunner(adapter, () => now, reopened), true);
  await expect(resumed(input, wait)).rejects.toMatchObject({ message: "Role command admission cancelled before dispatch." });
  expect(await reopened.verifiedExecutions()).toEqual([]);
  const again = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  await expect(createRoleCommandAdmission(items, again, new CommandRunner(adapter, () => now, again), true)(input, wait))
    .rejects.toMatchObject({ message: "Role command admission cancelled before dispatch." });
  expect(await resumed(input, { ...wait, state: "fenced" })).toBeNull();
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
});

it("settles a role once after cancellation commits before owner restart", async () => {
  const store = new Store(dir);
  await store.load();
  const run = createRun({ id: "R00000001", mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt });
  await store.create({ ...addTasks(run, [{ title: "Test", role: "qa" }], "lead", done.completedAt).run,
    projectId: "repo", roleStart: { qa: { kind: "condition", text: "ready", check: "command", command: "verify" } } });
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const runner = new CommandRunner(adapter, () => now, journal);
  const port = createRoleCommandAdmission(items, journal, runner, true);
  const prepare = journal.prepareFlowDispatch.bind(journal);
  vi.spyOn(journal, "prepareFlowDispatch").mockImplementationOnce(async (...args) => {
    await prepare(...args);
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [] }));
  });
  const crashed = Object.assign(runner, { startAdmittedRole: async (...args: Parameters<typeof port>) => {
    try { return await port(...args); } catch { throw new Error("owner stopped before settlement"); }
  } });
  const first = createRoleStartCheck({ store, commands: crashed, settings: readFactorySettings, advance: vi.fn(), now: () => now });
  await first.evaluate(store.get(run.id)!, "qa", { path: root, projectRoot: root });
  expect(store.get(run.id)?.startChecks?.qa?.state).toBe("running");
  expect(await journal.verifiedExecutions()).toEqual([]);
  const restartedStore = new Store(dir);
  await restartedStore.load();
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  const restartedRunner = new CommandRunner(adapter, () => now, reopened);
  const commands = Object.assign(restartedRunner, { startAdmittedRole: createRoleCommandAdmission(items, reopened, restartedRunner, true) });
  const advance = vi.fn(async () => {});
  const recovery = createRoleStartCheck({ store: restartedStore, commands, settings: readFactorySettings, advance, now: () => now });
  await recovery.evaluate(restartedStore.get(run.id)!, "qa", { path: root, projectRoot: root });
  expect(restartedStore.get(run.id)?.startChecks?.qa).toMatchObject({ state: "unclear", detail: "Unknown command verify" });
  await recovery.evaluate(restartedStore.get(run.id)!, "qa", { path: root, projectRoot: root });
  expect(advance).toHaveBeenCalledOnce();
  expect(adapter.runInTerminal).not.toHaveBeenCalled();
});

it.each([false, true])("retains exact role identity when receipt persistence fails (committed: %s)", async committed => {
  const runId = "R00000001";
  const store = new Store(dir);
  await store.load();
  const run = createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt });
  await store.create({ ...addTasks(run, [{ title: "Test", role: "qa" }], "lead", done.completedAt).run,
    projectId: "repo", roleStart: { qa: { kind: "condition", text: "ready", check: "command", command: "verify" } } });
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const runner = new CommandRunner(adapter, () => now, journal);
  const original = atomicWrite.writeAtomic;
  let faults = 0;
  const fault = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
    const [path, body] = args;
    if (path === join(dir, "command-results.json") && JSON.parse(String(body)).active.some((row: { phase: string; claim?: { kind: string } }) =>
      row.phase === "accepted" && row.claim?.kind === "role")) {
      faults++;
      if (committed) await original(...args);
      throw new Error("receipt write interrupted");
    }
    return original(...args);
  });
  const make = (saved: Store, commands: CommandRunner, results: CommandResults) => createRoleStartCheck({ store: saved,
    commands: Object.assign(commands, { startAdmittedRole: createRoleCommandAdmission(items, results, commands, true) }),
    settings: readFactorySettings, advance: vi.fn(), now: () => now });
  await make(store, runner, journal).evaluate(store.get(runId)!, "qa", { path: root, projectRoot: root });
  expect(faults).toBe(1);
  fault.mockRestore();
  const fenced = store.get(runId)!.startChecks!.qa!;
  const identity = JSON.parse(fenced.token!).admission;
  expect(identity.invocationId).toBeTruthy();
  expect(identity.until).toBeTypeOf("number");
  expect(JSON.parse(fenced.token!).handle).toBeUndefined();
  expect(adapter.runInTerminal).toHaveBeenCalledOnce();
  await expect(journal.verifiedExecutions()).rejects.toThrow(/unavailable/i);
  const restartedStore = new Store(dir);
  await restartedStore.load();
  const restartedJournal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  const restartedRunner = new CommandRunner(adapter, () => now, restartedJournal);
  const restarted = make(restartedStore, restartedRunner, restartedJournal);
  for (let attempt = 0; attempt < 2; attempt++) await restarted.evaluate(restartedStore.get(runId)!, "qa", { path: root, projectRoot: root });
  expect(restartedStore.get(runId)!.startChecks!.qa).toEqual(fenced);
  expect(adapter.runInTerminal).toHaveBeenCalledOnce();
  await expect(restartedJournal.verifiedExecutions()).rejects.toThrow(/unavailable/i);
});

it("reconciles an accepted role receipt without settings, cwd or a second dispatch", async () => {
  const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const items = new WorkItems(dir, { stateRoot: root });
  const adapter = terminal();
  const runner = new CommandRunner(adapter, () => now, journal);
  const context = { ...base, resultPolicy: "configured" as const, trigger: "rolestart" as const, invocationId: "role-accepted", runId: "R00000001" };
  const claim = { kind: "role" as const, runId: context.runId, role: "qa", tries: 1, at: done.completedAt };
  const input = { path: root, projectRoot: root, commandId: "verify", context, claim };
  const handle = await createRoleCommandAdmission(items, journal, runner, true)(input, { state: "waiting", persistFence: async () => true });
  await rm(join(root, ".conductor", "factory.json"));
  const reopened = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => false });
  const lookup = createRoleCommandAdmission(items, reopened, new CommandRunner(adapter, () => now, reopened), true);
  const fence = vi.fn(async () => { throw new Error("must not fence"); });
  expect(await lookup({ ...input, path: "", projectRoot: "", beforeLaunch: fence }, { state: "fenced", persistFence: fence })).toEqual(handle);
  expect(await lookup({ ...input, claim: { ...claim, role: "other" } }, { state: "fenced", persistFence: fence })).toBeNull();
  expect(fence).not.toHaveBeenCalled();
  expect(adapter.runInTerminal).toHaveBeenCalledOnce();
});

it.each(["reserve", "dispatch"] as const)("role start retries %s contention without consuming an attempt or posting fallback", { timeout: 10_000 }, async boundary => {
  const runId = "R00000001";
  const location = { path: root, projectRoot: root };
  const adapter = terminal();
  adapter.terminalAlive.mockResolvedValue(false);
  const advance = vi.fn(async () => {});
  const open = async () => {
    const store = new Store(dir);
    await store.load();
    const journal = new CommandResults(dir, () => now, root, undefined, { bootstrap: async () => true });
    await journal.initialize();
    const commands = new CommandRunner(adapter, () => now, journal);
    const commandsWithAdmission = Object.assign(commands, { startAdmittedRole: createRoleCommandAdmission(new WorkItems(dir, { stateRoot: root }), journal, commands, true) });
    const check = createRoleStartCheck({ store, commands: commandsWithAdmission, settings: readFactorySettings, advance, now: () => now });
    return { store, journal, check };
  };
  const first = await open();
  const run = createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt });
  await first.store.create({ ...addTasks(run, [{ title: "Test", role: "tester" }], "lead", done.completedAt).run,
    projectId: "repo", roleStart: { tester: { kind: "condition", text: "ready", check: "command", command: "verify" } } });
  if (boundary === "dispatch") {
    await first.check.evaluate(first.store.get(runId)!, "tester", location);
    const handle = (await first.journal.executions())[0]?.handle;
    if (!handle) throw new Error("Missing first role-check receipt.");
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 7`]);
    await first.check.poll(first.store.get(runId)!, location);
    now += 60_000;
    await first.store.mutate(runId, current => addPost(current, { author: "lead", agentId: "lead", kind: "note",
      text: "Ready to retry", to: [], files: [] }, new Date(now).toISOString()).run);
    expect(first.store.get(runId)?.startChecks?.tester).toMatchObject({ state: "fail", tries: 1 });
  }
  const oldLaunchCount = boundary === "dispatch" ? 1 : 0;
  const before = first.store.get(runId)!;
  const lastResult = await first.journal.lastResult("repo", "verify");
  advance.mockClear();
  if (boundary === "reserve") {
    vi.spyOn(first.journal, "prepareFlowDispatch").mockImplementationOnce(async () => { throw new WorkLockBusyError(dir, process.pid); });
  } else {
    vi.spyOn(first.journal, "fenceFlowDispatch").mockImplementationOnce(async () => { throw new WorkLockBusyError(dir, process.pid); });
  }
  await first.check.evaluate(before, "tester", location);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(oldLaunchCount);
  expect(advance).not.toHaveBeenCalled();
  expect(await first.journal.lastResult("repo", "verify")).toEqual(lastResult);
  if (boundary === "reserve") expect(await first.journal.executions()).toEqual([]);
  else expect(await first.journal.executions()).toMatchObject([{ phase: "prepared", dispatching: false }]);

  const restarted = await open();
  const saved = restarted.store.get(runId)!;
  expect(saved.startChecks?.tester).toMatchObject({ state: "running", detail: "Waiting to start command", tries: oldLaunchCount + 1 });
  expect(saved.posts).toEqual(before.posts);
  await restarted.check.evaluate(saved, "tester", location);
  const handle = (await restarted.journal.executions())[0]?.handle;
  if (!handle) throw new Error("Missing role-check receipt after restart.");
  adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
  await restarted.check.poll(restarted.store.get(runId)!, location);
  await restarted.check.poll(restarted.store.get(runId)!, location);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(oldLaunchCount + 1);
  expect(restarted.store.get(runId)?.startChecks?.tester).toMatchObject({ state: "pass", tries: oldLaunchCount + 1 });
  expect(restarted.store.get(runId)?.posts).toEqual(before.posts);
  expect(await restarted.journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed", exitCode: 0 });
});

it.each([["pass", 0], ["fail", 7], ["unclear", null]] as const)(
  "recovers persisted role state %s before terminal close without reevaluating or advancing",
  async (state, exitCode) => {
    const journal = results();
    const store = new Store(dir);
    await store.load();
    const items = new WorkItems(dir, { stateRoot: root });
    const runId = "R00000001";
    const role: CommandClaim = { kind: "role", runId, role: "tester", tries: 1, at: done.completedAt };
    const command: CommandContext = { ...context, trigger: "rolestart", runId };
    const adapter = terminal();
    const runner = new CommandRunner(adapter, () => now, journal);
    const handle = await runner.start({ path: root, projectRoot: root, commandId: "verify", context: command, claim: role });
    const observed = { ...done, exitCode };
    await journal.observeFinal(command, observed);
    await journal.onFinished(command, observed);
    await store.create({ ...createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt }),
      projectId: "repo", startChecks: { tester: { state, tries: 1, at: role.at, token: JSON.stringify({ done: [], handle }),
        detail: "Existing decision", boardSeq: 0 } } });
    const stable = await store.readReservedRun(runId);
    const expected = await results().lastResult("repo", "verify");
    expect(expected).toMatchObject({ outcome: state === "pass" ? "passed" : state === "fail" ? "failed" : "unclear", exitCode });
    await deadOwner(journal, command.invocationId);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    adapter.closeTerminal.mockRejectedValueOnce(new Error("could not terminate"));
    adapter.terminalAlive.mockRejectedValueOnce(new Error("host unavailable"));
    const recover = async () => {
      const restarted = results();
      await restarted.recoverAutomated({ items, store, runner: new CommandRunner(adapter, () => now, restarted), log: vi.fn() });
      expect(await store.readReservedRun(runId)).toEqual(stable);
      expect(await restarted.lastResult("repo", "verify")).toEqual(expected);
      expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
      expect(adapter.readTerminal).not.toHaveBeenCalled();
    };
    await recover();
    expect(await results().running("repo", "verify")).not.toBeNull();
    await recover();
    expect(await results().running("repo", "verify")).not.toBeNull();
    adapter.terminalAlive.mockResolvedValue(false);
    await recover();
    expect(await results().running("repo", "verify")).toBeNull();
    await recover();
    expect(adapter.closeTerminal).toHaveBeenCalledTimes(3);
  },
);

it.skipIf(process.platform === "win32")("dead writer's lock is recovered without replaying its dispatch", { timeout: 10_000 }, async () => {
  const exe = join(root, "lock-owner.cjs");
  const source = fileURLToPath(new URL("../src/worker/command-results.ts", import.meta.url));
  await build({ stdin: { contents: `
    const { writeSync } = require("node:fs");
    const { CommandResults } = require(${JSON.stringify(source)});
    const [dir, root, json] = process.argv.slice(2);
    const context = JSON.parse(json);
    const journal = new CommandResults(dir, Date.now, root);
    journal.reserve(context).then(() => journal.revise(context.invocationId, row => {
      row.dispatching = true;
      writeSync(1, "locked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    })).catch(error => { console.error(error); process.exitCode = 1; });
  `, resolveDir: dirname(source) }, bundle: true, platform: "node", format: "cjs", outfile: exe });
  const manual = { ...context, trigger: "manual", actor: "user", from: "settings" } as const;
  const child = spawn(process.execPath, [exe, dir, root, JSON.stringify(manual)], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const next = { ...manual, invocationId: "new-command" };
  try {
    await Promise.race([once(child.stdout, "data"), exited.then(value => { throw new Error(`child stopped before locking: ${value}`); })]);
    const journal = results();
    expect(JSON.parse(await readFile(join(dir, "work.lock", "owner.json"), "utf8")).pid).toBe(child.pid);
    await expect(journal.reserve(next)).rejects.toBeInstanceOf(WorkLockBusyError);
    child.kill("SIGKILL");
    await expect(exited).resolves.toEqual([null, "SIGKILL"]);
    const restarted = results();
    expect(await restarted.executions()).toMatchObject([{ context: manual, dispatching: false }]);
    const adapter = terminal();
    const log = new EventLog(dir, { stateRoot: root });
    const writer = new FactoryWriter(new WorkItems(dir, { stateRoot: root }), log, () => done.completedAt);
    const manualRunner = new ManualCommands(restarted, new CommandRunner(adapter, () => now, restarted), writer, vi.fn());
    try {
      await manualRunner.recover();
      await manualRunner.recover();
      expect(adapter.runInTerminal).not.toHaveBeenCalled();
      expect(await restarted.lastResult("repo", "verify")).toBeNull();
      expect((await log.list()).events).toEqual([]);
      await restarted.reserve(next);
    } finally {
      manualRunner.stop();
      // Its own timer may have started a recovery.
      await manualRunner.drain();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => {});
  }
});

