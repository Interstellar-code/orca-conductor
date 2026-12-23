import { expect, test, type Locator, type Page } from "@playwright/test";
import { flowFixtures, longStageModel } from "../../dev/board-workstreams-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("a failed preset read is visible without hiding the flow and Retry clears the warning", async ({ page }) => {
  await openBoardPage(page, { tab: "workstreams", production: true, params: { failTeamPresets: "yes" } });
  const warning = page.getByRole("alert").filter({ hasText: "Could not load team presets: Preset storage unavailable." });
  const flow = page.getByRole("group", { name: "Workstream flow" });
  await expect(warning).toBeVisible();
  await expect(flow.getByRole("button", { name: /Build$/ })).toBeVisible();
  await warning.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(flow.getByRole("button", { name: /Build$/ })).toBeVisible();
});

for (const scenario of ["ws-block-skill-missing", "ws-block-skill-partial"] as const) {
  for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
    test(`${scenario} stage warning at ${width} ${theme}`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "workstreams", scenario, production: true, width, theme });
      const skill = scenario === "ws-block-skill-missing" ? "missing-stage-skill" : "impeccable";
      const canvas = page.getByRole("group", { name: "Workstream flow" });
      const tag = canvas.getByText(skill, { exact: true });
      await expect(tag).toHaveAttribute("title", scenario === "ws-block-skill-missing" ? "Not installed on this Mac" : "Not installed for some agents on this Mac");
      await expect(tag).toHaveClass(scenario === "ws-block-skill-missing" ? /wf-node-tag-missing/ : /wf-node-tag-partial/);
      await canvas.getByRole("button", { name: /Stage \d+ · Build/ }).click();
      const inspector = page.getByRole("complementary", { name: "Build", exact: true });
      const warning = `${skill} is not installed on this Mac for ${scenario === "ws-block-skill-missing" ? "Claude and Codex" : "Claude"}.`;
      await expect(inspector.getByText(warning, { exact: true })).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
      const ref = `f19-workstream-read-${scenario}-${theme}-${width}`;
      await expect(inspector).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
      await expectLook(page, inspector, `${ref}.png`);
      await expectNoSideScroll(page);
      expect(errors).toEqual([]);
    });
  }
}

