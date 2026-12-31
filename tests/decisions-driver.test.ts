import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings, type DecisionFallback } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { checkTeam } from "../src/shared/team";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import { Decider, isPlanCandidatePath } from "../src/worker/decisions";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createAskDecision } from "../src/worker/ask-decision";
import { resolvePoint } from "../src/shared/jev";
import { createEngine, type EngineProject, type LaunchReceipt } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createPrChecks, parsePrChecksOutput, pollPrChecks } from "../src/worker/pr-checks";
import { WorkItems } from "../src/worker/work-items";
import { holdWorkLock } from "./held-lock";

const initial = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const projectId = "repo";
const devPreset = FLOW_PRESETS.find((preset) => preset.id === "development")!.flow;
const supportPreset = FLOW_PRESETS.find((preset) => preset.id === "support")!.flow;

const digestOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const verdictRow = (text: string, result: "pass" | "fail" = "pass") =>
  JSON.stringify({ type: "verdict", reviewer: "review", result, digest: digestOf(text) });

function validPlan(overrides: { review?: string; team?: string; headerLine?: string } = {}): string {
  const review = overrides.review ?? "required";
  const team = overrides.team ?? ".conductor/teams/build.team.json";
  return `# Feature Plan
Template: conductor-plan v1
Status: draft
${overrides.headerLine ?? `Review: ${review}`}
Mode: team
Rounds: 2
Plan approval: no
Team: ${team}

## Goal
G1: Ship the feature safely.
## Requirements
1. Keep changes scoped.
## Decisions
1. Reuse existing contracts.
## Design
Update the module cleanly.
## Constraints
1. No extra dependencies.
## Risks
none
## Open Questions
Q1 — Keep default? — blocks: none — pick: yes
## Tasks
### 1. Implement change
- Role: builder
- After: none
- Files: src/feature.ts
- Done when: Focused tests pass.
## Acceptance
1. Feature works end to end.
## Gates
1. Focused tests pass. (proves: G1)
## Not in scope
1. Live publishing.
`;
}

const phasedPlan = validPlan()
  .replace("Team: .conductor/teams/build.team.json\n", "")
  .replace("## Tasks\n### 1.", "## Phases\n### Phase 1: Build\n- Team: .conductor/teams/build.team.json\n- Entry: none\n- Exit: Tests pass.\n#### 1.")
  .replace("## Acceptance", "### Phase 2: Verify\n- Team: .conductor/teams/build.team.json\n- Entry: 1\n- Exit: Done.\n#### 2. Verify\n- Role: builder\n- After: none\n- Files: none\n- Done when: Verified.\n## Acceptance");

