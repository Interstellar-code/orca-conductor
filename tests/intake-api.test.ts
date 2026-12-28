import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { conductorStateRoot, dataDir, socketPath } from "../src/shared/paths";
import type { BulkFactoryResult, BulkFactoryReview } from "../src/shared/bulk-factory";
import type { ShimResponse } from "../src/shared/ipc";
import type { InboxReview } from "../src/shared/board-inbox";
import type { IntakeApi } from "../src/shared/views";
import type { OrcaWorker } from "../src/worker/adapter";
import * as workerApi from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { GithubError, type GithubIssue } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps, type SendLabelEvidence } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep } from "../src/worker/intake-sweep";
import activate, { deactivate } from "../src/worker/main";
import { acquireWorkLock, type WorkLock } from "../src/worker/work-lock";
import { WorkItems } from "../src/worker/work-items";

const repository = "acme/app";
const pluginRoot = fileURLToPath(new URL("../src", import.meta.url)).replace(/[\\/]$/, "");
const scope = { projectId: "first" };
const at = "2026-12-10T09:00:00.000Z";
const preset = FLOW_PRESETS[0];
const goesTo = { workstream: preset.id, block: preset.flow.blocks[0].id };
const addInput = { ...scope, attemptId: "frame-add-1", title: "Export Markdown", details: "preserved details", kind: "chore" as const, goesTo, openIssue: true };
type IntakeGithub = ReturnType<NonNullable<IntakeServiceDeps["github"]>>;
type PanelHandler = Parameters<OrcaWorker["panels"]["handle"]>[1];
let home: string;
let root: string;
let namespace: string;
let firstProject: string;
let focusedProject = "first";
let secondProject: string;
let extraProjects: { id: string; path: string; name: string; hostId: string; hidden?: boolean }[];
let allProjects: boolean;
let storedPreferences: Map<string, unknown>;
let calls: Map<string, PanelHandler>;
let post: Mock<OrcaWorker["panels"]["post"]>;
let remote: Map<number, GithubIssue>;
let github: IntakeGithub;
let evidence: ((input: SendLabelEvidence) => Promise<SendLabelEvidence | null>) | undefined;
let held: WorkLock | undefined;

async function settings(path: string, manual = true, githubEnabled = true) {
  await mkdir(join(path, ".conductor", "workstreams"), { recursive: true });
  await writeFile(join(path, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: {
    manual: { enabled: manual }, github: { repository, enabled: githubEnabled }, sweepMinutes: 7,
  } }));
  await writeFile(join(path, ".conductor", "workstreams", `${preset.id}.flow.json`), JSON.stringify(preset.flow));
}

function issue(number: number, patch: Partial<GithubIssue> = {}): GithubIssue {
  return { number, title: `Issue ${number}`, body: "Issue body", state: "open", url: `https://github.com/${repository}/issues/${number}`,
    labels: [], author: "octocat", createdAt: at, ...patch };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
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
            { id: "first", hostId: "local", path: firstProject, name: "First", kind: "git" },
            { id: "second", hostId: "local", path: secondProject, name: "Second", kind: "git" },
            ...extraProjects,
          ] } as T;
          case "settings.get": return { settings: {} } as T;
          case "workspace.readContext": return { workspaceId: focusedProject + "::checkout" } as T;
          case "workspace.list": return { workspaces: [] } as T;
          default: return null as T;
        }
      },
    },
    commands: { register }, hooks: { on: register }, events: { on: register },
    panels: { handle: (name, handler) => { calls.set(name, handler); return { dispose() { calls.delete(name); } }; }, post },
    storage: { get: async (key) => key === "panel.allProjects" ? allProjects : storedPreferences.get(key) ?? null, set: async (key, value) => {
      if (key === "panel.allProjects") allProjects = value === true;
      else storedPreferences.set(key, value);
    } }, settings: { get: async () => null }, log: () => {},
  };
}

let raw: workerApi.Api;
async function start(scheduledIntake?: boolean) {
  calls = new Map();
  const create = vi.spyOn(workerApi, "createApi");
  await activate(host(), { scheduledIntake, intakePorts: { github: () => github, sendEvidence: (input) => evidence ? evidence(input) : Promise.resolve(null) } });
  raw = create.mock.results.at(-1)!.value;
  create.mockRestore();
}

async function call<K extends keyof IntakeApi>(method: K, ...[input]: Parameters<IntakeApi[K]>): Promise<Awaited<ReturnType<IntakeApi[K]>>> {
  // Exercise the underlying CLI intake service without exposing writes to arbitrary panels.
  if (["intakeAdd", "intakeSend", "intakeResume", "intakeAbandon", "intakeSweep"].includes(method)) {
    expect(calls.has(`api.${method}`)).toBe(false);
    return (raw[method] as (input: unknown) => Promise<Awaited<ReturnType<IntakeApi[K]>>>)(input);
  }
  const handler = calls.get(`api.${method}`);
  if (!handler) throw new Error(`Missing registered panel method ${method}`);
  const reply = await handler(JSON.parse(JSON.stringify(input ?? {})), { panel: "inbox" });
  return JSON.parse(JSON.stringify(reply));
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ci-ap-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  root = conductorStateRoot(home);
  namespace = dataDir(pluginRoot, process.platform, home);
  focusedProject = "first";
  extraProjects = [];
  allProjects = false;
  storedPreferences = new Map();
  firstProject = join(home, "first");
  secondProject = join(home, "second");
  await settings(firstProject);
  await settings(secondProject);
  post = vi.fn<OrcaWorker["panels"]["post"]>();
  remote = new Map();
  evidence = undefined;
  held = undefined;
  github = {
    listIssues: async (query) => [...remote.values()].filter((row) => (!query?.state || query.state === "all" || row.state === query.state)
      && (!query?.label || row.labels.includes(query.label))),
    findIssuesByMarkers: async (markers) => new Map(markers.map((marker) => [marker, [...remote.values()].filter((row) => row.body.split("\n").includes(marker))])),
    getIssue: async (number) => remote.get(number) ?? null,
    ensureLabel: async () => {},
    addLabel: async (number, label) => { remote.get(number)!.labels.push(label); },
    createIssue: async (title, body, label) => {
      const row = issue(44, { title, body, labels: [label] });
      remote.set(row.number, row);
      return row;
    },
  };
});
afterEach(async () => {
  await held?.release();
  await deactivate();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(home, { force: true, recursive: true });
});

