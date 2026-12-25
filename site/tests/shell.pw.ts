import { expect, test, type Page } from "@playwright/test";
import { INSTALL_COMMANDS } from "../src/data/facts";

const BASE = process.env.BASE_PATH || "/";
const input = (page: Page) => page.locator("[data-search] input");

test("a first visit is dark, whatever the system prefers", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "light" });
  const page = await context.newPage();
  await page.goto(BASE);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("conductor-theme"))).toBeNull();
  await context.close();
});

test("the theme choice is stored and survives a reload", async ({ page }) => {
  await page.goto(BASE);
  await page.locator("[data-theme-toggle]").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => localStorage.getItem("conductor-theme"))).toBe("light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.locator("[data-theme-toggle]").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("conductor-theme"))).toBe("dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("sidebar tracks the reading position and collapses without navigating", async ({ page }) => {
  await page.goto(BASE);
  const nav = page.getByRole("navigation", { name: "Site" });
  const toggle = nav.getByRole("button", { name: "Start sections" });
  await toggle.press("Enter");
  await expect(nav.getByText("One night")).toBeHidden();
  await toggle.click();
  await nav.getByText("One night").click();
  await expect(nav.locator('[aria-current="location"]')).toHaveText("One night");
  await page.locator("#proof").evaluate((heading) => heading.scrollIntoView());
  await expect(nav.locator('[aria-current="location"]')).toHaveText("One real run");
});

test("long Docs menu scrolls independently with search and footer pinned", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  await page.goto(BASE + "docs/troubleshooting/");
  const nav = page.locator(".cd-nav");
  await expect(nav.locator('[aria-current="page"]')).toBeInViewport();
  const search = await input(page).boundingBox();
  const footer = await page.locator(".side-foot").boundingBox();
  expect(await nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await nav.evaluate((el) => el.scrollTop = 0);
  expect(await input(page).boundingBox()).toEqual(search);
  expect(await page.locator(".side-foot").boundingBox()).toEqual(footer);
  await expect(page.locator(".side-foot")).toBeInViewport();
});

test.describe("phone menu", () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test("opens, closes with Escape and returns focus to its button", async ({ page }) => {
    await page.goto(BASE + "install/");
    const button = page.locator(".menu-button");
    const menu = page.locator("#site-menu");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("link", { name: "Questions" })).toBeHidden();
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(menu.getByRole("link", { name: "Questions" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("link", { name: "Questions" })).toBeHidden();
    await expect(button).toBeFocused();
  });

  test("the open page is marked in the menu", async ({ page }) => {
    await page.goto(BASE + "teams/");
    await page.locator(".menu-button").click();
    await expect(page.locator("#site-menu a[aria-current=page]")).toHaveText(/Teams/);
  });
});

test.describe("search", () => {
  test("/ focuses the box", async ({ page }) => {
    await page.goto(BASE + "install/");
    await expect(input(page)).not.toBeFocused();
    await page.keyboard.press("/");
    await expect(input(page)).toBeFocused();
  });

  test("a section title finds that section and Enter opens it", async ({ page }) => {
    await page.goto(BASE + "install/");
    await page.keyboard.press("/");
    await page.keyboard.type("Quiet hours");
    const first = page.locator("#search-list a").first();
    await expect(first).toContainText("Quiet hours");
    await expect(first).toHaveAttribute("href", /\/docs\/limits-and-alerts\/#quiet-hours$/);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/docs\/limits-and-alerts\/#quiet-hours$/);
    await expect(page.locator("#quiet-hours")).toBeVisible();
  });

  test("results are at most six, each with the page it is on", async ({ page }) => {
    await page.goto(BASE);
    await page.keyboard.press("/");
    await page.keyboard.type("approve");
    await expect(page.locator("#search-list a").first()).toBeVisible();
    const count = await page.locator("#search-list a").count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(6);
    for (let at = 0; at < count; at++) await expect(page.locator("#search-list a small").nth(at)).not.toBeEmpty();
  });

  test("intake add finds the Commands page", async ({ page }) => {
    await page.goto(BASE + "install/");
    await page.keyboard.press("/");
    await page.keyboard.type("intake add");
    await expect(page.locator("#search-list a").first()).toBeVisible();
    const links = await page.locator("#search-list a").evaluateAll((all) => all.map((link) => link.getAttribute("href")));
    expect(links.some((href) => href && href.endsWith("/commands/"))).toBe(true);
  });

  test("the arrow keys move and Enter opens the chosen result", async ({ page }) => {
    await page.goto(BASE + "install/");
    await page.keyboard.press("/");
    await page.keyboard.type("Quiet hours");
    await expect(page.locator("#search-list a").nth(1)).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#search-list a").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#search-list a").nth(1)).toHaveAttribute("aria-selected", "true");
    const href = await page.locator("#search-list a").nth(1).getAttribute("href");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(href!.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "$"));
  });

  test("Escape clears the box", async ({ page }) => {
    await page.goto(BASE + "install/");
    await page.keyboard.press("/");
    await page.keyboard.type("Quiet hours");
    await expect(page.locator("#search-list a").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(input(page)).toHaveValue("");
    await expect(page.locator(".cd-results")).toBeHidden();
  });

  test("a nonsense word says Nothing found.", async ({ page }) => {
    await page.goto(BASE + "install/");
    await page.keyboard.press("/");
    await page.keyboard.type("qzxjwvk");
    await expect(page.locator(".search-status")).toHaveText("Nothing found.");
    await expect(page.locator("#search-list a")).toHaveCount(0);
  });

  test("the index is loaded only when the box is used", async ({ page }) => {
    const seen: string[] = [];
    page.on("request", (request) => seen.push(request.url()));
    await page.goto(BASE + "install/");
    await page.waitForLoadState("networkidle");
    expect(seen.filter((url) => url.includes("/pagefind/"))).toEqual([]);
    await page.keyboard.press("/");
    await page.keyboard.type("gate");
    await expect(page.locator("#search-list a").first()).toBeVisible();
    expect(seen.some((url) => url.includes("/pagefind/pagefind.js"))).toBe(true);
  });
});

test.describe("copy buttons", () => {
  test("Copy puts the exact command on the clipboard and says Copied", async ({ browser }) => {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    await page.goto(BASE + "install/");
    const block = page.locator("[data-code]").first();
    const button = block.locator("[data-copy]");
    await button.click();
    await expect(button.locator("[aria-live]")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL_COMMANDS[0]);
    expect(await block.locator("pre").textContent()).toBe(INSTALL_COMMANDS[0]);
    await expect(button.locator("[aria-live]")).toHaveText("Copy", { timeout: 4000 });
    await context.close();
  });

  test("a refused clipboard selects the text and says Selected", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("blocked")) } });
    });
    await page.goto(BASE + "install/");
    const block = page.locator("[data-code]").first();
    await block.locator("[data-copy]").click();
    await expect(block.locator("[data-copy] [aria-live]")).toHaveText("Selected");
    expect(await page.evaluate(() => getSelection()?.toString())).toBe(INSTALL_COMMANDS[0]);
  });

  for (const path of ["install/", "docs/getting-started/"]) {
    test("Copy does not lie over a long command on " + path, async ({ page }) => {
      await page.goto(BASE + path);
      const block = page.locator("[data-code]").first();
      const pre = block.locator("pre");
      await pre.evaluate((node) => { node.textContent = "orca plugin install " + "a-long-word-".repeat(30); });
      expect(await pre.evaluate((node) => node.scrollWidth > node.clientWidth), "the command is long enough to scroll").toBe(true);
      const code = (await pre.boundingBox())!;
      const button = (await block.locator("[data-copy]").boundingBox())!;
      expect(button.x).toBeGreaterThanOrEqual(code.x + code.width);
    });
  }

  test("a docs page copies its commands too", async ({ browser }) => {
    const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
    const page = await context.newPage();
    await page.goto(BASE + "docs/commands/");
    const block = page.locator("[data-code]").first();
    const text = await block.locator("pre").textContent();
    await block.locator("[data-copy]").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await context.close();
  });
});
