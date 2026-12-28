import { expect, test, type Locator, type Page } from "@playwright/test";
import { multiline } from "../../dev/board-commands-fixtures";
import { settingsProposal } from "../../src/shared/settings-review";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";
import { readFile } from "node:fs/promises";
import { setupCommands } from "./settings-review-setup";

type Request = { name: string; input: unknown };
const editor = (page: Page) => page.getByRole("complementary", { name: "Command editor" });
const panel = (page: Page) => page.getByRole("region", { name: "Commands", exact: true });
const save = (page: Page) => editor(page).getByRole("button", { name: "Save", exact: true });
const run = (page: Page) => editor(page).getByRole("button", { name: "▷ Run now" });
const remove = (page: Page) => editor(page).getByRole("button", { name: "Remove", exact: true });
const name = (page: Page) => editor(page).getByRole("textbox", { name: "Name", exact: true });
const line = (page: Page) => editor(page).getByRole("textbox", { name: "Command", exact: true });
const requests = (page: Page): Promise<Request[]> => page.evaluate(() => {
  // The fixture installs this in-process request recorder.
  const fixture = window as unknown as { __commandRequests: Request[] };
  return fixture.__commandRequests;
});
const commandHost = (page: Page, action: "damage" | "recover" | "answerSave" | "answerRun" | "finish", arg?: string | boolean) => page.evaluate(({ action, arg }) => {
  // The fixture installs these test-only controls.
  const fixture = window as unknown as { __commands: Record<string, (arg?: string | boolean) => void> };
  fixture.__commands[action](arg);
}, { action, arg });
async function open(page: Page, scenario: "commands" | `commands-${string}`, width = 1400, theme: "dark" | "light" = "dark") {
  return openBoardPage(page, { scenario, width, theme });
}
async function clean(page: Page, errors: string[]) {
  const calls = await requests(page);
  for (const call of calls) {
    if (call.name === "api.settingsReview") expect(settingsProposal.safeParse(call.input).success, JSON.stringify(call)).toBe(true);
    if (call.name === "api.requestCommandRun") {
      expect(call.input).toEqual({ projectId: "web", id: "unit", revision: expect.any(String) });
    }
  }
  expect(errors).toEqual([]);
}
async function capture(page: Page, target: Locator, key: string, width: number, theme: string) {
  await expectNoSideScroll(page);
  // Accessible structure does not vary by theme or viewport; one baseline per state.
  await expect(target).toMatchAriaSnapshot({ name: `f20-commands-${key}.aria.yml` });
  await expectLook(page, target, `f20-commands-${key}-${width}-${theme}.png`);
}

test("judge-only edits disclose output reading and preserve file mode through sidebar review", async ({ page, context }) => {
  test.setTimeout(90_000);
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar, { live: true, fileRuntime: true });
  try {
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Commands" }).click();
    await page.getByRole("button", { name: /^File check Terminal/ }).click();
    const select = editor(page).getByRole("combobox", { name: "Pass or fail by" });
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    let previous = "The result file decides";
    for (const [value, expected] of [["jev", "Jev reads the output"], ["exit-then-jev", "Exit code, then Jev"], ["exit", "The result file decides"]]) {
      const before = await readFile(env.host.file, "utf8");
      await select.selectOption(value);
      await save(page).click();
      await expect(card).toContainText(`${previous}→ ${expected}`);
      await expect(card).toContainText("Script writes a result fileYes→ Yes");
      expect(await readFile(env.host.file, "utf8")).toEqual(before);
      await card.getByRole("button", { name: "Confirm save" }).click();
      await expect(card).toHaveCount(0);
      await expect(select).toBeEnabled();
      await expect(select).toHaveValue(value);
      await expect(page.getByRole("button", { name: /^File check Terminal/ })).toContainText(expected);
      const saved = JSON.parse(await readFile(env.host.file, "utf8")).commands.find((row: { id: string }) => row.id === "file-check");
      expect(saved).toMatchObject({ resultFile: true });
      expect(saved.judge).toBe(value === "exit" ? undefined : value);
      previous = expected;
    }
    expect(env.host.terminal).toEqual([]);
    expect([...env.errors, ...env.sidebarErrors]).toEqual([]);
  } finally { await env.close(); }
});

