export const JEV_POINTS = ["route", "dupe", "plancheck", "exit", "cmdcheck", "uicheck", "docscheck", "rolestart", "stuck", "plan", "review"] as const;
export type JevPoint = typeof JEV_POINTS[number];
export type PointMode = "off" | "advise" | "decide";

export function isJevPoint(value: unknown): value is JevPoint {
  return JEV_POINTS.some(point => point === value);
}
