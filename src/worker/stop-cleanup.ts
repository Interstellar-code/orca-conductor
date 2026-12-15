import type { StopBinding, StopEndpoint } from "../shared/collab";
import type { OrcaAdapter } from "./adapter";
import type { StopCleanupPort } from "./board-owner";
import type { Dispatch } from "./orchestra";

type Terminal = Extract<StopEndpoint, { kind: "terminal" }>;
type TerminalState = { incarnationId: string; connected: boolean };
type Failure = { reason: string };
const failure = (error: unknown): Failure => ({ reason: error instanceof Error ? error.message : String(error) });

export function localStopCleanup(adapter: Pick<OrcaAdapter, "runCli">): StopCleanupPort {
  const cli = <T>(args: string[]) => adapter.runCli<T>([...args, "--environment", "local"], 10_000);
  async function show(target: Terminal, binding: StopBinding): Promise<TerminalState> {
    const { terminal } = await cli<{ terminal?: { incarnationId?: string; worktreePath?: string; connected?: boolean } }>(["terminal", "show", "--terminal", target.id]);
    if (!terminal?.incarnationId || typeof terminal.connected !== "boolean") throw new Error("Orca did not identify this terminal.");
    if (terminal.worktreePath !== binding.worktreePath) throw new Error("The terminal belongs to a different worktree.");
    if (target.incarnationId && target.incarnationId !== terminal.incarnationId) throw new Error("The terminal incarnation changed.");
    return { incarnationId: terminal.incarnationId, connected: terminal.connected };
  }
  async function dispatchState(target: Extract<StopEndpoint, { kind: "dispatch" }>) {
    const state = await cli<Dispatch>(["orchestration", "worker-show", "--dispatch", target.id]);
    if (state?.dispatchId !== target.id || state.runId !== target.orcaRunId || (target.taskId && state.taskId !== target.taskId)
      || typeof state.state !== "string") throw new Error("Orca did not verify this attached dispatch.");
    return /^(succeeded|failed|stopped|abandoned|cancelled|canceled)$/.test(state.state);
  }
  return {
    async terminalIdentity(target, binding) {
      const { incarnationId } = await show(target, binding);
      return { incarnationId };
    },
    async probe(target, binding) {
      try {
        if (target.kind === "dispatch") return await dispatchState(target) ? "gone" : "attached-dispatch";
        if (target.kind !== "terminal" || !target.incarnationId) return { reason: "No verified terminal incarnation was recorded." };
        return (await show(target, binding)).connected ? "live" : "gone";
      } catch (error) { return failure(error); }
    },
    async interrupt(target, binding) {
      try {
        if (target.kind !== "terminal" || !target.incarnationId) return { reason: "Only an identified terminal may be closed." };
        const before = await show(target, binding);
        if (!before.connected) return "gone";
        // Orca has no compare-and-close; the incarnation can change between this check and the close.
        const result = await cli<{ close?: { ptyKilled?: boolean } }>(["terminal", "close", "--terminal", target.id]);
        const exited = result?.close?.ptyKilled === true || (await cli<{ status?: string }>(["terminal", "wait", "--terminal", target.id, "--for", "exit", "--timeout-ms", "3000"])).status === "exited";
        if (exited && !(await show(target, binding)).connected) return "closed";
        return { reason: "Orca did not confirm terminal exit." };
      } catch (error) { return failure(error); }
    },
    async fenceAttached(target) {
      try {
        if (!await dispatchState(target)) {
          await cli(["orchestration", "worker-abandon", "--dispatch", target.id]);
          if (!await dispatchState(target)) return { reason: "Orca did not confirm dispatch settlement." };
        }
        return "settled";
      } catch (error) { return failure(error); }
    },
  };
}
