import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePlan, TEMPLATE_V1 } from "../src/shared/plan-template";

const doc = readFileSync(new URL("../docs/plans/conductor-plan-template.md", import.meta.url), "utf8");
const draft = readFileSync(new URL("../docs/plans/draft-conductor-plan-template.md", import.meta.url), "utf8");

function draftWriterRules(): string[] {
  const section = draft.slice(draft.indexOf("Rules for writers"));
  const rules: string[] = [];
  for (const line of section.split("\n").slice(1)) {
    if (!line.trim()) {
      if (rules.length) break;
      continue;
    }
    if (!/^[1-9]\d*\.\s/.test(line)) break;
    rules.push(line);
  }
  return rules;
}

describe("published plan template", () => {
  it("is the template constant byte for byte", () => {
    expect(doc).toBe(TEMPLATE_V1);
  });

  it("carries the six writer rules verbatim from the draft", () => {
    const rules = draftWriterRules();
    expect(rules).toHaveLength(6);
    for (const rule of rules) expect(doc).toContain(rule);
    const published = doc.slice(doc.indexOf("## Writer rules")).split("\n").filter((line) => /^[1-9]\d*\.\s/.test(line));
    expect(published).toEqual(rules);
  });

  it("shows numbered goals and the gate proof that covers them", () => {
    expect(doc).toMatch(/^G1: <.+>$/m);
    expect(doc).toMatch(/\(proves: G1\)$/m);
  });

  it("shows risk levels, guards and targets, and open question blocks and picks", () => {
    expect(doc).toMatch(/^<!-- K1 — <.+> — level 5 — guard: <.+> — task 1 -->$/m);
    expect(doc).toMatch(/^<!-- Q1 — <.+> — blocks: 1 — pick: <.+> -->$/m);
  });

  it("shows both phase forms without making both active sections", () => {
    const phasesAt = doc.indexOf("## Phases");
    expect(phasesAt).toBeGreaterThan(-1);
    const commentStart = doc.lastIndexOf("<!--", phasesAt);
    const commentEnd = doc.indexOf("-->", phasesAt);
    expect(commentStart).toBeGreaterThan(-1);
    expect(commentEnd).toBeGreaterThan(phasesAt);
    const guidance = doc.slice(commentStart, commentEnd);
    expect(guidance).toMatch(/^### Phase 1: <.+>$/m);
    expect(guidance).toContain("- Team: .conductor/teams/<name>.team.json");
    expect(guidance).toMatch(/^- Entry: .+$/m);
    expect(guidance).toMatch(/^- Exit: .+$/m);
    expect(guidance).toMatch(/^#### 1\. <.+>$/m);
    const parsed = parsePlan(doc);
    expect([...parsed.sections.keys()]).toContain("Tasks");
    expect([...parsed.sections.keys()]).not.toContain("Phases");
  });

  it("keeps the writer rules and the commented examples out of the parsed plan", () => {
    const parsed = parsePlan(doc);
    expect(parsed.sections.has("Writer rules")).toBe(false);
    expect(parsed.errors.map(({ code }) => code)).toEqual(["TITLE"]);
  });
});
