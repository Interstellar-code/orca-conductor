import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { FactoryCommand } from "../shared/factory-settings";
import type { CommandResult } from "../shared/command-block";
import type { CommandRunDecision } from "../shared/board-views";
import { z } from "zod";
import { resolveCommand } from "../shared/factory-settings";
import { runCommandRefusalText, type RunCommandMenu, type RunCommandRefusal, type RunCommandStatus } from "../shared/run-command";
import { currentVisit, REOPEN_RUN_ID } from "../shared/work-items";
import { CommandLaunchRejected, type OrcaAdapter } from "./adapter";
import { runAdmissionConflict, type CommandResults, type CommandExecution } from "./command-results";
import { CommandRefused, commandHandleSchema, type CommandRunner } from "./commands";
import type { FactoryWriter } from "./factory-writer";
import { factoryRoot } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import type { Store } from "./store";
import type { FlowLease, WorkItems } from "./work-items";
import { WorkLockBusyError } from "./work-lock";

const input = z.strictObject({ runId: z.string().regex(REOPEN_RUN_ID) });
const proposal = input.extend({ commandId: z.string().min(1), expectedRevision: z.string().min(1), operationId: z.uuid() });
const failure = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
const runEventKey = (projectId: string, operationId: string, phase: "start" | "end") =>
  JSON.stringify(["run-command", projectId, operationId, phase]);

