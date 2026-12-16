import { FactorySettingsSchema, type FactorySettings } from "./factory-settings";

type QuietHours = FactorySettings["quietHours"];

export function resolveQuietHours(settings?: QuietHours): QuietHours {
  return settings ?? FactorySettingsSchema.shape.quietHours.parse(undefined);
}

function atLocalTime(day: Date, time: string, offset = 0): Date {
  const hour = Number(time.slice(0, 2));
  const minute = Number(time.slice(3, 5));
  let local = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute);
  // Date carries skipped minutes into the next hour. Snap a boundary in the
  // gap to the offset change itself (e.g. 02:30 → 03:00, not 03:30).
  const shifted = (local.getHours() * 60 + local.getMinutes() - (hour * 60 + minute) + 1440) % 1440;
  for (let left = shifted; left > 0; left--) {
    const previous = new Date(+local - 60_000);
    if (previous.getTimezoneOffset() !== local.getTimezoneOffset()) break;
    local = previous;
  }
  return local;
}

export function quietWindow(q: QuietHours, day: Date, offset = 0) {
  return {
    start: atLocalTime(day, q.from, offset),
    end: atLocalTime(day, q.to, offset + Number(q.from > q.to)),
  };
}

export function quietEnd(q: QuietHours, now: Date): Date | null {
  if (!q.enabled || q.from === q.to) return null;
  const today = quietWindow(q, now);
  const window = now >= today.start ? today : quietWindow(q, now, -1);
  return now < window.end ? window.end : null;
}

export function isQuiet(q: QuietHours, now: Date): boolean {
  return quietEnd(q, now) !== null;
}

/** Elapsed milliseconds outside the windows, rather than a count of wall-clock minutes. */
export function elapsedOutsideQuiet(q: QuietHours, from: Date, to: Date): number {
  let elapsed = Math.max(0, to.getTime() - from.getTime());
  if (elapsed === 0 || !q.enabled || q.from === q.to) return elapsed;
  for (let offset = -1; ; offset++) {
    const { start, end } = quietWindow(q, from, offset);
    if (start >= to) return elapsed;
    elapsed -= Math.max(0, Math.min(+to, +end) - Math.max(+from, +start));
  }
}
