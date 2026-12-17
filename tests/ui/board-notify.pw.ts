import { expect, test } from "@playwright/test";
import type { BoardScenario } from "../../dev/board-fixtures";
import { boardNotifyScenarios } from "../../dev/board-notify-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

for (const scenario of boardNotifyScenarios) for (const width of BOARD_WIDTHS) {
  test(`${scenario} at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: scenario as BoardScenario, width });
    const body = page.locator("body");
    if (scenario.startsWith("notifications") && scenario !== "notifications-file-damaged") {
      await expect(page.getByText("What reaches you, and where.")).toBeVisible();
      await expect(page.getByRole("group", { name: "Item states" })).toContainText("Needs you");
      await expect(page.getByRole("switch", { name: "Notify on gates" })).toHaveAttribute("aria-checked", String(scenario !== "notifications-all-off"));
      await expect(page.getByRole("switch", { name: "Also comment on the GitHub issue" })).toHaveAttribute("aria-checked", String(scenario === "notifications-github-comment-on"));
      await expect(page.getByText(/22:00 to 07:00/).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Set the hours →" })).toHaveCount(scenario === "notifications-no-quiet-section" ? 0 : 1);
      if (scenario === "notifications-saving" || scenario === "notifications-save-fails") {
        await page.getByRole("switch", { name: "Notify on gates" }).click();
        await page.getByRole("button", { name: "Review changes" }).click();
        if (scenario === "notifications-save-fails") await expect(page.getByText(/permission denied/)).toBeVisible();
      }
    } else if (scenario === "notifications-file-damaged") {
      await expect(page.getByRole("alert")).toBeVisible();
    } else if (scenario.startsWith("digest-row") || scenario === "digest-time-invalid") {
      const row = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: /Daily digest/ }) });
      await expect(row).toContainText("Conductor · no agent");
      await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", String(scenario !== "digest-row-off"));
      if (scenario.startsWith("digest-row")) await row.scrollIntoViewIfNeeded();
      if (scenario === "digest-time-invalid") {
        await page.getByRole("textbox", { name: "Daily digest at" }).fill("25:00");
        await expect(page.getByRole("alert")).toContainText("Use a 24-hour time in HH:MM format.");
        await expect(page.getByRole("button", { name: "Review changes" })).toBeDisabled();
        const requests = await page.evaluate(() => {
          // The harness installs this in-process request recorder.
          const host = window as unknown as { __boardRequests: { name: string }[] };
          return host.__boardRequests;
        });
        expect(requests.filter(({ name }) => name === "api.settingsReview")).toEqual([]);
      }
    } else if (scenario === "digest-gone") {
      await expect(page.getByText("This digest is no longer kept.")).toBeVisible();
    } else if (scenario === "digest-error") {
      await expect(page.getByRole("alert")).toContainText("The digest file could not be read.");
    } else if (scenario.startsWith("digest-")) {
      await expect(page.getByRole("heading", { name: "Daily digest · Dec 8, 18:00" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "web", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "api", exact: true })).toHaveCount(scenario === "digest-one-project" || scenario === "digest-empty-group-omitted" ? 0 : 1);
      await expect(page.getByText("sent late", { exact: true })).toHaveCount(scenario === "digest-late" ? 1 : 0);
    } else if (scenario === "activity-digest-row") {
      await page.getByRole("button", { name: "Automations", exact: true }).first().click();
      await page.getByRole("button", { name: /Daily digest: 3 shipped, 1 waiting/ }).click();
      await expect(page.getByRole("heading", { name: "Daily digest · Dec 8, 18:00" })).toBeVisible();
      await page.getByRole("button", { name: /Back to Activity/ }).click();
      await expect(page.getByRole("button", { name: "Automations", exact: true }).first()).toHaveAttribute("aria-pressed", "true");
    } else {
      const sentence = page.getByText(/You get an Orca notification when it waits/);
      await expect(sentence).toHaveCount(scenario === "block-gate-notify-hidden" ? 0 : 1);
      await (scenario === "block-gate-notify-hidden" ? page.getByText(/Escalate after/).last() : sentence).scrollIntoViewIfNeeded();
    }
    await expect(body).not.toContainText(/conductor chat|\bjev\b|ubuntu/i, { useInnerText: true });
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `${scenario}-${width}.aria.yml` });
    const look = scenario.startsWith("block-gate-notify") ? page.locator(".wf-panel")
      : scenario.startsWith("digest-row") ? page.getByRole("region", { name: "Automations", exact: true }) : body;
    await expectLook(page, look, `${scenario}-${width}.png`);
    expect(errors).toEqual([]);
  });
}

for (const scenario of ["block-gate-notify", "block-gate-notify-hidden"] as const) for (const width of BOARD_WIDTHS) {
  test(`${scenario} edit at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: scenario as BoardScenario, width, params: { edit: "yes" } });
    const gate = page.locator(".react-flow").getByLabel("Plan approval", { exact: true });
    await gate.focus();
    await gate.press("Enter");
    const sentence = page.getByText(/You get an Orca notification when it waits/);
    await expect(sentence).toHaveCount(scenario === "block-gate-notify-hidden" ? 0 : 1);
    await (scenario === "block-gate-notify-hidden" ? page.getByText(/Escalate after/).last() : sentence).scrollIntoViewIfNeeded();
    await expectNoSideScroll(page);
    await expect(page.locator("body")).not.toContainText(/conductor chat|\bjev\b|ubuntu/i, { useInnerText: true });
    await expect(page.locator("body")).toMatchAriaSnapshot({ name: `${scenario}-edit-${width}.aria.yml` });
    await expectLook(page, page.locator(".wf-panel"), `${scenario}-edit-${width}.png`);
    expect(errors).toEqual([]);
  });
}

for (const [label, heading] of [["#41", "Intake through Orca automations"], ["#1", "#1 routed to Development"], ["#52", "Confirm the migration brief"]] as const) {
  test(`digest link ${label} opens its destination`, async ({ page }) => {
    await openBoardPage(page, { scenario: "digest-open" as BoardScenario });
    await page.getByRole("button", { name: new RegExp(`^${label} `) }).click();
    await expect(page.getByText(heading, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  });
}
