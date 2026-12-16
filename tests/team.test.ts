import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TeamSchema, serializeTeam, startOf, startSummary, usesStart, renameRoleInStarts, removeRoleFromStarts } from "../src/shared/team";

describe("an old team file with a language", () => {
  it("still parses, and the key is dropped", () => {
    const team = TeamSchema.parse({ version: 1, name: "t", goal: "", mode: "team", lead: { agent: "claude" }, roles: [{ name: "api", agent: "claude" }], candidates: [], language: "zh" });
    expect(team).not.toHaveProperty("language");
  });
});

// Canonical serializer output from 784bc533, before role start was added.
// Two hashes were updated for new text, with the serializer unchanged: plan-draft's when it dropped the retired EGM
// skills, ship's when releases moved to the install branch.
const legacyHashes: Record<string, string> = {
  "m2-bootstrap.team.json": "7c8c68e03e935591ec3bb6ffeed1a8ea9226d747cb504b2ef1ec01cfc497d510",
  "plan-build-omp.team.json": "a01f3f3547fb33e2b378d6bfb95f518674c1f41b642c71987949fcb91d8b0141",
  "plan-build.team.json": "d2feadac359edc5e725fc3a9ce023b378cacdcfb858c04f551c659d852754eea",
  "plan-draft.team.json": "7beeb251808291c767fb5e6bb26ebcaae15a5b2b1586a9b23707891275e9c040",
  "ship.team.json": "a5d102cb442f727b5494072682feee431820f70eda0bb5cc399e4deb7363d132",
  "ui-build.team.json": "9d9c0dd35489bbe6505d1a331fd35f119e838c45dddf28cafcaff62af09873bc",
};

describe("legacy team files", () => {
  it("preserves parsed values and pre-change canonical bytes", () => {
    for (const [file, hash] of Object.entries(legacyHashes)) {
      const team = TeamSchema.parse(JSON.parse(readFileSync(`.conductor/teams/${file}`, "utf8")));
      const serialized = serializeTeam(team);
      expect(team.version).toBe(1);
      expect(team.roles.every((role) => role.start === undefined)).toBe(true);
      expect(TeamSchema.parse(JSON.parse(serialized))).toEqual(team);
      expect(createHash("sha256").update(serialized).digest("hex")).toBe(hash);
    }
  });
});

const base = {
  version: 1,
  name: "team",
  goal: "",
  mode: "team",
  lead: { agent: "the assistant" },
  roles: ["fixer", "tester", "reviewer"].map((name) => ({ name, agent: "the assistant" })),
  candidates: [],
};

describe("role start schema and serialization", () => {
  it.each([
    { kind: "after" as const, roles: ["fixer"], result: "done" as const },
    { kind: "condition" as const, text: "Ready", check: "jev" as const },
    { kind: "condition" as const, text: "Tests pass", check: "command" as const, command: "unit" },
  ])("round-trips a non-lead start as version 2: $kind", (start) => {
    const team = TeamSchema.parse({ ...base, roles: [base.roles[0], { ...base.roles[1], start }] });
    const serialized = serializeTeam(team);
    expect(JSON.parse(serialized)).toMatchObject({ version: 2, roles: [{ name: "fixer" }, { name: "tester", start }] });
    expect(TeamSchema.parse(JSON.parse(serialized))).toEqual({ ...team, version: 2 });
  });

  it("downgrades version 2 without a start, including explicit lead", () => {
    const team = TeamSchema.parse({ ...base, version: 2, roles: [{ ...base.roles[0], start: { kind: "lead" } }] });
    const saved = JSON.parse(serializeTeam(team));
    expect(saved.version).toBe(1);
    expect(saved.roles[0]).not.toHaveProperty("start");
    expect(usesStart(team)).toBe(false);
    expect(startOf(TeamSchema.parse(base).roles[0])).toEqual({ kind: "lead" });
    const absent = JSON.parse(serializeTeam(TeamSchema.parse({ ...base, version: 2 })));
    expect(absent.version).toBe(1);
    expect(absent.roles.every((role: object) => !("start" in role))).toBe(true);
  });

  it.each([
    { ...base, version: 3 },
    { ...base, roles: [{ ...base.roles[0], start: { kind: "unknown" } }] },
    { ...base, roles: [{ ...base.roles[0], start: { kind: "after", roles: "fixer" } }] },
  ])("rejects invalid start shapes and versions", (input) => {
    expect(TeamSchema.safeParse(input).success).toBe(false);
  });

  it("accepts incomplete starts and supplies defaults", () => {
    const team = TeamSchema.parse({
      ...base,
      roles: [
        { ...base.roles[0], start: { kind: "after" } },
        { ...base.roles[1], start: { kind: "condition" } },
      ],
    });
    expect(team.roles[0].start).toEqual({ kind: "after", roles: [], result: "done" });
    expect(team.roles[1].start).toMatchObject({ kind: "condition", text: "", check: "jev" });
  });

  it("summarizes start conditions for the role pill", () => {
    expect(startSummary({ kind: "lead" })).toBe("");
    expect(startSummary({ kind: "after", roles: ["fixer"], result: "done" })).toBe("after fixer is done");
    expect(startSummary({ kind: "after", roles: ["fixer", "tester"], result: "passed" })).toBe("after fixer + tester passes");
    expect(startSummary({ kind: "condition", text: "", check: "jev", command: undefined })).toBe("if: (no condition yet)");
    expect(startSummary({ kind: "condition", text: "x".repeat(49), check: "jev", command: undefined })).toBe(`if: ${"x".repeat(48)}…`);
  });

  it("renames and removes wait references case-insensitively", () => {
    const team = TeamSchema.parse({
      ...base,
      roles: [
        base.roles[0],
        { ...base.roles[1], start: { kind: "after", roles: ["FIXER"], result: "done" } },
        { ...base.roles[2], start: { kind: "after", roles: ["fixer", "tester"], result: "passed" } },
      ],
    });
    const renamed = renameRoleInStarts(team, "Fixer", "builder");
    expect(renamed.roles[1].start).toEqual({ kind: "after", roles: ["builder"], result: "done" });
    expect(renamed.roles[2].start).toEqual({ kind: "after", roles: ["builder", "tester"], result: "passed" });

    const { team: removed, freed } = removeRoleFromStarts(renamed, "BUILDER");
    expect(freed).toEqual(["tester", "reviewer"]);
    expect(removed.roles[1].start).toEqual({ kind: "after", roles: [], result: "done" });
    expect(removed.roles[2].start).toEqual({ kind: "after", roles: ["tester"], result: "passed" });
    expect(team.roles[1].start).toEqual({ kind: "after", roles: ["FIXER"], result: "done" });
  });
});
