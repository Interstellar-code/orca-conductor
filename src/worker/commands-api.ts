import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CommandFailure, CommandRunAnswer, CommandRunDecision, CommandRunPreview, CommandRunStatus, CommandsView } from "../shared/board-views";
import { commandUseConflict, commandUses } from "../shared/command-uses";
import { commandSchema, resolveCommandOptions, type FactoryCommand, type FactorySettings } from "../shared/factory-settings";
import { commandIdForName, type CommandProposal } from "../shared/settings-review";
import type { ProjectSelector } from "../shared/views";
import type { OrcaAdapter } from "./adapter";
import { fromPanel, panelId } from "./approval-grants";
import type { ManualCommands } from "./command-manual";
import { readCommandDependencies, withCommandReferences } from "./command-references";
import type { CommandResults } from "./command-results";
import type { DecisionReads } from "./decision-log";
import { CommandRefused } from "./commands";
import { factoryRoot, type FactoryProject } from "./factory-root";
import { readFactorySettings, recoverRemovalAudit, removalAuditProjects, updateFactorySettings, type JevModelSelection, type SettingsWriteOptions } from "./factory-settings";
import type { FactoryWriter } from "./factory-writer";
import { ReviewError, type registerSettingsReview } from "./settings-review";
import { WorkLockBusyError } from "./work-lock";

const selector = z.strictObject({ projectId: z.string().min(1).optional(), workspacePath: z.string().refine(isAbsolute).optional() })
  .refine(input => !(input.projectId && input.workspacePath));
const failure = (code: string, message: string): CommandFailure => ({ ok: false, error: { code, message } });
const stale = () => new ReviewError("stale", "Factory settings changed. Reload and review the command again.");
const busy = () => new ReviewError("busy", "Command state is busy. Try again.");
const unavailableState = () => new ReviewError("command-state-unavailable", "Command state is unavailable. Restore it before running commands.");
const stateError = (error: unknown) => error instanceof WorkLockBusyError ? busy() : unavailableState();
const staleRecheck = (error: unknown): never => { throw error instanceof WorkLockBusyError ? busy() : stale(); };
const invalid = () => new ReviewError("invalid", "Check the command fields and try again.");
const trusted = (adapter: OrcaAdapter) => adapter.trustedCommandOwner?.() === true;

async function directory(root: string) {
  try {
    const cwd = await realpath(root);
    const directory = await stat(cwd, { bigint: true });
    if (!directory.isDirectory()) throw new Error("Not a directory.");
    return { cwd, dev: directory.dev, ino: directory.ino, birthtimeNs: directory.birthtimeNs };
  } catch { throw new ReviewError("bad-path", "The project directory is unavailable."); }
}

type JudgeStatus = (projectId: string) => Promise<{
  mode: string; enabled: boolean; connected: boolean; keySaved: boolean; model?: string; generation?: string;
}>;

async function liveGeneration(projectId: string, settings: FactorySettings, status?: JudgeStatus) {
  const model = settings.jev?.model?.trim();
  if (!status || !settings.jev?.enabled || !model || model === "rules") return;
  const proof = await status(projectId);
  if (proof.mode === "on" && proof.enabled && proof.connected && proof.keySaved && proof.model === model) return proof.generation;
}

