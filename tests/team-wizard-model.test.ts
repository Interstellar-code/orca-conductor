import { describe, expect, it } from "vitest";
import type { Role, Team } from "../src/shared/team";
import { decodeTeam, encodeTeam, type TeamDraft } from "../src/ui/team/draft";
import {
  applyPanel, blankDraft, changedSteps, fileNameProblem, fileStem, fromPreset, presetNameProblem,
  problemsOf, removeMember, startCards, stepProblem, stepsFor, teamMeta, usedLine, usedText,
} from "../src/ui/team/wizard-model";

const builder: Role = { name: "build", agent: "codex", model: undefined, effort: undefined, folders: ["src"], instructions: "Build the change." };
const reviewer: Role = { name: "review", agent: "claude", model: undefined, effort: undefined, folders: [], instructions: "Review the change." };
const team: Team = {
  version: 1, name: "Delivery", goal: "Ship the change.", mode: "team",
  lead: { agent: "claude", model: "sonnet", effort: "medium" },
  roles: [builder, reviewer], candidates: [{ name: "docs", agent: "claude", model: undefined, effort: undefined, notes: "Documentation" }],
};
const create = { fileName: "delivery" };
const refs = [{ label: "Development › Build" }, { label: "QA › Test" }, { label: "Release › Ship" }];

it("preserves unknown preset provenance fields through editing and encoding", () => {
  const preset = { id: "source", name: "Source", revision: 3, metadata: { origin: "shared" } };
  const decoded = decodeTeam({ kind: "text", text: JSON.stringify({ ...team, preset }) });
  expect(decoded.kind).toBe("team");
  if (decoded.kind !== "team") throw new Error("team did not decode");
  const encoded = encodeTeam({ kind: "team", team: { ...decoded.team, goal: "Changed" } });
  expect(JSON.parse(encoded.text)).toMatchObject({ goal: "Changed", preset });
});

it("opens a v2 team file for editing without dropping its role start rule", () => {
  const start = { kind: "after", roles: ["build"], result: "done" } as const;
  const text = JSON.stringify({ ...team, version: 2, roles: [builder, { ...reviewer, start }] });
  const draft = decodeTeam({ kind: "text", text });
  expect(draft.kind).toBe("team");
  if (draft.kind !== "team") return;
  expect(JSON.parse(encodeTeam({ kind: "team", team: { ...draft.team, goal: "Ship tomorrow." } }).text))
    .toMatchObject({ version: 2, goal: "Ship tomorrow.", roles: [{ name: "build" }, { name: "review", start }] });
});

