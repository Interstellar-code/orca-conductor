// The panel's Teams tab at sidebar width, against a fake worker: one team file and two presets. Rename the file's team
// with window.__renameFile("New name") to see the list follow without a reload; presets rename through the real UI.
// Real panel: ?run=outcome-done selects Session; ?archive=next-error selects History worker fixtures.
// ?sidebar= selects the separately staged sidebar, with scenarios served by fake-orca.js.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { AppState, RunDetail } from "../src/shared/views";
import type { Team } from "../src/shared/team";
import { overviewOf } from "../src/ui/run/common";
import { PresetEditor } from "../src/ui/panel/preset-editor";
import { TeamsTab } from "../src/ui/panel/teams";
import { StagedSidebar } from "../src/ui/panel/staged-shell";
import { InboxTab, useInboxBadge } from "../src/ui/panel/inbox";
import { createInboxActions, InboxActionsContext, productionInboxActions } from "../src/ui/panel/inbox-data";
import { RefreshEpoch, ScopeLease } from "../src/ui/panel/use-polled";
import type { GoToHint, PanelScope } from "../src/ui/panel/tabs";
import { call } from "../src/ui/orca";

const team = (name: string): Team => ({ version: 1, name, goal: "", mode: "auto", lead: { agent: "claude", model: undefined, effort: undefined }, roles: [], candidates: [{ name: "claude", agent: "claude", model: "sonnet", effort: undefined, notes: "" }] });
const store = {
  files: [{ file: ".conductor/teams/common.team.json", title: "common", team: team(""), errors: [] as string[] }],
  presets: [{ id: "p-1", team: team("common"), updatedAt: "" }, { id: "p-2", team: team("GPT领导"), updatedAt: "" }],
};
const listeners = new Set<() => void>();
(window as unknown as { __renameFile(name: string): void }).__renameFile = (name: string) => {
  store.files = store.files.map((entry) => ({ ...entry, title: name, team: team(name) }));
};

const harness = window as Window & { __setPanelRun?: (stateOf: (run: RunDetail) => AppState) => void };
const stateOf = (run: RunDetail): AppState => {
  const path = "/project/settings";
  return {
    focused: { workspaceId: "workspace", name: "settings", branch: "main", path, projectId: "project", projectPath: path, projectName: "Settings", projectKind: "git", agents: [] },
    leads: [{
      terminalId: run.leadAgentId, workspaceId: "workspace", workspaceName: "settings", projectId: "project", path,
      teamTitle: "Settings team", source: "inline", team: { ...team("Settings team"), mode: "team" },
      configured: "team", override: null, locked: "team", effective: "team", state: run.status === "active" ? "working" : "done",
      ended: false, createdAt: run.createdAt, roles: [],
      members: run.members.map((member) => ({
        terminalId: member.agentId, role: member.role, title: member.title, agent: member.agent ?? "claude",
        model: member.model ?? undefined, state: member.state,
      })),
      pendingBrief: null, run: overviewOf(run), runCount: 1,
    }],
    planners: [], projects: [], presets: [], settings: { directive: false, defaultTeam: "" },
    pluginReady: { cli: true, problems: [] },
  };
};

const teamsHost = {
  api: { major: 1, minor: 9 },
  locale: "en-US",
  host: { call: async () => ({}), has: () => false },
  on: () => ({ dispose() {} }),
  plugin: {
    on: () => ({ dispose() {} }),
    request: async (name: string, input: { id?: string; name?: string; team?: Team }) => {
      if (name === "api.teamFiles") return JSON.parse(JSON.stringify(store.files));
      if (name === "api.catalog") return { agents: ["claude", "codex"], models: { claude: ["sonnet", "opus"] }, efforts: ["low", "medium", "high"] };
      if (name === "api.updatePreset") {
        if (!input.team || !input.id) return { ok: false, errors: ["preset: missing"] };
        store.presets = store.presets.map((preset) => (preset.id === input.id ? { ...preset, team: input.team!, updatedAt: "now" } : preset));
        listeners.forEach((listener) => listener());
        return { ok: true, preset: store.presets.find((preset) => preset.id === input.id) };
      }
      if (name === "api.renamePreset") {
        const title = (input.name ?? "").trim();
        if (!title) return { ok: false, error: "empty" };
        if (store.presets.some((preset) => preset.id !== input.id && preset.team.name.toLowerCase() === title.toLowerCase())) return { ok: false, error: "taken" };
        store.presets = store.presets.map((preset) => (preset.id === input.id ? { ...preset, team: { ...preset.team, name: title } } : preset));
        listeners.forEach((listener) => listener());
        return { ok: true };
      }
      return { ok: true };
    },
  },
};

