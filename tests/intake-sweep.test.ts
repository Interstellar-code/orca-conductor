import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { isQuietSweep } from "../src/ui/panel/overview-model";
import type { OrcaAdapter } from "../src/worker/adapter";
import { initCollaboration } from "../src/worker/collab";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { GithubError, type GithubIssue } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore, IntakeStoreError } from "../src/worker/intake-store";
import { IntakeSweep, intakeRoutingReceipt, type IntakeReceiptPort } from "../src/worker/intake-sweep";
import { startFactorySweeps } from "../src/worker/main";
import { createRouting } from "../src/worker/routing";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";

const originalTime = "2026-12-31T23:59:55.000Z";
const nextMonth = "2027-01-01T00:02:00.000Z";
const repository = "acme/app";
const projectId = "one";
const scope = { projectId };
const target = { workstream: "docs", block: "tri" };
const manual = { projectId, attemptId: "add", title: "Manual request", details: "Manual details", kind: "chore" as const, goesTo: target };
let root: string;
let projectPath: string;
let worker: string;
let settingsPath: string;
let now: string;
let store: IntakeStore;
let items: WorkItems;
let events: EventLog;
let state: FactoryState;
let writer: FactoryWriter;
let deps: IntakeServiceDeps;
let remote: Map<number, GithubIssue>;

async function settings(manualEnabled = true, githubEnabled = true) {
  await writeFile(settingsPath, JSON.stringify({ version: 1, intake: {
    manual: { enabled: manualEnabled }, github: { enabled: githubEnabled, repository },
  } }));
}

function issue(number: number, patch: Partial<GithubIssue> = {}): GithubIssue {
  return { number, title: `GitHub ${number}`, body: `Body ${number}`, state: "open", url: `https://github.com/${repository}/issues/${number}`,
    labels: ["factory", "bug"], author: "octocat", createdAt: originalTime, ...patch };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-sweep-"));
  projectPath = join(root, "project");
  worker = join(root, "worker");
  await mkdir(join(projectPath, ".conductor"), { recursive: true });
  settingsPath = join(projectPath, ".conductor", "factory.json");
  await settings();
  now = originalTime;
  store = new IntakeStore(worker);
  items = new WorkItems(worker);
  events = new EventLog(worker);
  state = new FactoryState(root, worker);
  writer = new FactoryWriter(items, events, () => now);
  remote = new Map();
  let next = 44;
  deps = {
    store, writer, items, clock: () => now,
    resolveProject: async () => ({ projectId, projectPath, projectName: "Acme" }),
    isPaused: (id) => state.isPaused(id),
    github: () => ({
      listIssues: async () => [...remote.values()].filter((row) => row.state === "open"),
      findIssuesByMarkers: async (markers) => new Map(markers.map((marker) => [marker, [...remote.values()].filter((row) => row.body.split("\n").includes(marker))])),
      getIssue: async (number) => remote.get(number) ?? null,
      ensureLabel: async () => {},
      addLabel: async (number, label) => { remote.get(number)!.labels.push(label); },
      createIssue: async (title, body, label) => {
        const row = issue(next++, { title, body, labels: [label, "bug"] });
        remote.set(row.number, row);
        return row;
      },
    }),
  };
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

const routed = () => vi.fn<IntakeReceiptPort["route"]>(async () => "routed");

it("serializes recurring engine and intake work, coalesces ticks and recovers after failure", async () => {
  const runs = new Store(worker);
  await runs.load();
  const log = vi.fn();
  initCollaboration({ orca: { log } } as unknown as OrcaAdapter, runs, async (lead) => ({ team: lead.team, source: "Test" }));
  const engine = gate();
  const project = gate();
  const tick = vi.fn(async () => {}).mockImplementationOnce(async () => {
    await engine.promise;
    throw new Error("failed tick");
  });
  const intake = new IntakeService(deps);
  const context = vi.spyOn(intake, "contextFor").mockRejectedValue(new Error("precheck"));
  vi.spyOn(intake, "recordPrecheckError").mockImplementation(() => project.promise);
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route: routed() } });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = startFactorySweeps(tick, sweep, async () => [await intake.resolveProject(scope)], log);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledOnce();
    expect(context).not.toHaveBeenCalled();
    engine.open();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(log).toHaveBeenCalledWith("factory sweep: Error: failed tick");
    expect(context).toHaveBeenCalledOnce();
    expect(tick).toHaveBeenCalledOnce();
    project.open();
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
const audit = async (action: string) => (await events.list()).events.filter((event) => event.action === action);