/** Only worker composition selects CLI reads. They neither maintain history nor sample launch authority. */
export function commandReader(adapter: OrcaAdapter, results: CommandResults, consumer?: "cli" | (() => void),
  readDecisions?: DecisionReads["read"], status?: JudgeStatus) {
  return async (input: ProjectSelector = {}): Promise<CommandsView> => {
    const parsed = selector.safeParse(input);
    if (!parsed.success) return failure("invalid", "Select one local project.");
    const project = await factoryRoot(adapter, parsed.data);
    if (!project.ok) return failure(project.error.code, project.error.message);
    const { projectId, root } = project;
    try {
      return await withCommandReferences(root, async recheck => {
        const config = await readFactorySettings(root);
        if (!config.ok) return failure("file", config.error.message);
        const { revision, settings } = config;
        if (results.witnessed) {
          try { await results.verifiedExecutions(); }
          catch (error) { return stateError(error).failure(); }
        }
        const dependencies = await readCommandDependencies(root, adapter.orca);
        let state: Awaited<ReturnType<CommandResults["snapshot"]>>;
        try { state = await (consumer === "cli" ? results.snapshot(projectId) : results.snapshot(projectId, settings.commands.map(({ id }) => id), readDecisions)); }
        catch (error) {
          if (error instanceof Error && error.message === "unreadable") return failure("decision-log-unavailable", "Decision log unavailable.");
          return stateError(error).failure();
        }
        const live = consumer !== "cli" && !!await liveGeneration(projectId, settings, status);
        await recheck();
        const refs = { ...dependencies, settings };
        const runNow = consumer !== "cli" && trusted(adapter);
        if (!runNow && consumer !== "cli") consumer?.();
        return { ...project, revision, live, capabilities: { resultFile: consumer !== "cli" && !!results.files, runNow, runNowReason: runNow ? null : "unauthorized" },
          commands: settings.commands.map(command => {
            const row = state.get(command.id);
            return { ...command, options: resolveCommandOptions(command), last: row?.last ?? null, running: row?.running ?? null,
              ...(row?.guarded && { guarded: row.guarded }), usedBy: commandUses(command.id, refs) };
          }) };
      });
    } catch (error) {
      if (error instanceof WorkLockBusyError) return busy().failure();
      return failure("error", error instanceof Error ? error.message : "Could not read the command history.");
    }
  };
}

export function commandStorage(results: CommandResults, writer: Pick<FactoryWriter, "recordOnce">) {
  function audit(projectId: string): NonNullable<SettingsWriteOptions["audit"]> {
    return { projectId, namespace: results.dir, settleRemoval: results.settleRemoval.bind(results),
      append: ({ operationId, projectId, at, section }) => writer.recordOnce(`settings-save:${operationId}`, {
        kind: "you", action: "settings-changed", text: "Factory settings changed", actor: "user", projectId,
        ...(section && { data: { section } }),
      }, at) };
  }
  // The caller already holds the canonical root queue. Recovery may append an audit, never run a command.
  async function recover({ projectId, root }: FactoryProject) {
    await recoverRemovalAudit(root, audit(projectId));
    if (!(await results.pendingRemovals()).includes(projectId)) return;
    const config = await readFactorySettings(root);
    if (!config.ok) throw new ReviewError("file", config.error.message);
    await results.releaseOrphans(projectId, config.revision);
  }
  async function activate(adapter: OrcaAdapter, log: (message: string) => void) {
    const projects = await removalAuditProjects(results.dir);
    for (const id of await results.pendingRemovals()) projects.add(id);
    for (const projectId of projects) {
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) { log("Command removal recovery needs the original local project."); continue; }
      try { await withCommandReferences(project.root, () => recover(project)); }
      catch { log("Command removal could not be verified. History is protected and unresolved commands remain blocked."); }
    }
  }
  return { audit, recover, activate };
}

