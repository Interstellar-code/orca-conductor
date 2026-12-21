import { checkFactoryRefs, resolveCommandOptions } from "../src/shared/factory-settings";
import { commandUseConflict, commandUses } from "../src/shared/command-uses";
import { commandIdForName, settingsProposal } from "../src/shared/settings-review";
import { commandDefinitions, commandNow, commandResult } from "./board-commands-fixtures";

const failure = (code, message) => ({ ok: false, error: { code, message } });
const stale = failure("stale", "The settings changed. Reload before trying again.");
const invalid = failure("invalid", "Check the command fields and try again.");
const busy = failure("already-pending", "Review the pending change in the Conductor sidebar first.");
export const commandMethods = new Set(["api.commands", "api.requestCommandRun", "api.commandRunStatus", "api.cancelCommandRun"]);

export function fakeBoardCommands(scenario, base, dependencies, changed) {
  const { projectId, root } = base;
  const settings = { ...base.settings, commands: commandDefinitions(scenario) };
  const results = new Map(settings.commands.map(({ id }) => [id, commandResult(scenario, id)]));
  if (dependencies.jevVerdict) results.set("unit", { ...results.get("unit"), trigger: "block", actor: "conductor",
    outcome: "timed-out", ok: false, exitCode: null, jev: { verdict: "pass", score: 0.88 } });
  let revision = base.revision;
  let damaged = scenario === "commands-cold-damaged";
  let damageAfterRead = scenario === "commands-file-damaged";
  let readError = scenario === "commands-error";
  let saveError = scenario === "commands-save-fails" || scenario === "commands-save-stale";
  let loading = scenario === "commands-loading";
  const releases = [];
  let save;
  let run;
  const guarded = scenario === "commands-guarded" ? "unit" : null;
  let running = scenario === "commands-running" ? "unit" : null;
  const reserved = id => id === running || id === guarded;
  let runNow = !["commands", "commands-disabled-untrusted", "commands-development", "commands-unknown"].includes(scenario);
  const resultFile = scenario !== "commands-file-runtime-unavailable";
  const uses = id => commandUses(id, { ...dependencies, settings });
  const rows = () => settings.commands.map(command => ({ ...command, options: resolveCommandOptions(command),
    running: command.id === running ? { since: commandNow } : null, ...(command.id === guarded && { guarded: true }),
    last: results.get(command.id) ?? null, usedBy: uses(command.id) }));
  const pending = () => save || run?.status.state === "pending" || scenario === "commands-already-pending";
  function answerSave(approve) {
    if (!save) throw new Error("No pending settings review.");
    const entry = save;
    save = null;
    if (!approve) return entry.reject(new Error("Review cancelled. Nothing was saved."));
    settings.commands = entry.next;
    if (entry.remove) results.delete(entry.remove);
    revision = crypto.randomUUID();
    entry.resolve({ ok: true, revision });
    changed();
  }
  function review(input) {
    const parsed = settingsProposal.safeParse(input);
    if (!parsed.success || !parsed.data.command || input.projectId !== projectId) return invalid;
    if (pending()) return busy;
    if (input.revision !== revision || damaged) return stale;
    if (saveError) {
      saveError = false;
      return scenario === "commands-save-stale" ? stale : failure("error", "Could not write factory.json. Try again.");
    }
    const { kind, id, expect, value } = parsed.data.command;
    const commands = settings.commands;
    const before = commands.find(row => row.id === id);
    if (kind === "add") {
      if (value.id !== commandIdForName(value.name, commands.map(row => row.id))) return invalid;
    } else {
      if (!before || Object.keys({ ...before, ...expect }).some(key => before[key] !== expect[key])) return stale;
      if (value && value.id !== id) return invalid;
      if (!value || value.scope && value.scope !== before.scope) {
        const conflict = commandUseConflict(uses(id), value?.scope ?? null);
        if (conflict || !value && reserved(id)) return failure(conflict ?? "in_use", "This command may still be in use.");
      }
    }
    if (value?.scope && !dependencies.flows.some(row => row.id === value.scope && row.flow)) return invalid;
    const next = kind === "add" ? [...commands, value] : kind === "remove" ? commands.filter(row => row.id !== id)
      : commands.map(row => row.id === id ? value : row);
    if (checkFactoryRefs({ ...settings, commands: next }).length) return failure("in_use", "Other uses need this command.");
    return new Promise((resolve, reject) => {
      save = { resolve, reject, next, remove: kind === "remove" ? id : null };
      if (scenario === "commands-save-confirmed") answerSave(true);
      if (scenario === "commands-save-cancelled") answerSave(false);
    });
  }
  function answerRun(reason) {
    if (run?.status.state !== "pending") throw new Error("No pending run review.");
    if (!reason) running = run.id;
    if (reason === "unauthorized") runNow = false;
    run.status = reason ? { state: "refused", reason } : { state: "running" };
    changed();
  }
  window.__commands = {
    answerSave, answerRun,
    finish(outcome = "passed") {
      if (!running) throw new Error("No running command.");
      const result = commandResult(`commands-${outcome === "failed" ? "run-failed" : outcome === "timed-out" ? "run-timeout" : outcome === "error" ? "host-error" : outcome}`, "unit");
      result.at = commandNow;
      results.set(running, result);
      if (run) run.status = { state: "finished", result, ...(outcome === "error" && { reason: "Orca could not create a terminal." }) };
      running = null;
      changed();
    },
    damage() { damaged = true; changed(); },
    recover() { damaged = readError = loading = false; releases.splice(0).forEach(resolve => resolve()); changed(); },
  };
  return {
    rows,
    settings: () => damaged ? { ok: false, error: { code: "invalid_json", path: base.path, message: "The settings could not be read." } }
      : structuredClone({ ...base, revision, settings }),
    async request(name, input) {
      if (name === "api.commands") {
        if (loading) await new Promise(resolve => releases.push(resolve));
        if (readError || damaged) return failure(damaged ? "file" : "error", "Could not read the commands.");
        if (damageAfterRead) {
          damageAfterRead = false;
          setTimeout(() => window.__commands.damage(), 200);
        }
        return { ok: true, projectId, root, revision, live: scenario === "commands-jev-on",
          capabilities: { resultFile, runNow, runNowReason: runNow ? null : "unauthorized" }, commands: rows() };
      }
      if (name === "api.settingsReview") return review(input);
      if (name === "api.cancelSettingsReview") { answerSave(false); return null; }
      if (name === "api.openConductorPanel") return true;
      if (name === "api.requestCommandRun") {
        if (!runNow) return failure("unauthorized", "Run now is unavailable.");
        if (pending()) return busy;
        if (input.revision !== revision || damaged) return stale;
        if (reserved(input.id)) return failure("already-running", "This command is already reserved.");
        const requestId = crypto.randomUUID();
        run = { requestId, id: input.id, status: { state: "pending" } };
        const reason = { "commands-decline": "declined", "commands-expiry": "expired", "commands-stale": "stale", "commands-authority-lost": "unauthorized" }[scenario];
        if (reason) answerRun(reason);
        return { requestId };
      }
      if (!run || input.requestId !== run.requestId || input.projectId !== projectId) return failure("not_found", "Request not found.");
      if (name === "api.cancelCommandRun") { answerRun("cancelled"); return { ok: true }; }
      return run.status;
    },
  };
}
