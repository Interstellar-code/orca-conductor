import type { Run } from "../../shared/collab";
import type { LimitView, LimitsView, RunView } from "../../shared/views";
import type { FallbackChainRow } from "../../worker/fallback";

export type ChainUsage = FallbackChainRow["usedBy"];
export type LimitMember = Pick<RunView["members"][number], "agentId" | "agent" | "model" | "role" | "title" | "retired" | "limit" | "replaces" | "replacedBy">;
export type LimitRun = Pick<Run, "swaps" | "limitWait">;

export type LimitsRead =
  | { kind: "ready"; limits: readonly LimitView[]; builtin: LimitsView["builtin"] }
  | { kind: "unknown"; builtin?: LimitsView["builtin"] };

export async function readLimits(load: () => Promise<LimitsView>): Promise<LimitsRead> {
  try {
    const view = await load();
    // The worker can return cached limits with a non-null problem even if ok is true.
    return view.ok && view.problem === null ? { kind: "ready", limits: view.limits, builtin: view.builtin }
      : { kind: "unknown", builtin: view.builtin };
  } catch {
    return { kind: "unknown" };
  }
}

export function modelParts(key: string): { agent: string | null; model: string } {
  const colon = key.indexOf(":");
  return colon < 0 ? { agent: null, model: key } : { agent: key.slice(0, colon), model: key.slice(colon + 1) };
}

/** A retire flag alone does not say why the member retired. Match to the recorded member, not the role. */
export function memberLimitRecord(member: LimitMember, run: LimitRun) {
  const { agentId, limit } = member;
  const swap = run.swaps?.findLast((record) => record.scope === "member" && record.fromAgentId === agentId);
  return {
    limit, swap,
    wait: run.limitWait?.find((entry) => entry.agentId === agentId),
  };
}
