import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readdirSync } from "node:fs";

const BASE = process.env.BASE_PATH || "/";
const docs = readdirSync(new URL("../src/content/docs/", import.meta.url)).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3));
const PAGES = [
  "", "install/", "workstreams/", "teams/", "gates/", "repo/", "commands/", "questions/", "demo/",
  "docs/", ...docs.map((name) => "docs/" + name + "/"),
];
const MISSING = "this-page-does-not-exist/";
const WIDTHS = [1360, 820, 390];
const THEMES = ["dark", "light"] as const;
const ORIGIN = "http://127.0.0.1:47841";

async function open(page: Page, path: string, theme: string) {
  const errors: string[] = [];
  const foreign: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(ORIGIN) && !/^(data|blob|about):/.test(url)) foreign.push(url);
  });
  await page.addInitScript((value) => localStorage.setItem("conductor-theme", value), theme);
  const response = await page.goto(BASE + path);
  await page.waitForLoadState("load");
  return { response, errors, foreign };
}

for (const path of [...PAGES, MISSING]) {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test("page " + (path || "start") + " in " + theme + " at " + width, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const { response, errors, foreign } = await open(page, path, theme);
        expect(response?.status()).toBe(path === MISSING ? 404 : 200);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("h1").first()).toBeVisible();
        if (path === MISSING) await expect(page.locator("main")).toContainText(/not found|isn.t here|404/i);

        const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: document.documentElement.clientWidth, body: document.body.scrollWidth }));
        expect(widths.page, "sideways scroll of the page").toBeLessThanOrEqual(widths.window);
        expect(widths.body, "sideways scroll of the body").toBeLessThanOrEqual(widths.window);
        expect(errors, "page errors").toEqual([]);
        expect(foreign, "requests to another host").toEqual([]);

        // The demo's frames are the plugin's own screens and are not part of this check.
        // axe-core brings its own copy of the Playwright types, so the page is passed with the type it names.
        const result = await new AxeBuilder({ page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"] }).exclude("iframe").exclude(".demo-panes").analyze();
        const serious = result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");
        expect(serious.map((violation) => violation.id + ": " + violation.nodes.map((node) => node.target.join(" ")).slice(0, 3).join(" | "))).toEqual([]);
      });
    }
  }
}

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  for (const path of PAGES) {
    for (const width of [1360, 390]) {
      test("page " + (path || "start") + " reads at " + width, async ({ page, request }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(BASE + path);
        await expect(page.locator("h1").first()).toBeVisible();
        await expect(page.locator("main")).toBeVisible();
        await expect(page.locator("main")).not.toHaveText(/^\s*$/);
        // Links that are not inside a closed disclosure can be seen.
        const links = page.locator("main a[href]:not(details:not([open]) a)");
        const count = await links.count();
        for (let at = 0; at < count; at++) await expect(links.nth(at), "link " + at).toBeVisible();
        // Controls that need a script are hidden.
        const scripted = page.locator(".js-only");
        for (let at = 0; at < (await scripted.count()); at++) await expect(scripted.nth(at), "script-only control " + at).toBeHidden();
        for (const selector of ["[data-theme-toggle]", "[data-copy]", ".menu-button", "[data-search]", "[data-play]", "[data-open]"]) {
          const found = page.locator(selector);
          for (let at = 0; at < (await found.count()); at++) await expect(found.nth(at), selector + " " + at).toBeHidden();
        }
        // The menu is shown open.
        await expect(page.locator("#site-menu a", { hasText: "Install" }).first()).toBeVisible();
        if (path === "demo/") {
          // Playwright reports the text of a noscript element as hidden, so the served page is read instead.
          const served = await (await request.get(BASE + path)).text();
          expect(served).toMatch(/<noscript>\s*<p>The demo needs JavaScript<\/p>/);
        }
      });
    }
  }
});