function makeTeam(name: string, file: string) {
  const checked = checkTeam({
    version: 1,
    name,
    mode: "team",
    lead: { agent: "the assistant" },
    roles: [{ name: "builder", agent: "the assistant", folders: [], instructions: "Build it." }],
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return { team: checked.team, source: { kind: "file" as const, file } };
}

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

let root: string;
let namespace: string;
let repoDir: string;
let baseline: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;

const buildTeamResolved = makeTeam("Plan Build", ".conductor/teams/build.team.json");
const alternateSameRoles = makeTeam("Other Build", ".conductor/teams/other-build.team.json");

const resolveTeam = vi.fn(async (_projectRoot: string, name: string) => {
  if (name === ".conductor/teams/build.team.json" || name === "Plan Build" || name === "plan-build" || name === "preset:plan-build") {
    return buildTeamResolved;
  }
  if (name === ".conductor/teams/other-build.team.json" || name === "Other Build") {
    return alternateSameRoles;
  }
  return null;
});

beforeEach(async () => {
  resolveTeam.mockClear();
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-decisions-driver-"));
  namespace = join(root, "conductor");
  repoDir = join(root, "worktree");
  await mkdir(join(repoDir, "docs/plans"), { recursive: true });
  gitSync(repoDir, ["init"]);
  gitSync(repoDir, ["config", "user.email", "test@example.com"]);
  gitSync(repoDir, ["config", "user.name", "Test"]);
  await writeFile(join(repoDir, ".gitignore"), "docs/plans/ignored.md\n");
  await writeFile(join(repoDir, "docs/plans/existing.md"), "# Existing plan\n");
  gitSync(repoDir, ["add", "."]);
  gitSync(repoDir, ["commit", "-m", "initial"]);
  baseline = gitSync(repoDir, ["rev-parse", "HEAD"]);

  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function routeItem(
  workstream: string,
  opts: { title?: string; details?: string; labels?: string[]; kind?: "bug" | "feature" | "chore"; block?: string | null } = {},
) {
  const item = await items.create({
    title: opts.title ?? "Test item",
    details: opts.details ?? "",
    labels: opts.labels ?? [],
    kind: opts.kind ?? "feature",
    source: "manual",
    projectId,
  }, initial);
  const operationId = `route-${item.id}`;
  const stage = opts.block ?? "in";
  const receipt = await items.route(item.id, { origin: "intake", operationId, projectId }, initial, () => ({
    outcome: { outcome: "routed", target: { workstream, block: opts.block ?? null }, via: "rule", reason: "Matched" },
    stage,
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item;
}

function makeProject(flows: Record<string, { flow: Flow }>, overrides: { plancheckFallback?: DecisionFallback; routeFallback?: DecisionFallback } = {}): EngineProject {
  const settings = defaultFactorySettings();
  if (overrides.plancheckFallback) settings.decisions.plancheck = { fallback: overrides.plancheckFallback };
  if (overrides.routeFallback) settings.decisions.route = { fallback: overrides.routeFallback };
  return { root: repoDir, settings, flows };
}

function startStage(): LaunchReceipt {
  return { kind: "stage", leadId: "lead-1", workspacePath: repoDir, runId: "R00000001" };
}

async function advanceToPlanCheck(engine: ReturnType<typeof createEngine>, itemId: string) {
  await engine.tick();
  const planning = (await items.get(itemId))!;
  const effect = planning.flow!.pendingEffect!;
  await engine.handle(itemId, {
    type: "stage-closed",
    effectId: effect.id,
    visit: effect.visit,
    runId: "R00000001",
    outcome: "done",
    by: "lead",
    endReason: "lead-closed",
    tasks: [{ state: "done" }],
    note: "Planning finished",
    at: initial,
  });
  const afterClose = (await items.get(itemId))!;
  const exitEffect = afterClose.flow!.pendingEffect!;
  await engine.handle(itemId, {
    type: "exit-result",
    effectId: exitEffect.id,
    visit: exitEffect.visit,
    result: "pass",
    detail: "Planning passed",
  });
  return (await items.get(itemId))!;
}

describe("isPlanCandidatePath", () => {
  it("accepts docs/plans/*.md and excludes review and resolve artifacts", () => {
    expect(isPlanCandidatePath("docs/plans/feature.md")).toBe(true);
    expect(isPlanCandidatePath("docs/plans/sub/feature.md")).toBe(true);
    expect(isPlanCandidatePath("docs/plans/feature.review.jsonl")).toBe(false);
    expect(isPlanCandidatePath("docs/plans/feature.review-state.json")).toBe(false);
    expect(isPlanCandidatePath("docs/plans/feature.review.md")).toBe(false);
    expect(isPlanCandidatePath("docs/plans/feature.resolve.md")).toBe(false);
    expect(isPlanCandidatePath("docs/plans/feature.review-round2.md")).toBe(false);
    expect(isPlanCandidatePath("docs/other/feature.md")).toBe(false);
  });
});

describe("Decider plan check integration", () => {
  it.each([0, 1, 2, 3, 4])("validates the selected plan and asks only for multiple candidates (%i)", async count => {
    const project = makeProject({ development: { flow: devPreset } });
    project.settings.jev = { enabled: true, model: "jev-latest" };
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    const good = "docs/plans/a.md", bad = "docs/plans/b.md";
    const ask = vi.fn(async () => {
      if (count === 4) await rm(join(repoDir, good));
      return { kind: "answer" as const, choice: count === 3 ? bad : good, score: 0.97 };
    });
    const record = vi.fn(async () => {});
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage(),
      observe: (item, project) => decider.decide(item, project),
      decisions: { decider, effects: createDecisionEffects(), live: async () => true, run: () => undefined, record,
        askDecision: createAskDecision({ settings: () => project.settings, resolvePoint, status: async () => ({ mode: "on" }),
          now: () => Date.parse(now), model: { ask }, log: vi.fn(), byDecisionId: async () => null }) } });
    const item = await routeItem("development");
    if (count) {
      await writeFile(join(repoDir, good), validPlan());
      await writeFile(join(repoDir, "docs/plans/a.review.jsonl"), verdictRow(validPlan()));
    }
    if (count > 1) await writeFile(join(repoDir, bad), "invalid");
    if (count > 2) await writeFile(join(repoDir, "docs/plans/c.md"), "invalid");
    await advanceToPlanCheck(engine, item.id);
    await engine.tick();
    if (count > 1) {
      await engine.tick();
      await vi.waitFor(async () => {
        await engine.tick();
        if (count === 4) expect((await items.get(item.id))?.flow?.awaiting?.code).toBe("decision-sent-to-you");
        else expect(record).toHaveBeenCalledTimes(1);
      });
    }
    expect(ask).toHaveBeenCalledTimes(count > 1 ? 1 : 0);
    const flow = (await items.get(item.id))!.flow!;
    if (count === 0 || count === 4) {
      expect(flow.awaiting?.code).toBe("decision-sent-to-you");
      expect(record).not.toHaveBeenCalled();
      expect(flow.planImport).toBeUndefined();
    }
    else if (count === 3) {
      expect(flow.planImport).toBeUndefined();
      expect(flow.block).toBe("plan");
    } else {
      expect(flow.planImport).toMatchObject({ canonicalPath: good, digest: digestOf(validPlan()) });
      expect(flow.awaiting?.code).toBe("gate-waiting");
    }
  });

  it("preserves selections saved concurrently by separate deciders", async () => {
    const project = makeProject({ development: { flow: devPreset } });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });
    const first = await routeItem("development");
    const atCheck = await advanceToPlanCheck(engine, first.id);
    const second = await routeItem("development");
    const path = "docs/plans/feature.md";
    await writeFile(join(repoDir, path), validPlan());
    const deps = { dir: namespace, resolveTeam, baselineFor: async () => baseline };
    await Promise.all([
      new Decider(deps).decide(atCheck, project),
      new Decider(deps).decide({ ...atCheck, id: second.id }, project),
    ]);
    const { selections } = JSON.parse(await readFile(join(namespace, "plan-decisions.json"), "utf8"));
    for (const { id } of [first, second]) {
      expect(selections[`${id}:development`]).toEqual({ workspacePath: repoDir, baseline, selectedPath: path });
    }
  });

  it("saves a plan selection after waiting for another save (#326)", async () => {
    const project = makeProject({ development: { flow: devPreset } });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });
    const item = await routeItem("development");
    const atCheck = await advanceToPlanCheck(engine, item.id);
    await writeFile(join(repoDir, "docs/plans/feature.md"), validPlan());
    const held = await holdWorkLock(namespace, root);
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    await decider.decide(atCheck, project);
    await held.released;
    const { selections } = JSON.parse(await readFile(join(namespace, "plan-decisions.json"), "utf8"));
    expect(selections[`${item.id}:development`]).toMatchObject({ selectedPath: "docs/plans/feature.md" });
  });

  it.each(["{", '{"version":2,"selections":{}}', '{"version":1,"selections":{"item":null}}'])("reports and preserves damaged selection data: %s", async (contents) => {
    const project = makeProject({ development: { flow: devPreset } });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });
    const item = await routeItem("development");
    const atCheck = await advanceToPlanCheck(engine, item.id);
    const file = join(namespace, "plan-decisions.json");
    await writeFile(file, contents);
    await writeFile(join(repoDir, "docs/plans/feature.md"), validPlan());
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    expect(await decider.decide(atCheck, project)).toMatchObject({
      type: "decision", answer: null, by: "plan-check", detail: expect.stringContaining("plan-decisions.json"),
    });
    expect(await readFile(file, "utf8")).toBe(contents);
  });

  it("uses fallback for zero or multiple candidates before any header check, ignoring review artifacts and gitignored files", async () => {
    const project = makeProject({ development: { flow: devPreset } }, { plancheckFallback: "send-to-owner" });
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });

    const item = await routeItem("development");
    await writeFile(join(repoDir, "docs/plans/ignored.md"), validPlan());
    await writeFile(join(repoDir, "docs/plans/notes.review.md"), "# Review\n");
    await writeFile(join(repoDir, "docs/plans/notes.resolve.md"), "# Resolve\n");
    await writeFile(join(repoDir, "docs/plans/notes.review.jsonl"), "{}\n");

    const atCheck = await advanceToPlanCheck(engine, item.id);
    const zeroInput = await decider.decide(atCheck, project);
    expect(zeroInput).toMatchObject({ type: "decision", answer: null, by: "plan-check" });
    await engine.handle(item.id, zeroInput!);
    expect(await items.get(item.id)).toMatchObject({
      status: "needs",
      flow: { awaiting: { kind: "decision", code: "decision-sent-to-you", point: "plancheck" } },
    });

    // Multiple candidates: one valid, one invalid — must still be undecided (fallback), not import the valid one.
    const item2 = await routeItem("development");
    const first = (await items.get(item.id))!;
    await items.setFlowState(item.id, { ...first.flow!, takenOver: { at: initial, worktreePath: repoDir } }, "open", initial);
    const planText = validPlan();
    await writeFile(join(repoDir, "docs/plans/a.md"), planText);
    await writeFile(join(repoDir, "docs/plans/a.review.jsonl"), `${verdictRow(planText)}\n`);
    await writeFile(join(repoDir, "docs/plans/b.md"), "not a valid plan at all\n");

    const atCheck2 = await advanceToPlanCheck(engine, item2.id);
    const multiInput = await decider.decide(atCheck2, project);
    expect(multiInput).toMatchObject({ type: "decision", answer: null, by: "plan-check", detail: expect.stringContaining("Multiple") });
    await engine.handle(item2.id, multiInput!);
    expect(await items.get(item2.id)).toMatchObject({
      status: "needs",
      flow: { awaiting: { kind: "decision", code: "decision-sent-to-you", point: "plancheck" } },
    });
  });

  it.each([
    ["missing header", validPlan().replace("Template: conductor-plan v1\n", ""), /HEADER_REQUIRED/],
    ["misspelled header", validPlan({ headerLine: "Reviev: required" }), /HEADER_KEY/],
    ["Phases form", phasedPlan, /PHASE_SELECTION|PLAN_FORM/],
    ["optional review", validPlan({ review: "optional" }), /REVIEW_REQUIRED/],
  ])("rejects a unique %s candidate to bounded Planning rework with diagnostics and no owner turn", async (_label, content, pattern) => {
    const project = makeProject({ development: { flow: devPreset } });
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });

    const item = await routeItem("development");
    await writeFile(join(repoDir, "docs/plans/bad.md"), content);
    const atCheck = await advanceToPlanCheck(engine, item.id);
    const input = await decider.decide(atCheck, project);
    expect(input).toMatchObject({ type: "decision", answer: "no", by: "plan-check", detail: expect.stringMatching(pattern) });

    await engine.handle(item.id, input!);
    const reworked = (await items.get(item.id))!;
    expect(reworked.status).toBe("working");
    expect(reworked.flow?.block).toBe("plan");
    expect(reworked.flow?.tries["development/plan"]).toBe(2);
    expect(reworked.flow?.lastResult?.failure).toMatch(pattern);
  });

  it("rejects failed and stale review verdicts, and rejects a wrong canonical Build team even when roles match", async () => {
    const project = makeProject({ development: { flow: devPreset } });
    const decider = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });

    // 1. Failed verdict
    const item = await routeItem("development");
    const text = validPlan();
    await writeFile(join(repoDir, "docs/plans/feat.md"), text);
    await writeFile(join(repoDir, "docs/plans/feat.review.jsonl"), `${verdictRow(text, "fail")}\n`);
    const atCheck = await advanceToPlanCheck(engine, item.id);
    expect(await decider.decide(atCheck, project)).toMatchObject({
      type: "decision", answer: "no", by: "plan-check", detail: expect.stringContaining("REVIEW_FAILED"),
    });

    // 2. Stale review (plan bytes changed after review)
    const modified = `${text}\n<!-- extra -->\n`;
    await writeFile(join(repoDir, "docs/plans/feat.md"), modified);
    await writeFile(join(repoDir, "docs/plans/feat.review.jsonl"), `${verdictRow(text, "pass")}\n`);
    expect(await decider.decide(atCheck, project)).toMatchObject({
      type: "decision", answer: "no", by: "plan-check", detail: expect.stringContaining("REVIEW_REQUIRED"),
    });

    // 3. Reviewed plan pointing to a different canonical team file that has identical roles
    const wrongTeamText = validPlan({ team: ".conductor/teams/other-build.team.json" });
    await writeFile(join(repoDir, "docs/plans/feat.md"), wrongTeamText);
    await writeFile(join(repoDir, "docs/plans/feat.review.jsonl"), `${verdictRow(wrongTeamText, "pass")}\n`);
    expect(await decider.decide(atCheck, project)).toMatchObject({
      type: "decision", answer: "no", by: "plan-check", detail: expect.stringContaining("TEAM_MISMATCH"),
    });
  });

  it("retains the selected plan path across rework and restart for review-only repair, persists provenance, and verifies exact bytes", async () => {
    const project = makeProject({ development: { flow: devPreset } });
    const decider1 = new Decider({ dir: namespace, resolveTeam, baselineFor: async () => baseline });
    const engine1 = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });

    const item = await routeItem("development");
    const planText = validPlan();
    await writeFile(join(repoDir, "docs/plans/repaired.md"), planText);
    // Commit the plan file so it is tracked relative to baseline.
    gitSync(repoDir, ["add", "docs/plans/repaired.md"]);
    gitSync(repoDir, ["commit", "-m", "add plan"]);

    // Round 1: missing review -> bounded Planning rework.
    const check1 = await advanceToPlanCheck(engine1, item.id);
    const rejected = await decider1.decide(check1, project);
    expect(rejected).toMatchObject({ type: "decision", answer: "no", by: "plan-check", detail: expect.stringContaining("REVIEW_REQUIRED") });
    await engine1.handle(item.id, rejected!);

    // Simulate worker restart with fresh WorkItems and Decider (even without baselineFor, persisted baseline + selectedPath survive).
    const items2 = new WorkItems(namespace, { stateRoot: root });
    const decider2 = new Decider({ dir: namespace, resolveTeam });
    const engine2 = createEngine({ items: items2, state, writer: new FactoryWriter(items2, log, () => now), clock: () => now, project: async () => project, start: async () => startStage() });

    // Round 2: review-only repair (only .review.jsonl added, plan file untouched).
    await writeFile(join(repoDir, "docs/plans/repaired.review.jsonl"), `${verdictRow(planText)}\n`);
    const check2 = await advanceToPlanCheck(engine2, item.id);
    const accepted = await decider2.decide(check2, project);
    expect(accepted).toMatchObject({
      type: "decision",
      answer: "yes",
      by: "plan-check",
      importedPlan: {
        repo: projectId,
        canonicalPath: "docs/plans/repaired.md",
        phase: null,
        digest: digestOf(planText),
        review: "required-passed",
        labels: [1],
        tasks: [{ title: "Implement change", role: "builder", files: ["src/feature.ts"] }],
      },
    });

    await engine2.handle(item.id, accepted!);
    const waitingGate = (await items2.get(item.id))!;
    expect(waitingGate.status).toBe("needs");
    expect(waitingGate.flow?.block).toBe("pgate");
    expect(waitingGate.flow?.planImport).toEqual(accepted && "importedPlan" in accepted ? accepted.importedPlan : undefined);

    // Exact byte verification before grant/kickoff
    expect(await decider2.verifyPlanBytes(repoDir, waitingGate.flow!.planImport!)).toBe(true);
    await writeFile(join(repoDir, "docs/plans/repaired.md"), `${planText}\n# Tampered\n`);
    expect(await decider2.verifyPlanBytes(repoDir, waitingGate.flow!.planImport!)).toBe(false);
  });
});

