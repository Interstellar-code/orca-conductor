import { z } from "zod";
import { commandSchema } from "./factory-settings";

export function commandIdForName(name: string, ids: Iterable<string>): string {
  const taken = new Set(ids);
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "command";
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? "" : `-${i}`;
    const id = stem.slice(0, 32 - suffix.length).replace(/-$/, "") + suffix;
    if (!taken.has(id)) return id;
  }
}

const path = z.array(z.string().min(1).refine((segment) => !["__proto__", "constructor", "prototype"].includes(segment))).min(1);
const patch = z.union([
  z.strictObject({ path, value: z.unknown() }),
  z.strictObject({ path, remove: z.literal(true) }),
]);
const base = { projectId: z.string().min(1), revision: z.string().min(1) };
const value = commandSchema.extend({
  timeoutMinutes: commandSchema.shape.timeoutMinutes.removeDefault(),
  scope: commandSchema.shape.scope.removeDefault(),
});
const target = { id: commandSchema.shape.id, expect: value };
export const settingsProposal = z.union([
  z.strictObject({ ...base, patches: z.array(patch).min(1).max(32).refine(rows => rows.every(row => row.path[0] !== "commands")) }),
  z.strictObject({ ...base, command: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("add"), value }),
    z.strictObject({ kind: z.literal("edit"), ...target, value }),
    z.strictObject({ kind: z.literal("remove"), ...target }),
  ]) }),
]);
export type SettingsProposal = z.infer<typeof settingsProposal>;
export type CommandProposal = Extract<SettingsProposal, { command: unknown }>;
export type PatchProposal = Exclude<SettingsProposal, CommandProposal>;
export type SettingsPath = readonly string[];
export interface SettingsDraft {
  read(path: SettingsPath): unknown;
  change(path: SettingsPath, value: unknown): void;
  remove(path: SettingsPath): void;
  error(path: SettingsPath): string | undefined;
}
export interface SettingsReview {
  projectId: string;
  projectName: string;
  root: string;
  file: string;
  changes: { section: string; label: string; oldValue: string; newValue: string }[];
  token: string;
  expiresAt: number;
}
