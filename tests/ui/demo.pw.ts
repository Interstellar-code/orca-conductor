import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";

let demo: ChildProcess;
let url: string;

test.beforeAll(async () => {
  test.setTimeout(60_000);
  demo = spawn(process.execPath, ["dev/demo.mjs", "--skip-build", "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
  url = await new Promise<string>((resolve, reject) => {
    let output = "";
    demo.stdout!.on("data", (chunk) => {
      output += chunk;
      const ready = output.match(/demo ready: (\S+)/);
      if (ready) resolve(ready[1]);
    });
    demo.on("exit", (code) => reject(new Error(`The demo stopped with code ${code}.`)));
  });
});
test.afterAll(() => { demo.kill(); });

test("the demo opens the real board from the real sidebar", async ({ page }) => {
  await page.goto(url);
  const workspaces = page.getByRole("navigation", { name: "Workspaces" });
  await expect(workspaces.getByRole("button", { name: "sample-worktree" })).toHaveAttribute("aria-current", "true");
  await page.frameLocator("#sidebar").getByRole("button", { name: "Open Archive", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("The board opened and you were taken to it.");
  await expect(workspaces.getByRole("button", { name: "sample-main" })).toHaveAttribute("aria-current", "true");
  const board = page.frameLocator("#board");
  await expect(board.getByRole("heading", { name: "Software factory", exact: true })).toBeVisible();
  await expect(board.getByRole("button", { name: "Archive", exact: true })).toHaveAttribute("aria-current", /page|true/);
});
