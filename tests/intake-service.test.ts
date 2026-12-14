import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventLog } from "../src/worker/event-log";
import { readFactorySettings } from "../src/worker/factory-settings";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGithubClient, GithubError, type GhRunner, type GithubIssue } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps, type SendLabelEvidence } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock } from "../src/worker/work-lock";

const now = "2026-12-10T09:00:00.000Z";
const later = "2027-01-02T10:00:00.000Z";
const repository = "acme/app";
const selection = { projectId: "first" };
const issue = (number: number, patch: Partial<GithubIssue> = {}): GithubIssue => ({
  number, title: `Issue ${number}`, body: "Issue body", state: "open", url: `https://github.com/${repository}/issues/${number}`,
  labels: ["factory"], author: "octocat", createdAt: now, ...patch,
});
const addInput = { ...selection, attemptId: "attempt", title: "Export Markdown", details: "keep this body", kind: "chore" as const, goesTo: { workstream: "docs", block: "tri" } };
let root: string;
let projectPath: string;
let storage: string;
let store: IntakeStore;
let events: EventLog;
let writer: FactoryWriter;
let state: FactoryState;
let deps: IntakeServiceDeps;
let remote: Map<number, GithubIssue>;
let nextIssue: number;
let tick: string;

async function settings({ manual = true, github = true } = {}) {
  await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({
    version: 1, intake: { manual: { enabled: manual }, github: { enabled: github, repository } },
  }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-intake-service-"));
  projectPath = join(root, "project");
  await mkdir(join(projectPath, ".conductor"), { recursive: true });
  await settings();
  storage = join(root, "worker");
  store = new IntakeStore(storage);
  events = new EventLog(storage);
  const items = new WorkItems(storage);
  writer = new FactoryWriter(items, events, () => tick);
  state = new FactoryState(root, storage);
  tick = now;
  remote = new Map();
  nextIssue = 44;
  deps = {
    store, writer, items, clock: () => tick,
    resolveProject: async ({ projectId = "first" }) => ({ projectId, projectName: projectId, projectPath }),
    listProjects: async () => ["first", "second"].map((projectId) => ({ projectId, projectName: projectId, projectPath })),
    isPaused: (id) => state.isPaused(id),
    github: () => ({
      listIssues: async (query) => [...remote.values()].filter((row) => (!query?.state || query.state === "all" || row.state === query.state)
        && (!query?.label || row.labels.includes(query.label))),
      getIssue: async (number) => remote.get(number) ?? null,
      findIssuesByMarkers: async (markers) => new Map(markers.map((marker) => [marker, [...remote.values()].filter((row) => row.body.split("\n").includes(marker))])),
      ensureLabel: async () => {},
      addLabel: async (number, label) => { remote.get(number)!.labels.push(label); },
      createIssue: async (title, body, label) => {
        const created = issue(nextIssue++, { title, body, labels: [label] });
        remote.set(created.number, created);
        return created;
      },
    }),
  };
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

const recorded = async (action: string) => (await events.list()).events.filter((event) => event.action === action);

it("rejects a missing GitHub target while allowing a manual-only Add", async () => {
  const service = new IntakeService(deps);
  expect(await service.add({ ...addInput, openIssue: true }, null)).toMatchObject({ ok: false, code: "stale-target" });
  expect(remote.size).toBe(0);
  expect(await service.add({ ...addInput, attemptId: "manual" }, null)).toMatchObject({ ok: true });
});

it("rechecks the target after ensuring the label before creating an issue", async () => {
  const client = deps.github!(repository, projectPath);
  const service = new IntakeService({ ...deps, github: () => ({ ...client, ensureLabel: async () => {
    await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({
      version: 1, intake: { github: { enabled: true, repository: "acme/other" } },
    }));
  } }) });
  expect(await service.add({ ...addInput, openIssue: true }, { repository, label: "factory" }))
    .toMatchObject({ ok: false, code: "stale-target" });
  expect(remote.size).toBe(0);
});

it("rejects a resumed request bound to a different repository", async () => {
  const failing = new IntakeService({ ...deps, github: () => ({
    ...deps.github!(repository, projectPath), ensureLabel: async () => { throw new Error("offline"); },
  }) });
  const result = await failing.add({ ...addInput, openIssue: true });
  if (result.ok) throw new Error("Expected an incomplete request");
  await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({
    version: 1, intake: { github: { enabled: true, repository: "acme/other" } },
  }));
  const service = new IntakeService(deps);
  expect(await service.resume({ ...selection, requestId: result.requestId }, { repository: "acme/other", label: "factory" }))
    .toMatchObject({ ok: false, code: "stale-target" });
  expect(remote.size).toBe(0);
});

