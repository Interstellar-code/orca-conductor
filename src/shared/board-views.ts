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
