import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ownerHost } from "../dev/jev-owner-host";
import type { BoardInboxItemsView } from "../src/shared/board-views";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { githubIssuesUrl } from "../src/worker/board-inbox-approvals-api";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-08T17:00:00.000Z";

async function inbox() {
  const root = await mkdtemp(join(tmpdir(), "board-inbox-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const projects = ["first", "second"].map(id => ({ id, name: id, path: join(root, id), hostId: "local" }));
  const adapter = new OrcaAdapter({
    host: { has: () => true, async call(method: string) {
      if (method === "project.list") return { projects };
      if (method === "workspace.list") return { workspaces: [] };
      throw new Error(`Unexpected host method: ${method}`);
    } },
    storage: { get: async () => false }, log() {},
  } as unknown as OrcaWorker);
  const store = new Store(join(root, "data"));
  await store.load();
  const workItems = new WorkItems(store.dir);
  const api = createApi({ adapter, store, workItems, eventLog: new EventLog(store.dir),
    settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  const add = (title: string, projectId = "first", github = false) => workItems.create({
    title, projectId, projectPath: join(root, projectId), kind: "bug", source: github ? "github" : "manual",
    ...(github && { sourceRef: { kind: "github" as const, id: "42", url: "https://github.com/o/r/issues/42", label: "factory" } }),
  }, at);
  return { api, workItems, add };
}

it("keeps ordinary intake out of the supplemental read and scopes persisted route history", async () => {
  const { api, workItems, add } = await inbox();
  const first = { projectId: "first" };
  await add("Ordinary");
  expect((await api.boardInboxItems(first)).rows).toEqual([]);
  const routed = await add("Routed");
  const owner = await add("Owner", "second");
  const route = { source: "jev", score: 0.91, jev: { answer: "triage/start", score: 0.91, threshold: 0.85 } } as const;
  const picked = { source: "owner", score: null, jev: { answer: "fix/start", score: 0.71, threshold: 0.85 } } as const;
  await workItems.setFlowState(routed.id, null, "open", at, { expectedRevision: 0, route: { ...route, decisionId: "private" } });
  await workItems.setFlowState(owner.id, null, "open", at, { expectedRevision: 0, route: picked });
  expect((await api.boardInboxItems(first)).rows).toEqual([{
    itemId: routed.id, projectId: "first", title: "Routed", label: expect.any(String), route,
    flow: null, revision: null, issueNumber: null,
  }]);
  expect((await api.boardInboxItems({ allProjects: true })).rows).toContainEqual(expect.objectContaining({ itemId: owner.id, route: picked }));
});

it("omits persisted routes without a Jev label but keeps scored history", async () => {
  const { api, workItems, add } = await inbox();
  const jev = { answer: "fix/start", score: 0.71, threshold: 0.85 };
  for (const route of [
    { source: "rule", score: null, jev: null },
    { source: "fallback", score: 0.71, jev },
    { source: "owner", score: null, jev: null },
    { source: "owner", score: null, jev: { ...jev, score: 0.85 } },
    { source: "owner", score: null, jev: { ...jev, answer: " " } },
    { source: "jev", score: null, jev: null },
  ] as const) {
    const item = await add(route.source);
    await workItems.setFlowState(item.id, null, "open", at, { expectedRevision: 0, route });
  }
  const history = await add("Scored history");
  const route = { source: "jev", score: 0.91, jev: null } as const;
  await workItems.setFlowState(history.id, null, "ended", at, { expectedRevision: 0, route });
  expect((await api.boardInboxItems({ projectId: "first" })).rows).toEqual([
    expect.objectContaining({ itemId: history.id, route }),
  ]);
});

it.each(["failed", "closed"])("does not mistake a duplicate decision for routing before or after a %s close", async phase => {
  const root = await mkdtemp(join(tmpdir(), "board-dupe-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const host = await ownerHost(root, phase === "failed");
  onTestFinished(() => host.stop());
  const read = async () => {
    const view = await host.read("api.boardInboxItems", {}) as BoardInboxItemsView;
    return view.rows.find(row => row.itemId === host.itemId);
  };
  const item = await host.item();
  expect(item?.route).toMatchObject({ source: "jev", decisionId: item?.duplicate?.decisionId, jev: { answer: "#33" } });
  const held = await read();
  expect(held?.duplicate?.candidates).toContain("#33");
  expect(held).not.toHaveProperty("route");
  await host.owner("api.duplicateAnswer", { itemId: host.itemId, expectedRevision: held!.revision,
    answer: "duplicate", ofRef: "#33", operationId: "close" });
  expect((await host.item())?.duplicate?.review?.phase).toBe(phase);
  const after = await read();
  if (phase === "closed") expect(after).toBeUndefined();
  else {
    expect(after?.duplicate?.review?.phase).toBe("failed");
    expect(after).not.toHaveProperty("route");
  }
});

it("keeps a genuine route after a duplicate is released", async () => {
  const { api, workItems, add } = await inbox();
  const item = await add("Released");
  const route = { source: "jev", score: 0.92, jev: { answer: "triage/start", score: 0.92, threshold: 0.85 } } as const;
  await workItems.setFlowState(item.id, null, "open", at, {
    expectedRevision: 0, route: { ...route, decisionId: "route" },
    duplicate: { decisionId: "dupe", candidates: ["#33"],
      review: { operationId: "release", expectedRevision: 0, answer: "not-a-duplicate", phase: "released" } },
  });
  expect((await api.boardInboxItems({ projectId: "first" })).rows).toMatchObject([{ itemId: item.id, route }]);
});

it("reads every held duplicate with the current revision, including failed closes and manual items", async () => {
  const { api, workItems, add } = await inbox();
  const issue = await add("Issue", "first", true);
  const manual = await add("Manual");
  const flow = {
    workstream: null, block: null, seq: 0, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
    sendBackBypass: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
    awaiting: { kind: "held" as const, code: "duplicate-suspected" as const, reason: "Review", point: "dupe" as const, at, token: "private" },
  };
  const duplicate = { decisionId: "dupe", candidates: ["#33", "#34"] };
  const failed = { ...duplicate, review: { operationId: "close", expectedRevision: 1, ofRef: "#33", answer: "duplicate", phase: "failed" } as const };
  for (const item of [issue, manual]) await workItems.setFlowState(item.id, flow, "needs", at, { expectedRevision: 0, duplicate });
  await workItems.setFlowState(issue.id, flow, "needs", at, { expectedRevision: 1, duplicate: failed });
  const selector = { projectId: "first" };
  const held = { awaiting: { kind: "held", code: "duplicate-suspected" } };
  const { rows } = await api.boardInboxItems(selector);
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({ itemId: issue.id, projectId: "first", title: "Issue", label: "#42",
    duplicate: failed, flow: held, revision: 2, issueNumber: 42 });
  expect(rows).toContainEqual({ itemId: manual.id, projectId: "first", title: "Manual", label: expect.any(String),
    duplicate, flow: held, revision: 1, issueNumber: null });
  vi.spyOn(workItems, "routeSnapshot").mockResolvedValueOnce(undefined);
  await expect(api.boardInboxItems(selector)).rejects.toThrow("Duplicate review unavailable.");
});

describe("GitHub issue links", () => {
  it("only builds links for a validated repository and positive issue number", () => {
    expect(githubIssuesUrl("owner/repo", true, 12)).toEqual({ url: "https://github.com/owner/repo/issues/12", reason: null });
    expect(githubIssuesUrl("owner/repo", true)).toEqual({ url: "https://github.com/owner/repo/issues?q=is%3Aissue+is%3Aopen+label%3Afactory", reason: null });
    expect(githubIssuesUrl("owner/repo/../../evil", true).url).toBeNull();
    expect(githubIssuesUrl("owner/..", true).url).toBeNull();
    expect(githubIssuesUrl("owner/repo", false).url).toBeNull();
    expect(githubIssuesUrl("owner/repo", true, -1).url).toBeNull();
  });
});