it.each([
  { repository: "acme/old", label: "factory" },
  { repository, label: "old-label" },
])("rejects a resumed Send bound to a different target", async (bound) => {
  remote.set(44, issue(44, { labels: [] }));
  await store.bindSend("first", "resume-send", bound.repository, bound.label, [44]);
  const service = new IntakeService(deps);
  await expect(service.send({ ...selection, sendId: "resume-send", numbers: [44] }, { repository, label: "factory" }))
    .rejects.toMatchObject({ code: "stale-target" });
  expect(remote.get(44)?.labels).toEqual([]);
});

it("rejects a Send with no confirmed target", async () => {
  remote.set(44, issue(44, { labels: [] }));
  const service = new IntakeService(deps);
  await expect(service.send({ ...selection, sendId: "missing", numbers: [44] }, null))
    .rejects.toMatchObject({ code: "stale-target" });
  expect(remote.get(44)?.labels).toEqual([]);
});

it("does not label an issue if the target changes after label preparation", async () => {
  remote.set(44, issue(44, { labels: [] }));
  const client = deps.github!(repository, projectPath);
  const service = new IntakeService({ ...deps, github: () => ({ ...client, ensureLabel: async () => {
    await writeFile(join(projectPath, ".conductor", "factory.json"), JSON.stringify({
      version: 1, intake: { github: { enabled: true, repository, label: "other" } },
    }));
  } }) });
  expect(await service.send({ ...selection, sendId: "changed", numbers: [44] }, { repository, label: "factory" }))
    .toMatchObject({ labelled: 0, results: [{ number: 44, result: "error" }] });
  expect(remote.get(44)?.labels).toEqual([]);
});

it("refuses abandonment from another service before an authorized POST is dispatched", async () => {
  const entered = barrier();
  const resume = barrier();
  const client = deps.github!(repository, projectPath);
  const createIssue = vi.fn(client.createIssue);
  const adding = new IntakeService({ ...deps, github: () => ({ ...client, createIssue, ensureLabel: async () => {
    entered.release();
    await resume.promise;
  } }) }).add({ ...addInput, openIssue: true });
  await entered.promise;
  const otherWorker = new IntakeService(deps);
  const outcome = await otherWorker.addOutcome({ ...selection, attemptId: addInput.attemptId });
  try {
    if (outcome.state !== "incomplete") throw new Error("Missing in-flight create");
    expect(createIssue).not.toHaveBeenCalled();
    await expect(otherWorker.abandon({ ...selection, requestId: outcome.requestId })).rejects.toMatchObject({ code: "create-active" });
  } finally { resume.release(); }
  expect(await adding).toMatchObject({ ok: true });
  expect(createIssue).toHaveBeenCalledOnce();
});