/** No handler grants launch authority; production cannot prove owner or recovery capabilities. */
export function createRunCommands({ adapter, store, items, results, review, runner, writer, discovery, changed }: {
  adapter: OrcaAdapter; store: Store; items: WorkItems; results: CommandResults; runner?: CommandRunner;
  writer?: Pick<FactoryWriter, "recordOnce">;
  changed?: () => void;
  discovery?: { available(): boolean; find(identity: { invocationId: string; token: string }): Promise<unknown>;
    launch(identity: { invocationId: string; token: string }, path: string, line: string, title: string): Promise<string>;
    terminate(identity: { invocationId: string; token: string }): Promise<void>;
    terminated(identity: { invocationId: string; token: string }): Promise<boolean>;
    finalEvidence?(identity: { invocationId: string; token: string }): Promise<{ kind: "unknown" } | { kind: "absent" } | { kind: "result"; result: CommandResult }> };
  review?: {
    trusted(): boolean;
    generation(): number;
    enqueue(snapshot: { projectId: string; root: string; requestId: string; revision: string; command: FactoryCommand; cwd: string;
      expiresAt: number; authorized(): boolean; decide(approve: boolean, stillAuthorized: () => boolean): Promise<CommandRunDecision>; refuse(reason: string): void }): boolean;
  };
}) {
  const readMenu = async (query: { runId: string }, lease?: FlowLease): Promise<{ ok: true; menu: RunCommandMenu; target?: { run: NonNullable<Awaited<ReturnType<Store["readReservedRun"]>>>; projectId: string; root: string; cwd: string; entries: CommandExecution[] } } | ReturnType<typeof failure>> => {
    const parsed = input.safeParse(query);
    if (!parsed.success) return failure("not_found", "Run not found.");
    const { runId } = parsed.data;
    try {
      const run = await store.readReservedRun(runId);
      if (!run) return failure("not_found", "Run not found.");
      const menu: RunCommandMenu = { runId, revision: null, commands: [], busy: null, state: "ended" };
      if (run.status !== "active" || run.stop) return { ok: true, menu };
      const item = run.itemId ? await items.get(run.itemId) : undefined;
      if (run.itemId && !item) return failure("read_failed", "The run's work item is unavailable.");
      const projectId = run.projectId ?? item?.projectId;
      if (!projectId || (item?.projectId && item.projectId !== projectId)) return { ok: true, menu: { ...menu, state: "no-project" } };
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) {
        if (project.error.code === "host_failed") return failure(project.error.code, project.error.message);
        return { ok: true, menu: { ...menu, state: "no-project" } };
      }
      const config = await readFactorySettings(project.root);
      if (!config.ok) return failure(config.error.code, config.error.message);
      const workstream = item ? currentVisit(item)?.workstream ?? "" : "";
      const commands = config.settings.commands.filter(command => resolveCommand(config.settings.commands, command.id, workstream) === command);
      const rows = await adapter.listWorkspaces();
      const matches = rows.filter(row => row.id === run.workspaceId);
      const workspace = matches.length === 1 ? matches[0] : undefined;
      if (!workspace || workspace.kind !== "worktree" || workspace.projectId !== projectId || workspace.hostId !== "local"
        || !isAbsolute(workspace.path)) {
        return { ok: true, menu: { ...menu, revision: config.revision, commands, state: "no-worktree" } };
      }
      let cwd: string;
      try {
        const root = await realpath(project.root);
        cwd = await realpath(workspace.path);
        if (cwd === root || !(await stat(cwd)).isDirectory()) throw new Error("Not a run worktree.");
      } catch { return { ok: true, menu: { ...menu, revision: config.revision, commands, state: "no-worktree" } }; }
      if (!review?.trusted() || !runner || !writer || !discovery?.available()) {
        return { ok: true, menu: { ...menu, revision: config.revision, commands, state: "disabled-untrusted" } };
      }
      let entries: CommandExecution[];
      try { entries = await results.verifiedExecutions(lease); }
      catch (error) {
        if (error instanceof WorkLockBusyError) return failure("busy", "Command state is busy. Try again.");
        return { ok: true, menu: { ...menu, revision: config.revision, commands, state: "command-state-unavailable" } };
      }
      const occupied = entries.find(entry => (entry.context.trigger === "manual" && entry.context.runId === runId)
        || !entry.cwd || entry.cwd === cwd);
      const held = occupied && commands.some(command => runAdmissionConflict(occupied, projectId, command.id, runId, cwd) === "held");
      const state = held ? "held" : "ready";
      const busy = occupied ? { commandId: occupied.context.commandId,
        name: commands.find(command => command.id === occupied.context.commandId)?.name ?? occupied.context.commandId } : null;
      return { ok: true, menu: { ...menu, revision: config.revision, commands, state, busy },
        target: { run, projectId, root: project.root, cwd, entries } };
    } catch (error) {
      return failure("read_failed", error instanceof Error ? error.message : "Could not read the run.");
    }
  };

  const menu = async (query: { runId: string }) => {
    const view = await readMenu(query);
    return view.ok ? { ok: true as const, menu: view.menu } : view;
  };

  const status = async (query: { runId: string }): Promise<{ ok: true; status: RunCommandStatus | null } | ReturnType<typeof failure>> => {
    const parsed = input.safeParse(query);
    if (!parsed.success) return failure("not_found", "Run not found.");
    try {
      if (!await store.readReservedRun(parsed.data.runId)) return failure("not_found", "Run not found.");
    } catch (error) {
      return failure("read_failed", error instanceof Error ? error.message : "Could not read the run.");
    }
    const unavailable = () => {
      const code = !discovery?.available() ? "disabled-untrusted" : "command-state-unavailable";
      return failure(code, runCommandRefusalText(code));
    };
    try {
      const records = await results.verifiedRunStatus(parsed.data.runId);
      return records === undefined ? unavailable() : { ok: true, status: records };
    } catch (error) {
      if (error instanceof WorkLockBusyError) return failure("busy", "Command state is busy. Try again.");
      return unavailable();
    }
  };

  const liveProposals = new Set<string>();
  const pendingSettlements = new Map<string, () => Promise<void>>();
  const retrySettlements = async (errors: unknown[]) => {
    for (const [id, settle] of pendingSettlements) {
      try {
        await settle();
        pendingSettlements.delete(id);
      } catch (error) { errors.push(error); }
    }
  };

  const propose = async (query: { runId: string; commandId: string; expectedRevision: string; operationId: string }, from: "runs" | "report" = "runs") => {
    const parsed = proposal.safeParse(query);
    if (!parsed.success) return failure("invalid", "Provide a run, command, revision and operation id only.");
    const view = await readMenu({ runId: parsed.data.runId });
    if (!view.ok) return view;
    const { state, revision, commands } = view.menu;
    if (state === "ended" || state === "no-project" || state === "no-worktree" || state === "command-state-unavailable") {
      return failure(state, runCommandRefusalText(state));
    }
    if (revision !== parsed.data.expectedRevision) return failure("stale", runCommandRefusalText("stale"));
    if (!commands.some(command => command.id === parsed.data.commandId)) return failure("unknown-command", runCommandRefusalText("unknown-command"));
    if (!review?.trusted() || !runner || !writer || !discovery?.available()) return failure("disabled-untrusted", runCommandRefusalText("disabled-untrusted"));
    if (!view.target) return failure("stale", runCommandRefusalText("stale"));
    const { run, projectId, root, cwd, entries } = view.target;
    const conflicts = entries.map(entry => runAdmissionConflict(entry, projectId, parsed.data.commandId, run.id, cwd));
    const conflict = conflicts.includes("held") ? "held" : conflicts.includes("busy") ? "busy" : null;
    if (conflict) return failure(conflict, runCommandRefusalText(conflict));
    const identity = await stat(cwd, { bigint: true }).catch(() => null);
    if (!identity?.isDirectory()) return failure("stale", runCommandRefusalText("stale"));
    const sameWorktree = async () => {
      try {
        if (await realpath(cwd) !== cwd) return false;
        const current = await stat(cwd, { bigint: true });
        return current.isDirectory() && identity.dev === current.dev && identity.ino === current.ino
          && identity.birthtimeNs === current.birthtimeNs;
      } catch { return false; }
    };
    const command = structuredClone(commands.find(row => row.id === parsed.data.commandId)!);
    const snapshot = { runId: run.id, projectId, root, cwd, operationId: parsed.data.operationId, command, from };
    const expiresAt = Date.now() + 60_000;
    const generation = review.generation();
    const authorized = () => review.trusted() && discovery.available() && review.generation() === generation && Date.now() < expiresAt;
    let consumed = false;
    const initialStatus = { runId: snapshot.runId, invocationId: snapshot.operationId, commandId: command.id, name: command.name,
      from: snapshot.from, state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null,
      terminalOpen: false, reason: null, reasonDetail: null, timeoutMinutes: command.timeoutMinutes, resultEvent: false };
    if (liveProposals.has(snapshot.operationId)) return failure("busy", runCommandRefusalText("busy"));
    liveProposals.add(snapshot.operationId);
    try { await results.proposeRun(projectId, initialStatus); }
    catch (error) {
      liveProposals.delete(snapshot.operationId);
      return error instanceof WorkLockBusyError ? failure("busy", "Command state is busy. Try again.")
        : error instanceof CommandRefused ? failure("busy", runCommandRefusalText("busy"))
        : failure("command-state-unavailable", runCommandRefusalText("command-state-unavailable"));
    }
    changed?.();
    const settle = async (state: "declined" | "expired" | "refused", refusal?: { reason: RunCommandRefusal; detail?: string }) => {
      await results.settleRunProposal(snapshot.runId, snapshot.operationId, state, undefined, refusal);
      liveProposals.delete(snapshot.operationId);
      changed?.();
    };
    const refusalReason = (reason: string): RunCommandRefusal => {
      switch (reason) {
        case "ended":
        case "held":
        case "unauthorized":
        case "busy":
        case "command-state-unavailable": return reason;
        case "already-running": return "busy";
        default: return "stale";
      }
    };
    const queued = review.enqueue({ projectId, root, requestId: parsed.data.operationId,
      revision: parsed.data.expectedRevision, command, cwd, expiresAt, authorized,
      refuse(reason) {
        consumed = true;
        pendingSettlements.set(snapshot.operationId, () =>
          settle(reason === "expired" ? "expired" : "refused", reason === "expired" ? undefined : { reason: refusalReason(reason) }));
      },
      async decide(approve, stillAuthorized) {
        const permitted = () => authorized() && stillAuthorized();
        if (consumed) return { ok: false, code: "expired", error: "Command approval expired." };
        if (!permitted()) {
          consumed = true;
          try { await settle("expired"); }
          catch { pendingSettlements.set(snapshot.operationId, () => settle("expired")); }
          return { ok: false, code: "expired", error: "Command approval expired." };
        }
        consumed = true;
        if (!approve) {
          try { await settle("declined"); return { ok: true, declined: true }; }
          catch {
            pendingSettlements.set(snapshot.operationId, () => settle("declined"));
            return { ok: false, code: "command-state-unavailable", error: runCommandRefusalText("command-state-unavailable") };
          }
        }
        let dispatchStarted = false;
        let worktreeChanged = false;
        let hostDetail: string | undefined;
        try {
          const decision = await items.withFlowLock(async (_save, lease) => {
            if (!lease) throw new Error("Command admission lock unavailable.");
            return store.withActiveRun(snapshot.runId, async fresh => {
          const currentProject = await factoryRoot(adapter, { projectId: snapshot.projectId });
          const freshMenu = await readMenu({ runId: snapshot.runId }, lease);
          if (freshMenu.ok && freshMenu.menu.state === "ended") {
            return { ok: false as const, code: "ended" as const, error: runCommandRefusalText("ended") };
          }
          if (freshMenu.ok && freshMenu.menu.state === "command-state-unavailable") {
            return { ok: false as const, code: "command-state-unavailable" as const, error: runCommandRefusalText("command-state-unavailable") };
          }
          if (freshMenu.ok && freshMenu.target) {
            const conflicts = freshMenu.target.entries.map(entry => runAdmissionConflict(entry, snapshot.projectId, command.id, snapshot.runId, snapshot.cwd));
            const conflict = conflicts.includes("held") ? "held" : conflicts.includes("busy") ? "busy" : null;
            if (conflict) return { ok: false as const, code: conflict, error: runCommandRefusalText(conflict) };
          }
          const rows = (await adapter.listWorkspaces()).filter(row => row.id === run.workspaceId);
          if (!currentProject.ok || currentProject.root !== snapshot.root
            || !fresh || fresh.status !== "active" || fresh.stop || fresh.projectId !== projectId || fresh.workspaceId !== run.workspaceId
            || fresh.itemId !== run.itemId || !freshMenu.ok
            || freshMenu.menu.state === "ended" || freshMenu.menu.state === "no-project" || freshMenu.menu.state === "no-worktree"
            || freshMenu.menu.revision !== parsed.data.expectedRevision
            || !isDeepStrictEqual(freshMenu.menu.commands.find(row => row.id === command.id), command)
            || rows.length !== 1 || rows[0]!.projectId !== projectId || rows[0]!.kind !== "worktree" || rows[0]!.hostId !== "local"
            || await realpath(rows[0]!.path) !== snapshot.cwd || !await sameWorktree() || !permitted()) throw new Error("stale");
              const context = { invocationId: snapshot.operationId, projectId: snapshot.projectId, commandId: command.id,
                trigger: "manual" as const, actor: "user" as const, runId: snapshot.runId, from: snapshot.from, resultPolicy: "exit-only" as const };
              const identity = { invocationId: snapshot.operationId, token: randomUUID(), line: command.line, timeoutMinutes: command.timeoutMinutes };
              await results.reserveRun(context, snapshot.cwd, { runId: snapshot.runId, invocationId: snapshot.operationId,
                commandId: command.id, name: command.name, from: snapshot.from, state: "pending-approval", exitCode: null,
                durationMs: null, startedAt: null, terminalOpen: false, reason: null, reasonDetail: null,
                timeoutMinutes: command.timeoutMinutes, resultEvent: false }, lease, identity);
              liveProposals.delete(snapshot.operationId);
              dispatchStarted = true;
              const handle = await runner.startAdmitted({ path: snapshot.cwd, projectRoot: snapshot.root, commandId: command.id, context, checked: command,
                keepTerminal: "on-fail", beforeLaunch: async () => {
                  worktreeChanged = !await sameWorktree();
                  return !worktreeChanged;
                } }, { token: identity.token, launch: async (path, line, title) => {
                  hostDetail = undefined;
                  try { return await discovery.launch(identity, path, line, title); }
                  catch (error) {
                    if (error instanceof CommandLaunchRejected) hostDetail = "the host did not start the command terminal";
                    throw error;
                  }
                }, dispatch: () => results.dispatch(context, lease), authorized: permitted,
                accepted: handle => results.acceptRun(context, handle, lease) }).catch(async error => {
                  const updated = await results.markRunReceiptMissing(context, lease, hostDetail);
                  if (updated) changed?.();
                  throw error;
                });
              await writer.recordOnce(runEventKey(snapshot.projectId, snapshot.operationId, "start"), {
                kind: "command", action: "started", actor: "user", projectId: snapshot.projectId,
                runId: snapshot.runId, ...(fresh.itemId && { itemId: fresh.itemId }), text: "Manual command started",
                data: { trigger: "manual", commandId: command.id, from: snapshot.from, invocationId: snapshot.operationId },
              }, new Date(handle.startedAt).toISOString(), lease);
              await results.revise(snapshot.operationId, entry => { entry.started = true; }, lease);
              changed?.();
              return { ok: true as const, invocationId: snapshot.operationId };
            });
          });
          if (!dispatchStarted && !decision.ok) {
            const refusal = { reason: refusalReason(decision.code) };
            try { await settle("refused", refusal); }
            catch { pendingSettlements.set(snapshot.operationId, () => settle("refused", refusal)); }
          }
          return decision;
        } catch (error) {
          if (!dispatchStarted) {
            const current = await store.readReservedRun(snapshot.runId).catch(() => null);
            const ended = current !== null && (!current || current.status !== "active" || !!current.stop);
            const reason = ended ? "ended" : error instanceof WorkLockBusyError
              || (error instanceof CommandRefused && error.code === "already-running") ? "busy" : "stale";
            const refusal = { reason } as const;
            try { await settle("refused", refusal); }
            catch { pendingSettlements.set(snapshot.operationId, () => settle("refused", refusal)); }
            if (ended) {
              return { ok: false, code: "ended", error: runCommandRefusalText("ended") };
            }
          }
          if (!dispatchStarted && error instanceof WorkLockBusyError) {
            return { ok: false, code: "busy", error: "Command state is busy. Try again." };
          }
          if (hostDetail && error instanceof CommandLaunchRejected) {
            return { ok: false, code: "host", error: runCommandRefusalText("host", hostDetail) };
          }
          if (worktreeChanged && error instanceof CommandRefused && error.code === "launch-cancelled") {
            return { ok: false, code: "stale", error: runCommandRefusalText("stale") };
          }
          if (!dispatchStarted && error instanceof CommandRefused && error.code === "already-running") {
            return { ok: false, code: "busy", error: runCommandRefusalText("busy") };
          }
          return dispatchStarted
            ? { ok: false, code: "command-state-unavailable", error: runCommandRefusalText("command-state-unavailable") }
            : { ok: false, code: "stale", error: runCommandRefusalText("stale") };
        }
      },
    });
    if (!queued) {
      const refusal = { reason: "busy" as const };
      try { await settle("refused", refusal); }
      catch {
        pendingSettlements.set(snapshot.operationId, () => settle("refused", refusal));
        return failure("command-state-unavailable", runCommandRefusalText("command-state-unavailable"));
      }
      return failure("busy", "A command review is already pending.");
    }
    return { ok: true as const, requestId: parsed.data.operationId };
  };
  const reconcileEvents = async (errors: unknown[]) => {
    if (!writer) return;
    if (discovery) {
      for (const entry of await results.verifiedExecutions()) {
        if (!entry.runAdmission || entry.phase !== "dispatching" || entry.handle || !entry.runIdentity) continue;
        try {
          const candidate = commandHandleSchema.safeParse(await discovery.find(entry.runIdentity));
          if (!candidate.success || !entry.runIdentity.line || !entry.runIdentity.timeoutMinutes
            || candidate.data.token !== entry.runIdentity.token || candidate.data.line !== entry.runIdentity.line
            || candidate.data.timeoutMinutes !== entry.runIdentity.timeoutMinutes || candidate.data.keepTerminal !== "on-fail"
            || candidate.data.resultLocator || !isDeepStrictEqual(candidate.data.context, entry.context)) continue;
          await items.withFlowLock(async (_save, lease) => {
            if (!lease) throw new Error("Command admission lock unavailable.");
            await results.acceptRun(entry.context, candidate.data, lease);
          });
          changed?.();
        } catch (error) { errors.push(error); }
      }
    }
    for (const entry of await results.verifiedExecutions()) {
      if (!entry.runAdmission || (entry.started && (!entry.result || entry.ended)) || !entry.handle || !entry.context.runId || !entry.context.from) continue;
      const { runId, from } = entry.context;
      try { await items.withFlowLock(async (_save, lease) => {
        if (!lease) throw new Error("Command admission lock unavailable.");
        const current = (await results.executions(lease)).find(row => row.context.invocationId === entry.context.invocationId);
        if (!current?.runAdmission || !current.handle) return;
        const run = await store.readReservedRun(runId);
        const { projectId, commandId, invocationId } = current.context;
        const event = { kind: "command", actor: "user", projectId, runId, ...(run?.itemId && { itemId: run.itemId }) } as const;
        const data = { trigger: "manual", commandId, from, invocationId };
        if (!current.started) {
          await writer.recordOnce(runEventKey(projectId, invocationId, "start"), {
            ...event, action: "started", text: "Manual command started", data,
          }, new Date(current.handle.startedAt).toISOString(), lease);
          await results.revise(invocationId, row => { row.started = true; }, lease);
        }
        if (current.result && !current.ended) {
          const { outcome, exitCode, durationMs, at } = current.result;
          await writer.recordOnce(runEventKey(projectId, invocationId, "end"), {
            ...event, action: outcome === "timed-out" ? "timed-out" : "finished", text: `Manual command ${outcome}`,
            data: { ...data, outcome, exitCode, durationMs },
          }, at, lease);
          await results.recordRunResultEvent(current.context, lease);
          changed?.();
        }
      }); } catch (error) { errors.push(error); }
    }
  };
  const recoverEvents = async () => {
    const errors: unknown[] = [];
    await reconcileEvents(errors);
    if (errors.length > 0) throw errors[0];
  };
  let recovering = false;
  const recover = async () => {
    if (recovering) return;
    recovering = true;
    const recoverErrors: unknown[] = [];
    try {
      await retrySettlements(recoverErrors);
      for (const entry of await results.verifiedExecutions()) {
        if (!entry.runAdmission || (entry.phase !== "prepared" && (entry.phase !== "dispatching" || entry.handle))) continue;
        try { await items.withFlowLock(async (_save, lease) => {
          if (!lease) throw new Error("Command admission lock unavailable.");
          const updated = entry.phase === "prepared" ? await results.recoverPreparedRun(entry.context, lease)
            : await results.markRunReceiptMissing(entry.context, lease);
          if (updated) changed?.();
        }); } catch (error) { recoverErrors.push(error); }
      }
      for (const orphan of await results.orphanedRunProposals(liveProposals)) {
        try {
          await results.settleRunProposal(orphan.runId, orphan.invocationId, "expired", liveProposals);
          changed?.();
        } catch (error) { recoverErrors.push(error); }
      }
      if (discovery && runner && writer) {
        await reconcileEvents(recoverErrors);
        for (const entry of await results.verifiedExecutions()) {
          if (!entry.runAdmission || !entry.runIdentity || !entry.handle || !entry.context.runId) continue;
          try {
            const { context, handle, runIdentity } = entry;
            const run = await store.readReservedRun(context.runId!);
            if (!run || run.status !== "active" || run.stop) {
              if (await results.holdRunForCleanup(context, handle)) changed?.();
              await discovery.terminate(runIdentity);
              if (!await discovery.terminated(runIdentity)) continue;
              if (!entry.result) {
                await results.finish(context, { exitCode: null, timedOut: false,
                  durationMs: Math.max(0, Date.now() - handle.startedAt) }, "cancelled");
                changed?.();
              }
            } else if (!entry.result) {
              if (entry.owner !== process.pid) {
                if (await results.holdRunForCleanup(context, handle, true)) changed?.();
                const evidence = await discovery.finalEvidence?.(runIdentity);
                if (!evidence || evidence.kind === "unknown") continue;
                if (evidence.kind === "absent") {
                  if (!await discovery.terminated(runIdentity)) continue;
                  if (await results.finishRecoveredRun(context, handle, runIdentity, { exitCode: null, timedOut: false,
                    durationMs: Math.max(0, Date.now() - handle.startedAt) }, "interrupted")) changed?.();
                } else {
                  const result = evidence.result;
                  if (await results.finishRecoveredRun(context, handle, runIdentity, result,
                    result.timedOut ? "timed-out" : result.exitCode === 0 ? "passed" : result.exitCode === null ? "unclear" : "failed")) changed?.();
                }
              } else {
                const result = await runner.poll(handle, false);
                if (!result) continue;
                await results.finish(context, result, result.timedOut ? "timed-out" : result.exitCode === 0 ? "passed" : result.exitCode === null ? "unclear" : "failed");
                changed?.();
              }
            }
            const latest = (await results.verifiedExecutions()).find(row => row.context.invocationId === context.invocationId);
            if (latest?.result && !latest.terminalClosed && ["passed", "timed-out", "cancelled"].includes(latest.result.outcome)) {
              if (!await runner.tryClose(handle)) continue;
              await results.markRunTerminalClosed(context, handle);
              changed?.();
            }
            await reconcileEvents(recoverErrors);
            await items.withFlowLock(async (_save, lease) => {
              if (!lease) throw new Error("Command admission lock unavailable.");
              if (await results.releaseRun(context, handle, () => discovery.terminated(runIdentity), lease)) changed?.();
            });
          } catch (error) { recoverErrors.push(error); }
        }
      }
      if (recoverErrors.length > 0) throw recoverErrors[0];
    } finally { recovering = false; }
  };
  return { menu, status, propose, recoverEvents, recover };
}
