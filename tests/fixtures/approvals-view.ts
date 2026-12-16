import type { ApprovalAction, ApprovalCard, ApprovalCounts, ApprovalFilter, ApprovalsView, FactorySummary } from "../../src/shared/views";
import { limitsApproval } from "../../dev/board-limits-fixtures";

export const APPROVALS_FIXTURE_AT = "2026-12-08T17:00:00.000Z";
const project = { id: "conductor", name: "Conductor", path: "/projects/conductor" };
const scope = { projectId: project.id, allProjects: false, reason: null } as const;
const ago = (seconds: number) => new Date(Date.parse(APPROVALS_FIXTURE_AT) - seconds * 1000).toISOString();
const itemId = (number: number) => `W${String(number).padStart(8, "0")}`;
const item = (number: number, title: string) => ({ id: itemId(number), label: `#${number}`, title });
const where = (workstream: string, stage: string) => ({ workstream, stage, text: `${workstream} › ${stage}` });
const action = (name: ApprovalAction["name"], label: string, needsNote = false): ApprovalAction => ({ name, label, needsNote, enabled: true, why: null });
const openItem = { kind: "item", label: "Open item" } as const;
const openPlan = { kind: "plan", label: "Open plan" } as const;
const openRun = { kind: "run", label: "Open run" } as const;
const openReport = { kind: "run-report", label: "Open run report" } as const;
const approve = action("approve", "Approve");
const sendBack = action("send-back", "Send back", true);
const retry = action("retry", "Retry");
const takeOver = action("take-over", "Take over");
const plan = { path: "docs/plans/approved-start.md", digest: "sha256:015bc2f08b86f2b13871afed2a528b84855cb9d313e2fe92f24349e8156fb773", phase: null, review: "required-passed" };

function card(input: Pick<ApprovalCard, "kind" | "summary" | "where" | "waitingSeconds"> & Partial<ApprovalCard>): ApprovalCard {
  const since = ago(input.waitingSeconds);
  return {
    project, since, id: `${input.kind}:${input.item?.id ?? "web"}:${since}`, revision: since,
    title: input.item ? `${input.item.label} ${input.item.title}` : "Keyboard shortcuts help",
    item: null, brief: null, plan: null, continuation: null, escalation: null, decision: null, route: null,
    evidence: null, advice: null, run: null, worktreePath: null, links: [openItem], actions: [], retryModel: null,
    ...input,
  };
}

