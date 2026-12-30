// The boundary of F7.5: agents cannot grant, revoke, undo or read a grant code. Each layer of the design's
// "Why agents cannot grant" has its own test here, plus the structural split that keeps the owner handlers off
// every agent-reachable surface.
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { dataDir, socketPath } from "../src/shared/paths";
import { LEAD_TOOLS, MEMBER_TOOLS } from "../src/shared/modes";
import { checkTeam } from "../src/shared/team";
import type { GrantRequestView, OwnerResult } from "../src/shared/views";
import type { OrcaAdapter, OrcaWorker } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import {
  CONDUCTOR_PANEL_CONTRIBUTION_ID,
  createOwnerRegistry,
  OWNER_ACTION_NAMES,
  OWNER_PANEL_NAMES,
  pendingBriefRevision,
  type OwnerActionName,
  type OwnerApi,
  type OwnerRegistry,
} from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleClient, handleOwnerAction, type ClientDeps } from "../src/worker/client";
import { ownerTerminalAllowed } from "../src/cli/orca-conductor";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

/** Names no agent-reachable command may carry, whatever a later plan adds to the registry. */
const FORBIDDEN = ["approve", "grant", "revoke", "undo", "approval", "grantapproval", "revokeapproval", "undoapproval"];
/** The owner actions that must exist in the registry, injected or not (F10's own effects). */
const EXPECTED_OWNER_ACTIONS: readonly OwnerActionName[] = [
  "grantApproval", "grantGateApproval", "grantBriefApproval", "undoApproval", "revokeApproval",
  "approveCard",
  "sendBackCard", "undoLast", "retryCard", "takeOverCard", "confirmBriefCard", "answerDecision", "routeCard",
  "pauseAsOwner", "resume", "returnToFactory", "gateDecide", "retry", "reopen",
  "duplicateAnswer", "jevSetKey", "jevRefreshModels", "jevTest", "jevDisconnect", "jevRecover",
];
const duplicateAnswer = vi.fn(async () => ({ ok: true as const }));
const panelOnlyGateActions = ["gateDecide", "retry", "reopen", "returnToFactory"] as const;
const panelOnlyFactoryActions = [...panelOnlyGateActions, "commandRunNow", "duplicateAnswer", "jevSetKey", "jevRefreshModels", "jevTest", "jevDisconnect", "jevRecover"] as const;
/** Compile-time guard: no registered owner handler may ever become a key of ClientDeps or Api. */
type OwnerHandlerName = keyof OwnerApi;
const noOwnerActionInClientDeps: Extract<keyof ClientDeps, OwnerHandlerName> extends never
  ? true
  : ["an owner action reached ClientDeps", Extract<keyof ClientDeps, OwnerHandlerName>] = true;
const noOwnerActionInApi: Extract<keyof Api, OwnerHandlerName> extends never
  ? true
  : ["an owner action reached createApi", Extract<keyof Api, OwnerHandlerName>] = true;

/** The pseudo-terminal helper needs python3; the rest of the boundary suite runs without it. */
const hasPython3 = spawnSync("python3", ["-c", "import pty"], { timeout: 5_000 }).status === 0;

/**
 * Runs a command on a real pseudo-terminal, so its stdin is interactive (`process.stdin.isTTY` is true).
 * The Python helper is the only portable way to do that in a test process without a native dependency.
 */
async function runInPty(command: string[], env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  const script = `
import os, pty, sys
argv = sys.argv[1:]
pid, master = pty.fork()
if pid == 0:
    os.environ.update(${JSON.stringify(env)})
    os.execvp(argv[0], argv)
out = b""
while True:
    try:
        chunk = os.read(master, 65536)
    except OSError:
        break
    if not chunk:
        break
    out += chunk
_, status = os.waitpid(pid, 0)
os.write(1, out)
sys.exit(os.waitstatus_to_exitcode(status))
`;
  const helperDir = await mkdtemp(join(tmpdir(), "conductor-pty-"));
  const helper = join(helperDir, "run-in-terminal.py");
  await writeFile(helper, script);
  const result = await new Promise<{ code: number | null; output: string }>((resolve) => {
    execFile("python3", [helper, ...command], { timeout: 15_000, env: { PATH: process.env.PATH ?? "" } }, (error, stdout, stderr) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, output: `${stdout}${stderr}` }));
  });
  await rm(helperDir, { force: true, recursive: true });
  return result;
}

