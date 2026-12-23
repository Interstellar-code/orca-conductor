import { expect, test, type Locator } from "@playwright/test";
import { expectLook, expectNoSideScroll, openRun, SIDEBAR_NOW } from "./harness";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { checkHistory, evidenceCalls, evidenceLook, historyStates } from "./evidence-harness";

for (const suffix of [...historyStates, "-loading"]) for (const theme of ["dark", "light"] as const) {
  const scene = `evidence-run${suffix}`;
  test(`${scene} ${theme}`, async ({ page }) => {
    await openRun(page, scene, theme);
    const section = page.getByRole("region", { name: "UI checks" });
    await checkHistory(section, suffix);
    expect(await evidenceCalls(page, "runEvidence")).toContainEqual({ runId: scene });
    await evidenceLook(section, scene, [400, 480, 560, ...BOARD_WIDTHS], theme);
    if (suffix === "-error") {
      await section.getByRole("button", { name: "Retry" }).click();
      await checkHistory(section, "");
    }
    if (!suffix) {
      await section.getByRole("button", { name: /Open screenshot: 1/ }).click();
      await section.getByRole("button", { name: /recording/ }).click();
      expect(await evidenceCalls(page, "evidenceOpen")).toEqual([{ runId: scene, id: "E1" }, { runId: scene, id: "E4" }]);
    }
  });
}

declare global {
  interface Window {
    __focused: string[];
  }
}

// Browser checks of the run report on the static harness (fake Orca, sample runs from dev/make-fixtures.ts).
// Structure is checked with ARIA snapshots and the look with screenshots; both live in tests/ui/__snapshots__ and are
// refreshed with npm run test:ui -- --update-snapshots=changed after a reviewed UI change; a missing reference fails. They do not prove live Orca behaviour.

