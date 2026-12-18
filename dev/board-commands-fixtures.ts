import type { BoardRoute } from "../src/shared/board-views";
import type { LastResult } from "../src/shared/command-result";
import type { FactoryCommand } from "../src/shared/factory-settings";

export const commandNow = "2026-12-08T17:00:00Z";
export const multiline = "  printf '%s\\n' \"build 'one'\"\n  npm run unit  \n";

export function commandRoute(scenario: string): BoardRoute | null {
  if (scenario.startsWith("picker-links-role")) return { tab: "teams" };
  if (scenario.startsWith("picker-")) return { tab: "workstreams", workstream: "development", edit: true,
    block: scenario === "picker-links-team-stage" ? "build" : "xcheck" };
  if (!/^commands($|-)/.test(scenario)) return null;
  const settings = { tab: "settings", section: "commands" } as const;
  if (["commands", "commands-loading", "commands-empty", "commands-error"].includes(scenario)) return settings;
  if (["commands-new", "commands-invalid", "commands-too-long"].includes(scenario)) return { ...settings, new: true };
  return { ...settings, command: "unit" };
}

export function commandDefinitions(scenario: string): FactoryCommand[] {
  if (scenario === "commands-empty") return [];
  const unit: FactoryCommand = { id: "unit", name: "Unit tests", line: "npm run unit", timeoutMinutes: 10, scope: null };
  if (scenario === "commands-long-text") Object.assign(unit, { name: "Run the integration suite against the deployment candidate", line: `npm test -- ${"a".repeat(1988)}` });
  if (scenario === "commands-multiline" || scenario === "commands-run-handoff") unit.line = multiline;
  if (scenario.startsWith("commands-jev-")) unit.judge = "exit-then-jev";
  if (["commands-result-file", "commands-file-runtime-unavailable"].includes(scenario)) unit.resultFile = true;
  return [unit, { id: "release", name: "Release check", line: "./scripts/release-check.sh", scope: "development", timeoutMinutes: 5 },
    { id: "e2e", name: "End-to-end tests", line: "npm run e2e", scope: null, timeoutMinutes: 20 },
    { id: "links", name: "Check links", line: "npm run links", scope: null, timeoutMinutes: 3 },
    { id: "lint", name: "Lint", line: "npm run lint", scope: null, timeoutMinutes: 5 }];
}

const outcomes: Record<string, LastResult["outcome"]> = {
  "commands-run-failed": "failed", "commands-run-timeout": "timed-out", "commands-host-error": "error",
  "commands-unclear": "unclear", "commands-cancelled": "cancelled", "commands-interrupted": "interrupted",
  "commands-guarded": "interrupted",
};
export function commandResult(scenario: string, id: string): LastResult | null {
  if (scenario === "picker-last-run-none" || scenario === "commands-never-run" || id === "links" || id === "lint") return null;
  const outcome = id === "unit" ? outcomes[scenario] ?? "passed" : id === "release" ? "failed" : "timed-out";
  return { outcome, ok: outcome === "passed", exitCode: outcome === "passed" ? 0 : outcome === "failed" ? 1 : null,
    durationMs: outcome === "timed-out" ? 600000 : outcome === "failed" ? 4000 : 9000,
    at: scenario === "commands-run-passed" ? commandNow : "2026-12-08T15:00:00Z", trigger: "manual", actor: "user", from: "settings" };
}
