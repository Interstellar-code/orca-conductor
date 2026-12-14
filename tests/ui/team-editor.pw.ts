import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectLook, expectNoSideScroll } from "./harness";

const teamName = (page: Page) => page.getByRole("textbox", { name: "Name this team" });
const save = (page: Page) => page.getByRole("button", { name: /^Save the file/ });

async function openEditor(page: Page, file: "rich" | "empty" = "rich", readOnly = false) {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = new URLSearchParams({ file, ro: readOnly ? "1" : "0" }).toString();
  await page.goto(url.href);
  await expect(teamName(page)).toHaveValue(file === "rich" ? "Web app" : "");
}

test("Team editor shows the loaded roles and candidates", async ({ page }) => {
  await openEditor(page);
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Fixed roles 3" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Candidates 2" })).toBeVisible();
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-rich.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-rich.png");
  await page.setViewportSize({ width: 480, height: 900 });
  await expectNoSideScroll(page);
});

test("Empty team editor offers the first role and candidate", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "empty");
  await expect(page.getByRole("button", { name: "Add role", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add candidate", exact: true })).toBeVisible();
  await expectNoSideScroll(page);
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-empty.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-empty.png");
});

test("Team editor saves a rename and saves its undo without discarding other fields", async ({ page }) => {
  await openEditor(page);
  const savedDocument = () => page.evaluate(() => {
    if ("__lastTeam" in window && typeof window.__lastTeam === "function") return window.__lastTeam();
    throw new Error("Missing team editor document harness");
  });
  await teamName(page).fill("Release crew");
  await save(page).click();
  await expect.poll(savedDocument).toMatchObject({ name: "Release crew", x_note: "unknown fields are kept" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(teamName(page)).toHaveValue("Web app");
  await save(page).click();
  await expect.poll(savedDocument).toMatchObject({ name: "Web app", x_note: "unknown fields are kept" });
});

test("Fixed roles save advice-only capabilities and start dependencies", async ({ page }) => {
  await openEditor(page);
  const card = page.locator(".te-card").filter({ has: page.getByRole("textbox", { name: "Role name" }) }).first();
  await card.getByRole("switch", { name: "Assign skills" }).click();
  await card.getByLabel("Skill name").fill("codegraph");
  await card.getByRole("button", { name: "Add skill", exact: true }).click();
  await card.getByRole("radio", { name: "Only these" }).first().click();
  await expect(card.getByText(/not enforced/i).first()).toBeVisible();
  await card.getByLabel("Starts when").selectOption("after");
  await card.getByLabel("Wait for role").selectOption({ index: 1 });
  await save(page).click();
  await expect.poll(() => page.evaluate(() => {
    if ("__lastTeam" in window && typeof window.__lastTeam === "function") {
      const team = window.__lastTeam();
      return { version: team.version, role: team.roles[0] };
    }
    throw new Error("Missing team editor document harness");
  })).toMatchObject({
    version: 2,
    role: { skills: { mode: "only", names: ["codegraph"] }, start: { kind: "after", result: "done" } },
  });
});

test("The role editor offers available names from the Orca MCP catalogue", async ({ page }) => {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = "file=rich&catalogue=mcp";
  await page.goto(url.href);
  const card = page.locator(".te-card").filter({ has: page.getByRole("textbox", { name: "Role name" }) }).first();
  await card.getByRole("switch", { name: "Assign MCP servers" }).click();
  await card.getByRole("combobox", { name: "+ server", exact: true }).selectOption("codegraph");
  await expect(card.getByRole("button", { name: "Remove MCP server codegraph" })).toBeVisible();
  await expect(card.getByLabel("MCP server name", { exact: true })).toHaveCount(0);
});

test("Read-only team remains inspectable but cannot be edited or saved", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "rich", true);
  await expect(page.getByText(/Orca opened this file read-only/)).toBeVisible();
  await expect(teamName(page)).toBeDisabled();
  const runtime = page.getByRole("button", { name: "Agent", exact: true });
  await expect(runtime.first()).toBeDisabled();
  await expect(save(page)).toBeDisabled();
  await expectNoSideScroll(page);
  await expect(page.getByRole("banner")).toMatchAriaSnapshot({ name: "team-editor-read-only.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-read-only.png");
});
