// The eight built-in preset teams: their text against the design's tables, and the handoff the plan-review team
// describes, exercised against the real plan importer.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DECISION_POINT_IDS, defaultFactorySettings, type FactoryCommand } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS, PRESET_TEAM_IDS } from "../src/shared/preset-teams";
import { checkTeam, KNOWN_AGENTS, serializeTeam, type Preset, type Team } from "../src/shared/team";
import { validateFlow } from "../src/shared/workstream-validate";
import type { OrcaWorker } from "../src/worker/adapter";
import { importPlan, resolvePlanTeam } from "../src/worker/plan-import";
import { mutatePresets, resolveNamedTeam, seedPresets } from "../src/worker/teams";

/** The eight slugs the pack must ship, in the order the plan lists them. */
const SLUGS = ["plan-review", "plan-build", "qa-live", "release", "bug-triage", "bug-fix", "ui-polish", "docs-write"];

/** The display name the design gives each team. */
const DISPLAY: Record<string, string> = {
  "plan-review": "Plan review team",
  "plan-build": "Plan build team",
  "qa-live": "Live QA team",
  release: "Release team",
  "bug-triage": "Bug triage team",
  "bug-fix": "Bug fix team",
  "ui-polish": "UI polish team",
  "docs-write": "Docs team",
};

/** The skills the design lists, from Factory.dc.html's SK table. */
const DESIGN_SKILLS = [
  "codegraph", "egm-draft", "egm-review", "test-driven-development", "impeccable", "jev", "archify", "orca-cli", "orchestration", "orca-conductor",
] as const;

/** The design's role table: slug, role, agent, model, effort, folders, expected skills. */
const ROLES: Record<string, { role: string; agent: string; model: string; effort?: string; folders: string[]; skills: string[] }[]> = {
  "plan-review": [
    { role: "planner", agent: "claude", model: "claude-opus-5-5", effort: "high", folders: ["docs/plans/"], skills: ["egm-draft", "codegraph"] },
    { role: "reviewer", agent: "claude", model: "claude-fable-5-2", effort: "max", folders: ["docs/plans/"], skills: ["egm-review"] },
    { role: "egm-check", agent: "claude", model: "claude-sonnet-5-5", effort: "medium", folders: ["docs/plans/"], skills: ["egm-review"] },
  ],
  "plan-build": [
    { role: "builder", agent: "codex", model: "gpt-5.5-codex", effort: "medium", folders: ["src/worker/", "src/shared/"], skills: ["codegraph"] },
    { role: "builder-2", agent: "codex", model: "gpt-5.5-codex", effort: "medium", folders: ["src/ui/"], skills: ["codegraph"] },
    { role: "reviewer", agent: "claude", model: "claude-fable-5-2", effort: "max", folders: [], skills: ["codegraph", "test-driven-development"] },
    { role: "tester", agent: "gemini", model: "gemini-2.5-pro", folders: ["tests/"], skills: ["orca-cli"] },
  ],
  "qa-live": [
    { role: "tester", agent: "gemini", model: "gemini-2.5-pro", folders: ["dev/"], skills: ["orca-cli"] },
    { role: "evidence", agent: "claude", model: "claude-sonnet-5-5", effort: "medium", folders: [], skills: ["orca-cli"] },
    { role: "reviewer", agent: "claude", model: "claude-opus-5-5", effort: "high", folders: [], skills: ["codegraph"] },
  ],
  release: [
    { role: "releaser", agent: "claude", model: "claude-opus-5-5", effort: "medium", folders: [], skills: [] },
  ],
  "bug-triage": [
    { role: "tracer", agent: "claude", model: "claude-sonnet-5-5", effort: "medium", folders: [], skills: ["codegraph"] },
    { role: "sizer", agent: "claude", model: "claude-haiku-5-5", effort: "low", folders: [], skills: [] },
  ],
  "bug-fix": [
    { role: "fixer", agent: "codex", model: "gpt-5.5-codex", effort: "medium", folders: [], skills: ["codegraph"] },
    { role: "reviewer", agent: "claude", model: "claude-fable-5-2", effort: "max", folders: [], skills: [] },
    { role: "tester", agent: "gemini", model: "gemini-2.5-pro", folders: ["tests/"], skills: [] },
  ],
  "ui-polish": [
    { role: "designer", agent: "claude", model: "claude-sonnet-5-5", effort: "medium", folders: ["src/ui/"], skills: ["impeccable"] },
    { role: "builder", agent: "codex", model: "gpt-5.5-codex", effort: "medium", folders: ["src/ui/"], skills: [] },
    { role: "checker", agent: "claude", model: "claude-haiku-5-5", effort: "low", folders: ["dev/"], skills: [] },
  ],
  "docs-write": [
    { role: "writer", agent: "claude", model: "claude-sonnet-5-5", effort: "low", folders: ["docs/", "README.md"], skills: ["codegraph"] },
    { role: "reviewer", agent: "claude", model: "claude-haiku-5-5", effort: "low", folders: ["docs/"], skills: [] },
  ],
};

