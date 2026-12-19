import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { boardTeamsFixture } from "../../dev/board-fixtures";
import { uiFixture, uiTeamFixture } from "../../dev/board-uitest-fixtures";
import { uiTestView } from "../../src/worker/board-uitest";
import { readBoardTeamFile, saveBoardTeamFile } from "../../src/worker/team-board-files";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { checkLongTesterAgentChange, checkRestoredUiRoles, expectChipReason, expectLook, expectNoSideScroll, pickWithIncompleteUsage, reviewSoloTeam } from "./harness";
import { setup } from "./settings-review-setup";
import { COMPUTER_USE_NOTE } from "../../src/shared/uitest";

const settings = ["uitest", "uitest-defaults", "uitest-no-app", "uitest-bad-address", "uitest-start-missing", "uitest-mark-skill", "uitest-mark-unlisted", "uitest-in-use", "uitest-usage-incomplete", "uitest-computer-note", "uitest-save-fails", "uitest-read-fails", "uitest-long-text", "uitest-loading", "uitest-error", "uitest-no-recording"] as const;
const panels = ["role-ui-off", "role-ui-suggested", "role-ui-on", "role-ui-on-empty", "role-ui-added-caps", "role-ui-agent-change", "role-ui-long"] as const;
const teams = ["wizard-ui-step", "wizard-ui-step-added", "wizard-ui-step-gone", "wizard-ui-no-tester", "wizard-ui-none", "page-ui", "page-ui-problem", "page-ui-warning", "page-ui-error", "page-ui-none"] as const;
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const proposals = (page: Page) => page.evaluate(() => {
  if ("__uitestRequests" in window && Array.isArray(window.__uitestRequests)) return window.__uitestRequests;
  throw new Error("Missing UI testing review log.");
});

async function capture(page: Page, target: Locator, name: string) {
  await expect(target).not.toContainText(/\bUbuntu\b|\bJev\b|evidence captured/i);
  await expectNoSideScroll(page);
  await expect(target).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
  await expectLook(page, target, `${name}.png`);
}

test("tester references, notes and descriptions match the worker projection", async ({}, info) => {
  const root = info.outputPath("project");
  await mkdir(join(root, ".conductor", "teams"), { recursive: true });
  const fixture = uiFixture("uitest");
  const live = await uiTestView(root, fixture.settings, undefined, null, null);
  const copy = (view: typeof live) => view.testers.map(({ id, ref, note, what, best }) => ({ id, ref, note, what, best }));
  expect(copy(fixture)).toEqual(copy(live));
});

test("undoing a proposed mark preserves other draft changes and recovers from the eight-tester limit", async ({ page }) => {
  await openBoardPage(page, { scenario: "uitest-mark-unlisted", production: true });
  const mark = button(page, "+ Mark a skill");
  const review = button(page, "Review changes");
  for (let n = 1; n <= 6; n++) {
    await mark.click();
    await page.getByLabel("Name", { exact: true }).fill(`browser-${n}`);
    await button(page, "Mark").press("Enter");
    await expect(mark).toBeFocused();
  }
  await expect(page.getByRole("alert")).toContainText("List up to 8 UI testers.");
  await expect(review).toBeDisabled();
  await button(page, "Undo marking browser-6").click();
  await expect(mark).toBeFocused();
  await expect(page.locator(".bs-ui")).toContainText("Proposed: browser-5");
  await expect(review).toBeEnabled();
  for (let n = 5; n > 0; n--) await button(page, `Undo marking browser-${n}`).click();
  await expect(review).toBeDisabled();
  expect(await proposals(page)).toEqual([]);
});

