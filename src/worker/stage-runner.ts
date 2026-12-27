import { execFile } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { isChatHandle, surfaceOf } from "../shared/agents";
import { digestBrief } from "../shared/approvals";
import { briefText, createRun, DEFAULT_TEAM_ROUNDS, type FactoryRunLink, type ModelRef, type PendingBrief, type Run } from "../shared/collab";
import type { FactorySettings } from "../shared/factory-settings";
import { checksPass } from "../shared/exit-checks";
import { baseName, validateStateFile } from "../shared/paths";
import * as P from "../shared/prompt";
import { skillStatus, stageSkillProblems, type SkillsScan } from "../shared/skills";
import { buildStageBrief, type StageBriefContext } from "../shared/stage-brief";
import { teamTitle, type Team } from "../shared/team";
import { currentVisit } from "../shared/work-items";
import type { Flow, FlowBlock } from "../shared/workstream-flow";
import { LaunchRefused, type LaunchNote, type OrcaAdapter } from "./adapter";
import { readFactorySettings } from "./factory-settings";
import { checkAgents, leadRuntime } from "./fallback";
import type { LaunchLookup, LaunchReceipt, LaunchRequest } from "./engine";
import { newLaunchId, type FactoryLaunch, type LeadSession, type Store, type TeamSource } from "./store";
import { recordStopIncarnation } from "./stop-cleanup";
import { resolveNamedTeam, teamFiles } from "./teams";

export class StageRefused extends Error {
  constructor(message: string, readonly code: "lead-never-started" | "approval-missing" | "agent-off" | "invalid_settings" | "flow-problems" | "skill-missing" = "lead-never-started") {
    super(message);
  }
}

/** How many pre-launch failures of one stage start the engine retries before it escalates. */
export const PRE_LAUNCH_ATTEMPTS = 3;

export interface StageBinding extends FactoryLaunch {
  effectId: string;
  visit: string;
  workstream: string;
  baseline: string;
  planVisit?: string;
  planGate?: { blockId: string; visitAt: string };
  release?: true;
  releaseRunId?: string;
  successorRunId?: string;
  restart?: Run["restart"];
  skillWarnings?: string;
  acceptedLead?: string;
  signature: string;
}

type BoundLead = Pick<LeadSession, "path" | "projectId" | "brief" | "runLink" | "factory">;

