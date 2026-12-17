import type { BoardRoute } from "../src/shared/board-views";
import type { FactorySettings } from "../src/shared/factory-settings";
import type { DigestProjectView, DigestRow, DigestView } from "../src/shared/views";

export const boardNotifyScenarios = [
  "notifications", "notifications-all-off", "notifications-github-comment-on", "notifications-no-quiet-section",
  "notifications-saving", "notifications-save-fails", "notifications-file-damaged",
  "digest-row-on", "digest-row-off", "digest-time-invalid", "digest-open", "digest-late", "digest-one-project",
  "digest-empty-group-omitted", "digest-gone", "digest-error", "activity-digest-row", "block-gate-notify", "block-gate-notify-hidden",
] as const;

export function setNotifyFixture(scenario: string, settings: FactorySettings) {
  if ((boardNotifyScenarios as readonly string[]).includes(scenario)) settings.quietHours.enabled = true;
  if (scenario === "notifications-all-off") {
    settings.notifications = { gateWaits: false, escalations: false, limits: false, escalationIssueComment: false, duringQuietHours: "send" };
  } else if (scenario === "notifications-github-comment-on") settings.notifications.escalationIssueComment = true;
  if (scenario === "notifications-all-off" || scenario === "digest-row-off") settings.digest.enabled = false;
}

export const digestId = "2026-12-08-1800";
const previousDigestId = "2026-12-07-1800";
const since = "2026-12-07T18:00:00.000Z";
export const digestAt = "2026-12-08T18:00:00.000Z";
const until = digestAt;
const archive: BoardRoute = { tab: "archive", run: "R41" };
const approval: BoardRoute = { tab: "approvals", projectId: "api", card: "brief" };
const item: BoardRoute = { tab: "activity", item: "W000001" };
const shipped: DigestRow = { id: "W41", label: "#41", title: "Intake through Orca automations", workstream: "Development", target: archive };
const waiting: DigestProjectView["waiting"][number] = {
  id: "W000052", label: "#52", title: "Confirm the migration brief", workstream: "Development", target: approval,
  why: "Plan approval", ageMs: 20 * 60_000,
};
const api: DigestProjectView = {
  projectId: "api", name: "api", since, until,
  counts: { shipped: 0, waiting: 1, escalated: 0 },
  shipped: [], waiting: [waiting], escalated: [],
  fallbackMoves: 0, stallNudges: 0,
};
const web: DigestProjectView = {
  projectId: "web", name: "web", since, until,
  counts: { shipped: 3, waiting: 0, escalated: 1 },
  shipped: [shipped, { ...shipped, id: "W000001", label: "#1", title: "Keep report filters after a refresh", target: item },
    { ...shipped, id: "W000034", label: "#34", title: "Remove Chinese language support", target: null }],
  waiting: [], escalated: [{ id: "W000045", label: "#45", title: "Check migration health", workstream: "Development", target: null,
    why: "The stage exceeded its time limit.", at: "2026-12-08T16:40:00.000Z" }],
  fallbackMoves: 2, stallNudges: 1,
};

export function digestFixture(scenario: string): DigestView {
  const oneProject = scenario === "digest-one-project" || scenario === "digest-empty-group-omitted";
  const late = scenario === "digest-late";
  return { id: digestId, slot: "18:00", at: late ? "2026-12-08T20:00:00.000Z" : until, late,
    counts: { ...web.counts, waiting: oneProject ? 0 : api.counts.waiting }, projects: oneProject ? [web] : [api, web] };
}

export const previousDigest = { id: previousDigestId, slot: "18:00", at: since, counts: { shipped: 3, waiting: 2, escalated: 1 } };

export function notifyFixtureRoute(scenario: string, edit: boolean) {
  if (scenario.startsWith("notifications")) return { tab: "settings", section: "notifications" } as const;
  if (scenario.startsWith("digest-row") || scenario === "digest-time-invalid") return { tab: "settings", section: "automations" } as const;
  if (scenario.startsWith("digest-")) return { tab: "activity", digest: digestId } as const;
  if (scenario === "activity-digest-row") return { tab: "activity" } as const;
  if (scenario.startsWith("block-gate-notify")) return { tab: "workstreams", workstream: "development", block: "pgate", ...(edit && { edit: true as const }) } as const;
  return null;
}