const dashboard = { panel: { id: "dash", surface: "panel", contributionId: "dashboard" } } as never;
const editor = { panel: { id: "editor", surface: "editor", contributionId: "factory-board" } } as never;

it("stores the Overview tip dismissal in Orca preferences across worker activations", async () => {
  await start();
  const tip = () => calls.get("api.boardOverviewTip")!;
  await expect(tip()({}, editor)).resolves.toBe(false);
  await expect(tip()({ dismissed: true }, dashboard)).rejects.toThrow("only available in the Factory Board");
  await expect(tip()({ dismissed: true }, editor)).resolves.toBe(true);
  await deactivate();
  await start();
  await expect(tip()({}, editor)).resolves.toBe(true);
});

async function readReview() {
  const offset = post.mock.calls.length;
  expect(await calls.get("api.inboxReview")!({}, dashboard)).toBe(true);
  const event = post.mock.calls.slice(offset).find(([name]) => name === "inbox-review");
  expect(event?.[2]).toEqual({ panel: "dash" });
  return event![1] as InboxReview;
}

// Drive both host surfaces for the existing service and journal integration cases.
async function reviewedBoard(input: unknown, context: Parameters<PanelHandler>[1]) {
  const ready = gate();
  post.mockImplementation((name) => { if (name === "inbox-review-changed") ready.open(); });
  const result = Promise.resolve(calls.get("api.boardInbox")!(input, context));
  const pending = await Promise.race([ready.promise.then(() => true), result.then(() => false)]);
  if (pending) {
    const { token, command: { projectId } } = await readReview();
    await Promise.allSettled([calls.get("api.answerInbox")!({ token, projectId, approve: true }, dashboard), result]);
  }
  return result;
}

it("restricts Inbox to the Board, recovers a request after restart, labels issues and runs a real sweep", async () => {
  remote.set(45, issue(45));
  const target = { repository, label: "factory" };
  const identity = { surface: "editor", contributionId: "factory-board" };
  const board = { panel: identity } as never;
  const fields = { title: "Keep filters", details: "", openIssue: false, kind: "feature", goesTo: null };
  const add = { ...scope, action: "add", fields, target: null };
  github.addLabel = vi.fn(async (number, label) => { remote.get(number)!.labels.push(label); });
  await start(true);
  const handler = reviewedBoard;
  for (const panel of [undefined, { surface: "panel", contributionId: "dashboard" },
    { surface: "editor", contributionId: "run-report" }, { surface: "panel", contributionId: "factory-board" }]) {
    await expect(handler({ ...add, panel: identity }, { panel } as never)).rejects.toThrow("only available in the Factory Board");
  }
  for (const input of [{ ...add, allProjects: true }, { ...add, projectId: "" }, { ...add, workspacePath: firstProject }]) {
    await expect(handler(input, board)).rejects.toThrow();
  }
  await expect(handler({ action: "checkAdd", projectId: "missing" }, board)).rejects.toThrow();
  expect(await handler(add, board)).toMatchObject({ state: "committed", request: { title: fields.title } });
  await call("intakeIssues", scope);
  const send = { ...scope, action: "send", target, numbers: [45] };
  expect(await handler(send, board)).toMatchObject({ confirmed: [{ number: 45, result: "labelled" }] });
  await deactivate();
  await start(true);
  const reopened = reviewedBoard;
  expect(await reopened({ ...scope, action: "checkAdd" }, board)).toMatchObject({ state: "committed", request: { title: fields.title } });
  const result = await reopened({ ...scope, action: "checkSend" }, board) as { batchId: string };
  expect(result).toMatchObject({ confirmed: [{ number: 45, result: "labelled" }] });
  await reopened({ ...scope, action: "acknowledgeSend", batchId: result.batchId }, board);
  expect(await reopened({ ...scope, action: "sweep" }, board)).toMatchObject({ ran: true, errors: [] });
  expect(github.addLabel).toHaveBeenCalledOnce();
  expect((await new WorkItems(namespace).all()).map((item) => item.title).sort()).toEqual(["Issue 45", fields.title]);
});

it("reviews current duplicate suggestions without automatically closing issues", async () => {
  remote.set(1, issue(1, { title: "Export markdown document" }));
  remote.set(2, issue(2, { title: "Export Markdown document", labels: ["factory"] }));
  const comments: string[] = [];
  github.listComments = async () => comments.map((body, index) => ({ id: index + 1, body, author: "octocat", createdAt: at }));
  github.addComment = async (_number, body) => { comments.push(body); };
  github.closeDuplicate = async (number) => { remote.get(number)!.state = "closed"; };
  await start();
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const handler = reviewedBoard;
  const target = { repository, label: "factory" };
  const review = (decision: "dismiss" | "close", original = 1) => handler({ action: "reviewDuplicate", ...scope, target, number: 2, original, decision }, board);
  expect(await call("intakeIssues", { ...scope, filter: "in" })).toMatchObject({
    issues: [{ number: 2, duplicate: { number: 1, title: "Export markdown document", score: 100 } }],
  });
  expect(remote.get(2)!.state).toBe("open");
  await expect(review("close", 3)).rejects.toMatchObject({ code: "duplicate-stale" });
  expect(await review("dismiss")).toEqual({ ok: true });
  expect((await call("intakeIssues", scope) as { issues: Array<{ number: number; duplicate?: unknown }> }).issues.find((row) => row.number === 2)?.duplicate).toBeUndefined();
  await expect(review("close")).rejects.toMatchObject({ code: "duplicate-stale" });
  expect(comments).toEqual([]);
});

it("retries a duplicate close without posting another reference comment", async () => {
  remote.set(1, issue(1, { title: "Export markdown document" }));
  remote.set(2, issue(2, { title: "Export markdown document" }));
  const comments: string[] = [];
  github.listComments = async () => comments.map((body, index) => ({ id: index + 1, body, author: "octocat", createdAt: at }));
  const proveUnlocked = async () => {
    const lock = await acquireWorkLock(namespace, { stateRoot: root });
    await lock.release();
  };
  github.addComment = async (_number, body) => { await proveUnlocked(); comments.push(body); };
  let fail = true;
  github.closeDuplicate = async (number) => {
    await proveUnlocked();
    remote.get(number)!.state = "closed";
    if (fail) { fail = false; throw new Error("connection lost"); }
  };
  await start();
  const handler = reviewedBoard;
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const input = { action: "reviewDuplicate", ...scope, target: { repository, label: "factory" }, number: 2, original: 1, decision: "close" };
  await expect(handler(input, board)).rejects.toThrow("connection lost");
  const durable = new IntakeStore(namespace, { stateRoot: root });
  expect(await durable.duplicateCloseState(repository, 2)).toMatchObject({ phase: "dispatching", original: 1 });
  expect((await call("intakeIssues", scope) as { issues: Array<{ number: number }> }).issues.some((row) => row.number === 2)).toBe(false);
  expect(await durable.duplicateCloseState(repository, 2)).toMatchObject({ phase: "closed", original: 1 });
  expect(await handler(input, board)).toEqual({ ok: true });
  expect(comments).toEqual(["Duplicate of #1\n\n<!-- conductor-duplicate:2:1 -->"]);
  expect(remote.get(2)!.state).toBe("closed");
});