const brief = card({
  id: "brief:web", kind: "brief", where: { workstream: null, stage: null, text: "ad-hoc run · web" }, waitingSeconds: 30,
  revision: "sha256:a0b78de7d2b69668632b2847940e120cffee67513b11e2cc8d33fc036877ac6e",
  summary: "A ? overlay that lists every shortcut.",
  brief: { goal: "A ? overlay that lists every shortcut.", acceptance: 2, roles: ["ui", "tester"], tasks: 3 },
  links: [{ kind: "lead", label: "Open lead" }], actions: [action("confirm-brief", "Confirm and start")],
});
const planGate = card({
  id: `gate:${itemId(53)}:pgate:${ago(7200)}`, kind: "plan-gate", item: item(53, "Start team runs from an approved plan, without chat confirmation"),
  revision: "sha256:1a444fe35ffdcf59701f0c0fd83c934b18df596137de5734c1d7d8ff2ee6d9dc",
  where: where("Development", "Plan approval"), waitingSeconds: 7200,
  summary: "Plan approval", plan,
  continuation: { kind: "team", workstream: "development", block: "build", label: "Build" },
  links: [openPlan, openItem], actions: [approve, sendBack],
});
const sidebarPlan = card({
  ...planGate, id: `gate:${itemId(142)}:pgate:${ago(7200)}`, item: item(142, "Dark mode toggle"),
  revision: "sha256:4416ce3a8d75e32a9276d6cdad974621109664fca5cee49b3ffd95b4acf18e1d",
  title: "#142 Dark mode toggle",
});
const escalation = card({
  kind: "escalation", item: item(46, "Reviewer effort not passed to the OMP agent"), where: where("Support", "QA"), waitingSeconds: 10800,
  summary: "QA failed 2 rounds, the retry limit",
  escalation: { reason: "rework-limit", round: 2, retry: { limit: 2, extra: 0, used: 2, nextRound: 3, pastLimit: true }, lastFinding: "The OMP launch drops the effort flag." },
  run: { id: "qa-46", leadAgentId: "qa-lead", team: "qa-live", round: 2, rounds: 2, progress: { done: 3, total: 4 } },
  worktreePath: "/worktrees/qa-46", retryModel: "opus", links: [openRun, openReport, openItem], actions: [retry, takeOver],
});
const sidebarEscalation = card({
  ...escalation, id: `escalation:${itemId(131)}:${ago(10800)}`, item: item(131, "Export to CSV"), title: "#131 Export to CSV", where: where("Development", "QA"),
  summary: "QA failed 3 rounds, the retry limit",
  escalation: { reason: "rework-limit", round: 3, retry: { limit: 3, extra: 0, used: 3, nextRound: 4, pastLimit: true }, lastFinding: "2 tests in export.test.ts failed." },
  run: { id: "test-131", leadAgentId: "test-lead", team: "qa-live", round: 3, rounds: 3, progress: { done: 2, total: 3 } },
  worktreePath: "/worktrees/test-131",
});
export function skillMissingApproval(): ApprovalCard {
  return card({
    id: `escalation:${itemId(48)}:${ago(1800)}`, kind: "escalation",
    item: item(48, "Improve the settings page"), where: where("Development", "Build"), waitingSeconds: 1800,
    summary: "Stage Build: skill impeccable is not installed on this Mac for any agent in team web-app. Install it and Rescan, then retry.",
    escalation: { reason: "skill-missing", round: 1, retry: null, lastFinding: null },
    actions: [retry, takeOver],
  });
}

const flowProblems = card({
  kind: "escalation", item: item(47, "Update the workstream"), where: where("Development", "Build"), waitingSeconds: 14400,
  summary: "The flow has validation problems.", escalation: { reason: "flow-problems", workstreamId: "development", round: 1, retry: null, lastFinding: null },
});
const release = card({
  id: `gate:${itemId(54)}:rgate:${ago(3600)}`, revision: `${itemId(54)}:visit:1:development/rgate`, kind: "release-gate",
  item: item(54, "Export to PDF"), where: where("Development", "Release gate"),
  waitingSeconds: 3600, summary: "Release gate", continuation: { kind: "ship" }, actions: [approve, sendBack],
});
const releaseTeam: ApprovalCard = { ...release, continuation: { kind: "team", workstream: "development", block: "rel", label: "Release" } };
const releaseEnd: ApprovalCard = {
  ...release, revision: `${itemId(54)}:visit:1:support/rgate`, where: where("Support", "Release gate"),
  continuation: { kind: "end", workstream: "support", block: "done", label: "Patch released" },
};
const generic = card({
  id: `gate:${itemId(55)}:dgate:${ago(2700)}`, revision: `${itemId(55)}:visit:1:docs/dgate`, kind: "generic-gate",
  item: item(55, "Verify the migration"), where: where("Docs", "Review"), waitingSeconds: 2700, summary: "Review",
  continuation: { kind: "command", workstream: "docs", block: "links", label: "Link check" }, actions: [approve],
});
// The wait counts from the gate visit (an hour ago); the timeout 45 minutes ago names the card and its revision.
const timeout = card({
  id: `escalation:${itemId(55)}:${ago(2700)}`, revision: ago(2700), escalatedAt: ago(2700),
  kind: "escalation", item: item(55, "Verify the migration"), where: where("Docs", "Review"),
  waitingSeconds: 3600, summary: "The review gate timed out.",
  continuation: generic.continuation, escalation: { reason: "gate-timeout", round: 1, retry: null, lastFinding: null }, actions: [approve],
});
const recovery = card({
  id: `gate:${itemId(53)}:pgate:${ago(45)}`, kind: "plan-gate", item: planGate.item, where: planGate.where, waitingSeconds: 45,
  revision: "sha256:3e190b5e45a7f198b7d427e0384544fa46deaa98a7514a1ec844f9669abca41a",
  summary: "Plan approval",
  plan: { ...plan, digest: "sha256:18de01eb191b3aab43a5199cd599dd9622c6bd525276d24db0e7b28ecfc5153e" }, continuation: planGate.continuation, links: [openPlan, openItem], actions: [approve, sendBack],
});
const decision = card({
  kind: "decision", item: item(43, "Keyboard focus disappears"), where: where("Support", "Route"), waitingSeconds: 600,
  summary: "Support needs a routing decision.", decision: { point: "route", question: "Which kind of bug is it?" },
  actions: [action("answer-yes", "Answer yes"), action("answer-no", "Answer no")],
});
const route = card({
  kind: "route", item: item(44, "Improve keyboard navigation"), where: { workstream: null, stage: null, text: "Intake" }, waitingSeconds: 300,
  revision: "sha256:389b234727b745a6a233b83750b8cb322de2886a629ff83bc0700de9db4197e8",
  summary: "No route matched this item.", route: { code: "no-rule", choices: [
    { workstream: "development", block: "plan", label: "Development › Planning" },
    { workstream: "support", block: "tri", label: "Support › Triage" },
  ] }, actions: [action("route", "Pick a route")],
});

