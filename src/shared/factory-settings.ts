import { z } from "zod";

export const FactorySettingsSchema = z.strictObject({ version: z.literal(1) });
export type FactorySettings = z.infer<typeof FactorySettingsSchema>;

export function defaultFactorySettings(): FactorySettings {
  return { version: 1 };
}
