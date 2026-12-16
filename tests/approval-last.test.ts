import { describe, expect, it } from "vitest";
import { LAST_SHOWN_MS, lastShown, lastText } from "../src/ui/panel/approval-last";

const at = "2026-12-08T17:00:00.000Z";
const base = Date.parse(at);
const last = (over: { at?: string; undoable?: boolean } = {}) => ({ at, undoable: false, message: "Brief confirmed", ...over });

describe("lastShown", () => {
  it("shows a fresh message", () => {
    expect(lastShown(last(), base)).toBe(true);
    expect(lastShown(last(), base + LAST_SHOWN_MS - 1)).toBe(true);
  });
  it("hides a message from five minutes ago or more", () => {
    expect(lastShown(last(), base + LAST_SHOWN_MS)).toBe(false);
    expect(lastShown(last(), base + 3_600_000)).toBe(false);
  });
  it("keeps an old message while it can be undone", () => {
    expect(lastShown(last({ undoable: true }), base + 3_600_000)).toBe(true);
  });
  it("does not throw on an invalid or future time", () => {
    expect(lastShown(last({ at: "not a date" }), base)).toBe(false);
    expect(lastShown(last({ at: "not a date", undoable: true }), base)).toBe(true);
    expect(lastShown(last({ at: "2026-12-08T18:00:00.000Z" }), base)).toBe(true);
  });
});

describe("lastText", () => {
  it("adds the age", () => {
    expect(lastText(last(), base + 2 * 60_000)).toBe("Brief confirmed · 2 min ago");
  });
  it("drops the age when the time cannot be read", () => {
    expect(lastText(last({ at: "nope" }), base)).toBe("Brief confirmed");
  });
});