it("binds before remote create, gives overlapping callers no second grant, and reconciles the original issue after restart", async () => {
  const client = deps.github!(repository, projectPath);
  const create = client.createIssue;
  const entered = barrier();
  const resume = barrier();
  client.createIssue = vi.fn(async (title, body, label) => {
    entered.release();
    await resume.promise;
    await create(title, body, label);
    throw new GithubError("network", "response lost", true);
  });
  const service = new IntakeService({ ...deps, github: () => client });
  expect(await service.addOutcome({ ...selection, attemptId: "attempt" })).toEqual({ state: "not-seen" });
  const original = { ...addInput, details: "keep this body\n<!-- conductor-intake: example marker", openIssue: true };
  const adding = service.add(original);
  await entered.promise;
  const incomplete = await service.addOutcome({ ...selection, attemptId: "attempt" });
  expect(incomplete.state).toBe("incomplete");
  if (incomplete.state !== "incomplete") throw new Error("Missing incomplete binding");
  const requestId = incomplete.requestId;
  const concurrent = await Promise.all([service.resume({ ...selection, requestId }), service.add(original)]);
  expect(concurrent).toEqual([expect.objectContaining({ ok: false, code: "uncertain-create", requestId }), expect.objectContaining({ ok: false, requestId })]);
  await expect(service.add({ ...addInput, openIssue: true, details: "other" })).rejects.toMatchObject({ code: "attempt-conflict" });
  await expect(service.resume({ projectId: "second", requestId })).rejects.toMatchObject({ code: "request-not-found" });
  resume.release();
  expect(await adding).toMatchObject({ ok: false, requestId, code: "network" });
  remote.get(44)!.state = "closed";
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => client });
  expect(await restarted.resume({ ...selection, requestId })).toMatchObject({ ok: true, request: { id: requestId, issue: { number: 44 }, goesTo: addInput.goesTo } });
  expect(await restarted.addOutcome({ ...selection, attemptId: "attempt" })).toMatchObject({ state: "committed", request: { id: requestId } });
  expect(await restarted.addOutcome({ projectId: "second", attemptId: "attempt" })).toEqual({ state: "not-seen" });
  expect(client.createIssue).toHaveBeenCalledTimes(1);
  expect(remote.get(44)?.body).toMatch(/^keep this body\n<!-- conductor-intake: example marker\n\n<!-- conductor-intake:/);
  expect(await recorded("request-added")).toHaveLength(1);
});

it("keeps a killed GitHub create uncertain even when the echoed title names an HTTP error", async () => {
  const markerLookups: string[][] = [];
  let posts = 0;
  const runner: GhRunner = async (_binary, args) => {
    if (args.includes("POST")) {
      posts++;
      throw Object.assign(new Error(`Command failed: fake-gh ${args.join(" ")}`), {
        killed: true, signal: "SIGTERM", stderr: "", code: null,
      });
    }
    if (args[1] === "graphql") {
      markerLookups.push(args);
      return JSON.stringify({ data: { repository: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } });
    }
    return "{}"; // Factory label already exists.
  };
  const github = () => createGithubClient({ repository, runner, binary: "fake-gh", cwd: projectPath });
  const service = new IntakeService({ ...deps, github });
  const failed = await service.add({ ...addInput, title: "HTTP 404", details: "Other HTTP 422 text", openIssue: true });
  expect(failed).toMatchObject({ ok: false });
  if (failed.ok) throw new Error("Missing interrupted create");
  expect(failed.message).not.toContain("HTTP");
  const restarted = new IntakeService({ ...deps, github, store: new IntakeStore(storage) });
  expect(await restarted.resume({ ...selection, requestId: failed.requestId })).toMatchObject({
    ok: false, code: "uncertain-create", requestId: failed.requestId,
  });
  expect(await restarted.addOutcome({ ...selection, attemptId: addInput.attemptId })).toMatchObject({
    state: "incomplete", requestId: failed.requestId,
  });
  expect(posts).toBe(1);
  expect(markerLookups).toHaveLength(1);
});

