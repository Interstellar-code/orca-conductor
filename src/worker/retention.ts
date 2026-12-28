import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { isWorkItemId } from "../shared/factory-ids";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { planRetention, type RetentionSettings } from "../shared/retention";
import { RECORDING_AVAILABLE, type EvidencePeriod } from "../shared/evidence";
import type { ProjectSelector } from "../shared/views";
import { writeAtomicSync } from "./atomic-write";
import type { EventLog } from "./event-log";
import type { FactoryRootResult } from "./factory-root";
import type { FactorySettingsReadResult } from "./factory-settings";
import { acquireProjectProtectionLock, projectKey } from "./project-protection-lock";
import type { ArchivedRunRow, Store } from "./store";
import type { WorkItems } from "./work-items";

type State = { lastRunAt: string; lastOkAt: string | null; removed: number; bytes: number; error: string | null };
type Project = Extract<FactoryRootResult, { ok: true }>;
const isItemsError = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "items_unreadable";
type RetentionPlan = {
  remove: ArchivedRunRow[];
  keptByMinimum: number;
  keptByOpenItem: number;
  keptByChain: number;
  bytes: number;
  ended: number;
  settings: RetentionSettings & { evidence?: EvidencePeriod };
};
export interface RetentionDeps {
  store: Store;
  workItems: WorkItems;
  eventLog: Pick<EventLog, "append">;
  projects: { factoryRoot(selector: ProjectSelector): Promise<FactoryRootResult>; readFactorySettings(root: string): Promise<FactorySettingsReadResult> };
  clock(): string;
  log(message: string): void;
  stateDir: string;
  stateRoot: string;
}

export type SweepImpact = { bytes: number; files: number; runs: number };
interface Sweeper {
  name: string;
  estimate(selector: ProjectSelector, removing?: ReadonlySet<string>): Promise<SweepImpact>;
  run(now: string): Promise<SweepImpact>;
}

export async function protectEvidenceSave<T>(stateRoot: string, root: string, patches: readonly { path: readonly string[] }[], save: () => Promise<T>) {
  if (!patches.some(({ path }) => path[0] === "archive" && path[1] === "evidence")) return save();
  const lock = await acquireProjectProtectionLock(stateRoot, root);
  try { return await save(); } finally { await lock.release(); }
}

