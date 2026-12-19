import type { JevPoint } from "./jev-points";

export const POINT_SPECS = {
  route: ["title", "body", "labels"],
  dupe: ["title", "body", ...[1, 2, 3, 4, 5].flatMap(n => [`candidate${n}Title`, `candidate${n}Body`])],
  plancheck: ["plans"],
  exit: ["outcome", "taskStatuses", "fileNames", "note"],
  cmdcheck: ["exitCode", "duration", "output"],
  uicheck: ["labels", "steps", "failedFlags"],
  docscheck: ["fileNames", "diff"],
  rolestart: ["condition", "taskTitles", "taskStatuses"],
  stuck: ["role", "limit", "options", "resetsAt"],
  plan: ["title", "body"],
  review: ["title", "body", "findings"],
} as const satisfies Record<JevPoint, readonly string[]>;
