import { describe, expect, it } from "vitest";
import { defaultFactorySettings, FactorySettingsSchema } from "../src/shared/factory-settings";

describe("FactorySettingsSchema", () => {
  it("accepts the v1 settings document", () => {
    expect(FactorySettingsSchema.parse({ version: 1 })).toEqual({ version: 1 });
  });

  it.each([
    ["missing version", {}],
    ["string version", { version: "1" }],
    ["unsupported version", { version: 2 }],
    ["extra key", { version: 1, extra: true }],
    ["array", [{ version: 1 }]],
    ["null", null],
  ])("rejects %s", (_label, input) => {
    expect(FactorySettingsSchema.safeParse(input).success).toBe(false);
  });

  it("returns independent defaults", () => {
    const first = defaultFactorySettings();
    Object.assign(first, { version: 2 });
    expect(defaultFactorySettings()).toEqual({ version: 1 });
  });
});
