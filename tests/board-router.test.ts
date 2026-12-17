import { describe, expect, it } from "vitest";
import { boardRouteSchema, routeKey, type BoardRoute } from "../src/shared/board-views";
import { requestMove, type LeaveChoice } from "../src/ui/board/leave-guard";
import { reduce, type BoardState } from "../src/ui/board/router";

const activity = { tab: "activity", item: "WI-1", kind: "automations" } as const;
const runs = { tab: "runs", run: "R-1" } as const;
const digest = { tab: "activity", digest: "2026-12-08-1800" } as const;
const snapshot = { scroll: 240 };
const initial: BoardState<typeof snapshot> = { route: activity, back: null };

function linked() {
  return reduce(initial, { type: "go", route: runs, from: "activity", snapshot }).state;
}

describe("routeKey", () => {
  it("separates all tabs and each supported field from its parent route", () => {
    const routes: BoardRoute[] = [
      { tab: "overview" }, { tab: "inbox" },
      { tab: "approvals" }, { tab: "approvals", card: "1" },
      { tab: "workstreams" }, { tab: "workstreams", workstream: "support" },
      { tab: "workstreams", workstream: "support", block: "qa" },
      { tab: "workstreams", workstream: "support", edit: true },
      { tab: "workstreams", workstream: "support", problems: true },
      { tab: "workstreams", workstream: "support", edit: true, problems: true },
      { tab: "teams" }, { tab: "teams", team: "alpha" }, { tab: "teams", team: "alpha", step: 2 },
      { tab: "runs" }, runs, { tab: "runs", start: true },
      { tab: "archive" }, { tab: "archive", run: "R-1" },
      { tab: "activity" }, activity, { tab: "activity", item: "WI-1" },
      { tab: "activity", run: "R-1" }, { tab: "activity", kind: "automations" },
      digest, { tab: "activity", digest: "2026-12-08-1900" },
      { tab: "settings" }, { tab: "settings", section: "commands" },
      { tab: "settings", section: "commands", command: "lint" },
      { tab: "settings", section: "commands", new: true },
    ];
    expect(new Set(routes.map(routeKey)).size).toBe(routes.length);
  });

  it("is stable across property order and distinguishes punctuation in values", () => {
    expect(routeKey({ kind: "automations", item: "WI-1", tab: "activity" })).toBe(routeKey(activity));
    expect(routeKey({ tab: "activity", item: "x,run:y" }))
      .not.toBe(routeKey({ tab: "activity", item: "x", run: "y" }));
  });
});

it("decodes a saved digest deep link, but not a missing or invalid digest key", () => {
  expect(boardRouteSchema.parse({ tab: "activity", digest: "2026-12-08-1800" })).toEqual(digest);
  expect(boardRouteSchema.safeParse({ tab: "activity", digest: "" }).success).toBe(false);
  expect(boardRouteSchema.safeParse({ tab: "activity", digest: 1800 }).success).toBe(false);
  expect(boardRouteSchema.safeParse({ tab: "archive", digest: digest.digest }).success).toBe(false);
});

