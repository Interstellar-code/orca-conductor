import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunListEntry, RunListPage } from "../src/shared/views";
import { StateChip } from "../src/ui/kit";
import { age, collectActiveRuns, collectFactoryRuns, defaultRunsView, otherActiveRuns, rowState, splitRuns, startOfToday } from "../src/ui/panel/runs-model";
import { countBadgeText, STRINGS } from "../src/ui/strings";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";

const now = Date.parse("2026-12-10T12:15:00.000Z");
const entry = (id: string, factory = false): RunListEntry => ({
  id, archived: false, mode: "team", title: id, status: "active", outcome: null, outcomeBy: null,
  endReason: null, createdAt: "2026-12-10T12:00:00.000Z", updatedAt: "2026-12-10T12:00:00.000Z",
  endedAt: null, leadAgentId: "lead", team: "Team", projectId: "project", projectPath: "/project",
  projectName: "Project", tasks: { done: 0, total: 0 }, members: { total: 1, working: 0, attention: 0, failed: 0 },
  ...(factory ? { factory: runWaitingOnChecks } : {}),
});

const page = (entries: RunListEntry[], nextCursor: string | null): RunListPage => ({ entries, total: entries.length, nextCursor });

describe("Runs model", () => {
  it("prioritizes attention and failure over working, and working over idle", () => {
    const base = entry("run");
    expect(rowState(base)).toBe("idle");
    expect(rowState({ members: { ...base.members, working: 1 } })).toBe("working");
    expect(rowState({ members: { ...base.members, working: 1, attention: 1 } })).toBe("needs");
    expect(rowState({ members: { ...base.members, working: 1, failed: 1 } })).toBe("needs");
  });

  it("clamps future ages and floors minutes, hours and days", () => {
    expect(age("2026-12-10T12:16:00.000Z", now)).toBe("0 min");
    expect(age("2026-12-10T12:13:01.000Z", now)).toBe("1 min");
    expect(age("2026-12-10T11:16:00.000Z", now)).toBe("59 min");
    expect(age("2026-12-10T11:15:00.000Z", now)).toBe("1 h");
    expect(age("2026-12-10T10:16:00.000Z", now)).toBe("1 h");
    expect(age("2026-12-09T12:16:00.000Z", now)).toBe("23 h");
    expect(age("2026-12-09T12:15:00.000Z", now)).toBe("1 d");
    expect(age("2026-12-08T12:16:00.000Z", now)).toBe("1 d");
  });

  describe("with alternate catalog copy", () => {
    const english = STRINGS.en;

    beforeEach(() => {
      Object.assign(STRINGS, {
        en: {
          ...english,
          state: { ...english.state, needs: "Owner input required" },
          runs: {
            ...english.runs,
            age: { min: "Minutes elapsed: {{count}}", hour: "Hours elapsed: {{count}}", day: "Days elapsed: {{count}}" },
          },
        },
      });
    });

    afterEach(() => {
      Object.assign(STRINGS, { en: english });
    });

    it.each([
      ["2026-12-10T11:58:00.000Z", "Minutes elapsed: 17"],
      ["2026-12-10T09:15:00.000Z", "Hours elapsed: 3"],
      ["2026-12-08T12:15:00.000Z", "Days elapsed: 2"],
    ])("formats the age of %s using the catalog template", (createdAt, label) => {
      expect(age(createdAt, now)).toBe(label);
    });

    it("renders the catalog label in the state chip", () => {
      expect(renderToStaticMarkup(createElement(StateChip, { state: "needs" }))).toContain(">Owner input required</");
    });
  });

  it("finds local midnight in UTC and Los Angeles", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      expect(startOfToday(now)).toBe("2026-12-10T00:00:00.000Z");
      process.env.TZ = "America/Los_Angeles";
      expect(startOfToday(now)).toBe("2026-12-10T08:00:00.000Z");
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it("deduplicates overlapping cursor pages and finds late factory and pinned runs", async () => {
    const first = Array.from({ length: 50 }, (_, i) => entry(`run-${i}`, i === 0));
    const late = entry("late-factory", true);
    const pinned = entry("late-pin", true);
    const read = vi.fn().mockResolvedValueOnce(page(first, "cursor-2"))
      .mockResolvedValueOnce(page([first[0], late, pinned], null));
    const active = await collectActiveRuns(read, "project", new AbortController().signal);
    expect(read.mock.calls.map(([query]) => query)).toEqual([
      { scope: "live", status: "active", limit: 50, projectId: "project" },
      { scope: "live", status: "active", limit: 50, projectId: "project", cursor: "cursor-2" },
    ]);
    expect(splitRuns(active, false, "late-pin")).toEqual({ entries: [first[0], late], total: 2 });
    expect(splitRuns(active, true, "late-pin")).toEqual({ entries: first, total: 51 });
    expect(splitRuns(active, true, "run-0")).toEqual({ entries: [...first.slice(1), late], total: 51 });
    expect(splitRuns(active, false, "run-1")).toEqual({ entries: [first[0], late, pinned], total: 3 });
  });

  it.each([
    [[], "factory"],
    [[entry("other")], "all"],
    [[entry("factory", true)], "factory"],
    [[entry("other"), entry("factory", true)], "factory"],
  ] as const)("chooses an initial view from all active runs in scope", async (entries, view) => {
    const active = await collectActiveRuns(async () => page([...entries], null), "project", new AbortController().signal);
    expect(defaultRunsView(active)).toBe(view);
  });

  it("counts other active runs across pages without counting the pin or closed checks", async () => {
    const first = Array.from({ length: 50 }, (_, index) => entry(`other-${index}`));
    const factory = entry("factory", true);
    const pin = entry("other-pin");
    const checks: RunListEntry = { ...entry("checks", true), status: "closed" };
    const read = vi.fn().mockResolvedValueOnce(page([factory, ...first.slice(1)], "next"))
      .mockResolvedValueOnce(page([first[1], pin], null))
      .mockResolvedValueOnce(page([checks], null));
    const runs = await collectFactoryRuns(read, "project", new AbortController().signal);
    expect(defaultRunsView(runs)).toBe("factory");
    expect(otherActiveRuns(runs, pin.id)).toBe(49);
    expect(otherActiveRuns(runs, factory.id)).toBe(50);
    expect(otherActiveRuns(runs, null)).toBe(50);
  });

  it("caps both lists at 50 while retaining totals and filling an early pin", async () => {
    const entries = Array.from({ length: 60 }, (_, i) => entry(`factory-${i}`, true));
    const active = await collectActiveRuns(async () => page(entries, null), undefined, new AbortController().signal);
    expect(splitRuns(active, false, null)).toEqual({ entries: entries.slice(0, 50), total: 60 });
    expect(splitRuns(active, true, null)).toEqual({ entries: entries.slice(0, 50), total: 60 });
    expect(splitRuns(active, false, entries[0].id)).toEqual({ entries: entries.slice(1, 51), total: 59 });
  });

  it("does not dispatch a later page after cancellation of an in-flight page", async () => {
    const controller = new AbortController();
    let resolvePage!: (value: RunListPage) => void;
    const read = vi.fn().mockResolvedValueOnce(page([entry("first")], "second"))
      .mockImplementationOnce(() => new Promise<RunListPage>((resolve) => { resolvePage = resolve; }));
    const collecting = collectActiveRuns(read, undefined, controller.signal);
    await Promise.resolve();
    controller.abort();
    resolvePage(page([entry("old")], "third"));
    await expect(collecting).rejects.toMatchObject({ name: "AbortError" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it.each([[0, null], [7, "7"], [99, "99"], [120, "99+"]] as const)("formats badge %i", (count, text) => {
    expect(countBadgeText(count)).toBe(text);
  });
});
