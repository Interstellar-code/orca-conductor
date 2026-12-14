import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import { countFlowBlocks } from "../src/shared/flow-presets";
import { stageNumbers } from "../src/shared/workstream-flow";
import { validateFlow } from "../src/shared/workstream-validate";
import { editDigest, editFixture, editItems, editModifiedAt, workstreamEditScenarios } from "./board-workstream-edit-fixtures";

const methods = new Set(["api.workstreamEditContext", "api.workstreamImpact", "api.saveWorkstream", "api.deleteWorkstream"]);
const fail = (code, message, fields) => ({ ok: false, code, message, ...fields });

export function fakeWorkstreamEdit(scenario, project, currentViews, teamFiles) {
  if (!workstreamEditScenarios.includes(scenario)) return null;
  const requests = window.__editRequests = [];
  const projectId = project.projectId;
  const root = `/fixtures/${projectId}`;
  const settings = defaultFactorySettings();
  const graph = editFixture(scenario);
  const files = new Map(currentViews.map(view => [view.id, { ...view, digest: editDigest }]));
  const bad = scenario === "edit-damaged" ? [{ id: "development", path: `${root}/.conductor/workstreams/development.flow.json`, code: "invalid_json", message: "This workstream contains invalid JSON." }] : [];
  if (bad.length) files.delete("development");
  const commands = ["unit", "release", "e2e", "links"].map(id => ({
    id, name: id, line: `npm run ${id}`, scope: "development", kind: "terminal", last: null,
  }));
  const teamNames = new Set(teamFiles.map(file => file.title));
  const decisionPoints = resolveDecisionPoints(settings);
  const context = () => ({
    flows: Object.fromEntries([...files].map(([id, entry]) => [id, entry.flow])),
    hasTeam: name => teamNames.has(name),
    resolveCommand: id => commands.find(command => command.id === id),
    decisionPoints: new Set(decisionPoints.map(point => point.id)),
    gates: settings.gates,
  });
  const viewFor = (id, flow, digest) => ({ id, digest, flow, path: `${root}/.conductor/workstreams/${id}.flow.json`, modifiedAt: editModifiedAt,
    counts: countFlowBlocks(flow.blocks), stageNumbers: stageNumbers(flow), problems: [] });
  if (!bad.length && files.has("development")) files.set("development", viewFor("development", graph, editDigest));
  const handled = new Map();
  const confirm = new Map();
  let revision = 0;
  const unavailable = () => ({ ok: false, error: { code: "remote_project", path: root, message: "Workstreams can only be edited in a local project." } });
  function impact(op, baseDigest) {
    const current = files.get(op.id);
    if (bad.some(row => row.id === op.id)) return fail("damaged", bad[0].message);
    if (baseDigest === null && current) return fail("exists", "A workstream already has this id.");
    if (baseDigest !== undefined && baseDigest !== (current?.digest ?? null)) return fail("stale", "Reload the latest version.", { digest: current?.digest ?? null });
    if (op.kind === "delete" && !current) return fail("missing", "This workstream no longer exists.");
    const settings = context();
    const items = (op.kind === "delete" || (op.flow.blocks.length < (current?.flow.blocks.length ?? 0))) && ["edit-save-impact", "edit-save-changed", "edit-remove-block", "edit-delete-confirm"].includes(scenario) ? editItems : [];
    if (op.kind === "save") {
      const problems = validateFlow(op.flow, { ...settings, workstreamId: op.id });
      if (scenario === "edit-name-taken" || [...files].some(([id, entry]) => id !== op.id && entry.flow.name.trim().toLowerCase() === op.flow.name.trim().toLowerCase())) {
        problems.push({ blockId: null, code: "DUPLICATE_NAME", text: "A workstream already has this name." });
      }
      if (problems.length) return fail("problems", "Fix these problems before saving.", { problems });
    }
    const key = JSON.stringify([op, current?.digest, items]);
    if (!confirm.has(key)) confirm.set(key, `sha256:${(++revision).toString(16).padStart(64, "0")}`);
    return { ok: true, items, rules: [], crossLinks: [], baseDigest: current?.digest ?? null, token: confirm.get(key) };
  }
  return {
    has: name => methods.has(name),
    rows: () => [...files.values()],
    bad,
    unavailable: scenario === "edit-not-local" ? unavailable : null,
    request(name, input) {
      requests.push({ name, input: structuredClone(input) });
      if (scenario === "edit-not-local") return unavailable();
      if (name === "api.workstreamEditContext") return {
        ok: true, projectId, root, bad,
        flows: Object.fromEntries([...files].map(([id, { flow, digest, modifiedAt }]) => [id, { flow, digest, modifiedAt }])),
        teams: teamFiles.map(({ file, title, team }) => ({ name: title, source: "file", file, lead: team.lead, roles: team.roles })),
        commands,
        decisionPoints: decisionPoints.map(({ id, name, fallback }) => ({ id, label: name, fallback })),
        gates: settings.gates, links: { intake: scenario !== "edit-start-panel-no-link", decisions: true },
      };
      if (name === "api.workstreamImpact") return impact(input.op, input.baseDigest);
      if (scenario === "edit-save-busy") return fail("busy", "Another factory action is in progress. Try again.");
      const deleting = name === "api.deleteWorkstream";
      if (deleting && handled.has(input.operationId)) return handled.get(input.operationId);
      const op = deleting ? { kind: "delete", id: input.id } : { kind: "save", id: input.id, flow: input.flow };
      const reviewed = impact(op, input.baseDigest);
      if (!reviewed.ok) return reviewed;
      if (!deleting && scenario === "edit-save-stale") return fail("stale", "Reload the latest version.", { digest: "b".repeat(64) });
      if ((scenario === "edit-save-changed" && !deleting) || (input.expect !== reviewed.token && (deleting || reviewed.items.length || input.expect !== undefined))) {
        return fail("impact-changed", "Review the updated impact.", { impact: reviewed });
      }
      const returned = reviewed.items.map(({ itemId, label, title }) => ({ itemId, label, title }));
      if (deleting) {
        files.delete(input.id);
        const result = { ok: true, keptAt: `${root}/deleted-flows/${input.id}.flow.json`, returned };
        handled.set(input.operationId, result);
        return result;
      }
      const view = viewFor(input.id, structuredClone(input.flow), (++revision).toString(16).padStart(64, "0"));
      files.set(input.id, view);
      return { ok: true, view, returned, eventError: null };
    },
  };
}