const run = { id: "dark-mode", leadAgentId: "dark-mode-lead", team: "plan-build", round: 1, rounds: 1, progress: { done: 2, total: 4 } };
const factoryUI = card({
  kind: "ui-check", item: item(52, "Dark mode: Settings › Appearance after T3"),
  where: { workstream: null, stage: null, text: "One-off run · tester" }, waitingSeconds: 180,
  summary: "The tester found the toggle label cut off at 1280 px in Settings › Appearance.",
  evidence: { items: [
    { id: "shot1", label: "1 · Settings opens", step: 1, failed: false, check: "Settings opens" },
    { id: "shot2", label: "2 · Dark theme on", step: 2, failed: false, check: "Dark theme on" },
    { id: "shot3", label: "3 · Label cut off", step: 3, failed: true, check: "Label cut off" },
  ], total: 12, recording: { id: "recording", seconds: 12 }, source: "Orca browser", failedStep: 3 },
  advice: { point: "UI check", answer: "send back", score: null, text: "The palette looks right; screenshot 3 shows a cut-off label it can't rate.", note: null },
  run, links: [openReport], actions: [action("approve", "Pass it"), action("send-back", "Send back to the team", true)],
});
const sidebarUI = card({
  kind: "ui-check", item: item(138, "Settings page layout"), where: where("Development", "UI check"), waitingSeconds: 180,
  summary: "The settings layout is ready for a UI check.",
  evidence: { items: [1, 2, 3].map((step) => ({ id: `shot${step}`, label: `shot ${step}`, step, failed: false, check: null })), total: 3, recording: null, source: "Orca browser", failedStep: null },
  advice: { point: "UI check", answer: "approve", score: 0.72, text: "Looks right, spacing slightly off.", note: null },
  run, links: [openReport], actions: [approve, sendBack],
});