type Storage = ReturnType<typeof commandStorage>;
type Dependencies = Awaited<ReturnType<typeof readCommandDependencies>>;
function planChange({ command }: CommandProposal, settings: FactorySettings, dependencies: Dependencies, fileAvailable: boolean) {
  const { commands } = settings;
  const id = command.kind === "add" ? command.value.id : command.id;
  const before = commands.find(row => row.id === id);
  if (command.kind === "add") {
    if (before) throw stale();
    if (id !== commandIdForName(command.value.name, commands.map(row => row.id))) throw invalid();
  } else {
    if (!before) throw new ReviewError("unknown", "This command no longer exists.");
    if (!isDeepStrictEqual(command.expect, before)) throw stale();
  }
  const after = command.kind === "remove" ? undefined : { ...command.value };
  if (after) {
    if (after.id !== id) throw invalid();
    if (after.scope && !dependencies.flows.some(row => row.id === after.scope && row.flow)) {
      if (dependencies.flows.some(row => !row.flow)) throw new ReviewError("unreadable", "The workstream could not be checked.");
      throw new ReviewError("invalid", "Select an existing workstream or Factory scope.");
    }
    if (after.judge === undefined && before?.judge !== undefined) after.judge = before.judge;
    if (after.judge === "exit" && before?.judge !== "exit") delete after.judge;
    if (after.resultFile === undefined && before?.resultFile !== undefined) after.resultFile = before.resultFile;
    if (!fileAvailable && !!after.resultFile !== !!before?.resultFile) throw invalid();
    if (!after.resultFile && before?.resultFile !== false) delete after.resultFile;
  }
  if (!after || (before && after.scope && before.scope !== after.scope)) {
    const uses = commandUses(id, { ...dependencies, settings });
    const conflict = commandUseConflict(uses, after?.scope ?? null);
    if (conflict === "unreadable") throw new ReviewError(conflict, "Used by could not be checked.");
    if (conflict) throw new ReviewError(conflict, after ? "Other uses need this command outside that workstream. Change those first."
      : `In use in ${uses.length} places, so it cannot be removed. Change those first.`);
  }
  const next = !after ? commands.filter(row => row.id !== id)
    : before ? commands.map(row => row.id === id ? after : row) : [...commands, after];
  const judgeChanged = !!after && (after.judge ?? "exit") !== (before?.judge ?? "exit");
  return { id, before, after, next, judgeChanged };
}

function reviewRows({ id, before, after }: ReturnType<typeof planChange>, live: boolean) {
  const row = (label: string, text: (value: FactoryCommand) => string) => ({ section: "Commands", label,
    oldValue: before ? text(before) : "—", newValue: after ? text(after) : "—" });
  return [row("Command id", () => id), row("Name", value => value.name), row("Command", value => value.line),
    row("Scope", value => value.scope ?? "Factory"), row("Timeout", value => `${value.timeoutMinutes} min`),
    row("Result", value => {
      if (live && value.judge === "jev") return "Jev reads the output";
      if (live && value.judge === "exit-then-jev") return "Exit code, then Jev";
      return value.resultFile ? "The result file decides" : "Exit code decides";
    }),
    ...(live && (before?.resultFile || after?.resultFile)
      ? [row("Script writes a result file", value => value.resultFile ? "Yes" : "No")] : [])];
}

