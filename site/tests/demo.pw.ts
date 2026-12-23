import { expect, test, type Page } from "@playwright/test";

const BASE = process.env.BASE_PATH || "/";
const INSTALLED = "This works in the installed plugin";
const NOTE = "This is the real interface with sample data. Nothing is saved, and it resets when you reload.";
const APPROVED = "Sample approved. Nothing was saved.";
const SENT_BACK = "Sample sent back. Nothing was saved.";

const sidebar = (page: Page) => page.frameLocator("iframe[title='Conductor sidebar, sample data']");
const board = (page: Page) => page.frameLocator("iframe[title='Factory Board, sample data']");
const status = (page: Page) => page.locator("[data-status]");
const view = (page: Page) => page.locator("[data-demo]");
const tab = (page: Page, name: string) => board(page).getByRole("navigation", { name: "Factory views" }).getByRole("button", { name, exact: true });
const card = (page: Page, name: RegExp) => sidebar(page).getByRole("article", { name });
const PLAN = /#142 Dark mode toggle/;
const UI_CHECK = /#138 Settings page layout/;

/** Opens the demo page and starts the demo; both screens have drawn when this returns. */
async function openDemo(page: Page) {
  await page.goto(BASE + "demo/");
  await page.getByRole("button", { name: "Open the demo" }).click();
  await expect(sidebar(page).getByRole("button", { name: "Open factory" })).toBeAttached();
  await expect(tab(page, "Overview")).toBeAttached();
}
async function showApprovals(page: Page) {
  await sidebar(page).getByRole("button", { name: /^Approvals/ }).first().click();
  await expect(card(page, PLAN)).toBeVisible();
}
/** At a phone width one screen shows at a time. */
async function switchTo(page: Page, name: "sidebar" | "board") {
  const button = page.locator("[data-show=" + name + "]");
  if (await button.isVisible()) await button.click();
  await expect(view(page)).toHaveAttribute("data-view", name);
}
async function sendBack(page: Page, name: RegExp, note: string) {
  const target = card(page, name);
  await target.getByRole("button", { name: "Send back" }).first().click();
  await target.getByLabel("Send back note").fill(note);
  await target.locator("form").getByRole("button", { name: "Send back" }).click();
  await expect(target).toHaveCount(0);
}

test("the demo files load only after Open the demo, and the line about sample data is shown", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await page.goto(BASE + "demo/");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(NOTE)).toBeVisible();
  expect(requested.filter((url) => url.includes("demo-app/"))).toEqual([]);
  await page.getByRole("button", { name: "Open the demo" }).click();
  await expect(page.getByText(NOTE)).toBeVisible();
  await expect(sidebar(page).getByRole("button", { name: "Open factory" })).toBeAttached();
  expect(requested.some((url) => url.includes("demo-app/panel.html"))).toBe(true);
  expect(requested.some((url) => url.includes("demo-app/board.html"))).toBe(true);
});

test.describe("decisions on sample cards", () => {
  test("approving a card removes it, says nothing was saved, and Undo brings it back", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await card(page, PLAN).getByRole("button", { name: "Approve" }).click();
    await expect(card(page, PLAN)).toHaveCount(0);
    await expect(sidebar(page).getByText(APPROVED)).toBeVisible();
    await sidebar(page).getByRole("button", { name: "Undo" }).click();
    await expect(card(page, PLAN)).toBeVisible();
  });

  test("sending a card back with a note removes it, says nothing was saved, and Undo brings it back", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await sendBack(page, PLAN, "Please check the narrow layout");
    await expect(sidebar(page).getByText(SENT_BACK)).toBeVisible();
    await sidebar(page).getByRole("button", { name: "Undo" }).click();
    await expect(card(page, PLAN)).toBeVisible();
  });

  test("a sent back UI check has no Undo", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await sendBack(page, UI_CHECK, "Please check the narrow layout");
    await expect(sidebar(page).getByText(SENT_BACK)).toBeVisible();
    await expect(sidebar(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  });

  test("a reload brings both cards back", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await card(page, PLAN).getByRole("button", { name: "Approve" }).click();
    await expect(card(page, PLAN)).toHaveCount(0);
    await sendBack(page, UI_CHECK, "Not yet");
    await page.reload();
    await page.getByRole("button", { name: "Open the demo" }).click();
    await showApprovals(page);
    await expect(card(page, UI_CHECK)).toBeVisible();
  });

  test("Reset brings both cards back", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await card(page, PLAN).getByRole("button", { name: "Approve" }).click();
    await expect(card(page, PLAN)).toHaveCount(0);
    await sendBack(page, UI_CHECK, "Not yet");
    await page.getByRole("button", { name: "Reset" }).click();
    await showApprovals(page);
    await expect(card(page, UI_CHECK)).toBeVisible();
  });
});

