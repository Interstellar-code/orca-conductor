import { z } from "zod";

const path = z.array(z.string().min(1).refine((segment) => !["__proto__", "constructor", "prototype"].includes(segment))).min(1);
const patch = z.union([
  z.strictObject({ path, value: z.unknown() }),
  z.strictObject({ path, remove: z.literal(true) }),
]);
export const settingsProposal = z.strictObject({
  projectId: z.string().min(1),
  revision: z.string().min(1),
  patches: z.array(patch).min(1).max(32),
});
export type SettingsProposal = z.infer<typeof settingsProposal>;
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