/** The safety sentences the plan says the module appends, and where each one belongs. */
const SAFETY = "Never use git checkout or git stash to undo work, never push, never touch main.";
const RELEASE_GIT_SAFETY = "Never use git checkout or git stash to undo work.";

const bySlug = new Map(PRESET_TEAMS.map((entry) => [entry.id, entry.team]));
const packPresets: Preset[] = PRESET_TEAMS.map(({ id, team }) => ({ id, team, updatedAt: "2026-12-10T00:00:00.000Z" }));

/** Extracts design skill names referenced in instruction text (case-insensitive word match). */
function mentionedSkills(text: string): string[] {
  const lower = text.toLowerCase();
  return DESIGN_SKILLS.filter((skill) => new RegExp(`(?<![a-z0-9-])${skill}(?![a-z0-9-])`).test(lower));
}

describe("the built-in preset teams", () => {
  it("ships exactly the eight slugs the plan names", () => {
    expect([...PRESET_TEAM_IDS]).toEqual(SLUGS);
    expect(PRESET_TEAMS).toHaveLength(8);
    expect(new Set(PRESET_TEAM_IDS).size).toBe(8);
  });

  it("passes the team schema, with a name the design gives it", () => {
    for (const { id, team } of PRESET_TEAMS) {
      const checked = checkTeam(team);
      expect(checked.ok, `${id}: ${checked.ok ? "" : checked.errors.join("; ")}`).toBe(true);
      expect(team.name).toBe(DISPLAY[id]);
      expect(team.version).toBe(1);
    }
  });

  it("gives every team a goal that never holds the lead for the owner", () => {
    for (const { id, team } of PRESET_TEAMS) {
      expect(team.goal, id).not.toMatch(/show the brief|wait for confirmation/i);
      for (const role of team.roles) expect(role.instructions, `${id}/${role.name}`).not.toMatch(/show the brief|wait for confirmation/i);
    }
  });

  it("names no repository of this project, so a preset runs in any project", () => {
    for (const { id, team } of PRESET_TEAMS) {
      const text = [team.goal, ...team.roles.map((role) => role.instructions)].join(" ");
      expect(text, id).not.toMatch(/fork-inventory|Interstellar-code|docs\/releases/);
    }
  });

  it("keeps the design's roles, agents, models, efforts, folders and skills", () => {
    for (const [slug, expected] of Object.entries(ROLES)) {
      const team = bySlug.get(slug)!;
      expect(team.roles.map((role) => role.name), slug).toEqual(expected.map((row) => row.role));
      for (const row of expected) {
        const role = team.roles.find((entry) => entry.name === row.role)!;
        expect(role.agent, `${slug}/${row.role}`).toBe(row.agent);
        expect(role.model, `${slug}/${row.role}`).toBe(row.model);
        expect(role.effort, `${slug}/${row.role}`).toBe(row.effort);
        expect(role.folders, `${slug}/${row.role}`).toEqual(row.folders);
        expect(KNOWN_AGENTS).toContain(role.agent);
        expect(mentionedSkills(role.instructions).sort(), `${slug}/${row.role}`).toEqual([...row.skills].sort());
      }
    }
  });

  it("gives every team a lead the design names, in a chat or a terminal as the design's rule says", () => {
    const leads: Record<string, { agent: string; model: string; effort?: string; surface: string; skills: string[] }> = {
      "plan-review": { agent: "claude", model: "claude-opus-5-5", effort: "high", surface: "chat", skills: ["orchestration"] },
      "plan-build": { agent: "claude", model: "claude-opus-5-5", effort: "medium", surface: "chat", skills: ["orchestration"] },
      "qa-live": { agent: "claude", model: "claude-sonnet-5-5", effort: "medium", surface: "chat", skills: [] },
      release: { agent: "claude", model: "claude-opus-5-5", effort: "medium", surface: "chat", skills: [] },
      "bug-triage": { agent: "claude", model: "claude-sonnet-5-5", effort: "medium", surface: "chat", skills: [] },
      "bug-fix": { agent: "codex", model: "gpt-5.5-codex", effort: "medium", surface: "chat", skills: ["codegraph"] },
      "ui-polish": { agent: "claude", model: "claude-sonnet-5-5", effort: "medium", surface: "chat", skills: ["impeccable"] },
      "docs-write": { agent: "claude", model: "claude-sonnet-5-5", effort: "low", surface: "chat", skills: [] },
    };
    for (const [slug, expected] of Object.entries(leads)) {
      const team = bySlug.get(slug)!;
      const lead = team.lead;
      expect(lead.agent, slug).toBe(expected.agent);
      expect(lead.model, slug).toBe(expected.model);
      expect(lead.effort, slug).toBe(expected.effort);
      expect(lead.surface, slug).toBe(expected.surface);
      expect(KNOWN_AGENTS).toContain(lead.agent);
      for (const skill of expected.skills) {
        expect(mentionedSkills(team.goal), `${slug} lead skill ${skill}`).toContain(skill);
      }
    }
  });

  it("keeps the design's modes", () => {
    expect(bySlug.get("release")!.mode).toBe("delegation");
    for (const slug of ["plan-review", "plan-build", "qa-live", "bug-triage", "bug-fix", "ui-polish", "docs-write"]) {
      expect(bySlug.get(slug)!.mode, slug).toBe("team");
    }
  });

  it("gives every role a unique name", () => {
    for (const { id, team } of PRESET_TEAMS) {
      const names = team.roles.map((role) => role.name.toLowerCase());
      expect(new Set(names).size, id).toBe(names.length);
      const candidates = team.candidates.map((candidate) => candidate.name.toLowerCase());
      expect(new Set(candidates).size, id).toBe(candidates.length);
      for (const candidate of candidates) expect(names, `${id}/${candidate}`).not.toContain(candidate);
    }
  });

  it("gives every role a relative folder", () => {
    for (const { id, team } of PRESET_TEAMS) {
      for (const role of team.roles) {
        for (const folder of role.folders) {
          expect(folder, `${id}/${role.name}`).not.toMatch(/^[/\\]|^[a-z]:|(^|[/\\])\.\.($|[/\\])/);
          expect(folder, `${id}/${role.name}`).not.toContain("\\");
        }
      }
    }
  });

  it("names only skills the design lists, in the instructions", () => {
    const named = new Set<string>();
    // Hyphenated words in the text that are not skills: a role name, a plan header, two ordinary words.
    const nonSkillHyphenated = ["egm-check", "egm-required", "re-review", "worker-held"];
    for (const { id, team } of PRESET_TEAMS) {
      for (const text of [team.goal, ...team.roles.map((role) => role.instructions)]) {
        for (const skill of mentionedSkills(text)) named.add(skill);
        for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+/g)) {
          const token = match[0].toLowerCase();
          if (nonSkillHyphenated.includes(token)) continue;
          expect(DESIGN_SKILLS, `${id} has unexpected hyphenated skill "${token}"`).toContain(token);
        }
      }
    }
    expect([...named].sort()).toEqual(["codegraph", "egm-draft", "egm-review", "impeccable", "orca-cli", "orchestration", "test-driven-development"]);
  });

  it("asks for egm-draft only in the manual Planning path", () => {
    const planner = bySlug.get("plan-review")!.roles.find((role) => role.name === "planner")!;
    expect(planner.instructions).toMatch(/For manual Planning use egm-draft/);
    expect(planner.instructions).toMatch(/for factory Planning use the plan template without its interactive approval gates/i);
    for (const { id, team } of PRESET_TEAMS) {
      for (const role of team.roles) {
        if (role.name === "planner") continue;
        expect(role.instructions, `${id}/${role.name}`).not.toMatch(/egm-draft/);
      }
    }
    const goal = bySlug.get("plan-review")!.goal;
    expect(goal).toMatch(/For manual Planning, draft with egm-draft\./);
    expect(goal).toMatch(/without egm-draft's interactive section gates/);
  });

  it("states the safety sentences the plan lists, deliberately", () => {
    const build = bySlug.get("plan-build")!;
    expect(build.goal).toContain(SAFETY);
    expect(build.roles.find((role) => role.name === "builder")!.instructions).toContain(SAFETY);
    expect(build.roles.find((role) => role.name === "builder-2")!.instructions).toContain(SAFETY);
    expect(bySlug.get("bug-fix")!.roles.find((role) => role.name === "fixer")!.instructions).toContain(SAFETY);
    expect(bySlug.get("ui-polish")!.roles.find((role) => role.name === "builder")!.instructions).toContain(SAFETY);
    const release = bySlug.get("release")!;
    expect(release.goal).toMatch(/do not autonomously tag, publish or push/i);
    const releaser = release.roles.find((role) => role.name === "releaser")!.instructions;
    expect(releaser).toContain("stop on any failure");
    expect(releaser).toMatch(/Do not autonomously tag, publish or push\./);
    expect(releaser).toContain(RELEASE_GIT_SAFETY);
  });

  it("drops the design's brief-confirmation sentence and fork-inventory clause from the generic Build team", () => {
    const goal = bySlug.get("plan-build")!.goal;
    expect(goal).not.toMatch(/Show the brief to the user and wait for confirmation before kickoff/);
    expect(goal).not.toMatch(/fork inventory/i);
    expect(goal).toContain("Implement an accepted plan from docs/plans/ in this repo");
  });

  it("ends the bug triage goal with the design's sentence", () => {
    expect(bySlug.get("bug-triage")!.goal.endsWith("Do not fix it.")).toBe(true);
  });

  it("keeps the bug triage candidate the design lists", () => {
    const candidate = bySlug.get("bug-triage")!.candidates[0]!;
    expect(candidate.name).toBe("debugger");
    expect(candidate.agent).toBe("claude");
    expect(candidate.model).toBe("claude-opus-5-5");
    expect(candidate.effort).toBe("high");
    expect(candidate.notes).toBe("Add when a trace needs a second look at a crash or a race.");
  });

  it("carries the plan-review team's literal final-byte receipt instructions", () => {
    const team = bySlug.get("plan-review")!;
    const reviewer = team.roles.find((role) => role.name === "reviewer")!;
    const egmCheck = team.roles.find((role) => role.name === "egm-check")!;
    for (const [role, reviewerName] of [[reviewer, "egm"], [egmCheck, "readiness"]] as const) {
      expect(role.instructions).toContain(`reviewer="${reviewerName}"`);
      expect(role.instructions).toContain('type="verdict"');
      expect(role.instructions).toContain('result="pass"');
      expect(role.instructions).toContain("sha256:<64 lowercase hex characters>");
      expect(role.instructions).toContain("Do not write the review file.");
    }
    expect(team.goal).toContain('reviewer="egm"');
    expect(team.goal).toContain('reviewer="readiness"');
    expect(team.goal).toContain('outcome:"fixed"');
    expect(team.goal).toMatch(/outcome:"rejected" or "deferred" with a nonblank reason/);
    expect(team.goal).toMatch(/Serially upsert both verdicts in one replacement regardless of arrival order/);
    expect(team.goal).toMatch(/Replace an existing verdict for the same reviewer and digest on re-review; do not append a duplicate/);
    expect(team.goal).toMatch(/Any edit after freezing invalidates both verdicts/);
  });
});