it("keeps a failed startup replay fenced until it can recover without blocking another project", async () => {
  const store = new IntakeStore(namespace, { stateRoot: root });
  const chunk = await store.bindSend(scope.projectId, "startup-send", repository, "factory", [44]);
  await store.reserveSend(chunk, 44, false, at, 0);
  evidence = async () => { throw new Error("Send evidence unavailable"); };
  await start();
  await expect(call("intakeAdd", addInput)).rejects.toMatchObject({ code: "intake-recovery-failed" });
  expect(await call("intakeAdd", { ...addInput, projectId: "second", openIssue: false })).toMatchObject({ ok: true });
  evidence = async (input) => input;
  expect(await call("intakeSendOutcome", { ...scope, sendId: chunk.sendId })).toMatchObject({
    state: "incomplete", results: [{ number: 44, result: "uncertain" }],
  });
  expect(await call("intakeAdd", { ...addInput, openIssue: false })).toMatchObject({ ok: true });
  expect(await call("intakeSendOutcome", { ...scope, sendId: chunk.sendId })).toMatchObject({
    state: "committed", results: [{ number: 44, result: "labelled" }],
  });
});

it("keeps outcome, status and pending reads from replaying a damaged startup's intake audits", async () => {
  const store = new IntakeStore(namespace, { stateRoot: root });
  const { projectId } = scope;
  const { attemptId, title, details, kind, goesTo } = addInput;
  const request = await store.bindRequest({ projectId, projectPath: firstProject, projectName: "First" },
    attemptId, { title, details, kind, goesTo, openIssue: false }, null, at);
  await writeFile(join(firstProject, ".conductor", "factory.json"), "{bad");
  await start();
  expect(await call("intakeAddOutcome", { ...scope, attemptId })).toMatchObject({ state: "committed", request: { id: request.id } });
  await settings(firstProject);
  expect(await call("intakeStatus", { allProjects: true })).toHaveLength(2);
  expect(await call("intakePending", scope)).toMatchObject({ work: true });
  const events = new EventLog(namespace, { stateRoot: root });
  expect((await events.list()).events.filter(({ action }) => action === "request-added")).toEqual([]);
  expect(await call("intakeSweep", scope)).toMatchObject({ errors: [] });
  expect((await events.list()).events.filter(({ action }) => action === "request-added")).toHaveLength(1);
});

it("records scheduled and pending operational failures once per hour even when startup settings were damaged", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at));
  try {
    await writeFile(join(firstProject, ".conductor", "factory.json"), "{bad");
    await start(true);
    const events = new EventLog(namespace, { stateRoot: root });
    const errors = async () => (await events.list()).events.filter(({ action, projectId, data }) =>
      action === "sweep-ran" && projectId === scope.projectId && data?.reason === "invalid_json");
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () => expect(await errors()).toHaveLength(1));
    await expect(call("intakePending", scope)).rejects.toMatchObject({ code: "invalid_json" });
    await expect(call("factoryPending", scope)).rejects.toMatchObject({ code: "invalid_json" });
    expect(await errors()).toHaveLength(1);
    expect(await call("intakeSweep", scope)).toMatchObject({ errors: [{ code: "invalid_json" }] });
    expect(await errors()).toHaveLength(2);
  } finally {
    await deactivate();
    vi.useRealTimers();
  }
});

it("waits for an in-flight scheduled sweep write when deactivated", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at));
  const entered = gate();
  const release = gate();
  const original = IntakeStore.prototype.recordSweep;
  const spy = vi.spyOn(IntakeStore.prototype, "recordSweep").mockImplementation(async function (this: IntakeStore, ...args) {
    entered.open();
    await release.promise;
    return original.apply(this, args);
  });
  try {
    await start(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await entered.promise;
    let drained = false;
    const draining = deactivate().then(() => { drained = true; });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(drained).toBe(false);
    release.open();
    await draining;
    expect(drained).toBe(true);
    expect(await new IntakeStore(namespace, { stateRoot: root }).sweepState(scope.projectId)).toMatchObject({ result: "ran" });
  } finally {
    release.open();
    spy.mockRestore();
    await deactivate();
    vi.useRealTimers();
  }
});

it("waits for a lock taken while the stop handlers are still settling", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at));
  const entered = gate();
  const release = gate();
  const spy = vi.spyOn(IntakeStore.prototype, "recordSweep").mockImplementation(async () => {
    entered.open();
    await release.promise;
  });
  let lock: Awaited<ReturnType<typeof acquireWorkLock>> | undefined;
  try {
    await start(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await entered.promise;
    let drained = false;
    const draining = deactivate().then(() => { drained = true; });
    lock = await acquireWorkLock(await mkdtemp(join(home, "late-lock-")));
    release.open();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(drained).toBe(false);
    await lock.release();
    lock = undefined;
    await draining;
  } finally {
    release.open();
    await lock?.release();
    spy.mockRestore();
    await deactivate();
    vi.useRealTimers();
  }
});

