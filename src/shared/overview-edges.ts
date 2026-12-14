import { HANDOFF_LIVE_MS, type OverviewEdge, type OverviewEdgeKind, type OverviewNodeId } from "./board-views";
import { compareTimestamps, type FactoryEvent, type FactoryEventAction, type FactoryEventKind } from "./work-items";

type Event = Pick<FactoryEvent, "id" | "at" | "kind" | "action" | "data" | "itemId" | "runId">;
type ActionMap = { [K in FactoryEventKind]?: Partial<Record<FactoryEventAction<K>, OverviewEdgeKind>> };
const ACTIONS = {
  github: { labeled: "issues" },
  you: { "request-added": "requests", "gate-approved": "approved", "gate-sent-back": "approved", retried: "approved", "taken-over": "approved", "brief-confirmed": "approved" },
  conductor: { "gate-waiting": "waiting", "needs-route": "waiting", "stage-started": "start", shipped: "shipped", escalated: "escalated" },
  decision: { "sent-to-you": "waiting" },
  team: { finished: "done" },
  automation: { "sweep-ran": "tick", "handoff-fired": "tick" },
} satisfies ActionMap;

export interface OverviewOwners {
  waiting: number;
  approvedToday: number;
  teamByRun: ReadonlyMap<string, string>;
  ownerNeededCodes: ReadonlySet<string>;
}

/** Classifies only the supplied day's events; the caller owns logging unattributed rows. */
export function classifyEdges(events: readonly Event[], { since, owners }: { since: string; owners: OverviewOwners }): {
  edges: OverviewEdge[]; unattributed: Event[]; handoffsToday: number;
} {
  const edges: OverviewEdge[] = [
    { id: "intake-github", from: "github", to: "conductor", kind: "issues", count: 0, lastAt: null },
    { id: "intake-manual", from: "manual", to: "conductor", kind: "requests", count: 0, lastAt: null },
    { id: "to-you", from: "conductor", to: "you", kind: "waiting", count: owners.waiting, lastAt: null },
    { id: "from-you", from: "you", to: "conductor", kind: "approved", count: owners.approvedToday, lastAt: null },
    { id: "tick", from: "automation", to: "conductor", kind: "tick", count: 0, lastAt: null },
  ];
  const byKey = new Map(edges.map((edge) => [edge.id, edge]));
  const finished = new Map<string, Event[]>();
  const teamOf = (event: Event): string | undefined => {
    const team = event.data?.team;
    return typeof team === "string" && team ? team : event.runId ? owners.teamByRun.get(event.runId) : undefined;
  };
  for (const event of events) {
    if (event.kind !== "team" || event.action !== "finished" || !event.itemId) continue;
    const rows = finished.get(event.itemId) ?? [];
    rows.push(event);
    finished.set(event.itemId, rows);
  }
  const seen = new Set<string>();
  const unattributed: Event[] = [];
  let handoffsToday = 0;
  function record(id: string, from: OverviewNodeId, to: OverviewNodeId, kind: OverviewEdgeKind, at: string, gauge = false) {
    let edge = byKey.get(id);
    if (!edge) {
      edge = { id, from, to, kind, count: 0, lastAt: null };
      edges.push(edge);
      byKey.set(id, edge);
    }
    if (!gauge) edge.count++;
    if (!edge.lastAt || compareTimestamps(at, edge.lastAt) > 0) edge.lastAt = at;
  }
  for (const event of events) {
    if (compareTimestamps(event.at, since) < 0 || seen.has(event.id)) continue;
    seen.add(event.id);
    const kind = (ACTIONS as Partial<Record<FactoryEventKind, Partial<Record<string, OverviewEdgeKind>>>>)[event.kind]?.[event.action];
    if (!kind || (kind === "start" && (typeof event.data?.team !== "string" || !event.data.team))) continue;
    if (kind !== "tick") handoffsToday++;
    if (kind === "issues") record("intake-github", "github", "conductor", kind, event.at);
    else if (kind === "requests") record("intake-manual", "manual", "conductor", kind, event.at);
    else if (kind === "waiting") record("to-you", "conductor", "you", kind, event.at, true);
    else if (kind === "approved") record("from-you", "you", "conductor", kind, event.at, true);
    else if (kind === "tick") record("tick", "automation", "conductor", kind, event.at);
    else {
      if (kind === "escalated" && typeof event.data?.code === "string" && owners.ownerNeededCodes.has(event.data.code)) {
        record("to-you", "conductor", "you", "waiting", event.at, true);
      }
      let team = kind === "start" ? event.data?.team as string : teamOf(event);
      if (!team && kind === "shipped" && event.itemId) {
        let latest: Event | undefined;
        for (const candidate of finished.get(event.itemId) ?? []) {
          if (compareTimestamps(candidate.at, event.at) <= 0 && (!latest || compareTimestamps(candidate.at, latest.at) > 0)) latest = candidate;
        }
        if (latest) team = teamOf(latest);
      }
      if (!team) {
        if (kind !== "start") unattributed.push(event);
        continue;
      }
      const node: OverviewNodeId = `team:${team}`;
      if (kind === "start") record(`start:${team}`, "conductor", node, kind, event.at);
      else record(`back:${team}:${kind}`, node, "conductor", kind, event.at);
    }
  }
  return { edges, unattributed, handoffsToday };
}

export function edgeWidth(count: number): number {
  return 1.2 + 0.45 * count ** 0.42;
}

export function isLive(edge: Pick<OverviewEdge, "lastAt">, now: number): boolean {
  return edge.lastAt !== null && now - Date.parse(edge.lastAt) <= HANDOFF_LIVE_MS;
}
