import { z } from "zod";
import type { BoardComingUpView, GithubUrlResult } from "../shared/board-views";
import type { ApprovalSelector, FactorySettingsView } from "../shared/views";
import type { ApprovalReads } from "./api";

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
}) {
  return {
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
