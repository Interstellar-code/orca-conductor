import type { BoardRoute } from "./board-views";
import type { FactorySettings } from "./factory-settings";
import type { Team } from "./team";
import type { Flow, FlowBlock } from "./workstream-flow";

export type UsedBy =
  | { kind: "block" | "exit" | "rolestart" | "uitest-start" | "uitest-tester"; label: string; route: BoardRoute | null; flowId?: string }
  | { kind: "unreadable"; label: string };

export interface CommandDependencies {
  flows: readonly { id: string; flow: Flow | null }[];
  teams: readonly { file: string; title: string; team: Team | null; route?: BoardRoute }[];
}

export function namedBlockCommand(block: FlowBlock): string | undefined {
  if (block.kind === "command" && block.oneOff === undefined) return block.command;
  if (block.kind === "team" && block.exit.by === "command") return block.exit.command;
}

export function commandUses(id: string, { flows, teams, settings }: CommandDependencies & { settings: FactorySettings }): UsedBy[] {
  const uses: UsedBy[] = [];
  for (const { id: flowId, flow } of flows) {
    if (!flow) {
      uses.push({ kind: "unreadable", label: flowId });
      continue;
    }
    for (const block of flow.blocks) {
      if (namedBlockCommand(block) !== id) continue;
      uses.push({ kind: block.kind === "team" ? "exit" : "block", label: `${flow.name} › ${block.title}`,
        flowId, route: { tab: "workstreams", workstream: flowId, block: block.id } });
    }
  }
  for (const { file, title, team, route } of teams) {
    if (!team) {
      uses.push({ kind: "unreadable", label: file });
      continue;
    }
    for (const { name, start } of team.roles) {
      if (start?.kind === "condition" && start.check === "command" && start.command === id) {
        uses.push({ kind: "rolestart", label: `${title} › ${name} starts`, route: route ?? { tab: "teams", team: file } });
      }
    }
  }
  if (settings.uitest?.app?.start === id) uses.push({ kind: "uitest-start", label: "UI testing › Start it with", route: null });
  for (const tester of settings.uitest?.testers ?? []) {
    if (tester.kind === "command" && tester.id === id) uses.push({ kind: "uitest-tester", label: "UI testing › Tester", route: null });
  }
  return uses;
}

/** A null target means removal. Widening to Factory scope needs no dependency check. */
export function commandUseConflict(uses: readonly UsedBy[], target: string | null): "unreadable" | "in_use" | null {
  if (uses.some(use => use.kind === "unreadable")) return "unreadable";
  return uses.some(use => !("flowId" in use) || use.flowId !== target) ? "in_use" : null;
}
