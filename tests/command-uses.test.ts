import { expect, it } from "vitest";
import { commandUseConflict, commandUses } from "../src/shared/command-uses";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { FlowSchema } from "../src/shared/workstream-flow";

it("projects every named use separately, including disabled testers, but not one-offs", () => {
  const flow = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
    { id: "start", kind: "start", title: "Start", x: 0, y: 0, sub: "Intake" },
    { id: "check", kind: "command", title: "Check", x: 1, y: 0, mode: "run", command: "unit", onFail: "warn" },
    { id: "inline", kind: "command", title: "Inline", x: 2, y: 0, mode: "run", oneOff: "unit", onFail: "warn" },
    { id: "build", kind: "team", title: "Build", x: 3, y: 0, team: "Builders", skills: [], exit: { by: "command", command: "unit" } },
    { id: "end", kind: "end", title: "End", x: 4, y: 0, sub: "Complete" },
  ], links: [
    { id: "first", from: "start", to: "check", on: "next" },
    { id: "checked", from: "check", to: "inline", on: "next" },
    { id: "inline-done", from: "inline", to: "build", on: "next" },
    { id: "delivered", from: "build", to: "end", on: "next" },
  ] });
  const base = PRESET_TEAMS[0]!.team;
  const team = { ...base, roles: base.roles.map((role, i) => i ? role : { ...role,
    start: { kind: "condition" as const, text: "ready", check: "command" as const, command: "unit" } }) };
  const settings = { ...defaultFactorySettings(), uitest: { app: { start: "unit" }, testers: [
    { id: "unit", kind: "command" as const, on: false }, { id: "unit", kind: "command" as const, on: true },
    { id: "unit", kind: "skill" as const, on: true },
  ] } };
  const uses = commandUses("unit", { flows: [{ id: "delivery", flow }], teams: [{ file: "build.team.json", title: "Builders", team }], settings });
  expect(uses).toEqual([
    { kind: "block", label: "Delivery › Check", flowId: "delivery", route: { tab: "workstreams", workstream: "delivery", block: "check" } },
    { kind: "exit", label: "Delivery › Build", flowId: "delivery", route: { tab: "workstreams", workstream: "delivery", block: "build" } },
    { kind: "rolestart", label: `Builders › ${base.roles[0]!.name} starts`, route: { tab: "teams", team: "build.team.json" } },
    { kind: "uitest-start", label: "UI testing › Start it with", route: null },
    { kind: "uitest-tester", label: "UI testing › Tester", route: null },
    { kind: "uitest-tester", label: "UI testing › Tester", route: null },
  ]);
  expect(commandUseConflict(uses, null)).toBe("in_use");
  expect(commandUseConflict(uses, "delivery")).toBe("in_use");
  expect(commandUseConflict(uses.slice(0, 2), "delivery")).toBeNull();
  expect(commandUseConflict(uses.slice(0, 2), "other")).toBe("in_use");
  expect(commandUses("other", { flows: [{ id: "damaged", flow: null }], teams: [{ file: "bad", title: "Bad", team: null }], settings }))
    .toEqual([{ kind: "unreadable", label: "damaged" }, { kind: "unreadable", label: "bad" }]);
  expect(commandUseConflict([{ kind: "unreadable", label: "bad" }], null)).toBe("unreadable");
});