it("abandons only the original project's unresolved create and never adopts its late marked issue", async () => {
  await start();
  const create = github.createIssue;
  const entered = gate();
  const respond = gate();
  github.createIssue = vi.fn(async (title, body, label) => {
    const row = await create(title, body, label);
    entered.open();
    await respond.promise;
    throw new GithubError("network", `Lost reply for #${row.number}`, true);
  });
  const adding = call("intakeAdd", addInput);
  await entered.promise;
  const outcomeInput = { ...scope, attemptId: addInput.attemptId };
  const outcome = await call("intakeAddOutcome", outcomeInput);
  if (outcome.state !== "incomplete") throw new Error("Missing incomplete response");
  const input = { ...scope, requestId: outcome.requestId.toLowerCase() };
  try {
    await expect(call("intakeAbandon", { ...input, projectId: "second" })).rejects.toMatchObject({ code: "request-not-found" });
    await expect(call("intakeAbandon", input)).rejects.toMatchObject({ code: "create-active" });
  } finally { respond.open(); }
  expect(await adding).toMatchObject({ ok: false });
  const original = await call("intakeAddOutcome", outcomeInput);
  const terminal = { ...original, state: "abandoned" };
  expect(await call("intakeAbandon", input)).toEqual(terminal);
  await deactivate();
  await start();
  expect(await call("intakeAbandon", input)).toEqual(terminal);
  expect(await call("intakeAddOutcome", outcomeInput)).toEqual(terminal);
  expect(await call("intakeResume", input)).toMatchObject({ ok: false, code: "request-abandoned" });
  expect(await call("intakeAdd", addInput)).toMatchObject({ ok: false, code: "request-abandoned" });
  expect(await call("intakePending", scope)).toMatchObject({ work: false, manual: [], github: [] });
  expect(github.createIssue).toHaveBeenCalledOnce();
});

it("distinguishes not-seen, incomplete and committed across lost panel replies, restart and queue cleanup", async () => {
  await start();
  const outcomeInput = { ...scope, attemptId: addInput.attemptId };
  const loseBeforeDispatch = async () => { throw new Error("panel request was not delivered"); };
  await expect(loseBeforeDispatch()).rejects.toThrow("not delivered");
  expect(await call("intakeAddOutcome", outcomeInput)).toEqual({ state: "not-seen" });
  const create = github.createIssue;
  const entered = gate();
  const respond = gate();
  github.createIssue = vi.fn(async (title, body, label) => {
    await create(title, body, label);
    entered.open();
    await respond.promise;
    throw new GithubError("network", "create response lost", true);
  });
  const discarded = call("intakeAdd", addInput).then(() => { throw new Error("panel reply discarded"); });
  const lost = expect(discarded).rejects.toThrow("panel reply discarded");
  await entered.promise;
  const incomplete = await call("intakeAddOutcome", outcomeInput);
  expect(incomplete.state).toBe("incomplete");
  if (incomplete.state !== "incomplete") throw new Error("Missing incomplete response");
  const resume = { ...scope, requestId: incomplete.requestId };
  await expect(call("intakeAdd", { ...addInput, details: "replacement" })).rejects.toMatchObject({ code: "attempt-conflict" });
  await expect(call("intakeResume", { ...resume, projectId: "second" })).rejects.toMatchObject({ code: "request-not-found" });
  respond.open();
  await lost;
  await deactivate();
  await start();
  expect(await call("intakeAddOutcome", { ...outcomeInput, projectId: "second" })).toEqual({ state: "not-seen" });
  await expect(call("intakeResume", resume).then(() => { throw new Error("committed reply lost"); })).rejects.toThrow("committed reply lost");
  expect(await call("intakeAddOutcome", outcomeInput)).toMatchObject({ state: "committed", request: { id: resume.requestId, goesTo, kind: "chore", issue: { number: 44 } } });

  // Use the explicitly injected preparation port, not the disabled production path.
  const intakeStore = new IntakeStore(namespace, { stateRoot: root });
  const items = new WorkItems(namespace, { stateRoot: root });
  const eventLog = new EventLog(namespace, { stateRoot: root });
  const writer = new FactoryWriter(items, eventLog, () => at);
  const state = new FactoryState(root, namespace);
  const intake = new IntakeService({ store: intakeStore, writer, items, isPaused: (id) => state.isPaused(id),
    resolveProject: async () => ({ ...scope, projectName: "First", projectPath: firstProject }), github: () => github, clock: () => at });
  expect(await new IntakeSweep({ intake, items, writer, receipt: { route: async () => "routed" } }).run(scope)).toMatchObject({ routed: 1, errors: [] });
  expect(await call("intakePending", scope)).toMatchObject({ work: false, manual: [], github: [] });
  expect(await call("intakeAddOutcome", outcomeInput)).toMatchObject({ state: "committed", request: { id: resume.requestId } });
  expect((await items.all())[0]).toMatchObject({ goesTo, details: addInput.details });
  expect(github.createIssue).toHaveBeenCalledTimes(1);
});

it("keeps independent Send outcomes after interrupted transport, and accepts only matching evidence", async () => {
  await start();
  for (const number of [44, 45, 46]) remote.set(number, issue(number));
  const apply = github.addLabel;
  github.addLabel = vi.fn(async (number, label) => {
    await apply(number, label);
    if (number === 45) held = await acquireWorkLock(namespace, { stateRoot: root });
  });
  const sendId = "frame-send-1";
  const input = { ...scope, sendId, numbers: [44, 45, 46] };
  await expect(call("intakeSend", input)).rejects.toMatchObject({ name: "WorkLockBusyError" });
  await held!.release();
  held = undefined;
  remote.get(45)!.state = "closed";
  await deactivate();
  await start();
  expect(await call("intakeSendOutcome", { ...scope, sendId })).toEqual({ state: "incomplete", results: [
    { number: 44, result: "labelled" }, { number: 45, result: "uncertain" }, { number: 46, result: "unattempted" },
  ] });
  expect(await call("intakeSendOutcome", { projectId: "second", sendId })).toEqual({ state: "not-seen" });
  await expect(call("intakeSend", { ...input, numbers: [45] })).rejects.toMatchObject({ code: "send-conflict" });
  expect(await call("intakePending", scope)).toMatchObject({ blocked: [expect.objectContaining({ reason: "uncertain-send" })] });
  evidence = async (input) => ({ ...input, operationId: "not-the-Send" });
  await call("intakeSweep", scope);
  expect(await call("intakeSendOutcome", { ...scope, sendId })).toMatchObject({ state: "incomplete", results: expect.arrayContaining([{ number: 45, result: "uncertain" }]) });
  evidence = async (input) => input;
  await call("intakeSweep", scope);
  expect(await call("intakeSendOutcome", { ...scope, sendId })).toMatchObject({ state: "incomplete", results: expect.arrayContaining([{ number: 45, result: "labelled" }]) });
  expect(github.addLabel).toHaveBeenCalledTimes(2);
  const audit = (await new EventLog(namespace, { stateRoot: root }).list()).events.filter((event) => event.action === "labeled");
  expect(audit.map(({ actor, text }) => [actor, text])).toEqual([["user", "#45 labeled factory"], ["user", "#44 labeled factory"]]);
});

