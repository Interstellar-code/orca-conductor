import type { BoardProjectView } from "./board-views";

export interface BulkFactoryReview {
  token: string;
  expiresAt: number;
  action: "pause" | "resume";
  projects: (BoardProjectView & { root: string; paused: boolean })[];
}

export interface BulkFactoryResult {
  /** The reviewed set is still the complete Board catalog. Individual reads can still fail. */
  matchingCatalog: boolean;
  projects: (BoardProjectView & { root: string; paused: boolean | null; writeError: string | null; readError: string | null })[];
}
