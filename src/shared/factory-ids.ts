// Path-safe factory identifiers shared by the launchers and worker without loading settings or item schemas.
export const WORK_ITEM_ID = /^W[0-9A-F]{8}$/;
const EVENT_MONTH = /^\d{4}-\d{2}$/;

export function isWorkItemId(value: unknown): value is string {
  return typeof value === "string" && WORK_ITEM_ID.test(value);
}

export function isEventMonth(value: unknown): value is string {
  return typeof value === "string" && EVENT_MONTH.test(value);
}