it("reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state", async () => {
  // Keep the independent 03:00 local retention pass out of the directory comparison.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 1) });
  await settings(firstProject, false, true);
  await settings(secondProject, true, false);
  await start();
  const before = await readdir(namespace);
  expect(await call("intakeStatus", { allProjects: true })).toEqual([
    expect.objectContaining({ projectId: "first", manual: { enabled: false }, github: { enabled: true, readiness: "unknown", error: null } }),
    expect.objectContaining({ projectId: "second", manual: { enabled: true }, github: { enabled: false, readiness: "unknown", error: null } }),
  ]);
  expect(await call("intakePending", { allProjects: true })).toMatchObject({ count: 0 });
  expect(await call("intakeStatus", scope)).toMatchObject({ github: { readiness: "ready" }, sweepResult: null });
  await expect(call("intakeAdd", { ...addInput, title: " " })).rejects.toThrow();
  await expect(call("intakePending", { projectPath: firstProject } as never)).rejects.toThrow();
  expect(await readdir(namespace)).toEqual(before);
  github.listIssues = async () => { throw new GithubError("gh-unauthenticated", "gh not authenticated"); };
  await expect(call("intakeIssues", scope)).rejects.toMatchObject({ code: "gh-unauthenticated" });
  expect(await call("intakeStatus", scope)).toMatchObject({ github: { enabled: true, readiness: "failed", error: { code: "gh-unauthenticated" } } });
  const state = new FactoryState(root, namespace);
  await state.setPaused(scope.projectId, true, at);
  expect(await call("intakeAdd", { ...addInput, openIssue: false })).toMatchObject({ ok: true });
  expect(await call("intakeSweep", scope)).toMatchObject({ skipped: "paused", claimed: [], errors: [] });
  expect(await call("intakeStatus", scope)).toMatchObject({ paused: true, pausedReason: "paused", sweepResult: "skipped", sweepReason: "paused", sweepMinutes: 7, lastSweepAt: expect.any(String), nextSweepAt: expect.any(String) });
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith("changed", { runs: [] }), { timeout: 1_500 });
});

it("returns an invalid pre-bind Add to the draft without admitting a delayed discard", async () => {
  await start();
  const handler = reviewedBoard;
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const fields = { title: "Keep filters", details: "", openIssue: false, kind: "feature", goesTo: { workstream: "missing", block: "missing" } };
  const failed = await handler({ ...scope, action: "add", fields, target: null }, board) as { attemptId: string };
  expect(failed).toMatchObject({ state: "not-seen", attemptId: expect.any(String) });
  const discard = { ...scope, action: "discardAdd", attemptId: failed.attemptId };
  await expect(handler(discard, { panel: { surface: "panel", contributionId: "dashboard" } } as never)).rejects.toThrow("Factory Board");
  await handler(discard, board);
  const fixed = { ...fields, goesTo: null };
  expect(await handler({ ...scope, action: "add", fields: fixed, target: null }, board)).toMatchObject({ state: "committed" });
  await expect(handler(discard, board)).rejects.toThrow();
  expect(await handler({ ...scope, action: "checkAdd" }, board)).toMatchObject({ state: "committed" });
});

it("sets aside an uncertain batch after restart, allowing other issues without repeating the label", async () => {
  remote.set(45, issue(45));
  remote.set(46, issue(46));
  const labels: number[] = [];
  github.addLabel = async (number) => {
    labels.push(number);
    if (number === 45) throw new GithubError("network", "reply lost", true);
  };
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const run = (action: string, extra = {}) => reviewedBoard({ ...scope, action, ...extra }, board);
  const send = (number: number) => run("send", { target: { repository, label: "factory" }, numbers: [number] });
  await start();
  await call("intakeIssues", scope);
  expect(await send(45)).toMatchObject({ unresolved: [45] });
  await deactivate();
  await start();
  const summary = await run("checkSend") as { batchId: string };
  expect(summary).toMatchObject({ unresolved: [45] });
  await expect(run("acknowledgeSend", { batchId: summary.batchId })).rejects.toThrow();
  await run("setAsideSend", { batchId: summary.batchId });
  await call("intakeIssues", scope);
  const safe = await send(46) as { batchId: string };
  expect(safe).toMatchObject({ confirmed: [{ number: 46, result: "labelled" }] });
  await run("acknowledgeSend", { batchId: safe.batchId });
  expect(await send(45)).toMatchObject({ unresolved: [45] });
  expect(labels).toEqual([45, 46]);
});

it.each(["rejected", "lost", "stale"])("recovers a %s duplicate comment without blindly posting or closing", async (failure) => {
  remote.set(1, issue(1, { title: "Export markdown document" }));
  remote.set(2, issue(2, { title: "Export markdown document" }));
  github.listComments = async () => [];
  github.closeDuplicate = vi.fn(async () => {});
  github.addComment = vi.fn(async () => {
    if (failure === "rejected") throw new GithubError("rejected", "forbidden");
    if (failure === "lost") throw new GithubError("network", "connection lost", true);
    remote.get(2)!.title = "Something else";
  });
  await start();
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const review = (decision: string) => reviewedBoard({ action: "reviewDuplicate", ...scope,
    target: { repository, label: "factory" }, number: 2, original: 1, decision }, board);
  await expect(review("close")).rejects.toThrow();
  if (failure === "lost") await expect(review("close")).rejects.toMatchObject({ code: "duplicate-uncertain" });
  expect(await review("dismiss")).toEqual({ ok: true });
  expect(github.addComment).toHaveBeenCalledOnce();
  expect(github.closeDuplicate).not.toHaveBeenCalled();
});

async function proposeRequest(signal?: AbortSignal) {
  const ready = gate();
  post.mockImplementation((name) => { if (name === "inbox-review-changed") ready.open(); });
  const fields = { title: "Keep filters", details: "Original text", kind: "feature", openIssue: false, goesTo: null };
  const input = { ...scope, action: "add", fields, target: null };
  const result = Promise.resolve(calls.get("api.boardInbox")!(input, { panel: { id: "board", surface: "editor", contributionId: "factory-board" }, signal } as never));
  const settled = result.then((value) => ({ value }), (error) => ({ error }));
  await ready.promise;
  const review = await readReview();
  return { input, settled, review, decision: { ...scope, token: review.token, approve: true } };
}