// ----- The handoff the plan-review team describes, against the real importer.

const plan = `# Reviewed plan
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: plan-review

## Goal
G1: The owner sees a reviewed plan.
## Requirements
1. Record the decisions as pending owner review.
## Decisions
1. Keep the plan's own bytes. (applies to: 1)
## Design
### Review the draft (applies to: 1)
Read the draft as a skeptic.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
none
## Tasks
### 1. Write the draft
- Role: planner
- After: none
- Files: docs/plans/draft.md
- Done when: The draft file exists.
## Acceptance
1. The owner sees the plan.
## Gates
1. The review passes. (proves: G1)
## Not in scope
1. Live deployment.
`;

type VerdictRow = { type: "verdict"; reviewer: string; result: string; digest: string };

const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const verdict = (reviewer: string, text: string, result = "pass"): VerdictRow => ({ type: "verdict", reviewer, result, digest: digest(text) });

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cdp-pack-"));
  await mkdir(join(root, "docs/plans"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const planFile = () => join(root, "docs/plans/build.md");
const reviewFile = () => join(root, "docs/plans/build.review.jsonl");

async function writePlan(text: string): Promise<void> {
  await writeFile(planFile(), text);
}

async function writeReviews(...rows: object[]): Promise<void> {
  await writeFile(reviewFile(), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

/** Single lead writer: replaces an existing verdict for the same reviewer+digest, preserving finding history. */
async function leadUpsertVerdict(next: VerdictRow): Promise<void> {
  const raw = await readFile(reviewFile(), "utf8").catch(() => "");
  const rows = raw.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line) as Record<string, unknown>);
  const index = rows.findIndex((row) => row.type === "verdict" && row.reviewer === next.reviewer && row.digest === next.digest);
  if (index >= 0) rows[index] = next;
  else rows.push(next);
  await writeFile(reviewFile(), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

const importPackPlan = (presets: readonly Preset[] = packPresets) =>
  importPlan({ root, path: "docs/plans/build.md", resolveTeam: (name) => resolvePlanTeam(root, name, presets), source: "lead-draft" });

describe("the plan-review handoff, against the real importer", () => {
  it("imports a plan whose Major finding is disposed and whose bytes carry both verdicts, in either arrival order", async () => {
    await writePlan(plan);
    for (const order of [["egm", "readiness"], ["readiness", "egm"]] as const) {
      await writeReviews(
        { type: "finding", severity: "Major", outcome: "fixed" },
        { type: "finding", severity: "Major", outcome: "rejected", reason: "Covered by design." },
        { type: "finding", severity: "Blocker", outcome: "deferred", reason: "Owned by F8." },
      );
      await leadUpsertVerdict(verdict(order[0], plan));
      expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED" })] });
      await leadUpsertVerdict(verdict(order[1], plan));
      const result = await importPackPlan();
      expect(result).toMatchObject({
        ok: true,
        team: { source: { kind: "preset", presetId: "plan-review" } },
        pending: { plan: { review: "required-passed", digest: digest(plan) } },
      });
    }
  });

  it("rejects a Major finding that only a verdict or a note disposes of", async () => {
    await writePlan(plan);
    await writeReviews(
      { type: "finding", severity: "Major", note: "will fix later" },
      verdict("egm", plan),
      verdict("readiness", plan),
    );
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FINDING" })] });
  });

  it("rejects a disposition that names no reason", async () => {
    await writePlan(plan);
    await writeReviews(
      { type: "finding", severity: "Blocker", outcome: "deferred", reason: "  " },
      verdict("egm", plan),
      verdict("readiness", plan),
    );
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FINDING" })] });
  });

  it("rejects a receipt from an unknown reviewer, even with a valid digest", async () => {
    await writePlan(plan);
    await writeReviews(verdict("assistant", plan), verdict("readiness", plan));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FORMAT" })] });
  });

  it("rejects a receipt with a digest that is not a lowercase sha256", async () => {
    await writePlan(plan);
    await writeReviews({ ...verdict("egm", plan), digest: "sha256:NOTHEX" }, verdict("readiness", plan));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FORMAT" })] });
  });

  it("rejects a second verdict for the same reviewer, so a re-review replaces it instead of appending", async () => {
    await writePlan(plan);
    await writeReviews(verdict("egm", plan), verdict("egm", plan), verdict("readiness", plan));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_DUPLICATE" })] });
  });

  it("replaces a failed verdict with a passing one for the same bytes while preserving finding history", async () => {
    await writePlan(plan);
    await writeReviews({ type: "finding", severity: "Major", outcome: "fixed" });
    await leadUpsertVerdict(verdict("egm", plan, "fail"));
    await leadUpsertVerdict(verdict("readiness", plan, "pass"));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FAILED" })] });

    // Re-review of unchanged bytes: lead replaces the failed egm verdict in place.
    await leadUpsertVerdict(verdict("egm", plan, "pass"));
    const rows = (await readFile(reviewFile(), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows.filter((row) => row.type === "finding")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "verdict")).toHaveLength(2);
    expect(await importPackPlan()).toMatchObject({ ok: true, pending: { plan: { review: "required-passed", digest: digest(plan) } } });
  });

  it("asks for both reviews again when the bytes changed", async () => {
    await writePlan(plan);
    await writeReviews(verdict("egm", plan), verdict("readiness", plan));
    expect(await importPackPlan()).toMatchObject({ ok: true });
    const edited = `${plan}\n`;
    await writePlan(edited);
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED" })] });
    await leadUpsertVerdict(verdict("egm", edited));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED" })] });
    await leadUpsertVerdict(verdict("readiness", edited));
    expect(await importPackPlan()).toMatchObject({ ok: true, pending: { plan: { digest: digest(edited) } } });
  });

  it("prefers a project team override and rejects a task that uses a generic-only role", async () => {
    const projectBuild = checkTeam({
      version: 1,
      name: "Plan build team",
      mode: "team",
      lead: { agent: "the assistant", model: "claude-opus-5-5", effort: "medium" },
      roles: [
        { name: "builder-core", agent: "the assistant", folders: ["src/"], instructions: "Build core." },
        { name: "reviewer", agent: "the assistant", folders: [], instructions: "Review." },
      ],
    });
    if (!projectBuild.ok) throw new Error(projectBuild.errors.join("; "));
    await mkdir(join(root, ".conductor/teams"), { recursive: true });
    await writeFile(join(root, ".conductor/teams/plan-build.team.json"), serializeTeam(projectBuild.team));

    // Generic preset has "builder-2", but the project override does not.
    const genericRolePlan = plan.replace("Team: plan-review", "Team: plan-build").replace("- Role: planner", "- Role: builder-2");
    await writePlan(genericRolePlan);
    await writeReviews(verdict("egm", genericRolePlan), verdict("readiness", genericRolePlan));
    expect(await importPackPlan()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "ROLE_UNKNOWN" })] });

    // Using the winning project override's actual role succeeds and resolves to the project file.
    const projectRolePlan = plan.replace("Team: plan-review", "Team: plan-build").replace("- Role: planner", "- Role: builder-core");
    await writePlan(projectRolePlan);
    await writeReviews(verdict("egm", projectRolePlan), verdict("readiness", projectRolePlan));
    expect(await importPackPlan()).toMatchObject({
      ok: true,
      team: { source: { kind: "file", file: ".conductor/teams/plan-build.team.json" } },
      pending: { roles: ["builder-core"] },
    });
  });
});

