import { z } from "zod";

export const BOARD_TABS = [
  { id: "overview", label: "Overview" },
  { id: "inbox", label: "Inbox" },
  { id: "approvals", label: "Approvals" },
  { id: "workstreams", label: "Workstreams" },
  { id: "teams", label: "Teams" },
  { id: "runs", label: "Runs" },
  { id: "archive", label: "Archive" },
  { id: "activity", label: "Activity" },
  { id: "settings", label: "Settings" },
] as const;

export type BoardTab = (typeof BOARD_TABS)[number]["id"];

const id = z.string().optional();
const flag = z.literal(true).optional();
const boardRoute = z.discriminatedUnion("tab", [
  z.strictObject({ tab: z.literal("overview") }),
  z.strictObject({ tab: z.literal("inbox") }),
  z.strictObject({ tab: z.literal("approvals"), card: id }),
  z.strictObject({ tab: z.literal("workstreams"), workstream: id, block: id, edit: flag, problems: flag }),
  z.strictObject({ tab: z.literal("teams"), team: id, step: z.int().nonnegative().optional() }),
  z.strictObject({ tab: z.literal("runs"), run: id, start: flag }),
  z.strictObject({ tab: z.literal("archive"), run: id }),
  // M5 F18 adds digest navigation and its decoding.
  z.strictObject({ tab: z.literal("activity"), item: id, run: id, kind: id }),
  z.strictObject({ tab: z.literal("settings"), section: id, command: id, new: flag }),
]);

export type BoardRoute = z.infer<typeof boardRoute>;

export function normalizeBoardRoute(route: BoardRoute): BoardRoute {
  const parsed = boardRoute.safeParse(route);
  return parsed.success ? parsed.data : { tab: route.tab };
}

export function routeKey(route: BoardRoute): string {
  return JSON.stringify(normalizeBoardRoute(route));
}

const boardLink = z.strictObject({
  conductorBoard: z.literal("factory"),
  projectId: z.string().min(1),
  note: z.string().optional(),
});

export type BoardLink = z.infer<typeof boardLink>;
export type BoardLinkError = { error: "invalid-json" | "invalid-link" };

export function parseBoardLink(text: string): { projectId: string } | BoardLinkError {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: "invalid-json" };
  }
  const link = boardLink.safeParse(value);
  return link.success ? { projectId: link.data.projectId } : { error: "invalid-link" };
}

// Local project identity for the project picker and selectors (M2 F5.6).
export interface BoardProjectView {
  projectId: string;
  name: string;
}

// Status names set by the workstream engine and gates (M2 F8 and F9).
export const ITEM_STATE_ICONS = {
  working: "▶",
  waiting: "◷",
  needs: "!",
  escalated: "▲",
  shipped: "✓",
} as const;

export const HANDOFF_LIVE_MS = 30_000;
export type OverviewNodeId = "github" | "manual" | "conductor" | "you" | "automation" | `team:${string}`;
export type OverviewEdgeKind = "issues" | "requests" | "waiting" | "approved" | "start" | "done" | "escalated" | "shipped" | "tick";
export interface OverviewEdge {
  id: string;
  from: OverviewNodeId;
  to: OverviewNodeId;
  kind: OverviewEdgeKind;
  count: number;
  lastAt: string | null;
}
export type OverviewTeamState = "working" | "waiting" | "needs" | "escalated" | "idle";
export interface OverviewTeam {
  name: string;
  state: OverviewTeamState;
  roles: number;
  item: { label: string; title: string; stage: string; since: string; round: number | null; tasks: { done: number; total: number } | null; go: { to: "run" | "approvals"; id: string } } | null;
  extra: number;
  last: { label: string; title: string; at: string; runId: string | null } | null;
}
export interface OverviewGroup {
  id: string;
  name: string;
  color: string | null;
  shared: boolean;
  teams: OverviewTeam[];
}
export interface BoardOverviewView {
  at: string;
  since: string;
  truncated: boolean;
  scope: { projectId: string | null; projectName: string | null; allProjects: boolean; reason: "no-focused-project" | null };
  intake: { github: { enabled: boolean; label: string | null; today: number }; manual: { enabled: boolean; today: number } };
  conductor: { routedToday: number; handoffsToday: number; reworkLimit: number };
  you: { waiting: number; approvedToday: number };
  automation: { name: string; everyMinutes: number; state: "ran" | "skipped" | "error" | "never"; reason: string | null; lastRunAt: string | null; nextAt: string | null; paused: boolean };
  groups: OverviewGroup[];
  edges: OverviewEdge[];
  errors: { events: string | null; teams: string | null };
}
