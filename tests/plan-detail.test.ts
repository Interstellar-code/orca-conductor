import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addTasks, createRun, endRun, type PlanProvenance } from "../src/shared/collab";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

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
const now = "2026-12-09T12:00:00Z";
const data = { id: "R00000001", leadAgentId: "lead1", workspaceId: "w", mode: "team" as const, title: "Build", now };
const plan: PlanProvenance = {
  template: "conductor-plan v1", path: "docs/plans/build.md", digest: `sha256:${"a".repeat(64)}`, phase: 2, phases: 3,
  source: "start-plan", labels: [7], entry: "HEAD~1", review: "required-passed",
};
let root: string;
let store: Store;
let api: Api;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-plan-detail-"));
  store = new Store(root);
  api = createApi({ adapter: new OrcaAdapter(worker), store, workItems: new WorkItems(root), eventLog: new EventLog(root), intake, settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("plan data in run detail only", () => {
  it("includes the active template plan and its accumulated signals, not in RunView", async () => {
    await store.create(createRun({ ...data, plan }));
    const run = await store.mutate(data.id, (current) => addTasks(current, [{ title: "Seed task" }], "lead", now).run);
    expect(await api.runDetail({ runId: run.id })).toMatchObject({ archived: false, plan, signals: { seeded: 1, sentBack: 0 } });
    const views = await api.leadRuns({ terminalId: data.leadAgentId });
    expect(views[0]).not.toHaveProperty("plan");
    expect(views[0]).not.toHaveProperty("signals");
  });

  it("preserves null for both fields when an archived run never recorded them", async () => {
    const closed = endRun(createRun(data), { endReason: "lead-closed", now });
    await writeFile(join(root, "archive", `${closed.id}.json`), JSON.stringify(closed));
    expect(await api.runDetail({ runId: closed.id })).toMatchObject({ archived: true, plan: null, signals: null });
  });

  it("distinguishes a new non-template run's recorded zero from unavailable", async () => {
    await store.create(createRun(data));
    expect(await api.runDetail({ runId: data.id })).toMatchObject({ plan: null, signals: { seeded: 0, roundsEntered: 1 } });
  });
});