function counts(
  kinds: Partial<ApprovalCounts["byKind"]> = {}, actionable: Partial<ApprovalCounts["actionableByKind"]> = kinds,
  oldestSince: string | null = null, waitingOnLeads = 0, approvedToday = { byYou: 0, byLeads: 0 },
): ApprovalCounts {
  const normalize = (entries: Partial<ApprovalCounts["byKind"]>): ApprovalCounts["byKind"] => ({
    brief: 0, "plan-gate": 0, "release-gate": 0, "generic-gate": 0, "ui-check": 0, escalation: 0, held: 0, decision: 0, route: 0, ...entries,
  });
  const filters = (k: ApprovalCounts["byKind"]): Record<ApprovalFilter, number> => {
    const plans = k.brief + k["plan-gate"] + k["release-gate"] + k["generic-gate"] + k.decision + k.route;
    const escalations = k.escalation + k.held;
    return { all: plans + k["ui-check"] + escalations, plans, ui: k["ui-check"], escalations };
  };
  const byKind = normalize(kinds);
  const actionableByKind = normalize(actionable);
  const byFilter = filters(byKind);
  const actionableByFilter = filters(actionableByKind);
  return { byKind, byFilter, actionableByKind, actionableByFilter, waitingOnYou: actionableByFilter.all, escalated: byKind.escalation, oldestSince, waitingOnLeads, approvedToday };
}

function view(cards: ApprovalCard[], summary: ApprovalCounts, fields?: Partial<ApprovalsView>): ApprovalsView {
  return { scope, filter: "all", cards, counts: summary, last: null, comingUp: { entries: [], total: 0 }, memberPlans: [], problems: [], at: APPROVALS_FIXTURE_AT, ...fields };
}

const sidebarKinds = { brief: 1, "plan-gate": 1, escalation: 1 };
const factoryKinds = { "plan-gate": 1, escalation: 2 };
const sidebar = view([sidebarEscalation, sidebarPlan, brief], counts(sidebarKinds, sidebarKinds, sidebarEscalation.since));
const factory = view([flowProblems, escalation, planGate], counts(factoryKinds, { "plan-gate": 1, escalation: 1 }, escalation.since, 1, { byYou: 1, byLeads: 2 }), {
  comingUp: { entries: [{
    item: item(36, "Rebrand Ensemble to Conductor"), gate: "Release gate", gateKind: "release-gate", after: "QA", hops: 1, uncertain: false,
    run: { id: "build-36", team: "plan-build", progress: { done: 4, total: 11 } },
  }], total: 1 },
  memberPlans: [{
    runId: run.id, title: "Dark mode", team: run.team, item: { id: itemId(52), label: "#52" }, counts: { waiting: 1, sentBack: 1, approved: 1 },
    plans: [
      { taskId: "T2", title: "Theme toggle in Settings → Appearance", role: "ui", member: "ui 2", status: "pending", text: "A segmented theme control with optimistic update and rollback on error.", verdict: "", delivered: false, updatedAt: ago(120) },
      { taskId: "T3", title: "Move colors to CSS variables", role: "ui", member: "ui 2", status: "rejected", text: "Add dark values under html.dark.", verdict: "Include an axe audit.", delivered: true, updatedAt: ago(240) },
      { taskId: "T1", title: "Add a theme setting to the user preferences API", role: "api", member: "api", status: "approved", text: "Extend the schema, validate the route, and add tests.", verdict: "Good. Keep the default in one place.", delivered: true, updatedAt: ago(780) },
    ],
  }, { runId: "build-36", title: "Rebrand Ensemble to Conductor", team: "plan-build", item: { id: itemId(36), label: "#36" }, counts: { waiting: 0, sentBack: 0, approved: 0 }, plans: [] }],
});
function limitQueue(row: ApprovalCard): ApprovalsView {
  const item = row.item ? { ...row.item, id: itemId(52) } : null;
  return view([{ ...row, item, project }], counts({ [row.kind]: 1 }, undefined, row.since));
}

const credit = limitsApproval("out-of-credits")!;
const retryOn = {
  ...credit, retryModel: "claude:claude-opus-5-5", actions: [retry, takeOver],
  summary: "Claude · Haiku 5.5 hit its usage limit (resets 18:00). Your rule is Ask me.",
};