for (const scene of ["run-skills", "run-skills-missing", "run-skills-none", "run-skills-replacement"] as const) {
  for (const width of [1400, 1100, 800]) for (const theme of ["dark", "light"] as const) test(`${scene} member skills at ${width} in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await openRun(page, scene, theme);
    const section = page.locator(".r-members");
    const members = section.locator(".r-member");
    const skills = members.locator(".r-member-skills");
    if (scene === "run-skills-none") {
      await expect(skills).toHaveCount(0);
      await expect(members.first()).not.toHaveAttribute("title", /Skills:/);
    } else {
      await expect(skills).toHaveCount(scene === "run-skills-replacement" ? 2 : 1);
      await expect(skills.first()).toContainText("Skills: impeccable, codegraph");
      await expect(members.first()).toHaveAttribute("title", /Skills: impeccable, codegraph/);
      if (scene === "run-skills-missing") {
        await expect(skills.first()).toContainText("codegraph (not installed)");
        await expect(skills.first().locator(".warn")).toHaveText("codegraph (not installed)");
        await expect(members.first()).toHaveAttribute("title", /codegraph \(not installed\)/);
      } else {
        await expect(skills.locator(".warn")).toHaveCount(0);
      }
      if (scene === "run-skills-replacement") {
        await expect(members.filter({ hasText: "Replacement" }).locator(".r-member-skills")).toContainText("impeccable, codegraph");
        await expect(section.locator(".r-member.retired .r-member-skills")).toContainText("impeccable, codegraph");
      }
    }
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    await expectNoSideScroll(page);
    const ref = `f19-${scene}-${width}-${theme}`;
    await expect(section).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
    await expectLook(page, section, `${ref}.png`);
  });
}

test.describe("F16.3 report member limits", () => {
  const scenes = ["limit-replaced", "limit-waiting", "limit-unknown-reset", "limit-two-replaced", "limit-lead-reassign", "limit-stopping", "retired-no-record"] as const;
  for (const scene of scenes) {
    for (const width of [1400, 1100, 800, 400, 480, 560]) {
      test(`${scene} at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await openRun(page, scene);
        const members = page.locator(".r-members");
        const legend = members.locator(".r-legend");
        const retired = members.locator(".r-member.retired").filter({ hasText: /^ui/ }).first();
        const replaced = scene === "limit-replaced" || scene === "limit-unknown-reset" || scene === "limit-two-replaced";
        const count = scene === "retired-no-record" ? 3 : scene === "limit-lead-reassign" || scene === "limit-stopping" ? 3 : 4;
        await expect(members.locator(".r-members-row .r-member:not(.retired)")).toHaveCount(count);
        await expect(members).toContainText(new RegExp(`Members\\s*${count}`));
        if (scene === "retired-no-record") {
          await expect(retired).toContainText("replaced");
          await expect(members).not.toContainText("out of credits");
          await expect(members).not.toContainText("usage limit");
          await expect(legend).toHaveCount(0);
        } else {
          await expect(legend.locator(":scope > span")).toContainText(["working", "idle", "needs you", "replaced", "out of credits"]);
          const idleMember = members.getByRole("button", { name: /^tester idle\b/ });
          const idleTone = await idleMember.locator(".r-member-dot").evaluate(dot => getComputedStyle(dot).backgroundColor);
          await expect(legend.locator(".r-legend-idle .dot")).toHaveCSS("background-color", idleTone);
          if (scene === "limit-waiting") {
            await expect(members).toContainText("Waiting for Haiku 5.5 to reset at 15:00.");
          } else {
            await expect(retired).toContainText(scene === "limit-stopping" ? "Out of credits · stopping" : "out of credits");
            await expect(retired).toContainText(scene === "limit-unknown-reset" ? "reset time unknown" : "resets 15:00");
            if (scene === "limit-lead-reassign") await expect(retired).toContainText("Tasks returned to the lead for reassignment.");
          }
          if (replaced) {
            await expect(members).toContainText(scene === "limit-two-replaced" ? "2 replaced" : "1 replaced");
            await expect(retired).toHaveClass(/r-member-replaced/);
            await expect(retired).toHaveCSS("border-style", "dashed");
            await expect(retired).toContainText("The fallback chain moved the role to Sonnet 5.5 as ui 2; its open tasks went with it.");
            await expect(members.locator(".r-member").filter({ hasText: "replaces ui" })).toContainText("ui 2");
            if (scene === "limit-two-replaced") {
              await expect(members.locator(".r-member.retired").filter({ hasText: /^docs/ })).toContainText("The fallback chain moved the role to Opus 5.5 as docs 2; its open tasks went with it.");
              await expect(members.locator(".r-member").filter({ hasText: "replaces docs" })).toContainText("docs 2");
            }
          } else {
            await expect(members).not.toContainText(/\d replaced|replaces ui/);
          }
        }
        const diagram = page.locator(".r-diagram").first();
        await expect(diagram).toBeVisible();
        if (scene === "retired-no-record") {
          await expect(diagram).not.toContainText("out of credits");
        } else {
          await expect(diagram).toContainText(scene === "limit-stopping" ? "Out of credits · stopping" : "out of credits");
          if (replaced) await expect(diagram.locator(".r-member-replaced").first()).toBeVisible();
        }
        await expectNoSideScroll(page);
        const name = `f163-report-${scene}-${width}`;
        await expect(members).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
        await expectLook(page, members, `${name}.png`);
        await expect(diagram).toMatchAriaSnapshot({ name: `${name}-diagram.aria.yml` });
        await expectLook(page, diagram, `${name}-diagram.png`);
      });
    }
  }
});

test.describe("Plan and signals panel (F5.5)", () => {
  const panel = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Plan and signals" });

  for (const run of ["f55-zero", "f55-feedback", "f55-legacy", "f55-non-template"]) {
    test(`${run}: structure and look`, async ({ page }) => {
      await openRun(page, run);
      await expect(panel(page)).toMatchAriaSnapshot({ name: `${run}.aria.yml` });
      await expectLook(page, panel(page), `${run}.png`);
    });
  }

  test("recorded zero shows 0, never Not recorded", async ({ page }) => {
    await openRun(page, "f55-zero");
    await expect(panel(page).getByRole("term").filter({ hasText: /^Seeded$/ }).locator("xpath=following-sibling::dd[1]")).toHaveText("0");
    await expect(panel(page).getByRole("term").filter({ hasText: /^Plan returns$/ }).locator("xpath=following-sibling::dd[1]")).toHaveText("0");
    await expect(panel(page)).not.toContainText("Not recorded");
  });

  test("a legacy run shows Not recorded and no template claim", async ({ page }) => {
    await openRun(page, "f55-legacy");
    await expect(panel(page)).toContainText("Not recorded");
    await expect(panel(page)).not.toContainText("Not from a plan template");
  });

  test("a non-template run with signals says so and shows its counts", async ({ page }) => {
    await openRun(page, "f55-non-template");
    await expect(panel(page)).toContainText("Not from a plan template");
    await expect(panel(page)).not.toContainText("Not recorded");
  });

  test("feedback opens, names member and Plugin, and counts dropped entries", async ({ page }) => {
    await openRun(page, "f55-feedback");
    const disclosure = panel(page).getByText(/^Send-back feedback \(\d+\)$/);
    await disclosure.click();
    await expect(panel(page)).toContainText("Plugin");
    await expect(panel(page)).toContainText("tester");
    await expect(panel(page)).toContainText("1 older feedback entry omitted");
    await expectLook(page, panel(page), "f55-feedback-open.png");
  });

  test("narrow 600 px: no sideways scroll, feedback open", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 1000 });
    await openRun(page, "f55-feedback");
    await panel(page).getByText(/^Send-back feedback/).click();
    await expectNoSideScroll(page);
    await expectLook(page, panel(page), "f55-feedback-narrow.png");
  });

  test("light theme", async ({ page }) => {
    await openRun(page, "f55-feedback", "light");
    await expectLook(page, panel(page), "f55-feedback-light.png");
  });
});

