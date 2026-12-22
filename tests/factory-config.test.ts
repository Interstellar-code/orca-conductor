import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { FactorySettingsSchema, checkFactoryRefs, resolveCommand } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { FlowSchema } from "../src/shared/workstream-flow";

test("the repository factory resolves all workstream commands and routing targets", () => {
  const settings = FactorySettingsSchema.parse(JSON.parse(readFileSync(".conductor/factory.json", "utf8")));
  expect(checkFactoryRefs(settings)).toEqual([]);
  const workstreams = ".conductor/workstreams";
  const flows = new Map(readdirSync(workstreams).filter(file => file.endsWith(".flow.json")).map(file => [
    file.slice(0, -".flow.json".length), FlowSchema.parse(JSON.parse(readFileSync(join(workstreams, file), "utf8"))),
  ]));
  const docs = FLOW_PRESETS.find(preset => preset.id === "docs")!;
  expect(readFileSync(join(workstreams, "docs.flow.json"), "utf8")).toBe(JSON.stringify(docs.flow, null, 2) + "\n");
  for (const [id, flow] of flows) {
    for (const block of flow.blocks) {
      const command = block.kind === "command" ? block.command : block.kind === "team" && block.exit.by === "command" ? block.exit.command : undefined;
      if (command) expect(resolveCommand(settings.commands, command, id), `${id}/${block.id}: ${command}`).toBeDefined();
    }
  }
  for (const { id, goesTo } of settings.routing.rules) {
    const flow = flows.get(goesTo.workstream);
    expect(flow, id).toBeDefined();
    if (goesTo.block !== null) expect(flow?.blocks.some(block => block.id === goesTo.block), id).toBe(true);
  }
});
