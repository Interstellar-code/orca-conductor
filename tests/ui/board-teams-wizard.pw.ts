import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("a blank team is written only on Create and a refusal preserves the draft", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.capabilityCatalog") return Promise.resolve({ skills: null, mcp: null });
        if (name === "api.boardTeamSave") {
          const state = window as unknown as { __teamWrites?: unknown[] };
          state.__teamWrites ??= [];
          state.__teamWrites.push(input);
          return Promise.resolve({ ok: false, error: "exists" });
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Review crew");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Review changes");
  while (await page.getByRole("button", { name: "Next →" }).count()) await page.getByRole("button", { name: "Next →" }).click();
  expect(await page.evaluate(() => {
    const state = window as unknown as { __teamWrites?: unknown[] };
    return state.__teamWrites ?? [];
  })).toEqual([]);
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("alert")).toContainText(/exists/i);
  const writes = await page.evaluate(() => {
    const state = window as unknown as { __teamWrites: { file: string; create: boolean; text: string }[] };
    return state.__teamWrites;
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ file: ".conductor/teams/review-crew.team.json", create: true });
  expect(JSON.parse(writes[0].text)).toMatchObject({ name: "Review crew", goal: "Review changes" });
  await expect(page.getByText("Review changes")).toBeVisible();
});

test("copying a preset starts a draft without creating a file", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => name === "api.capabilityCatalog"
        ? Promise.resolve({ skills: null, mcp: null })
        : request(name, input);
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "Copy to project" }).first().click();
  await expect(page.getByRole("heading", { name: "New team" })).toBeVisible();
  await expect(page.getByLabel("Team name")).not.toHaveValue("");
  await expect(page.getByLabel("File name")).not.toHaveValue("");
  const requests = await page.evaluate(() => {
    const state = window as unknown as { __boardRequests: { name: string }[] };
    return state.__boardRequests;
  });
  expect(requests.filter(({ name }) => name === "api.boardTeamSave" || name === "api.createTeam")).toEqual([]);
});
