import { createHash, randomUUID } from "node:crypto";
import { resolvePoint } from "../shared/jev";
import { stillCurrent, withRunDecision, type RunDecisions } from "./decision-effects";
import { commandDetail, commandVerdict } from "../shared/command-block";
import { addPost, taskReady, type Run } from "../shared/collab";
import { taskSettled } from "../shared/role-start";
import { resolveCommand, type FactorySettings } from "../shared/factory-settings";
import { CommandRefused, CommandStartDeferred, RoleAdmissionCancelled, type CommandClaim, type CommandContext, type CommandHandle, type CommandRunner } from "./commands";
import type { readFactorySettings } from "./factory-settings";
import type { Store } from "./store";

type Location = { path: string; projectRoot?: string };
type Check = NonNullable<Run["startChecks"]>[string];
type Interval = [from: number, to: number];
type Admission = { invocationId: string; commandId: string; until?: number };
type Receipt = { handle?: CommandHandle; done: string[]; lastPost?: string; previous?: Check; admission?: Admission; history?: Interval[]; restored?: Check };
type AdmitRole = (input: Parameters<CommandRunner["start"]>[0], admission: {
  state: "waiting" | "fenced";
  persistFence(): Promise<boolean>;
}) => Promise<CommandHandle | null>;
type Dependencies = {
  store: Pick<Store, "get" | "mutate"> & Partial<Pick<Store, "lead" | "roleDecisionLive">>;
  commands: Pick<CommandRunner, "start" | "poll" | "close" | "roleProject"> & { startAdmittedRole?: AdmitRole };
  settings: typeof readFactorySettings;
  advance: (runId: string) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
};

const key = (role: string) => role.trim().toLowerCase();
const doneTasks = (run: Run) => run.tasks.filter(task => task.state === "done" && taskSettled(task)).map((task) => `${task.id}\0${task.completionRevision ?? 0}`);
const seq = (run: Run) => run.posts.at(-1)?.seq ?? 0;
const lastPost = (run: Run) => {
  const post = run.posts.at(-1);
  return post && `${post.seq}\0${post.at}`;
};
function receipt(token: string | undefined): Receipt | undefined {
  if (!token) return undefined;
  try { return JSON.parse(token) as Receipt; } catch { return undefined; }
}

export function isRoleAdmissionWaiting(check: Check): boolean {
  const token = receipt(check.token);
  return check.state === "running" && !!token?.admission && token.admission.until === undefined;
}

export function isRoleAdmissionUnreceipted(check: Check): boolean {
  const token = receipt(check.token);
  return check.state === "running" && !!token?.admission && !token.handle;
}

