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
import { commandUses } from "../shared/command-uses";
import { checkFlowSelection, projectCommandDependencies, withCommandReferences } from "./command-references";
import type { CommandResults } from "./command-results";
import { readPresets, teamFiles, withPresetSelection } from "./teams";
import type { EventLog } from "./event-log";
import type { ConfirmedFlowReconcile, ReconcileResult } from "./flow-sync";
import type { FlowSave, WorkItems } from "./work-items";
import { flowContext, readConfirmedFlowSource, readWorkstreamCatalog, saveWorkstreamFlow } from "./workstream-flows";
import type { WorkstreamDeletes } from "./workstream-delete";
import { assertWorkstreamWriteAdmitted, WorkLockBusyError } from "./work-lock";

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

const impactToken = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const saveSchema = selectorSchema.extend({
  id: workstreamIdSchema,
  flow: z.unknown(),
  baseDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  expect: impactToken.optional(),
  operationId: z.uuid().optional(),
});

const deleteSchema = selectorSchema.extend({
  id: workstreamIdSchema,
  expect: impactToken,
  operationId: z.uuid(),
  baseDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

type ReviewAdmission = { root: string; recheck(): Promise<void>; admit(): void };
const stale = () => ({ ok: false as const, code: "stale" as const });
const publicImpact = <T,>({ root: _root, name: _name, draft: _draft, ...impact }: T & { root: string; name: string; draft?: Flow }) => impact;

type WorkstreamEditDeps = {
  adapter: OrcaAdapter;
  commandResults?: Pick<CommandResults, "snapshot">;
  workItems: Pick<WorkItems, "all" | "engineRouteEntries">;
  writes?: {
    items: Pick<WorkItems, "withFlowLock">;
    deletes: WorkstreamDeletes;
    events: Pick<EventLog, "appendOnce">;
    namespace: string;
    stateRoot?: string;
    clock(): string;
    reconcile(projectId: string, save: FlowSave, scope: ConfirmedFlowReconcile & { root: string }): Promise<Pick<ReconcileResult, "returned">>;
  };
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

export function createWorkstreamEditApi({ adapter, workItems, flowTeamResolver, writes, commandResults }: WorkstreamEditDeps) {
  async function preview(project: Extract<Awaited<ReturnType<typeof factoryRoot>>, { ok: true }>, op: z.infer<typeof impactSchema>["op"], baseDigest?: string | null) {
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
        return { ok: true as const, ...impact, baseDigest: digest, root, name: draft?.name ?? current!.flow.name, draft,
          token: digestBrief({ scope, id, kind: op.kind, digest, draft, impact: impact.token }) };
      } catch {
        return { ok: false as const, error: { code: "read_failed" as const, path, message: "Could not read the workstream or its dependencies." } };
      }
  }
  async function inspectWorkstream(input: z.input<typeof impactSchema>) {
    const { op, baseDigest, ...selector } = impactSchema.parse(input);
    const project = await factoryRoot(adapter, selector);
    return project.ok ? preview(project, op, baseDigest) : project;
  }

  return {
    inspectWorkstream,
    async saveWorkstream(input: z.input<typeof saveSchema>, review?: ReviewAdmission) {
      const { id, flow, baseDigest, expect, operationId, ...selector } = saveSchema.parse(input);
      if (!writes) return { ok: false as const, code: "write-failed" as const, message: "Workstream writes are unavailable." };
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) return project;
      const { projectId, root } = project;
      if (review && root !== review.root) return stale();
      const admit = review?.admit;
      try {
        return await withPresetSelection(adapter.orca, () => withCommandReferences(root, recheck => writes.items.withFlowLock(async (save, lease) => {
          if (!lease) throw new Error("Workstream saving needs the live namespace lock.");
          await assertWorkstreamWriteAdmitted(writes.namespace, writes.stateRoot, { projectId, workstream: id });
          const op = { kind: "save" as const, id, flow };
          const impact = await preview(project, op, baseDigest);
          if (!impact.ok) return impact;
          if (expect !== impact.token && (expect !== undefined || impact.items.length > 0)) {
            return { ok: false as const, code: "impact-changed" as const, message: "Review the updated impact.", impact: publicImpact(impact) };
          }
          for (const row of impact.items) {
            await assertWorkstreamWriteAdmitted(writes.namespace, writes.stateRoot, row);
          }
          const original = baseDigest === null ? null : await readConfirmedFlowSource(root, id, baseDigest);
          if (baseDigest !== null && original === null) {
            const latest = await preview(project, op, baseDigest);
            return latest.ok ? { ok: false as const, code: "damaged" as const, message: "The workstream changed or cannot be read. Review it again." } : latest;
          }
          if (review) await review.recheck();
          const view = await saveWorkstreamFlow(project, id, flow, flowTeamResolver(root), { baseDigest, admit },
            { recheck, checkSelection: checkFlowSelection.bind(null, adapter.orca) });
          if (!view.ok) {
            admit?.();
            const latest = await preview(project, op, baseDigest);
            if (!latest.ok) return latest;
            return { ok: false as const, code: "write-failed" as const, message: view.error.message };
          }
          const rows = impact.items.filter(row => row.effect === "returns-to-inbox" && row.blockId !== null);
          const returns = new Map(rows.map(row => [row.itemId, { block: row.blockId!, label: row.blockTitle ?? row.blockId! }]));
          let returned: Pick<(typeof rows)[number], "itemId" | "label" | "title">[] = [];
          let eventError: string | null = null;
          try {
            const result = await writes.reconcile(projectId, save, { root, workstream: id, returns });
            const returnedIds = new Set(result.returned);
            returned = rows.filter(row => returnedIds.has(row.itemId)).map(({ itemId, label, title }) => ({ itemId, label, title }));
          } catch (error) {
            eventError = `Saved, but item reconciliation failed: ${error instanceof Error ? error.message : String(error)}`;
          }
          try {
            const previous = original === null ? null : parseFlow(original);
            const at = writes.clock();
            await writes.events.appendOnce(`workstream-save:${projectId}:${id}:${impact.token}:${operationId ?? at}`, {
              kind: "you", action: "settings-changed", actor: "user", projectId, text: `Saved workstream ${view.flow.name}`,
              data: { kind: "workstream-saved", workstream: id, renamed: previous?.ok === true && previous.flow.name !== view.flow.name },
            }, at, lease);
          } catch (error) {
            const message = `Saved, but the audit event failed: ${error instanceof Error ? error.message : String(error)}`;
            eventError = eventError ? `${eventError} ${message}` : message;
          }
          return { ok: true as const, view, returned, eventError };
        })));
      } catch (error) {
        return {
          ok: false as const,
          code: error instanceof WorkLockBusyError ? "busy" as const : "write-failed" as const,
          message: error instanceof Error ? error.message : "Could not save the workstream.",
        };
      }
    },
    async deleteWorkstream(input: z.input<typeof deleteSchema>, review?: ReviewAdmission) {
      const { id, expect, operationId, baseDigest, ...selector } = deleteSchema.parse(input);
      if (!writes) return { ok: false as const, code: "write-failed" as const, message: "Workstream writes are unavailable.", operationId };
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) return project;
      if (review && project.root !== review.root) return stale();
      const admit = review?.admit;
      const request = { id, expect, operationId, projectId: project.projectId, projectPath: project.root };
      try {
        return await writes.items.withFlowLock(async (_save, lease) => {
          if (!lease) throw new Error("Workstream deletion needs the live namespace lock.");
          if (review) await review.recheck();
          const retry = await writes.deletes.retry(lease, request, admit);
          if (retry) return { ok: true as const, ...retry };
          const impact = await preview(project, { kind: "delete", id }, baseDigest);
          if (!impact.ok) return impact;
          if (impact.token !== expect) return { ok: false as const, code: "impact-changed" as const, message: "Review the updated impact.", impact: publicImpact(impact) };
          if (review) await review.recheck();
          const original = await readConfirmedFlowSource(project.root, id, impact.baseDigest);
          if (original === null) return { ok: false as const, code: "damaged" as const, message: "The workstream changed or cannot be read. Review it again." };
          const { items, rules, crossLinks, token } = impact;
          admit?.();
          return { ok: true as const, ...await writes.deletes.start(lease, {
            ...request, original, impact: { items, rules, crossLinks, token }, at: writes.clock(),
          }, admit) };
        });
      } catch (error) {
        return {
          ok: false as const,
          code: error instanceof WorkLockBusyError ? "busy" as const : "write-failed" as const,
          message: error instanceof Error ? error.message : "Could not delete the workstream.",
          operationId,
        };
      }
    },
    async workstreamImpact(input: z.input<typeof impactSchema>) {
      const result = await inspectWorkstream(input);
      if (!result.ok) return result;
      return publicImpact(result);
    },
    async workstreamEditContext(selector: z.input<typeof selectorSchema> = {}) {
      const project = await factoryRoot(adapter, selectorSchema.parse(selector));
      if (!project.ok) return project;
      const { root } = project;
      const settings = await readFactorySettings(root);
      if (!settings.ok) return settings;
      try {
        const [catalog, files, presets, results] = await Promise.all([
          readWorkstreamCatalog(root), teamFiles(root), readPresets(adapter.orca), commandResults?.snapshot(project.projectId),
        ]);
        const refs = { ...projectCommandDependencies(catalog, files, presets), settings: settings.settings };
        const teams = [
          ...files.flatMap(({ file, title, team }) => team ? [{ name: title, source: "file" as const, file, lead: team.lead, roles: team.roles }] : []),
          ...presets.map(({ id, team }) => ({ name: teamTitle(team), source: "preset" as const, id, lead: team.lead, roles: team.roles })),
        ];
        return {
          ...project,
          flows: Object.fromEntries(catalog.files.map(({ id, flow, digest, modifiedAt }) => [id, { flow, digest, modifiedAt }])),
          bad: catalog.bad,
          teams,
          ...(results?.verdictsUnavailable && { verdictsUnavailable: true as const }),
          commands: settings.settings.commands.map(command => ({ ...command, kind: "terminal" as const,
            last: results?.rows.get(command.id)?.last ?? null, usedBy: commandUses(command.id, refs) })),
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
