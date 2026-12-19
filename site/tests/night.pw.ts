import { expect, test } from "@playwright/test";

const BASE = process.env.BASE_PATH || "/";

test.describe("the night timeline on Start", () => {
  test("play runs to 07:10", async ({ page }) => {
    await page.clock.install();
    await page.goto(BASE);
    const play = page.locator("[data-play]").first();
    await expect(play).toHaveText("Play the night");
    await play.click();
    await expect(play).toHaveText("Stop");
    await expect(page.locator("[data-night=clock]").first()).toHaveText("21:40, you approve");
    await page.clock.runFor(1600 * 5);
    await expect(page.locator("[data-night=clock]").first()).toHaveText("07:10, you decide");
    await expect(page.locator("[data-night-title]").first()).toHaveText("You decide");
    await expect(page.locator("[data-times] button").last()).toHaveAttribute("aria-pressed", "true");
    await expect(play).toHaveText("Play the night");
  });

  test("choosing 23:52 stops it and shows The tests fail", async ({ page }) => {
    await page.clock.install();
    await page.goto(BASE);
    const play = page.locator("[data-play]").first();
    await play.click();
    await page.clock.runFor(1600);
    await page.locator("[data-times] button", { hasText: "23:52" }).first().click();
    await expect(page.locator("[data-night-title]").first()).toHaveText("The tests fail");
    await expect(page.locator("[data-times] button", { hasText: "23:52" }).first()).toHaveAttribute("aria-pressed", "true");
    await expect(play).toHaveText("Play the night");
    // It stays there: the timer is gone.
    await page.clock.runFor(1600 * 6);
    await expect(page.locator("[data-night-title]").first()).toHaveText("The tests fail");
    await expect(page.locator("[data-night=clock]").first()).toHaveText("23:52, tests fail");
  });

  test("a held night shows the decision that waits", async ({ page }) => {
    await page.goto(BASE);
    await page.locator("[data-times] button", { hasText: "01:35" }).first().click();
    await expect(page.locator("[data-night-title]").first()).toHaveText("Held at the Release gate");
    await expect(page.locator("[data-count]").first()).toHaveText("1");
    await expect(page.locator("[data-label]").first()).toHaveText("decision waiting for you");
  });

  test.describe("with Reduce Motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("play jumps to the end", async ({ page }) => {
      await page.clock.install();
      await page.goto(BASE);
      await page.locator("[data-play]").first().click();
      await expect(page.locator("[data-night=clock]").first()).toHaveText("07:10, you decide");
      await expect(page.locator("[data-night-title]").first()).toHaveText("You decide");
    });
  });
});
