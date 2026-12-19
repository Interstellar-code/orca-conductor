import type { ActivityRow } from "../src/shared/board-views";
import { runCommandStatusText, type RunCommandMenu, type RunCommandStatus } from "../src/shared/run-command";

export const runCommandNow = "2026-12-08T17:00:00Z";
export const runCommandId = "R08D3B5E2";

const commands: RunCommandMenu["commands"] = [
  { id: "unit", name: "unit", line: "  npm run unit\n  printf '%s\\n' 'unit complete'  \n", scope: null, timeoutMinutes: 10 },
  { id: "lint", name: "lint", line: "npm run lint", scope: null, timeoutMinutes: 5 },
  { id: "typecheck", name: "typecheck", line: "npm run typecheck", scope: "development", timeoutMinutes: 5 },
  { id: "build", name: "build", line: "npm run build", scope: "development", timeoutMinutes: 10 },
];
const unit = commands[0]!;
const menu: RunCommandMenu = { runId: runCommandId, revision: "run-command-fixture-revision", commands, busy: null, state: "ready" };
const status: RunCommandStatus = {
  runId: runCommandId, invocationId: "fixture-invocation", commandId: unit.id, name: unit.name, from: "runs",
  state: "passed", exitCode: 0, durationMs: 52_000, startedAt: "2026-12-08T16:59:08Z", terminalOpen: false,
  timeoutMinutes: unit.timeoutMinutes, reason: null, reasonDetail: null, resultEvent: true,
};
const unfinished = { exitCode: null, durationMs: null, resultEvent: false };
const beforeLaunch = { ...unfinished, startedAt: null };
const busy = { commandId: unit.id, name: unit.name };

type Scene = { menu?: Partial<RunCommandMenu>; status?: Partial<RunCommandStatus>; read?: "loading" | "error"; review?: true; archived?: true; itemless?: true };
const scenes = {
  "runcmd-menu": {},
  "runcmd-loading": { read: "loading" },
  "runcmd-empty": { menu: { commands: [] } },
  "runcmd-read-error": { read: "error" },
  "runcmd-running": { menu: { busy }, status: { ...unfinished, state: "running" } },
  "runcmd-passed": { status: { state: "passed" } },
  "runcmd-failed": { status: { state: "failed", exitCode: 1, durationMs: 64_000, terminalOpen: true } },
  "runcmd-timed-out": { status: { state: "timed-out", exitCode: null, durationMs: 600_000 } },
  "runcmd-unclear": { status: { state: "unclear", exitCode: null, terminalOpen: true } },
  "runcmd-cancelled": { menu: { state: "ended", commands: [], revision: null }, status: { state: "cancelled", exitCode: null } },
  "runcmd-interrupted": { status: { state: "interrupted", exitCode: null, durationMs: null } },
  "runcmd-busy": { status: { ...beforeLaunch, state: "refused", reason: "busy" } },
  "runcmd-refused-gone": { status: { ...beforeLaunch, state: "refused", reason: "unknown-command" } },
  "runcmd-no-worktree": { menu: { state: "no-worktree" }, status: { ...beforeLaunch, state: "refused", reason: "no-worktree" } },
  "runcmd-no-project": { menu: { state: "no-project", commands: [], revision: null } },
  "runcmd-host-error": { status: { ...beforeLaunch, state: "refused", reason: "host", reasonDetail: "Terminal unavailable" } },
  "runcmd-ended": { menu: { state: "ended", commands: [], revision: null } },
  "runcmd-archived-lite": { menu: { state: "ended", commands: [], revision: null }, archived: true },
  "runcmd-readonly-frame": { menu: { state: "disabled-untrusted" } },
  "runcmd-board-no-principal": { menu: { state: "disabled-untrusted" } },
  "runcmd-manage-hidden": {},
  "runcmd-long-text": { menu: { commands: [{ ...unit, name: "LongCommandName".repeat(4), line: "printf '%s' " + "averylongargument".repeat(30) }, ...commands.slice(1)] } },
  "runcmd-activity-row": { status: { state: "passed" }, itemless: true, menu: { commands: commands.filter(({ scope }) => scope === null) } },
  "runcmd-pending-approval": { menu: { busy }, status: { ...beforeLaunch, state: "pending-approval" }, review: true },
  "runcmd-disabled-untrusted": { menu: { state: "disabled-untrusted" }, review: true },
  "runcmd-held": { menu: { state: "held" }, status: { ...unfinished, state: "held", reason: "held" }, review: true },
  "runcmd-declined": { status: { ...beforeLaunch, state: "declined" }, review: true },
  "runcmd-expired": { status: { ...beforeLaunch, state: "expired" }, review: true },
  "runcmd-stale": { status: { ...beforeLaunch, state: "stale", reason: "stale" }, review: true },
  "runcmd-state-unavailable": { menu: { state: "command-state-unavailable" }, status: { ...beforeLaunch, state: "command-state-unavailable", reason: "command-state-unavailable" } },
} satisfies Record<string, Scene>;

export const runCommandFixtures = Object.fromEntries(Object.entries<Scene>(scenes).map(([key, scene]) => [key, {
  menu: { ...menu, ...scene.menu }, status: scene.status ? { ...status, ...scene.status } : null,
  read: scene.read, archived: scene.archived ?? false, itemless: scene.itemless ?? false,
  review: scene.review ? { name: unit.name, line: unit.line, scope: unit.scope, timeoutMinutes: unit.timeoutMinutes,
    cwd: "/fixtures/web/worktrees/R08D3B5E2", resultPath: null } : null,
}]));

export function manualCommandRow(result: RunCommandStatus, itemless: boolean): ActivityRow {
  return {
    id: "2026-12-000064", at: runCommandNow, kind: "command", filter: "command", actor: "user",
    text: runCommandStatusText(result).replace(/\.$/, ""),
    meta: `${itemless ? result.runId : "#52"} · run by you from ${result.from === "runs" ? "Runs" : "run report"}`,
    itemId: itemless ? null : "W000052", itemLabel: itemless ? null : "#52", runId: result.runId, target: null,
  };
}