it.each(["before", "after"])("replays request-added exactly once after a crash %s append", async (boundary) => {
  const failing = new IntakeService({ ...deps, writer: { recordOnce: async (...args) => {
    if (boundary === "after") await writer.recordOnce(...args);
    throw new Error("lost before acknowledgement");
  } } });
  expect(await failing.add(addInput)).toMatchObject({ ok: true });
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage) });
  tick = later;
  const local = await restarted.inspect(await restarted.context(selection), { discover: false });
  expect(local.requestAudits).toHaveLength(1);
  await restarted.auditRequest(local.requestAudits[0]);
  expect(await restarted.add(addInput)).toMatchObject({ ok: true });
  expect(await recorded("request-added")).toEqual([expect.objectContaining({ at: now, actor: "user" })]);
});

it("discovers a marked issue using its original manual kind and target, never as ordinary GitHub intake", async () => {
  const client = deps.github!(repository, projectPath);
  const create = client.createIssue;
  const created = barrier();
  const resume = barrier();
  client.createIssue = vi.fn(async (title, body, label) => {
    const row = await create(title, body, label);
    row.labels.push("bug");
    created.release();
    await resume.promise;
    return row;
  });
  const service = new IntakeService({ ...deps, github: () => client });
  const adding = service.add({ ...addInput, openIssue: true });
  await created.promise;
  remote.set(45, issue(45, { body: "<!-- conductor-intake:I12345678:00000000-0000-4000-8000-000000000001 -->" }));
  const context = await service.context(selection);
  const inspection = await service.inspect(context);
  expect(inspection.view).toMatchObject({ count: 1, github: [], blocked: [{ reason: "unverified-claim" }] });
  expect(inspection.candidates).toEqual([expect.objectContaining({ source: "manual", kind: "chore", goesTo: addInput.goesTo, issue: { number: 44, url: issue(44).url } })]);
  expect(inspection.candidates[0].confirmCreate).toBe(true);
  resume.release();
  expect(await adding).toMatchObject({ ok: true });
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => client });
  expect(await restarted.addOutcome({ ...selection, attemptId: "attempt" })).toMatchObject({ state: "committed", request: { kind: "chore", goesTo: addInput.goesTo } });
});

it("re-observes a stale label snapshot from a distinct Send and still allows relabelling after external removal", async () => {
  remote.set(44, issue(44, { labels: [] }));
  const original = deps.github!(repository, projectPath);
  const read = barrier();
  const release = barrier();
  const addLabel = vi.fn(original.addLabel);
  const delayed = {
    ...original, addLabel,
    getIssue: vi.fn(async (number: number) => {
      const observed = structuredClone(await original.getIssue(number));
      if (delayed.getIssue.mock.calls.length === 1) {
        read.release();
        await release.promise;
      }
      return observed;
    }),
  };
  const slow = new IntakeService({ ...deps, github: () => delayed });
  const fast = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => ({ ...original, addLabel }) });
  const input = { ...selection, numbers: [44] };
  const olderSnapshot = slow.send({ ...input, sendId: "older-snapshot" });
  await read.promise;
  expect(await fast.send({ ...input, sendId: "winning-send" })).toEqual({ labelled: 1, results: [{ number: 44, result: "labelled" }] });
  release.release();
  expect(await olderSnapshot).toEqual({ labelled: 0, results: [{ number: 44, result: "already" }] });
  expect(delayed.getIssue).toHaveBeenCalledTimes(2);
  expect(addLabel).toHaveBeenCalledTimes(1);
  expect(await recorded("labeled")).toEqual([expect.objectContaining({ at: now, actor: "user" })]);

  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => ({ ...original, addLabel }) });
  expect(await restarted.send({ ...input, sendId: "present" })).toEqual({ labelled: 0, results: [{ number: 44, result: "already" }] });
  expect(await recorded("labeled")).toHaveLength(1);
  remote.get(44)!.labels = [];
  expect(await restarted.send({ ...input, sendId: "removed" })).toEqual({ labelled: 1, results: [{ number: 44, result: "labelled" }] });
  expect(addLabel).toHaveBeenCalledTimes(2);
  expect(await recorded("labeled")).toHaveLength(2);
});

