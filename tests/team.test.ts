import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TeamSchema, parseTeam, serializeTeam, startOf, startSummary, usesStart, renameRoleInStarts, removeRoleFromStarts, tabAliases } from "../src/shared/team";

describe("an old team file with a language", () => {
  it("still parses, and the key is dropped", () => {
    const team = TeamSchema.parse({ version: 1, name: "t", goal: "", mode: "team", lead: { agent: "claude" }, roles: [{ name: "api", agent: "claude" }], candidates: [], language: "zh" });
    expect(team).not.toHaveProperty("language");
  });
});

// Canonical serializer output from 784bc533, before role start was added.
// Hashes were updated for new text, with the serializer unchanged: plan-draft's when it dropped the retired EGM
// skills, ship's when releases moved to the install branch. plan-build's goal is edited by runs in this repo, so its bytes are not pinned.
const legacyHashes: Record<string, string | null> = {
  "m2-bootstrap.team.json": "7c8c68e03e935591ec3bb6ffeed1a8ea9226d747cb504b2ef1ec01cfc497d510",
  "plan-build-omp.team.json": "a01f3f3547fb33e2b378d6bfb95f518674c1f41b642c71987949fcb91d8b0141",
  // Not pinned: runs edit plan-build's goal; schema and round-trip still checked below.
  "plan-build.team.json": null,
  "plan-draft.team.json": "7beeb251808291c767fb5e6bb26ebcaae15a5b2b1586a9b23707891275e9c040",
  "ship.team.json": "7e20624fd638ee44596d9a19c7d18f67c3ad70a048d69a3cf482bdf166ebc7ff",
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
      if (hash !== null) expect(createHash("sha256").update(serialized).digest("hex")).toBe(hash);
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

describe("fixed role UI testing", () => {
  const ui = { on: true, testers: [" orca-browser ", "e2e", "chrome"] };
  const withUi = (value: unknown) => ({ ...base, roles: [base.roles[0], { ...base.roles[1], ui: value }] });

  it("trims picks, preserves the version and omits disabled drafts without mutating them", () => {
    const team = TeamSchema.parse(withUi(ui));
    const saved = JSON.parse(serializeTeam(team));
    expect(saved.version).toBe(1);
    expect(saved.roles[0]).not.toHaveProperty("ui");
    expect(saved.roles[1].ui).toEqual({ on: true, testers: ["orca-browser", "e2e", "chrome"] });
    expect(TeamSchema.parse(saved)).toEqual(team);
    for (const disabled of [{ on: false }, { ...ui, on: false }]) {
      const draft = TeamSchema.parse(withUi(disabled));
      expect(serializeTeam(draft)).toBe(serializeTeam(TeamSchema.parse(withUi(undefined))));
      expect(draft.roles[1].ui?.testers).toEqual("testers" in disabled ? saved.roles[1].ui.testers : []);
    }
  });

  it.each([{ testers: [" "] }, { testers: ["a", " A "] }, { testers: ["a", "b", "c", "d"] }])(
    "reports invalid picks at the list: $testers", ({ testers }) => {
      expect(TeamSchema.safeParse(withUi({ on: true, testers })).error?.issues[0].path).toEqual(["roles", 1, "ui", "testers"]);
    });

  it("rejects missing on, unknown fields, and UI testing outside fixed roles", () => {
    for (const input of [withUi({ testers: [] }), withUi({ ...ui, extra: true }),
      { ...base, lead: { ...base.lead, ui } }, { ...base, candidates: [{ agent: "codex", ui }] }]) {
      expect(TeamSchema.safeParse(input).success).toBe(false);
    }
  });

  it("isolates either position in a shared runtime only when enabled", () => {
    const team = TeamSchema.parse(withUi(ui));
    expect(tabAliases(team)).toEqual({});
    expect(tabAliases({ roles: [...team.roles].reverse() })).toEqual({});
    expect(tabAliases(TeamSchema.parse(withUi({ ...ui, on: false })))).toEqual({ tester: "fixer" });
  });
});

describe("role fallback schema and serialization", () => {
  const fallback = { agent: "claude", model: "sonnet-5.5" };

  it("round-trips only the role's fallback without changing the file version", () => {
    const team = TeamSchema.parse({
      ...base,
      lead: { ...base.lead, fallback },
      candidates: [{ agent: "codex", fallback }],
      roles: [{ ...base.roles[0], fallback }, base.roles[1]],
    });
    const text = serializeTeam(team);
    const saved = JSON.parse(text);
    expect(saved.version).toBe(1);
    expect(saved.roles[0].fallback).toEqual(fallback);
    expect(saved.roles[1]).not.toHaveProperty("fallback");
    expect(saved.lead).not.toHaveProperty("fallback");
    expect(saved.candidates[0]).not.toHaveProperty("fallback");
    expect(parseTeam(text)).toEqual({ ok: true, team });
  });

  it.each([
    { agent: " ", model: "sonnet-5.5" },
    { agent: "claude", model: "" },
    { agent: "claude" },
    { agent: "codex", model: "gpt-5.5" },
  ])("rejects an incomplete or self-referencing fallback %j at the role field", (fallback) => {
    const result = TeamSchema.safeParse({
      ...base,
      roles: [base.roles[0], { ...base.roles[1], agent: "codex", model: "gpt-5.5", fallback }],
    });
    expect(result.error?.issues.map(({ path }) => path)).toEqual([["roles", 1, "fallback"]]);
  });

  it("rejects an explicit default fallback when the role already uses the agent's default", () => {
    const result = TeamSchema.safeParse({
      ...base,
      roles: [base.roles[0], { ...base.roles[1], agent: "codex", fallback: { agent: "codex", model: "default" } }],
    });
    expect(result.error?.issues.map(({ path }) => path)).toEqual([["roles", 1, "fallback"]]);
  });
});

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