type ReviewPort = NonNullable<Parameters<typeof registerSettingsReview>[5]>;
export function commandReviews(adapter: OrcaAdapter, results: CommandResults, storage: Storage, reserved: Set<string>,
  projectName: (projectId: string) => Promise<string | undefined>, changed: () => void,
  jev?: { status: JudgeStatus; withModelSelection: JevModelSelection }): ReviewPort {
  const identities = new WeakMap<CommandProposal, { directory: Awaited<ReturnType<typeof directory>>; generation?: string }>();
  async function inspect(root: string, proposal: CommandProposal) {
    if (results.witnessed) {
      try { await results.verifiedExecutions(); }
      catch (error) { throw stateError(error); }
    }
    const config = await readFactorySettings(root);
    if (!config.ok) throw new ReviewError("file", config.error.message);
    if (config.revision !== proposal.revision) throw stale();
    const deps = await readCommandDependencies(root, adapter.orca);
    const plan = planChange(proposal, config.settings, deps, !!results.files);
    if (!plan.after && await results.running(proposal.projectId, plan.id)) throw new ReviewError("in_use", "This command is still running.");
    return { deps, plan, settings: config.settings };
  }
  return {
    reserved,
    async inspect(command) {
      const { projectId } = command;
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) throw new ReviewError("file", project.error.message);
      const { root } = project;
      const identity = await directory(root);
      const { plan, settings } = await inspect(root, command);
      const generation = await liveGeneration(projectId, settings, jev?.status);
      if (plan.judgeChanged && !generation) throw invalid();
      identities.set(command, { directory: identity, generation });
      return { command, projectId, root, projectName: await projectName(projectId) || basename(root),
        file: ".conductor/factory.json", changes: reviewRows(plan, !!generation) };
    },
    async execute({ command, root, projectId }, recheck) {
      try {
        return await withCommandReferences(root, async checkRoot => {
          const { revision } = command;
          const identity = identities.get(command);
          if (!identity || !isDeepStrictEqual(identity.directory, await directory(root))) throw stale();
          if (results.witnessed) {
            try { await results.verifiedExecutions(); }
            catch (error) { throw stateError(error); }
          }
          await storage.recover({ ok: true, projectId, root });
          const { plan, deps, settings } = await inspect(root, command);
          if (plan.judgeChanged && (!identity.generation || identity.generation !== await liveGeneration(projectId, settings, jev?.status))) throw stale();
          const removal = !plan.after ? { commandId: plan.id, operationId: randomUUID() } : undefined;
          const save = async () => {
            const result = await updateFactorySettings(root, current => ({ ...current, commands: plan.next }), {
              expectedRevision: revision, audit: { ...storage.audit(projectId), removal },
              ...(plan.judgeChanged && { commandJudgeGeneration: identity.generation, withJevModelSelection: jev?.withModelSelection }),
              async recheck() {
                await recheck().catch(staleRecheck);
                const latest = await readCommandDependencies(root, adapter.orca);
                if (!isDeepStrictEqual(deps, latest)) {
                  planChange(command, settings, latest, !!results.files);
                  throw stale();
                }
                await checkRoot().catch(staleRecheck);
              },
            });
            if (!result.ok) {
              const { code, message } = result.error;
              if (code === "stale_revision" || code === "jev_model_unavailable") throw stale();
              if (code === "event_failed") return failure("error", message);
              throw new ReviewError(code === "invalid_settings" ? "invalid" : "file", message);
            }
            changed();
            return { ok: true, revision: result.revision };
          };
          if (!removal) return save();
          return results.withRemoval(projectId, plan.id, revision, removal.operationId, async () => {
            try { return await save(); }
            catch (error) {
              if (error instanceof ReviewError) await results.settleRemoval(projectId, plan.id, false, removal.operationId);
              throw error;
            }
          });
        });
      } catch (error) {
        if (error instanceof ReviewError) throw error;
        if (error instanceof WorkLockBusyError) throw busy();
        if (error instanceof CommandRefused) throw new ReviewError("in_use", error.message);
        if (error instanceof Error && error.message === "Command state is unavailable. Restore it before running commands.") {
          throw new ReviewError("command-state-unavailable", error.message);
        }
        throw new ReviewError("error", error instanceof Error ? error.message : "Command save failed.");
      }
    },
  };
}

const projectId = z.string().min(1);
const requestSchema = z.strictObject({ projectId, id: commandSchema.shape.id, revision: z.string().min(1) });
const statusSchema = z.strictObject({ projectId, requestId: z.uuid() });
const unavailable = () => new ReviewError("unauthorized", "Run now requires verified owner protection and the Conductor sidebar.");
const expired = () => new ReviewError("expired", "This command request expired. Request a new run.");
const notFound = () => failure("not_found", "This command request is not available.");
function launchError(error: unknown) {
  if (error instanceof ReviewError) return error;
  if (error instanceof WorkLockBusyError) return busy();
  if (error instanceof Error && error.message === "Command state is unavailable. Restore it before running commands.") {
    return new ReviewError("command-state-unavailable", error.message);
  }
  if (error instanceof CommandRefused) return new ReviewError(error.code, error.message);
  return new ReviewError("error", "Could not verify or start the command.");
}

type RunSnapshot = FactoryProject & {
  requestId: string; revision: string; command: FactoryCommand; identity: Awaited<ReturnType<typeof directory>>;
  expiresAt: number; resultPath: string | null; generation: number;
};
export type RunCommandReview = {
  projectId: string; root: string; requestId: string; revision: string; command: FactoryCommand; cwd: string; expiresAt: number;
  authorized(): boolean;
  decide(approve: boolean, stillAuthorized: () => boolean): Promise<CommandRunDecision>;
  refuse(reason: string): void;
};
type PendingRun = {
  snapshot: RunSnapshot; board: string; tokens: Map<string, string>; clear(): void; kind: "settings";
} | {
  snapshot: RunCommandReview; tokens: Map<string, string>; clear(): void; kind: "run";
};
type BoardRequest = { board: string; projectId: string; status: CommandRunStatus };