test.describe("Run outcome and archive (F2)", () => {
  for (const run of ["outcome-active", "outcome-done", "outcome-failed", "outcome-cancelled", "outcome-partial", "outcome-override", "outcome-long-note", "outcome-legacy", "outcome-archived"]) {
    test(`${run}: header structure and look`, async ({ page }) => {
      await openRun(page, run);
      const header = page.getByRole("banner");
      await expect(header).toMatchAriaSnapshot({ name: `${run}.aria.yml` });
      await expectLook(page, header, `${run}.png`);
    });
  }

  test("a stopped report shows the reason without a Stop control", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 1000 });
    await openRun(page, "outcome-stopped");
    const header = page.getByRole("banner");
    await expect(header.getByText("Stopped by you").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Stop|Review Stop)/ })).toHaveCount(0);
    await expectNoSideScroll(page);
    await expectLook(page, header, "outcome-stopped.png");
    await expect(header).toMatchAriaSnapshot({ name: "outcome-stopped.aria.yml" });
  });

  test("an archived run is marked read only", async ({ page }) => {
    await openRun(page, "outcome-archived");
    await expect(page.getByRole("banner")).toContainText("Archived · read only");
  });

  test("narrow 600 px: long outcome note does not scroll sideways", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 1000 });
    await openRun(page, "outcome-long-note");
    await expectNoSideScroll(page);
  });
});

test.describe("Factory report header (F11.5)", () => {
  const cases = [
    { suffix: "round-1", width: 600, theme: "dark", text: ["Active", "Round 1 of 2"] },
    { suffix: "round-2-checks", width: 600, theme: "dark", text: ["Closed", "Round 2 of 2", "waiting on checks"] },
    { suffix: "round-2-checks", width: 420, theme: "light", text: ["Closed", "Round 2 of 2", "waiting on checks"] },
    { suffix: "past-limit", width: 600, theme: "dark", text: ["Round 3, one past the limit"], past: true },
    { suffix: "round-4", width: 420, theme: "dark", text: ["Round 4, two past the limit"], past: true },
    { suffix: "taken-over", width: 600, theme: "light", text: ["Closed", "Cancelled", "Taken over by you"] },
    { suffix: "long-names", width: 420, theme: "dark", text: ["Round 4, two past the limit"], past: true },
    { suffix: "none", width: 600, theme: "dark", text: ["Active"], noFacts: true },
    { suffix: "archived", width: 420, theme: "dark", text: ["Closed", "Archived · read only", "Round 1 of 1"], noFacts: true },
    { suffix: "partial", width: 600, theme: "dark", text: ["item-46"], partial: true },
    { suffix: "historical", width: 600, theme: "dark", text: ["Original QA"] },
  ] as const;
  for (const { suffix, width, theme, text, ...flags } of cases) {
    const name = `factory-report-${suffix}-${width}-${theme}`;
    test(name, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await openRun(page, `factory-${suffix}`, theme, SIDEBAR_NOW);
      const header = page.getByRole("banner");
      for (const value of text) await expect(header).toContainText(value);
      if ("noFacts" in flags) {
        await expect(header.getByText("Work item", { exact: true })).toHaveCount(0);
        await expect(header.getByText("Where", { exact: true })).toHaveCount(0);
      } else {
        const item = suffix === "long-names" ? "Support intake escalation reference #46 with a long label" : suffix === "partial" ? "item-46" : "#46";
        await expect(header.getByText("Work item", { exact: true }).locator("xpath=following-sibling::dd")).toHaveText(item);
        if ("partial" in flags) {
          await expect(header.getByText("Where", { exact: true })).toHaveCount(0);
          await expect(header.getByText(/^Round /)).toHaveCount(0);
        } else {
          const where = suffix === "long-names" ? "Support escalations and customer engineering › Quality assurance and release verification" :
            suffix === "historical" ? "Support › Original QA" : "Support › QA";
          const fact = header.getByText("Where", { exact: true }).locator("xpath=following-sibling::dd");
          await expect(fact).toHaveText(where);
          await expect(fact).toHaveAttribute("title", where);
          await expect(fact.getByRole("link")).toHaveCount(0);
          await expect(fact.getByRole("button")).toHaveCount(0);
          await expect(header.getByText(/^Round /)).toHaveCount(1);
        }
      }
      if ("past" in flags) await expect(header.getByText(text[0], { exact: true })).toHaveAttribute("title", "Stage retry limit: 2.");
      if (suffix !== "round-2-checks") await expect(header.getByText("waiting on checks")).toHaveCount(0);
      await expectNoSideScroll(page);
      await expect(header).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
      await expectLook(page, header, `${name}.png`);
    });
  }
});