it("finishes a bound receipt after scheduled shutdown without recording sweep completion", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  const started = gate();
  const released = gate();
  const route = vi.fn<IntakeReceiptPort["route"]>(async () => {
    started.open();
    await released.promise;
    return "routed";
  });
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route } });
  let settled: Promise<void> = Promise.resolve();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = sweep.startScheduled(async () => [await intake.resolveProject(scope)], () => {},
    (run) => (settled = run()));
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    await started.promise;
    stop();
    released.open();
    await settled;
    expect(route).toHaveBeenCalledOnce();
    expect(await items.all()).toHaveLength(1);
    expect(await store.listClaims(projectId)).toEqual([]);
    expect(await audit("sweep-ran")).toEqual([]);
  } finally {
    released.open();
    stop();
    vi.useRealTimers();
  }
});

it("waits for an in-flight scheduled sweep write when stopped", async () => {
  const intake = new IntakeService(deps);
  const entered = gate();
  const release = gate();
  const record = store.recordSweep.bind(store);
  vi.spyOn(store, "recordSweep").mockImplementation(async (...args) => {
    entered.open();
    await release.promise;
    return record(...args);
  });
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route: routed() } });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = sweep.startScheduled(async () => [await intake.resolveProject(scope)], () => {});
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    await entered.promise;
    let stopped = false;
    const stopping = Promise.resolve(stop()).then(() => { stopped = true; });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(stopped).toBe(false);
    release.open();
    await stopping;
    expect(stopped).toBe(true);
    expect(await store.sweepState(projectId)).toMatchObject({ result: "ran" });
  } finally { release.open(); await stop(); vi.useRealTimers(); }
});

it("a real sweep with nothing to claim or route writes a quiet event compatible with existing logs", async () => {
  const intake = new IntakeService(deps);
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route: routed() } });
  expect(await sweep.run(scope)).toMatchObject({ ran: true, skipped: null, claimed: [], routed: 0, errors: [] });
  const emitted = await audit("sweep-ran");
  expect(emitted).toHaveLength(1);
  expect(emitted[0].meta).toBe("Nothing new to route");
  expect(isQuietSweep(emitted[0])).toBe(true);
});

it("does not claim work without an explicitly injected receipt implementation", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  remote.set(44, issue(44));
  const sweep = new IntakeSweep({ intake, items, writer });
  expect(await sweep.run(scope)).toMatchObject({ ran: false, skipped: "receipt-unwired", claimed: [], errors: [] });
  expect(await items.all()).toEqual([]);
  expect(await intake.pending(scope)).toMatchObject({ work: true, count: 2 });
});

it("keeps independent successes on a mixed error and resumes only the failed stable handoff", async () => {
  remote.set(44, issue(44));
  remote.set(45, issue(45));
  const intake = new IntakeService(deps);
  const route = vi.fn<IntakeReceiptPort["route"]>().mockImplementationOnce(async () => "needs")
    .mockRejectedValueOnce(new Error("receipt unavailable")).mockResolvedValueOnce("escalated");
  const result = await new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope);
  expect(result).toMatchObject({ ran: true, routed: 0, claimed: [{ issue: { number: 44 } }, { issue: { number: 45 } }], errors: [{ source: "github", message: "receipt unavailable" }] });
  expect((await audit("sweep-ran"))[0].data).toMatchObject({ result: "error", claimed: 2 });
  expect(await store.listClaims(projectId)).toEqual([expect.objectContaining({ issue: { number: 45, url: issue(45).url } })]);
  remote.get(45)!.state = "closed";
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(worker) });
  expect(await new IntakeSweep({ intake: restarted, items, writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [], errors: [] });
  expect(route).toHaveBeenCalledTimes(3);
  expect(route.mock.calls[2][1]).toEqual(route.mock.calls[1][1]);
  expect(await items.all()).toHaveLength(2);
  expect(await audit("labeled")).toHaveLength(2);
  expect(await store.listClaims(projectId)).toEqual([]);
});

