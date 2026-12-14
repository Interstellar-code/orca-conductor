import { isAbsolute } from "node:path";
import type { IntakeAutomationRow, IntakeAutomationsResult } from "../shared/intake";

export interface AutomationSettings {
  executable: string;
  project: string;
  repository: string | null;
  label: string;
  sweepMinutes: number;
  runner: string;
}

export type AutomationSpec = Omit<IntakeAutomationRow, "status">;
export type AutomationPortResult<T> =
  | { kind: "supported"; value: T }
  | { kind: "unsupported" }
  | { kind: "error"; message: string };

export interface AutomationPort {
  list(specs: readonly AutomationSpec[]): Promise<AutomationPortResult<readonly AutomationSpec["name"][]>>;
  create(specs: readonly AutomationSpec[]): Promise<AutomationPortResult<readonly AutomationSpec["name"][]>>;
}

/** A fallback is eligible only after S0 verifies the complete installation and firing. */
export interface VerifiedOwnerSetup {
  steps: string;
  executable: string;
  project: string;
  repository: string;
  label: string;
  sweepMinutes: number;
  runner: string;
  listener: string;
  ownerContext: string;
  profile: string;
  observedFiring: string;
}

export const unverifiedAutomationPort: AutomationPort = {
  async list() { return { kind: "unsupported" }; },
  async create() { return { kind: "unsupported" }; },
};

function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function automationSpecs(settings: AutomationSettings): AutomationSpec[] {
  if (!isAbsolute(settings.executable)) throw new Error("Automation executable must be an absolute path");
  const cli = quote(settings.executable);
  const project = quote(settings.project);
  const specs: AutomationSpec[] = [{
    name: "Intake sweep",
    trigger: `Every ${settings.sweepMinutes} min`,
    precheck: `${cli} factory pending --project ${project}`,
    command: `${cli} intake sweep --project ${project}`,
    runs: settings.runner,
  }];
  if (settings.repository) specs.push({
    name: "GitHub label trigger",
    trigger: `github.labeled repository=${settings.repository} label=${settings.label}`,
    precheck: null,
    command: `${cli} intake sweep --project ${project}`,
    runs: settings.runner,
  });
  return specs;
}

function ownerInstructions(settings: AutomationSettings, setup?: VerifiedOwnerSetup): string | undefined {
  if (!setup || !setup.steps.trim() || !setup.listener.trim() || !setup.observedFiring.trim()
      || !setup.ownerContext.trim() || !setup.profile.trim() || !setup.label.trim()
      || !setup.runner.trim() || !setup.project.trim() || !setup.repository.trim()
      || setup.executable !== settings.executable || setup.project !== settings.project
      || setup.repository !== settings.repository || setup.label !== settings.label
      || setup.sweepMinutes !== settings.sweepMinutes || setup.runner !== settings.runner) return undefined;
  return setup.steps;
}

export async function ensureAutomations(
  settings: AutomationSettings,
  options: { create?: boolean; port?: AutomationPort; ownerSetup?: VerifiedOwnerSetup } = {},
): Promise<IntakeAutomationsResult> {
  const specs = automationSpecs(settings);
  const port = options.port ?? unverifiedAutomationPort;
  let probe: AutomationPortResult<readonly AutomationSpec["name"][]>;
  try {
    probe = await port.list(specs);
  } catch (error) {
    probe = { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
  const rows: IntakeAutomationRow[] = specs.map((spec) => ({
    ...spec,
    status: probe.kind === "supported" ? (probe.value.includes(spec.name) ? "exists" : "missing") : "unknown",
  }));
  if (!settings.repository) rows.push({
    name: "GitHub label trigger", trigger: "No GitHub repository", precheck: null, command: null, runs: settings.runner, status: "unconfigured",
  });
  if (probe.kind === "error") return { automations: rows, reason: probe.message };
  if (rows.every((row) => row.status === "exists" || row.status === "unconfigured")) return { automations: rows };
  if (!options.create) {
    return { automations: rows, reason: ownerInstructions(settings, options.ownerSetup) ?? "Automation setup is unverified." };
  }
  let creation: AutomationPortResult<readonly AutomationSpec["name"][]>;
  try {
    creation = await port.create(specs.filter((_, i) => rows[i].status !== "exists"));
  } catch (error) {
    creation = { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }
  if (creation.kind === "error") return { automations: rows, reason: creation.message };
  if (creation.kind === "unsupported") {
    return { automations: rows, reason: ownerInstructions(settings, options.ownerSetup) ?? "Automation setup is unverified." };
  }
  for (const row of rows) {
    if (row.status !== "exists" && row.status !== "unconfigured" && creation.value.includes(row.name)) row.status = "created";
  }
  if (rows.some((row) => row.status !== "exists" && row.status !== "created" && row.status !== "unconfigured")) {
    return { automations: rows, reason: "Automation creation did not confirm every automation." };
  }
  return { automations: rows };
}
