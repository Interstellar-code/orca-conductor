import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { Flow } from "../src/shared/workstream-flow";

const editStates = [
  "view", "damaged", "not-local", "clean", "dirty", "palette-full", "link-replace", "link-refused", "cross-link", "cross-missing",
  "team-panel", "decision-panel", "command-check", "command-run", "gate-panel", "gate-other", "start-panel", "start-panel-no-link", "end-panel",
  "problems", "problems-clear", "remove-block", "save-impact", "save-stale", "save-changed", "save-busy", "rename", "name-taken", "delete-confirm",
  "delete-refused-dirty", "new", "clone", "discard-confirm", "leave-guard", "from-escalation", "long-text", "review-unavailable",
] as const;
export type WorkstreamEditScenario = `edit-${typeof editStates[number]}`;
export const workstreamEditScenarios = editStates.map((name): WorkstreamEditScenario => `edit-${name}`);

export const editDigest = "a".repeat(64);
export const editModifiedAt = "2026-12-14T12:00:00.000Z";
export const editItems = [46, 49].map(number => ({ itemId: `I000000${number}`, label: `#${number}`, title: `QA request ${number}`,
  status: number === 49 ? "needs" : "working", blockId: "qa", blockTitle: "QA", effect: "returns-to-inbox",
  ...(number === 49 && { takenOver: true }), liveRunId: number === 49 ? "run-49" : null }));

export function editFixture(scenario: string) {
  const flow = structuredClone(FLOW_PRESETS[0].flow);
  const update = (fn: (block: Flow["blocks"][number]) => Flow["blocks"][number]) => { flow.blocks = flow.blocks.map(fn); };
  if (scenario === "edit-palette-full") {
    while (flow.blocks.length < 60) flow.blocks.push({ id: `more-${flow.blocks.length}`, kind: "end", title: "End", sub: "", x: (flow.blocks.length % 8) * 160, y: 440 + Math.floor(flow.blocks.length / 8) * 75 });
  }
  if (scenario === "edit-long-text") update(block => block.kind === "team" && block.id === "plan" ? { ...block, title: "Very long stage name ".repeat(4).slice(0, 80) } : block);
  if (scenario === "edit-gate-other") update(block => block.kind === "gate" ? { ...block, timeoutHours: 12 } : block);
  if (scenario === "edit-command-run") {
    update(block => block.kind === "command" ? { ...block, mode: "run" } : block);
    flow.links = flow.links.flatMap(link => {
      if (link.from !== "xcheck") return [link];
      return link.on === "yes" ? [{ id: link.id, from: link.from, to: link.to, on: "next" }] : [];
    });
  }
  if (scenario === "edit-cross-link" || scenario === "edit-cross-missing") {
    const link = flow.links.find(link => link.from === "in");
    if (link) link.to = `support/${scenario === "edit-cross-missing" ? "missing" : "tri"}`;
  }
  if (["edit-problems", "edit-problems-clear", "edit-from-escalation"].includes(scenario)) {
    update(block => block.kind === "team" && block.id === "plan" ? { ...block, team: "" } : block);
  }
  return flow;
}
