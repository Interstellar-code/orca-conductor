import type { BoardOverviewView } from "../shared/board-views";
import type { FactorySettings } from "../shared/factory-settings";
import { compareTimestamps, type FactoryEvent } from "../shared/work-items";
import type { EventLog } from "./event-log";
import { nextSweepAt } from "./intake";

const relevant = (event: FactoryEvent) => (event.kind === "team" && event.action === "finished")
  || (event.kind === "conductor" && (event.action === "shipped" || event.action === "stage-started"));

/** Observe each EventLog append so backdated rows and concurrent cold scans remain correct. */
export function createOverviewHistory(events: Pick<EventLog, "scan">) {
  type Entry = { rows?: readonly FactoryEvent[]; pending: Map<string, FactoryEvent>; loading?: Promise<readonly FactoryEvent[]> };
  const cache = new Map<string, Entry>();
  async function read(projectId: string): Promise<readonly FactoryEvent[]> {
    let entry = cache.get(projectId);
    if (!entry) {
      entry = { pending: new Map() };
      cache.set(projectId, entry);
      const current = entry;
      current.loading = (async () => {
        try {
          const page = await events.scan({ limit: Infinity, budget: Infinity, include: (event) => event.projectId === projectId && relevant(event) });
          const rows = new Map(page.events.map((event) => [event.id, event]));
          for (const [id, event] of current.pending) rows.set(id, event);
          current.pending.clear();
          return current.rows = [...rows.values()].sort((a, b) => b.id.localeCompare(a.id));
        } catch (error) {
          if (cache.get(projectId) === current) cache.delete(projectId);
          throw error;
        }
      })();
    }
    return entry.rows ?? await entry.loading!;
  }
  return {
    read,
    observe(event: FactoryEvent) {
      if (!event.projectId || !relevant(event)) return;
      const entry = cache.get(event.projectId);
      if (!entry) return;
      if (!entry.rows) entry.pending.set(event.id, event);
      else if (!entry.rows.some((row) => row.id === event.id)) entry.rows = [...entry.rows, event].sort((a, b) => b.id.localeCompare(a.id));
    },
  };
}

/** Projected from the same cached automation events as the Factory summary. */
export function overviewSweep(events: readonly FactoryEvent[], projectId: string, settings: FactorySettings, paused: boolean): Omit<BoardOverviewView["automation"], "everyMinutes"> {
  let sweep: FactoryEvent | undefined;
  for (const event of events) {
    if (event.projectId !== projectId || event.kind !== "automation" || event.action !== "sweep-ran"
      || (event.data?.automation && event.data.automation !== "Intake sweep")) continue;
    if (!sweep || compareTimestamps(event.at, sweep.at) > 0) sweep = event;
  }
  const result = sweep?.data?.result;
  return { name: "Intake sweep" as const, state: !sweep ? "never" as const : result === "skipped" || result === "error" ? result : "ran" as const,
    reason: typeof sweep?.data?.reason === "string" ? sweep.data.reason : null, lastRunAt: sweep?.at ?? null,
    nextAt: sweep && !paused ? nextSweepAt(sweep.at, settings) : null, paused };
}
