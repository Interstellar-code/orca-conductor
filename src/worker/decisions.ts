import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { questionScrubber } from "../shared/decide-question";
import { resolvePoint } from "../shared/jev";
import { resolveCommand } from "../shared/factory-settings";
import { commandVerdict } from "../shared/command-block";
import type { EngineQuestion, ItemFlow, PendingEngineEffect } from "../shared/item-flow";
import type { AppliedReceipt, DecisionEffect } from "../shared/decision-log";
import type { AskDecision, AskedDecision } from "./ask-decision";
import { decisionReceipt, type DecisionEffects } from "./decision-effects";
import type { WorkItems } from "./work-items";
import type { Run } from "../shared/collab";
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
import { acquireWorkLock, SHARED_SAVE_WAIT_MS } from "./work-lock";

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
      const lock = await acquireWorkLock(dir, { stateRoot: dirname(dir), waitMs: SHARED_SAVE_WAIT_MS });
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

  async changedDocs(item: WorkItem): Promise<Extract<EngineQuestion, { point: "docscheck" }>> {
    const path = item.flow?.workspacePath ?? item.workspacePath;
    const empty = { point: "docscheck" as const, files: [], diff: "", baseRevision: "unknown", headRevision: "unknown" };
    if (!path) return empty;
    const baseRevision = await this.resolveBaseline(item, path);
    const headRevision = (await this.git(["rev-parse", "--verify", "HEAD"], path)).trim();
    const files = (await this.git(["diff", "--name-only", "-z", baseRevision, "--", "docs", "*.md"], path)).split("\0").filter(Boolean);
    const scrub = questionScrubber(path);
    const diff = files.length ? scrub(await this.git(["diff", "--no-ext-diff", "--no-textconv", baseRevision, "--", "docs", "*.md"], path)).slice(0, 4000) : "";
    return { point: "docscheck", files: files.map(scrub), diff, baseRevision, headRevision };
  }

  private async decidePlanCheck(item: WorkItem, project: EngineProject, workstream: string, flow: Flow, block: DecisionBlock, visit: string,
    selected?: string): Promise<EngineInput> {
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
    if (selected) {
      const pending = item.flow?.pendingEffect;
      const plans = pending?.type === "ask-decision" && pending.question.point === "plancheck" ? pending.question.plans : null;
      if (!plans || !candidates.includes(selected) || candidates.length !== plans.length || candidates.some((path, i) => path !== plans[i])) {
        return { type: "decision", visit, answer: null, by: "plan-check", detail: "The plan choices changed." };
      }
      selectedPath = selected;
    } else if (candidates.length > 1) {
      return {
        type: "decision", visit, answer: null, by: "plan-check", plans: candidates,
        detail: `Multiple new or changed plan files were found under docs/plans/: ${candidates.join(", ")}.`,
      };
    } else if (candidates.length === 1) {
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
        detail: `${plan.path} [REVIEW_REQUIRED]: Plan must set Review: required and pass the plan review for its exact bytes.`,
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

  async importChoice(item: WorkItem, project: EngineProject, selected: string) {
    const state = item.flow;
    const loaded = state?.workstream && project.flows[state.workstream];
    if (!state?.workstream || !state.visit || !loaded || !("flow" in loaded)) throw new PlanSelectionError("Plan visit changed.");
    const block = loaded.flow.blocks.find(b => b.id === state.block);
    if (block?.kind !== "decision" || block.point !== "plancheck") throw new PlanSelectionError("Plan block changed.");
    const result = await this.decidePlanCheck(item, project, state.workstream, loaded.flow, block, state.visit, selected);
    if (result.type !== "decision") throw new PlanSelectionError("Plan selection failed.");
    return result;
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

type AskEffect = Extract<PendingEngineEffect, { type: "ask-decision" }>;
type EnginePoint = EngineQuestion["point"];
export type DecisionAnswer = Extract<EngineInput, { type: "decision-answer" }> & {
  result: AskedDecision | null; revision: number; binding: string;
};

export function decisionBinding(project: EngineProject, flow: ItemFlow, point: EnginePoint) {
  const { jev, decisions, commands } = project.settings;
  return createHash("sha256").update(JSON.stringify([project.root, project.flows[flow.workstream!], jev, decisions[point],
    point === "cmdcheck" ? commands : null])).digest("hex");
}

export function commandJudge(project: EngineProject, flow: ItemFlow, command: string) {
  const configured = resolveCommand(project.settings.commands, command, flow.workstream!);
  return configured?.judge ?? "exit";
}

export interface EngineDecisionDeps {
  decider: Decider;
  log?(message: string): void;
  askDecision: AskDecision;
  live(projectId: string): Promise<boolean>;
  run(id: string): Run | undefined;
  effects: DecisionEffects;
  record(receipt: AppliedReceipt): Promise<unknown>;
}

export function engineDecisions(deps: EngineDecisionDeps, items: WorkItems) {
  const { effects, decider } = deps;
  for (const point of ["plancheck", "exit", "docscheck", "cmdcheck"] as const) {
    effects.register(point, async (effect, { record, save, visitAt, operationId }) => {
      const current = record.itemId && await items.routeSnapshot(record.itemId);
      if (!current || !save || current.item.projectId !== record.projectId || effect.kind !== point) throw new Error("Missing decision subject.");
      const { item, revision } = current;
      if (item.flow?.awaiting?.token === operationId) return { reopenedAt: item.flow.awaiting.at };
      const prior = await items.decisionSnapshot(item.id, record.id);
      if (!prior || prior.visit !== effect.visitId || item.flow?.takenOver || item.status === "ended" || item.status === "shipped") {
        throw new Error("Decision visit no longer available.");
      }
      const { workstream, block } = effect.before;
      await save(item.id, { ...prior, visit: visitAt, seq: (item.flow?.seq ?? prior.seq) + 1, pendingEffect: null,
        awaiting: { kind: "decision", code: "decision-sent-to-you", point, at: visitAt, token: operationId, reason: "Decision undone. Choose the next step." } },
      "needs", visitAt, { expectedRevision: revision, openVisit: { workstream, stage: block, note: "Decision undone", runId: null } });
      return { reopenedAt: visitAt };
    });
  }

  async function prepare(item: WorkItem, project: EngineProject, signal: EngineInput, executionId?: string): Promise<EngineInput> {
    const flow = item.flow!;
    const active = flow.pendingEffect!;
    const loaded = project.flows[flow.workstream!];
    const block = loaded && "flow" in loaded && loaded.flow.blocks.find(b => b.id === flow.block);
    if (!block || !item.projectId) return signal;
    const enabled = (point: EnginePoint) => resolvePoint(point, project.settings).mode !== "off" && deps.live(item.projectId!);
    let question: EngineQuestion | undefined;
    if (signal.type === "decision" && block.kind === "decision" && !signal.answer && block.by !== "lead") {
      if (block.point === "plancheck" && signal.plans && block.by === "rules-then-jev" && await enabled("plancheck")) {
        question = { point: "plancheck", plans: signal.plans };
      } else if (block.point === "docscheck" && !block.rule && await enabled("docscheck")) {
        question = await decider.changedDocs(item);
      }
    } else if (signal.type === "exit-result" && signal.result === "unclear" && active.type === "evaluate-exit"
      && active.how === "checks-then-jev" && await enabled("exit")) {
      const run = deps.run(active.runId);
      if (run) question = { point: "exit", runId: run.id, outcome: run.outcome ?? "unclear",
        taskStatuses: run.tasks.map(task => `${task.id}: ${task.state}`).join("\n") };
    } else if (signal.type === "command-result" && executionId) {
      const command = active.type === "run-command" && active.mode === "check" && active.source === "named" ? active.command
        : active.type === "evaluate-exit" && active.how === "command" && block.kind === "team" ? block.exit.command : undefined;
      if (command) {
        const judge = commandJudge(project, flow, command);
        if ((judge === "jev" || (judge === "exit-then-jev" && (signal.timedOut || signal.exitCode !== 0))) && await enabled("cmdcheck")) {
          question = { point: "cmdcheck", command, executionId, exit: active.type === "evaluate-exit", exitCode: signal.exitCode,
            duration: signal.durationMs, outputTail: signal.outputTail, original: commandVerdict(signal) };
        }
      }
    }
    return question ? { type: "ask-decision", question, effectId: active.id, visit: active.visit,
      binding: decisionBinding(project, flow, question.point) } : signal;
  }

  async function answer(item: WorkItem, revision: number, project: EngineProject, effect: AskEffect): Promise<DecisionAnswer> {
    const { question: q, visit, id: effectId, binding } = effect;
    const last = item.flow?.lastResult;
    const facts = q.point === "exit" ? { outcome: q.outcome, taskStatuses: q.taskStatuses, note: last?.note, fileNames: last?.files.join("\n") }
      : q.point === "docscheck" ? { fileNames: q.files.join("\n"), diff: q.diff } : q;
    const result = await deps.askDecision({ point: q.point, projectId: item.projectId!, repoRoot: project.root, itemId: item.id,
      runId: item.flow?.awaiting?.runId ?? undefined, key: effectId, rule: "undecided", facts });
    const base = { type: "decision-answer" as const, effectId, visit, result, binding, revision, off: result.mode === "off" };
    if (q.point === "docscheck" && result.answer) {
      const current = await decider.changedDocs(item);
      if (q.baseRevision !== current.baseRevision || q.headRevision !== current.headRevision || q.diff !== current.diff
        || q.files.length !== current.files.length || q.files.some((path, i) => current.files[i] !== path)) {
        return { ...base, off: true, answer: null, detail: "The documentation changed during review." };
      }
    }
    if (q.point === "plancheck" && result.answer) {
      const choice = await decider.importChoice(item, project, result.answer);
      return { ...base, off: choice.answer === null, answer: choice.answer, detail: choice.detail, importedPlan: choice.importedPlan };
    }
    return { ...base, answer: result.answer ? result.answer === "pass" || result.answer === "yes" ? "yes" : "no" : null,
      detail: result.answer ? `Jev answered ${result.answer}.` : "No automatic decision." };
  }

  function receipt(item: WorkItem, revision: number, at: string, effect: AskEffect, result: AskedDecision) {
    const flow = item.flow!;
    const q = effect.question;
    const visit = { workstream: flow.workstream!, block: flow.block! };
    const applied = { visitId: effect.visit, afterId: effect.id, startedRunId: null, revision };
    const before = flow.planImport;
    let snapshot: DecisionEffect = { kind: "none" };
    if (result.by === "jev") {
      switch (q.point) {
        case "exit": snapshot = { ...applied, kind: q.point, before: { ...visit, stageRunId: q.runId } }; break;
        case "cmdcheck": snapshot = { ...applied, kind: q.point, before: { ...visit, commandId: q.command, executionId: q.executionId, exitCode: q.exitCode } }; break;
        case "docscheck": snapshot = { ...applied, kind: q.point, before: { ...visit, baseRevision: q.baseRevision, headRevision: q.headRevision, files: q.files } }; break;
        case "plancheck": snapshot = { ...applied, kind: q.point, before: { ...visit, candidates: q.plans, importedPlan: before
          ? { path: before.canonicalPath, digest: before.digest, taskIds: before.labels.map(String) } : null } }; break;
      }
      snapshot = effects.describeEffect(snapshot);
    }
    return decisionReceipt({ point: q.point, projectId: item.projectId!, itemId: item.id, runId: flow.awaiting?.runId ?? null,
      at, revision, commitSequence: revision }, result, snapshot);
  }

  return {
    prepare(item: WorkItem, project: EngineProject, signal: EngineInput, executionId?: string) {
      return prepare(item, project, signal, executionId).catch(() => {
        deps.log?.("Jev question preparation failed. Using the original decision signal.");
        return signal;
      });
    },
    answer(item: WorkItem, revision: number, project: EngineProject, effect: AskEffect): Promise<DecisionAnswer> {
      return answer(item, revision, project, effect).catch(() => {
        deps.log?.(`Jev ${effect.question.point} answer could not be verified. Using the configured fallback.`);
        return { type: "decision-answer", effectId: effect.id, visit: effect.visit, revision, binding: effect.binding,
          answer: null, result: null, off: false, detail: "No verified automatic decision." };
      });
    },
    receipt,
  };
}
