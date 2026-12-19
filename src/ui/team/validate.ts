// Checks a draft with the team schema and maps each problem to the field it belongs to, plus a few warnings that don't
// make a team invalid but usually mean it won't work as meant.
import { uiProblems, type UiTestSettings } from "../../shared/uitest";
import { startProblems } from "../../shared/role-start";
import { roleSkillWarnings, type SkillsScan } from "../../shared/skills";
import { TeamSchema, type Team } from "../../shared/team";
import { t } from "../i18n";
import { STRINGS } from "../strings";
import type { RoleDraft, TeamDraft } from "./draft";

export interface Issue {
  /** The field the issue belongs to, as a path such as `roles.1.name`; `data-field` carries the same value. */
  field: string;
  level: "error" | "warning";
  message: string;
  /** The field renders this message itself; still count it in the problem list. */
  renderedInline?: true;
}

export interface Check {
  issues: Issue[];
  errors: number;
  warnings: number;
  /** The parsed team when the draft is valid. */
  team: Team | null;
}

const quoted = (message: string) => /"([^"]*)"/.exec(message)?.[1] ?? "";

function errorMessage(path: (string | number | symbol)[], code: string, message: string): string {
  const last = path[path.length - 1];
  if (code === "too_small") {
    if (last === "agent") return t("editor.v.agent");
    if (last === "name") return t("editor.v.roleName");
    if (path[path.length - 2] === "folders") return t("editor.v.folder");
  }
  if (code === "custom") {
    if (message.startsWith("duplicate role name")) return t("editor.v.dupRole", { name: quoted(message) });
    if (message.startsWith("duplicate candidate name")) return t("editor.v.dupCandidate", { name: quoted(message) });
    if (message.includes("has the name of a role")) return t("editor.v.candidateIsRole", { name: quoted(message) });
    if (message.startsWith("a team needs")) return t("editor.v.empty");
  }
  return message;
}

export function skillAgentName(agent: string): string {
  const labels = STRINGS.en.skills.agents;
  return Object.hasOwn(labels, agent) ? labels[agent as keyof typeof labels] : agent;
}

export function roleWarningLines(scan: SkillsScan | null, role: RoleDraft): Partial<Record<"skills" | "mcp", string>> {
  if (!scan) return {};
  const { skill, mcp } = roleSkillWarnings(scan, role);
  return {
    ...(skill.length ? { skills: t("skills.roleSkillMissing", { count: skill.length, names: skill.join(", ") }) } : {}),
    ...(mcp.length ? { mcp: t("skills.roleMcpMissing", { count: mcp.length, names: mcp.join(", "), agent: skillAgentName(role.agent) }) } : {}),
  };
}

export function roleScanIssues(team: TeamDraft, scan: SkillsScan | null): Issue[] {
  return scan ? team.roles.flatMap((role, index) => Object.entries(roleWarningLines(scan, role)).map(([kind, message]) => ({
    field: `roles.${index}.${kind}`, level: "warning", message, renderedInline: true,
  }))) : [];
}

export function checkDraft(team: TeamDraft, scan: SkillsScan | null = null, settings: UiTestSettings | null = null): Check {
  const issues: Issue[] = [];
  const ui = uiProblems(team, settings);
  for (const message of ui.errors) issues.push({ field: "uitest", level: "error", message });
  for (const message of ui.warnings) issues.push({ field: "uitest", level: "warning", message });
  const result = TeamSchema.safeParse(team);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const path = issue.path.map(String);
      // An empty folder entry belongs to the folder list it sits in.
      const field = path[0] === "roles" && path[2] === "folders" ? path.slice(0, 3).join(".") : path[0] === "roles" && (path[2] === "skills" || path[2] === "mcp") && path[3] === "names" ? path.slice(0, 4).join(".") : path.join(".") || "name";
      issues.push({ field, level: "error", message: errorMessage(issue.path, issue.code, issue.message) });
    }
  }
  team.roles.forEach((role, index) => {
    if (!role.instructions.trim()) issues.push({ field: `roles.${index}.instructions`, level: "warning", message: t("editor.v.noInstructions") });
  });
  if (result.success) {
    for (const problem of startProblems(result.data)) {
      const index = result.data.roles.findIndex((role) => role.name === problem.role);
      issues.push({ field: `roles.${index}.start`, level: "error", message: problem.message });
    }
  }
  // Orca passes pi only a provider/id model; a bare id is completed at start when one provider has it.
  const piModel = (runtime: { agent: string; model?: string }, field: string) => {
    if (runtime.agent.trim() === "pi" && runtime.model?.trim() && !runtime.model.includes("/")) issues.push({ field: `${field}.model`, level: "warning", message: t("editor.v.piModel", { model: runtime.model.trim() }) });
  };
  piModel(team.lead, "lead");
  team.roles.forEach((role, index) => piModel(role, `roles.${index}`));
  team.candidates.forEach((candidate, index) => piModel(candidate, `candidates.${index}`));
  if (team.mode === "none" && (team.roles.length || team.candidates.length)) issues.push({ field: "mode", level: "warning", message: t("editor.v.modeNone") });
  if (scan) issues.push(...roleScanIssues(team, scan));
  const errors = issues.filter((issue) => issue.level === "error").length;
  return { issues, errors, warnings: issues.length - errors, team: result.success && !errors ? result.data : null };
}

/** Where an issue is, in words: "Role 2 · frontend". */
export function issuePlace(team: TeamDraft, field: string): string {
  const [head, index] = field.split(".");
  const at = Number(index);
  if (head === "roles" && Number.isInteger(at)) return `${t("editor.where.role", { n: at + 1 })}${team.roles[at]?.name.trim() ? ` · ${team.roles[at]!.name.trim()}` : ""}`;
  if (head === "roles") return t("editor.where.roles");
  if (head === "candidates" && Number.isInteger(at)) return t("editor.where.candidate", { n: at + 1 });
  if (head === "candidates") return t("editor.where.candidates");
  if (head === "lead") return t("editor.where.lead");
  if (head === "mode") return t("editor.where.mode");
  return t("editor.where.team");
}