it("resumes after the item write and after appendOnce, including original audit time across months", async () => {
  remote.set(44, issue(44));
  const intake = new IntakeService(deps);
  const route = routed();
  const crashAfterItem = new IntakeSweep({ intake, items, receipt: { route }, writer: {
    recordOnce: writer.recordOnce.bind(writer),
    recordUnlessStopped: writer.recordUnlessStopped.bind(writer),
    createItemOnce: async (...args) => { await writer.createItemOnce(...args); throw new Error("crash before item agreement"); },
  } });
  expect(await crashAfterItem.run(scope)).toMatchObject({ errors: [{ message: "crash before item agreement" }] });
  expect(await items.all()).toHaveLength(1);
  expect(await store.listClaims(projectId)).toEqual([expect.objectContaining({ itemId: null })]);
  const crashAfterAudit = new IntakeSweep({ intake: new IntakeService({ ...deps, store: new IntakeStore(worker) }), items, receipt: { route }, writer: {
    createItemOnce: writer.createItemOnce.bind(writer),
    recordUnlessStopped: writer.recordUnlessStopped.bind(writer),
    recordOnce: async (...args) => {
      const event = await writer.recordOnce(...args);
      if (event.action === "labeled") throw new Error("crash after audit append");
      return event;
    },
  } });
  expect(await crashAfterAudit.run(scope)).toMatchObject({ errors: [{ message: "crash after audit append" }] });
  expect(route).not.toHaveBeenCalled();
  now = nextMonth;
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(worker) });
  expect(await new IntakeSweep({ intake: restarted, items: new WorkItems(worker), writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [], routed: 1, errors: [] });
  expect(await items.all()).toHaveLength(1);
  expect(await audit("labeled")).toEqual([expect.objectContaining({ at: originalTime, actor: "github" })]);
});

it("returns busy during a running sweep, and concurrent work stores deduplicate under the same lock", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  const started = gate();
  const released = gate();
  const route = vi.fn<IntakeReceiptPort["route"]>(async () => { started.open(); await released.promise; return "routed"; });
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route } });
  const first = sweep.run(scope);
  await started.promise;
  expect(await sweep.run(scope)).toMatchObject({ skipped: "busy", ran: false });
  released.open();
  expect(await first).toMatchObject({ routed: 1, errors: [] });
  expect(route).toHaveBeenCalledTimes(1);
  const sourceRef = { kind: "manual", id: "I1234ABCD", url: null, label: null } as const;
  const input = { title: "Same", kind: "chore", source: "manual", projectId, sourceRef } as const;
  const operations = await Promise.all([items, new WorkItems(worker)].map((instance) => instance.createOnce(
    input, originalTime, (row) => row.projectId === projectId && row.sourceRef?.id === sourceRef.id,
  )));
  expect(operations.map(({ created }) => created).sort()).toEqual([false, true]);
  expect(operations[0].item.id).toBe(operations[1].item.id);
});

it("retains GitHub labels on a confirmed manual issue without changing its kind or target", async () => {
  const client = deps.github!(repository, projectPath);
  const getIssue = vi.fn(async () => { throw new GithubError("network", "Issue lookup unavailable"); });
  const intake = new IntakeService({ ...deps, github: () => ({ ...client, getIssue }) });
  expect(await intake.add({ ...manual, openIssue: true })).toMatchObject({ ok: true });
  expect(await new IntakeSweep({ intake, items, writer, receipt: { route: routed() } }).run(scope))
    .toMatchObject({ claimed: [{ source: "manual", issue: { number: 44 } }], errors: [] });
  expect(await items.all()).toMatchObject([{ kind: "chore", goesTo: target, labels: ["factory", "bug"] }]);
  expect(getIssue).not.toHaveBeenCalled();
});