describe("wizard steps", () => {
  it("skips only member steps in None mode", () => {
    expect(stepsFor(team)).toEqual(["start", "goal", "collab", "lead", "roles", "cands", "review"]);
    expect(stepsFor({ mode: "none" })).toEqual(["start", "goal", "collab", "lead", "review"]);
  });

  it("marks changed blocks, not Review or blocks reconstructed with equal values", () => {
    const edited: TeamDraft = { ...team, goal: "Ship tomorrow.", roles: [{ ...builder }, { ...reviewer, instructions: "Check the tests." }], lead: { ...team.lead } };
    expect(changedSteps(team, edited)).toEqual(["goal", "roles"]);
    expect(changedSteps(team, { ...team, name: "Other", mode: "none", lead: { agent: "pi" }, candidates: [] }))
      .toEqual(["start", "collab", "lead", "cands"]);
    expect(changedSteps(team, structuredClone(team))).toEqual([]);
  });

  it("requires a display name on creation but uses the stem on nameless legacy files", () => {
    const nameless = { ...team, name: " " };
    expect(stepProblem("start", nameless, create)).toBe("Give the team a name.");
    expect(stepProblem("start", nameless, { ...create, saved: nameless })).toBe("");
    expect(teamMeta(nameless, "delivery")).toEqual({
      title: "delivery", mode: "team", lead: "claude/sonnet · medium", roles: 2, candidates: 1,
    });
    expect(problemsOf(nameless).errors).toBe(0);
  });

  it.each([
    ["", "Pick a file name."],
    ["Bad Name", "Use lowercase letters, digits and dashes."],
    ["gpt领导", "Use lowercase letters, digits and dashes."],
    ["delivery", "A team with this name exists."],
  ])("blocks Start for invalid create filename %j", (fileName, message) => {
    expect(stepProblem("start", team, { fileName, taken: ["delivery"] })).toBe(message);
  });

  it("blocks blank goals for creation and clearing, but only warns for a legacy empty goal", () => {
    const legacy = { ...team, goal: "" };
    const empty = { ...team, goal: " \n " };
    expect(stepProblem("goal", empty, create)).toBe("Write the goal: the lead works from it.");
    expect(stepProblem("goal", empty, { ...create, saved: team })).toBe("Write the goal: the lead works from it.");
    expect(stepProblem("goal", empty, { ...create, saved: legacy })).toBe("");
    expect(stepProblem("review", empty, { ...create, saved: legacy })).toBe("");
    expect(problemsOf(legacy)).toMatchObject({ errors: 0, warnings: 1, issues: [
      { field: "goal", level: "warning", message: "Add a goal: it is the brief the lead works from." },
    ] });
  });

  it("blocks unnamed and case-insensitively duplicate fixed roles with step copy", () => {
    expect(stepProblem("roles", { ...team, roles: [{ ...builder, name: " " }] }, create)).toBe("Every role needs a name.");
    expect(stepProblem("roles", { ...team, roles: [builder, { ...reviewer, name: " BUILD " }] }, create)).toBe("Two roles have the same name.");
  });

  it("keeps schema errors on the affected steps and blocks Review", () => {
    const noFolder = { ...team, roles: [{ ...builder, folders: [" "] }] };
    const collision = { ...team, candidates: [{ ...team.candidates[0], name: "build" }] };
    const noLead = { ...team, lead: { agent: " " } };
    expect(stepProblem("roles", noFolder, create)).toBe("A folder can't be empty.");
    expect(stepProblem("cands", collision, create)).toBe("A role is already named “build”; give this candidate another handle.");
    expect(stepProblem("lead", noLead, create)).toBe("Pick an agent.");
    expect(stepProblem("review", collision, create)).toBe("A role is already named “build”; give this candidate another handle.");
    expect(stepProblem("review", { ...noFolder, mode: "none" }, create)).toBe("A folder can't be empty.");
  });

  it("shows None and bare pi model warnings without blocking collaboration, lead, roles or Review", () => {
    const pi = { agent: "pi", model: "bare-model" };
    const draft: TeamDraft = { ...team, mode: "none", lead: pi, roles: [{ ...builder, ...pi, instructions: "" }] };
    const message = "pi takes a provider/id model, such as fluxcode/bare-model (see `pi --list-models`). At start, a model only one provider has is completed for you.";
    expect(problemsOf(draft)).toMatchObject({ errors: 0, warnings: 4, issues: expect.arrayContaining([
      { field: "mode", level: "warning", message: "None starts no members, so the fixed roles are not used." },
      { field: "lead.model", level: "warning", message },
      { field: "roles.0.model", level: "warning", message },
    ]) });
    for (const step of ["collab", "lead", "roles", "review"] as const) expect(stepProblem(step, draft, create)).toBe("");
  });
});

