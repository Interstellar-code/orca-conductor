import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("Overview keeps the tip dismissed and restores keyboard focus after dismissing it", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  await page.getByRole("button", { name: "Hide this tip" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Factory flow" })).toBeFocused();
  await page.getByRole("button", { name: "You: open Approvals" }).press("Enter");
  await page.getByRole("button", { name: "Back to Overview" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Factory flow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide this tip" })).toHaveCount(0);
});

test("Overview can scroll its quiet diagram with the keyboard", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "quiet", width: 800 });
  const diagram = page.getByRole("region", { name: "Factory flow" });
  await diagram.focus();
  await expect(diagram).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => diagram.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
});

test("Overview uses a light surface for dark text in the light theme", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", theme: "light" });
  const conductor = page.locator(".overview-conductor");
  await expect(conductor).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(conductor).toHaveCSS("color", "rgb(10, 10, 10)");
});
