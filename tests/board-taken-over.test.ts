import { expect, it } from "vitest";
import { createBoardInboxApprovalsReads } from "../src/worker/board-inbox-approvals-api";
import type { WorkItem } from "../src/shared/work-items";
import { defaultFactorySettings } from "../src/shared/factory-settings";

it("scopes parked rows, reports capacity and removed destinations, and sorts oldest first", async () => {
  const item = (id: string, projectId: string, at: string, block = "build") => ({
    id, projectId, projectPath: null, title: id, source: "github", sourceRef: { kind: "github", id, label: null, url: null },
    workspaceId: "ws", status: "needs", flow: { workstream: "dev", block, seq: 2, takenOver: { at, worktreePath: "/work", cleanup: { workspaceId: "parked-ws", runId: null, finished: true } } },
  }) as unknown as WorkItem;
  const items = [item("2", "p", "2026-02-01T00:00:00.000Z"), item("1", "p", "2026-01-01T00:00:00.000Z", "removed"), item("3", "q", "2026-01-02T00:00:00.000Z")];
  const busy = { ...item("4", "p", "2026-01-01T00:00:00.000Z"), status: "working", flow: { ...items[0].flow!, takenOver: null } } as WorkItem;
  const approvals = { context: async (selector: { projectId?: string; allProjects?: boolean }) => {
    if ("bad" in selector) throw new Error("invalid selector");
    return { scope: { projectId: selector.projectId ?? null, allProjects: !!selector.allProjects, reason: null }, projectsByPath: new Map(), projects: [], leads: [] };
  } } as never;
  const settings = defaultFactorySettings();
  const api = createBoardInboxApprovalsReads({ approvals, settings: null as never, items: { all: async () => [...items, busy], routeSnapshot: async () => undefined },
    project: async () => ({ settings, flows: { dev: { flow: { name: "Development", blocks: [{ id: "build", title: "Build" }] }, problems: [] } } }) as never,
    runReason: () => null });
  const view = await api.boardTakenOver({ projectId: "p" });
  expect(view.rows.map((row) => [row.itemId, row.projectId, row.lands, row.canReturn])).toEqual([["1", "p", "inbox", true], ["2", "p", "block", false]]);
  expect(view.rows[1]).toMatchObject({ label: "#2", workstream: "Development", block: "Build", workspaceId: "parked-ws", parkedBy: "taken-over", seq: 2 });
  expect((await api.boardTakenOver({ allProjects: true })).rows.map((row) => row.projectId)).toEqual(["p", "q", "p"]);
  await expect(api.boardTakenOver({ bad: true } as never)).rejects.toThrow("invalid selector");
  settings.capacity.perWorkstream.dev = 2;
  expect((await api.boardTakenOver({ projectId: "p" })).rows.find(({ itemId }) => itemId === "2")?.canReturn).toBe(true);
});
