import { describe, expect, it } from "vitest";
import {
  intakeAddFieldsSchema, intakeIssueFiltersSchema, intakeRequestSchema, intakeSendNumbersSchema,
  intakeSweepStateSchema, intakeRequestIdSchema, kindFromLabels, sourceKeyOf,
} from "../src/shared/intake";

const at = "2026-12-10T09:00:00.000Z";
const queueRecord = {
  version: 1,
  id: "I12AB34CD",
  title: "Export Markdown",
  details: "Keep the original details.\n",
  kind: "feature",
  goesTo: { workstream: "development", block: "tri" },
  projectPath: "/project",
  projectId: "project-a",
  projectName: "Project A",
  issue: null,
  openIssue: null,
  createdAt: at,
  actor: "user",
  outbox: {
    operationId: "request-added:I12AB34CD",
    at,
    event: {
      kind: "you",
      action: "request-added",
      text: "Request added: Export Markdown",
      projectId: "project-a",
      actor: "user",
    },
    acknowledged: false,
  },
};

describe("intake contracts", () => {
  it("canonicalizes request ids regardless of input case", () => {
    expect(intakeRequestIdSchema.parse("i12ab34cd")).toBe("I12AB34CD");
  });

  it("preserves queued details, scoped routing and an unacknowledged audit", () => {
    expect(intakeRequestSchema.parse(queueRecord)).toEqual(queueRecord);
    expect(intakeRequestSchema.safeParse({ ...queueRecord, id: "../I12AB34CD" }).success).toBe(false);
    expect(intakeRequestSchema.safeParse({ ...queueRecord, outbox: undefined }).success).toBe(false);
    expect(intakeRequestSchema.safeParse({ ...queueRecord, issue: { number: 44, url: "https://github.com/acme/app/issues/44" } }).success).toBe(false);
  });

  it("rejects a committed remote create missing its issue link", () => {
    const openIssue = { repository: "acme/app", marker: "binding-123", state: "in-flight" };
    expect(intakeRequestSchema.safeParse({ ...queueRecord, openIssue }).success).toBe(true);
    expect(intakeRequestSchema.safeParse({ ...queueRecord, openIssue: { ...openIssue, state: "committed" } }).success).toBe(false);
    expect(intakeRequestSchema.parse({
      ...queueRecord,
      openIssue: { ...openIssue, state: "committed" },
      issue: { number: 44, url: "https://github.com/acme/app/issues/44" },
    }).issue?.number).toBe(44);
  });

  it("enforces the title, details, display and send limits at the boundaries", () => {
    const input = { title: `  ${"x".repeat(200)}  `, details: "x".repeat(10_000), kind: "bug" };
    expect(intakeAddFieldsSchema.parse(input).title).toHaveLength(200);
    for (const patch of [{ title: " \t " }, { title: "x".repeat(201) }, { details: "x".repeat(10_001) }, { kind: "docs" }]) {
      expect(intakeAddFieldsSchema.safeParse({ ...input, ...patch }).success).toBe(false);
    }
    expect(intakeIssueFiltersSchema.parse({})).toEqual({ filter: "not-in", search: "", limit: 50 });
    expect(intakeIssueFiltersSchema.parse({ limit: 200 }).limit).toBe(200);
    for (const limit of [0, 201, 1.5]) expect(intakeIssueFiltersSchema.safeParse({ limit }).success).toBe(false);
    expect(intakeSendNumbersSchema.parse(Array.from({ length: 50 }, (_, index) => index + 1))).toHaveLength(50);
    for (const numbers of [[], [0], [1.5], Array.from({ length: 51 }, (_, index) => index + 1)]) {
      expect(intakeSendNumbersSchema.safeParse(numbers).success).toBe(false);
    }
  });

  it("retains the last sweep outcome per project and rejects corrupt state", () => {
    const state = { version: 1, projects: { "project-a": { at, result: "error", reason: "gh-missing" } } };
    expect(intakeSweepStateSchema.parse(state)).toEqual(state);
    expect(intakeSweepStateSchema.safeParse({ ...state, version: 2 }).success).toBe(false);
    expect(intakeSweepStateSchema.safeParse({ projects: { "project-a": { at: "yesterday", result: "ran" } }, version: 1 }).success).toBe(false);
  });

  it.each([
    [[], "feature"], [["enhancement"], "feature"], [["documentation"], "chore"],
    [["chore"], "chore"], [["Bug", "documentation"], "bug"],
  ] as const)("derives an issue kind from %j", (labels, kind) => {
    expect(kindFromLabels(labels)).toBe(kind);
  });

  it("qualifies manual and GitHub identities without collapsing projects or repositories", () => {
    const manual = { kind: "manual", requestId: "I12AB34CD" } as const;
    const issue = { kind: "github", repository: "Acme/App", number: 44 } as const;
    expect(sourceKeyOf("a", manual)).not.toBe(sourceKeyOf("b", manual));
    expect(sourceKeyOf("a", issue)).toBe(sourceKeyOf("a", { ...issue, repository: "acme/app" }));
    expect(sourceKeyOf("a", issue)).not.toBe(sourceKeyOf("b", issue));
    expect(sourceKeyOf("a", issue)).not.toBe(sourceKeyOf("a", { ...issue, repository: "acme/other" }));
    expect(sourceKeyOf("a", issue)).not.toBe(sourceKeyOf("a", manual));
  });
});