it.each([false, true])("keeps label attribution uncertain across restart and closure (remote accepted: %s)", async (accepted) => {
  const client = deps.github!(repository, projectPath);
  remote.set(44, issue(44, { labels: [] }));
  client.addLabel = vi.fn(async (number, label) => {
    if (accepted) remote.get(number)!.labels.push(label);
    throw new GithubError("network", "response lost", true);
  });
  const service = new IntakeService({ ...deps, github: () => client });
  const input = { ...selection, sendId: "uncertain", numbers: [44] };
  expect(await service.send(input)).toMatchObject({ results: [{ result: "error" }] });
  if (!accepted) remote.get(44)!.labels.push("factory");
  remote.get(44)!.state = "closed";
  expect(await client.getIssue(44)).toMatchObject({ state: "closed", labels: ["factory"] });
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => client });
  expect(await restarted.send(input)).toMatchObject({ results: [{ result: "error" }] });
  expect(await restarted.sendOutcome({ ...selection, sendId: input.sendId })).toEqual({ state: "incomplete", results: [{ number: 44, result: "uncertain" }] });
  expect(await restarted.factoryPending(selection)).toMatchObject({ work: false, count: 0, blocked: [{ reason: "uncertain-send" }] });
  expect(client.addLabel).toHaveBeenCalledTimes(1);
  expect(await recorded("labeled")).toHaveLength(0);
});

it.each(["retry", "sweep"])("accepts only matching authoritative evidence and mirrors it once (%s first)", async (first) => {
  remote.set(44, issue(44, { labels: [] }));
  remote.set(45, issue(45));
  const client = deps.github!(repository, projectPath);
  client.addLabel = vi.fn(async () => { throw new GithubError("network", "unknown write", true); });
  const input = { ...selection, sendId: "evidence", numbers: [44, 45] };
  const service = new IntakeService({ ...deps, github: () => client });
  expect(await service.send(input)).toMatchObject({ results: [{ result: "error" }, { result: "already" }] });
  await expect(service.send({ ...input, numbers: [45] })).rejects.toMatchObject({ code: "send-conflict" });
  let matches = false;
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => client, sendEvidence: async (evidence: SendLabelEvidence) => matches ? evidence : { ...evidence, operationId: "wrong" } });
  expect(await restarted.send(input)).toMatchObject({ results: [{ result: "error" }, { result: "already" }] });
  expect(await recorded("labeled")).toHaveLength(0);
  matches = true;
  tick = later;
  await settings({ github: false });
  const sweep = async () => {
    const inspection = await restarted.inspect(await restarted.context(selection), { discover: false });
    for (const audit of inspection.sendAudits) await restarted.auditSend(audit);
  };
  if (first === "sweep") await sweep();
  expect(await restarted.send(input)).toMatchObject({ labelled: 1, results: [{ result: "labelled" }, { result: "already" }] });
  await sweep();
  expect(await recorded("labeled")).toEqual([expect.objectContaining({ at: now, actor: "user", text: "#44 labeled factory" })]);
});

it("preserves each Send number's outcome when interrupted between effects", async () => {
  for (const number of [44, 45, 46]) remote.set(number, issue(number, { labels: [] }));
  const service = new IntakeService({ ...deps, writer: { recordOnce: async () => { throw new Error("lost reply during audit"); } } });
  const input = { ...selection, sendId: "partial", numbers: [44, 45, 46] };
  await expect(service.send(input)).rejects.toThrow("lost reply during audit");
  const restarted = new IntakeService({ ...deps, store: new IntakeStore(storage) });
  expect(await restarted.sendOutcome({ ...selection, sendId: input.sendId })).toEqual({ state: "incomplete", results: [
    { number: 44, result: "labelled" }, { number: 45, result: "unattempted" }, { number: 46, result: "unattempted" },
  ] });
  expect(await restarted.sendOutcome({ projectId: "second", sendId: input.sendId })).toEqual({ state: "not-seen" });
});

