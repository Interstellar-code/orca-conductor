import type { BoardRoute } from "../shared/board-views";
import { whyText } from "../shared/notify";
import type { DigestCounts, DigestProjectView, DigestRow, DigestSection, DigestView } from "../shared/views";
import { compareTimestamps, currentVisit, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";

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
