import { expect, test } from "@playwright/test";
import { expectLook, expectNoSideScroll, openRun } from "./harness";

// Browser checks of the run report on the static harness (fake Orca, sample runs from dev/make-fixtures.ts).
// Structure is checked with ARIA snapshots and the look with screenshots; both live in tests/ui/__snapshots__ and are
// refreshed with npm run test:ui -- --update-snapshots=changed after a reviewed UI change; a missing reference fails. They do not prove live Orca behaviour.

test.describe("Plan and signals panel (F5.5)", () => {
  const panel = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Plan and signals" });

  for (const run of ["f55-zero", "f55-feedback", "f55-legacy", "f55-non-template"]) {
    test(`${run}: structure and look`, async ({ page }) => {
      await openRun(page, run);
      await expect(panel(page)).toMatchAriaSnapshot({ name: `${run}.aria.yml` });
      await expectLook(page, panel(page), `${run}.png`);
    });
  }

  test("recorded zero shows 0, never Not recorded", async ({ page }) => {
    await openRun(page, "f55-zero");
    await expect(panel(page).getByRole("term").filter({ hasText: /^Seeded$/ }).locator("xpath=following-sibling::dd[1]")).toHaveText("0");
    await expect(panel(page).getByRole("term").filter({ hasText: /^Plan returns$/ }).locator("xpath=following-sibling::dd[1]")).toHaveText("0");
    await expect(panel(page)).not.toContainText("Not recorded");
  });

  test("a legacy run shows Not recorded and no template claim", async ({ page }) => {
    await openRun(page, "f55-legacy");
    await expect(panel(page)).toContainText("Not recorded");
    await expect(panel(page)).not.toContainText("Not from a plan template");
  });

  test("a non-template run with signals says so and shows its counts", async ({ page }) => {
    await openRun(page, "f55-non-template");
    await expect(panel(page)).toContainText("Not from a plan template");
    await expect(panel(page)).not.toContainText("Not recorded");
  });

  test("feedback opens, names member and Plugin, and counts dropped entries", async ({ page }) => {
    await openRun(page, "f55-feedback");
    const disclosure = panel(page).getByText(/^Send-back feedback \(\d+\)$/);
    await disclosure.click();
    await expect(panel(page)).toContainText("Plugin");
    await expect(panel(page)).toContainText("tester");
    await expect(panel(page)).toContainText("1 older feedback entry omitted");
    await expectLook(page, panel(page), "f55-feedback-open.png");
  });

  test("narrow 600 px: no sideways scroll, feedback open", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 1000 });
    await openRun(page, "f55-feedback");
    await panel(page).getByText(/^Send-back feedback/).click();
    await expectNoSideScroll(page);
    await expectLook(page, panel(page), "f55-feedback-narrow.png");
  });

  test("light theme", async ({ page }) => {
    await openRun(page, "f55-feedback", "light");
    await expectLook(page, panel(page), "f55-feedback-light.png");
  });
});

test.describe("Run outcome and archive (F2)", () => {
  for (const run of ["outcome-active", "outcome-done", "outcome-failed", "outcome-cancelled", "outcome-partial", "outcome-override", "outcome-long-note", "outcome-legacy", "outcome-archived"]) {
    test(`${run}: header structure and look`, async ({ page }) => {
      await openRun(page, run);
      const header = page.getByRole("banner");
      await expect(header).toMatchAriaSnapshot({ name: `${run}.aria.yml` });
      await expectLook(page, header, `${run}.png`);
    });
  }

  test("an archived run is marked read only", async ({ page }) => {
    await openRun(page, "outcome-archived");
    await expect(page.getByRole("banner")).toContainText("Archived · read only");
  });

  test("narrow 600 px: long outcome note does not scroll sideways", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 1000 });
    await openRun(page, "outcome-long-note");
    await expectNoSideScroll(page);
  });
});

test("a missing run shows the not-found message", async ({ page }) => {
  await openRun(page, "f55-missing");
  await expect(page.getByText("Run f55-missing was not found.")).toBeVisible();
});