describe("board reducer", () => {
  it("degrades an unsupported field to the tab without keeping a partial deep link", () => {
    const route = { tab: "runs", run: "R-1", unsupported: true } as const;
    expect(reduce(initial, { type: "go", route }).state.route).toEqual({ tab: "runs" });
    expect(routeKey(route)).toBe(routeKey({ tab: "runs" }));
  });

  it("has no back chip for unlinked, same-tab, or mismatched-origin moves", () => {
    expect(reduce(linked(), { type: "go", route: activity }).state.back).toBeNull();
    expect(reduce(initial, { type: "go", route: { tab: "activity" }, from: "activity", snapshot }).state.back).toBeNull();
    expect(reduce(initial, { type: "go", route: runs, from: "inbox", snapshot }).state.back).toBeNull();
  });

  it("returns the source route and the snapshot from before the cross-tab link", () => {
    const state = linked();
    expect(state.route).toEqual(runs);
    expect(state.back?.from).toBe("activity");
    expect(reduce(state, { type: "back" })).toEqual({
      state: { route: activity, back: null }, restore: { tab: "activity", snapshot: { scroll: 240 } },
    });
  });

  it("opens a digest within Activity and restores the filtered feed snapshot on Back", () => {
    const { state } = reduce(initial, { type: "go", route: digest, from: "activity", snapshot });
    expect(state.route).toEqual(digest);
    expect(reduce(state, { type: "back" })).toEqual({
      state: { route: activity, back: null }, restore: { tab: "activity", snapshot },
    });
  });

  it("returns to the digest from an item link without creating a Back entry for the same digest", () => {
    const digestState = { route: digest, back: null };
    expect(reduce(digestState, { type: "go", route: digest, from: "activity", snapshot }).state.back).toBeNull();
    const { state } = reduce(digestState, { type: "go", route: { tab: "activity", item: "W1" }, from: "activity", snapshot });
    expect(reduce(state, { type: "back" }).state.route).toEqual(digest);
  });

  it("clears the chip even when clicking the currently selected tab", () => {
    expect(reduce(linked(), { type: "tab", tab: "runs" }).state).toEqual({ route: { tab: "runs" }, back: null });
  });

  it("replaces the chip instead of building a back stack", () => {
    const { state } = reduce(linked(), { type: "go", route: { tab: "inbox" }, from: "runs", snapshot: { scroll: 80 } });
    expect(reduce(state, { type: "back" })).toEqual({
      state: { route: runs, back: null }, restore: { tab: "runs", snapshot: { scroll: 80 } },
    });
  });
});

describe("requestMove", () => {
  it("discards only on confirmation, before moving", async () => {
    const events: string[] = [];
    const guard = { dirty: true, message: "Unsaved", onDiscard: () => { events.push("discard"); } };
    await requestMove(guard, async () => "keep-editing", () => events.push("move"));
    expect(events).toEqual([]);
    await requestMove(guard, async () => "discard", () => events.push("move"));
    expect(events).toEqual(["discard", "move"]);
  });
  it.each(["tab", "go", "worker"])("keeps a dirty draft in place after Keep editing for %s", async (source) => {
    const action = source === "tab" ? { type: "tab", tab: "runs" } as const
      : source === "go" ? { type: "go", route: runs, from: "activity", snapshot } as const
        : { type: "go", route: runs } as const;
    let state = initial;
    await requestMove({ dirty: true, message: "Discard your changes to Support?" }, async () => "keep-editing", () => {
      state = reduce(state, action).state;
    });
    expect(state.route).toEqual(activity);
  });

  it("does not navigate until the dirty guard receives Discard", async () => {
    let choose!: (choice: LeaveChoice) => void;
    const choice = new Promise<LeaveChoice>((resolve) => { choose = resolve; });
    let state = initial;
    const pending = requestMove({ dirty: true, message: "Discard your changes to Support?" }, (message) => {
      expect(message).toBe("Discard your changes to Support?");
      return choice;
    }, () => { state = linked(); });
    expect(state.route).toEqual(activity);
    choose("discard");
    await pending;
    expect(state.route).toEqual(runs);
  });

  it("does not leave when the worker refuses to discard the saved draft backup", async () => {
    let finish!: (result: false) => void;
    const discard = new Promise<false>(resolve => { finish = resolve; });
    let state = initial;
    const move = requestMove({ dirty: true, message: "Discard?", onDiscard: () => discard }, async () => "discard", () => { state = linked(); });
    expect(state.route).toEqual(activity);
    finish(false);
    await move;
    expect(state.route).toEqual(activity);
  });

  it("moves immediately when the guard is clean without asking for confirmation", async () => {
    let state = initial;
    const pending = requestMove({ dirty: false, message: "Discard?" }, () => {
      throw new Error("a clean guard must not ask for confirmation");
    }, () => { state = linked(); });
    expect(state.route).toEqual(runs);
    await pending;
  });
});
