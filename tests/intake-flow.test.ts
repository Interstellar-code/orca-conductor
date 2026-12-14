// The intake flow end to end: the public `orca-conductor` handler, the worker's API and the intake service, with
// a fake Orca host, a fake `gh` runner and temporary storage. No real GitHub and no real Orca is called here.
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { createGithubClient, type GhRunner } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, type IntakeReceiptPort } from "../src/worker/intake-sweep";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const repository = "acme/app";
const projectId = "first";
const at = "2026-12-10T09:00:00.000Z";
const preset = FLOW_PRESETS[0];
const block = preset.flow.blocks[0]!.id;

/** One issue of the fake repository. */
type FakeIssue = { number: number; title: string; body: string; state: "open" | "closed"; labels: string[]; createdAt: string };

let root: string;
let projectPath: string;
let namespace: string;
let issues: Map<number, FakeIssue>;
let labels: Set<string>;
let runnerCalls: string[][];
let failWith: { code: string; message: string } | null;
let api: Api;
let eventLog: EventLog;
let workItems: WorkItems;
let factoryState: FactoryState;
let intakeService: IntakeService;
let factoryWriter: FactoryWriter;
let receipt: IntakeReceiptPort;
/** The fake `gh`: it answers the API paths the client asks for, and never leaves this machine. */
function ghRunner(): GhRunner {
  return async (_binary, args) => {
    runnerCalls.push(args);
    if (failWith) throw Object.assign(new Error(failWith.message), { code: 1, stderr: failWith.message });
    const path = args[1] ?? "";
    const method = args[args.indexOf("--method") + 1] ?? "GET";
    const fields = args.filter((_arg, index) => args[index - 1] === "-f");
    if (path === "graphql") {
      const all = fields.some((field) => field.includes("states: [OPEN, CLOSED]"));
      const label = fields.find((field) => field.startsWith("label="))?.slice(6);
      const nodes = [...issues.values()]
        .filter((row) => all || row.state === "open")
        .filter((row) => !label || row.labels.includes(label))
        .map((row) => ({ ...row, id: `issue-${row.number}`, state: row.state.toUpperCase(),
          url: `https://github.com/${repository}/issues/${row.number}`, author: { login: "octocat" },
          labels: { nodes: row.labels.map((name) => ({ name })), pageInfo: { hasNextPage: false } } }));
      return JSON.stringify({ data: { repository: { issues: { nodes, pageInfo: { hasNextPage: false } } } } });
    }
    if (path === `repos/${repository}` && method === "GET") return JSON.stringify({ full_name: repository });
    if (path === `repos/${repository}/issues` && method === "POST") {
      const title = fields.find((field) => field.startsWith("title="))?.slice(6) ?? "Issue";
      const body = fields.find((field) => field.startsWith("body="))?.slice(5) ?? "";
      const number = 100 + issues.size;
      issues.set(number, { number, title, body, state: "open", labels: ["factory"], createdAt: at });
      return JSON.stringify({ number, title, body, state: "open", html_url: `https://github.com/${repository}/issues/${number}`,
        created_at: at, user: { login: "octocat" }, labels: [{ name: "factory" }] });
    }
    const single = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(path);
    if (single && method === "GET") {
      const row = issues.get(Number(single[1]));
      if (!row) throw Object.assign(new Error("HTTP 404: Not Found"), { code: 1, stderr: "HTTP 404: Not Found" });
      return JSON.stringify({ number: row.number, title: row.title, body: row.body, state: row.state,
        html_url: `https://github.com/${repository}/issues/${row.number}`, created_at: row.createdAt,
        user: { login: "octocat" }, labels: row.labels.map((name) => ({ name })) });
    }
    const issueLabels = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels$/.exec(path);
    if (issueLabels && method === "POST") {
      const row = issues.get(Number(issueLabels[1]));
      if (!row) throw Object.assign(new Error("HTTP 404: Not Found"), { code: 1, stderr: "HTTP 404: Not Found" });
      for (const field of fields) {
        const name = field.startsWith("labels[]=") ? field.slice("labels[]=".length) : undefined;
        if (name && !row.labels.includes(name)) row.labels.push(name);
      }
      return JSON.stringify([]);
    }
    if (path === `repos/${repository}/labels` && method === "POST") {
      const name = fields.find((field) => field.startsWith("name="))?.slice(5);
      if (name) labels.add(name);
      return JSON.stringify({});
    }
    const labelPath = /^repos\/[^/]+\/[^/]+\/labels\/(.+)$/.exec(path);
    if (labelPath) {
      const name = decodeURIComponent(labelPath[1]!);
      if (!labels.has(name)) throw Object.assign(new Error("HTTP 404: Not Found"), { code: 1, stderr: "HTTP 404: Not Found" });
      return JSON.stringify({ name });
    }
    return JSON.stringify([]);
  };
}

