import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const NAMED_FILES = 3;

export interface WorktreeWork {
  /** Null on a detached HEAD. */
  branch: string | null;
  /** Changed, staged and untracked paths; ignored files and Conductor's own local links are left out. */
  uncommitted: string[];
  /** Commits made since the item's baseline; null when there is no readable baseline. */
  commits: number | null;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["--no-optional-locks", ...args], { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  return stdout;
}

/** What an item's worktree holds for the owner to merge; null when Git cannot read it. */
export async function readWorktreeWork(path: string, baseline?: string | null): Promise<WorktreeWork | null> {
  try {
    const [status, branch] = await Promise.all([
      git(path, ["-c", "core.quotePath=false", "status", "--porcelain=v1", "--untracked-files=normal", "--no-renames", "--", ".",
        ":(exclude).conductor/runs", ":(exclude).conductor/.gitignore"]),
      git(path, ["branch", "--show-current"]),
    ]);
    const commits = baseline ? await git(path, ["rev-list", "--count", "--first-parent", `${baseline}..HEAD`]).then(Number, () => null) : null;
    return { branch: branch.trim() || null, uncommitted: status.split("\n").filter(Boolean).map((line) => line.slice(3)), commits };
  } catch {
    return null;
  }
}

/** Names the uncommitted files, or null when everything is committed. */
export function uncommittedText(work: WorktreeWork | null): string | null {
  if (!work?.uncommitted.length) return null;
  const more = work.uncommitted.length - NAMED_FILES;
  return `The item's worktree has uncommitted changes: ${work.uncommitted.slice(0, NAMED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
}

/** The Release gate's line on what the owner merges. */
export function mergeText(work: WorktreeWork | null): string {
  if (!work) return "The item's worktree could not be read. Check its branch before you approve.";
  const uncommitted = uncommittedText(work);
  if (uncommitted) return `${uncommitted} Send it back so the team commits them.`;
  if (!work.branch) return "The item's worktree is not on a branch. Check its commits before you approve.";
  if (work.commits === 0) return `Branch ${work.branch} has no new commits: there is nothing to merge.`;
  return `Branch to merge: ${work.branch}${work.commits === null ? "" : ` (${work.commits} commit${work.commits === 1 ? "" : "s"})`}.`;
}
