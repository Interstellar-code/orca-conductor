import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addTasks, createRun, type PendingBrief, type Run, type TaskPlan } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { ItemAwaiting, ItemFlow, PlanImportProof } from "../src/shared/item-flow";
import type { ApprovalsView } from "../src/shared/views";
import type { FactoryEvent, WorkItem } from "../src/shared/work-items";
import { createApprovalQueue, type ApprovalQueueDeps, type ApprovalQueueScope } from "../src/worker/approval-queue";
import type { ApprovalJournalRecord } from "../src/worker/approvals-log";
import type { EngineProject } from "../src/worker/engine";
import { buildFactorySummary } from "../src/worker/factory-summary";
import type { LeadSession } from "../src/worker/store";
import { APPROVALS_DESIGN_FIXTURES, APPROVALS_FIXTURE_AT, APPROVALS_FIXTURES, UI_APPROVALS_FIXTURES } from "./fixtures/approvals-view";

const scope: ApprovalQueueScope = {
  scope: { projectId: "conductor", allProjects: false, reason: null },
  projects: [{ id: "conductor", name: "Conductor", path: "/projects/conductor" }],
  projectsByPath: new Map([["/projects/conductor", "conductor"]]),
  leads: [],
};

// Source records are independent of the published views. Only the test clock is shared.
const at = APPROVALS_FIXTURE_AT;
const ago = (seconds: number) => new Date(Date.parse(at) - seconds * 1000).toISOString();
const projectId = "conductor";
const root = "/projects/conductor";
const itemId = (issue: number) => `W${String(issue).padStart(8, "0")}`;
const settings = defaultFactorySettings();
settings.intake.sweepMinutes = 10;
settings.intake.github.repository = "example/conductor";
const presets = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, flow]));
const project: EngineProject = {
  root, settings, flows: {
    development: { flow: { ...presets.development, blocks: presets.development.blocks.map((block) =>
      block.kind === "team" && block.id === "qa" ? { ...block, reworkMax: 3 } : block) } },
    support: { flow: presets.support },
    docs: { flow: { ...presets.docs, links: presets.docs.links.filter(({ on }) => on !== "changes") } },
  },
};

function issue(number: number, title: string, status: WorkItem["status"] = "open"): WorkItem {
  return {
    version: 1, id: itemId(number), title, details: "", kind: "feature", status, source: "github",
    sourceRef: { kind: "github", id: String(number), url: `https://github.com/example/conductor/issues/${number}`, label: "factory" },
    projectId, projectPath: root, projectName: "Conductor", workspaceId: null, labels: ["factory"], goesTo: null,
    visits: [], flow: null, createdAt: ago(86400), updatedAt: at,
  };
}

function stage(item: WorkItem, workstream: string | null, block: string | null, since: string, awaiting: ItemAwaiting | null,
  patch: Partial<ItemFlow> = {}): WorkItem {
  const runId = awaiting?.runId ?? null;
  return {
    ...item, updatedAt: since,
    visits: workstream && block ? [{ workstream, stage: block, at: since, leftAt: null, runId, note: "" }] : [],
    flow: {
      workstream, block, visit: `visit-${Number(item.sourceRef!.id)}`, seq: 1, tries: {}, extraRounds: {},
      retry: null, appliedRetryAuthorizationIds: [], sendBackBypass: null, awaiting, held: null, pendingHandoff: null, takenOver: null,
      clockFrom: null, lastResult: null, workspacePath: null, ...patch,
    },
  };
}

function gate(number: number, title: string, stream: string, block: string, seconds: number, proof?: PlanImportProof, previousSeq = 0): WorkItem {
  const since = ago(seconds);
  const item = issue(number, title, "needs");
  const { state, status } = step({ ...project, itemId: item.id, projectId, at: since, previousSeq }, null,
    { type: "enter", receiptId: `fixture-${item.id}-${previousSeq}`, workstream: stream, block, at: since });
  if (!state || status !== "needs") throw new Error(`Not a waiting gate: ${stream}/${block}`);
  return {
    ...item, updatedAt: since, visits: [{ workstream: stream, stage: block, at: since, leftAt: null, runId: null, note: "" }],
    flow: proof ? { ...state, planImport: proof } : state,
  };
}

function reviewed(version: number): PlanImportProof {
  return {
    repo: projectId, canonicalPath: "docs/plans/approved-start.md", phase: null, review: "required-passed",
    digest: `sha256:${createHash("sha256").update(`Reviewed plan v${version}\n`).digest("hex")}`,
    tasks: [{ title: "Implement the reviewed change" }], labels: [1],
  };
}