test("an unsaved settings change is gone after a reload", async ({ page }) => {
  await openDemo(page);
  await tab(page, "Settings").click();
  const select = board(page).getByLabel("Stall watch after");
  await expect(select).toHaveValue("15");
  await select.selectOption("30");
  await expect(board(page).getByText(/1 change not saved/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Open the demo" }).click();
  await tab(page, "Settings").click();
  await expect(board(page).getByLabel("Stall watch after")).toHaveValue("15");
  await expect(board(page).getByText(/change not saved/)).toHaveCount(0);
});

for (const width of [1360, 390]) {
  test.describe("opening the board from the sidebar at " + width, () => {
    test.use({ viewport: { width, height: 900 } });
    for (const [button, name] of [["Open Teams", "Teams"], ["Open Archive", "Archive"], ["Open factory", "Overview"]]) {
      for (const settled of [false, true]) {
        test(button + " shows the " + name + " tab" + (settled ? " once the board has loaded" : " at once"), async ({ page }) => {
          await openDemo(page);
          if (settled) await page.waitForTimeout(600);
          await sidebar(page).getByRole("button", { name: button }).click();
          await expect(view(page)).toHaveAttribute("data-view", "board");
          await expect(page.locator("[data-pane=board]")).toBeVisible();
          await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
          if (width === 390) await expect(page.locator("[data-pane=sidebar]")).toBeHidden();
          if (name !== "Overview") await expect(tab(page, "Overview")).not.toHaveAttribute("aria-current", "page");
        });
      }
    }
  });
}

test("a workstream can be edited, its save impact previewed, and the save is refused", async ({ page }) => {
  await openDemo(page);
  await tab(page, "Workstreams").click();
  await board(page).getByRole("button", { name: "Edit flow" }).click();
  await expect(board(page).getByText("✎ Editing")).toBeVisible();
  await board(page).getByLabel("Workstream name").fill("Development night");
  await expect(board(page).getByText("● Unsaved changes")).toBeVisible();
  await board(page).getByRole("button", { name: "Preview save impact" }).click();
  await expect(board(page).getByText("Impact only. Nothing has changed.")).toBeVisible();
  await board(page).getByRole("button", { name: "Request save" }).click();
  await expect(status(page)).toHaveText(INSTALLED);
  await expect(board(page).getByText("● Unsaved changes")).toBeVisible();
});

test("the Inbox link to GitHub is refused", async ({ page }) => {
  await openDemo(page);
  await tab(page, "Inbox").click();
  await board(page).getByRole("button", { name: "Open on GitHub" }).click();
  await expect(status(page)).toHaveText(INSTALLED);
  await expect(page.locator("[data-pane=board]")).toBeVisible();
});

test.describe("the screens opened by their own address", () => {
  test("panel.html refuses a blocked button", async ({ page }) => {
    await page.goto(BASE + "demo-app/panel.html?sidebar=runs-none&overview=board&demo=1&theme=dark");
    await page.getByRole("button", { name: "Open factory" }).click();
    await expect(page.getByText(INSTALLED)).toBeVisible();
    await page.getByRole("button", { name: /^Approvals/ }).first().click();
    await page.getByRole("article", { name: /#131 Export to CSV/ }).getByRole("button", { name: "Retry" }).first().click();
    await expect(page.getByText(/Sample|saved|retried/i).filter({ hasText: /retry (started|saved)/i })).toHaveCount(0);
  });

  test("board.html refuses a blocked button", async ({ page }) => {
    await page.goto(BASE + "demo-app/board.html?scenario=direct-demo&tab=overview&feature=inbox&theme=dark");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByLabel("Stall watch after").selectOption("30");
    await page.getByRole("button", { name: "Review changes" }).click();
    await expect(page.getByText(INSTALLED)).toBeVisible();
  });

  test("both pages carry the guard before their own code", async ({ request }) => {
    for (const name of ["panel.html", "board.html"]) {
      const text = await (await request.get(BASE + "demo-app/" + name)).text();
      expect(text).toContain('data-demo="guard"');
      expect(text).toContain('<meta name="robots" content="noindex">');
    }
  });
});

test("the UI check card shows its screenshots", async ({ page }) => {
  await openDemo(page);
  await showApprovals(page);
  const target = card(page, UI_CHECK);
  await target.scrollIntoViewIfNeeded();
  await expect(target.getByRole("img").first()).toBeVisible();
  await expect(target.getByText("Could not load")).toHaveCount(0);
  await expect(status(page)).toHaveText("");
});

test("walking through all tabs of both screens causes no page error and no refusal", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Names every refused request and the step it came in, from the first one the screens send.
  await page.addInitScript(() => {
    const seen: string[] = [];
    let demo: { refused(name: string): void } | undefined;
    Object.assign(window, { refusals: seen, step: "opening" });
    Object.defineProperty(window, "__conductorDemo", {
      configurable: true,
      get: () => demo,
      set: (next: { refused(name: string): void }) => {
        const { refused } = next;
        next.refused = (name) => { seen.push((window as unknown as { step: string }).step + ": " + name); refused(name); };
        demo = next;
      },
    });
  });
  const step = (name: string) => page.evaluate((value) => { Object.assign(window, { step: value }); }, name);
  await openDemo(page);
  await page.waitForTimeout(600);
  const noErrorText = async () => {
    for (const screen of [sidebar(page), board(page)]) {
      await expect(screen.getByText(INSTALLED)).toHaveCount(0);
      await expect(screen.getByText("Could not read the decision model connection")).toHaveCount(0);
    }
  };
  await noErrorText();
  for (const name of ["Overview", "Inbox", "Approvals", "Runs"]) {
    await step("sidebar " + name);
    await sidebar(page).locator("button").filter({ hasText: new RegExp("^" + name) }).first().click();
    await page.waitForTimeout(150);
  }
  for (const name of ["Overview", "Inbox", "Approvals", "Workstreams", "Teams", "Runs", "Archive", "Activity", "Settings"]) {
    await step("board " + name);
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveAttribute("aria-current", "page");
    await page.waitForTimeout(150);
  }
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { refusals: string[] }).refusals), "refused requests").toEqual([]);
  await expect(status(page)).toHaveText("");
  await noErrorText();
});