it("batches unresolved markers per bound repository, recovers closed issues and refuses a closed duplicate", async () => {
  const first = deps.github!(repository, projectPath);
  const oldRepo = "acme/previous";
  const old = deps.github!(oldRepo, projectPath);
  const byRepo = new Map<string, GithubIssue[]>([[repository, []], [oldRepo, []]]);
  const scan = vi.fn(async (repo: string, markers: readonly string[]) =>
    new Map(markers.map((marker) => [marker, byRepo.get(repo)!.filter((row) => row.body.split("\n").includes(marker))])));
  const clientFor = (repo: string) => ({
    ...(repo === repository ? first : old),
    listIssues: async () => byRepo.get(repo)!.filter((row) => row.state === "open"),
    findIssuesByMarkers: (markers: readonly string[]) => scan(repo, markers),
    createIssue: async (title: string, body: string) => {
      const rows = byRepo.get(repo)!;
      const number = 44 + rows.length;
      rows.push(issue(number, { title, body, state: "closed", url: `https://github.com/${repo}/issues/${number}` }));
      throw new GithubError("network", "lost reply", true);
    },
  });
  const switchRepo = (repo: string) => writeFile(settingsPath, JSON.stringify({
    version: 1, intake: { github: { repository: repo } },
  }));
  const intake = new IntakeService({ ...deps, github: clientFor });
  for (const [repo, attempt] of [[oldRepo, "old"], [repository, "unique"], [repository, "duplicate"]]) {
    await switchRepo(repo);
    expect(await intake.add({ ...manual, attemptId: attempt, title: attempt, openIssue: true })).toMatchObject({ ok: false });
  }
  const duplicated = byRepo.get(repository)![1];
  byRepo.get(repository)!.push({ ...duplicated, number: 46, state: "open", url: issue(46).url });
  const result = await new IntakeSweep({ intake, items, writer, receipt: { route: routed() } }).run(scope);
  expect(result.errors).toEqual([]);
  expect(result.claimed.map(({ title }) => title).sort()).toEqual(["old", "unique"]);
  expect(scan.mock.calls.map(([repo, markers]) => [repo, markers.length]).sort()).toEqual([[repository, 2], [oldRepo, 1]]);
  expect(await items.all()).toMatchObject([
    expect.objectContaining({ source: "manual", labels: ["factory", "bug"] }),
    expect.objectContaining({ source: "manual", labels: ["factory", "bug"] }),
  ]);
});

it.each([true, false])("runs scheduled intake without a repository (manual enabled: %s)", async (manualEnabled) => {
  if (!manualEnabled) {
    const chunk = await store.bindSend(projectId, "audit-only", repository, "factory", [44]);
    const intent = await store.reserveSend(chunk, 44, false, originalTime, 0);
    if (!intent) throw new Error("Missing Send intent");
    await store.recordSendResult(chunk, { number: 44, result: "labelled" }, intent.operationId);
  }
  await writeFile(settingsPath, JSON.stringify({ version: 1, intake: { manual: { enabled: manualEnabled } } }));
  const github = vi.fn(deps.github!);
  const intake = new IntakeService({ ...deps, github });
  if (manualEnabled) await intake.add(manual);
  const route = routed();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route } });
  const finished = gate();
  const off = sweep.startScheduled(async () => [await intake.resolveProject(scope)], () => {},
    async (run) => { try { await run(); } finally { finished.open(); } });
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    await finished.promise;
    if (manualEnabled) {
      expect(await store.sweepState(projectId)).toMatchObject({ result: "ran", reason: null });
      expect(route).toHaveBeenCalledOnce();
    } else {
      expect(await audit("labeled")).toEqual([expect.objectContaining({ actor: "user" })]);
      expect(route).not.toHaveBeenCalled();
    }
    expect(github).not.toHaveBeenCalled();
  } finally {
    off();
    vi.useRealTimers();
  }
});

it("binds a manually opened issue seen before local acknowledgement and does not claim it twice", async () => {
  const client = deps.github!(repository, projectPath);
  const create = client.createIssue;
  const started = gate();
  const released = gate();
  client.createIssue = vi.fn(async (title, body, label) => {
    await create(title, body, label);
    started.open();
    await released.promise;
    throw new GithubError("network", "lost create response", true);
  });
  const intake = new IntakeService({ ...deps, github: () => client });
  const adding = intake.add({ ...manual, openIssue: true });
  await started.promise;
  const original = await intake.addOutcome({ ...scope, attemptId: manual.attemptId });
  expect(original.state).toBe("incomplete");
  if (original.state !== "incomplete") throw new Error("Missing incomplete request");
  const route = routed();
  expect(await new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [{ source: "manual", issue: { number: 44 } }], routed: 1, errors: [] });
  released.open();
  expect(await adding).toMatchObject({ ok: true });
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(worker), github: () => client });
  expect(await restarted.resume({ ...scope, requestId: original.requestId })).toMatchObject({ ok: true, request: { kind: "chore", goesTo: target } });
  expect(await new IntakeSweep({ intake: restarted, items, writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [], routed: 0, errors: [] });
  expect(await items.all()).toEqual([expect.objectContaining({ kind: "chore", source: "manual", goesTo: target })]);
  expect(client.createIssue).toHaveBeenCalledTimes(1);
});