function lead(terminalId: string, name: string, brief: PendingBrief | null = null, model?: string): LeadSession {
  return {
    terminalId, workspaceId: "ws", path: root, projectId, projectName: "Conductor", source: { kind: "inline" },
    team: { version: 1, name, goal: "", mode: "team", lead: { agent: "claude", model, effort: undefined }, roles: [], candidates: [] },
    mode: null, locked: "team", roles: [], brief, agentSessionId: null, createdAt: ago(86400), endedAt: null,
  };
}

function run(id: string, terminalId: string, number: number, title: string, round: number, done: number, total: number, planApproval = false): Run {
  const initial = createRun({ id, leadAgentId: terminalId, workspaceId: "ws", mode: "team", title, rounds: round, planApproval, now: ago(7200) });
  const seeded = addTasks(initial, Array.from({ length: total }, (_, n) => ({ title: `Task ${n + 1}` })), "lead", ago(900)).run;
  return { ...seeded, itemId: itemId(number), projectId, round,
    tasks: seeded.tasks.map((task, n) => n < done ? { ...task, state: "done" } : task) };
}

const pendingBrief: PendingBrief = {
  brief: { title: "Keyboard shortcuts help", goal: "A ? overlay that lists every shortcut.",
    acceptance: ["Overlay lists shortcuts", "Escape closes the overlay"], requirements: [], constraints: [], outOfScope: [] },
  roles: ["ui", "tester"], tasks: [{ title: "Build overlay" }, { title: "Add shortcut" }, { title: "Test keyboard behavior" }],
  rounds: 1, reason: "", planApproval: false, seq: 4, at: ago(30),
};
const openOnly = stage(issue(47, "Update the workstream", "escalated"), "development", "build", ago(14400), {
  kind: "escalation", code: "flow-problems", at: ago(14400), reason: "The flow has validation problems.",
});
const planItem = gate(53, "Start team runs from an approved plan, without chat confirmation", "development", "pgate", 7200, reviewed(1));
const recovered = gate(53, planItem.title, "development", "pgate", 45, reviewed(2), 2);
const recovery: WorkItem = { ...recovered, visits: [
  { ...planItem.visits[0], leftAt: ago(7000) },
  { workstream: "development", stage: "build", at: ago(7000), leftAt: ago(45), runId: null, note: "The reviewed bytes changed before Build started." },
  ...recovered.visits,
] };
const route = stage(issue(44, "Improve keyboard navigation", "needs"), null, null, ago(300), {
  kind: "route", code: "no-rule", at: ago(300), reason: "No route matched this item.",
});
const decision = stage(issue(43, "Keyboard focus disappears", "needs"), "support", "route", ago(600), {
  kind: "decision", code: "decision-sent-to-you", point: "route", at: ago(600), reason: "Support needs a routing decision.",
});
const generic = gate(55, "Verify the migration", "docs", "dgate", 2700);
const timeout = stage(issue(55, "Verify the migration", "escalated"), "docs", "dgate", ago(3600), {
  kind: "escalation", code: "gate-timeout", at: ago(2700), reason: "The review gate timed out.",
});
const release = (stream: string) => gate(54, "Export to PDF", stream, "rgate", 3600);

function failure(number: number, title: string, stream: string, runId: string, round: number, finding: string) {
  return stage(issue(number, title, "escalated"), stream, "qa", ago(10800), {
    kind: "escalation", code: "rework-limit", at: ago(10800), reason: finding, round, runId,
  }, { tries: { [`${stream}/qa`]: round }, workspacePath: `/worktrees/${runId}`,
    lastResult: { outcome: "failed", failure: finding, note: "", planPath: null, files: [] } });
}

function plans(): Run {
  const base = run("dark-mode", "dark-mode-lead", 52, "Dark mode", 1, 0, 4, true);
  const records = [
    { title: "Add a theme setting to the user preferences API", role: "api", ownerTitle: "api", status: "approved",
      text: "Extend the schema, validate the route, and add tests.", feedback: "Good. Keep the default in one place.", updatedAt: ago(780) },
    { title: "Theme toggle in Settings → Appearance", role: "ui", ownerTitle: "ui 2", status: "pending",
      text: "A segmented theme control with optimistic update and rollback on error.", feedback: "", updatedAt: ago(120) },
    { title: "Move colors to CSS variables", role: "ui", ownerTitle: "ui 2", status: "rejected",
      text: "Add dark values under html.dark.", feedback: "Include an axe audit.", updatedAt: ago(240) },
  ] as const;
  const tasks = base.tasks.slice();
  for (const [index, { status, text, feedback, updatedAt, ...fields }] of records.entries()) {
    const plan: TaskPlan = { status, text, feedback, notified: true, delivered: status !== "pending",
      ...(status !== "pending" && { decidedAt: updatedAt }) };
    tasks[index] = { ...tasks[index], ...fields, owner: `member-${index}`, updatedAt, plan, state: "doing" };
  }
  return { ...base, tasks: [tasks[1], tasks[2], tasks[0], tasks[3]] };
}

