import { expect, it } from "vitest";
import type { CardEvidence, CheckSummary } from "../src/ui/evidence/data";
import { checkRowText, deletedNote, evidenceLine, thumbState, visibleShots } from "../src/ui/evidence/model";

const evidence: CardEvidence = {
  items: Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, label: `Page ${i}`, step: 12 - i, failed: i === 1, check: 1 })),
  total: 12, source: "Orca browser", recording: { id: "clip", seconds: 12 }, failedStep: 11,
};

it("uses the approval count and tester, with a recording only when supplied", () => {
  expect(evidenceLine(evidence)).toBe("Evidence: 12 screenshots and a 12 s recording from the Orca browser.");
  expect(evidenceLine({ ...evidence, items: [], total: 1, recording: null })).toBe("Evidence: 1 screenshot from the Orca browser.");
  expect(evidenceLine(null)).toBe("No screenshots were recorded for this check.");
});

it.each([[0, 0, 0], [2, 2, 0], [3, 3, 0], [12, 12, 9], [2, 12, 10], [0, 12, 12]])("shows %i available labels in worker order out of %i", (size, total, more) => {
  const items = evidence.items.slice(0, size);
  expect(visibleShots({ items, total, recording: evidence.recording })).toEqual({ shots: items.slice(0, 3), more });
});

it("separates loading, missing and retriable replies from a loaded image", () => {
  expect(thumbState(null)).toBe("loading");
  expect(thumbState({ ok: true, dataUrl: "data:image/png;base64,AAAA" })).toBe("ready");
  expect(thumbState({ ok: true, dataUrl: "" })).toBe("retry");
  expect(thumbState({ ok: false, reason: "missing" })).toBe("missing");
  expect(thumbState({ ok: false, reason: "too-large" })).toBe("retry");
  expect(thumbState({ ok: false, reason: "read-failed" })).toBe("retry");
});

const row: CheckSummary = { check: 1, historicalCount: 3, retired: false, verdict: "sent-back", by: "user" };

it("keeps verdict and count independent of remaining screenshots and retirement", () => {
  expect(checkRowText(row)).toBe("UI check · try 1 · 3 screenshots · sent back by you");
  expect(checkRowText({ ...row, check: 2, historicalCount: 0, verdict: "passed", by: "exit-code" })).toBe("UI check · try 2 · 0 screenshots · passed by exit code");
  expect(checkRowText({ ...row, retired: true })).toBe("UI check · try 1 · 3 screenshots · sent back by you · Retired");
  const unresolved = { ...row, historicalCount: null, verdict: null, by: null };
  expect(checkRowText(unresolved)).toContain("waiting for you");
  expect(checkRowText({ ...unresolved, retired: true })).toBe("UI check · try 1 · screenshot count unknown · Retired");
});

it("names only the saved deletion date and applied period", () => {
  expect(deletedNote({ deletedOn: null, deletedPeriod: null })).toBeNull();
  expect(deletedNote({ deletedOn: "14 Jan", deletedPeriod: "30" })).toBe("Deleted on 14 Jan: Settings › Archive deletes screenshots after 30 days.");
  expect(deletedNote({ deletedOn: "14 Jan", deletedPeriod: "90" })).toContain("after 90 days.");
  expect(deletedNote({ deletedOn: "14 Jan", deletedPeriod: null })).toBe("Deleted on 14 Jan.");
});
