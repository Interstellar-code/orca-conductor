import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import type { factoryReviewHost as FactoryReviewHost } from "../../dev/factory-review-host";
import type { BulkFactoryReview } from "../../src/shared/bulk-factory";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectNoSideScroll, openOverview, setFocus, SIDEBAR_NOW } from "./harness";

async function connect(board: Page) {
  const root = await mkdtemp(join(tmpdir(), "conductor-factory-review-"));
  const bundle = join(root, "host.mjs");
  // Use the same bundling boundary as production and the Settings review harness for worker JSON assets.
  buildSync({ entryPoints: ["dev/factory-review-host.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
  const { factoryReviewHost } = await import(pathToFileURL(bundle).href) as { factoryReviewHost: typeof FactoryReviewHost };
  const sidebar = await board.context().newPage();
  let delivered: BulkFactoryReview | undefined;
  let readback: Promise<void> | undefined;
  let releaseRead: (() => void) | undefined;
  const panel = { workspace: "feature", shown: false };
  const host = await factoryReviewHost(root, "running", (event, payload, target) => {
    if (event === "bulk-factory-review" && target?.panel === "sidebar") delivered = payload as BulkFactoryReview;
    if (event === "bulk-factory-review-changed" && panel.shown) {
      void sidebar.evaluate(() => {
        if ("__wakeBulkFactory" in window && typeof window.__wakeBulkFactory === "function") window.__wakeBulkFactory();
      }).catch(() => {
        // Playwright may already be closing this page during teardown.
      });
    }
  }, async () => { await readback; });
  await sidebar.exposeFunction("__readBulkFactory", async () => {
    if (!await host.request("api.bulkFactoryReview", {}, "sidebar") || !delivered) return null;
    const { expiresAt, ...review } = delivered;
    return { ...review, projectId: "project", expiresAt: SIDEBAR_NOW.valueOf() + expiresAt - Date.now() };
  });
  await sidebar.exposeFunction("__answerBulkFactory", (input: unknown) => host.request("api.answerBulkFactory", input, "sidebar"));
  await board.exposeFunction("__requestBulkFactory", (input: unknown) => host.request("api.proposeBulkFactory", input, "board"));
  await board.exposeFunction("__openFactoryReviewPanel", () => { panel.shown = true; });
  await openOverview(sidebar, "board", 400, { review: "factory" });
  await setFocus(sidebar, "feature");
  return {
    sidebar, panel, host,
    card: sidebar.getByRole("region", { name: "Review factory changes" }),
    holdRead() { readback = new Promise((resolve) => { releaseRead = resolve; }); },
    releaseRead() { releaseRead?.(); readback = undefined; },
    async dispose() { releaseRead?.(); host.stop(); await rm(root, { recursive: true, force: true }); },
  };
}

for (const theme of ["dark", "light"] as const) for (const width of BOARD_WIDTHS) {
  test(`reviewed pause and resume at ${width}px in ${theme}`, async ({ page }) => {
    const link = await connect(page);
    try {
      const errors = await openBoardPage(page, { width, theme, production: true });
      const header = page.locator(".fb-header");
      const status = header.locator(".fb-status");
      for (const [label, before, after] of [["Pause factory", "Running", "Paused"], ["Resume factory", "Paused", "Running"]] as const) {
        const count = link.host.writes.length;
        await header.getByRole("button", { name: label, exact: true }).click();
        await expect(link.card).toBeVisible();
        expect(link.panel).toEqual({ workspace: "feature", shown: true });
        await expect(link.card).toContainText(label);
        await expect(link.card.getByRole("listitem")).toHaveCount(1);
        await expect(link.card.getByRole("listitem")).toContainText(`web${before}`);
        await expect(status).toHaveText(before);
        expect(link.host.writes).toHaveLength(count);
        link.holdRead();
        await link.card.getByRole("button", { name: "Approve", exact: true }).click();
        await expect.poll(() => link.host.writes.at(-1)).toEqual({ projectId: "web", paused: after === "Paused" });
        await expect(status).toHaveText(before);
        link.releaseRead();
        await expect(status).toHaveText(after);
        await expect(link.card).toHaveCount(0);
        await expectNoSideScroll(page);
      }
      await expectNoSideScroll(link.sidebar);
      expect(errors).toEqual([]);
    } finally { await link.dispose(); }
  });
}

test("live reads replace a reviewed pause after another surface resumes the project", async ({ page }) => {
  const link = await connect(page);
  try {
    await openBoardPage(page, { production: true });
    const header = page.locator(".fb-header");
    const pause = header.getByRole("button", { name: "Pause factory", exact: true });
    await pause.click();
    await link.card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(header.locator(".fb-status")).toHaveText("Paused");
    await page.evaluate(() => {
      const fixture = (window as unknown as { __boardFixture: { setFactoryPaused(id: string, value: boolean): void; changed(): void } }).__boardFixture;
      fixture.setFactoryPaused("web", false);
      fixture.changed();
    });
    await expect(header.locator(".fb-status")).toHaveText("Running");
    await expect(pause).toBeEnabled();
  } finally { await link.dispose(); }
});

test("an expired project review rereads freshly changed state without a changed event", async ({ page }) => {
  // The project moves to paused during the review, so showing "Paused" afterwards proves a fresh read,
  // not the pre-review "Running" state. No `changed` event is fired.
  await page.exposeFunction("__requestBulkFactory", async () => {
    await page.evaluate(() => {
      (window as unknown as { __boardFixture: { setFactoryPaused(id: string, value: boolean): void } }).__boardFixture.setFactoryPaused("web", true);
    });
    throw new Error("The factory review expired. Try again.");
  });
  await openBoardPage(page, { production: true });
  const header = page.locator(".fb-header");
  const pause = header.getByRole("button", { name: "Pause factory", exact: true });
  await pause.click();
  const expired = page.getByRole("alert").filter({ hasText: "The factory review expired." });
  await expect(expired).toBeVisible();
  await expect(header.locator(".fb-status")).toHaveText("Paused");
  const resume = header.getByRole("button", { name: "Resume factory", exact: true });
  await expect(resume).toBeEnabled();
  await expect(expired).toBeVisible();
});

test("the sidebar refuses a different focused project, and the board reports a decline or worker refusal", async ({ page }) => {
  const link = await connect(page);
  try {
    await openBoardPage(page, { production: true });
    const pause = page.locator(".fb-header").getByRole("button", { name: "Pause factory", exact: true });
    await pause.click();
    await setFocus(link.sidebar, "other");
    link.host.scope(false, "api");
    const approve = link.card.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toBeDisabled();
    await link.card.getByRole("button", { name: "Decline" }).click();
    await expect(page.getByText("You declined in the sidebar. Nothing was changed.")).toBeVisible();
    await pause.click();
    await setFocus(link.sidebar, "feature"); // The host can still be ahead of the sidebar's focus.
    await approve.click();
    await expect(page.getByRole("alert").filter({ hasText: "Focus the reviewed project" })).toBeVisible();
    expect(link.host.writes).toEqual([]);
  } finally { await link.dispose(); }
});