function App() {
  const [presets, setPresets] = useState(store.presets);
  const [editing, setEditing] = useState<(typeof store.presets)[number] | null>(null);
  listeners.clear();
  listeners.add(() => setPresets([...store.presets]));
  const state = { focused: { path: "/proj", name: "main", projectName: "TERALEMO-CODE" }, presets, planners: [] } as unknown as AppState;
  if (editing) {
    return (
      <PresetEditor
        preset={editing}
        onClose={() => {
          setEditing(null);
          setPresets([...store.presets]);
        }}
      />
    );
  }
  return (
    <div style={{ width: 380, padding: 12 }}>
      <TeamsTab state={state} refresh={() => setPresets([...store.presets])} onEditPreset={setEditing} />
    </div>
  );
}

const inboxScope: PanelScope = { ready: true, allProjects: false, projectId: "project", workspacePath: "/project/settings" };
const fixtureInboxWrites = new Set([
  "board", "paused", "intake-off", "github-error", "empty", "in-factory", "blocked", "unlisted", "unknown", "long", "no-last", "slow",
  "add-pending", "add-not-seen", "add-lookup-error", "add-incomplete", "add-committed", "add-drift", "add-storage",
  "manual-off", "github-off", "github-unknown", "github-missing", "import-cap", "import-loading", "import-drift",
  "import-partial", "import-uncertain", "import-lost-middle", "blocked-recovery", "sweep-empty", "sweep-busy",
  "sweep-unwired", "sweep-partial", "sweep-rejected", "sweep-pending", "hint",
]);

function HintInboxBody({ state, hint, hintId, consumeHint, runs, refresh }: {
  state: AppState; hint: GoToHint | null; hintId: number | null; consumeHint(id: number): void; runs: number; refresh(): void;
}) {
  useInboxBadge(inboxScope);
  return <InboxTab key={runs} scope={inboxScope} state={state} hint={hint} hintId={hintId}
    refresh={refresh} consumeHint={consumeHint} goTo={() => {}} />;
}

function HintInbox() {
  const [state, setState] = useState<AppState | null>(null);
  const [id, setId] = useState<number | null>(null);
  const [consumed, setConsumed] = useState<number[]>([]);
  const [runs, setRuns] = useState(0);
  const [epoch, setEpoch] = useState(0);
  const [lease] = useState(() => new AbortController());
  useEffect(() => { void call("state").then(setState); }, []);
  const refresh = () => setEpoch((value) => value + 1);
  return <ScopeLease.Provider value={lease.signal}><RefreshEpoch.Provider value={epoch}>
    <div className="row wrap">
      <button onClick={() => setId(41)}>Set hint 41</button><button onClick={() => setId(99)}>Set hint 99</button>
      <button onClick={() => setId(null)}>Clear hint</button><button onClick={() => setRuns((value) => value + 1)}>Remount Inbox</button>
      <button onClick={refresh}>Refresh Inbox</button><output aria-label="Consumed hints">{consumed.join(",")}</output>
    </div>
    {state ? <HintInboxBody state={state} hint={id === null ? null : "add-request"} hintId={id} runs={runs} refresh={refresh}
      consumeHint={(consumedId) => { setConsumed((values) => [...values, consumedId]); setId((current) => current === consumedId ? null : current); }} /> : null}
  </RefreshEpoch.Provider></ScopeLease.Provider>;
}

if (harness.__setPanelRun) {
  harness.__setPanelRun(stateOf);
  const params = new URLSearchParams(location.search);
  if (params.has("sidebar")) {
    const scenario = params.get("inbox") ?? "";
    const root = createRoot(document.getElementById("root")!);
    if (fixtureInboxWrites.has(scenario)) {
      const storage = scenario === "add-storage" ? { getItem: () => { throw new Error("Fixture storage disabled"); }, setItem() {}, removeItem() {} } : window.localStorage;
      const actions = createInboxActions({
        intakeStatus: (input) => call("intakeStatus", input),
        factorySettings: (input) => call("factorySettings", input),
        intakeAdd: (input) => call("intakeAdd", input),
        intakeAddOutcome: (input) => call("intakeAddOutcome", input),
        intakeResume: (input) => call("intakeResume", input),
        intakeSend: (input) => call("intakeSend", input),
        intakeSendOutcome: (input) => call("intakeSendOutcome", input),
        intakeSweep: (input) => call("intakeSweep", input),
      }, storage);
      root.render(<InboxActionsContext.Provider value={actions}>{scenario === "hint" ? <HintInbox /> : <StagedSidebar />}</InboxActionsContext.Provider>);
    } else {
      if (scenario === "production") Object.assign(window, { __inboxBoundary: async () => {
        const selector = { projectId: "project" };
        const actions = productionInboxActions;
        const outcomes = await Promise.allSettled([
          actions.add(selector, { title: "Fixture", details: "", kind: "chore", goesTo: null, openIssue: false }, null),
          actions.send(selector, { repository: "acme/web", label: "factory" }, [1]),
          actions.resume(selector, "I00000001"),
          actions.sweep(selector),
        ]);
        return outcomes.map((result) => result.status === "rejected");
      } });
      root.render(<StagedSidebar />);
    }
  }
} else {
  Object.assign(window, { orca: teamsHost });
  createRoot(document.getElementById("root")!).render(<App />);
}