const cases = [
  ["commands", "list"], ["commands-loading", "loading"], ["commands-empty", "empty"],
  ["commands-error", "error"], ["commands-open", "open"], ["commands-new", "new"],
  ["commands-multiline", "multiline"], ["commands-running", "running"],
  ["commands-run-passed", "passed"], ["commands-run-failed", "failed"], ["commands-run-timeout", "timeout"],
  ["commands-never-run", "never"], ["commands-host-error", "host-error"], ["commands-unclear", "unclear"],
  ["commands-cancelled", "cancelled"], ["commands-interrupted", "interrupted"], ["commands-guarded", "guarded"],
  ["commands-unreadable-flow", "unreadable"], ["commands-used-remove-disabled", "used"], ["commands-result-file", "result-file"],
  ["commands-file-runtime-unavailable", "file-unavailable"], ["commands-jev-off", "jev-off"],
  ["commands-jev-on", "jev-on"], ["commands-long-text", "long"],
  ["commands-disabled-untrusted", "untrusted"], ["commands-development", "development"], ["commands-unknown", "unknown"],
] as const;

for (const [scenario, key] of cases) for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`${scenario} ${width} ${theme}`, async ({ page }) => {
    const errors = await open(page, scenario, width, theme);
    if (scenario === "commands-loading") await expect(page.getByRole("status").filter({ hasText: "Loading commands…" })).toBeVisible();
    else if (scenario === "commands-error") await expect(page.getByRole("alert").filter({ hasText: "Could not read the commands." })).toBeVisible();
    else {
      const view = panel(page);
      await expect(view.getByRole("heading", { name: "Commands", exact: true })).toBeVisible();
      await expect(view).toContainText("Import from Orca quick commands: not available yet.");
      if (scenario === "commands-empty") await expect(view).toContainText("No commands yet.");
      else {
        await expect(view.getByRole("button", { name: /Unit tests|Run the integration suite/ })).toBeVisible();
        if (scenario !== "commands") {
          await expect(editor(page)).toBeVisible();
          await expect(editor(page)).toContainText("Pass or fail by");
          const judge = editor(page).getByRole("combobox", { name: "Pass or fail by" });
          await expect(judge).toBeDisabled();
          await expect(judge.locator("option")).toHaveText(["Exit code"]);
          await expect(editor(page)).toContainText(scenario === "commands-result-file" || scenario === "commands-file-runtime-unavailable" ? "The result file decides" : "Exit code decides");
          await expect(save(page)).toBeDisabled();
        }
      }
      const outcomes: Record<string, string> = {
        "commands-running": "running…", "commands-run-passed": "passed · exit 0 · 9s",
        "commands-run-failed": "failed · exit 1 · 4s", "commands-run-timeout": "timed out · 10 min",
        "commands-never-run": "not run yet", "commands-host-error": "could not start", "commands-unclear": "unclear",
        "commands-cancelled": "cancelled", "commands-interrupted": "interrupted", "commands-guarded": "interrupted",
      };
      if (outcomes[scenario]) await expect(editor(page)).toContainText(outcomes[scenario]);
      if (["commands-unclear", "commands-cancelled", "commands-interrupted", "commands-guarded"].includes(scenario)) {
        await expect(editor(page).getByText(outcomes[scenario], { exact: true })).toHaveAttribute("style", /--tone: var\(--warn\)/);
      }
      if (["commands-run-failed", "commands-run-timeout", "commands-host-error"].includes(scenario)) {
        await expect(editor(page).getByText(outcomes[scenario], { exact: true })).toHaveAttribute("style", /--tone: var\(--bad\)/);
      }
      if (scenario === "commands-run-passed") await expect(editor(page)).toContainText("just now");
      if (scenario === "commands-never-run") await expect(editor(page)).toContainText("never run");
      if (scenario === "commands-running") { await expect(run(page)).toBeDisabled(); await expect(remove(page)).toBeDisabled(); }
      if (scenario === "commands-guarded") {
        await expect(view.getByRole("button", { name: /Unit tests.*interrupted/ })).toBeVisible();
        await expect(view).not.toContainText("running…");
        await expect(editor(page)).toContainText(/outcome is unknown/i);
        await expect(run(page)).toBeDisabled();
        await expect(remove(page)).toBeDisabled();
      }
      if (scenario === "commands-interrupted") {
        await expect(editor(page)).not.toContainText(/outcome is unknown/i);
        await expect(run(page)).toBeEnabled();
      }
      if (scenario === "commands-multiline") {
        await expect(line(page)).toHaveValue(multiline);
        await expect(editor(page)).toContainText("A failing line may not stop the next one.");
      }
      if (scenario === "commands-unreadable-flow") {
        await expect(editor(page)).toContainText("Used by could not be checked");
        await expect(remove(page)).toBeDisabled();
      }
      if (scenario === "commands-used-remove-disabled") {
        await expect(editor(page).getByRole("button", { name: "Development › Tests pass?" })).toBeVisible();
        await expect(editor(page)).toContainText("In use in 1 place, so it cannot be removed.");
        await expect(remove(page)).toBeDisabled();
      }
      if (scenario === "commands-result-file") {
        await expect(editor(page).getByRole("switch", { name: "Script writes a result file" })).toHaveAttribute("aria-checked", "true");
        await expect(editor(page)).toContainText("CONDUCTOR_RESULT_FILE");
      }
      if (scenario === "commands-file-runtime-unavailable") {
        await expect(editor(page)).toContainText("This host cannot verify result files. This command cannot run here.");
        await expect(editor(page).getByRole("switch", { name: "Script writes a result file" })).toHaveCount(0);
        await expect(run(page)).toBeDisabled();
      }
      if (["commands-disabled-untrusted", "commands-development", "commands-unknown"].includes(scenario)) {
        await expect(run(page)).toBeDisabled();
        await expect(editor(page)).toContainText("Orca cannot verify launch authority");
      }
      if (scenario === "commands-long-text") {
        const fullName = "Run the integration suite against the deployment candidate";
        const fullLine = `npm test -- ${"a".repeat(1988)}`;
        await expect(view.locator("[title]").filter({ hasText: fullName }).first()).toHaveAttribute("title", fullName);
        await expect(view.locator("[title]").filter({ hasText: fullLine }).first()).toHaveAttribute("title", fullLine);
        await expect(line(page)).toHaveValue(fullLine);
      }
      await expect(view).not.toContainText(/\bJev\b|Ask an agent|UI testing|evidence|Exit code, then/i);
    }
    const target = ["commands-loading", "commands-error"].includes(scenario) ? page.locator(".bs-panel-content") : panel(page);
    await capture(page, target, key, width, theme);
    await clean(page, errors);
  });
}

