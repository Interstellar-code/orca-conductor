import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import { GatesSettings } from "../src/ui/board/settings/gates-settings";
import { DecisionsSettings } from "../src/ui/board/settings/decisions-settings";

describe("read-only safety settings", () => {
  it("shows saved gate values, including custom durations and the off explanation", () => {
    const gates = { ...defaultFactorySettings().gates, planApproval: false, reworkLimit: 5, escalateAfterHours: 24 };
    const html = renderToStaticMarkup(<GatesSettings gates={gates} />);
    expect(html).toContain("Plan gates are skipped.");
    expect(html).toContain("Default rework limit");
    expect(html).toContain("5 rounds");
    expect(html).toContain("1 day in one stage");
    expect(html).not.toContain('role="switch"');
  });

  it("shows only the seven supported decision points and their resolved fallbacks", () => {
    const settings = defaultFactorySettings();
    settings.decisions.route = { fallback: "hold" };
    settings.decisions.rolestart = { fallback: "hold" };
    const html = renderToStaticMarkup(<DecisionsSettings decisions={resolveDecisionPoints(settings)} />);
    expect(html).toContain("Inbox routing");
    expect(html).toContain("Role start");
    expect(html).toContain("Needs routing — pick a route in sidebar Approvals");
    expect(html.match(/Hold the item for you/g)).toHaveLength(1);
    expect(html).not.toContain("Injection screen");
    expect(html).not.toContain("Duplicate check");
    expect(html).not.toContain("Stuck or out of credits");
    expect(html).not.toContain("<button");
  });
});