it("uses every page for both pending counts and for browser counts before display limits", async () => {
  const raw = (row: GithubIssue) => ({ ...row, id: `issue-${row.number}`, state: row.state.toUpperCase(),
    author: { login: row.author }, labels: { nodes: row.labels.map((name) => ({ name })), pageInfo: { hasNextPage: false } } });
  const all = Array.from({ length: 102 }, (_, index) => issue(index + 1, {
    title: index === 101 ? "Unlabelled WINNER" : `Issue ${index + 1}`, labels: index === 101 ? [] : ["factory"],
  }));
  const seen: string[][] = [];
  const runner: GhRunner = async (_binary, args) => {
    seen.push(args);
    const page = args.includes("cursor=next") ? 1 : 0;
    const rows = args.includes("label=factory") ? all.filter(({ labels }) => labels.includes("factory")) : all;
    return JSON.stringify({ data: { repository: { issues: {
      nodes: rows.slice(page * 100, page * 100 + 100).map(raw), pageInfo: { hasNextPage: page === 0, endCursor: "next" },
    } } } });
  };
  const service = new IntakeService({ ...deps, github: (_, cwd) => createGithubClient({ repository, cwd, runner, binary: "fake-gh" }) });
  expect(await service.pending(selection)).toMatchObject({ work: true, count: 101, github: expect.arrayContaining([expect.objectContaining({ number: 101 })]) });
  expect(await service.factoryPending(selection)).toMatchObject({ work: true, count: 101 });
  expect(await service.issues({ ...selection, filter: "all", search: "winner", limit: 1 })).toMatchObject({ counts: { all: 102, in: 101, notIn: 1 }, issues: [{ number: 102, state: "not-in-factory" }] });
  expect(seen.filter((args) => args.includes("cursor=next"))).toHaveLength(3);
});

it("treats a project with no configured repository as manual-only without recording a discovery error", async () => {
  await writeFile(join(projectPath, ".conductor", "factory.json"), '{"version":1}');
  const service = new IntakeService(deps);
  expect(await service.factoryPending(selection)).toMatchObject({ work: false, githubError: null });
  expect(await service.status(selection)).toMatchObject({ github: { enabled: false, error: null } });
  expect(await service.add(addInput)).toMatchObject({ ok: true });
  expect(await service.factoryPending(selection)).toMatchObject({ work: true, count: 1, githubError: null });
  expect(await recorded("sweep-ran")).toEqual([]);
  await expect(service.issues(selection)).rejects.toMatchObject({ code: "no-repository" });
});

it("blocks all work when paused, preserves source-off rows, and audits state or GitHub failures distinctly", async () => {
  const service = new IntakeService(deps);
  await state.setPaused("first", true, now);
  expect(await service.add(addInput)).toMatchObject({ ok: true });
  expect(await service.factoryPending(selection)).toMatchObject({ paused: true, work: false, blocked: [{ reason: "paused" }] });
  await state.setPaused("first", false, now);
  await settings({ manual: false });
  const client = deps.github!(repository, projectPath);
  client.listIssues = async () => { throw new GithubError("gh-unauthenticated", "gh not authenticated"); };
  const failing = new IntakeService({ ...deps, github: () => client });
  expect(await failing.pending(selection)).toMatchObject({ work: false, count: 0, githubError: "gh not authenticated", blocked: [{ reason: "source-off" }] });
  await failing.factoryPending(selection);
  expect(await recorded("sweep-ran")).toEqual([expect.objectContaining({ data: expect.objectContaining({ result: "error", reason: "gh-unauthenticated" }) })]);
  await writeFile(join(root, "factory-state.json"), "not valid JSON");
  await expect(failing.factoryPending(selection)).rejects.toMatchObject({ code: "state_unreadable" });
  expect(await recorded("sweep-ran")).toHaveLength(2);
});

