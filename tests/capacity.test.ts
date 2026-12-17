import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createRun, updateMember, upsertMember } from "../src/shared/collab";
import { FactorySettingsSchema } from "../src/shared/factory-settings";
import type { ItemFlow } from "../src/shared/item-flow";
import { TeamSchema } from "../src/shared/team";
import type { WorkItem } from "../src/shared/work-items";
import { agentUsage, checkLimits, createCapacityAdmission, kickoffAgents, readCapacity, slotReason, slotUsage } from "../src/worker/capacity";
import { readFactorySettings } from "../src/worker/factory-settings";

const at = "2026-12-08T17:00:00.000Z";
const workstreams = ["delivery", "docs", "support"];
const team = TeamSchema.parse({ version: 2, lead: { agent: "claude" }, roles: [
  { name: "Builder", agent: "claude" }, { name: "Reviewer", agent: "codex", start: { kind: "lead" } },
] });

const flow: ItemFlow = {
  workstream: "delivery", block: "build", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
  sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: at, lastResult: null, workspacePath: null,
};

function item(id: string, patch: Partial<WorkItem> = {}): WorkItem {
  return { version: 1, id, title: id, details: "", kind: "feature", source: "manual", sourceRef: null, status: "working",
    projectId: "repo", projectPath: null, projectName: null, workspaceId: null, labels: [], goesTo: null, visits: [],
    createdAt: at, updatedAt: at, flow, ...patch };
}

function sessionData() {
  const oneOff = createRun({ id: "R00000001", leadAgentId: "chat-lead", workspaceId: "other-project", mode: "team", title: "One-off", now: at });
  const closed = { ...createRun({ id: "R00000002", leadAgentId: "closed-lead", workspaceId: "repo", mode: "team", title: "Closed", now: at }),
    status: "closed" as const, endedAt: at };
  const members = new Map([["terminal-member", { agent: "claude" }], ["terminal-retired", { agent: "claude" }]]);
  let run = oneOff;
  for (const agentId of ["terminal-member", "terminal-retired", "missing"]) {
    run = upsertMember(run, { role: "build", agentId, title: agentId, task: "Build" }, at);
  }
  run = updateMember(run, "terminal-retired", { retired: true }, at);
  return {
    load: async () => {}, allRuns: () => [run, closed],
    lead: () => ({ team, endedAt: null }), member: (id: string) => members.get(id),
  };
}

it("uses schema defaults, preserves zero and drops stale workstream ids and uncapped or off agents", () => {
  expect(readCapacity({}, workstreams, ["claude"])).toEqual({
    inFlight: 6, caps: new Map(workstreams.map((id) => [id, 1])), atOnce: new Map(),
  });
  const settings = FactorySettingsSchema.parse({ version: 1, capacity: { itemsInFlight: 2, perWorkstream: { docs: 0, old: 4 } },
    agents: { claude: { atOnce: null }, codex: { atOnce: 0 }, omp: { on: false, atOnce: 2 } } });
  expect(readCapacity(settings, workstreams, ["claude", "codex", "omp"])).toEqual({
    inFlight: 2, caps: new Map([["delivery", 1], ["docs", 0], ["support", 1]]), atOnce: new Map([["codex", 0]]),
  });
});

it("counts live factory items at gates and checks, excluding released slots, queued items and other projects", () => {
  const items = [item("gate", { status: "needs", flow: { ...flow, awaiting: { kind: "gate", code: "gate-waiting", at, reason: "Review" } } }),
    item("checks", { status: "waiting", flow: { ...flow, workstream: "docs" } }),
    item("held", { flow: { ...flow, held: { reason: "paused", since: at, next: { workstream: "docs", block: "write" } } } }),
    item("shipped", { status: "shipped" }), item("ended", { status: "ended" }), item("terminal", { flow: { ...flow, terminal: "shipped" } }),
    item("taken-over", { flow: { ...flow, takenOver: { at, worktreePath: null } } }), item("queued", { flow: null }),
    item("no-workstream", { flow: { ...flow, workstream: null } }), item("other", { projectId: "elsewhere" })];
  expect(slotUsage(items, "repo")).toEqual({ items: 3, perWorkstream: new Map([["delivery", 2], ["docs", 1]]) });
});

it("counts non-retired chat and terminal sessions in an open one-off and logs unmatched members", () => {
  const store = sessionData();
  const log = vi.fn();
  expect(agentUsage(store.allRuns(), store, log)).toEqual(new Map([["claude", 2]]));
  expect(log.mock.calls).toEqual([["Capacity: no session record for missing (missing) in R00000001."]]);
});

it("counts a stopping member until it closes, and reserves initial staffing", () => {
  const store = sessionData();
  const base = store.allRuns()[0];
  const stopping = updateMember(base, "terminal-retired", {
    limit: { at, resetsAt: null, modelKey: "claude/model", outcome: "stopping" },
  }, at);
  expect(agentUsage([stopping], store, vi.fn())).toEqual(new Map([["claude", 3]]));
  const closed = updateMember(stopping, "terminal-retired", { closedAt: at }, at);
  expect(agentUsage([closed], store, vi.fn())).toEqual(new Map([["claude", 2]]));
  expect(agentUsage([{ ...closed, initialStaffing: ["Builder", "Reviewer"] }], store, vi.fn()))
    .toEqual(new Map([["claude", 3], ["codex", 1]]));
});

