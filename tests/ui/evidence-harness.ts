import { expect, type Locator, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import type { evidenceHost } from "../../dev/evidence-host";
import { expectLook, expectNoSideScroll } from "./harness";

export const historyStates = ["", "-sent-back", "-deleted", "-error", "-retired", "-retired-verdict", "-retired-deleted"] as const;
export const cardStates = ["ui-check", "ui-check-no-recording", "ui-check-failed-step", "ui-check-few", "ui-check-none", "ui-check-count-only", "ui-check-missing", "ui-check-load-fails", "ui-check-too-large", "ui-check-open-fails", "ui-check-send-back", "ui-check-refused", "ui-check-loading", "ui-check-unavailable"] as const;

declare global {
  interface Window { __evidenceRequests: { name: string; input: unknown }[] }
}

export function evidenceCalls(page: Page, method: string) {
  return page.evaluate(method => window.__evidenceRequests
    .filter(({ name }) => name === `api.${method}`).map(({ input }) => input), method);
}

export async function evidenceLook(target: Locator, scene: string, widths: readonly number[], theme: string) {
  const page = target.page();
  await expect(target).not.toContainText(/\b(?:Jev|zip|Ubuntu|Commands)\b/i, { useInnerText: true });
  await expect(target).toMatchAriaSnapshot({ name: `evidence/${scene}.aria.yml` });
  for (const width of widths) {
    await page.setViewportSize({ width, height: 1100 });
    // Report graphs resize asynchronously after React processes the ResizeObserver callback.
    if (scene.startsWith("evidence-run")) await expect(() => expectNoSideScroll(page)).toPass({ timeout: 3000 });
    else await expectNoSideScroll(page);
    expect(await target.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await expectLook(page, target, ["evidence", `${scene}-${width}-${theme}.png`]);
  }
}

export async function checkHistory(target: Locator, suffix: string, surface: "report" | "archive" = "report") {
  if (suffix === "-error") {
    await expect(target).toContainText("Could not read this run's evidence");
    await expect(target.getByRole("button", { name: "Retry" })).toBeVisible();
    return;
  }
  if (suffix === "-loading") { await expect(target.getByRole("status")).toContainText(/Loading/); return; }
  const retired = suffix.startsWith("-retired");
  if (retired) {
    await expect(target).toContainText("Retired");
    await expect(target).not.toContainText(/waiting|Pass it|Send back to the team|Retry/i);
    if (surface === "report" && suffix !== "-retired-verdict") await expect(target).toContainText("UI check · try 1 · screenshot count unknown · Retired");
    if (suffix === "-retired") await expect(target).not.toContainText(/sent back by|passed by/);
  }
  if (surface === "archive") {
    const rows = target.locator(".ba-entry").filter({ hasText: "UI check · try" });
    const check = async (attempt: number, verdict: string, meta: string) => {
      const row = rows.filter({ hasText: meta });
      await expect(row.locator("svg")).toBeVisible();
      await expect(row.locator("b")).toHaveText(new RegExp(`^T\\d+ · UI check · try ${attempt}$`));
      await expect(row.locator(".badge")).toHaveText(verdict);
      await expect(row.locator("small")).toHaveText(meta);
    };
    if (suffix !== "-retired") await check(1, "sent back", `by you · 9 screenshots${retired ? " · Retired" : ""}`);
    if (suffix === "-retired" || suffix === "-retired-deleted") await check(1, "Retired", "screenshot count unknown");
    if (suffix === "-sent-back") {
      await check(2, "passed", "by you · 1 screenshot");
      await check(1, "passed", "by exit code · 1 screenshot");
    }
  } else if (suffix !== "-retired") await expect(target).toContainText(`UI check · try 1 · 9 screenshots · sent back by you${retired ? " · Retired" : ""}`);
  if (suffix.endsWith("-deleted")) {
    await expect(target).toContainText("Deleted on 14 Jan: Settings › Archive deletes screenshots after 30 days.");
    await expect(target.locator(".ev-strip")).toHaveCount(0);
    await expect(target).not.toContainText(/recording|\+ \d+ screenshots/);
    return;
  }
  if (surface === "report" && suffix === "-sent-back") {
    await expect(target).toContainText("UI check · try 2 · 1 screenshot · passed by you");
    await expect(target).toContainText("UI check · try 1 · 1 screenshot · passed by exit code");
  }
  for (const strip of await target.locator(".ev-strip").all()) await strip.scrollIntoViewIfNeeded();
  await expect(target.locator(".ev-thumb img")).toHaveCount(suffix === "-sent-back" ? 5 : 3);
  await expect(target).toContainText("+ 6 screenshots");
  await expect(target).toContainText(suffix === "-open-unavailable" ? "Opening evidence is unavailable on this Mac." : "▶ 12 s recording");
}

export async function checkCard(card: Locator, scene: string) {
  await expect(card).toContainText("waiting 3 min");
  for (const name of ["Open run report", "Pass it", "Send back to the team"]) await expect(card.getByRole("button", { name, exact: true })).toBeEnabled();
  const none = scene === "ui-check-none", few = scene === "ui-check-few", countOnly = scene === "ui-check-count-only";
  const recording = !none && !few && !countOnly && scene !== "ui-check-no-recording";
  const count = few ? 2 : scene === "ui-check-failed-step" ? 3 : 12;
  await expect(card).toContainText(none ? "No screenshots were recorded for this check." : `Evidence: ${count} screenshots${recording ? " and a 12 s recording" : ""} from the Orca browser.`);
  await expect(card.getByRole("button", { name: /12 s recording/ })).toHaveCount(recording && scene !== "ui-check-unavailable" ? 1 : 0);
  const shots = none || countOnly ? 0 : few ? 2 : 3;
  await expect(card.locator(".ev-thumb")).toHaveCount(shots);
  if (!none && count > shots) await expect(card).toContainText(`+ ${count - shots} screenshots`);
  else await expect(card.locator(".ev-more")).toHaveCount(0);
  if (shots === 3) await expect(card).toContainText("3 · Label cut off · failed");
  const missing = scene === "ui-check-missing", retry = ["ui-check-too-large", "ui-check-load-fails"].includes(scene);
  if (missing || retry) await expect(card).toContainText(missing ? "Screenshot missing" : "Could not load");
  if (scene === "ui-check-loading") await expect(card).toContainText("Loading…");
  const images = card.locator(".ev-thumb img");
  await expect(images).toHaveCount(scene === "ui-check-loading" ? 0 : shots - Number(missing || retry));
  for (const img of await images.all()) {
    await expect(img).toHaveAttribute("src", /^data:image\/png;base64,/);
    await expect(img.locator("..")).toHaveAccessibleName(`Open screenshot: ${await img.getAttribute("alt")}`);
  }
}

export async function withMediaHost(page: Page, scene: string, exercise: (host: Awaited<ReturnType<typeof evidenceHost>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "media-ui-"));
  try {
    const bundle = join(root, "host.mjs");
    buildSync({ entryPoints: ["dev/evidence-host.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm" });
    // Bundle worker JSON imports outside Playwright's loader.
    const module = await import(pathToFileURL(bundle).href) as { evidenceHost: typeof evidenceHost };
    const host = await module.evidenceHost(root, scene);
    await page.exposeFunction("__evidenceWorker", host.request);
    await exercise(host);
  } finally { await rm(root, { recursive: true, force: true }); }
}
