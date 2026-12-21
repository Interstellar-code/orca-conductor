import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Run } from "../shared/collab";
import { uiPending } from "../shared/evidence";
import type { UiTestSettings } from "../shared/uitest";
import { syncDirectory, writeAtomic } from "./atomic-write";
import type { CommandResults } from "./command-results";
import { commandHandleSchema, uiClaimSchema, type CommandContext, type CommandRunner, type UiClaim } from "./commands";
import type { FactoryWriter } from "./factory-writer";
import type { Store } from "./store";

export const uiReceiptSchema = z.strictObject({
  claim: uiClaimSchema, phase: z.enum(["prepared", "dispatching", "running", "stopping", "finished"]),
  handle: commandHandleSchema.optional(), incarnation: z.string().min(1).optional(),
});
export type UiReceipt = z.infer<typeof uiReceiptSchema>;
const lockSchema = z.strictObject({
  projectId: z.string(), runId: z.string(), agentId: z.string(), worktree: z.string(), since: z.iso.datetime(),
  address: z.string(), command: z.string(), generation: z.uuid(), itemId: z.string().nullable(),
  appReceipt: uiReceiptSchema.optional(), started: z.iso.datetime().optional(), stopped: z.iso.datetime().optional(),
  failure: z.strictObject({ reason: z.enum(["busy", "exited", "timeout", "no-start"]), at: z.iso.datetime() }).optional(),
});
type Lock = z.infer<typeof lockSchema>;
type Failure = NonNullable<Lock["failure"]>["reason"];
export type AppStatus = { state: "ready"; managed: boolean } | { state: "not-managed" }
  | { state: "waiting"; holder: string } | { state: "failed"; reason: Failure | "unverified" };
export interface AppUnderTest {
  ensure(projectId: string, runId: string, agentId?: string): Promise<AppStatus>;
  release(projectId: string, runId: string): Promise<void>;
  ready(runId: string): boolean;
  poll(): Promise<void>;
}
export interface UiCommands {
  commandRunner: Pick<CommandRunner, "start" | "inspectUi" | "tryClose" | "poll">;
  journal: Pick<CommandResults, "executions" | "releaseUi">;
}
interface AppDeps extends UiCommands {
  store: Pick<Store, "dir" | "get" | "lead">;
  settings(projectId: string): Promise<{ root: string; app: UiTestSettings["app"] }>;
  probe(address: string): Promise<boolean>;
  eventLog: Pick<FactoryWriter, "recordOnce">;
  clock(): number;
  sleep?(ms: number): Promise<unknown>;
  closed(run: Run): Promise<boolean>;
  resume(runId: string): Promise<void>;
  log(message: string): void;
}

export async function probeApp(address: string) {
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(900), redirect: "manual" });
    await response.body?.cancel();
    return true;
  } catch { return false; }
}

export function uiContext(claim: UiClaim): CommandContext {
  const { projectId, runId, commandId, invocationId } = claim;
  return { projectId, runId, commandId, invocationId, trigger: "uitest", actor: "conductor", resultPolicy: "exit-only" };
}

/** An accepted journal handle can repair a crashed owner write, never override a conflicting receipt. */
export async function reconcileUiReceipt({ journal }: UiCommands, receipt: UiReceipt) {
  const { claim, handle } = receipt;
  const row = (await journal.executions()).find(entry => entry.context.invocationId === claim.invocationId);
  if (!row) {
    if (receipt.phase === "prepared" && !handle) return "unlaunched";
    throw new Error("UI command reservation is missing.");
  }
  if (!isDeepStrictEqual(row.context, uiContext(claim)) || !isDeepStrictEqual(row.claim, claim) || row.uncertain
    || (handle && !isDeepStrictEqual(handle, row.handle))) throw new Error("UI command receipt mismatch.");
  if (row.phase === "prepared" && !row.dispatching && !row.handle && !handle && receipt.phase === "prepared") return "unlaunched";
  if (!row.handle || !isDeepStrictEqual(row.handle.context, row.context) || row.phase !== "accepted") throw new Error("UI command dispatch is unconfirmed.");
  return row.handle;
}

/** Saves stop intent and confirmation separately. A failed stop never releases the reservation. */
export async function stopUiReceipt(deps: UiCommands, receipt: UiReceipt, save: (next: UiReceipt) => Promise<void>) {
  if (receipt.phase !== "finished") {
    const handle = await reconcileUiReceipt(deps, receipt);
    if (handle !== "unlaunched") {
      const status = await deps.commandRunner.inspectUi(handle, receipt.claim.worktree, receipt.incarnation);
      receipt = { ...receipt, phase: "stopping", handle, incarnation: status.state === "owned" ? status.incarnation : receipt.incarnation };
      await save(receipt);
      if (status.state === "owned") {
        if (!await deps.commandRunner.tryClose(handle)
          || (await deps.commandRunner.inspectUi(handle, receipt.claim.worktree, receipt.incarnation)).state !== "gone") {
          throw new Error("UI command stop is unconfirmed.");
        }
      }
    }
    receipt = { ...receipt, phase: "finished" };
    await save(receipt);
  }
  await deps.journal.releaseUi(receipt.claim, receipt.handle);
}

