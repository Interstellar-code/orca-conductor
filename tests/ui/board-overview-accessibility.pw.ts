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
  for (const selector of [".overview-automation-heading", ".overview-group strong", ".overview-team-heading strong"]) {
    const colors = await page.locator(selector).first().evaluate((element) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      const rgb = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
      };
      const card = element.closest(".overview-team, .overview-automation");
      return [rgb(getComputedStyle(element).color), rgb(card ? getComputedStyle(card).backgroundColor : "#fff")];
    });
    const luminance = (rgb: number[]) => rgb.map((value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    const [foreground, background] = colors.map(luminance);
    expect((Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});