it.each(["manual", "github"] as const)("reconciles %s audit after item creation while blocking a disabled source's route", async (source) => {
  const intake = new IntakeService(deps);
  if (source === "manual") await intake.add(manual);
  else remote.set(44, issue(44));
  const route = routed();
  const sweep = new IntakeSweep({ intake, items, receipt: { route }, writer: {
    recordOnce: writer.recordOnce.bind(writer),
    recordUnlessStopped: writer.recordUnlessStopped.bind(writer),
    createItemOnce: async (...args) => {
      const saved = await writer.createItemOnce(...args);
      await settings(source !== "manual", source !== "github");
      return saved;
    },
  } });
  expect(await sweep.run(scope)).toMatchObject({ claimed: [{ source }], routed: 0, errors: [] });
  expect(await store.listClaims(projectId)).toEqual([expect.objectContaining({ source, auditAcknowledged: true, routeAcknowledged: false })]);
  expect(await intake.factoryPending(scope)).toMatchObject({ count: 0, work: false, blocked: [{ reason: "source-off" }] });
  expect(route).not.toHaveBeenCalled();
  await settings();
  expect(await new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [], routed: 1, errors: [] });
});

it.each(["manual-create", "github-send"] as const)("blocks admission after remote %s was accepted when that source is switched off", async (scenario) => {
  const client = deps.github!(repository, projectPath);
  const route = routed();
  const intake = new IntakeService({ ...deps, github: () => client });
  if (scenario === "manual-create") {
    const create = client.createIssue;
    client.createIssue = async (title, body, label) => {
      const row = await create(title, body, label);
      await settings(false, true);
      return row;
    };
    expect(await intake.add({ ...manual, openIssue: true })).toMatchObject({ ok: true });
  } else {
    remote.set(44, issue(44, { labels: [] }));
    const apply = client.addLabel;
    client.addLabel = async (number, label) => { await apply(number, label); await settings(true, false); };
    const interrupted = new IntakeService({ ...deps, github: () => client, writer: { recordOnce: async () => { throw new Error("before label audit"); } } });
    await expect(interrupted.send({ ...scope, sendId: "send", numbers: [44] })).rejects.toThrow("before label audit");
  }
  expect(await new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope)).toMatchObject({ claimed: [], routed: 0, errors: [] });
  expect(await items.all()).toEqual([]);
  expect(route).not.toHaveBeenCalled();
  if (scenario === "github-send") expect(await audit("labeled")).toEqual([expect.objectContaining({ actor: "user" })]);
});

it("saves the time of a scheduled sweep that finds nothing without writing an event, and records one that finds work", async () => {
  const intake = new IntakeService(deps);
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route: routed() } });
  let settled: Promise<void> = Promise.resolve();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = sweep.startScheduled(async () => [await intake.resolveProject(scope)], () => {}, (run) => (settled = run()));
  const tick = async () => {
    const before = settled;
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(settled).not.toBe(before));
    await settled;
  };
  try {
    await tick();
    expect(await store.sweepState(projectId)).toEqual({ at: now, result: "ran", reason: null });
    expect(await audit("sweep-ran")).toEqual([]);
    await intake.add(manual);
    now = new Date(Date.parse(now) + 10 * 60_000).toISOString();
    await tick();
    expect(await audit("sweep-ran")).toEqual([expect.objectContaining({ at: now, data: expect.objectContaining({ claimed: 1 }) })]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("shows a real failure even when a busy lock came first", async () => {
  await installSupport();
  remote.set(44, issue(44));
  remote.set(45, issue(45));
  const route = vi.fn<IntakeReceiptPort["route"]>()
    .mockRejectedValueOnce(new IntakeStoreError("state-lock-busy", "busy"))
    .mockRejectedValueOnce(new IntakeStoreError("invalid-receipt", "Routing failed."));
  const result = await new IntakeSweep({ intake: new IntakeService(deps), items, writer, receipt: { route } }).run(scope);
  expect(result.errors.map(({ code }) => code)).toEqual(["state-lock-busy", "invalid-receipt"]);
  expect(await store.sweepState(projectId)).toMatchObject({ result: "error", reason: "invalid-receipt" });
  expect(await audit("sweep-ran")).toEqual([expect.objectContaining({ meta: "Routing failed.",
    data: expect.objectContaining({ result: "error", reason: "invalid-receipt" }) })]);
});

it("does not record a busy lock as a failed sweep", async () => {
  const intake = new IntakeService(deps);
  await intake.recordPrecheckError(projectId, { code: "state-lock-busy", message: "busy" });
  expect(await audit("sweep-ran")).toEqual([]);
});

it("distinguishes valid pause from settings damage without admitting work", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  await state.setPaused(projectId, true, originalTime);
  const route = routed();
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route } });
  expect(await sweep.run(scope)).toMatchObject({ skipped: "paused", errors: [] });
  await writeFile(settingsPath, "broken JSON");
  expect(await sweep.run(scope)).toMatchObject({ skipped: null, errors: [{ code: "invalid_json" }] });
  expect(await items.all()).toEqual([]);
  expect(route).not.toHaveBeenCalled();
  expect((await audit("sweep-ran")).map(({ data }) => data?.result)).toEqual(["error", "skipped"]);
});