it("only executes the exact proposal once from the addressed dashboard, even for simultaneous confirmations", async () => {
  await start();
  const { input, settled, review, decision } = await proposeRequest();
  const answer = calls.get("api.answerInbox")!;
  expect(review.command).toEqual(input);
  input.fields.title = "Edited after submit";
  if (review.command.action === "add") review.command.fields.details = "Edited after review";
  expect(await calls.get("api.boardInbox")!({ ...scope, action: "checkAdd" }, editor)).toBeNull();
  expect(post.mock.calls.filter(([name]) => name === "inbox-review-changed").every(([, payload]) => payload === null)).toBe(true);
  await expect(calls.get("api.inboxReview")!({}, editor)).rejects.toThrow("sidebar");
  for (const context of [editor, {}, { panel: { id: "other", surface: "panel", contributionId: "dashboard" } }]) {
    await expect(answer(decision, context as never)).rejects.toThrow();
  }
  for (const patch of [{ projectId: "second" }, { token: crypto.randomUUID() }, { panel: dashboard }, { command: input }]) {
    await expect(answer({ ...decision, ...patch }, dashboard)).rejects.toThrow();
  }
  const both = await Promise.allSettled([answer(decision, dashboard), answer(decision, dashboard)]);
  expect(both.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(await settled).toMatchObject({ value: { state: "committed", request: { title: "Keep filters" } } });
  await expect(answer(decision, dashboard)).rejects.toThrow("expired");
  const saved = await new IntakeStore(namespace, { stateRoot: root }).snapshot("first");
  expect(saved.requests).toMatchObject([{ title: "Keep filters", details: "Original text" }]);
});

it.each(["decline", "project", "root", "settings", "expiry", "disconnect", "restart"])("fails closed on %s and never replays the review", async (reason) => {
  await start();
  const controller = new AbortController();
  const { settled, decision } = await proposeRequest(controller.signal);
  if (reason === "project") focusedProject = "second";
  if (reason === "root") firstProject = secondProject;
  if (reason === "settings") await settings(firstProject, false);
  if (reason === "disconnect") controller.abort();
  if (reason === "restart") { await deactivate(); await start(); }
  const clock = reason === "expiry" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000) : undefined;
  try {
    const answer = calls.get("api.answerInbox")!;
    if (reason === "decline") await answer({ ...decision, approve: false }, dashboard);
    else await expect(answer(decision, dashboard)).rejects.toThrow();
    expect(await settled).toHaveProperty("error");
    await expect(answer(decision, dashboard)).rejects.toThrow();
    expect((await new IntakeStore(namespace, { stateRoot: root }).snapshot("first")).requests).toEqual([]);
  } finally { clock?.mockRestore(); }
});

async function proposeBulk(action: "pause" | "resume" = "pause", signal?: AbortSignal, projectId?: string) {
  const postReview = gate();
  post.mockImplementation((name) => {
    if (name === "bulk-factory-review-changed") postReview.open();
  });
  const result = calls.get("api.proposeBulkFactory")!({ action, ...(projectId && { projectId }) }, {
    panel: { id: "editor", surface: "editor", contributionId: "factory-board" }, signal,
  } as never) as Promise<BulkFactoryResult | null>;
  const settled = result.then((value) => ({ value }), (error) => ({ error }));
  await postReview.promise;
  await vi.waitFor(async () => expect(await calls.get("api.bulkFactoryReview")!({}, dashboard)).toBe(true));
  const delivered = post.mock.calls.findLast(([name]) => name === "bulk-factory-review");
  expect(delivered?.[2]).toEqual({ panel: "dash" });
  const review = delivered![1] as BulkFactoryReview;
  return { settled, review, decision: { token: review.token, approve: true } };
}

async function thirdProject() {
  const path = join(home, "third");
  await settings(path);
  extraProjects.push({ id: "third", path, name: "Third", hostId: "local" });
  return path;
}

it("binds the exact local catalog to one dashboard token, not a Board request, socket or CLI caller", async () => {
  allProjects = true;
  extraProjects = [{ id: "remote", name: "Remote", hostId: "remote", path: secondProject },
    { id: "hidden", name: "Hidden", hidden: true, hostId: "local", path: secondProject }];
  await start();
  const pause = vi.spyOn(raw, "pause");
  const handle = (name: string) => calls.get(`api.${name}`)!;
  await expect(handle("pause")({ projectId: "first" }, editor)).rejects.toThrow("not available in the Factory Board");
  await expect(handle("resume")({ projectId: "first" }, editor)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
  for (const context of [dashboard, {}, { panel: { id: "other", surface: "editor", contributionId: "run-report" } },
    { panel: { id: "other", surface: "panel", contributionId: "factory-board" } }]) {
    await expect(handle("proposeBulkFactory")({ action: "pause", panel: editor }, context as never)).rejects.toThrow("only available in the Factory Board");
  }
  await expect(handle("proposeBulkFactory")({ action: "pause", projectIds: ["second"] }, editor)).rejects.toThrow();
  for (const context of [editor, {}, { panel: { id: "dash", surface: "panel", contributionId: "other" } }]) {
    expect(() => handle("bulkFactoryReview")({}, context as never)).toThrow("sidebar");
  }

  const path = socketPath(pluginRoot, process.platform, home);
  // Neither the agent socket nor its public CLI dispatch can reach these frame handlers.
  for (const command of ["proposeBulkFactory", "bulkFactoryReview", "answerBulkFactory"]) {
    const reply = await new Promise<ShimResponse>((resolve, reject) => {
      const socket = connect(path, () => socket.write(`${JSON.stringify({ command, input: { action: "pause", panel: editor },
        terminalId: null, workspaceId: null, userDataPath: null, cwd: home })}\n`));
      let text = "";
      socket.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; });
      socket.on("error", reject).on("end", () => { resolve(JSON.parse(text)); });
    });
    expect(reply.isError).toBe(true);
    await expect(promisify(execFile)(process.execPath, ["dist/orca-conductor.cjs", "--socket", path, "--json", command],
      { timeout: 2_500 })).rejects.toHaveProperty("code", 1);
  }

  const { settled, review, decision } = await proposeBulk();
  expect(pause).not.toHaveBeenCalled();
  expect(review.projects).toEqual([
    { projectId: "first", name: "First", root: await realpath(firstProject), paused: false },
    { projectId: "second", name: "Second", root: await realpath(secondProject), paused: false },
  ]);
  expect(post.mock.calls.filter(([name]) => name === "bulk-factory-review-changed").every(([, payload, target]) => payload === null && target === undefined)).toBe(true);
  await expect(handle("proposeBulkFactory")({ action: "pause" }, editor)).rejects.toThrow("already in progress");
  const other = { panel: { id: "other", surface: "panel", contributionId: "dashboard" } } as never;
  expect(handle("bulkFactoryReview")({}, other)).toBe(true);
  expect(post.mock.calls.at(-1)?.[2]).toEqual({ panel: "other" });
  expect(post.mock.calls.at(-1)?.[1]).not.toMatchObject({ token: decision.token });
  for (const context of [other, editor, {}]) await expect(handle("answerBulkFactory")(decision, context as never)).rejects.toThrow();
  await expect(handle("answerBulkFactory")({ ...decision, projects: ["second"] }, dashboard)).rejects.toThrow();
  expect(pause).not.toHaveBeenCalled();

  const both = await Promise.allSettled([handle("answerBulkFactory")(decision, dashboard), handle("answerBulkFactory")(decision, dashboard)]);
  expect(both.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect(await settled).toMatchObject({ value: { matchingCatalog: true, projects: [
    { projectId: "first", paused: true, readError: null, writeError: null },
    { projectId: "second", paused: true, readError: null, writeError: null },
  ] } });
  expect(pause.mock.calls.map(([selector, via]) => [selector, via])).toEqual([[{ projectId: "first" }, "panel"], [{ projectId: "second" }, "panel"]]);
  await expect(handle("answerBulkFactory")(decision, dashboard)).rejects.toThrow("expired or changed");
});

