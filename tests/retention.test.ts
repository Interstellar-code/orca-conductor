import { describe, expect, it } from "vitest";
import { planRetention } from "../src/shared/retention";

const now = Date.parse("2026-12-08T17:00:00Z");
const cutoff = "2026-11-08T17:00:00Z";
const old = "2026-11-08T16:59:00Z";
const row = (id: string, endedAt: string | null = old, updatedAt = cutoff) => ({ id, endedAt, updatedAt });

const preview = (overrides: Partial<Parameters<typeof planRetention>[0]> = {}) => planRetention({
  rows: [], closed: [], openRunIds: new Set<string>(), chainKept: new Set<string>(),
  settings: { keepDays: 30, keepAtLeast: 50 }, now, ...overrides,
});
const newest = Array.from({ length: 49 }, (_, n) => row(`active-store-${n}`, cutoff));

describe("planRetention", () => {
  it("keeps everything with the default Forever limit, even beyond the minimum", () => {
    expect(preview({ rows: [row("old")], closed: [...newest, row("recent", cutoff)], settings: { keepDays: null, keepAtLeast: 50 } }))
      .toEqual({ remove: [], keptByMinimum: 0, keptByOpenItem: 0, keptByChain: 0 });
  });

  it("keeps cutoff equality, uses updatedAt when endedAt is missing, and removes only archived runs", () => {
    const eligible = row("older", null, old);
    expect(preview({ rows: [row("boundary", cutoff), eligible], closed: [...newest, row("old but not archived", "2026-11-07T17:00:00Z")] }))
      .toEqual({ remove: [eligible], keptByMinimum: 0, keptByOpenItem: 0, keptByChain: 0 });
  });

  it("counts each protected old row once, with the minimum first, then open items, then chains", () => {
    const removable = row("closed item's run", "2026-11-01T22:00:00Z");
    const min = row("minimum", old);
    const open = row("open", "2026-11-07T22:00:00Z");
    const chain = row("chain", "2026-11-06T22:00:00Z");
    expect(preview({ rows: [removable, min, open, chain], closed: newest,
      openRunIds: new Set([min.id, open.id]), chainKept: new Set([min.id, open.id, chain.id]) }))
      .toEqual({ remove: [removable], keptByMinimum: 1, keptByOpenItem: 1, keptByChain: 1 });
  });

  it("does not consume two minimum slots for a run moving into the archive", () => {
    const min = row("minimum", old);
    const other = row("other", "2026-11-07T22:00:00Z");
    expect(preview({ rows: [min, other], closed: [...newest.slice(1), min] }).remove).toEqual([]);
  });

  it("keeps old runs if an unreadable timestamp makes newest ordering uncertain", () => {
    expect(preview({ rows: [row("old")], closed: [...newest, row("bad", "invalid")] }).remove).toEqual([]);
  });

  it("fails closed for an invalid archive timestamp or pass time", () => {
    const candidates = [row("old"), row("bad", "invalid")];
    const closed = [...newest, row("recent", cutoff)];
    expect(preview({ rows: candidates, closed }).remove).toEqual([]);
    expect(preview({ rows: [row("old")], closed, now: Infinity }).remove).toEqual([]);
  });

  it("orders removals deterministically regardless of archive input order", () => {
    const earlier = row("earlier", "2026-11-01T00:00:00Z");
    const a = row("a", "2026-11-02T00:00:00Z");
    const b = row("b", "2026-11-02T00:00:00Z");
    expect(preview({ rows: [b, a, earlier], closed: [...newest, row("recent", cutoff)] }).remove)
      .toEqual([earlier, a, b]);
    expect(preview({ rows: [a, earlier, b], closed: [...newest, row("recent", cutoff)] }).remove)
      .toEqual([earlier, a, b]);
  });

  it("has no candidates when the project has no archived rows", () => {
    expect(preview({ closed: newest })).toEqual({ remove: [], keptByMinimum: 0, keptByOpenItem: 0, keptByChain: 0 });
  });
});