it("reports intake off only when both sources are off, and a distinct reason when the receipt is unwired", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  expect(await new IntakeSweep({ intake, items, writer }).run(scope)).toMatchObject({ skipped: "receipt-unwired" });
  await settings(false, false);
  expect(await new IntakeSweep({ intake, items, writer }).run(scope)).toMatchObject({ skipped: "intake-off" });
});

it("creates one item for an issue whose URL names a renamed repository", async () => {
  remote.set(44, issue(44, { url: "https://github.com/acme/renamed/issues/44" }));
  const intake = new IntakeService(deps);
  const route = routed();
  const sweep = new IntakeSweep({ intake, items, writer, receipt: { route } });
  expect(await sweep.run(scope)).toMatchObject({ errors: [], claimed: [{ issue: { number: 44 } }] });
  expect(await sweep.run(scope)).toMatchObject({ errors: [], claimed: [] });
  expect(await items.all()).toHaveLength(1);
  expect((await intake.pending(scope))).toMatchObject({ work: false, count: 0 });
});

it("does not double-log a label that a Send recorded while the sweep was discovering", async () => {
  remote.set(44, issue(44, { labels: ["bug"] }));
  const intake = new IntakeService(deps);
  const listIssues = deps.github!(repository, projectPath).listIssues;
  let sent = false;
  const racing = new IntakeService({ ...deps, github: () => ({ ...deps.github!(repository, projectPath), listIssues: async (query) => {
    const rows = await listIssues(query);
    if (!sent) {
      sent = true;
      // A Send lands after the sweep started but before its claim audit.
      await intake.send({ ...scope, sendId: "send-44", numbers: [44] });
    }
    return rows;
  } }) });
  const result = await new IntakeSweep({ intake: racing, items, writer, receipt: { route: routed() } }).run(scope);
  expect(result.errors).toEqual([]);
  expect((await audit("labeled")).map(({ actor }) => actor)).toEqual(["user"]);
});

it("keeps the pending result when the error-event append itself fails", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  const broken = new IntakeService({
    ...deps,
    writer: { recordOnce: async () => { throw new Error("event log busy"); } },
    github: () => ({ ...deps.github!(repository, projectPath), listIssues: async () => { throw new GithubError("network", "offline"); } }),
  });
  expect(await broken.pending(scope)).toMatchObject({ work: true, count: 1, githubError: "offline" });
});

async function installSupport() {
  const flows = join(projectPath, ".conductor", "workstreams");
  await mkdir(flows);
  const support = FLOW_PRESETS.find(({ id }) => id === "support")!;
  await writeFile(join(flows, "support.flow.json"), JSON.stringify(support.flow));
}

function realRoutes(routeWriter: Pick<FactoryWriter, "recordOnce"> = writer, routeItems = items) {
  return createRouting({
    items: routeItems, writer: routeWriter,
    project: async () => ({ ok: true, root: projectPath, projectId }),
    readFlows: (project) => listWorkstreamFlows(project, async () => true),
    clock: () => now,
  });
}

it("keeps the scheduled sweep off when the receipt is not wired", () => {
  const listProjects = vi.fn(async () => []);
  const timer = vi.spyOn(globalThis, "setInterval");
  try {
    new IntakeSweep({ intake: new IntakeService(deps), items, writer }).startScheduled(listProjects, () => {})();
    expect(timer).not.toHaveBeenCalled();
    expect(listProjects).not.toHaveBeenCalled();
  } finally {
    timer.mockRestore();
  }
});

