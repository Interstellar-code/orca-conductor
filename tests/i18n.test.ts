import { describe, expect, it } from "vitest";
import { t } from "../src/ui/i18n";

describe("t", () => {
  it("answers in English without a window.orca", () => {
    expect((globalThis as { window?: { orca?: unknown } }).window?.orca).toBeUndefined();
    expect(t("report.title")).toBe("Run report");
  });
});