export function createRetention(deps: RetentionDeps) {
  const statePath = join(deps.stateDir, "retention-state.json");
  const sweepers = new Map<string, Sweeper>();
  function registerSweeper(sweeper: Sweeper) {
    sweepers.set(sweeper.name, sweeper);
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let flight: Promise<State> | undefined;
  let stopped = false;

  async function state(): Promise<State | null> {
    try {
      if (!validateStateFile(statePath)) return null;
      const value: unknown = JSON.parse(await readFile(statePath, "utf8"));
      if (!value || typeof value !== "object") return null;
      const s = value as State;
      return typeof s.lastRunAt === "string" && (s.lastOkAt === null || typeof s.lastOkAt === "string") && typeof s.removed === "number" && typeof s.bytes === "number" && (s.error === null || typeof s.error === "string") ? s : null;
    } catch { return null; }
  }

  async function protectedRuns(): Promise<Set<string>> {
    const result = new Set<string>();
    if (!validateFactoryPaths(deps.stateRoot, deps.stateDir, "items")) return result;
    for (const name of await readdir(join(deps.stateDir, "items"))) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!isWorkItemId(id) || !validateFactoryPaths(deps.stateRoot, deps.stateDir, "items", name)) throw new Error(`Unreadable work item ${name}.`);
      const raw: unknown = JSON.parse(await readFile(join(deps.stateDir, "items", name), "utf8"));
      const obj = raw && typeof raw === "object" && "recordVersion" in raw && "item" in raw ? raw.item : raw;
      if (!obj || typeof obj !== "object" || !("visits" in obj) || !Array.isArray(obj.visits)
        || obj.visits.some((visit: unknown) => !visit || typeof visit !== "object" || !("runId" in visit))) {
        throw new Error(`Incomplete work item ${name}.`);
      }
      const item = await deps.workItems.get(id);
      if (!item) throw new Error(`Unreadable work item ${name}.`);
      if (item.status !== "shipped" && item.status !== "ended") for (const visit of item.visits) if (visit.runId) result.add(visit.runId);
    }
    return result;
  }

  async function resolve(selector: ProjectSelector): Promise<Project> {
    const result = await deps.projects.factoryRoot(selector);
    if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
    return result;
  }

  async function plan(project: Project, now: number): Promise<RetentionPlan> {
    const settings = await deps.projects.readFactorySettings(project.root);
    if (!settings.ok) throw Object.assign(new Error(settings.error.message), { code: "settings_unreadable" });
    let openRunIds: Set<string>;
    try { openRunIds = await protectedRuns(); } catch (error) { throw Object.assign(new Error(`Cannot read work items: ${String(error)}`), { code: "items_unreadable" }); }
    const snapshot = await deps.store.retentionRuns();
    const key = await projectKey(project.root);
    const matches = async (path: string | null | undefined, required = false) => {
      if (!path) return false;
      const found = await deps.projects.factoryRoot({ workspacePath: path });
      if (!found.ok) {
        if (required) throw new Error(`Cannot resolve run project: ${found.error.message}`);
        return false;
      }
      return await projectKey(found.root) === key;
    };
    const rows = [] as typeof snapshot.archived;
    const closed = [] as typeof snapshot.runs;
    const allRuns = [...snapshot.runs];
    for (const row of snapshot.archived) {
      const run = await deps.store.readArchived(row.id);
      if (!run) throw new Error(`Unreadable archived run ${row.id}.`);
      allRuns.push(run);
      if (await matches(row.projectPath)) rows.push(row);
    }
    for (const run of snapshot.runs) {
      if (run.status !== "closed") continue;
      const lead = deps.store.lead(run.leadAgentId);
      if (!lead?.path) throw new Error(`Cannot resolve project for closed run ${run.id}.`);
      if (await matches(lead.path, true)) closed.push(run);
    }
    const chainKept = new Set<string>();
    let result = planRetention({ rows, closed, openRunIds, chainKept, settings: settings.settings.archive, now });
    // Propagate protection from every run that remains, including chains crossing project boundaries.
    for (;;) {
      const removable = new Set(result.remove.map((row) => row.id));
      let changed = false;
      for (const run of allRuns) if (!removable.has(run.id) && run.supersededBy && !chainKept.has(run.supersededBy)) {
        chainKept.add(run.supersededBy); changed = true;
      }
      if (!changed) break;
      result = planRetention({ rows, closed, openRunIds, chainKept, settings: settings.settings.archive, now });
    }
    let bytes = 0;
    for (const row of result.remove) {
      const path = join(deps.stateDir, "archive", `${row.id}.json`);
      if (!validateStateFile(path)) throw new Error(`Archived run ${row.id} is missing.`);
      bytes += (await stat(path)).size;
    }
    return { ...result, bytes, ended: rows.length + closed.length, settings: settings.settings.archive };
  }

  async function preview(selector: ProjectSelector) {
    const project = await resolve(selector);
    const result = await plan(project, Date.parse(deps.clock()));
    const last = await state();
    const estimates: Record<string, SweepImpact> = {};
    const { keepDays, evidence: period = "keep" } = result.settings;
    const runsRemovedFirst = period !== "keep" && keepDays !== null && keepDays < Number(period) ? keepDays : null;
    let evidence: Pick<SweepImpact, "runs" | "bytes"> | null = null;
    let evidenceError: string | null = null;
    for (const [name, sweeper] of sweepers) {
      if (name !== "evidence") {
        estimates[name] = await sweeper.estimate({ projectId: project.projectId });
      } else if (period !== "keep") {
        try {
          const { runs, bytes } = await sweeper.estimate({ projectId: project.projectId }, new Set(result.remove.map(row => row.id)));
          evidence = { runs, bytes };
        } catch (error) {
          evidenceError = error instanceof Error ? error.message : "Evidence estimate failed.";
        }
      }
    }
    return { keepDays: result.settings.keepDays, keepAtLeast: result.settings.keepAtLeast, ended: result.ended,
      wouldRemove: result.remove.length, wouldRemoveBytes: result.bytes, keptByMinimum: result.keptByMinimum,
      keptByOpenItem: result.keptByOpenItem, keptByChain: result.keptByChain,
      last: last ? { at: last.lastRunAt, removed: last.removed, bytes: last.bytes, error: last.error } : null,
      storePath: deps.store.dir, ...estimates, evidence, evidenceError, runsRemovedFirst,
      recordingAvailable: RECORDING_AVAILABLE, evidencePeriod: period };
  }

  async function execute(now: string): Promise<State> {
    const prior = await state();
    const current: State = { lastRunAt: now, lastOkAt: prior?.lastOkAt ?? null, removed: 0, bytes: 0, error: null };
    const errors: string[] = [];
    for (const sweeper of sweepers.values()) {
      if (stopped) break;
      try { current.bytes += (await sweeper.run(now)).bytes; }
      catch (error) { errors.push(`${sweeper.name}: ${String(error)}`); }
    }
    try {
      const snapshot = await deps.store.retentionRuns();
      // Fail before removing anything when a protection record cannot be read.
      await protectedRuns();
      const projects = new Map<string, Project>();
      for (const row of snapshot.archived) {
        if (!row.projectPath) { deps.log(`Retention: no project for ${row.id}`); continue; }
        try {
          const project = await resolve({ workspacePath: row.projectPath });
          projects.set(await projectKey(project.root), project);
        } catch (error) { deps.log(`Retention: ${row.id}: ${String(error)}`); }
      }
      for (const project of projects.values()) {
        if (stopped) break;
        let initial: RetentionPlan;
        try { initial = await plan(project, Date.parse(now)); } catch (error) {
          errors.push(String(error));
          if (isItemsError(error)) break;
          continue;
        }
        let removed = 0;
        let itemsFailed = false;
        for (const row of initial.remove) {
          if (stopped) break;
          try {
            const lock = await acquireProjectProtectionLock(deps.stateRoot, project.root);
            try {
              const fresh = await plan(project, Date.parse(now));
              if (stopped || !fresh.remove.some((candidate) => candidate.id === row.id)) continue;
              const size = (await stat(join(deps.stateDir, "archive", `${row.id}.json`))).size;
              await deps.store.removeArchived(row.id);
              current.removed++; current.bytes += size; removed++;
            } finally { await lock.release(); }
          } catch (error) {
            errors.push(String(error));
            if (isItemsError(error)) { itemsFailed = true; break; }
          }
        }
        if (removed) {
          try { await deps.eventLog.append({ kind: "automation", action: "archive-cleaned", actor: "conductor", projectId: project.projectId, text: `Removed ${removed} archived runs older than ${initial.settings.keepDays} days` }, now); }
          catch (error) { errors.push(String(error)); }
        }
        if (itemsFailed) break;
      }
    } catch (error) { errors.push(String(error)); }
    current.error = errors.length ? errors.join("; ") : null;
    if (!current.error && !stopped) current.lastOkAt = now;
    // Shutdown is synchronous: after it nothing is written, and the check and the write do not yield.
    if (stopped) return current;
    validateFactoryPaths(deps.stateRoot, deps.stateDir);
    validateStateFile(statePath);
    writeAtomicSync(statePath, JSON.stringify(current, null, 2) + "\n");
    deps.store.onChange(null);
    return current;
  }

  function runOnce(now: string = deps.clock()): Promise<State> {
    if (!flight) {
      flight = execute(now);
      void flight.finally(() => { flight = undefined; }).catch(() => undefined);
    }
    return flight;
  }
  async function tick(startup: boolean) {
    const now = new Date(deps.clock());
    const last = await state();
    const ok = last?.lastOkAt ? new Date(last.lastOkAt) : null;
    const ran = last ? new Date(last.lastRunAt) : null;
    const sameDay = ran && ran.getFullYear() === now.getFullYear() && ran.getMonth() === now.getMonth() && ran.getDate() === now.getDate();
    if (!stopped && ((startup && ok && now.getTime() - ok.getTime() > 86_400_000) || (now.getHours() >= 3 && !sameDay))) await runOnce(now.toISOString());
  }
  function start() {
    if (timer) return;
    stopped = false;
    const run = (startup: boolean) => { void tick(startup).catch((error) => deps.log(`Retention: ${String(error)}`)); };
    run(true);
    timer = setInterval(() => run(false), 30 * 60_000);
    timer.unref();
  }
  async function stop() { stopped = true; clearInterval(timer); timer = undefined; await flight?.catch(() => undefined); }
  return { start, stop, runOnce, preview, registerSweeper };
}
