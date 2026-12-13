import { execFile } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { EngineInput } from "../shared/engine";
import { planImportSchema, type PlanImportProof } from "../shared/item-flow";
import { evaluateDecisionRule, extractFiles } from "../shared/routing";
import type { WorkItem } from "../shared/work-items";
import { qualifyFlowTarget, type Flow, type FlowBlock } from "../shared/workstream-flow";
import { writeAtomic } from "./atomic-write";
import type { EngineProject } from "./engine";
import { formatPlanErrors, importPlan, readPlanDigest, type ResolvedPlanTeam } from "./plan-import";
import type { TeamSource } from "./store";
import { acquireWorkLock } from "./work-lock";

type DecisionBlock = Extract<FlowBlock, { kind: "decision" }>;
type CanonicalTeamSource = Exclude<TeamSource, { kind: "inline" }>;

export interface PlanSelectionRecord {
  workspacePath: string;
  baseline: string;
  selectedPath: string | null;
}

const selectionsSchema = z.object({
  version: z.literal(1),
  selections: z.record(z.string(), z.object({
    workspacePath: z.string().min(1),
    baseline: z.string().min(1),
    selectedPath: z.string().refine(isPlanCandidatePath).nullable(),
  })),
});

class PlanSelectionError extends Error {}

export type GitRunner = (args: string[], cwd: string) => Promise<string>;

export interface DeciderDeps {
  /** Namespace directory for durable candidate selection across rework and restart. */
  dir?: string;
  /** Resolve a team name or path from the project root checkout (never from the worktree). */
  resolveTeam: (projectRoot: string, name: string) => Promise<ResolvedPlanTeam | null>;
  /** Durable item-worktree starting HEAD (e.g. from verified StageBinding). Falls back to recorded/current HEAD. */
  baselineFor?: (item: WorkItem, workspacePath: string) => Promise<string | null>;
  /** Optional git runner override for tests. */
  git?: GitRunner;
}

