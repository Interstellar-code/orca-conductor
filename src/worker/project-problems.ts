/** Why the factory engine cannot load a project, one entry per project, kept in memory. */
export type ProjectProblemCause = "root-missing" | "settings-unreadable" | "flows-unreadable";

export interface ProjectProblem {
  projectId: string;
  cause: ProjectProblemCause;
  message: string;
  since: string;
}

export class ProjectProblems {
  private readonly rows = new Map<string, ProjectProblem>();
  constructor(private readonly log?: (message: string) => void) {}

  /** Records the cause once; a repeat of the same cause is silent and keeps its first time. */
  set(projectId: string, cause: ProjectProblemCause, message: string, at: string): void {
    const known = this.rows.get(projectId);
    if (known?.cause === cause && known.message === message) return;
    this.rows.set(projectId, { projectId, cause, message, since: known?.cause === cause ? known.since : at });
    this.log?.(`Factory engine skips project ${projectId} (${cause}): ${message}`);
  }

  /** The project loaded again. */
  clear(projectId: string): void {
    if (this.rows.delete(projectId)) this.log?.(`Factory engine loads project ${projectId} again.`);
  }

  list(projectIds?: ReadonlySet<string>): ProjectProblem[] {
    return [...this.rows.values()].filter(({ projectId }) => !projectIds || projectIds.has(projectId)).sort((a, b) => a.projectId.localeCompare(b.projectId));
  }
}