export const LIMIT_APPROVALS_FIXTURES = {
  "retry-on": limitQueue(retryOn),
  "retry-plain": limitQueue({ ...sidebarEscalation, retryModel: null }),
  "retry-refused": limitQueue(retryOn),
  "out-of-credits": limitQueue(credit),
  "agent-off": limitQueue(limitsApproval("agent-off")!),
  "held-for-you": limitQueue(limitsApproval("held-for-you")!),
};

const empty = view([], counts());
const singlePlan = counts({ "plan-gate": 1 }, undefined, recovery.since);
const singleRelease = counts({ "release-gate": 1 }, undefined, release.since);
const summary: FactorySummary = {
  scope, intake: 3, inFlight: 4, shippedThisWeek: 1, escalations: 2, waitingOnYou: 2, at: APPROVALS_FIXTURE_AT,
  automations: [
    { name: "Intake sweep", enabled: true, lastRunAt: ago(300), nextAt: ago(-300), state: "ran", reason: null, detail: "3 new items" },
    { name: "GitHub label trigger", enabled: true, lastRunAt: null, nextAt: null, state: "never", reason: null, detail: null },
    { name: "Stage hand-off", enabled: true, lastRunAt: ago(600), nextAt: null, state: "ran", reason: null, detail: "Build → QA" },
  ],
};

/** Fixed-clock M2 outputs; T13 checks them against worker sources. */
export const APPROVALS_FIXTURES = {
  sidebar, factory, empty, summary,
  decisionRoute: view([decision, route], counts({ decision: 1, route: 1 }, undefined, decision.since)),
  genericGate: view([generic], counts({ "generic-gate": 1 }, undefined, generic.since)),
  approvalMissing: view([recovery], singlePlan),
  releaseShip: view([release], singleRelease),
  releaseTeam: view([releaseTeam], singleRelease),
  releaseEnd: view([releaseEnd], singleRelease),
  gateTimeout: view([timeout], counts({ escalation: 1 }, undefined, timeout.since)),
  skillMissing: view([skillMissingApproval()], counts({ escalation: 1 }, undefined, ago(1800))),
  openOnly: view([flowProblems], counts({ escalation: 1 }, {})),
  lastAction: view([], counts(), { last: { actionId: "approved-plan", cardId: planGate.id, message: "Plan approved", at: ago(10), undoable: true, undoUntil: "next-block-start" } }),
  noFocusedProject: { ...empty, scope: { projectId: null, allProjects: false, reason: "no-focused-project" } },
  filteredUI: { ...factory, filter: "ui", cards: [] },
} satisfies Record<string, ApprovalsView | FactorySummary>;

/** Mockups only: M2 does not produce UI-check cards or Jev advice. */
export const APPROVALS_DESIGN_FIXTURES = {
  sidebar: view([
    sidebarEscalation,
    { ...sidebarPlan, where: where("Development", "Build"), title: "#142 Dark mode toggle · T4",
      summary: "api#7C20 plans a theme context, a toggle in Settings, and a CSS variable swap; touches 4 files.",
      advice: { point: "Plan approval", answer: "approve", score: 0.86, text: "Plan matches the brief.", note: null } },
    sidebarUI, brief,
  ], counts({ ...sidebarKinds, "ui-check": 1 }, undefined, sidebarEscalation.since)),
  factory: view([
    { ...escalation, advice: { point: "Escalation", answer: "retry", score: 0.64, text: "One more round on Claude · Opus 5.5.", note: null } },
    { ...planGate, summary: "Plan review accepted the plan after 3 rounds. Approving it sends it to Build.",
      advice: { point: "Plan approval", answer: "approve", score: 0.82, text: "The plan names tests and a way back.", note: null } },
    factoryUI,
  ], counts({ "plan-gate": 1, escalation: 1, "ui-check": 1 }, undefined, escalation.since, factory.counts.waitingOnLeads, factory.counts.approvedToday), {
    memberPlans: factory.memberPlans, comingUp: factory.comingUp,
  }),
} satisfies Record<string, ApprovalsView>;