it("checks slots before agents, excludes delayed roles, and uses the admitting project's cap on Mac-wide usage", async () => {
  const store = sessionData();
  const items = [item("in-flight")];
  const usage = slotUsage(items, "repo");
  const root = await mkdtemp(join(tmpdir(), "conductor-capacity-"));
  try {
    const other = join(root, "other");
    await mkdir(join(root, ".conductor"));
    await mkdir(join(other, ".conductor"), { recursive: true });
    const path = join(root, ".conductor", "factory.json");
    const canAdmit = createCapacityAdmission({
      project: async (id) => ({ root: id === "repo" ? root : other, workstreams }), readSettings: readFactorySettings,
      items: { all: async () => items }, store, log: vi.fn(),
    });
    const agents = kickoffAgents(team);
    expect(agents).toEqual(["claude", "claude"]);
    await expect(canAdmit("repo", "delivery")).resolves.toEqual({ ok: false, limit: "workstream", used: 1, max: 1 });
    await writeFile(path, JSON.stringify({ version: 1, capacity: { itemsInFlight: 1, perWorkstream: { support: 0 } },
      agents: { claude: { atOnce: 3 }, codex: { atOnce: 0 } } }));
    await expect(canAdmit("repo", "delivery", { agents })).resolves.toEqual({ ok: false, limit: "items", used: usage.items, max: 1 });
    await expect(canAdmit("repo", "delivery", { agents, handoff: true })).resolves.toEqual({ ok: false, limit: "workstream", used: usage.perWorkstream.get("delivery"), max: 1 });
    await expect(canAdmit("repo", "delivery", { handoff: true, itemId: "in-flight" })).resolves.toEqual({ ok: true });
    await expect(canAdmit("repo", "support", { handoff: true })).resolves.toEqual({ ok: false, limit: "workstream", used: 0, max: 0 });
    await expect(canAdmit("repo", "docs", { agents, handoff: true })).resolves.toEqual({ ok: false, limit: "agent", used: 2, max: 3, agent: "claude" });
    await expect(canAdmit("repo", "docs", { agents: ["claude"], handoff: true })).resolves.toEqual({ ok: true });
    await writeFile(join(other, ".conductor", "factory.json"), JSON.stringify({ version: 1,
      agents: { claude: { atOnce: 4 }, codex: { on: false, atOnce: 0 }, omp: { atOnce: null } } }));
    await expect(canAdmit("other", "docs", { agents: [...agents, "codex", "omp"] })).resolves.toEqual({ ok: true });
    await writeFile(path, "{damaged");
    await expect(canAdmit("repo", "docs")).resolves.toEqual({ ok: false, limit: "settings", used: 0, max: 0 });
    await expect(canAdmit("repo", "docs", { stage: true, agents })).resolves.toEqual({ ok: false, limit: "settings", used: 0, max: 0 });
    expect(await readFile(path, "utf8")).toBe("{damaged");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("admits an oversized stage only when the agent is idle and its cap is positive", () => {
  const limits = { inFlight: 6, caps: new Map([["delivery", 1]]), atOnce: new Map([["claude", 2]]) };
  const agents = ["claude", "claude", "claude"];
  const usage = { items: 0, perWorkstream: new Map<string, number>(), agents: new Map<string, number>() };
  expect(checkLimits(limits, usage, "delivery", { agents })).toEqual({ ok: true });
  expect(checkLimits(limits, { ...usage, agents: new Map([["claude", 1]]) }, "delivery", { agents }))
    .toEqual({ ok: false, limit: "agent", used: 1, max: 2, agent: "claude" });
  expect(checkLimits({ ...limits, atOnce: new Map([["claude", 0]]) }, usage, "delivery", { agents }))
    .toEqual({ ok: false, limit: "agent", used: 0, max: 0, agent: "claude" });
});

it("checks only agents at a stage launch, even when item and workstream caps are full", () => {
  const limits = { inFlight: 1, caps: new Map([["delivery", 1]]), atOnce: new Map([["claude", 1]]) };
  const usage = { items: 1, perWorkstream: new Map([["delivery", 1]]), agents: new Map<string, number>() };
  expect(checkLimits(limits, usage, "delivery", { stage: true, agents: ["claude"] })).toEqual({ ok: true });
  expect(checkLimits(limits, { ...usage, agents: new Map([["claude", 1]]) }, "delivery", { stage: true, agents: ["claude"] }))
    .toEqual({ ok: false, limit: "agent", used: 1, max: 1, agent: "claude" });
});

it("describes each capacity denial without leaking settings paths", () => {
  for (const limit of ["items", "workstream"] as const) {
    expect(slotReason({ ok: false, limit, used: 2, max: 2 })).toBe("Waiting for a free slot (2 of 2 slots)");
  }
  expect(slotReason({ ok: false, limit: "agent", used: 3, max: 3, agent: "claude" })).toBe("Waiting for a free Claude session (3 of 3 at once)");
  expect(slotReason({ ok: false, limit: "settings", used: 0, max: 0 })).toBe("Waiting: factory.json cannot be read");
});