describe("team and preset names", () => {
  it.each([
    ["", "Pick a file name."], ["Bad Name", "Use lowercase letters, digits and dashes."],
    ["gpt领导", "Use lowercase letters, digits and dashes."], ["-build", "Use lowercase letters, digits and dashes."],
    ["build\n", "Use lowercase letters, digits and dashes."], ["delivery", "A team with this name exists."], ["2-build", ""],
  ])("validates ASCII filename %j", (name, message) => {
    expect(fileNameProblem(name, ["delivery"], false)).toBe(message);
  });

  it("does not revalidate a locked filename in edit mode", () => {
    expect(fileNameProblem("delivery", ["delivery"], true)).toBe("");
    expect(fileNameProblem("Legacy Name", [], true)).toBe("");
  });

  it.each([["领导", ""], ["  Build / Test__2 Team  ", "build-test-2-team"], ["队 5", "5"], ["K", ""]])("derives only ASCII from %j", (title, stem) => {
    expect(fileStem(title)).toBe(stem);
  });

  it("rejects blank and case-insensitively taken preset names", () => {
    expect(presetNameProblem(" ", ["Release"])).toBe("Give the preset a name.");
    expect(presetNameProblem(" reLEASE ", ["Release"])).toBe("A preset with this name exists.");
    expect(presetNameProblem("Release review", ["Release"])).toBe("");
  });

  it("copies preset provenance and validates the derived built-in or saved stem, not the preset title or saved id", () => {
    const builtIn = fromPreset({ id: "plan-review", team: { ...team, name: "Planning team" } });
    const saved = fromPreset({ id: "p-abcd1234", team: { ...team, name: "Release QA" } });
    expect(builtIn).toMatchObject({ fileName: "plan-review", team: { preset: { id: "plan-review", name: "Planning team" } } });
    expect(saved).toMatchObject({ fileName: "release-qa", team: { preset: { id: "p-abcd1234", name: "Release QA" } } });
    expect(stepProblem("start", saved.team, { fileName: saved.fileName, taken: ["release-qa"] })).toBe("A team with this name exists.");
    expect(stepProblem("start", saved.team, { fileName: saved.fileName, taken: ["p-abcd1234"] })).toBe("");
    saved.team.roles[0].folders.push("docs");
    expect(team.roles[0].folders).toEqual(["src"]);
  });

  it("starts with an unnamed blank draft and offers only available start sources", () => {
    const draft = blankDraft();
    expect(draft).toMatchObject({ name: "", goal: "", mode: "auto", roles: [], candidates: [] });
    expect(problemsOf(draft).errors).toBe(1);
    const preset = { id: "p-example", team };
    expect(startCards([preset], { stem: "release", team }).map(({ kind, title }) => [kind, title])).toEqual([
      ["blank", "Blank team"], ["preset", "Delivery"], ["copy", "Copy of release"],
    ]);
    expect(startCards([]).map(({ kind }) => kind)).toEqual(["blank"]);
    expect(startCards([], { stem: "legacy", team: { ...team, name: "" } })[1]).toMatchObject({
      kind: "copy", title: "Copy of legacy", fileName: "legacy-copy", team: { name: "legacy copy", goal: team.goal },
    });
  });
});

describe("usage", () => {
  it("distinguishes no use from unavailable use", () => {
    expect([usedText([]), usedText(refs.slice(0, 1)), usedText(refs), usedText(null)])
      .toEqual(["unused", "1 stage", "3 stages", null]);
    expect(usedLine([])).toBe("Not used by any stage");
    expect(usedLine(null)).toBeNull();
  });

  it("shows a bounded stage list and the remaining count", () => {
    expect(usedLine(refs, 2)).toBe("Development › Build, QA › Test +1 more");
    expect(usedLine(refs, 0)).toBe("Development › Build, QA › Test, Release › Ship");
  });
});

describe("member edits", () => {
  it("applies a panel to only the targeted member", () => {
    const updated = { ...reviewer, name: "verify" };
    expect(applyPanel(team, { kind: "role", index: 1, draft: updated }).roles).toEqual([builder, updated]);
    expect(applyPanel(team, { kind: "lead", draft: { agent: "codex" } }).lead).toEqual({ agent: "codex" });
    const candidate = { ...team.candidates[0], notes: "Release notes" };
    expect(applyPanel(team, { kind: "cand", index: 0, draft: candidate }).candidates).toEqual([candidate]);
    expect(team.roles[1].name).toBe("review");
    expect(team.candidates[0].notes).toBe("Documentation");
  });

  it("removes a role or candidate without changing the other list or removing the lead", () => {
    expect(removeMember(team, { kind: "role", index: 0 })).toMatchObject({ roles: [reviewer], candidates: team.candidates });
    expect(removeMember(team, { kind: "cand", index: 0 })).toMatchObject({ roles: team.roles, candidates: [] });
    expect(removeMember(team, { kind: "lead" })).toBe(team);
    expect(team.roles).toEqual([builder, reviewer]);
  });
});
