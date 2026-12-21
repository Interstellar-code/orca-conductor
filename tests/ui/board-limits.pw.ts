import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boardLimitsView } from "../../dev/board-limits-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";
import { setup } from "./settings-review-setup";

type RecordedRequest = { name: string; input: unknown };
declare global {
  interface Window {
    __limitsRequests: RecordedRequest[];
    __boardRequests: RecordedRequest[];
    __setBoardLimits(view: ReturnType<typeof boardLimitsView>, notify?: boolean): void;
  }
}
const model = "codex:gpt-5.5-codex";
const opus = "claude:claude-opus-5-5";
const haiku = "claude:claude-haiku-5-5";
const phrase = "A team has run out of usage";
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Settings sections" })
  .getByRole("button", { name: new RegExp(`^${name}(?: Unsaved changes)?$`) });
const settings = (page: Page) => page.getByRole("region", { name: "Settings", exact: true });
const agents = (page: Page) => page.getByRole("region", { name: "Agents", exact: true });
const review = (page: Page) => page.getByRole("button", { name: "Review changes", exact: true });
const status = (page: Page) => page.locator(".bs-bar").getByRole("status");
const settingsRequests = (page: Page) => page.evaluate(() => window.__limitsRequests);

async function snapshot(page: Page, target: Locator, name: string, width: number) {
  const base = `f163-board-${name}-${width}`;
  await expectNoSideScroll(page);
  await expect(target).toMatchAriaSnapshot({ name: `${base}.aria.yml` });
  await expectLook(page, target, `${base}.png`);
}