async function secret(dir: string, create: boolean): Promise<Buffer | null> {
  const file = join(dir, "factory-stage.key");
  if (!validateStateFile(file)) {
    if (!create) return null;
    await writeFile(file, randomBytes(32), { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!validateStateFile(file)) return null;
  }
  const key = await readFile(file);
  return key.length === 32 ? key : null;
}

function sign(key: Buffer, lead: BoundLead, binding: Omit<StageBinding, "signature">): Buffer {
  return createHmac("sha256", key).update(JSON.stringify([lead.path, lead.projectId, lead.runLink, lead.brief, binding])).digest();
}

/** The Release run only verifies and reports, so it has no work of its own to commit. */
export function isReleaseStage(factory: FactoryLaunch | undefined): boolean {
  const binding = factory as Partial<StageBinding> | undefined;
  return !!(binding?.release || binding?.releaseRunId);
}

export async function verifyStageBinding(dir: string, lead: BoundLead): Promise<StageBinding | null> {
  const mark = lead.factory as StageBinding | undefined;
  if (!mark?.signature || !/^[0-9a-f]{64}$/.test(mark.signature) || !lead.brief || digestBrief(lead.brief.brief) !== mark.briefDigest) return null;
  const { signature, ...binding } = mark;
  const key = await secret(dir, false);
  return key && timingSafeEqual(sign(key, lead, binding), Buffer.from(signature, "hex")) ? mark : null;
}

export async function noteLaunchAdjustment(adapter: OrcaAdapter, agent: string, note: LaunchNote): Promise<void> {
  if (!note) return;
  const text = note === "chat"
    ? `${agent} takes a model only as a chat; it was started as one.`
    : note === "effort"
      ? `${agent} does not take that effort at launch; it was started with its own default effort.`
      : `${agent} does not take a model at launch; it was started with its own configured model.`;
  await adapter.notify("Conductor", text).catch(() => undefined);
}

export async function launchLead(adapter: OrcaAdapter, input: { path: string; team: Team; model?: string; prompt: string; chatPrompt?: string;
  terminalFallbackPrompt?: string; focus: boolean; strictModel?: boolean; validate?: () => Promise<void> }) {
  const lead = input.team.lead;
  const surface = surfaceOf(lead);
  const args = { path: input.path, agent: lead.agent, model: input.model, effort: lead.effort, prompt: input.prompt,
    chatPrompt: input.chatPrompt, focus: input.focus, surface, ...(input.strictModel && { strictModel: true }) };
  await input.validate?.();
  const started = await adapter.launch(args).catch(async (error: unknown) => {
    if (!(error instanceof LaunchRefused) || surface !== "chat") throw error;
    await input.validate?.();
    return adapter.launch({ ...args, prompt: input.terminalFallbackPrompt ?? input.prompt, chatPrompt: undefined, surface: "terminal" });
  });
  await noteLaunchAdjustment(adapter, lead.agent, started.note);
  return started;
}

type TeamStage = Extract<FlowBlock, { kind: "team" }>;
export type ResolvedStageTeam = { source: Exclude<TeamSource, { kind: "inline" }>; team: Team };
const git = promisify(execFile);
const SKILLS_MAX_AGE_MS = 30 * 60_000;
const SKILLS_REFRESH_BUDGET_MS = 15_000;

export class StageRunner {
  constructor(private readonly deps: { adapter: OrcaAdapter; store: Store; clock: () => string;
    validateLaunch?: (item: LaunchRequest["item"], effect: LaunchRequest["effect"]) => Promise<boolean>;
    readHead?: (path: string) => Promise<string>; resolveModel?: (model: string) => Promise<string>;
    readSettings?: typeof readFactorySettings;
    skillsScan?: { snapshot(): SkillsScan; ensureFresh(maxAgeMs: number, budgetMs: number): Promise<SkillsScan> };
    modelBlockReason?: (model: ModelRef, settings: FactorySettings) => string | undefined }) {}

  async team(root: string, ref: string): Promise<ResolvedStageTeam> {
    const { adapter } = this.deps;
    const file = ref.startsWith(".conductor/teams/") ? (await teamFiles(root)).find(({ file }) => file === ref) : undefined;
    const resolved = file ? file.team && { source: { kind: "file" as const, file: file.file }, team: file.team }
      : await resolveNamedTeam(adapter.orca, root, ref.replace(/^preset:/, ""), "");
    if (!resolved || resolved.source.kind === "inline") throw new StageRefused(`The stage team ${JSON.stringify(ref)} could not be resolved.`, "flow-problems");
    return { source: resolved.source, team: resolved.team };
  }

  private async planning(flow: Flow, block: TeamStage, root: string): Promise<StageBriefContext["planning"]> {
    const check = flow.blocks.find((candidate) => candidate.kind === "decision" && candidate.point === "plancheck"
      && flow.links.some(({ from, to }) => from === block.id && to === candidate.id));
    if (!check) return;
    const gateId = flow.links.find(({ from, on }) => from === check.id && on === "yes")?.to;
    const build = flow.links.find(({ from, on }) => from === gateId && on === "approved")?.to;
    const target = flow.blocks.find((candidate) => candidate.id === build);
    if (target?.kind !== "team") throw new StageRefused("Planning has no effective Build team after the Plan gate.");
    const resolved = await this.team(root, target.team);
    return { source: resolved.source, roles: resolved.team.roles.map(({ name }) => name) };
  }

  private async validate(item: LaunchRequest["item"], effect: LaunchRequest["effect"]) {
    if (item.flow?.uiSource || ((item.flow?.uiGrant || this.deps.validateLaunch) && !await this.deps.validateLaunch?.(item, effect))) {
      throw new StageRefused("The UI release is no longer valid for this stage.");
    }
  }

  async lookup(request: LaunchRequest): Promise<LaunchLookup> {
    await this.validate(request.item, request.effect);
    const { store, adapter } = this.deps;
    for (const lead of store.leads()) {
      const mark = await verifyStageBinding(store.dir, lead);
      if (!mark || mark.effectId !== request.effect.id || mark.visit !== request.effect.visit || mark.itemId !== request.item.id
        || mark.successorRunId !== request.successorRunId) continue;
      if (mark.acceptedLead !== lead.terminalId) {
        // A terminal launch hook runs before acceptance. Only observed host connectivity can promote that record.
        if (isChatHandle(lead.terminalId)) continue;
        const shown = await adapter.runCli<{ terminal: { connected?: boolean } }>(["terminal", "show", "--terminal", lead.terminalId], 15_000).catch(() => null);
        if (shown?.terminal?.connected !== true) continue;
      }
      if (mark.releaseRunId && !store.get(mark.releaseRunId)) await this.registerRelease(lead, mark);
      return { status: "accepted", receipt: { kind: "stage", leadId: lead.terminalId, workspacePath: lead.path, runId: mark.releaseRunId,
        ...(mark.skillWarnings && { skillWarnings: mark.skillWarnings }) } };
    }
    // Nothing reached the host when the earlier attempt failed before launching; try again a few times before escalating.
    const failed = this.preLaunchFailures.get(request.successorRunId ?? request.effect.id) ?? 0;
    return { status: failed > 0 && failed < PRE_LAUNCH_ATTEMPTS ? "not-accepted" : "indeterminate" };
  }

  private async registerRelease(lead: LeadSession, binding: StageBinding) {
    if (!binding.releaseRunId || !lead.brief) throw new StageRefused("The verify-only Release binding is incomplete.");
    const run = createRun({ id: binding.releaseRunId, leadAgentId: lead.terminalId, workspaceId: lead.workspaceId!,
      mode: "delegation", title: lead.brief.brief.title, brief: { ...lead.brief.brief, userConfirmation: "Worker-held factory brief" },
      factoryLink: lead.runLink, now: this.deps.clock() });
    return this.deps.store.create({ ...run, leadCreatedAt: lead.createdAt, factoryVisit: { blockId: binding.blockId, visitAt: binding.visitAt! },
      ...(binding.restart && { restart: binding.restart }) });
  }

  /** Failures before anything reached the host, per effect, so one transient Orca error does not read as an ambiguous launch (#147). */
  private readonly preLaunchFailures = new Map<string, number>();

  async start(request: LaunchRequest): Promise<LaunchReceipt> {
    const progress = { launching: false };
    const id = request.successorRunId ?? request.effect.id;
    try {
      const receipt = await this.begin(request, progress);
      this.preLaunchFailures.delete(id);
      return receipt;
    } catch (error) {
      if (error instanceof LaunchRefused) throw new StageRefused(error.message);
      if (!progress.launching && !(error instanceof StageRefused)) {
        this.preLaunchFailures.set(id, (this.preLaunchFailures.get(id) ?? 0) + 1);
      }
      throw error;
    }
  }

  private async begin({ item, effect, project, admittedAt, model: override, cause, successorRunId, resolvedTeam }: LaunchRequest,
    progress: { launching: boolean }): Promise<LaunchReceipt> {
    if (effect.type !== "start-stage") throw new StageRefused("A stage effect is required.");
    await this.validate(item, effect);
    const { adapter, store, clock, readHead, resolveModel } = this.deps;
    const loaded = project.flows[effect.workstream];
    const flow = loaded && "flow" in loaded ? loaded.flow : null;
    const block = flow?.blocks.find(({ id }) => id === effect.block);
    const visit = currentVisit(item);
    if (!flow || block?.kind !== "team" || !item.projectId || !item.flow || item.flow.visit !== effect.visit
      || visit?.stage !== block.id || visit.workstream !== effect.workstream) throw new StageRefused("The stage no longer matches the current qualified visit.");
    const intent = item.flow.replacement;
    if (successorRunId && (!intent || intent.successorRunId !== successorRunId || intent.visit !== effect.visit || intent.state !== "pending")) {
      throw new StageRefused("The replacement no longer matches the current qualified visit.");
    }
    const before = intent && store.lead(intent.predecessorLeadId);
    if (successorRunId && !before) throw new StageRefused("The predecessor's lead session is missing.");
    const resolved = resolvedTeam ?? await this.team(project.root, block.team);
    const namedTeam = override ? { ...resolved.team, lead: { ...resolved.team.lead, agent: override.agent,
      model: override.model ?? undefined, effort: override.effort ?? undefined } } : resolved.team;
    const config = await (this.deps.readSettings ?? readFactorySettings)(project.root);
    if (!config.ok) throw new StageRefused(`invalid_settings: ${config.error.message}`, "invalid_settings");
    const settings = config.source === "defaults" ? project.settings : config.settings;
    const off = checkAgents(settings, namedTeam);
    if (off.length) throw new StageRefused(`Agent${off.length === 1 ? "" : "s"} ${off.join(", ")} turned off for team ${teamTitle(resolved.team)}.`, "agent-off");
    const unavailable = override && this.deps.modelBlockReason?.(override, settings);
    if (unavailable) throw new StageRefused(unavailable);
    const restart: Run["restart"] = cause ? { cause, fromRunId: intent?.predecessorRunId ?? null,
      from: before ? leadRuntime(before) : leadRuntime({ team: resolved.team }), to: leadRuntime({ team: namedTeam }) } : undefined;
    const incoming = flow.links.filter(({ to, on }) => to === block.id && on === "approved");
    const planGate = flow.blocks.find((candidate) => candidate.kind === "gate" && candidate.purpose === "plan" && incoming.some(({ from }) => from === candidate.id));
    const release = flow.blocks.some((candidate) => candidate.kind === "gate" && candidate.purpose === "release" && incoming.some(({ from }) => from === candidate.id));
    if (release && !project.settings.gates.runReleaseStage) throw new StageRefused("The Release stage is not enabled.");
    const plan = planGate ? item.flow.planImport : undefined;
    const gate = planGate ? item.flow.gateOutcome : undefined;
    const approvedVisit = planGate && item.visits.findLast((entry) => entry.workstream === effect.workstream && entry.stage === planGate.id);
    let authority: FactoryLaunch["authority"];
    if (planGate) {
      if (!plan || plan.repo !== item.projectId || !approvedVisit || !gate?.visit.endsWith(`:${effect.workstream}/${planGate.id}`)
        || (gate.decision !== "approved" && gate.decision !== "skipped")) {
        throw new StageRefused("Reviewed Plan provenance and an approved or skipped Plan visit are required for Build.", "approval-missing");
      }
      if (gate.decision === "skipped") authority = { kind: "skip" };
      else if (gate.approvalId) {
        authority = { kind: "approved", approvalId: gate.approvalId };
        const candidates = store.allRuns().filter((prior) => prior.itemId === item.id && prior.projectId === item.projectId
          && prior.workstream === effect.workstream && prior.block === block.id && prior.plan?.path === plan.canonicalPath
          && prior.plan?.digest === plan.digest && prior.plan?.phase === plan.phase
          && (successorRunId || checksPass(prior).result === "pass")).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        for (const prior of candidates) {
          const priorLead = store.lead(prior.leadAgentId);
          if (!priorLead || (await verifyStageBinding(store.dir, priorLead))?.planVisit !== gate.visit) continue;
          authority = successorRunId && intent
            ? { kind: "replacement", authorizationId: intent.id, priorRunId: prior.id, successorRunId }
            : { kind: "retry", authorizationId: effect.id, priorRunId: prior.id };
          break;
        }
      }
      else throw new StageRefused("Build requires the exact approval from the Plan visit.", "approval-missing");
    }
    const releaseGoal = "Verify and report only. Do not tag, publish, merge, or push. The factory runs the configured release exit command after this run closes.";
    const team = release ? { ...namedTeam, goal: releaseGoal, roles: [], candidates: [] } : namedTeam;
    let skillWarnings: string | undefined;
    if (block.skills.length) {
      const scan = await this.deps.skillsScan?.ensureFresh(SKILLS_MAX_AGE_MS, SKILLS_REFRESH_BUDGET_MS) ?? null;
      const stale = !!scan?.scannedAt && Date.parse(clock()) - Date.parse(scan.scannedAt) > SKILLS_MAX_AGE_MS;
      const problems = stageSkillProblems(scan, block, team, { stageCheck: settings.skills?.stageCheck, replacement: !!successorRunId, stale });
      if (problems.stop) throw new StageRefused(problems.stop, "skill-missing");
      skillWarnings = problems.warnings.join("; ") || undefined;
    }
    const planning = await this.planning(flow, block, project.root);
    const { brief: full } = buildStageBrief(item, flow, block, item.flow.lastResult, effect.round, { planning, release, time: { startedAt: admittedAt } });
    const { userConfirmation: _, ...brief } = full;
    if (successorRunId) brief.requirements.unshift("An earlier lead stopped at a usage limit. Check git status, git log, and finished work first; continue what remains without repeating completed work.");
    if (release) brief.requirements.unshift(releaseGoal);
    const runLink: FactoryRunLink = { itemId: item.id, workstream: effect.workstream, block: block.id, reworkRound: effect.round,
      projectId: item.projectId, workstreamName: flow.name, blockTitle: block.title };
    const pending: PendingBrief = { brief, roles: plan ? [...new Set(plan.tasks.flatMap(({ role }) => role && role !== "lead" ? [role] : []))]
      : resolved.team.roles.map(({ name }) => name), rounds: DEFAULT_TEAM_ROUNDS, reason: effect.note, tasks: plan?.tasks ?? [], planApproval: false,
      seq: 0, at: admittedAt, ...(plan && { plan: { template: "conductor-plan v1", path: plan.canonicalPath, digest: plan.digest,
        phase: plan.phase, phases: null, entry: null, source: "lead-draft", labels: plan.labels, review: plan.review } }) };
    let path = item.flow.workspacePath ?? item.workspacePath;
    let workspaceId: string | null = null;
    if (!path) {
      const name = `factory-${item.id.toLowerCase()}`;
      // A retry after a failure that came after the worktree was created reuses it instead of colliding on the name.
      const existing = (await adapter.listWorkspaces()).find((row) => row.kind === "worktree" && row.projectId === item.projectId
        && (row.name === name || baseName(row.path) === name));
      if (existing) ({ id: workspaceId, path } = existing);
      else {
        const created = await adapter.runCli<{ worktree: { id: string; path: string } }>(["worktree", "create", "--repo", `path:${project.root}`,
          "--name", name], 180_000);
        if (!created.worktree?.path) throw new Error("Orca did not return the factory worktree.");
        ({ id: workspaceId, path } = created.worktree);
      }
    } else {
      workspaceId = (await adapter.listWorkspaces()).find((row) => row.path === path && row.projectId === item.projectId)?.id ?? null;
    }
    if (!workspaceId) throw new StageRefused("The item worktree is no longer a registered project workspace.");
    const earlier = store.leads().find((lead) => lead.path === path && lead.factory?.itemId === item.id);
    const baseline = (earlier && (await verifyStageBinding(store.dir, earlier))?.baseline)
      ?? (readHead ? await readHead(path) : (await git("git", ["rev-parse", "--verify", "HEAD"], { cwd: path, timeout: 5000 })).stdout.trim());
    const key = await secret(store.dir, true);
    if (!key) throw new StageRefused("The factory stage signing key is not available.");
    const delegation = release && team.mode === "delegation";
    const source: TeamSource = release ? { kind: "inline" } : resolved.source;
    const stageSkills = [...block.skills];
    const fields: Omit<StageBinding, "signature"> = { itemId: item.id, blockId: block.id, briefDigest: digestBrief(brief), visitAt: visit.at,
      effectId: effect.id, visit: effect.visit, workstream: effect.workstream, baseline, stageSkills, ...(authority && { authority }),
      ...(gate && { planVisit: gate.visit }), ...(approvedVisit && { planGate: { blockId: approvedVisit.stage, visitAt: approvedVisit.at } }),
      ...(successorRunId && { successorRunId }), ...(restart && { restart }),
      ...(skillWarnings && { skillWarnings }),
      ...(release && { release: true as const }), ...(delegation && { releaseRunId: successorRunId ?? store.newId() }) };
    const scan = this.deps.skillsScan?.snapshot() ?? null;
    const skillNames = new Set(stageSkills);
    const missingNames = new Set(stageSkills.filter((name) => skillStatus(scan, team.lead.agent, name) === "missing"));
    for (const role of team.roles) {
      if (!role.skills) continue;
      for (const name of role.skills.names) {
        skillNames.add(name);
        if (skillStatus(scan, role.agent, name) === "missing") missingNames.add(name);
      }
    }
    const skills = [...skillNames];
    const skillsMissing = [...missingNames];
    const lead = { workspaceId, path, projectId: item.projectId, projectName: baseName(project.root), source, team, mode: null,
      locked: delegation ? "delegation" as const : null, roles: [], brief: pending, runLink, skills, skillsMissing,
      ...(override && { runtime: override }) };
    const factory: StageBinding = { ...fields, signature: sign(key, lead, fields).toString("hex") };
    const launchId = newLaunchId();
    const sourceLabel = resolved.source.kind === "file" ? resolved.source.file : teamTitle(resolved.team);
    let prompt = delegation ? `${briefText(full)}\n\n${brief.requirements[0]}\nWait until the worker registers the Release run, then verify and close it with your result.`
      : `${P.leadStartPrompt(team, sourceLabel, brief.title)}\n\nThis factory stage has a worker-held brief. Do not record a new brief or wait for an owner quote. Run agent-team kickoff with no arguments to start the stage. No person accepts a stage result: when the round is integrated and checked, run agent-team close yourself with the honest outcome.\n\n${briefText(full)}`;
    if (skillsMissing.length) prompt += `\n\nSkills not installed on this Mac: ${skillsMissing.join(", ")}.`;
    const systemPrompt = delegation ? brief.requirements[0]! : P.orchestratorPrompt(team, sourceLabel);
    await store.addLaunch({ id: launchId, kind: "lead", lead: { ...lead, factory }, factory, prompt, systemPrompt, createdAt: clock() });
    const terminalPrompt = `[conductor:${launchId}]\n${prompt}`;
    const chatPrompt = `${P.chatNote(adapter.teamBin)}\n\n${prompt}`;
    const model = team.lead.agent === "pi" && team.lead.model && resolveModel ? await resolveModel(team.lead.model) : team.lead.model;
    progress.launching = true; // From here the host may have accepted the launch.
    const started = await launchLead(adapter, { path, team, model, focus: false, prompt: surfaceOf(team.lead) === "chat" ? chatPrompt : terminalPrompt,
      chatPrompt, terminalFallbackPrompt: terminalPrompt, strictModel: !!override, validate: () => this.validate(item, effect) });
    const accepted = { ...fields, acceptedLead: started.terminalId };
    const session: LeadSession = { ...lead, factory: { ...accepted, signature: sign(key, lead, accepted).toString("hex") } as StageBinding,
      ...(override && started.note === "effort" && { runtime: { ...override, effort: null } }),
      terminalId: started.terminalId, agentSessionId: null, createdAt: clock(), endedAt: null, launchId };
    const bound = store.updateIndex((index) => {
      delete index.launches[launchId];
      const existing = index.leads[started.terminalId];
      index.leads[started.terminalId] = existing ? { ...session, ...existing, factory: session.factory, runtime: session.runtime,
        skills, skillsMissing, launchId, incarnationId: undefined } : session;
    });
    recordStopIncarnation(adapter, store, started.terminalId, path, launchId, bound);
    await bound;
    if (factory.releaseRunId) {
      await this.registerRelease(store.lead(started.terminalId)!, factory);
      await adapter.send(started.terminalId, `Release run ${factory.releaseRunId} is ready. Verify and report only; close the run with your verdict.`);
    }
    return { kind: "stage", leadId: started.terminalId, workspacePath: path, runId: factory.releaseRunId, ...(skillWarnings && { skillWarnings }) };
  }
}