it("persists one precheck error per code and UTC hour, including after restart", async () => {
  const before = "2026-12-10T09:59:58.000Z";
  const boundary = "2026-12-10T10:00:00.000Z";
  const client = deps.github!(repository, projectPath);
  let code: "network" | "gh-unauthenticated" = "network";
  client.listIssues = async () => { throw new GithubError(code, "GitHub unavailable"); };
  const makeService = () => new IntakeService({
    ...deps, store: new IntakeStore(storage), github: () => client,
  });
  const service = makeService();
  tick = before;
  expect(await service.pending(selection)).toMatchObject({ work: false, githubError: "GitHub unavailable" });
  tick = "2026-12-10T09:59:59.000Z";
  const restarted = makeService();
  await restarted.factoryPending(selection);
  code = "gh-unauthenticated";
  await restarted.factoryPending(selection);
  tick = boundary;
  code = "network";
  await restarted.factoryPending(selection);
  tick = "2026-12-10T10:00:01.000Z";
  await restarted.factoryPending(selection);

  const persisted = (await new EventLog(storage).list()).events.filter(({ action }) => action === "sweep-ran");
  expect(persisted.map(({ at, data }) => [at, data?.result, data?.reason])).toEqual([
    [boundary, "error", "network"],
    ["2026-12-10T09:59:59.000Z", "error", "gh-unauthenticated"],
    [before, "error", "network"],
  ]);
});

it("keeps a manual-only request ok when the request-added audit append fails, and replays it later", async () => {
  const failing = new IntakeService({ ...deps, writer: { recordOnce: async () => { throw new Error("event log busy"); } } });
  const result = await failing.add(addInput);
  expect(result).toMatchObject({ ok: true });
  const local = await new IntakeService({ ...deps, store: new IntakeStore(storage) }).inspect(await failing.context(selection), { discover: false });
  expect(local.requestAudits).toHaveLength(1);
});

function duplicateFixture() {
  const title = "Export markdown document";
  remote.set(1, issue(1, { title }));
  remote.set(2, issue(2, { title }));
  const comments: string[] = [];
  const client = {
    ...deps.github!(repository, projectPath),
    listComments: async () => comments.map((body, index) => ({ id: index + 1, body, author: "owner", createdAt: now })),
    addComment: vi.fn(async (_number: number, body: string) => { comments.push(body); }),
    closeDuplicate: vi.fn(async (number: number) => { remote.get(number)!.state = "closed"; }),
  };
  const input = { ...selection, target: { repository, label: "factory" }, number: 2, original: 1, decision: "close" as const };
  const open = (readSettings?: IntakeServiceDeps["readSettings"]) =>
    new IntakeService({ ...deps, store: new IntakeStore(storage), github: () => client, readSettings });
  return { input, client, open };
}

it.each(["validation", "patch"])("excludes dismissal and competing close during %s without holding work.lock", async (point) => {
  const { input, client, open } = duplicateFixture();
  const entered = barrier();
  const resume = barrier();
  const hold = async () => { entered.release(); await resume.promise; };
  if (point === "patch") client.closeDuplicate.mockImplementationOnce(async (number) => {
    await hold();
    remote.get(number)!.state = "closed";
  });
  const first = open(async (path) => {
    if (point === "validation" && client.addComment.mock.calls.length) await hold();
    return readFactorySettings(path);
  });
  const closing = first.reviewDuplicate(input);
  await entered.promise;
  try {
    const lock = await acquireWorkLock(storage);
    await lock.release();
    const competing = open();
    await expect(competing.reviewDuplicate({ ...input, decision: "dismiss" })).rejects.toMatchObject({ code: "duplicate-busy" });
    await expect(competing.reviewDuplicate(input)).rejects.toMatchObject({ code: "duplicate-busy" });
    expect(client.closeDuplicate).toHaveBeenCalledTimes(point === "patch" ? 1 : 0);
  } finally { resume.release(); }
  await expect(closing).resolves.toEqual({ ok: true });
  await expect(open().reviewDuplicate(input)).resolves.toEqual({ ok: true });
  await expect(open().reviewDuplicate({ ...input, decision: "dismiss" })).rejects.toMatchObject({ code: "duplicate-stale" });
  expect(client.closeDuplicate).toHaveBeenCalledOnce();
  expect(client.addComment).toHaveBeenCalledOnce();
});