export function createAppUnderTest(deps: AppDeps): AppUnderTest {
  const { store, commandRunner, eventLog, clock, probe } = deps;
  const directory = join(store.dir, "uitest-lock");
  const ready = new Set<string>();
  const pending = new Map<string, string>();
  const jobs = new Map<string, Promise<unknown>>();
  const now = () => new Date(clock()).toISOString();
  function path(projectId: string) {
    if (!projectId || /[\\/\0]/.test(projectId)) throw new Error("Invalid project id.");
    return join(directory, `${projectId}.json`);
  }
  function save(lock: Lock) {
    return writeAtomic(path(lock.projectId), JSON.stringify(lock), undefined, true);
  }
  async function load(projectId: string) {
    try {
      const lock = lockSchema.parse(JSON.parse(await readFile(path(projectId), "utf8")));
      const claim = lock.appReceipt?.claim;
      if (lock.projectId !== projectId || (claim && (claim.projectId !== projectId || claim.runId !== lock.runId
        || claim.worktree !== lock.worktree || claim.commandId !== lock.command || claim.purpose.type !== "app"
        || claim.purpose.generation !== lock.generation))) throw new Error("UI lock identity mismatch.");
      return lock;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async function serial<T>(projectId: string, work: () => Promise<T>) {
    const next = (jobs.get(projectId) ?? Promise.resolve()).then(work, work);
    jobs.set(projectId, next);
    try { return await next; } finally { if (jobs.get(projectId) === next) jobs.delete(projectId); }
  }
  async function events(lock: Lock) {
    const { projectId, runId, itemId, generation } = lock;
    const common = { projectId, runId, itemId, kind: "conductor", actor: "conductor" } as const;
    if (lock.started) await eventLog.recordOnce(`app-started:${generation}`, { ...common, action: "app-started", text: "App started" }, lock.started);
    if (lock.failure) {
      const probeFailure = lock.failure.reason === "timeout" && (lock.started || !lock.command);
      const operationId = probeFailure ? `app-failed:${generation}:${lock.failure.at}` : `app-failed:${generation}`;
      await eventLog.recordOnce(operationId, { ...common, action: "app-failed", text: probeFailure ? "App did not respond" : "App failed to start",
        data: { reason: lock.failure.reason } }, lock.failure.at);
    }
    if (lock.stopped) await eventLog.recordOnce(`app-stopped:${generation}`, { ...common, action: "app-stopped", text: "App stopped" }, lock.stopped);
  }
  async function stop(lock: Lock) {
    ready.delete(lock.runId);
    if (lock.appReceipt) {
      await stopUiReceipt(deps, lock.appReceipt, async receipt => { lock.appReceipt = receipt; await save(lock); });
      if (lock.started && !lock.stopped) { lock.stopped = now(); await save(lock); }
    }
    await events(lock);
  }
  async function fail(lock: Lock, reason: Failure): Promise<AppStatus> {
    lock.failure ??= { reason, at: now() };
    await save(lock);
    await stop(lock);
    return { state: "failed", reason: lock.failure.reason };
  }
  async function active(runId: string) {
    const run = store.get(runId);
    if (!run) throw new Error("Cannot verify UI lock holder.");
    return run.status === "active" && !await deps.closed(run) ? run : null;
  }
  async function acquire(projectId: string, runId: string, agentId?: string): Promise<AppStatus> {
    const run = await active(runId);
    const lead = run && store.lead(run.leadAgentId);
    if (!run || run.stop || !lead || (run.projectId ?? lead.projectId) !== projectId) throw new Error("UI run is inactive or its project changed.");
    let lock = await load(projectId);
    if (lock && lock.runId !== runId) return { state: "waiting", holder: lock.runId };
    const { root, app } = await deps.settings(projectId);
    const worktree = await realpath(lead.path);
    if (!lock) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      lock = { projectId, runId, agentId: agentId ?? run.leadAgentId, worktree, address: app.address, command: app.start,
        generation: randomUUID(), since: now(), itemId: run.itemId ?? null };
      await writeFile(path(projectId), JSON.stringify(lock), { flag: "wx", mode: 0o600, flush: true });
      await syncDirectory(directory);
    }
    const holder = lock;
    if (holder.worktree !== worktree || holder.address !== app.address || holder.command !== app.start) throw new Error("UI app configuration changed.");
    if (agentId && agentId !== holder.agentId) { holder.agentId = agentId; await save(holder); }
    if (holder.failure) {
      // Only a probe can be retried. A managed launch that failed or exited must never be replayed.
      const probeOnly = holder.failure.reason === "timeout" && (!app.start ||
        holder.started && !holder.stopped && holder.appReceipt?.phase === "running");
      if (!probeOnly) return fail(holder, holder.failure.reason);
      await events(holder);
      delete holder.failure;
      await save(holder);
    }
    if (!app.address) return { state: "not-managed" };
    const saveReceipt = async (receipt: UiReceipt) => { holder.appReceipt = receipt; await save(holder); };
    if (app.start) {
      if (holder.appReceipt) {
        const receipt = holder.appReceipt;
        if (receipt.phase === "stopping" || receipt.phase === "finished") throw new Error("UI app cleanup pending.");
        const handle = await reconcileUiReceipt(deps, receipt);
        if (handle === "unlaunched") {
          await deps.journal.releaseUi(receipt.claim);
          delete holder.appReceipt;
          await save(holder);
        } else if (!receipt.handle) await saveReceipt({ ...receipt, phase: "running", handle });
      }
      if (!holder.appReceipt) {
        if (await probe(app.address)) return fail(holder, "busy");
        const claim: UiClaim = { kind: "uitest", projectId, runId, worktree, commandId: app.start, invocationId: randomUUID(),
          purpose: { type: "app", generation: holder.generation } };
        await saveReceipt({ claim, phase: "prepared" });
        try {
          const handle = await commandRunner.start({ path: worktree, projectRoot: root, workstream: run.workstream, commandId: app.start, context: uiContext(claim), claim,
            beforeLaunch: async () => {
              const current = await active(runId);
              if (!current || current.stop) return false;
              await saveReceipt({ claim, phase: "dispatching" });
              return true;
            } });
          await saveReceipt({ claim, phase: "running", handle });
        } catch (error) {
          const rows = await deps.journal.executions();
          if (rows.some(row => row.context.invocationId === claim.invocationId && row.dispatching)) throw error;
          await saveReceipt({ claim, phase: "prepared" });
          return fail(holder, "no-start");
        }
      }
    }
    const deadline = clock() + app.waitSeconds * 1000;
    for (;;) {
      const current = await active(runId);
      if (!current || current.stop) throw new Error("UI stage closed during startup.");
      const responds = await probe(app.address);
      if (!responds || clock() > deadline) ready.delete(runId);
      const receipt = holder.appReceipt;
      if (receipt) {
        const handle = await reconcileUiReceipt(deps, receipt);
        if (handle === "unlaunched") throw new Error("Missing app dispatch.");
        const status = await commandRunner.inspectUi(handle, worktree, receipt.incarnation);
        if (status.state === "gone" || status.exitCode !== null) return fail(holder, "exited");
        if (!receipt.incarnation) await saveReceipt({ ...receipt, incarnation: status.incarnation });
      }
      if (responds && clock() <= deadline) {
        if (receipt && !holder.started) { holder.started = now(); await save(holder); }
        await events(holder);
        return { state: "ready", managed: !!receipt };
      }
      if (clock() >= deadline) {
        if (!holder.started) return fail(holder, "timeout");
        // A missed health probe does not revoke ownership of a verified, still-live server.
        holder.failure = { reason: "timeout", at: now() };
        await save(holder);
        await events(holder);
        return { state: "failed", reason: "timeout" };
      }
      await (deps.sleep ?? delay)(Math.min(1000, deadline - clock()));
    }
  }
  async function ensure(projectId: string, runId: string, agentId?: string): Promise<AppStatus> {
    pending.set(runId, projectId);
    return serial(projectId, async () => {
      try {
        const status = await acquire(projectId, runId, agentId);
        if (status.state === "not-managed" || status.state === "ready") ready.add(runId);
        else ready.delete(runId);
        return status;
      } catch (error) {
        ready.delete(runId);
        throw error;
      }
    });
  }
  async function release(projectId: string, runId: string) {
    pending.delete(runId);
    ready.delete(runId);
    await serial(projectId, async () => {
      const lock = await load(projectId);
      if (!lock || lock.runId !== runId) return;
      const current = store.get(runId);
      if (!current || uiPending(current)) throw new Error("UI check cleanup pending.");
      await stop(lock);
      await unlink(path(projectId));
      await syncDirectory(directory);
    });
  }
  async function poll() {
    const names = await readdir(directory).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const projects = new Set(pending.values());
    for (const name of names) if (name.endsWith(".json")) projects.add(name.slice(0, -5));
    await Promise.all([...projects].map(async projectId => {
      try {
        const holder = await load(projectId);
        if (holder) {
          if (!await active(holder.runId)) await release(projectId, holder.runId);
          else pending.set(holder.runId, projectId);
        }
      } catch (error) {
        deps.log(`UI testing blocked for project ${projectId}: ${String(error)}`);
        return;
      }
      for (const [runId, project] of pending) {
        if (project !== projectId) continue;
        try {
          if (!await active(runId)) { pending.delete(runId); continue; }
          const wasReady = ready.has(runId);
          await ensure(projectId, runId);
          if (!wasReady && ready.has(runId)) await deps.resume(runId);
        } catch (error) { deps.log(`UI testing blocked for ${runId}: ${String(error)}`); }
      }
    }));
  }
  return { ensure, ready: runId => ready.has(runId), release, poll };
}