async function writeSettings(manual = true, github = true): Promise<void> {
  await mkdir(join(projectPath, ".conductor", "workstreams"), { recursive: true });
  await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: {
    manual: { enabled: manual }, github: { enabled: github, repository }, sweepMinutes: 5,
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

async function runFactory(...args: string[]): Promise<ShimResponse> {
  const request: ShimRequest = { command: "factory", input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: projectPath, client: true };
  return handleClient(request, deps);
}

let deps: ClientDeps;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-intake-flow-")));
  projectPath = join(root, "project");
  namespace = join(root, "worker");
  await mkdir(projectPath, { recursive: true });
  await writeSettings();
  issues = new Map();
  labels = new Set(["factory"]);
  runnerCalls = [];
  failWith = null;
  const orca = host();
  const adapter = new OrcaAdapter(orca);
  workItems = new WorkItems(namespace);
  eventLog = new EventLog(namespace);
  factoryWriter = new FactoryWriter(workItems, eventLog, () => at);
  factoryState = new FactoryState(root, namespace);
  const store = new IntakeStore(namespace);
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

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const events = async () => (await eventLog.list({ limit: 50 })).events;

describe("the intake flow through the public command", () => {
  it("requires an explicit project to abandon, then reports the original terminal outcome", async () => {
    const project = { projectId, projectPath, projectName: "First" };
    const request = await intakeService.store.bindRequest(project, "lost-create", {
      title: "Lost create", details: "", openIssue: true, kind: "chore", goesTo: null,
    }, repository, at);
    await intakeService.store.reserveCreate(projectId, request.id);
    expect(await run("abandon", request.id)).toMatchObject({ exitCode: 1 });
    expect(await run("abandon", request.id.toLowerCase(), "--project", projectId)).toMatchObject({
      exitCode: 0, text: expect.stringContaining("GitHub issue may still exist"), data: { state: "abandoned", requestId: request.id },
    });
    expect(await run("add", "--outcome", "lost-create")).toMatchObject({
      exitCode: 0, data: { state: "abandoned", requestId: request.id },
    });
    expect(runnerCalls).toEqual([]);
  });

  it("queues a request, lists it as pending work and reports the counts", async () => {
    const added = await run("add", "Export the run report as Markdown", "--kind", "feature", "--goes-to", "conductor");
    expect(added.isError).toBe(false);
    expect(added.exitCode).toBe(0);
    expect(added.text).toMatch(/^I[0-9A-F]{8}\s+Export the run report as Markdown/);
    const requestId = added.text.split(/\s/)[0]!;

    const pending = await run("pending");
    expect(pending.exitCode).toBe(0);
    expect(pending.text).toContain(`${requestId}  Export the run report as Markdown · Manual · feature`);

    const counts = await runFactory("pending");
    expect(counts.exitCode).toBe(0);
    expect(counts.data).toMatchObject({ work: true, count: 1, paused: false });
  });

  it("counts every open issue and shows the ones the filter and search select", async () => {
    for (const [number, title, labels] of [[44, "Add dark mode", []], [45, "Add dark mode toggle", ["factory"]], [46, "Fix login", []]] as const) {
      issues.set(number, { number, title, body: "", state: "open", labels: [...labels], createdAt: at });
    }
    const all = await run("issues", "--filter", "all");
    expect(all.exitCode).toBe(0);
    expect(all.text).toContain("2 not in factory · 1 in factory · 3 open");

    const notIn = await run("issues", "--filter", "not-in");
    expect(notIn.text).toContain("#44  Add dark mode · not-in-factory");
    expect(notIn.text).not.toContain("#45");

    const search = await run("issues", "--filter", "all", "--search", "toggle");
    expect(search.text).toContain("#45  Add dark mode toggle · next-sweep");
    expect(search.text).not.toContain("#44");
  });

  it("calls `gh` with an argument array, never a shell command", async () => {
    issues.set(44, { number: 44, title: "Add dark mode", body: "", state: "open", labels: [], createdAt: at });
    await run("issues", "--filter", "all");
    await run("send", "44");
    expect(runnerCalls.length).toBeGreaterThan(0);
    for (const args of runnerCalls) {
      expect(args[0]).toBe("api");
      expect(args.every((arg) => arg.startsWith("query=") || !/[\n;&|`]/.test(arg))).toBe(true);
      expect(args).not.toContain("-c");
    }
    expect(runnerCalls.some((args) => args.includes(`repos/${repository}/issues/44/labels`))).toBe(true);
    expect(runnerCalls.some((args) => args.includes("labels[]=factory"))).toBe(true);
  });

  it("labels an open issue, records it once and leaves a labelled issue alone", async () => {
    issues.set(44, { number: 44, title: "Add dark mode", body: "", state: "open", labels: [], createdAt: at });
    const sent = await run("send", "44");
    expect(sent.exitCode).toBe(0);
    expect(sent.text).toContain("#44  labelled");
    expect(issues.get(44)!.labels).toContain("factory");
    const labelled = (await events()).filter((event) => event.action === "labeled");
    expect(labelled).toHaveLength(1);
    expect(labelled[0]).toMatchObject({ kind: "github", actor: "user", text: "#44 labeled factory" });

    const again = await run("send", "44");
    expect(again.text).toContain("#44  already");
    expect((await events()).filter((event) => event.action === "labeled")).toHaveLength(1);
  });

  it("waits while the factory is paused and still takes requests and labels", async () => {
    await factoryState.setPaused(projectId, true, at);
    const waiting = await run("pending");
    expect(waiting.exitCode).toBe(4);
    expect(waiting.text).toContain("The factory is paused, so the sweep waits.");

    const added = await run("add", "Export the run report as Markdown");
    expect(added.exitCode).toBe(0);
    issues.set(44, { number: 44, title: "Add dark mode", body: "", state: "open", labels: [], createdAt: at });
    const sent = await run("send", "44");
    expect(sent.exitCode).toBe(0);
    expect(issues.get(44)!.labels).toContain("factory");
  });

  it("names the cause when GitHub fails instead of reporting no work", async () => {
    failWith = { code: "auth", message: "not authenticated: authentication required" };
    const failed = await run("issues");
    expect(failed.isError).toBe(true);
    expect(failed.exitCode).toBe(1);
    expect(failed.text.toLowerCase()).toContain("auth");

    const counts = await runFactory("pending");
    expect(counts.exitCode).toBe(1);
    expect(counts.text.toLowerCase()).toContain("auth");
  });

  it("fails closed on a damaged queue file rather than reporting no work", async () => {
    await run("add", "Export the run report as Markdown");
    await mkdir(join(namespace, "intake"), { recursive: true });
    await writeFile(join(namespace, "intake", "broken.json"), "{not json");
    const broken = await run("pending");
    expect(broken.exitCode).toBe(1);
    expect(broken.text).toContain("Damaged intake state");
  });

  it("claims a queued request in the sweep, with the injectable receipt port and no autonomous claims", async () => {
    const added = await run("add", "Export the run report as Markdown", "--kind", "feature", "--goes-to", `${preset.id}/${block}`);
    expect(added.exitCode).toBe(0);

    const swept = await run("sweep");
    expect(swept.exitCode).toBe(0);
    expect(swept.text).toContain("1 claimed");
    expect(receipt.route).toHaveBeenCalledTimes(1);
    const item = (await workItems.all())[0]!;
    expect(item).toMatchObject({ title: "Export the run report as Markdown", kind: "feature", source: "manual" });
    expect(item.goesTo).toEqual({ workstream: preset.id, block });

    // A second sweep finds the same work: the claim is durable, so nothing is created twice.
    const again = await run("sweep");
    expect(again.exitCode).toBe(0);
    expect((await workItems.all())).toHaveLength(1);
  });
  it("keeps autonomous claims disabled when no receipt port is wired", async () => {
    await run("add", "Export the run report as Markdown");
    const disabledSweep = new IntakeSweep({ intake: intakeService, items: workItems, writer: factoryWriter });
    const result = await disabledSweep.run({ projectId });
    expect(result.skipped).toBe("receipt-unwired");
    expect(result.claimed).toHaveLength(0);
    expect(await workItems.all()).toHaveLength(0);
  });

  it("keeps the queue, the work item and the audit in step and writes nothing for a read-only command", async () => {
    await run("add", "Export the run report as Markdown");
    const before = await readdir(join(namespace, "intake"));
    await run("pending");
    await run("issues", "--filter", "all");
    expect(await readdir(join(namespace, "intake"))).toEqual(before);
  });
});