test.describe("what needs the installed plugin", () => {
  /** Puts the sidebar into a state that a reload would reset, and returns a check that it was not touched. */
  async function markSidebar(page: Page) {
    await showApprovals(page);
    await card(page, PLAN).getByRole("button", { name: "Approve" }).click();
    await expect(card(page, PLAN)).toHaveCount(0);
    await page.evaluate(() => {
      ((document.querySelector("iframe[title='Conductor sidebar, sample data']") as HTMLIFrameElement).contentWindow as unknown as Record<string, unknown>).__kept = 1;
    });
    return async () => {
      expect(await page.evaluate(() => ((document.querySelector("iframe[title='Conductor sidebar, sample data']") as HTMLIFrameElement).contentWindow as unknown as Record<string, unknown>).__kept)).toBe(1);
      await expect(card(page, PLAN)).toHaveCount(0);
      await expect(sidebar(page).locator("button").filter({ hasText: /^Approvals\s*3$/ })).toBeVisible();
    };
  }
  const refused = async (page: Page, keep: () => Promise<void>) => {
    await expect(status(page)).toHaveText(INSTALLED);
    await expect(status(page)).not.toHaveText(/saved|sent|added|opened|started/i);
    await keep();
  };

  test("saving a team", async ({ page }) => {
    await openDemo(page);
    const keep = await markSidebar(page);
    await tab(page, "Teams").click();
    await board(page).getByRole("button", { name: /^plan-build/ }).click();
    await board(page).getByRole("button", { name: "Edit team" }).click();
    await board(page).getByLabel("Team name").fill("Build night");
    for (let step = 0; step < 6; step++) await board(page).getByRole("button", { name: /^Next/ }).click();
    await board(page).getByRole("button", { name: "Save changes" }).click();
    await refused(page, keep);
    await expect(board(page).getByText("unsaved changes")).toBeVisible();
  });

  test("saving a setting", async ({ page }) => {
    await openDemo(page);
    const keep = await markSidebar(page);
    await tab(page, "Settings").click();
    await board(page).getByLabel("Stall watch after").selectOption("30");
    await board(page).getByRole("button", { name: "Review changes" }).click();
    await refused(page, keep);
    await expect(board(page).getByText(/1 change not saved/)).toBeVisible();
  });

  test("adding an item in the Inbox", async ({ page }) => {
    await openDemo(page);
    const keep = await markSidebar(page);
    await tab(page, "Inbox").click();
    await board(page).getByPlaceholder("What needs to be done?").fill("Sample request");
    await board(page).getByRole("button", { name: "Add to factory" }).click();
    await refused(page, keep);
    await expect(board(page).getByText("Sample request", { exact: true })).toHaveCount(0);
  });

  test("sending an item in the Inbox", async ({ page }) => {
    await openDemo(page);
    const keep = await markSidebar(page);
    await tab(page, "Inbox").click();
    await board(page).locator("input[type=checkbox]").first().check();
    await board(page).getByRole("button", { name: /^Send 1 to factory/ }).click();
    await refused(page, keep);
    await expect(board(page).getByRole("button", { name: "In factory (1)" })).toBeVisible();
  });

  test("Open report", async ({ page }) => {
    await openDemo(page);
    await showApprovals(page);
    await card(page, PLAN).getByRole("button", { name: "Approve" }).click();
    await expect(card(page, PLAN)).toHaveCount(0);
    const escalation = card(page, /#131 Export to CSV/);
    await escalation.getByText("More", { exact: true }).click();
    await escalation.getByRole("button", { name: "Open run report" }).click();
    await expect(status(page)).toHaveText(INSTALLED);
    await expect(view(page)).toHaveAttribute("data-view", "sidebar");
    await expect(card(page, PLAN)).toHaveCount(0);
  });

  test.describe("at 390 pixels", () => {
    test.use({ viewport: { width: 390, height: 900 } });
    for (const action of ["add", "send"]) {
      test("a refused Inbox " + action + " leaves the board in view", async ({ page }) => {
        await openDemo(page);
        await switchTo(page, "board");
        await tab(page, "Inbox").click();
        if (action === "add") {
          await board(page).getByPlaceholder("What needs to be done?").fill("Sample request");
          await board(page).getByRole("button", { name: "Add to factory" }).click();
        } else {
          await board(page).locator("input[type=checkbox]").first().check();
          await board(page).getByRole("button", { name: /^Send 1 to factory/ }).click();
        }
        await expect(status(page)).toHaveText(INSTALLED);
        await page.waitForTimeout(1200);
        await expect(view(page)).toHaveAttribute("data-view", "board");
        await expect(page.locator("[data-pane=board]")).toBeVisible();
      });
    }
  });
});

test("with the demo files blocked, The demo did not load appears, and Try again loads it", async ({ page }) => {
  await page.clock.install();
  await page.route("**/demo-app/**", (route) => route.abort());
  await page.goto(BASE + "demo/");
  await page.getByRole("button", { name: "Open the demo" }).click();
  await expect(page.getByText("The demo did not load")).toHaveCount(2);
  await expect(page.getByText("The demo did not load").first()).toBeHidden();
  await page.clock.runFor(16_000);
  await expect(page.getByText("The demo did not load").first()).toBeVisible();
  await page.unroute("**/demo-app/**");
  await page.clock.resume();
  await page.locator("[data-pane=sidebar]").getByRole("button", { name: "Try again" }).click();
  await expect(sidebar(page).getByRole("button", { name: "Open factory" })).toBeVisible();
  await expect(page.locator("[data-pane=sidebar]").getByText("The demo did not load")).toBeHidden();
  // The board is still waiting for its own retry.
  await expect(page.locator("[data-pane=board]").getByText("The demo did not load")).toBeVisible();
  await page.locator("[data-pane=board]").getByRole("button", { name: "Try again" }).click();
  await expect(tab(page, "Overview")).toBeVisible();
  await expect(page.locator("[data-failed]:visible")).toHaveCount(0);
});
