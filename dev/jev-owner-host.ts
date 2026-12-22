import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { createRun, endRun } from "../src/shared/collab";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { resolvePoint } from "../src/shared/jev";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { createOwnerRegistry } from "../src/worker/approval-grants";
import { createAskDecision } from "../src/worker/ask-decision";
import { duplicateOwner } from "../src/worker/board-owner";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createDecisionLog } from "../src/worker/decision-log";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import type { GithubIssue } from "../src/worker/github";
import { IntakeService } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, intakeRoutingReceipt } from "../src/worker/intake-sweep";
import { createRouting } from "../src/worker/routing";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";
import { jevNow } from "./board-jev-fixtures";

export async function ownerHost(root: string, failClose: boolean, projectId = "project") {
  const repository = "acme/app";
  const clock = () => new Date(jevNow).toISOString();
  const dir = join(root, "worker");
  const flows = join(root, ".conductor", "workstreams");
  await mkdir(flows, { recursive: true });
  await writeFile(join(flows, "support.flow.json"), JSON.stringify(FLOW_PRESETS.find(p => p.id === "support")!.flow));
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1,
    intake: { github: { enabled: true, repository } }, jev: settings.jev }));
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, events, clock);
  const effects = createDecisionEffects();
  const log = createDecisionLog({ stateRoot: root, clock: () => jevNow, writer, audit: writer, items, onChange() {},
    projects: async () => [projectId], transition: fn => items.withFlowLock(fn), reopenAtPoint: effects.reopenAtPoint,
    receipts: { pending: id => items.pendingDecisions(id), complete: (id, key) => items.completeDecision(id, key) } });
  const askDecision = createAskDecision({ model: { ask: async q => ({ kind: "answer", score: 0.91,
    choice: q.point === "route" ? "support/tri" : "#33" }) }, resolvePoint, status: async () => ({ mode: "on" }),
    settings: () => settings, now: () => jevNow, byDecisionId: log.byDecisionId, log() {} });
  const routing = createRouting({ items, writer, clock, project: async () => ({ ok: true, projectId, root }),
    readFlows: project => listWorkstreamFlows(project, async () => true), decisions: { effects, askDecision, record: log.record } });
  const issue = (number: number): GithubIssue => ({ number, title: "Broken support queue", body: "Issue body", state: "open",
    url: `https://github.com/${repository}/issues/${number}`, labels: ["factory", "bug"], author: "octocat", createdAt: clock() });
  const original = issue(33), incoming = issue(42);
  const writes: { action: string; number: number; body?: string }[] = [];
  const intake = new IntakeService({ items, store: new IntakeStore(dir), writer, clock,
    isPaused: async () => ({ ok: true, paused: false, since: null, resume: null }),
    resolveProject: async () => ({ projectId, projectName: "Acme", projectPath: root }), github: () => ({
      listIssues: async () => [incoming], getIssue: async n => [original, incoming].find(i => i.number === n) ?? null,
      findIssuesByMarkers: async () => new Map(), listComments: async () => [],
      async ensureLabel() { throw new Error("Unexpected label creation"); },
      async addLabel() { throw new Error("Unexpected label write"); },
      async createIssue() { throw new Error("Unexpected issue creation"); },
      async addComment(number, body) { writes.push({ action: "comment", number, body }); },
      async closeDuplicate(number) {
        writes.push({ action: "close", number });
        if (failClose) throw new Error("Issue close failed");
        incoming.state = "closed";
      },
    }) });
  await items.create({ kind: "bug", title: original.title, source: "github", projectId,
    sourceRef: { kind: "github", id: "33", url: original.url, label: "factory" } }, clock());
  const sweep = new IntakeSweep({ intake, items, writer, beforeRoute: routing.beforeRoute, receipt: intakeRoutingReceipt(routing) });
  const result = await sweep.run({ projectId });
  if (result.errors.length || !result.claimed[0]) throw new Error(`Could not claim duplicate: ${JSON.stringify(result.errors)}`);
  const itemId = result.claimed[0].itemId;
  const routed = await items.create({ kind: "chore", title: "Support", source: "manual", projectId }, clock());
  await routing.routeIntake(routed.id, projectId, "route");
  settings.jev.enabled = false;
  const store = new Store(dir);
  await store.load();
  const adapter = new OrcaAdapter({ host: { has: () => true, async call(method: string) {
    if (method === "project.list") return { projects: [{ id: projectId, name: "Acme", path: root, hostId: "local" }] };
    if (method === "workspace.list") return { workspaces: [] };
    throw new Error(`Unexpected host method: ${method}`);
  } }, storage: { get: async () => false }, log() {} } as unknown as OrcaWorker);
  const api = createApi({ adapter, store, workItems: items, eventLog: events, decisionLog: log,
    settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  const registry = createOwnerRegistry({ approvals: {} as never, store, workspace: async () => ({ ok: true, projectId, root }),
    resolveTeam: async () => null, changed() {}, notify: async () => false, decisionLog: log,
    duplicate: { panelOnly: true, execute: duplicateOwner(items, intake, routing, writer, clock) } });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } });
  return {
    writes, itemId, item: () => items.get(itemId), stop: () => registry.dispose(),
    async archiveRun() {
      const runId = "R00000041";
      const run = endRun(createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", mode: "team", title: "Persisted check", now: clock() }),
        { now: clock(), endReason: "lead-closed" });
      run.projectId = projectId;
      await store.create(run);
      const event = { projectId, runId, actor: "jev", kind: "decision", action: "jev-below-threshold", text: "UI check: Pass",
        data: { point: "uicheck", score: 0.62, outcome: "sent-to-you" } } as const;
      await writer.recordOnce("other", { ...event, runId: "R00000042", text: "Other run" }, clock());
      await writer.recordOnce("check", event, clock());
      await writer.recordOnce("owner", { projectId, runId, kind: "you", actor: "user", action: "gate-approved", text: "Owner gate" }, clock());
      return api.archiveExport({ projectId, runId, format: "markdown" });
    },
    read(name: string, input: unknown) {
      if (name === "api.boardActivity") return api.boardActivity(input as Parameters<typeof api.boardActivity>[0]);
      if (name === "api.archiveDetail") return api.archiveDetail(input as Parameters<typeof api.archiveDetail>[0]);
      if (name === "api.archiveRuns") return api.archiveRuns(input as Parameters<typeof api.archiveRuns>[0]);
      if (name === "api.decisions") return api.decisions(input as Parameters<typeof api.decisions>[0]);
      if (name === "api.boardInboxItems") return api.boardInboxItems({ projectId });
      throw new Error(`Unexpected read: ${name}`);
    },
    owner(name: string, input: unknown) {
      return handlers.get(name)!(input, { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } });
    },
  };
}