describe("Decider rules and fallbacks", () => {
  it("evaluates Support Route rules for ui label, src/ui/ file, and no signal", async () => {
    const project = makeProject({ support: { flow: supportPreset } });
    const decider = new Decider({ resolveTeam });

    const runRoute = async (opts: { title?: string; details?: string; labels?: string[] }) => {
      const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });
      const item = await routeItem("support", { kind: "bug", ...opts });
      await engine.tick();
      const atRoute = (await items.get(item.id))!;
      const input = await decider.decide(atRoute, project);
      await engine.handle(item.id, input!);
      const moved = (await items.get(item.id))!;
      // Free capacity for next sub-case.
      await items.setFlowState(item.id, { ...moved.flow!, takenOver: { at: initial, worktreePath: null } }, "open", initial);
      return moved;
    };

    const byLabel = await runRoute({ title: "Button broken", labels: ["ui"] });
    expect(byLabel.flow?.block).toBe("ui");

    const byFile = await runRoute({ title: "Fix src/ui/panel.tsx crash" });
    expect(byFile.flow?.block).toBe("ui");

    project.settings.intake.github.repository = "owner/project";
    const ownLink = await runRoute({ details: "https://github.com/owner/project/blob/main/src/ui/panel.tsx" });
    expect(ownLink.flow?.block).toBe("ui");
    const externalLink = await runRoute({ details: "https://github.com/other/project/blob/main/src/ui/panel.tsx" });
    expect(externalLink.flow?.block).toBe("tri");

    const noSignal = await runRoute({ title: "API returns 500 on empty body" });
    expect(noSignal.flow?.block).toBe("tri");
  });

  it("handles fallback modes (send-to-owner, escalate, hold), by: lead, and owner decision answers", async () => {
    const point = { x: 0, y: 0 };
    const flow = FlowSchema.parse({
      version: 1,
      name: "Custom",
      color: "#123456",
      blocks: [
        { ...point, id: "in", kind: "start", title: "Start", sub: "" },
        { ...point, id: "ask", kind: "decision", title: "Ask", question: "Proceed?", point: "route", by: "lead" },
        { ...point, id: "yes-end", kind: "end", title: "Yes End", sub: "" },
        { ...point, id: "no-end", kind: "end", title: "No End", sub: "" },
      ],
      links: [
        { id: "l1", from: "in", to: "ask", on: "next" },
        { id: "l2", from: "ask", to: "yes-end", on: "yes" },
        { id: "l3", from: "ask", to: "no-end", on: "no" },
      ],
    });

    const project = makeProject({ custom: { flow } }, { routeFallback: "escalate" });
    const decider = new Decider({ resolveTeam });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project });

    // by: "lead" resolves to send-to-owner even when fallback is escalate; then owner answers yes -> ships.
    const item = await routeItem("custom");
    await engine.tick();
    const atAsk = (await items.get(item.id))!;
    const leadInput = await decider.decide(atAsk, project);
    expect(leadInput).toMatchObject({ type: "decision", answer: null, by: "lead" });
    await engine.handle(item.id, leadInput!);
    expect(await items.get(item.id)).toMatchObject({
      status: "needs",
      flow: { awaiting: { kind: "decision", code: "decision-sent-to-you" } },
    });
    await engine.handle(item.id, { type: "decision", visit: atAsk.flow!.visit!, answer: "yes", by: "owner", detail: "Owner approved" });
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { block: "yes-end" } });

    // Block without rule uses configured hold fallback.
    const noRuleFlow = FlowSchema.parse({
      ...flow,
      blocks: flow.blocks.map((b) => (b.id === "ask" ? { ...point, id: "ask", kind: "decision", title: "Ask", question: "Proceed?", point: "route", by: "rules-then-jev" } : b)),
    });
    const holdProject = makeProject({ custom: { flow: noRuleFlow } }, { routeFallback: "hold" });
    const engineHold = createEngine({ items, state, writer, clock: () => now, project: async () => holdProject });
    const item2 = await routeItem("custom");
    await engineHold.tick();
    const atAsk2 = (await items.get(item2.id))!;
    const holdInput = await decider.decide(atAsk2, holdProject);
    await engineHold.handle(item2.id, holdInput!);
    expect(await items.get(item2.id)).toMatchObject({
      status: "waiting",
      flow: { awaiting: { kind: "decision", code: "decision-held" } },
    });
  });
});

