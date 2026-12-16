import { describe, expect, it } from "vitest";
import { elapsedOutsideQuiet, isQuiet, quietEnd, resolveQuietHours } from "../src/shared/quiet-hours";

const overnight = { enabled: true, from: "22:00", to: "07:00" };
const daytime = { enabled: true, from: "09:30", to: "17:15" };
const at = (day: number, hour: number, minute = 0) => new Date(2025, 0, day, hour, minute);

describe("quiet hours", () => {
  it("resolves omitted settings to the disabled factory default", () => {
    const defaults = resolveQuietHours();
    expect(defaults).toEqual(resolveQuietHours({ ...overnight, enabled: false }));
    expect(isQuiet(defaults, at(15, 23))).toBe(false);
    expect(quietEnd(defaults, at(15, 23))).toBeNull();
  });

  it.each([
    [at(15, 21, 59), false],
    [at(15, 22), true],
    [at(16, 0), true],
    [at(16, 6, 59), true],
    [at(16, 7), false],
  ])("uses inclusive start and exclusive end across midnight at %s", (now, expected) => {
    expect(isQuiet(resolveQuietHours(overnight), now)).toBe(expected);
  });

  it.each([
    [at(15, 9, 29), false],
    [at(15, 9, 30), true],
    [at(15, 17, 14), true],
    [at(15, 17, 15), false],
  ])("handles a same-day interval at %s", (now, expected) => {
    expect(isQuiet(resolveQuietHours(daytime), now)).toBe(expected);
  });

  it("returns the current quiet period's end, including at a month boundary", () => {
    const q = resolveQuietHours(overnight);
    expect(quietEnd(q, new Date(2025, 0, 31, 23, 30))).toEqual(new Date(2025, 1, 1, 7));
    expect(quietEnd(q, new Date(2025, 1, 1, 6, 30))).toEqual(new Date(2025, 1, 1, 7));
    expect(quietEnd(q, new Date(2025, 1, 1, 7))).toBeNull();
    expect(quietEnd(resolveQuietHours(daytime), at(15, 12))).toEqual(at(15, 17, 15));
  });

  it("treats equal endpoints as no quiet period", () => {
    const q = resolveQuietHours({ enabled: true, from: "07:00", to: "07:00" });
    const from = at(15, 6);
    const to = at(16, 8);
    expect(isQuiet(q, at(15, 7))).toBe(false);
    expect(quietEnd(q, at(15, 7))).toBeNull();
    expect(elapsedOutsideQuiet(q, from, to)).toBe(to.getTime() - from.getTime());
  });

  it("counts only time outside quiet hours across multiple days", () => {
    const from = new Date(2025, 0, 30, 20, 13);
    const to = new Date(2025, 1, 2, 8, 41);
    let outsideMinutes = 0;
    for (let time = from.getTime(); time < to.getTime(); time += 60_000) {
      const hour = new Date(time).getHours();
      if (hour >= 7 && hour < 22) outsideMinutes++;
    }
    expect(elapsedOutsideQuiet(resolveQuietHours(overnight), from, to)).toBe(outsideMinutes * 60_000);
  });

  it("snaps a skipped local boundary to the spring-forward transition", () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = "America/Los_Angeles";
      const from = new Date("2026-03-08T03:00:00-07:00");
      const to = new Date("2026-03-08T03:15:00-07:00");
      const before = new Date("2026-03-08T01:59:00-08:00");
      const closing = { enabled: true, from: "03:00", to: "02:30" };
      const opening = { enabled: true, from: "02:30", to: "04:00" };
      expect(quietEnd(closing, before)).toEqual(from);
      expect(quietEnd(closing, from)).toEqual(new Date("2026-03-09T02:30:00-07:00"));
      expect(isQuiet(opening, before)).toBe(false);
      expect(isQuiet(opening, from)).toBe(true);
      let outsideMinutes = 0;
      for (let time = +from; time < +to; time += 60_000) {
        const local = new Date(time);
        if (local.getHours() === 2 && local.getMinutes() >= 30) outsideMinutes++;
      }
      expect(elapsedOutsideQuiet(closing, from, to)).toBe(outsideMinutes * 60_000);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it("preserves milliseconds for partial boundaries and disabled periods", () => {
    const q = resolveQuietHours(overnight);
    const from = new Date(2025, 0, 15, 21, 59, 30, 250);
    const to = new Date(2025, 0, 16, 7, 0, 15, 500);
    expect(elapsedOutsideQuiet(q, from, to)).toBe(45_250);
    expect(elapsedOutsideQuiet(resolveQuietHours({ ...overnight, enabled: false }), from, to)).toBe(to.getTime() - from.getTime());
    expect(elapsedOutsideQuiet(q, from, from)).toBe(0);
  });
});
