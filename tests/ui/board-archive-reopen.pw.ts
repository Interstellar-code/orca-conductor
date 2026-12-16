import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("reopen confirms the closing note, handles refusal, and refreshes after success", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: { plugin: { request: (name: string, input: { runId?: string; projectId?: string; allProjects?: boolean }) => Promise<unknown> } };
    Object.defineProperty(window, "orca", {
      configurable: true,
      get: () => bridge,
      set: (value) => {
        bridge = value;
        const request = value.plugin.request.bind(value.plugin);
        let reopened = false;
        let attempts = 0;
        const row = { id: "R1", title: "Original", itemTitle: "Original", itemId: "W1", itemLabel: "#41", createdAt: "2026-12-01T00:00:00Z", endedAt: "2026-12-02T00:00:00Z", outcome: "done", tasks: { total: 0, done: 0 } };
        value.plugin.request = async (name: string, input: { runId?: string; projectId?: string; allProjects?: boolean }) => {
          if (name === "api.archiveRuns") return { rows: [row], total: 1, nextCursor: null, facets: { none: 1, workstreams: [], teams: [], unknown: 0 } };
          if (name === "api.archiveDetail") return { row, lead: null, closing: { text: "x".repeat(400) + "not included", source: "lead" }, hasBrief: false, criteria: [], journey: [], now: null, members: [], tasks: [], decisions: [], changes: [], timeline: [], problems: [], followUp: { ok: true }, reopen: reopened ? { ok: false, reason: "item-moved" } : { ok: true } };
          if (name === "api.archiveReopen") {
            if (input.runId !== "R1" || !input.projectId || input.allProjects || Object.keys(input).length !== 2) throw new Error("Wrong reopen scope or input");
            if (++attempts === 1) return { ok: false, reason: "item-moved", message: "Item changed; refresh and try again." };
            reopened = true;
            return { ok: true };
          }
          return request(name, input);
        };
      },
    });
  });
  await openBoardPage(page, { tab: "archive", feature: "archive" });
  const reopen = page.getByRole("button", { name: "Reopen item" });
  await reopen.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("#41");
  await expect(dialog).toContainText(/Inbox.*closing note/i);
  await expect(dialog.locator("blockquote")).toHaveText("x".repeat(400));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await reopen.click();
  await dialog.getByRole("button", { name: "Reopen item" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Item changed; refresh and try again.");
  await dialog.getByRole("button", { name: "Reopen item" }).click();
  await expect(page.getByRole("status").filter({ hasText: /reopened/i })).toBeVisible();
  await expect(reopen).toBeDisabled();
  await expect(reopen).toHaveAccessibleDescription("Reopen item is off: This item has moved on from this run.");
});