it("fences conflicting originals across projects after an uncertain close and reconciles on refresh", async () => {
  const { input, client, open } = duplicateFixture();
  remote.set(3, issue(3, { title: "Export markdown document" }));
  client.closeDuplicate.mockImplementationOnce(async () => { throw new GithubError("network", "reply lost", true); });
  await expect(open().reviewDuplicate(input)).rejects.toThrow("reply lost");
  await expect(open().reviewDuplicate({ ...input, original: 3 })).rejects.toMatchObject({ code: "duplicate-uncertain" });
  await expect(open().reviewDuplicate({ ...input, projectId: "second", original: 3 })).rejects.toMatchObject({ code: "duplicate-uncertain" });
  expect(client.addComment).toHaveBeenCalledOnce();
  expect(client.closeDuplicate).toHaveBeenCalledOnce();
  expect(await store.duplicateCloseState(repository, 2)).toMatchObject({ original: 1, phase: "dispatching" });
  // While #2 is still open, refresh surfaces the pending original (#1), not a competing candidate.
  const openView = await open().issues({ ...selection, filter: "in" });
  if (Array.isArray(openView)) throw new Error("Expected single project view");
  expect(openView.issues.find((row) => row.number === 2)?.duplicate?.number).toBe(1);
  // Once GitHub reflects the closed state, an open-only refresh reconciles the durable record without another PATCH.
  remote.get(2)!.state = "closed";
  const refreshed = await open().issues({ ...selection, filter: "in" });
  if (Array.isArray(refreshed)) throw new Error("Expected single project view");
  expect(refreshed.issues.some((row) => row.number === 2)).toBe(false);
  expect(await store.duplicateCloseState(repository, 2)).toMatchObject({ original: 1, phase: "closed" });
  expect(await store.listUnresolvedDuplicateCloses(repository)).toEqual([]);
  await expect(open().reviewDuplicate({ ...input, original: 3 })).rejects.toMatchObject({ code: "duplicate-stale" });
  expect(client.closeDuplicate).toHaveBeenCalledOnce();
});

it.each(["before", "after"])("recovers a dead review owner %s PATCH without duplicating effects", async (point) => {
  const { input, client, open } = duplicateFixture();
  const folder = join(storage, "intake-attempts");
  let ownerPath = "";
  let owner = "";
  client.closeDuplicate.mockImplementationOnce(async (number) => {
    const name = (await readdir(folder)).find((name) => name.startsWith("duplicate-claim-"))!;
    ownerPath = join(folder, name);
    owner = await readFile(ownerPath, "utf8");
    if (point === "after") remote.get(number)!.state = "closed";
    throw new GithubError("network", "PATCH reply lost", true);
  });
  await expect(open().reviewDuplicate(input)).rejects.toThrow("PATCH reply lost");
  // Restore the exact on-disk claim a crash leaves behind. Its local token is no longer active.
  await writeFile(ownerPath, owner);
  expect(await store.duplicateState("first", repository, 2, 1)).toBe("dispatching");
  if (point === "after") {
    await expect(open().reviewDuplicate({ ...input, decision: "dismiss" })).rejects.toMatchObject({ code: "duplicate-stale" });
  }
  await expect(open().reviewDuplicate(input)).resolves.toEqual({ ok: true });
  expect(client.addComment).toHaveBeenCalledOnce();
  expect(client.closeDuplicate).toHaveBeenCalledTimes(point === "after" ? 1 : 2);
  expect(await store.duplicateState("first", repository, 2, 1)).toBe("closed");
  expect((await readdir(folder)).some((name) => name.startsWith("duplicate-claim-"))).toBe(false);
});
