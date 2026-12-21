import { mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { boardRouteSchema, type BoardRoute } from "../shared/board-views";
import type { FactorySettings } from "../shared/factory-settings";
import { digestText, whyText } from "../shared/notify";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { DigestCounts, DigestProjectView, DigestRow, DigestSection, DigestView } from "../shared/views";
import { compareTimestamps, currentVisit, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";
import type { DigestCheckpoint, DigestOutbox } from "./notify";
import type { WorkItems } from "./work-items";

export interface DigestProject {
  projectId: string;
  name: string;
  approvalCards?: ReadonlyMap<string, string>;
}

export interface DigestInput {
  events: readonly FactoryEvent[];
  items: readonly WorkItem[];
  projects: readonly DigestProject[];
  since: string | ReadonlyMap<string, string>;
  until: string;
  now: Date;
  sections?: ReadonlyMap<string, readonly DigestSection[]>;
}

function localSlot(at: Date): { date: string; slot: string } {
  const two = (n: number) => String(n).padStart(2, "0");
  return { date: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
    slot: `${two(at.getHours())}:${two(at.getMinutes())}` };
}

function eventOrder(a: FactoryEvent, b: FactoryEvent): number {
  return compareTimestamps(b.at, a.at) || b.id.localeCompare(a.id, "en");
}

/** A digest covers (since, until]; the next scheduled digest starts at the same cutoff. */
export function buildDigest({ events, items, projects, since, until, now, sections }: DigestInput): DigestView | null {
  const byItem = new Map(items.map((item) => [item.id, item]));
  const rows = new Map<string, DigestProjectView>();
  const byProject = new Map(projects.map((project) => [project.projectId, project]));
  const awaitingReasons = new Map<string, FactoryEvent>();
  const total: DigestCounts = { shipped: 0, waiting: 0, escalated: 0 };
  for (const project of projects) {
    const cutoff = typeof since === "string" ? since : since.get(project.projectId);
    if (!cutoff) continue;
    const extra = sections?.get(project.projectId)?.filter(({ lines }) => lines.length > 0);
    rows.set(project.projectId, {
      projectId: project.projectId, name: project.name, since: cutoff, until, counts: { shipped: 0, waiting: 0, escalated: 0 },
      shipped: [], waiting: [], escalated: [], fallbackMoves: 0, stallNudges: 0, ...(extra?.length && { sections: extra }),
    });
  }
  for (const event of [...events].sort(eventOrder)) {
    const group = event.projectId ? rows.get(event.projectId) : undefined;
    if (!group || compareTimestamps(event.at, group.since) <= 0 || compareTimestamps(event.at, until) > 0) continue;
    if (event.kind === "automation" && event.action === "stall-nudged") group.stallNudges++;
    if (event.kind !== "conductor") continue;
    if (event.action === "member-swapped" || event.action === "stage-restarted") {
      if (typeof event.data?.to === "string" && event.data.cause === "limit") group.fallbackMoves++;
      continue;
    }
    if (event.action !== "shipped" && event.action !== "escalated") continue;
    const item = event.itemId ? byItem.get(event.itemId) : undefined;
    const visit = item?.visits.at(-1);
    const run = event.runId ?? visit?.runId;
    const eventWorkstream = typeof event.data?.workstream === "string" ? event.data.workstream : null;
    const itemRoute: BoardRoute | null = event.itemId ? { tab: "activity", item: event.itemId } : null;
    const card = item ? byProject.get(group.projectId)?.approvalCards?.get(item.id) : undefined;
    const row: DigestRow = {
      id: event.id, label: item ? itemLabel(item) : event.itemId ?? "", title: item?.title ?? "",
      workstream: eventWorkstream ?? visit?.workstream ?? null, target: itemRoute,
    };
    if (event.action === "shipped") {
      group.shipped.push({ ...row, title: typeof event.data?.title === "string" ? event.data.title : row.title,
        target: run ? { tab: "archive", run } : itemRoute });
    } else {
      if (item?.flow?.awaiting && compareTimestamps(item.flow.awaiting.at, event.at) === 0) awaitingReasons.set(item.id, event);
      group.escalated.push({ ...row, at: event.at, why: whyText(event),
        target: card ? { tab: "approvals", card, projectId: group.projectId } : itemRoute });
    }
  }
  for (const item of items) {
    const group = item.projectId ? rows.get(item.projectId) : undefined;
    const awaiting = item.flow?.awaiting;
    if (!group || !awaiting || item.flow?.held || (item.status !== "needs" && item.status !== "escalated")) continue;
    const card = byProject.get(group.projectId)?.approvalCards?.get(item.id);
    const reason = awaitingReasons.get(item.id);
    const why = item.status === "needs" ? awaiting.reason : whyText(reason ?? {
      data: { code: awaiting.code, reason: awaiting.reason },
      meta: awaiting.code === "rework-limit" ? "The rework limit was reached." : "",
    });
    group.waiting.push({ id: item.id, label: itemLabel(item), title: item.title,
      workstream: currentVisit(item)?.workstream ?? item.goesTo?.workstream ?? null,
      target: card ? { tab: "approvals", card, projectId: group.projectId } : null,
      why, ageMs: Math.max(0, now.getTime() - Date.parse(awaiting.at)) });
  }
  const populated: DigestProjectView[] = [];
  for (const group of rows.values()) {
    const shipped = group.shipped.length, waiting = group.waiting.length, escalated = group.escalated.length;
    if (!shipped && !waiting && !escalated && !group.fallbackMoves && !group.stallNudges && !group.sections) continue;
    group.waiting.sort((a, b) => b.ageMs - a.ageMs || a.id.localeCompare(b.id, "en"));
    group.counts = { shipped, waiting, escalated };
    total.shipped += shipped;
    total.waiting += waiting;
    total.escalated += escalated;
    populated.push(group);
  }
  if (!populated.length) return null;
  populated.sort((a, b) => a.name.localeCompare(b.name, "en") || a.projectId.localeCompare(b.projectId, "en"));
  const at = new Date(until);
  const { date, slot } = localSlot(at);
  return { id: `${date}-${slot.replace(":", "")}`, slot, at: until,
    late: Math.floor(now.getTime() / 60_000) > Math.floor(at.getTime() / 60_000), counts: total, projects: populated };
}

export interface ScheduledDigestProject extends DigestProject {
  digest: FactorySettings["digest"];
}

interface DigestSlot {
  id: string;
  slot: string;
  at: string;
  late: boolean;
  projects: ScheduledDigestProject[];
}

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const digestId = /^\d{4}-\d{2}-\d{2}-\d{4}(?:-manual)?$/;
const digestLimit = 14;

export function dueSlots({ projects, finishedSlots = {}, now }: {
  projects: readonly ScheduledDigestProject[];
  finishedSlots?: Readonly<Record<string, string>>;
  now: Date;
}): DigestSlot[] {
  const slots = new Map<string, DigestSlot>();
  for (const project of projects) {
    if (!project.digest.enabled) continue;
    const slot = project.digest.at;
    const [hour, minute] = slot.split(":").map(Number);
    for (const offset of [-1, 0]) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
      const id = `${localSlot(day).date}-${slot.replace(":", "")}`;
      if (Object.hasOwn(finishedSlots, id)) continue;
      // Local Date picks the first occurrence in a fold and shifts forward by the gap in spring.
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
      const delay = now.getTime() - at.getTime();
      if (delay < 0 || delay >= dayMs / 2) continue;
      const group = slots.get(id);
      if (group) group.projects.push(project);
      else slots.set(id, { id, slot, at: at.toISOString(), late: delay >= minuteMs, projects: [project] });
    }
  }
  return [...slots.values()].sort((a, b) => compareTimestamps(a.at, b.at) || a.id.localeCompare(b.id, "en"));
}

const countSchema = z.object({ shipped: z.int().nonnegative(), waiting: z.int().nonnegative(), escalated: z.int().nonnegative() });
const rowSchema = z.object({ id: z.string(), label: z.string(), title: z.string(), workstream: z.string().nullable(), target: boardRouteSchema.nullable() });
const savedDigestSchema = z.object({
  id: z.string().regex(digestId), slot: z.string(), at: z.iso.datetime(), late: z.boolean(), counts: countSchema,
  projects: z.array(z.object({
    projectId: z.string(), name: z.string(), since: z.iso.datetime({ offset: true }), until: z.iso.datetime(),
    counts: countSchema, shipped: z.array(rowSchema),
    waiting: z.array(rowSchema.extend({ why: z.string(), ageMs: z.number().nonnegative() })),
    escalated: z.array(rowSchema.extend({ why: z.string(), at: z.iso.datetime({ offset: true }) })),
    fallbackMoves: z.int().nonnegative(), stallNudges: z.int().nonnegative(),
    sections: z.array(z.object({ id: z.string(), title: z.string(), lines: z.array(z.string()) })).optional(),
  })),
  // Include projects with no rows so recovery also advances their scheduled cutoffs.
  scheduledProjects: z.array(z.string()),
});
type SavedDigest = DigestView & { scheduledProjects: string[] };

export interface DigestRowSummary {
  id: string;
  slot: string;
  at: string;
  counts: DigestCounts;
}

function digestStorage(stateDir: string) {
  const folder = join(stateDir, "digests");
  const directory = () => validateFactoryPaths(undefined, stateDir) && validateFactoryPaths(undefined, folder);
  return {
    async ids(): Promise<string[]> {
      if (!directory()) return [];
      return (await readdir(folder)).flatMap((name) => {
        const id = name.endsWith(".json") ? name.slice(0, -5) : "";
        return digestId.test(id) ? [id] : [];
      }).sort().reverse();
    },
    async read(id: string): Promise<SavedDigest | null> {
      if (!digestId.test(id) || !directory()) return null;
      const path = join(folder, `${id}.json`);
      if (!validateStateFile(path)) return null;
      const contents = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (contents === null) return null;
      const view = savedDigestSchema.parse(JSON.parse(contents));
      if (view.id !== id) throw new Error("The saved digest does not match its file name.");
      return view;
    },
    async save(view: SavedDigest): Promise<void> {
      if (!directory()) {
        if (!validateFactoryPaths(undefined, stateDir)) throw new Error("Digest state directory is missing.");
        await mkdir(folder, { mode: 0o700, recursive: true });
        validateFactoryPaths(undefined, folder);
      }
      const path = join(folder, `${view.id}.json`);
      validateStateFile(path);
      await writeAtomic(path, JSON.stringify(view), async (staged) => { validateStateFile(staged); }, true);
    },
    async remove(id: string): Promise<void> {
      const path = join(folder, `${id}.json`);
      if (directory() && validateStateFile(path)) await unlink(path);
    },
  };
}

export function createDigestReader(stateDir: string) {
  const storage = digestStorage(stateDir);

  async function read(id: string): Promise<DigestView | null> {
    const saved = await storage.read(id);
    if (!saved) return null;
    const { scheduledProjects: _scheduledProjects, ...view } = saved;
    return view;
  }

  return {
    read,
    async rows(projectId?: string): Promise<DigestRowSummary[]> {
      const result: DigestRowSummary[] = [];
      for (const id of (await storage.ids()).slice(0, digestLimit)) {
        const view = await storage.read(id);
        if (!view) continue;
        const counts = projectId ? view.projects.find((project) => project.projectId === projectId)?.counts : view.counts;
        if (counts) result.push({ id, slot: view.slot, at: view.at, counts });
      }
      return result;
    },
    async latest(): Promise<DigestView | null> {
      for (const id of await storage.ids()) {
        const view = await read(id);
        if (view) return view;
      }
      return null;
    },
  };
}

export interface DigestService {
  tick(now?: Date): Promise<void>;
  command(send: boolean): Promise<DigestView | null>;
}

interface DigestDeps {
  sections?: readonly {
    id: string;
    title: string;
    build(window: { since: string; until: string }, projectId: string): Promise<{ text: string; counts: Record<string, number> } | null>;
  }[];
  stateDir: string;
  notifier: DigestOutbox;
  eventLog: Pick<EventLog, "list" | "appendOnce">;
  store: Pick<WorkItems, "all">;
  projects(): Promise<ScheduledDigestProject[]>;
  approvalCards?(items: readonly WorkItem[]): Promise<ReadonlyMap<string, string>>;
  now(): Date;
}

export function createDigester(deps: DigestDeps): DigestService {
  const storage = digestStorage(deps.stateDir);
  const reader = createDigestReader(deps.stateDir);
  let ticking: Promise<void> | undefined;

  async function build(slot: DigestSlot, checkpoint: DigestCheckpoint, now: Date, manual: boolean): Promise<SavedDigest | null> {
    if (slot.projects.length === 0) return null;
    const cutoff = new Map<string, string>();
    const first = new Date(Date.parse(slot.at) - dayMs).toISOString();
    let earliest = slot.at;
    for (const { projectId } of slot.projects) {
      const since = !manual && Object.hasOwn(checkpoint.cutoffs, projectId) ? checkpoint.cutoffs[projectId] : first;
      cutoff.set(projectId, since);
      if (compareTimestamps(since, earliest) < 0) earliest = since;
    }
    const ids = new Set(cutoff.keys());
    const events: FactoryEvent[] = [];
    let before: string | undefined;
    do {
      const page = await deps.eventLog.list({ since: earliest, kind: ["conductor", "automation"],
        scope: { allProjects: true }, before, limit: 200 });
      for (const event of page.events) if (event.projectId && ids.has(event.projectId)) events.push(event);
      before = page.nextBefore ?? undefined;
    } while (before);
    const items = (await deps.store.all()).filter((item) => item.projectId && ids.has(item.projectId));
    const waiting = items.filter((item) => (item.status === "needs" || item.status === "escalated") && !item.flow?.held);
    const approvalCards = waiting.length ? await deps.approvalCards?.(waiting) : undefined;
    const projects = approvalCards ? slot.projects.map((project) => ({ ...project, approvalCards })) : slot.projects;
    let sections: Map<string, DigestSection[]> | undefined;
    if (deps.sections?.length) {
      for (const [projectId, since] of cutoff) {
        for (const provider of deps.sections) {
          const section = await provider.build({ since, until: slot.at }, projectId);
          if (!section) continue;
          sections ??= new Map();
          const rows = sections.get(projectId) ?? [];
          rows.push({ id: provider.id, title: provider.title, lines: [section.text] });
          sections.set(projectId, rows);
        }
      }
    }
    const view = buildDigest({ events, items, projects, since: cutoff, until: slot.at, now, sections });
    return view && { ...view, id: slot.id, slot: slot.slot, late: slot.late, scheduledProjects: manual ? [] : [...ids] };
  }

  async function publish(view: SavedDigest, checkpoint: DigestCheckpoint, now: Date) {
    for (const project of view.projects) {
      const { shipped, waiting } = project.counts;
      await deps.eventLog.appendOnce(`digest-built:${view.id}:${project.projectId}`, {
        kind: "automation", action: "digest-built", actor: "conductor", projectId: project.projectId,
        text: `Daily digest: ${shipped} shipped, ${waiting} waiting`, data: { digestId: view.id },
      }, now.toISOString());
    }
    finish(checkpoint, view.id, view.at, view.scheduledProjects);
    return { ...digestText(view.counts), id: `digest:${view.id}`, kind: "digest" as const, state: "pending" as const, tries: 0,
      projectId: null, projectIds: view.projects.map(({ projectId }) => projectId), createdAt: now.getTime(), due: now.getTime() };
  }

  function finish(checkpoint: DigestCheckpoint, id: string, at: string, projects: readonly string[]) {
    for (const projectId of projects) {
      if (!Object.hasOwn(checkpoint.cutoffs, projectId) || compareTimestamps(at, checkpoint.cutoffs[projectId]) > 0) {
        checkpoint.cutoffs = { ...checkpoint.cutoffs, [projectId]: at };
      }
    }
    checkpoint.finishedSlots[id] = at;
  }

  function recordDue(now: Date, manual: boolean) {
    return deps.notifier.updateDigest(async (checkpoint, record) => {
      const saved = await storage.ids();
      // The digest file is the recovery record if a process stopped before the checkpoint write.
      for (const id of [...saved].reverse()) {
        if (Object.hasOwn(checkpoint.finishedSlots, id)) continue;
        const view = await storage.read(id);
        if (view) await record(await publish(view, checkpoint, now));
      }
      const projects = await deps.projects();
      const { date, slot } = localSlot(now);
      const manualId = `${date}-${slot.replace(":", "")}-manual`;
      if (manual && Object.hasOwn(checkpoint.finishedSlots, manualId)) return reader.read(manualId);
      const slots = manual ? [{ id: manualId, slot, at: now.toISOString(), late: false,
        projects: projects.filter((project) => project.digest.enabled) }]
        : dueSlots({ projects, finishedSlots: checkpoint.finishedSlots, now });
      let result: DigestView | null = null;
      for (const next of slots) {
        const selected = manual ? next.projects : next.projects.filter(({ projectId }) => !Object.hasOwn(checkpoint.cutoffs, projectId)
          || compareTimestamps(next.at, checkpoint.cutoffs[projectId]) > 0);
        const view = await build({ ...next, projects: selected }, checkpoint, now, manual);
        if (view) {
          await storage.save(view);
          await record(await publish(view, checkpoint, now));
          saved.push(view.id);
          result = view;
        } else if (!manual) {
          finish(checkpoint, next.id, next.at, selected.map(({ projectId }) => projectId));
          await record();
        }
      }
      saved.sort().reverse();
      for (const id of saved.slice(digestLimit)) await storage.remove(id);
      const kept = new Set(saved.slice(0, digestLimit));
      let pruned = false;
      for (const [id, at] of Object.entries(checkpoint.finishedSlots)) {
        if (!kept.has(id) && now.getTime() - Date.parse(at) >= 2 * dayMs) {
          delete checkpoint.finishedSlots[id];
          pruned = true;
        }
      }
      if (pruned) await record();
      if (manual && result) return reader.read(result.id);
      return result;
    });
  }

  async function run(now: Date, manual: boolean): Promise<DigestView | null> {
    try {
      return await recordDue(now, manual) ?? null;
    } finally {
      // A broken digest file or project read must not stop pending alerts when the engine is off.
      await deps.notifier.drain(now);
    }
  }

  return {
    tick(now = deps.now()) {
      return ticking ??= run(now, false).then(() => undefined).finally(() => { ticking = undefined; });
    },
    command(send) { return send ? run(deps.now(), true) : reader.latest(); },
  };
}