const planText = `# Checked plan
Template: conductor-plan v1
Status: approved
Review: optional
Mode: team
Rounds: 1
Plan approval: no
Team: Plan Build
## Goal
G1: The owner confirms the board.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep confirmation.
## Design
Read the draft as-is.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
Q1 — Keep a copy? — blocks: none — pick: yes
## Tasks
### 1. Save draft
- Role: builder
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
const planPath = "docs/plans/build.md";
const startedAt = "2026-12-10T12:00:00.000Z";
const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const panelCaller = { panel: { id: "session-frame", surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID }, signal: new AbortController().signal };
const foreignCaller = { ...panelCaller, panel: { ...panelCaller.panel, contributionId: "another-plugin" } };
const editorCaller = { ...panelCaller, panel: { ...panelCaller.panel, surface: "editor" } };

const checked = checkTeam({
  version: 1, mode: "team", name: "Plan Build", lead: { agent: "the assistant" },
  roles: [{ name: "builder", agent: "the assistant", folders: [], instructions: "Build" }],
});
if (!checked.ok) throw new Error(checked.errors.join("\n"));
const team = checked.team;

let root: string;
let namespace: string;
let workspace: string;
let store: Store;
let approvals: ApprovalService;
let events: EventLog;
let registry: OwnerRegistry;
let handlers: Map<string, (input: unknown, context: unknown) => unknown>;
let logs: string[];
let sentMessages: Array<{ terminalId: string; text: string }>;
type EffectSpy = ReturnType<typeof vi.fn<() => Promise<Record<string, unknown>>>>;
let effectSpies: Record<"approveCard" | "sendBackCard" | "undoLast" | "retryCard" | "takeOverCard" | "answerDecision" | "routeCard"
  | "pauseAsOwner" | "resume" | "returnToFactory" | "gateDecide" | "retry" | "reopen", EffectSpy>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-boundary-"));
  namespace = join(root, "state");
  workspace = join(root, "repo");
  await mkdir(join(workspace, "docs/plans"), { recursive: true });
  await writeFile(join(workspace, planPath), planText);
  logs = [];
  sentMessages = [];
  store = new Store(namespace, (message) => logs.push(message));
  await store.load();
  events = new EventLog(namespace, { stateRoot: root, log: (message) => logs.push(message) });
  approvals = new ApprovalService(namespace, {
    stateRoot: root, clock: () => startedAt, openVisit: async () => startedAt,
    writer: { recordOnce: (key, event, at) => events.appendOnce(key, event, at) },
  });
  handlers = new Map();
  const shimAdapter = {
    orca: { host: { call: async () => ({}) } },
    learnProfile: () => undefined,
    noteWorking: () => undefined,
    listWorkspaces: async () => [],
    focusedWorkspace: async () => null,
    send: async () => true,
    stateOf: () => null,
  } as unknown as OrcaAdapter;
  initCollaboration(shimAdapter, store, async (session) => ({ team: session.team, source: "the test team" }), "/plugins/conductor/bin/agent-team");
  effectSpies = {
    approveCard: vi.fn(async () => ({ approved: true })),
    sendBackCard: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ sentBack: true })),
    undoLast: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ undone: true })),
    retryCard: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ retried: true })),
    takeOverCard: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ takenOver: true })),
    answerDecision: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ answered: true })),
    routeCard: vi.fn<() => Promise<Record<string, unknown>>>(async () => ({ routed: true })),
    pauseAsOwner: vi.fn(async () => ({ paused: true })),
    resume: vi.fn(async () => ({ resumed: true })),
    returnToFactory: vi.fn(async () => ({ lands: "block" })),
    gateDecide: vi.fn(async () => ({ decided: true })),
    retry: vi.fn(async () => ({ retried: true })),
    reopen: vi.fn(async () => ({ reopened: true })),
  };
  registry = createOwnerRegistry({
    approvals,
    store,
    duplicate: { panelOnly: true, execute: duplicateAnswer.mockClear() },
    notify: async (terminalId, text) => {
      sentMessages.push({ terminalId, text });
      return true;
    },
    changed: () => undefined,
    ownerUser: () => "owner",
    workspace: async () => ({ ok: true, projectId: "repo", root: workspace }),
    resolveTeam: async () => ({ team, source: { kind: "file", file: "build.team.json" } }),
    decisionLog: {
      target: async id => id === "decision-1" ? { projectId: "repo", revision: 1, pointLabel: "Stage exit" } : null,
      undo: async () => { throw new Error("Unexpected Jev Undo from boundary fixture"); },
    },
    actions: {
      approveCard: { execute: effectSpies.approveCard },
      sendBackCard: { execute: effectSpies.sendBackCard },
      undoLast: { execute: effectSpies.undoLast },
      retryCard: { execute: effectSpies.retryCard },
      takeOverCard: { execute: effectSpies.takeOverCard },
      answerDecision: { execute: effectSpies.answerDecision },
      routeCard: { execute: effectSpies.routeCard },
      pauseAsOwner: { execute: effectSpies.pauseAsOwner },
      resume: { execute: effectSpies.resume },
      returnToFactory: { execute: effectSpies.returnToFactory, panelOnly: true },
      gateDecide: { execute: effectSpies.gateDecide },
      retry: { execute: effectSpies.retry },
      reopen: { execute: effectSpies.reopen },
    },
  });
  registry.registerPanels({
    handle(name, handler) {
      handlers.set(name, handler);
      return { dispose() { handlers.delete(name); } };
    },
  });
  vi.clearAllMocks();
});

afterEach(async () => {
  registry.dispose();
  handlers.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

const panelCall = (name: string, input: unknown = {}, context: unknown = panelCaller): Promise<unknown> =>
  Promise.resolve(handlers.get(`api.${name}`)!(input, context));
const panel = (name: string, input: unknown = {}, context: unknown = panelCaller) =>
  panelCall(name, input, context) as Promise<OwnerResult<Record<string, unknown>>>;
const pending = () => panelCall("pendingGrants") as Promise<GrantRequestView[]>;

/** Seed a pending non-factory brief for `confirmBriefCard` and return its expected revision. */
async function seedPendingBrief(terminalId = "lead"): Promise<string> {
  const pendingBrief = {
    brief: { title: "Brief", goal: "Build", requirements: [], acceptance: [], constraints: [], outOfScope: [] },
    roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 1, at: startedAt,
  };
  const lead: LeadSession = {
    terminalId, workspaceId: null, path: workspace, projectId: "repo", projectName: "Repo",
    source: { kind: "inline" }, team, mode: null, locked: null, roles: [], brief: pendingBrief,
    agentSessionId: null, createdAt: startedAt, endedAt: null,
  };
  await store.setLead(lead);
  return pendingBriefRevision(pendingBrief);
}

/** Every file the plugin wrote in its own state namespace. */
async function stateFiles(): Promise<string[]> {
  const contents: string[] = [];
  const walk = async (path: string) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else contents.push(await readFile(child, "utf8"));
    }
  };
  await walk(namespace);
  return contents;
}

/** Exact payloads for all registered mutations, including the panel-only factory actions. */
async function sampleInputs(): Promise<Record<OwnerActionName, Record<string, unknown>>> {
  const revision = await seedPendingBrief("lead");
  const granted = await panel("grantApproval", { planPath, expectedDigest: digest(planText) });
  if (!granted.ok) throw new Error(granted.error);
  const approvalId = (granted.record as { id: string }).id;
  const gate = { itemId: "WI-0001", workstream: "dev", block: "release", visit: "visit-1", visitAt: startedAt };
  const jev = { projectId: "repo", operationId: "11111111-1111-4111-8111-111111111111" };
  return {
    duplicateAnswer: { itemId: gate.itemId, expectedRevision: 1, operationId: jev.operationId, answer: "duplicate", ofRef: "#33" },
    jevSetKey: { ...jev, key: "fake-key-only-for-boundary" },
    jevRefreshModels: jev,
    jevTest: { ...jev, model: "jev-latest" },
    jevDisconnect: jev,
    jevRecover: { ...jev, generation: jev.operationId },
    grantApproval: { planPath },
    grantGateApproval: { itemId: "WI-0001", blockId: "release", visitAt: startedAt },
    grantBriefApproval: { itemId: "WI-0002", brief: { title: "Stage", goal: "Ship" } },
    undoApproval: { approvalId },
    revokeApproval: { approvalId },
    approveCard: { cardId: "gate:WI-0001:release:now", revision: "rev-1" },
    sendBackCard: { itemId: "WI-0001", blockId: "release", visitAt: startedAt, expectedRevision: "rev-1", note: "Needs test" },
    undoLast: { actionId: "act-1" },
    undoJevDecision: { decisionId: "decision-1", expectedRevision: 1, operationId: "jev-undo-1" },
    retryCard: { itemId: "WI-0001", blockId: "build", visitAt: startedAt, expectedRevision: "rev-1" },
    takeOverCard: { itemId: "WI-0001", blockId: "build", visitAt: startedAt, expectedRevision: "rev-1" },
    confirmBriefCard: { terminalId: "lead", expectedRevision: revision },
    answerDecision: { itemId: "WI-0001", blockId: "decision", visitAt: startedAt, expectedRevision: "rev-1", answer: "Use SQLite" },
    routeCard: { itemId: "WI-0001", expectedRevision: 1, expectedVisit: null, request: { mode: "pick-target", target: { workstream: "dev", block: "build" } } },
    pauseAsOwner: {},
    resume: {},
    returnToFactory: { projectId: "repo", itemId: "WI-0001", seq: 1 },
    gateDecide: { ...gate, decision: "changes", note: "Needs test" },
    retry: { ...gate, escalatedAt: startedAt },
    reopen: { ...gate, actionId: "act-1" },
    commandRunNow: {
      projectId: "repo", requestId: "11111111-1111-4111-8111-111111111111",
      token: "22222222-2222-4222-8222-222222222222", approve: true,
    },
  };
}

describe("layer 1: no agent command", () => {
  it("names no grant, revoke, undo or code command among the agent-team tools", async () => {
    await seedPendingBrief("lead");
    const toolNames = [...Object.values(LEAD_TOOLS), ...Object.values(MEMBER_TOOLS)].map((tool) => tool.replace("agent-team ", "").toLowerCase());
    for (const name of toolNames) {
      expect(FORBIDDEN).not.toContain(name);
    }
    const help = await handleShim({ command: "help", input: {}, terminalId: "lead", workspaceId: null, userDataPath: null, cwd: workspace });
    expect(help.isError).toBe(false);
    for (const name of [...FORBIDDEN, ...OWNER_PANEL_NAMES]) {
      expect(help.text.toLowerCase()).not.toContain(`  ${name.toLowerCase()}  `);
    }
    // The worker's own command list refuses approval-like and registered owner names outright.
    for (const name of ["approve", "grant", "revoke", "undo", "approval", "grantApproval", "confirmBriefCard", "answerDecision", "routeCard", "pendingGrants"]) {
      const answer = await handleShim({ command: name, input: {}, terminalId: "lead", workspaceId: null, userDataPath: null, cwd: workspace });
      expect(answer.isError, `${name} must not be an agent-team command`).toBe(true);
      expect(answer.text).toContain(`Unknown command "${name.toLowerCase()}"`);
    }
  });
});

describe("layer 2: no grant on the socket", () => {
  it("keeps every registered owner action out of createApi, ClientDeps and handleShim", () => {
    const adapter = {
      orca: { host: { call: async () => ({ projects: [] }) } },
      listWorkspaces: async () => [],
      focusedWorkspace: async () => null,
    } as unknown as OrcaAdapter;
    const api = createApi({
      adapter, store, workItems: new WorkItems(namespace), eventLog: events, approvals, intake: {} as never,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
    });
    const apiKeys = Object.keys(api);
    const depsKeys = Object.keys({ api: null, lastReply: null, send: null, state: null, workspaces: null } as unknown as ClientDeps);
    // The compiler enforces the same rule on the real surfaces: no registered owner handler may be a ClientDeps or Api key.
    expect(noOwnerActionInClientDeps).toBe(true);
    expect(noOwnerActionInApi).toBe(true);
    const shimNames = [...Object.values(LEAD_TOOLS), ...Object.values(MEMBER_TOOLS)].map((tool) => tool.replace("agent-team ", ""));
    for (const name of OWNER_ACTION_NAMES) {
      expect(apiKeys, `${name} must not be in createApi`).not.toContain(name);
      expect(depsKeys, `${name} must not be in ClientDeps`).not.toContain(name);
      expect(shimNames, `${name} must not be an agent-team command`).not.toContain(name);
    }
    // The registry's own list, so an owner action F10 adds later is covered too.
    for (const name of OWNER_PANEL_NAMES) {
      expect(apiKeys).not.toContain(name);
      expect(depsKeys).not.toContain(name);
      expect(shimNames).not.toContain(name);
    }
    for (const name of FORBIDDEN) {
      expect(apiKeys.map((key) => key.toLowerCase())).not.toContain(name);
      expect(depsKeys.map((key) => key.toLowerCase())).not.toContain(name);
    }
    expect(apiKeys).toContain("approvalRecords");
    expect(apiKeys).toContain("approvalFor");
  });

  it("lets a client request a Plan challenge but not read its code or grant the approval", async () => {
    const client = { client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace };
    const opened = await handleOwnerAction({
      ...client, command: "owner-action-request", input: { verb: "approve", args: [planPath] },
    }, registry);
    const requests = await pending();
    expect(requests).toHaveLength(1);
    const { requestId, code } = requests[0]!;
    expect(opened).toMatchObject({ isError: false, data: { ok: true, requestId } });
    expect(opened?.data).not.toHaveProperty("code");
    expect(opened?.text).not.toContain(code);

    const denied = { isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } };
    expect(await handleOwnerAction({ ...client, command: "approve", input: { args: [planPath] } }, registry)).toMatchObject(denied);
    expect(await handleOwnerAction({ ...client, command: "pendingGrants", input: {} }, registry)).toMatchObject(denied);
    expect(await handleOwnerAction({ ...client, command: "owner-action-redeem", input: { requestId } }, registry)).toMatchObject(denied);
    expect(await approvals.readApprovalRecords()).toEqual([]);
    const refusals = (await events.list({ limit: 50 })).events.filter(({ action }) => action === "approval-refused");
    expect(refusals.length).toBeGreaterThan(0);
    expect(JSON.stringify(refusals)).not.toContain(planPath);
  });

  it("refuses a forged request on every registered action, and names no code read", async () => {
    for (const name of OWNER_ACTION_NAMES) {
      const answer = await handleOwnerAction({
        command: name, client: true, terminalId: "agent", input: {}, workspaceId: null, userDataPath: null, cwd: workspace,
      }, registry);
      expect(answer, `${name} must refuse a direct socket call`).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
    }
    // A pending code is only readable through the verified panel.
    await registry.request({ action: "grantApproval", input: { planPath } });
    const answer = await handleOwnerAction({
      command: "pendingGrants", client: true, terminalId: null, workspaceId: null, input: {}, userDataPath: null, cwd: workspace,
    }, registry);
    expect(answer).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });
});

describe("layer 3: the code comes from the verified panel only", () => {
  it("shows a code only on the panel channel and never in disk files, logs, events, traces or adapter.send", async () => {
    const revision = await seedPendingBrief("lead");
    const openedPlan = await registry.request({ action: "grantApproval", input: { planPath } });
    const openedBrief = await registry.request({ action: "confirmBriefCard", input: { terminalId: "lead", expectedRevision: revision } });
    const requests = await pending();
    expect(requests).toHaveLength(2);
    const codes = requests.map((item) => item.code);
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify([openedPlan, openedBrief])).not.toContain(codes[0]!);
    expect(JSON.stringify([openedPlan, openedBrief])).not.toContain(codes[1]!);

    // Redeem both: plan creates a record and audit events; confirmBriefCard sends a message via adapter.send (notify).
    for (const request of requests) {
      await expect(registry.redeem({ requestId: request.requestId, code: request.code })).resolves.toMatchObject({ ok: true });
    }
    expect(sentMessages.length).toBeGreaterThan(0);

    const files = (await stateFiles()).join("\n");
    const eventDump = JSON.stringify((await events.list({ limit: 100 })).events);
    const logDump = logs.join("\n");
    const sendDump = JSON.stringify(sentMessages);
    const runTraceDump = JSON.stringify(store.allRuns());
    for (const code of codes) {
      expect(files).not.toContain(code);
      expect(eventDump).not.toContain(code);
      expect(logDump).not.toContain(code);
      expect(sendDump).not.toContain(code);
      expect(runTraceDump).not.toContain(code);
    }
  });

  it("submits every CLI owner mutation without, with wrong, with mismatched code and with altered payload", async () => {
    const inputs = await sampleInputs();
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const action of OWNER_ACTION_NAMES) {
      // Each action is a separate owner session: stay below the global wrong-code and request limits.
      vi.setSystemTime(Date.now() + 20 * 60_000);
      const opened = await registry.request({ action, input: inputs[action] });
      if (panelOnlyFactoryActions.some((panelOnly) => action === panelOnly)) {
        expect(opened, `${action} must refuse the CLI challenge`).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
        if (action === "commandRunNow" || action === "duplicateAnswer") expect(await pending()).toEqual([]);
        if (action === "duplicateAnswer") expect(duplicateAnswer).not.toHaveBeenCalled();
        continue;
      }
      expect(opened, `${action} should open a challenge`).toMatchObject({ ok: true });
      const sibling = await registry.request({ action: "grantGateApproval", input: { itemId: "WI-SIB", blockId: "release", visitAt: startedAt } });
      expect(sibling).toMatchObject({ ok: true });
      const list = await pending();
      const own = list.find((item) => item.requestId === (opened as { requestId: string }).requestId)!;
      const other = list.find((item) => item.requestId === (sibling as { requestId: string }).requestId)!;
      const wrong = own.code === "000000" ? "000001" : "000000";

      // Without code: refused.
      await expect(registry.redeem({ requestId: own.requestId })).resolves.toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
      // Wrong code: refused.
      await expect(registry.redeem({ requestId: own.requestId, code: wrong })).resolves.toMatchObject({ ok: false, code: "GRANT_CODE_INVALID" });
      // Mismatched code (sibling request's code): refused.
      await expect(registry.redeem({ requestId: own.requestId, code: other.code })).resolves.toMatchObject({ ok: false, code: "GRANT_CODE_INVALID" });
      // Altered payload on redemption: refused, even with the valid code.
      await expect(registry.redeem({
        requestId: own.requestId, code: own.code, action: "revokeApproval", input: { approvalId: "APR-00000000" },
      })).resolves.toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });

      // Clean up pending requests before the next action.
      await panel("denyGrantRequest", { requestId: own.requestId });
      await panel("denyGrantRequest", { requestId: other.requestId });
    }
    for (const spy of Object.values(effectSpies)) expect(spy).not.toHaveBeenCalled();
  });

  it("uses the verified panel for factory gate actions and the frozen CLI challenge for Resume", async () => {
    const inputs = await sampleInputs();
    for (const action of panelOnlyGateActions) {
      expect(await panel(action, inputs[action], foreignCaller)).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      expect(effectSpies[action]).not.toHaveBeenCalled();
      expect(await panel(action, inputs[action])).toMatchObject({ ok: true });
      expect(effectSpies[action]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(inputs[action]), expect.objectContaining({
        projectId: "repo", operationId: expect.any(String), principal: { type: "owner", via: "panel", osUser: "owner" },
      }));
    }
    const opened = await handleOwnerAction({
      command: "owner-action-request", client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
      input: { verb: "factory-resume", args: ["resume", "--project", "repo"] },
    }, registry);
    expect(opened).toMatchObject({ isError: false, data: { action: "resume", target: "repo" } });
    expect(effectSpies.resume).not.toHaveBeenCalled();
    const { code, requestId } = (await pending())[0]!;
    expect(await registry.redeem({ code, requestId })).toMatchObject({ ok: true, resumed: true });
    expect(effectSpies.resume).toHaveBeenCalledTimes(1);
    expect(await registry.redeem({ code, requestId })).toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
  });

  it("refuses a caller whose contributionId is not Conductor's panel on every registered handler", async () => {
    for (const name of OWNER_ACTION_NAMES) {
      await expect(panel(name, { planPath }, foreignCaller)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      await expect(panel(name, { planPath }, editorCaller)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      await expect(panel(name, { planPath }, {})).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    }
    await expect(panelCall("pendingGrants", {}, foreignCaller)).resolves.toEqual([]);
    await expect(panelCall("pendingGrants", {}, editorCaller)).resolves.toEqual([]);
    await expect(panelCall("pendingGrants", {}, { caller: panelCaller.panel })).resolves.toEqual([]);
    await expect(panelCall("pendingGrants", { panel: panelCaller.panel }, {})).resolves.toEqual([]);
    await expect(panel("denyGrantRequest", { requestId: "req-1" }, foreignCaller)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(panelCall("boardGrantStatus", { projectId: "repo" }, foreignCaller)).resolves.toBeNull();
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });
});

describe("layer 4: the agent environment is refused", () => {
  let dir: string;
  let binary: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "conductor-boundary-cli-"));
    binary = join(dir, "orca-conductor.cjs");
    await build({ entryPoints: ["src/cli/orca-conductor.ts"], bundle: true, platform: "node", format: "cjs", outfile: binary, logLevel: "silent" });
  });
  afterAll(() => rm(dir, { force: true, recursive: true }));

  it("stops owner commands including factory resume under piped stdin", async () => {
    const run = (args: string[], env: Record<string, string>) =>
      new Promise<{ code: number | string | null | undefined; stderr: string; stdout: string }>((resolve) => {
        execFile(process.execPath, [binary, ...args], { timeout: 20_000, env: { PATH: process.env.PATH ?? "", ...env } }, (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code ?? 1) : 0, stderr, stdout }));
      });
    for (const args of [["approve", planPath], ["approve", "--list"], ["revoke", "APR-deadbeef"], ["undo", "APR-deadbeef"], ["factory", "resume"], ["factory", "pause", "--owner"]]) {
      const piped = await run(args, {});
      expect(piped, `${args[0]} must stop without a TTY`).toMatchObject({ code: 1 });
      expect(piped.stderr).toContain("GRANT_FORBIDDEN");
      expect(piped.stdout).not.toContain("APR-");
    }
  });

  it.skipIf(process.platform === "win32" || !hasPython3)("refuses every Orca agent marker under a real terminal, without contacting the worker", async () => {
    // A real pseudo-terminal, so the CLI sees an interactive stdin and the marker check is what refuses it.
    const home = join(dir, "home");
    await mkdir(home, { recursive: true });
    const socketPath = join(dir, "fake-worker.sock");
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      // Control: a terminal with no agent marker reaches the worker.
      const control = await runInPty([process.execPath, binary, "approve", planPath], { HOME: home, PATH: process.env.PATH ?? "", ORCA_CONDUCTOR_SOCKET: socketPath });
      expect(control.code).not.toBe(1);
      expect(control.output).not.toContain("GRANT_FORBIDDEN");
      expect(connections).toBeGreaterThan(0);

      for (const marker of ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_SESSION_ID", "AGENT_TEAM_SOCKET", "ORCA_SHARED_TOOL_PROCESS_PROVIDER", "ORCA_AGENT_SESSION_TOOL_TOKEN"]) {
        const before = connections;
        const marked = await runInPty([process.execPath, binary, "approve", planPath], {
          HOME: home, PATH: process.env.PATH ?? "", ORCA_CONDUCTOR_SOCKET: socketPath, [marker]: "agent",
        });
        expect(marked.code, `${marker} must stop the owner verb under a terminal`).toBe(1);
        expect(marked.output).toContain("GRANT_FORBIDDEN");
        expect(connections, `${marker} must stop before contacting the worker`).toBe(before);
      }
      const before = connections;
      const resumed = await runInPty([process.execPath, binary, "factory", "resume"], {
        HOME: home, PATH: process.env.PATH ?? "", ORCA_CONDUCTOR_SOCKET: socketPath, ORCA_TERMINAL_HANDLE: "agent",
      });
      expect(resumed.code).toBe(1);
      expect(resumed.output).toContain("GRANT_FORBIDDEN");
      expect(connections).toBe(before);
    } finally {
      server.close();
    }
  });

  it("refuses every Orca agent marker on its own, with a terminal stdin", () => {
    // The helper's own branches, checked directly as well.
    expect(ownerTerminalAllowed(true, {})).toBe(true);
    expect(ownerTerminalAllowed(false, {})).toBe(false);
    for (const marker of ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_SESSION_ID", "AGENT_TEAM_SOCKET", "ORCA_SHARED_TOOL_PROCESS_PROVIDER", "ORCA_AGENT_SESSION_TOOL_TOKEN"]) {
      expect(ownerTerminalAllowed(true, { [marker]: "agent" }), `${marker} must stop the owner verb`).toBe(false);
    }
  });
});

describe("layer 5: the records are out of reach of the work", () => {
  it("keeps no approval file in the checkout or in .conductor", async () => {
    await panel("grantApproval", { planPath, expectedDigest: digest(planText) });
    const inWorkspace = await readdir(workspace);
    expect(inWorkspace).not.toContain(".conductor");
    expect(inWorkspace).not.toContain("approvals");
    const plan = await readFile(join(workspace, planPath), "utf8");
    expect(plan).not.toContain("APR-");
    expect(await approvals.readApprovalRecords()).toHaveLength(1);
  });

  it("returns no secret fields from the read-only panel API", async () => {
    await panel("grantApproval", { planPath, expectedDigest: digest(planText) });
    const adapter = {
      orca: { host: { call: async () => ({ projects: [{ id: "repo", path: workspace, hostId: "local" }] }) } },
      listWorkspaces: async () => [],
      focusedWorkspace: async () => ({ workspaceId: `repo::${workspace}` }),
    } as unknown as OrcaAdapter;
    const api = createApi({
      adapter, store, workItems: new WorkItems(namespace), eventLog: events, approvals, intake: {} as never,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
    });
    const records = await api.approvalRecords({ projectId: "repo" });
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toMatch(/"(mac|code|osUser)"/);
  });
});

describe("the registry holds the owner actions", () => {
  it("names every owner action the plan requires, so F10's additions are covered", () => {
    for (const name of EXPECTED_OWNER_ACTIONS) expect(OWNER_ACTION_NAMES).toContain(name);
    expect(OWNER_PANEL_NAMES).toContain("pendingGrants");
    expect(OWNER_PANEL_NAMES).toContain("denyGrantRequest");
    expect(OWNER_PANEL_NAMES).toContain("boardGrantStatus");
    expect(new Set(OWNER_ACTION_NAMES).size).toBe(OWNER_ACTION_NAMES.length);
  });

  it("exercises confirmBriefCard, answerDecision and routeCard through panel and CLI challenge, and rejects agent surfaces", async () => {
    const panelRevision = await seedPendingBrief("lead");
    const cliRevision = await seedPendingBrief("lead-cli");
    const cases = [
      {
        action: "confirmBriefCard" as const,
        panelInput: { terminalId: "lead", expectedRevision: panelRevision },
        cliInput: { terminalId: "lead-cli", expectedRevision: cliRevision },
      },
      {
        action: "answerDecision" as const,
        panelInput: { itemId: "WI-0001", blockId: "decision", visitAt: startedAt, expectedRevision: "rev-1", answer: "Ship it" },
        cliInput: { itemId: "WI-0001", blockId: "decision", visitAt: startedAt, expectedRevision: "rev-1", answer: "Ship it" },
      },
      {
        action: "routeCard" as const,
        panelInput: { itemId: "WI-0001", expectedRevision: 1, expectedVisit: null, request: { mode: "pick-target", target: { workstream: "dev", block: "build" } } },
        cliInput: { itemId: "WI-0001", expectedRevision: 1, expectedVisit: null, request: { mode: "pick-target", target: { workstream: "dev", block: "build" } } },
      },
    ];

    for (const { action, panelInput, cliInput } of cases) {
      // Agent-reachable surfaces reject every one.
      await expect(panel(action, panelInput, foreignCaller)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      await expect(handleOwnerAction({
        command: action, client: true, terminalId: "lead", input: panelInput, workspaceId: null, userDataPath: null, cwd: workspace,
      }, registry)).resolves.toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
      const shim = await handleShim({ command: action, input: panelInput, terminalId: "lead", workspaceId: null, userDataPath: null, cwd: workspace });
      expect(shim.isError).toBe(true);

      // Verified panel channel succeeds.
      await expect(panel(action, panelInput)).resolves.toMatchObject({ ok: true });

      // CLI challenge succeeds only with the code shown on the verified panel channel.
      const opened = await handleOwnerAction({
        command: "owner-action-request", client: true, terminalId: null, workspaceId: null,
        input: { action, input: cliInput }, userDataPath: null, cwd: workspace,
      }, registry);
      expect(opened).toMatchObject({ isError: false, data: { ok: true, requestId: expect.any(String) } });
      expect(JSON.stringify(opened)).not.toMatch(/"code"/);
      const [request] = await pending();
      const redeemed = await handleOwnerAction({
        command: "owner-action-redeem", client: true, terminalId: null, workspaceId: null,
        input: { requestId: request!.requestId, code: request!.code }, userDataPath: null, cwd: workspace,
      }, registry);
      expect(redeemed).toMatchObject({ isError: false, data: { ok: true } });
    }
    expect(effectSpies.answerDecision).toHaveBeenCalledTimes(2);
    expect(effectSpies.routeCard).toHaveBeenCalledTimes(2);
  });
});

it("activates Stop only for the dashboard; Board review selects the exact run without stopping it", async () => {
  const active = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  const board = { ...panelCaller, panel: { ...panelCaller.panel, surface: "editor", contributionId: "factory-board" } };
  const post = vi.fn();
  const register = () => ({ dispose() {} });
  const host = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: vi.fn(async (method: string) => {
      if (method === "project.list") return { projects: [] };
      if (method === "workspace.list") return { workspaces: [{ id: "ws", path: workspace, projectId: "repo", hostId: "local", kind: "worktree" }] };
      if (method === "settings.get") return { settings: {} };
      return null;
    }) },
    panels: { post, handle(name: string, handler: (input: unknown, context: unknown) => Promise<unknown>) { active.set(name, handler); return register(); } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    hooks: { on: register }, events: { on: register }, commands: { register }, log() {},
  };
  const home = await realpath(root);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  try {
    const workerRoot = await realpath(fileURLToPath(new URL("../src", import.meta.url)));
    await mkdir(join(home, ".orca-conductor"), { mode: 0o700 });
    const activationStore = new Store(dataDir(workerRoot, process.platform, home));
    const input = { runId: "R00000001" };
    await activationStore.setLead({ terminalId: "lead", projectId: "repo", projectName: "Repo", workspaceId: "ws", path: workspace,
      team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null,
      createdAt: startedAt, endedAt: null, launchId: "dedicated" });
    await activationStore.create({ ...createRun({ id: input.runId, leadAgentId: "lead", workspaceId: "ws",
      mode: "team", title: "Exact run", now: startedAt }), leadCreatedAt: startedAt });
    const cliPath = join(root, "fake-orca");
    await writeFile(cliPath, "#!/bin/sh\n[ \"$*\" = 'plugin open interstellar-code.conductor --panel dashboard --json' ] || exit 1\nprintf '%s\\n' '{\"ok\":true,\"result\":{}}'\n", { mode: 0o700 });
    await activate(host as unknown as OrcaWorker, { cliPath, scheduledIntake: false, stopCleanup: null });
    await expect(active.get("api.stopRun")!(input, panelCaller)).resolves.toMatchObject({ ok: false, code: "refused", error: /verify agent cleanup/ });
    expect(active.get("api.stopReady")!({}, panelCaller)).toBe(false);
    await expect(active.get("api.canReviewStop")!(input, board)).resolves.toBe(false);
    await expect(active.get("api.reviewStopInConductor")!(input, board)).rejects.toThrow("verify agent cleanup");
    await expect(active.get("api.runDetail")!(input, panelCaller)).resolves.toMatchObject({ status: "active" });
    await expect(active.get("api.runCommandStatus")!(input, board)).resolves.toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
    await expect(active.get("api.proposeRunCommand")!({ ...input, commandId: "verify", expectedRevision: "defaults",
      operationId: "123e4567-e89b-42d3-a456-426614174000", line: "unsafe" }, board))
      .resolves.toMatchObject({ ok: false, error: { code: "invalid" } });
    await deactivate();
    await activate(host as unknown as OrcaWorker, { cliPath, scheduledIntake: false, stopCleanup: {
      probe: async () => "live", interrupt: async () => "closed", fenceAttached: async () => "settled",
    } });
    expect(active.get("api.stopReady")!({}, panelCaller)).toBe(true);
    expect(active.get("api.stopReady")!({}, board)).toBe(false);
    const stop = active.get("api.stopRun")!;
    const confirmCleanup = active.get("api.confirmStopCleanup")!;
    expect(OWNER_ACTION_NAMES).not.toContain("stopRun");
    expect(OWNER_ACTION_NAMES).not.toContain("confirmStopCleanup");
    for (const context of [undefined, foreignCaller, editorCaller, board]) {
      await expect(stop(input, context)).resolves.toMatchObject({ ok: false, code: "refused" });
      await expect(confirmCleanup(input, context)).resolves.toMatchObject({ ok: false, code: "refused", error: /sidebar/ });
    }
    await expect(stop({ ...input, projectId: "repo" }, panelCaller)).resolves.toMatchObject({ ok: false, code: "refused" });
    await expect(active.get("api.pause")!({}, board)).rejects.toThrow("not available in the Factory Board");
    await expect(active.get("api.canReviewStop")!(input, board)).resolves.toBe(true);
    await expect(active.get("api.canReviewStop")!({ runId: "R00000002" }, board)).resolves.toBe(false);
    await expect(active.get("api.reviewStopInConductor")!(input, board)).resolves.toBeNull();
    expect(() => active.get("api.readStopReview")!({}, board)).toThrow("sidebar");
    await active.get("api.readStopReview")!({}, panelCaller);
    await active.get("api.readStopReview")!({}, panelCaller);
    expect(post.mock.calls.filter(([name]) => name === "stop-review")).toEqual([
      ["stop-review", { ...input, project: "Repo", title: "Exact run", worktreePath: workspace }, { panel: panelCaller.panel.id }],
    ]);
    const challengeFor = (action: string) => new Promise<{ isError: boolean }>((resolve, reject) => {
      const socket = createConnection(socketPath(workerRoot, process.platform, home));
      socket.setEncoding("utf8");
      socket.once("error", reject);
      socket.once("connect", () => socket.write(`${JSON.stringify({
        command: "owner-action-request", client: true, input: { action, input }, terminalId: null, cwd: workspace,
      })}\n`));
      let reply = "";
      socket.on("data", (chunk: string) => { reply += chunk; });
      socket.on("end", () => resolve(JSON.parse(reply)));
    });
    expect((await challengeFor("stopRun")).isError).toBe(true);
    expect((await challengeFor("confirmStopCleanup")).isError).toBe(true);
    await expect(active.get("api.pendingGrants")!({}, panelCaller)).resolves.toEqual([]);
    expect(Object.values(LEAD_TOOLS)).not.toContain("stopRun");
    expect(Object.values(MEMBER_TOOLS)).not.toContain("stopRun");
    const command = await handleShim({ command: "stopRun", terminalId: "lead", input, workspaceId: null, userDataPath: null, cwd: workspace });
    expect(command.isError).toBe(true);
    expect((await handleShim({ command: "confirmStopCleanup", terminalId: "lead", input, workspaceId: null, userDataPath: null, cwd: workspace })).isError).toBe(true);
    await expect(confirmCleanup(input, panelCaller)).resolves.toMatchObject({ ok: false, code: "refused" });
    await expect(active.get("api.runDetail")!(input, panelCaller)).resolves.toMatchObject({ status: "active" });
    await expect(stop(input, panelCaller)).resolves.toMatchObject({ ok: true, closed: 1, failed: [] });
    await expect(active.get("api.runDetail")!(input, panelCaller)).resolves.toMatchObject({
      status: "closed", endReason: "stopped", stopCleanup: { closed: 1, failed: [] },
    });
    expect(host.host.call.mock.calls.map(([method]) => method)).not.toContain("terminal.close");
  } finally {
    await deactivate();
    vi.unstubAllEnvs();
  }
});

describe("the named socket dispatcher", () => {
  it("refuses a direct action and redeems a valid challenge without exposing a pending code", async () => {
    const deps: ClientDeps = {
      api: {} as unknown as ClientDeps["api"],
      lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
    };
    // The generic client dispatch has no owner verb at all.
    const direct = await handleClient({
      command: "approve", input: { args: [planPath] }, client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
    }, deps);
    expect(direct.isError).toBe(true);
    // A challenge opened over the socket is redeemed with the request id and the code only.
    const opened = await handleOwnerAction({
      command: "owner-action-request", client: true, terminalId: null, workspaceId: null,
      input: { action: "grantApproval", input: { planPath } }, userDataPath: null, cwd: workspace,
    }, registry);
    expect(opened).toMatchObject({ isError: false, data: { ok: true, requestId: expect.any(String) } });
    expect(JSON.stringify(opened)).not.toMatch(/"code"/);
    const [request] = await pending();
    const redeemed = await handleOwnerAction({
      command: "owner-action-redeem", client: true, terminalId: null, workspaceId: null,
      input: { requestId: request!.requestId, code: request!.code }, userDataPath: null, cwd: workspace,
    }, registry);
    expect(redeemed).toMatchObject({ isError: false, data: { ok: true, record: { id: expect.stringMatching(/^APR-/) } } });
    expect(await approvals.readApprovalRecords()).toHaveLength(1);
  });

  it("refuses a redemption that carries replacement arguments", async () => {
    await registry.request({ action: "grantApproval", input: { planPath } });
    const [request] = await pending();
    const forged = await handleOwnerAction({
      command: "owner-action-redeem", client: true, terminalId: null, workspaceId: null,
      input: { requestId: request!.requestId, code: request!.code, action: "revokeApproval", input: { approvalId: "APR-00000000" } },
      userDataPath: null, cwd: workspace,
    }, registry);
    expect(forged).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });
});
