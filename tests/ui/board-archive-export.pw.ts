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
        const request = value.plugin.request.bind(value.plugin);
        const rows = ["R1", "R2"].map((id) => ({ id, title: `Run ${id}`, itemTitle: `Run ${id}`, itemLabel: "", createdAt: "2026-12-01T00:00:00Z", endedAt: "2026-12-02T00:00:00Z", outcome: "done", tasks: { total: 0, done: 0 } }));
        value.plugin.request = async (name: string, input: { runId?: string }) => {
          if (name === "api.archiveRuns") return { rows, total: 2, nextCursor: null, facets: { none: 0, workstreams: [], teams: [], unknown: 0 } };
          if (name === "api.archiveDetail") return { row: rows.find((row) => row.id === input.runId), lead: null, closing: { text: "Finished", source: "lead" }, hasBrief: false, criteria: [], journey: [], now: null, members: [], tasks: [], decisions: [], changes: [], timeline: [], problems: [] };
          if (name === "api.archiveExport") return { filename: `${input.runId}.md`, mime: "text/markdown", text: `Export of ${input.runId}` };
          return request(name, input);
        };
      },
    });
  });
  await openBoardPage(page, { tab: "archive", feature: "archive" });
  await page.getByRole("button", { name: /Export/ }).click();
  await page.getByRole("menuitem", { name: "Markdown summary" }).click();
  const text = page.getByRole("textbox", { name: "Exported text" });
  await expect(text).toHaveValue("Export of R1");
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByRole("alert")).toContainText("select and copy");
  await expect(text).toHaveValue("Export of R1");
  await page.getByRole("button", { name: /Run R2/ }).click();
  await expect(page.getByRole("heading", { name: "Run R2" })).toBeVisible();
  await expect(text).toHaveCount(0);
});
