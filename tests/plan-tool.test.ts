import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TEMPLATE_V1 } from "../src/shared/plan-template";
import { checkTeam, serializeTeam } from "../src/shared/team";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { Store } from "../src/worker/store";
import type { ConversationMessage } from "../src/worker/transcripts";

const PLAN = `# Make the checked change
Template: conductor-plan v1
Status: approved
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/build.team.json
## Goal
G1: The owner sees the checked change.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep confirmation.
## Design
Read the draft as-is.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
none
## Tasks
### 1. Save draft
- Role: writer
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
const PLAN_PATH = "docs/plans/build.md";
const LEAD = "structured-agent-session-ses_plan";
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

class ChatOrca extends OrcaAdapter {
  conversation: ConversationMessage[] = [];
  launches = 0;
  override async launch(input: { surface?: "chat" | "terminal" }) {
    this.launches += 1;
    return { terminalId: `term_m${this.launches}`, surface: input.surface ?? "terminal", note: null };
  }
  override async listAgents() { return []; }
  override async readTerminal() { return []; }
  override async terminalAlive() { return true; }
  override async runCli<T>(args: string[]): Promise<T> {
    return (args[0] === "agent" && args[1] === "read" ? { entries: this.conversation.map((message) => ({ kind: "message", ...message })) } : {}) as T;
  }
  override async rawCli() { return ""; }
}

let root: string;
let store: Store;
let orca: ChatOrca;
const shim = (command: string, input: unknown = {}) => handleShim({ command, input, terminalId: LEAD, workspaceId: "w", userDataPath: null, cwd: root });
const importPlanTool = (path = PLAN_PATH) => shim("plan", { action: "import", path });
const kickoff = () => shim("kickoff", { userConfirmation: "yes, proceed" });
const confirm = () => orca.conversation.push({ role: "assistant", text: "Here is the brief; please confirm." }, { role: "user", text: "yes, proceed" });

beforeEach(async () => {
  const checked = checkTeam({ version: 1, name: "Build", mode: "team", lead: { agent: "opencode", surface: "chat" },
    roles: [{ name: "writer", agent: "claude", surface: "terminal", instructions: "Write the draft." }] });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  const team = checked.team;
  root = await mkdtemp(join(tmpdir(), "conductor-plan-tool-"));
  await mkdir(join(root, ".conductor/teams"), { recursive: true });
  await mkdir(join(root, "docs/plans"), { recursive: true });
  await writeFile(join(root, ".conductor/teams/build.team.json"), serializeTeam(team));
  await writeFile(join(root, ".conductor/teams/other.team.json"), serializeTeam({ ...team, name: "Other" }));
  await writeFile(join(root, PLAN_PATH), PLAN);
  store = new Store(join(root, ".state"));
  orca = new ChatOrca(worker);
  await store.load();
  initCollaboration(orca, store, async (session) => ({ team: session.team, source: ".conductor/teams/build.team.json" }));
  await store.setLead({ terminalId: LEAD, workspaceId: "w", path: root, projectId: null, projectName: "Test",
    source: { kind: "file", file: ".conductor/teams/build.team.json" }, team, mode: null, locked: null,
    roles: [], brief: null, agentSessionId: "ses_plan", createdAt: new Date().toISOString(), endedAt: null });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("agent-team plan", () => {
  it("listed in help, prints the canonical template without recording a brief", async () => {
    expect((await shim("help")).text).toMatch(/\n  plan\s/);
    expect((await shim("help", { command: "plan" })).text).toMatch(/path[\s\S]*phase[\s\S]*entry/);
    expect(await shim("plan", { action: "template" })).toEqual({ isError: false, text: TEMPLATE_V1 });
    expect(store.pendingBrief(LEAD)).toBeNull();
  });

  it("preserves an existing brief on malformed input and a valid plan for a different team", async () => {
    expect(await importPlanTool()).toMatchObject({ isError: false, text: expect.stringMatching(/approved is informational/) });
    const pending = store.pendingBrief(LEAD);
    expect(pending?.plan?.source).toBe("lead-draft");
    await writeFile(join(root, "docs/plans/other.md"), PLAN.replace("build.team.json", "other.team.json"));
    expect(await importPlanTool("docs/plans/other.md")).toMatchObject({ isError: true, text: expect.stringMatching(/active team/i) });
    expect(await importPlanTool("docs/plans/missing.md")).toMatchObject({ isError: true });
    expect(store.pendingBrief(LEAD)).toEqual(pending);
    expect(orca.launches).toBe(0);
    expect(store.allRuns()).toEqual([]);
  });

  it.each(["changed", "missing"])("refuses kickoff with %s plan bytes after owner confirmation", async (state) => {
    expect((await importPlanTool()).isError).toBe(false);
    const pending = store.pendingBrief(LEAD);
    confirm();
    if (state === "changed") await writeFile(join(root, PLAN_PATH), PLAN + "\n");
    else await unlink(join(root, PLAN_PATH));
    expect(await kickoff()).toMatchObject({ isError: true, text: expect.stringMatching(/plan.*(?:changed|no longer|could not).*(?:import|\n)/i) });
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);
    expect(store.pendingBrief(LEAD)).toEqual(pending);
  });

  it("requires a later owner reply even when Status says approved, then seeds the board and copies provenance", async () => {
    orca.conversation = [{ role: "user", text: "yes, proceed" }];
    expect((await importPlanTool()).isError).toBe(false);
    const pending = store.pendingBrief(LEAD);
    expect(await kickoff()).toMatchObject({ isError: true, text: expect.stringContaining("userConfirmation") });
    expect(store.allRuns()).toEqual([]);
    expect(orca.launches).toBe(0);
    orca.conversation.push({ role: "assistant", text: "Here is the brief; please confirm." }, { role: "user", text: "yes, proceed, please" });
    expect((await kickoff()).isError).toBe(false);
    expect(store.leadRun(LEAD, true)).toMatchObject({ plan: pending!.plan, tasks: [{ id: "T1", role: "writer", files: ["src/draft.ts"] }], signals: { seeded: 1 } });
    expect(store.pendingBrief(LEAD)).toBeNull();
  });

  it("does not mistake the opening launch request for owner approval in a new chat", async () => {
    expect((await importPlanTool()).isError).toBe(false);
    const pending = store.pendingBrief(LEAD)!;
    await store.setPendingBrief(LEAD, { ...pending, chat: undefined, transcript: undefined, plan: { ...pending.plan!, source: "start-plan" } });
    orca.conversation = [{ role: "user", text: "yes, proceed" }, { role: "assistant", text: "Show the brief before starting." }];
    expect((await kickoff()).isError).toBe(true);
    expect(store.allRuns()).toEqual([]);
    orca.conversation.push({ role: "user", text: "yes, proceed" });
    expect((await kickoff()).isError).toBe(false);
  });
});