it("keeps a held route pending and routes the original item once after restart", async () => {
  await installSupport();
  remote.set(44, issue(44));
  const held = new IntakeSweep({
    intake: new IntakeService(deps), items, writer, receipt: intakeRoutingReceipt(realRoutes()),
    beforeRoute: async () => "hold",
  });
  const first = await held.run(scope);
  expect(first).toMatchObject({ claimed: [{ issue: { number: 44 } }], routed: 0, errors: [] });
  const { itemId } = first.claimed[0];
  expect(await store.listClaims(projectId)).toMatchObject([{ itemId, auditAcknowledged: true, routeAcknowledged: false }]);
  expect(await items.get(itemId)).toMatchObject({ visits: [] });
  expect(await audit("routed")).toEqual([]);

  remote.get(44)!.state = "closed";
  now = nextMonth;
  const reopenedItems = new WorkItems(worker);
  const reopenedStore = new IntakeStore(worker);
  const sweep = new IntakeSweep({
    intake: new IntakeService({ ...deps, store: reopenedStore }), items: reopenedItems, writer,
    receipt: intakeRoutingReceipt(realRoutes(writer, reopenedItems)),
  });
  expect(await sweep.run(scope)).toMatchObject({ claimed: [], routed: 1, errors: [] });
  expect(await sweep.run(scope)).toMatchObject({ claimed: [], routed: 0, errors: [] });
  expect(await reopenedStore.listClaims(projectId)).toEqual([]);
  expect(await reopenedItems.all()).toMatchObject([{ id: itemId, visits: [{ workstream: "support", stage: "in" }] }]);
  expect(await audit("routed")).toEqual([expect.objectContaining({ itemId })]);
  expect(await audit("labeled")).toEqual([expect.objectContaining({ itemId, at: originalTime })]);
});

it("completes real routed, needs and escalated handoffs with one receipt event each", async () => {
  await installSupport();
  const intake = new IntakeService(deps);
  await intake.add({ ...manual, goesTo: null, title: "Needs an owner pick" });
  await intake.add({ ...manual, attemptId: "bad-target", title: "Invalid stored target" });
  remote.set(44, issue(44));
  const routing = realRoutes();
  const sweep = new IntakeSweep({ intake, items, writer, receipt: intakeRoutingReceipt(routing) });
  expect(await sweep.run(scope)).toMatchObject({ routed: 1, errors: [] });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await items.all()).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "github", visits: [expect.objectContaining({ workstream: "support", stage: "in" })] }),
    expect.objectContaining({ title: "Needs an owner pick", status: "needs", visits: [], flow: expect.objectContaining({ awaiting: expect.objectContaining({ code: "no-rule" }) }) }),
    expect.objectContaining({ title: "Invalid stored target", status: "escalated", visits: [], flow: expect.objectContaining({ awaiting: expect.objectContaining({ code: "unknown-workstream" }) }) }),
  ]));
  expect(await sweep.run(scope)).toMatchObject({ routed: 0, claimed: [], errors: [] });
  expect(await audit("routed")).toHaveLength(1);
  expect(await audit("needs-route")).toHaveLength(1);
  expect(await audit("escalated")).toHaveLength(1);
});

