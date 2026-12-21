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

  it("shows fallbacks and the Agents link without assuming a live connection while loading", () => {
    const settings = defaultFactorySettings();
    settings.decisions.route = { fallback: "hold" };
    settings.decisions.rolestart = { fallback: "hold" };
    const html = renderToStaticMarkup(<Decisions {...props(settings)} />);
    expect([...html.matchAll(/<th scope="row">([^<]+)/g)].map(match => match[1])).toEqual([
      "Inbox routing", "Duplicate check", "Plan check", "Stage exit", "Command check", "UI check",
      "Docs check", "Role start", "Stuck or out of credits", "Plan advice", "Review verdict",
    ]);
    expect(html).not.toMatch(/<select[^>]*aria-label="(?:Plan advice|Review verdict)"/);
    expect(html).toContain('value="&quot;hold&quot;" selected');
    expect(html).not.toContain("Injection screen");
    expect(html).not.toContain("Approvals order");
    expect(html).toContain('<th scope="row">Stuck or out of credits');
    expect(html).toMatch(/<button[^>]*>Settings › Agents →<\/button>/);
    const stuck = html.match(/<select[^>]* aria-label="Stuck or out of credits">([^]*?)<\/select>/)?.[1];
    expect(stuck).toBe('<option value="&quot;escalate&quot;" selected="">Escalate to you</option><option value="&quot;hold&quot;">Hold the item for you</option>');
    expect(html).toContain("Checking connection");
    expect(html).not.toContain("Jev");
    expect(html).not.toContain("Decide when sure");
    expect(html).toContain('class="bs-asked"');
  });
});