test("Answer opens the question in the existing Team board inbox", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 900 });
  await openRun(page, "question-pending");
  const header = page.locator(".r-head");
  const answer = header.getByRole("button", { name: "Answer ui 2 →" });
  await expect(answer).toBeVisible();
  await expect(header).toMatchAriaSnapshot({ name: "run-answer-pending.aria.yml" });
  await expectLook(page, header, "run-answer-pending.png");

  await answer.press("Enter");
  await expect(page.getByRole("tab", { name: /Team board/ })).toHaveAttribute("aria-selected", "true");
  const question = page.locator(".r-post").filter({ hasText: "Which dark-mode tokens should the toggle label use?" });
  await expect(question).toBeFocused();
  await expect(question).toBeInViewport();
  await expectLook(page, question, "run-answer-question.png");
  await expectNoSideScroll(page);

  const focused = () => page.evaluate(() => window.__focused);
  expect(await focused()).toEqual([]);
  await page.locator(".r-inbox").getByRole("button", { name: "ui 2", exact: true }).click();
  await expect.poll(focused).toEqual(["term_ui"]);
});

for (const run of ["question-answered", "question-archived", "question-closed"]) {
  test(`${run} does not offer a reply shortcut`, async ({ page }) => {
    await openRun(page, run);
    const header = page.locator(".r-head");
    await expect(header.getByRole("heading", { name: "Dark mode for the settings page" })).toBeVisible();
    await expect(header.getByRole("button", { name: /^Answer / })).toHaveCount(0);
  });
}

test("standalone Where opens Support QA in the board editor", async ({ page }) => {
  await openBoardPage(page, { production: true });
  const boardHarness = page.url();
  await openRun(page, "factory-round-1");
  await page.goto(`${page.url()}&reportLinks=ready&boardHarness=${encodeURIComponent(boardHarness)}`);
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Support › QA →" }).click();
  const board = await popup;
  const stage = board.getByRole("complementary", { name: "QA" });
  await expect(stage.getByText("Check patch")).toBeVisible();
  await expect(board.getByRole("button", { name: /Back to Runs/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Reviewer effort not passed to the OMP agent" })).toBeVisible();
});

test("standalone links open the run's trusted project and show host rejection", async ({ page }) => {
  await openRun(page, "factory-round-1");
  await page.goto(`${page.url()}&reportLinks=ready`);
  await page.getByRole("button", { name: "Support › QA →" }).click();
  await page.getByRole("button", { name: "web →" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __boardOpenRequests: unknown[] }).__boardOpenRequests)).toEqual([
    { route: { tab: "workstreams", workstream: "support", block: "qa" }, projectId: "project-b" },
    { route: { tab: "teams", team: ".conductor/teams/web.team.json" }, projectId: "project-b" },
  ]);
  await expect(page.getByRole("alert")).toContainText("Board refused");
});

test("standalone report shows an opener transport failure", async ({ page }) => {
  await openRun(page, "factory-round-1");
  await page.goto(`${page.url()}&reportLinks=transport`);
  await page.getByRole("button", { name: "web →" }).click();
  await expect(page.getByRole("alert")).toContainText("Transport failed");
});

test("standalone report does not link without a trusted resolved project", async ({ page }) => {
  await openRun(page, "factory-round-1");
  await page.goto(`${page.url()}&reportLinks=missing`);
  await expect(page.getByRole("button", { name: /Support › QA|web →/ })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __boardOpenRequests: unknown[] }).__boardOpenRequests)).toEqual([]);
});

