import { expect, test, type Locator, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

async function openWideFlow(page: Page, width = 800) {
  const errors = await openBoardPage(page, { tab: "workstreams", production: true, width });
  const canvas = page.getByRole("group", { name: "Workstream flow", exact: true });
  const intake = canvas.getByRole("button", { name: "Intake", exact: true });
  const farBlock = canvas.getByRole("button", { name: "Tests pass?", exact: true });
  const scale = () => canvas.evaluate((svg: SVGSVGElement) => svg.getScreenCTM()!.a);
  const position = (block: Locator) => block.evaluate((node) => {
    const { left, right, top } = node.getBoundingClientRect();
    const viewport = node.closest("svg")!.getBoundingClientRect();
    return { left: left - viewport.left, right: right - viewport.right, top: top - viewport.top };
  });
  const fit = async () => {
    await expect.poll(scale).toBeCloseTo(.8, 3);
    await expect.poll(async () => (await position(intake)).left).toBeCloseTo(12, 0);
    await expect.poll(async () => (await position(farBlock)).left).toBeGreaterThan(600);
  };
  return { canvas, intake, farBlock, scale, position, fit, errors };
}

test("canvas controls reach the far side of the wide flow and Fit restores the readable left edge", async ({ page }) => {
  const { farBlock, scale, position, fit, errors } = await openWideFlow(page);
  await fit();
  const controls = page.getByRole("group", { name: "Canvas navigation" });
  const zoomIn = controls.getByRole("button", { name: "Zoom in" });
  const zoomOut = controls.getByRole("button", { name: "Zoom out" });
  await zoomOut.click();
  await expect.poll(scale).toBeLessThan(.8);
  await zoomIn.focus();
  await page.keyboard.press("Enter");
  await expect.poll(scale).toBeCloseTo(.8, 3);

  const panRight = controls.getByRole("button", { name: "Pan right" });
  for (let i = 0; i < 4; i++) await panRight.click();
  await expect.poll(async () => (await position(farBlock)).right).toBeLessThan(0);
  await expect.poll(async () => (await position(farBlock)).left).toBeGreaterThan(0);
  await farBlock.click();
  await expect(page.getByRole("complementary", { name: "Tests pass?" })).toBeVisible();

  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await fit();
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("keyboard users can pan, zoom, reset, and tab to a clipped block without selecting it", async ({ page }) => {
  const { canvas, intake, farBlock, scale, position, fit, errors } = await openWideFlow(page);
  await fit();

  await page.getByRole("button", { name: "Zoom in", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(canvas).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await position(intake)).left).toBeLessThan(0);
  const before = (await position(intake)).top;
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await position(intake)).top).toBeLessThan(before);
  for (let i = 0; i < 10; i++) await page.keyboard.press("-");
  await expect.poll(scale).toBeCloseTo(.3, 3);
  for (let i = 0; i < 16; i++) await page.keyboard.press("+");
  await expect.poll(scale).toBeCloseTo(1.6, 3);
  await page.keyboard.press("Home");
  await fit();

  await page.keyboard.press("Tab");
  await expect(intake).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
  await expect(farBlock).toBeFocused();
  await expect.poll(async () => (await position(farBlock)).right).toBeLessThan(0);
  await expect(farBlock).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await expect(farBlock).toHaveAttribute("aria-pressed", "true");
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("dragging the canvas background pans without selecting a block", async ({ page }) => {
  const { canvas, intake, position, fit } = await openWideFlow(page);
  await fit();
  const viewport = (await canvas.boundingBox())!;
  const x = viewport.x + viewport.width * .8;
  const y = viewport.y + viewport.height * .8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 180, y - 100, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(-168, 0);
  await expect(canvas.getByRole("button", { pressed: true })).toHaveCount(0);
});

test("starting a drag with the inspector open keeps the camera stable when the canvas widens", async ({ page }) => {
  const { canvas, intake, position, scale } = await openWideFlow(page, 1400);
  await page.getByRole("complementary", { name: "Running now" }).getByRole("button", { name: /Planning/ }).click();
  const inspector = page.getByRole("complementary", { name: "Planning" });
  await expect(inspector).toBeVisible();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect.poll(scale).toBeGreaterThan(.8);
  const zoom = await scale();
  const viewport = (await canvas.boundingBox())!;
  const before = await position(intake);
  const x = viewport.x + viewport.width * .8;
  const y = viewport.y + viewport.height * .8;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(inspector).toHaveCount(0);
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(viewport.width);
  await expect.poll(() => canvas.evaluate((svg: SVGSVGElement) => svg.viewBox.baseVal.width / svg.getBoundingClientRect().width)).toBeCloseTo(1 / zoom, 3);
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(before.left, 0);
  await expect.poll(async () => (await position(intake)).top).toBeCloseTo(before.top, 0);
  await page.mouse.move(x - 80, y - 45);
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(before.left - 80, 0);
  await expect.poll(async () => (await position(intake)).top).toBeCloseTo(before.top - 45, 0);
  await page.mouse.up();
});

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
          - group "Canvas navigation":
            - button "Pan left"
            - button "Pan up"
            - button "Pan down"
            - button "Pan right"
            - button "Zoom out"
            - button "Zoom in"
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
          - group "Canvas navigation":
            - button "Pan left"
            - button "Zoom in"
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

    test("the team modal names its shared stages, contains focus, and restores it on close", async ({ page }) => {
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
      const close = dialog.getByRole("button", { name: "Close" });
      const edit = dialog.getByRole("button", { name: /Edit in Teams/ });
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(close).toBeFocused();
      await capture(page, page.locator(".wf-modal-backdrop"), "team-modal", errors);
      await page.keyboard.press("Shift+Tab");
      await expect(edit).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await trigger.evaluate((button: HTMLButtonElement) => button.focus());
      await expect(close).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.click();
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });
  });
}