const gitExec = promisify(execFile);
const defaultGit: GitRunner = async (args, cwd) => {
  const { stdout } = await gitExec("git", args, { cwd, timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  return stdout;
};

/** Candidate plan files under docs/plans/, excluding review and resolve artifacts. */
export function isPlanCandidatePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  if (!/^docs\/plans\/[^\\\0]+\.md$/.test(normalized)) return false;
  if (/\.(?:review|resolve)(?:-[^/.]+)?\.md$/i.test(normalized)) return false;
  return true;
}
function sameTeamSource(a: TeamSource, b: CanonicalTeamSource): boolean {
  if (a.kind === "file" && b.kind === "file") return a.file === b.file;
  if (a.kind === "preset" && b.kind === "preset") return a.presetId === b.presetId;
  return false;
}

function formatTeamSource(source: TeamSource): string {
  if (source.kind === "file") return source.file;
  if (source.kind === "preset") return `preset:${source.presetId}`;
  return "inline";
}

function findBuildStage(project: EngineProject, workstream: string, flow: Flow, block: DecisionBlock): Extract<FlowBlock, { kind: "team" }> | null {
  const yesLink = flow.links.find(({ from, on }) => from === block.id && on === "yes");
  if (!yesLink) return null;
  const firstTarget = qualifyFlowTarget(workstream, yesLink.to);
  const firstFlow = project.flows[firstTarget.workstream];
  if (!firstFlow || !("flow" in firstFlow)) return null;
  const firstBlock = firstFlow.flow.blocks.find(({ id }) => id === firstTarget.block);
  if (!firstBlock) return null;
  if (firstBlock.kind === "team") return firstBlock;
  if (firstBlock.kind !== "gate") return null;
  const approvedLink = firstFlow.flow.links.find(({ from, on }) => from === firstBlock.id && on === "approved");
  if (!approvedLink) return null;
  const buildTarget = qualifyFlowTarget(firstTarget.workstream, approvedLink.to);
  const buildFlow = project.flows[buildTarget.workstream];
  if (!buildFlow || !("flow" in buildFlow)) return null;
  const buildBlock = buildFlow.flow.blocks.find(({ id }) => id === buildTarget.block);
  return buildBlock?.kind === "team" ? buildBlock : null;
}
async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export class Decider {
  private readonly git: GitRunner;
  private readonly memory = new Map<string, PlanSelectionRecord>();

  constructor(private readonly deps: DeciderDeps) {
    this.git = deps.git ?? defaultGit;
  }

  private stateFile(): string | null {
    return this.deps.dir ? join(this.deps.dir, "plan-decisions.json") : null;
  }

  private async loadSelections(): Promise<Record<string, PlanSelectionRecord>> {
    const file = this.stateFile();
    if (!file) return Object.fromEntries(this.memory);
    try {
      const raw = await readFile(file, "utf8");
      return selectionsSchema.parse(JSON.parse(raw)).selections;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new PlanSelectionError("Could not read plan-decisions.json. Restore the Plan selection file before retrying.", { cause: error });
    }
  }

  private async saveSelection(key: string, record: PlanSelectionRecord): Promise<void> {
    const file = this.stateFile();
    if (!file) {
      this.memory.set(key, record);
      return;
    }
    const dir = dirname(file);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const lock = await acquireWorkLock(dir, { stateRoot: dirname(dir) });
      try {
        const all = await this.loadSelections();
        all[key] = record;
        await writeAtomic(file, `${JSON.stringify({ version: 1, selections: all }, null, 2)}\n`);
      } finally {
        await lock.release();
      }
    } catch (error) {
      if (error instanceof PlanSelectionError) throw error;
      throw new PlanSelectionError(`Could not save plan-decisions.json: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  /** Lists tracked changes since baseline plus nonignored untracked files under docs/plans/, excluding review/resolve artifacts. */
  async listPlanCandidates(workspacePath: string, baseline: string): Promise<string[]> {
    const [trackedRaw, untrackedRaw] = await Promise.all([
      this.git(["diff", "--name-only", "--diff-filter=ACMR", "-z", baseline, "--", "docs/plans"], workspacePath),
      this.git(["ls-files", "--others", "--exclude-standard", "-z", "--", "docs/plans"], workspacePath),
    ]);
    const candidates = new Set<string>();
    const split = (output: string) => output.split("\0").map((entry) => entry.trim()).filter(Boolean);
    for (const file of [...split(trackedRaw), ...split(untrackedRaw)]) {
      const normalized = file.replace(/\\/g, "/");
      if (isPlanCandidatePath(normalized)) candidates.add(normalized);
    }
    return [...candidates].sort();
  }

  /** Verifies that the selected plan file on disk still matches the exact imported digest before grant or kickoff. */
  async verifyPlanBytes(workspacePath: string, proof: Pick<PlanImportProof, "canonicalPath" | "digest">): Promise<boolean> {
    try {
      return (await readPlanDigest(workspacePath, proof.canonicalPath)) === proof.digest;
    } catch {
      return false;
    }
  }

  private async resolveBaseline(item: WorkItem, workspacePath: string, existing?: PlanSelectionRecord): Promise<string> {
    if (existing && existing.workspacePath === workspacePath && existing.baseline) return existing.baseline;
    const external = await this.deps.baselineFor?.(item, workspacePath);
    if (external) return external;
    return (await this.git(["rev-parse", "--verify", "HEAD"], workspacePath)).trim();
  }

  private async decidePlanCheck(item: WorkItem, project: EngineProject, workstream: string, flow: Flow, block: DecisionBlock, visit: string): Promise<EngineInput> {
    const workspacePath = item.flow?.workspacePath ?? item.workspacePath;
    if (!workspacePath) {
      return { type: "decision", visit, answer: null, by: "plan-check", detail: "No item worktree is available to inspect docs/plans/." };
    }
    const key = `${item.id}:${workstream}`;
    const selections = await this.loadSelections();
    const existing = selections[key]?.workspacePath === workspacePath ? selections[key] : undefined;
    const baseline = await this.resolveBaseline(item, workspacePath, existing);

    let candidates: string[];
    try {
      candidates = await this.listPlanCandidates(workspacePath, baseline);
    } catch (error) {
      return {
        type: "decision", visit, answer: null, by: "plan-check",
        detail: `Could not inspect plan candidates under docs/plans/: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    let selectedPath: string | null = null;
    if (candidates.length > 1) {
      return {
        type: "decision", visit, answer: null, by: "plan-check",
        detail: `Multiple new or changed plan files were found under docs/plans/: ${candidates.join(", ")}.`,
      };
    }
    if (candidates.length === 1) {
      selectedPath = candidates[0]!;
      await this.saveSelection(key, { workspacePath, baseline, selectedPath });
    } else if (existing?.selectedPath && await fileExists(join(workspacePath, existing.selectedPath))) {
      selectedPath = existing.selectedPath;
    } else {
      await this.saveSelection(key, { workspacePath, baseline, selectedPath: null });
      return {
        type: "decision", visit, answer: null, by: "plan-check",
        detail: "No new or changed plan file was found under docs/plans/.",
      };
    }

    const resolveTeam = (name: string) => this.deps.resolveTeam(project.root, name);
    const imported = await importPlan({
      root: workspacePath,
      path: selectedPath,
      phase: undefined,
      entry: undefined,
      source: "lead-draft",
      resolveTeam,
    });
    if (!imported.ok) {
      return { type: "decision", visit, answer: "no", by: "plan-check", detail: formatPlanErrors(imported.errors) };
    }

    const plan = imported.pending.plan;
    if (plan.phase !== null || plan.phases !== null) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `${plan.path} [PLAN_FORM]: Factory Development requires a Tasks-form plan with no Phases section.`,
      };
    }
    if (plan.review !== "required-passed") {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `${plan.path} [REVIEW_REQUIRED]: Plan must set Review: egm-required and pass both EGM and readiness reviews for its exact bytes.`,
      };
    }

    const buildStage = findBuildStage(project, workstream, flow, block);
    if (!buildStage) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: "Plan check has no effective Build team stage after its approval path.",
      };
    }
    const buildTeam = await this.deps.resolveTeam(project.root, buildStage.team)
      ?? (buildStage.team.startsWith("preset:") ? await this.deps.resolveTeam(project.root, buildStage.team.slice("preset:".length)) : null);
    if (!buildTeam) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `The Build stage team ${JSON.stringify(buildStage.team)} could not be resolved from the project root.`,
      };
    }
    if (!sameTeamSource(imported.team.source, buildTeam.source)) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `${plan.path} [TEAM_MISMATCH]: Plan team ${formatTeamSource(imported.team.source)} does not match the effective Build team ${formatTeamSource(buildTeam.source)}.`,
      };
    }

    const bytesMatch = await this.verifyPlanBytes(workspacePath, { canonicalPath: plan.path, digest: plan.digest });
    if (!bytesMatch) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `${plan.path} [PLAN_CHANGED]: Plan bytes changed during validation; re-review the exact saved file.`,
      };
    }

    if (!item.projectId) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: "The work item has no projectId to bind imported plan provenance.",
      };
    }
    const tasks = imported.pending.tasks.map((task) => ({
      title: task.title,
      ...(task.detail !== undefined && { detail: task.detail }),
      ...(task.role !== undefined && { role: task.role }),
      ...(task.after !== undefined && { after: [...task.after] }),
      ...(task.files !== undefined && { files: [...task.files] }),
    }));
    const proof = planImportSchema.safeParse({
      repo: item.projectId,
      canonicalPath: plan.path,
      phase: null,
      digest: plan.digest,
      review: "required-passed",
      labels: plan.labels,
      tasks,
    });
    if (!proof.success) {
      return {
        type: "decision", visit, answer: "no", by: "plan-check",
        detail: `${plan.path} [PLAN_IMPORT]: Imported Tasks-form plan provenance is invalid.`,
      };
    }
    return {
      type: "decision",
      visit,
      answer: "yes",
      by: "plan-check",
      detail: `Validated and imported ${plan.path} (${plan.digest.slice(0, 19)}).`,
      importedPlan: proof.data,
    };
  }

  /** Evaluates a pending `decide` effect for a decision block and returns the engine `decision` input. */
  async decide(item: WorkItem, project: EngineProject): Promise<EngineInput | null> {
    const flowState = item.flow;
    if (!flowState || flowState.pendingEffect?.type !== "decide" || !flowState.visit || !flowState.workstream || !flowState.block) {
      return null;
    }
    const loaded = project.flows[flowState.workstream];
    if (!loaded || !("flow" in loaded)) return null;
    const block = loaded.flow.blocks.find(({ id }) => id === flowState.block);
    if (!block || block.kind !== "decision") return null;
    const visit = flowState.visit;

    if (block.by === "lead") {
      return { type: "decision", visit, answer: null, by: "lead", detail: "M2 decision blocks cannot be answered by a team lead." };
    }
    if (block.point === "plancheck") {
      try {
        return await this.decidePlanCheck(item, project, flowState.workstream, loaded.flow, block, visit);
      } catch (error) {
        if (!(error instanceof PlanSelectionError)) throw error;
        return { type: "decision", visit, answer: null, by: "plan-check", detail: error.message };
      }
    }
    if (block.rule) {
      const files = [...new Set([...extractFiles(`${item.title}\n${item.details}`, project.settings.intake.github.repository), ...(flowState.lastResult?.files ?? [])])];
      const answer = evaluateDecisionRule(block.rule, { kind: item.kind, labels: item.labels, files });
      return {
        type: "decision",
        visit,
        answer: answer === "undecided" ? null : answer,
        by: "rule",
        detail: answer === "undecided" ? "Decision rule was undecided." : `Decision rule answered ${answer}.`,
      };
    }
    return { type: "decision", visit, answer: null, by: "fallback", detail: "No decision rule is configured for this block." };
  }
}
