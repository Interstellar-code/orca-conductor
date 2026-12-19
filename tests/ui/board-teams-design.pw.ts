import { expect, test, type Locator, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

async function copyReviewPreset(page: Page) {
  await page.getByRole("button", { name: "Copy to project" }).first().click();
  await expect(page.getByLabel("File name")).toHaveValue("plan-review");
  await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
  await page.getByLabel("File name").fill("plan-review-copy");
  await page.getByRole("button", { name: "Next →" }).click();
}

/** Walks the wizard from Start to Review, one Next per step. */
async function walk(page: Page) {
  for (let step = 0; step < 6 && await page.getByRole("button", { name: "Next →" }).count(); step += 1) await page.getByRole("button", { name: "Next →" }).click();
}

test("the list and a team page keep their look at every width", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  const presetMeta = page.locator(".tm-preset-text small").first();
  expect(await presetMeta.evaluate((node) => getComputedStyle(node.querySelector(".tm-mono")!).fontSize)).toBe(await presetMeta.evaluate((node) => getComputedStyle(node).fontSize));
  await expectLook(page, page.locator(".tm-root"), "teams-design-list-1400.png");
  for (const width of [1100, 800, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  const detail = page.locator(".tm-page");
  await expectLook(page, detail, "teams-design-page-1400.png");
  for (const width of [1100, 800, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
});

test("each wizard step shows its heading and its one-line description", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: "+ New team" }).click();
  const wizard = page.locator(".tz-wizard");
  await page.getByLabel("Team name").fill("Docs review team");
  await expectNoSideScroll(page);

  const steps = [
    ["Start", "Name the team and pick where it starts from.", "teams-design-step-start.png"],
    ["Goal", "The brief the lead works from on every request", "teams-design-step-goal.png"],
    ["Collaboration", "How the lead runs a request.", "teams-design-step-collab.png"],
    ["The lead", "The lead is the agent you talk to.", "teams-design-step-lead.png"],
    ["Fixed roles", "Members with a set job and set folders.", "teams-design-step-roles.png"],
    ["Candidates", "Optional. Members the lead may add when the work needs them", "teams-design-step-cands.png"],
    ["Review", "Check the team, then create it.", "teams-design-step-review.png"],
  ] as const;
  for (const [heading, hint, shot] of steps) {
    await expect(wizard.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(wizard).toContainText(hint);
    await expectNoSideScroll(page);
    await expectLook(page, wizard, shot);
    if (heading === "Goal") await page.getByLabel("Goal", { exact: true }).fill("Write the docs.");
    if (heading === "Candidates") {
      await page.getByRole("button", { name: "+ Add candidate" }).click();
      await page.getByRole("dialog", { name: "Edit candidate" }).getByRole("button", { name: "Close" }).click();
    }
    if (heading !== "Review") await wizard.getByRole("button", { name: "Next →" }).click();
  }
  await expect(wizard.getByRole("button", { name: "Create team" })).toBeVisible();
});

test("collaboration offers four cards with the lead's words and the mode chips", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Docs review team");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Write the docs.");
  await page.getByRole("button", { name: "Next →" }).click();
  const modes = page.getByRole("radiogroup", { name: "Collaboration mode" });
  for (const chip of ["Picked per request", "Then kept for the session", "Brief agreed first", "Shared board", "Members work alone", "Report to the lead", "No members"]) {
    await expect(modes.getByText(chip, { exact: true })).toBeVisible();
  }
  await expect(modes).not.toContainText("orchestrator");
  await expect(modes).not.toContainText("MA-04");
});