const interactive = ["invalid", "too-long", "dirty-dialog", "save-stale", "save-fails", "save-pending",
  "decline", "expiry", "stale", "authority-lost", "already-pending", "file-damaged", "cold-damaged"] as const;
for (const state of interactive) for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`interactive ${state} ${width} ${theme}`, async ({ page }) => {
    const errors = await open(page, `commands-${state}`, width, theme);
    let target = panel(page);
    if (state === "invalid" || state === "too-long") {
      await name(page).fill("Integration checks");
      await line(page).fill(state === "invalid" ? " \n " : "x".repeat(2001));
      await expect(editor(page)).toContainText(state === "invalid" ? "Type the command to save it." : "Too long to save.");
      await expect(save(page)).toBeDisabled();
      expect((await requests(page)).filter(call => call.name === "api.settingsReview")).toEqual([]);
    } else if (state === "dirty-dialog") {
      await name(page).fill("Changed locally");
      await panel(page).getByRole("button", { name: /Release check/ }).click();
      await expect(page.getByRole("alertdialog", { name: "Discard your unsaved command changes?" })).toBeInViewport({ ratio: 1 });
    } else if (state === "save-stale" || state === "save-fails" || state === "save-pending") {
      await name(page).fill("Unit tests updated");
      await save(page).click();
      const feedback = panel(page).getByRole(state === "save-pending" ? "status" : "alert").filter({
        hasText: state === "save-stale" ? "The settings changed." : state === "save-fails" ? "Could not write factory.json. Try again." : "Waiting for confirmation in the Conductor sidebar.",
      });
      await expect(feedback).toBeInViewport({ ratio: 1 });
      if (state !== "save-fails") await expect(save(page)).toBeDisabled();
    } else if (state === "file-damaged") {
      await expect(page.getByRole("alert").filter({ hasText: "The settings could not be read." })).toBeVisible();
      await expect(panel(page)).toContainText("Showing the last readable commands.");
      await expect(name(page)).toBeDisabled();
    } else if (state === "cold-damaged") {
      await expect(page.getByRole("alert").filter({ hasText: "The settings could not be read." })).toBeVisible();
      await expect(page.getByText("No commands yet.")).toHaveCount(0);
      target = page.locator(".bs-settings");
    } else {
      await run(page).click();
      const reason = { decline: "declined", expiry: "expired", stale: "stale", "authority-lost": "unauthorized", "already-pending": "" }[state];
      const alert = panel(page).getByRole("alert").filter({
        hasText: state === "already-pending" ? "Review the pending change in the Conductor sidebar first." : `Command not started: ${reason}.`,
      });
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(alert).toHaveClass(/\bbs-alert\b/);
      if (state === "authority-lost") {
        await expect(run(page)).toBeDisabled();
        await expect(editor(page)).toContainText("Orca cannot verify launch authority");
      }
    }
    await capture(page, target, `interactive-${state}`, width, theme);
    await clean(page, errors);
  });
}

