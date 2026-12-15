import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import { countFlowBlocks } from "../src/shared/flow-presets";
import { FlowSchema, stageNumbers } from "../src/shared/workstream-flow";
import { workstreamProposal } from "../src/shared/workstream-review";
import { validateFlow } from "../src/shared/workstream-validate";
import { editDigest, editFixture, editItems, editModifiedAt, workstreamEditScenarios } from "./board-workstream-edit-fixtures";

const methods = new Set(["api.workstreamEditContext", "api.workstreamImpact", "api.workstreamReview", "api.saveWorkstream", "api.deleteWorkstream"]);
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
  const confirm = new Map();
  let revision = 0;
  let changedImpact = false;
  let pending;
  const unavailable = () => ({ ok: false, error: { code: "remote_project", path: root, message: "Workstreams can only be edited in a local project." } });
  function impact(op, baseDigest) {
    const current = files.get(op.id);
    if (bad.some(row => row.id === op.id)) return fail("damaged", bad[0].message);
    if (baseDigest === null && current) return fail("exists", "A workstream already has this id.");
    const currentDigest = scenario === "edit-save-stale" && current ? "b".repeat(64) : current?.digest ?? null;
    if (baseDigest !== undefined && baseDigest !== currentDigest) return fail("stale", "Reload the latest version.", { digest: currentDigest });
    if (op.kind === "delete" && !current) return fail("missing", "This workstream no longer exists.");
    const settings = context();
    const items = (op.kind === "delete" || (op.flow.blocks.length < (current?.flow.blocks.length ?? 0))) &&
      ["edit-save-impact", "edit-remove-block", "edit-delete-confirm", "edit-review-unavailable"].includes(scenario) ? [...editItems] : [];
    if (changedImpact) items.push(editItems[0]);
    if (scenario === "edit-save-impact" && op.kind === "save" && op.flow.blocks.find(block => block.id === "build")?.title !== "Build") {
      items.push({ itemId: "build", label: "#53", title: "Build feature", status: "working", blockId: "build",
        blockTitle: "Build", effect: "edited-block", liveRunId: "run-build" });
    }
    if (op.kind === "save") {
      const problems = validateFlow(op.flow, { ...settings, workstreamId: op.id });
      if ([...files].some(([id, entry]) => id !== op.id && entry.flow.name.trim().toLowerCase() === op.flow.name.trim().toLowerCase())) {
        problems.push({ blockId: null, code: "DUPLICATE_NAME", text: "A workstream already has this name." });
      }
      if (problems.length) return fail("problems", "Fix these problems before saving.", { problems });
    }
    const key = JSON.stringify([op.kind, op.id, op.kind === "save" ? FlowSchema.parse(op.flow) : null, currentDigest, items]);
    if (!confirm.has(key)) confirm.set(key, `sha256:${(++revision).toString(16).padStart(64, "0")}`);
    const deletion = scenario === "edit-delete-confirm" && op.kind === "delete";
    return { ok: true, root, name: op.kind === "save" ? op.flow.name : current.flow.name, items,
      rules: deletion ? [{ ruleId: "bug-label", effect: "left-pointing-here" }] : [],
      crossLinks: deletion ? [{ workstream: "support", workstreamName: "Support", blockId: "tri", blockTitle: "Triage",
        linkId: "cross", effect: "left-dangling" }] : [],
      baseDigest: currentDigest, token: confirm.get(key) };
  }
  window.__answerFixtureWorkstream = ({ token, projectId: scope, approve }) => {
    const review = pending;
    if (!review || token !== review.token || scope !== projectId) throw new Error("Wrong workstream review.");
    pending = undefined;
    if (!approve) {
      review.reject(new Error("Workstream change declined in the sidebar."));
      return null;
    }
    const { op, baseDigest, expect } = review;
    if (scenario === "edit-save-changed") changedImpact = true;
    const updated = impact(op, baseDigest);
    let result;
    if (!updated.ok) result = updated;
    else if (expect !== updated.token) result = fail("impact-changed", "Review the updated impact.", { impact: updated });
    else {
      const returned = updated.items.filter(row => row.effect === "returns-to-inbox").map(({ itemId, label, title }) => ({ itemId, label, title }));
      if (op.kind === "delete") {
        files.delete(op.id);
        result = { ok: true, keptAt: `${root}/deleted-flows/${op.id}.flow.json`, returned };
      } else {
        const view = viewFor(op.id, op.flow, (++revision).toString(16).padStart(64, "0"));
        files.set(op.id, view);
        result = { ok: true, view, returned, eventError: null };
      }
    }
    review.resolve(result);
    return result;
  };

  return {
    has: name => methods.has(name),
    rows: () => [...files.values()],
    bad,
    unavailable: scenario === "edit-not-local" ? unavailable : null,
    async request(name, input) {
      requests.push({ name, input: structuredClone(input) });
      if (name === "api.saveWorkstream" || name === "api.deleteWorkstream") throw new Error(`${name} requires sidebar review.`);
      if (scenario === "edit-not-local") return unavailable();
      if (name === "api.workstreamEditContext") return {
        ok: true, projectId, root, bad, reviewAvailable: scenario !== "edit-review-unavailable",
        flows: Object.fromEntries([...files].map(([id, { flow, digest, modifiedAt }]) => [id, { flow, digest, modifiedAt }])),
        teams: teamFiles.map(({ file, title, team }) => ({ name: title, source: "file", file, lead: team.lead, roles: team.roles })),
        commands,
        decisionPoints: decisionPoints.map(({ id, name, fallback }) => ({ id, label: name, fallback })),
        gates: settings.gates, links: { intake: scenario !== "edit-start-panel-no-link", decisions: true },
      };
      if (name === "api.workstreamImpact") return impact(input.op, input.baseDigest);
      if (scenario === "edit-review-unavailable") throw new Error("Sidebar confirmation is unavailable in this build.");
      if (pending) throw new Error("Another workstream change is waiting for review.");
      const command = workstreamProposal.parse(input);
      const { kind, id, projectId: scope, baseDigest, expect } = command;
      if (scope !== projectId) throw new Error("Wrong workstream project.");
      const op = kind === "save" ? { kind, id, flow: command.flow } : { kind, id };
      const preview = impact(op, baseDigest);
      if (!preview.ok) return preview;
      if (expect !== preview.token) return fail("impact-changed", "Review the updated impact.", { impact: preview });
      const token = crypto.randomUUID();
      const response = new Promise((resolve, reject) => { pending = { op, baseDigest, expect, token, resolve, reject }; });
      const { items, rules, crossLinks, token: impactToken } = preview;
      try {
        const [result] = await Promise.all([response, window.__requestWorkstreamReview({
          command, root, name: preview.name, file: `.conductor/workstreams/${id}.flow.json`,
          impact: { items, rules, crossLinks, token: impactToken }, token, expiresAt: Date.now() + 60_000,
        })]);
        return result;
      } finally { if (pending?.token === token) pending = undefined; }
    },
  };
}