for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`team setup and layout in view and draft at ${width}px ${theme}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await openBoardPage(page, { scenario: "edit-clean", tab: "workstreams", production: true, width, theme, params: { longStageModel: "yes" } });
    const canvas = page.getByRole("group", { name: "Workstream flow" });
    const build = canvas.getByRole("button", { name: /^(Stage 2 · )?Build$/ });
    const setup = build.locator(".wf-node-setup");
    const runtime = setup.locator(".wf-node-detail");
    const fullRuntime = `claude/${longStageModel}`;

    const checkLayout = async (hasProblem: boolean) => {
      await expect(build.getByText("1 item · working", { exact: true })).toBeVisible();
      await expect(build.locator(".wf-node-tags")).toContainText("codegraph");
      await expect(setup).toHaveAttribute("title", `${fullRuntime} · high · 1 role`);
      await expect(runtime).toHaveCSS("text-overflow", "ellipsis");
      expect(await runtime.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      await expect(build.locator(".wf-node-problem")).toHaveCount(hasProblem ? 1 : 0);
      const issues = await build.evaluate(node => {
        const card = node.getBoundingClientRect();
        const selectors = [
          ".wf-node-head", ".wf-node-team-name", ".wf-node-setup", ".wf-node-tags", ".wf-node-foot",
        ];
        const rect = (el: Element) => el.getBoundingClientRect();
        const rows = selectors.map(selector => node.querySelector(selector)!);
        return rows.flatMap((row, i) => {
          const box = rect(row);
          const parts = Array.from(row.children, rect);
          return [
            ...(box.top < card.top || box.bottom > card.bottom || box.left < card.left || box.right > card.right ? [`${selectors[i]} outside card`] : []),
            ...(i > 0 && rect(rows[i - 1]).bottom > box.top ? [`${selectors[i]} overlaps previous row`] : []),
            ...(parts.some((part, j) => part.left < card.left || part.right > card.right || (j > 0 && parts[j - 1].right > part.left)) ? [`${selectors[i]} has overlapping or clipped elements`] : []),
          ];
        });
      });
      expect(issues).toEqual([]);
      await expectNoSideScroll(page);
    };

    await checkLayout(false);
    await expect(build.locator(".wf-node-foot")).not.toContainText("reworks max");
    await expect(canvas.getByText("rework · up to 2 rounds", { exact: true })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /Stage 1 · Planning/ }).locator(".wf-node-foot")).toContainText("2 reworks max");
    await expectLook(page, build.locator(".wf-node"), `board-stage-setup-view-${theme}-${width}.png`);

    await page.getByRole("button", { name: "Edit flow" }).click();
    await expect(page.getByRole("complementary", { name: "Blocks" })).toBeVisible();
    await build.click();
    const inspector = page.getByRole("complementary", { name: "Build", exact: true });
    const team = inspector.getByRole("combobox", { name: "Team", exact: true });
    await expect(team.getByRole("option", { name: "plan-review" })).toBeAttached();
    await checkLayout(false);
    await inspector.getByRole("combobox", { name: "Done when", exact: true }).selectOption("command");
    await checkLayout(true);
    await expectLook(page, build.locator(".wf-node"), `board-stage-setup-edit-${theme}-${width}.png`);
    await team.selectOption("plan-review");
    await expect(setup).toHaveAttribute("title", "claude/sonnet · high · 1 role");
    expect(errors).toEqual([]);
  });
}

async function openWideFlow(page: Page, width = 800) {
  const errors = await openBoardPage(page, { tab: "workstreams", production: true, width });
  const canvas = page.getByRole("group", { name: "Workstream flow", exact: true });
  const intake = canvas.getByRole("button", { name: "Intake", exact: true });
  const farBlock = canvas.getByRole("button", { name: "Tests pass?", exact: true });
  const scale = () => canvas.locator(".react-flow__viewport").evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  const position = (block: Locator) => block.evaluate((node) => {
    const { left, right, top } = node.getBoundingClientRect();
    const viewport = node.closest(".wf-canvas")!.getBoundingClientRect();
    return { left: left - viewport.left, right: right - viewport.right, top: top - viewport.top };
  });
  // Fit shows the whole flow: every block sits inside the canvas, clear of the minimap.
  const fit = async () => {
    await expect.poll(async () => {
      const box = (await canvas.boundingBox())!;
      const map = (await canvas.locator(".react-flow__minimap").boundingBox())!;
      const blocks = await canvas.locator(".react-flow__node").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
      const inside = blocks.every(b => b.left >= box.x && b.right <= box.x + box.width && b.top >= box.y && b.bottom <= box.y + box.height);
      const clear = blocks.every(b => b.right <= map.x || b.bottom <= map.y);
      return blocks.length > 0 && inside && clear;
    }).toBe(true);
    expect(await scale()).toBeGreaterThanOrEqual(.3);
    expect(await scale()).toBeLessThanOrEqual(1);
  };
  return { canvas, intake, farBlock, scale, position, fit, errors };
}

for (const width of [800, 1400]) {
  test(`Fit shows the whole wide flow and the canvas controls still pan and zoom at ${width}px`, async ({ page }) => {
    const { canvas, intake, farBlock, scale, position, fit, errors } = await openWideFlow(page, width);
    await fit();
    const fitted = await scale();
    const controls = page.getByRole("group", { name: "Canvas navigation" });
    const zoomIn = controls.getByRole("button", { name: "Zoom in" });
    const zoomOut = controls.getByRole("button", { name: "Zoom out" });
    await farBlock.click();
    await expect(page.getByRole("complementary", { name: "Tests pass?" })).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await zoomOut.click();
    await expect.poll(scale).toBeLessThan(fitted);
    await zoomIn.focus();
    await page.keyboard.press("Enter");
    await expect.poll(scale).toBeCloseTo(fitted, 3);

    const panRight = controls.getByRole("button", { name: "Pan right" });
    for (let i = 0; i < 4; i++) await panRight.click();
    await expect.poll(async () => (await position(intake)).left).toBeLessThan(0);
    await expect(canvas.getByRole("button", { pressed: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Fit", exact: true }).click();
    await fit();
    expect(await scale()).toBeCloseTo(fitted, 3);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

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
  const x = viewport.x + viewport.width * .65;
  const y = viewport.y + viewport.height * .7;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 180, y - 100, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(-168, 0);
  await expect(canvas.getByRole("button", { pressed: true })).toHaveCount(0);
});

test("starting a drag dismisses the inspector without changing the camera", async ({ page }) => {
  const { canvas, intake, position, scale } = await openWideFlow(page, 1400);
  await page.getByRole("complementary", { name: "Running now" }).getByRole("button", { name: /Planning/ }).click();
  const inspector = page.getByRole("complementary", { name: "Planning" });
  await expect(inspector).toBeVisible();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect.poll(scale).toBeGreaterThan(.8);
  const zoom = await scale();
  const viewport = (await canvas.boundingBox())!;
  const before = await position(intake);
  const x = viewport.x + viewport.width * .65;
  const y = viewport.y + viewport.height * .7;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(inspector).toHaveCount(0);
  await expect.poll(scale).toBeCloseTo(zoom, 3);
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(before.left, 0);
  await expect.poll(async () => (await position(intake)).top).toBeCloseTo(before.top, 0);
  await page.mouse.move(x - 80, y - 45);
  await expect.poll(async () => (await position(intake)).left).toBeCloseTo(before.left - 80, 0);
  await expect.poll(async () => (await position(intake)).top).toBeCloseTo(before.top - 45, 0);
  await page.mouse.up();
});

test("saved Development and Support retain every position and link when editing is toggled", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "workstreams", production: true });
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  const tools = page.getByRole("group", { name: "Canvas navigation" });
  const viewport = canvas.locator(".react-flow__viewport");
  const nodes = canvas.locator(".react-flow__node");
  const edges = canvas.locator(".react-flow__edge");

  for (const { flow } of [flowFixtures.development, flowFixtures.support]) {
    await page.getByRole("navigation", { name: "Workstreams" }).getByRole("button", { name: flow.name }).click();
    await expect(nodes).toHaveCount(flow.blocks.length);
    await expect(edges).toHaveCount(flow.links.length);
    const graph = async () => ({
      nodes: await nodes.evaluateAll(rows => rows.map(row => {
        const { e: x, f: y } = new DOMMatrix(getComputedStyle(row).transform);
        return [row.getAttribute("data-id"), x, y];
      })),
      edges: await edges.evaluateAll(rows => rows.map(row => [row.getAttribute("data-id"), row.getAttribute("aria-label"),
        row.querySelector(".react-flow__edge-path")!.getAttribute("d")])),
      camera: await viewport.evaluate(el => getComputedStyle(el).transform),
      origin: await canvas.evaluate(el => [el.getBoundingClientRect().left, el.getBoundingClientRect().top + scrollY]),
    });
    const editableHandles = canvas.locator(".react-flow__handle.connectable:visible");
    await expect(editableHandles).toHaveCount(0);
    const intake = nodes.filter({ hasText: "Intake" }).first();
    const beforeDrag = await intake.evaluate(el => el.style.transform);
    await intake.dragTo(canvas, { targetPosition: { x: 100, y: 120 } });
    await intake.press("Delete");
    await expect(intake).toHaveCSS("transform", /matrix/);
    expect(await intake.evaluate(el => el.style.transform)).toBe(beforeDrag);
    await tools.getByRole("button", { name: "Zoom out" }).click();
    await tools.getByRole("button", { name: "Pan right" }).click();
    const saved = await graph();
    expect(saved.nodes).toEqual(flow.blocks.map(({ id, x, y }) => [id, x, y]));
    expect(saved.edges.map(([id, label]) => [id, label])).toEqual(flow.links.map(({ id, from, to }) => [
      id, `${flow.blocks.find(row => row.id === from)!.title} → ${flow.blocks.find(row => row.id === to)!.title}`,
    ]));
    const canvasElement = await canvas.elementHandle();
    await page.getByRole("button", { name: "Edit flow" }).click();
    await expect(page.getByRole("complementary", { name: "Blocks" })).toBeVisible();
    await expect(editableHandles.first()).toBeVisible();
    expect(await graph()).toEqual(saved);
    expect(await canvasElement!.evaluate(el => el.isConnected)).toBe(true);
    await expect(canvas.locator(".react-flow__minimap")).toHaveCount(1);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(editableHandles).toHaveCount(0);
    expect(await graph()).toEqual(saved);
  }

  const writes = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input?: { action?: string } }[] })
    .__boardRequests.filter(({ name, input }) => name === "api.workstreamDraft" ? input?.action !== "read"
      : /api\.(save|delete|install|workstreamReview)/.test(name)));
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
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
            - button "Fit"
            - button "Zoom out"
            - button "Zoom in"
          - group "Workstream flow":
            - application:
              - button "Stage 1 · Planning"
              - button "Plan approval"
              - img "Workstream minimap"
      `);
      await expect(canvas.getByRole("button", { name: "Stage 1 · Planning" })).toHaveAccessibleDescription(/1 item · working/);
      await expect(canvas.getByRole("button", { name: "Plan approval" })).toHaveAccessibleDescription(/1 item · needs you/);
      await expect(canvas.getByRole("button", { name: "Stage 1 · Planning" }).locator(".wf-node-shape")).toHaveCSS("animation-name", "none");
      await expect(canvas.locator(".wf-edge-motion").first()).toBeHidden();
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
            - application:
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
          - term: Team
          - definition: plan-review
          - term: Done when
          - definition: Team lead decides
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

