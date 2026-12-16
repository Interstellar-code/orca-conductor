import { expect, test } from "vitest";
import { groupByDay, mergePages, shortWhen } from "../src/ui/board/activity/model";
import type { ActivityRow } from "../src/shared/board-views";

const row = (id: string, at: string): ActivityRow => ({ id, at, kind: "command", filter: "command", text: id, meta: "", actor: "conductor", itemId: null, itemLabel: null, runId: null, target: null });

test("refresh keeps older rows without repeating events", () => {
  expect(mergePages([row("b", "2026-12-07"), row("c", "2026-12-06")], [row("a", "2026-12-08"), row("b", "2026-12-07")]).map((event) => event.id)).toEqual(["a", "b", "c"]);
  expect(mergePages([row("b", "2026-12-07")], [{ ...row("b", "2026-12-07"), text: "Updated destination" }])[0]?.text).toBe("Updated destination");
});

test("merging an empty page preserves the other page's order", () => {
  const events = [row("a", "2026-12-08"), row("b", "2026-12-07")];
  expect(mergePages(events, [])).toEqual(events);
  expect(mergePages([], events)).toEqual(events);
});

test("groups events by the viewer's calendar day", () => {
  const now = new Date(2026, 11, 8, 17).getTime();
  const today = row("today", new Date(2026, 11, 8, 1).toISOString());
  const earlier = row("earlier", new Date(2026, 11, 7, 23).toISOString());
  expect(groupByDay([today, earlier], now)).toEqual({ today: [today], earlier: [earlier] });
  expect(shortWhen(earlier.at)).toMatch(/Dec 7, 23:00/);
});

test("keeps an unparseable event time visible", () => {
  expect(shortWhen("unknown time")).toBe("unknown time");
});
