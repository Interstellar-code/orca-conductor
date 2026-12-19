import { describe, expect, it } from "vitest";
import { isManualCommandEvent, runCommandRefusalText, runCommandStatusText, type RunCommandMenu, type RunCommandRefusal, type RunCommandState, type RunCommandStatus } from "../src/shared/run-command";

const status: RunCommandStatus = {
  runId: "R8D3B5E2", invocationId: "invocation", commandId: "unit", name: "unit", from: "runs",
  state: "running", exitCode: null, durationMs: null, startedAt: null, terminalOpen: false, reason: null, reasonDetail: null,
  timeoutMinutes: 10, resultEvent: false,
};

describe("run command views and text", () => {
  it("represents a menu with a complete eligible command", () => {
    const menu: RunCommandMenu = { runId: status.runId, revision: "rev", state: "ready", busy: null,
      commands: [{ id: "unit", name: "unit", line: "npm test", scope: null, timeoutMinutes: 10 }] };
    expect(menu.commands[0]?.line).toBe("npm test");
  });

  it.each<[RunCommandState, string]>([
    ["pending-approval", "Waiting for your approval in the sidebar."],
    ["running", "Running unit in R8D3B5E2's worktree…"],
    ["passed", "unit passed · exit 0 · 52s."],
    ["failed", "unit failed · exit 3 · 52s."],
    ["timed-out", "unit timed out after 10 min."],
    ["unclear", "unit ended with no result."],
    ["cancelled", "unit was stopped because the run ended."],
    ["interrupted", "unit was interrupted when the worker restarted."],
    ["refused", "A command is already running in this worktree."],
    ["held", "This command is on hold until its previous process is confirmed stopped."],
    ["declined", "Command declined."],
    ["expired", "Approval expired. Request it again."],
    ["stale", "The command or run changed. Request it again."],
    ["command-state-unavailable", "Command state is unavailable. Restore it before running commands."],
  ])("formats %s", (state, expected) => {
    expect(runCommandStatusText({ ...status, state, exitCode: 3, durationMs: 52_000, reason: "busy" })).toBe(expected);
  });

  it("formats minutes, the full 60-character name, and a retained terminal", () => {
    const name = "x".repeat(60);
    expect(runCommandStatusText({ ...status, name, state: "failed", exitCode: 2, durationMs: 64_000, terminalOpen: true }))
      .toBe(`${name} failed · exit 2 · 1m 04s. Its terminal is still open.`);
    expect(runCommandStatusText({ ...status, state: "unclear", terminalOpen: true }))
      .toBe("unit ended with no result. Its terminal is still open.");
  });

  it.each<[RunCommandRefusal, string]>([
    ["ended", "Commands run only in live runs. This run has ended."],
    ["unknown-command", "That command is no longer in Settings › Commands."],
    ["no-worktree", "This run's worktree is not there any more."],
    ["no-project", "This project is not available on this Mac."],
    ["busy", "A command is already running in this worktree."],
    ["held", "This command is on hold until its previous process is confirmed stopped."],
    ["stale", "The command or run changed. Request it again."],
    ["command-state-unavailable", "Command state is unavailable. Restore it before running commands."],
    ["host", "Orca could not open a terminal: unavailable."],
    ["unauthorized", "Only the verified owner can run commands."],
    ["disabled-untrusted", "Run commands are unavailable until owner verification and recovery are supported."],
  ])("formats %s refusal", (reason, expected) => {
    expect(runCommandRefusalText(reason, "unavailable")).toBe(expected);
  });

  it("renders persisted host refusal detail after a status round trip", () => {
    const saved: RunCommandStatus = { ...status, state: "refused", reason: "host", reasonDetail: "Terminal unavailable" };
    const restored: RunCommandStatus = JSON.parse(JSON.stringify(saved));
    expect(runCommandStatusText(restored)).toBe("Orca could not open a terminal: Terminal unavailable.");
  });

  it("identifies only manual command events", () => {
    expect(isManualCommandEvent({ kind: "command", data: { trigger: "manual" } })).toBe(true);
    expect(isManualCommandEvent({ kind: "command", data: { trigger: "block" } })).toBe(false);
    expect(isManualCommandEvent({ kind: "command", data: { trigger: "exit" } })).toBe(false);
    expect(isManualCommandEvent({ kind: "command", data: null })).toBe(false);
    expect(isManualCommandEvent({ kind: "you", data: { trigger: "manual" } })).toBe(false);
  });
});
