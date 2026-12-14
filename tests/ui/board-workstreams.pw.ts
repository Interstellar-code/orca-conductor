import { expect, test, type Locator, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

for (const width of [1400, 800]) for (const theme of ["dark", "light"] as const) {
  test.describe(`Workstreams at ${width}px ${theme}`, () => {
    async function open(page: Page) {
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      const errors = await openBoardPage(page, { tab: "workstreams", production: true, width, theme });
      const board = page.getByRole("region", { name: "Workstreams", exact: true });
      const canvas = board.getByRole("group", { name: "Workstream flow" });
      await expect(canvas).toBeVisible();
      return { board, canvas, rail: board.getByRole("complementary", { name: "Running now" }), errors };
    }

    async function capture(page: Page, target: Locator, state: string, errors: string[]) {
      await expectLook(page, target, `board-workstreams-${state}-${theme}-${width}.png`);
      await expectNoSideScroll(page);
      expect(errors).toEqual([]);
    }

    test("loaded flow exposes live stages and the approval gate", async ({ page }) => {
      const { board, canvas, errors } = await open(page);
      await expect(board).toMatchAriaSnapshot(`
        - region "Workstreams":
          - navigation "Workstreams":
            - button "Development" [pressed]
            - button "Docs"
            - button "Support"
          - checkbox "Show runs" [checked]
          - complementary "Running now":
            - heading "Running now"
            - button /Planning.*working/
            - button /Plan approval.*needs you/
          - group "Workstream flow":
            - button "Stage 1 · Planning"
            - button "Plan approval"
      `);
      await expect(canvas.getByRole("button", { name: "Stage 1 · Planning" })).toHaveAccessibleDescription(/1 item · working/);
      await expect(canvas.getByRole("button", { name: "Plan approval" })).toHaveAccessibleDescription(/1 item · needs you/);
      await capture(page, board, "loaded", errors);
    });

    test("turning Show runs off removes live badges and the running list", async ({ page }) => {
      const { board, canvas, rail, errors } = await open(page);
      const toggle = board.getByRole("checkbox", { name: "Show runs" });
      const planning = canvas.getByRole("button", { name: "Stage 1 · Planning" });
      await expect(rail.getByRole("button", { name: /Planning/ })).toBeVisible();
      await toggle.uncheck();
      await expect(board).toMatchAriaSnapshot(`
        - region "Workstreams":
          - checkbox "Show runs" [checked=false]
          - complementary "Running now":
            - heading "Running now"
          - group "Workstream flow":
            - button "Stage 1 · Planning"
      `);
      await expect(rail.getByText("Run state is hidden.")).toBeVisible();
      await expect(rail.getByRole("button")).toHaveCount(0);
      await expect(planning).not.toHaveAccessibleDescription(/1 item · working/);
      await capture(page, board, "runs-off", errors);
      await toggle.check();
      await expect(rail.getByRole("button", { name: /Planning/ })).toBeVisible();
      await expect(planning).toHaveAccessibleDescription(/1 item · working/);
    });

    test("opening a stage shows its inspector and current item", async ({ page }) => {
      const { board, canvas, rail, errors } = await open(page);
      await rail.getByRole("button", { name: /Planning/ }).click();
      await expect(canvas.getByRole("button", { name: "Stage 1 · Planning", pressed: true })).toBeAttached();
      const inspector = board.getByRole("complementary", { name: "Planning" });
      await expect(inspector).toMatchAriaSnapshot(`
        - complementary "Planning":
          - button "Close"
          - heading "Planning"
          - button "See this team…"
          - textbox "Team": plan-review
          - textbox "Done when": Team lead decides
          - heading "Items here now"
          - paragraph:
            - button "open run →"
      `);
      await expect(inspector.getByText("#51 Intake through Orca automations")).toBeVisible();
      await expect(inspector.getByText(/round 2 of 2 · 40 min/)).toBeVisible();
      await capture(page, board, "inspector", errors);
      await inspector.getByRole("button", { name: "Close" }).click();
      await expect(inspector).toHaveCount(0);
    });

    test("the team modal names its shared stages and restores focus on Escape", async ({ page }) => {
      const { board, rail, errors } = await open(page);
      await board.getByRole("navigation", { name: "Workstreams" }).getByRole("button", { name: "Support" }).click();
      await rail.getByRole("button", { name: /QA.*escalated/ }).click();
      const trigger = board.getByRole("complementary", { name: "QA" }).getByRole("button", { name: "See this team…" });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "qa-live" });
      await expect(dialog).toMatchAriaSnapshot(`
        - dialog "qa-live":
          - heading "qa-live"
          - paragraph: "Mode: auto"
          - paragraph: "Lead: claude · sonnet · high"
          - paragraph: "Used by: Development › QA, Support › QA"
          - heading "Roles"
          - paragraph: builder · codex · gpt-5.5 · high
          - button "Close"
          - button "Edit in Teams →"
      `);
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
      await capture(page, page.locator(".wf-modal-backdrop"), "team-modal", errors);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });
  });
}