const rebrand = "Rebrand Ensemble to Conductor";
const factoryItems = [
  openOnly, failure(46, "Reviewer effort not passed to the OMP agent", "support", "qa-46", 2, "The OMP launch drops the effort flag."),
  planItem, stage(issue(36, rebrand, "working"), "development", "qa", ago(900), { kind: "stage-run", code: "stage-run", at: ago(900), reason: "QA running", runId: "build-36" }),
  issue(52, "Dark mode"), issue(56, "Intake A"), issue(57, "Intake B"), issue(58, "Already shipped", "shipped"),
];

function event(slot: number, kind: FactoryEvent["kind"], action: string, actor: string, when: string, meta = "", number?: number): FactoryEvent {
  return { id: `2026-12-${String(slot).padStart(6, "0")}`, projectId, kind, action, actor, at: when, text: action, meta,
    itemId: number === undefined ? null : itemId(number), runId: null, data: null };
}

const factoryEvents = [
  event(1, "conductor", "shipped", "conductor", ago(1200), "", 58),
  event(2, "automation", "handoff-fired", "automation", ago(600), "Build → QA", 36),
  event(3, "automation", "sweep-ran", "automation", ago(300), "3 new items"),
  // Keep the approval totals invariant even when the fixed clock is local midnight.
  event(4, "you", "gate-approved", "user", at),
  event(5, "team", "plan-approved", "lead", at),
  event(6, "team", "plan-approved", "lead", at),
];

type Sources = { items?: WorkItem[]; leads?: LeadSession[]; runs?: Run[]; events?: FactoryEvent[]; last?: ApprovalJournalRecord;
  releaseStage?: boolean; filterUI?: boolean };
type Scenario = Exclude<keyof typeof APPROVALS_FIXTURES, "empty" | "noFocusedProject" | "summary">;
const factory: Sources = {
  items: factoryItems, events: factoryEvents,
  runs: [run("qa-46", "qa-lead", 46, "QA", 2, 3, 4), plans(), run("build-36", "build-36-lead", 36, rebrand, 1, 4, 11, true)],
  leads: [lead("qa-lead", "qa-live", null, "opus"), lead("dark-mode-lead", "plan-build"), lead("build-36-lead", "plan-build")],
};
const scenarios: Record<Scenario, Sources> = {
  sidebar: {
    items: [
      gate(142, "Dark mode toggle", "development", "pgate", 7200, reviewed(1)),
      failure(131, "Export to CSV", "development", "test-131", 3, "2 tests in export.test.ts failed."),
    ],
    leads: [lead("web", "web", pendingBrief), lead("test-lead", "qa-live", null, "opus")],
    runs: [run("test-131", "test-lead", 131, "Test", 3, 2, 3)],
  },
  factory,
  decisionRoute: { items: [decision, route] },
  genericGate: { items: [generic] },
  skillMissing: { items: [stage(issue(48, "Improve the settings page", "escalated"), "development", "build", ago(1800), {
    kind: "escalation", code: "skill-missing", at: ago(1800), round: 1,
    reason: "Stage Build: skill impeccable is not installed on this Mac for any agent in team web-app. Install it and Rescan, then retry.",
  })] },
  approvalMissing: { items: [recovery] },
  releaseShip: { items: [release("development")] },
  releaseTeam: { items: [release("development")], releaseStage: true },
  releaseEnd: { items: [release("support")] },
  gateTimeout: { items: [timeout] },
  openOnly: { items: [openOnly] },
  lastAction: { last: { projectId, last: { actionId: "approved-plan", cardId: `gate:${itemId(53)}:pgate:${ago(7200)}`,
    message: "Plan approved", at: ago(10), undoable: true, undoUntil: "next-block-start" } } },
  filteredUI: { ...factory, filterUI: true },
};

