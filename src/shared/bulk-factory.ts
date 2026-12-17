import type { BoardProjectView } from "./board-views";

export interface BulkFactoryReview {
  token: string;
  expiresAt: number;
  action: "pause" | "resume";
  projectId?: string;
  projects: (BoardProjectView & { root: string; paused: boolean })[];
}

export interface BulkFactoryResult {
  /** The reviewed project still matches, or the complete Board catalog for an All projects review. */
  matchingCatalog: boolean;
  projects: (BoardProjectView & { root: string; paused: boolean | null; writeError: string | null; readError: string | null })[];
}
