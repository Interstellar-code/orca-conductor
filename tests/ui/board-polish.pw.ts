import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("Board Inbox can browse GitHub while the queue is locked", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", scenario: "refresh-held" });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(inbox.getByText("The intake queue is locked. If Retry doesn’t help, see the Conductor README for lock recovery.")).toBeVisible();
  await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible();
  await expect(inbox.getByText("/private/example", { exact: false })).toHaveCount(0);
  await inbox.getByRole("button", { name: "In factory (1)", exact: true }).click();
  await expect(inbox.getByText("Handle spaces in the Windows launcher")).toBeVisible();
  await expect(inbox.getByText("In factory · next sweep")).toBeVisible();
  await inbox.getByRole("button", { name: "All open (3)", exact: true }).click();
  await inbox.getByRole("textbox", { name: "Search open issues" }).fill("pin");
  await expect(inbox.getByText("Pin an agent per role")).toBeVisible();
  await expect(inbox.getByText("Keep report filters after a refresh")).toHaveCount(0);
  await expect(inbox.getByRole("checkbox")).toHaveCount(0);
  await expect(inbox.getByRole("button", { name: /send to factory|run sweep now|add request/i })).toHaveCount(0);
  await inbox.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [width, theme] of [[1400, "dark"], [800, "light"]] as const) {
  test(`Board Inbox presents the queue and issue browser at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", width, theme });
    const inbox = page.getByRole("region", { name: "Inbox", exact: true });
    await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
    await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible();
    await expect(inbox.getByText("enhancement", { exact: true })).toBeVisible();
    await expect(inbox.getByText('orca-conductor intake add "<title>" --project "<id-or-path>"', { exact: true })).toBeVisible();
    await expect(inbox.getByText(/use Inbox in the Conductor sidebar/i)).toHaveCount(0);
    await expectLook(page, inbox, `board-polish-inbox-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Archive uses kit controls at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "archive", feature: "archive", width, theme });
    const archive = page.getByRole("region", { name: "Archive", exact: true });
    await expect(archive.getByText("Showing 4 of 4 ended runs")).toBeVisible();
    await expect(archive.getByRole("button", { name: "Done", exact: true })).toHaveClass(/chip/);
    if (width === 1400) await expect(archive.getByRole("heading", { name: "Intake through Orca automations", level: 2 })).toBeVisible();
    await expectLook(page, archive, `board-polish-archive-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Settings uses the section nav and panel at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width, theme });
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await expect(settings.getByRole("heading", { name: "Automations", exact: true })).toBeVisible();
    await expect(settings.getByRole("row").filter({ hasText: "Intake sweep" })).toContainText("Installed");
    await expect(settings.getByRole("row").filter({ hasText: "Stage hand-off" })).toContainText("4 min ago");
    await expect(settings.getByRole("button", { name: "Open factory.json" })).toHaveClass(/btn/);
    await expectLook(page, settings, `board-polish-settings-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}
