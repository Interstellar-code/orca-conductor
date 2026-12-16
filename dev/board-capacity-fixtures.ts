import type { BoardProjectView, CapacityView } from "../src/shared/board-views";
import { fixtureItems, fixtureNow, flowFixtures } from "./board-workstreams-fixtures";

export const boardCapacityScenarios = [
  "slots", "slots-all-projects", "slots-unavailable",
  "waiting-items", "waiting-many", "waiting-workstream", "waiting-agent", "waiting-settings", "waiting-unavailable",
  "capacity", "capacity-full", "capacity-low", "capacity-no-workstreams", "capacity-file-damaged", "capacity-long-text", "capacity-catalog-error",
] as const;

export const atOnceAgents: CapacityView["agents"] = [
  { agent: "claude", used: 2, max: null, on: true },
  { agent: "codex", used: 2, max: 3, on: true },
  { agent: "gemini", used: 1, max: 6, on: true },
  { agent: "opencode", used: 0, max: 0, on: true },
  { agent: "omp", used: 1, max: 5, on: false },
];

export const capacityExtraWorkstreams = Array.from({ length: 7 }, (_, index) => ({
  id: `extra-${index + 1}`,
  name: index === 0 ? "A very long workstream name for cross-platform infrastructure migration and integration coordination across multiple teams" : `Extra workstream ${index + 1}`,
}));

type Wait = CapacityView["waiting"][number];
const workstreamReason = "Waiting for a free slot (1 of 1 slots)";
const agentReason = "Waiting for a free Claude session (3 of 3 at once)";
const settingsReason = "Waiting: factory.json cannot be read";

function queued(index: number, workstreamId: string, title: string, limit: Wait["limit"], text: string): Wait {
  return {
    itemId: `W0001${20 - index}`, label: `#${82 - index}`, title, workstreamId,
    since: new Date(fixtureNow - (30 - index) * 60_000).toISOString(), limit, text, kind: "start",
  };
}

const waitingItems = [
  queued(0, "support", "Investigate a slow intake sweep", "items", "Waiting for a free slot (2 of 2 slots)"),
  queued(1, "development", "Keep filters after refresh", "items", "Waiting for a free slot (2 of 2 slots)"),
];
const handoffItem = fixtureItems.development[2]!;
const handoff = (limit: Wait["limit"], text: string): Wait => ({
  itemId: handoffItem.itemId, label: handoffItem.label, title: handoffItem.title,
  workstreamId: "support", since: handoffItem.since, limit, text, kind: "handoff",
});

const waits: Partial<Record<string, Wait[]>> = {
  "waiting-items": waitingItems,
  "waiting-many": [...waitingItems, ...["Check empty search", "Document status badges", "Fix a stale timestamp", "Add an intake filter", "Improve release notes"]
    .map((title, index) => queued(index + 2, index % 2 ? "support" : "development", title, "items", waitingItems[0]!.text))],
  "waiting-workstream": [queued(0, "support", "Investigate a slow intake sweep", "workstream", workstreamReason), handoff("workstream", workstreamReason)],
  "waiting-agent": [queued(0, "support", "Investigate a slow intake sweep", "agent", agentReason), handoff("agent", agentReason)],
  "waiting-settings": [queued(0, "development", "Keep filters after refresh", "settings", settingsReason), handoff("settings", settingsReason)],
};

export function boardCapacityFixture(scenario: string, project: BoardProjectView, projects: readonly BoardProjectView[], inFlight: number, partial: boolean): CapacityView {
  const index = projects.indexOf(project);
  const agentsScenario = scenario === "agents-at-once";
  const settingsScenario = agentsScenario || scenario === "capacity" || scenario.startsWith("capacity-");
  const used = index === 0 ? (scenario === "capacity-no-workstreams" ? 0 : inFlight) : index === 1 ? 2 : index === 2 ? 1 : 0;
  const max = scenario === "slots-all-projects" ? (index === 0 ? 6 : index === 1 ? 4 : index === 2 && !partial ? 2 : null)
    : scenario === "slots" && index === 0 ? 6 : null;
  const settingsWorkstreams: CapacityView["workstreams"] = settingsScenario ? Object.entries(flowFixtures).sort(([a], [b]) => a.localeCompare(b)).map(([id, { flow }]) => ({
    id, name: flow.name, used: fixtureItems[id]!.length,
    cap: scenario === "capacity-file-damaged" ? null : agentsScenario || id === "docs" ? 1 : scenario === "capacity-low" && id === "support" ? 0 : 3,
  })) : [];
  if (scenario === "capacity-long-text") settingsWorkstreams.push(...capacityExtraWorkstreams.map((workstream) => ({ ...workstream, used: 0, cap: 1 })));
  return {
    projectId: project.projectId,
    inFlight: { used, max: settingsScenario && index === 0 ? (scenario === "capacity-file-damaged" ? null : scenario === "capacity-low" ? 2 : 6) : max },
    workstreams: index === 0 ? (settingsScenario ? (scenario === "capacity-no-workstreams" ? [] : settingsWorkstreams) : Object.entries(flowFixtures).map(([id, { flow }]) => ({
      id, name: flow.name, used: used ? fixtureItems[id]!.length : 0, cap: scenario === "waiting-settings" ? null : 1,
    }))) : [],
    agents: index !== 0 ? [] : scenario === "waiting-agent" ? [{ agent: "claude", used: 3, max: 3, on: true }]
      : agentsScenario ? atOnceAgents : settingsScenario && scenario !== "capacity-file-damaged" ? [
        { agent: "claude", used: 2, max: 3, on: true },
        { agent: "codex", used: 2, max: 5, on: true },
      ] : [],
    waiting: index === 0 ? waits[scenario] ?? [] : [],
  };
}

export function capacityHandoffItem(scenario: string): string | undefined {
  return waits[scenario]?.find(({ kind }) => kind === "handoff")?.itemId;
}
