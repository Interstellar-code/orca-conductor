// F6 owns the paused-sweep skip and the `intake pending` exit code. This suite proves both against F9's
// `startAllowed` and F5.6's per-project pause state: a paused factory claims nothing, its precheck exits
// non-zero so the automation does not run an agent, and the first sweep after Resume takes the waiting work.
// The path under test is the real one: the public `orca-conductor` handler over the worker's `createApi`,
// the intake service and the sweep, with a fake Orca host and a fake `gh`. No real GitHub and no real Orca.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { ShimRequest, ShimResponse } from "../src/shared/ipc";
import type { IntakeApi } from "../src/shared/views";
import type { OrcaWorker } from "../src/worker/adapter";
import { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { handleClient, type ClientDeps } from "../src/worker/client";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { startAllowed } from "../src/worker/start-hold";
import { createGithubClient, type GhRunner } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, type IntakeReceiptPort } from "../src/worker/intake-sweep";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const repository = "acme/app";
const projectId = "first";
const at = "2026-12-10T09:00:00.000Z";
const later = "2026-12-10T09:30:00.000Z";
const preset = FLOW_PRESETS[0];
const block = preset.flow.blocks[0]!.id;

type FakeIssue = { number: number; title: string; body: string; state: "open" | "closed"; labels: string[]; createdAt: string };

let root: string;
let projectPath: string;
let namespace: string;
let issues: Map<number, FakeIssue>;
let api: Api;
let deps: ClientDeps;
let eventLog: EventLog;
let workItems: WorkItems;
let factoryState: FactoryState;
let intakeService: IntakeService;
let factoryWriter: FactoryWriter;
let store: IntakeStore;
let receipt: IntakeReceiptPort;

/** The fake `gh`: it answers the API paths the client asks for, and never leaves this machine. */
function ghRunner(): GhRunner {
  return async (_binary, args) => {
    const path = args[1] ?? "";
    const method = args[args.indexOf("--method") + 1] ?? "GET";
    const fields = args.filter((_arg, index) => args[index - 1] === "-f");
    if (path === "graphql") {
      const label = fields.find((field) => field.startsWith("label="))?.slice(6);
      const nodes = [...issues.values()]
        .filter((row) => row.state === "open" && (!label || row.labels.includes(label)))
        .map((row) => ({ ...row, id: `issue-${row.number}`, state: row.state.toUpperCase(),
          url: `https://github.com/${repository}/issues/${row.number}`, author: { login: "octocat" },
          labels: { nodes: row.labels.map((name) => ({ name })), pageInfo: { hasNextPage: false } } }));
      return JSON.stringify({ data: { repository: { issues: { nodes, pageInfo: { hasNextPage: false } } } } });
    }
    const single = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(path);
    if (single && method === "GET") {
      const row = issues.get(Number(single[1]));
      if (!row) throw Object.assign(new Error("HTTP 404: Not Found"), { code: 1, stderr: "HTTP 404: Not Found" });
      return JSON.stringify({ number: row.number, title: row.title, body: row.body, state: row.state,
        html_url: `https://github.com/${repository}/issues/${row.number}`, created_at: row.createdAt,
        user: { login: "octocat" }, labels: row.labels.map((name) => ({ name })) });
    }
    return JSON.stringify([]);
  };
}

async function writeSettings(): Promise<void> {
  await mkdir(join(projectPath, ".conductor", "workstreams"), { recursive: true });
  await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: {
    manual: { enabled: true }, github: { enabled: true, repository }, sweepMinutes: 5,
  } }));
  await writeFile(join(projectPath, ".conductor", "workstreams", `${preset.id}.flow.json`), JSON.stringify(preset.flow));
}

function host(): OrcaWorker {
  const register = () => ({ dispose() {} });
  return {
    api: { major: 1, minor: 9 },
    host: {
      has: () => true,
      async call<T>(method: string): Promise<T> {
        switch (method) {
          case "project.list": return { projects: [{ id: projectId, hostId: "local", path: projectPath, name: "First", kind: "git" }] } as T;
          case "settings.get": return { settings: {} } as T;
          case "workspace.list": return { workspaces: [] } as T;
          default: return null as T;
        }
      },
    },
    commands: { register }, hooks: { on: register }, events: { on: register },
    panels: { handle: () => ({ dispose() {} }), post() {} },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null }, log: () => {},
  };
}