export function registerCommandRuns(adapter: OrcaAdapter, results: CommandResults, manual: Pick<ManualCommands, "status" | "runCommandManual">,
  storage: Storage, reserved: Set<string>, fromBoard: (panel: unknown) => boolean, allProjects: () => Promise<boolean>, changed: () => void) {
  const { panels } = adapter.orca;
  const pending = new Map<string, PendingRun>();
  const records = new Map<string, BoardRequest>();
  const inspecting = new Set<() => void>();
  let stopped = false;

  function refuse(entry: PendingRun, reason: string) {
    const { requestId, projectId } = entry.snapshot;
    entry.clear();
    if (entry.kind === "run") entry.snapshot.refuse(reason);
    else records.set(requestId, { board: entry.board, projectId, status: { state: "refused", reason } });
    reserved.delete(projectId);
    changed();
  }
  let generation = 0;
  function invalidate() {
    generation++;
    for (const entry of pending.values()) refuse(entry, "unauthorized");
    for (const abort of inspecting) abort();
  }
  function authority() {
    if (!stopped && trusted(adapter)) return true;
    invalidate();
    return false;
  }
  function checkAuthority(expiresAt: number) {
    if (!authority()) throw unavailable();
    if (Date.now() >= expiresAt) throw expired();
  }
  async function current(project: FactoryProject) {
    const selected = await factoryRoot(adapter);
    if (!selected.ok || selected.projectId !== project.projectId) throw new ReviewError("no-project", "Select this project in the sidebar.");
    if (selected.root !== project.root) throw new ReviewError("bad-path", "The project root changed.");
    if (await allProjects()) throw unavailable();
  }
  async function resolve(project: FactoryProject, id: string, revision: string) {
    const config = await readFactorySettings(project.root);
    if (!config.ok) throw stale();
    const command = config.settings.commands.find(command => command.id === id);
    if (!command) throw new ReviewError("unknown-command", "This command no longer exists.");
    if (config.revision !== revision) throw stale();
    if (command.resultFile && !results.files) throw new ReviewError("file-unavailable", "Result files are not supported by this host.");
    return Object.freeze(command);
  }
  async function revalidate(snapshot: RunSnapshot, verifyTarget?: () => Promise<void>) {
    checkAuthority(snapshot.expiresAt);
    await current(snapshot);
    if (!isDeepStrictEqual(await directory(snapshot.root), snapshot.identity)) throw new ReviewError("bad-path", "The project directory changed.");
    if (snapshot.command.resultFile && await results.files?.manualPath(snapshot.requestId) !== snapshot.resultPath) throw stale();
    await verifyTarget?.();
    const command = await resolve(snapshot, snapshot.command.id, snapshot.revision);
    if (!isDeepStrictEqual(command, snapshot.command)) throw stale();
    await current(snapshot);
    // Bind dispatch to the directory, even if an external editor moved the same settings inode into a replacement root.
    if (!isDeepStrictEqual(await directory(snapshot.root), snapshot.identity)) throw new ReviewError("bad-path", "The project directory changed.");
    checkAuthority(snapshot.expiresAt);
    if (snapshot.generation !== generation) throw unavailable();
  }

  const request = panels.handle("api.requestCommandRun", async (input, context) => {
    const board = panelId(context?.panel);
    if (!fromBoard(context?.panel) || !board || !authority()) return unavailable().failure();
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return invalid().failure();
    const { projectId, id, revision } = parsed.data;
    if (reserved.has(projectId)) return failure("already-pending", "A review is already pending for this project.");
    reserved.add(projectId);
    const expiresAt = Date.now() + 60_000;
    const abort = () => {
      if (inspecting.delete(abort)) reserved.delete(projectId);
      context.signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
    };
    const timer = setTimeout(abort, 60_000);
    timer.unref?.();
    inspecting.add(abort);
    context.signal?.addEventListener("abort", abort, { once: true });
    try {
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) throw new ReviewError("no-project", project.error.message);
      if (results.witnessed) {
        try { await results.verifiedExecutions(); }
        catch (error) { throw stateError(error); }
      }
      const identity = Object.freeze(await directory(project.root));
      const command = await withCommandReferences(project.root, async checkRoot => {
        await storage.recover(project);
        if (await results.running(projectId, id)) throw new ReviewError("already-running", "This command is already running.");
        const command = await resolve(project, id, revision);
        await checkRoot();
        return command;
      });
      const requestId = randomUUID();
      const resultPath = command.resultFile ? await results.files!.manualPath(requestId) : null;
      checkAuthority(expiresAt);
      if (context.signal?.aborted || !inspecting.delete(abort)) throw expired();
      const snapshot: RunSnapshot = Object.freeze({ ...project, requestId, revision, identity, command, expiresAt, generation, resultPath });
      const timeout = setTimeout(() => refuse(entry, "expired"), expiresAt - Date.now());
      timeout.unref?.();
      const entry: PendingRun = { kind: "settings", snapshot, board, tokens: new Map(), clear() {
        clearTimeout(timeout);
        pending.delete(projectId);
        entry.tokens.clear();
      } };
      pending.set(projectId, entry);
      records.set(requestId, { board, projectId, status: { state: "pending" } });
      changed();
      return { requestId };
    } catch (error) { return launchError(error).failure(); }
    finally { abort(); }
  });

  const preview = panels.handle("api.pendingCommandRun", async (input, context): Promise<CommandRunPreview | CommandFailure | null> => {
    const sidebar = panelId(context?.panel);
    if (!sidebar || !fromPanel(context) || !z.strictObject({}).safeParse(input).success || !authority() || !pending.size) return null;
    const project = await factoryRoot(adapter);
    if (!project.ok || await allProjects()) return null;
    const entry = pending.get(project.projectId);
    if (!entry) return null;
    if (entry.kind === "settings" && results.witnessed) {
      try { await results.verifiedExecutions(); }
      catch (error) {
        if (error instanceof WorkLockBusyError) return busy().failure();
        refuse(entry, "command-state-unavailable");
        return null;
      }
    }
    if (entry.kind === "run" && !entry.snapshot.authorized()) { refuse(entry, "unauthorized"); return null; }
    const { requestId, projectId, command, expiresAt, root } = entry.snapshot;
    if (!authority()) return null;
    if (expiresAt <= Date.now()) { refuse(entry, "expired"); return null; }
    if (root !== project.root) { refuse(entry, "bad-path"); return null; }
    const token = randomUUID();
    entry.tokens.set(sidebar, token);
    const { name, line, scope, timeoutMinutes } = command;
    const cwd = entry.kind === "run" ? entry.snapshot.cwd : entry.snapshot.identity.cwd;
    const resultPath = entry.kind === "run" ? null : entry.snapshot.resultPath;
    return { requestId, projectId, token, expiresAt, name, line, scope, timeoutMinutes, cwd, resultPath };
  });

  // Called synchronously by the owner registry. No await between matching the caller and consuming all tokens.
  const owner = { panelOnly: true as const, claim(answer: CommandRunAnswer, sidebar: string) {
    const { projectId, requestId, token, approve } = answer;
    const entry = pending.get(projectId);
    if (!authority() || !entry || entry.snapshot.requestId !== requestId || entry.tokens.get(sidebar) !== token) return null;
    if (entry.kind === "run" && !entry.snapshot.authorized()) { refuse(entry, "unauthorized"); return null; }
    entry.clear();
    if (entry.kind === "run") {
      const claimedGeneration = generation;
      const stillAuthorized = () => generation === claimedGeneration && authority()
        && Date.now() < entry.snapshot.expiresAt && entry.snapshot.authorized();
      return async (): Promise<CommandRunDecision> => {
        try {
          checkAuthority(entry.snapshot.expiresAt);
          await current({ ok: true, projectId: entry.snapshot.projectId, root: entry.snapshot.root });
          checkAuthority(entry.snapshot.expiresAt);
          if (!stillAuthorized()) throw unavailable();
          return await entry.snapshot.decide(approve, stillAuthorized);
        } catch (error) {
          const { code, message } = launchError(error);
          entry.snapshot.refuse(code);
          return { ok: false, code, error: message };
        } finally {
          reserved.delete(projectId);
          changed();
        }
      };
    }
    const { snapshot } = entry;
    const record = records.get(requestId)!;
    return async (): Promise<CommandRunDecision> => {
      try {
        checkAuthority(snapshot.expiresAt);
        await current(snapshot);
        checkAuthority(snapshot.expiresAt);
        if (!approve) {
          record.status = { state: "refused", reason: "declined" };
          return { ok: true, declined: true };
        }
        const accepted = await withCommandReferences(snapshot.root, async () => {
          await revalidate(snapshot);
          if (results.witnessed) {
            try { await results.verifiedExecutions(); }
            catch (error) { throw stateError(error); }
          }
          await storage.recover(snapshot);
          return manual.runCommandManual({ projectId, requestId, command: snapshot.command, cwd: snapshot.identity.cwd,
            resultPath: snapshot.resultPath, beforeLaunch: async verifyTarget => { await revalidate(snapshot, verifyTarget); return true; } });
        });
        record.status = { state: "running" };
        return { ok: true, ...accepted };
      } catch (error) {
        const { code, message } = launchError(error);
        record.status = { state: "refused", reason: code };
        return { ok: false, code, error: message };
      } finally {
        reserved.delete(projectId);
        changed();
      }
    };
  } };

  function lookup(input: unknown, panel: unknown) {
    const parsed = statusSchema.safeParse(input);
    if (!parsed.success || !fromBoard(panel)) return;
    const { projectId, requestId } = parsed.data;
    const record = records.get(requestId);
    if (!record || record.board !== panelId(panel) || record.projectId !== projectId) return;
    return { record, projectId, requestId };
  }
  const status = panels.handle("api.commandRunStatus", async (input, context) => {
    authority();
    const found = lookup(input, context?.panel);
    if (!found) return notFound();
    const { record, requestId } = found;
    try {
      if (results.witnessed) await results.verifiedExecutions();
      return record.status.state === "running" ? await manual.status(requestId) ?? notFound() : record.status;
    } catch (error) { return stateError(error).failure(); }
  });
  const cancel = panels.handle("api.cancelCommandRun", (input, context) => {
    const found = lookup(input, context?.panel);
    const entry = found && pending.get(found.projectId);
    if (!entry || entry.snapshot.requestId !== found?.requestId) return notFound();
    refuse(entry, "cancelled");
    return { ok: true };
  });
  function enqueueRun(review: RunCommandReview): boolean {
    if (!authority() || !review.authorized() || review.expiresAt <= Date.now() || reserved.has(review.projectId)) return false;
    const snapshot: RunCommandReview = Object.freeze({ ...review, command: Object.freeze({ ...review.command }) });
    reserved.add(snapshot.projectId);
    const timeout = setTimeout(() => refuse(entry, "expired"), snapshot.expiresAt - Date.now());
    timeout.unref?.();
    const entry: PendingRun = { kind: "run", snapshot, tokens: new Map(), clear() {
      clearTimeout(timeout);
      pending.delete(snapshot.projectId);
      entry.tokens.clear();
    } };
    pending.set(snapshot.projectId, entry);
    changed();
    return true;
  }
  return { owner, invalidate, enqueueRun, stop() {
    stopped = true;
    for (const abort of inspecting) abort();
    for (const entry of pending.values()) refuse(entry, "expired");
    records.clear();
    request.dispose(); preview.dispose(); status.dispose(); cancel.dispose();
  } };
}
