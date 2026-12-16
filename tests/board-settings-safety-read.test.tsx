import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultFactorySettings, resolveDecisionPoints, type FactorySettings } from "../src/shared/factory-settings";
import { Gates } from "../src/ui/board/settings/sections/gates";
import { Decisions } from "../src/ui/board/settings/sections/decisions";
import type { SettingsSectionProps } from "../src/ui/board/settings/sections";

const props = (settings: FactorySettings): SettingsSectionProps =>
  ({ projectId: "project", settings, decisions: resolveDecisionPoints(settings), go: () => undefined, hasWorkstreams: false, disabled: false,
    draft: { read: path => path.reduce<unknown>((value, segment) => value && typeof value === "object" ? (value as Record<string, unknown>)[segment] : undefined, settings), change: () => undefined, remove: () => undefined, error: () => undefined } });

describe("read-only safety settings", () => {
  it("shows saved gate values, including custom durations and the off explanation", () => {
    const settings = { ...defaultFactorySettings(), gates: { ...defaultFactorySettings().gates, planApproval: false, reworkLimit: 5, escalateAfterHours: 24 } };
    const html = renderToStaticMarkup(<Gates {...props(settings)} />);
    expect(html).toContain("Plan gates are skipped.");
    expect(html).toContain("Default rework limit");
    expect(html).toContain("5 rounds");
    expect(html).toContain("1 day in one stage");
    expect(html).toContain('role="switch"');
  });

  it("shows only the seven supported decision points and their resolved fallbacks", () => {
    const settings = defaultFactorySettings();
    settings.decisions.route = { fallback: "hold" };
    settings.decisions.rolestart = { fallback: "hold" };
    const html = renderToStaticMarkup(<Decisions {...props(settings)} />);
    expect(html).toContain("Inbox routing");
    expect(html).toContain("Role start");
    expect(html).toContain('value="&quot;hold&quot;" selected');
    expect(html).not.toContain("Injection screen");
    expect(html).not.toContain("Duplicate check");
    expect(html).not.toContain("Stuck or out of credits");
    expect(html).not.toContain("<button");
    expect(html).toContain("Decisions are off. Until a decision model is connected");
    expect(html).toContain("bs-dashed");
    expect(html).toContain('class="bs-asked"');
  });
});