it("reviews exactly one factory, then resumes it in All projects without touching the other factories", async () => {
  await start();
  const state = new FactoryState(root, namespace);
  const answer = calls.get("api.answerBulkFactory")!;
  const pause = await proposeBulk("pause", undefined, "first");
  expect(pause.review).toMatchObject({ projectId: "first", action: "pause", projects: [{ projectId: "first", paused: false }] });
  expect(await state.isPaused("first")).toMatchObject({ paused: false });
  await answer(pause.decision, dashboard);
  expect(await pause.settled).toMatchObject({ value: { matchingCatalog: true, projects: [{ projectId: "first", paused: true }] } });
  await expect(answer(pause.decision, dashboard)).rejects.toThrow("expired or changed");

  const resume = await proposeBulk("resume", undefined, "first");
  focusedProject = "second";
  allProjects = true;
  await thirdProject(); // A single-project review doesn't depend on unrelated catalog entries.
  await answer(resume.decision, dashboard);
  expect(await resume.settled).toMatchObject({ value: { matchingCatalog: true, projects: [{ projectId: "first", paused: false }] } });
  for (const id of ["second", "third"]) expect(await state.isPaused(id)).toMatchObject({ paused: false });
});

it.each(["decline", "expiry", "state changed", "wrong project focused"])("does not apply a single-project pause after %s", async (reason) => {
  await start();
  const { settled, decision } = await proposeBulk("pause", undefined, "first");
  const state = new FactoryState(root, namespace);
  if (reason === "state changed") {
    await state.setPaused("first", true, at);
    await state.setPaused("first", false, at);
  }
  if (reason === "wrong project focused") focusedProject = "second";
  const clock = reason === "expiry" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000) : undefined;
  try {
    const answer = calls.get("api.answerBulkFactory")!;
    if (reason === "decline") {
      await expect(answer({ ...decision, approve: false }, dashboard)).resolves.toBeNull();
      expect(await settled).toEqual({ value: null });
    } else {
      const expected = reason === "expiry" ? "review expired" : reason === "state changed" ? "state changed" : "Focus the reviewed project";
      await expect(answer(decision, dashboard)).rejects.toThrow(expected);
      expect(await settled).toMatchObject({ error: { message: expect.stringContaining(expected) } });
    }
    await expect(answer(decision, dashboard)).rejects.toThrow("expired or changed");
    for (const id of ["first", "second"]) expect(await state.isPaused(id)).toMatchObject({ paused: false });
  } finally { clock?.mockRestore(); }
});

it.each(["decline", "expiry", "disconnect", "restart", "catalog", "root", "scope round trip", "pause generation"])(
  "discards a bulk review after %s without applying its proposal", async (reason) => {
    allProjects = true;
    await start();
    const state = new FactoryState(root, namespace);
    const resume = reason === "pause generation";
    if (resume) for (const projectId of ["first", "second"]) await state.setPaused(projectId, true, at);
    const abort = new AbortController();
    const { settled, decision } = await proposeBulk(resume ? "resume" : "pause", abort.signal);
    if (reason === "disconnect") abort.abort();
    if (reason === "restart") { await deactivate(); await start(); }
    if (reason === "catalog") await thirdProject();
    if (reason === "root") {
      firstProject = join(home, "moved");
      await mkdir(firstProject);
    }
    if (reason === "scope round trip") {
      await calls.get("api.panelScope")!({ allProjects: false }, editor);
      await calls.get("api.panelScope")!({ allProjects: true }, editor);
    }
    if (resume) {
      await state.setPaused("second", false, at);
      await state.setPaused("second", true, at);
    }
    const now = reason === "expiry" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000) : undefined;
    try {
      const answer = calls.get("api.answerBulkFactory")!;
      if (reason === "decline") {
        await expect(answer({ ...decision, approve: false }, dashboard)).resolves.toBeNull();
        expect(await settled).toEqual({ value: null });
      } else {
        await expect(answer(decision, dashboard)).rejects.toThrow();
        expect(await settled).toHaveProperty("error");
      }
      await expect(answer(decision, dashboard)).rejects.toThrow();
      for (const projectId of ["first", "second", ...(reason === "catalog" ? ["third"] : [])]) {
        expect(await state.isPaused(projectId)).toMatchObject({ ok: true, paused: resume });
      }
    } finally { now?.mockRestore(); }
  },
);

it("refuses ambiguous targets and unreadable factory state without delivering a decision", async () => {
  allProjects = true;
  await start();
  const propose = calls.get("api.proposeBulkFactory")!;
  const read = calls.get("api.bulkFactoryReview")!;
  extraProjects.push({ id: "first", name: "Duplicate", path: firstProject, hostId: "remote" });
  await expect(propose({ action: "pause" }, editor)).rejects.toThrow("ambiguous");
  extraProjects.length = 0;
  await writeFile(join(root, "factory-state.json"), "{unreadable");
  await expect(propose({ action: "pause" }, editor)).rejects.toThrow("unreadable");
  expect(read({}, dashboard)).toBe(false);
  expect(post.mock.calls.some(([name]) => name === "bulk-factory-review")).toBe(false);
});

