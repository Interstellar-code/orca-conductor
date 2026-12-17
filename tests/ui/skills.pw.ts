import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";
import { setup } from "./settings-review-setup";

const scenarios = ["skills-board", "skills-never-scanned", "skills-scanning", "skills-rescan-failed-after-good",
  "skills-cli-missing", "skills-agent-unreadable", "skills-mcp-off", "skills-filtered-claude",
  "skills-empty-given-to", "skills-long-given-to", "skills-on-missing-warn", "skills-rescan-timeout",
  "skills-worker-unavailable"] as const;

const panelFor = (page: Page) => page.getByRole("region", { name: "Skills", exact: true });
const skillRow = (panel: Locator, name: RegExp) => panel.getByRole("row").filter({
  has: panel.page().getByRole("rowheader", { name }),
});
async function openSkills(page: Page, scenario: typeof scenarios[number], width: number, theme: "dark" | "light") {
  const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario, width, theme });
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Skills", exact: true }).click();
  return errors;
}

for (const scenario of scenarios) for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`${scenario} at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openSkills(page, scenario, width, theme);
    const panel = panelFor(page);
    await expect(panel.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
    if (scenario === "skills-never-scanned") {
      await expect(panel.getByText("Not scanned yet")).toBeVisible();
      await expect(panel.getByText("Skills have not been scanned on this Mac.")).toBeVisible();
      await expect(panel.getByRole("table")).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Rescan", exact: true })).toBeEnabled();
    } else if (scenario === "skills-worker-unavailable") {
      await expect(panel.getByText("Could not load skills: the Conductor worker did not answer.")).toBeVisible();
      await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
      await expect(panel.getByText("accessibility-review")).toHaveCount(0);
    } else {
      if (scenario === "skills-scanning") await expect(panel.getByRole("button", { name: "Scanning…" })).toBeDisabled();
      if (scenario === "skills-cli-missing") await expect(panel.getByText(/Could not read skills: the Orca CLI was not found/)).toBeVisible();
      if (scenario === "skills-agent-unreadable") await expect(panel.getByText(/Could not read skills from Orca: Orca returned unreadable output/)).toBeVisible();
      if (scenario === "skills-rescan-failed-after-good") {
        await expect(panel.getByText(/Could not read skills from Orca: the scan failed.*Showing the scan from/)).toBeVisible();
        await expect(panel.getByRole("rowheader", { name: /orca-cli/ })).toBeVisible();
      }
      if (scenario === "skills-mcp-off") {
        await expect(panel.getByText("Skills are shown; MCP servers are not included in this scan.")).toBeVisible();
        await expect(panel.getByRole("rowheader", { name: /codegraph/ })).toHaveCount(0);
      }
      if (scenario === "skills-empty-given-to") {
        await expect(skillRow(panel, /^codegraph\b/).getByRole("cell", { name: "Not given to anyone" })).toBeVisible();
        await expect(panel.getByText(/given to a role or stage but not installed/)).toHaveCount(0);
      }
      if (scenario === "skills-long-given-to") {
        const givenTo = skillRow(panel, /^codegraph\b/).getByRole("cell").last();
        await expect(givenTo.getByRole("button")).toHaveCount(3);
        await givenTo.getByText("+3 more", { exact: true }).click();
        await expect(givenTo.getByRole("button")).toHaveCount(6);
      }
      if (scenario === "skills-filtered-claude") {
        const filters = panel.getByRole("group", { name: "Agent" });
        await filters.getByRole("button", { name: "Claude", exact: true }).click();
        await expect(filters.getByRole("button", { name: "Claude", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect(panel.getByRole("rowheader", { name: /egm-draft/ })).toBeVisible();
        await expect(panel.getByRole("rowheader", { name: /codegraph/ })).toHaveCount(0);
      }
      if (scenario === "skills-on-missing-warn") {
        await expect(panel.getByRole("combobox", { name: "When a stage's skill is missing" }).locator("option:checked"))
          .toHaveText("Start anyway and warn");
        await expect(panel.getByText("The stage starts and Activity records the warning.")).toBeVisible();
      }
      if (["skills-cli-missing", "skills-agent-unreadable", "skills-rescan-failed-after-good"].includes(scenario)) {
        await expect(panel.getByText(/given to a role or stage but not installed/)).toHaveCount(0);
        await expect(panel.getByRole("rowheader", { name: /accessibility-review/ })).toHaveCount(0);
      }
      if (scenario === "skills-board") {
        await expect(skillRow(panel, /^accessibility-review\b/).getByRole("cell", { name: "Not installed", exact: true })).toBeVisible();
        await expect(panel.getByText(/a stage where no agent of its team has it stops the item/)).toBeVisible();
      }
    }
    if (scenario === "skills-rescan-timeout") await rescan(page, panel, "timeout");
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    await expect(panel).not.toContainText(/SKILL\.md/);
    await expectNoSideScroll(page);
    const ref = `f19-${scenario}-${width}-${theme}`;
    await expect(panel).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
    await expectLook(page, panel, `${ref}.png`);
    if (scenario === "skills-filtered-claude") {
      await panel.getByRole("button", { name: "All", exact: true }).click();
      await expect(panel.getByRole("rowheader", { name: /^codegraph\b/ })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

async function rescan(page: Page, panel: Locator, result: "ok" | "timeout") {
  await expect(panel.getByText("Mac 2 min ago")).toBeVisible();
  await panel.getByRole("button", { name: "Rescan" }).click();
  await expect(panel.getByRole("button", { name: "Scanning…" })).toBeDisabled();
  await expect(panel.getByRole("rowheader", { name: /codegraph/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const host = window as unknown as { __boardRequests: { name: string }[] };
    return host.__boardRequests.filter(({ name }) => name === "api.skillsRescan").length;
  })).toBe(1);
  await page.evaluate(() => {
    // The fixture bridge is installed by the harness, not by the production window type.
    const host = window as unknown as { __boardFixture: { releaseSkillsRescan(): void } };
    host.__boardFixture.releaseSkillsRescan();
  });
  await expect(panel.getByRole("button", { name: "Rescan" })).toBeEnabled();
  if (result === "timeout") {
    await expect(panel.getByText(/Could not read skills from Orca: the scan timed out.*Showing the scan from/)).toBeVisible();
    await expect(panel.getByRole("rowheader", { name: /codegraph/ })).toBeVisible();
    await expect(panel.getByRole("rowheader", { name: /accessibility-review/ })).toHaveCount(0);
  } else await expect(panel.getByText("Mac just now")).toBeVisible();
}

test("skills-board rescan waits for the worker", async ({ page }) => {
  await openSkills(page, "skills-board", 1400, "dark");
  await rescan(page, panelFor(page), "ok");
  await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
});

test("Skills stage check is saved only after the real worker review is confirmed", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setup(page, sidebar);
  try {
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Skills", exact: true }).click();
    const field = panelFor(page).getByRole("combobox", { name: "When a stage's skill is missing" });
    await expect(field.locator("option:checked")).toHaveText("Stop the item (recommended)");
    await field.selectOption({ label: "Start anyway and warn" });
    expect(await env.host.settings()).toMatchObject({ source: "defaults" });
    await page.getByRole("button", { name: "Review changes" }).click();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toContainText("When a stage's skill is missing");
    await expect(card).toContainText("Start anyway and warn");
    await expect(sidebar.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    expect(await env.host.settings()).toMatchObject({ source: "defaults" });
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(JSON.parse(await readFile(join(env.root, ".conductor/factory.json"), "utf8"))).toMatchObject({ skills: { stageCheck: "warn" } });
    await expect(field.locator("option:checked")).toHaveText("Start anyway and warn");
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
  } finally { await env.close(); await sidebar.close(); }
});
