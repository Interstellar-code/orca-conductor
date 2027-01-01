import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { input } from "zod";
import { LaunchRefused, OrcaAdapter, type OrcaWorker, type WorkspaceRow } from "../src/worker/adapter";
import { createApi, createApprovalReads, fitState, STATE_BUDGET_BYTES } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, OWNER_ACTION_NAMES } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { createApprovalOwnerActions, prepareOwnerAction } from "../src/worker/approval-owner-actions";
import { createApprovalQueue } from "../src/worker/approval-queue";
import { createGateService, createRetryModels } from "../src/worker/gates";
import { readPlanDigest } from "../src/worker/plan-import";
import { FactoryWriter } from "../src/worker/factory-writer";
import { FactoryState } from "../src/worker/factory-state";
import { createEngine, createStageObserver } from "../src/worker/engine";
import { StageRunner } from "../src/worker/stage-runner";
import * as factorySettingsModule from "../src/worker/factory-settings";
import { createBoardOwner } from "../src/worker/board-owner";
import { closeAnsweredQuestion, advance, closeReplacedLead, endOrphanedRuns, handleShim, initCollaboration, onAgentStatus, onMemberLimit, reconcileMemberLimits, replacementBusy } from "../src/worker/collab";
import * as collaborationModule from "../src/worker/collab";
import { LAUNCH_MARKER, onAgentLaunch, onAgentPrompt, parseDirective, shellQuote, shellTokens, shellWords, type HookDeps } from "../src/worker/hooks";
import activateWorker, { deactivate as deactivateWorker } from "../src/worker/main";
import * as limitsModule from "../src/worker/limits";
import { detectOrchestration, resetOrchestrationSupport } from "../src/worker/orchestra";
import { countApprovalsToday, Store, type LeadSession } from "../src/worker/store";
import { EventLog } from "../src/worker/event-log";
import { IntakeStore } from "../src/worker/intake-store";
import { WorkItems } from "../src/worker/work-items";
import { createStuckDecision, linkSwapEvent } from "../src/worker/stuck-decision";
import { createAskDecision } from "../src/worker/ask-decision";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { resolvePoint } from "../src/shared/jev";
import { roleGate } from "../src/shared/role-start";
import { quietNow } from "../src/worker/start-hold";
import { isOwnerMessage, lastReplyFromScreen, typedAfter } from "../src/worker/transcripts";
import { conductorStateRoot, dataDir, workItemFile } from "../src/shared/paths";
import { createJev, JEV_OWNER_SCHEMAS } from "../src/worker/jev";
import { createKeychain, type KeychainRunner } from "../src/worker/keychain";
import type { PatchProposal, SettingsReview } from "../src/shared/settings-review";
import { closingOf, criteriaOf } from "../src/shared/archive-detail";
import { addTasks, claimTask, completeTask, createRun, endRun, finishMember, markMemberLimit, MAX_REMINDERS, swapMember, updateMember, upsertMember, type Run } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { logEvents } from "../src/shared/flow";
import { defaultFactorySettings, type FactorySettings } from "../src/shared/factory-settings";
import { capabilityPlan } from "../src/shared/capabilities";
import * as prompts from "../src/shared/prompt";
import { capabilityCatalog } from "../src/worker/capability-catalog";
import { UITEST_DEFAULTS, uiAdded, type UiTestSettings } from "../src/shared/uitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { SkillsScan } from "../src/shared/skills";
import { checkTeam, type Team } from "../src/shared/team";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import type { WorkstreamReview } from "../src/shared/workstream-review";
import type { LimitsView, SkillsView } from "../src/shared/views";
import type { AppendFactoryEventInput } from "../src/shared/work-items";

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};
const unexpectedIntakeCall = async (): Promise<never> => {
  throw new Error("Unexpected intake API call in test");
};
const intake = {
  intakeStatus: unexpectedIntakeCall,
  intakeAdd: unexpectedIntakeCall,
  intakeResume: unexpectedIntakeCall,
  intakeAbandon: unexpectedIntakeCall,
  intakeAddOutcome: unexpectedIntakeCall,
  intakeIssues: unexpectedIntakeCall,
  intakeSend: unexpectedIntakeCall,
  intakeSendOutcome: unexpectedIntakeCall,
  intakePending: unexpectedIntakeCall,
  intakeSweep: unexpectedIntakeCall,
  intakeAutomations: unexpectedIntakeCall,
  factoryPending: unexpectedIntakeCall,
};

/** Orca without Orca: launches become terminal ids, sends are recorded, every agent is alive. */
class FakeOrca extends OrcaAdapter {
  launched: { terminalId: string; agent: string; model?: string; effort?: string; prompt: string; surface: string }[] = [];
  sent: { terminalId: string; text: string }[] = [];
  private next = 1;
  constructor(host = worker) {
    super(host);
  }
  override async listWorkspaces(): Promise<WorkspaceRow[]> {
    return [];
  }
  override async launch(input: Parameters<OrcaAdapter["launch"]>[0]): ReturnType<OrcaAdapter["launch"]> {
    const terminalId = `term_m${this.next++}`;
    const surface = input.surface ?? "terminal";
    this.launched.push({ terminalId, agent: input.agent, model: input.model, effort: input.effort, prompt: input.prompt, surface });
    this.agents.set(terminalId, { terminalId, title: null, agent: input.agent, state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    return { terminalId, surface, note: null };
  }
  override async send(terminalId: string, text: string) {
    this.sent.push({ terminalId, text });
    this.noteWorking(terminalId);
    return true;
  }
  /** Terminals that were closed: no agent row, not alive. */
  gone = new Set<string>();
  override async listAgents() {
    return [...this.agents.values()].filter((row) => !this.gone.has(row.terminalId ?? ""));
  }
  override async terminalAlive(terminalId?: string) {
    return !this.gone.has(terminalId ?? "");
  }
  /** The agent is busy in a turn of its own (a background command woke it). */
  busy(terminalId: string) {
    const row = this.agents.get(terminalId)!;
    this.agents.set(terminalId, { ...row, state: "working", at: Date.now() });
  }
  override async readTerminal() {
    return [] as string[];
  }
  override async runCli<T>(_args?: string[]): Promise<T> {
    return {} as T;
  }
  /** Help and other non-JSON probes answer like any other call (the CLI is "there"). */
  override async rawCli(args: string[]): Promise<string> {
    await this.runCli(args);
    return "";
  }
  override async piModels() {
    return ["fluxcode-国模/deepseek-v4.1-flash", "fluxcode-国模/qwen-max"];
  }
  idle(terminalId: string) {
    const row = this.agents.get(terminalId)!;
    this.agents.set(terminalId, { ...row, state: "done", at: Date.now() });
  }
}

/** Orca from before its orchestration: every verb is unknown to it. */
class PlainOrca extends FakeOrca {
  override async runCli<T>(args: string[]): Promise<T> {
    if (args[0] === "orchestration") throw new Error(`error: unknown command 'orchestration'`);
    return super.runCli<T>(args);
  }
}

/** An orca CLI that can't be run at all (not found, or every call fails): each call rejects. */
class OfflineOrca extends FakeOrca {
  calls: string[][] = [];
  override async runCli<T>(args: string[]): Promise<T> {
    this.calls.push(args);
    throw new Error("The orca CLI was not found next to Orca.");
  }
}

/** The CLI verb of a call, such as "orchestration send". */
const verb = (args: string[]) => args.slice(0, 2).join(" ");

/**
 * Orca with its orchestration: the CLI answers per verb from `responses` (a value, or a function of the call's args,
 * which may throw); a verb without one answers `{}`, so the support probe (`worker-start --help`) succeeds.
 */
class OrchestratingOrca extends FakeOrca {
  responses = new Map<string, unknown>();
  calls: string[][] = [];
  override async runCli<T>(args: string[]): Promise<T> {
    this.calls.push(args);
    const head = verb(args);
    if (this.responses.has(head)) {
      const answer = this.responses.get(head);
      if (typeof answer === "function") return (answer as (args: string[]) => unknown)(args) as T;
      return answer as T;
    }
    return {} as T;
  }
  /** The calls of one verb, without the support probe (`--help`). */
  callsOf(head: string): string[][] {
    return this.calls.filter((args) => verb(args) === head && !args.includes("--help"));
  }
}

const team = (mode: Team["mode"]): Team => {
  const checked = checkTeam({
    version: 1,
    name: "notes",
    mode,
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    roles: [
      { name: "writer", agent: "claude", model: "haiku", folders: ["notes"], instructions: "Writes notes.", surface: "terminal" },
      { name: "checker", agent: "codex", model: "gpt-5.5", folders: ["checks"], instructions: "Writes checks.", surface: "terminal" },
    ],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

let fake: FakeOrca;
let store: Store;
let root: string;

const lead = (mode: Team["mode"]): LeadSession => ({
  terminalId: "lead1",
  workspaceId: "w",
  path: root,
  projectId: null,
  projectName: "proj",
  source: { kind: "inline" },
  team: team(mode),
  mode: null,
  locked: null,
  roles: [],
  brief: null,
  agentSessionId: null,
  createdAt: new Date().toISOString(),
  endedAt: null,
});

const shim = (terminalId: string, command: string, input: unknown = {}) => handleShim({ command, input, terminalId, workspaceId: "w", userDataPath: null, cwd: root });

function factoryApi(runStore = store, adapter: OrcaAdapter = fake) {
  const dir = join(root, ".data");
  const workItems = new WorkItems(dir);
  const eventLog = new EventLog(dir);
  const api = createApi({ adapter, store: runStore, workItems, eventLog, intake, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  return { api, workItems, eventLog };
}

it("starts an Archive follow-up with a linked but unconfirmed brief and no copied approval", async () => {
  const projectId = "follow-up-project";
  const original = createRun({ id: "R00000001", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Original",
    brief: { title: "Original", goal: "Keep the goal", requirements: ["Accessible"], acceptance: ["Works"], constraints: [], outOfScope: [], userConfirmation: "Old approval" },
    approvalId: "old-approval", now: "2026-12-01T10:00:00Z" });
  await store.setLead({ ...lead("team"), projectId });
  await store.create({ ...addTasks(original, [{ title: "Remaining work", role: "writer" }], "lead", original.createdAt).run,
    projectId, status: "closed", endedAt: "2026-12-02T10:00:00Z" });
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w", kind: "worktree", name: "test", projectId, path: root, branch: "main", hostId: "local" }]);
  const { api, eventLog } = factoryApi();
  const result = await api.archiveFollowUp({ runId: original.id, allProjects: true });
  expect(result).toMatchObject({ ok: true, terminalId: "term_m1" });
  const session = store.lead("term_m1");
  expect(session).toMatchObject({ projectId, followUpOf: original.id, brief: { brief: { goal: "Keep the goal" }, tasks: [{ title: "Remaining work", role: "writer" }] } });
  expect(session?.brief?.brief).not.toHaveProperty("userConfirmation");
  expect(session?.brief).not.toHaveProperty("confirmedBy");
  expect(session?.brief).not.toHaveProperty("plan");
  expect(store.leadRun("term_m1", false)).toBeUndefined();
  expect((await shim("term_m1", "kickoff", { userConfirmation: "Old approval" })).isError).toBe(true);
  expect(fake.launched).toHaveLength(1);
  expect((await eventLog.list()).events).toEqual(expect.arrayContaining([expect.objectContaining({ action: "follow-up-started", runId: original.id })]));
  const screen = ["⏺ Original brief.", "❯ Go ahead with the original.", "⏺ Recording the correction."];
  const terminal = vi.spyOn(fake, "readTerminal").mockResolvedValue(screen);
  expect((await shim("term_m1", "brief", {
    brief: { title: "Revised", goal: "Use the corrected goal", requirements: ["Corrected goal"], acceptance: ["Checked"] }, roles: ["writer"],
  })).isError).toBe(false);
  terminal.mockResolvedValue(["❯ Go ahead with the original.", "⏺ Revised brief: Use the corrected goal."]);
  expect((await shim("term_m1", "kickoff", { userConfirmation: "Go ahead with the original." })).isError).toBe(true);
  terminal.mockResolvedValue([...screen, "❯ Go ahead with the revised brief.", "⏺ Revised brief: Use the corrected goal."]);
  expect((await shim("term_m1", "kickoff", { userConfirmation: "Go ahead with the revised brief." })).isError).toBe(true);
  terminal.mockResolvedValue([...screen, "⏺ Revised brief: Use the corrected goal.", "❯ Go ahead with the revised brief."]);
  expect((await shim("term_m1", "kickoff", { userConfirmation: "Go ahead with the revised brief." })).isError).toBe(false);
  const followUp = store.leadRun("term_m1", true);
  expect(followUp).toMatchObject({ followUpOf: original.id, itemId: null, title: "Revised" });
  expect(followUp?.approvalId ?? null).toBeNull();
});

it("keeps live and stored Archive records readable when a linked item disappears or is damaged", async () => {
  const projectId = "archive-project";
  const createdAt = "2026-12-01T10:00:00Z";
  const endedAt = "2026-12-02T10:00:00Z";
  const { api, workItems } = factoryApi();
  vi.spyOn(fake.orca.host, "call").mockResolvedValue({ projects: [{ id: projectId, path: root, hostId: "local" }] });
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w", kind: "worktree", name: "test", projectId, path: root, branch: "main", hostId: "local" }]);
  await store.setLead({ ...lead("team"), projectId });
  const item = await workItems.create({ title: "Work item", kind: "feature", source: "manual", projectId }, createdAt);
  const unreadable = await workItems.create({ title: "Unrelated item", kind: "bug", source: "manual", projectId }, createdAt);
  const path = workItemFile(join(root, ".data"), item.id);
  const otherPath = workItemFile(join(root, ".data"), unreadable.id);
  rmSync(otherPath);
  mkdirSync(otherPath);
  const run = createRun({ id: "R00000001", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Keep the history", now: createdAt });
  await store.create({ ...endRun(run, { endReason: "lead-closed", now: endedAt }), projectId, itemId: item.id, closingNote: "Consumer-visible evidence." });
  const input = { runId: run.id, projectId };

  writeFileSync(path, "{damaged");
  for (const archived of [false, true]) {
    if (archived) await store.archiveRun(run.id);
    expect((await api.archiveRuns({ projectId })).rows).toEqual([expect.objectContaining({ id: run.id, itemId: item.id })]);
    expect(await api.archiveDetail(input)).toMatchObject({
      closing: { text: "Consumer-visible evidence." }, problems: [expect.objectContaining({ part: "item" })],
      followUp: { ok: false, reason: "item-unavailable" }, reopen: { ok: false, reason: "item-unavailable" },
    });
    expect((await api.archiveExport({ ...input, format: "markdown" })).text).toContain("Consumer-visible evidence.");
    expect(await api.archiveFollowUp(input)).toMatchObject({ ok: false, reason: "item-unavailable" });
    expect(await api.archiveReopen(input)).toMatchObject({ ok: false, reason: "item-unavailable" });
  }
  rmSync(path);
  mkdirSync(path);
  expect(await api.archiveDetail(input)).toMatchObject({ now: null, followUp: { ok: false, reason: "item-unavailable" } });
  rmSync(path, { recursive: true });
  expect(await api.archiveDetail(input)).toMatchObject({
    now: { kind: "gone" }, problems: [], followUp: { ok: true }, reopen: { ok: false, reason: "item-gone" },
  });
  expect(fake.launched).toHaveLength(0);
});

it("preserves a formed role for follow-ups to runs on a candidate-only team", async () => {
  const projectId = "follow-up-project";
  const original = createRun({ id: "R00000001", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Original", now: "2026-12-01T10:00:00Z" });
  const session = lead("team");
  const runtime = { agent: "claude", model: undefined, effort: undefined, notes: "Writes documentation" };
  await store.setLead({ ...session, projectId, team: { ...session.team, roles: [], candidates: [{ name: "scribe", ...runtime }] },
    roles: [{ name: "writer", candidate: "scribe", agent: runtime.agent, instructions: runtime.notes, folders: ["docs"], createdAt: original.createdAt }] });
  await store.create({ ...addTasks(original, [{ title: "Remaining work", role: "writer" }], "lead", original.createdAt).run,
    projectId, status: "closed", endedAt: "2026-12-02T10:00:00Z" });
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w", kind: "worktree", name: "test", projectId, path: root, branch: "main", hostId: "local" }]);
  const { api } = factoryApi();
  expect(await api.archiveFollowUp({ runId: original.id, allProjects: true })).toMatchObject({ ok: true, terminalId: "term_m1" });
  expect(store.lead("term_m1")).toMatchObject({
    roles: [{ name: "writer", candidate: "scribe", folders: ["docs"] }],
    brief: { roles: ["writer"], tasks: [{ title: "Remaining work", role: "writer" }] },
  });
});

it("refuses legacy confirmation for an Archive follow-up", async () => {
  const brief = { title: "Original", goal: "Keep the goal", requirements: [], acceptance: [], constraints: [], outOfScope: [] };
  await store.setLead({ ...lead("team"), followUpOf: "R00000001", brief: { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at: new Date().toISOString() } });
  const { api } = factoryApi();
  expect(await api.confirmBrief({ terminalId: "lead1" })).toEqual({ ok: false, notified: false });
  expect(store.pendingBrief("lead1")?.confirmedBy).toBeUndefined();
});

describe("approval reads and owner confirmation", () => {
  const projectId = "queue-project";
  const at = "2026-12-08T15:00:00.000Z";
  const now = "2026-12-08T17:00:00.000Z";
  const panelContext = { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };

  function sources() {
    const workItems = new WorkItems(store.dir);
    const eventLog = new EventLog(store.dir);
    const journal = new ApprovalJournal(store.dir);
    const factoryWriter = new FactoryWriter(workItems, eventLog, () => now);
    const development = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
    const settings = defaultFactorySettings();
    const project = { root, settings: { ...settings, gates: { ...settings.gates, planApproval: true } }, flows: { development: { flow: development } } };
    const host = vi.spyOn(worker.host, "call").mockImplementation(async <T,>(method: string) => {
      if (method === "project.list") return { projects: [{ id: projectId, name: "Queue project", path: root, hostId: "local", kind: "folder" }] } as T;
      return {} as T;
    });
    vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "ws-queue", kind: "folder", name: "Queue", project: "Queue project", projectId, path: root, branch: null, hostId: "local" }]);
    const last = async () => (await journal.current())?.record ?? null;
    const deps = { adapter: fake, store, workItems, eventLog };
    const reads = createApprovalReads(deps, { project: async (id) => id === projectId ? project : null, clock: () => now, last });
    const api = createApi({ ...deps, approvalReads: reads, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
    return { api, reads, workItems, eventLog, journal, project, factoryWriter, host, last };
  }

  function ownerRegistry(source: ReturnType<typeof sources>) {
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    const approvals = new ApprovalService(store.dir, { writer: source.factoryWriter, clock: () => now, openVisit: async () => null });
    const notify = vi.fn(async () => false);
    const fail = async (): Promise<never> => { throw new Error("Unexpected gate or item mutation"); };
    const registry = createOwnerRegistry({
      store, approvals, notify, changed: () => undefined, resolveTeam: async () => null,
      workspace: async () => ({ ok: true, root, projectId }),
      queue: { reads: source.reads, journal: source.journal, writer: source.factoryWriter, clock: () => now, leads: () => store.leads(),
        gates: { last: source.last, prepareUndo: fail, perform: fail, recover: fail }, items: { perform: fail, recover: fail } },
    });
    registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } });
    return { registry, approvals, notify, handlers, confirm: (input: unknown, context: unknown = panelContext) => handlers.get("api.confirmBriefCard")!(input, context) };
  }

  async function pendingBrief(terminalId = "lead1") {
    const brief = { title: "Keyboard shortcuts", goal: "Show the shortcuts", requirements: [], acceptance: ["Opens"], constraints: [], outOfScope: [] };
    await store.setLead({ ...lead("team"), terminalId, projectId, brief: { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at } });
  }

  it("registers only verified queue writes, saves without a grant and distinguishes failed notification from start", async () => {
    const source = sources();
    const { registry, approvals, confirm, notify, handlers } = ownerRegistry(source);
    try {
      await pendingBrief();
      await store.setLead({ ...store.lead("lead1")!, followUpOf: "R00000001" });
      const [card] = (await source.api.approvals({ projectId })).cards;
      const input = { projectId, cardId: card.id, revision: card.revision };
      for (const action of OWNER_ACTION_NAMES) expect(source.api).not.toHaveProperty(action);
      for (const raw of ["gateDecide", "retry", "reopen"]) expect(handlers.has(`api.${raw}`)).toBe(false);
      expect(await confirm(input, { panel: { surface: "panel", contributionId: "another-panel" } })).toMatchObject({ ok: false, error: "not-owner" });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBeUndefined();
      expect(await confirm(input)).toMatchObject({ ok: true, briefConfirmation: { saved: true, notified: false, started: false }, last: { undoable: false } });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBe("panel");
      expect(notify).toHaveBeenCalledTimes(1);
      expect(await approvals.readApprovalRecords()).toEqual([]);
      expect((await source.eventLog.list({ scope: { projectId }, kind: ["you"] })).events).toMatchObject([{ action: "brief-confirmed", projectId }]);
      expect((await source.api.approvals({ projectId })).cards).toEqual([]);
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it("reports a saved brief confirmation even when the last-action copy cannot be written (#350)", async () => {
    const source = sources();
    const { registry, confirm, notify } = ownerRegistry(source);
    try {
      await pendingBrief();
      const [card] = (await source.api.approvals({ projectId })).cards;
      vi.spyOn(source.journal, "mirror").mockRejectedValueOnce(new Error("ENOSPC"));
      expect(await confirm({ projectId, cardId: card.id, revision: card.revision })).toMatchObject({ ok: true, briefConfirmation: { saved: true } });
      expect(notify).toHaveBeenCalledTimes(1);
      expect(store.lead("lead1")?.brief?.confirmedBy).toBe("panel");
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it("attributes a verified terminal brief confirmation to the CLI", async () => {
    const source = sources();
    const { registry, notify, handlers } = ownerRegistry(source);
    try {
      await pendingBrief();
      const [card] = (await source.api.approvals({ projectId })).cards;
      await expect(registry.request({
        action: "confirmBriefCard", input: { projectId, cardId: card.id, revision: card.revision },
      })).resolves.toMatchObject({ ok: true });
      const [challenge] = await handlers.get("api.pendingGrants")!({}, panelContext) as { requestId: string; code: string }[];
      await expect(registry.redeem({ requestId: challenge.requestId, code: challenge.code })).resolves.toMatchObject({ ok: true });
      expect(store.pendingBrief("lead1")?.confirmedBy).toBe("cli");
      expect(notify).toHaveBeenCalledWith("lead1", expect.stringContaining("confirmed via CLI"));
      expect((await source.eventLog.list({ scope: { projectId }, kind: ["you"] })).events).toContainEqual(expect.objectContaining({
        action: "brief-confirmed", data: expect.objectContaining({ via: "cli" }),
      }));
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it.each(["changed", "factory"] as const)("refuses a prepared brief that becomes %s inside the index mutation", async (change) => {
    const source = sources();
    const { registry, confirm, notify } = ownerRegistry(source);
    try {
      await pendingBrief();
      const [card] = (await source.api.approvals({ projectId })).cards;
      const update = store.updateIndex.bind(store);
      vi.spyOn(store, "updateIndex").mockImplementationOnce((mutation) => update((index) => {
        const current = index.leads.lead1!;
        index.leads.lead1 = change === "factory"
          ? { ...current, factory: { itemId: "factory", blockId: "plan", briefDigest: "held" } }
          : { ...current, brief: { ...current.brief!, at: now } };
        mutation(index);
      }));
      expect(await confirm({ projectId, cardId: card.id, revision: card.revision })).toMatchObject({ ok: false, error: change === "factory" ? "gone" : "stale" });
      expect(store.lead("lead1")?.brief?.confirmedBy).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
      expect((await source.eventLog.list({ scope: { projectId }, kind: ["you"] })).events).toEqual([]);
    } finally {
      registry.dispose();
      source.host.mockRestore();
    }
  });

  it("opens only the current scoped plan and resolves an Open-only item without accepting client targets", async () => {
    const source = sources();
    try {
      const planItem = await source.workItems.create({ title: "Plan", kind: "feature", source: "manual", projectId, projectPath: root }, at);
      const entered = step({ ...source.project, at, itemId: planItem.id, projectId }, null,
        { type: "enter", receiptId: "gate-entry", workstream: "development", block: "pgate", at }).state!;
      const planPath = "docs/plans/feature.md";
      const digest = `sha256:${"a".repeat(64)}`;
      await source.workItems.setFlowState(planItem.id, { ...entered, workspacePath: root, planImport: {
        repo: projectId, canonicalPath: planPath, phase: null, digest, review: "required-passed", labels: [1], tasks: [{ title: "Build" }],
      } }, "needs", at, { expectedRevision: 0, openVisit: { workstream: "development", stage: "pgate" } });
      const openOnly = await source.workItems.create({ title: "Broken flow", kind: "feature", source: "manual", projectId }, at);
      await source.workItems.setFlowState(openOnly.id, { ...entered, awaiting: { kind: "escalation", code: "flow-problems", reason: "Broken flow", at } }, "escalated", at);
      const { cards, counts } = await source.api.approvals({ projectId });
      expect(counts).toMatchObject({ waitingOnYou: 1, escalated: 1 });
      const plan = cards.find(({ kind }) => kind === "plan-gate")!;
      const escalation = cards.find(({ kind }) => kind === "escalation")!;
      const input = { projectId, cardId: plan.id, revision: plan.revision, kind: "plan" as const };
      expect(await source.api.openApprovalLink(input)).toEqual({ ok: true });
      expect(source.host).toHaveBeenCalledWith("editor.open", { workspaceId: "ws-queue", path: planPath });
      expect(await source.api.openApprovalLink({ ...input, projectId: "wrong" })).toMatchObject({ ok: false, error: "gone" });
      expect(await source.api.openApprovalLink({ ...input, revision: "old" })).toMatchObject({ ok: false, error: "stale" });
      expect(await source.api.openApprovalLink({ ...input, kind: "lead" })).toMatchObject({ ok: false, error: "unsupported" });
      const forged = { ...input, path: "/other/project/secret" };
      expect(await source.api.openApprovalLink(forged)).toMatchObject({ ok: false, error: "unsupported" });
      expect(await source.api.openApprovalLink({ projectId, cardId: escalation.id, revision: escalation.revision, kind: "item" })).toEqual({ ok: true, target: { kind: "item", itemId: openOnly.id } });
      vi.spyOn(fake, "openFile").mockRejectedValueOnce(new Error("Editor unavailable"));
      expect(await source.api.openApprovalLink(input)).toMatchObject({ ok: false, error: "host-failed", message: "Editor unavailable" });
    } finally {
      source.host.mockRestore();
    }
  });
});

it("projects repository identity for state and live and archived runs without changing checkout filters", async () => {
  const rows = [
    { id: "w-main", kind: "folder" as const, name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null },
    { id: "w-tree", kind: "worktree" as const, name: "tree", project: "a", projectId: "project-a", path: "/repo/tree", branch: null, hostId: null },
    { id: "w-other", kind: "worktree" as const, name: "other", project: "b", projectId: "project-b", path: "/repo/other", branch: null, hostId: null },
    { id: "w-reused", kind: "worktree" as const, name: "reused", project: "b", projectId: "project-b", path: "/repo/gone", branch: null, hostId: null },
  ];
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue(rows);
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
  vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
  const sessions = [
    { ...lead("team"), terminalId: "main", workspaceId: "w-main", path: "/repo/main" },
    { ...lead("team"), terminalId: "tree", workspaceId: "w-tree", path: "/repo/tree" },
    { ...lead("team"), terminalId: "other", workspaceId: "w-other", path: "/repo/other" },
    { ...lead("team"), terminalId: "gone", workspaceId: "missing", path: "/repo/gone", projectId: "project-a" },
    { ...lead("team"), terminalId: "unknown", workspaceId: "missing", path: "/repo/tree" },
    { ...lead("team"), terminalId: "legacy", workspaceId: null, path: "/repo/tree" },
    { ...lead("team"), terminalId: "deleted", workspaceId: "project-a::/repo/deleted", path: "/repo/deleted" },
    { ...lead("team"), terminalId: "reused", workspaceId: "project-a::/repo/gone", path: "/repo/gone" },
    { ...lead("team"), terminalId: "stored", workspaceId: "project-b::/repo/gone", path: "/repo/gone", projectId: "project-a" },
  ];
  for (const [index, session] of sessions.entries()) {
    await store.setLead(session);
    let run = createRun({ id: `R${String(index + 1).padStart(8, "0")}`, leadAgentId: session.terminalId, workspaceId: session.workspaceId ?? "legacy", mode: "team", title: session.terminalId, now: "2026-01-01T00:00:00Z" });
    if (session.terminalId === "gone") run = endRun(run, { endReason: "lead-closed", now: "2026-01-02T00:00:00Z" });
    await store.create(run);
    if (session.terminalId === "gone") await store.archiveRun(run.id);
  }
  const { api } = factoryApi();
  const state = await api.state();
  expect(Object.fromEntries(state.leads.map((session) => [session.terminalId, session.projectId]))).toEqual({
    main: "project-a", tree: "project-a", other: "project-b", gone: "project-a", unknown: "project-a", legacy: "project-a", deleted: "project-a", reused: "project-a", stored: "project-a",
  });
  const page = await api.runs({ scope: "all", projectId: "project-a" });
  expect(page.entries.map((entry) => entry.leadAgentId).sort()).toEqual(["deleted", "gone", "legacy", "main", "reused", "stored", "tree", "unknown"]);
  expect(page.entries.find((entry) => entry.leadAgentId === "gone")).toMatchObject({ archived: true, projectId: "project-a" });
  expect((await api.runs({ scope: "all", projectPath: "/repo/tree" })).entries.map((entry) => entry.leadAgentId).sort()).toEqual(["legacy", "tree", "unknown"]);
  expect((await api.session({ terminalId: "deleted" }))?.projectId).toBe("project-a");
  expect((await api.runs({ scope: "all", projectId: "project-b" })).entries.map((entry) => entry.leadAgentId)).toEqual(["other"]);
});

describe("the panel state stays under the host's answer limit", () => {
  /** A factory-style session: a team with long role instructions and a run with a long event trail. */
  async function addSessions(count: number, ended: boolean, tasks = 0) {
    const heavy = checkTeam({
      version: 1, name: "ui-build", mode: "team", lead: { agent: "claude", model: "opus" },
      roles: ["planner", "builder", "reviewer"].map((name) => ({ name, agent: "claude", model: "haiku", instructions: `${name}: ${"Follow the stage brief closely. ".repeat(100)}` })),
      candidates: [{ name: "helper", agent: "codex", notes: "Good at small fixes. ".repeat(100) }],
    });
    if (!heavy.ok) throw new Error(heavy.errors.join("\n"));
    for (let index = 0; index < count; index += 1) {
      const terminalId = `${ended ? "old" : "live"}-${String(index).padStart(3, "0")}`;
      await store.setLead({ ...lead("team"), terminalId, workspaceId: "w-main", path: "/repo/main", team: heavy.team,
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, ended ? index : 1000 + index)).toISOString(), endedAt: ended ? "2026-12-02T00:00:00Z" : null });
      let run = createRun({ id: `R${ended ? "1" : "2"}${String(index).padStart(7, "0")}`, leadAgentId: terminalId, workspaceId: "w-main", mode: "team", title: terminalId, now: "2026-12-01T00:00:00Z" });
      run = logEvents(run, Array.from({ length: 80 }, (_, event) => ({ component: "tasks" as const, action: "notify" as const, direction: "out" as const, from: "plugin" as const, to: ["lead"], subject: `T${event}`, note: "A long trace note. ".repeat(20) })), "2026-12-01T00:01:00Z");
      if (tasks) run = addTasks(run, Array.from({ length: tasks }, (_, task) => ({ title: `Task ${task}: ${"detail ".repeat(20)}` })), "lead", "2026-12-01T00:02:00Z").run;
      await store.create(run);
    }
  }
  const mainWorkspace: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null };

  beforeEach(() => {
    vi.spyOn(fake, "listWorkspaces").mockResolvedValue([mainWorkspace]);
    vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
    vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
  });

  it("sends only the team facts the panel shows and a compact run for older sessions", async () => {
    await addSessions(2, false);
    await addSessions(30, true);
    const state = await factoryApi().api.state();
    expect(state.leads).toHaveLength(32);
    expect(state.trimmed).toBeUndefined();
    expect(state.leads[0]!.team).toEqual({ mode: "team", lead: { agent: "claude", model: "opus" } });
    expect(JSON.stringify(state)).not.toContain("Follow the stage brief");
    const full = state.leads.find((entry) => entry.terminalId === "live-000")!.run!;
    const old = state.leads.find((entry) => entry.terminalId === "old-000")!.run!;
    expect(full.events).toHaveLength(60);
    expect(old.events).toHaveLength(18);
    expect(old.eventCount).toBe(full.eventCount);
    expect(old.eventCount).toBeGreaterThan(18);
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(STATE_BUDGET_BYTES);
  });

  it("drops the oldest sessions and says how many when the list would still be too big", async () => {
    await addSessions(1, false);
    await addSessions(60, true, 200);
    const { api } = factoryApi();
    const state = await api.state();
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(STATE_BUDGET_BYTES);
    expect(state.leads[0]!.terminalId).toBe("live-000");
    // The list already holds at most the 40 newest sessions; the budget trims from those.
    expect(state.trimmed!.leads).toBeGreaterThan(0);
    expect(state.leads.length + state.trimmed!.leads).toBe(40);
  });

  it("fitState keeps a state that fits and trims from the end of the list when it does not", () => {
    const row = (index: number) => ({ terminalId: `t${index}`, workspaceName: "x".repeat(1000) }) as never;
    const state = { leads: Array.from({ length: 10 }, (_, index) => row(index)), planners: [], projects: [], presets: [], settings: { directive: true, defaultTeam: "" }, pluginReady: { cli: true, problems: [] }, focused: null };
    expect(fitState(state, 1_000_000)).toBe(state);
    const fit = fitState(state, 4500);
    expect(fit.leads.map((entry) => entry.terminalId)).toEqual(["t0", "t1", "t2", "t3"]);
    expect(fit.trimmed).toEqual({ leads: 6 });
  });
});

it("resolves archived rows without their lead from workspace paths", async () => {
  const row: WorkspaceRow = { id: "w-a", kind: "folder", name: "a", project: "a", projectId: "project-a", path: "/repo/a", branch: null, hostId: null };
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  await store.setLead({ ...lead("team"), terminalId: "archived-lead", path: row.path, projectId: "project-a" });
  const run = endRun(createRun({ id: "R00000001", leadAgentId: "archived-lead", workspaceId: row.id, mode: "team", title: "Archived", now: "2026-01-01T00:00:00Z" }), { endReason: "lead-closed", now: "2026-01-02T00:00:00Z" });
  await store.create(run);
  await store.archiveRun(run.id);
  vi.spyOn(store, "leads").mockReturnValue([{ ...lead("team"), terminalId: "other", projectId: "project-b" }]);
  const page = await factoryApi().api.runs({ scope: "archived", projectId: "project-a" });
  expect(page.entries).toHaveLength(1);
  expect(page.entries[0]).toMatchObject({ id: run.id, projectId: "project-a" });
});

it("persists and validates the panel project scope", async () => {
  let allProjects: boolean | null = null;
  vi.spyOn(worker.storage, "get").mockImplementation(async (key) => key === "panel.allProjects" ? allProjects : null);
  const set = vi.spyOn(worker.storage, "set").mockResolvedValue(undefined);
  const { api } = factoryApi();
  expect(await api.panelScope()).toBe(false);
  expect(await api.panelScope({ allProjects: true })).toBe(true);
  expect(set).toHaveBeenCalledWith("panel.allProjects", true);
  allProjects = true;
  expect(await api.panelScope()).toBe(true);
  await expect(api.panelScope({ allProjects: "true" as unknown as boolean })).rejects.toThrow();
});

it("persists known project identity when starting and adopting leads", async () => {
  const row: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: "/repo/main", branch: null, hostId: null };
  const workspaces = vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [{ id: "project-a", path: row.path, hostId: "local" }] }) as T);
  vi.spyOn(fake, "sendIfIdle").mockResolvedValue(true);
  vi.spyOn(fake, "createWorkspace").mockResolvedValue({ terminalId: "new-tree", workspaceId: "w-tree", path: "/repo/tree", surface: "terminal", note: null });
  const { api } = factoryApi();
  const choice = { kind: "inline" as const, team: team("team") };
  const started = await api.start({ workspacePath: row.path, team: choice, request: "" });
  await api.adopt({ terminalId: "adopted", workspaceId: row.id, path: row.path, team: choice });
  workspaces.mockResolvedValue([]);
  await api.start({ projectPath: row.path, newWorkspace: { name: "tree" }, team: choice, request: "" });
  expect([store.lead(started.terminalId)?.projectId, store.lead("adopted")?.projectId, store.lead("new-tree")?.projectId]).toEqual(["project-a", "project-a", "project-a"]);
  expect((await api.state()).leads.map((entry) => entry.projectId)).toEqual(["project-a", "project-a", "project-a"]);
});

it("creates, copies, plans, starts and adopts teams at the canonical project path", async () => {
  const row: WorkspaceRow = { id: "w-main", kind: "folder", name: "main", project: "a", projectId: "project-a", path: root, branch: null, hostId: null };
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row]);
  vi.spyOn(fake, "openFile").mockResolvedValue(undefined);
  vi.spyOn(fake, "sendIfIdle").mockResolvedValue(true);
  vi.spyOn(worker.storage, "get").mockImplementation(async (key) => key === "presets" ? [{ id: "build-preset", team: team("team") }] : null);
  const { api } = factoryApi();
  const file = ".conductor/teams/build.team.json";
  const copied = ".conductor/teams/build-2.team.json";
  const planned = ".conductor/teams/build-3.team.json";
  expect(await api.createTeam({ root, name: "Build" })).toMatchObject({ file, opened: true });
  const ignore = join(root, ".conductor", ".gitignore");
  expect(readFileSync(ignore, "utf8").split("\n").filter((line) => line && !line.startsWith("#"))).toEqual(["runs/"]);
  const customIgnore = Buffer.from("# Keep these rules\r\nruns/\r\nprivate/\r\n");
  writeFileSync(ignore, customIgnore);
  expect(await api.createTeam({ root, name: "Build", presetId: "build-preset" })).toMatchObject({ file: copied, opened: true });
  expect(readFileSync(ignore)).toEqual(customIgnore);
  expect(JSON.parse(readFileSync(join(root, copied), "utf8"))).toMatchObject({ preset: { id: "build-preset" } });
  expect(await api.planTeam({ root, goal: "Plan a build team", name: "Build" })).toMatchObject({ file: planned });
  expect(fake.launched.at(-1)?.prompt).toContain(planned);

  const choice = { kind: "file" as const, root, file: copied };
  const started = await api.start({ workspacePath: root, team: choice, request: "Build it" });
  await api.adopt({ terminalId: "adopted", workspaceId: row.id, path: root, team: choice });
  for (const id of [started.terminalId, "adopted"]) {
    expect(store.lead(id)?.source).toEqual({ kind: "file", file: copied });
  }
  const legacy = ".agents/teams/build.team.json";
  mkdirSync(join(root, dirname(legacy)), { recursive: true });
  writeFileSync(join(root, legacy), readFileSync(join(root, file)));
  await expect(api.start({ workspacePath: root, team: { ...choice, file: legacy }, request: "Build it" })).rejects.toThrow("could not be read");
});

it("includes bounded focused-project sessions beyond the global recent limit", async () => {
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w-focus", kind: "folder", name: "focus", project: "a", projectId: "project-a", path: "/repo/a", branch: null, hostId: null }]);
  vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-focus", branch: "main", displayName: "focus", terminals: [] });
  vi.spyOn(worker.host, "call").mockImplementation(async <T,>() => ({ projects: [] }) as T);
  for (let index = 0; index < 85; index++) {
    await store.setLead({ ...lead("team"), terminalId: `lead-${index}`, path: index < 45 ? "/repo/a" : "/repo/b", projectId: index < 45 ? "project-a" : "project-b", createdAt: new Date(2026, 0, 1, 0, 0, index).toISOString() });
  }
  const state = await factoryApi().api.state();
  expect(state.leads.filter((entry) => entry.projectId === "project-a")).toHaveLength(40);
  expect(state.leads.filter((entry) => entry.projectId === "project-b")).toHaveLength(40);
});

let restoreInventoryCli: () => void;
beforeEach(async () => {
  const skills = vi.spyOn(OrcaAdapter.prototype, "skillsInstalled").mockResolvedValue({ skills: [] });
  const mcp = vi.spyOn(OrcaAdapter.prototype, "mcpServers").mockResolvedValue({ servers: [] });
  restoreInventoryCli = () => { skills.mockRestore(); mcp.mockRestore(); };
  root = mkdtempSync(join(tmpdir(), "oat-"));
  fake = new FakeOrca();
  store = new Store(join(root, ".data"));
  await store.load();
  initCollaboration(fake, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
});
afterEach(() => restoreInventoryCli());

it("keeps UI tester review and commit fail-closed when team usage becomes incomplete", async () => {
  const home = realpathSync(root);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const projectId = "web";
  const checkout = join(home, "checkout");
  const broken = join(checkout, ".conductor", "teams", "broken.team.json");
  const factory = join(checkout, ".conductor", "factory.json");
  mkdirSync(dirname(broken), { recursive: true });
  const tester = { id: "browser", kind: "skill", on: true };
  const hidden = { id: "driver", kind: "mcp", on: false };
  const bytes = JSON.stringify({ version: 1, uitest: { testers: [tester, hidden] } });
  writeFileSync(factory, bytes);
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  type Context = Parameters<Handler>[1];
  const handlers = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  const host: OrcaWorker = { ...worker, host: {
    has: () => false,
    call: async <T,>(method: string) => (method === "project.list"
      ? { projects: [{ id: projectId, name: "Web", path: checkout, hostId: "local" }] } : {}) as T,
  }, panels: { post, handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } } };
  const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } } as unknown as Context;
  const sidebar = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } } as unknown as Context;
  const call = async (name: string, input: unknown, context = board) => handlers.get(`api.${name}`)!(input, context);
  const focus = vi.spyOn(OrcaAdapter.prototype, "focusedWorkspace").mockResolvedValue({ workspaceId: "w", displayName: "Web", branch: "main", terminals: [] });
  const workspaces = vi.spyOn(OrcaAdapter.prototype, "listWorkspaces").mockResolvedValue([
    { id: "w", kind: "folder", name: "Web", projectId, path: checkout, branch: null, hostId: "local" },
  ]);
  try {
    await activateWorker(host, { cliPath: "/fake/orca", scheduledIntake: false });
    const current = await factorySettingsModule.readFactorySettings(checkout);
    if (!current.ok) throw new Error(current.error.message);
    const propose = (value: unknown[]) => call("settingsReview", {
      projectId, revision: current.revision, patches: [{ path: ["uitest", "testers"], value }],
    });
    const approve = async () => {
      await vi.waitFor(async () => expect(await call("settingsReview", {}, sidebar)).toBe(true));
      const { token } = post.mock.calls.findLast(([name]) => name === "settings-review")![1] as { token: string };
      return call("answerSettingsReview", { projectId, token, approve: true }, sidebar);
    };
    for (const change of [[], [{ ...tester, on: false }], [{ ...tester, kind: "mcp" }]]) {
      const proposed = propose([...change, hidden]);
      const refused = expect(proposed).rejects.toThrow("Could not check which teams");
      await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
      writeFileSync(broken, "{");
      await expect(approve()).rejects.toThrow("Could not check which teams");
      await refused;
      await expect(propose([...change, hidden])).rejects.toThrow("Could not check which teams");
      expect(readFileSync(factory, "utf8")).toBe(bytes);
      rmSync(broken);
      post.mockClear();
    }
    writeFileSync(broken, "{");
    const additions = [tester, { ...hidden, on: true }, { id: "extra", kind: "skill", on: true }];
    const proposed = propose(additions);
    await approve();
    await expect(proposed).resolves.toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(factory, "utf8")).uitest.testers).toEqual(additions);
    expect(await call("uitest", { projectId })).toMatchObject({ usageIncomplete: true });
    writeFileSync(factory, "{");
    const damaged = await factorySettingsModule.readFactorySettings(checkout);
    if (damaged.ok) throw new Error("Expected damaged factory settings");
    await expect(call("uitest", { projectId })).rejects.toThrow(damaged.error.message);
  } finally {
    await deactivateWorker();
    focus.mockRestore();
    workspaces.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("serves one background skills scan to the Board, the catalogue and concurrent rescans", async () => {
  const home = realpathSync(root);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const projectId = "skills-project";
  const checkout = join(home, "checkout");
  const file = ".conductor/teams/build.team.json";
  const flow = FLOW_PRESETS.find(({ id }) => id === "docs")!.flow;
  const command = "private-fixture-command";
  const url = "https://invalid.example/private";
  const token = "private-fixture-token";
  const inventory = { skills: [{ id: command, description: `${url} ${token}`, name: "available", providers: ["claude"], sourceKind: "plugin", sourceLabel: "Tools" }] };
  mkdirSync(join(checkout, dirname(file)), { recursive: true });
  writeFileSync(join(checkout, file), JSON.stringify({
    version: 1, name: "Build Team", lead: { agent: "claude" },
    roles: [{ name: "builder", agent: "codex", skills: { mode: "add", names: ["available", "plugin:review"] } }],
  }));
  mkdirSync(join(checkout, ".conductor", "workstreams"), { recursive: true });
  writeFileSync(join(checkout, ".conductor", "workstreams", "docs.flow.json"), JSON.stringify({
    ...flow, blocks: flow.blocks.map((block) => block.kind === "team" ? { ...block, team: "build", skills: ["review"] } : block),
  }));
  writeFileSync(join(checkout, ".conductor", "workstreams", "preset-docs.flow.json"), JSON.stringify({
    ...flow, blocks: flow.blocks.map((block) => block.kind === "team" ? { ...block, team: "preset:skills-preset", skills: [] } : block),
  }));
  const preset = {
    id: "skills-preset", updatedAt: "2026-12-16T12:00:00.000Z",
    team: { version: 1, name: "Preset Team", lead: { agent: "claude" },
      roles: [{ name: "writer", agent: "claude", skills: { mode: "add", names: ["available"] } }] },
  };
  const storage = new Map<string, unknown>([["presets", [preset, { ...preset, id: "unused-preset" }]]]);
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  type Context = Parameters<Handler>[1];
  const handlers = new Map<string, Handler>();
  const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } } as unknown as Context;
  const logs: string[] = [];
  let finish!: (listing: unknown) => void;
  const startup = new Promise((resolve) => { finish = resolve; });
  let scans = 0;
  let nextListing: unknown = inventory;
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  restoreInventoryCli();
  const rawCli = vi.spyOn(OrcaAdapter.prototype, "rawCli").mockRejectedValue(new Error("not available in this test"));
  const runCli = vi.spyOn(OrcaAdapter.prototype, "runCli").mockImplementation(async <T,>(args: string[]) => {
    if (args[0] === "skills") {
      expect(logs.some((log) => log.includes("ready: socket"))).toBe(true);
      scans++;
      return (scans === 1 ? await startup : nextListing) as T;
    }
    if (args[0] === "mcp") return { servers: [{ name: "private-server", agentsOff: null, command, url, env: { TOKEN: token } }] } as T;
    if (args.join(" ") === "agent models --agent claude") return {
      models: [{ id: "model-one", label: "Model One", isDefault: true, efforts: [{ value: "high" }], defaultEffort: "high" }],
      listingInProgress: false,
    } as T;
    return (args.join(" ") === "agent installed" ? { agents: [{ id: "claude" }, { id: "codex" }] } : {}) as T;
  });
  const host: OrcaWorker = { ...worker, host: {
    has: () => false,
    call: async <T,>(method: string) => (method === "project.list"
      ? { projects: [{ id: projectId, name: "Skills project", path: checkout, hostId: "local" }] } : {}) as T,
  }, panels: {
    handle: (name, handler) => { handlers.set(name, handler); return { dispose() {} }; },
    post,
  }, storage: {
    get: async (key) => storage.get(key) ?? null,
    set: async (key, value) => { storage.set(key, value); },
  }, log: (message) => logs.push(message) };
  const call = (name: string, input: { projectId?: string; agent?: string; wait?: boolean } = {}) => handlers.get(`api.${name}`)!(input, board);
  const selector = { projectId };
  try {
    await activateWorker(host, { cliPath: "/fake/orca", scheduledIntake: false });
    expect(scans).toBe(1);
    expect(await call("installedAgents")).toEqual(["claude", "codex"]);
    expect(await call("agentModels", { agent: "claude", wait: true })).toEqual({
      source: "orca", listing: false,
      models: [{ id: "model-one", label: "Model One", isDefault: true, efforts: ["high"], defaultEffort: "high" }],
    });
    expect(await call("skills")).toMatchObject({ scan: { scanning: true, scannedAt: null }, givenTo: {}, problems: [] });
    const waiting = call("skillsRescan", selector);
    post.mockClear();
    finish(inventory);
    const view = await waiting as SkillsView;
    expect(scans).toBe(1);
    expect(post).toHaveBeenCalledWith("changed", { runs: [] });
    expect(view).toMatchObject({
      scan: { scanning: false, entries: [{ name: "available", kind: "plugin-skill", source: "Tools", agents: ["claude"] }] },
      entries: [{ name: "available" }, { name: "plugin:review", agents: [] }],
      givenTo: {
        available: [
          { label: "Build Team · builder", route: { tab: "teams", projectId, team: file } },
          { label: "Preset Team · writer", route: { tab: "teams", projectId, team: "preset:skills-preset" } },
        ],
        review: [
          { label: "Build Team · builder", route: { tab: "teams", projectId, team: file } },
          { label: "stage Write", route: { tab: "workstreams", projectId, workstream: "docs", block: "write" } },
        ],
      },
      problems: [
        { name: "available", agents: ["codex"], allMissing: true },
        { name: "plugin:review", agents: ["codex"], allMissing: true },
        { name: "review", agents: ["claude", "codex"], allMissing: true },
      ],
    });
    expect(await call("capabilityCatalog")).toMatchObject({
      skills: [{ name: "available", source: "Tools", agents: ["claude"] }], mcp: [],
    });
    expect(await call("uitest", selector)).toMatchObject({
      settings: UITEST_DEFAULTS, testers: [{ id: "orca-browser" }, { id: "orca-computer" }], skills: { names: [] }, recordingAvailable: true,
    });
    const mcpStatus = view.scan.agents.claude?.mcp;
    const mcpOff = mcpStatus === "off";
    if (!mcpOff) {
      expect(mcpStatus).toBe("unreadable");
      expect(view.scan.agents.claude?.mcpError?.kind).toBe("unreadable");
    }
    expect(await call("skills", selector)).toEqual(view);

    nextListing = { skills: [{ providers: null, command, url, token }] };
    const failed = await call("skillsRescan", selector) as SkillsView;
    expect(scans).toBe(2);
    expect(failed).toMatchObject({ scan: { agents: { claude: { skillsError: { kind: "unreadable" } } }, entries: [{ name: "available" }] }, problems: [] });
    expect(await call("capabilityCatalog")).toMatchObject({ unknownAgents: { skills: ["claude", "codex"] } });
    expect(await call("uitest", selector)).toMatchObject({ skills: null, mcp: null });
    expect(failed.scan.agents.claude?.mcp).toBe(mcpStatus);
    const scanFile = join(home, ".orca-conductor", "skills-scan.json");
    const persistedScan = readFileSync(scanFile, "utf8");
    for (const privateField of [command, url, token, "private-server"]) {
      expect(JSON.stringify(view)).not.toContain(privateField);
      expect(JSON.stringify(failed)).not.toContain(privateField);
      expect(persistedScan).not.toContain(privateField);
    }
    expect(runCli.mock.calls.filter(([args]) => args[0] === "mcp")).toHaveLength(mcpOff ? 0 : 2);

    rmSync(scanFile);
    mkdirSync(scanFile);
    await expect(call("skillsRescan", selector)).rejects.toThrow("Could not save the skills scan cache.");
  } finally {
    finish(inventory);
    await deactivateWorker();
    rawCli.mockRestore();
    runCli.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("does not write the startup skills cache after worker deactivation", async () => {
  const home = realpathSync(root);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const skills = { skills: [] };
  let finish!: (listing: unknown) => void;
  const startup = new Promise((resolve) => { finish = resolve; });
  vi.mocked(OrcaAdapter.prototype.skillsInstalled).mockReturnValueOnce(startup);
  const handlers = new Map<string, Parameters<OrcaWorker["panels"]["handle"]>[1]>();
  const host: OrcaWorker = { ...worker, panels: {
    ...worker.panels,
    handle: (name, handler) => { handlers.set(name, handler); return { dispose() {} }; },
  } };
  const scanFile = join(home, ".orca-conductor", "skills-scan.json");
  try {
    await activateWorker(host, { cliPath: "/fake/orca", scheduledIntake: false });
    expect(OrcaAdapter.prototype.skillsInstalled).toHaveBeenCalledOnce();
    expect(existsSync(scanFile)).toBe(false);
    // Join the blocked startup scan so we can wait for its persistence path without a timer.
    const rescan = Promise.resolve(handlers.get("api.skillsRescan")!({}, {})).catch((error: unknown) => error);
    await deactivateWorker();
    finish(skills);
    const outcome = await rescan;
    expect(existsSync(scanFile)).toBe(false);
    expect(outcome).toEqual(new Error("The skills scan was stopped."));
  } finally {
    await deactivateWorker();
    finish(skills);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

function enableStuck(settings: FactorySettings, items: WorkItems, choice: string,
  readSettings = async () => ({ settings, root })) {
  settings.jev = { enabled: true, model: "jev-latest" };
  settings.onLimit.policy = "ask";
  const ask = vi.fn(async () => ({ kind: "answer", score: 0.9, choice } as const));
  const record = vi.fn(async () => {});
  store.stuckDecision = createStuckDecision({ store, items, record, effects: createDecisionEffects(),
    settings: readSettings, live: async () => true, now: Date.now,
    askDecision: createAskDecision({ settings: () => settings, resolvePoint, now: Date.now, model: { ask },
      status: async () => ({ mode: "on" }), byDecisionId: async () => null, log: vi.fn() }) });
  return { ask, record };
}

describe("factory lead limit handling", () => {
  const agent = "omp";
  const model = "fast";
  const workstream = "test";
  const block = "work";
  const projectId = "test-project";
  const graph = FlowSchema.parse({ version: 1, name: "Test", color: "#123456", blocks: [
    { id: "start", kind: "start", title: "Start", sub: "", x: 0, y: 0 },
    { id: block, kind: "team", title: "Work", team: ".conductor/teams/test.team.json", skills: [], exit: { by: "lead" }, x: 0, y: 0 },
    { id: "end", kind: "end", title: "Done", sub: "", x: 0, y: 0 },
  ], links: [{ id: "next", from: "start", to: block, on: "next" }, { id: "done", from: block, to: "end", on: "next" }] } satisfies input<typeof FlowSchema>);
  const dir = () => join(realpathSync(root), ".data");
  const clock = () => new Date().toISOString();
  const settingsResult = (settings: FactorySettings) => ({ ok: true as const, settings });
  const memberHit = (agentId: string, resetsAt: string | null = null) => ({
    agentId, modelKey: "claude:haiku", from: { agent: "claude", model: "haiku", effort: null },
    source: "screen" as const, strategy: "replace" as const, resetsAt,
  });

  async function factory(settings: FactorySettings, kickoff = true, options: {
    chat?: boolean;
    plan?: boolean;
    afterStart?(id: string, emit: (hit: limitsModule.LimitHit) => Promise<void>): Promise<void>;
  } = {}) {
    const path = realpathSync(root);
    const team = lead("team").team;
    mkdirSync(join(path, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(path, ".conductor", "teams", "test.team.json"), JSON.stringify({ ...team,
      lead: { ...team.lead, agent, model, surface: options.chat ? "chat" : "terminal" },
    }));
    if (options.chat) {
      const launch = fake.launch.bind(fake);
      vi.spyOn(fake, "launch").mockImplementation(async (request) => {
        const started = await launch(request);
        const id = `structured-agent-session-${started.terminalId}`;
        fake.agents.set(id, { ...fake.agents.get(started.terminalId)!, terminalId: id });
        fake.agents.delete(started.terminalId);
        fake.launched.at(-1)!.terminalId = id;
        return { ...started, terminalId: id };
      });
    }
    vi.spyOn(fake, "listWorkspaces").mockResolvedValue([{ id: "w", path, projectId, name: "Test", kind: "worktree", hostId: "local", branch: "test" }]);
    vi.spyOn(fake, "closeTerminal").mockImplementation(async (id) => { fake.gone.add(id); });
    const items = new WorkItems(dir(), { stateRoot: path });
    const log = new EventLog(dir(), { stateRoot: path });
    const writer = new FactoryWriter(items, log, clock);
    const state = new FactoryState(path, dir());
    const planGate = "plan";
    const flowGraph = options.plan ? FlowSchema.parse({ ...graph,
      blocks: [...graph.blocks, { id: planGate, kind: "gate", purpose: "plan", who: "owner", title: "Plan", x: 0, y: 0 }],
      links: [{ id: "to-plan", from: "start", to: planGate, on: "next" }, { id: "approved", from: planGate, to: block, on: "approved" },
        graph.links[1]!],
    } satisfies input<typeof FlowSchema>) : graph;
    const project = { root: path, settings, flows: { [workstream]: { flow: flowGraph } } };
    const item = await items.create({ title: "Work", projectId, kind: "bug", source: "manual" }, clock());
    const at = clock();
    const approvals = new ApprovalService(dir(), { stateRoot: path, clock, writer, openVisit: async (project, id, gate) =>
      options.plan && project === projectId && id === item.id && gate === planGate ? at : null });
    const flow = step({ ...project, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "enter", workstream, block, at });
    const planState = { ...flow.state!, workspacePath: path };
    if (options.plan) {
      const planPath = "docs/plans/feature.md";
      mkdirSync(join(path, "docs/plans"), { recursive: true });
      writeFileSync(join(path, planPath), "# Approved plan\n");
      const digest = await readPlanDigest(path, planPath);
      await items.setFlowState(item.id, planState, "needs", at, { expectedRevision: 0, openVisit: { workstream, stage: planGate } });
      const grant = await approvals.grantPlanApproval({ principal: { type: "owner", via: "panel", osUser: "owner" },
        scope: { repo: projectId, planPath, phase: null }, planDigest: digest, workspaceRoot: path,
        factoryGrant: { itemId: item.id, blockId: planGate, visitAt: at }, operationId: "approve-plan" });
      planState.gateOutcome = { decision: "approved", operationId: "approve-plan", visit: `v:${workstream}/${planGate}`, note: "Approved", approvalId: grant.id };
      planState.planImport = { repo: projectId, canonicalPath: planPath, phase: null, digest, labels: [1],
        tasks: [{ title: "Implement the approved work" }], review: "required-passed" };
    }
    await items.setFlowState(item.id, planState, flow.status, at, {
      expectedRevision: options.plan ? 1 : 0, openVisit: { workstream, stage: block, ...(options.plan && { via: "approved" }) },
    });

    const limits = new Map<string, { since: string; resetsAt: string | null }>();
    const isLimited = (agent: string, model?: string) => limits.get(`${agent}:${model ?? "default"}`) ?? null;
    let listener: (hit: limitsModule.LimitHit) => Promise<void>;
    const emit = (hit: limitsModule.LimitHit) => listener(hit);
    const modelPorts = () => createRetryModels({ runs: store, isLimited, stageLead: async () => ({ agent, model, effort: null }) });
    function connect() {
      const runner = new StageRunner({ adapter: fake, store, clock, readHead: async () => "a".repeat(40), modelBlockReason: modelPorts().modelBlockReason });
      const engine = createEngine({ items, writer, state, clock, project: async () => project,
        start: async (request) => {
          const receipt = await runner.start(request);
          if (receipt.kind === "stage") await options.afterStart?.(receipt.leadId, emit);
          return receipt;
        },
        lookup: (request) => runner.lookup(request),
        replacement: { runs: store, busy: replacementBusy, closeLead: closeReplacedLead },
        observe: createStageObserver({ runs: store, terminalAlive: (id) => fake.terminalAlive(id) }),
      });
      initCollaboration(fake, store, async (session) => ({ team: session.team, source: "Test Team" }), "agent-team",
        { approvals, item: (id) => items.get(id), admitStaffing: async () => false }, undefined, {
          settings: async () => settingsResult(settings), leadSettings: async () => settingsResult(settings),
          isLimited, choices: async () => [{ id: model, label: "Fast", isDefault: false, efforts: null }],
          appendEvent: (event, at) => log.append(event, at), leadLimited: (id, signal) => engine.handle(id, signal),
        });
      listener = (hit) => onMemberLimit(hit.runId, hit);
      engine.onTick("limits", reconcileMemberLimits);
      return engine;
    }
    const engine = connect();
    await engine.tick();
    const original = fake.launched[0]!.terminalId;
    if (kickoff) expect(await shim(original, "kickoff", {})).toMatchObject({ isError: false });
    const run = store.leadRun(original, true);
    const visit = (await items.get(item.id))!.flow!.visit!;
    const hit = (resetsAt: string | null = null): limitsModule.LimitHit => ({
      key: `${agent}:${model}`, agent, model, sessionId: original, role: "lead", runId: run?.id ?? null,
      memberRole: null, projectId, workspaceId: "w", source: "screen", scope: "model",
      matcherId: null, quote: null, since: clock(), resetsAt, expiresAt: resetsAt ?? clock(), firstForKey: true,
    });
    function ownerPorts(activeEngine = engine) {
      const retryModels = modelPorts();
      const gates = createGateService({ items, state, writer, project: async () => project, approvals, clock, retryModels, runs: store });
      const queue = createApprovalQueue({ items, store, events: log, project: async () => project, retryModels, clock, targets: async () => [] });
      const context = { scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, name: "Test", path }],
        projectsByPath: new Map([[path, projectId]]), leads: store.leads() };
      const ownerActions = createApprovalOwnerActions({ items, store, events: log, engine: activeEngine, gates, clock,
        journal: new ApprovalJournal(dir(), path), limitedLead: retryModels.limitedLead,
        routing: { routeOwner: async () => { throw new Error("Not a routing action."); } },
        terminals: { alive: (id) => fake.terminalAlive(id), close: (id) => fake.closeTerminal(id) } });
      return { queue, context, ownerActions };
    }
    return { items, id: item.id, log, engine, connect, emit, hit, run, visit, original, ownerPorts, state, approvals, limits };
  }

  it("uses Jev before Agents on a signed lead and links the actual replacement", async () => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet", "codex:gpt-5.5"] };
    const { items, id, emit, hit, original, engine, log } = await factory(settings);
    const { ask, record } = enableStuck(settings, items, "switch:2");
    fake.idle(original);
    await emit(hit());
    const intent = (await items.get(id))!.flow!.replacement!;
    expect(intent).toMatchObject({ to: { agent: "codex", model: "gpt-5.5" }, decisionId: expect.stringMatching(/^stuck:/) });
    expect(ask).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ decisionId: intent.decisionId }));
    await engine.tick();
    await engine.tick();
    expect(fake.launched[1]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect((await log.list({ itemId: id })).events.find(event => event.action === "stage-restarted")?.data)
      .toMatchObject({ to: "codex:gpt-5.5", decisionId: intent.decisionId });
  });

  it("persists one Jev switch for a signed lead before kickoff, without inventing a run", async () => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet", "codex:gpt-5.5"] };
    const { items, id, emit, hit, original, engine, log } = await factory(settings, false);
    const { ask, record } = enableStuck(settings, items, "switch:2");
    const limit = hit();
    expect(limit.runId).toBeNull();
    fake.idle(original);

    await emit(limit);
    const replacement = (await items.get(id))!.flow!.replacement!;
    expect(replacement).toMatchObject({ to: { agent: "codex", model: "gpt-5.5" }, decisionId: expect.stringMatching(/^stuck:/) });
    expect(await items.pendingDecisions(projectId)).toMatchObject([{ decisionId: replacement.decisionId, runId: null,
      effect: { kind: "stuck" } }]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ decisionId: replacement.decisionId, runId: null }));
    await emit(limit);
    await engine.tick();
    await engine.tick();
    expect(ask).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledOnce();
    expect(fake.launched.slice(1)).toMatchObject([{ agent: "codex", model: "gpt-5.5" }]);
    expect((await log.list({ itemId: id })).events.filter(row => row.action === "stage-restarted")).toMatchObject([
      { data: { to: "codex:gpt-5.5", decisionId: replacement.decisionId } },
    ]);
  });

  it("holds an OMP lead wait across restart, suppresses mail and switches once on the next hit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const settings = defaultFactorySettings();
      settings.onLimit = { policy: "wait-or-switch", waitMaxMinutes: 30 };
      settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
      const { items, id, engine, connect, emit, hit, run, original, log } = await factory(settings);
      const reset = Date.now() + 60_000;
      const first = hit(new Date(reset).toISOString());
      fake.idle(original);
      await onAgentStatus({ terminalId: original, state: "done" }); // OMP has no turn outcome.
      await emit(first);
      await emit(first);
      const waiting = store.get(run!.id)!;
      expect(waiting.swaps).toMatchObject([{ scope: "lead", from: { agent, model }, to: null, outcome: "waiting" }]);
      const sent = fake.sent.length;
      await advance(run!.id);
      await engine.tick();
      expect(fake.sent).toHaveLength(sent);
      store = new Store(dir());
      await store.load();
      const restarted = connect();
      vi.setSystemTime(reset + 1);
      await restarted.tick();
      expect(fake.sent.slice(sent).map(({ text }) => text)).toEqual([expect.stringContaining("has reset")]);
      expect(store.get(run!.id)!.limitWait).toEqual([]);
      fake.idle(original);
      await emit({ ...hit(new Date(reset + 60_000).toISOString()), since: first.since });
      const pending = (await items.get(id))!.flow!.replacement!;
      expect(pending.to).toMatchObject({ agent: "claude", model: "sonnet" });
      await restarted.tick();
      await restarted.tick();
      expect(fake.launched).toHaveLength(2);
      expect(store.get(run!.id)).toMatchObject({ endReason: "replaced", supersededBy: pending.successorRunId });
      expect((await items.get(id))!.visits.at(-1)?.runId).toBeNull();
      expect(await shim(fake.launched[1]!.terminalId, "kickoff", {})).toMatchObject({ isError: false });
      expect(store.get(pending.successorRunId)?.restart).toMatchObject({ cause: "limit", fromRunId: run!.id, to: pending.to });
      expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "stage-restarted")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it.each(["escalate", "send-to-owner", "hold"] as const)("uses stuck fallback %s when there is no free model", async (fallback) => {
    const settings = defaultFactorySettings();
    settings.decisions.stuck = { fallback };
    const { items, id, emit, hit, original, engine, log } = await factory(settings);
    fake.idle(original);
    const signal = hit();
    await emit(signal);
    await emit(signal);
    await engine.tick();
    const held = fallback === "hold";
    expect(await items.get(id)).toMatchObject({ status: held ? "waiting" : "escalated", flow: { pendingEffect: null, awaiting: {
      code: held ? "decision-held" : "out-of-credits", reason: "OMP · Fast hit its usage limit (reset time unknown). No other model in its chain is free.",
      continuation: { kind: "same-stage", target: { workstream, block } },
    } } });
    expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "escalated" || action === "held")
      .map(({ action }) => action)).toEqual([held ? "held" : "escalated"]);
    expect(fake.launched).toHaveLength(1);
  });

  it("buffers hits from each signed admission before the engine records either receipt", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"], "claude:sonnet": ["codex:gpt-5.5"] };
    const seen: string[] = [];
    const { items, id, connect, emit, hit, original } = await factory(settings, false, {
      async afterStart(sessionId, listener) {
        const launched = fake.launched.at(-1)!;
        if (launched.agent === "codex") return;
        const { agent, model } = launched;
        const at = clock();
        fake.idle(sessionId);
        seen.push(`${agent}:${model}`);
        await listener({ key: `${agent}:${model}`, agent: agent === "omp" ? "omp" : "claude", model: model ?? null,
          sessionId, role: "lead", runId: null, memberRole: null, projectId, workspaceId: "w", source: "screen",
          scope: "model", matcherId: null, quote: null, since: at, resetsAt: null, expiresAt: at, firstForKey: true });
        if (agent === "claude") throw new Error("worker interrupted after host acceptance");
      },
    });
    const pending = (await items.get(id))!.flow!.replacement!;
    expect(pending).toMatchObject({ predecessorLeadId: original, predecessorRunId: null, to: { agent: "claude" } });
    await expect(connect().tick()).rejects.toThrow("worker interrupted after host acceptance");
    expect(fake.launched).toHaveLength(2);
    store = new Store(dir());
    await store.load();
    const restarted = connect();
    await restarted.recover();
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched.map(({ agent }) => agent)).toEqual(["omp", "claude", "codex"]);
    expect(seen).toEqual(["omp:fast", "claude:sonnet"]);
    await emit(hit());
    expect((await items.get(id))!.flow!.replacement).toBeUndefined();
  });

  it.each([["idle", false], ["gone", false], ["idle", true], ["gone", true]] as const)("proves a chat lead is %s from a scoped host response after restart (owner Retry: %s)", async (state, retry) => {
    let agents: { sessionId: string; state: string }[] | undefined;
    const call = vi.fn(async (_method: string, _args?: unknown) => {
      if (!agents) throw new Error("host unavailable");
      return { agents };
    });
    fake = new FakeOrca({ ...worker, api: { major: 1, minor: 10 },
      host: { ...worker.host, call: call as OrcaWorker["host"]["call"] } });
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: retry ? "ask" : "switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { connect, emit, hit, original, ownerPorts } = await factory(settings, false, { chat: true });
    const sessionId = "host-session";
    await store.patchLead(original, { agentSessionId: sessionId });
    await emit(hit());
    store = new Store(dir());
    await store.load();
    fake.agents.clear();
    const restarted = connect();
    if (retry) {
      const { queue, context, ownerActions } = ownerPorts(restarted);
      const [card] = (await queue.read(context)).cards;
      const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision }, { name: "retry" });
      expect(await ownerActions.perform(command, owner("chat-retry"))).toMatchObject({ ok: true });
    }
    await restarted.tick();
    expect(fake.launched).toHaveLength(1);
    agents = state === "idle" ? [{ sessionId, state: "done" }] : [];
    await restarted.tick();
    expect(fake.launched).toHaveLength(state === "idle" ? 2 : 1);
    if (state === "gone") {
      agents = undefined;
      await restarted.tick();
      agents = [];
      await restarted.tick();
      expect(fake.launched).toHaveLength(1);
      await restarted.tick();
      expect(fake.launched).toHaveLength(2);
    }
    expect(call.mock.calls.filter(([method]) => method === "agents.list").every(([, args]) => JSON.stringify(args) === '{"workspaceId":"w"}')).toBe(true);
    expect(store.lead(original)?.endedAt).toBeTruthy();
  });

  it("does not start the replacement until the last working member finishes", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, original, run } = await factory(settings);
    const at = clock();
    await store.mutate(run!.id, (current) => upsertMember(current, { agentId: "builder", role: "writer", title: "Builder", task: "Write" }, at));
    fake.idle(original);
    const sent = fake.sent.length;
    await emit(hit());
    await advance(run!.id);
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    expect(fake.sent).toHaveLength(sent);
    await store.mutate(run!.id, (current) => finishMember(current, "builder", "completed", null, at));
    fake.agents.set("builder", { ...fake.agents.get(original)!, terminalId: "builder" });
    fake.busy("builder");
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    fake.idle("builder");
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
    expect(store.get(run!.id)?.endReason).toBe("replaced");
  });

  it.each([
    ["asked", false], ["exhausted", false], ["asked", true], ["exhausted", true],
  ] as const)("settles a fenced %s member whose done event was missed (reload: %s)", async (outcome, reload) => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, connect, emit, hit, original, run } = await factory(settings);
    const id = "term_builder";
    const runId = run!.id;
    const at = clock();
    const task = run!.tasks.find(({ role }) => role === "writer")!.id;
    fake.idle(original);
    const row = { ...fake.agents.get(original)!, terminalId: id, agent: "claude" as const, state: "working" as const };
    fake.agents.set(id, row);
    await store.mutate(runId, (current) => {
      const staffed = upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, at);
      return markMemberLimit(claimTask(staffed, id, task, at).run, memberHit(id), { outcome }, at);
    });
    const sent = fake.sent.length;
    await emit(hit());
    let active = engine;
    if (reload) {
      store = new Store(dir());
      await store.load();
      active = connect();
    }
    await active.tick();
    fake.agents.delete(id);
    vi.spyOn(fake, "probeState").mockResolvedValue(null);
    await active.tick();
    expect(fake.launched).toHaveLength(1);
    expect(store.get(runId)?.tasks.find(({ id }) => id === task)).toMatchObject({ state: "doing", owner: id });
    expect(fake.sent).toHaveLength(sent);

    fake.agents.set(id, row);
    fake.idle(id); // No status callback: recovery must use the observed idle endpoint.
    await active.tick();
    const settled = store.get(runId)!;
    expect(settled.members).toMatchObject([{ state: "failed", retired: true }]);
    expect(settled.tasks.find(({ id }) => id === task)).toMatchObject({ state: "todo", owner: null, returnedBy: id });
    await active.tick(); // The first launch pass after settlement.
    expect(fake.launched.map(({ agent, model }) => [agent, model])).toEqual([["omp", "fast"], ["claude", "sonnet"]]);
    await active.tick();
    expect(fake.launched).toHaveLength(2);
    expect(fake.sent).toHaveLength(sent);
    expect(store.get(runId)?.endReason).toBe("replaced");
  });

  it.each(["working", "blocked"] as const)("waits for a retired failed member that is still %s until the terminal is proven gone", async (live) => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, original, run } = await factory(settings);
    const at = clock();
    await store.mutate(run!.id, (current) => updateMember(
      upsertMember(current, { agentId: "builder", role: "writer", title: "Builder", task: "Write" }, at),
      "builder", { state: "failed", retired: true }, at));
    fake.idle(original);
    fake.agents.set("builder", { ...fake.agents.get(original)!, terminalId: "builder", state: live, at: Date.now() - 60_000 });
    await emit(hit());
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    // Orca may retain the last reported working state after the terminal disappears.
    fake.gone.add("builder");
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
  });

  it("moves past a member still recorded as working once its terminal is proven gone", async () => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, original, run } = await factory(settings);
    await store.mutate(run!.id, (current) => upsertMember(current, { agentId: "builder", role: "writer", title: "Builder", task: "Write" }, clock()));
    fake.idle(original);
    fake.gone.add("builder");
    await emit(hit());
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
  });

  it.each([
    ["lead", false], ["lead", true], ["member", false], ["member", true],
  ] as const)("does not replace a team on a stale %s handle (known local: %s)", async (endpoint, knownLocal) => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, items, id: itemId, original, run } = await factory(settings);
    const id = endpoint === "lead" ? original : "builder";
    const incarnationId = knownLocal ? "local-incarnation" : undefined;
    if (endpoint === "lead") {
      await store.patchLead(original, { incarnationId });
      fake.agents.delete(original);
      vi.spyOn(fake, "probeState").mockResolvedValue(null);
    } else {
      const at = clock();
      await store.setMember({ terminalId: id, leadTerminalId: original, role: "writer", agent: "claude",
        title: "Builder", createdAt: at, incarnationId });
      await store.mutate(run!.id, (current) => upsertMember(current,
        { agentId: id, role: "writer", title: "Builder", task: "Write" }, at));
      fake.idle(original);
    }
    const fakeAlive = fake.terminalAlive.bind(fake);
    vi.spyOn(fake, "terminalAlive").mockImplementation((terminalId) => terminalId === id
      ? OrcaAdapter.prototype.terminalAlive.call(fake, id) : fakeAlive(terminalId));
    let exited = false;
    const runCli = fake.runCli.bind(fake);
    vi.spyOn(fake, "runCli").mockImplementation(async (args) => {
      if (args?.[0] !== "terminal" || args[1] !== "show" || args[3] !== id) return runCli(args);
      if (exited) return { terminal: { status: "exited" } };
      throw Object.assign(new Error("terminal_handle_stale"), { code: "terminal_handle_stale" });
    });
    await emit(hit());
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    expect(store.get(run!.id)?.status).toBe("active");
    if (endpoint === "member" && knownLocal) {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
        await engine.tick();
        expect(fake.launched).toHaveLength(1);
        expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: {
          code: "out-of-credits", reason: "Builder did not stop within 10 minutes; the replacement did not start.",
        } } });
      } finally {
        vi.useRealTimers();
      }
      return;
    }
    exited = true;
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
  });

  it.each(["working", "missing output", "stale"] as const)("checks uncached terminal members after worker reload (%s)", async (response) => {
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { connect, emit, hit, original, run } = await factory(settings);
    const id = "builder";
    const at = clock();
    await store.mutate(run!.id, (current) => finishMember(
      upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, at),
      id, "completed", null, at));
    await emit(hit());
    store = new Store(dir());
    await store.load();
    fake.idle(original);
    const fakeAlive = fake.terminalAlive.bind(fake);
    vi.spyOn(fake, "terminalAlive").mockImplementation((terminalId) => terminalId === id
      ? OrcaAdapter.prototype.terminalAlive.call(fake, id) : fakeAlive(terminalId));
    let quiet = false;
    const runCli = fake.runCli.bind(fake);
    vi.spyOn(fake, "runCli").mockImplementation(async (args) => {
      if (args?.[0] !== "terminal" || args[1] !== "show" || args[3] !== id) return runCli(args);
      if (!quiet && response === "stale") throw Object.assign(new Error("terminal_handle_stale"), { code: "terminal_handle_stale" });
      return { terminal: { connected: true, writable: true,
        lastOutputAt: quiet ? Date.now() - 60_000 : response === "working" ? Date.now() : undefined } };
    });
    const restarted = connect();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await restarted.tick();
      expect(fake.launched).toHaveLength(1);
      quiet = true;
      vi.setSystemTime(Date.now() + 11_000);
      await restarted.tick();
      await restarted.tick();
      expect(fake.launched).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it.each(["working", "blocked"] as const)("waits for a closed run's chat member when scoped host says %s", async (busy) => {
    let memberState: "working" | "blocked" | "done" = busy;
    const call = vi.fn(async () => ({ agents: [{ sessionId: "member", state: memberState }] }));
    fake = new FakeOrca({ ...worker, api: { major: 1, minor: 10 },
      host: { ...worker.host, call: call as OrcaWorker["host"]["call"] } });
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { connect, emit, hit, original, run } = await factory(settings);
    const at = clock();
    const id = "structured-agent-session-member";
    // A closed run's stale assigned state no longer updates; exact host state must settle it.
    await store.mutate(run!.id, (current) => upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, at));
    await emit(hit());
    await store.mutate(run!.id, (current) => endRun(current, { endReason: "lead-gone", now: clock() }));
    store = new Store(dir());
    await store.load();
    fake.idle(original);
    const restarted = connect();
    await restarted.tick();
    expect(fake.launched).toHaveLength(1);
    memberState = "done";
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched).toHaveLength(2);
  });

  it("requires two consecutive scoped answers before treating a busy chat member as gone", async () => {
    let agents: { sessionId: string; state: string }[] | undefined;
    const call = vi.fn(async (_method: string, _args?: unknown) => {
      if (!agents) throw new Error("host unavailable");
      return { agents };
    });
    fake = new FakeOrca({ ...worker, api: { major: 1, minor: 10 },
      host: { ...worker.host, call: call as OrcaWorker["host"]["call"] } });
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, original, run } = await factory(settings);
    const id = "structured-agent-session-builder";
    await store.mutate(run!.id, (current) => upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, clock()));
    fake.idle(original);
    fake.agents.set(id, { ...fake.agents.get(original)!, terminalId: id, sessionId: "member-session", state: "blocked", at: Date.now() - 60_000 });
    await emit(hit());
    agents = [{ sessionId: "member-session", state: "blocked" }];
    await engine.tick();
    agents = [];
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    agents = undefined;
    await engine.tick();
    agents = [];
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
    expect(call.mock.calls.filter(([method]) => method === "agents.list").map(([, args]) => args)).toEqual(
      Array.from({ length: 5 }, () => ({ workspaceId: "w" })));
  });

  it.each(["scoped", "unscoped", "malformed"] as const)("recovers a finished chat member with only its saved handle (%s)", async (kind) => {
    const call = vi.fn(async (_method: string, _args?: unknown) => ({
      agents: [{ sessionId: "builder", state: "done" }],
    }));
    fake = new FakeOrca({ ...worker, api: { major: 1, minor: kind === "unscoped" ? 9 : 10 },
      host: { ...worker.host, call: call as OrcaWorker["host"]["call"] } });
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { connect, emit, hit, original, run } = await factory(settings);
    const id = `structured-agent-session-${kind === "malformed" ? "" : "builder"}`;
    const at = clock();
    await store.mutate(run!.id, (current) => finishMember(
      upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, at),
      id, "completed", null, at));
    await emit(hit());
    store = new Store(dir());
    await store.load();
    expect(fake.agents.has(id)).toBe(false);
    fake.idle(original);
    const restarted = connect();
    await restarted.tick();
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched).toHaveLength(kind === "scoped" ? 2 : 1);
    expect(call.mock.calls.filter(([method]) => method === "agents.list").map(([, args]) => args))
      .toEqual(kind === "scoped" ? [{ workspaceId: "w" }] : []);
  });

  it.each([false, true])("never infers disappearance from a mismatched handle suffix (observed ID saved: %s)", async (observed) => {
    let memberState = "working";
    const call = vi.fn(async (_method: string, _args?: unknown) => ({
      agents: [{ sessionId: "member-session", state: memberState }],
    }));
    fake = new FakeOrca({ ...worker, api: { major: 1, minor: 10 },
      host: { ...worker.host, call: call as OrcaWorker["host"]["call"] } });
    const settings = defaultFactorySettings();
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { connect, emit, hit, original, run } = await factory(settings);
    const id = "structured-agent-session-builder";
    const at = clock();
    await store.setMember({ terminalId: id, leadTerminalId: original, role: "writer", agent: "claude",
      title: "Builder", surface: "chat", createdAt: at });
    await store.mutate(run!.id, (current) => finishMember(
      upsertMember(current, { agentId: id, role: "writer", title: "Builder", task: "Write" }, at),
      id, "completed", null, at));
    if (observed) await onAgentStatus({ terminalId: id, state: "working", sessionId: "member-session" });
    await emit(hit());
    store = new Store(dir());
    await store.load();
    expect(store.member(id)?.agentSessionId).toBe(observed ? "member-session" : undefined);
    expect(fake.agents.has(id)).toBe(false);
    fake.idle(original);
    const restarted = connect();
    await restarted.tick();
    memberState = "blocked";
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched).toHaveLength(1);
    memberState = "done";
    await restarted.tick();
    expect(fake.launched).toHaveLength(observed ? 2 : 1);
  });

  it("cancels a member wait without sending its reset notice while a replacement starts", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { engine, emit, hit, original, run } = await factory(settings);
    const at = clock();
    const id = "term_waiting_member";
    await store.mutate(run!.id, (current) => markMemberLimit(
      finishMember(upsertMember(current, { agentId: id, role: "writer", title: "Writer", task: "" }, at), id, "completed", null, at),
      memberHit(id, at), { outcome: "waiting", until: at }, at));
    fake.idle(original);
    fake.agents.set(id, { ...fake.agents.get(original)!, terminalId: id, agent: "claude" });
    await emit(hit());
    expect(store.get(run!.id)?.limitWait).toEqual([]);
    expect(store.get(run!.id)?.members.find(({ agentId }) => agentId === id)?.limit).toBeUndefined();
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
    expect(fake.sent).not.toEqual(expect.arrayContaining([expect.objectContaining({ terminalId: id })]));
  });

  const owner = (operationId: string) => ({ projectId, operationId, principal: { type: "owner" as const, via: "panel" as const, osUser: "owner" } });

  it.each([
    ["hold", "retry"], ["hold", "take-over"], ["escalate", "retry"], ["escalate", "take-over"],
  ] as const)("parks team work for stuck fallback %s across reset and reload until owner %s", async (fallback, action) => {
    const settings = defaultFactorySettings();
    settings.decisions.stuck = { fallback };
    const { items, id, connect, emit, hit, engine, ownerPorts, original, run, limits } = await factory(settings);
    const runId = run!.id;
    const at = clock();
    const reset = new Date(Date.parse(at) - 1).toISOString();
    await store.setMember({ terminalId: "writer", leadTerminalId: original, role: "writer", title: "Writer", agent: "claude", createdAt: at });
    const seeded = await store.mutate(runId, (current) => addTasks(
      upsertMember(current, { agentId: "writer", role: "writer", title: "Writer", task: "Write" }, at),
      [{ title: "Still needs an owner", role: "writer" }], "lead", at).run);
    const queued = seeded.tasks.at(-1)!.id;
    const running = seeded.tasks.find((task) => task.id !== queued && task.role === "writer")!.id;
    fake.idle(original);
    fake.agents.set("writer", { ...fake.agents.get(original)!, terminalId: "writer" });
    expect(await shim("writer", "task", { action: "claim", id: running })).toMatchObject({ isError: false });
    fake.busy("writer");
    await store.mutate(runId, (current) => markMemberLimit(current, memberHit("writer", reset), { outcome: "waiting", until: reset }, at));
    limits.set("omp:fast", { since: at, resetsAt: reset });
    const sent = fake.sent.length;
    await emit(hit(reset));
    expect(store.get(runId)).toMatchObject({ restarting: true, limitWait: [] });
    expect(store.get(runId)?.members.find(({ agentId }) => agentId === "writer")?.limit).toBeUndefined();
    await advance(runId);
    await engine.tick();
    expect(fake.sent).toHaveLength(sent);
    expect(await shim("writer", "task", { action: "claim", id: queued })).toMatchObject({ isError: true, text: expect.stringContaining("run is parked") });
    expect(await shim("writer", "task", { action: "done", id: running, result: "Finished the existing work" })).toMatchObject({ isError: false });
    expect(await shim("writer", "post", { kind: "question", text: "Lead notice", to: ["lead"] })).toMatchObject({ isError: false });
    fake.idle("writer");
    await onAgentStatus({ terminalId: "writer", state: "done" });
    expect(fake.sent).toHaveLength(sent);
    limits.clear();
    // For Retry, simulate crashing after the card write but before the run fence reaches disk.
    if (action === "retry") await store.mutate(runId, (current) => ({ ...current, restarting: false }));
    store = new Store(dir());
    await store.load();
    const restarted = connect();
    await restarted.recover();
    expect(await shim("writer", "task", { action: "claim", id: queued })).toMatchObject({ isError: true, text: expect.stringContaining("run is parked") });
    fake.idle("writer");
    await restarted.tick();
    await advance(runId);
    expect(fake.sent).toHaveLength(sent);
    expect((await items.get(id))?.flow?.awaiting?.code).toBe(fallback === "hold" ? "decision-held" : "out-of-credits");
    expect(store.get(runId)?.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: running, state: "done" }),
      expect.objectContaining({ id: queued, state: "todo", owner: null }),
    ]));
    const { queue, context, ownerActions } = ownerPorts(restarted);
    const [card] = (await queue.read(context)).cards;
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision }, { name: action });
    expect(await ownerActions.perform(command, owner(`release-held-${action}`))).toMatchObject({ ok: true });
    if (action === "retry") {
      // Finishing a task doesn't prove that the Claude member's current turn has stopped.
      await restarted.tick();
      expect(fake.launched).toHaveLength(1);
      fake.gone.add("writer");
    }
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched).toHaveLength(action === "retry" ? 2 : 1);
    expect(store.get(runId)).toMatchObject({ status: "closed", endReason: action === "retry" ? "replaced" : "taken-over" });
    if (action === "take-over") expect(store.get(runId)?.restarting).toBeFalsy();
  });

  it.each(["active", "closed", "agent-off"] as const)("retries a Build behind its used Plan grant when the prior run is %s", async (previous) => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: previous === "agent-off" ? "switch" : "ask", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { items, id, emit, hit, engine, ownerPorts, original, run, approvals } = await factory(settings, true, { plan: true });
    const tries = (await items.get(id))!.flow!.tries;
    fake.idle(original);
    if (previous === "closed") await store.mutate(run!.id, (current) => endRun(current, { endReason: "lead-closed", now: clock() }));
    // A hit before the next kickoff sees a lead, not an active run.
    await emit(previous === "closed" ? { ...hit(), runId: null } : hit());
    if (previous === "agent-off") {
      settings.agents.claude = { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] };
      await engine.tick();
      expect((await items.get(id))!.flow!.awaiting?.code).toBe("agent-off");
      expect(fake.launched).toHaveLength(1);
      settings.agents.claude.on = true;
    }
    const { queue, context, ownerActions } = ownerPorts();
    const [card] = (await queue.read(context)).cards;
    expect(card?.kind).toBe("escalation");
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision },
      { name: "retry", model: "claude:sonnet" });
    expect(await ownerActions.perform(command, owner("build-retry"))).toMatchObject({ ok: true });
    const pending = (await items.get(id))!.flow!.replacement!;
    expect(pending).toMatchObject({ origin: "owner-retry", predecessorRunId: run!.id, to: { agent: "claude", model: "sonnet" } });
    await engine.tick();
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
    expect(await shim(fake.launched[1]!.terminalId, "kickoff", {})).toMatchObject({ isError: false });
    expect(await shim(fake.launched[1]!.terminalId, "kickoff", {})).toMatchObject({ isError: true });
    expect(store.allRuns().filter(({ status }) => status === "active").map(({ id }) => id)).toEqual([pending.successorRunId]);
    expect((await approvals.readApprovalRecords()).map(({ status }) => status)).toEqual(["used"]);
    expect((await items.get(id))!.flow!.tries).toEqual(tries);
    const { api } = factoryApi();
    const successor = store.get(pending.successorRunId)!;
    expect(await api.runDetail({ runId: successor.id })).toMatchObject({ restart: successor.restart });
    expect((await api.leadRuns({ terminalId: successor.leadAgentId }))).toEqual(expect.arrayContaining([expect.objectContaining({ restart: successor.restart })]));
  });

  it.each([
    ["escalation", "retry"], ["held", "retry"],
    ["escalation", "take-over"], ["held", "take-over"],
    ["escalation", "different visit"], ["held", "different visit"], ["held", "unverified"],
  ] as const)("handles an ended lead on a %s card: %s", async (kind, action) => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "ask", waitMaxMinutes: 30 };
    settings.decisions.stuck = { fallback: kind === "held" ? "hold" : "escalate" };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { items, id, connect, emit, hit, ownerPorts, original, run, approvals } = await factory(settings, true, { plan: true });
    const runId = run!.id;
    const memberId = "builder";
    if (action === "retry") {
      const at = clock();
      await store.mutate(runId, (current) => finishMember(
        upsertMember(current, { agentId: memberId, role: "writer", title: "Builder", task: "Write" }, at),
        memberId, "completed", null, at));
    }
    await emit(hit());
    await store.patchLead(original, { endedAt: clock() });
    // A predecessor may already have been closed by an older worker without the fence.
    await store.mutate(runId, (current) => endRun(current, { endReason: "lead-gone", now: clock() }));
    expect(store.get(runId)?.status).toBe("closed");

    if (action === "different visit") {
      await items.withFlowLock(async (save) => {
        const { item, revision } = (await items.routeSnapshot(id))!;
        await save(id, { ...item.flow!, visit: "another-visit" }, item.status, clock(), { expectedRevision: revision });
      });
    } else if (action === "unverified") {
      const binding = store.lead(original)!.factory!;
      await store.patchLead(original, { factory: { ...binding, briefDigest: "forged" } });
    }
    if (action === "retry") {
      if (kind === "held") fake.busy(original);
      else fake.gone.add(original);
      fake.agents.set(memberId, { ...fake.agents.get(original)!, terminalId: memberId,
        state: kind === "held" ? "blocked" : "working" });
    }
    store = new Store(dir());
    await store.load();
    const restarted = connect();
    const { queue, context, ownerActions } = ownerPorts(restarted);
    const [card] = (await queue.read(context)).cards;
    const unverified = action === "different visit" || action === "unverified";
    expect(card).toMatchObject({ kind, retryModel: unverified ? null : "claude:sonnet" });
    const selector = { cardId: card!.id, revision: card!.revision };
    if (action === "different visit" || action === "unverified") {
      expect(card!.actions).toContainEqual(expect.objectContaining({ name: "retry", enabled: false }));
      const command = prepareOwnerAction(await queue.resolve(context, card!.id), selector, { name: "take-over" });
      expect(await ownerActions.perform(command, owner("take-over-other-visit"))).toMatchObject({ ok: true });
      expect((await items.get(id))?.flow?.takenOver?.cleanup).toMatchObject({ leadId: null, terminals: [] });
      expect(fake.gone.has(original)).toBe(false);
      expect(fake.launched).toHaveLength(1);
      return;
    }
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), selector, { name: action });
    expect(await ownerActions.perform(command, owner(`ended-lead-${action}`))).toMatchObject({ ok: true });
    if (action === "take-over") {
      expect((await items.get(id))?.flow?.takenOver?.cleanup).toMatchObject({ leadId: original, runId });
      expect(fake.gone.has(original)).toBe(true);
      expect(fake.launched).toHaveLength(1);
      return;
    }
    const pending = (await items.get(id))?.flow?.replacement;
    expect(pending).toMatchObject({ predecessorLeadId: original, predecessorRunId: runId });
    await restarted.tick();
    expect(fake.launched).toHaveLength(1);
    fake.idle(memberId);
    if (kind === "held") {
      await restarted.tick();
      expect(fake.launched).toHaveLength(1);
      fake.idle(original);
    }
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched).toHaveLength(2);
    expect(fake.gone.has(original)).toBe(true);
    expect(await shim(fake.launched[1]!.terminalId, "kickoff", {})).toMatchObject({ isError: false });
    expect(store.activeRuns().map(({ id }) => id)).toEqual([pending!.successorRunId]);
    expect((await approvals.readApprovalRecords()).map(({ status }) => status)).toEqual(["used"]);
  });

  it("enables Retry on the verified held lead's original model after reset with no fallback chain", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "ask", waitMaxMinutes: 30 };
    settings.decisions.stuck = { fallback: "hold" };
    const { emit, hit, ownerPorts, original, limits, engine } = await factory(settings);
    fake.idle(original);
    const reset = new Date(Date.now() + 30 * 60_000).toISOString();
    limits.set("omp:fast", { since: clock(), resetsAt: reset });
    await emit(hit(reset));
    const { queue, context, ownerActions } = ownerPorts();
    expect((await queue.read(context)).cards).toMatchObject([{ kind: "held", retryModel: null, actions: [{ name: "take-over", enabled: true }],
      summary: expect.stringMatching(/Your rule is Ask me\. No model in the chain is free\. Earliest reset \d\d:\d\d\.$/) }]);
    const [blocked] = (await queue.read(context)).cards;
    const blockedRef = { cardId: blocked!.id, revision: blocked!.revision };
    const source = await queue.resolve(context, blocked!.id);
    expect(() => prepareOwnerAction(source, blockedRef, { name: "retry" })).toThrow("not available");
    // The CLI may still name another model; the gate checks it.
    expect(prepareOwnerAction(source, blockedRef, { name: "retry", model: "claude:sonnet" })).toMatchObject({ name: "retry", model: "claude:sonnet" });
    limits.clear();
    const [card] = (await queue.read(context)).cards;
    expect(card).toMatchObject({ kind: "held", retryModel: "omp:fast", actions: [
      { name: "retry", enabled: true }, { name: "take-over", enabled: true },
    ] });
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision }, { name: "retry" });
    expect(await ownerActions.perform(command, owner("held-retry-after-reset"))).toMatchObject({ ok: true });
    await engine.tick();
    expect(fake.launched.map(({ agent, model }) => [agent, model])).toEqual([["omp", "fast"], ["omp", "fast"]]);
  });

  it("releases a held no-run lead once on the selected model after Pause and a worker restart", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "ask", waitMaxMinutes: 30 };
    settings.decisions.stuck = { fallback: "hold" };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { items, id, emit, hit, engine, ownerPorts, original, state, connect, limits } = await factory(settings, false);
    fake.idle(original);
    await emit(hit());
    const { queue, context, ownerActions } = ownerPorts();
    const [card] = (await queue.read(context)).cards;
    expect(card).toMatchObject({ kind: "held", retryModel: "claude:sonnet" });
    expect((await items.routeSnapshot(id))?.launch).toBeUndefined();
    const tries = (await items.get(id))!.flow!.tries;
    limits.set("claude:sonnet", { since: clock(), resetsAt: null });
    const blocked = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision }, { name: "retry", model: "claude:sonnet" });
    expect(await ownerActions.perform(blocked, owner("held-limited-retry"))).toMatchObject({ ok: false, message: expect.stringContaining("is limited now") });
    expect(fake.launched).toHaveLength(1);
    expect((await items.get(id))?.flow?.awaiting?.code).toBe("decision-held");
    limits.clear();
    await state.setPaused(projectId, true, clock());
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision }, { name: "retry" });
    expect(await ownerActions.perform(command, owner("held-retry"))).toMatchObject({ ok: true });
    expect(await items.get(id)).toMatchObject({ flow: { retry: { startBypass: false, model: { agent: "claude" },
      replacement: { predecessorLeadId: original, predecessorRunId: null } }, pendingEffect: null } });
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    store = new Store(dir());
    await store.load();
    const restarted = connect();
    await restarted.resume(projectId, (await state.prepareResumeId(projectId, "resume"))!);
    await restarted.tick();
    await restarted.tick();
    expect(fake.launched.map(({ agent }) => agent)).toEqual(["omp", "claude"]);
    expect((await items.get(id))?.flow?.tries).toEqual(tries);
    expect(store.lead(original)?.endedAt).toBeTruthy();
    expect(await shim(original, "kickoff", {})).toMatchObject({ isError: true });
  });

  it.each(["disallowed", "limited", "already accepted"] as const)("checks a paused Retry for current eligibility only before a fresh launch (%s)", async (change) => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "ask", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    settings.agents.claude = { on: true, models: ["sonnet", "haiku"], defaultEffort: null, atOnce: null, limitPhrases: [] };
    const accepted = change === "already accepted";
    const { items, id, log, emit, hit, engine, ownerPorts, original, run, state, connect, limits } = await factory(settings, true, {
      afterStart: async () => {
        if (accepted && fake.launched.length > 1) throw new Error("Worker interrupted after host acceptance");
      },
    });
    fake.idle(original);
    await emit(hit());
    const { queue, context, ownerActions } = ownerPorts();
    const [card] = (await queue.read(context)).cards;
    const command = prepareOwnerAction(await queue.resolve(context, card!.id), { cardId: card!.id, revision: card!.revision },
      { name: "retry", model: "claude:sonnet" });
    await state.setPaused(projectId, true, clock());
    expect(await ownerActions.perform(command, owner("recheck-retry"))).toMatchObject({ ok: true });
    const pending = (await items.get(id))!.flow!.retry!.replacement!;
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    if (accepted) {
      await engine.resume(projectId, (await state.prepareResumeId(projectId, "first-resume"))!);
      await expect(engine.tick()).rejects.toThrow("Worker interrupted after host acceptance");
      expect(fake.launched).toHaveLength(2);
      expect((await items.routeSnapshot(id))?.launch).toMatchObject({ successorRunId: pending.successorRunId });
      expect((await items.routeSnapshot(id))?.launch?.receipt).toBeUndefined();
      expect(store.get(run!.id)?.status).toBe("active");
    }
    if (change === "disallowed") settings.agents.claude.models = ["haiku"];
    else limits.set("claude:sonnet", { since: clock(), resetsAt: null });
    store = new Store(dir());
    await store.load();
    const restarted = connect();
    if (!accepted) await restarted.resume(projectId, (await state.prepareResumeId(projectId, "resume"))!);
    await restarted.tick();
    await restarted.tick();
    const events = (await log.list({ itemId: id })).events.filter(({ action }) => action === "stage-restarted");
    if (accepted) {
      expect(fake.launched).toHaveLength(2);
      expect(store.get(run!.id)).toMatchObject({ status: "closed", supersededBy: pending.successorRunId });
      expect((await items.routeSnapshot(id))?.launch?.receipt?.kind).toBe("stage");
      expect(await shim(fake.launched[1]!.terminalId, "kickoff", {})).toMatchObject({ isError: false });
      expect(events).toHaveLength(1);
    } else {
      expect(fake.launched).toHaveLength(1);
      expect(store.get(run!.id)).toMatchObject({ status: "active", restarting: true });
      expect(await items.get(id)).toMatchObject({ status: "escalated", flow: { replacement: { state: "failed" },
        awaiting: { code: "out-of-credits", reason: change === "disallowed" ? "claude:sonnet is not allowed in this project." : "claude:sonnet is limited now." } } });
      expect(events).toHaveLength(0);
    }
  });

  it("fences an OMP lead limited before kickoff while it is blocked", async () => {
    const settings = defaultFactorySettings();
    settings.onLimit = { policy: "wait-or-switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "omp:fast": ["claude:sonnet"] };
    const { items, id, emit, hit, original, engine } = await factory(settings, false);
    fake.agents.get(original)!.state = "blocked";
    await emit(hit(new Date(Date.now() + 60_000).toISOString()));
    expect((await items.get(id))!.flow!.replacement?.predecessorRunId).toBeNull();
    expect(await shim(original, "kickoff", {})).toMatchObject({ isError: true });
    await engine.tick();
    expect(fake.launched).toHaveLength(1);
    fake.idle(original);
    await engine.tick();
    expect(fake.launched).toHaveLength(2);
    expect(await shim(original, "kickoff", {})).toMatchObject({ isError: true });
  });
});

describe("member limit fallback", () => {
  let settings: FactorySettings;
  let events: AppendFactoryEventInput[];
  let limited: Set<string>;
  let strategy: "replace" | "lead-reassign";
  let shutdown: boolean;
  let badSettings: string | null;
  let skillsSnapshot: (() => SkillsScan) | undefined;

  function connect() {
    initCollaboration(fake, store, async (session) => ({ team: session.team, source: "the test team" }),
      "/plugins/conductor/bin/agent-team", undefined, undefined, {
        settings: async () => badSettings ? { ok: false, message: badSettings } : { ok: true, settings },
        isLimited: (agent, model) => limited.has(`${agent}:${model ?? "default"}`)
          ? { since: new Date().toISOString(), resetsAt: null } : null,
        appendEvent: (event) => { events.push(linkSwapEvent(store, event)); },
        strategy, shutdown,
      }, skillsSnapshot);
  }

  beforeEach(() => {
    settings = defaultFactorySettings();
    settings.onLimit = { policy: "switch", waitMaxMinutes: 30 };
    settings.fallbacks = { "claude:haiku": ["codex:gpt-5.5"] };
    limited = new Set();
    events = [];
    strategy = "replace";
    shutdown = false;
    badSettings = null;
    skillsSnapshot = undefined;
    connect();
  });

  async function start({ chat = false, omp = false, formed = false, roleName = "writer", projectId, skills }: {
    chat?: boolean; omp?: boolean; formed?: boolean; roleName?: string; projectId?: string; skills?: string[];
  } = {}) {
    const session = { ...lead("team"), projectId: projectId ?? null };
    if (formed) session.team = pooled("team");
    if (roleName !== "writer" || chat || omp || skills) {
      session.team.roles = session.team.roles.map((role) => role.name === "writer"
        ? { ...role, name: roleName, ...(chat && { surface: "chat" as const }), ...(omp && { agent: "omp", model: "fast" }), ...(skills && { skills: { mode: "add" as const, names: skills } }) } : role);
    }
    await store.setLead(session);
    fake.agents.set("lead1", { terminalId: "lead1", title: null, agent: "claude", state: "done", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    if (chat) {
      const launch = fake.launch.bind(fake);
      vi.spyOn(fake, "launch").mockImplementation(async (input) => {
        const started = await launch(input);
        if (input.surface !== "chat") return started;
        const id = `structured-agent-session-${started.terminalId}`;
        const row = fake.agents.get(started.terminalId)!;
        fake.agents.delete(started.terminalId);
        fake.agents.set(id, { ...row, terminalId: id });
        fake.launched.at(-1)!.terminalId = id;
        return { ...started, terminalId: id };
      });
    }
    const brief = await shim("lead1", "brief", {
      brief: { title: "Notes", goal: "Write notes", requirements: ["Write"], acceptance: ["Done"] },
      tasks: [{ title: "Write notes", role: roleName, files: ["notes/todo.txt"], ...(formed && { candidate: "fast" }) }],
    });
    expect(brief.isError).toBe(false);
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    expect((await shim("lead1", "kickoff", { userConfirmation: "confirmed" })).isError).toBe(false);
    const run = store.leadRun("lead1", true)!;
    const member = fake.launched.find((entry) => entry.prompt.includes(`You are "${roleName}"`))!.terminalId;
    expect((await shim(member, "task", { action: "claim" })).isError).toBe(false);
    fake.idle("lead1");
    return { runId: run.id, member };
  }

  function hit(runId: string | null, member: string, overrides: Partial<limitsModule.LimitHit> = {}): limitsModule.LimitHit {
    const now = new Date().toISOString();
    return { key: "claude:haiku", agent: "claude", model: "haiku", sessionId: member,
      role: "member", runId, memberRole: "writer", projectId: null, workspaceId: "w",
      source: "screen", scope: "model", matcherId: null, quote: null, since: now,
      resetsAt: null, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), firstForKey: true, ...overrides };
  }

  async function restart() {
    store = new Store(join(root, ".data"));
    await store.load();
    connect();
  }

  it.each(["unreadable", "off", "rules", "stale-target"] as const)("handles member limits without applying Jev when %s", async state => {
    const { runId, member } = await start({ projectId: "test-project" });
    const { ask, record } = enableStuck(settings, new WorkItems(store.dir), "switch:1", async () => {
      if (state === "unreadable") throw new Error("Cannot read factory settings");
      return { settings, root };
    });
    if (state === "unreadable") badSettings = "Cannot read factory settings";
    if (state === "off") settings.jev!.enabled = false;
    if (state === "rules") settings.jev!.model = "rules";
    if (state === "stale-target") ask.mockImplementationOnce(async () => {
      limited.add("codex:gpt-5.5");
      return { kind: "answer", score: 0.9, choice: "switch:1" };
    });
    await onMemberLimit(runId, hit(runId, member));
    expect(ask).toHaveBeenCalledTimes(state === "stale-target" ? 1 : 0);
    expect(record).not.toHaveBeenCalled();
    const run = store.get(runId)!;
    const [swap] = run.swaps ?? [];
    expect(swap).toMatchObject({ fromAgentId: member, outcome: state === "unreadable" ? "exhausted" : "asked" });
    expect(swap).not.toHaveProperty("decisionId");
    expect(run.posts.some(post => post.text.includes("Escalated to the owner"))).toBe(state === "stale-target");
  });

  it.each(["available", "limited", "removed"])("revalidates only Jev's second target after restart: %s", async state => {
    const { runId, member } = await start({ projectId: "test-project" });
    const lead = store.lead("lead1")!;
    await store.setLead({ ...lead, team: { ...lead.team, roles: lead.team.roles.map(role => role.name === "writer"
      ? { ...role, fallback: { agent: "omp", model: "fast" } } : role) } });
    settings.agents.codex = { on: true, models: ["gpt-5.5"], defaultEffort: "high", atOnce: null, limitPhrases: [] };
    const { ask } = enableStuck(settings, new WorkItems(store.dir), "switch:2");
    await onMemberLimit(runId, hit(runId, member));
    expect(ask).toHaveBeenCalledOnce();
    const swap = store.get(runId)!.swaps![0];
    expect(swap).toMatchObject({ outcome: "stopping", from: { selectedFallback: "codex:gpt-5.5" }, decisionId: expect.stringMatching(/^stuck:/) });
    await restart();
    if (state === "limited") limited.add("codex:gpt-5.5");
    if (state === "removed") settings.fallbacks = {};
    fake.idle(member);
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    if (state !== "available") {
      expect(fake.launched).toHaveLength(1);
      expect(store.get(runId)!.swaps![0]).toMatchObject({ outcome: "exhausted", to: null });
      return;
    }
    expect(fake.launched[1]).toMatchObject({ agent: "codex", model: "gpt-5.5", effort: "high" });
    expect(events).toMatchObject([{ action: "member-swapped", data: { decisionId: swap.decisionId, to: "codex:gpt-5.5" } }]);
    const next = fake.launched[1].terminalId;
    settings.onLimit.policy = "switch";
    await onMemberLimit(runId, hit(runId, next, { key: "codex:gpt-5.5", agent: "codex", model: "gpt-5.5" }));
    fake.idle(next);
    await reconcileMemberLimits();
    expect(fake.launched[2]).toMatchObject({ agent: "omp", model: "fast" });
    expect(events.at(-1)?.data).not.toHaveProperty("decisionId");
  });

  it.each(["removed", "off", "reuse", "launch", "chat-retry"])("rechecks a committed Jev swap before delivery: %s", async path => {
    const { runId, member } = await start({ projectId: "test-project", chat: path === "chat-retry" });
    const lead = store.lead("lead1")!;
    await store.setLead({ ...lead, team: { ...lead.team, roles: lead.team.roles.map(role => role.name === "writer"
      ? { ...role, fallback: { agent: "omp", model: "fast" } } : role) } });
    enableStuck(settings, new WorkItems(store.dir), "switch:2");
    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await store.mutate(runId, run => swapMember(run, member, {
      outcome: "swapped", to: { agent: "codex", model: "gpt-5.5", effort: null },
    }, new Date().toISOString()));
    await restart();
    expect(store.get(runId)?.swaps).toMatchObject([{ outcome: "swapped", toAgentId: null, from: { selectedFallback: "codex:gpt-5.5" } }]);
    if (path === "removed") settings.fallbacks = {};
    if (path === "off") settings.agents.codex = { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] };
    if (path === "reuse") {
      await store.setMember({ terminalId: "idle-compatible", leadTerminalId: "lead1", role: "writer", title: "prior",
        agent: "codex", model: "gpt-5.5", createdAt: new Date().toISOString() });
      fake.agents.set("idle-compatible", { ...fake.agents.get(member)!, terminalId: "idle-compatible", agent: "codex" });
      const idle = fake.isIdle.bind(fake);
      vi.spyOn(fake, "isIdle").mockImplementation(id => {
        if (id === "idle-compatible") settings.fallbacks = {};
        return idle(id);
      });
    }
    if (path === "launch") {
      const admit = store.admitAgentEffect.bind(store);
      vi.spyOn(store, "admitAgentEffect").mockImplementation(async (run, effect) => {
        const admitted = await admit(run, effect);
        if (effect.kind === "launch") settings.fallbacks = {};
        return admitted;
      });
    }
    if (path === "chat-retry") {
      vi.spyOn(fake, "launch").mockImplementationOnce(async input => {
        expect(input.surface).toBe("chat");
        settings.fallbacks = {};
        throw new LaunchRefused("chat", "This host cannot start a chat.");
      });
    }
    await reconcileMemberLimits();
    if (path !== "off") expect(settings.fallbacks).toEqual({});
    expect(fake.launched).toHaveLength(1);
    expect(fake.sent.some(entry => entry.terminalId === "idle-compatible")).toBe(false);
    expect(store.get(runId)?.swaps).toMatchObject([{ outcome: "swapped", toAgentId: null }]);
    expect(store.get(runId)?.pendingAgentEffects ?? []).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each(["replace", "lead-reassign"] as const)("fences claimed work until idle and settles once with %s after restart", async (choice) => {
    const during = new Date(2026, 11, 10, 23);
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(during);
    settings.quietHours = { enabled: true, from: "22:00", to: "07:00" };
    expect((await quietNow({ quietHours: settings.quietHours }, "test-project", new Date())).active).toBe(true);
    strategy = choice;
    connect();
    const { runId, member } = await start({ roleName: "ui", projectId: "test-project" });
    const before = store.get(runId)!;
    expect(before.claims).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: member, path: "notes/todo.txt" })]));
    await onMemberLimit(runId, hit(runId, member));
    await onMemberLimit(runId, hit(runId, member));
    expect(store.get(runId)).toMatchObject({ tasks: [{ id: "T1", state: "doing", owner: member }],
      members: [{ agentId: member, retired: true, limit: { outcome: "stopping" } }],
      swaps: [{ outcome: "stopping", fromAgentId: member }] });
    expect(store.get(runId)!.claims).toEqual(before.claims);
    expect(fake.launched).toHaveLength(1);
    await restart();
    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    const after = store.get(runId)!;
    expect(after.claims.some((claim) => claim.agentId === member)).toBe(false);
    expect(after.swaps).toHaveLength(1);
    expect(after.swaps![0]).toMatchObject({ outcome: choice === "replace" ? "swapped" : "lead-reassign" });
    if (choice === "replace") {
      expect(fake.launched).toHaveLength(2);
      expect(fake.launched[1]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
      expect(after.roleRuntime?.ui).toMatchObject({ agent: "codex", model: "gpt-5.5" });
      expect(after.swaps![0]!.toAgentId).toBe(fake.launched[1]!.terminalId);
      const successor = fake.launched[1]!.terminalId;
      expect(after.members).toEqual(expect.arrayContaining([
        expect.objectContaining({ agentId: member, replacedBy: successor }),
        expect.objectContaining({ agentId: successor, title: "ui 2", replaces: member }),
      ]));
      await store.mutate(runId, (run) => ({
        ...run, members: run.members.map((entry) => entry.agentId === successor
          ? { ...entry, dispatchedAt: new Date(Date.now() - 20_000).toISOString() } : entry),
      }));
      await onAgentStatus({ terminalId: successor, state: "working" });
      fake.idle(successor);
      await onAgentStatus({ terminalId: successor, state: "done", mainAgent: { outcome: "success" } });
      expect(fake.sent).toContainEqual({ terminalId: successor, text: expect.stringContaining("Write notes") });
      expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "doing", owner: successor });
    } else {
      expect(fake.launched).toHaveLength(1);
      expect(after.tasks[0]).toMatchObject({ state: "todo", owner: null, returnedBy: member });
      expect(after.posts.some((post) => /limit/i.test(post.text))).toBe(true);
    }
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "conductor", action: "member-swapped", projectId: "test-project", runId,
      data: { role: "ui", from: "claude:haiku", fromAgentId: member, to: choice === "replace" ? "codex:gpt-5.5" : null,
        cause: "limit", toAgentId: after.swaps![0].toAgentId, taskIds: "T1", strategy: choice } });
  });

  it("records fixed-role skills on dispatch and recomputes missing skills for a limit replacement", async () => {
    const scan: SkillsScan = {
      scannedAt: "2026-12-10T12:00:00.000Z", scanning: false, cli: "ok",
      agents: { claude: { skills: "ok", mcp: "ok" }, codex: { skills: "ok", mcp: "ok" } },
      entries: [
        { name: "shared", kind: "skill", source: "test", agents: ["claude", "codex"] },
        { name: "claude-only", kind: "skill", source: "test", agents: ["claude"] },
        { name: "codex-only", kind: "skill", source: "test", agents: ["codex"] },
      ],
      sharedSkillNames: [],
    };
    skillsSnapshot = () => scan;
    connect();
    const skills = ["shared", "claude-only", "codex-only", "missing"];
    const { runId, member } = await start({ skills });
    const first = { agentId: member, skills, skillsMissing: ["codex-only", "missing"] };
    expect(store.get(runId)!.members).toEqual([expect.objectContaining(first)]);
    const { api } = factoryApi();
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([
      expect.objectContaining({ members: [expect.objectContaining(first)] }),
    ]);
    expect(await api.runDetail({ runId })).toMatchObject({ members: [first] });

    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await reconcileMemberLimits();
    const successor = fake.launched[1]!.terminalId;
    const replacement = { agentId: successor, skills, skillsMissing: ["claude-only", "missing"] };
    expect(fake.launched[1]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect(store.get(runId)!.members).toEqual([
      expect.objectContaining(first), expect.objectContaining(replacement),
    ]);
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([
      expect.objectContaining({ members: [expect.objectContaining(first), expect.objectContaining(replacement)] }),
    ]);
    expect(await api.runDetail({ runId })).toMatchObject({ members: [first, replacement] });
  });

  it("completes a fenced terminal swap after restart when the old terminal is gone", async () => {
    const { runId, member } = await start();
    await onMemberLimit(runId, hit(runId, member));
    fake.agents.delete(member);
    fake.gone.add(member);
    await restart();
    const close = vi.spyOn(fake, "closeTerminal");
    await reconcileMemberLimits();
    expect(close).not.toHaveBeenCalled();
    expect(store.get(runId)).toMatchObject({ swaps: [{ outcome: "swapped", fromAgentId: member, toAgentId: fake.launched[1].terminalId }] });
    expect(store.get(runId)!.claims.some((claim) => claim.agentId === member)).toBe(false);
  });

  it("uses an explicitly enabled shutdown gate but never releases work on failed shutdown", async () => {
    shutdown = true;
    connect();
    const { runId, member } = await start();
    const close = vi.spyOn(fake, "closeTerminal").mockRejectedValueOnce(new Error("Orca refused close")).mockResolvedValue(undefined);
    await onMemberLimit(runId, hit(runId, member));
    await reconcileMemberLimits();
    expect(store.get(runId)).toMatchObject({ tasks: [{ state: "doing", owner: member }], swaps: [{ outcome: "stopping" }] });
    await reconcileMemberLimits();
    expect(close).toHaveBeenCalledTimes(2);
    expect(store.get(runId)!.swaps?.[0]).toMatchObject({ outcome: "swapped", toAgentId: fake.launched[1].terminalId });
  });

  it.each(["lead-reassign", "asked", "exhausted", "swapped"] as const)(
    "releases returned work and the override when the lead moves its formed role after %s", async (outcome) => {
      if (outcome === "lead-reassign") strategy = "lead-reassign";
      if (outcome === "asked") settings.onLimit.policy = "ask";
      if (outcome === "exhausted") settings.fallbacks = {};
      connect();
      const { runId, member } = await start({ formed: true });
      const working = fake.noteWorking.bind(fake);
      vi.spyOn(fake, "noteWorking").mockImplementation((id) => { if (id !== "lead1") working(id); });
      if (outcome === "swapped") vi.spyOn(fake, "launch").mockRejectedValueOnce(new LaunchRefused("not-started", "wait for the lead"));
      await onMemberLimit(runId, hit(runId, member));
      fake.idle(member);
      await reconcileMemberLimits();
      expect(store.get(runId)!.members[0].limit?.outcome).toBe(outcome);
      if (outcome !== "swapped") {
        expect(fake.launched).toHaveLength(1);
        expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "todo", returnedBy: member, returnedHow: "stopped" });
        expect(store.get(runId)!.posts.some((post) => post.text.includes("move the role to another model"))).toBe(true);
      }
      expect(await shim("lead1", "role", { name: "writer", candidate: "gpt-5.5" })).toMatchObject({ isError: false });
      expect(store.get(runId)!.roleRuntime?.writer).toBeUndefined();
      if (outcome !== "swapped") expect(store.get(runId)!.tasks[0]).toMatchObject({ returnedBy: null, returnedHow: null });
      expect(fake.launched.at(-1)).toMatchObject({ agent: "codex", model: "gpt-5.5" });
      expect(fake.launched).toHaveLength(2);
    },
  );

  it("moves an idle fallback member back to the formed role's original candidate only when explicitly selected", async () => {
    const { runId, member } = await start({ formed: true });
    const working = fake.noteWorking.bind(fake);
    vi.spyOn(fake, "noteWorking").mockImplementation((id) => { if (id !== "lead1") working(id); });
    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await reconcileMemberLimits();

    const fallback = fake.launched[1]!.terminalId;
    expect(fake.launched[1]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    const original = { name: "writer", candidate: "fast" };
    expect(await shim("lead1", "role", { name: "writer", instructions: "Keep the original formatting." })).toMatchObject({ isError: false });
    expect(await shim("lead1", "role", original)).toMatchObject({ isError: true, text: expect.stringContaining("still working") });
    expect(store.get(runId)!.roleRuntime?.writer).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect(fake.launched).toHaveLength(2);

    expect(await shim(fallback, "task", { action: "claim" })).toMatchObject({ isError: false });
    const at = new Date(Date.now() - 20_000).toISOString();
    await store.mutate(runId, (run) => updateMember(run, fallback, { dispatchedAt: at, reminders: MAX_REMINDERS }, at));
    await onAgentStatus({ terminalId: fallback, state: "working" });
    fake.idle(fallback);
    await onAgentStatus({ terminalId: fallback, state: "done", mainAgent: { outcome: "success" } });
    expect(store.get(runId)!.members.find(({ agentId }) => agentId === fallback)).toMatchObject({ state: "done", retired: false });
    expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "doing", owner: fallback });

    expect(await shim("lead1", "role", original)).toMatchObject({ isError: false });
    const run = store.get(runId)!;
    expect(run.members.find(({ agentId }) => agentId === fallback)?.retired).toBe(true);
    expect(run.roleRuntime?.writer).toBeUndefined();
    expect(fake.launched).toHaveLength(3);
    expect(fake.launched[2]).toMatchObject({ agent: "claude", model: "haiku" });
    expect(run.members.find(({ agentId }) => agentId === fake.launched[2]!.terminalId)).toMatchObject({ title: "writer 3", retired: false });
  });

  it.each(["lead-reassign", "swapped"] as const)("re-forms a removed role on the selected model after %s", async (outcome) => {
    strategy = outcome === "lead-reassign" ? "lead-reassign" : "replace";
    connect();
    const { runId, member } = await start({ formed: true });
    const working = fake.noteWorking.bind(fake);
    vi.spyOn(fake, "noteWorking").mockImplementation((id) => { if (id !== "lead1") working(id); });
    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await reconcileMemberLimits();
    const starts = fake.launched.length;
    expect(store.get(runId)!.swaps?.[0]?.outcome).toBe(outcome);
    if (outcome === "swapped") {
      const fallback = fake.launched[1]!.terminalId;
      fake.idle(fallback);
      await store.mutate(runId, (run) => finishMember(run, fallback, "completed", null, new Date().toISOString()));
      expect(store.get(runId)!.roleRuntime?.writer).toMatchObject({ agent: "codex" });
    } else {
      expect(store.get(runId)!.tasks[0]).toMatchObject({ returnedBy: member, returnedHow: "stopped" });
    }

    expect((await shim("lead1", "role", { name: "writer", remove: true })).isError).toBe(false);
    expect(store.get(runId)!.roleRuntime?.writer).toBeUndefined();
    expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "todo" });
    if (outcome === "lead-reassign") expect(store.get(runId)!.tasks[0]).toMatchObject({ returnedBy: null, returnedHow: null });
    expect(fake.launched).toHaveLength(starts);
    const candidate = outcome === "swapped" ? "fast" : "gpt-5.5";
    expect((await shim("lead1", "role", { name: "writer", candidate })).isError).toBe(false);
    expect(fake.launched).toHaveLength(starts + 1);
    expect(fake.launched.at(-1)).toMatchObject(outcome === "swapped"
      ? { agent: "claude", model: "haiku" } : { agent: "codex", model: "gpt-5.5" });
  });

  it("notifies once and retries reopened work when a linked replacement's model limit clears", async () => {
    const { runId, member } = await start();
    const working = fake.noteWorking.bind(fake);
    vi.spyOn(fake, "noteWorking").mockImplementation((id) => { if (id !== "lead1") working(id); });
    await onMemberLimit(runId, hit(runId, member));
    fake.idle(member);
    await reconcileMemberLimits();

    const fallback = fake.launched[1]!.terminalId;
    expect(store.get(runId)!.swaps?.[0]?.toAgentId).toBe(fallback);
    expect((await shim(fallback, "task", { action: "claim" })).isError).toBe(false);
    limited.add("codex:gpt-5.5");
    await onMemberLimit(runId, hit(runId, fallback, { key: "codex:gpt-5.5", agent: "codex", model: "gpt-5.5" }));
    fake.idle(fallback);
    await reconcileMemberLimits();
    expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "todo", returnedBy: fallback });
    expect((await shim("lead1", "tasks", { update: [{ id: "T1", state: "todo" }] })).isError).toBe(false);

    await restart();
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    const notices = () => store.get(runId)!.posts.filter((post) => post.text.includes("codex:gpt-5.5 is still limited"));
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.to).toEqual(["lead"]);
    expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "todo", owner: null, returnedBy: null });
    expect(fake.launched).toHaveLength(2);

    limited.clear();
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    expect(fake.launched).toHaveLength(3);
    expect(fake.launched[2]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect(notices()).toHaveLength(1);
  });

  it.each(["ask", "exhausted"] as const)("keeps claims while the %s member's turn is blocked, then returns work without restarting", async (kind) => {
    if (kind === "ask") settings.onLimit.policy = "ask";
    else settings.fallbacks = {};
    const { runId, member } = await start();
    expect((await shim(member, "claim", { paths: ["extra.txt"] })).isError).toBe(false);
    const mutate = store.mutate.bind(store);
    let admitted = 0;
    let continueTools!: () => void;
    const gate = new Promise<void>((resolve) => { continueTools = resolve; });
    const pause = vi.spyOn(store, "mutate").mockImplementation(async (id, change, options) => {
      admitted++;
      await gate;
      return mutate(id, change, options);
    });
    const actions = [
      shim(member, "task", { action: "done", id: "T1", result: "Finished" }),
      shim(member, "task", { action: "release", id: "T1" }),
      shim(member, "claim", { paths: ["notes/todo.txt"], release: true }),
      shim(member, "post", { kind: "done", text: "Finished" }),
    ];
    try {
      await vi.waitFor(() => expect(admitted).toBe(actions.length));
      pause.mockRestore();
      await onMemberLimit(runId, hit(runId, member));
    } finally {
      pause.mockRestore();
      continueTools();
    }
    const refuse = { isError: true, text: expect.stringContaining("Your tasks and claims stay with you") };
    for (const result of await Promise.all(actions)) expect(result).toMatchObject(refuse);
    const { api, workItems } = factoryApi();
    const item = await workItems.create({ title: "Keep going", kind: "feature", source: "manual", projectPath: root }, new Date().toISOString());
    await store.mutate(runId, (run) => ({ ...run, itemId: item.id }));
    const before = await workItems.get(item.id);
    const cards = (await api.approvals()).cards;
    const blocked = store.get(runId)!;
    expect(blocked.members[0]!.limit?.outcome).toBe(kind === "ask" ? "asked" : "exhausted");
    expect(blocked.tasks[0]).toMatchObject({ state: "doing", owner: member });
    expect(blocked.claims.filter((claim) => claim.agentId === member).map((claim) => claim.path)).toEqual(["notes/todo.txt", "extra.txt"]);
    expect(blocked.posts.some((post) => post.agentId === member && post.kind === "done")).toBe(false);
    fake.idle(member);
    await onAgentStatus({ terminalId: member, state: "done", mainAgent: { outcome: "failure" } });
    await reconcileMemberLimits();
    const done = store.get(runId)!;
    expect(done.tasks[0]).toMatchObject({ state: "todo", owner: null, returnedBy: member });
    expect(done.claims.some((claim) => claim.agentId === member)).toBe(false);
    expect(fake.launched).toHaveLength(1);
    expect(done.posts.filter((post) => post.text.includes("hit its usage limit"))).toHaveLength(1);
    expect(await workItems.get(item.id)).toEqual(before);
    expect((await api.approvals()).cards).toEqual(cards);
  });

  it("keeps a wait quiet across restart, resumes once, then switches on a repeated hit", async () => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start({ omp: true, projectId: "test-project" });
    settings.fallbacks = { "omp:fast": ["codex:gpt-5.5"] };
    const until = new Date(Date.now() + 20 * 60_000).toISOString();
    const signal = hit(runId, member, { agent: "omp", model: "fast", key: "omp:fast", resetsAt: until });
    await onMemberLimit(runId, signal);
    const waiting = store.get(runId)!;
    expect(waiting.limitWait).toEqual([expect.objectContaining({ agentId: member, until })]);
    const sent = fake.sent.length;
    await onMemberLimit(runId, signal);
    fake.idle(member);
    await onAgentStatus({ terminalId: member, state: "done" });
    await restart();
    await reconcileMemberLimits();
    expect(fake.sent).toHaveLength(sent);
    expect(store.get(runId)!.swaps).toHaveLength(1);
    await store.mutate(runId, (run) => ({ ...run, limitWait: run.limitWait!.map((entry) => ({ ...entry, until: new Date(Date.now() - 1000).toISOString() })) }));
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    expect(store.get(runId)!.limitWait ?? []).toHaveLength(0);
    expect(fake.sent.filter((entry) => entry.terminalId === member)).toHaveLength(1);
    fake.busy(member);
    await onMemberLimit(runId, signal);
    expect(store.get(runId)!.swaps?.map((swap) => swap.outcome)).toEqual(["waiting", "stopping"]);
    fake.idle(member);
    await reconcileMemberLimits();
    expect(store.get(runId)!.swaps?.map((swap) => swap.outcome)).toEqual(["waiting", "swapped"]);
    expect(events.map((event) => [event.action, event.projectId, event.runId])).toEqual([
      ["limit-wait", "test-project", runId], ["limit-resumed", "test-project", runId], ["member-swapped", "test-project", runId],
    ]);
  });

  it("joins a second member on the same model to the first member's active wait", async () => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start();
    const second = "term_second";
    const at = new Date().toISOString();
    await store.setMember({ ...store.member(member)!, terminalId: second, role: "checker", title: "checker" });
    await store.mutate(runId, (run) => {
      const staffed = upsertMember(run, { role: "checker", agentId: second, title: "checker", task: "Check notes" }, at);
      const next = addTasks(staffed, [{ title: "Check notes", role: "checker" }], "lead", at);
      return claimTask(next.run, second, next.added[0].id, at).run;
    });
    const until = new Date(Date.now() + 20 * 60_000).toISOString();
    await onMemberLimit(runId, hit(runId, member, { resetsAt: until }));
    await onMemberLimit(runId, hit(runId, second, { memberRole: "checker", resetsAt: null }));
    expect(store.get(runId)!.limitWait).toEqual([
      { agentId: member, modelKey: "claude:haiku", until },
      { agentId: second, modelKey: "claude:haiku", until },
    ]);
  });

  it.each([null, 120, 20])("switches immediately for a wait-or-switch reset of %s minutes when ineligible", async (minutes) => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start();
    if (minutes === 20) await store.mutate(runId, (run) => ({
      ...run, tasks: run.tasks.map((task) => ({ ...task, state: "done" })), claims: [],
    }));
    const resetsAt = minutes === null ? null : new Date(Date.now() + minutes * 60_000).toISOString();
    await onMemberLimit(runId, hit(runId, member, { resetsAt }));
    expect(store.get(runId)?.swaps?.[0]).toMatchObject({ outcome: "stopping" });
    expect(store.get(runId)?.limitWait ?? []).toHaveLength(0);
  });

  it.each(["replace", "lead-reassign"] as const)("drops the delegated packet only after its owner stops under %s", async (choice) => {
    strategy = choice;
    connect();
    await store.setLead(lead("delegation"));
    fake.agents.set("lead1", { terminalId: "lead1", title: null, agent: "claude", state: "done", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    expect(await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes" }] })).toMatchObject({ isError: false });
    const runId = store.leadRun("lead1", true)!.id;
    const member = fake.launched[0].terminalId;
    await onMemberLimit(runId, hit(runId, member));
    await reconcileMemberLimits();
    expect(store.get(runId)!.tasks[0]).toMatchObject({ state: "doing", owner: member });
    fake.idle(member);
    await reconcileMemberLimits();
    expect(store.get(runId)).toMatchObject({
      tasks: [{ state: "dropped", owner: member, result: expect.stringContaining("claude:haiku") }],
      swaps: [{ outcome: "lead-reassign", to: null, toAgentId: null }],
    });
    expect(fake.launched).toHaveLength(1);
    expect(store.get(runId)!.posts.some((post) => post.text.includes("delegate it again"))).toBe(true);
  });

  it.each(["retired", "task-lost"] as const)("silently clears a %s wait without waking the member", async (reason) => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start();
    await onMemberLimit(runId, hit(runId, member, { resetsAt: new Date(Date.now() + 60_000).toISOString() }));
    await store.mutate(runId, (run) => ({ ...run,
      members: run.members.map((entry) => entry.agentId === member && reason === "retired" ? { ...entry, retired: true } : entry),
      tasks: reason === "task-lost" ? run.tasks.map((task) => ({ ...task, state: "done" as const, owner: null, ownerTitle: null })) : run.tasks,
      limitWait: run.limitWait!.map((entry) => ({ ...entry, until: new Date(Date.now() - 1000).toISOString() })),
    }));
    const sent = fake.sent.length;
    const count = events.length;
    await restart();
    await reconcileMemberLimits();
    expect(store.get(runId)!.limitWait ?? []).toHaveLength(0);
    expect(fake.sent).toHaveLength(sent);
    expect(events).toHaveLength(count);
  });

  it.each(["terminal", "chat"] as const)("recovers an expired wait for a departed %s after restart", async (surface) => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start({ chat: surface === "chat" });
    const send = fake.send.bind(fake);
    vi.spyOn(fake, "send").mockImplementation((id, text) => id === member ? Promise.resolve(false) : send(id, text));
    const working = fake.noteWorking.bind(fake);
    vi.spyOn(fake, "noteWorking").mockImplementation((id) => { if (id !== "lead1") working(id); });
    const sessionId = "waiting-agent-session";
    fake.noteStatus({ terminalId: member, state: "done", sessionId, workspaceId: "w" });
    await onMemberLimit(runId, hit(runId, member, { resetsAt: new Date(Date.now() + 60_000).toISOString() }));
    await store.mutate(runId, (run) => ({ ...run, limitWait: run.limitWait!.map((entry) => ({ ...entry, until: new Date(Date.now() - 1000).toISOString() })) }));
    await restart();

    const stillWaiting = () => {
      expect(store.get(runId)?.limitWait).toHaveLength(1);
      expect(store.get(runId)?.tasks[0]).toMatchObject({ state: "doing", owner: member });
      expect(store.get(runId)?.claims.some((claim) => claim.agentId === member)).toBe(true);
      expect(fake.launched).toHaveLength(1);
    };
    await reconcileMemberLimits();
    stillWaiting(); // An idle but live member whose send failed is not treated as gone.
    fake.agents.delete(member);
    fake.gone.add(member);
    if (surface === "chat") {
      const listing = vi.spyOn(fake, "listAgents").mockResolvedValue([]);
      await reconcileMemberLimits();
      stillWaiting();
      listing.mockRestore();
      await reconcileMemberLimits();
      stillWaiting(); // One non-empty listing without its session id is not enough.
    }
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    const run = store.get(runId)!;
    expect(run.limitWait).toHaveLength(0);
    expect(run.members.find(({ agentId }) => agentId === member)).toMatchObject({ state: "failed", retired: true, limit: undefined });
    expect(run.tasks[0]).toMatchObject({ state: "todo", owner: null });
    expect(run.claims.some((claim) => claim.agentId === member)).toBe(false);
    expect(run.posts.filter((post) => post.to.includes("lead") && post.text.includes("stopped before it could resume"))).toHaveLength(1);
    expect(events.some((event) => event.action === "limit-resumed")).toBe(false);
    expect(fake.launched).toHaveLength(2);
  });

  it.each(["done", "waiting"] as const)("settles a fenced chat with known %s status even when it is old and has no session id", async (state) => {
    const { runId, member } = await start({ chat: true });
    fake.agents.set(member, { ...fake.agents.get(member)!, state, at: Date.now() - 60_000 });
    await onMemberLimit(runId, hit(runId, member));
    await reconcileMemberLimits();
    expect(store.get(runId)?.swaps?.[0]).toMatchObject({ outcome: "swapped", fromAgentId: member });
    expect(store.get(runId)?.claims.some((claim) => claim.agentId === member)).toBe(false);
    expect(fake.launched).toHaveLength(2);
  });

  it("warns once after ten minutes when an expired chat wait has no session id, keeping its claims", async () => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start({ chat: true });
    await onMemberLimit(runId, hit(runId, member, { resetsAt: new Date(Date.now() + 60_000).toISOString() }));
    fake.agents.delete(member);
    const ageWait = (minutes: number) => store.mutate(runId, (run) => ({
      ...run, limitWait: run.limitWait!.map((wait) => ({ ...wait, until: new Date(Date.now() - minutes * 60_000).toISOString() })),
    }));
    const warnings = () => store.get(runId)!.posts.filter((post) => post.text.includes("could not be resumed") && post.to.includes("lead"));
    await ageWait(9);
    await restart();
    await reconcileMemberLimits();
    expect(warnings()).toHaveLength(0);
    await ageWait(11);
    await reconcileMemberLimits();
    await restart();
    await reconcileMemberLimits();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]?.text).toContain("Its session id is missing");
    const run = store.get(runId)!;
    expect(run.limitWait).toHaveLength(1);
    expect(run.tasks[0]).toMatchObject({ state: "doing", owner: member });
    expect(run.claims.some((claim) => claim.agentId === member)).toBe(true);
    expect(fake.launched).toHaveLength(1);
  });

  it.each([
    { route: "direct", idle: "waiting" },
    { route: "direct", idle: "done" },
    { route: "dispatch", idle: "done" },
  ] as const)("resumes a chat through $route after restart only when the saved session is $idle", async ({ route, idle }) => {
    settings.onLimit.policy = "wait-or-switch";
    const { runId, member } = await start({ chat: true, projectId: "chat-project" });
    const sessionId = "live-waiting-chat";
    fake.noteStatus({ terminalId: member, state: "blocked", sessionId, workspaceId: "w" });
    await onMemberLimit(runId, hit(runId, member, { resetsAt: new Date(Date.now() + 60_000).toISOString() }));
    await store.mutate(runId, (run) => ({
      ...run, limitWait: run.limitWait!.map((wait) => ({ ...wait, until: new Date(Date.now() - 1000).toISOString() })),
    }));
    const launched = fake.launched;
    const native = route === "dispatch" ? new OrchestratingOrca() : undefined;
    if (native) {
      await store.setMember({ ...store.member(member)!, dispatchId: "ctx_wait", orcaRunId: "native-run" });
      native.responses.set("orchestration send", { delivery: "follow_up", dispatchId: "ctx_resumed", followUpOf: "ctx_wait" });
      fake = native;
    } else {
      fake.agents.delete(member);
    }
    const row = { terminalId: null, sessionId, title: null, stateStartedAt: 0, agent: "claude", at: Date.now(), workspaceId: "w" };
    const listing = vi.spyOn(fake, "listAgents");
    await restart();
    if (native) expect(await detectOrchestration(native)).toBe(true);
    const nudges = () => fake.sent.filter(({ terminalId, text }) => terminalId === member && text.includes("has reset"));
    for (const rows of [[], [{ ...row, sessionId: "other", state: "done" }],
      [{ ...row, state: "working" }], [{ ...row, state: "blocked" }]] satisfies Awaited<ReturnType<FakeOrca["listAgents"]>>[]) {
      listing.mockResolvedValue(rows);
      await reconcileMemberLimits();
      expect(nudges()).toHaveLength(0);
      if (native) expect(native.callsOf("orchestration send")).toHaveLength(0);
      expect(store.get(runId)?.limitWait).toHaveLength(1);
      expect(store.get(runId)?.claims.some((claim) => claim.agentId === member)).toBe(true);
    }

    listing.mockResolvedValue([{ ...row, state: idle }]);
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    if (native) {
      expect(native.callsOf("orchestration send")).toEqual([
        expect.arrayContaining(["dispatch:ctx_wait", expect.stringContaining("has reset")]),
      ]);
      expect(store.member(member)?.dispatchId).toBe("ctx_resumed");
      expect(nudges()).toHaveLength(0);
    } else {
      expect(nudges()).toHaveLength(1);
    }
    expect(store.get(runId)?.limitWait).toHaveLength(0);
    expect(store.get(runId)?.members[0]).toMatchObject({ state: "working", limit: undefined });
    expect(events.filter((event) => event.action === "limit-resumed")).toEqual([
      expect.objectContaining({ projectId: "chat-project", runId, data: { role: "writer", modelKey: "claude:haiku" } }),
    ]);
    expect(launched).toHaveLength(1);
    if (native) expect(native.launched).toHaveLength(0);
  });

  it("retains the fence and warns only once when a chat has no session id for ten minutes", async () => {
    const { runId, member } = await start({ chat: true });
    await onMemberLimit(runId, hit(runId, member));
    await store.mutate(runId, (run) => ({ ...run, members: run.members.map((entry) => entry.agentId === member
      ? { ...entry, limit: { ...entry.limit!, at: new Date(Date.now() - 11 * 60_000).toISOString() } } : entry) }));
    await restart();
    await reconcileMemberLimits();
    const first = store.get(runId)!;
    expect(first.members[0]).toMatchObject({ retired: true, limit: { outcome: "stopping", stopTold: true } });
    expect(first.claims).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: member })]));
    expect(first.tasks[0]).toMatchObject({ state: "doing", owner: member });
    expect(fake.launched).toHaveLength(1);
    const count = first.posts.length;
    await reconcileMemberLimits();
    expect(store.get(runId)!.posts).toHaveLength(count);
  });

  it.each(["idle", "closed", "gone", "idle-close-failed"] as const)("uses positive %s chat evidence across restart without requiring close", async (proof) => {
    shutdown = proof === "idle-close-failed";
    connect();
    const log = vi.spyOn(fake.orca, "log");
    const { runId, member } = await start({ chat: true });
    fake.noteStatus({ terminalId: member, state: "blocked", sessionId: "chat-agent-session", workspaceId: "w" });
    await onMemberLimit(runId, hit(runId, member));
    expect(store.get(runId)!.members[0].limit?.sessionId).toBe("chat-agent-session");
    if (proof === "closed") await store.mutate(runId, (run) => ({
      ...run, members: run.members.map((entry) => entry.agentId === member ? { ...entry, closedAt: new Date().toISOString() } : entry),
    }));
    const close = vi.spyOn(fake, "closeTerminal").mockRejectedValue(new Error("Orca cannot close this chat"));
    fake.agents.delete(member);
    await restart();
    if (proof !== "closed") {
      const rows = vi.spyOn(fake, "listAgents").mockResolvedValueOnce([]);
      await reconcileMemberLimits();
      expect(store.get(runId)!.members[0].limit?.outcome).toBe("stopping");
      const row = { title: null, agent: "claude", stateStartedAt: 0, workspaceId: "w", at: Date.now() };
      rows.mockResolvedValue(proof !== "gone"
        ? [{ ...row, terminalId: null, state: "waiting", sessionId: "chat-agent-session" }]
        : [{ ...row, terminalId: "another", state: "done", sessionId: "another-session" }]);
      if (proof === "gone") {
        await reconcileMemberLimits();
        expect(store.get(runId)!.members[0].limit?.outcome).toBe("stopping");
      }
    }
    await reconcileMemberLimits();
    expect(store.get(runId)!.members[0].limit?.outcome).toBe("swapped");
    if (proof === "idle-close-failed") {
      expect(close).toHaveBeenCalledExactlyOnceWith(member);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("Orca cannot close this chat"));
    } else expect(close).not.toHaveBeenCalled();
    expect(fake.launched).toHaveLength(2);
  });

  it.each(["terminal", "chat"] as const)("keeps tasks and the override if Orca refuses the explicit replacement model from %s", async (surface) => {
    const { runId, member } = await start({ chat: surface === "chat" });
    await onMemberLimit(runId, hit(runId, member));
    const launch = vi.spyOn(fake, "launch").mockClear().mockImplementation((input) => OrcaAdapter.prototype.launch.call(fake, input));
    const cli = vi.spyOn(fake, "runCli").mockImplementation(async <T,>(args?: string[]) => {
      if (args?.slice(0, 2).join(" ") !== "agent launch") return {} as T;
      if (surface === "chat" && args.includes("chat")) throw new Error("Agent cannot open as a chat");
      if (args.includes("--model")) throw new Error("Agent does not support launch-time model selection");
      return { outcome: { handle: "would-be-wrong-default" } } as T;
    });
    fake.idle(member);
    await reconcileMemberLimits();
    const run = store.get(runId)!;
    expect(run.tasks[0]).toMatchObject({ state: "todo", owner: null });
    expect(run.claims.some((claim) => claim.agentId === member)).toBe(false);
    expect(run.roleRuntime?.writer).toMatchObject({ agent: "codex", model: "gpt-5.5" });
    expect(run.swaps![0]).toMatchObject({ outcome: "swapped", toAgentId: null });
    expect(run.posts.some((post) => post.text.includes("replacement could not start") && post.text.includes("does not support launch-time model selection"))).toBe(true);
    expect(run.members).toHaveLength(1);
    expect(fake.agents.has("would-be-wrong-default")).toBe(false);
    expect(launch.mock.calls.every(([input]) => input.strictModel)).toBe(true);
    const launchCalls = () => cli.mock.calls.filter(([args]) => args?.slice(0, 2).join(" ") === "agent launch");
    expect(launchCalls()).toHaveLength(surface === "chat" ? 2 : 1);
    fake.idle("lead1");
    await advance(runId);
    expect(launchCalls()).toHaveLength(surface === "chat" ? 4 : 2);
    for (const [args] of launchCalls()) expect(args).toContain("gpt-5.5");
  });

  it.each(["agent off", "invalid_settings"] as const)("rechecks a role blocked by %s without repeating its notice", async (problem) => {
    if (problem === "invalid_settings") badSettings = "Could not read factory.json.";
    settings.agents.claude = { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] };
    limited.add("codex:gpt-5.5");
    await store.setLead(lead("team"));
    fake.agents.set("lead1", { terminalId: "lead1", title: null, agent: "claude", state: "done", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    const at = new Date().toISOString();
    const draft = createRun({ id: "R00000711", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Notes", now: at,
      brief: { title: "Notes", goal: "Write notes", requirements: ["Write"], acceptance: ["Done"], constraints: [], outOfScope: [], userConfirmation: "confirmed" } });
    const runId = (await store.create({ ...addTasks(draft, [{ title: "Write notes", role: "writer" }], "lead", at).run, initialStaffing: ["writer"] })).id;
    await advance(runId);
    expect(fake.launched).toHaveLength(0);
    expect(store.get(runId)!.swaps).toEqual([expect.objectContaining({ cause: "agent-off", outcome: "exhausted", fromAgentId: "" })]);
    const posts = store.get(runId)!.posts.length;
    await reconcileMemberLimits();
    await reconcileMemberLimits();
    expect(store.get(runId)!.posts).toHaveLength(posts);
    if (badSettings) expect(store.get(runId)!.posts.some((post) => post.text.includes(`invalid_settings: ${badSettings}`))).toBe(true);
    expect(store.get(runId)!.initialStaffing ?? []).toHaveLength(0);
    badSettings = null;
    limited.clear();
    await reconcileMemberLimits();
    expect(fake.launched).toHaveLength(1);
    expect(fake.launched[0]).toMatchObject({ agent: "codex", model: "gpt-5.5" });
  });

  it("records an ad-hoc lead's limit once without treating an unsigned item link as factory authority", async () => {
    const { runId } = await start();
    const { api, workItems } = factoryApi();
    const item = await workItems.create({ title: "Keep working", kind: "feature", source: "manual", projectPath: root }, new Date().toISOString());
    await store.mutate(runId, (run) => ({ ...run, itemId: item.id }));
    const before = store.get(runId);
    const beforeItem = await workItems.get(item.id);
    const beforeCards = (await api.approvals()).cards;
    const sent = fake.sent.length;
    const signal = hit(runId, "lead1", { role: "lead", memberRole: null });
    await onMemberLimit(runId, signal);
    await onMemberLimit(null, { ...signal, runId: null });
    expect(store.get(runId)).toMatchObject({ tasks: before!.tasks, swaps: [{ scope: "lead", outcome: "asked", to: null }] });
    expect(await workItems.get(item.id)).toEqual(beforeItem);
    expect((await api.approvals()).cards).toEqual(beforeCards);
    expect(fake.sent).toHaveLength(sent);
    expect(events).toEqual([]);
  });
});

it("reports terminal focus outcome from Orca's CLI when the host cannot focus it", async () => {
  const call = vi.fn().mockRejectedValue(new Error("Host focus unavailable"));
  const adapter = new OrcaAdapter({ ...worker, host: { ...worker.host, call } });
  const cli = vi.spyOn(adapter, "runCli");
  cli.mockResolvedValueOnce({ navigated: true }).mockResolvedValueOnce({ navigated: false }).mockRejectedValueOnce(new Error("Terminal is gone"));
  await adapter.focusTerminal("lead1");
  expect(cli).toHaveBeenCalledWith(["terminal", "switch", "--terminal", "lead1"]);
  await expect(adapter.focusTerminal("lead1")).rejects.toThrow("could not show that terminal");
  await expect(adapter.focusTerminal("lead1")).rejects.toThrow("Terminal is gone");
});

describe("openWorktree", () => {
  it("focuses a live run's lead and falls back to the stored checkout", async () => {
    const workspace: WorkspaceRow = { id: "w", kind: "folder", name: "Review", project: "Review", projectId: "review", path: root, branch: null, hostId: "local" };
    await store.setLead({ ...lead("team"), projectId: "review" });
    await store.create(createRun({ id: "R00000001", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Work", now: "2026-01-01T00:00:00Z" }));
    let allowFocus = true;
    const call = vi.fn(async (method: string, _params?: unknown) => {
      if (method === "workspace.list") return { workspaces: [workspace] };
      if (method === "terminal.focus" && allowFocus) return {};
      throw new Error(`Host refused ${method}.`);
    });
    const adapter = new OrcaAdapter({ ...worker, host: { ...worker.host, call: async <T,>(method: string, params?: unknown) => await call(method, params) as T } });
    const { api } = factoryApi(store, adapter);
    const input = { runId: "R00000001", allProjects: true };
    expect(await api.openRunWorktree(input)).toEqual({ ok: true, opened: true, path: root });
    expect(call.mock.calls.filter(([method]) => method !== "workspace.list")).toEqual([["terminal.focus", { terminalId: "lead1" }]]);
    call.mockClear();
    allowFocus = false;
    expect(await api.openRunWorktree(input)).toEqual({ ok: true, opened: false, path: root });
    expect(call.mock.calls.filter(([method]) => method !== "workspace.list")).toEqual([
      ["terminal.focus", { terminalId: "lead1" }],
      ["editor.open", { workspaceId: "w", path: "README.md" }],
      ["editor.open", { workspaceId: "w", path: "package.json" }],
    ]);
  });

  it.each([
    { id: "ws-review", found: true, refused: [], files: ["README.md"], result: { ok: true } },
    { id: "ws-review", found: true, refused: ["README.md"], files: ["README.md", "package.json"], result: { ok: true } },
    { id: undefined, found: true, refused: [], files: ["README.md"], result: { ok: true } },
    { id: undefined, found: false, refused: [], files: [], result: { ok: false, error: "That checkout is not a workspace in Orca." } },
    { id: undefined, found: false, refuseLookup: true, refused: [], files: [], result: { ok: false, error: "Host refused workspace lookup." } },
    { id: "ws-review", found: true, refused: ["README.md", "package.json"], files: ["README.md", "package.json"],
      result: { ok: false, error: "Host refused package.json." } },
  ])("opens entry files $files with workspace $id (path found: $found, lookup refused: $refuseLookup)", async ({ id, found, refuseLookup, refused, files, result }) => {
    const workspaces: WorkspaceRow[] = [
      { id: "ws-other", kind: "folder", name: "Other", project: "Other", projectId: "other", path: `${root}-other`, branch: null, hostId: "local" },
    ];
    if (found) workspaces.push({ id: "ws-review", kind: "folder", name: "Review", project: "Review", projectId: "review", path: root, branch: null, hostId: "local" });
    const call = vi.fn(async (method: string, input: unknown) => {
      if (method === "workspace.list") {
        if (refuseLookup) throw new Error("Host refused workspace lookup.");
        return { workspaces };
      }
      if (method !== "editor.open") throw new Error(`Unexpected host operation: ${method}`);
      const { path } = input as { path: string };
      if (refused.some((file) => file === path)) throw new Error(`Host refused ${path}.`);
      return {};
    });
    const adapter = new OrcaAdapter({ ...worker, host: { ...worker.host, call: async <T,>(method: string, params?: unknown) => await call(method, params) as T } });
    const { api } = factoryApi(store, adapter);
    expect(OWNER_ACTION_NAMES).not.toContain("openWorktree");
    expect(typeof api.openWorktree).toBe("function");
    expect(await api.openWorktree({ workspaceId: id, path: root })).toEqual(result);
    expect(call.mock.calls).toEqual([
      ...(id ? [] : [["workspace.list", {}]]),
      ...files.map((path) => ["editor.open", { workspaceId: "ws-review", path }]),
    ]);
  });
});

it("opens an existing canonical report link without changing either copy or the custom ignore file", async () => {
  const session = lead("team");
  const run = createRun({ id: "RREPORT", leadAgentId: session.terminalId, workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
  const name = `${run.id}.team-run.json`;
  const relative = `.conductor/runs/${name}`;
  const legacy = join(root, ".agents", "runs", name);
  const ignore = join(root, ".conductor", ".gitignore");
  const ignoreContents = "# Custom rules\nprivate/\nruns/\n";
  const file = join(root, relative);
  const original = Buffer.from(`{ "agentTeamRun": "${run.id}", "note": "Original Ensemble report link" }\r\n`);
  const host = vi.spyOn(worker.host, "call");
  vi.spyOn(fake, "listWorkspaces").mockResolvedValue([]);
  try {
    await store.setLead(session);
    await store.create(run);
    mkdirSync(dirname(file), { recursive: true });
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, original);
    writeFileSync(ignore, ignoreContents);
    writeFileSync(file, original);
    const { api } = factoryApi();
    expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
    expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w", path: relative });
    expect(readFileSync(file)).toEqual(original);
    expect(readFileSync(legacy)).toEqual(original);
    expect(readFileSync(ignore, "utf8")).toBe(ignoreContents);
  } finally {
    host.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("factory read API", () => {
  const at = "2026-12-08T18:00:00Z";

  it("lists matching items before limiting, counts distinct runs, and pages seeded events", async () => {
    const { api, workItems, eventLog } = factoryApi();
    const input = { kind: "feature", source: "manual", projectPath: root } as const;
    const rand = vi.spyOn(Math, "random").mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValueOnce(0.75);
    const other = await workItems.create({ ...input, title: "Earlier id" }, at);
    const seeded = await workItems.create({ ...input, title: "Higher id", sourceRef: { kind: "github", id: "51", label: null, url: null } }, at);
    await workItems.create({ ...input, kind: "bug", title: "Excluded", projectPath: "/other" }, "2026-12-08T20:00:00Z");
    rand.mockRestore();
    await workItems.setStage(seeded.id, { workstream: "Delivery", stage: "Plan", runId: "R11111111" }, at);
    const staged = await workItems.setStage(seeded.id, { workstream: "Delivery", stage: "Build", runId: "R11111111" }, "2026-12-08T19:00:00+01:00");
    expect((await api.items()).map((item) => item.title)).toEqual(["Excluded", "Higher id", "Earlier id"]);
    expect(await api.items({ kind: "feature", status: "working", projectPath: root, limit: 1 })).toEqual([{
      id: seeded.id, label: "#51", title: "Higher id", kind: "feature", status: "working", currentStage: "Build", projectName: null, runCount: 1, updatedAt: staged.updatedAt,
      projectId: null, workspaceId: null, labels: [], goesTo: null, flow: null,
    }]);
    expect(await api.item({ id: seeded.id })).toEqual({ ...staged, runCount: 1, currentStage: "Build" });
    expect(await api.item({ id: "WFFFFFFFF" })).toBeNull();
    const first = await eventLog.append({ kind: "team", action: "stage-started", text: "Planning", itemId: other.id, actor: "lead" }, at);
    const next = await eventLog.append({ kind: "team", action: "stage-started", text: "Building", meta: "Ready", itemId: seeded.id, runId: "R11111111", actor: "lead" }, at);
    expect(await api.events({ limit: 1 })).toEqual({ events: [next], nextBefore: next.id });
    expect(await api.events({ before: next.id })).toEqual({ events: [first], nextBefore: null });
  });

  it("filters focused factory feeds before paging and includes legacy rows only in aggregate", async () => {
    const { api, workItems, eventLog } = factoryApi();
    const base = { kind: "conductor", action: "routed", text: "Queued", actor: "conductor" } as const;
    const emit = (projectId: string | null, seconds: string) => eventLog.append({ ...base, projectId }, `2026-12-08T18:00:${seconds}Z`);
    const old = await emit("project-a", "00");
    const visible = await emit("project-a", "01");
    const legacy = await emit(null, "02");
    const hidden = await emit("project-b", "03");
    const newest = await emit("project-a", "04");
    const scope = { projectId: "project-a" };
    const first = await api.events({ scope, limit: 1 });
    expect(first).toEqual({ events: [newest], nextBefore: newest.id });
    expect(await api.events({ scope, before: first.nextBefore!, since: visible.at })).toEqual({ events: [visible], nextBefore: null });
    expect(await api.events({ scope: { allProjects: true } })).toEqual({ events: [newest, hidden, legacy, visible, old], nextBefore: null });
    await expect(api.events({ scope: {} as never })).rejects.toThrow(/scope/);
    await expect(api.events({ scope: { projectId: "project-a", allProjects: true } as never })).rejects.toThrow(/scope/);
    const draft = { kind: "feature", source: "manual", projectPath: root } as const;
    const item = await workItems.create({ ...draft, title: "Focus", projectId: "project-a" }, at);
    await workItems.create({ ...draft, title: "Other", projectId: "project-b" }, at);
    await workItems.create({ ...draft, title: "Legacy" }, at);
    expect((await api.items({ projectId: "project-a" })).map((entry) => entry.id)).toEqual([item.id]);
  });

  it("loads a legacy run with a null item link and projects the live link both ways", async () => {
    let run = createRun({ id: "R0000CAFE", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Legacy", now: at });
    run = upsertMember(run, { role: "writer", agentId: "old", title: "writer", task: "" }, at);
    await store.create(run);
    const file = join(root, ".data", "runs", `${run.id}.json`);
    const legacy = JSON.parse(readFileSync(file, "utf8"));
    expect(legacy).not.toHaveProperty("itemId");
    delete legacy.members[0].skills;
    delete legacy.members[0].skillsMissing;
    writeFileSync(file, JSON.stringify(legacy));
    const fresh = new Store(join(root, ".data"));
    await fresh.load();
    const { api } = factoryApi(fresh);
    expect(fresh.get(run.id)?.itemId).toBeNull();
    expect(await api.runDetail({ runId: run.id })).toMatchObject({ itemId: null, members: [{ skills: [], skillsMissing: [] }] });
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([
      expect.objectContaining({ members: [expect.objectContaining({ skills: [], skillsMissing: [] })] }),
    ]);
    await fresh.mutate(run.id, (live) => ({ ...live, itemId: "WABCDEF01" }));
    expect(await api.runDetail({ runId: run.id })).toMatchObject({ itemId: "WABCDEF01" });
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([expect.objectContaining({ itemId: "WABCDEF01" })]);
  });

  it("reads project fallback chains with their users and current limit states", async () => {
    const otherRoot = join(root, "other");
    const teamsDir = join(root, ".conductor", "teams");
    mkdirSync(teamsDir, { recursive: true });
    mkdirSync(join(otherRoot, ".conductor"), { recursive: true });
    const settingsFile = join(root, ".conductor", "factory.json");
    writeFileSync(settingsFile, JSON.stringify({ version: 1, agents: { gemini: { on: false } }, fallbacks: {
      "claude:haiku": ["codex:gpt-5.5"], "codex:gpt-5.5": ["claude:haiku"], "gemini:default": ["claude:haiku"],
    } }));
    writeFileSync(join(teamsDir, "notes.team.json"), JSON.stringify(team("team")));
    writeFileSync(join(otherRoot, ".conductor", "factory.json"), JSON.stringify({ version: 1, fallbacks: { "omp:fast": ["claude:haiku"] } }));
    vi.spyOn(worker.host, "call").mockResolvedValue({ projects: [
      { id: "project-a", path: root, hostId: "local" }, { id: "project-b", path: otherRoot, hostId: "local" },
    ] });
    const resetsAt = "2026-12-08T19:00:00.000Z";
    let limited = true;
    const isLimited = (agent: string, model: string | undefined) => limited && agent === "claude" && model === "haiku" ? {
      key: "claude:haiku", agent: "claude" as const, model: "haiku", since: at, lastHitAt: at, resetsAt,
      source: "screen" as const, matcherId: null, quote: null, hits: 1, projectId: null, runId: null,
    } : null;
    const { workItems, eventLog } = factoryApi();
    const api = createApi({ adapter: fake, store, workItems, eventLog, intake,
      settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [],
      limits: { isLimited, list: async () => { throw new Error("Unexpected limits list"); }, clear: async () => false },
    });
    const rows = [
      { key: "claude:haiku", chain: ["codex:gpt-5.5"], usedBy: [{ file: ".conductor/teams/notes.team.json", team: "notes", roles: ["lead", "writer"] }], state: { kind: "limited", resetsAt } },
      { key: "codex:gpt-5.5", chain: ["claude:haiku"], usedBy: [{ file: ".conductor/teams/notes.team.json", team: "notes", roles: ["checker"] }], state: { kind: "ok" } },
      { key: "gemini:default", chain: ["claude:haiku"], usedBy: [], state: { kind: "off" } },
    ];
    expect(await api.fallbackChains({ projectId: "project-a" })).toEqual({ ok: true, projectId: "project-a", rows });
    limited = false;
    expect(await api.fallbackChains({ projectId: "project-a" })).toEqual({ ok: true, projectId: "project-a", rows: [
      { ...rows[0], state: { kind: "ok" } }, rows[1], rows[2],
    ] });
    expect(await api.fallbackChains({ projectId: "project-b" })).toEqual({ ok: true, projectId: "project-b", rows: [
      { key: "omp:fast", chain: ["claude:haiku"], usedBy: [], state: { kind: "ok" } },
    ] });
    writeFileSync(settingsFile, "{");
    const settings = await api.factorySettings({ projectId: "project-a" });
    expect(settings.ok).toBe(false);
    expect(await api.fallbackChains({ projectId: "project-a" })).toEqual(settings);
    expect(await api.fallbackChains({ projectId: "missing" })).toEqual(await api.factorySettings({ projectId: "missing" }));
  });

  it("projects swap and limit fields unchanged through run readers", async () => {
    await store.setLead(lead("team"));
    let run = createRun({ id: "R0000BEEF", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Swapped", now: at });
    run = upsertMember(run, { role: "writer", agentId: "old", title: "writer", task: "" }, at);
    run = upsertMember(run, { role: "writer", agentId: "new", title: "writer 2", task: "" }, at);
    const from = { agent: "claude", model: "haiku", effort: null };
    const to = { agent: "codex", model: "gpt-5.5", effort: "high" };
    const limit = { at, resetsAt: null, modelKey: "claude:haiku", outcome: "swapped" as const, stopTold: true, sessionId: "old" };
    const swaps = [{ id: "swap-1", at, scope: "member" as const, role: "writer", cause: "limit" as const,
      source: "screen" as const, from, to, fromAgentId: "old", toAgentId: "new", resetsAt: null,
      taskIds: ["task-1"], strategy: "replace" as const, outcome: "swapped" as const }];
    const roleRuntime = { writer: to };
    const limitWait = [{ agentId: "new", modelKey: "codex:gpt-5.5", until: "2026-12-08T19:00:00Z" }];
    run = { ...run, swaps, roleRuntime, limitWait, members: run.members.map((member) => member.agentId === "old"
      ? { ...member, limit, replacedBy: "new" } : { ...member, replaces: "old" }) };
    await store.create(run);
    const { api } = factoryApi();
    const fields = { swaps, roleRuntime, limitWait, members: [
      expect.objectContaining({ agentId: "old", limit, replacedBy: "new" }),
      expect.objectContaining({ agentId: "new", replaces: "old" }),
    ] };
    expect(await api.leadRuns({ terminalId: "lead1" })).toEqual([expect.objectContaining(fields)]);
    expect(await api.runDetail({ runId: run.id })).toMatchObject(fields);
    expect((await api.runs({ scope: "all" })).entries).toEqual([expect.objectContaining({ id: run.id, limitWait })]);
  });

  it("rejects malformed filters", async () => {
    const { api } = factoryApi();
    for (const limit of [1.5, "10", 0, 201]) {
      await expect(api.items({ limit: limit as number })).rejects.toThrow(/limit/);
      await expect(api.events({ limit: limit as number })).rejects.toThrow(/limit/);
    }
    await expect(api.items({ status: "idle" as never })).rejects.toThrow(/status/);
    await expect(api.items({ kind: "epic" as never })).rejects.toThrow(/kind/);
    await expect(api.items({ projectPath: 10 as never })).rejects.toThrow(/projectPath/);
    await expect(api.item({ id: "../W00000000" })).rejects.toThrow(/id/);
    await expect(api.events({ itemId: 10 as never })).rejects.toThrow(/itemId/);
    await expect(api.events({ runId: 10 as never })).rejects.toThrow(/runId/);
    await expect(api.events({ kind: "team" as never })).rejects.toThrow(/kind/);
    await expect(api.events({ kind: ["invalid"] as never })).rejects.toThrow(/kind/);
    await expect(api.events({ before: "2026-12-nope" })).rejects.toThrow(/before/);
  });
});

describe("the runs list across leads", () => {
  const runId = (index: number): string => `R${index.toString(16).padStart(8, "0").toUpperCase()}`;

  it("lists the runs of every lead, including an ended lead and archived runs, and keeps leadRuns per lead", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    const other = { ...lead("team"), terminalId: "lead2", path: join(root, "other"), projectName: "other" };
    await store.setLead(lead("team"));
    await store.setLead(other);
    await store.patchLead("lead2", { endedAt: "2026-12-01T00:05:00.000Z" });

    const live = createRun({ id: runId(1), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Live A", now: at });
    const endedLeadRun = createRun({ id: runId(2), leadAgentId: "lead2", workspaceId: "w", mode: "delegation", title: "Ended lead", now: at });
    const archived = endRun(createRun({ id: runId(3), leadAgentId: "lead2", workspaceId: "w", mode: "team", title: "Archived", now: "2026-11-01T00:00:00.000Z" }), { endReason: "lead-closed", now: "2026-11-02T00:00:00.000Z" });
    for (const run of [live, endedLeadRun, archived]) await store.create(run);
    await store.archiveRun(archived.id);

    const { api } = factoryApi();
    const page = await api.runs({ scope: "all" });

    expect(page.entries.map((entry) => entry.id)).toEqual([runId(2), runId(1), runId(3)]);
    expect(page.entries.map((entry) => [entry.id, entry.leadAgentId, entry.archived])).toEqual([
      [runId(2), "lead2", false],
      [runId(1), "lead1", false],
      [runId(3), "lead2", true],
    ]);
    expect(page.entries[0]).toMatchObject({ mode: "delegation", projectName: "other" });
    expect(page.entries[2]).toMatchObject({ status: "closed", archived: true, team: "notes" });
    expect(page.total).toBe(3);

    const onlyLead1 = await api.leadRuns({ terminalId: "lead1" });
    expect(onlyLead1.map((entry) => entry.id)).toEqual([runId(1)]);
    const onlyLead2 = await api.leadRuns({ terminalId: "lead2" });
    expect(onlyLead2.map((entry) => entry.id)).toEqual([runId(2)]);
  });

  it("filters api.runs the same way the list does", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    await store.setLead(lead("team"));
    const active = createRun({ id: runId(1), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Active", now: at });
    const closed = endRun(createRun({ id: runId(2), leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Closed", now: at }), { endReason: "lead-closed", now: at });
    await store.create(active);
    await store.create(closed);

    const { api } = factoryApi();

    expect((await api.runs({ status: "active" })).entries.map((entry) => entry.id)).toEqual([runId(1)]);
    expect((await api.runs({ status: "closed" })).entries.map((entry) => entry.id)).toEqual([runId(2)]);
    await expect(api.runs({ scope: "x" as never })).rejects.toThrow('Unknown scope "x": use live, archived or all.');
  });
});

describe("agent-team for terminals outside a team", () => {
  it("refuses, and says how to start a team", async () => {
    const reply = await shim("term_x", "status");
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("@team");
  });
});

describe("delegation through agent-team", () => {
  it.each(["chat", "terminal"] as const)("matches panel capability lists on %s launch and re-reads them on reuse", async surface => {
    const projectId = "ui-project";
    const project = join(root, "project");
    mkdirSync(join(project, ".conductor"), { recursive: true });
    const host = vi.spyOn(fake.orca.host, "call").mockImplementation(async <T,>(method: string) =>
      (method === "project.list" ? { projects: [{ id: projectId, path: project, hostId: "local" }] } : {}) as T);
    const installed = vi.spyOn(fake, "installedAgents").mockResolvedValue(["claude", "codex"]);
    // Prompt text lists names even when unusable. Observe the resolved plans at both prompt boundaries.
    const start = vi.spyOn(prompts, "memberStartPrompt");
    const reuse = vi.spyOn(prompts, "currentCapabilityAdvice");
    onTestFinished(() => { host.mockRestore(); installed.mockRestore(); start.mockRestore(); reuse.mockRestore(); });
    const session = { ...lead("delegation"), projectId };
    const role = session.team.roles[1];
    role.surface = surface;
    role.ui = { on: true, testers: ["browser-skill", "chrome", "missing"] };
    if (surface === "terminal") role.skills = { mode: "add", names: ["review"] };
    role.mcp = { mode: "only", names: ["docs"] };
    await store.setLead(session);
    const settings: UiTestSettings = { ...UITEST_DEFAULTS, testers: [
      { id: "browser-skill", kind: "skill", on: true }, { id: "chrome", kind: "mcp", on: true },
    ] };
    const scan: SkillsScan = { scannedAt: "2026-12-17T10:00:00Z", cli: "ok", scanning: false, sharedSkillNames: [],
      agents: { codex: { skills: surface === "chat" ? "unreadable" : "ok", mcp: "ok" }, claude: { skills: "ok", mcp: "ok" } },
      entries: [{ name: "browser-skill", kind: "skill", source: "test", agents: ["claude"] },
        { name: "chrome", kind: "mcp", source: "", agents: ["codex", "claude"] }] };
    initCollaboration(fake, store, async leadSession => ({ team: leadSession.team, source: "the test team" }),
      "/plugins/conductor/bin/agent-team", undefined, undefined, undefined, () => scan,
      { ensure: async () => ({ state: "not-managed" }), ready: () => true, release: vi.fn(), poll: vi.fn() });
    const delegate = async () => {
      writeFileSync(join(project, ".conductor", "factory.json"), JSON.stringify({ version: 1, uitest: settings }));
      const result = await shim("lead1", "delegate", { tasks: [{ role: role.name, task: "Check page" }] });
      expect(result.isError, result.text).toBe(false);
      const catalog = await capabilityCatalog(fake, scan);
      const added = uiAdded(role, settings);
      const panel = capabilityPlan(role, { ...catalog, added });
      if (scan.agents.codex!.skills === "ok") {
        expect(panel.skills.names.find(n => n.name === "browser-skill")).toMatchObject({ usable: false, reason: "not available for codex" });
        expect(panel).not.toEqual(capabilityPlan(role, { skills: null, mcp: null, added }));
      }
      return panel;
    };
    const panel = await delegate();
    const launch = fake.launched[0];
    expect(launch.surface).toBe(surface);
    expect(start.mock.lastCall?.[1].capabilities).toEqual(panel);
    for (const [, member] of start.mock.calls) expect(member.capabilities).toEqual(panel);
    expect(panel.skills.names.find(n => n.name === "browser-skill")?.usable).toBe(surface === "chat");
    if (surface === "terminal") expect(panel.skills.names.find(n => n.name === "review")?.reason).toBe("not found by Orca");
    expect(launch.prompt).toContain(`Skills for this role: use ${panel.skills.names.map(t => t.name).join(", ")} when`);
    expect(launch.prompt).toContain(`Use only these MCP servers: ${panel.mcp.names.map(t => t.name).join(", ")}.`);
    expect(launch.prompt).not.toContain("missing");
    await shim(launch.terminalId, "report", { result: "Checked" });
    fake.idle(launch.terminalId);
    scan.agents.codex!.skills = surface === "chat" ? "ok" : "unreadable";
    settings.testers[1].on = false;
    const updated = await delegate();
    expect(updated.skills.names.find(n => n.name === "browser-skill")?.usable).toBe(surface === "terminal");
    expect(fake.launched).toHaveLength(1);
    const followUp = fake.sent.findLast(row => row.terminalId === launch.terminalId)?.text;
    expect(reuse.mock.lastCall?.[0].capabilities).toEqual(updated);
    expect(followUp).toContain(`Use only these MCP servers: ${updated.mcp.names.map(t => t.name).join(", ")}.`);
    expect(followUp).toContain(`Skills for this role: use ${updated.skills.names.map(t => t.name).join(", ")} when`);
    expect(followUp).not.toContain("chrome");
  });
  it("starts members on their own agents and models, takes their reports, and gives them to the lead", async () => {
    await store.setLead(lead("delegation"));
    const status = await shim("lead1", "status");
    expect(status.isError).toBe(false);
    expect(status.text).toContain("You are the lead of an agent team in Orca");
    expect((await shim("lead1", "status")).text).not.toContain("You are the lead of an agent team in Orca");

    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }, { role: "checker", task: "Write checks/a.check" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(fake.launched.map((entry) => [entry.agent, entry.model])).toEqual([["claude", "haiku"], ["codex", "gpt-5.5"]]);
    // Each launch carries the marker the launch hook ties to its terminal; codex gets its standing instructions inline.
    expect(fake.launched.map((entry) => entry.prompt)).toEqual([
      expect.stringMatching(/^\[conductor:L[0-9A-F]{8}\]/),
      expect.stringMatching(/^\[conductor:L[0-9A-F]{8}\]/),
    ]);
    expect(fake.launched[1]!.prompt).toContain('You are the "checker" member');
    expect(store.members().map((member) => member.role).sort()).toEqual(["checker", "writer"]);

    const [writer, checker] = fake.launched.map((entry) => entry.terminalId) as [string, string];
    expect((await shim(writer, "report", { result: "Wrote notes/a.txt" })).isError).toBe(false);
    // Plain words, as the CLI sends them.
    expect((await shim(checker, "report", { text: "Wrote checks/a.check", message: "Wrote checks/a.check", result: "Wrote checks/a.check" })).isError).toBe(false);
    const run = store.leadRun("lead1", false)!;
    // Members are named after their roles.
    expect(run.members.map((member) => [member.title, member.state, member.result])).toEqual([["writer", "done", "Wrote notes/a.txt"], ["checker", "done", "Wrote checks/a.check"]]);

    const waited = await shim("lead1", "wait", { timeoutSeconds: 5 });
    expect(waited.text).toContain("Every member has finished");
    expect(waited.text).toContain("Wrote checks/a.check");
    const flow = store.get(run.id)!.events.map((event) => `${event.component}:${event.action}`);
    expect(flow).toEqual(expect.arrayContaining(["split:split", "split:assign", "contexts:start", "reports:report", "reports:collect"]));
  });

  it("starts a member whose team asks for a chat as a chat, without the launch marker", async () => {
    const chatted = checkTeam({
      version: 1,
      name: "chat",
      mode: "delegation",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      roles: [{ name: "writer", agent: "codex", model: "gpt-5.5", surface: "chat", folders: ["notes"], instructions: "Writes notes." }],
    });
    if (!chatted.ok) throw new Error(chatted.errors.join("\n"));
    await store.setLead({ ...lead("delegation"), team: chatted.team });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    const launch = fake.launched[0]!;
    expect(launch.surface).toBe("chat");
    expect(launch.prompt).not.toMatch(/\[(?:conductor|ensemble):L[0-9A-F]{8}\]/);
    expect(launch.prompt).toContain("'/plugins/conductor/bin/agent-team' status");
    expect(delegated.text).toContain("- writer (codex/gpt-5.5): started");
    expect(store.member(launch.terminalId)?.surface).toBe("chat");
    expect(launch.prompt).toContain("Write notes/a.txt");
  });

  it("starts a pi member in a terminal even when its team asks for a chat, with the provider/id model", async () => {
    const piTeam = checkTeam({
      version: 1,
      name: "pi",
      mode: "delegation",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      roles: [{ name: "writer", agent: "pi", model: "qwen-max", surface: "chat", folders: ["notes"], instructions: "Writes notes." }],
    });
    if (!piTeam.ok) throw new Error(piTeam.errors.join("\n"));
    await store.setLead({ ...lead("delegation"), team: piTeam.team });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    const launch = fake.launched[0]!;
    // pi's chat starts and does nothing: always a terminal.
    expect(launch.surface).toBe("terminal");
    expect(LAUNCH_MARKER.test(launch.prompt)).toBe(true);
    // Orca gets the provider/id model; the bare team model was completed from the host's list.
    expect(launch.model).toBe("fluxcode-国模/qwen-max");
  });

  it("refuses delegation in a session set to none, and locks an auto session to its first run's mode", async () => {
    await store.setLead({ ...lead("none") });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "x" }] })).isError).toBe(true);
    await store.setLead({ ...lead("auto") });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "x" }] })).isError).toBe(false);
    expect(store.lead("lead1")!.locked).toBe("delegation");
  });

  it("does not expose limits clearing through agent-team", async () => {
    await store.setLead(lead("delegation"));
    await store.setMember({ terminalId: "term_writer", leadTerminalId: "lead1", role: "writer", agent: "claude", title: "writer", createdAt: new Date().toISOString() });
    expect(await shim("term_writer", "limits", { args: ["clear", "claude:haiku"] })).toMatchObject({
      isError: true, text: expect.stringContaining('Unknown command "limits".'),
    });
  });

  it("explains a bad input with the command's fields", async () => {
    await store.setLead(lead("delegation"));
    const reply = await shim("lead1", "delegate", { tasks: [] });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("tasks");
    expect((await shim("lead1", "help", { command: "delegate" })).text).toContain("tasks: object[]");
    expect((await shim("lead1", "nope")).text).toContain("Unknown command");
  });
});

const pooled = (mode: Team["mode"]): Team => {
  const checked = checkTeam({
    version: 1,
    name: "pool",
    mode,
    lead: { agent: "claude", model: "haiku", surface: "terminal" },
    sessions: { lazyStart: false },
    roles: [],
    candidates: [
      { name: "fast", agent: "claude", model: "haiku", surface: "terminal", notes: "Good at small edits." },
      { name: "gpt-5.5", agent: "codex", model: "gpt-5.5", surface: "terminal", notes: "Good at tests." },
    ],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

describe("work for candidates", () => {
  it("goes under a job name: the role is formed on the candidate and its member is named after it", async () => {
    await store.setLead({ ...lead("delegation"), team: pooled("delegation") });
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "gpt-5.5", task: "Write checks/a.check" }], title: "Checks" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).toContain("- tester (codex/gpt-5.5): started");
    expect(fake.launched.map((entry) => [entry.agent, entry.model])).toEqual([["codex", "gpt-5.5"]]);
    expect(store.sessionRoles("lead1")).toMatchObject([{ name: "tester", candidate: "gpt-5.5", agent: "codex", model: "gpt-5.5", folders: [], instructions: "Good at tests." }]);
    const run = store.leadRun("lead1", false)!;
    expect(run.members.map((member) => [member.role, member.title])).toEqual([["tester", "tester"]]);
    // Later work for the job uses the role alone.
    await shim(fake.launched[0]!.terminalId, "report", { result: "Wrote checks/a.check" });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", task: "Write checks/b.check" }] })).isError).toBe(false);
  });

  it("refuses a candidate's own name as the role, and a formed role on another candidate", async () => {
    await store.setLead({ ...lead("delegation"), team: pooled("delegation") });
    const bare = await shim("lead1", "delegate", { tasks: [{ role: "gpt-5.5", task: "Write checks/a.check" }] });
    expect(bare.isError).toBe(true);
    expect(bare.text).toContain('gpt-5.5 is a candidate, not a job. Name the job in role (such as api, tester or docs) and the candidate in candidate: {"role": "tester", "candidate": "gpt-5.5"}.');
    expect((await shim("lead1", "delegate", { tasks: [{ role: "fast", candidate: "gpt-5.5", task: "x" }] })).text).toContain("fast is a candidate, not a job");
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "slow", task: "x" }] })).text).toContain('There is no candidate "slow"');
    expect(fake.launched).toEqual([]);
    expect(store.sessionRoles("lead1")).toEqual([]);
    await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "gpt-5.5", task: "x" }] });
    expect((await shim("lead1", "delegate", { tasks: [{ role: "tester", candidate: "fast", task: "y" }] })).text).toContain("tester runs on gpt-5.5");
  });

  it("forms the roles a brief names with candidates when it is recorded", async () => {
    await store.setLead({ ...lead("team"), team: pooled("team") });
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Todo", goal: "A todo list", requirements: ["three items"], acceptance: ["three lines"] },
      tasks: [{ title: "Write the list", role: "writer", candidate: "fast" }, { title: "Write the checks", role: "tester", candidate: "gpt-5.5", after: [1] }],
    });
    expect(recorded.isError).toBe(false);
    expect(store.sessionRoles("lead1").map((role) => [role.name, role.candidate])).toEqual([["writer", "fast"], ["tester", "gpt-5.5"]]);
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    expect((await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" })).isError).toBe(false);
    expect(store.leadRun("lead1", true)!.members.map((member) => member.title).sort()).toEqual(["tester", "writer"]);
    const refused = await shim("lead1", "brief", { brief: { title: "Again", goal: "g", requirements: ["r"], acceptance: ["a"] }, tasks: [{ title: "t", role: "fast" }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("fast is a candidate, not a job");
  });
});

describe("agent-team help", () => {
  it("lists the fields of a command's tasks with what they take", async () => {
    await store.setLead(lead("team"));
    const help = (await shim("lead1", "help", { command: "brief" })).text;
    expect(help).toContain("  tasks?: object[]");
    expect(help).toMatch(/\n      after\?: \(integer \| string\)\[\]  Earlier tasks in this list it waits for: by position \(1 is the first task\) or by id \(the first task becomes T1\)/);
    expect((await shim("lead1", "help", { command: "tasks" })).text).toContain("a bare 2 is T2");
  });
});

describe("team mode through agent-team", () => {
  it("needs a brief and the user's confirmation, then fills the board and starts the roles", async () => {
    await store.setLead(lead("team"));
    expect((await shim("lead1", "kickoff", { userConfirmation: "yes" })).text).toContain("No brief is recorded");
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Todo", goal: "A todo list", requirements: ["three items"], acceptance: ["three lines"] },
      tasks: [{ title: "Write the list", role: "writer", files: ["notes/todo.txt"] }, { title: "Write the checks", role: "checker", after: [1] }],
    });
    expect(recorded.isError).toBe(false);
    // Confirmation that isn't the user's: refused.
    expect((await shim("lead1", "kickoff", { userConfirmation: "go ahead" })).isError).toBe(true);
    // The user pressed Confirm in the panel.
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    const started = await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" });
    expect(started.isError).toBe(false);
    const run = store.leadRun("lead1", true)!;
    expect(run.mode).toBe("team");
    expect(run.tasks.map((task) => [task.id, task.role, task.state])).toEqual([["T1", "writer", "todo"], ["T2", "checker", "todo"]]);
    expect(run.posts[0]).toMatchObject({ author: "lead", kind: "brief" });

    const writer = fake.launched.find((entry) => entry.prompt.includes('You are "writer"'))!.terminalId;
    const claimed = await shim(writer, "task", { action: "claim" });
    expect(claimed.text).toContain("T1 is yours");
    expect((await shim(writer, "task", { action: "done", id: "T1", result: "wrote three lines" })).text).toContain("T1 is done");
    const posted = await shim(writer, "post", { kind: "question", text: "Which format?", to: ["lead"] });
    expect(posted.isError).toBe(false);
    // The lead hears it in its next command.
    expect((await shim("lead1", "board")).text).toContain("Which format?");
    expect(store.get(run.id)!.tasks.find((task) => task.id === "T1")!.state).toBe("done");
    // One task in full, for the lead and for members.
    expect((await shim("lead1", "board", { task: "t1" })).text).toMatch(/^T1 \[done\] Write the list\n.*\nResult:\n  wrote three lines/);
    expect((await shim(writer, "read", { task: "T1" })).text).toContain("Result:\n  wrote three lines");
    expect((await shim(writer, "task", { action: "show", id: "T1" })).text).toContain("Result:\n  wrote three lines");
    expect((await shim(writer, "task", { action: "show" })).isError).toBe(true);
    expect((await shim("lead1", "board", { task: "T9" })).text).toContain("There is no task T9. Tasks: T1, T2.");
  });
});

describe("tabs of a team run", () => {
  const tabTeam = (sessions?: Team["sessions"]): Team => {
    const checked = checkTeam({
      version: 1,
      name: "tabs",
      mode: "team",
      lead: { agent: "claude", model: "haiku", surface: "terminal" },
      ...(sessions ? { sessions } : {}),
      roles: [
        { name: "builder", agent: "omp", model: "m1", effort: "high", folders: ["src"], instructions: "Builds the code.", surface: "terminal" },
        { name: "docs", agent: "omp", model: "m1", effort: "high", folders: ["README.md"], instructions: "Writes the docs.", surface: "terminal" },
        { name: "reviewer", agent: "antigravity", folders: [], instructions: "Reviews.", surface: "terminal" },
      ],
    });
    if (!checked.ok) throw new Error(checked.errors.join("\n"));
    return checked.team;
  };
  const kickoff = async (team: Team, reviewerAfter = [2]) => {
    await store.setLead({ ...lead("team"), team });
    const recorded = await shim("lead1", "brief", {
      brief: { title: "Tabs", goal: "g", requirements: ["r"], acceptance: ["a"] },
      tasks: [{ title: "Build it", role: "builder" }, { title: "Document it", role: "docs", after: [1] }, { title: "Review it", role: "reviewer", after: reviewerAfter }],
    });
    expect(recorded.isError).toBe(false);
    await store.setPendingBrief("lead1", { ...store.pendingBrief("lead1")!, confirmedBy: "panel" });
    expect((await shim("lead1", "kickoff", { userConfirmation: "confirmed in panel" })).isError).toBe(false);
    return store.leadRun("lead1", true)!;
  };

  it("opens one tab for roles on the same agent, model and effort, and only the roles with a ready task", async () => {
    const run = await kickoff(tabTeam());
    expect(run.tabs).toEqual({ docs: "builder" });
    // The reviewer's task waits for the docs: no tab for it yet, and none for docs, which builder covers.
    expect(fake.launched.filter((entry) => entry.agent !== "claude").map((entry) => entry.agent)).toEqual(["omp"]);
    const builder = fake.launched.find((entry) => entry.prompt.includes('You are "builder"'))!;
    expect(builder.prompt).toContain("You also cover docs");
    expect(run.members.map((member) => member.role)).toEqual(["builder"]);

    // The builder takes its own task, then the docs task, in the same tab.
    expect((await shim(builder.terminalId, "task", { action: "claim" })).text).toContain("T1 is yours");
    await shim(builder.terminalId, "task", { action: "done", id: "T1", result: "built" });
    expect((await shim(builder.terminalId, "task", { action: "claim" })).text).toContain("T2 is yours");
    expect(store.get(run.id)!.tasks.find((task) => task.id === "T2")!.ownerTitle).toBe("builder");
    await shim(builder.terminalId, "task", { action: "done", id: "T2", result: "documented" });
    // The reviewer opens once its task is ready.
    await vi.waitFor(() => expect(store.get(run.id)!.members.map((member) => member.role)).toEqual(["builder", "reviewer"]));
    expect(fake.launched.filter((entry) => entry.agent === "antigravity")).toHaveLength(1);
  });

  it("starts a role with ready work only after its configured prerequisite reports done", async () => {
    const team = tabTeam({ shareTabs: false });
    const run = await kickoff({
      ...team, version: 2,
      roles: team.roles.map((role) => role.name === "reviewer"
        ? { ...role, start: { kind: "after", roles: ["builder"], result: "done" } }
        : role),
    }, []);
    const builder = fake.launched.find((entry) => entry.prompt.includes('You are "builder"'))!;
    expect(fake.launched.some((entry) => entry.agent === "antigravity")).toBe(false);

    expect((await shim(builder.terminalId, "task", { action: "claim" })).text).toContain("T1 is yours");
    expect(fake.launched.some((entry) => entry.agent === "antigravity")).toBe(false);
    expect((await shim(builder.terminalId, "task", { action: "done", id: "T1", result: "built" })).isError).toBe(false);
    expect(fake.launched.some((entry) => entry.agent === "antigravity")).toBe(false);
    await onAgentStatus({ terminalId: builder.terminalId, state: "working" });
    fake.idle(builder.terminalId);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
    try {
      await onAgentStatus({ terminalId: builder.terminalId, state: "done" });
    } finally {
      clock.mockRestore();
    }

    await vi.waitFor(() => expect(store.get(run.id)?.members.map((member) => member.role)).toContain("reviewer"));
    expect(fake.launched.filter((entry) => entry.agent === "antigravity")).toHaveLength(1);
  });

  it("gives the member the notes and folders of the roles it covers", async () => {
    await kickoff(tabTeam());
    const builder = fake.launched.find((entry) => entry.prompt.includes('You are "builder"'))!;
    expect(builder.prompt).toContain("Builds the code.");
    expect(builder.prompt).toContain("When a task names the docs role, act as that role. Writes the docs.");
    expect(builder.prompt).toContain("src, README.md");
  });

  it("keeps a tab per role and opens every role at kickoff when the team turns both off", async () => {
    const run = await kickoff(tabTeam({ shareTabs: false, lazyStart: false }));
    expect(run.tabs).toBeUndefined();
    expect(fake.launched.filter((entry) => entry.agent !== "claude").map((entry) => entry.agent).sort()).toEqual(["antigravity", "omp", "omp"]);
    expect(run.members.map((member) => member.role).sort()).toEqual(["builder", "docs", "reviewer"]);
  });
});

describe("Orca status", () => {
  it("doesn't end a member's turn on the idle status it reports while starting", async () => {
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "checker", task: "Write checks/a.check" }] });
    const checker = fake.launched[0]!.terminalId;
    fake.idle(checker);
    await onAgentStatus({ terminalId: checker, state: "done" });
    expect(store.leadRun("lead1", true)!.members[0]!.state).toBe("working");
  });
});

describe("members that ride Orca's orchestration", () => {
  let on: OrchestratingOrca;
  let runs = 0;
  /**
   * A team run with one terminal member, dispatched a minute ago: its last round and no work left, so finishing the
   * member needs no next round.
   */
  const memberRun = async (terminalId: string, dispatchId?: string, surface: "chat" | "terminal" = "terminal"): Promise<Run> => {
    await store.setLead(lead("team"));
    const at = new Date(Date.now() - 60_000).toISOString();
    runs += 1;
    const run = await store.create({ ...createRun({ id: `run_probe${runs}`, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "t", rounds: 1, now: at }), members: [] });
    await store.setMember({ terminalId, leadTerminalId: "lead1", role: "writer", agent: "claude", surface, title: "writer#1", createdAt: at, ...(dispatchId ? { dispatchId } : {}) });
    return store.mutate(run.id, (current) => upsertMember(current, { role: "writer", agentId: terminalId, title: "writer#1", task: "" }, at));
  };

  beforeEach(async () => {
    on = new OrchestratingOrca();
    resetOrchestrationSupport();
    root = mkdtempSync(join(tmpdir(), "oat-"));
    store = new Store(join(root, ".data"));
    await store.load();
    initCollaboration(on, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetOrchestrationSupport();
  });

  it("does not deliver an assignment when its durable reservation fails", async () => {
    const run = await memberRun("term_reservation");
    await store.mutate(run.id, (current) => addTasks(updateMember(current, "term_reservation", { state: "done" }, new Date().toISOString()), [{ title: "Work", role: "writer" }], "lead", new Date().toISOString()).run);
    const mutate = store.mutate.bind(store);
    vi.spyOn(store, "mutate").mockImplementation((id, change, options) => mutate(id, async (current) => {
      const next = await change(current);
      if (next.tasks.some((task) => task.state === "doing")) throw new Error("disk full");
      return next;
    }, options));
    await onAgentStatus({ terminalId: "lead1", state: "done" });
    expect(on.sent.some((entry) => entry.terminalId === "term_reservation")).toBe(false);
    expect(store.get(run.id)!.tasks[0].state).toBe("todo");
  });

  it("does not deliver or retain an assignment whose role gate closes during lookup", async () => {
    const run = await memberRun("term_gate");
    await store.mutate(run.id, (current) => addTasks(updateMember(current, "term_gate", { state: "done" }, new Date().toISOString()), [{ title: "Work", role: "writer" }], "lead", new Date().toISOString()).run);
    initCollaboration(on, store, async (session) => {
      const current = store.get(run.id)!;
      if (current.tasks[0].state === "doing") await store.mutate(run.id, (latest) => ({
        ...latest, roleStart: { writer: { kind: "condition", check: "jev", text: "Wait", command: undefined } },
      }));
      return { team: session.team, source: "the test team" };
    }, "/plugins/conductor/bin/agent-team");
    await onAgentStatus({ terminalId: "lead1", state: "done" });
    expect(on.sent.some((entry) => entry.terminalId === "term_gate")).toBe(false);
    expect(store.get(run.id)!.tasks[0]).toMatchObject({ state: "todo", owner: null });
  });

  it("does not undo a newer assignment while an earlier delivery is pending", async () => {
    const run = await memberRun("term_old");
    await store.mutate(run.id, (current) => addTasks(updateMember(current, "term_old", { state: "done" }, new Date().toISOString()), [{ title: "Work", role: "writer" }], "lead", new Date().toISOString()).run);
    initCollaboration(on, store, async (session) => {
      if (store.get(run.id)!.tasks[0].owner === "term_old") await store.mutate(run.id, (latest) => ({
        ...latest, tasks: latest.tasks.map((task) => ({ ...task, owner: "term_new", ownerTitle: "new writer" })),
      }));
      return { team: session.team, source: "the test team" };
    }, "/plugins/conductor/bin/agent-team");
    await onAgentStatus({ terminalId: "lead1", state: "done" });
    expect(on.sent.some((entry) => entry.terminalId === "term_old")).toBe(false);
    expect(store.get(run.id)!.tasks[0]).toMatchObject({ state: "doing", owner: "term_new" });
  });

  it("judges a member's end of turn by its dispatch, not by the agent's screen", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d1", "ctx_live");
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_live", taskId: "task_1", runId: "run_1", state: "running", activity: "working" });
    on.idle("term_d1");
    // The plugin's own reading would end the turn here: the agent went idle after work.
    await onAgentStatus({ terminalId: "term_d1", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration worker-show" && args.join(" ").includes("ctx_live"))).toBe(true);

    // The dispatch's outcome is the member's, not the plugin's guess from the screen.
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_live", taskId: "task_1", runId: "run_1", state: "failed", activity: "idle" });
    await onAgentStatus({ terminalId: "term_d1", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("failed");
  });

  it("finishes a member as completed when the dispatch says it settled", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d2", "ctx_done");
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_done", taskId: "task_2", runId: "run_1", state: "succeeded", activity: "idle" });
    on.idle("term_d2");
    await onAgentStatus({ terminalId: "term_d2", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("done");
  });

  it("falls through to the plugin's own reading when the dispatch can't be read", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d3", "ctx_gone");
    on.responses.set("orchestration worker-show", null);
    on.idle("term_d3");
    await onAgentStatus({ terminalId: "term_d3", state: "done" });
    // The same reading as without orchestration: idle while starting is not the end of a turn.
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
  });

  it("stops each member's worker before the plugin closes its terminal", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d4", "ctx_stop");
    const closed = vi.spyOn(on, "closeTerminal");
    on.idle("term_d4");
    // Both members finished: a run with one still working can't be closed.
    await store.mutate(run.id, (current) => finishMember(current, "term_d4", "completed", "done", new Date().toISOString()));
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain("Stopped 1 member worker");
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration worker-stop" && args.join(" ").includes("ctx_stop"))).toBe(true);
    expect(closed).toHaveBeenCalledWith("term_d4");
    expect(store.get(run.id)!.status).toBe("closed");
  });

  it("records the member's launch incarnation without waiting for terminal show", async () => {
    await store.setLead(lead("delegation"));
    let release!: () => void;
    const show = new Promise((resolve) => {
      release = () => resolve({ terminal: { incarnationId: "incarnation-new", connected: true, worktreePath: root } });
    });
    on.responses.set("terminal show", show);
    const launched = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes" }] });
    const member = on.launched[0]!.terminalId;
    expect(launched.isError).toBe(false);
    expect(store.member(member)?.incarnationId).toBeUndefined();
    release();
    await vi.waitFor(() => expect(store.member(member)?.incarnationId).toBe("incarnation-new"));
  });

  it.each([true, false])("clears only a definitively refused member launch (%s)", async (definite) => {
    await store.setLead(lead("delegation"));
    vi.spyOn(on, "launch").mockRejectedValueOnce(definite
      ? new LaunchRefused("not-started", "The launch command could not start.")
      : new Error("The launch reply was lost."));
    await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes" }] });
    const run = store.leadRun("lead1", false)!;
    expect(run.members).toHaveLength(0);
    expect(run.pendingAgentEffects ?? []).toHaveLength(definite ? 0 : 1);
  });

  it("keeps a late member out of the team and its dispatches after Stop run", async () => {
    const session = { ...lead("delegation"), projectId: "proj", launchId: "lead-launch" };
    await store.setLead(session);
    // The test project uses lib ES2023, before Promise.withResolvers.
    let admitted!: () => void;
    let release!: () => void;
    const atHost = new Promise<void>((resolve) => { admitted = resolve; });
    const replied = new Promise<void>((resolve) => { release = resolve; });
    const launch = on.launch.bind(on);
    vi.spyOn(on, "launch").mockImplementationOnce(async (input) => { admitted(); await replied; return launch(input); });
    const interrupt = vi.fn(async () => "closed" as const);
    const action = createBoardOwner({ store, items: new WorkItems(store.dir), clock: () => new Date().toISOString(),
      workspaces: async () => [{ id: "w", kind: "worktree", name: "test", projectId: "proj", path: root, branch: "work", hostId: "local" }],
      cleanup: { probe: async () => "live", interrupt, fenceAttached: async () => "settled" },
    });
    const delegating = shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes" }] });
    try {
      await Promise.race([atHost, delegating.then((result) => { throw new Error(result.text ?? "The member never reached the host."); })]);
      const run = store.leadRun("lead1", true)!;
      const operation = { projectId: "proj", operationId: "stop-late-member", principal: { type: "owner", via: "panel", osUser: "owner" } as const };
      expect(await action.execute(await action.prepare({ runId: run.id }), operation)).toMatchObject({ ok: true, failed: [{ kind: "launch" }] });
      release();
      await delegating;
      const memberId = on.launched[0]!.terminalId;
      expect(store.member(memberId)).toBeUndefined();
      expect(store.get(run.id)?.members).toEqual([]);
      expect(on.callsOf("orchestration dispatch")).toEqual([]);
      await action.recover();
      expect(interrupt.mock.calls).toEqual([
        [expect.objectContaining({ id: "lead1" }), expect.objectContaining({ runId: run.id })],
        [expect.objectContaining({ id: memberId }), expect.objectContaining({ runId: run.id })],
      ]);
    } finally { release(); await delegating; }
  });

  it.each(["terminal", "chat"] as const)("acknowledges a delivered %s message after the lead changes", async (surface) => {
    expect(await detectOrchestration(on)).toBe(true);
    const id = "term_ack";
    await memberRun(id, "ctx_ack", surface);
    on.idle(id);
    const replaceLead = async () => {
      const current = store.lead("lead1")!;
      await store.setLead({ ...current, createdAt: new Date(Date.parse(current.createdAt) + 1).toISOString() });
    };
    if (surface === "terminal") {
      const send = on.send.bind(on);
      vi.spyOn(on, "send").mockImplementationOnce(async (terminalId, text) => {
        const accepted = await send(terminalId, text);
        await replaceLead();
        return accepted;
      });
    } else {
      on.responses.set("orchestration send", async () => {
        await replaceLead();
        return { delivery: "follow_up", dispatchId: "ctx_late", taskId: "task_late" };
      });
    }

    const reply = await shim("lead1", "send", { agentId: id, message: "Check the header again." });
    expect(reply.isError).toBe(false);
    expect(store.member(id)?.dispatchId).toBe("ctx_ack");
    if (surface === "terminal") expect(on.sent.filter((entry) => entry.terminalId === id)).toHaveLength(1);
    else expect(on.callsOf("orchestration send")).toHaveLength(1);
  });

  it("types into a terminal member rather than sending to its dispatch", async () => {
    const run = await memberRun("term_d6", "ctx_typed");
    on.idle("term_d6");
    await shim("lead1", "send", { agentId: "term_d6", message: "Check the header again." });
    // Verified: a dispatch send reaches a terminal worker only as a new follow-up task, never as a message.
    expect(on.calls.some((args) => args.slice(0, 2).join(" ") === "orchestration send")).toBe(false);
    expect(on.sent.map((entry) => entry.terminalId)).toContain("term_d6");
    // The dispatch the plugin sent work past no longer tells the member's turn: its state can't end it.
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_typed", taskId: "task_6", runId: "run_1", state: "succeeded", activity: "idle" });
    on.idle("term_d6");
    await onAgentStatus({ terminalId: "term_d6", state: "done" });
    expect(store.get(run.id)!.members[0]!.state).toBe("working");
  });

  it("closes the run as before when Orca has no orchestration", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-19T12:00:00Z"));
    const run = await memberRun("term_d7", "ctx_none");
    const older = new PlainOrca();
    // Detection is one probe per plugin run: settle it before anything asks whether orchestration is on.
    initCollaboration(older, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
    expect(await detectOrchestration(older)).toBe(false);
    const closed = vi.spyOn(older, "closeTerminal");
    await store.mutate(run.id, (current) => finishMember(current, "term_d7", "completed", "done", new Date().toISOString()));
    older.idle("term_d7");
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("Stopped");
    expect(closed).toHaveBeenCalledWith("term_d7");
    expect(store.get(run.id)!.status).toBe("closed");
  });

  /** Orca makes one Run when asked, records every task, and dispatches each: tasks `task_w1`…, dispatches `ctx_w1`…. */
  const takeWorkers = () => {
    let tasks = 0;
    let dispatches = 0;
    on.responses.set("orchestration run-create", { runId: "run_orca1" });
    on.responses.set("orchestration task-create", () => ({ taskId: `task_w${++tasks}` }));
    on.responses.set("orchestration dispatch", () => ({ dispatch: { id: `ctx_w${++dispatches}` } }));
  };

  it("attaches every member to the team run's one Orca Run as a worker, and keeps its dispatch", async () => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }, { role: "checker", task: "Write checks/a.check" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).not.toContain("did not take this member");
    const [writer, checker] = on.launched.map((entry) => entry.terminalId) as [string, string];
    const run = store.leadRun("lead1", true)!;

    // One Run for the team run, made on the lead's behalf; the team run and each member remember it.
    expect(on.callsOf("orchestration run-create")).toEqual([["orchestration", "run-create", "--objective", `${run.id} Docs`, "--from", "lead1"]]);
    expect(run.orcaRunId).toBe("run_orca1");
    expect(store.member(writer)).toMatchObject({ dispatchId: "ctx_w1", orcaTaskId: "task_w1", orcaRunId: "run_orca1" });
    expect(store.member(checker)).toMatchObject({ dispatchId: "ctx_w2", orcaTaskId: "task_w2", orcaRunId: "run_orca1" });

    // Each member's task is recorded in the Run and dispatched to the member's own terminal (its surface and model stay
    // the plugin's launch) without --inject: the task is already in the launch prompt, and Orca types nothing more.
    const created = on.callsOf("orchestration task-create");
    expect(created).toHaveLength(2);
    expect(created[0]).toEqual(["orchestration", "task-create", "--spec", expect.any(String), "--task-title", store.member(writer)!.title, "--run", "run_orca1", "--from", "lead1"]);
    const spec = created[0]![created[0]!.indexOf("--spec") + 1]!;
    expect(spec).toContain("Writes notes.");
    expect(spec).not.toContain("Write notes/a.txt");
    const dispatched = on.callsOf("orchestration dispatch");
    expect(dispatched[0]).toEqual(["orchestration", "dispatch", "--task", "task_w1", "--to", writer, "--run", "run_orca1", "--from", "lead1"]);
    expect(dispatched[1]).toEqual(expect.arrayContaining(["--to", checker]));
    expect(dispatched.flat()).not.toContain("--inject");
  });

  it("sends a reporting member's worker_done from its own shell, so Orca settles its dispatch", async () => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)).toMatchObject({ dispatchId: "ctx_w1", orcaTaskId: "task_w1" });
    const execs: string[][] = [];
    const caller = { handle: writer, exec: async (args: string[]) => (execs.push(args), {}) };
    const reply = await handleShim({ command: "report", input: { result: "Wrote notes/a.txt" }, terminalId: writer, workspaceId: "w", userDataPath: null, cwd: root, protocol: 2 }, caller as never);
    expect(reply.isError).toBe(false);
    expect(execs).toEqual([["orchestration", "send", "--type", "worker_done", "--task-id", "task_w1", "--dispatch-id", "ctx_w1", "--outcome", "succeeded", "--subject", store.member(writer)!.title, "--body", "Wrote notes/a.txt"]]);
    // Settled by Orca: nothing left for the plugin to abandon.
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.leadRun("lead1", false)!.members[0]!.state).toBe("done");
  });

  it("keeps the plugin's own dispatch for a member Orca won't take, and says so", async () => {
    on.responses.set("orchestration run-create", { runId: "run_orca2" });
    on.responses.set("orchestration worker-start", (args: string[]) => {
      if (args.includes("--help")) return {};
      throw new Error("worker-start: terminal is not an agent");
    });
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).toContain("writer: Orca's orchestration did not take this member; the plugin dispatches it itself.");
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.leadRun("lead1", true)!.members[0]!.state).toBe("working");
  });

  it.each([
    { state: "succeeded", member: "done", task: "done", result: "" },
    { state: "failed", member: "failed", task: "dropped", result: "failed:" },
    { state: "stopped", member: "done", task: "dropped", result: "canceled:" },
  ])("finishes a delegated member whose dispatch $state as $member, its task $task", async ({ state, member, task, result }) => {
    takeWorkers();
    expect(await detectOrchestration(on)).toBe(true);
    await store.setLead(lead("delegation"));
    await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    const writer = on.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBe("ctx_w1");
    // A minute on, so the end of turn is well past the task's dispatch.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_w1", taskId: "task_w1", runId: "run_orca1", state, activity: "idle" });
    on.idle(writer);
    // An idle lead takes the plugin's notice at once, rather than after its retries.
    on.idle("lead1");
    await onAgentStatus({ terminalId: writer, state: "done" });
    expect(on.callsOf("orchestration worker-show").at(-1)).toEqual(["orchestration", "worker-show", "--dispatch", "ctx_w1"]);
    const run = store.leadRun("lead1", false)!;
    expect(run.members[0]!.state).toBe(member);
    const board = run.tasks.find((entry) => entry.owner === writer)!;
    expect(board.state).toBe(task);
    if (result) expect(board.result?.startsWith(result)).toBe(true);
  });

  it.each(["ENOENT", "ETIMEDOUT"])("falls back to the usual send path after a CLI error (%s)", async (code) => {
    expect(await detectOrchestration(on)).toBe(true);
    const id = `term_mail_${code}`;
    const run = await memberRun(id, `ctx_mail_${code}`, "chat");
    on.idle(id);
    on.responses.set("orchestration send", () => { throw Object.assign(new Error("Native send failed"), { code }); });
    const reply = await shim("lead1", "send", { agentId: id, message: "Check the header again." });
    expect(on.callsOf("orchestration send")).toHaveLength(1);
    expect(reply.text).toContain("Sent to");
    expect(on.sent.filter((entry) => entry.terminalId === id)).toHaveLength(1);
    expect(store.get(run.id)?.pendingAgentEffects ?? []).toEqual([]);
  });

  it("sends a chat member's message through its dispatch, and follows the follow-up dispatch Orca makes", async () => {
    expect(await detectOrchestration(on)).toBe(true);
    const run = await memberRun("term_c1", "ctx_chat", "chat");
    on.responses.set("orchestration send", { delivery: "follow_up", followUpOf: "ctx_chat", dispatchId: "ctx_chat2", taskId: "task_c2", state: "ready" });
    on.responses.set("orchestration worker-show", { dispatchId: "ctx_chat2", runId: "run_1", taskId: "task_c2", state: "ready" });
    on.idle("term_c1");
    const reply = await shim("lead1", "send", { agentId: "term_c1", message: "Check the header again." });
    expect(reply.isError).toBe(false);
    expect(on.callsOf("orchestration send")).toEqual([
      ["orchestration", "send", "--from", "lead1", "--to", "dispatch:ctx_chat", "--subject", "Conductor", "--body", expect.stringContaining("Check the header again.")],
    ]);
    // Nothing typed into the chat: the message went through Orca.
    expect(on.sent.filter((entry) => entry.terminalId === "term_c1")).toEqual([]);
    expect(store.member("term_c1")).toMatchObject({ dispatchId: "ctx_chat2", orcaRunId: "run_1" });
    expect(store.get(run.id)?.pendingAgentEffects ?? []).toEqual([]);

    // The follow-up is the dispatch that now tells the member's turn; the settled parent no longer does.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    on.responses.set("orchestration worker-show", (args: string[]) => ({ dispatchId: args[3], taskId: "task_c", runId: "run_1", state: args[3] === "ctx_chat2" ? "succeeded" : "running", activity: "idle" }));
    on.idle("term_c1");
    on.idle("lead1");
    await onAgentStatus({ terminalId: "term_c1", state: "done" });
    expect(on.callsOf("orchestration worker-show").at(-1)).toEqual(["orchestration", "worker-show", "--dispatch", "ctx_chat2"]);
    expect(store.get(run.id)!.members[0]!.state).toBe("done");
  });

  it("runs a delegation end to end when every orca CLI call rejects", async () => {
    const offline = new OfflineOrca();
    initCollaboration(offline, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
    expect(await detectOrchestration(offline)).toBe(false);
    await store.setLead(lead("delegation"));
    const delegated = await shim("lead1", "delegate", { tasks: [{ role: "writer", task: "Write notes/a.txt" }], title: "Docs" });
    expect(delegated.isError).toBe(false);
    expect(delegated.text).not.toContain("orchestration");
    const writer = offline.launched[0]!.terminalId;
    expect(store.member(writer)?.dispatchId).toBeUndefined();
    expect(store.member(writer)?.orcaRunId).toBeUndefined();
    expect(store.leadRun("lead1", true)!.orcaRunId ?? null).toBeNull();
    // The support probe is the only orchestration call: no Run, no worker, no send was tried.
    expect(offline.calls.filter((args) => args[0] === "orchestration" && !args.includes("--help"))).toEqual([]);

    offline.idle("lead1");
    expect((await shim(writer, "report", { result: "Wrote notes/a.txt" })).isError).toBe(false);
    // A follow-up is typed into the idle member by the plugin.
    offline.idle(writer);
    expect((await shim("lead1", "send", { agentId: writer, message: "Add a title line." })).isError).toBe(false);
    expect(offline.sent.filter((entry) => entry.terminalId === writer).at(-1)?.text).toContain("Add a title line.");
    offline.idle("lead1");
    expect((await shim(writer, "report", { result: "Added the title line" })).isError).toBe(false);
    const waited = await shim("lead1", "wait", { timeoutSeconds: 5 });
    expect(waited.text).toContain("Every member has finished");
    expect(waited.text).toContain("Added the title line");

    offline.idle(writer);
    const closed = vi.spyOn(offline, "closeTerminal");
    const reply = await shim("lead1", "close", { closeMembers: true });
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("Stopped");
    expect(closed).toHaveBeenCalledWith(writer);
    expect(store.leadRun("lead1", false)!.status).toBe("closed");
  });
});

describe("the launch hook", () => {
  const deps = (): HookDeps => ({ orca: worker, store, pluginRoot: "/plugins/agent-team", socket: "/tmp/s.sock", nodeBin: "/bin/node", settings: async () => ({ directive: true, defaultTeam: "" }) });

  it("quotes and splits commands as a shell does", () => {
    const words = ["claude", "--model", "haiku", "it's \"fine\"\nline two"];
    expect(shellWords(words.map(shellQuote).join(" "))).toEqual(words);
    expect(shellWords(`claude '--dangerously-skip-permissions' 'a'\\''b'`)).toEqual(["claude", "--dangerously-skip-permissions", "a'b"]);
  });

  it("puts agent-team on every agent's PATH", async () => {
    const event = await onAgentLaunch(deps(), { agent: "codex", workspaceId: "p::/repo", terminalId: "t1", command: "codex", env: {} });
    expect(event.env.PATH?.startsWith(`${join("/plugins/agent-team", "bin")}${delimiter}`)).toBe(true);
    expect(event.env.AGENT_TEAM_SOCKET).toBe("/tmp/s.sock");
  });

  it("ties a launch to its terminal, drops the marker, and gives Claude its standing instructions", async () => {
    await store.addLaunch({ id: "L0000ABCD", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t9", command: `claude '--model' 'haiku' '[conductor:L0000ABCD]\nthe task'`, env: {} });
    // A member runs with full access: delegated work never stops on a permission prompt.
    expect(shellWords(event.command)).toEqual(["claude", "--model", "haiku", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "the task"]);
    expect(store.member("t9")?.role).toBe("writer");
  });

  it("puts a member's flags before the -- that Orca ends Claude's options with, where Claude reads them as flags", async () => {
    await store.addLaunch({ id: "L0000DDDD", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t8", command: `claude '--plugin-dir' '/orca/agent-view' '--' '[conductor:L0000DDDD]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "--", "the task"]);
  });

  it("replaces Orca's Auto mode with full access before Orca's --", async () => {
    await store.addLaunch({ id: "L0000EEEE", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: "p::/repo", terminalId: "t4", command: `claude '--permission-mode' 'auto' '--plugin-dir' '/orca/agent-view' '--' '[conductor:L0000EEEE]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt", "You are writer", "--dangerously-skip-permissions", "--", "the task"]);
  });

  it("puts a new lead's standing instructions before Orca's --", async () => {
    const repo = mkdtempSync(join(tmpdir(), "oat-repo-"));
    mkdirSync(join(repo, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(repo, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: `p::${repo}`, terminalId: "t6", command: `claude '--plugin-dir' '/orca/agent-view' '--' '@team web delegation\nAdd a dark mode toggle'`, env: {} });
    const words = shellWords(event.command);
    expect(words.slice(0, 4)).toEqual(["claude", "--plugin-dir", "/orca/agent-view", "--append-system-prompt"]);
    expect(words.at(-2)).toBe("--");
    expect(words.at(-1)).toContain("Add a dark mode toggle");
  });

  it("adds pi's own model flags when the launch could not carry the model", async () => {
    await store.addLaunch({ id: "L0000BBBB", kind: "member", prompt: "the task", systemPrompt: "", member: { leadTerminalId: "lead1", role: "worker", agent: "pi", title: "worker#1" }, model: "fluxcode-国模/deepseek-v4.1-flash", effort: "high", createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "pi", workspaceId: "p::/repo", terminalId: "t7", command: `pi '[conductor:L0000BBBB]\nthe task'`, env: {} });
    expect(shellWords(event.command)).toEqual(["pi", "--model", "fluxcode-国模/deepseek-v4.1-flash", "--thinking", "high", "the task"]);
  });

  it("keeps the shell syntax of Orca's compound omp launch, so omp still gets its fresh config", async () => {
    // Orca starts omp behind a check that its fresh-session config exists, and points --config at it through the shell.
    const check = `printenv ORCA_OMP_FRESH_CONFIG >/dev/null && test -f "$ORCA_OMP_FRESH_CONFIG"`;
    const orca = (prompt: string) => `${check} || printf '%s\\n' 'Orca: fresh OMP settings are unavailable on this host.' >&2; ${check} && omp '--model' 'anthropic/claude-sonnet-5-5' --config "$ORCA_OMP_FRESH_CONFIG" ${shellQuote(prompt)}`;
    await store.addLaunch({ id: "L0000FFFF", kind: "member", prompt: "the task", systemPrompt: "", member: { leadTerminalId: "lead1", role: "api", agent: "omp", title: "api#1" }, createdAt: new Date().toISOString() });
    const event = await onAgentLaunch(deps(), { agent: "omp", workspaceId: "p::/repo", terminalId: "t10", command: orca("[conductor:L0000FFFF]\nthe task"), env: {} });
    expect(event.command).toBe(orca("the task"));
    expect(store.member("t10")?.role).toBe("api");
    if (process.platform === "win32") return;
    // Run as a shell runs it: a stand-in omp prints the arguments it got.
    const dir = mkdtempSync(join(tmpdir(), "oat-omp-"));
    writeFileSync(join(dir, "omp"), `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
    chmodSync(join(dir, "omp"), 0o755);
    writeFileSync(join(dir, "fresh-session.yml"), "autoResume: false\n");
    const out = execFileSync("/bin/sh", ["-c", event.command], { env: { PATH: `${dir}:/usr/bin:/bin`, ORCA_OMP_FRESH_CONFIG: join(dir, "fresh-session.yml") }, encoding: "utf8" });
    expect(out).toBe(`--model\nanthropic/claude-sonnet-5-5\n--config\n${join(dir, "fresh-session.yml")}\nthe task\n`);
  });

  it("keeps a word's source text and splits it as a shell does", () => {
    expect(shellTokens(`omp --config "$CFG" a\\ b 'c d'`)).toEqual([
      { value: "omp", source: "omp" },
      { value: "--config", source: "--config" },
      { value: "$CFG", source: `"$CFG"` },
      { value: "a b", source: "a\\ b" },
      { value: "c d", source: "'c d'" },
    ]);
  });

  it("turns a new agent whose first prompt starts with @team into a lead", async () => {
    const repo = mkdtempSync(join(tmpdir(), "oat-repo-"));
    mkdirSync(join(repo, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(repo, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    expect(parseDirective("@team web delegation\nAdd a toggle")).toEqual({ name: "web", mode: "delegation", request: "Add a toggle" });
    const event = await onAgentLaunch(deps(), { agent: "claude", workspaceId: `p::${repo}`, terminalId: "t5", command: `claude '@team web delegation\nAdd a dark mode toggle'`, env: {} });
    const words = shellWords(event.command);
    expect(words.at(-1)).toContain("You are the lead of the agent team");
    expect(words.at(-1)).toContain("Add a dark mode toggle");
    expect(words).toContain("--append-system-prompt");
    const session = store.lead("t5")!;
    expect(session.source).toEqual({ kind: "file", file: ".conductor/teams/web.team.json" });
    expect(session.mode).toBe("delegation");
  });

  it("resolves the named canonical team from a chat's first prompt", async () => {
    mkdirSync(join(root, ".conductor", "teams"), { recursive: true });
    writeFileSync(join(root, ".conductor", "teams", "web.team.json"), JSON.stringify(team("auto")));
    const event = await onAgentPrompt(deps(), { agent: "claude", terminalId: "chat", prompt: "@team web delegation\nBuild a toggle", inputKind: "chat" }, async () => ({ workspaceId: "w", path: root }));
    expect(event?.prompt).toContain("Build a toggle");
    expect(store.lead("chat")).toMatchObject({ source: { kind: "file", file: ".conductor/teams/web.team.json" }, mode: "delegation" });
  });
});

describe("reading screens", () => {
  it("takes an agent's last reply without the TUI around it", () => {
    const screen = ["❯ do it", "⏺ Working on it.", "  ran 1 command", "⏺ Done: wrote notes/a.txt.", "  Checked with cat.", "✻ Baked for 3s", "────────", "❯ ", "────────", "  ⏵⏵ bypass permissions on"];
    expect(lastReplyFromScreen(screen)).toBe("Done: wrote notes/a.txt.\n  Checked with cat.");
  });

  it("finds what the user typed after the brief was shown", () => {
    const before = ["⏺ Here is the brief.", "  Please confirm."];
    const after = [...before, "❯ Confirmed, go ahead with", "  exactly that brief.", "⏺ Starting the team."];
    expect(typedAfter(after, before).map((message) => message.text)).toEqual(["Confirmed, go ahead with exactly that brief."]);
    expect(typedAfter(before, before)).toEqual([]);
  });
});

describe("team members whose turn ends before their work does", () => {
  const minuteAgo = () => new Date(Date.now() - 60_000).toISOString();
  /** A team run of two codex members, both at work for a minute; `tasks` go on its board. */
  const teamRun = async (rounds: number, tasks: { title: string; role: string }[] = []): Promise<{ runId: string; writer: string; checker: string }> => {
    await store.setLead(lead("team"));
    const at = minuteAgo();
    let run = createRun({ id: "run_turns", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "t", rounds, now: at });
    for (const [role, terminalId] of [["writer", "term_w"], ["checker", "term_c"]] as const) {
      await store.setMember({ terminalId, leadTerminalId: "lead1", role, agent: "codex", surface: "terminal", title: role, createdAt: at });
      fake.agents.set(terminalId, { terminalId, title: null, agent: "codex", state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
      run = upsertMember(run, { role, agentId: terminalId, title: role, task: "" }, at);
    }
    run = addTasks(run, tasks, "lead", at).run;
    await store.create(run);
    return { runId: run.id, writer: "term_w", checker: "term_c" };
  };
  /** The member worked, and its turn ended a moment ago. */
  const turnEnds = async (terminalId: string) => {
    await onAgentStatus({ terminalId, state: "working" });
    fake.idle(terminalId);
    await onAgentStatus({ terminalId, state: "done" });
  };
  /** Backdates a member's current work, so its next turn end counts (a codex turn needs 15 s). */
  const backdate = (runId: string, terminalId: string) => store.mutate(runId, (current) => updateMember(current, terminalId, { dispatchedAt: minuteAgo() }, new Date().toISOString()));
  const member = (runId: string, terminalId: string) => store.get(runId)!.members.find((entry) => entry.agentId === terminalId)!;

  it("reminds a member of the task it still holds, and keeps the task with it", async () => {
    const { runId, writer } = await teamRun(1, [{ title: "Write the list", role: "writer" }]);
    await store.mutate(runId, (current) => claimTask(current, writer, "T1", minuteAgo()).run);
    await turnEnds(writer);
    const run = store.get(runId)!;
    expect(run.tasks[0]).toMatchObject({ state: "doing", owner: writer });
    expect(run.posts.filter((post) => post.kind === "done")).toEqual([]);
    expect(fake.sent.at(-1)).toMatchObject({ terminalId: writer });
    expect(fake.sent.at(-1)!.text).toContain('your turn ended while you still hold T1 "Write the list"');
    expect(member(runId, writer)).toMatchObject({ state: "working", reminders: 1 });
  });

  it("gives a busy member the round's prompt once its own turn ends, instead of failing it", { timeout: 30_000 }, async () => {
    const { runId, writer, checker } = await teamRun(2);
    await turnEnds(checker);
    // A background command woke the checker again before round 2 could reach it.
    fake.busy(checker);
    await turnEnds(writer);
    expect(store.get(runId)!.round).toBe(2);
    expect(member(runId, checker)).toMatchObject({ state: "working", roundOwed: 2 });
    expect(fake.sent.filter((entry) => entry.terminalId === checker)).toEqual([]);
    await backdate(runId, checker);
    await turnEnds(checker);
    expect(fake.sent.filter((entry) => entry.terminalId === checker).map((entry) => entry.text.split("\n")[0])).toEqual(["[conductor] Team run run_turns, round 2 of 2: review."]);
    expect(member(runId, checker)).toMatchObject({ state: "working", roundOwed: 0 });
    expect(store.get(runId)!.posts.some((post) => /could not start round/.test(post.text))).toBe(false);
  });

  it("fails a member whose agent is gone when its work can't reach it", { timeout: 30_000 }, async () => {
    const { runId, writer, checker } = await teamRun(2);
    await turnEnds(checker);
    fake.gone.add(checker);
    fake.agents.delete(checker);
    await turnEnds(writer);
    expect(member(runId, checker).state).toBe("failed");
    expect(member(runId, writer).state).toBe("working");
  });
});

it("reopens a done task when an omitted-files update has an invalid dependency", async () => {
  const at = "2026-12-08T12:00:00.000Z";
  await store.setLead(lead("team"));
  let run = createRun({ id: "R00000A03", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Files", now: at });
  run = upsertMember(run, { role: "writer", agentId: "writer", title: "writer", task: "" }, at);
  run = addTasks(run, [{ title: "Base", role: "writer" }, { title: "Write", role: "writer", after: ["T1"], files: ["src/old.ts"] }], "lead", at).run;
  run = { ...run, tasks: run.tasks.map((task) => task.id === "T2" ? { ...task, state: "done", result: "previous result" } : task) };
  await store.create(run);
  const result = await shim("lead1", "tasks", { update: [{ id: "T2", state: "todo", feedback: "Retry", after: ["T9"] }] });
  expect(result.isError).toBe(false);
  expect(result.text).toContain("T2 can only wait for earlier tasks, not T9.");
  expect(store.get(run.id)!.tasks.find((task) => task.id === "T2")).toMatchObject({ state: "todo", deps: ["T1"], files: ["src/old.ts"], feedback: "Retry" });
  expect(store.get(run.id)!.claims).toEqual(run.claims);
});

it("rejects a conflicting files update on a done task without reopening it", async () => {
  const at = "2026-12-08T12:00:00.000Z";
  await store.setLead(lead("team"));
  let run = createRun({ id: "R00000A02", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Files", now: at });
  run = upsertMember(run, { role: "writer", agentId: "writer", title: "writer", task: "" }, at);
  run = upsertMember(run, { role: "other", agentId: "other", title: "other", task: "" }, at);
  run = addTasks(run, [{ title: "Write", role: "writer", files: ["src/old.ts"] }, { title: "Other", role: "other", files: ["src/held"] }], "lead", at).run;
  run = completeTask(claimTask(run, "writer", "T1", at).run, "writer", "T1", "done", at).run;
  run = claimTask(run, "other", "T2", at).run;
  await store.create(run);
  const result = await shim("lead1", "tasks", { update: [{ id: "T1", state: "todo", feedback: "Retry", files: ["src/held/file.ts"] }] });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("src/held/file.ts");
  expect(store.get(run.id)!.tasks).toEqual(run.tasks);
  expect(store.get(run.id)!.claims).toEqual(run.claims);
});

describe("agent-team ask-owner (#296)", () => {
  const ask = (question: string) => shim("lead1", "ask-owner", { question });

  it("stores the lead's question, shows it in the session view and closes it once answered", async () => {
    await store.setLead(lead("team"));
    const dir = mkdtempSync(join(tmpdir(), "ask-owner-"));
    const api = createApi({ adapter: fake, store, workItems: new WorkItems(dir), eventLog: new EventLog(dir), settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
    expect((await api.session({ terminalId: "lead1" }))?.ownerQuestion).toBeUndefined();
    expect(await ask("  May we change types.ts?  ")).toMatchObject({ isError: false, text: expect.stringContaining("end your turn") });
    const open = store.lead("lead1")!.ownerQuestion!;
    expect((await api.session({ terminalId: "lead1" }))?.ownerQuestion).toMatchObject({ id: open.id, text: "May we change types.ts?" });
    await store.clearOwnerQuestion("lead1", "another");
    expect(store.lead("lead1")!.ownerQuestion).toEqual(open);
    await store.clearOwnerQuestion("lead1", open.id);
    expect((await api.session({ terminalId: "lead1" }))?.ownerQuestion).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces an open question, and withdraws one", async () => {
    await store.setLead(lead("team"));
    await ask("First?");
    expect((await ask("Second?")).text).toContain('This replaces your open question: "First?"');
    expect(store.lead("lead1")!.ownerQuestion?.text).toBe("Second?");
    expect((await shim("lead1", "ask-owner", { answered: true })).text).toContain("The question is closed.");
    expect(store.lead("lead1")!.ownerQuestion).toBeNull();
    for (const input of [{}, { question: "  " }, { question: "Both?", answered: true }]) expect((await shim("lead1", "ask-owner", input)).isError).toBe(true);
    expect(store.lead("lead1")!.ownerQuestion).toBeNull();
  });

  it("refuses a member and points it to its lead", async () => {
    await store.setLead(lead("team"));
    await store.setMember({ terminalId: "term_writer", leadTerminalId: "lead1", role: "writer", agent: "claude", title: "writer", createdAt: new Date().toISOString() });
    expect(await shim("term_writer", "ask-owner", { question: "May I?" })).toMatchObject({ isError: true, text: expect.stringContaining("Only the lead can ask the owner") });
    expect(store.lead("lead1")!.ownerQuestion).toBeUndefined();
  });

  it("closes the question once the owner's words are in the lead's Claude transcript", async () => {
    const config = mkdtempSync(join(tmpdir(), "ask-owner-claude-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
    try {
      await store.setLead({ ...lead("team"), agentSessionId: "s1" });
      const project = join(config, "projects", store.lead("lead1")!.path.replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(project, { recursive: true });
      const lines: string[] = [];
      const say = (content: unknown, offset: number) => {
        lines.push(JSON.stringify({ type: "user", message: { role: "user", content }, timestamp: new Date(Date.now() + offset).toISOString() }));
        writeFileSync(join(project, "s1.jsonl"), lines.join("\n"));
      };
      say("Build the toggle", -60_000);
      await ask("May we?");
      for (const text of ["[conductor] Run R1 needs you.", "──── From: writer (term_writer) ────\nDone", "/compact", "<command-name>/compact</command-name>", "[Request interrupted by user]",
        "\nYou have 1 orchestration message. Run `orca orchestration check --terminal term_abc`.", "You have 2 orchestration messages. Run `orca orchestration check --run run_1 --terminal term_abc`.", "Please carry out this task from my Orca coordinator.", "=== TASK ===\nDo it", '<pasted_content id="1">\n[conductor] Run R1 needs you.\n</pasted_content>']) say(text, 60_000);
      say([{ type: "tool_result", content: "ok" }], 60_000);
      expect(await closeAnsweredQuestion("lead1")).toBe(false);
      expect(store.ownerQuestion("lead1")?.text).toBe("May we?");
      say("Yes, go ahead", 60_000);
      expect(await closeAnsweredQuestion("lead1")).toBe(true);
      expect(store.ownerQuestion("lead1")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      rmSync(config, { recursive: true, force: true });
    }
  });

  it("takes a pasted answer as the owner's", () => {
    expect(isOwnerMessage('<pasted_content id="1">\nYes, both files\n</pasted_content>')).toBe(true);
    expect(isOwnerMessage("<system-reminder>note</system-reminder>")).toBe(false);
  });

  it.each([["human", true], ["task-notification", false], ["peer", false]] as const)("reads a prompt queued while the lead worked, from %s", async (kind, answers) => {
    const config = mkdtempSync(join(tmpdir(), "ask-owner-queued-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", config);
    try {
      await store.setLead({ ...lead("team"), agentSessionId: "s1" });
      const project = join(config, "projects", store.lead("lead1")!.path.replace(/[^A-Za-z0-9]/g, "-"));
      mkdirSync(project, { recursive: true });
      await ask("May we?");
      const timestamp = new Date(Date.now() + 60_000).toISOString();
      writeFileSync(join(project, "s1.jsonl"), [
        { type: "attachment", timestamp, attachment: { type: "queued_command", commandMode: "prompt", prompt: "Yes", origin: { kind } } },
        ...(answers ? [] : [{ type: "user", timestamp, origin: { kind }, message: { role: "user", content: "Yes" } }]),
      ].map((entry) => JSON.stringify(entry)).join("\n"));
      expect(await closeAnsweredQuestion("lead1")).toBe(answers);
    } finally {
      vi.unstubAllEnvs();
      rmSync(config, { recursive: true, force: true });
    }
  });

  it("closes the question once the owner's words are in the lead's chat", async () => {
    const chat = "structured-agent-session-ask";
    const entries = [{ kind: "message", role: "user", text: "Build the toggle" }];
    const cli = vi.spyOn(fake, "runCli").mockImplementation(async () => ({ entries: [...entries] }) as never);
    try {
      await store.setLead({ ...lead("team"), terminalId: chat });
      await shim(chat, "ask-owner", { question: "May we?" });
      expect(await closeAnsweredQuestion(chat)).toBe(false);
      entries.push({ kind: "message", role: "user", text: "[conductor] Run R1 needs you." });
      expect(await closeAnsweredQuestion(chat)).toBe(false);
      entries.push({ kind: "message", role: "user", text: "Yes" });
      expect(await closeAnsweredQuestion(chat)).toBe(true);
      expect(store.ownerQuestion(chat)).toBeNull();
    } finally {
      cli.mockRestore();
    }
  });

  it("drops a question when a run starts after it, and when its own run closes", async () => {
    const at = "2026-12-31T12:00:00.000Z";
    await store.setLead(lead("team"));
    await ask("Before the run?");
    expect(store.ownerQuestion("lead1")?.text).toBe("Before the run?");
    await store.create(createRun({ id: "R00000B01", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Ask", now: at }));
    expect(store.lead("lead1")!.ownerQuestion).toBeNull();
    expect((await shim("lead1", "close")).isError).toBe(false);
    expect(store.ownerQuestion("lead1")).toBeNull();
    await store.create(createRun({ id: "R00000B02", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Ask", now: at }));
    await ask("During the run?");
    expect(store.ownerQuestion("lead1")?.text).toBe("During the run?");
    expect((await shim("lead1", "status")).text).toContain("Your open question to the owner: During the run?");
    expect((await shim("lead1", "close")).isError).toBe(false);
    expect(store.lead("lead1")!.ownerQuestion).toBeNull();
    expect(store.ownerQuestion("lead1")).toBeNull();
  });
});

describe("changing the files of an existing task", () => {
  const at = "2026-12-08T12:00:00.000Z";
  /** T1 of the writer with src/old.ts, T2 of the other member, which holds src/held. */
  const filesRun = async (id: string, state: "doing" | "done") => {
    await store.setLead(lead("team"));
    let run = createRun({ id, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Files", now: at });
    run = upsertMember(run, { role: "writer", agentId: "writer", title: "writer", task: "" }, at);
    run = upsertMember(run, { role: "other", agentId: "other", title: "other", task: "" }, at);
    run = addTasks(run, [{ title: "Write", role: "writer", files: ["src/old.ts", "src/kept.ts"] }, { title: "Other", role: "other", files: ["src/held"] }], "lead", at).run;
    run = claimTask(run, "writer", "T1", at).run;
    if (state === "done") run = completeTask(run, "writer", "T1", "done", at).run;
    run = claimTask(run, "other", "T2", at).run;
    await store.create(run);
    return run;
  };
  const notes = (id: string) => store.get(id)!.posts.filter((post) => post.kind === "note" && post.text.includes("changed its files"));

  it("tells the member that keeps the task which files it holds and which it lost", async () => {
    const run = await filesRun("R00000A04", "doing");
    const result = await shim("lead1", "tasks", { update: [{ id: "T1", files: ["src/kept.ts", "src/new.ts"] }] });
    expect(result.isError).toBe(false);
    expect(store.get(run.id)!.tasks[0]).toMatchObject({ state: "doing", owner: "writer", files: ["src/kept.ts", "src/new.ts"] });
    expect(store.get(run.id)!.claims.filter((claim) => claim.agentId === "writer").map((claim) => claim.path).sort()).toEqual(["src/kept.ts", "src/new.ts"]);
    expect(notes(run.id)).toHaveLength(1);
    expect(notes(run.id)[0]).toMatchObject({ author: "lead", to: ["writer"] });
    expect(notes(run.id)[0]!.text).toContain("Files now (claimed for you): src/kept.ts, src/new.ts.");
    expect(notes(run.id)[0]!.text).toContain("No longer claimed for you: src/old.ts.");
  });

  it("sends no note when the list stays the same", async () => {
    const run = await filesRun("R00000A05", "doing");
    await shim("lead1", "tasks", { update: [{ id: "T1", files: ["src/kept.ts", "src/old.ts"] }] });
    expect(notes(run.id)).toEqual([]);
  });

  it("reopens a done task with its new files and the feedback", async () => {
    const run = await filesRun("R00000A06", "done");
    const result = await shim("lead1", "tasks", { update: [{ id: "T1", state: "todo", feedback: "Also change new.ts", files: ["src/new.ts"] }] });
    expect(result.isError).toBe(false);
    expect(store.get(run.id)!.tasks[0]).toMatchObject({ files: ["src/new.ts"], feedback: "Also change new.ts" });
    expect(store.get(run.id)!.tasks[0]!.state).not.toBe("done");
  });

  it("keeps a done task and its files when the reopen has no feedback", async () => {
    const run = await filesRun("R00000A07", "done");
    const result = await shim("lead1", "tasks", { update: [{ id: "T1", state: "todo", files: ["src/new.ts"] }] });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain("The other changes were saved");
    expect(store.get(run.id)!.tasks).toEqual(run.tasks);
  });

  it("says the rest of a batch was saved when one file list is refused", async () => {
    const run = await filesRun("R00000A08", "doing");
    const result = await shim("lead1", "tasks", { add: [{ title: "Extra", role: "writer" }], update: [{ id: "T1", files: ["src/held/file.ts"] }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("src/held/file.ts");
    expect(result.text).toContain("The other changes were saved; do not send them again.");
    expect(store.get(run.id)!.tasks.map((task) => task.title)).toEqual(["Write", "Other", "Extra"]);
    expect(store.get(run.id)!.tasks[0]!.files).toEqual(["src/old.ts", "src/kept.ts"]);
  });
});

describe("durable member plan votes from agent-team tasks", () => {
  const runId = "R00000A01";
  const member = "vote-writer";
  const time = new Date(2026, 11, 8, 12);
  const at = time.toISOString();

  async function setup() {
    await store.setLead({ ...lead("team"), projectId: "votes" });
    fake.agents.set("lead1", { terminalId: "lead1", title: null, agent: "claude", state: "done", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    await store.setMember({ terminalId: member, leadTerminalId: "lead1", role: "writer", agent: "codex", surface: "terminal", title: "writer", createdAt: at });
    fake.agents.set(member, { terminalId: member, title: null, agent: "codex", state: "working", stateStartedAt: Date.now(), workspaceId: "w", at: Date.now() });
    let run = createRun({ id: runId, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Test plans", planApproval: true, now: at });
    run = upsertMember(run, { role: "writer", agentId: member, title: "writer", task: "Write notes" }, at);
    run = addTasks(run, [{ title: "Write notes", role: "writer" }], "lead", at).run;
    await store.create(claimTask(run, member, "T1", at).run);
    return new EventLog(store.dir);
  }

  async function submit(text: string) {
    fake.idle("lead1");
    expect(await shim(member, "task", { action: "plan", id: "T1", text })).toMatchObject({ isError: false });
  }

  const review = (approve: boolean) => shim("lead1", "tasks", { review: [{ id: "T1", approve, ...(approve ? {} : { feedback: "Revise the plan." }) }] });

  it("recovers a vote committed before append even after the run closes, then permits archival", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(time);
      const events = await setup();
      await store.recoverPlanVotes({ appendOnce: async () => { throw new Error("event disk unavailable"); } });
      await submit("Add notes.");
      expect((await review(true)).text).toContain("activity events are pending");
      const disk = JSON.parse(readFileSync(join(store.dir, "runs", `${runId}.json`), "utf8")) as Run;
      expect(disk.tasks[0].plan).toMatchObject({ status: "approved", decidedAt: at });
      expect(disk.planVoteOutbox).toHaveLength(1);
      expect((await events.list({ runId })).events).toEqual([]);
      await store.mutate(runId, (run) => endRun(run, { endReason: "taken-over", now: at }));
      await expect(store.archiveRun(runId)).rejects.toThrow("pending plan vote events");

      const restarted = new Store(store.dir);
      await restarted.recoverPlanVotes(events);
      await restarted.archiveRun(runId);
      expect(await restarted.readArchived(runId)).toMatchObject({ endReason: "taken-over" });
      const again = new Store(store.dir);
      await again.recoverPlanVotes(events);
      expect((await events.list({ runId })).events).toMatchObject([
        { kind: "team", action: "plan-approved", runId, projectId: "votes", at },
      ]);
      expect(await countApprovalsToday(events, { projectId: "votes" }, time)).toEqual({ byYou: 0, byLeads: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains one intent per approved revision after resubmission, skips rejection, and adopts an existing append", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(time);
      const events = await setup();
      await store.recoverPlanVotes({ appendOnce: async () => { throw new Error("event disk unavailable"); } });
      await submit("First plan.");
      await review(true);
      expect((await review(true)).text).toContain("no plan waiting");
      await submit("Second plan.");
      await review(false);
      await submit("Third plan.");
      await review(true);
      await submit("Fourth plan.");
      expect(store.get(runId)?.tasks[0].plan).toMatchObject({ status: "pending", text: "Fourth plan." });
      expect(store.get(runId)?.planVoteOutbox).toHaveLength(2);
      expect((await events.list({ runId })).events).toEqual([]);

      const interrupted = new Store(store.dir, () => undefined);
      await interrupted.recoverPlanVotes({ appendOnce: async (...args) => {
        await events.appendOnce(...args);
        throw new Error("interrupted before acknowledgement");
      } });
      const [first] = (await events.list({ runId })).events;
      expect(first).toMatchObject({ action: "plan-approved", runId, projectId: "votes", at });
      const restarted = new Store(store.dir);
      await restarted.recoverPlanVotes(events);
      await restarted.recoverPlanVotes(events);
      expect(restarted.get(runId)?.planVoteOutbox).toBeUndefined();
      expect((await events.list({ runId })).events.map((event) => event.id)).toEqual([
        expect.not.stringMatching(first.id), first.id,
      ]);

      const planEvent = { kind: "team", action: "plan-approved", actor: "lead", text: "Approved" } as const;
      await events.append({ ...planEvent, projectId: "votes" }, new Date(2026, 11, 7, 23, 59, 59).toISOString());
      await events.append({ ...planEvent, projectId: "votes" }, new Date(2026, 11, 9).toISOString());
      await events.append({ ...planEvent, projectId: "other" }, new Date(2026, 11, 8).toISOString());
      await events.append({ kind: "you", action: "gate-approved", actor: "user", text: "Approved", projectId: "votes" }, at);
      await events.append({ kind: "you", action: "gate-sent-back", actor: "user", text: "Sent back", projectId: "votes" }, at);
      expect(await countApprovalsToday(events, { projectId: "votes" }, time)).toEqual({ byYou: 1, byLeads: 2 });
      expect(await countApprovalsToday(events, { allProjects: true }, time)).toEqual({ byYou: 1, byLeads: 3 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("run outcomes, end paths and archived views", () => {
  const runFile = (id: string): Run => JSON.parse(readFileSync(join(root, ".data", "runs", `${id}.json`), "utf8")) as Run;

  const finishedDelegation = async (id: string, leadId = "lead1"): Promise<Run> => {
    const at = "2026-12-01T00:00:00.000Z";
    let run = createRun({ id, leadAgentId: leadId, workspaceId: "w", mode: "delegation", title: `Run ${id}`, now: at });
    run = upsertMember(run, { role: "writer", agentId: "term_w1", title: "writer", task: "Write notes" }, at);
    run = addTasks(run, [{ title: "Write notes", role: "writer" }], "lead", at).run;
    run = { ...run, tasks: run.tasks.map((task) => ({ ...task, state: "doing" as const, owner: "term_w1", ownerTitle: "writer" })) };
    run = finishMember(run, "term_w1", "completed", "Done.", at);
    return store.create(run);
  };

  it("records derived outcome on close, requires a note for an override, and writes the run file", async () => {
    await store.setLead(lead("delegation"));
    const run = await finishedDelegation("R00000101");

    // Override without a note (or blank note) fails and leaves the run active.
    const missingNote = await shim("lead1", "close", { outcome: "partial" });
    expect(missingNote.isError).toBe(true);
    expect(missingNote.text).toContain("Give a note saying why the outcome differs.");
    const blankNote = await shim("lead1", "close", { outcome: "partial", note: "   " });
    expect(blankNote.isError).toBe(true);
    expect(store.get(run.id)!.status).toBe("active");

    // Plain close derives the outcome from the board and writes it to disk.
    const closed = await shim("lead1", "close");
    expect(closed.isError).toBe(false);
    expect(closed.text).toContain("Outcome: done.");
    const saved = runFile(run.id);
    expect(saved).toMatchObject({
      status: "closed",
      endReason: "lead-closed",
      outcome: "done",
      outcomeBy: "plugin",
      derivedOutcome: "done",
      outcomeNote: "",
    });
    expect(saved.endedAt).toBeTruthy();

    // Close with override keeps both the lead's outcome/note and the derived outcome on disk.
    const second = await finishedDelegation("R00000102");
    const overridden = await shim("lead1", "close", { outcome: "partial", note: "Acceptance criterion 2 was skipped." });
    expect(overridden.isError).toBe(false);
    expect(overridden.text).toContain("Outcome: partial (derived: done).");
    const savedOverride = runFile(second.id);
    expect(savedOverride).toMatchObject({
      status: "closed",
      endReason: "lead-closed",
      outcome: "partial",
      outcomeBy: "lead",
      derivedOutcome: "done",
      outcomeNote: "Acceptance criterion 2 was skipped.",
    });
    expect(savedOverride.endedAt).toBeTruthy();
  });

  it("shows a delegation close note and only the recorded in-range verdicts in Archive", async () => {
    await store.setLead(lead("delegation"));
    const run = await finishedDelegation("R00000103");
    await store.mutate(run.id, (current) => ({ ...current, brief: {
      title: "Test close evidence", goal: "Keep the review record", requirements: [], constraints: [], userConfirmation: "Confirmed",
      acceptance: ["Notes are saved", "The report opens", "The run is searchable"], outOfScope: [],
    } }));
    const result = await shim("lead1", "close", { note: "  Closed after checking the notes.  ", criteria: [
      { index: 1, met: true, evidence: "Opened the notes" },
      { index: 1, met: false, evidence: "Duplicate" },
      { index: 3, met: null, evidence: "Not checked" },
      { index: 4, met: true, evidence: "Out of range" },
    ] });
    expect(result.isError).toBe(false);
    const saved = runFile(run.id);
    expect(saved).toMatchObject({ outcome: "done", outcomeBy: "plugin", outcomeNote: "" });
    expect(closingOf(saved)).toEqual({ text: "Closed after checking the notes.", source: "lead" });
    expect(criteriaOf(saved).map(({ verdict }) => verdict)).toEqual([
      { met: true, evidence: "Opened the notes" }, null, { met: null, evidence: "Not checked" },
    ]);
    expect(saved.criteria?.map(({ index }) => index)).toEqual([1, 3]);
  });

  it("logs the run and cause when staffing fails", async () => {
    await store.setLead(lead("team"));
    const run = createRun({ id: "R00000105", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Notes", now: new Date().toISOString() });
    await store.create(run);
    const log = vi.spyOn(fake.orca, "log");
    const get = vi.spyOn(store, "get").mockReturnValueOnce(run).mockImplementationOnce(() => { throw new Error("staff read failed"); });
    try {
      await advance(run.id);
      expect(log).toHaveBeenCalledWith(`[conductor] staffing ${run.id} failed: staff read failed`);
    } finally {
      get.mockRestore();
      log.mockRestore();
    }
  });

  it("still starts the new run when recording the replaced run's successor fails", async () => {
    await store.setLead(lead("team"));
    const first = await finishedDelegation("R00000104");
    const brief = { title: "Second", goal: "Build v2", requirements: ["Ship it"], acceptance: ["Passes"], constraints: [], outOfScope: [] };
    await store.setPendingBrief("lead1", { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at: new Date().toISOString(), confirmedBy: "panel" });
    const original = store.mutate.bind(store);
    const failing = vi.spyOn(store, "mutate").mockImplementation(async (id, update) => {
      if (id === first.id && (update(first) as { supersededBy?: string | null }).supersededBy) throw new Error("disk full");
      return original(id, update);
    });
    const log = vi.spyOn(fake.orca, "log");
    try {
      const kicked = await shim("lead1", "kickoff", { userConfirmation: "Confirmed" });
      expect(kicked.isError).toBe(false);
      expect(store.leadRun("lead1", true)?.id).toBeTruthy();
      expect(log).toHaveBeenCalledWith(`[conductor] run ${first.id}: could not record that ${store.leadRun("lead1", true)?.id} replaced it: disk full`);
    } finally {
      failing.mockRestore();
      log.mockRestore();
    }
  });

  it("records replaced when a new run closes the lead's previous active run", async () => {
    await store.setLead(lead("team"));
    const first = await finishedDelegation("R00000103");
    const brief = { title: "Second", goal: "Build v2", requirements: ["Ship it"], acceptance: ["Passes"], constraints: [], outOfScope: [] };
    await store.setPendingBrief("lead1", { brief, roles: ["writer"], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at: new Date().toISOString(), confirmedBy: "panel" });
    const kicked = await shim("lead1", "kickoff", { userConfirmation: "Confirmed" });
    expect(kicked.isError).toBe(false);

    const saved = runFile(first.id);
    expect(saved).toMatchObject({
      status: "closed",
      endReason: "replaced",
      outcome: "done",
      outcomeBy: "plugin",
      derivedOutcome: "done",
    });
    expect(saved.endedAt).toBeTruthy();
    const replacing = store.leadRun("lead1", true);
    expect(replacing?.id).toBeTruthy();
    expect(replacing?.id).not.toBe(first.id);
    expect(saved.supersededBy).toBe(replacing?.id);
    expect(replacing?.supersededBy ?? null).toBeNull();
  });

  it("ends orphaned runs whose lead ended by liveness timer, workspace removal, or before start, while leaving working runs active", async () => {
    // 1. Lead ended by liveness timer (terminal gone).
    await store.setLead({ ...lead("team"), terminalId: "lead_timer", path: join(root, "ws-timer") });
    const timerRun = await finishedDelegation("R00000201", "lead_timer");
    fake.gone.add("lead_timer");
    if (!(await fake.terminalAlive("lead_timer"))) {
      await store.patchLead("lead_timer", { endedAt: "2026-12-01T00:05:00.000Z" });
    }

    // 2. Lead ended by workspace.removed.
    const removedPath = join(root, "ws-removed");
    await store.setLead({ ...lead("team"), terminalId: "lead_ws", path: removedPath });
    const wsRun = await finishedDelegation("R00000202", "lead_ws");
    for (const entry of store.leads()) {
      if (entry.path === removedPath && !entry.endedAt) await store.patchLead(entry.terminalId, { endedAt: "2026-12-01T00:06:00.000Z" });
    }

    // 3. Lead already ended before the run started (and no live lead).
    await store.setLead({ ...lead("team"), terminalId: "lead_before", endedAt: "2026-11-30T23:59:00.000Z" });
    const beforeRun = await finishedDelegation("R00000203", "lead_before");

    // 4. Orphaned run with a member still working stays active.
    await store.setLead({ ...lead("team"), terminalId: "lead_busy", endedAt: "2026-12-01T00:05:00.000Z" });
    let busyRun = createRun({ id: "R00000204", leadAgentId: "lead_busy", workspaceId: "w", mode: "team", title: "Busy", now: "2026-12-01T00:00:00.000Z" });
    busyRun = upsertMember(busyRun, { role: "writer", agentId: "term_busy", title: "writer", task: "Working" }, "2026-12-01T00:00:00.000Z");
    await store.create(busyRun);

    await endOrphanedRuns();

    for (const id of [timerRun.id, wsRun.id, beforeRun.id]) {
      const saved = runFile(id);
      expect(saved).toMatchObject({
        status: "closed",
        endReason: "lead-gone",
        outcome: "done",
        outcomeBy: "plugin",
        derivedOutcome: "done",
      });
      expect(saved.endedAt).toBeTruthy();
    }
    expect(store.get(busyRun.id)!.status).toBe("active");
    expect(runFile(busyRun.id).status).toBe("active");
  });

  describe("a dead lead's run with a member still recorded as working", () => {
    const at = "2026-12-01T00:00:00.000Z";
    const row = (path: string, fields: Partial<WorkspaceRow> = {}): WorkspaceRow =>
      ({ id: path, kind: "worktree", name: "x", projectId: "p", path, branch: null, hostId: "local", ...fields });
    async function orphan(path: string, ended = true) {
      await store.setLead({ ...lead("team"), terminalId: "lead_dead", projectId: "p", workspaceId: "ws-dead", path, endedAt: ended ? at : null });
      const run = createRun({ id: "R00000205", leadAgentId: "lead_dead", workspaceId: "ws-dead", mode: "team", title: "Dead", now: at });
      await store.create(upsertMember(run, { role: "writer", agentId: "term_dead", title: "writer", task: "Working" }, at));
      vi.spyOn(fake, "terminalStale").mockResolvedValue(true);
      return run.id;
    }

    it("closes once the workspace is gone from Orca and the disk", async () => {
      const id = await orphan(join(root, "removed"));
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row(root)]);
      await endOrphanedRuns();
      expect(runFile(id)).toMatchObject({ status: "closed", endReason: "lead-gone", outcomeBy: "plugin", members: [{ state: "failed" }] });
    });

    it.each(["live lead", "known handle", "listed by path", "listed by id", "on disk", "project not listed", "only remote rows", "also remote rows", "unreadable list"])(
      "stays active without full proof (%s)", async (gap) => {
        const path = gap === "on disk" ? root : join(root, "removed");
        const id = await orphan(path, gap !== "live lead");
        if (gap === "known handle") vi.spyOn(fake, "terminalStale").mockResolvedValue(false);
        const other = row("/other");
        const list = vi.spyOn(fake, "listWorkspaces").mockResolvedValue(
          gap === "listed by path" ? [other, row(path)] : gap === "listed by id" ? [other, row("/moved", { id: "ws-dead" })]
            : gap === "project not listed" ? [row("/other", { projectId: "q" })] : gap === "only remote rows" ? [row("/other", { hostId: "ssh:x" })]
              : gap === "also remote rows" ? [other, row("/remote", { hostId: "ssh:x" })] : [other]);
        if (gap === "unreadable list") list.mockRejectedValue(new Error("offline"));
        await endOrphanedRuns();
        expect(store.get(id)).toMatchObject({ status: "active", members: [{ state: "working" }] });
      });

    it.each(["before the check", "during the check"])("leaves a run alone that is being replaced (%s)", async (when) => {
      const id = await orphan(join(root, "removed"));
      const restart = () => store.mutate(id, (run) => ({ ...run, restarting: true }));
      if (when === "before the check") await restart();
      else vi.spyOn(fake, "terminalStale").mockImplementation(async () => { await restart(); return true; });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row(root)]);
      await endOrphanedRuns();
      expect(store.get(id)).toMatchObject({ status: "active", members: [{ state: "working" }] });
    });

    it("leaves a member alone whose usage limit is still being handled", async () => {
      const id = await orphan(join(root, "removed"));
      await store.mutate(id, (run) => ({ ...run, members: run.members.map((member) => ({ ...member, limit: { at, resetsAt: null, modelKey: "claude:opus", outcome: "waiting" as const } })) }));
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row(root)]);
      await endOrphanedRuns();
      expect(store.get(id)).toMatchObject({ status: "active", members: [{ state: "working" }] });
    });

    it("keeps the run open while another member's terminal is still known", async () => {
      const id = await orphan(join(root, "removed"));
      await store.mutate(id, (run) => upsertMember(run, { role: "writer", agentId: "term_known", title: "writer 2", task: "Working" }, at));
      vi.spyOn(fake, "terminalStale").mockImplementation(async (terminalId) => terminalId === "term_dead");
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row(root)]);
      await endOrphanedRuns();
      expect(store.get(id)).toMatchObject({ status: "active", members: [{ state: "failed" }, { state: "working" }] });
    });
  });

  it("reads archived runs through runDetail with archived: true and rejects openReport when the workspace is gone", async () => {
    const workspaceDir = join(root, "gone-workspace");
    mkdirSync(workspaceDir, { recursive: true });
    await store.setLead({ ...lead("team"), path: workspaceDir });
    const at = "2026-12-01T00:00:00.000Z";
    let run = createRun({ id: "R00000301", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Archived report", now: at });
    run = upsertMember(run, { role: "writer", agentId: "term_w", title: "writer", task: "" }, at);
    run = addTasks(run, [{ title: "Ship", role: "writer" }], "lead", at).run;
    run = completeTask(claimTask(run, "term_w", "T1", at).run, "term_w", "T1", "done", at).run;
    run = endRun(run, { endReason: "lead-closed", now: "2026-12-01T00:10:00.000Z", lead: { outcome: "partial", note: "Needs follow-up." } });
    await store.create(run);
    await store.archiveRun(run.id);

    const { api } = factoryApi();
    const detail = await api.runDetail({ runId: run.id });
    expect(detail).toMatchObject({
      id: run.id,
      archived: true,
      status: "closed",
      endedAt: "2026-12-01T00:10:00.000Z",
      endReason: "lead-closed",
      outcome: "partial",
      outcomeBy: "lead",
      derivedOutcome: "done",
      outcomeNote: "Needs follow-up.",
    });

    rmSync(workspaceDir, { recursive: true, force: true });
    expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
  });

  describe("openReport when the lead's workspace folder was deleted", () => {
    const setup = async () => {
      const gone = join(root, "gone-worktree");
      mkdirSync(gone, { recursive: true });
      await store.setLead({ ...lead("team"), path: gone, projectId: "proj-1" });
      const run = createRun({ id: "R00000401", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
      await store.create(run);
      rmSync(gone, { recursive: true, force: true });
      return { run, gone };
    };
    const row = (id: string, path: string, extra: Record<string, unknown> = {}) => ({ id, kind: "worktree" as const, name: id, project: "p", projectId: "proj-1", path, branch: null, hostId: null, ...extra });

    it("opens it in the repo's main checkout and writes the link there", async () => {
      const { run } = await setup();
      const main = join(root, "main-checkout");
      mkdirSync(main, { recursive: true });
      const other = join(root, "other-repo");
      mkdirSync(other, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-other", other, { projectId: "proj-2" }), row("w-main", main, { kind: "folder" })]);
      const host = vi.spyOn(worker.host, "call");
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w-main", path: `.conductor/runs/${run.id}.team-run.json` });
      expect(JSON.parse(readFileSync(join(main, ".conductor", "runs", `${run.id}.team-run.json`), "utf8"))).toMatchObject({ agentTeamRun: run.id });
      const rules = readFileSync(join(main, ".conductor", ".gitignore"), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
      expect(rules).toEqual(["runs/"]);
    });

    it("keeps a link already in the fallback checkout", async () => {
      const { run } = await setup();
      const main = join(root, "main-checkout");
      mkdirSync(join(main, ".conductor", "runs"), { recursive: true });
      const file = join(main, ".conductor", "runs", `${run.id}.team-run.json`);
      writeFileSync(file, "original");
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-main", main, { kind: "folder" })]);
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(readFileSync(file, "utf8")).toBe("original");
    });

    it("falls back to the focused workspace only when it is of the same project", async () => {
      const { run } = await setup();
      const focused = join(root, "focused");
      mkdirSync(focused, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-focus", focused)]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-focus", branch: "x", displayName: "x", terminals: [] });
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(readFileSync(join(focused, ".conductor", "runs", `${run.id}.team-run.json`), "utf8")).toContain(run.id);
    });

    it("never opens in a focused workspace of another repo, and writes no link there", async () => {
      const { run } = await setup();
      const elsewhere = join(root, "elsewhere");
      mkdirSync(elsewhere, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-else", elsewhere, { projectId: "proj-9" })]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue({ workspaceId: "w-else", branch: "x", displayName: "x", terminals: [] });
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
      expect(existsSync(join(elsewhere, ".conductor"))).toBe(false);
    });

    it("derives the project from the workspace id of an adopted lead and prefers the main worktree", async () => {
      const gone = join(root, "gone-adopted");
      mkdirSync(gone, { recursive: true });
      await store.setLead({ ...lead("team"), path: gone, projectId: null, workspaceId: "proj-1::" + gone });
      const run = createRun({ id: "R00000402", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Report", now: "2026-01-01T00:00:00Z" });
      await store.create(run);
      rmSync(gone, { recursive: true, force: true });
      const main = join(root, "adopted-main");
      const linked = join(root, "adopted-linked");
      mkdirSync(main, { recursive: true });
      mkdirSync(linked, { recursive: true });
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([row("w-linked", linked), row("w-main", main, { isMainWorktree: true })]);
      const host = vi.spyOn(worker.host, "call");
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: true });
      expect(host).toHaveBeenCalledWith("editor.open", { workspaceId: "w-main", path: `.conductor/runs/${run.id}.team-run.json` });
      expect(existsSync(join(linked, ".conductor"))).toBe(false);
    });

    it("fails only when there is neither a main checkout nor a focused workspace", async () => {
      const { run } = await setup();
      vi.spyOn(fake, "listWorkspaces").mockResolvedValue([]);
      vi.spyOn(fake, "focusedWorkspace").mockResolvedValue(null);
      const { api } = factoryApi();
      expect(await api.openReport({ runId: run.id })).toEqual({ ok: false, error: "This run's workspace no longer exists." });
    });
  });

  it("ends orphaned runs through main.ts's workspace.removed handler and shared sweep", async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "o-"));
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const events = new Map<string, (payload: unknown) => void>();
    let sweepTick: (() => Promise<void>) | undefined;
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const realSetInterval = globalThis.setInterval;
    const intervalSpy = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 30_000 && typeof fn === "function") {
        sweepTick = fn as () => Promise<void>;
        const dummy = { unref() { return this; } } as unknown as ReturnType<typeof setInterval>;
        return dummy;
      }
      return realSetInterval(fn, ms, ...args);
    }) as typeof setInterval);
    const aliveSpy = vi.spyOn(OrcaAdapter.prototype, "terminalAlive").mockImplementation(async (terminalId) => terminalId !== "lead_timer");
    const rawCliSpy = vi.spyOn(OrcaAdapter.prototype, "rawCli").mockRejectedValue(new Error("no cli in test"));
    const runCliSpy = vi.spyOn(OrcaAdapter.prototype, "runCli").mockRejectedValue(new Error("no cli in test"));

    try {
      process.env.HOME = fakeHome;
      process.env.USERPROFILE = fakeHome;
      const mainRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src"));
      const namespace = dataDir(mainRoot, process.platform, fakeHome);
      const removedPath = join(fakeHome, "ws-removed");
      const alivePath = join(fakeHome, "ws-alive");

      // Seed the store namespace before activate() loads it (state root must be 0o700).
      const stateRoot = join(fakeHome, ".orca-conductor");
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      chmodSync(stateRoot, 0o700);
      const seed = new Store(namespace);
      await seed.load();
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_timer", path: join(fakeHome, "ws-timer") });
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_ws", path: removedPath });
      await seed.setLead({ ...lead("delegation"), terminalId: "lead_alive", path: alivePath });

      const makeDone = (id: string, leadId: string): Run => {
        const at = "2026-12-01T00:00:00.000Z";
        let r = createRun({ id, leadAgentId: leadId, workspaceId: "w", mode: "delegation", title: `Run ${id}`, now: at });
        r = upsertMember(r, { role: "writer", agentId: `w_${id}`, title: "writer", task: "Write" }, at);
        r = addTasks(r, [{ title: "Write", role: "writer" }], "lead", at).run;
        r = { ...r, tasks: r.tasks.map((task) => ({ ...task, state: "doing" as const, owner: `w_${id}`, ownerTitle: "writer" })) };
        return finishMember(r, `w_${id}`, "completed", "Done.", at);
      };
      await seed.create(makeDone("R00000401", "lead_timer"));
      await seed.create(makeDone("R00000402", "lead_ws"));
      await seed.create(makeDone("R00000403", "lead_alive"));

      const fakeHost: OrcaWorker = {
        ...worker,
        events: {
          on: (name, fn) => {
            events.set(name, fn as (payload: unknown) => void);
            return { dispose() { events.delete(name); } };
          },
        },
      };

      await activateWorker(fakeHost);
      expect(events.has("workspace.removed")).toBe(true);
      expect(sweepTick).toBeTypeOf("function");
      expect(intervalSpy.mock.calls.filter(([, ms]) => ms === 30_000)).toHaveLength(1);
      expect(intervalSpy.mock.calls.some(([, ms]) => ms === 120_000)).toBe(false);
      const advanceSweep = async (count: number) => {
        for (let i = 0; i < count; i++) {
          now += 30_000;
          await sweepTick!();
        }
      };

      // Wait for the workspace removal to persist before driving the shared sweep.
      events.get("workspace.removed")!({ workspaceId: "w", path: removedPath });
      await vi.waitFor(() => {
        const index = JSON.parse(readFileSync(join(namespace, "index.json"), "utf8"));
        expect(index.leads.lead_ws.endedAt).toBeTruthy();
      });
      const readDisk = (id: string): Run => JSON.parse(readFileSync(join(namespace, "runs", `${id}.json`), "utf8")) as Run;
      await advanceSweep(3);
      expect(readDisk("R00000402").status).toBe("active");
      expect(aliveSpy).not.toHaveBeenCalledWith("lead_timer");

      await advanceSweep(1);
      expect(readDisk("R00000402").status).toBe("closed");
      expect(readDisk("R00000401").status).toBe("active"); // One missed liveness pass is not enough.
      expect(aliveSpy.mock.calls.filter(([id]) => id === "lead_timer")).toHaveLength(1);

      await advanceSweep(3);
      expect(readDisk("R00000401").status).toBe("active");
      await advanceSweep(1);
      expect(aliveSpy.mock.calls.filter(([id]) => id === "lead_timer")).toHaveLength(2);

      for (const id of ["R00000401", "R00000402"]) {
        const saved = readDisk(id);
        expect(saved).toMatchObject({
          status: "closed",
          endReason: "lead-gone",
          outcome: "done",
          outcomeBy: "plugin",
          derivedOutcome: "done",
        });
        expect(saved.endedAt).toBeTruthy();
      }
      // Live lead's run remains active.
      expect(readDisk("R00000403")).toMatchObject({ status: "active", endedAt: null, endReason: null, outcome: null });
    } finally {
      await deactivateWorker();
      intervalSpy.mockRestore();
      clock.mockRestore();
      aliveSpy.mockRestore();
      rawCliSpy.mockRestore();
      runCliSpy.mockRestore();
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUserProfile;
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

it("builds the API without an intake dependency and rejects intake calls", async () => {
  const dir = join(root, ".data");
  const api = createApi({ adapter: fake, store, workItems: new WorkItems(dir), eventLog: new EventLog(dir), settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  await expect(api.intakePending()).rejects.toThrow("Intake is not available");
});

it("reports unavailable limit detection safely without the dependency", async () => {
  const dir = join(root, ".data");
  const api = createApi({ adapter: fake, store, workItems: new WorkItems(dir), eventLog: new EventLog(dir), settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  expect(await api.limits()).toMatchObject({ ok: false, limits: [], problem: "Limit detection is not running." });
  expect(await api.clearLimit({ key: "claude:haiku" })).toEqual({ ok: false, error: "Limit detection is not running." });
});

describe("limit detection through the worker status hook", () => {
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  const handlers = new Map<string, Handler>();
  const events = new Map<string, (payload: never) => void>();
  const hits: limitsModule.LimitHit[] = [];
  const logs: string[] = [];
  let namespace: string;
  let detector: limitsModule.Limits;
  let detectorDeps: Parameters<typeof limitsModule.createLimits>[0];
  let screen: string[];
  let rejectScreen: boolean;
  let conversation: string;
  let throwListener: boolean;
  let swapStrategy: "replace" | "lead-reassign";

  beforeEach(async () => {
    const home = realpathSync(root);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const stateRoot = join(home, ".orca-conductor");
    mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    chmodSync(stateRoot, 0o700);
    mkdirSync(join(home, "checkout"), { recursive: true });
    namespace = dataDir(realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src")), process.platform, home);
    const seed = new Store(namespace);
    await seed.load();
    await seed.setLead({ ...lead("team"), path: join(home, "stage-worktree"), projectId: "project-limits" });
    await seed.setLead({ ...lead("team"), terminalId: "lead-no-project", path: join(home, "stage-worktree"), projectId: null });
    await seed.setLead({ ...lead("team"), terminalId: "lead-runtime", path: join(home, "stage-worktree"),
      runtime: { agent: "omp", model: "fast", effort: null } });
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const [id, agent, model, surface] of [
      ["term_claude", "claude", "haiku", "terminal"],
      ["term_omp", "omp", "fast", "terminal"],
      ["structured-agent-session-chat", "claude", "sonnet", "chat"],
    ] as const) {
      await seed.setMember({ terminalId: id, leadTerminalId: "lead1", role: "writer", agent, model, surface, title: "writer", createdAt: at });
    }
    let run = createRun({ id: "R00000801", leadAgentId: "lead1", workspaceId: "w", mode: "team", title: "Limits", now: at });
    run = upsertMember(run, { role: "writer", agentId: "term_omp", title: "writer", task: "Write" }, at);
    await seed.create(run);
    await seed.create(createRun({ id: "R00000803", leadAgentId: "lead-runtime", workspaceId: "w", mode: "team", title: "Ad hoc", now: at }));
    await seed.setLead({ ...lead("team"), terminalId: "lead-order", path: join(home, "checkout"), projectId: "project-limits" });
    await seed.setMember({ terminalId: "term_order", leadTerminalId: "lead-order", role: "writer", agent: "claude",
      model: "haiku", surface: "terminal", title: "writer", createdAt: at });
    const ordering = createRun({ id: "R00000802", leadAgentId: "lead-order", workspaceId: "w", mode: "team", title: "Ordering", now: at,
      brief: { title: "Ordering", goal: "Keep open work", requirements: [], acceptance: [], constraints: [], outOfScope: [], userConfirmation: "confirmed" } });
    const board = addTasks(ordering, [{ title: "Keep claimed work", role: "writer", files: ["notes/keep.txt"] }], "lead", at).run;
    const staffed = upsertMember(board, { role: "writer", agentId: "term_order", title: "writer", task: "Keep claimed work" }, at);
    await seed.create(claimTask(staffed, "term_order", "T1", at).run);
    for (const [index, state] of ["active", "retired", "closed-member", "stopped", "closed-run"].entries()) {
      const id = `term_${state}`;
      const runId = `R0000081${index}`;
      await seed.setMember({ terminalId: id, leadTerminalId: "lead1", role: "writer", agent: "omp", surface: "terminal", title: "writer", createdAt: at,
        launchedFor: { runId, runCreatedAt: at, leadCreatedAt: at, launchId: id } });
      let fixture = createRun({ id: runId, leadAgentId: "lead1", workspaceId: "w", mode: "team", title: state, now: at });
      fixture = upsertMember(fixture, { role: "writer", agentId: id, title: "writer", task: "Write" }, at);
      if (state === "retired") fixture = { ...fixture, members: fixture.members.map((member) => ({ ...member, retired: true })) };
      if (state === "closed-member") fixture = { ...fixture, members: fixture.members.map((member) => ({ ...member, closedAt: at })) };
      if (state === "stopped") fixture = { ...fixture, stop: { operationId: id, approvedAt: at, phase: "claimed", targets: [], binding: { runId, runCreatedAt: at, leadId: "lead1", leadCreatedAt: at, leadSessionId: null, projectId: "project-limits", workspaceId: "w", worktreePath: home } } };
      if (state === "closed-run") fixture = endRun(fixture, { endReason: "stopped", now: at });
      await seed.create(fixture);
    }
    hits.length = 0;
    logs.length = 0;
    screen = [];
    conversation = "";
    rejectScreen = false;
    throwListener = false;
    swapStrategy = "lead-reassign";
    const initialize = collaborationModule.initCollaboration;
    vi.spyOn(collaborationModule, "initCollaboration").mockImplementation((adapter, runs, readTeam, teamBin, kickoff, commands, limits) => {
      initialize(adapter, runs, readTeam, teamBin, kickoff, commands, limits && {
        ...limits, get strategy() { return swapStrategy; },
      });
    });
    const create = limitsModule.createLimits;
    vi.spyOn(limitsModule, "createLimits").mockImplementation((deps) => {
      detectorDeps = deps;
      detector = create(deps);
      detector.onLimitHit((hit) => {
        hits.push(hit);
        if (throwListener) throw new Error("listener failure");
      });
      return detector;
    });
    vi.spyOn(OrcaAdapter.prototype, "readScreen").mockImplementation(async () => {
      if (rejectScreen) throw new Error("screen failure");
      return screen;
    });
    vi.spyOn(OrcaAdapter.prototype, "readTerminal").mockResolvedValue([]);
    vi.spyOn(OrcaAdapter.prototype, "terminalAlive").mockResolvedValue(true);
    vi.spyOn(OrcaAdapter.prototype, "rawCli").mockRejectedValue(new Error("no cli"));
    vi.spyOn(OrcaAdapter.prototype, "runCli").mockImplementation(async <T,>(args: string[]) => (args[0] === "agent" && args[1] === "read"
      ? { entries: [{ kind: "message", role: "user", text: "question" }, { kind: "message", role: "assistant", text: conversation }] }
      : {}) as T);
    const host: OrcaWorker = {
      ...worker,
      host: { ...worker.host, call: async <T,>(method: string) => (method === "project.list"
        ? { projects: [{ id: "project-limits", hostId: "local", path: join(home, "checkout") }] } : {}) as T },
      log: (message) => { logs.push(message); },
      events: { on(name, fn) { events.set(name, fn as (payload: never) => void); return { dispose() { events.delete(name); } }; } },
      panels: { ...worker.panels, handle(name, fn) { handlers.set(name, fn); return { dispose() { handlers.delete(name); } }; } },
    };
    await activateWorker(host, { scheduledIntake: false });
  });

  afterEach(async () => {
    await deactivateWorker();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    handlers.clear();
    events.clear();
  });

  const status = (id: string, state: string, outcome?: string) => {
    const handle = id.startsWith("structured-agent-session-") ? { paneKey: `${id}:pane` } : { terminalId: id };
    events.get("agent.status.changed")!({ ...handle, workspaceId: "w", state, ...(outcome ? { mainAgent: { outcome } } : {}) } as never);
  };
  const list = async () => await handlers.get("api.limits")!({}, {} as never) as LimitsView;
  const eventLog = () => new EventLog(namespace).list();

  it.each([
    ["term_claude", "failure", "You've hit your session limit", "claude:haiku", "claude-session-limit", "screen"],
    ["term_omp", undefined, "Anthropic account usage limit reached; resets in 2h30m", "omp:fast", "omp-account-limit-reset", "screen"],
    ["structured-agent-session-chat", "failure", "You've hit your session limit", "claude:sonnet", "claude-session-limit", "conversation"],
  ] as const)("records %s through its status event, view, event and callback", async (id, outcome, text, key, matcherId, source) => {
    screen = [text];
    conversation = text;
    status(id, "done", outcome);
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    expect(hits[0]).toMatchObject({ key, sessionId: id, role: "member", memberRole: "writer", source, matcherId, quote: text, firstForKey: true });
    expect(await list()).toMatchObject({ ok: true, problem: null, limits: [expect.objectContaining({ key, matcherId, source, quote: text, active: true })] });
    expect((await eventLog()).events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "conductor", action: "limit-hit", data: expect.objectContaining({ key, sessionId: id, quote: text }) })]));
    expect(await handlers.get("api.clearLimit")!({ key }, {} as never)).toEqual({ ok: true });
    expect((await list()).limits).toEqual([]);
  });

  it.each([
    ["replace", "switch", "swapped"], ["lead-reassign", "switch", "lead-reassign"],
    ["replace", "wait-or-switch", "waiting"], ["replace", "ask", "asked"],
  ] as const)("persists %s / %s before a real Claude failed status can settle its work", async (strategy, policy, outcome) => {
    swapStrategy = strategy;
    const dir = join(realpathSync(root), "checkout", ".conductor");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "factory.json"), JSON.stringify({ version: 1, onLimit: { policy }, fallbacks: { "claude:haiku": ["codex:gpt-5.5"] } }));
    const launched = vi.spyOn(OrcaAdapter.prototype, "launch").mockResolvedValue({ terminalId: "term_replacement", surface: "terminal", note: null });
    vi.spyOn(OrcaAdapter.prototype, "closeTerminal").mockResolvedValue(undefined);
    const before = new Date(Date.now() + 20 * 60_000);
    screen = [`You've hit your session limit; resets ${before.toISOString().slice(11, 16)} UTC`];
    status("term_order", "done", "failure");
    const persisted = () => JSON.parse(readFileSync(join(namespace, "runs", "R00000802.json"), "utf8")) as Run;
    await vi.waitFor(() => {
      const current = persisted();
      expect(current.swaps?.[0]?.outcome).toBe(outcome);
      if (outcome === "swapped") expect(current.swaps?.[0].toAgentId).toBe("term_replacement");
      if (outcome === "asked") expect(current.members[0].state).toBe("failed");
    });
    expect(launched.mock.calls.map(([runtime]) => runtime.agent)).toEqual(outcome === "swapped" ? ["codex"] : []);
    expect(persisted().tasks[0]).toMatchObject(outcome === "waiting"
      ? { state: "doing", owner: "term_order" } : { state: "todo" });
    expect(persisted().claims.some((claim) => claim.agentId === "term_order")).toBe(outcome === "waiting");
  });

  it("keys an OMP lead without a turn outcome by its launched runtime and asks on an ad-hoc run", async () => {
    screen = ["Anthropic account usage limit reached; resets in 2h30m"];
    status("lead-runtime", "done");
    const persisted = () => JSON.parse(readFileSync(join(namespace, "runs", "R00000803.json"), "utf8")) as Run;
    await vi.waitFor(() => {
      expect(hits[0]).toMatchObject({ key: "omp:fast", sessionId: "lead-runtime", role: "lead", runId: "R00000803" });
      expect(persisted().swaps).toMatchObject([{ scope: "lead", outcome: "asked", from: { agent: "omp", model: "fast" } }]);
    });
    status("lead-runtime", "done");
    expect(persisted().swaps).toHaveLength(1);
  });

  it("writes the hit and manual clear event copy and data", async () => {
    const quote = "Anthropic account usage limit reached; resets in 2h30m";
    screen = [quote];
    status("term_omp", "done");
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    const hit = hits[0];
    const reset = new Date(hit.resetsAt!).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    expect((await eventLog()).events).toEqual(expect.arrayContaining([expect.objectContaining({
      kind: "conductor", action: "limit-hit", actor: "conductor", projectId: hit.projectId, runId: hit.runId,
      text: `OMP · fast hit its usage limit (resets ${reset})`,
      data: { key: "omp:fast", agent: "omp", model: "fast", source: "screen", matcherId: "omp-account-limit-reset", resetsAt: hit.resetsAt, sessionId: "term_omp", runId: hit.runId, quote },
    })]));
    expect(await handlers.get("api.clearLimit")!({ key: "omp:fast" }, {} as never)).toEqual({ ok: true });
    expect((await eventLog()).events).toEqual(expect.arrayContaining([expect.objectContaining({
      kind: "conductor", action: "limit-cleared", actor: "conductor", projectId: hit.projectId, runId: hit.runId,
      text: "OMP · fast is available again", data: { key: "omp:fast", reason: "manual" },
    })]));
  });

  it("persists and signals a hit when the event log rejects it", async () => {
    vi.spyOn(EventLog.prototype, "append").mockRejectedValue(new Error("event append failure"));
    screen = ["You've hit your session limit"];
    status("term_claude", "done", "failure");
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    expect(hits[0]).toMatchObject({ key: "claude:haiku", sessionId: "term_claude", source: "screen", matcherId: "claude-session-limit", firstForKey: true });
    expect(JSON.parse(readFileSync(join(realpathSync(root), ".orca-conductor", "limits.json"), "utf8"))).toMatchObject({
      version: 1, limits: [expect.objectContaining({ key: "claude:haiku", quote: "You've hit your session limit" })],
    });
    expect(logs).toEqual(expect.arrayContaining([expect.stringContaining("limits: event limit-hit: Error: event append failure")]));
  });

  it("ignores a successful chat reply, a nonmatching screen and working status", async () => {
    conversation = "You've hit your session limit";
    screen = ["ordinary output"];
    status("structured-agent-session-chat", "done", "success");
    status("term_claude", "done", "failure");
    await vi.waitFor(() => expect(vi.mocked(OrcaAdapter.prototype.readScreen)).toHaveBeenCalledWith("term_claude"));
    await vi.waitFor(() => expect(vi.mocked(OrcaAdapter.prototype.runCli)).toHaveBeenCalledWith(expect.arrayContaining(["agent", "read"]), expect.any(Number)));
    screen = ["You've hit your session limit"];
    status("lead1", "working", "failure");
    expect((await list()).limits).toEqual([]);
    expect(hits).toEqual([]);
    expect((await eventLog()).events.filter((event) => event.action === "limit-hit")).toEqual([]);
  });

  it("allows limits and fallback chains from the Board but not clearing there", async () => {
    const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } } as never;
    expect(await handlers.get("api.limits")!({}, board)).toMatchObject({ ok: true, limits: [] });
    const dir = join(realpathSync(root), "checkout", ".conductor");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "factory.json"), JSON.stringify({ version: 1, fallbacks: { "claude:haiku": ["codex:gpt-5.5"] } }));
    expect(await handlers.get("api.fallbackChains")!({ projectId: "project-limits" }, board)).toEqual({
      ok: true, projectId: "project-limits", rows: [{ key: "claude:haiku", chain: ["codex:gpt-5.5"], usedBy: [], state: { kind: "ok" } }],
    });
    await expect(handlers.get("api.clearLimit")!({ key: "claude:haiku" }, board)).rejects.toThrow("not available in the Factory Board");
  });

  it("reads owner settings from the project root, never the stage worktree or a lead without a project", async () => {
    const read = vi.spyOn(factorySettingsModule, "readFactorySettings");
    expect(await detectorDeps.ownerSettings("term_claude")).toEqual(defaultFactorySettings());
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(join(realpathSync(root), "checkout"));
    read.mockClear();
    expect(await detectorDeps.ownerSettings("lead-no-project")).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it("recognizes members and runs ended by the worker", () => {
    expect(detectorDeps.endedByWorker("term_active")).toBe(false);
    for (const state of ["retired", "closed-member", "stopped", "closed-run"]) {
      expect(detectorDeps.endedByWorker(`term_${state}`), state).toBe(true);
    }
  });

  it("checks the lead and stops the detector on deactivation", async () => {
    screen = ["You've hit your session limit"];
    status("lead1", "done", "failure");
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    expect(hits[0]).toMatchObject({ key: "claude:haiku", sessionId: "lead1", role: "lead", source: "screen" });
    const stop = vi.spyOn(detector, "stop");
    await deactivateWorker();
    expect(stop).toHaveBeenCalledOnce();
  });

  it.each(["read", "listener"] as const)("leaves ordinary member settlement intact when %s fails", async (failure) => {
    status("term_omp", "blocked");
    await vi.waitFor(() => {
      const run = JSON.parse(readFileSync(join(namespace, "runs", "R00000801.json"), "utf8")) as Run;
      expect(run.members.find((member) => member.agentId === "term_omp")?.state).toBe("attention");
    });
    status("term_omp", "working");
    await vi.waitFor(() => {
      const run = JSON.parse(readFileSync(join(namespace, "runs", "R00000801.json"), "utf8")) as Run;
      expect(run.members.find((member) => member.agentId === "term_omp")?.state).toBe("working");
    });
    rejectScreen = failure === "read";
    throwListener = failure === "listener";
    screen = ["Anthropic account usage limit reached; resets in 2h30m"];
    status("term_omp", "done", "failure");
    await vi.waitFor(() => expect(logs.some((line) => line.includes(failure === "read" ? "screen failure" : "listener failure"))).toBe(true));
    await vi.waitFor(() => {
      const run = JSON.parse(readFileSync(join(namespace, "runs", "R00000801.json"), "utf8")) as Run;
      expect(run.members.find((member) => member.agentId === "term_omp")?.state).toBe("failed");
    });
    if (failure === "listener") expect((await list()).limits).toEqual([expect.objectContaining({ key: "omp:fast" })]);
    else expect((await list()).limits).toEqual([]);
  });
});

describe("live workstream approval", () => {
  const projectId = "proj-workstream";
  const id = "triage";
  const flow: Flow = {
    version: 1, name: "Triage", color: "#123456",
    blocks: [
      { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "" },
      { id: "done", kind: "end", title: "Done", x: 1, y: 0, sub: "" },
    ],
    links: [{ id: "finish", from: "in", to: "done", on: "next" }],
  };
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  type Context = Parameters<Handler>[1];
  const board = { panel: { id: "board-frame", surface: "editor", contributionId: "factory-board" } } as unknown as Context;
  const dashboard = { panel: { id: "sidebar-frame", surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } } as unknown as Context;
  const commands = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  let file: string;
  let settingsFile: string;
  let host: OrcaWorker;

  beforeEach(() => {
    const fakeHome = realpathSync(root);
    const projectPath = join(fakeHome, "checkout");
    const folder = join(projectPath, ".conductor", "workstreams");
    file = join(folder, `${id}.flow.json`);
    settingsFile = join(dirname(folder), "factory.json");
    mkdirSync(folder, { recursive: true });
    writeFileSync(settingsFile, JSON.stringify({ version: 1 }));
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("USERPROFILE", fakeHome);
    const storage = new Map<string, unknown>();
    host = {
      ...worker,
      storage: {
        get: async (key) => storage.get(key),
        set: async (key, value) => { storage.set(key, value); },
      },
      host: {
        ...worker.host,
        call: async <T,>(method: string) => (method === "project.list"
          ? { projects: [{ id: projectId, name: "Review fixture", hostId: "local", path: projectPath }] }
          : method === "workspace.readContext" ? { workspaceId: `${projectId}::checkout` }
          : method === "workspace.list" ? { workspaces: [] } : {}) as T,
      },
      panels: {
        post,
        handle(name, handler) {
          commands.set(name, handler);
          return { dispose() { commands.delete(name); } };
        },
      },
    };
  });

  afterEach(async () => {
    await deactivateWorker();
    commands.clear();
    post.mockClear();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  async function propose(op: { kind: "save"; id: string; flow: Flow } | { kind: "delete"; id: string }, frame = board) {
    const impact = await commands.get("api.workstreamImpact")!({ projectId, op }, frame);
    expect(impact).toMatchObject({ ok: true, items: [] });
    const { token: expectToken, baseDigest } = impact as { token: string; baseDigest: string | null };
    const command = { projectId, ...op, baseDigest, expect: expectToken, operationId: randomUUID() };
    const read = commands.get("api.workstreamReview")!;
    post.mockClear();
    const result = Promise.resolve(read(command, frame));
    void result.catch(() => {}); // Deactivation cancels an unanswered proposal on failure.
    await vi.waitFor(async () => expect(await read({}, dashboard)).toBe(true));
    const delivery = post.mock.calls.findLast(([name]) => name === "workstream-review");
    expect(delivery?.[2]).toEqual({ panel: "sidebar-frame" });
    const review = delivery?.[1] as WorkstreamReview;
    return { result, review };
  }

  it.runIf(process.platform === "darwin")("Jev: serves only cached Board reads and guards actual confirmed settings saves", async () => {
    const key = "fixture-provider-key-01";
    let present = false;
    let holdKeychain: { entered(): void; wait: Promise<void> } | undefined;
    const run = vi.fn<KeychainRunner>(async ({ args }) => {
      if (args[0] === "-i") {
        holdKeychain?.entered();
        await holdKeychain?.wait;
        present = true;
      }
      return { code: 0, stdout: args.includes("-w") && present ? key : "", stderr: "" };
    });
    const fetch = vi.fn<typeof globalThis.fetch>(async url => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/systemone") {
        return Response.json({ model: "jev-latest", answers: { choice: { type: "choice", choice: "blue", probabilities: { blue: 0.9 } } } });
      }
      expect(path).toBe("/v1/models");
      return Response.json({ models: [{ name: "jev-latest" }, { name: "jev-preview" }] });
    });
    const call = (name: string, input: unknown = {}, panel = board) => commands.get(`api.${name}`)!(input, panel);
    const selector = { projectId };
    let clock = Date.now();
    const provision = createJev({
      root: conductorStateRoot(realpathSync(root)), fetch, keychain: createKeychain({ run }), now: () => clock,
      settings: async () => {
        const current = await factorySettingsModule.readFactorySettings(dirname(dirname(settingsFile)));
        return current.ok ? current.settings : undefined;
      }, projects: () => [projectId],
    });
    const request = () => ({ ...selector, operationId: randomUUID() });
    const model = (value: string) => ({ path: ["jev", "model"], value });
    const clear = { path: ["jev", "model"], remove: true } as const;
    async function proposeSettings(patches: PatchProposal["patches"]) {
      const current = await call("factorySettings", selector) as { revision: string };
      post.mockClear();
      const request = Promise.resolve(call("settingsReview", { ...selector, revision: current.revision, patches }));
      void request.catch(() => {});
      await vi.waitFor(async () => expect(await call("settingsReview", {}, dashboard)).toBe(true));
      const review = post.mock.calls.findLast(([name]) => name === "settings-review")?.[1] as SettingsReview;
      return async () => {
        const answer = await call("answerSettingsReview", { ...selector, token: review.token, approve: true }, dashboard);
        expect(await request).toEqual(answer);
        return answer;
      };
    }
    const save = async (...patches: PatchProposal["patches"]) => (await proposeSettings(patches))();
    const refused = async (...patches: PatchProposal["patches"]) => {
      const { revision } = await call("factorySettings", selector) as { revision: string };
      expect(await call("settingsReview", { ...selector, revision, patches })).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
      expect(await call("settingsReview", {}, dashboard)).toBe(false);
    };
    const enable = { path: ["jev", "enabled"], value: true };
    const disable = { ...enable, value: false };
    const clearModel = () => ({ ...clear, path: [...clear.path] });
    const writeSettings = (jev: FactorySettings["jev"]) => writeFileSync(settingsFile, JSON.stringify({ version: 1, jev }));
    try {
      await activateWorker(host, { scheduledIntake: false, jevPorts: { run, transport: { fetch } } });
      expect(await call("jevStatus", selector)).toMatchObject({ enabled: false, connected: false, mode: "off" });
      expect(await call("jevModels")).toEqual({ kind: "models", names: [], freshness: "missing" });
      const reads = run.mock.calls.length;
      for (const name of Object.keys(JEV_OWNER_SCHEMAS)) {
        const input = {
          ...request(), ...(name === "jevSetKey" ? { key } : name === "jevTest" ? { model: "jev-latest" }
            : name === "jevRecover" ? { generation: randomUUID() } : {}),
        };
        expect(await call(name, input)).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      }
      expect(await call("jevSaveSettings", { ...selector, patches: [model("jev-latest")] })).toMatchObject({ ok: false, error: { code: "unauthorized" } });
      expect(await call("jevSaveSettings", { ...selector, patches: [{ path: ["capacity", "itemsInFlight"], value: 7 }] }, dashboard)).toMatchObject({ ok: false, error: { code: "invalid" } });
      expect(run).toHaveBeenCalledTimes(reads);
      expect(fetch).not.toHaveBeenCalled();
      await refused(model("jev-latest"));

      // Installed sidebar panel can complete Jev setup (key, models, model pick, test, enable, disconnect).
      expect(await call("jevSetKey", { ...request(), key }, dashboard)).toMatchObject({ result: { kind: "saved" } });
      expect(await call("jevRefreshModels", request(), dashboard)).toMatchObject({ result: { kind: "models", names: ["jev-latest", "jev-preview"] } });
      expect(await call("jevSaveSettings", { ...selector, patches: [enable] }, dashboard)).toMatchObject({ ok: false });
      expect(await call("jevSaveSettings", { ...selector, patches: [model("jev-latest")] }, dashboard)).toMatchObject({ ok: true, settings: { jev: { model: "jev-latest" } } });
      expect(await call("jevSaveSettings", { ...selector, patches: [enable] }, dashboard)).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
      expect(await call("jevTest", { ...request(), model: "jev-latest" }, dashboard)).toMatchObject({ result: { kind: "answer" } });
      expect(await call("jevSaveSettings", { ...selector, patches: [enable] }, dashboard)).toMatchObject({ ok: true, settings: { jev: { enabled: true, model: "jev-latest" } } });
      expect(await call("jevStatus", selector)).toMatchObject({ mode: "on", connected: true });
      expect(await call("jevSaveSettings", { ...selector, patches: [disable] }, dashboard)).toMatchObject({ ok: true, settings: { jev: { enabled: false } } });
      expect(await call("jevDisconnect", request(), dashboard)).toMatchObject({ result: { kind: "disconnected" } });
      writeSettings({});
      fetch.mockClear();
      run.mockClear();

      // Board hand-off delivers a one-shot navigation hint to open Jev setup in the sidebar.
      post.mockClear();
      expect(await call("openConductorPanel", { jevSetup: true })).toBeNull();
      expect(post).toHaveBeenCalledWith("jev-setup-ready", null);
      post.mockClear();
      expect(await call("readJevSetupHint", {}, dashboard)).toBeNull();
      expect(post).toHaveBeenCalledWith("jev-setup", null, { panel: "sidebar-frame" });
      post.mockClear();
      expect(await call("readJevSetupHint", {}, dashboard)).toBeNull();
      expect(post).not.toHaveBeenCalledWith("jev-setup", expect.anything(), expect.anything());

      expect(await provision.setKey({ ...request(), key })).toMatchObject({ result: { kind: "saved" } });
      // An expired catalog cannot authorize a new name, even for review.
      clock -= 2 * 86_400_000;
      await provision.refreshModels(request());
      expect(await call("jevModels")).toMatchObject({ freshness: "expired", names: ["jev-latest", "jev-preview"] });
      await refused(model("jev-latest"));
      expect(await save({ path: ["capacity", "itemsInFlight"], value: 7 })).toMatchObject({ ok: true });
      expect(await save(model("rules"))).toMatchObject({ ok: true, settings: { jev: { model: "rules" } } });
      expect(await call("jevStatus", selector)).toMatchObject({ mode: "off", model: "rules" });
      expect(await save(clearModel())).toMatchObject({ ok: true });
      expect(await call("jevStatus", selector)).not.toHaveProperty("model");
      writeSettings({ enabled: true, model: "rules" });
      const current = await call("factorySettings", selector) as { revision: string };
      await expect(call("settingsReview", { ...selector, revision: current.revision, patches: [clearModel()] })).rejects.toThrow("settings changes are invalid");
      expect(await call("jevStatus", selector)).toMatchObject({ enabled: true, mode: "off", model: "rules" });

      clock = Date.now();
      await provision.refreshModels(request());
      await refused(model("not-published"));
      await refused(model("jev-latest"));
      for (const patches of [[disable, clearModel()], [clearModel(), disable]]) {
        writeSettings({ enabled: true, model: "rules" });
        expect(await save(...patches)).toMatchObject({ ok: true });
        expect(await call("jevStatus", selector)).toMatchObject({ enabled: false, mode: "off" });
        expect(await call("jevStatus", selector)).not.toHaveProperty("model");
      }
      expect(await save(model("jev-latest"))).toMatchObject({ ok: true, settings: { jev: { model: "jev-latest" } } });
      await refused(enable);
      expect(await provision.test({ ...request(), model: "jev-latest" })).toMatchObject({ result: { kind: "answer" } });
      const confirmEnable = await proposeSettings([enable, { path: ["decisions", "route", "mode"], value: "off" }]);
      expect(await call("jevStatus", selector)).toMatchObject({ enabled: false, connected: true });
      expect(await confirmEnable()).toMatchObject({ ok: true, settings: { jev: { enabled: true }, decisions: { route: { mode: "off" } } } });
      expect(await call("jevStatus", selector)).toMatchObject({ mode: "on" });
      await refused(model("jev-preview"));
      expect(await save(disable)).toMatchObject({ ok: true, settings: { jev: { enabled: false, model: "jev-latest" } } });
      const confirmStale = await proposeSettings([model("jev-preview")]);
      writeSettings({ enabled: false, model: "jev-latest" });
      expect(await confirmStale()).toMatchObject({ ok: false, error: { code: "stale_revision" } });
      const confirmDuringRotation = await proposeSettings([enable]);
      let release!: () => void, entered!: () => void;
      const rotating = new Promise<void>(resolve => { entered = resolve; });
      holdKeychain = { entered, wait: new Promise<void>(resolve => { release = resolve; }) };
      const replacement = provision.setKey({ ...request(), key: "fixture-provider-key-02" });
      const hostCall = host.host.call;
      let checking!: () => void;
      const confirming = new Promise<void>(resolve => { checking = resolve; });
      try {
        await rotating;
        host.host.call = (method, input) => {
          if (method === "workspace.readContext") checking();
          return hostCall(method, input);
        };
        const result = confirmDuringRotation();
        await confirming;
        release();
        expect(await result).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
      } finally { host.host.call = hostCall; release(); await replacement; }
      expect(await call("jevStatus", selector)).toMatchObject({ mode: "off", model: "jev-latest", connected: false });
      await refused(model("jev-preview"));
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(run.mock.calls.filter(([{ args }]) => args.includes("-w"))).toHaveLength(1); // Only fixture provisioning reads the credential.
    } finally { await provision.stop(); }
  });

  it.runIf(process.platform === "darwin")("Jev: starts and cancels an eligible catalog flight with worker lifecycle", async () => {
    const rootState = conductorStateRoot(realpathSync(root));
    const key = "fixture-provider-key-01";
    const run = vi.fn<KeychainRunner>(async ({ args }) => ({ code: 0, stdout: args.includes("-w") ? key : "", stderr: "" }));
    const model = "jev-latest";
    const names = { models: [{ name: model }] };
    const config = { ...defaultFactorySettings(), jev: { enabled: true, model } };
    writeFileSync(settingsFile, JSON.stringify(config));
    const fixture = createJev({
      root: rootState, keychain: createKeychain({ run }), settings: () => config, projects: () => [projectId],
      now: () => Date.now() - 2 * 86_400_000,
      fetch: async url => String(url).endsWith("/models") ? Response.json(names)
        : Response.json({ model, answers: { choice: { type: "choice", choice: "blue", probabilities: { blue: 0.9 } } } }),
    });
    const request = () => ({ projectId, operationId: randomUUID() });
    try {
      await fixture.setKey({ ...request(), key });
      await fixture.refreshModels(request());
      expect(await fixture.test({ ...request(), model })).toMatchObject({ result: { kind: "answer" } });
    } finally { await fixture.stop(); }
    let started!: () => void, aborted!: () => void, settle!: (response: Response) => void;
    const sending = new Promise<void>(resolve => { started = resolve; });
    const abort = new Promise<void>(resolve => { aborted = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>((url, init) => new Promise(resolve => {
      expect(new URL(String(url)).pathname).toBe("/v1/models");
      settle = resolve;
      init?.signal?.addEventListener("abort", aborted, { once: true });
      started();
    }));
    try {
      await activateWorker(host, { scheduledIntake: false, jevPorts: { run, transport: { fetch } } });
      await sending;
      await deactivateWorker();
      await abort;
      const path = join(rootState, "jev-state.json");
      expect(JSON.parse(readFileSync(path, "utf8"))).toHaveProperty("flight.kind", "auto");
      settle(Response.json(names));
      await vi.waitFor(() => expect(JSON.parse(readFileSync(path, "utf8"))).not.toHaveProperty("flight"));
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { settle?.(Response.json(names)); }
  });

  it.runIf(process.platform === "darwin").each(["jev", "command", "off", "rules", "outage"] as const)(
    "Jev: activation settles role start once across restart (%s)", async mode => {
      const home = realpathSync(root);
      const projectRoot = dirname(dirname(settingsFile));
      const namespace = dataDir(realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src")), process.platform, home);
      const stateRoot = conductorStateRoot(home);
      const model = "jev-latest";
      const credential = "fixture-provider-key-01";
      const keychain = vi.fn<KeychainRunner>(async ({ args }) => ({ code: 0, stdout: args.includes("-w") ? credential : "", stderr: "" }));
      const reply = (choice: string) => Response.json({ model, answers: { choice: { type: "choice", choice, probabilities: { [choice]: 0.94 } } } });
      const config = { ...defaultFactorySettings(), jev: { enabled: true, model },
        commands: [{ id: "unit", name: "Unit", line: "test", timeoutMinutes: 1, scope: null }] };
      writeFileSync(settingsFile, JSON.stringify(config));
      const provision = createJev({ root: stateRoot, keychain: createKeychain({ run: keychain }), settings: () => config,
        projects: () => [projectId], fetch: async url => String(url).endsWith("/models") ? Response.json({ models: [{ name: model }] }) : reply("blue") });
      const request = () => ({ projectId, operationId: randomUUID() });
      try {
        expect(await provision.setKey({ ...request(), key: credential })).toMatchObject({ result: { kind: "saved" } });
        expect(await provision.refreshModels(request())).toMatchObject({ result: { kind: "models" } });
        expect(await provision.test({ ...request(), model })).toMatchObject({ result: { kind: "answer" } });
      } finally { await provision.stop(); }
      if (mode === "off") config.jev.enabled = false;
      if (mode === "rules") config.jev.model = "rules";
      writeFileSync(settingsFile, JSON.stringify(config));
      keychain.mockClear();

      const id = "R176AC710";
      const active = mode !== "off" && mode !== "rules";
      const command = mode === "command" || mode === "outage";
      const at = new Date().toISOString();
      const seed = new Store(namespace);
      await seed.load();
      await seed.setLead({ ...lead("team"), path: projectRoot, projectId, workspaceId: `${projectId}::checkout`, createdAt: at });
      const run = createRun({ id, leadAgentId: "lead1", workspaceId: `${projectId}::checkout`, title: "Role activation", mode: "team", now: at });
      await seed.create({ ...addTasks(run, [{ title: "Write notes", role: "writer" }], "lead1", at).run, projectId,
        roleStart: { writer: { kind: "condition", text: "Are the notes ready?", check: command ? "command" : "jev",
          command: command ? "unit" : undefined } } });
      const current = async () => {
        const disk = new Store(namespace);
        await disk.load();
        return disk.get(id)!;
      };
      const notices = (run: Run) => run.posts.filter(post => post.text.includes("the team lead decides"));
      let deliver!: () => void;
      const barrier = new Promise<void>(resolve => { deliver = resolve; });
      const fetch = vi.fn<typeof globalThis.fetch>(async url => {
        const path = new URL(String(url)).pathname;
        if (path === "/v1/models") return Response.json({ models: [{ name: model }] });
        expect(path).toBe("/v1/systemone");
        await barrier;
        return mode === "outage" ? new Response("", { status: 529 }) : reply("holds");
      });
      const terminal = vi.spyOn(OrcaAdapter.prototype, "runInTerminal").mockRejectedValue(new Error("Fixture host lost the command terminal"));
      const send = vi.spyOn(OrcaAdapter.prototype, "send").mockResolvedValue(true);
      const start = () => activateWorker(host, { cliPath: "/fake/orca", scheduledIntake: false, jevPorts: { run: keychain, transport: { fetch } } });
      const modelAsks = () => fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname === "/v1/systemone");
      const opens = active && mode !== "outage";
      const events = new EventLog(namespace, { stateRoot });
      try {
        await start();
        if (command) {
          await advance(id);
          expect(terminal).toHaveBeenCalledOnce();
        }
        if (active) {
          await vi.waitFor(() => expect(modelAsks()).toHaveLength(1), { interval: 5 });
          const waiting = await current();
          expect(notices(waiting)).toEqual([]);
          expect(roleGate(waiting, "writer").state).toBe("waiting");
          expect(waiting.startChecks?.writer).toMatchObject({ state: "unclear", jev: { state: "pending" } });
        }
        deliver();
        const check = async () => {
          const saved = await current();
          expect(saved.startChecks?.writer?.state).toBe(!active ? undefined : opens ? "pass" : "unclear");
          expect(roleGate(saved, "writer").state).toBe(opens ? "open" : "lead-decides");
          expect(notices(saved)).toHaveLength(mode === "outage" ? 1 : 0);
          const rows = (await events.list({ scope: { projectId } })).events.filter(event => event.kind === "decision" && event.runId === id);
          expect(rows).toMatchObject(active ? [{ actor: "jev", action: opens ? "jev-decided" : "jev-unavailable", data: { point: "rolestart" } }] : []);
        };
        await vi.waitFor(check, { interval: 5 });
        await deactivateWorker();
        await start();
        if (active) await advance(id);
        await check();
        expect(modelAsks()).toHaveLength(active ? 1 : 0);
        if (!active) expect(keychain).not.toHaveBeenCalled();
      } finally {
        deliver();
        await deactivateWorker();
        terminal.mockRestore();
        send.mockRestore();
      }
    },
  );

  it("enables sidebar review by default and leaves files intact until the dashboard approves each save or delete", async () => {
    await activateWorker(host, { scheduledIntake: false });
    await expect(Promise.resolve(commands.get("api.workstreamEditContext")!({ projectId }, board)))
      .resolves.toMatchObject({ ok: true, reviewAvailable: true });
    for (const name of ["saveWorkstream", "deleteWorkstream", "boardWorkstreamSave", "boardWorkstreamDelete"]) {
      expect(commands.has(`api.${name}`), name).toBe(false);
    }
    const answer = commands.get("api.answerWorkstream")!;
    const saved = await propose({ kind: "save", id, flow });
    expect(existsSync(file)).toBe(false);
    expect(saved.review).toMatchObject({ command: { kind: "save", flow }, file: `.conductor/workstreams/${id}.flow.json` });
    const saveResult = await answer({ projectId, token: saved.review.token, approve: true }, dashboard);
    expect(saveResult).toMatchObject({ ok: true, eventError: null });
    await expect(saved.result).resolves.toEqual(saveResult);
    const bytes = readFileSync(file, "utf8");
    expect(JSON.parse(bytes)).toEqual(flow);

    const deleted = await propose({ kind: "delete", id });
    expect(readFileSync(file, "utf8")).toBe(bytes);
    const deleteDecision = { projectId, token: deleted.review.token, approve: true };
    await expect(answer(deleteDecision, board)).rejects.toThrow(/open the Conductor sidebar/i);
    expect(readFileSync(file, "utf8")).toBe(bytes);
    const deleteResult = await answer(deleteDecision, dashboard);
    expect(deleteResult).toMatchObject({ ok: true, keptAt: expect.any(String), returned: [] });
    await expect(deleted.result).resolves.toEqual(deleteResult);
    expect(existsSync(file)).toBe(false);
    const { keptAt } = deleteResult as { keptAt: string };
    expect(readFileSync(keptAt, "utf8")).toBe(bytes);
  });

  it("refuses a stale Board proposal even when its file digest and impact still match", async () => {
    await activateWorker(host, { scheduledIntake: false });
    const original = JSON.stringify(flow);
    writeFileSync(file, original);
    const staleFlow = { ...flow, name: "Older edits" };
    const op = { kind: "save", id, flow: staleFlow } as const;
    const impact = commands.get("api.workstreamImpact")!;
    const before = await impact({ projectId, op }, board) as { ok: boolean; token: string; baseDigest: string };
    expect(before).toMatchObject({ ok: true, baseDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const draft = { sessionId: randomUUID(), id, baseDigest: before.baseDigest, originalName: flow.name, flow: staleFlow };
    const draftRequest = commands.get("api.workstreamDraft")!;
    const recoverer = { panel: { id: "recovered-board", surface: "editor", contributionId: "factory-board" } } as unknown as Context;
    await draftRequest({ action: "store", projectId, draft }, board);
    await expect(Promise.resolve(draftRequest({ action: "read", projectId }, recoverer))).resolves.toEqual(draft);
    const newer = { ...draft, flow: { ...flow, name: "Newer edits" } };
    await draftRequest({ action: "store", projectId, draft: newer }, recoverer);
    expect(await impact({ projectId, op, baseDigest: draft.baseDigest }, board)).toEqual(before);

    const review = commands.get("api.workstreamReview")!;
    const published = new Promise<string>(resolve => {
      post.mockImplementation(event => { if (event === "workstream-review-changed") resolve("Stale proposal reached sidebar review"); });
    });
    try {
      const result = Promise.resolve(review({ ...op, projectId, baseDigest: draft.baseDigest,
        expect: before.token, operationId: randomUUID() }, board)).catch((reason: Error) => reason.message);
      await expect(Promise.race([published, result])).resolves.toMatch(/Reopen Workstreams to recover the latest edits/);
      expect(await review({}, dashboard)).toBe(false);
    } finally { post.mockReset(); }
    const accepted = await propose({ ...op, flow: newer.flow }, recoverer);
    expect(accepted.review.command).toMatchObject({ flow: newer.flow });
    await commands.get("api.answerWorkstream")!({ projectId, token: accepted.review.token, approve: false }, dashboard);
    await expect(accepted.result).rejects.toThrow("declined");
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it.each(["saved digest", "routing impact"] as const)("refuses confirmation when the %s changed after review", async (changed) => {
    await activateWorker(host, { scheduledIntake: false });
    const original = JSON.stringify(flow);
    writeFileSync(file, original);
    const { result, review } = await propose({ kind: "delete", id });

    let remaining = original;
    if (changed === "saved digest") {
      remaining = JSON.stringify({ ...flow, name: "Renamed elsewhere" });
      writeFileSync(file, remaining);
    } else {
      writeFileSync(settingsFile, JSON.stringify({
        version: 1, routing: { rules: [{ id: "new-triage-rule", when: { kinds: ["bug"] }, goesTo: { workstream: id, block: null } }] },
      }));
    }

    const response = await commands.get("api.answerWorkstream")!({ projectId, token: review.token, approve: true }, dashboard);
    expect(response).toMatchObject(changed === "saved digest"
      ? { ok: false, code: "stale" }
      : { ok: false, code: "impact-changed", impact: { rules: [{ ruleId: "new-triage-rule" }] } });
    await expect(result).resolves.toEqual(response);
    expect(readFileSync(file, "utf8")).toBe(remaining);
  });
});

it.each([true, false])("discovers scheduled intake only when the verified route port is enabled (%s)", async (enabled) => {
  const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), "o-intake-")));
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  const projectPath = join(fakeHome, "checkout");
  const projectId = "proj-intake";
  const folder = join(projectPath, ".conductor", "workstreams");
  const repository = "acme/app";
  const workerRoot = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../src"));
  const namespace = dataDir(workerRoot, process.platform, fakeHome);
  const listIssues = vi.fn(async () => [{
    number: 44, title: "Handle a bug", body: "See src/ui/panel.tsx", state: "open" as const,
    url: `https://github.com/${repository}/issues/44`, labels: ["factory", "bug"], author: "tester", createdAt: "2026-03-01T10:00:00Z",
  }]);
  const commands = new Map<string, (input: unknown, context?: Parameters<Parameters<OrcaWorker["panels"]["handle"]>[1]>[1]) => unknown>();
  const fakeHost: OrcaWorker = {
    ...worker,
    host: {
      ...worker.host,
      call: async <T,>(method: string) => (method === "project.list"
        ? { projects: [{ id: projectId, name: "Intake fixture", hostId: "local", path: projectPath }] }
        : method === "workspace.readContext" ? { workspaceId: projectId + "::checkout" }
        : method === "workspace.list" ? { workspaces: [] } : {}) as T,
    },
    panels: {
      ...worker.panels,
      post: vi.fn(),
      handle: (name, handler) => {
        commands.set(name, (input, context = {}) => handler(input, context));
        return { dispose() { commands.delete(name); } };
      },
    },
  };
  const minuteTicks: (() => unknown)[] = [];
  const interval = globalThis.setInterval;
  const capture = vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 60_000 && typeof fn === "function") {
      minuteTicks.push(() => fn());
      return { unref() {} } as unknown as ReturnType<typeof setInterval>;
    }
    return interval(fn, ms, ...args);
  }) as typeof setInterval);
  try {
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    mkdirSync(folder, { recursive: true });
    const support = FLOW_PRESETS.find(({ id }) => id === "support")!;
    writeFileSync(join(folder, "support.flow.json"), JSON.stringify(support.flow));
    writeFileSync(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { repository } } }));
    await activateWorker(fakeHost, {
      ...(!enabled && { scheduledIntake: false }),
      intakePorts: { github: () => ({
        listIssues, getIssue: async () => null, findIssuesByMarkers: async () => new Map(),
        createIssue: async () => { throw new Error("Scheduled intake must not create remote issues."); },
        ensureLabel: async () => { throw new Error("Scheduled intake must not alter remote labels."); },
        addLabel: async () => { throw new Error("Scheduled intake must not alter remote labels."); },
      }) },
    });
    await expect(commands.get("api.intakeAutomations")!({ projectId, create: true })).rejects.toThrow("only available from the CLI");
    expect(commands.has("api.installFlowPreset")).toBe(false);
    const board = { panel: { id: "board-frame", surface: "editor", contributionId: "factory-board" } } as never;
    await expect(commands.get("api.factoryStatus")!({ projectId }, board)).resolves.toMatchObject({ ok: true, paused: false });
    await expect(commands.get("api.boardInboxItems")!({ projectId }, board)).resolves.toMatchObject({ rows: [] });
    const impact = { projectId, op: { kind: "delete", id: "support" } };
    await expect(commands.get("api.workstreamImpact")!(impact, board)).resolves.toMatchObject({ ok: true, items: [] });
    await expect(commands.get("api.workstreamImpact")!({ ...impact, panel: { surface: "editor", contributionId: "factory-board" } }))
      .rejects.toThrow("only available in the Factory Board");
    expect(commands.has("api.saveWorkstream")).toBe(false);
    expect(commands.has("api.deleteWorkstream")).toBe(false);
    await expect(commands.get("api.saveFlow")!({ projectId, id: "support", flow: support.flow, panel: { surface: "panel", contributionId: "dashboard" } }, board))
      .rejects.toThrow("not available in the Factory Board");
    await expect(commands.get("api.settingsOpenFile")!({ projectId, panel: board })).rejects.toThrow("only available in the Factory Board");
    for (const action of ["api.archiveReopen", "api.archiveFollowUp"]) {
      await expect(commands.get(action)!({ projectId, runId: "R00000000", panel: board })).rejects.toThrow("only available in the Factory Board");
      await expect(commands.get(action)!({ projectId, runId: "R00000000" }, board)).resolves.toMatchObject({ ok: false, reason: "run-gone" });
    }
    const file = ".conductor/teams/copied-team.team.json";
    const text = JSON.stringify({ ...team("team"), futureField: { keep: true } });
    const create = { projectId, file, text, create: true };
    await expect(commands.get("api.boardTeamSave")!(create)).rejects.toThrow("only available in the Factory Board");
    expect(existsSync(join(projectPath, file))).toBe(false);
    await expect(commands.get("api.boardTeamSave")!(create, board)).resolves.toMatchObject({ ok: true, file, entry: { file, team: { mode: "team" } } });
    await expect(commands.get("api.boardTeamRead")!({ projectId, file, panel: board })).rejects.toThrow("only available in the Factory Board");
    await expect(commands.get("api.boardTeamRead")!({ projectId, file }, board)).resolves.toMatchObject({ ok: true, text });
    await expect(commands.get("api.boardTeamDelete")!({ projectId, file, panel: board })).rejects.toThrow("only available in the Factory Board");
    await expect(commands.get("api.boardTeamDelete")!({ projectId, file }, board)).resolves.toMatchObject({ ok: false, error: "changed-outside" });
    await expect(commands.get("api.boardTeamSave")!({ ...create, text: JSON.stringify(team("team")) }, board)).resolves.toMatchObject({ ok: false, error: "exists" });
    expect(readFileSync(join(projectPath, file), "utf8")).toBe(text);
    // The board calls the preset and start methods; the board-frame guard must not block them.
    for (const name of ["api.state", "api.start", "api.savePreset", "api.deletePreset"]) {
      expect(commands.has(name), `${name} is registered for the board`).toBe(true);
    }
    await expect(commands.get("api.deletePreset")!({ id: "no-such-preset" }, board)).resolves.toMatchObject({ ok: true });
    await expect(commands.get("api.pause")!({ projectId, panel: { contributionId: "dashboard" } }, board)).rejects.toThrow("not available in the Factory Board");
    await expect(commands.get("api.factoryStatus")!({ projectId }, board)).resolves.toMatchObject({ ok: true, paused: false });
    const inbox = commands.get("api.boardInbox")!;
    const confirmed = async (input: unknown) => {
      const result = inbox(input, board);
      const dashboard = { panel: { id: "dash", surface: "panel", contributionId: "dashboard" } } as never;
      await vi.waitFor(async () => expect(await commands.get("api.inboxReview")!({}, dashboard)).toBe(true));
      const delivery = vi.mocked(fakeHost.panels.post).mock.calls.findLast(([name]) => name === "inbox-review");
      const { token } = delivery![1] as { token: string };
      await commands.get("api.answerInbox")!({ token, projectId, approve: true }, dashboard);
      return result;
    };
    const check = { projectId, action: "checkAdd" };
    await expect(inbox({ ...check, panel: board })).rejects.toThrow("only available in the Factory Board");
    await expect(inbox({ ...check, allProjects: true }, board)).rejects.toThrow();
    await expect(inbox(check, board)).resolves.toBeNull();
    await expect(inbox({ projectId, action: "checkSend" }, board)).resolves.toBeNull();
    for (const name of ["intakeAdd", "intakeSend", "intakeResume", "intakeAbandon", "intakeSweep"]) {
      expect(commands.has(`api.${name}`)).toBe(false);
    }
    const persisted = new WorkItems(namespace);
    if (!enabled) {
      expect(minuteTicks).toHaveLength(1);
      expect(await confirmed({ projectId, action: "sweep" })).toMatchObject({ skipped: "receipt-unwired" });
      const fields = { title: "Keep report filters", kind: "feature", details: "", goesTo: null, openIssue: false };
      await expect(confirmed({ projectId, action: "add", fields, target: null })).resolves.toMatchObject({
        state: "committed", request: { title: fields.title, issue: null },
      });
      await expect(inbox(check, board)).resolves.toMatchObject({ state: "committed", fields });
      await expect(inbox({ projectId, action: "send", target: { repository: "acme/other", label: "factory" }, numbers: [44] }, board)).rejects.toThrow();
      expect(listIssues).not.toHaveBeenCalled();
      expect(await persisted.all()).toEqual([]);
      return;
    }
    expect(minuteTicks).toHaveLength(2);
    // Intake is registered before the digest. Wait for the intake tick to settle rather than polling its write.
    await minuteTicks[0]();
    const intake = new IntakeStore(namespace);
    expect(await intake.sweepState(projectId)).toMatchObject({ result: "ran" });
    expect(listIssues).toHaveBeenCalledOnce();
    expect(await intake.listClaims(projectId)).toEqual([]);
    const [queued] = await persisted.queuedRouteEntries(projectId);
    expect(queued).toMatchObject({ identity: { ordinal: 0 }, item: { flow: null, visits: [{ workstream: "support", stage: "in" }] } });
    expect(queued.operationId).toMatch(/^intake-route:/);
    const { events } = await new EventLog(namespace).list();
    expect(events.filter(({ action }) => action === "routed")).toEqual([expect.objectContaining({ itemId: queued.item.id, projectId, actor: "conductor" })]);
  } finally {
    await deactivateWorker();
    capture.mockRestore();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
