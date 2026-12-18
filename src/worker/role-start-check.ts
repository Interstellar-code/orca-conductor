import { randomUUID } from "node:crypto";
import { commandDetail, commandVerdict } from "../shared/command-block";
import { addPost, taskReady, type Run } from "../shared/collab";
import { resolveCommand } from "../shared/factory-settings";
import { CommandRefused, CommandStartDeferred, type CommandHandle, type CommandRunner } from "./commands";
import type { readFactorySettings } from "./factory-settings";
import type { Store } from "./store";

type Location = { path: string; projectRoot?: string };
type Check = NonNullable<Run["startChecks"]>[string];
type Receipt = { handle?: CommandHandle; done: string[]; lastPost?: string; previous?: Check };
type Dependencies = {
  store: Pick<Store, "get" | "mutate"> & Partial<Pick<Store, "lead">>;
  commands: Pick<CommandRunner, "start" | "poll" | "close" | "roleProject">;
  settings: typeof readFactorySettings;
  advance: (runId: string) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
};

const key = (role: string) => role.trim().toLowerCase();
const doneTasks = (run: Run) => run.tasks.filter((task) => task.state === "done").map((task) => `${task.id}\0${task.completionRevision ?? 0}`);
const seq = (run: Run) => run.posts.at(-1)?.seq ?? 0;
const lastPost = (run: Run) => {
  const post = run.posts.at(-1);
  return post && `${post.seq}\0${post.at}`;
};
function receipt(token: string | undefined): Receipt | undefined {
  if (!token) return undefined;
  try { return JSON.parse(token) as Receipt; } catch { return undefined; }
}

