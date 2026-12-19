import { PRESET_TEAMS } from "../../shared/preset-teams";
import { uiRoles, type UiTestSettings } from "../../shared/uitest";
import { blankTeam, candidateHandle, runtimeLabel, teamFromPreset, teamTitle, type Preset } from "../../shared/team";
import { newCandidate, type CandidateDraft, type RoleDraft, type RuntimeDraft, type TeamDraft } from "./draft";
import { t } from "../i18n";
import { checkDraft, type Check } from "./validate";

const withMembers = (team: Pick<TeamDraft, "mode">) => team.mode !== "none";

export const STEPS = [
  { id: "start", value: (team: TeamDraft) => team.name },
  { id: "goal", value: (team: TeamDraft) => team.goal },
  { id: "collab", value: (team: TeamDraft) => team.mode },
  { id: "lead", value: (team: TeamDraft) => team.lead },
  { id: "roles", value: (team: TeamDraft) => team.roles, visible: withMembers },
  { id: "cands", value: (team: TeamDraft) => team.candidates, visible: withMembers },
  { id: "uitest", value: (team: TeamDraft) => uiRoles(team).map(role => role.ui),
    visible: ({ mode, roles }: Pick<TeamDraft, "mode"> & Partial<Pick<TeamDraft, "roles">>) => !!roles && uiRoles({ mode, roles }).length > 0 },
  { id: "review" },
] as const;

export type WizardStep = (typeof STEPS)[number]["id"];

export function stepsFor(team: Pick<TeamDraft, "mode"> & Partial<Pick<TeamDraft, "roles">>): WizardStep[] {
  return STEPS.filter((step) => !("visible" in step) || step.visible(team)).map((step) => step.id);
}

export function changedSteps(saved: TeamDraft, now: TeamDraft): WizardStep[] {
  const changed: WizardStep[] = [];
  for (const step of STEPS) {
    if (!("value" in step)) continue;
    const before = step.value(saved);
    const after = step.value(now);
    if (before !== after && JSON.stringify(before) !== JSON.stringify(after)) changed.push(step.id);
  }
  return changed;
}

export function fileStem(title: string): string {
  return title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}

export function fileNameProblem(name: string, taken: readonly string[], edit: boolean): string {
  if (edit) return "";
  if (!name) return "Pick a file name.";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return "Use lowercase letters, digits and dashes.";
  return taken.includes(name) ? "A team with this name exists." : "";
}

export function presetNameProblem(name: string, taken: readonly string[]): string {
  const folded = name.trim().toLowerCase();
  if (!folded) return "Give the preset a name.";
  return taken.some((title) => title.trim().toLowerCase() === folded) ? "A preset with this name exists." : "";
}

/** Page validity comes from the schema. A legacy empty goal is a warning, not a bad file. */
export function problemsOf(team: TeamDraft, settings?: UiTestSettings): Check {
  const check = checkDraft(team, null, settings);
  for (const issue of check.issues) {
    if (issue.field === "mode" && issue.level === "warning") {
      issue.message = "None starts no members, so the fixed roles are not used.";
    }
  }
  if (!team.goal.trim()) {
    check.issues.push({ field: "goal", level: "warning", message: "Add a goal: it is the brief the lead works from." });
    check.warnings += 1;
  }
  return check;
}

/** Materialize the required dormant member only in the saved version of a solo team. */
export function teamForSave(team: TeamDraft): TeamDraft {
  if (team.roles.some(role => role.ui?.on === false)) {
    return { ...team, roles: team.roles.map(role => {
      if (role.ui?.on !== false) return role;
      const { ui, ...saved } = role;
      return saved;
    }) };
  }
  if (team.mode !== "none" || team.roles.length || team.candidates.length) return team;
  const candidate = { ...newCandidate(team), model: team.lead.model, effort: team.lead.effort };
  return { ...team, candidates: [{ ...candidate, name: candidateHandle(candidate) }] };
}

interface WizardValidation {
  fileName: string;
  /** Existing file stems, without .team.json. */
  taken?: readonly string[];
  /** The draft as loaded, present only in edit mode. */
  saved?: TeamDraft;
}

const FIELD_STEP: Record<string, WizardStep> = { name: "start", goal: "goal", mode: "collab", lead: "lead", roles: "roles", candidates: "cands" };

