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
const until = "2026-12-08T18:00:00.000Z";
const archive: BoardRoute = { tab: "archive", run: "R35" };
const approval: BoardRoute = { tab: "approvals", projectId: "web", card: "brief" };
const item: BoardRoute = { tab: "activity", item: "W000036" };
const shipped: DigestRow = { id: "W000035", label: "#35", title: "Improve model selection", workstream: "Development", target: archive };
const waiting: DigestProjectView["waiting"][number] = {
  id: "W000052", label: "#52", title: "Confirm the migration brief", workstream: "Development", target: approval,
  why: "Plan approval", ageMs: 20 * 60_000,
};
const api: DigestProjectView = {
  projectId: "api", name: "api", since, until,
  counts: { shipped: 1, waiting: 0, escalated: 0 },
  shipped: [{ ...shipped, id: "W000036", label: "#36", title: "Rebrand Ensemble to Conductor", target: item }], waiting: [], escalated: [],
  fallbackMoves: 0, stallNudges: 0,
};
const web: DigestProjectView = {
  projectId: "web", name: "web", since, until,
  counts: { shipped: 2, waiting: 1, escalated: 1 },
  shipped: [shipped, { ...shipped, id: "W000034", label: "#34", title: "Remove Chinese language support", target: null }],
  waiting: [waiting], escalated: [{ ...waiting, why: "The stage exceeded its time limit.", at: "2026-12-08T16:40:00.000Z" }],
  fallbackMoves: 2, stallNudges: 1,
};

export function digestFixture(scenario: string): DigestView {
  const oneProject = scenario === "digest-one-project" || scenario === "digest-empty-group-omitted";
  const late = scenario === "digest-late";
  return { id: digestId, slot: "18:00", at: late ? "2026-12-08T20:00:00.000Z" : until, late,
    counts: { ...web.counts, shipped: oneProject ? 2 : 3 }, projects: oneProject ? [web] : [api, web] };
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
