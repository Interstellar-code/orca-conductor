import { expect, test } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("Overview hides its tip and navigates to Approvals", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  await expect(page.getByRole("heading", { name: "Factory flow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "You: open Approvals" })).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: "Hide this tip" }).click();
  await expect(page.getByRole("button", { name: "Hide this tip" })).toHaveCount(0);
  await page.getByRole("button", { name: "You: open Approvals" }).click();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
test("Overview distinguishes a failed read from an empty factory", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "call-error" });
  await expect(page.getByRole("alert").filter({ hasText: "Could not load the factory flow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByRole("button", { name: "You: open Approvals" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) {
  test(`Overview groups and scroll at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", width });
    await expect(page.getByRole("list", { name: "Factory flow in numbers" })).toBeAttached();
    const region = page.getByRole("region", { name: "Overview", exact: true });
    await expect(region).toMatchAriaSnapshot({ name: "board-overview-sample.aria.yml" });
    await expectLook(page, region, `board-overview-sample-${width}.png`);
    await expectNoSideScroll(page);
    if (width === 800) {
      expect(await region.locator(".overview-diagram-scroll").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}