describe("PR checks port", () => {
  it("parses pass, fail, pending, and unclear outputs", () => {
    expect(parsePrChecksOutput(JSON.stringify([{ name: "ci", bucket: "pass", state: "SUCCESS" }, { name: "lint", bucket: "skipping", state: "SKIPPED" }]))).toMatchObject({ status: "pass" });
    expect(parsePrChecksOutput(JSON.stringify([{ name: "ci", bucket: "pass" }, { name: "e2e", bucket: "fail", state: "FAILURE" }]))).toMatchObject({ status: "fail", detail: expect.stringContaining("e2e") });
    expect(parsePrChecksOutput(JSON.stringify([{ name: "ci", bucket: "pass" }, { name: "build", bucket: "pending", state: "IN_PROGRESS" }]))).toMatchObject({ status: "pending", detail: expect.stringContaining("build") });
    expect(parsePrChecksOutput("[]")).toMatchObject({ status: "absent" });
    expect(parsePrChecksOutput("not-json")).toMatchObject({ status: "unclear" });
  });

  it("polls PR checks through the port: pending stays waiting, pass moves on, fail reworks, unclear uses exit fallback", async () => {
    const point = { x: 0, y: 0 };
    const prFlow = FlowSchema.parse({
      version: 1,
      name: "PR Flow",
      color: "#123456",
      blocks: [
        { ...point, id: "in", kind: "start", title: "Start", sub: "" },
        { ...point, id: "impl", kind: "team", title: "Implement", team: "builder", skills: [], exit: { by: "pr-checks" }, reworkMax: 2 },
        { ...point, id: "end", kind: "end", title: "Done", sub: "" },
      ],
      links: [
        { id: "l1", from: "in", to: "impl", on: "next" },
        { id: "l2", from: "impl", to: "end", on: "next" },
      ],
    });
    const project = makeProject({ pr: { flow: prFlow } });
    const runner = vi.fn();
    const prChecks = createPrChecks({ runner });
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => startStage() });

    const item = await routeItem("pr");
    await engine.tick();
    const started = (await items.get(item.id))!;
    const eff = started.flow!.pendingEffect!;
    await engine.handle(item.id, {
      type: "stage-closed",
      effectId: eff.id,
      visit: eff.visit,
      runId: "R00000001",
      outcome: "done",
      by: "lead",
      endReason: "lead-closed",
      tasks: [{ state: "done" }],
      note: "Opened PR",
      at: initial,
    });
    const waiting = (await items.get(item.id))!;
    expect(waiting.status).toBe("waiting");
    expect(waiting.flow?.awaiting?.kind).toBe("checks");

    // 1. Pending -> returns null, stays waiting
    runner.mockResolvedValueOnce(JSON.stringify([{ name: "ci", bucket: "pending" }]));
    expect(await pollPrChecks(prChecks, waiting)).toBeNull();
    expect((await items.get(item.id))?.status).toBe("waiting");

    // 2. Fail -> reworks stage (round 2)
    runner.mockResolvedValueOnce(JSON.stringify([{ name: "ci", bucket: "fail" }]));
    const failInput = await pollPrChecks(prChecks, waiting);
    expect(failInput).toMatchObject({ type: "checks-result", result: "fail" });
    await engine.handle(item.id, failInput!);
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "impl", tries: { "pr/impl": 2 } } });

    // Close round 2 and pass PR checks -> shipped
    await engine.tick();
    const round2 = (await items.get(item.id))!;
    const eff2 = round2.flow!.pendingEffect!;
    await engine.handle(item.id, {
      type: "stage-closed",
      effectId: eff2.id,
      visit: eff2.visit,
      runId: "R00000001",
      outcome: "done",
      by: "lead",
      endReason: "lead-closed",
      tasks: [{ state: "done" }],
      note: "Fixed CI",
      at: later,
    });
    const waiting2 = (await items.get(item.id))!;
    runner.mockResolvedValueOnce(JSON.stringify([{ name: "ci", bucket: "pass" }]));
    const passInput = await pollPrChecks(prChecks, waiting2);
    expect(passInput).toMatchObject({ type: "checks-result", result: "pass" });
    await engine.handle(item.id, passInput!);
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { block: "end" } });

    const since = Date.parse(waiting2.flow!.awaiting!.at);
    for (const [response, detail] of [
      [[], "No pull request checks were reported."],
      [new Error("no checks reported on the 'feature' branch"), "No pull request checks were reported."],
      [new Error("no pull requests found for branch"), "No open pull request found for this branch."],
    ] as const) {
      if (response instanceof Error) runner.mockRejectedValueOnce(response).mockRejectedValueOnce(response);
      else {
        const json = JSON.stringify(response);
        runner.mockResolvedValueOnce(json).mockResolvedValueOnce(json);
      }
      expect(await pollPrChecks(prChecks, waiting2, since + 119_999)).toBeNull();
      expect(await pollPrChecks(prChecks, waiting2, since + 120_000)).toMatchObject({ type: "exit-result", result: "unclear", detail });
    }
    runner.mockResolvedValueOnce("not-json");
    expect(await pollPrChecks(prChecks, waiting2, since)).toMatchObject({ type: "exit-result", result: "unclear", detail: "gh pr checks returned invalid JSON." });

    // 4. Exit code 8 (pending) with no JSON stdout stays pending -> poll returns null
    runner.mockRejectedValueOnce(Object.assign(new Error("Command failed"), { code: 8, stderr: "" }));
    expect(await pollPrChecks(prChecks, waiting2)).toBeNull();
  });

  it("parses JSON stdout when gh pr checks exits 1 (failed) or 8 (pending) and surfaces missing gh as unclear", async () => {
    const script = join(root, "fake-gh.mjs");
    await writeFile(script, `#!/usr/bin/env node
const mode = process.env.FAKE_GH_MODE;
if (mode === "fail") {
  process.stdout.write(JSON.stringify([{ name: "ci", bucket: "fail", state: "FAILURE" }]));
  process.exit(1);
}
if (mode === "pending") {
  process.stdout.write(JSON.stringify([{ name: "ci", bucket: "pending", state: "IN_PROGRESS" }]));
  process.exit(8);
}
if (mode === "pending-empty") {
  process.exit(8);
}
process.stderr.write("no pull requests found for branch");
process.exit(1);
`, { mode: 0o755 });

    const failPort = createPrChecks({ binary: script, env: { ...process.env, FAKE_GH_MODE: "fail" } });
    expect(await failPort.check(repoDir)).toEqual({ status: "fail", detail: "PR checks failed: ci." });

    const pendingPort = createPrChecks({ binary: script, env: { ...process.env, FAKE_GH_MODE: "pending" } });
    expect(await pendingPort.check(repoDir)).toEqual({ status: "pending", detail: "Waiting on PR checks: ci." });

    const pendingEmptyPort = createPrChecks({ binary: script, env: { ...process.env, FAKE_GH_MODE: "pending-empty" } });
    expect(await pendingEmptyPort.check(repoDir)).toEqual({ status: "pending", detail: "Waiting on PR checks." });

    const noPrPort = createPrChecks({ binary: script, env: { ...process.env, FAKE_GH_MODE: "nopr" } });
    expect(await noPrPort.check(repoDir)).toEqual({ status: "absent", detail: "No open pull request found for this branch." });

    const missingGhPort = createPrChecks({ binary: join(root, "nonexistent-gh-bin") });
    expect(await missingGhPort.check(repoDir)).toEqual({ status: "unclear", detail: "GitHub CLI (gh) is not installed." });
  });
});