// ----- The team's own validity, again, as the importer sees it.

describe("a preset as a team's source", () => {
  it("parses through the team schema, as the editor would", () => {
    for (const { id, team } of PRESET_TEAMS) {
      const checked = checkTeam(JSON.parse(JSON.stringify(team)) as unknown);
      expect(checked.ok, id).toBe(true);
      if (checked.ok) expect(checked.team.name).toBe(DISPLAY[id]);
    }
  });

  it("keeps the same team a preset and a copied project file would carry", () => {
    const team: Team = bySlug.get("bug-fix")!;
    expect(team.roles.map((role) => role.name)).toEqual(["fixer", "reviewer", "tester"]);
    expect(team.roles[0]!.instructions).toContain("Write the failing test, then the fix.");
    expect(team.roles[2]!.folders).toEqual(["tests/"]);
  });
});

// ----- Actual F5.6 flow block references against the pilot checkout's team files and a colliding preset title.

const PILOT_ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("actual F5.6 flow block team references", () => {
  function memoryOrca() {
    const stored = new Map<string, unknown>();
    return {
      storage: {
        get: async (key: string) => (stored.has(key) ? stored.get(key) : null),
        set: async (key: string, value: unknown) => { stored.set(key, value); },
      },
    } as unknown as OrcaWorker;
  }

  it("resolves every Development, Support and Docs flow block with project-file precedence, exact slug before title, and the winning Build roles", async () => {
    const orca = memoryOrca();
    await seedPresets(orca);
    // Add a preset whose title collides with another preset's slug, placed first in storage.
    const colliding: Preset = { id: "p-title-collision", team: { ...bySlug.get("docs-write")!, name: "bug-fix" }, updatedAt: "" };
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: [colliding, ...presets] }));

    const resolvedByFlow = new Map<string, Awaited<ReturnType<typeof resolveNamedTeam>>>();
    for (const preset of FLOW_PRESETS) {
      for (const block of preset.flow.blocks) {
        if (block.kind !== "team") continue;
        const resolved = await resolveNamedTeam(orca, PILOT_ROOT, block.team, "");
        expect(resolved, `${preset.id}/${block.id} (${block.team})`).not.toBeNull();
        resolvedByFlow.set(`${preset.id}:${block.id}:${block.team}`, resolved);
      }
    }

    // Project file .conductor/teams/plan-build.team.json wins over the generic plan-build preset.
    const build = resolvedByFlow.get("development:build:plan-build")!;
    expect(build.source).toEqual({ kind: "file", file: ".conductor/teams/plan-build.team.json" });
    expect(build.team.roles.map((role) => role.name)).toEqual(["builder-core", "builder-ui", "builder-tests-docs", "reviewer"]);

    // Exact preset slug wins over another preset whose title equals that slug.
    // Resolved outside this checkout, whose own bug-fix team file would win over both.
    expect(resolvedByFlow.get("support:fix:bug-fix")!.source).toEqual({ kind: "file", file: ".conductor/teams/bug-fix.team.json" });
    const bugFix = (await resolveNamedTeam(orca, join(tmpdir(), "conductor-no-team-files"), "bug-fix", ""))!;
    expect(bugFix.source).toEqual({ kind: "preset", presetId: "bug-fix" });
    expect(bugFix.team.name).toBe("Bug fix team");

    // Docs flow resolves docs-write to the seeded built-in preset.
    const docsWrite = resolvedByFlow.get("docs:write:docs-write")!;
    expect(docsWrite.source).toEqual({ kind: "preset", presetId: "docs-write" });
    expect(docsWrite.team.name).toBe("Docs team");
  });

  it("reports pick a team when a flow names a missing team", async () => {
    const orca = memoryOrca();
    await seedPresets(orca);
    const docs = FLOW_PRESETS.find((preset) => preset.id === "docs")!.flow;
    const broken = {
      ...docs,
      blocks: docs.blocks.map((block) => (block.kind === "team" ? { ...block, team: "missing-team" } : block)),
    };
    const known = new Set<string>();
    for (const block of broken.blocks) {
      if (block.kind === "team" && await resolveNamedTeam(orca, root, block.team, "")) known.add(block.team);
    }
    // The flow's link check resolves, so the only problem left is the missing team.
    const links: FactoryCommand = { id: "links", name: "Link check", line: "npm run docs:links", timeoutMinutes: 10, scope: null };
    const problems = validateFlow(broken, {
      flows: { docs: broken },
      decisionPoints: new Set(DECISION_POINT_IDS),
      gates: defaultFactorySettings().gates,
      workstreamId: "docs",
      hasTeam: (name) => known.has(name),
      resolveCommand: (id) => (id === links.id ? links : undefined),
    });
    expect(problems).toEqual([expect.objectContaining({ code: "PICK_TEAM", text: expect.stringMatching(/pick a team/i) })]);
  });
});