function fixtureWorker(sources: Sources) {
  const items = sources.items ?? [];
  const events: ApprovalQueueDeps["events"] & { latestAutomations(at: string): Promise<FactoryEvent[]> } = {
    latestAutomations: async (time) => (sources.events ?? []).filter((row) => row.kind === "automation" && Date.parse(row.at) <= Date.parse(time)),
    list: async ({ scope, kind, since } = {}) => ({
      events: (sources.events ?? []).filter((row) =>
        (!scope || scope.allProjects || row.projectId === scope.projectId) && (!kind || kind.includes(row.kind))
        && (!since || Date.parse(row.at) >= Date.parse(since))),
      nextBefore: null,
    }),
  };
  const context = { ...scope, leads: sources.leads ?? [] };
  const queue = createApprovalQueue({
    items: { all: async () => items, get: async (id) => items.find((item) => item.id === id),
      routeSnapshot: async (id) => id === route.id && items.includes(route) ? { item: route, visit: null, revision: 7 } : undefined },
    store: { allRuns: () => sources.runs ?? [] }, events, clock: () => at, last: async () => sources.last ?? null,
    project: async (id) => id === projectId ? { ...project, settings: { ...settings, gates: { ...settings.gates, runReleaseStage: sources.releaseStage ?? false } } } : null,
    targets: async (id) => id === projectId ? [
      { workstream: "development", block: "plan", title: "Development › Planning" },
      { workstream: "support", block: "tri", title: "Support › Triage" },
    ] : [],
  });
  return { queue, context, events, items };
}

describe("published approvals fixtures", () => {
  it("reproduces the empty worker view exactly", async () => {
    const empty = fixtureWorker({});
    expect(await empty.queue.read(empty.context)).toStrictEqual(APPROVALS_FIXTURES.empty);
    const busy = fixtureWorker(factory);
    expect(await busy.queue.read({ ...busy.context, scope: { projectId: null, allProjects: false, reason: "no-focused-project" } }))
      .toStrictEqual(APPROVALS_FIXTURES.noFocusedProject);
  });

  it.each(Object.keys(scenarios) as Scenario[])("reproduces the complete %s worker view", async (name) => {
    const source = scenarios[name];
    const { queue, context } = fixtureWorker(source);
    expect(await queue.read(context, source.filterUI ? { filter: "ui" } : undefined)).toStrictEqual(APPROVALS_FIXTURES[name]);
  });

  it("limits cards, member plans and counts to the requested run within project scope", async () => {
    const { queue, context } = fixtureWorker(factory);
    const qa = await queue.read(context, { runId: "qa-46", limit: 1 });
    expect(qa.cards).toEqual([expect.objectContaining({ run: expect.objectContaining({ id: "qa-46" }) })]);
    expect(qa.counts.byFilter.all).toBe(1);
    expect(qa.counts.waitingOnLeads).toBe(0);
    expect(qa.comingUp).toEqual({ entries: [], total: 0 });
    const outside = await queue.read({ ...context, scope: { projectId: "other", allProjects: false, reason: null } }, { runId: "qa-46" });
    expect(outside.cards).toEqual([]);
    expect(outside.counts.byFilter.all).toBe(0);
  });

  it("reproduces the factory header with the same actionable totals and qualified automation history", async () => {
    const { queue, context, events, items } = fixtureWorker(factory);
    const [sweep, github, ...handoffs] = APPROVALS_FIXTURES.summary.automations;
    expect(await buildFactorySummary(context, items, await queue.read(context), {
      events, settings: async (id) => id === projectId ? settings : null,
      // Only a positively verified installation can make this supported row visible.
      installedHandoffs: async () => new Set([projectId]),
    })).toStrictEqual({
      ...APPROVALS_FIXTURES.summary,
      automations: [sweep, github, {
        name: "Stall watch", enabled: true, state: "never", lastRunAt: null, nextAt: null, reason: null, detail: "No nudges",
      }, ...handoffs],
    });
  });

  it("uses the worker UI check family for evidence, separate from design-only advice", () => {
    for (const view of Object.values(APPROVALS_DESIGN_FIXTURES)) {
      expect(view.cards.some(card => card.kind === "ui-check")).toBe(false);
    }
    for (const view of Object.values(UI_APPROVALS_FIXTURES)) {
      expect(view.cards.filter(({ kind }) => kind === "ui-check")).toEqual([
        expect.objectContaining({ advice: null, evidence: expect.objectContaining({ items: expect.any(Array), source: "Orca browser" }) }),
      ]);
    }
    for (const fixture of Object.values(APPROVALS_FIXTURES)) {
      if (!("cards" in fixture)) continue;
      expect(fixture.cards.every((card) => card.kind !== "ui-check" && card.evidence === null && card.advice === null)).toBe(true);
    }
  });
});