it("continues after an early refusal and a late lost acknowledgement, and reads all projects once", async () => {
  allProjects = true;
  await thirdProject();
  await start();
  const write = raw.pause;
  const pause = vi.spyOn(raw, "pause").mockImplementation(async (...args) => {
    if (args[0]?.projectId === "first") return { ok: false, error: { code: "state_unreadable", path: "", message: "Writes refused." } };
    const result = await write(...args);
    if (args[0]?.projectId === "third") throw new Error("Acknowledgement lost.");
    return result;
  });
  const read = raw.factoryStatus;
  const status = vi.spyOn(raw, "factoryStatus").mockImplementation(async (selector) => {
    if (selector?.projectId === "second") throw new Error("Status unavailable.");
    return read(selector);
  });
  const { settled, decision } = await proposeBulk();
  await calls.get("api.answerBulkFactory")!(decision, dashboard);
  expect(await settled).toMatchObject({ value: { matchingCatalog: true, projects: [
    { name: "First", paused: false, writeError: "Writes refused.", readError: expect.any(String) },
    { name: "Second", paused: null, writeError: null, readError: "Status unavailable." },
    { name: "Third", paused: true, writeError: "Acknowledgement lost.", readError: null },
  ] } });
  expect(pause.mock.calls.map(([input]) => input?.projectId)).toEqual(["first", "second", "third"]);
  expect(status.mock.calls.map(([input]) => input?.projectId)).toEqual(["first", "second", "third"]);
});

it("checks each project under the admission lock and never retargets a mid-batch state change", async () => {
  allProjects = true;
  await thirdProject();
  await start();
  const state = new FactoryState(root, namespace);
  const write = raw.pause;
  const pause = vi.spyOn(raw, "pause").mockImplementation(async (...args) => {
    if (args[0]?.projectId === "second") {
      // Running → paused → running has identical visible state but a different generation.
      await state.setPaused("second", true, at);
      await state.setPaused("second", false, at);
    }
    return write(...args);
  });
  const { settled, decision } = await proposeBulk();
  await calls.get("api.answerBulkFactory")!(decision, dashboard);
  expect(await settled).toMatchObject({ value: { matchingCatalog: true, projects: [
    { name: "First", paused: true, writeError: null },
    { name: "Second", paused: false, writeError: "The project or its factory state changed after review." },
    { name: "Third", paused: true, writeError: null },
  ] } });
  expect(pause.mock.calls.map(([input]) => input?.projectId)).toEqual(["first", "second", "third"]);
});

it("resumes through the existing generation-bound engine and does not replay an interrupted resume", async () => {
  allProjects = true;
  await start();
  const state = new FactoryState(root, namespace);
  for (const projectId of ["first", "second"]) await state.setPaused(projectId, true, at);
  const finish = vi.spyOn(FactoryState.prototype, "finishResume").mockRejectedValueOnce(new Error("Resume interrupted before clearance."));
  try {
    const { settled, decision } = await proposeBulk("resume");
    await calls.get("api.answerBulkFactory")!(decision, dashboard);
    expect(await settled).toMatchObject({ value: { projects: [
      { name: "First", paused: true, writeError: "Resume interrupted before clearance." },
      { name: "Second", paused: false, writeError: null, readError: null },
    ] } });
    const first = await state.isPaused("first");
    expect(first).toMatchObject({ ok: true, paused: true, resume: { operationId: expect.stringMatching(/^factory-resume:/) } });
    await expect(calls.get("api.answerBulkFactory")!(decision, dashboard)).rejects.toThrow("expired or changed");
    expect(finish.mock.calls.map(([projectId]) => projectId)).toEqual(["first", "second"]);
    if (!first.ok || !first.resume) throw new Error("Expected the interrupted resume to remain recoverable.");
    expect(await state.finishResume("first", first.resume.operationId, at)).toMatchObject({ ok: true, changed: true });
    expect(await state.finishResume("first", first.resume.operationId, at)).toMatchObject({ ok: true, changed: false });
  } finally { finish.mockRestore(); }
});

it("binds a reviewed sweep to the reviewed settings revision and stops if settings change during discovery", async () => {
  remote.set(44, issue(44, { labels: ["factory"] }));
  const list = github.listIssues;
  github.listIssues = async (query) => {
    const rows = await list(query);
    await settings(firstProject, false, true);
    return rows;
  };
  await start();
  const ready = gate();
  post.mockImplementation((name) => { if (name === "inbox-review-changed") ready.open(); });
  const result = Promise.resolve(calls.get("api.boardInbox")!({ ...scope, action: "sweep" }, editor));
  const settled = result.then((value) => ({ value }), (error) => ({ error }));
  await ready.promise;
  const review = await readReview();
  await expect(calls.get("api.answerInbox")!({ ...scope, token: review.token, approve: true }, dashboard))
    .rejects.toMatchObject({ code: "stale-target" });
  expect(await settled).toMatchObject({ error: { code: "stale-target" } });
  expect(await new WorkItems(namespace).all()).toEqual([]);
  expect(await new IntakeStore(namespace, { stateRoot: root }).listClaims("first")).toEqual([]);
});

it("fences a conflicting project review on the same repository after an uncertain duplicate close", async () => {
  remote.set(1, issue(1, { title: "Export markdown document" }));
  remote.set(2, issue(2, { title: "Export markdown document" }));
  remote.set(3, issue(3, { title: "Export markdown document" }));
  const comments: string[] = [];
  github.listComments = async () => comments.map((body, index) => ({ id: index + 1, body, author: "octocat", createdAt: at }));
  github.addComment = vi.fn(async (_number, body) => { comments.push(body); });
  github.closeDuplicate = vi.fn(async () => { throw new GithubError("network", "connection lost", true); });
  await start();
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const target = { repository, label: "factory" };
  await expect(reviewedBoard({ action: "reviewDuplicate", ...scope, target, number: 2, original: 1, decision: "close" }, board))
    .rejects.toThrow("connection lost");
  focusedProject = "second";
  await expect(reviewedBoard({ action: "reviewDuplicate", projectId: "second", target, number: 2, original: 3, decision: "close" }, board))
    .rejects.toMatchObject({ code: "duplicate-uncertain" });
  expect(github.addComment).toHaveBeenCalledOnce();
  expect(github.closeDuplicate).toHaveBeenCalledOnce();
});
