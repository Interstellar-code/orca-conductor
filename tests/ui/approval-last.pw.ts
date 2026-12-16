import { expect, test, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { openSidebar, SIDEBAR_NOW } from "./harness";

// The owner's last action is shown for 5 minutes, or for as long as it can still be undone.
const base = SIDEBAR_NOW.getTime();
const minutes = (count: number) => count * 60_000;
const lastAt = (age: number, over: Record<string, unknown> = {}) => ({
  actionId: "action-9", cardId: "card-9", message: "Brief confirmed", at: new Date(base - minutes(age)).toISOString(),
  undoable: false, undoUntil: null, ...over,
});

/** Makes every Approvals read answer with this last action (null for none). */
async function answerWithLast(page: Page, last: unknown) {
  await page.evaluate((value) => {
    const host = window as unknown as { __last: unknown; __lastReads: number; __lastWrapped?: boolean; orca: { plugin: { request(name: string, input: unknown): Promise<unknown> } } };
    host.__last = value;
    host.__lastReads = 0;
    if (host.__lastWrapped) return;
    host.__lastWrapped = true;
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = async (name, input) => {
      const result = await request(name, input);
      if (name !== "api.approvals" || !result || typeof result !== "object") return result;
      host.__lastReads++;
      return { ...result, last: host.__last };
    };
  }, last);
}

/** Waits until the page has read Approvals again with the injected value. */
const reread = (page: Page) => expect.poll(() => page.evaluate(() => (window as unknown as { __lastReads: number }).__lastReads)).toBeGreaterThan(0);

const board = async (page: Page) => {
  await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "approvals-loaded", width: 1100 });
  return { area: page.locator(".board-approvals"), show: async (last: unknown) => {
    await answerWithLast(page, last);
    await page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true }).click();
    await reread(page);
  } };
};
const sidebar = async (page: Page) => {
  await openSidebar(page, { tab: "Approvals", params: { approvals: "worker:factory" } });
  const area = page.getByRole("tabpanel", { name: /^Approvals/ });
  return { area, show: async (last: unknown) => {
    await answerWithLast(page, last);
    await page.getByRole("tab", { name: /^Runs/ }).click();
    await page.getByRole("tab", { name: /^Approvals/ }).click();
    await reread(page);
  } };
};

for (const [screen, open] of [["Board", board], ["sidebar", sidebar]] as const) {
  test.describe(`${screen} Approvals: the last action message`, () => {
    test("a fresh message shows with its age", async ({ page }) => {
      const { area, show } = await open(page);
      await show(lastAt(2));
      await expect(area.getByText("Brief confirmed · 2 min ago")).toBeVisible();
    });

    test("a message older than 5 minutes is not shown", async ({ page }) => {
      const { area, show } = await open(page);
      await show(lastAt(6));
      await expect(area.getByRole("article").first()).toBeVisible();
      await expect(area.getByText(/Brief confirmed/)).toHaveCount(0);
    });

    test("an old message stays while it can be undone", async ({ page }) => {
      const { area, show } = await open(page);
      await show(lastAt(90, { undoable: true, undoUntil: "next-block-start" }));
      await expect(area.getByText(/^Brief confirmed · /)).toBeVisible();
    });

    test("a message goes away on its own after 5 minutes, without a reload", async ({ page }) => {
      const { area, show } = await open(page);
      await show(lastAt(4));
      await expect(area.getByText("Brief confirmed · 4 min ago")).toBeVisible();
      await page.clock.setFixedTime(new Date(base + minutes(2)));
      await expect(area.getByText(/Brief confirmed/)).toHaveCount(0, { timeout: 10_000 });
    });
  });
}

test("the sidebar keeps the take-over notice with its worktree path", async ({ page }) => {
  const { area, show } = await sidebar(page);
  await show(lastAt(30, { message: "You took over the worktree", worktreePath: "/project/worktrees/take-over", workspaceId: "take-over-workspace" }));
  await expect(area.getByText("/project/worktrees/take-over")).toBeVisible();
});
