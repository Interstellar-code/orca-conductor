// F6 owns the paused-sweep skip and the `intake pending` exit code. This suite proves both against F9's
// `startAllowed` and F5.6's per-project pause state: a paused factory claims nothing, its precheck exits
// non-zero so the automation does not run an agent, and the first sweep after Resume takes the waiting work.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { Api } from "../src/worker/api";
import { handleClient } from "../src/worker/client";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { startAllowed } from "../src/worker/gates-settings";
import type { GithubIssue } from "../src/worker/github";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep, type IntakeReceiptPort } from "../src/worker/intake-sweep";
import { WorkItems } from "../src/worker/work-items";

const now = "2026-12-10T09:00:00.000Z";
const later = "2026-12-10T09:30:00.000Z";
const repository = "acme/app";
const projectId = "one";
const scope = { projectId };
const target = { workstream: "docs", block: "tri" };
const manual = { projectId, attemptId: "add", title: "Manual request", details: "Manual details", kind: "chore" as const, goesTo: target };

let root: string;
let projectPath: string;
let worker: string;
let settingsPath: string;
let state: FactoryState;
let store: IntakeStore;
let items: WorkItems;
let writer: FactoryWriter;
let deps: IntakeServiceDeps;
let remote: Map<number, GithubIssue>;
let route: Mock<IntakeReceiptPort["route"]>;

function issue(number: number): GithubIssue {
  return { number, title: `GitHub ${number}`, body: `Body ${number}`, state: "open", url: `https://github.com/${repository}/issues/${number}`,
    labels: ["factory", "bug"], author: "octocat", createdAt: now };
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-intake-pause-"));
  projectPath = join(root, "project");
  worker = join(root, "worker");
  await mkdir(join(projectPath, ".conductor"), { recursive: true });
  settingsPath = join(projectPath, ".conductor", "factory.json");
  await writeFile(settingsPath, JSON.stringify({ version: 1, intake: {
    manual: { enabled: true }, github: { enabled: true, repository },
  } }));
  state = new FactoryState(root, worker);
  store = new IntakeStore(worker);
  items = new WorkItems(worker);
  writer = new FactoryWriter(items, new EventLog(worker), () => now);
  remote = new Map();
  route = vi.fn<IntakeReceiptPort["route"]>(async () => "routed");
  deps = {
    store, writer, items, clock: () => now,
    resolveProject: async () => ({ projectId, projectPath, projectName: "Acme" }),
    isPaused: (id) => state.isPaused(id),
    github: () => ({
      listIssues: async () => [...remote.values()].filter((row) => row.state === "open"),
      findIssuesByMarker: async (marker) => [...remote.values()].filter((row) => row.body.split("\n").includes(marker)),
      getIssue: async (number) => remote.get(number) ?? null,
      ensureLabel: async () => {},
      addLabel: async () => {},
      createIssue: async () => { throw new Error("No issue is created by a sweep."); },
    }),
  };
});

afterEach(async () => { await rm(root, { force: true, recursive: true }); });

/** The real CLI handler over the real intake service, so the exit code and the text are F6's own. */
async function cli(intake: IntakeService, ...args: string[]) {
  const api = {
    intakePending: async (selector: Parameters<IntakeService["pending"]>[0]) => intake.pending(selector),
    factoryPending: async (selector: Parameters<IntakeService["factoryPending"]>[0]) => intake.factoryPending(selector),
    intakeSweep: async (selector: Parameters<IntakeService["pending"]>[0]) => new IntakeSweep({ intake, items, writer, receipt: { route } }).run(selector),
  } as unknown as Api;
  return handleClient({
    command: args[0]!, input: { args: args.slice(1) }, terminalId: null, workspaceId: null,
    userDataPath: null, cwd: projectPath, client: true,
  }, { api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] });
}


it("claims nothing while the factory is paused, exits the precheck non-zero, and takes the work on the first sweep after Resume", async () => {
  const intake = new IntakeService(deps);
  await intake.add(manual);
  remote.set(44, issue(44));
  const sweep = () => new IntakeSweep({ intake, items, writer, receipt: { route } }).run(scope);

  // A labelled issue and a manual request are waiting before the pause.
  expect(await intake.pending(scope)).toMatchObject({ work: true, count: 2, paused: false });

  expect(await state.setPaused(projectId, true, now)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed(state, projectId, now)).toBe(false);

  const paused = await sweep();
  expect(paused).toMatchObject({ ran: false, skipped: "paused", claimed: [], errors: [] });
  expect(route).not.toHaveBeenCalled();
  expect(await store.listClaims(projectId)).toEqual([]);
  expect(await items.all()).toEqual([]);

  const precheck = await cli(intake, "intake", "pending");
  expect(precheck.exitCode).toBe(4);
  expect(precheck.isError).toBe(false);
  expect(precheck.text).toContain("The factory is paused, so the sweep waits.");

  const pausedSweep = await cli(intake, "intake", "sweep");
  expect(pausedSweep.exitCode).toBe(4);
  expect(pausedSweep.text).toContain("The factory is paused, so the sweep waits.");

  // A pending Resume keeps the fence closed: the sweep still waits.
  expect(await state.beginResume(projectId, "resume-1", later)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed(state, projectId, later)).toBe(false);
  expect(await sweep()).toMatchObject({ ran: false, skipped: "paused", claimed: [], errors: [] });
  expect(await items.all()).toEqual([]);

  expect(await state.finishResume(projectId, "resume-1", later)).toMatchObject({ ok: true, changed: true });
  expect(await startAllowed(state, projectId, later)).toBe(true);

  const resumed = await sweep();
  expect(resumed).toMatchObject({ ran: true, skipped: null, claimed: expect.arrayContaining([
    expect.objectContaining({ issue: expect.objectContaining({ number: 44 }) }),
    expect.objectContaining({ title: "Manual request" }),
  ]), errors: [] });
  expect(resumed.claimed).toHaveLength(2);
  expect(resumed.routed).toBe(2);
  expect(await items.all()).toHaveLength(2);
  expect(await store.listClaims(projectId)).toEqual([]);
});
