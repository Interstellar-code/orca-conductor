import { describe, expect, it } from "vitest";
import { TeamSchema } from "../src/shared/team";

describe("an old team file with a language", () => {
  it("still parses, and the key is dropped", () => {
    const team = TeamSchema.parse({ version: 1, name: "t", goal: "", mode: "team", lead: { agent: "claude" }, roles: [{ name: "api", agent: "claude" }], candidates: [], language: "zh" });
    expect(team).not.toHaveProperty("language");
  });
});