async function contrastRatios(text: Locator) {
  await expect(text.first()).toBeVisible();
  return text.evaluateAll(nodes => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const pixel = canvas.getContext("2d")!;
    const luminance = () => {
      const [r, g, b] = Array.from(pixel.getImageData(0, 0, 1, 1).data.slice(0, 3), channel => {
        const s = channel / 255;
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    return nodes.map(node => {
      const backgrounds: string[] = [];
      for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
        backgrounds.unshift(getComputedStyle(ancestor).backgroundColor);
      }
      pixel.clearRect(0, 0, 1, 1);
      for (const color of backgrounds) {
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
      }
      const bg = luminance();
      pixel.fillStyle = getComputedStyle(node).color;
      pixel.fillRect(0, 0, 1, 1);
      const fg = luminance();
      return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
    });
  });
}

async function phraseSheet(page: Page, add = false) {
  await agents(page).getByRole("button", { name: "Limit messages", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Limit messages" });
  await expect(dialog.getByText("built in", { exact: true }).first()).toBeVisible();
  await expect(dialog.getByText("unverified", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Also counts as out of credits/)).toBeVisible();
  if (add) await dialog.getByRole("button", { name: "+ Add a phrase", exact: true }).click();
  return dialog;
}

const agentsScenes = ["agents", "agents-no-chains", "agents-all-clear", "agents-limits-unknown", "agents-chain-edit",
  "agents-chain-full", "agents-agent-off", "agents-save-fails", "agents-invalid", "agents-phrases", "agents-phrases-add",
  "agents-models-unlisted", "agents-long-text"] as const;

const headerScenes = {
  "limits-chip": ["Haiku 5.5 limited · resets 18:00 →"],
  "limits-chips-many": ["Haiku 5.5 limited · resets 18:00 →", "Codex · gpt-5.5-codex limited · resets 19:00 →",
    "Gemini · gemini-3.1-pro-preview limited · resets 20:00 →", "+1 more"],
  "limits-reset-tomorrow": ["Haiku 5.5 limited · resets tomorrow 02:00 →"],
  "limits-reset-unknown": ["Haiku 5.5 limited · reset unknown →"],
  "limits-none": [],
  "limits-error": [],
} as const;

test.describe("F16.3 board", () => {
  for (const width of BOARD_WIDTHS) {
    test(`default model limits name the agent at ${width}px`, async ({ page }, info) => {
      await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "limits-chip", width, production: true });
      const view = boardLimitsView("limits-chip");
      const [hit] = view.limits;
      const defaultHit = { ...hit, key: "claude:default", model: null };
      await page.evaluate((view) => window.__setBoardLimits(view), { ...view, limits: [defaultHit] });
      await page.getByRole("button", { name: "Claude · default model limited · resets 18:00 →", exact: true }).click();
      const claude = agents(page).getByRole("rowheader", { name: /^Claude/ });
      await expect(claude.getByText("Default model limited until 18:00", { exact: true })).toBeVisible();

      // Keep the default record's own reset, even when another Claude model has a known reset.
      await page.evaluate((view) => window.__setBoardLimits(view), { ...view, limits: [hit, { ...defaultHit, resetsAt: null }] });
      await expect(page.getByRole("button", { name: "Claude · default model limited · reset unknown →", exact: true })).toBeVisible();
      await expect(claude.getByText("Default model limited, reset unknown", { exact: true })).toBeVisible();
      await expect(claude.getByText("Haiku 5.5 limited until 18:00", { exact: true })).toBeVisible();
      await expectNoSideScroll(page);
      if (width === 800) await page.screenshot({ path: info.outputPath("default-model-limits.png"), fullPage: true });
    });

    for (const scenario of agentsScenes) test(`${scenario} at ${width}px`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario, width, production: true });
      await section(page, "Agents").click();
      const region = agents(page);
      const pill = (name: string) => region.getByRole("button", { name, exact: true });
      const haikuPill = pill("Haiku 5.5");
      await expect(haikuPill).toBeVisible();
      let target = settings(page);

      switch (scenario) {
        case "agents":
          for (const label of ["Claude", "Codex", "Gemini", "OpenCode", "OMP"]) {
            await expect(region.getByRole("switch", { name: `${label} on` })).toBeVisible();
            await expect(region.getByRole("combobox", { name: `Default effort for ${label}` })).toBeVisible();
          }
          await expect(region.getByText("Haiku 5.5 limited until 18:00", { exact: true })).toBeVisible();
          await expect(region.getByText("ui-polish: designer", { exact: true })).toBeVisible();
          await expect(region.getByRole("tab", { name: "Wait if reset ≤ 45 min, else switch" })).toBeVisible();
          await expect(region.getByText(/This rule applies: Decisions › Stuck or out of credits/)).toBeVisible();
          await expect(region.getByRole("button", { name: "Settings › Decisions →" })).toBeVisible();
          await expect(region).not.toContainText(/Jev|Ubuntu|\bskills\b|\bCommands\b|UI evidence/i);
          break;
        case "agents-no-chains": {
          await expect(region.getByText(/No fallback chains yet/)).toBeVisible();
          await snapshot(page, target, scenario, width);
          const on = region.getByRole("switch", { name: "Codex on" });
          await expect(on).toBeChecked();
          await on.click();
          await expect(region.getByText("Not saved. Now: On", { exact: true })).toBeVisible();
          await on.click();
          await region.getByRole("combobox", { name: "Add a chain" }).selectOption(model);
          await expect(status(page)).toHaveText("No changes.");
          const add = region.getByRole("combobox", { name: "Add a fallback for Codex · gpt-5.5-codex" });
          await expect(add.locator(`option[value="${model}"]`)).toHaveCount(0);
          await add.selectOption(opus);
          await expect(status(page)).toHaveText(/1 change/);
          await expect(region.getByText("Saved chains show who uses them", { exact: true })).toBeVisible();
          await region.getByRole("button", { name: "Remove this fallback" }).click();
          await expect(status(page)).toHaveText("No changes.");
          expect(await settingsRequests(page)).toEqual([]);
          expect(errors).toEqual([]);
          return;
        }
        case "agents-all-clear":
          await expect(region.getByText("available", { exact: true }).first()).toBeVisible();
          await expect(region.getByText("Haiku 5.5 limited until 18:00", { exact: true })).toHaveCount(0);
          break;
        case "agents-limits-unknown":
          await expect(region.getByText("Limits unknown", { exact: true }).first()).toBeVisible();
          await expect(region.getByText("available", { exact: true })).toHaveCount(0);
          await expect(haikuPill).toBeEnabled();
          break;
        case "agents-chain-edit":
          await region.getByRole("combobox", { name: "Add a fallback for Haiku 5.5" }).selectOption(opus);
          await expect(region.getByText("Not saved. Now: Sonnet 5.5", { exact: true })).toBeVisible();
          for (const label of ["Fable 5.2", "Sonnet 5.5", "Opus 5.5"]) await pill(label).click();
          await expect(haikuPill).toBeDisabled();
          await expect(haikuPill).toHaveAttribute("aria-pressed", "true");
          break;
        case "agents-chain-full":
          await expect(region.getByRole("combobox", { name: "Add a fallback for Haiku 5.5" })).toHaveCount(0);
          await expect(region.getByText("2 fallbacks at most", { exact: true }).first()).toBeVisible();
          break;
        case "agents-agent-off":
          await expect(region.getByRole("switch", { name: "Codex on" })).not.toBeChecked();
          await expect(region.getByText(/roles? uses? Codex; stages that start with it escalate \(agent-off\)\./)).toBeVisible();
          await expect(region.getByText("off in Agents", { exact: true })).toBeVisible();
          break;
        case "agents-save-fails": {
          const ask = region.getByRole("tab", { name: "Ask me" });
          await ask.click();
          await review(page).click();
          await expect(status(page)).toContainText("You declined in the sidebar. Nothing was saved.");
          await expect(ask).toHaveAttribute("aria-selected", "true");
          expect(await settingsRequests(page)).toEqual([{ name: "api.settingsReview", input: expect.objectContaining({
            patches: [{ path: ["onLimit", "policy"], value: "ask" }],
          }) }]);
          break;
        }
        case "agents-phrases":
        case "agents-phrases-add":
        case "agents-invalid":
          target = await phraseSheet(page, scenario !== "agents-phrases");
          if (scenario === "agents-invalid") {
            const input = target.getByRole("textbox", { name: "Limit phrase" });
            const add = target.getByRole("button", { name: "Add phrase", exact: true });
            await input.fill("You've hit your limit");
            await add.click();
            await expect(target.getByText("That phrase is already listed for this agent.")).toBeVisible();
            await input.fill("tiny");
            await add.click();
            await expect(target.getByText(/6 to 120 characters/)).toBeVisible();
          } else if (scenario === "agents-phrases-add") {
            await target.getByRole("textbox", { name: "Limit phrase" }).fill(phrase);
          }
          break;
        case "agents-models-unlisted":
          await expect(region.getByText("Orca could not list models for OpenCode")).toBeVisible();
          await expect(pill("zai/glm-5.3")).toBeVisible();
          break;
        case "agents-long-text":
          await expect(region.getByRole("button", { name: /very-long-model-name/ })).toHaveAttribute("title", /very-long-model-name/);
          break;
      }
      await snapshot(page, target, scenario, width);
      if (scenario === "agents") {
        await snapshot(page, region.locator(".bs-agents-policy"), "agents-policy", width);
        await region.getByRole("button", { name: "Settings › Decisions →" }).click();
        await expect(page.getByRole("region", { name: "Decisions", exact: true })
          .getByRole("combobox", { name: "Stuck or out of credits" })).toHaveValue('"escalate"');
      }
      if (scenario === "agents-phrases" || scenario === "agents-phrases-add" || scenario === "agents-invalid") {
        if (scenario === "agents-phrases-add") {
          await target.getByRole("button", { name: "Add phrase", exact: true }).click();
          await expect(target.getByText(phrase, { exact: true })).toBeVisible();
          await target.getByRole("button", { name: "Done", exact: true }).click();
        } else await page.keyboard.press("Escape");
        await expect(pill("Limit messages")).toBeFocused();
        if (scenario === "agents-invalid") {
          await expect(review(page)).toBeDisabled();
          expect(await settingsRequests(page)).toEqual([]);
        }
      }
      expect(errors).toEqual([]);
    });

    for (const [scenario, expected] of Object.entries(headerScenes) as [keyof typeof headerScenes, readonly string[]][]) {
      test(`${scenario} at ${width}px`, async ({ page }) => {
        const errors = await openBoardPage(page, { scenario, width, production: true });
        const header = page.locator(".fb-header");
        const chips = header.getByRole("button").and(header.locator('[title="Open Settings › Agents"]'));
        await expect(chips).toHaveText([...expected]);
        if (expected.length) {
          expect(await chips.locator(".fb-limit-chip > span:last-child").evaluateAll(items =>
            items.length > 0 && items.every(item => {
              const chip = item.closest("button")!;
              return item.scrollWidth <= item.clientWidth + 1
                && item.getBoundingClientRect().right <= chip.getBoundingClientRect().right;
            }))).toBe(true);
        }
        if (scenario === "limits-error") {
          await expect(header.getByRole("status").filter({ hasText: "Limits unknown" })).toHaveCount(1);
          await expect(header.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
        } else await expect(header.getByText("Limits unknown", { exact: true })).toHaveCount(0);
        await snapshot(page, header, scenario, width);
        if (scenario === "limits-chip" || scenario === "limits-chips-many") {
          await (scenario === "limits-chip" ? chips.first() : chips.last()).click();
          await expect(agents(page).getByRole("switch", { name: "Claude on" })).toBeVisible();
          const back = page.getByRole("button", { name: "Back to Overview", exact: true });
          await expect(back).toHaveText(/←\s*Back to Overview/);
          await back.click();
          await expect(back).toHaveCount(0);
          await expect(agents(page)).toHaveCount(0);
          await expect(chips).toHaveText([...expected]);
        }
        expect(errors).toEqual([]);
      });
    }

    for (const scenario of ["decisions-stuck", "decisions-stuck-hidden"] as const) test(`${scenario} at ${width}px`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario, width, production: true });
      await section(page, "Decisions").click();
      const decisions = page.getByRole("region", { name: "Decisions", exact: true });
      const point = decisions.getByRole("combobox", { name: "Stuck or out of credits" });
      await expect(decisions).toBeVisible();
      if (scenario === "decisions-stuck") {
        await expect(decisions.getByText("A member or the lead hits a usage limit")).toBeVisible();
        await expect(decisions.getByText("The Agents policy decides first")).toBeVisible();
        await expect(decisions.getByText(/^Decisions are off/)).toBeVisible();
        await expect(decisions.getByRole("columnheader", { name: /Mode|Sure at/ })).toHaveCount(0);
        await expect(decisions.getByRole("button", { name: "Settings › Agents →" })).toBeVisible();
        await expect(point.locator("option")).toHaveText(["Escalate to you", "Hold the item for you"]);
        await point.selectOption({ label: "Hold the item for you" });
        await expect(status(page)).toContainText("1 change");
        await expect(decisions.getByText("Not saved. Now: Escalate to you")).toBeVisible();
      } else {
        await expect(point).toHaveCount(0);
        await expect(decisions.getByText("The Agents policy decides first")).toHaveCount(0);
      }
      await snapshot(page, settings(page), scenario, width);
      if (scenario === "decisions-stuck") {
        await decisions.getByRole("button", { name: "Settings › Agents →" }).click();
        await expect(agents(page).getByRole("switch", { name: "Claude on" })).toBeVisible();
        await agents(page).getByRole("button", { name: "Settings › Decisions →" }).click();
        await expect(point).toHaveValue('"hold"');
        await expect(status(page)).toContainText("1 change");
      } else {
        await section(page, "Agents").click();
        await expect(agents(page).getByRole("switch", { name: "Claude on" })).toBeVisible();
        await expect(agents(page).getByText(/This rule applies: Decisions/)).toHaveCount(0);
      }
      expect(await settingsRequests(page)).toEqual([]);
      expect(errors).toEqual([]);
    });

    for (const [scenario, copy, caption] of [["moved-row", "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5", "#52 · usage limit, resets 18:00 · fallback chain"],
      ["moved-row-wait", "ui is waiting for Claude · Haiku 5.5 to reset", "#52 · waiting, resets 18:00"]] as const) {
      test(`${scenario} at ${width}px`, async ({ page }) => {
        const errors = await openBoardPage(page, { tab: "activity", feature: "activity", scenario, width, production: true });
        const row = page.getByRole("button", { name: new RegExp(copy.replaceAll(".", "\\.")) });
        await expect(row.getByText(copy, { exact: true })).toBeVisible();
        await expect(row.getByText(caption, { exact: true })).toBeVisible();
        await snapshot(page, page.locator(".activity-row").filter({ has: row }), scenario, width);
        await row.click();
        await expect(page.getByRole("heading", { name: "#52 Dark mode for the settings page", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Back to Activity", exact: true })).toBeVisible();
        expect(errors).toEqual([]);
      });
    }

    for (const [scenario, caption] of [["team-waiting-reset", "waiting for a reset"], ["team-out-of-credits", "out of credits"]] as const) {
      test(`${scenario} at ${width}px`, async ({ page }) => {
        const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario, width, production: true });
        const card = page.getByRole("button", { name: /plan-build.*#52/ });
        await expect(card).toContainText(caption);
        if (scenario === "team-waiting-reset") {
          const reset = card.getByText("resets 18:00", { exact: true });
          const progress = card.getByText(/4 of 11 tasks/);
          await expect(reset).toBeVisible();
          await expect(progress).toBeVisible();
          const resetLeft = await reset.evaluate(node => node.getBoundingClientRect().left);
          expect(await progress.evaluate(node => node.getBoundingClientRect().right)).toBeLessThan(resetLeft);
        }
        await snapshot(page, card, scenario, width);
        await card.click();
        await expect(page.getByRole("button", { name: "Back to Overview", exact: true })).toBeVisible();
        if (scenario === "team-out-of-credits") await expect(page.getByText(/Claude · Haiku 5\.5 hit its usage limit/)).toBeVisible();
        else await expect(page.getByRole("heading", { name: "#52 Dark mode for the settings page", exact: true })).toBeVisible();
        expect(errors).toEqual([]);
      });
    }

    for (const [scenario, reason] of [["out-of-credits", "Claude · Haiku 5.5 hit its usage limit (resets 18:00). No model in the chain is free. Earliest reset 18:00."],
      ["agent-off", "Codex is turned off in Settings › Agents, and this stage's team uses it."],
      ["held-for-you", "Claude · Haiku 5.5 hit its usage limit (resets 18:00). Your rule is Ask me."]] as const) {
      test(`read-only ${scenario} at ${width}px`, async ({ page }) => {
        const errors = await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario, width, production: true });
        const card = page.getByRole("article").filter({ hasText: reason });
        await expect(card).toBeVisible();
        const open = card.getByRole("button", { name: "Open in the Conductor panel" });
        await expect(open).toBeEnabled();
        await expect(card.getByRole("button", { name: /^(Retry|Take over)/ })).toHaveCount(0);
        if (scenario === "held-for-you") {
          await expect(card).toContainText("Held for you");
          await expect(card).not.toContainText(/resume/i);
        }
        await snapshot(page, card, scenario, width);
        await open.click();
        const requests = await page.evaluate(() => window.__boardRequests);
        expect(requests.filter(({ name }) => name === "api.openConductorPanel")).toHaveLength(1);
        if (scenario === "agent-off") {
          await card.getByRole("button", { name: "Settings › Agents", exact: true }).click();
          await expect(agents(page)).toBeVisible();
          await page.getByRole("button", { name: "Back to Approvals", exact: true }).click();
          await expect(card).toBeVisible();
        }
        expect(errors).toEqual([]);
      });
    }

    for (const scenario of ["role-fallback", "role-fallback-none", "role-fallback-invalid", "role-fallback-lead-reassign", "role-fallback-settings-error"] as const) {
      test(`${scenario} at ${width}px`, async ({ page }) => {
        const route = JSON.stringify({ tab: "teams", projectId: "web", team: ".conductor/teams/plan-build.team.json" });
        const errors = await openBoardPage(page, { tab: "teams", feature: "teams", scenario, width, production: true, params: { focus: "api", route } });
        await page.getByRole("tab", { name: "All projects", exact: true }).click();
        await page.getByRole("combobox", { name: "Project", exact: true }).selectOption("web");
        const team = page.getByRole("button", { name: /plan-build.*Build/ });
        if (await team.isVisible()) await team.click();
        await page.getByRole("button", { name: "Edit team", exact: true }).click();
        const next = page.getByRole("button", { name: "Next →", exact: true });
        for (let step = 0; step < 4; step++) await next.click();
        await page.getByRole("button", { name: /^Edit (frontend|builder)/ }).first().click();
        const drawer = page.getByRole("dialog", { name: "Edit role" });
        const fallback = drawer.getByRole("combobox", { name: "Fallback model" });
        const off = fallback.locator(`option[value="${model}"]`);
        await expect(fallback.locator("option").first()).toHaveText("Use the chain in Settings");
        await expect(off).toHaveText(scenario === "role-fallback-settings-error" ? "gpt-5.5-codex" : "gpt-5.5-codex (off)");
        await expect(off).toBeEnabled();
        if (scenario === "role-fallback-lead-reassign") {
          await expect(fallback).toHaveAccessibleDescription("The lead will reassign its open tasks after the member stops.");
        } else if (scenario === "role-fallback-settings-error") {
          await expect(fallback).toHaveAccessibleDescription("The factory's member limit policy could not be read.");
        } else {
          await expect(fallback).toHaveAccessibleDescription(/Tried first when claude\/.+ runs out; then the chain in Settings › Agents/);
        }
        if (scenario !== "role-fallback-invalid") await expect(fallback.locator(`option[value="${haiku}"]`)).toHaveCount(0);
        const runtime = drawer.getByRole("combobox", { name: "Agent", exact: true });
        if (scenario === "role-fallback") {
          await fallback.selectOption(opus);
          await fallback.selectOption(model);
          await runtime.fill("gemini");
          await expect(fallback).toHaveValue(model);
          await drawer.getByRole("combobox", { name: "Model", exact: true }).fill("gemini-2.5-pro");
        } else if (scenario === "role-fallback-none") {
          await expect(fallback).toHaveValue("");
          await fallback.selectOption(model);
          await fallback.selectOption("");
          await runtime.fill("gemini");
          await drawer.getByRole("combobox", { name: "Model", exact: true }).fill("gemini-2.5-pro");
        } else if (scenario === "role-fallback-invalid") {
          await runtime.fill("codex");
          await expect(drawer.getByRole("status")).toContainText("Fallback cleared: the role now uses that model.");
          await expect(fallback).toHaveValue("");
          await expect(off).toHaveCount(0);
        }
        await drawer.getByLabel("Name", { exact: true }).focus();
        await snapshot(page, drawer, scenario, width);
        if (scenario === "role-fallback" || scenario === "role-fallback-none" || scenario === "role-fallback-invalid") {
          await drawer.getByRole("button", { name: "Apply", exact: true }).click();
          await next.click(); await next.click();
          await expect(page.getByText("fallback gpt-5.5-codex", { exact: true })).toHaveCount(Number(scenario === "role-fallback"));
          await page.getByRole("button", { name: "Save changes", exact: true }).click();
          const teamSave = () => page.evaluate(() => {
            const input = window.__boardRequests.findLast(({ name }) => name === "api.boardTeamSave")?.input;
            return input && typeof input === "object" && "text" in input && typeof input.text === "string" ? JSON.parse(input.text).roles[0] : null;
          });
          await expect.poll(teamSave).not.toBeNull();
          const saved = await teamSave();
          if (scenario === "role-fallback") expect(saved).toMatchObject({ agent: "gemini", fallback: { agent: "codex", model: "gpt-5.5-codex" } });
          else expect(saved).not.toHaveProperty("fallback");
        }
        const requests = await page.evaluate(() => window.__boardRequests);
        expect(requests.findLast(({ name }) => name === "api.factorySettings")?.input).toEqual({ projectId: "web" });
        expect(errors).toEqual([]);
      });
    }
  }

  test("Retry, changed and the 30-second poll each refresh limits; a passed reset stays visible until cleared", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-12-08T17:00:00Z") });
    await openBoardPage(page, { scenario: "limits-error", production: true });
    const header = page.locator(".fb-header");
    await expect(header.getByText("Limits unknown", { exact: true })).toBeVisible();
    const limited = boardLimitsView("limits-chip");
    limited.limits[0].resetsAt = "2026-12-08T16:59:00Z";
    limited.limits[0].active = false;
    await page.evaluate((view) => window.__setBoardLimits(view, false), limited);
    await header.getByRole("button", { name: "Retry", exact: true }).click();
    const past = header.getByRole("button", { name: "Haiku 5.5 limited · reset passed, checking →", exact: true });
    await expect(past).toBeVisible();
    await expect(header.getByText("Limits unknown", { exact: true })).toHaveCount(0);

    const counts = () => page.evaluate(() => window.__boardRequests.filter(({ name }) => name === "api.limits").length);
    const before = await counts();
    await page.clock.fastForward(30_000);
    await expect.poll(counts).toBeGreaterThan(before);
    await expect(past).toBeVisible();

    await page.evaluate((view) => window.__setBoardLimits(view), boardLimitsView("limits-none"));
    await expect(past).toHaveCount(0);
    await expect(header.getByText("Limits unknown", { exact: true })).toHaveCount(0);
  });

  test("limit states are readable in the light theme", async ({ page }, info) => {
    await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "agents", width: 800, theme: "light", production: true });
    await section(page, "Agents").click();
    const region = agents(page);
    const add = region.getByRole("combobox", { name: "Add a fallback for Haiku 5.5" });
    await expect(add.locator("option:checked")).toHaveText("+");
    const agentBadges = await contrastRatios(region.getByText("Haiku 5.5 limited until 18:00", { exact: true }));
    const chainStates = await contrastRatios(region.getByText("limited until 18:00", { exact: true }));
    expect(Math.min(...agentBadges, ...chainStates), "Agents limits contrast").toBeGreaterThanOrEqual(4.5);
    await expectNoSideScroll(page);
    await page.screenshot({ path: info.outputPath("agents-light.png"), fullPage: true });

    await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "team-waiting-reset", width: 800, theme: "light", production: true });
    const waiting = page.getByRole("button", { name: /plan-build.*#52/ });
    const state = await contrastRatios(waiting.getByText(/waiting for a reset/));
    const reset = await contrastRatios(waiting.getByText("resets 18:00", { exact: true }));
    expect(Math.min(...state, ...reset), "Overview limits contrast").toBeGreaterThanOrEqual(4.5);
    await expectNoSideScroll(page);
    await waiting.screenshot({ path: info.outputPath("overview-light.png") });
  });

  test("one real Settings proposal writes every Agents draft only after sidebar confirmation", async ({ page, context }) => {
    const sidebar = await context.newPage();
    const env = await setup(page, sidebar, 1400, { scenario: "agents" });
    try {
      await section(page, "Agents").click();
      const region = agents(page);
      const ask = region.getByRole("tab", { name: "Ask me" });
      await ask.click();
      await region.getByRole("combobox", { name: "Add a chain" }).selectOption(model);
      await region.getByRole("combobox", { name: "Add a fallback for Codex · gpt-5.5-codex" }).selectOption(opus);
      const dialog = await phraseSheet(page, true);
      await dialog.getByRole("textbox", { name: "Limit phrase" }).fill(phrase);
      await dialog.getByRole("button", { name: "Add phrase", exact: true }).click();
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await expect(status(page)).toContainText("3 changes");
      await review(page).click();
      const card = sidebar.getByRole("region", { name: "Review settings change" });
      await expect(card).toBeVisible();
      await expect(card).toContainText("Codex · gpt-5.5-codex fallbacks");
      await expect(card).toContainText("Opus 5.5");
      await expect(card).not.toContainText(opus);
      await expect(ask).toBeDisabled();
      await expect(status(page)).toContainText("Waiting for your confirmation");
      const file = join(env.root, ".conductor/factory.json");
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await settingsRequests(page)).toEqual([{ name: "api.settingsReview", input: expect.objectContaining({
        projectId: "web", patches: expect.arrayContaining([
          { path: ["onLimit", "policy"], value: "ask" },
          { path: ["fallbacks", model], value: [opus] },
          { path: ["agents", "claude", "limitPhrases"], value: [phrase] },
        ]),
      }) }]);
      await page.getByRole("button", { name: "Open Conductor sidebar" }).click();
      expect(env.sidebarOpened).toBe(1);
      await card.getByRole("button", { name: "Confirm save" }).click();
      await expect(status(page)).toHaveText("Saved.");
      expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
        onLimit: { policy: "ask" }, fallbacks: { [model]: [opus] }, agents: { claude: { limitPhrases: [phrase] } },
      });
      await expect(card).toHaveCount(0);
      await expect(ask).toHaveAttribute("aria-selected", "true");
    } finally { await env.close(); await sidebar.close(); }
  });
});