it("recovers a claim with real settings and route audit failures across restart", async () => {
  await installSupport();
  remote.set(44, issue(44));
  const intake = new IntakeService(deps);
  const healthy = intakeRoutingReceipt(realRoutes());
  const damaged = new IntakeSweep({ intake, items, writer, receipt: {
    route: async (...args) => {
      await writeFile(settingsPath, "broken JSON");
      return healthy.route(...args);
    },
  } });
  expect(await damaged.run(scope)).toMatchObject({ routed: 0, errors: [{ code: "invalid_json" }] });
  expect(await store.listClaims(projectId)).toMatchObject([{ auditAcknowledged: true, routeAcknowledged: false }]);
  expect(await items.all()).toMatchObject([{ visits: [] }]);
  await settings();
  const crash = realRoutes({ recordOnce: async (...args) => {
    await writer.recordOnce(...args);
    throw new Error("route audit reply lost");
  } });
  expect(await new IntakeSweep({ intake, items, writer, receipt: intakeRoutingReceipt(crash) }).run(scope))
    .toMatchObject({ routed: 0, claimed: [], errors: [{ message: "route audit reply lost" }] });
  expect(await crash.queuedItems(projectId)).toEqual([]);
  expect(await store.listClaims(projectId)).toMatchObject([{ routeAcknowledged: false }]);

  now = nextMonth;
  const reopenedItems = new WorkItems(worker);
  const restarted = realRoutes(writer, reopenedItems);
  const sweep = new IntakeSweep({ intake: new IntakeService({ ...deps, store: new IntakeStore(worker) }), items: reopenedItems, writer, receipt: intakeRoutingReceipt(restarted) });
  expect(await sweep.run(scope)).toMatchObject({ routed: 1, claimed: [], errors: [] });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await restarted.queuedItems(projectId)).toMatchObject([{ item: { visits: [{ workstream: "support", stage: "in", at: originalTime }] }, identity: { ordinal: 0 } }]);
  expect(await audit("routed")).toEqual([expect.objectContaining({ at: originalTime, projectId, actor: "conductor" })]);
});

it.each(["before discovery", "during discovery", "between candidates"])("rejects changed reviewed settings %s before admitting further claims", async (when) => {
  remote.set(44, issue(44));
  remote.set(45, issue(45));
  const client = deps.github!(repository, projectPath);
  const listIssues = vi.fn(async (...args: Parameters<typeof client.listIssues>) => {
    const rows = await client.listIssues(...args);
    if (when === "during discovery") await settings(false, true);
    return rows;
  });
  const intake = new IntakeService({ ...deps, github: () => ({ ...client, listIssues }) });
  const context = await intake.context(scope);
  const binding = { root: projectPath, revision: context.revision, paused: false, repository, label: context.settings.intake.github.label };
  if (when === "before discovery") await settings(false, true);
  const route = vi.fn<IntakeReceiptPort["route"]>(async () => {
    if (when === "between candidates") await settings(false, true);
    return "routed";
  });
  await expect(new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope, binding))
    .rejects.toMatchObject({ code: "stale-target" });
  if (when === "between candidates") {
    expect(await items.all()).toHaveLength(1);
    expect(await store.listClaims(projectId)).toEqual([]);
  } else {
    expect(await items.all()).toEqual([]);
    expect(await store.listClaims(projectId)).toEqual([]);
  }
  if (when === "before discovery") expect(listIssues).not.toHaveBeenCalled();
});

it("clears the original no-match claim after an owner pick without removing the new visit", async () => {
  await installSupport();
  const intake = new IntakeService(deps);
  await intake.add({ ...manual, goesTo: null });
  const stopped = realRoutes({ recordOnce: async (...args) => {
    await writer.recordOnce(...args);
    throw new Error("no-match audit reply lost");
  } });
  expect(await new IntakeSweep({ intake, items, writer, receipt: intakeRoutingReceipt(stopped) }).run(scope))
    .toMatchObject({ routed: 0, errors: [{ message: "no-match audit reply lost" }] });
  const [claim] = await store.listClaims(projectId);
  if (!claim.itemId) throw new Error("Expected a durable claim and item.");
  const expected = await items.routeSnapshot(claim.itemId);
  if (!expected) throw new Error("Expected a route snapshot.");
  const reopenedItems = new WorkItems(worker);
  const restarted = realRoutes(writer, reopenedItems);
  await restarted.routeOwner(claim.itemId, {
    projectId, operationId: "owner-pick", request: { mode: "pick-target", target: { workstream: "support", block: "tri" } },
    expectedRevision: expected.revision, expectedVisit: expected.visit,
  });
  expect(await new IntakeSweep({ intake: new IntakeService({ ...deps, store: new IntakeStore(worker) }), items: reopenedItems, writer, receipt: intakeRoutingReceipt(restarted) }).run(scope))
    .toMatchObject({ routed: 0, claimed: [], errors: [] });
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await restarted.queuedItems(projectId)).toMatchObject([{ operationId: "owner-pick", item: { flow: null, visits: [{ stage: "tri" }] } }]);
  expect(await audit("needs-route")).toEqual([expect.objectContaining({ itemId: claim.itemId, projectId })]);
  expect(await audit("routed")).toEqual([expect.objectContaining({ itemId: claim.itemId, projectId, actor: "user" })]);
});
