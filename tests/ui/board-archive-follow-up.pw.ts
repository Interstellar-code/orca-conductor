import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("follow-up draft preserves the brief and unfinished work without starting a run", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: { plugin: { request: (name: string, input: { runId?: string; format?: string }) => Promise<unknown> } };
    Object.defineProperty(window, "orca", {
      configurable: true,
      get: () => bridge,
      set: (value) => {
        bridge = value;
        const request = value.plugin.request.bind(value.plugin);
        const row = { id: "R1", title: "Original", team: "Builders", itemTitle: "Original", itemLabel: "", createdAt: "2026-12-01T00:00:00Z", endedAt: "2026-12-02T00:00:00Z", outcome: "done", tasks: { total: 2, done: 1 } };
        value.plugin.request = async (name: string, input: { runId?: string; format?: string }) => {
          if (name === "api.archiveRuns") return { rows: [row], total: 1, nextCursor: null, facets: { none: 1, workstreams: [], teams: [], unknown: 0 } };
          if (name === "api.archiveDetail") return { row, lead: null, closing: { text: "Finished", source: "lead" }, hasBrief: true, criteria: [], journey: [], now: null, members: [], tasks: [], decisions: [], changes: [], timeline: [], problems: [], followUp: { ok: false, reason: "team-gone" }, reopen: { ok: false, reason: "no-item" } };
          if (name === "api.archiveExport" && input.format === "json") return { text: JSON.stringify({ id: "R1", brief: { title: "Original", goal: "Build it", requirements: ["Accessible"], acceptance: ["Works"], constraints: [], outOfScope: [], userConfirmation: "Approved" }, tasks: [{ id: "T1", title: "Finished work", state: "done" }, { id: "T2", title: "Remaining work", detail: "Fix the edge case", state: "open" }] }) };
          if (name === "api.start" || name === "api.archiveFollowUp") throw new Error("Draft must not launch a run");
          return request(name, input);
        };
      },
    });
  });
  await openBoardPage(page, { tab: "archive", feature: "archive" });
  await page.getByRole("button", { name: "Draft follow-up" }).click();
  const draft = page.getByRole("textbox", { name: "Follow-up draft" });
  await expect(draft).toHaveValue(/Build it[\s\S]*Accessible[\s\S]*Works[\s\S]*Remaining work[\s\S]*Fix the edge case/);
  await expect(draft).not.toHaveValue(/Finished work|Approved/);
  await expect(page.getByText(/does not start a run/i)).toBeVisible();
});
