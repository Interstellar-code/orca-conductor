import { z } from "zod";
import { workstreamBusy } from "../shared/engine";
import { compareTimestamps, itemLabel } from "../shared/work-items";
import type { BoardComingUpView, GithubUrlResult, TakenOverView } from "../shared/board-views";
import type { ApprovalSelector, FactorySettingsView } from "../shared/views";
import type { ApprovalReads } from "./api";
import { approvalItemProject } from "./approval-queue";
import type { EngineProject } from "./engine";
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
  items: Pick<WorkItems, "all">;
  project(projectId: string): Promise<EngineProject | null>;
  runReason(runId: string): string | null;
}) {
  return {
    async boardTakenOver(selector: ApprovalSelector = {}): Promise<TakenOverView> {
      const context = await deps.approvals.context(selector);
      const items = await deps.items.all();
      const projects = new Map<string, Promise<EngineProject | null>>();
      const projectItems = new Map<string, typeof items>();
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
        let related = projectItems.get(projectId);
        if (!related) projectItems.set(projectId, related = items.filter((candidate) => candidate.projectId === projectId));
        const busy = lands === "block" && workstreamBusy(flow.workstream!, related, item.id);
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
            : busy ? `Another item is running in ${definition?.flow.name ?? flow.workstream}. Return this one when that one ships or ends.` : null,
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
