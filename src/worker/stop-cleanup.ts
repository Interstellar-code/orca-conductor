import { isChatHandle } from "../shared/agents";
import type { StopBinding, StopEndpoint } from "../shared/collab";
import type { OrcaAdapter } from "./adapter";
import type { StopCleanupPort } from "./board-owner";
import type { Dispatch } from "./orchestra";
import type { Store } from "./store";

type Terminal = Extract<StopEndpoint, { kind: "terminal" }>;
type TerminalState = { incarnationId: string; connected: boolean };
type Failure = { reason: string };
const failure = (error: unknown): Failure => ({ reason: error instanceof Error ? error.message : String(error) });
const localCli = <T>(adapter: Pick<OrcaAdapter, "runCli">, args: string[]) =>
  adapter.runCli<T>([...args, "--environment", "local"], 10_000);
const terminalShow = (adapter: Pick<OrcaAdapter, "runCli">, id: string) =>
  localCli<{ terminal?: { incarnationId?: string; worktreePath?: string; connected?: boolean } }>(adapter, ["terminal", "show", "--terminal", id]);

/** Capture from the launch, never from review. A missed read leaves the ordinary End action available. */
export function recordStopIncarnation(adapter: Pick<OrcaAdapter, "runCli">, store: Store, id: string, path: string, launchId: string, bound: Promise<void>): void {
  if (isChatHandle(id)) return;
  void Promise.all([terminalShow(adapter, id), bound]).then(async ([{ terminal }]) => {
    const incarnationId = terminal?.incarnationId;
    if (typeof incarnationId !== "string" || !incarnationId || terminal?.worktreePath !== path || terminal.connected !== true) return;
    await store.updateIndex((index) => {
      const lead = index.leads[id];
      if (lead?.launchId === launchId) index.leads[id] = { ...lead, incarnationId };
      else {
        const member = index.members[id];
        if (member?.launchedFor?.launchId !== launchId) return false;
        index.members[id] = { ...member, incarnationId };
      }
    });
  }).catch(() => undefined);
}

export function localStopCleanup(adapter: Pick<OrcaAdapter, "runCli">): StopCleanupPort {
  const cli = <T>(args: string[]) => localCli<T>(adapter, args);
  async function show(target: Terminal, binding: StopBinding): Promise<TerminalState> {
    const { terminal } = await terminalShow(adapter, target.id);
    if (!terminal?.incarnationId || typeof terminal.connected !== "boolean") throw new Error("Orca did not identify this terminal.");
    if (target.incarnationId !== terminal.incarnationId) throw new Error("The terminal incarnation changed.");
    if (terminal.worktreePath !== binding.worktreePath && (terminal.connected || terminal.worktreePath)) {
      throw new Error("The terminal belongs to a different worktree.");
    }
    return { incarnationId: terminal.incarnationId, connected: terminal.connected };
  }
  async function exited(target: Terminal, binding: StopBinding): Promise<boolean> {
    const result = await cli<{ wait?: { status?: string } }>(["terminal", "wait", "--terminal", target.id, "--for", "exit", "--timeout-ms", "3000"]);
    return result?.wait?.status === "exited" && !(await show(target, binding)).connected;
  }
  async function dispatchState(target: Extract<StopEndpoint, { kind: "dispatch" }>) {
    const state = await cli<Dispatch>(["orchestration", "worker-show", "--dispatch", target.id]);
    if (state?.dispatchId !== target.id || state.runId !== target.orcaRunId || (target.taskId && state.taskId !== target.taskId)
      || typeof state.state !== "string") throw new Error("Orca did not verify this attached dispatch.");
    return /^(succeeded|failed|stopped|abandoned|cancelled|canceled)$/.test(state.state);
  }
  return {
    async verifyTerminal(target, binding) { await show(target, binding); },
    async isTerminalLive(target) {
      // Only a handle Orca no longer knows may be attested; a timeout or an unreadable answer proves nothing.
      const { terminal } = await terminalShow(adapter, target.id).catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === "terminal_handle_stale") return { terminal: { connected: false, incarnationId: undefined } };
        throw error;
      });
      if (typeof terminal?.connected !== "boolean") throw new Error("Orca did not identify this terminal.");
      return terminal.connected && (!target.incarnationId || !terminal.incarnationId || terminal.incarnationId === target.incarnationId);
    },
    async probe(target, binding) {
      try {
        if (target.kind === "dispatch") return await dispatchState(target) ? "gone" : "attached-dispatch";
        if (target.kind !== "terminal" || !target.incarnationId) return { reason: "No verified terminal incarnation was recorded." };
        if ((await show(target, binding)).connected) return "live";
        return await exited(target, binding) ? "gone" : { reason: "Orca did not confirm terminal exit." };
      } catch (error) { return failure(error); }
    },
    async interrupt(target, binding) {
      try {
        if (target.kind !== "terminal" || !target.incarnationId) return { reason: "Only an identified terminal may be closed." };
        const before = await show(target, binding);
        // Orca has no compare-and-close; the incarnation can change between this check and the close.
        if (before.connected) await cli(["terminal", "close", "--terminal", target.id]);
        return await exited(target, binding) ? (before.connected ? "closed" : "gone") : { reason: "Orca did not confirm terminal exit." };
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
