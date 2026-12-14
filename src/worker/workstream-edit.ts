import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { digestBrief } from "../shared/approvals";
import { resolveDecisionPoints, workstreamIdSchema, type FactorySettings } from "../shared/factory-settings";
import { PROJECT_DIR, teamTitle } from "../shared/team";
import { MAX_FLOW_BYTES, parseFlow, qualifyFlowTarget, type Flow } from "../shared/workstream-flow";
import { planDelete, planSave } from "../shared/workstream-impact";
import { validateFlow, type FlowProblem } from "../shared/workstream-validate";
import type { OrcaAdapter } from "./adapter";
import { factoryRoot } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import { readPresets, teamFiles } from "./teams";
import type { WorkItems } from "./work-items";
import { flowContext, readWorkstreamCatalog } from "./workstream-flows";

const selectorSchema = z.strictObject({
  projectId: z.string().min(1).optional(),
  workspacePath: z.string().refine(isAbsolute).optional(),
});

const impactSchema = selectorSchema.extend({
  baseDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  op: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("save"), id: workstreamIdSchema, flow: z.unknown() }),
    z.strictObject({ kind: z.literal("delete"), id: workstreamIdSchema }),
  ]),
});

type WorkstreamEditDeps = {
  adapter: OrcaAdapter;
  workItems: Pick<WorkItems, "all" | "engineRouteEntries">;
  flowTeamResolver(root: string): (name: string) => Promise<boolean>;
};

function dependentProblems(id: string, old: Flow, next: Flow, siblings: readonly { id: string; flow: Flow }[], rules: FactorySettings["routing"]["rules"]): FlowProblem[] {
  const blocks = new Map(next.blocks.map(block => [block.id, block.kind]));
  const removed = new Set(old.blocks.filter(block => !blocks.has(block.id)).map(block => block.id));
  const invalidLinks = new Set(old.blocks.filter(block => block.kind !== "start" && (removed.has(block.id) || blocks.get(block.id) === "start")).map(block => block.id));
  const problems: FlowProblem[] = [];
  for (const sibling of siblings) {
    if (sibling.id === id) continue;
    for (const link of sibling.flow.links) {
      const target = qualifyFlowTarget(sibling.id, link.to);
      if (target.workstream === id && invalidLinks.has(target.block)) {
        problems.push({ blockId: null, code: "DEPENDENT_LINK", text: `Workstream "${sibling.id}" links to "${target.block}".` });
      }
    }
  }
  for (const { id: ruleId, goesTo } of rules) {
    if (goesTo.workstream === id && goesTo.block && removed.has(goesTo.block)) {
      problems.push({ blockId: null, code: "DEPENDENT_RULE", text: `Routing rule "${ruleId}" points to "${goesTo.block}".` });
    }
  }
  return problems;
}

export function createWorkstreamEditApi({ adapter, workItems, flowTeamResolver }: WorkstreamEditDeps) {
  return {
    async workstreamImpact(input: z.input<typeof impactSchema>) {
      const { op, baseDigest, ...selector } = impactSchema.parse(input);
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) return project;
      const { projectId, root } = project;
      const scope = { projectId, projectPath: root };
      const { id } = op;
      const path = join(root, PROJECT_DIR, "workstreams", `${id}.flow.json`);
      try {
        const { files, bad } = await readWorkstreamCatalog(root);
        const damaged = bad.find(entry => entry.id === id);
        if (damaged) return { ok: false as const, code: "damaged" as const, message: damaged.message };
        const current = files.find(entry => entry.id === id);
        const digest = current?.digest ?? null;
        if (baseDigest === null && current) return { ok: false as const, code: "exists" as const, message: `A workstream called ${id} already exists.` };
        if (baseDigest !== undefined && baseDigest !== digest) return { ok: false as const, code: "stale" as const, digest };
        const settings = await readFactorySettings(root);
        if (!settings.ok) return settings;
        const rules = settings.settings.routing.rules;
        let draft: Flow | undefined;
        if (op.kind === "save") {
          const parsed = parseFlow(JSON.stringify(op.flow) ?? "");
          if (!parsed.ok) return { ok: false as const, code: "invalid_flow" as const, message: parsed.message };
          draft = parsed.flow;
          if (Buffer.byteLength(`${JSON.stringify(draft, null, 2)}\n`) > MAX_FLOW_BYTES) {
            return { ok: false as const, code: "invalid_flow" as const, message: "Flow exceeds 256 KB." };
          }
          const flows = Object.fromEntries(files.map(({ id, flow }) => [id, flow]));
          flows[id] = draft;
          const context = await flowContext(flows, settings.settings, flowTeamResolver(root));
          const problems = validateFlow(draft, { ...context, workstreamId: id });
          const name = draft.name.trim().toLowerCase();
          if (files.some(entry => entry.id !== id && entry.flow.name.trim().toLowerCase() === name)) {
            problems.push({ blockId: null, code: "DUPLICATE_NAME", text: "A workstream already has this name." });
          }
          if (current) problems.push(...dependentProblems(id, current.flow, draft, files, rules));
          if (problems.length) return { ok: false as const, code: "problems" as const, problems };
        } else if (!current) {
          return { ok: false as const, code: "missing" as const, message: "This workstream no longer exists." };
        }
        // Preview only: a writer must recompute under work.lock and consume exactly the confirmed effects.
        const items = await workItems.all();
        const entries = await workItems.engineRouteEntries(projectId);
        const queued = new Map(entries.map(({ item, target }) => [item.id, target]));
        const impact = draft
          ? planSave(scope, id, current?.flow, draft, items, queued)
          : planDelete(scope, id, current!.flow, items, queued, rules, files);
        return { ok: true as const, ...impact, baseDigest: digest,
          token: digestBrief({ scope, id, kind: op.kind, digest, draft, impact: impact.token }) };
      } catch {
        return { ok: false as const, error: { code: "read_failed" as const, path, message: "Could not read the workstream or its dependencies." } };
      }
    },
    async workstreamEditContext(selector: z.input<typeof selectorSchema> = {}) {
      const project = await factoryRoot(adapter, selectorSchema.parse(selector));
      if (!project.ok) return project;
      const { root } = project;
      const settings = await readFactorySettings(root);
      if (!settings.ok) return settings;
      try {
        const [catalog, files, presets] = await Promise.all([
          readWorkstreamCatalog(root), teamFiles(root), readPresets(adapter.orca),
        ]);
        const teams = [
          ...files.flatMap(({ file, title, team }) => team ? [{ name: title, source: "file" as const, file, lead: team.lead, roles: team.roles }] : []),
          ...presets.map(({ id, team }) => ({ name: teamTitle(team), source: "preset" as const, id, lead: team.lead, roles: team.roles })),
        ];
        return {
          ...project,
          flows: Object.fromEntries(catalog.files.map(({ id, flow, digest, modifiedAt }) => [id, { flow, digest, modifiedAt }])),
          bad: catalog.bad,
          teams,
          commands: settings.settings.commands.map((command) => ({ ...command, kind: "terminal" as const, last: null })),
          decisionPoints: resolveDecisionPoints(settings.settings).map(({ id, name, fallback }) => ({ id, label: name, fallback })),
          gates: settings.settings.gates,
          links: { intake: true, decisions: true },
        };
      } catch {
        return { ok: false as const, error: { code: "read_failed" as const, path: join(root, PROJECT_DIR, "workstreams"), message: "Could not read the project's workstreams or teams." } };
      }
    },
  };
}