export function createRoleStartCheck({ store, commands, settings, advance, now = Date.now, log = console.warn }: Dependencies) {
  // A claim without a receipt belongs to a launch in progress, unless this worker restarted.
  const launching = new Set<string>();
  const polling = new Set<string>();
  const pendingCancellations = new Set<string>();
  const idFor = (runId: string, role: string) => `${runId}\0${role}`;

  async function fallback(root: string | undefined): Promise<"team-lead" | "hold"> {
    if (!root) return "team-lead";
    const config = await settings(root);
    if (!config.ok) { log(`[conductor] Could not read role start fallback: ${config.error.message}`); return "team-lead"; }
    const value = config.settings.decisions.rolestart?.fallback ?? "team-lead";
    if (value === "hold" || value === "team-lead") return value;
    log(`[conductor] Invalid role start fallback ${value}; using team-lead.`);
    return "team-lead";
  }

  async function finish(runId: string, role: string, expected: Check, state: "pass" | "fail" | "unclear", detail: string, root: string | undefined, handle?: CommandHandle): Promise<void> {
    const choice = state === "unclear" ? await fallback(root) : undefined;
    let changed = false;
    await store.mutate(runId, (run) => {
      const current = run.startChecks?.[role];
      if (!current || current.state !== "running" || current.tries !== expected.tries || current.at !== expected.at) return run;
      changed = true;
      const updated: Check = { ...current, state, detail };
      let next: Run = { ...run, startChecks: { ...run.startChecks, [role]: updated } };
      if (choice) {
        const text = choice === "hold" ? `Role start check for ${role} was unclear (${detail}); the role is held.` : `Role start check for ${role} was unclear (${detail}); the team lead decides when it starts.`;
        next = addPost(next, { author: choice === "hold" ? "lead" : "system", agentId: choice === "hold" ? run.leadAgentId : "conductor", kind: "note", text, to: choice === "hold" ? [] : ["lead"], files: [] }, new Date(now()).toISOString()).run;
      }
      return next;
    });
    if (handle) await commands.close(handle);
    if (changed) await advance(runId);
  }

  async function evaluate(run: Run, name: string, location: Location): Promise<void> {
    const role = key(name);
    const lock = idFor(run.id, role);
    if (launching.has(lock) || pendingCancellations.has(lock)) return;
    launching.add(lock);
    try {
      const claim: { check?: Check; commandId: string } = { commandId: "" };
      await store.mutate(run.id, (current) => {
        const start = current.roleStart?.[role];
        if (current.status !== "active" || !start || start.kind !== "condition" || start.check !== "command" || !start.command || current.startReleased?.some((released) => key(released) === role)) return current;
        if (current.mode === "team" && !current.tasks.some((task) => task.role && key(task.role) === role && taskReady(current, task))) return current;
        const previous = current.startChecks?.[role];
        if (previous && previous.state !== "fail") return current;
        if (previous) {
          const snapshot = receipt(previous.token);
          if (now() - Date.parse(previous.at) < 60_000 || previous.tries >= 5) return current;
          const post = lastPost(current);
          const completed = new Set(snapshot?.done?.map((task) => task.includes("\0") ? task : `${task}\0${0}`));
          const changed = seq(current) > previous.boardSeq || (post !== undefined && post !== snapshot?.lastPost)
            || doneTasks(current).some((task) => !completed.has(task));
          if (!changed) return current;
        }
        claim.commandId = start.command;
        claim.check = { state: "running", tries: (previous?.tries ?? 0) + 1, at: new Date(now()).toISOString(), detail: "Starting command", boardSeq: seq(current), token: JSON.stringify({ done: doneTasks(current), lastPost: lastPost(current), previous }) };
        return { ...current, startChecks: { ...current.startChecks, [role]: claim.check } };
      });
      const claimed = claim.check;
      if (!claimed) return;
      const commandId = claim.commandId;
      const restoreCheck = (current: Run, check: Check): Run => {
        const startChecks = { ...current.startChecks };
        const previous = receipt(check.token)?.previous;
        if (previous) startChecks[role] = previous;
        else delete startChecks[role];
        return { ...current, startChecks };
      };
      let deferredStop: string | undefined;
      const recordLaunch = async (handle?: CommandHandle, deferred = false) => {
        const record = (current: Run): Run => {
          const check = current.startChecks?.[role];
          if (!check || check.state !== "running" || check.tries !== claimed.tries || check.at !== claimed.at) return current;
          if (deferred) {
            if (check.token !== claimed.token || (deferredStop && current.stop?.operationId !== deferredStop)) return current;
            if (!current.stop) return current.status === "active" ? restoreCheck(current, check) : current;
            deferredStop = current.stop.operationId;
          }
          const token = handle && JSON.stringify({ ...receipt(check.token), handle });
          const next = token ? { ...current, startChecks: { ...current.startChecks, [role]: { ...check, detail: "Command running", token } } } : current;
          const stop = current.stop;
          if (!stop) return next;
          const id = `${role}:${check.at}:${check.tries}`;
          if (deferred && !stop.targets.some(target => target.kind === "role-check" && target.id === id && !target.receipt)) return current;
          return { ...next, stop: { ...stop, targets: stop.targets.map((target) =>
            target.kind === "role-check" && target.id === id ? token ? { ...target, token } : { ...target, receipt: "gone", failure: undefined } : target) } };
        };
        const operationId = store.get(run.id)?.stop?.operationId;
        if (deferred) deferredStop ??= operationId;
        const recorded = await store.mutate(run.id, record, { stopOperationId: operationId });
        if (recorded.stop && recorded.stop.operationId !== operationId) {
          await store.mutate(run.id, record, { stopOperationId: recorded.stop.operationId });
        }
      };
      try {
        if (!location.projectRoot) {
          await finish(run.id, role, claimed, "unclear", "Project root unavailable", undefined);
          return;
        }
        const config = await settings(location.projectRoot);
        if (!config.ok) throw new Error(config.error.message);
        if (!resolveCommand(config.settings.commands, commandId, run.workstream ?? "")) throw new CommandRefused("unknown-command", commandId, `Unknown command ${commandId}`);
        const valid = async () => {
          let allowed = false;
          await store.mutate(run.id, (current) => {
            const check = current.startChecks?.[role];
            const start = current.roleStart?.[role];
            allowed = current.status === "active" && check?.state === "running" && check.tries === claimed.tries && check.at === claimed.at
              && start?.kind === "condition" && start.check === "command" && start.command === commandId
              && !current.startReleased?.some((released) => key(released) === role)
              && (current.mode !== "team" || current.tasks.some((task) => task.role && key(task.role) === role && taskReady(current, task)));
            if (allowed || !check || check.state !== "running" || check.tries !== claimed.tries || check.at !== claimed.at) return current;
            return restoreCheck(current, check);
          });
          return allowed;
        };
        if (!await valid()) {
          await recordLaunch();
          return;
        }
        const projectId = run.projectId ?? store.lead?.(run.leadAgentId)?.projectId
          ?? await commands.roleProject?.(location.path, location.projectRoot);
        const handle = await commands.start({ path: location.path, projectRoot: location.projectRoot, commandId,
          ...(run.workstream ? { workstream: run.workstream } : {}), beforeLaunch: valid,
          claim: { kind: "role", runId: run.id, role, tries: claimed.tries, at: claimed.at },
          context: projectId ? { invocationId: randomUUID(), projectId, commandId, trigger: "rolestart",
            actor: "conductor", runId: run.id, resultPolicy: "configured" } : undefined });
        await recordLaunch(handle);
      } catch (error) {
        if (error instanceof CommandStartDeferred) {
          deferredStop = store.get(run.id)?.stop?.operationId;
          pendingCancellations.add(lock);
          await error.cancelRole(async () => {
            await recordLaunch(undefined, true);
            pendingCancellations.delete(lock);
          });
          return;
        }
        if (error instanceof CommandRefused && error.code === "launch-cancelled") {
          await recordLaunch();
          return;
        }
        const detail = error instanceof CommandRefused && error.code === "unknown-command" ? `Unknown command ${commandId}` : "Command could not start";
        await finish(run.id, role, claimed, "unclear", detail, location.projectRoot);
      }
    } finally { launching.delete(lock); }
  }

  async function poll(run: Run, location: Location): Promise<void> {
    for (const [role, check] of Object.entries(run.startChecks ?? {})) {
      if (check.state !== "running") continue;
      const lock = idFor(run.id, role);
      if (launching.has(lock) || polling.has(lock) || pendingCancellations.has(lock)) continue;
      polling.add(lock);
      try {
        const handle = receipt(check.token)?.handle;
        if (!handle) {
          // Orca creates the terminal and returns its identity in one operation; it has no replay key.
          await finish(run.id, role, check, "unclear", "Command launch outcome unknown after restart; a terminal may still be running", location.projectRoot);
          continue;
        }
        const result = await commands.poll(handle, false);
        if (!result) continue;
        const verdict = commandVerdict(result);
        const exhausted = verdict === "fail" && check.tries >= 5;
        const detail = result.fileVerdict ? commandDetail("Command", result)
          : result.timedOut ? "Command timed out" : result.exitCode === null ? "Command ended without an exit code"
          : verdict === "pass" ? "Command passed" : exhausted ? `Command failed five times (exit ${result.exitCode})` : `Command failed (exit ${result.exitCode})`;
        await finish(run.id, role, check, exhausted ? "unclear" : verdict, detail, location.projectRoot, handle);
      } catch {
        log(`[conductor] Could not poll role start check for ${role}; retrying.`);
      } finally { polling.delete(lock); }
    }
    for (const role of Object.keys(run.roleStart ?? {})) await evaluate(run, role, location);
  }
  return { evaluate, poll, fallback };
}