test("the view-mode panel is plain text and open run opens the run", async ({ page }) => {
  // The fake host's Runs list has no row for the flow fixture's run, so add one: the click must select exactly it.
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = async (name: string, input: unknown) => {
        const result = await request(name, input);
        return name === "api.boardRuns"
          ? [...result as object[], { ...(result as object[])[1], id: "run-plan", title: "Planning run from the flow" }]
          : result;
      };
    } });
  });
  await openBoardPage(page, { tab: "workstreams", production: true });
  const board = page.getByRole("region", { name: "Workstreams", exact: true });
  const nodes = board.getByRole("group", { name: "Workstream flow" }).getByRole("application").getByRole("button");
  const panel = board.locator(".wf-panel");
  await expect(nodes.first()).toBeVisible();
  for (const node of await nodes.all()) {
    await node.press("Enter");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("textbox")).toHaveCount(0);
  }
  await board.getByRole("complementary", { name: "Running now" }).getByRole("button", { name: /Planning/ }).click();
  await expect(panel.getByRole("definition").first()).toHaveText("plan-review");
  const link = panel.getByRole("button", { name: "open run →" });
  await expect(link).toHaveClass(/inline-link/);
  await link.click();
  await expect(page.getByRole("button", { name: /Planning run from the flow/ })).toHaveAttribute("aria-current", "true");});
