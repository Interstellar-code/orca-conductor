import { expect, test, type Page } from "@playwright/test";
import { editDigest, editFixture, type WorkstreamEditScenario } from "../../dev/board-workstream-edit-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

function requests(page: Page) {
  return page.evaluate(() => (window as Window & { __editRequests?: { name: string }[] }).__editRequests
    ?.filter(request => request.name !== "api.workstreamEditContext"));
}

async function openDraft(page: Page, scenario: WorkstreamEditScenario = "edit-clean", width = 1100, production = false) {
  const errors = await openBoardPage(page, { tab: "workstreams", scenario, width, production });
  const edit = page.getByRole("button", { name: "Edit local draft" });
  await edit.click();
  return { errors, edit, canvas: page.getByRole("group", { name: "Workstream draft canvas" }) };
}

for (const width of BOARD_WIDTHS) {
  test(`draft palette does not change the saved workstream at ${width}px`, async ({ page }, info) => {
    const { canvas, edit, errors } = await openDraft(page, "edit-clean", width);
    await expect(page.getByText("Draft only. Changes here cannot be saved.")).toBeVisible();
    const palette = page.getByRole("complementary", { name: "Blocks" });
    await palette.getByRole("button", { name: /Team stage/ }).click();
    await expect(canvas.getByLabel("New stage", { exact: true })).toBeVisible();
    await palette.getByRole("button", { name: /Approval gate/ }).dragTo(canvas, { targetPosition: { x: 90, y: 80 } });
    await expect(canvas.getByLabel("Approval", { exact: true })).toBeVisible();
    await expect(page.getByText("Unsaved changes", { exact: false })).toBeVisible();
    await expectNoSideScroll(page);
    if (width === 1100) await info.attach("draft-palette", { body: await page.screenshot(), contentType: "image/png" });

    const name = page.getByRole("textbox", { name: "Workstream name" });
    await name.fill("Different draft name");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    const confirmation = page.getByRole("group", { name: /Discard your changes/ });
    await confirmation.getByRole("button", { name: "Keep editing" }).click();
    await expect(name).toHaveValue("Different draft name");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await confirmation.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(edit).toBeFocused();
    await expect(page.getByRole("navigation", { name: "Workstreams" }).getByText("Development")).toBeVisible();
    await edit.click();
    await expect(name).toHaveValue("Development");
    await expect(canvas.getByLabel("New stage", { exact: true })).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("an open inspector does not shift the viewport during a drag, and Delete does not remove a block", async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-clean", 800);
  const intake = canvas.getByLabel("Intake", { exact: true });
  await intake.click();
  await expect(page.getByRole("complementary", { name: "Intake" })).toBeVisible();
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  const viewport = canvas.locator(".react-flow__viewport");
  const transform = await viewport.evaluate(el => getComputedStyle(el).transform);
  const point = (await intake.boundingBox())!;
  await page.mouse.move(point.x + 30, point.y + 20);
  await page.mouse.down();
  await page.mouse.move(point.x + 70, point.y + 44, { steps: 6 });
  await page.mouse.up();
  // React Flow consumes the first movement exceeding its drag threshold.
  await expect.poll(async () => Math.abs((await intake.boundingBox())!.x - point.x - 40)).toBeLessThan(8);
  expect(await viewport.evaluate(el => getComputedStyle(el).transform)).toBe(transform);
  await intake.focus();
  await page.keyboard.press("Delete");
  await expect(page.getByText("Use Remove block in the block's panel to remove a block.")).toBeVisible();
  await expect(intake).toBeVisible();
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`replacing a branch keeps one link, and deleting the selected link leaves both blocks intact at ${width}px`, async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-link-replace", width);
  const intake = canvas.getByLabel("Intake", { exact: true });
  await intake.click();
  const leadsTo = page.getByRole("complementary", { name: "Intake" }).getByRole("combobox", { name: "Leads to" });
  const original = await leadsTo.inputValue();
  const replacement = await leadsTo.locator("optgroup[label=Development] option").evaluateAll((options, from) =>
    (options as HTMLOptionElement[]).find(option => option.value !== from)!.value, original);
  const output = canvas.locator(".react-flow__edge[data-id]");
  const previousEdge = canvas.locator('.react-flow__edge[aria-label^="Intake →"]');
  const edgeId = await previousEdge.getAttribute("data-id");
  const edge = output.and(canvas.locator(`[data-id="${edgeId}"]`));
  const edgeCount = await output.count();
  await leadsTo.selectOption(replacement);
  const target = await leadsTo.locator(`option[value="${replacement}"]`).textContent();
  await expect(edge).toHaveAttribute("aria-label", `Intake → ${target}`);
  await expect(output).toHaveCount(edgeCount);
  const inspector = page.getByRole("complementary", { name: "Intake" });
  await expect(inspector).toMatchAriaSnapshot(`- complementary "Intake":\n  - combobox "Leads to"`);
  await expectNoSideScroll(page);
  await expectLook(page, inspector, `board-workstreams-edit-link-replace-${width}.png`);
  await edge.focus();
  await expect(edge).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(edge).toHaveClass(/\bselected\b/);
  await expect(edge).toBeFocused();
  await page.keyboard.press("Backspace");
  await expect(edge).toHaveCount(0);
  await expect(output).toHaveCount(edgeCount - 1);
  await expect(intake).toBeVisible();
  await expect(canvas.getByLabel(target!, { exact: true })).toBeAttached();
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`a handle cannot connect a block to itself or target Intake at ${width}px`, async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-link-refused", width);
  const intake = canvas.getByLabel("Intake", { exact: true });
  await intake.click();
  const pick = page.getByRole("complementary", { name: "Intake" }).getByRole("combobox", { name: "Leads to" });
  const original = await pick.inputValue();
  for (const [label, warning] of [
    ["Intake", "A block cannot link to itself."],
    ["Planning", "A link cannot lead to Intake."],
  ]) {
    const target = (await intake.locator('[data-handleid="in"]').boundingBox())!;
    const source = (await canvas.getByLabel(label, { exact: true }).locator('[data-handleid="out"]').boundingBox())!;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByText(warning)).toBeVisible();
    await expect(pick).toHaveValue(original);
  }
  const header = page.locator(".wf-edit-header");
  await expect(header).toMatchAriaSnapshot(`- status: No changes yet`);
  await expectNoSideScroll(page);
  await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-link-refused-${width}.png`);
  expect(await requests(page)).toEqual([]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`the production Board previews deletion without stopping runs at ${width}px`, async ({ page }) => {
  const { errors } = await openDraft(page, "edit-delete-confirm", width, true);
  const trigger = page.getByRole("button", { name: "Preview delete impact" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Preview delete impact" });
  await expect(dialog.getByText("#49 QA request 49 · was in QA · taken over; returns to the Inbox")).toBeVisible();
  await expect(dialog.getByText("Worktrees and runs are kept. Running teams are not stopped.")).toBeVisible();
  await expect(dialog.getByText("Routing rules bug-label still point here; change them in Settings › Intake.")).toBeVisible();
  await expect(dialog.getByText("A link in Support › Triage points here and will show a problem.")).toBeVisible();
  await expect(dialog.getByRole("button")).toHaveCount(1);
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Preview delete impact":
      - paragraph: Worktrees and runs are kept. Running teams are not stopped.
      - button "Close"
  `);
  await expectNoSideScroll(page);
  await expectLook(page, dialog, `board-workstreams-edit-delete-confirm-${width}.png`);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await requests(page))
    .toEqual([{ name: "api.workstreamImpact", input: { projectId: "web", baseDigest: "a".repeat(64), op: { kind: "delete", id: "development" } } }]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`save impact previews taken-over items against the exact draft and digest at ${width}px`, async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-save-impact", width, true);
  await page.getByRole("textbox", { name: "Workstream name" }).fill("Development preview");
  await canvas.getByLabel("Tests pass?", { exact: true }).click();
  await page.getByRole("combobox", { name: "Yes (yes) leads to" }).selectOption("rgate");
  await canvas.getByLabel("Release gate", { exact: true }).click();
  await page.getByRole("combobox", { name: "Changes go back to" }).selectOption("build");
  await canvas.getByLabel("QA", { exact: true }).click();
  await page.getByRole("button", { name: "Remove block", exact: true }).click();
  await page.getByRole("group", { name: "Remove block" }).getByRole("button", { name: "Remove block" }).click();
  await canvas.getByLabel("Build", { exact: true }).press("Enter");
  await page.getByRole("textbox", { name: "Stage name" }).fill("Build review");
  await page.getByRole("button", { name: "Preview save impact" }).click();
  const dialog = page.getByRole("dialog", { name: "Preview save impact" });
  await expect(dialog.getByText("Saving Development preview moves 2 items to the Inbox")).toBeVisible();
  await expect(dialog.getByText("#49 QA request 49 · was in QA · taken over; returns to the Inbox")).toBeVisible();
  await expect(dialog.getByText("#53 Build feature · was in Build · its block changed; it stays where it is")).toBeVisible();
  await expect(dialog.getByText("Worktrees and runs are kept. Running teams are not stopped.")).toBeVisible();
  await expect(dialog).toMatchAriaSnapshot(`
    - dialog "Preview save impact":
      - paragraph: Saving Development preview moves 2 items to the Inbox
      - button "Close"
  `);
  await expectNoSideScroll(page);
  await expectLook(page, dialog, `board-workstreams-edit-save-impact-${width}.png`);
  expect(await requests(page)).toEqual([
    { name: "api.workstreamImpact", input: { projectId: "web", baseDigest: "a".repeat(64),
      op: { kind: "save", id: "development", flow: expect.objectContaining({ name: "Development preview" }) } } },
  ]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`the palette respects the block cap at ${width}px`, async ({ page }) => {
  const { errors } = await openDraft(page, "edit-palette-full", width);
  const palette = page.getByRole("complementary", { name: "Blocks" });
  await expect(palette.getByText("A workstream holds at most 60 blocks.")).toBeVisible();
  for (const button of await palette.getByRole("button").all()) await expect(button).toBeDisabled();
  await expect(palette).toMatchAriaSnapshot(`- complementary "Blocks":\n  - button /Team stage/ [disabled]`);
  await expectNoSideScroll(page);
  await expectLook(page, palette, `board-workstreams-edit-palette-full-${width}.png`);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) {
  test(`new draft is local and derives a file from its name at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-new", width, production: true });
    await page.getByRole("button", { name: "New workstream" }).click();
    const name = page.getByRole("textbox", { name: "Workstream name" });
    await name.fill("Customer Support");
    const header = page.locator(".wf-edit-header");
    await expect(header.getByText("File: .conductor/workstreams/customer-support.flow.json")).toBeVisible();
    await expect(header).toMatchAriaSnapshot(`
      - textbox "Workstream name": Customer Support
      - status: ● New, not saved yet
      - button "Preview save impact"
    `);
    await expectNoSideScroll(page);
    await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-new-${width}.png`);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await page.getByRole("group", { name: /Discard your changes/ }).getByRole("button", { name: "Discard" }).click();
    await expect(name).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`cloning copies unsaved edits without touching the original at ${width}px`, async ({ page }) => {
    const { errors } = await openDraft(page, "edit-clone", width, true);
    const name = page.getByRole("textbox", { name: "Workstream name" });
    await name.fill("Changed draft");
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    await page.getByRole("group", { name: "Clone", exact: true }).getByRole("button", { name: "Clone", exact: true }).click();
    const header = page.locator(".wf-edit-header");
    await expect(header.getByText("File: .conductor/workstreams/development-copy.flow.json")).toBeVisible();
    await expect(header).toMatchAriaSnapshot(`
      - textbox "Workstream name": Changed draft copy
      - status: ● New, not saved yet
      - button "Preview save impact"
    `);
    await expectNoSideScroll(page);
    await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-clone-${width}.png`);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await page.getByRole("group", { name: /Discard your changes/ }).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("navigation", { name: "Workstreams" }).getByRole("button", { name: "Development" })).toBeVisible();
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

const inspectors = [
  ["edit-team-panel", "Planning", "Stage name", "textbox"],
  ["edit-decision-panel", "Plan check", "Decided by", "combobox"],
  ["edit-command-check", "Tests pass?", "Mode", "combobox"],
  ["edit-command-run", "Tests pass?", "If it fails", "combobox"],
  ["edit-gate-panel", "Plan approval", "Escalate after", "combobox"],
  ["edit-gate-other", "Plan approval", "Hours", "spinbutton"],
  ["edit-start-panel", "Intake", "Where items come from", "textbox"],
  ["edit-start-panel-no-link", "Intake", "Where items come from", "textbox"],
  ["edit-end-panel", "Shipped", "Detail", "textbox"],
] as const;

for (const width of BOARD_WIDTHS) {
  for (const [scenario, block, name, role] of inspectors) {
    test(`${scenario} exposes ${name} at ${width}px`, async ({ page }) => {
      const { canvas, errors } = await openDraft(page, scenario, width);
      const node = canvas.getByLabel(block, { exact: true });
      await node.focus();
      await node.press("Enter");
      const inspector = page.getByRole("complementary", { name: block, exact: true });
      const heading = inspector.getByRole("heading", { name: block, exact: true });
      await expect(heading).toBeVisible();
      const field = inspector.getByRole(role, { name, exact: true });
      await expect(field).toBeVisible();
      await expect(inspector).toMatchAriaSnapshot(`
        - complementary "${block}":
          - heading "${block}"
          - ${role} "${name}"
      `);
      if (scenario === "edit-team-panel") {
        await expect(inspector.getByRole("combobox", { name: "Done when" })).toHaveValue("checks-then-jev");
        await expect(inspector.locator('option[value="checks-then-jev"]')).toHaveText("Team lead decides");
        await expect(inspector.locator('optgroup[label="Development"]')).toHaveCount(1);
      }
      if (scenario === "edit-start-panel-no-link") await expect(inspector.getByRole("button", { name: /Settings › Intake/ })).toHaveCount(0);
      if (scenario === "edit-start-panel") await expect(inspector.getByRole("button", { name: /Settings › Intake/ })).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/Jev|Remind you after|Manage in Settings/);
      await expectNoSideScroll(page);
      await expectLook(page, inspector, `board-workstreams-${scenario}-${width}.png`);
      expect(errors).toEqual([]);
    });
  }
}

test("changing a decision to Team lead clears the point in the serialized draft", async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-decision-panel");
  const node = canvas.getByLabel("Plan check", { exact: true });
  await node.focus();
  await node.press("Enter");
  await page.getByRole("combobox", { name: "Decided by" }).selectOption("lead");
  await expect(page.getByRole("combobox", { name: "Decision point" })).toHaveCount(0);
  await page.getByRole("button", { name: "Preview save impact" }).click();
  await expect(page.getByText("No items are affected.")).toBeVisible();
  expect(await requests(page)).toEqual([expect.objectContaining({ name: "api.workstreamImpact", input: expect.objectContaining({
    op: expect.objectContaining({ flow: expect.objectContaining({ blocks: expect.arrayContaining([expect.objectContaining({ id: "pcheck", by: "lead" })]) }) }),
  }) })]);
  const block = await page.evaluate(() => {
    const store = window as Window & { __editRequests?: { input?: { op?: { flow?: { blocks: { id: string }[] } } } }[] };
    return store.__editRequests?.at(-1)?.input?.op?.flow?.blocks.find(row => row.id === "pcheck");
  });
  expect(block).toBeDefined();
  expect(block).not.toHaveProperty("point");
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`preview with validation problems focuses a block and sends no request at ${width}px`, async ({ page }) => {
  const { canvas, errors } = await openDraft(page, "edit-problems", width);
  await page.getByRole("textbox", { name: "Workstream name" }).fill("Changed");
  await page.getByRole("button", { name: "Preview save impact" }).click();
  await page.getByRole("button", { name: "Planning: pick a team", exact: true }).click();
  await expect(canvas.getByLabel("Planning", { exact: true })).toBeFocused();
  const inspector = page.getByRole("complementary", { name: "Planning", exact: true });
  await expect(inspector).toMatchAriaSnapshot(`- complementary "Planning":\n  - combobox "Team"`);
  await expectNoSideScroll(page);
  await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-problems-${width}.png`);
  expect(await requests(page)).toEqual([]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) test(`workflow escalation opens the draft, its problems, and the back route at ${width}px`, async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "approvals", scenario: "edit-from-escalation", width, production: true });
  await page.getByRole("button", { name: "Open in Workstreams" }).click();
  await expect(page.getByRole("button", { name: "Planning: pick a team", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Workstream draft canvas" }).getByLabel("Planning", { exact: true })).toBeFocused();
  await expect(page.getByText("Back to Approvals", { exact: false })).toBeVisible();
  await expect(page.locator(".wf-edit-header")).toMatchAriaSnapshot(`- region "1 problem":\n  - list:\n    - listitem:\n      - button /Planning.*pick a team/`);
  await expectNoSideScroll(page);
  await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-from-escalation-${width}.png`);
  expect(await requests(page)).toEqual([]);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) {
  for (const scenario of ["edit-cross-link", "edit-cross-missing"] as const) {
    test(`${scenario} marks the cross-workstream target at ${width}px`, async ({ page }) => {
      const { canvas, errors } = await openDraft(page, scenario, width);
      const label = scenario === "edit-cross-missing" ? "→ Support › missing (missing)" : "→ Support › Triage";
      await expect(canvas.getByLabel(label, { exact: true })).toBeVisible();
      await canvas.getByLabel("Intake", { exact: true }).press("Enter");
      const inspector = page.getByRole("complementary", { name: "Intake" });
      await expect(inspector.getByRole("combobox", { name: "Leads to" })).toHaveValue(scenario === "edit-cross-missing" ? "support/missing" : "support/tri");
      await expect(inspector).toMatchAriaSnapshot(`- complementary "Intake":\n  - combobox "Leads to"`);
      await expectNoSideScroll(page);
      await expectLook(page, page.locator(".wf-host"), `board-workstreams-${scenario}-${width}.png`);
      expect(await requests(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  for (const scenario of ["edit-view", "edit-damaged", "edit-not-local"] as const) {
    test(`${scenario} leaves the saved workstream read-only at ${width}px`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "workstreams", scenario, width, production: true });
      const workstreams = page.locator(".wf-host");
      if (scenario === "edit-view") {
        await expect(workstreams.getByRole("button", { name: "Edit local draft" })).toBeVisible();
        await expect(workstreams).toMatchAriaSnapshot(`- navigation "Workstreams":\n  - button "Development" [pressed]`);
      } else {
        if (scenario === "edit-damaged") {
          await workstreams.getByRole("button", { name: "⚠ development" }).click();
          await expect(workstreams.getByRole("alert")).toContainText("invalid_json: This workstream contains invalid JSON.");
        } else {
          await expect(workstreams.getByRole("alert")).toContainText("Workstreams can only be edited in a local project.");
        }
        await expect(workstreams.getByRole("button", { name: "Edit local draft" })).toHaveCount(0);
        await expect(workstreams).toMatchAriaSnapshot(`- alert`);
      }
      await expect(page.getByRole("textbox", { name: "Workstream name" })).toHaveCount(0);
      await expectNoSideScroll(page);
      await expectLook(page, workstreams, `board-workstreams-${scenario}-${width}.png`);
      expect(await requests(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  for (const scenario of ["edit-clean", "edit-dirty", "edit-delete-refused-dirty", "edit-discard-confirm"] as const) {
    test(`${scenario} keeps draft changes local at ${width}px`, async ({ page }) => {
      const { edit, errors } = await openDraft(page, scenario, width, true);
      const header = page.locator(".wf-edit-header");
      const name = header.getByRole("textbox", { name: "Workstream name" });
      const deleting = header.getByRole("button", { name: "Preview delete impact" });
      await expect(deleting).toBeVisible();
      if (scenario === "edit-clean") {
        await expect(header).toMatchAriaSnapshot(`- textbox "Workstream name": Development\n- status: No changes yet\n- button "Preview delete impact"`);
      } else {
        await name.fill("Development draft");
        await expect(deleting).toHaveCount(0);
        await expect(header).toMatchAriaSnapshot(`- textbox "Workstream name": Development draft\n- status: ● Unsaved changes\n- button "Preview save impact"`);
      }
      if (scenario === "edit-discard-confirm") {
        await header.getByRole("button", { name: "Discard", exact: true }).click();
        const confirmation = header.getByRole("group", { name: "Discard your changes to Development?" });
        await expect(confirmation).toMatchAriaSnapshot(`- group "Discard your changes to Development?":\n  - button "Keep editing"\n  - button "Discard"`);
        await expectNoSideScroll(page);
        await expectLook(page, header, `board-workstreams-${scenario}-${width}.png`);
        await confirmation.getByRole("button", { name: "Keep editing" }).click();
        await expect(name).toHaveValue("Development draft");
        await header.getByRole("button", { name: "Discard", exact: true }).click();
        await confirmation.getByRole("button", { name: "Discard", exact: true }).click();
        await expect(edit).toBeFocused();
      } else {
        await expectNoSideScroll(page);
        await expectLook(page, page.locator(".wf-host"), `board-workstreams-${scenario}-${width}.png`);
      }
      expect(await requests(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  for (const scenario of ["edit-rename", "edit-name-taken", "edit-save-stale"] as const) {
    test(`${scenario} previews the exact draft or refuses it without a write at ${width}px`, async ({ page }) => {
      const { errors } = await openDraft(page, scenario, width, true);
      const name = page.getByRole("textbox", { name: "Workstream name" });
      const nextName = scenario === "edit-name-taken" ? "Support" : "Renamed Development";
      await name.fill(nextName);
      await page.getByRole("button", { name: "Preview save impact" }).click();
      const dialog = page.getByRole("dialog", { name: "Preview save impact" });
      if (scenario === "edit-name-taken") {
        await expect(page.getByText("Another workstream already uses this name.")).toBeVisible();
        await expect(page.locator(".wf-edit-header")).toMatchAriaSnapshot(`- region "1 problem":\n  - list:\n    - listitem: Another workstream already uses this name.`);
        await expect(dialog).toHaveCount(0);
      } else {
        if (scenario === "edit-save-stale") {
          await expect(dialog.getByRole("alert")).toHaveText("The saved workstream changed. Reopen the draft to check its impact.");
          await expect(dialog).toMatchAriaSnapshot(`- dialog "Preview save impact":\n  - alert: The saved workstream changed. Reopen the draft to check its impact.\n  - button "Close"`);
        } else {
          await expect(dialog.getByText("No items are affected.")).toBeVisible();
          await expect(dialog).toMatchAriaSnapshot(`- dialog "Preview save impact":\n  - paragraph: No items are affected.\n  - button "Close"`);
        }
        await expect(dialog.getByRole("button")).toHaveCount(1);
      }
      await expectNoSideScroll(page);
      await expectLook(page, scenario === "edit-name-taken" ? page.locator(".wf-host") : dialog, `board-workstreams-${scenario}-${width}.png`);
      if (scenario !== "edit-name-taken") await dialog.getByRole("button", { name: "Close" }).click();
      await expect(name).toHaveValue(nextName);
      expect(await requests(page)).toEqual(scenario === "edit-name-taken" ? [] : [{
        name: "api.workstreamImpact",
        input: { projectId: "web", baseDigest: editDigest,
          op: { kind: "save", id: "development", flow: { ...editFixture(scenario), name: nextName } } },
      }]);
      expect(errors).toEqual([]);
    });
  }

  test(`fixing a draft problem clears the list without a write at ${width}px`, async ({ page }) => {
    const { errors } = await openDraft(page, "edit-problems-clear", width);
    await page.getByRole("button", { name: "1 problem", exact: true }).click();
    await page.getByRole("button", { name: "Planning: pick a team", exact: true }).click();
    await page.getByRole("combobox", { name: "Team", exact: true }).selectOption("plan-review");
    await expect(page.getByText("No problems left. Save again.")).toBeVisible();
    await expect(page.locator(".wf-edit-header")).toMatchAriaSnapshot(`- region "0 problems":\n  - paragraph: No problems left. Save again.`);
    await expectNoSideScroll(page);
    await expectLook(page, page.locator(".wf-host"), `board-workstreams-edit-problems-clear-${width}.png`);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`removing a stage lists its live items and only edits the draft at ${width}px`, async ({ page }) => {
    const { canvas, errors } = await openDraft(page, "edit-remove-block", width);
    const qa = canvas.getByLabel("QA", { exact: true });
    await qa.press("Enter");
    const inspector = page.getByRole("complementary", { name: "QA" });
    await inspector.getByRole("button", { name: "Remove block", exact: true }).click();
    const confirm = inspector.getByRole("group", { name: "Remove block" });
    await expect(confirm.getByText("Remove QA? It holds 2 items (#46, #49); they go back to the Inbox when you save. Its links go too.")).toBeVisible();
    await expect(confirm).toMatchAriaSnapshot(`- group "Remove block":\n  - button "Keep editing"\n  - button "Remove block"`);
    await expectNoSideScroll(page);
    await expectLook(page, inspector, `board-workstreams-edit-remove-block-${width}.png`);
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(qa).toBeVisible();
    await inspector.getByRole("button", { name: "Remove block", exact: true }).click();
    await confirm.getByRole("button", { name: "Remove block", exact: true }).click();
    await expect(qa).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`the Board leave guard preserves or discards unsaved work at ${width}px`, async ({ page }) => {
    const { errors } = await openDraft(page, "edit-leave-guard", width, true);
    const name = page.getByRole("textbox", { name: "Workstream name" });
    await name.fill("Leave guard draft");
    const inbox = page.getByRole("button", { name: "Inbox", exact: true });
    await inbox.click();
    const dialog = page.getByRole("dialog", { name: "Discard your changes to Development?" });
    await expect(dialog).toMatchAriaSnapshot(`- dialog "Discard your changes to Development?":\n  - paragraph: Discard your changes to Development?\n  - button "Keep editing"\n  - button "Discard"`);
    await expectNoSideScroll(page);
    await expectLook(page, dialog, `board-workstreams-edit-leave-guard-${width}.png`);
    await dialog.getByRole("button", { name: "Keep editing" }).click();
    await expect(name).toHaveValue("Leave guard draft");
    await inbox.click();
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Workstream name" })).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`a long block title remains editable without page overflow at ${width}px`, async ({ page }) => {
    const { canvas, errors } = await openDraft(page, "edit-long-text", width);
    const title = "Very long stage name ".repeat(4).slice(0, 80);
    await canvas.getByLabel(title, { exact: true }).press("Enter");
    const inspector = page.getByRole("complementary", { name: title, exact: true });
    const field = inspector.getByRole("textbox", { name: "Stage name" });
    await expect(field).toHaveValue(title);
    await expect(inspector).toMatchAriaSnapshot(`- complementary /^Very long stage name/:\n  - textbox "Stage name"`);
    await expectNoSideScroll(page);
    await expectLook(page, inspector, `board-workstreams-edit-long-text-${width}.png`);
    expect(await requests(page)).toEqual([]);
    expect(errors).toEqual([]);
  });
}