function union(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
    if (!(to > from)) continue;
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

function cancelWait(current: Run, role: string, check: Check, token: Receipt, now: number): Run {
  const prior: Check = token.restored ?? { ...check, state: "fail", tries: 0, detail: "" };
  const history = union([...(token.history ?? []), [Date.parse(check.at), now]]);
  return { ...current, startChecks: { ...current.startChecks, [role]: { ...prior,
    token: JSON.stringify({ ...receipt(prior.token), admission: undefined, restored: undefined, history }) } } };
}

type StopCancellation = (context: CommandContext, claim: CommandClaim, settle: () => Promise<boolean>) => Promise<boolean>;
export function createStoppedRoleWaitReconciler(store: Pick<Store, "get" | "mutate">, withCancellation: StopCancellation, now = Date.now) {
  return async (runId: string, role: string, stopOperationId: string): Promise<boolean> => {
    const run = store.get(runId);
    const check = run?.startChecks?.[role];
    const token = receipt(check?.token);
    if (!run || run.stop?.operationId !== stopOperationId || !run.projectId || !check || !isRoleAdmissionWaiting(check) || !token?.admission) return false;
    const admission = token.admission;
    const targetId = `${role}:${check.at}:${check.tries}`;
    if (!run.stop.targets.some(target => target.kind === "role-check" && target.id === targetId)) return false;
    const context: CommandContext = { invocationId: admission.invocationId, commandId: admission.commandId, projectId: run.projectId,
      trigger: "rolestart", actor: "conductor", runId, resultPolicy: "configured" };
    const claim: CommandClaim = { kind: "role", runId, role, tries: check.tries, at: check.at };
    return withCancellation(context, claim, async () => {
      let settled = false;
      await store.mutate(runId, current => {
        const latest = current.startChecks?.[role];
        if (current.stop?.operationId !== stopOperationId || !latest || !isRoleAdmissionWaiting(latest)
          || latest.at !== check.at || latest.tries !== check.tries
          || receipt(latest.token)?.admission?.invocationId !== admission.invocationId
          || !current.stop.targets.some(target => target.kind === "role-check" && target.id === targetId)) return current;
        settled = true;
        const next = cancelWait(current, role, latest, receipt(latest.token)!, now());
        return { ...next, stop: { ...current.stop, targets: current.stop.targets.map(target =>
          target.kind === "role-check" && target.id === targetId && !target.receipt
            ? { ...target, receipt: "gone" as const, failure: undefined } : target) } };
      }, { stopOperationId });
      return settled;
    });
  };
}

function roleWaitState(run: Run, from: number, to: number): { waiting: boolean; intervals: Interval[] } {
  const intervals: Interval[] = [];
  let waiting = false;
  const add = (start: number, end: number) => intervals.push([Math.max(start, from), Math.min(end, to)]);
  for (const check of Object.values(run.startChecks ?? {})) {
    const token = receipt(check.token);
    if (!token) continue;
    for (const [start, end] of token.history ?? []) add(start, end);
    if (!token.admission) continue;
    const start = Date.parse(check.at);
    if (check.state === "running" && !token.handle) waiting ||= start <= to;
    add(start, token.admission.until ?? to);
  }
  return { waiting, intervals: union(intervals) };
}

export function roleWaitIntervals(run: Run, from: number, to: number): [number, number][] {
  return roleWaitState(run, from, to).intervals;
}

export function roleWaitTiming(run: Run, from: number, to: number): { waiting: boolean; excludedMs: number } {
  const { waiting, intervals } = roleWaitState(run, from, to);
  return { waiting, excludedMs: intervals.reduce((total, [start, end]) => total + end - start, 0) };
}

function eligible(run: Run, role: string): string | undefined {
  const start = run.roleStart?.[role];
  if (run.status !== "active" || run.stop || start?.kind !== "condition" || start.check !== "command"
    || run.startReleased?.some((released) => key(released) === role)) return;
  if (run.mode === "team" && !run.tasks.some((task) => task.role && key(task.role) === role && taskReady(run, task))) return;
  return start.command;
}

export function createRoleStartCheck({ store, commands, settings, advance, now = Date.now, log = console.warn }: Dependencies) {
  // Durable claims survive restart; these sets only serialize this worker's callbacks.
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

  async function finish(runId: string, role: string, expected: Check, state: "pass" | "fail" | "unclear", detail: string, root: string | undefined, handle?: CommandHandle, unsent = false, exhausted = false): Promise<void> {
    const snapshot = store.get(runId);
    const defer = state === "unclear" && !exhausted && snapshot && await store.roleDecisionLive?.(snapshot);
    const choice = state === "unclear" && !defer ? await fallback(root) : undefined;
    let changed = false;
    await store.mutate(runId, (run) => {
      const current = run.startChecks?.[role];
      if (!current || current.state !== "running" || current.tries !== expected.tries || current.at !== expected.at) return run;
      if (unsent && (!isRoleAdmissionWaiting(current)
        || receipt(current.token)?.admission?.invocationId !== receipt(expected.token)?.admission?.invocationId)) return run;
      changed = true;
      const token = receipt(current.token);
      const updated: Check = { ...current, state, detail,
        ...(defer && { jev: { state: "pending" as const, board: boardKey(run), tries: 0 } }),
        ...(token?.admission && token.admission.until === undefined && {
          token: JSON.stringify({ ...token, admission: { ...token.admission, until: now() } }),
        }) };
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

  async function evaluateReleased(run: Run, role: string, location: Location): Promise<void> {
    const lock = idFor(run.id, role);
    if (launching.has(lock) || pendingCancellations.has(lock)) return;
    launching.add(lock);
    try {
      const claim: { check?: Check; commandId: string } = { commandId: "" };
      await store.mutate(run.id, (current) => {
        const commandId = eligible(current, role);
        if (!commandId) return current;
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
        claim.commandId = commandId;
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

  async function evaluate(run: Run, name: string, location: Location): Promise<void> {
    const role = key(name);
    // Exact durable admission waits (including those written with a journal) stay fenced and fail closed
    // even when this restart has no admission runner; a new role check uses the released path instead.
    if (!commands.startAdmittedRole && !Object.values(run.startChecks ?? {}).some((check) => {
      const token = receipt(check?.token);
      return check?.state === "running" && !!token?.admission && !token.handle;
    })) return evaluateReleased(run, role, location);
    const lock = idFor(run.id, role);
    if (launching.has(lock)) return;
    launching.add(lock);
    try {
      let claimed: Check | undefined;
      const cancel = (current: Run, check: Check, token: Receipt): Run => cancelWait(current, role, check, token, now());
      await store.mutate(run.id, (current) => {
        const commandId = eligible(current, role);
        const previous = current.startChecks?.[role];
        const token = receipt(previous?.token);
        if (previous?.state === "running" && token?.admission && !token.handle) {
          claimed = previous;
          return current;
        }
        if (!commandId || (previous && previous.state !== "fail")) return current;
        const prior = previous;
        if (prior?.tries) {
          const snapshot = token;
          if (now() - (snapshot?.admission?.until ?? Date.parse(prior.at)) < 60_000 || prior.tries >= 5) return current;
          const post = lastPost(current);
          const completed = new Set(snapshot?.done?.map((task) => task.includes("\0") ? task : `${task}\0${0}`));
          if (seq(current) <= prior.boardSeq && (post === undefined || post === snapshot?.lastPost)
            && !doneTasks(current).some((task) => !completed.has(task))) return current;
        }
        const at = new Date(now()).toISOString();
        const history = token?.admission?.until === undefined ? token?.history
          : union([...(token.history ?? []), [Date.parse(previous!.at), token.admission.until]]);
        claimed = { state: "running", tries: (previous?.tries ?? 0) + 1, at, detail: "Waiting to start command", boardSeq: seq(current),
          token: JSON.stringify({ done: doneTasks(current), lastPost: lastPost(current), history,
            restored: prior?.tries ? { ...prior, at: new Date(token?.admission?.until ?? Date.parse(prior.at)).toISOString(),
              token: JSON.stringify({ done: token?.done, lastPost: token?.lastPost, handle: token?.handle }) } : undefined,
            admission: { invocationId: randomUUID(), commandId } }) };
        return { ...current, startChecks: { ...current.startChecks, [role]: claimed } };
      });
      if (!claimed || !commands.startAdmittedRole) return;
      const admit = commands.startAdmittedRole;
      const check = claimed;
      const token = receipt(check.token)!;
      const admission = token.admission!;
      const waiting = admission.until === undefined;
      const match = (value: Check | undefined): value is Check => value?.state === "running"
        && value.tries === check.tries && value.at === check.at && receipt(value.token)?.admission?.invocationId === admission.invocationId;
      const projectId = run.projectId ?? store.lead?.(run.leadAgentId)?.projectId
        ?? (location.projectRoot && await commands.roleProject?.(location.path, location.projectRoot));
      if (!projectId || (waiting && !location.projectRoot)) return;
      if (waiting && location.projectRoot && !(await settings(location.projectRoot)).ok) return;
      const valid = async () => {
        const current = store.get(run.id);
        return !!current && match(current.startChecks?.[role]) && eligible(current, role) === admission.commandId;
      };
      try {
        const handle = await admit({ path: location.path, projectRoot: location.projectRoot ?? "",
          commandId: admission.commandId, workstream: run.workstream, beforeLaunch: valid,
          claim: { kind: "role", runId: run.id, role, tries: check.tries, at: check.at },
          context: { invocationId: admission.invocationId, commandId: admission.commandId, projectId,
            trigger: "rolestart", actor: "conductor", runId: run.id, resultPolicy: "configured" },
        }, {
          state: waiting ? "waiting" : "fenced",
          persistFence: async () => {
            if (!waiting) return false;
            let fenced = false;
            const updated = await store.mutate(run.id, (current) => {
              const latest = current.startChecks?.[role];
              if (!match(latest) || !isRoleAdmissionWaiting(latest)) return current;
              if (eligible(current, role) !== admission.commandId) return current;
              fenced = true;
              return { ...current, startChecks: { ...current.startChecks, [role]: { ...latest, detail: "Command dispatch fenced",
                token: JSON.stringify({ ...token, admission: { ...admission, until: now() } }) } } };
            });
            return fenced && !updated.stop;
          },
        });
        if (!handle) return;
        if (handle.context?.invocationId !== admission.invocationId || handle.context.runId !== run.id
          || handle.context.projectId !== projectId || handle.context.commandId !== admission.commandId
          || handle.context.trigger !== "rolestart") throw new Error("Wrong role command receipt");
        const record = (current: Run): Run => {
          const latest = current.startChecks?.[role];
          if (!match(latest) || isRoleAdmissionWaiting(latest) || receipt(latest.token)?.handle) return current;
          const token = JSON.stringify({ ...receipt(latest.token), handle });
          const stop = current.stop;
          return { ...current, startChecks: { ...current.startChecks, [role]: { ...latest, detail: "Command running", token } },
            ...(stop && { stop: { ...stop, targets: stop.targets.map(target => target.kind === "role-check"
              && target.id === `${role}:${check.at}:${check.tries}` ? { ...target, token } : target) } }) };
        };
        const operationId = store.get(run.id)?.stop?.operationId;
        const recorded = await store.mutate(run.id, record, { stopOperationId: operationId });
        if (recorded.stop && recorded.stop.operationId !== operationId) {
          await store.mutate(run.id, record, { stopOperationId: recorded.stop.operationId });
        }
      } catch (error) {
        if (waiting && error instanceof RoleAdmissionCancelled) {
          await store.mutate(run.id, (current) => {
            const latest = current.startChecks?.[role];
            return !current.stop && match(latest) && isRoleAdmissionWaiting(latest)
              ? cancel(current, latest, receipt(latest.token)!) : current;
          });
        } else if (waiting && error instanceof CommandRefused && error.code === "unknown-command") {
          await finish(run.id, role, check, "unclear", `Unknown command ${admission.commandId}`, location.projectRoot, undefined, true);
        } else {
          log(`[conductor] Role start admission for ${role} is pending: ${String(error)}`);
        }
      }
    } finally { launching.delete(lock); }
  }

  async function poll(run: Run, location: Location): Promise<void> {
    for (const [role, check] of Object.entries(run.startChecks ?? {})) {
      if (check.state !== "running") continue;
      const lock = idFor(run.id, role);
      if (launching.has(lock) || polling.has(lock)) continue;
      polling.add(lock);
      try {
        const token = receipt(check.token);
        const handle = token?.handle;
        if (!handle) {
          if (token?.admission) continue;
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
        await finish(run.id, role, check, exhausted ? "unclear" : verdict, detail, location.projectRoot, handle, false, exhausted);
      } catch {
        log(`[conductor] Could not poll role start check for ${role}; retrying.`);
      } finally { polling.delete(lock); }
    }
    const roles = new Set([...Object.keys(run.roleStart ?? {}), ...Object.keys(run.startChecks ?? {})]);
    for (const role of roles) await evaluate(run, role, location);
  }
  return { evaluate, poll, fallback };
}

function boardKey(run: Run) {
  return createHash("sha256").update(JSON.stringify([lastPost(run),
    run.tasks.map(task => [task.id, task.title, task.state, task.completionRevision, task.verdict])])).digest("hex");
}

export function createRoleDecisions(deps: RunDecisions & {
  store: Store; settings(projectId: string): Promise<{ root: string; settings: FactorySettings }>;
  live(projectId: string): Promise<boolean>; now(): number; advance(id: string): Promise<void>; log(message: string): void;
}) {
  const { store, now } = deps;
  const flights = new Map<string, Promise<void>>();
  const project = (run: Run) => run.projectId ?? store.lead(run.leadAgentId)?.projectId;
  let disposed = false;
  const live = async (run: Run) => {
    const id = project(run);
    if (!id || disposed) return false;
    const { settings } = await deps.settings(id);
    return resolvePoint("rolestart", settings).mode !== "off" && deps.live(id);
  };
  store.roleDecisionLive = live;

  deps.effects.register("rolestart", async (effect, { record, visitAt }) => {
    if (effect.kind !== "rolestart" || !record.runId) throw new Error("Missing role decision.");
    const { role } = effect.before;
    const saved = await store.mutate(record.runId, run => {
      const check = run.startChecks?.[role];
      if (!check?.jev || check.jev.decisionId !== record.id || run.status !== "active" || run.stop
        || run.startReleased?.some(name => key(name) === role)) throw new Error("Role decision unavailable.");
      if (check.jev.state === "undone") return run;
      return { ...run, startChecks: { ...run.startChecks, [role]: { ...check, state: "unclear", at: visitAt,
        detail: "Role start decision undone. Waiting for the owner.", jev: { ...check.jev, state: "undone" } } } };
    });
    return { reopenedAt: saved.startChecks![role]!.at };
  });

  function condition(run: Run, role: string) {
    const start = run.roleStart?.[role];
    if (start?.kind !== "condition" || run.status !== "active" || run.stop || run.decisionStop
      || run.startReleased?.some(name => key(name) === role) || (run.mode === "team"
        && !run.tasks.some(task => task.role && key(task.role) === role && taskReady(run, task)))) return;
    const check = run.startChecks?.[role];
    if (check && check.jev?.state !== "waiting" && check.jev?.state !== "pending") return;
    if (!check && start.check !== "jev") return;
    return start;
  }

  async function evaluate(run: Run, role: string) {
    const start = condition(run, role);
    const projectId = project(run);
    if (!start || !projectId) return;
    let prior = run.startChecks?.[role];
    const previous = prior?.jev;
    const board = boardKey(run);
    const exhausted = previous?.state === "waiting" && previous.tries >= 5;
    if (!exhausted && previous?.state === "waiting" && prior && (previous.board === board || now() - Date.parse(prior.at) < 60_000)) return;
    const { root, settings } = await deps.settings(projectId);
    const policy = resolvePoint("rolestart", settings);
    if (!previous && (policy.mode === "off" || !await deps.live(projectId))) return;
    if (!prior) {
      const saved = await store.mutate(run.id, current => {
        if (disposed || project(current) !== projectId || current.startChecks?.[role] || boardKey(current) !== board
          || JSON.stringify(condition(current, role)) !== JSON.stringify(start)) return current;
        const pending: Check = { state: "unclear", detail: "Waiting for Jev.", at: new Date(now()).toISOString(),
          tries: 0, boardSeq: seq(current), jev: { state: "pending", board, tries: 0 } };
        return { ...current, startChecks: { ...current.startChecks, [role]: pending } };
      });
      prior = saved.startChecks?.[role];
      if (prior?.jev?.state !== "pending" || prior.jev.board !== board) return;
    }
    const tries = exhausted ? previous.tries : (previous?.tries ?? 0) + 1;
    const identity = `${run.id}:${role}:${tries}:${board}`;
    const result = exhausted ? null : await deps.askDecision({ point: "rolestart", projectId, repoRoot: root, key: identity,
      runId: run.id, itemId: run.itemId ?? undefined, rule: "undecided", facts: { condition: start.text,
        taskTitles: run.tasks.map(task => task.title).join("\n"), taskStatuses: run.tasks.map(task => `${task.id}: ${task.state}`).join("\n") } });
    if (disposed || result && !stillCurrent(result, identity, "rolestart")) return;
    const at = new Date(now()).toISOString();
    let applied = false;
    const saved = await store.mutate(run.id, current => {
      const check = current.startChecks?.[role];
      if (disposed || project(current) !== projectId || JSON.stringify(condition(current, role)) !== JSON.stringify(start)
        || boardKey(current) !== board || check?.at !== prior?.at || check?.jev?.decisionId !== previous?.decisionId) return current;
      const pass = result?.answer === "holds";
      const wait = result?.answer === "not-yet" && tries < 5;
      const held = policy.fallback === "hold";
      const detail = pass ? "Role start condition holds." : wait ? "Role start condition does not hold yet."
        : held ? `Role start check for ${role} was unclear; the role is held.` : `Role start check for ${role} was unclear; the team lead decides when it starts.`;
      const updated: Check = { ...check, state: pass ? "pass" : "unclear", at, tries: check?.tries ?? tries, detail, boardSeq: seq(current),
        jev: { board, tries, state: wait ? "waiting" : "settled", decisionId: result?.decisionId ?? previous?.decisionId } };
      let next: Run = { ...current, startChecks: { ...current.startChecks, [role]: updated } };
      if (!pass && !wait) next = addPost(next, { author: held ? "lead" : "system", agentId: held ? current.leadAgentId : "conductor",
        kind: "note", text: detail, to: held ? [] : ["lead"], files: [] }, at).run;
      applied = true;
      if (!result || result.mode === "off") return next;
      const effect = result.by === "jev" ? deps.effects.describeEffect({ kind: "rolestart", visitId: run.id, afterId: identity,
        revision: (current.decisionSequence ?? 0) + 1, startedRunId: null, before: { role, conditionId: identity } }) : { kind: "none" as const };
      return withRunDecision(next, { point: "rolestart", projectId, at }, result, effect);
    });
    if (!applied) return;
    const receipt = result && saved.decisionReceipts?.find(row => row.decisionId === result.decisionId);
    if (receipt) await deps.record(receipt);
    await deps.advance(run.id);
  }

  function schedule(id: string) {
    const run = store.get(id);
    if (disposed || !run?.roleStart || run.status !== "active") return;
    for (const role of Object.keys(run.roleStart)) {
      const key = `${id}\0${role}`;
      if (flights.has(key) || !condition(run, role)) continue;
      const flight = evaluate(run, role).catch(() => deps.log(`Role decision pending for ${id}.`)).finally(() => flights.delete(key));
      flights.set(key, flight);
    }
  }
  return { schedule, drain: () => Promise.all(flights.values()), dispose() {
    disposed = true;
    if (store.roleDecisionLive === live) delete store.roleDecisionLive;
  } };
}
