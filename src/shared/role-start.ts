import type { BoardTask, Run, RunMember } from "./collab";
import { startOf, type Start, type Team } from "./team";

export function uiBlocked(task: BoardTask) {
  return !!task.uiRetiring || task.uiCheck?.state === "waiting";
}

export function taskSettled(task: BoardTask | undefined) {
  return !!task && !uiBlocked(task) && (task.state === "dropped" || task.state === "done");
}

export interface StartProblem {
  role: string;
  code: "no-roles" | "unknown-role" | "self-wait" | "cycle" | "empty-condition" | "no-command" | "unknown-command";
  message: string;
}

const key = (name: string) => name.trim().toLowerCase();
const cycleMessage = (roles: readonly string[]) => `These roles wait on each other, so none of them starts: ${roles.join(" → ")}.`;

function firstCycle(roles: Iterable<string>, waitsFor: (role: string) => readonly string[] | undefined): string[] | undefined {
  const path: string[] = [];
  const seen = new Set<string>();
  function visit(role: string): string[] | undefined {
    const index = path.indexOf(role);
    if (index !== -1) return [...path.slice(index), role];
    if (seen.has(role)) return;
    seen.add(role);
    path.push(role);
    for (const other of waitsFor(role) ?? []) {
      const cycle = visit(key(other));
      if (cycle) return cycle;
    }
    path.pop();
  }
  for (const role of roles) {
    const cycle = visit(role);
    if (cycle) return cycle;
  }
}

export function startProblems(team: Team, options?: { commandIds?: readonly string[] }): StartProblem[] {
  if (team.mode === "none") return [];
  const problems: StartProblem[] = [];
  const names = new Map(team.roles.map(({ name }) => [key(name), name]));
  const waits = new Map<string, string[]>();
  for (const role of team.roles) {
    const start = startOf(role);
    const name = role.name;
    const add = (code: StartProblem["code"], message: string) => problems.push({ role: name, code, message });
    if (start.kind === "after") {
      if (!start.roles.length) add("no-roles", `${name} waits for another role, but none is picked.`);
      const edges: string[] = [];
      for (const other of start.roles) {
        if (key(other) === key(name)) add("self-wait", `${name} waits for itself.`);
        else if (!names.has(key(other))) add("unknown-role", `${name} waits for ${other}, which is not a role in this team.`);
        else edges.push(other);
      }
      if (edges.length) waits.set(key(name), edges);
    } else if (start.kind === "condition") {
      if (!start.text.trim()) add("empty-condition", `${name} starts when a condition holds, but the condition is empty.`);
      if (start.check === "command") {
        if (!start.command) add("no-command", `${name}'s start check has no command picked.`);
        else if (options?.commandIds && !options.commandIds.includes(start.command)) {
          add("unknown-command", `${name}'s start check uses ${start.command}, which is not a command in this project.`);
        }
      }
    }
  }
  const cycle = firstCycle(waits.keys(), (role) => waits.get(role));
  if (cycle) {
    const roles = cycle.map((role) => names.get(role) ?? role);
    problems.push({ role: roles[0], code: "cycle", message: cycleMessage(roles) });
  }
  return problems;
}

export type RoleResult = "empty" | "pending" | "failed" | "passed" | "done";
export type RoleGate =
  | { state: "open" }
  | { state: "waiting"; on: string[]; reason: string }
  | { state: "checking"; command: string }
  | { state: "lead-decides"; reason: string; text?: string };

type GateOptions = { fallback?: "team-lead" | "hold" };

const busy = (member: RunMember) => !member.retired && (member.state === "working" || member.state === "attention");

function homeRoleKey(tabs: Run["tabs"], name: string): string {
  return tabs && Object.hasOwn(tabs, name) ? key(tabs[name]) : name;
}

export function roleResult(run: Run, role: string): RoleResult {
  const name = key(role);
  let hasTask = false;
  let failed = false;
  let passed = true;
  for (const task of run.tasks) {
    if (task.role === null || key(task.role) !== name || task.state === "dropped") continue;
    hasTask = true;
    if (!taskSettled(task)) return "pending";
    failed ||= task.verdict === "fail";
    passed &&= task.verdict === "pass";
  }
  if (!hasTask) return "empty";
  const home = homeRoleKey(run.tabs, name);
  if (run.members.some((member) => busy(member) && key(member.role) === home)) return "pending";
  return failed ? "failed" : passed ? "passed" : "done";
}

function startFor(run: Run, role: string): Start | undefined {
  const name = key(role);
  if (!run.roleStart || !Object.hasOwn(run.roleStart, name)) return;
  if (!run.startReleased?.some((released) => key(released) === name)) return run.roleStart[name];
}