export function stepProblem(step: WizardStep, team: TeamDraft, { fileName, taken = [], saved }: WizardValidation): string {
  if (step === "uitest") {
    const missing = uiRoles(team).find(role => !role.ui.testers.length);
    return missing ? t("board.teams.ui.pick", { role: missing.name }) : "";
  }
  if (step === "start" || step === "review") {
    const nameProblem = fileNameProblem(fileName, taken, saved !== undefined)
      || (!saved && !team.name.trim() ? "Give the team a name." : "");
    if (nameProblem) return nameProblem;
  }
  if ((step === "goal" || step === "review") && !team.goal.trim() && (!saved || saved.goal.trim())) {
    return "Write the goal: the lead works from it.";
  }
  if (step === "cands" && !team.roles.length && !team.candidates.length) return t("board.teams.wizard.memberRequired");
  // Validate the materialized solo file on Review without changing the draft.
  const issues = checkDraft(step === "review" ? teamForSave(team) : team).issues;
  if (step === "roles" || step === "review") {
    let duplicate = false;
    for (const issue of issues) {
      if (issue.level !== "error") continue;
      const role = /^roles\.(\d+)\.name$/.exec(issue.field);
      if (!role) continue;
      if (!team.roles[Number(role[1])].name.trim()) return "Every role needs a name.";
      duplicate = true;
    }
    if (duplicate) return "Two roles have the same name.";
  }
  return issues.find((issue) => issue.level === "error"
    && !(step === "roles" && issue.field === "roles" && !team.roles.length && !team.candidates.length)
    && (step === "review" || FIELD_STEP[issue.field.split(".", 1)[0]] === step))?.message ?? "";
}

type Usage = readonly { label: string }[] | null;

export function usedText(refs: Usage): string | null {
  if (refs === null) return null;
  if (!refs.length) return "unused";
  return refs.length === 1 ? "1 stage" : `${refs.length} stages`;
}

export function usedLine(refs: Usage, max = 2): string | null {
  if (refs === null) return null;
  if (!refs.length) return "Not used by any stage";
  const shown = max ? refs.slice(0, max) : refs;
  const more = refs.length - shown.length;
  return shown.map((ref) => ref.label).join(", ") + (more ? ` +${more} more` : "");
}

export function teamMeta(team: TeamDraft, stem = "team") {
  return { title: team.name.trim() || stem, mode: team.mode, lead: runtimeLabel(team.lead), roles: team.roles.length, candidates: team.candidates.length };
}

type PresetSource = Pick<Preset, "id" | "team">;
type CopySource = { stem: string; team: TeamDraft };
type StartCard =
  | { kind: "blank"; title: string }
  | { kind: "preset"; title: string; preset: PresetSource }
  | { kind: "copy"; title: string; fileName: string; team: TeamDraft };

export function startCards(presets: readonly PresetSource[], copy?: CopySource): StartCard[] {
  const cards: StartCard[] = [{ kind: "blank", title: "Blank team" }];
  for (const preset of presets) cards.push({ kind: "preset", title: teamTitle(preset.team), preset });
  if (copy) {
    cards.push({
      kind: "copy", title: `Copy of ${copy.stem}`, fileName: `${copy.stem}-copy`,
      team: { ...copy.team, name: `${copy.team.name.trim() || copy.stem} copy` },
    });
  }
  return cards;
}

type Member = { kind: "lead" } | { kind: "role" | "cand"; index: number };
/** The panel holds the full member draft, including fields it does not edit. */
export type MemberPanel =
  | { kind: "lead"; draft: RuntimeDraft }
  | { kind: "role"; index: number; draft: RoleDraft }
  | { kind: "cand"; index: number; draft: CandidateDraft };

export function applyPanel(team: TeamDraft, panel: MemberPanel): TeamDraft {
  if (panel.kind === "lead") return { ...team, lead: panel.draft };
  if (panel.kind === "role") return { ...team, roles: team.roles.map((role, i) => i === panel.index ? panel.draft : role) };
  return { ...team, candidates: team.candidates.map((candidate, i) => i === panel.index ? panel.draft : candidate) };
}

export function removeMember(team: TeamDraft, member: Member): TeamDraft {
  if (member.kind === "lead") return team;
  if (member.kind === "role") return { ...team, roles: team.roles.filter((_, i) => i !== member.index) };
  return { ...team, candidates: team.candidates.filter((_, i) => i !== member.index) };
}

export function blankDraft(): TeamDraft {
  return { ...blankTeam(), candidates: [] };
}

export function fromPreset(preset: PresetSource): { fileName: string; team: TeamDraft } {
  const fileName = PRESET_TEAMS.some(({ id }) => id === preset.id) ? preset.id : fileStem(teamTitle(preset.team));
  return { fileName, team: teamFromPreset({ ...preset, updatedAt: "" }) };
}
