import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("archive export remains selectable when copying fails and does not follow another run", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("denied"); } } });
    let bridge: { plugin: { request: (name: string, input: { runId?: string }) => Promise<unknown> } };
    Object.defineProperty(window, "orca", {
      configurable: true,
      get: () => bridge,
      set: (value) => {
        bridge = value;
        let cancelled = false;
        value.files = { saveAs: async (options: { suggestedName: string; mimeType: string; data: string }) => {
          if (options.suggestedName !== "R1.md" || options.mimeType !== "text/markdown" || options.data !== "Export of R1") throw new Error("Wrong export passed to Orca");
          if (cancelled) return { status: "saved" };
          cancelled = true;
          return { status: "cancelled" };
        } };
        const request = value.plugin.request.bind(value.plugin);
        const rows = ["R1", "R2"].map((id) => ({ id, title: `Run ${id}`, itemTitle: `Run ${id}`, itemId: id === "R2" ? "W000001" : null, itemLabel: id === "R2" ? "#1" : "", createdAt: "2026-12-01T00:00:00Z", endedAt: "2026-12-02T00:00:00Z", outcome: "done", tasks: { total: 0, done: 0 } }));
        value.plugin.request = async (name: string, input: { runId?: string }) => {
          if (name === "api.archiveRuns") return { rows, total: 2, nextCursor: null, facets: { none: 0, workstreams: [], teams: [], unknown: 0 } };
          if (name === "api.archiveDetail") {
            const linked = input.runId === "R2";
            return { row: rows.find((row) => row.id === input.runId), lead: linked ? { agent: "claude-code", model: "opus" } : null,
              closing: { text: "Finished", source: "lead" }, hasBrief: false, criteria: [], journey: [],
              now: linked ? { kind: "live", runId: "second" } : null, members: [], tasks: [], decisions: [], changes: [], timeline: [], problems: [],
              followUp: linked ? { ok: false, reason: "item-live" } : { ok: true },
              reopen: { ok: false, reason: linked ? "item-live" : "no-item" } };
          }
          if (name === "api.archiveExport") return { filename: `${input.runId}.md`, mime: "text/markdown", text: `Export of ${input.runId}` };
          return request(name, input);
        };
      },
    });
  });
  await openBoardPage(page, { tab: "archive", production: true });
  await page.getByRole("button", { name: /Export/ }).click();
  await page.getByRole("menuitem", { name: "Markdown summary" }).click();
  const text = page.getByRole("textbox", { name: "Exported text" });
  await expect(text).toHaveValue("Export of R1");
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("alert")).toContainText("select and copy");
  await expect(text).toHaveValue("Export of R1");
  const save = page.getByRole("button", { name: "Save file" });
  await save.click();
  await expect(page.getByText("Export saved.")).toHaveCount(0);
  await expect(text).toHaveValue("Export of R1");
  await save.click();
  await expect(page.getByText("Export saved.")).toBeVisible();
  const activity = page.getByRole("button", { name: /Activity for this item/ });
  await expect(activity).toHaveCount(0);
  await page.getByRole("button", { name: /Run R2/ }).click();
  await expect(page.getByRole("heading", { name: "Run R2", exact: true })).toBeVisible();
  await expect(page.getByText(/claude-code \/ opus/)).toBeVisible();
  const reason = page.getByText("Follow-up run and Reopen item are off. This item is in a live run.");
  await expect(reason).toBeVisible();
  await expect(reason.getByRole("button", { name: "Open its live run →" })).toBeVisible();
  await expect(text).toHaveCount(0);
  await page.getByRole("button", { name: "Open its live run →" }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("#36 Rebrand Ensemble to Conductor");
  await page.getByRole("button", { name: /Back to Archive/ }).click();
  await expect(page.getByRole("heading", { name: "Run R2", exact: true })).toBeVisible();
  await activity.click({ timeout: 2500 });
  await expect(page.getByRole("button", { name: "Show every item" })).toContainText("W000001");
  await expect(page.getByRole("button", { name: /Back to Archive/ })).toBeVisible();
});
