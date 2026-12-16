import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

async function openArchive(page: Parameters<typeof openBoardPage>[0]) {
  const calls: string[] = [];
  await page.exposeFunction("recordArchiveFollowUpCall", (name: string) => calls.push(name));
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
          if (["api.archiveRuns", "api.archiveDetail", "api.archiveFollowUp", "api.start"].includes(name)) await (window as unknown as { recordArchiveFollowUpCall(name: string): Promise<void> }).recordArchiveFollowUpCall(name);
          if (name === "api.archiveRuns") return { rows: [row], total: 1, nextCursor: null, facets: { none: 1, workstreams: [], teams: [], unknown: 0 } };
          if (name === "api.archiveDetail") return { row, lead: null, closing: { text: "Finished", source: "lead" }, hasBrief: true, criteria: [], journey: [], now: null, members: [], tasks: [], decisions: [], changes: [], timeline: [], problems: [], followUp: { ok: true }, reopen: { ok: false, reason: "no-item" } };
          if (name === "api.archiveExport" && input.format === "json") return { text: JSON.stringify({ id: "R1", brief: { title: "Original", goal: "Build it", requirements: ["Accessible"], acceptance: ["Works"], constraints: [], outOfScope: [], userConfirmation: "Approved" }, tasks: [{ id: "T1", title: "Finished work", state: "done" }, { id: "T2", title: "Remaining work", detail: "Fix the edge case", state: "open" }] }) };
          if (name === "api.archiveFollowUp") return { ok: true, terminalId: "test-terminal" };
          return request(name, input);
        };
      },
    });
  });
  await openBoardPage(page, { tab: "archive", feature: "archive" });
  return calls;
}

test("follow-up draft preserves the brief and unfinished work without starting a run", async ({ page }) => {
  const calls = await openArchive(page);
  await page.getByRole("button", { name: "Draft follow-up" }).click();
  const draft = page.getByRole("textbox", { name: "Follow-up draft" });
  await expect(draft).toHaveValue(/Build it[\s\S]*Accessible[\s\S]*Works[\s\S]*Remaining work[\s\S]*Fix the edge case/);
  await expect(draft).not.toHaveValue(/Finished work|Approved/);
  await expect(page.getByText(/does not start a run/i)).toBeVisible();
  expect(calls).not.toContain("api.archiveFollowUp");
  expect(calls).not.toContain("api.start");
});

test("Archive explains each empty detail tab", async ({ page }) => {
  await openArchive(page);
  for (const [tab, title] of [
    ["Members", "No members recorded"], ["Tasks", "No tasks recorded"],
    ["Decisions and checks", "No decisions or checks recorded"], ["Changes", "No files changed"], ["Timeline", "No events recorded"],
  ]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    await expect(page.getByRole("tabpanel", { name: tab }).getByText(title, { exact: true })).toBeVisible();
  }
});

test("launches a follow-up only after confirmation and refreshes the archive", async ({ page }) => {
  const calls = await openArchive(page);
  const launch = page.getByRole("button", { name: "Follow-up run", exact: true });
  const confirm = page.getByRole("alertdialog", { name: "Start a follow-up run?" });
  await launch.click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await launch.click();
  await confirm.press("Escape");
  await expect(confirm).toBeHidden();
  expect(calls).not.toContain("api.archiveFollowUp");

  await launch.click();
  await confirm.getByRole("button", { name: "Start follow-up" }).click();
  await expect(page.getByText(/Follow-up lead opened/)).toBeVisible();
  await expect.poll(() => calls.slice(calls.indexOf("api.archiveFollowUp") + 1)).toEqual(expect.arrayContaining(["api.archiveRuns", "api.archiveDetail"]));
  expect(calls.filter(name => name === "api.archiveFollowUp")).toHaveLength(1);
});
