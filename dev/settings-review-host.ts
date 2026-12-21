import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PATCHABLE_PATHS, validateSettingsPatches } from "../src/shared/board-settings";
import { FactorySettingsSchema, resolveDecisionPoints } from "../src/shared/factory-settings";
import type { OrcaWorker } from "../src/worker/adapter";
import { SWAP_STRATEGY } from "../src/worker/fallback";
import { readFactorySettings, updateFactorySettings, type JevModelSelection } from "../src/worker/factory-settings";
import { registerSettingsReview, reviewFactorySettings, settingsReviewChanges } from "../src/worker/settings-review";
import { boardAgentSettings } from "./board-limits-fixtures";
import { setNotifyFixture } from "./board-notify-fixtures";

export async function seedLimitsSettings(root: string, scenario: string) {
  if (!scenario.startsWith("agents") || scenario === "agents-no-chains") return;
  const result = await updateFactorySettings(root, current => boardAgentSettings(scenario, current));
  if (!result.ok) throw new Error(result.error.message);
}

export async function seedNotificationSettings(root: string, scenario: string) {
  if (scenario === "notifications-file-damaged") {
    await mkdir(join(root, ".conductor"), { recursive: true });
    await writeFile(join(root, ".conductor", "factory.json"), "{\n  \"version\": ");
    return;
  }
  const result = await updateFactorySettings(root, current => {
    const settings = { ...current, quietHours: { ...current.quietHours }, notifications: { ...current.notifications }, digest: { ...current.digest } };
    setNotifyFixture(scenario, settings);
    return settings;
  });
  if (!result.ok) throw new Error(result.error.message);
}

/** A fake Orca transport around the actual review and settings-file handlers. */
export function settingsReviewHost(root: string, changed: (event: string, value: unknown, panel?: string) => void, withJevModelSelection?: JevModelSelection) {
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  const handlers = new Map<string, Handler>();
  const board = { id: "board", surface: "editor", contributionId: "factory-board" };
  const sidebar = { id: "sidebar", surface: "panel", contributionId: "dashboard" };
  let inScope = true;
  const review = registerSettingsReview({
    handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; },
    post(event, value, target) { changed(event, value, target?.panel); },
  }, panel => panel === board, async command => {
    const current = await readFactorySettings(root);
    if (!current.ok) throw new Error(current.error.message);
    if (current.revision !== command.revision) throw new Error("Factory settings changed. Read the latest revision and retry.");
    const changes = withJevModelSelection ? await reviewFactorySettings(current.settings, command, withJevModelSelection)
      : settingsReviewChanges(current.settings, command, PATCHABLE_PATHS, FactorySettingsSchema);
    return { command, projectId: command.projectId, projectName: "web", root, file: ".conductor/factory.json", changes };
  }, async () => inScope, async ({ command }, recheck) => updateFactorySettings(root, current => {
    const result = validateSettingsPatches(current, command.patches);
    return result.ok ? result.settings : "invalid_settings";
  }, { expectedRevision: command.revision, recheck, withJevModelSelection }).then(result => {
    if (result.ok) changed("changed", { runs: [] });
    return result;
  }));
  return {
    async settings() {
      const result = await readFactorySettings(root);
      return result.ok ? { ...result, projectId: "web", root, decisions: resolveDecisionPoints(result.settings), memberLimitStrategy: SWAP_STRATEGY } : result;
    },
    request(name: string, input: unknown, surface: "board" | "sidebar") {
      const handler = handlers.get(name);
      if (!handler) throw new Error(`Unknown review request: ${name}`);
      return handler(input, { panel: surface === "board" ? board : sidebar } as unknown as Parameters<Handler>[1]);
    },
    scope(value: boolean) { inScope = value; },
    changeLabel(label: string) { return updateFactorySettings(root, current => ({ ...current, intake: { ...current.intake, github: { ...current.intake.github, label } } })); },
    stop: review.stop,
  };
}