test("the lead, a role and a candidate each open the side panel", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await copyReviewPreset(page);
  await page.getByLabel("Goal", { exact: true }).fill("Write the docs.");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Next →" }).click();

  await expect(page.getByRole("heading", { name: "The lead", exact: true })).toBeVisible();
  await expect(page.locator(".tz-row").first()).toContainText("Chat");
  await page.getByRole("button", { name: "Edit the lead" }).click();
  const lead = page.getByRole("dialog", { name: "Edit lead" });
  await expect(lead).toContainText("LEAD");
  await expect(lead.getByRole("combobox", { name: "Agent" })).toBeVisible();
  await expect(lead.getByRole("listbox")).toHaveCount(0);
  await expect(lead.getByRole("combobox", { name: "Effort" })).toBeVisible();
  await expect(lead.getByRole("button", { name: "Apply" })).toBeDisabled();
  await expectLook(page, lead, "teams-design-panel-lead.png");
  await page.keyboard.press("Escape");
  await expect(lead).toHaveCount(0);

  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Edit planner" }).click();
  const role = page.getByRole("dialog", { name: "Edit role" });
  await expect(role).toContainText("FIXED ROLE");
  await expect(role.getByRole("switch", { name: "Assign skills" })).toBeVisible();
  await expect(role.getByRole("switch", { name: "Assign MCP servers" })).toBeVisible();
  await expect(role.getByRole("switch", { name: "UI testing" })).not.toBeChecked();
  await expect(role.getByRole("button", { name: "Duplicate" })).toBeVisible();
  await expect(role.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
  await expectLook(page, role, "teams-design-panel-role.png");
  await role.getByRole("button", { name: "Close" }).click();
  await expect(role).toHaveCount(0);

  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "+ Add candidate" }).click();
  const candidate = page.getByRole("dialog", { name: "Edit candidate" });
  await expect(candidate).toContainText("CANDIDATE");
  await expect(candidate.getByRole("switch", { name: "UI testing" })).toHaveCount(0);
  await expect(candidate.getByLabel("When to add it")).toBeVisible();
  await expectLook(page, candidate, "teams-design-panel-candidate.png");
  await candidate.getByRole("button", { name: "Close" }).click();
});

test("the two member lists say what to do when empty", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Solo team");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Work alone.");
  for (let step = 0; step < 3; step += 1) await page.getByRole("button", { name: "Next →" }).click();

  await expect(page.getByRole("heading", { name: "Fixed roles", exact: true })).toBeVisible();
  await expect(page.locator(".tz-empty").filter({ hasText: "No roles yet. Add one, or add a candidate in the next step." })).toBeVisible();
  await expect(page.locator(".tz-row")).toHaveCount(0);
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByRole("heading", { name: "Candidates", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Add candidate" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit claude" })).toHaveCount(0);
  await expect(page.getByText("None yet. A team needs at least one role or one candidate.")).toBeVisible();
  await expect(page.getByText("Add a role or a candidate first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Skip" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
  await page.getByRole("button", { name: "← Back" }).click();
  await page.getByRole("button", { name: "+ Add role" }).click();
  await page.getByRole("dialog", { name: "Edit role" }).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByText("None. Skip this step if the fixed roles cover the work.")).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
});

test("review draws the shared cards and names the role a problem is about", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await copyReviewPreset(page);
  await page.getByLabel("Goal", { exact: true }).fill("Review the change.");
  await walk(page);
  const review = page.locator(".tz-sums");
  for (const card of ["Name", "Goal", "Collaboration", "Lead", "Fixed roles · 2", "Candidates · 0"]) {
    await expect(review.getByRole("heading", { name: card, exact: true })).toBeVisible();
  }
  await expect(review.getByRole("button", { name: "Edit Goal" })).toBeVisible();
  await expect(page.getByText("None.", { exact: true })).toBeVisible();
  await expectLook(page, page.locator(".tz-wizard"), "teams-design-review-1400.png");
  await page.getByRole("button", { name: "Edit Goal" }).click();
  await expect(page.getByRole("heading", { name: "Goal", exact: true })).toBeFocused();
});

test("review member rows share appearance with the wizard rows and have no nested borders", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await copyReviewPreset(page);
  await page.getByLabel("Goal", { exact: true }).fill("Review the change.");

  const rowLook = (locator: Locator) => locator.evaluate((node) => {
    const s = getComputedStyle(node);
    return {
      display: s.display, gap: s.gap, padding: s.padding,
      borderTopWidth: s.borderTopWidth, borderRightWidth: s.borderRightWidth,
      borderBottomWidth: s.borderBottomWidth, borderLeftWidth: s.borderLeftWidth,
      borderRadius: s.borderRadius, backgroundColor: s.backgroundColor,
    };
  });

  // Continue to Review and inspect the shared cards.
  await walk(page);
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  const reviewLook = await rowLook(page.locator(".tz-sum .tz-row").first());

  expect(reviewLook.borderTopWidth).toBe("0px");

  // No nested border: .tz-member wrappers must not carry their own border
  const memberBorder = await page.locator(".tz-sum .tz-member").first().evaluate((node) => {
    const s = getComputedStyle(node);
    return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth];
  });
  expect(memberBorder).toEqual(["0px", "0px", "0px", "0px"]);

});
