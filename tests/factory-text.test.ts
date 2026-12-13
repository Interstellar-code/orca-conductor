import { describe, expect, it } from "vitest";
import type { RunFactory } from "../src/shared/views";
import { factoryParts } from "../src/ui/run/factory-text";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";

function parts(patch: Partial<RunFactory> = {}) {
  return factoryParts({ ...runWaitingOnChecks, ...patch });
}

describe("factoryParts", () => {
  it.each([[1, "Round 1 of 2"], [2, "Round 2 of 2"]])("keeps the base limit at round %i even with extra rounds", (round, text) => {
    expect(parts({ round, extra: 2 })).toMatchObject({ round: text, roundKind: "of", roundTitle: "Each stage may try 2 times; the retry limit is set per stage" });
  });

  it.each([[3, "one"], [4, "two"], [12, "ten"], [13, "11"]])("labels round %i past the base limit without implying an approval", (round, pastWord) => {
    expect(parts({ round, extra: 11 })).toMatchObject({ round: `Round ${round}, ${pastWord} past the limit`, roundKind: "past", roundTitle: "Stage retry limit: 2." });
  });

  it.each([null, 0, -1, 1.5, Infinity, NaN])("omits the round and its tooltip with invalid input %s", (invalid) => {
    for (const patch of [{ round: invalid }, { limit: invalid }]) {
      expect(parts(patch)).toMatchObject({ round: null, roundKind: null, roundTitle: null });
    }
  });

  it("uses the item label first and shows where only when both labels exist", () => {
    expect(parts()).toMatchObject({ item: "#142", rowTitle: "#142 Fix the import timeout", where: "Support › QA", checks: "waiting on checks" });
    expect(parts({ itemLabel: "", blockTitle: null, waitingOn: null })).toMatchObject({ item: "WI-0142", rowTitle: "WI-0142 Fix the import timeout", where: null, checks: null });
    expect(parts({ itemLabel: "", itemId: "", workstreamName: null })).toMatchObject({ item: null, rowTitle: "Fix the import timeout", where: null });
    expect(parts({ itemTitle: "" }).rowTitle).toBe("#142");
    expect(parts({ itemLabel: "", itemId: "", itemTitle: "" }).rowTitle).toBeNull();
  });
});
