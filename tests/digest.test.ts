import { expect, test } from "vitest";
import type { ItemFlow } from "../src/shared/item-flow";
import type { FactoryEvent, WorkItem } from "../src/shared/work-items";
import { buildDigest } from "../src/worker/digest";

const now = new Date(2026, 11, 8, 18);
const until = now.toISOString();
const since = new Date(2026, 11, 7, 18).toISOString();
const mid = new Date(2026, 11, 8, 16).toISOString();
const projects = [{ projectId: "z", name: "Zeta" }, { projectId: "empty", name: "Empty" },
  { projectId: "a", name: "Alpha", approvalCards: new Map([["WI2", "card2"]]) }];

function item(id: string, projectId: string, status: WorkItem["status"], flow: ItemFlow | null = null): WorkItem {
  return { version: 1, id, title: "Update docs", details: "private issue body", status, kind: "chore", source: "github",
    sourceRef: { kind: "github", id: id.slice(2), url: null, label: null }, projectId, workspaceId: null,
    labels: [], goesTo: { workstream: "docs", block: "release" }, flow, projectPath: null, projectName: null,
    visits: [{ workstream: "docs", stage: "release", at: mid, leftAt: null, runId: "R00000001", note: "" }],
    createdAt: mid, updatedAt: mid };
}

function event(index: number, action: string, fields: Partial<FactoryEvent> = {}): FactoryEvent {
  return { id: `2026-12-${String(index).padStart(6, "0")}`, kind: "conductor", action, at: mid, projectId: "a",
    itemId: null, runId: null, actor: "conductor", text: "private output", meta: "", data: null, ...fields };
}

const gate = { awaiting: { kind: "gate", code: "gate-waiting", at: mid, reason: "Plan approval" } } as ItemFlow;

test("builds one fixed view grouped by project with working row targets", () => {
  const events = [event(1, "shipped", { itemId: "WI1", data: { title: "Released docs" } }),
    event(2, "escalated", { projectId: "z", itemId: "WI3", data: { code: "stalled", reason: "The team did not answer." } }),
    event(3, "stall-nudged", { kind: "automation", projectId: "z" }),
    event(4, "stage-restarted", { data: { cause: "limit", to: "fallback" } }),
    event(5, "member-swapped", { data: { cause: "limit", to: null } }),
    event(6, "shipped", { projectId: "empty", at: since }),
    event(7, "escalated", { projectId: "empty", at: new Date(now.getTime() + 1).toISOString() }),
    event(8, "escalated", { projectId: "not-selected" })];
  const items = [item("WI1", "a", "shipped"), item("WI2", "a", "needs", gate), item("WI3", "z", "open"),
    item("WI4", "empty", "needs", { ...gate, held: { code: "stalled" } } as unknown as ItemFlow)];
  const input = { events, items, projects, since, until, now };
  const result = buildDigest(input);
  expect(buildDigest(input)).toEqual(result);
  expect(result).toEqual({
    id: "2026-12-08-1800", slot: "18:00", at: until, late: false, counts: { shipped: 1, waiting: 1, escalated: 1 },
    projects: [
      { projectId: "a", name: "Alpha", since, until, counts: { shipped: 1, waiting: 1, escalated: 0 },
        fallbackMoves: 1, stallNudges: 0, escalated: [],
        shipped: [{ id: events[0].id, label: "#1", title: "Released docs", workstream: "docs", target: { tab: "archive", run: "R00000001" } }],
        waiting: [{ id: "WI2", label: "#2", title: "Update docs", workstream: "docs", why: "Plan approval", ageMs: 7_200_000,
          target: { tab: "approvals", projectId: "a", card: "card2" } }] },
      { projectId: "z", name: "Zeta", since, until, counts: { shipped: 0, waiting: 0, escalated: 1 },
        fallbackMoves: 0, stallNudges: 1, shipped: [], waiting: [],
        escalated: [{ id: events[1].id, label: "#3", title: "Update docs", workstream: "docs", at: mid,
          why: "The team did not answer.", target: { tab: "activity", item: "WI3" } }] },
    ],
  });
});

test("keeps a section-only project and omits empty parts and empty days", () => {
  const part = { id: "extra", title: "Extra", lines: ["Only this section"] };
  const input = { events: [], items: [], projects, since, until, now };
  expect(buildDigest(input)).toBeNull();
  expect(buildDigest({ ...input, sections: new Map([["a", [{ ...part, lines: [] }]]]) })).toBeNull();
  expect(buildDigest({ ...input, sections: new Map([["z", [part]]]) })).toMatchObject({
    counts: { shipped: 0, waiting: 0, escalated: 0 }, projects: [{ projectId: "z", sections: [part] }],
  });
});

test("uses each project's previous cutoff and includes the end of the window", () => {
  const input = { projects, items: [], now, until, since: new Map([["a", mid], ["z", since]]) };
  const digest = buildDigest({ ...input, events: [event(1, "shipped", { itemId: "WI1", at: mid }),
    event(2, "shipped", { itemId: "WI2", projectId: "z", at: mid }), event(3, "shipped", { itemId: "WI3", at: until })] });
  expect(digest?.projects.map((project) => [project.projectId, project.since, project.shipped.map(({ label }) => label)]))
    .toEqual([["a", mid, ["WI3"]], ["z", since, ["WI2"]]]);
});
