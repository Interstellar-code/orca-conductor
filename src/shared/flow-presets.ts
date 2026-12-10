import type { Flow, FlowBlock, FlowLink } from "./workstream-flow";

export interface FlowCounts { stages: number; decisions: number; commands: number; gates: number }
export interface FlowNeeds { teams: string[]; commands: string[] }
export interface FlowPreset {
  id: "development" | "support" | "docs";
  name: string;
  color: string;
  flow: Flow;
  needs: FlowNeeds;
  counts: FlowCounts;
}

export function countFlowBlocks(blocks: readonly FlowBlock[]): FlowCounts {
  const counts = { stages: 0, decisions: 0, commands: 0, gates: 0 };
  for (const { kind } of blocks) {
    if (kind === "team") counts.stages++;
    if (kind === "decision") counts.decisions++;
    if (kind === "command") counts.commands++;
    if (kind === "gate") counts.gates++;
  }
  return counts;
}

export function formatFlowCounts({ stages, decisions, commands, gates }: FlowCounts): string {
  return `${stages} stage${stages === 1 ? "" : "s"} · ${decisions} decision${decisions === 1 ? "" : "s"} · ${commands} command${commands === 1 ? "" : "s"} · ${gates} gate${gates === 1 ? "" : "s"}`;
}

type PresetLink = [id: string, from: string, to: string, on?: FlowLink["on"], label?: string, max?: number];

function preset(id: FlowPreset["id"], name: string, color: string, blocks: FlowBlock[], edges: PresetLink[]): FlowPreset {
  const teams = new Set<string>();
  const commands = new Set<string>();
  for (const block of blocks) {
    if (block.kind === "team") {
      teams.add(block.team);
      if (block.exit.by === "command" && block.exit.command) commands.add(block.exit.command);
    } else if (block.kind === "command" && block.command) {
      commands.add(block.command);
    }
  }
  const links = edges.map(([id, from, to, on = "next", label, max]) => ({
    id, from, to, on, ...(label !== undefined && { label }), ...(max !== undefined && { max }),
  }));
  return { id, name, color, flow: { version: 1, name, color, blocks, links }, needs: { teams: [...teams], commands: [...commands] }, counts: countFlowBlocks(blocks) };
}

export const FLOW_PRESETS: readonly FlowPreset[] = [
  preset("development", "Development", "#60a5fa", [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 92, sub: "features and ideas" },
    { id: "plan", kind: "team", title: "Planning", x: 170, y: 40, team: "plan-review", skills: ["egm-draft", "egm-review"], exit: { by: "checks-then-jev" } },
    { id: "pcheck", kind: "decision", title: "Plan check", x: 495, y: 16, by: "rules-then-jev", question: "Is the plan complete?", point: "plancheck" },
    { id: "pgate", kind: "gate", title: "Plan approval", x: 765, y: 30, who: "owner", purpose: "plan", timeoutHours: 24 },
    { id: "build", kind: "team", title: "Build", x: 1030, y: 40, team: "plan-build", skills: ["codegraph"], exit: { by: "checks-then-jev" } },
    { id: "xcheck", kind: "command", title: "Tests pass?", x: 1345, y: 16, mode: "check", command: "unit", onFail: "stop" },
    { id: "qa", kind: "team", title: "QA", x: 1100, y: 330, team: "qa-live", skills: ["orca-cli"], exit: { by: "checks-then-jev" } },
    { id: "rgate", kind: "gate", title: "Release gate", x: 800, y: 320, who: "owner", purpose: "release", timeoutHours: 24 },
    { id: "rel", kind: "team", title: "Release", x: 470, y: 330, team: "release", skills: [], exit: { by: "command", command: "release" } },
    { id: "done", kind: "end", title: "Shipped", x: 520, y: 540, sub: "tag and release" },
  ], [
    ["e1", "in", "plan"], ["e2", "plan", "pcheck"], ["e3", "pcheck", "pgate", "yes", "complete"],
    ["e4", "pcheck", "plan", "no", "gaps · rework"], ["e5", "pgate", "build", "approved", "approved"],
    ["e5b", "pgate", "plan", "changes", "changes"], ["e6", "build", "xcheck"], ["e7", "xcheck", "qa", "yes", "passed"],
    ["e8", "xcheck", "build", "no", "rework", 2], ["e9", "qa", "rgate"], ["e10", "rgate", "rel", "approved", "approved"],
    ["e10b", "rgate", "qa", "changes", "changes"], ["e11", "rel", "done"],
  ]),
  preset("support", "Support", "#f472b6", [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 112, sub: "GitHub issues · bug" },
    { id: "route", kind: "decision", title: "Route", x: 215, y: 30, by: "rules-then-jev", question: "Which kind of bug is it?", point: "route",
      rule: { when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" } },
    { id: "tri", kind: "team", title: "Triage", x: 450, y: 40, team: "bug-triage", skills: ["codegraph"], exit: { by: "checks-then-jev" } },
    { id: "fix", kind: "team", title: "Fix", x: 760, y: 40, team: "bug-fix", skills: ["codegraph"], exit: { by: "checks-then-jev" } },
    { id: "xcheck", kind: "command", title: "e2e passes?", x: 1085, y: 16, mode: "check", command: "e2e", onFail: "stop" },
    { id: "ui", kind: "team", title: "UI fix", x: 450, y: 330, team: "ui-polish", skills: ["impeccable"], exit: { by: "checks-then-jev" } },
    { id: "qa", kind: "team", title: "QA", x: 760, y: 330, team: "qa-live", skills: ["orca-cli"], exit: { by: "checks-then-jev" } },
    { id: "rgate", kind: "gate", title: "Release gate", x: 1100, y: 310, who: "owner", purpose: "release", timeoutHours: 24 },
    { id: "done", kind: "end", title: "Patch released", x: 1330, y: 362, sub: "patch release" },
  ], [
    ["e1", "in", "route"], ["e2", "route", "tri", "yes", "code"], ["e3", "route", "ui", "no", "UI"],
    ["e4", "tri", "fix"], ["e5", "ui", "qa"], ["e6", "fix", "xcheck"], ["e7", "xcheck", "qa", "yes", "passed"],
    ["e8", "xcheck", "fix", "no", "rework", 2], ["e9", "qa", "rgate"], ["e10", "rgate", "done", "approved", "approved"],
    ["e10b", "rgate", "qa", "changes", "changes"],
  ]),
  preset("docs", "Docs", "#34d399", [
    { id: "in", kind: "start", title: "Intake", x: 0, y: 92, sub: "docs label" },
    { id: "write", kind: "team", title: "Write", x: 170, y: 40, team: "docs-write", skills: ["codegraph"], exit: { by: "checks-then-jev" } },
    { id: "dcheck", kind: "decision", title: "Docs check", x: 495, y: 16, by: "rules-then-jev", question: "Do the docs match the code?", point: "docscheck" },
    { id: "dgate", kind: "gate", title: "Review", x: 765, y: 30, who: "owner", purpose: "review", timeoutHours: 24 },
    { id: "links", kind: "command", title: "Link check", x: 1030, y: 60, mode: "run", command: "links", onFail: "warn" },
    { id: "done", kind: "end", title: "Published", x: 1330, y: 92, sub: "merged" },
  ], [
    ["e1", "in", "write"], ["e2", "write", "dcheck"], ["e3", "dcheck", "dgate", "yes", "matches"],
    ["e4", "dcheck", "write", "no", "gaps · rework"], ["e5", "dgate", "links", "approved", "approved"],
    ["e6", "dgate", "write", "changes", "changes"], ["e7", "links", "done"],
  ]),
];