function gateBeforeDeadlock(run: Run, role: string, options?: GateOptions): RoleGate {
  const start = startFor(run, role);
  if (!start || start.kind === "lead") return { state: "open" };
  if (start.kind === "condition") {
    const check = run.startChecks?.[key(role)];
    if (check?.state === "pass") return { state: "open" };
    if (check?.jev?.state === "pending" || check?.jev?.state === "waiting") {
      return { state: "waiting", on: [], reason: check.detail };
    }
    if (start.check === "command" && start.command && check?.state !== "unclear") return { state: "checking", command: start.command };
    const reason = check?.detail || (start.check === "jev" ? "Jev is off" : start.command ? "the command could not decide" : "no command is picked");
    return options?.fallback === "hold"
      ? { state: "waiting", on: [], reason: `${reason}; held by Role start fallback` }
      : { state: "lead-decides", reason, text: start.text };
  }
  if (!start.roles.length) return { state: "lead-decides", reason: `${role} waits for another role, but none is picked.` };
  const on: string[] = [];
  const reasons: string[] = [];
  for (const other of start.roles) {
    const result = roleResult(run, other);
    if (result === "passed" || (start.result === "done" && result === "done")) continue;
    on.push(other);
    reasons.push(result === "empty" ? `${other} has no task`
      : result === "failed" ? `${other} failed`
        : result === "done" ? `${other} is Done without a Passed verdict`
          : `${other} is not ${start.result === "done" ? "Done" : "Passed"}`);
  }
  return on.length ? { state: "waiting", on, reason: reasons.join("; ") } : { state: "open" };
}

function ready(run: Run, task: BoardTask): boolean {
  return task.state === "todo" && !uiBlocked(task) && task.deps.every(dep => taskSettled(run.tasks.find(candidate => key(candidate.id) === key(dep))));
}

function deadlocked(run: Run): boolean {
  if (run.tasks.some(uiBlocked)) return false;
  return !run.members.some(busy) && !run.tasks.some((task) => (task.state === "todo" || task.state === "doing")
    && (task.role === null || gateBeforeDeadlock(run, task.role).state === "open"));
}

function deadlockGate(run: Run, role: string, gate: Extract<RoleGate, { state: "waiting" }>): RoleGate {
  const cycle = firstCycle([key(role)], (other) => {
    const next = gateBeforeDeadlock(run, other);
    return next.state === "waiting" ? next.on : undefined;
  });
  return { state: "lead-decides", reason: cycle ? cycleMessage(cycle) : gate.reason };
}

export function roleGate(run: Run, role: string, options?: GateOptions): RoleGate {
  const gate = gateBeforeDeadlock(run, role, options);
  if (gate.state !== "waiting" || !gate.on.length) return gate;
  const name = key(role);
  if (!run.tasks.some((task) => task.role !== null && key(task.role) === name && ready(run, task)) || !deadlocked(run)) return gate;
  return deadlockGate(run, role, gate);
}

export function openRole(run: Run, options?: GateOptions): (role: string) => boolean {
  return (role) => gateBeforeDeadlock(run, role, options).state === "open";
}

export function stuckRoles(run: Run, options?: GateOptions): { role: string; reason: string; text?: string }[] {
  if (!run.roleStart || run.tasks.some(uiBlocked)) return [];
  const stuck: { role: string; reason: string; text?: string }[] = [];
  const seen = new Set<string>();
  let noProgress: boolean | undefined;
  for (const task of run.tasks) {
    if (task.role === null || seen.has(key(task.role)) || !ready(run, task)) continue;
    const role = task.role;
    seen.add(key(role));
    let gate = gateBeforeDeadlock(run, role, options);
    if (gate.state === "waiting" && gate.on.length && (noProgress ??= deadlocked(run))) gate = deadlockGate(run, role, gate);
    if (gate.state === "lead-decides") {
      const { state, ...detail } = gate;
      stuck.push({ role, ...detail });
    }
  }
  return stuck;
}

export function waitingOnRole(run: Run, role: string): { role: string; result: "done" | "passed" }[] {
  const name = key(role);
  const waits: { role: string; result: "done" | "passed" }[] = [];
  for (const dependent of Object.keys(run.roleStart ?? {})) {
    const start = startFor(run, dependent);
    if (start?.kind === "after" && start.roles.some((other) => key(other) === name)) waits.push({ role: dependent, result: start.result });
  }
  return waits;
}

export function closableMembers(run: Run): RunMember[] {
  return run.members.filter((member) => {
    if (member.retired || member.state !== "done") return false;
    if (run.tasks.some((task) => task.owner === member.agentId && task.state === "doing")) return false;
    if (run.mode === "delegation") {
      let summarized = false;
      for (const batch of run.batches) {
        if (!run.tasks.some((task) => task.owner === member.agentId && batch.taskIds.includes(task.id))) continue;
        if (!batch.summaryAt) return false;
        summarized = true;
      }
      return summarized;
    }
    if (!member.collected) return false;
    if (run.tasks.some((task) => task.role === null && ready(run, task) && openRole(run)(member.role))) return false;
    const role = key(member.role);
    return run.tasks.every((task) => task.role === null || homeRoleKey(run.tabs, key(task.role)) !== role
      || task.state === "dropped" || (task.state === "done" && !!task.acceptedAt));
  });
}
