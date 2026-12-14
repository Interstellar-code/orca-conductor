import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { resolveDecisionPoints } from "../shared/factory-settings";
import { PROJECT_DIR, teamTitle } from "../shared/team";
import type { OrcaAdapter } from "./adapter";
import { factoryRoot } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import { readPresets, teamFiles } from "./teams";
import { readWorkstreamCatalog } from "./workstream-flows";

const selectorSchema = z.strictObject({
  projectId: z.string().min(1).optional(),
  workspacePath: z.string().refine(isAbsolute).optional(),
});

type WorkstreamEditDeps = { adapter: OrcaAdapter };

export function createWorkstreamEditApi({ adapter }: WorkstreamEditDeps) {
  return {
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
