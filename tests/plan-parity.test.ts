// The two import paths must agree: `orca-conductor start --plan` and the lead's `agent-team plan` project the same
// brief and the same seeded board from the same bytes, and a refusal in either path leaves nothing behind.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PendingBrief, PlanProvenance } from "../src/shared/collab";
import { checkTeam, serializeTeam } from "../src/shared/team";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { importPlan, resolvePlanTeam } from "../src/worker/plan-import";
import { Store } from "../src/worker/store";
import type { ConversationMessage } from "../src/worker/transcripts";

const PLAN = `# Make the checked change
Template: conductor-plan v1
Status: approved
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
## Goal
G1: The owner sees the checked change.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep the owner's confirmation.
## Design
### Save the draft (applies to: 1)
Write the draft as it is.
## Constraints
1. No launch on failure.
## Risks
K1 — the draft is overwritten — level 2 — guard: keep a copy — task 1
## Open Questions
none
## Phases
### Phase 1: Build
- Team: .agents/teams/build.team.json
- Entry: none
- Exit: The draft tests pass.
#### 1. Save draft
- Role: writer
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
#### 2. Check draft
- Role: reviewer
- After: 1
- Files: none
- Done when: The reviewer finds no blocker.
### Phase 2: Review
- Team: .agents/teams/review.team.json
- Entry: 1, 2
- Exit: The reviewer finds no blocker.
#### 3. Final review
- Role: auditor
- After: none
- Files: none
- Done when: The reviewer finds no blocker.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
const PLAN_PATH = "docs/plans/build.md";
const REVIEW_PATH = "docs/plans/build.review.jsonl";
const BUILD_TEAM = ".agents/teams/build.team.json";
const REVIEW_TEAM = ".agents/teams/review.team.json";
const LEAD = "structured-agent-session-ses_parity";
const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};

/** An Orca that answers like the plugin's own worker: a chat lead, a terminal screen and a conversation. */
class FakeOrca extends OrcaAdapter {
  conversation: ConversationMessage[] = [];
  screen: string[] = [];
  launches = 0;
  override async launch(input: { surface?: "chat" | "terminal" }) {
    this.launches += 1;
    return { terminalId: `term_m${this.launches}`, surface: input.surface ?? "terminal", note: null };
  }
  override async listAgents() { return []; }
  override async readTerminal() { return this.screen; }
  override async terminalAlive() { return true; }
  override async listWorkspaces() { return []; }
  override async runCli<T>(args: string[]): Promise<T> {
    return (args[0] === "agent" && args[1] === "read" ? { entries: this.conversation.map((message) => ({ kind: "message", ...message })) } : {}) as T;
  }
  override async rawCli() { return ""; }
}

let root: string;
let store: Store;
let orca: FakeOrca;
const shim = (command: string, input: unknown = {}) => handleShim({ command, input, terminalId: LEAD, workspaceId: "w", userDataPath: null, cwd: root });
/** The lead's import path: `agent-team plan`. */
const leadImport = (path = PLAN_PATH, phase = 1) => shim("plan", { action: "import", path, phase });
/** The start path: the same importer with `start-plan` provenance, resolved against the workspace. */
const startImport = (path = PLAN_PATH, phase = 1) => importPlan({
  root, path, phase, source: "start-plan",
  resolveTeam: (name) => resolvePlanTeam(root, name, []),
});
/** The owner's words that confirm the brief, as the lead would read them off the chat. */
const confirm = () => orca.conversation.push({ role: "assistant", text: "Here is the brief; please confirm." }, { role: "user", text: "yes, proceed" });
const digestOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** The parts a path projects, without the ones that differ by run (ids, timestamps, the entry point's source). */
interface Projection {
  brief: PendingBrief["brief"];
  roles: string[];
  rounds: number;
  reason: string;
  tasks: PendingBrief["tasks"];
  planApproval: boolean;
  plan: Omit<PlanProvenance, "source"> | null;
}

function normalized(pending: Omit<PendingBrief, "seq" | "epoch" | "at">): Projection {
  return {
    brief: pending.brief,
    roles: pending.roles,
    rounds: pending.rounds,
    reason: pending.reason,
    tasks: pending.tasks,
    planApproval: pending.planApproval,
    plan: pending.plan ? (({ source: _source, ...rest }) => rest)(pending.plan) : null,
  };
}

beforeEach(async () => {
  const build = checkTeam({ version: 1, name: "Build", mode: "team", lead: { agent: "opencode", surface: "chat" },
    roles: [{ name: "writer", agent: "claude", surface: "terminal", instructions: "Write the draft." },
      { name: "reviewer", agent: "claude", surface: "terminal", instructions: "Check the draft." }] });
  if (!build.ok) throw new Error(build.errors.join("; "));
  const review = checkTeam({ version: 1, name: "Review", mode: "team", lead: { agent: "opencode", surface: "chat" },
    roles: [{ name: "auditor", agent: "claude", surface: "terminal", instructions: "Review the run." }] });
  if (!review.ok) throw new Error(review.errors.join("; "));
  root = await mkdtemp(join(tmpdir(), "conductor-plan-parity-"));
  await mkdir(join(root, ".agents/teams"), { recursive: true });
  await mkdir(join(root, "docs/plans"), { recursive: true });
  await writeFile(join(root, BUILD_TEAM), serializeTeam(build.team));
  await writeFile(join(root, REVIEW_TEAM), serializeTeam(review.team));
  await writeFile(join(root, PLAN_PATH), PLAN);
  await writeFile(join(root, REVIEW_PATH), ["egm", "readiness"]
    .map((reviewer) => JSON.stringify({ type: "verdict", reviewer, result: "pass", digest: digestOf(PLAN) })).join("\n"));
  store = new Store(join(root, ".state"));
  orca = new FakeOrca(worker);
  await store.load();
  initCollaboration(orca, store, async () => ({ team: build.team, source: BUILD_TEAM }));
  await store.setLead({ terminalId: LEAD, workspaceId: "w", path: root, projectId: null, projectName: "Test",
    source: { kind: "file", file: BUILD_TEAM }, team: build.team, mode: null, locked: null,
    roles: [], brief: null, agentSessionId: "ses_parity", createdAt: new Date().toISOString(), endedAt: null });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the two import paths", () => {
  it("project the same brief and board from the same bytes", async () => {
    expect((await leadImport()).isError).toBe(false);
    const byLead = normalized(store.pendingBrief(LEAD)!);

    const started = await startImport();
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error(started.errors.map(({ message }) => message).join("; "));
    const byStart = normalized(started.pending);

    expect(byStart).toEqual(byLead);
    // The same bytes, so the same digest and the same label map; only the source differs.
    expect(byStart.plan?.digest).toBe(digestOf(PLAN));
    expect(byStart.plan).toMatchObject({ path: PLAN_PATH, phase: 1, phases: 2, labels: [1, 2], entry: null, review: "required-passed" });
    expect(byStart.tasks.map(({ title, role, after, files }) => [title, role, after, files])).toEqual([
      ["Save draft", "writer", [], ["src/draft.ts"]],
      ["Check draft", "reviewer", [1], []],
    ]);
    expect(store.pendingBrief(LEAD)?.plan?.source).toBe("lead-draft");
    expect(started.pending.plan?.source).toBe("start-plan");
  });

  it("refuse an invalid plan without creating a launch, replacing a brief or creating a run", async () => {
    expect((await leadImport()).isError).toBe(false);
    const pending = store.pendingBrief(LEAD);
    expect(pending).not.toBeNull();

    // A plan whose goal has no proving gate.
    await writeFile(join(root, "docs/plans/broken.md"), PLAN.replace(" (proves: G1)", ""));
    expect(await leadImport("docs/plans/broken.md")).toMatchObject({ isError: true });
    expect(store.pendingBrief(LEAD)).toEqual(pending);
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);

    const refused = await startImport("docs/plans/broken.md");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.some(({ code }) => code === "GATE_PROOF")).toBe(true);
    expect(store.pendingBrief(LEAD)).toEqual(pending);
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);
  });

  it("refuse a stale review verdict in both paths", async () => {
    await writeFile(join(root, REVIEW_PATH), ["egm", "readiness"]
      .map((reviewer) => JSON.stringify({ type: "verdict", reviewer, result: "pass", digest: digestOf(`${PLAN}\n`) })).join("\n"));
    expect(await leadImport()).toMatchObject({ isError: true, text: expect.stringMatching(/verdict|digest/i) });
    expect(store.pendingBrief(LEAD)).toBeNull();

    const refused = await startImport();
    expect(refused.ok).toBe(false);
    expect(store.pendingBrief(LEAD)).toBeNull();
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);
  });

  it("refuse a question that blocks the selected phase, and allow one that blocks another phase", async () => {
    const blocking = PLAN.replace("## Open Questions\nnone", "## Open Questions\nQ1 — Which draft? — blocks: 1 — pick: the first");
    await writeFile(join(root, "docs/plans/blocked.md"), blocking);
    expect(await leadImport("docs/plans/blocked.md")).toMatchObject({ isError: true, text: expect.stringMatching(/Q1|blocks/i) });
    expect(store.pendingBrief(LEAD)).toBeNull();
    expect(store.allRuns()).toEqual([]);

    const refused = await startImport("docs/plans/blocked.md");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.some(({ code }) => code === "PHASE_BLOCKED")).toBe(true);
    expect(store.pendingBrief(LEAD)).toBeNull();
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);

    // The same question about another phase's task does not block this phase.
    const other = PLAN.replace("## Open Questions\nnone", "## Open Questions\nQ1 — Which draft? — blocks: 3 — pick: the first");
    await writeFile(join(root, "docs/plans/other-phase.md"), other);
    await writeFile(join(root, "docs/plans/other-phase.review.jsonl"), ["egm", "readiness"]
      .map((reviewer) => JSON.stringify({ type: "verdict", reviewer, result: "pass", digest: digestOf(other) })).join("\n"));
    expect((await leadImport("docs/plans/other-phase.md")).isError).toBe(false);
    const allowed = await startImport("docs/plans/other-phase.md");
    expect(allowed.ok).toBe(true);
  });

  it("refuse changed bytes at kickoff, leaving no run behind", async () => {
    expect((await leadImport()).isError).toBe(false);
    const pending = store.pendingBrief(LEAD);
    confirm();
    await writeFile(join(root, PLAN_PATH), `${PLAN}\n`);
    expect(await shim("kickoff", { userConfirmation: "yes, proceed" })).toMatchObject({ isError: true });
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);
    expect(store.pendingBrief(LEAD)).toEqual(pending);
  });

  it("seed the same board from the lead path once the owner confirms", async () => {
    expect((await leadImport()).isError).toBe(false);
    confirm();
    expect((await shim("kickoff", { userConfirmation: "yes, proceed" })).isError).toBe(false);
    const run = store.allRuns()[0]!;
    expect(run.tasks.map(({ id, title, role, deps, files }) => ({ id, title, role, deps, files }))).toEqual([
      { id: "T1", title: "Save draft", role: "writer", deps: [], files: ["src/draft.ts"] },
      { id: "T2", title: "Check draft", role: "reviewer", deps: ["T1"], files: [] },
    ]);
    expect(run.plan).toMatchObject({ path: PLAN_PATH, phase: 1, phases: 2, labels: [1, 2], source: "lead-draft" });
    expect(run.plan?.digest).toBe(digestOf(PLAN));
    expect(run.signals).toMatchObject({ seeded: 2 });
  });

  it("seed the same board from the start path once the owner confirms", async () => {
    // The start path's brief reaches the lead session through the launch, then takes the same kickoff.
    const started = await startImport();
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error(started.errors.map(({ message }) => message).join("; "));
    await store.setPendingBrief(LEAD, { ...started.pending, seq: 0, at: new Date().toISOString() });
    confirm();
    expect((await shim("kickoff", { userConfirmation: "yes, proceed" })).isError).toBe(false);
    const run = store.allRuns()[0]!;
    expect(run.tasks.map(({ id, title, role, deps, files }) => ({ id, title, role, deps, files }))).toEqual([
      { id: "T1", title: "Save draft", role: "writer", deps: [], files: ["src/draft.ts"] },
      { id: "T2", title: "Check draft", role: "reviewer", deps: ["T1"], files: [] },
    ]);
    expect(run.plan).toMatchObject({ path: PLAN_PATH, phase: 1, phases: 2, labels: [1, 2], source: "start-plan" });
    expect(run.plan?.digest).toBe(digestOf(PLAN));
    expect(run.signals).toMatchObject({ seeded: 2 });
  });
});

describe("the plan bytes themselves", () => {
  it("are the bytes the importer read, digest and all", async () => {
    const onDisk = await readFile(join(root, PLAN_PATH), "utf8");
    expect(onDisk).toBe(PLAN);
    const started = await startImport();
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error(started.errors.map(({ message }) => message).join("; "));
    expect(started.pending.plan?.digest).toBe(digestOf(onDisk));
  });
});
