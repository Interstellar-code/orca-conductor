import { randomUUID } from "node:crypto";
import { jevFixture, jevNow, published, type JevScenario } from "../../dev/board-jev-fixtures";
import { settingsReviewHost } from "../../dev/settings-review-host";
import { createOwnerRegistry } from "../../src/worker/approval-grants";
import { updateFactorySettings, type JevModelSelection } from "../../src/worker/factory-settings";
import type { JevOwnerReply } from "../../src/worker/jev";

// Only the provider and transport are fixtures. The panel registry, proposal inspection,
// sidebar token, revision checks and settings replacement run in the actual worker code.
export async function jevHost(root: string, scenario: JevScenario, verified: boolean,
  post: (name: string, data: unknown) => void) {
  const { status, models, decisions } = jevFixture(scenario);
  const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } };
  const dashboard = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const tests = new Map<string, NonNullable<typeof status.lastTest>>();
  if (status.model && status.lastTest) tests.set(status.model, status.lastTest);
  let keySaved = status.keySaved;
  let acceptedKey = false;
  let generation = status.generation ?? randomUUID();
  let blocked = status.blocked;
  let catalog = [...models.names];
  let freshness = models.freshness;
  let next: JevOwnerReply | undefined;
  const selection: JevModelSelection = async (model, requireTest, commit) => {
    const current = () => keySaved && !blocked && freshness === "fresh" && catalog.includes(model)
      && (!requireTest || tests.get(model)?.result.kind === "answer");
    if (current()) return commit(current);
  };
  const review = settingsReviewHost(root, post, selection);
  async function config() {
    const view = await review.settings();
    if (!view.ok) throw new Error(view.error.message);
    return view.settings.jev ?? {};
  }
  if (status.model || scenario === "decisions-sheet") {
    const seed = await updateFactorySettings(root, current => status.model ? { ...current, decisions,
      jev: { enabled: status.enabled, model: status.model } } : { ...current, decisions: { stuck: { mode: "off" } } },
    { withJevModelSelection: selection });
    if (!seed.ok) throw new Error(seed.error.message);
  }
  function respond(action: () => JevOwnerReply | Promise<JevOwnerReply>) {
    const reply = next;
    next = undefined;
    return Promise.resolve(reply ?? action());
  }
  const registry = createOwnerRegistry({
    approvals: {} as never, store: {} as never, workspace: async () => ({ ok: true, projectId: "web", root }),
    resolveTeam: async () => null, changed: () => post("changed", { runs: [] }), notify: async () => false,
    jev: { panelOnly: true, ...(verified ? { verify: (ctx: unknown, project: string) => ctx === dashboard && project === "web" } : {}),
      actions: {
        jevSetKey: ({ key }) => respond(() => {
          if (key !== "test-key-not-real" || scenario === "decisions-sheet-key-refused") return { result: { kind: "bad-key" } };
          acceptedKey = true;
          keySaved = true; tests.clear(); catalog = []; freshness = "missing"; generation = randomUUID();
          return { result: { kind: "saved" } };
        }),
        jevRefreshModels: () => respond(() => {
          if (!keySaved || scenario === "decisions-sheet-refresh-refused") return { result: { kind: "denied" } };
          catalog = [...published]; freshness = "fresh";
          return { result: { kind: "models", names: catalog } };
        }),
        jevTest: ({ model }) => respond(async () => {
          if (!keySaved || !catalog.includes(model) || (await config()).model !== model) return { result: { kind: "stale" } };
          const result = scenario === "decisions-sheet-test-fails" ? { kind: "none", reason: "timeout" } as const
            : { kind: "answer", choice: "blue", score: 0.91 } as const;
          tests.set(model, { at: jevNow, result });
          return { result };
        }),
        jevDisconnect: () => respond(() => {
          keySaved = false; tests.clear(); catalog = []; freshness = "missing"; generation = randomUUID();
          return { result: { kind: "disconnected" } };
        }),
        jevRecover: input => respond(() => {
          if (scenario === "decisions-sheet-recover-stale") generation = randomUUID();
          if (generation !== input.generation) return { result: { kind: "stale" } };
          if (!blocked) return { result: { kind: "nothing-to-recover" } };
          if (scenario === "decisions-sheet-recover-refused") return { result: { kind: "active" } };
          blocked = undefined; generation = randomUUID();
          return { result: { kind: "recovered", generation } };
        }),
      } },
  });
  registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } });
  return {
    review,
    acceptedKey: () => acceptedKey,
    replyOnce(reply: JevOwnerReply) { next = reply; },
    lapse(reason: "expired" | "failed") {
      if (reason === "expired") freshness = "expired";
      else tests.clear();
    },
    async request(name: string, input: unknown, surface: "board" | "dashboard") {
      if (name === "api.jevModels") return { kind: "models", names: catalog, freshness };
      if (name === "api.jevStatus") {
        const { model, enabled = false } = await config();
        const lastTest = model ? tests.get(model) : undefined;
        const connected = keySaved && !blocked && lastTest?.result.kind === "answer";
        return { generation, enabled, model, keySaved, blocked, freshness, lastTest, connected,
          mode: !enabled || model === "rules" ? "off" : connected ? "on" : "not-connected" };
      }
      const handler = handlers.get(name);
      if (!handler) throw new Error(`Unknown Jev request: ${name}`);
      const reply = await handler(input, surface === "board" ? board : dashboard);
      post("changed", { runs: [] });
      return reply;
    },
    stop() { registry.dispose(); review.stop(); },
  };
}