test("new command preserves exact multiline bytes when saved", async ({ page }) => {
  const errors = await open(page, "commands-new");
  await name(page).fill("Integration checks");
  await line(page).fill(multiline);
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  expect((await requests(page)).filter(call => call.name === "api.settingsReview")).toMatchObject([{ input: { command: { kind: "add", value: { id: "integration-checks", name: "Integration checks", line: multiline } } } }]);
  await commandHost(page, "answerSave", true);
  await expect(panel(page)).toContainText("Saved.");
  await expect(line(page)).toHaveValue(multiline);
  await clean(page, errors);
});

test("stale save reloads, retries, and saves successfully", async ({ page }) => {
  const errors = await open(page, "commands-save-stale");
  await name(page).fill("Unit tests updated");
  await save(page).click();
  const alert = page.getByRole("alert").filter({ hasText: "The settings changed." });
  await expect(alert).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await alert.getByRole("button", { name: "Reload" }).click();
  await expect(name(page)).toHaveValue("Unit tests");
  await name(page).fill("Unit tests updated");
  await save(page).click();
  await commandHost(page, "answerSave", true);
  await expect(panel(page)).toContainText("Saved.");
  await expect(name(page)).toHaveValue("Unit tests updated");
  await clean(page, errors);
});

test("failed save keeps the draft and permits retry", async ({ page }) => {
  const errors = await open(page, "commands-save-fails");
  await name(page).fill("Unit tests updated");
  await save(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not write factory.json. Try again." })).toBeVisible();
  await expect(name(page)).toHaveValue("Unit tests updated");
  await save(page).click();
  await commandHost(page, "answerSave", true);
  await expect(panel(page)).toContainText("Saved.");
  await clean(page, errors);
});

test("pending save locks the editor and cancellation preserves the draft", async ({ page }) => {
  const errors = await open(page, "commands-save-pending");
  await name(page).fill("Unit tests updated");
  await save(page).click();
  await expect(name(page)).toBeDisabled();
  await panel(page).getByRole("button", { name: "Cancel request" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Review cancelled. Nothing was saved." })).toBeVisible();
  await expect(name(page)).toHaveValue("Unit tests updated");
  await expect(save(page)).toBeEnabled();
  await clean(page, errors);
});

for (const action of ["another row", "New command", "Close"] as const) {
  test(`800px dirty guard responds to ${action} and restores focus`, async ({ page }) => {
    const errors = await open(page, "commands-open", 800);
    const add = panel(page).getByRole("button", { name: /New command/ });
    const row = panel(page).getByRole("button", { name: /Release check/ });
    const close = editor(page).getByRole("button", { name: "Close the command" });
    const trigger = action === "another row" ? row : action === "New command" ? add : close;
    await name(page).fill("Changed locally");
    const dialog = page.getByRole("alertdialog", { name: "Discard your unsaved command changes?" });
    const keep = dialog.getByRole("button", { name: "Keep editing" });

    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(keep).toBeInViewport({ ratio: 1 });
    await expect(keep).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(name(page)).toBeFocused();
    await expect(name(page)).toHaveValue("Changed locally");

    await trigger.click();
    await keep.click();
    await expect(dialog).toHaveCount(0);
    await expect(name(page)).toBeFocused();
    await expect(name(page)).toHaveValue("Changed locally");

    await trigger.click();
    await dialog.getByRole("button", { name: "Discard", exact: true }).click();
    if (action === "Close") {
      await expect(editor(page)).toHaveCount(0);
      await expect(panel(page).getByRole("button", { name: /Unit tests/ })).toBeFocused();
    } else {
      await expect(name(page)).toHaveValue(action === "another row" ? "Release check" : "");
      await expect(name(page)).toBeFocused();
      if (action === "New command") {
        await close.click();
        await expect(editor(page)).toHaveCount(0);
        await expect(add).toBeFocused();
      }
    }
    expect((await requests(page)).filter(call => call.name === "api.settingsReview")).toEqual([]);
    await clean(page, errors);
  });
}

test("pending run can be approved, completes, refreshes and survives editor close", async ({ page }) => {
  const errors = await open(page, "commands-run-handoff");
  await expect(line(page)).toHaveValue(multiline);
  await run(page).click();
  await expect(run(page)).toBeDisabled();
  await commandHost(page, "answerRun");
  await expect(editor(page)).toContainText("running…");
  await editor(page).getByRole("button", { name: "Close the command" }).click();
  await commandHost(page, "finish", "failed");
  await expect(panel(page)).toContainText("failed · exit 1 · 4s");
  await panel(page).getByRole("button", { name: /Unit tests/ }).click();
  await expect(editor(page)).toContainText("failed · exit 1 · 4s");
  await clean(page, errors);
});

test("read error Retry recovers the command list", async ({ page }) => {
  const errors = await open(page, "commands-error");
  const alert = page.getByRole("alert").filter({ hasText: "Could not read the commands." });
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(alert).toBeVisible();
  await commandHost(page, "recover");
  await expect(panel(page).getByRole("button", { name: /Unit tests/ })).toBeVisible();
  await clean(page, errors);
});

test("damaged warm settings preserve last-good commands across a section detour and recovery", async ({ page }) => {
  const errors = await open(page, "commands-open");
  await commandHost(page, "damage");
  await expect(panel(page)).toContainText("Showing the last readable commands.");
  await expect(name(page)).toBeDisabled();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Automations", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Commands", exact: true }).click();
  await expect(panel(page)).toContainText("Showing the last readable commands.");
  await expect(panel(page).getByRole("button", { name: /Unit tests/ })).toBeVisible();
  await commandHost(page, "recover");
  await expect(panel(page)).not.toContainText("Showing the last readable commands.");
  await clean(page, errors);
});