for (const theme of ["dark", "light"] as const) {
  for (const scene of settings) test(`${scene} ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: scene, production: true, theme });
    const section = page.locator(".bs-ui");
    const address = page.getByRole("textbox", { name: "Address" });
    const review = button(page, "Review changes");
    await expect(section.getByText("App under test")).toBeVisible();
    await expect(address).toHaveCSS("font-family", /monospace/);
    if (scene === "uitest") {
      await expect(section).toContainText("Settings › Skills · Claude");
      await expect(section).toContainText("orca mcp list · Claude, Codex, Gemini");
      const colors = await section.locator(".bs-ui-group > .bs-ui-line > svg").evaluateAll(icons => icons.map(icon => getComputedStyle(icon).color));
      expect(new Set(colors).size).toBe(4);
    }
    if (scene === "uitest-loading") await expect(section.getByText("Loading UI testers…")).toBeVisible();
    else if (scene === "uitest-error") await expect(section.getByRole("alert")).toContainText("UI testers could not be read.");
    else {
      await expect(section.getByText("Orca browser", { exact: true })).toBeVisible();
      await expect(section.getByText("Sharing the app")).toBeVisible();
      await expect(section.getByRole("switch", { name: /Short screen recording/ })).toHaveCount(scene === "uitest-no-recording" ? 0 : 1);
    }
    if (scene === "uitest-defaults" || scene === "uitest-no-app") {
      await expect(address).toHaveValue("");
      await expect(section.getByText(scene === "uitest-defaults" ? "2 offered" : "5 offered")).toBeVisible();
      await expect(section.getByRole("switch", { name: /approval card/ })).toBeChecked();
    }
    if (scene === "uitest-bad-address") {
      await address.fill("example.com");
      await expect(section.getByRole("alert")).toHaveText("Use an address that starts with http:// or https://.");
      await expect(review).toBeDisabled();
    }
    if (scene === "uitest-start-missing") {
      await expect(section.getByRole("combobox")).toHaveValue("gone");
      await expect(section.getByRole("alert")).toContainText("This command is not in Settings › Commands.");
    }
    if (scene.startsWith("uitest-mark")) {
      await button(page, "+ Mark a skill").click();
      if (scene === "uitest-mark-unlisted") {
        await expect(section).toContainText("Orca could not list skills.");
        await section.getByLabel("Name", { exact: true }).fill("WEBAPP-testing");
        await expect(button(page, "Mark")).toBeDisabled();
        await expect(section).toContainText("already listed");
      } else {
        await expect(button(page, "playwright-skill")).toBeVisible();
        await expect(section).toContainText("Only skills that drive a UI are listed.");
      }
    }
    if (scene === "uitest-usage-incomplete") {
      await expect(section.getByRole("status")).toContainText("Some team files could not be read.");
      await expect(section).toContainText("used by qa-live › tester · usage incomplete");
      await expect(section.getByText(/usage incomplete/)).toHaveCount(5);
      await expect(section).not.toContainText("not used yet");
      await expect(section.getByRole("button", { name: /Remove UI tester/ })).toHaveCount(0);
      await expect(section.locator(".bs-ui-group [role=switch]:disabled")).toHaveCount(4);
      await expect(section.getByRole("switch", { name: "Offer playwright to roles" })).toBeEnabled();
    }
    if (scene === "uitest-in-use") {
      await expect(section.getByRole("switch", { name: /webapp-testing/ })).toBeDisabled();
      await expect(button(page, "Remove UI tester webapp-testing")).toHaveCount(0);
    }
    if (scene === "uitest-computer-note") await expect(section).toContainText(COMPUTER_USE_NOTE);
    if (scene === "uitest-read-fails") {
      await expect(section.getByRole("textbox", { name: "Start it with" })).toHaveValue("dev");
      await button(page, "+ Mark a command").click();
      await expect(section).toContainText("Commands could not be read.");
      await expect(section).not.toContainText("Nothing else to mark.");
    }
    if (scene === "uitest-save-fails") {
      await address.fill("https://example.com"); await review.click();
      await expect(page.locator(".bs-bar")).toContainText("Could not write factory.json");
      await expect(address).toHaveValue("http://localhost:3000");
    }
    expect(await proposals(page)).toHaveLength(scene === "uitest-save-fails" ? 1 : 0);
    for (const width of BOARD_WIDTHS) {
      await page.setViewportSize({ width, height: 1900 });
      if (scene === "uitest") {
        const offsets = await section.getByRole("switch").evaluateAll(switches => switches.map(node =>
          Math.abs(node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right)));
        expect(Math.max(...offsets)).toBeLessThan(1);
      }
      await capture(page, page.locator(".bs-panel"), `${scene}-${theme}-${width}`);
    }
    if (scene === "uitest-usage-incomplete") {
      await button(page, "+ Mark a skill").click();
      await button(page, "playwright-skill").click();
      await button(page, "Undo marking playwright-skill").click();
      await expect(review).toBeDisabled();
      await button(page, "+ Mark a skill").click();
      await button(page, "playwright-skill").click();
      await section.getByRole("switch", { name: "Offer playwright to roles" }).click();
      await review.click();
      await expect(page.locator(".bs-bar")).toContainText("Waiting for your confirmation");
      expect(await proposals(page)).toHaveLength(1);
      await page.evaluate(() => {
        if ("__answerUiTest" in window && typeof window.__answerUiTest === "function") window.__answerUiTest("approved");
      });
      await expect(section.getByRole("switch", { name: "Offer playwright-skill to roles" })).toBeDisabled();
      await expect(section.getByRole("switch", { name: "Offer playwright to roles" })).toBeChecked();
      await expect(section).not.toContainText("not used yet");
    }
    if (scene === "uitest-error") {
      await page.evaluate(() => {
        if ("__recoverUiTest" in window && typeof window.__recoverUiTest === "function") window.__recoverUiTest();
      });
      await button(page, "Retry").click();
    }
    if (scene === "uitest-loading") await page.evaluate(() => {
      if ("__loadUiTest" in window && typeof window.__loadUiTest === "function") window.__loadUiTest();
    });
    await expect(section.getByText("Orca browser", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const scene of [...panels, ...teams]) test(`${scene} board ${theme}`, async ({ page }) => {
    // Keep the 2.6 s transition notice visible through all three viewport captures.
    if (scene === "wizard-ui-step-added" || scene === "wizard-ui-step-gone") {
      await page.clock.install({ time: new Date("2026-12-08T16:59:00Z") });
      await page.clock.pauseAt(new Date("2026-12-08T17:00:00Z"));
    }
    const errors = await openBoardPage(page, { tab: "teams", scenario: scene, theme, production: true });
    await button(page, /plan-build.*Build/).click();
    const role = page.getByRole("dialog", { name: "Edit role" });
    const toggle = role.getByRole("switch", { name: "UI testing" });
    const panel = scene.startsWith("role-");
    if (panel || scene === "wizard-ui-step-added") {
      await button(page, "Edit team").click(); await button(page, /Fixed roles/).click();
      await button(page, scene === "role-ui-off" ? "Edit builder" : "Edit tester").click();
      await expect(role).not.toContainText("Reading the factory");
      if (scene === "wizard-ui-step-added") {
        await toggle.click(); await button(page, "Apply").click();
        await expect(page.getByRole("status").filter({ hasText: /step UI testing was added/ })).toBeVisible();
      } else {
        await expect(toggle).toHaveAttribute("aria-checked", String(!["role-ui-off", "role-ui-suggested"].includes(scene)));
        if (scene === "role-ui-suggested") await expect(role).toContainText("Suggested for tester");
        if (scene === "role-ui-on-empty") await expect(role).toContainText("no UI tester yet");
        if (scene === "role-ui-on") { await toggle.click(); await toggle.click(); await expect(role).toContainText(COMPUTER_USE_NOTE); }
        if (scene === "role-ui-added-caps") {
          await expect(role.getByText(/Added by UI testing/)).toHaveCount(2);
          await role.getByRole("switch", { name: "Assign skills" }).click();
          await role.getByRole("tab", { name: "Only these" }).click();
          await expect(role.getByText(/Added by UI testing/)).toHaveCount(2);
          await expect(role.locator(".tz-chip-skill")).toHaveText("webapp-testing");
          await expect(role.locator(".tz-chip-mcp")).toHaveText("playwright");
        }
        if (scene === "role-ui-agent-change") {
          const agent = role.getByRole("combobox", { name: "Agent" });
          await agent.fill("codex"); await agent.press("Enter"); await agent.blur();
          await expect(role).toContainText("UI testers to change: webapp-testing is not for Codex.");
          await expect(role.locator(".te-chip.tz-chip-bad")).toContainText("not for Codex");
        }
      }
    } else if (scene === "wizard-ui-none") {
      await reviewSoloTeam(page);
    } else if (scene === "page-ui-none") {
      await expect(page.locator(".tm-root")).toContainText("None starts no members, so the fixed roles are not used.");
      await expect(page.locator(".tm-root")).not.toContainText("UI testing");
      await expect(button(page, "Start a session")).toBeEnabled();
    } else if (scene.startsWith("wizard-")) {
      await button(page, /Edit UI testing/).click();
      await expect(page.getByText(/started with Start web app/)).toBeVisible();
      if (scene === "wizard-ui-step-gone") {
        await button(page, "Turn UI testing off").click();
        await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeFocused();
        await expect(page.getByText(/No role has UI testing/)).toBeVisible();
        await expect(page.locator(".tz-steps")).not.toContainText("UI testing");
      } else if (scene === "wizard-ui-no-tester") {
        await expect(button(page, "Next →")).toBeDisabled();
        await expect(page.getByText("Pick a UI tester for tester.")).toBeVisible();
      } else await expect(button(page, /Orca browser/)).toHaveAttribute("aria-pressed", "true");
    } else {
      await expect(page.getByRole("heading", { name: "UI testing · 1" })).toBeVisible();
      if (scene === "page-ui-problem") await expect(button(page, "Start a session")).toBeDisabled();
      else await expect(button(page, "Start a session")).toBeEnabled();
      if (scene === "page-ui-problem") await expect(page.getByText("tester has UI testing on but no UI tester.")).toBeVisible();
      if (scene === "page-ui-warning") await expect(page.getByText(/missing-browser is not offered/)).toBeVisible();
      if (scene === "page-ui-error") {
        const warning = page.getByRole("alert").filter({ hasText: "UI testers could not be read." });
        await expect(warning).toBeVisible();
        await expect(warning).toContainClass("tz-hint-warn");
      }
    }
    for (const width of panel ? [...BOARD_WIDTHS, 420, 360] : BOARD_WIDTHS) {
      await page.setViewportSize({ width, height: 1200 });
      if (scene === "role-ui-long") {
        const chip = role.locator(".tz-ui-added");
        await expect(chip).toHaveAttribute("title", /webapp-(integration-){6}/);
        await expect(chip.locator("span").first()).toHaveCSS("text-overflow", "ellipsis");
        await expectChipReason(chip, "· not found by Orca");
      }
      await capture(page, panel ? role : page.locator(".tm-root"), `${scene}-${theme}-${width}`);
    }
    if (scene === "role-ui-long") await checkLongTesterAgentChange(role);
    if (scene === "wizard-ui-step") {
      await button(page, "webapp-testing").click(); await expect(button(page, "playwright")).toBeDisabled();
      await button(page, "Settings › UI testing →").click(); await expect(page.locator(".bs-ui")).toBeVisible();
      await button(page, /Back to Teams/).click(); await expect(button(page, "webapp-testing")).toHaveAttribute("aria-pressed", "true");
      await expect(button(page, "Settings › UI testing →")).toBeFocused();
    }
    expect(errors).toEqual([]);
  });
}

for (const scene of ["role-ui-suggested", "page-ui-warning", "page-ui-error", "wizard-ui-none", "uitest-usage-incomplete"] as const) {
  test(`UI team file: save and reopen ${scene}`, async ({ page }, info) => {
    const root = info.outputPath("project");
    await mkdir(root, { recursive: true });
    const project = { ok: true as const, root, projectId: "web" };
    const context = { project, lockDir: join(root, "locks") };
    const file = ".conductor/teams/plan-build.team.json";
    const team = boardTeamsFixture.files.find(entry => entry.file === file)!.team!;
    const text = JSON.stringify(uiTeamFixture(scene, team));
    const seed = await saveBoardTeamFile(context, { file, text, create: true });
    if (!seed.ok) throw new Error(JSON.stringify(seed));
    let entry = seed.entry;
    await page.exposeFunction("uiTeamFile", async (name: string, input: Parameters<typeof saveBoardTeamFile>[1] & { projectId: string }) => {
      expect(input.projectId).toBe(project.projectId);
      if (name === "api.boardTeams") return { files: [entry], usage: {}, presets: [] };
      expect(input.file).toBe(file);
      if (name === "api.boardTeamRead") return readBoardTeamFile(project, file);
      const result = await saveBoardTeamFile(context, input);
      if (result.ok) entry = result.entry;
      return result;
    });
    await page.addInitScript(() => {
      let bridge: typeof window.orca;
      Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
        bridge = value;
        const request = value.plugin.request.bind(value.plugin);
        value.plugin.request = (name: string, input: unknown) => {
          if (["api.boardTeams", "api.boardTeamRead", "api.boardTeamSave"].includes(name)
            && "uiTeamFile" in window && typeof window.uiTeamFile === "function") return window.uiTeamFile(name, input);
          return request(name, input);
        };
      } });
    });
    const errors = await openBoardPage(page, { scenario: scene, production: true, tab: "teams" });
    const open = async () => {
      if (scene === "uitest-usage-incomplete") await button(page, "Teams").click();
      await button(page, /plan-build.*Build/).click();
    };
    const saveAndReopen = async () => {
      await page.locator(".tz-steps").getByRole("button", { name: /Review/ }).click();
      await button(page, "Save changes").click();
      await expect(page.getByRole("combobox", { name: "Team" })).toBeVisible();
      const saved = JSON.parse(await readFile(join(root, file), "utf8"));
      await page.reload();
      await open();
      return saved;
    };
    await open();
    const edit = button(page, /Edit UI testing/);
    if (scene === "uitest-usage-incomplete") {
      await pickWithIncompleteUsage(page);
      const saved = await saveAndReopen();
      expect(saved.roles[0].ui).toEqual({ on: true, testers: ["orca-browser", "orca-computer", "webapp-testing"] });
      await edit.click();
      await expect(button(page, "webapp-testing")).toHaveAttribute("aria-pressed", "true");
    } else if (scene === "wizard-ui-none") {
      await reviewSoloTeam(page);
      const saved = await saveAndReopen();
      expect(saved).toMatchObject({ mode: "none", roles: expect.arrayContaining([
        expect.objectContaining({ name: "tester", ui: { on: true, testers: ["orca-browser", "orca-computer", "webapp-testing"] } }),
        expect.objectContaining({ name: "qa-missing", ui: { on: true, testers: [] } }),
      ]) });
      await expect(edit).toHaveCount(0);
      await checkRestoredUiRoles(page);
    } else if (scene === "role-ui-suggested") {
      await button(page, "Edit team").click();
      await button(page, /Fixed roles/).click();
      await button(page, "Edit tester").click();
      await page.getByRole("switch", { name: "UI testing" }).click();
      await button(page, "Apply").click();
      const steps = page.locator(".tz-steps");
      await steps.getByRole("button", { name: /Review/ }).click();
      await expect(button(page, "Save changes")).toBeDisabled();
      await steps.getByRole("button", { name: /UI testing/ }).click();
      await button(page, "webapp-testing").click();
      expect((await saveAndReopen()).roles[0].ui).toEqual({ on: true, testers: ["webapp-testing"] });
      await edit.click();
      await expect(button(page, "webapp-testing")).toHaveAttribute("aria-pressed", "true");
      await button(page, "Turn UI testing off").click();
      expect((await saveAndReopen()).roles[0]).not.toHaveProperty("ui");
      await expect(edit).toHaveCount(0);
      await button(page, "Edit team").click();
      await expect(steps).not.toContainText("UI testing");
    } else {
      const stale = scene === "page-ui-warning";
      const message = stale ? /missing-browser is not offered/ : /UI testers could not be read/;
      await expect(page.getByText(message)).toBeVisible();
      await edit.click();
      if (!stale) {
        await expect(page.getByText(message)).toBeVisible();
        await expect(page.getByText(message)).toContainClass("tz-hint-warn");
      }
      const picks = stale ? ["missing-browser"] : ["orca-browser", "orca-computer"];
      await expect(page.locator(".tz-body .te-chip")).toHaveText(stale ? picks : ["Orca browser", "Orca computer use"]);
      await page.locator(".tz-steps").getByRole("button", { name: /Name/ }).click();
      await page.getByLabel("Team name").fill("Build UI checks");
      const saved = await saveAndReopen();
      expect(saved.roles[0].ui).toEqual({ on: true, testers: picks });
      await expect(page.getByText(message)).toBeVisible();
      await expect(button(page, "Start a session")).toBeEnabled();
    }
    expect(errors).toEqual([]);
  });
}

test("a confirmed incompatibility disables only that agent's tester, with a reason", async ({ page }) => {
  await openBoardPage(page, { scenario: "wizard-ui-no-tester", production: true, tab: "teams" });
  await button(page, /plan-build.*Build/).click();
  await button(page, /Edit UI testing/).click();
  const skill = button(page, "webapp-testing");
  await expect(skill).toBeEnabled();
  await button(page, /Fixed roles/).click();
  await button(page, "Edit tester").click();
  const agent = page.getByRole("dialog").getByRole("combobox", { name: "Agent" });
  await agent.fill("codex"); await agent.press("Enter"); await agent.blur();
  await button(page, "Apply").click();
  await page.locator(".tz-steps").getByRole("button", { name: /UI testing/ }).click();
  await expect(skill).toBeDisabled();
  await expect(skill).toHaveAttribute("title", "not for Codex");
  await expect(button(page, "playwright")).toBeEnabled();
});

test("each UI testing control proposes one path, switches wait for commit", async ({ page }) => {
  await openBoardPage(page, { scenario: "uitest", production: true });
  const approve = async (path: string) => {
    const before = (await proposals(page)).length;
    await button(page, "Review changes").click();
    await expect(page.locator(".bs-bar")).toContainText("Waiting for your confirmation");
    const requests = await proposals(page);
    expect(requests).toHaveLength(before + 1);
    expect(requests.at(-1).patches).toEqual([expect.objectContaining({ path: ["uitest", ...path.split(".")] })]);
    await page.evaluate(() => {
      if ("__answerUiTest" in window && typeof window.__answerUiTest === "function") window.__answerUiTest("approved");
    });
    await expect(page.locator(".bs-bar")).toContainText("Saved.");
  };
  await page.getByLabel("Address", { exact: true }).fill("http://localhost:5000");
  await approve("app.address");
  await page.getByLabel("Start it with").selectOption("unit");
  await approve("app.start");
  const less = button(page, "Decrease Wait for the app");
  for (let i = 0; i < 5; i++) await less.click();
  await expect(less).toBeDisabled();
  await approve("app.waitSeconds");
  const more = button(page, "Increase Wait for the app");
  for (let i = 0; i < 29; i++) await more.click();
  await expect(more).toBeDisabled();
  await approve("app.waitSeconds");
  await page.getByRole("tab", { name: "Failures only" }).click();
  await approve("evidence.screenshots");
  for (const [path, name] of [["evidence.recording", "Short screen recording"], ["evidence.onApproval", "Show screenshots"], ["testers", "Offer playwright"]] as const) {
    const toggle = page.getByRole("switch", { name });
    const checked = await toggle.isChecked();
    await toggle.click();
    await expect(toggle).toBeChecked({ checked });
    await approve(path);
    await expect(toggle).toBeChecked({ checked: !checked });
  }
  await button(page, "Remove UI tester playwright").click();
  await expect(button(page, "+ Mark a server")).toBeFocused();
  await approve("testers");
  await expect(button(page, "Remove UI tester playwright")).toHaveCount(0);
  for (const [kind, name] of [["server", "browser-tools"], ["skill", "playwright-skill"], ["command", "Lint"]]) {
    await button(page, `+ Mark a ${kind}`).click();
    if (kind === "command") await expect(button(page, "Unit tests")).toHaveCount(0);
    await button(page, name).click();
    await expect(button(page, `+ Mark a ${kind}`)).toBeFocused();
    await expect(page.locator(".bs-ui")).toContainText(`Proposed: ${name}`);
    await approve("testers");
    await expect(page.getByRole("switch", { name: `Offer ${name} to roles` })).toBeChecked();
  }
  await button(page, "+ New command in Settings…").click();
  await expect(page.getByRole("complementary", { name: "Command editor" })).toBeVisible();
});

test("unreadable scan: approved manual skill stays selectable without a compatibility claim", async ({ page }) => {
  await openBoardPage(page, { scenario: "uitest-mark-unlisted", production: true });
  await button(page, "+ Mark a skill").click();
  await page.getByLabel("Name", { exact: true }).fill("custom-browser");
  await button(page, "Mark").click();
  await button(page, "Review changes").click();
  await expect(page.locator(".bs-bar")).toContainText("Waiting for your confirmation");
  expect(await proposals(page)).toHaveLength(1);
  await page.evaluate(() => {
    if ("__answerUiTest" in window && typeof window.__answerUiTest === "function") window.__answerUiTest("approved");
  });
  await expect(page.locator(".bs-bar")).toContainText("Saved.");
  await expect(page.getByRole("switch", { name: /custom-browser/ })).toBeChecked();
  await expect(page.locator(".bs-ui")).toContainText("agent availability unknown");
  await button(page, "Teams").click();
  await button(page, /plan-build.*Build/).click();
  await button(page, /Edit UI testing/).click();
  await expect(button(page, "custom-browser")).toBeEnabled();
  await expect(button(page, "custom-browser")).toHaveAttribute("title", "custom-browser");
  await button(page, "custom-browser").click();
  await expect(button(page, "custom-browser")).toHaveAttribute("aria-pressed", "true");
  await button(page, /Fixed roles/).click();
  await button(page, "Edit tester").click();
  const panel = page.getByRole("dialog");
  await expect(panel.locator(".tz-chip-skill")).toHaveText("custom-browser");
  await expect(panel).not.toContainText(/not for Claude|UI testers to change|not available for claude/);
});

for (const outcome of ["Confirm save", "Decline", "Cancel", "expired", "stale"]) test(`UI testing sidebar: ${outcome}`, async ({ page, context }) => {
  const sidebar = await context.newPage();
  let expire: (() => void) | undefined;
  const env = await setup(page, sidebar, 1400, { schedule(callback, delay) {
    if (delay === 60_000) expire = callback;
    return setTimeout(callback, delay);
  } });
  try {
    await button(page, "UI testing").click();
    const address = page.getByRole("textbox", { name: "Address" });
    await address.fill("https://example.com");
    await button(page, "Review changes").click();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toContainText("https://example.com");
    await expect(page.locator(".bs-bar")).not.toContainText("Saved.");
    if (outcome === "expired") { expect(expire).toBeDefined(); expire!(); }
    else if (outcome === "Cancel") await button(page, "Cancel").click();
    else {
      if (outcome === "stale") await env.host.changeLabel("external");
      await card.getByRole("button", { name: outcome === "Decline" ? outcome : "Confirm save" }).click();
    }
    await expect(card).toHaveCount(0);
    const saved = outcome === "Confirm save";
    await expect(address).toHaveValue(saved ? "https://example.com" : "");
    await expect(page.locator(".bs-bar")).toContainText(saved ? "Saved." : /declined|cancelled|expired|changed/i);
    const config = await env.host.settings();
    expect(config.ok && config.settings.uitest?.app?.address).toBe(saved ? "https://example.com" : undefined);
  } finally { await env.close(); await sidebar.close(); }
});
