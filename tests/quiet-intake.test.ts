// Exercise the real client, intake service and sweep with a local clock and fake host/GitHub.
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
import { startHold } from "../src/worker/start-hold";
import { createGithubClient, type GhRunner } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, intakeRoutingReceipt, type IntakeReceiptPort } from "../src/worker/intake-sweep";
import { createRouting } from "../src/worker/routing";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const repository = "acme/app";
const projectId = "first";
const before = new Date(2026, 11, 10, 21, 59).toISOString();
const at = new Date(2026, 11, 10, 23, 0).toISOString();
const later = new Date(2026, 11, 11, 7, 0).toISOString();
const preset = FLOW_PRESETS[0];

type FakeIssue = { number: number; title: string; body: string; state: "open" | "closed"; labels: string[]; createdAt: string };

let root: string;
let projectPath: string;
let secondPath: string;
let namespace: string;
let now: string;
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
    const labelPath = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels$/.exec(path);
    if (labelPath && method === "POST") {
      issues.get(Number(labelPath[1]))!.labels.push("factory");
      return JSON.stringify([]);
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

async function writeSettings(path: string, quiet = true): Promise<void> {
  await mkdir(join(path, ".conductor", "workstreams"), { recursive: true });
  await writeFile(join(path, ".conductor", "factory.json"), JSON.stringify({ version: 1,
    quietHours: { enabled: quiet, from: "22:00", to: "07:00" },
    intake: { manual: { enabled: true }, github: { enabled: true, repository }, sweepMinutes: 5 },
  }));
  await writeFile(join(path, ".conductor", "workstreams", `${preset.id}.flow.json`), JSON.stringify(preset.flow));
}

function host(): OrcaWorker {
  const register = () => ({ dispose() {} });
  return {
    api: { major: 1, minor: 9 },
    host: {
      has: () => true,
      async call<T>(method: string): Promise<T> {
        switch (method) {
          case "project.list": return { projects: [
            { id: projectId, hostId: "local", path: projectPath, name: "First", kind: "git" },
            { id: "second", hostId: "local", path: secondPath, name: "Second", kind: "git" },
          ] } as T;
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
async function command(command: "intake" | "factory", ...args: string[]): Promise<ShimResponse> {
  const request: ShimRequest = { command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: projectPath, client: true };
  return handleClient(request, deps);
}
const run = (...args: string[]) => command("intake", ...args);
function setTime(value: string) {
  now = value;
  vi.setSystemTime(new Date(value));
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-intake-pause-")));
  projectPath = join(root, "project");
  secondPath = join(root, "second");
  namespace = join(root, "worker");
  await writeSettings(projectPath);
  await writeSettings(secondPath, false);
  vi.useFakeTimers({ toFake: ["Date"] });
  setTime(at);
  issues = new Map();
  const orca = host();
  const adapter = new OrcaAdapter(orca);
  workItems = new WorkItems(namespace);
  eventLog = new EventLog(namespace);
  factoryWriter = new FactoryWriter(workItems, eventLog, () => now);
  factoryState = new FactoryState(root, namespace);
  store = new IntakeStore(namespace);
  const intakeDeps: IntakeServiceDeps = {
    store, writer: factoryWriter, items: workItems,
    clock: () => now,
    startHold: (id, time, settings) => startHold({ state: factoryState, quietHours: settings.quietHours }, id, time),
    resolveProject: async (selector) => selector.projectId === "second"
      ? { projectId: "second", projectName: "Second", projectPath: secondPath }
      : { projectId, projectName: "First", projectPath },
    listProjects: async () => [
      { projectId, projectName: "First", projectPath },
      { projectId: "second", projectName: "Second", projectPath: secondPath },
    ],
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

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { force: true, recursive: true });
});

it("allows manual add and sending an issue while held, without admitting either", async () => {
  issues.set(44, { number: 44, title: "Send me", body: "", state: "open", labels: [], createdAt: at });
  expect(await run("add", "Record during quiet hours")).toMatchObject({ exitCode: 0 });
  expect(await run("send", "44")).toMatchObject({ exitCode: 0 });
  expect(issues.get(44)!.labels).toContain("factory");
  expect((await store.listRequests(projectId))[0]!.outbox.acknowledged).toBe(true);
  expect((await store.listSends(projectId))[0]!.rows[0]!.intent?.acknowledged).toBe(true);
  expect(await run("sweep")).toMatchObject({ exitCode: 4 });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(receipt.route).not.toHaveBeenCalled();
});

it("skips sweeps and both pending prechecks during quiet hours, then admits work at the end", async () => {
  issues.set(44, { number: 44, title: "Labelled", body: "", state: "open", labels: ["factory"], createdAt: at });
  expect(await run("add", "Waiting request")).toMatchObject({ exitCode: 0 });
  for (const response of [await run("pending"), await command("factory", "pending")]) {
    expect(response).toMatchObject({ exitCode: 4, isError: false, data: { paused: false, pausedReason: "quiet-hours" } });
    expect(response.text).toContain("quiet hours");
  }
  expect(await run("sweep")).toMatchObject({ exitCode: 4, data: { skipped: "quiet-hours", claimed: [] } });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await workItems.all()).toEqual([]);
  expect(receipt.route).not.toHaveBeenCalled();
  setTime(later);
  expect(await run("sweep")).toMatchObject({ exitCode: 0, data: { claimed: [expect.anything(), expect.anything()], routed: 2 } });
  expect(receipt.route).toHaveBeenCalledTimes(2);
  expect(await workItems.all()).toHaveLength(2);
});

it("reports the quiet end in factory status and gives pause precedence", async () => {
  const human = await command("factory", "status");
  expect(human.text).toContain("Quiet hours until 07:00");
  const json = await command("factory", "status", "--json");
  expect(json.data).toMatchObject({ paused: false, hold: { reason: "quiet-hours", until: later }, sweep: { pausedReason: "quiet-hours" } });
  expect(await intakeService.status({ projectId })).toMatchObject({ paused: false, pausedReason: "quiet-hours", hold: { reason: "quiet-hours", until: later } });
  expect(await intakeService.status({ allProjects: true })).toMatchObject([
    { projectId, hold: { reason: "quiet-hours", until: later } }, { projectId: "second", hold: null },
  ]);
  await factoryState.setPaused(projectId, true, at);
  expect(await intakeService.pending({ projectId })).toMatchObject({ work: false, paused: true, pausedReason: "paused" });
  expect(await intakeService.status({ projectId })).toMatchObject({ paused: true, pausedReason: "paused", hold: { reason: "paused", until: null } });
  expect((await command("factory", "status", "--json")).data).toMatchObject({ paused: true, hold: { reason: "paused", until: null } });
  expect(await run("sweep")).toMatchObject({ exitCode: 4, data: { skipped: "paused" } });
});

it("aggregates eligible work beside a paused project, and distinguishes all quiet-held from all paused", async () => {
  await factoryState.setPaused(projectId, true, at);
  expect(await run("add", "Paused request")).toMatchObject({ exitCode: 0 });
  expect(await run("add", "Eligible request", "--project", "second")).toMatchObject({ exitCode: 0 });
  expect(await intakeService.pending({ allProjects: true })).toMatchObject({
    work: true, count: 1, paused: false, pausedReason: null,
    manual: [expect.objectContaining({ projectId: "second", title: "Eligible request" })],
  });
  const aggregate = await intakeService.pending({ allProjects: true });
  expect(await run("pending", "--all-projects")).toMatchObject({ exitCode: 0, data: aggregate });
  expect(await run("pending", "--all-projects", "--project", "second")).toMatchObject({ exitCode: 1 });
  expect(await command("factory", "pending", "--all-projects")).toMatchObject({ exitCode: 1 });

  await writeSettings(secondPath);
  const held = await intakeService.pending({ allProjects: true });
  expect(held).toMatchObject({ work: false, count: 0, paused: false, pausedReason: "quiet-hours" });
  expect(await run("pending", "--all-projects")).toMatchObject({ exitCode: 4, isError: false, data: held });
  await factoryState.setPaused("second", true, at);
  expect(await intakeService.pending({ allProjects: true })).toMatchObject({
    work: false, count: 0, paused: true, pausedReason: "paused",
  });
});

it("finishes and audits a bound claim crossing the edge, but routes only after quiet hours", async () => {
  setTime(before);
  expect(await run("add", "Crossing the edge")).toMatchObject({ exitCode: 0 });
  const create = factoryWriter.createItemOnce.bind(factoryWriter);
  const createSpy = vi.spyOn(factoryWriter, "createItemOnce").mockImplementation(async (...args) => {
    setTime(at);
    return create(...args);
  });
  const result = await run("sweep");
  expect(result).toMatchObject({ exitCode: 0, data: { claimed: [expect.anything()], routed: 0, errors: [] } });
  expect(await workItems.all()).toHaveLength(1);
  expect(await store.listClaims(projectId)).toEqual([expect.objectContaining({ itemId: expect.any(String), auditAcknowledged: true, routeAcknowledged: false })]);
  expect(receipt.route).not.toHaveBeenCalled();
  createSpy.mockRestore();
  setTime(later);
  expect(await run("sweep")).toMatchObject({ exitCode: 0 });
  expect(receipt.route).toHaveBeenCalledOnce();
  expect(await workItems.all()).toHaveLength(1);
  expect(await store.listClaims(projectId)).toEqual([]);
});

it("won't bind a claim if quiet hours begin while it waits for the claim transaction", async () => {
  setTime(before);
  expect(await run("add", "Keep this request queued")).toMatchObject({ exitCode: 0 });
  const bindClaim = store.bindClaim.bind(store);
  vi.spyOn(store, "bindClaim").mockImplementationOnce((claim, admit) => bindClaim(claim, async () => {
    setTime(at);
    await admit?.();
  }));
  expect(await run("sweep")).toMatchObject({ exitCode: 4, data: { skipped: "quiet-hours", claimed: [] } });
  expect(await workItems.all()).toEqual([]);
  expect(await store.listClaims(projectId)).toEqual([]);
  setTime(later);
  expect(await run("sweep")).toMatchObject({ exitCode: 0, data: { claimed: [{ title: "Keep this request queued" }] } });
});

it("rechecks the clock under the real route lock after a pre-route catalog read crosses the edge", async () => {
  setTime(before);
  const added = await run("add", "Route one bound item", "--goes-to", `${preset.id}/${preset.flow.blocks.find(({ kind }) => kind === "team")!.id}`);
  expect(added.exitCode).toBe(0);
  let cross = true;
  const routing = createRouting({
    items: workItems, writer: factoryWriter, clock: () => now,
    project: async () => ({ ok: true, projectId, root: projectPath }),
    readFlows: async () => {
      if (cross) setTime(at);
      return api.flows({ projectId });
    },
  });
  const sweep = new IntakeSweep({ intake: intakeService, items: workItems, writer: factoryWriter, receipt: intakeRoutingReceipt(routing) });
  expect(await sweep.run({ projectId })).toMatchObject({ claimed: [expect.anything()], routed: 0, errors: [] });
  expect(await workItems.all()).toMatchObject([{ visits: [] }]);
  expect(await store.listClaims(projectId)).toMatchObject([{ auditAcknowledged: true, routeAcknowledged: false }]);
  expect((await eventLog.list({ scope: { projectId } })).events.some(({ action }) => action === "routed")).toBe(false);
  cross = false;
  setTime(later);
  expect(await sweep.run({ projectId })).toMatchObject({ claimed: [], routed: 1, errors: [] });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await workItems.all()).toMatchObject([{ visits: [{ workstream: preset.id, at: later }] }]);
});

it("runs the first scheduled sweep after a short quiet window without waiting for the old cadence", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1,
    quietHours: { enabled: true, from: "22:00", to: "22:02" },
    intake: { manual: { enabled: true }, sweepMinutes: 60 },
  }));
  setTime(before);
  const sweep = new IntakeSweep({ intake: intakeService, items: workItems, writer: factoryWriter, receipt });
  expect(await sweep.run({ projectId })).toMatchObject({ ran: true });
  expect(await run("add", "Held past scheduled tick")).toMatchObject({ exitCode: 0 });
  let settled: Promise<void> = Promise.resolve();
  const stop = sweep.startScheduled(async () => [{ projectId, projectName: "First", projectPath }], () => {},
    (run) => (settled = run()));
  try {
    for (const minute of [0, 1, 2]) {
      now = new Date(2026, 11, 10, 22, minute).toISOString();
      await vi.advanceTimersByTimeAsync(60_000);
      await settled;
      if (minute < 2) expect(await workItems.all()).toEqual([]);
    }
    expect(await workItems.all()).toMatchObject([{ title: "Held past scheduled tick" }]);
    expect(receipt.route).toHaveBeenCalledOnce();
  } finally { stop(); }
});