test("standalone legacy report does not trust project metadata in the document", async ({ page }) => {
  await openRun(page, "factory-round-1");
  await page.goto(`${page.url()}&doc=${encodeURIComponent(JSON.stringify({ agentTeamRun: "factory-round-1", projectId: "project-b" }))}`);
  await expect(page.getByRole("button", { name: /Support › QA|web →/ })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __boardOpenRequests: unknown[] }).__boardOpenRequests)).toEqual([]);
});

for (const [width, message] of [[1400, "Orca could not show that terminal."], [480, "Terminal handle is stale."]] as const) {
  test(`${width}px a terminal that cannot be shown says why: ${message}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openRun(page, "question-pending");
    await page.evaluate((reason) => { (window as unknown as { __focusError: string }).__focusError = reason; }, message);
    const alert = page.getByRole("alert");
    const fails = async (target: Locator) => {
      await expect(alert).toHaveCount(0);
      await target.click();
      await expect(alert).toHaveText(`Could not open the terminal: ${message}`);
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expectNoSideScroll(page);
      await alert.getByRole("button", { name: "Dismiss" }).click();
      await expect(alert).toHaveCount(0);
    };
    await fails(page.locator(".r-head-facts button.r-party-tag"));
    await fails(page.locator(".r-members .r-member").filter({ hasText: "ui 2" }));
    await fails(page.locator(".r-diagram").locator("button.r-party, button.r-party-chip").filter({ hasText: "ui 2" }));
    await page.getByRole("tab", { name: /Team board/ }).click();
    const chip = page.locator(".r-inbox").getByRole("button", { name: "ui 2", exact: true });
    await fails(chip);
    await chip.click();
    await expectLook(page, alert, `run-focus-error-${width}.png`);
    await expect(alert).toMatchAriaSnapshot({ name: `run-focus-error-${width}.aria.yml` });
    // A later click that works clears the message.
    await page.evaluate(() => { (window as unknown as { __focusError: string }).__focusError = ""; });
    await chip.click();
    await expect(alert).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__focused)).toEqual(["term_ui"]);
  });
}

test("an older terminal failure never replaces what a newer click did", async ({ page }) => {
  await openRun(page, "question-pending");
  type Focus = { __focusError: string; __holdNextFocus: boolean; __failHeldFocus(reason: string): void };
  const click = () => page.locator(".r-head-facts button.r-party-tag").click();
  const hold = () => page.evaluate(() => { (window as unknown as Focus).__holdNextFocus = true; });
  const fail = (reason: string) => page.evaluate((text) => { (window as unknown as Focus).__failHeldFocus(text); }, reason);
  const alert = page.getByRole("alert");
  // The newer click works: the older failure stays quiet.
  await hold();
  await click();
  await click();
  await expect.poll(() => page.evaluate(() => window.__focused.length)).toBe(1);
  await fail("Older failure.");
  await expect(alert).toHaveCount(0);
  // The newer click fails: its reason stays.
  await hold();
  await click();
  await page.evaluate(() => { (window as unknown as Focus).__focusError = "Newer failure."; });
  await click();
  await expect(alert).toContainText("Newer failure.");
  await fail("Older failure.");
  await expect(alert).toContainText("Newer failure.");
  await expect(alert).not.toContainText("Older failure.");
});

test("a terminal error does not come back after opening another run", async ({ page }) => {
  await openRun(page, "question-pending");
  const open = (id: string) => page.evaluate((run) => { (window as unknown as { __openRunDocument(id: string): void }).__openRunDocument(run); }, id);
  await page.evaluate(() => { (window as unknown as { __focusError: string }).__focusError = "Terminal handle is stale."; });
  await page.locator(".r-head-facts button.r-party-tag").click();
  await expect(page.getByRole("alert")).toContainText("Terminal handle is stale.");
  await open("outcome-done");
  await expect(page.locator(".r-head")).toContainText("outcome-done");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await open("question-pending");
  await expect(page.locator(".r-head")).toContainText("question-pending");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a missing run shows the not-found message", async ({ page }) => {
  await openRun(page, "f55-missing");
  await expect(page.getByText("Run f55-missing was not found.")).toBeVisible();
});