/** Runs one public `orca-conductor` command through the real client handler, in the project's folder. */
async function run(...args: string[]): Promise<ShimResponse> {
  const request: ShimRequest = { command: "intake", input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: projectPath, client: true };
  return handleClient(request, deps);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-intake-pause-")));
  projectPath = join(root, "project");
  namespace = join(root, "worker");
  await mkdir(projectPath, { recursive: true });
  await writeSettings();
  issues = new Map();
  const orca = host();
  const adapter = new OrcaAdapter(orca);
  workItems = new WorkItems(namespace);
  eventLog = new EventLog(namespace);
  factoryWriter = new FactoryWriter(workItems, eventLog, () => at);
  factoryState = new FactoryState(root, namespace);
  store = new IntakeStore(namespace);
  const intakeDeps: IntakeServiceDeps = {
    store, writer: factoryWriter, items: workItems,
    clock: () => at,
    isPaused: (id) => factoryState.isPaused(id),
    resolveProject: async () => ({ projectId, projectName: "First", projectPath }),
    listProjects: async () => [{ projectId, projectName: "First", projectPath }],
    github: (repo) => createGithubClient({ repository: repo, cwd: projectPath, runner: ghRunner(), binary: "gh" }),
    sendEvidence: async () => null,
  };
  intakeService = new IntakeService(intakeDeps);
  receipt = { route: vi.fn<IntakeReceiptPort["route"]>(async () => "routed") };
  const sweep = new IntakeSweep({ intake: intakeService, items: workItems, writer: factoryWriter, receipt });
  const intakeApi: IntakeApi = {
    intakeStatus: (input) => intakeService.status(input),
    intakeAdd: (input) => intakeService.add(input),
    intakeResume: (input) => intakeService.resume(input),
    intakeAbandon: (input) => intakeService.abandon(input),
    intakeAddOutcome: (input) => intakeService.addOutcome(input),
    intakeIssues: (input) => intakeService.issues(input ?? {}),
    intakeSend: (input) => intakeService.send(input),
    intakeSendOutcome: (input) => intakeService.sendOutcome(input),
    intakePending: (input) => intakeService.pending(input),
    intakeSweep: (input) => sweep.run(input),
    factoryPending: (input) => intakeService.factoryPending(input),
    intakeAutomations: async () => ({ automations: [] }),
  };
  api = createApi({ adapter, store: new Store(namespace), workItems, eventLog, factoryWriter, factoryState, intake: intakeApi,
    settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
  deps = {
    api,
    lastReply: async () => null,
    send: async () => true,
    state: () => null,
    workspaces: async () => [{ path: projectPath, projectId }],
  };
});

afterEach(async () => { await rm(root, { force: true, recursive: true }); });

it("allows explicit Add and Send and their audits during a valid pause, but fails closed on damaged pause state", async () => {
  expect(await factoryState.setPaused(projectId, true, at)).toMatchObject({ ok: true });
  issues.set(44, { number: 44, title: "Send me", body: "", state: "open", labels: [], createdAt: at });
  expect(await run("add", "Record while paused")).toMatchObject({ exitCode: 0 });
  expect(await run("send", "44")).toMatchObject({ exitCode: 0 });
  expect((await store.listRequests(projectId))[0].outbox.acknowledged).toBe(true);
  expect((await store.listSends(projectId))[0].rows[0].intent?.acknowledged).toBe(true);
  expect(await run("sweep")).toMatchObject({ exitCode: 4 });
  expect(receipt.route).not.toHaveBeenCalled();
  await writeFile(join(root, "factory-state.json"), "{damaged");
  expect(await run("add", "Never queue")).toMatchObject({ exitCode: 1 });
  expect(await run("send", "44")).toMatchObject({ exitCode: 1 });
  expect(await run("sweep")).toMatchObject({ exitCode: 1 });
  expect(await store.listRequests(projectId)).toHaveLength(1);
  expect(await store.listSends(projectId)).toHaveLength(1);
});

it("claims nothing while the factory is paused, exits the precheck non-zero, and takes the work on the first sweep after Resume", async () => {
  // A labelled issue and a manual request are waiting before the pause.
  issues.set(44, { number: 44, title: "Add dark mode", body: "", state: "open", labels: ["factory"], createdAt: at });
  const added = await run("add", "Export the run report as Markdown", "--kind", "feature", "--goes-to", `${preset.id}/${block}`);
  expect(added.exitCode).toBe(0);
  const requestId = added.text.split(/\s/)[0]!;
  expect(await intakeService.pending({ projectId })).toMatchObject({ work: true, count: 2, paused: false });

  expect(await factoryState.setPaused(projectId, true, at)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed({ state: factoryState }, projectId, new Date(at))).toBe(false);

  // The paused sweep waits: it claims no issue and no request, and routes nothing.
  const paused = await run("sweep");
  expect(paused.exitCode).toBe(4);
  expect(paused.text).toContain("The factory is paused, so the sweep waits.");
  expect(receipt.route).not.toHaveBeenCalled();
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await workItems.all()).toEqual([]);

  // The precheck exits non-zero, so the automation does not run an agent.
  const precheck = await run("pending");
  expect(precheck.exitCode).toBe(4);
  expect(precheck.isError).toBe(false);
  expect(precheck.text).toContain("The factory is paused, so the sweep waits.");
  const counts = await run("pending");
  expect(counts.exitCode).toBe(4);

  // A pending Resume keeps the fence closed: the sweep still waits.
  const resumeId = (await factoryState.prepareResumeId(projectId, "resume-1"))!;
  expect(await factoryState.beginResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed({ state: factoryState }, projectId, new Date(later))).toBe(false);
  expect(await run("sweep")).toMatchObject({ exitCode: 4 });
  expect(receipt.route).not.toHaveBeenCalled();
  expect(await workItems.all()).toEqual([]);

  expect(await factoryState.finishResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed({ state: factoryState }, projectId, new Date(later))).toBe(true);

  // The first sweep after Resume takes the work that waited.
  const resumed = await run("sweep");
  expect(resumed.exitCode).toBe(0);
  expect(resumed.text).toContain("2 claimed");
  expect(receipt.route).toHaveBeenCalledTimes(2);
  const claimed = await workItems.all();
  expect(claimed).toHaveLength(2);
  expect(await store.listClaims(projectId)).toEqual([]);
  // A completed claim moves the request to its receipt, so the queue is empty and the receipt holds it.
  expect(await store.listRequests(projectId)).toEqual([]);
  expect(await store.getRequest(projectId, requestId)).toMatchObject({ id: requestId, title: "Export the run report as Markdown" });
});
