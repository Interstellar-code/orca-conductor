import type {
  AggregateIntakePendingView, IntakeAddOutcome, IntakeAddResult, IntakeIssuesResult, IntakePendingView,
  IntakeSendOutcome, IntakeStatus, IntakeSweepResult,
} from "../../src/shared/views";

export const intakeFixtureNow = "2026-12-10T09:00:00.000Z";
const nextAt = "2026-12-10T09:05:00.000Z";
const project = { projectId: "conductor", projectName: "Conductor" };
const otherProject = { projectId: "support", projectName: "Support" };
const issue = { number: 44, url: "https://github.com/interstellar-code/orca-conductor/issues/44" };

export const intakeStatuses = {
  unknown: {
    manual: { enabled: true }, github: { enabled: false, readiness: "unknown", error: null },
    paused: false, pausedReason: null, sweepMinutes: 5,
    lastSweepAt: null, nextSweepAt: null, sweepResult: null, sweepReason: null,
  },
  ready: {
    manual: { enabled: false }, github: { enabled: true, readiness: "ready", error: null },
    paused: true, pausedReason: "paused", sweepMinutes: 5,
    lastSweepAt: intakeFixtureNow, nextSweepAt: nextAt, sweepResult: "skipped", sweepReason: "paused",
  },
  failed: {
    manual: { enabled: true },
    github: { enabled: true, readiness: "failed", error: { code: "gh-unauthenticated", message: "gh is not authenticated." } },
    paused: false, pausedReason: null, sweepMinutes: 5,
    lastSweepAt: intakeFixtureNow, nextSweepAt: nextAt, sweepResult: "error", sweepReason: "gh-unauthenticated",
  },
} satisfies Record<string, IntakeStatus>;

export const intakePendingFixture: IntakePendingView = {
  work: true, count: 2, paused: false, pausedReason: null, githubError: null,
  manual: [{
    source: "manual", requestId: "I1234ABCD", title: "Export Markdown", kind: "feature",
    goesTo: null, issue: null, createdAt: intakeFixtureNow,
  }],
  github: [{
    ...issue, source: "github", title: "Remember the last tab", labels: ["factory"], labeledAt: intakeFixtureNow,
  }],
  blocked: [{
    source: "manual", key: "uncertain-create", title: "Fix sidebar navigation", reason: "uncertain-create",
    since: intakeFixtureNow, resumeRequestId: "I1234ABCE",
  }],
};

export const aggregateIntakePendingFixture: AggregateIntakePendingView = {
  work: true, count: 2, paused: false, pausedReason: null, githubError: null,
  manual: intakePendingFixture.manual.map((row) => ({ ...row, ...project })),
  github: intakePendingFixture.github.map((row) => ({ ...row, ...otherProject })),
  blocked: intakePendingFixture.blocked.map((row) => ({ ...row, ...project })),
};

export const uncertainIntakeAddFixture = {
  ok: false, code: "uncertain-create", message: "The issue create outcome is unconfirmed.", requestId: "I1234ABCE",
} satisfies IntakeAddResult;

export const intakeAddOutcomes = {
  notSeen: { state: "not-seen" },
  incomplete: {
    state: "incomplete", requestId: uncertainIntakeAddFixture.requestId,
    code: uncertainIntakeAddFixture.code, message: uncertainIntakeAddFixture.message,
  },
  committed: {
    state: "committed",
    request: { id: "I1234ABCD", title: "Export Markdown", kind: "feature", goesTo: null, issue: null, createdAt: intakeFixtureNow },
  },
} satisfies Record<string, IntakeAddOutcome>;

export const partialIntakeSendFixture: IntakeSendOutcome = {
  state: "incomplete",
  results: [{ number: 44, result: "labelled" }, { number: 45, result: "uncertain" }, { number: 46, result: "unattempted" }],
};

export const intakeIssuesFixture: IntakeIssuesResult = {
  repository: "interstellar-code/orca-conductor", label: "factory", counts: { notIn: 1, in: 1, all: 2 },
  issues: [{
    ...issue, title: "Remember the last tab", labels: ["factory"], author: "octocat", createdAt: intakeFixtureNow,
    labeledAt: intakeFixtureNow, state: "in-factory", item: { id: "W1234ABCD", status: "working", stage: "Triage" },
  }],
};

export const partialIntakeSweepFixture: IntakeSweepResult = {
  ran: true, skipped: null, routed: 1, at: intakeFixtureNow, nextAt,
  claimed: [{ itemId: "W1234ABCD", source: "github", issue, title: "Remember the last tab" }],
  errors: [{ source: "manual", code: "route-failed", message: "The route receipt was not saved." }],
};
