import { z } from "zod";
import { workstreamBusy } from "../shared/engine";
import { compareTimestamps, itemLabel } from "../shared/work-items";
import { hasJevRouteLabel, type BoardComingUpView, type BoardInboxItemsView, type GithubUrlResult, type TakenOverView } from "../shared/board-views";
import type { ApprovalSelector, FactorySettingsView } from "../shared/views";
import type { ApprovalReads } from "./api";
import { approvalItemProject } from "./approval-queue";
import { readCapacity } from "./capacity";
import type { EngineProject } from "./engine";
import { issueKeyForItem } from "./intake";
import type { WorkItems } from "./work-items";

const githubInput = z.strictObject({ projectId: z.string().min(1), issue: z.number().int().positive().optional() });

export function githubIssuesUrl(repository: string | null, enabled: boolean, issue?: number): GithubUrlResult {
  if (!enabled) return { url: null, reason: "GitHub intake is off." };
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
    || repository.split("/").some((part) => part === "." || part === "..")) {
    return { url: null, reason: "No valid GitHub repository is configured." };
  }
  if (issue !== undefined && (!Number.isSafeInteger(issue) || issue <= 0)) return { url: null, reason: "Invalid issue number." };
  return { url: `https://github.com/${repository}/issues${issue === undefined ? "?q=is%3Aissue+is%3Aopen+label%3Afactory" : `/${issue}`}`, reason: null };
}

/** These reads never authorize or dispatch an owner action. */
export function createBoardInboxApprovalsReads(deps: {
  approvals: ApprovalReads;
  settings(selector: { projectId: string }): Promise<FactorySettingsView>;
  items: Pick<WorkItems, "all" | "routeSnapshot">;
  project(projectId: string): Promise<EngineProject | null>;
  runReason(runId: string): string | null;
}) {
  return {
    async boardInboxItems(selector: ApprovalSelector): Promise<BoardInboxItemsView> {
      const { scope } = await deps.approvals.context(selector);
      const rows: BoardInboxItemsView["rows"] = [];
      for (const listed of await deps.items.all()) {
        const { projectId } = listed;
        if (!projectId || (!scope.allProjects && scope.projectId !== projectId)) continue;
        const held = listed.flow?.awaiting?.code === "duplicate-suspected";
        if (!listed.route && !held) continue;

        // Only a held review needs a revision. Read its candidates and revision together.
        const snapshot = held ? await deps.items.routeSnapshot(listed.id) : null;
        if (held && !snapshot) throw new Error("Duplicate review unavailable.");
        const item = snapshot?.item ?? listed;
        if (item.projectId !== projectId) continue;
        const { duplicate, sourceRef } = item;
        // A duplicate hold stores its answer in route, even after the issue closes.
        const route = duplicate?.decisionId && item.route?.decisionId === duplicate.decisionId ? undefined : item.route;
        const awaiting = item.flow?.awaiting;
        const review = snapshot && awaiting?.kind === "held" && awaiting.code === "duplicate-suspected";
        if (!review && !hasJevRouteLabel(route)) continue;
        const number = review && sourceRef?.label && issueKeyForItem(item) ? Number(sourceRef.id) : 0;
        rows.push({
          itemId: item.id, projectId, label: itemLabel(item), title: item.title,
          ...(route && { route: { source: route.source, score: route.score, jev: route.jev } }),
          ...(duplicate && { duplicate }),
          flow: review ? { awaiting: { kind: "held", code: "duplicate-suspected" } } : null,
          revision: review ? snapshot.revision : null,
          issueNumber: Number.isSafeInteger(number) && number > 0 ? number : null,
        });
      }
      return { scope, rows };
    },
    async boardTakenOver(selector: ApprovalSelector = {}): Promise<TakenOverView> {
      const context = await deps.approvals.context(selector);
      const items = await deps.items.all();
      const projects = new Map<string, Promise<EngineProject | null>>();
      const caps = new Map<string, ReadonlyMap<string, number>>();
      const rows: TakenOverView["rows"] = [];
      for (const item of items) {
        const flow = item.flow;
        const marker = flow?.takenOver;
        const projectId = approvalItemProject(item, context);
        if (!flow || !marker || !projectId || (!context.scope.allProjects && context.scope.projectId !== projectId)) continue;
        let pending = projects.get(projectId);
        if (!pending) projects.set(projectId, pending = deps.project(projectId));
        const project = await pending;
        const loaded = flow.workstream && project?.flows[flow.workstream];
        const definition = loaded && "flow" in loaded ? loaded : null;
        const block = definition?.flow.blocks.find((entry) => entry.id === flow.block);
        const invalid = definition?.problems?.some(({ blockId, code }) =>
          blockId === flow.block || (blockId === null && code === "NO_PATH_TO_END"));
        const lands = block && !invalid ? "block" : "inbox";
        let limits = caps.get(projectId);
        if (project && !limits) caps.set(projectId, limits = readCapacity(project.settings, Object.keys(project.flows), []).caps);
        const busy = lands === "block" && workstreamBusy(flow.workstream!, items, item.id, limits?.get(flow.workstream!), projectId);
        const available = !!project && !!item.projectId && !!flow.workstream && !!flow.block;
        const cleaning = marker.cleanup && !marker.cleanup.finished;
        rows.push({
          projectId, itemId: item.id, label: itemLabel(item), title: item.title,
          workstream: definition?.flow.name ?? flow.workstream ?? "", block: block?.title ?? flow.block,
          parkedAt: marker.at, parkedBy: marker.reason ?? (marker.cleanup?.runId && deps.runReason(marker.cleanup.runId) === "stopped" ? "stopped" : "taken-over"),
          worktreePath: marker.worktreePath, workspaceId: marker.cleanup?.workspaceId ?? item.workspaceId,
          seq: flow.seq, canReturn: available && !busy && !cleaning,
          why: cleaning ? marker.reason === "stopped" ? "Stop has not finished cleaning up the old run." : "Take over has not finished closing the old run."
            : !available ? "The workstream is unavailable."
            : busy ? `No slot is free in ${definition?.flow.name ?? flow.workstream}. Return this one when a slot is available.` : null,
          lands,
        });
      }
      rows.sort((a, b) => compareTimestamps(a.parkedAt, b.parkedAt) || a.itemId.localeCompare(b.itemId));
      return { scope: context.scope, rows };
    },
    async boardComingUp(selector: ApprovalSelector): Promise<BoardComingUpView> {
      const context = await deps.approvals.context(selector);
      const view = await deps.approvals.readResolved(context, { comingUpLimit: 200 });
      if (view.problems.length) throw new Error(view.problems.join("; "));
      return { scope: view.scope, ...view.comingUp };
    },
    async boardGithubUrl(input: { projectId: string; issue?: number }): Promise<GithubUrlResult> {
      const parsed = githubInput.safeParse(input);
      if (!parsed.success) return { url: null, reason: "Invalid project or issue number." };
      const settings = await deps.settings({ projectId: parsed.data.projectId });
      if (!settings.ok) return { url: null, reason: settings.error.message };
      if (settings.projectId !== parsed.data.projectId) return { url: null, reason: "The project changed." };
      const github = settings.settings.intake.github;
      return githubIssuesUrl(github.repository, github.enabled, parsed.data.issue);
    },
  };
}
