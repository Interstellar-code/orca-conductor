import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import type { limitsApprovalHost as LimitsApprovalHost } from "../../dev/limits-approval-host";
import { expect, test, type Page } from "@playwright/test";
import { APPROVALS_DESIGN_FIXTURES, APPROVALS_FIXTURES, LIMIT_APPROVALS_FIXTURES } from "../fixtures/approvals-view";
import { expectLook, expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";
import { cardStates, checkCard, evidenceCalls, evidenceLook } from "./evidence-harness";

for (const scene of cardStates) for (const theme of ["dark", "light"] as const) {
  test(`${scene} sidebar ${theme}`, async ({ page }) => {
    await openSidebar(page, { tab: "Approvals", width: 480, theme, params: { approvals: `worker:${scene}` } });
    const card = panel(page).getByRole("article");
    await checkCard(card, scene);
    if (scene === "ui-check") {
      const recording = card.getByRole("button", { name: "▶ 12 s recording" });
      await expect(recording).toHaveCSS("border-top-width", "0px");
      await expect(recording).toHaveCSS("text-decoration-line", "underline");
    }
    const send = card.getByRole("button", { name: "Send back", exact: true });
    if (scene === "ui-check-send-back") {
      await card.getByText("Send back to the team").click();
      const note = card.getByRole("textbox", { name: /Send back note/ });
      await note.fill("   ");
      await expect(send).toBeDisabled();
      expect(await evidenceCalls(page, "sendBackCard")).toEqual([]);
      await note.fill("Fix the clipped label.");
    }
    if (scene === "ui-check-refused") {
      await card.getByText("Pass it").click();
      await expect(panel(page)).toContainText("This card has changed. Check it again.");
      await expect(card.getByText("Pass it")).toBeEnabled();
    }
    if (scene === "ui-check-open-fails") {
      await card.getByRole("button", { name: /Open screenshot: 1/ }).click();
      await expect(card).toContainText("Could not open it on this Mac: No application available.");
    }
    await evidenceLook(scene === "ui-check-refused" ? panel(page) : card, `sidebar-${scene}`, SIDEBAR_WIDTHS, theme);
    if (scene === "ui-check-send-back") {
      await send.click();
      expect(await evidenceCalls(page, "sendBackCard")).toEqual([expect.objectContaining({ note: "Fix the clipped label." })]);
      await expect(panel(page)).toContainText("Sent back with your note.");
    }
    if (scene === "ui-check-none") {
      await card.getByText("Pass it").click();
      await expect(panel(page)).toContainText("Nothing waiting on you");
      expect(await evidenceCalls(page, "approveCard")).toEqual([expect.objectContaining({ cardId: "ui-check:R8B9E4100:T3:1" })]);
    }
  });
}

const panel = (page: Page) => page.getByRole("tabpanel", { name: /^Approvals/ });
const open = (page: Page, approvals: string, params: Record<string, string> = {}, width = 480) =>
  openSidebar(page, { tab: "Approvals", width, params: { approvals, ...params } });
interface ApprovalHarness {
  __approvalRequests: { name: string; input: Record<string, unknown> }[];
  __limitsRequests: { name: string; input: Record<string, unknown> }[];
  __setApprovalFault(kind: string, fault: string): void;
  orca: { plugin: { request(method: string, input: unknown): Promise<unknown> } };
}
const requests = (page: Page) => page.evaluate(() => {
  const host = window as unknown as ApprovalHarness;
  return host.__approvalRequests;
});
const workerCalls = async (page: Page, name: string) => (await requests(page)).filter((row) => row.name === `api.${name}`).map(({ input }) => input);
const approvalAria = (name: string) => readFileSync(`tests/ui/__snapshots__/approvals/${name}.aria.yml`, "utf8");

for (const width of [1400, 1100, 800]) for (const theme of ["dark", "light"] as const) {
  test(`skill-missing sidebar at ${width}px in ${theme}`, async ({ page }) => {
    await openSidebar(page, { tab: "Approvals", width, theme, params: { approvals: "worker:skill-missing" } });
    const card = panel(page).getByRole("article").filter({ hasText: "skill impeccable is not installed" });
    await expect(card).toContainText("Install it and Rescan, then retry.");
    await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeEnabled();
    await expect(card.getByRole("button", { name: "Take over", exact: true })).toBeEnabled();
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    await expectNoSideScroll(page);
    const ref = `f19-sidebar-skill-missing-${width}-${theme}`;
    await expect(card).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
    await expectLook(page, card, `${ref}.png`);
  });
}

test("M5 escalation-stalled sidebar card", async ({ page }) => {
  await open(page, "worker:escalation-stalled");
  const card = panel(page).getByRole("article").filter({ hasText: "No progress for 45 min" });
  await expect(card).toContainText("Escalation · Development › Test");
  await expect(card).toContainText("No progress for 45 min; 2 nudges got no answer.");
  await expect(card.getByRole("button", { name: "Take over", exact: true })).toBeEnabled();
  await expect(card.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
  await expect(card).not.toContainText(/usage limit|reset|Jev|Daily digest/i);
  await expect(card).toMatchAriaSnapshot({ name: "sidebar-escalation-stalled.aria.yml" });
  await expectLook(page, card, ["approvals", "sidebar-escalation-stalled.png"]);
  for (const width of SIDEBAR_WIDTHS) {
    await page.setViewportSize({ width, height: 1000 });
    await expectNoSideScroll(page);
  }
});

test.describe("F16.3 limits approvals", () => {
  for (const [scenario, fixture] of Object.entries(LIMIT_APPROVALS_FIXTURES)) {
    for (const width of [1400, 1100, 800]) {
      test(`${scenario} at ${width}px`, async ({ page }) => {
        await open(page, `worker:${scenario}`, {}, width);
        const queue = panel(page);
        const card = fixture.cards[0];
        const article = queue.getByRole("article", { name: card.title, exact: true });
        await expect(article).toBeVisible();
        await expect(article).toContainText(card.summary);
        if (scenario === "out-of-credits") {
          await expect(article).toContainText("No model in the chain is free. Earliest reset 18:00.");
          await expect(article.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
          await expect(article.getByRole("button", { name: "Take over" })).toBeEnabled();
        }
        if (scenario === "held-for-you") {
          await expect(article.getByText("Held for you", { exact: true })).toBeVisible();
          await expect(article.getByRole("button", { name: "Retry on Opus 5.5" })).toBeEnabled();
          await expect(article.getByRole("button", { name: "Take over" })).toBeEnabled();
          await expect(article.locator("strong").filter({ hasText: "Held for you" })).toHaveAttribute("style", /--c-reports/);
          const view = await page.evaluate(async () => {
            const harness = window as unknown as ApprovalHarness;
            return harness.orca.plugin.request("api.approvals", { projectId: "project" });
          });
          expect(view).toMatchObject({ counts: { escalated: 0, byKind: { held: 1 } } });
        }
        if (scenario === "retry-refused") {
          await article.getByRole("button", { name: "Retry on Opus 5.5" }).click();
          await expect(article.getByText("Orca refused to start Opus 5.5. The item is still waiting.")).toBeVisible();
        }
        await expectNoSideScroll(page);
        await expect(queue).toMatchAriaSnapshot({ name: `f163-${scenario}-${width}.aria.yml` });
        await expectLook(page, queue, ["approvals", `f163-${scenario}-${width}.png`]);
      });
    }
  }

  for (const [scenario, action] of [["out-of-credits", "retry"], ["held-for-you", "retry"], ["held-for-you", "take-over"], ["escalation-stalled", "take-over"], ["skill-missing", "retry"], ["skill-missing", "take-over"]] as const) {
    test(`${scenario} ${action} reaches the real worker`, async ({ page }) => {
      const root = await mkdtemp(join(tmpdir(), "limits-approval-ui-"));
      try {
        const bundle = join(root, "host.mjs");
        buildSync({ entryPoints: ["dev/limits-approval-host.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
        // Playwright's loader cannot import worker JSON; the isolated Node bundle is created at runtime.
        const { limitsApprovalHost } = await import(pathToFileURL(bundle).href) as { limitsApprovalHost: typeof LimitsApprovalHost };
        const host = await limitsApprovalHost(join(root, "project"), scenario);
        await page.exposeFunction("__limitsWorker", (name: string, input: unknown) => host.request(name, input));
        // Reuse the real-worker bridge without changing its existing fixture routing.
        await open(page, `worker:${scenario === "skill-missing" ? "held-for-you" : scenario}`);
        const article = panel(page).getByRole("article").first();
        await expect(article).toBeVisible();
        if (scenario === "skill-missing") {
          await expect(article).toContainText("skill impeccable is not installed");
          await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
          await expectNoSideScroll(page);
        }
        if (action === "retry") {
          await article.getByRole("button", { name: scenario === "skill-missing" ? "Retry" : "Retry on Opus 5.5", exact: true }).click();
        } else {
          await article.getByRole("button", { name: "Take over", exact: true }).click();
          await article.getByRole("group", { name: /^Take over .*leave the worktree/ }).getByRole("button", { name: "Take over", exact: true }).click();
        }
        await expect(article).toHaveCount(0);
        expect(host.results).toMatchObject([{ ok: true }]);
        if (action === "retry") await expect(panel(page).getByText(/Retry accepted/)).toHaveCount(1);
        const calls = await page.evaluate(() => {
          const harness = window as unknown as ApprovalHarness;
          return harness.__limitsRequests;
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ name: action === "retry" ? "api.retryCard" : "api.takeOverCard",
          input: { projectId: "project", ...(action === "retry" && scenario !== "skill-missing" && { model: "claude:claude-opus-5-5" }) } });
        if (action === "retry") {
          expect(host.launches).toHaveLength(1);
          expect(host.launches[0]).toMatchObject({ item: { id: host.itemId } });
          if (scenario === "skill-missing") {
            expect(calls[0].input).not.toHaveProperty("model");
          } else {
            expect(host.launches[0]).toMatchObject({ model: { agent: "claude", model: "claude-opus-5-5" }, cause: "limit" });
            expect(host.run()).toMatchObject({ status: "closed", endReason: "replaced" });
          }
        } else {
          expect(host.launches).toHaveLength(0);
          expect(host.closed).toContain("old-lead");
          expect(host.run()).toMatchObject({ status: "closed", endReason: "taken-over" });
          expect(await host.item()).toMatchObject({ status: "needs", flow: { takenOver: { cleanup: { finished: true } } } });
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  for (const scenario of ["retry-on", "retry-plain", "retry-refused"] as const) {
    test(`${scenario} sends only the worker's model and keeps refusals`, async ({ page }) => {
      await open(page, `worker:${scenario}`);
      const card = LIMIT_APPROVALS_FIXTURES[scenario].cards[0];
      const article = panel(page).getByRole("article", { name: card.title, exact: true });
      await article.getByRole("button", { name: scenario === "retry-plain" ? "Retry" : "Retry on Opus 5.5", exact: true }).click();
      if (scenario === "retry-refused") {
        await expect(article).toBeVisible();
        await expect(article.getByText("Orca refused to start Opus 5.5. The item is still waiting.")).toBeVisible();
      } else await expect(article).toHaveCount(0);
      const calls = await page.evaluate(() => {
        const host = window as unknown as ApprovalHarness;
        return host.__limitsRequests;
      });
      expect(calls).toEqual([{ name: "api.retryCard", input: {
        projectId: "project", cardId: card.id, revision: card.revision,
        ...(scenario !== "retry-plain" && { model: "claude:claude-opus-5-5" }),
      } }]);
    });
  }
});

test("parked work can be returned only after confirmation and refreshes the list", async ({ page }) => {
  await open(page, "empty", { takenOver: "yes" });
  const row = panel(page).getByRole("article", { name: "#42 Fix checkout" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Return to factory" }).click();
  await expect(row.getByText(/Return .* to the factory/)).toBeVisible();
  await row.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Return to factory" }).click();
  await row.getByRole("button", { name: "Confirm return" }).click();
  await expect(row).toHaveCount(0);
  await expect(panel(page).getByText("Returned to the block.")).toBeVisible();
  expect(await workerCalls(page, "returnToFactory")).toEqual([{ projectId: "project", itemId: "W42", seq: 7 }]);
});

test("unavailable parked work explains why it cannot be returned", async ({ page }) => {
  await open(page, "empty", { takenOver: "disabled" });
  const row = panel(page).getByRole("article", { name: "#42 Fix checkout" });
  await expect(row.getByText("The worktree is still in use.")).toBeVisible();
  await expect(row.getByRole("button", { name: "Return to factory" })).toBeDisabled();
});

test("return refusals retain the item and show the worker's reason", async ({ page }) => {
  await open(page, "empty", { takenOver: "refused" });
  const row = panel(page).getByRole("article", { name: "#42 Fix checkout" });
  await row.getByRole("button", { name: "Return to factory" }).click();
  await row.getByRole("button", { name: "Confirm return" }).click();
  await expect(panel(page).getByText("This item changed.")).toBeVisible();
  await expect(row).toBeVisible();
});

test("returning to inbox reports the actual destination", async ({ page }) => {
  await open(page, "empty", { takenOver: "inbox" });
  const row = panel(page).getByRole("article", { name: "#42 Fix checkout" });
  await row.getByRole("button", { name: "Return to factory" }).click();
  await row.getByRole("button", { name: "Confirm return" }).click();
  await expect(panel(page).getByText("Returned to the inbox.")).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("parked work read failures are visible and retryable", async ({ page }) => {
  await open(page, "empty", { takenOver: "read-error" });
  const section = panel(page).getByRole("region", { name: "Taken over by you" });
  await expect(section.getByText("Parked work is unavailable.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Retry" })).toBeVisible();
});

for (const [family, fixtures] of [["worker", APPROVALS_FIXTURES], ["design", APPROVALS_DESIGN_FIXTURES]] as const) {
  for (const [key, fixture] of Object.entries(fixtures)) for (const width of SIDEBAR_WIDTHS) {
    test(`${family}:${key} at ${width}px`, async ({ page }) => {
      await open(page, `${family}:${key}`, {}, width);
      const queue = panel(page);
      const original = "cards" in fixture ? fixture : APPROVALS_FIXTURES.factory;
      if (key === "noFocusedProject") {
        await expect(queue.getByText(/^No project is focused/)).toBeVisible();
        expect(await workerCalls(page, "approvals")).toEqual([]);
      } else {
        if (key === "filteredUI") await queue.getByRole("button", { name: "UI", exact: true }).click();
        const count = original.counts.waitingOnYou;
        await expect(queue.getByRole("heading", { name: original.counts.byFilter.all ? new RegExp(`^${count} waiting`) : "Nothing waiting on you" })).toBeVisible();
        await expect(queue.getByRole("article")).toHaveCount(original.cards.length);
        for (const card of original.cards) await expect(queue.getByRole("article", { name: card.title, exact: true })).toBeVisible();
        await expect(queue.getByText("shot 1", { exact: true })).toHaveCount(0);
        if (key === "summary") {
          const summary = await page.evaluate(() => {
            const host = window as unknown as ApprovalHarness;
            return host.orca.plugin.request("api.factorySummary", { projectId: "project" });
          });
          expect(summary).toMatchObject({
            intake: APPROVALS_FIXTURES.summary.intake,
            waitingOnYou: original.counts.waitingOnYou,
          });
        }
      }
      await expect(queue.getByText(/Decided by Jev|Retry on another model|Open factory|See all|Workstreams/i)).toHaveCount(0);
      await expectNoSideScroll(page);
      await expect(queue).toMatchAriaSnapshot(approvalAria(`${family}-${key}-${width}`));
      if (width === 480) {
        await page.setViewportSize({ width, height: 1500 });
        await expectLook(page, queue, ["approvals", `${family}-${key}.png`]);
      }
    });
  }
}

for (const width of SIDEBAR_WIDTHS) {
  test(`long title and actions wrap at ${width}px`, async ({ page }) => {
    await open(page, "design:sidebar", { open: "long" }, width);
    const queue = panel(page);
    await expect(queue.getByRole("article", { name: /Long approval title/ })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(queue).toMatchAriaSnapshot(approvalAria(`long-${width}`));
    if (width === 480) {
      await page.setViewportSize({ width, height: 1500 });
      await expectLook(page, queue, ["approvals", "long.png"]);
    }
  });
}

for (const width of SIDEBAR_WIDTHS) {
  test(`expanded Coming up at ${width}px`, async ({ page }) => {
    await open(page, "worker:factory", {}, width);
    const queue = panel(page);
    const toggle = queue.getByRole("button", { name: "Coming up", exact: true });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const entry = queue.getByRole("listitem").filter({ hasText: "Rebrand Ensemble to Conductor" });
    await expect(entry.getByText("Release gate", { exact: true })).toHaveCount(1);
    await expect(entry.getByText("Reaches you after QA", { exact: true })).toBeVisible();
    await expect(entry.getByText("plan-build is at 4 of 11 tasks", { exact: true })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(queue).toMatchAriaSnapshot(approvalAria(`coming-up-${width}`));
    if (width === 480) {
      await page.setViewportSize({ width, height: 1500 });
      await expectLook(page, queue, ["approvals", "coming-up.png"]);
    }
  });
}

test("returning from an empty UI filter preserves worker order and count", async ({ page }) => {
  await open(page, "worker:filteredUI");
  const queue = panel(page);
  const titles = queue.getByRole("article").locator("strong").filter({ hasText: /#\d+/ });
  const order = APPROVALS_FIXTURES.factory.cards.map(({ title }) => title);
  await expect(titles).toHaveText(order);
  await queue.getByRole("button", { name: "UI", exact: true }).click();
  await expect(queue.getByText("No approvals match this filter.")).toBeVisible();
  await queue.getByRole("button", { name: "Show all", exact: true }).click();
  await expect(titles).toHaveText(order);
  await expect(queue.getByRole("heading", { name: /^2 waiting/ })).toBeVisible();
  await queue.getByRole("button", { name: "Coming up" }).click();
  await expect(queue.getByRole("button", { name: "Coming up" })).toHaveAttribute("aria-pressed", "true");
  await expect(queue.getByText("Reaches you after QA")).toBeVisible();
});

for (const [failure, count] of [["incomplete", 3], ["incomplete-empty", 0]] as const) {
  test(`${failure} never claims the queue is empty`, async ({ page }) => {
    await open(page, "worker:factory", { fail: failure });
    const queue = panel(page);
    await expect(queue.getByRole("heading", { name: "Waiting count unavailable" })).toBeVisible();
    await expect(queue.getByText("Some approvals could not be loaded")).toBeVisible();
    await expect(queue.getByRole("article")).toHaveCount(count);
    await expect(queue.getByText(/Nothing waiting|No approvals match/)).toHaveCount(0);
  });
}

test("the ordinary slice is capped at 50 without changing the total", async ({ page }) => {
  await open(page, "worker:factory", { open: "off-page" });
  await expect(panel(page).getByRole("article")).toHaveCount(50);
  await expect(panel(page).getByText("Showing the oldest 50 of 51 cards in this filter.")).toBeVisible();
});

test("a failed refresh retains the last same-scope cards", async ({ page }) => {
  await open(page, "worker:factory");
  await expect(panel(page).getByRole("article")).toHaveCount(3);
  await page.evaluate(() => {
    const host = window as unknown as ApprovalHarness;
    host.__setApprovalFault("list", "list-error");
  });
  await expect(panel(page).getByRole("alert")).toContainText("Showing the last loaded view");
  await expect(panel(page).getByRole("article")).toHaveCount(3);
});

const actionCases = [
  ["sidebar", "confirmBriefCard", "Confirm and start", "confirm-brief"],
  ["releaseShip", "approveCard", "I released it", "approve"],
  ["sidebar", "retryCard", "Retry", "retry"],
  ["retry-plain", "retryCard", "Retry", "retry"],
  ["decisionRoute", "answerDecision", "Answer no", "answer-no"],
  ["decisionRoute", "routeCard", "Pick a route", "route"],
] as const;
for (const [fixture, handler, label, action] of actionCases) {
  test(`${handler} sends the displayed selector and revision (${fixture})`, async ({ page }) => {
    await open(page, `worker:${fixture}`);
    const dataset = fixture === "retry-plain" ? LIMIT_APPROVALS_FIXTURES[fixture] : APPROVALS_FIXTURES[fixture];
    const card = dataset.cards.find(({ actions }) => actions.some(({ name }) => name === action))!;
    const article = panel(page).getByRole("article", { name: card.title, exact: true });
    const button = article.getByRole("button", { name: label, exact: true });
    let body = {};
    if (handler === "routeCard") {
      await expect(button).toBeDisabled();
      const { workstream, block, label } = card.route!.choices[1];
      await article.getByLabel("Route destination").selectOption({ label });
      body = { destination: { workstream, block } };
    }
    if (handler === "answerDecision") body = { answer: "no" };
    if (handler === "retryCard" && card.retryModel !== null) body = { model: card.retryModel };
    await button.click();
    await expect(article).toHaveCount(0);
    expect(await workerCalls(page, handler)).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, ...body }]);
  });
}

test("Send back requires a note; committed loss refreshes before Undo", async ({ page }) => {
  await open(page, "worker:factory", { fail: "lost" });
  const card = APPROVALS_FIXTURES.factory.cards.find(({ kind }) => kind === "plan-gate")!;
  const article = panel(page).getByRole("article", { name: card.title, exact: true });
  await article.getByRole("button", { name: "Send back" }).click();
  const note = article.getByRole("textbox", { name: "Send back note" });
  await note.fill("   ");
  await expect(article.getByRole("button", { name: "Send back" }).last()).toBeDisabled();
  await note.fill("  Add a rollback step.  ");
  await article.getByRole("button", { name: "Send back" }).last().click();
  await expect(panel(page).getByRole("alert")).toContainText("The outcome is unknown");
  await expect(article).toHaveCount(0);
  expect(await workerCalls(page, "sendBackCard")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, note: "Add a rollback step." }]);
  await page.evaluate(() => {
    const host = window as unknown as ApprovalHarness;
    host.__setApprovalFault("action", "none");
  });
  await panel(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel(page).getByText("Undone. The card is back in the queue.")).toBeVisible();
  await expect(article).toBeVisible();
  expect(await workerCalls(page, "undoLast")).toEqual([{ projectId: "project", actionId: "action-1" }]);
});

test("a saved Approve and Undo say when some activity records are still pending, never that they failed (#326)", async ({ page }) => {
  await open(page, "worker:factory", { fail: "audit-pending" });
  const card = APPROVALS_FIXTURES.factory.cards.find(({ kind }) => kind === "plan-gate")!;
  const article = panel(page).getByRole("article", { name: card.title, exact: true });
  await article.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(panel(page).getByText("Some activity records are still pending")).toBeVisible();
  await expect(article).toHaveCount(0);
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel(page).getByText("Gate action undone; some activity records are still pending")).toBeVisible();
  await expect(article).toBeVisible();
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
});

test("brief confirmation separates save, notification and start", async ({ page }) => {
  await open(page, "worker:sidebar", { fail: "brief-partial" });
  await panel(page).getByRole("button", { name: "Confirm and start" }).click();
  await expect(panel(page).getByText("Brief saved. Lead not notified. Run not started.")).toBeVisible();
});

for (const width of SIDEBAR_WIDTHS) {
  test(`Take over confirms in the card and preserves the journaled checkout at ${width}px`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => Object.assign(window, { __copiedPath: value }),
      } });
    });
    await open(page, "worker:sidebar", { fail: "cleanup-partial", open: "editor-refused" }, width);
    const card = APPROVALS_FIXTURES.sidebar.cards.find(({ kind }) => kind === "escalation")!;
    const article = panel(page).getByRole("article", { name: card.title, exact: true });
    const takeOver = article.getByRole("button", { name: "Take over", exact: true }).first();
    const confirmation = article.getByRole("group", { name: /^Take over .*leave the worktree/ });
    await takeOver.click();
    await expect(confirmation).toBeVisible();
    await expectNoSideScroll(page);
    await expect(confirmation).toMatchAriaSnapshot(approvalAria(`take-over-confirm-${width}`));
    if (width === 480) await expectLook(page, confirmation, ["approvals", "take-over-confirm.png"]);
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    expect(await workerCalls(page, "takeOverCard")).toEqual([]);
    await takeOver.click();
    await confirmation.getByRole("button", { name: "Take over", exact: true }).click();

    const queue = panel(page);
    const edit = queue.getByRole("button", { name: "Open in editor" });
    const copy = queue.getByRole("button", { name: "Copy path" });
    await expect(queue.getByText(/Cleanup did not finish/)).toBeVisible();
    await expect(edit).toHaveCount(1);
    await expect(copy).toHaveCount(1);
    expect(await workerCalls(page, "takeOverCard")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision }]);

    await page.getByRole("tab", { name: "Runs", exact: true }).click();
    await page.getByRole("tab", { name: /^Approvals/ }).click();
    const path = queue.getByText(card.worktreePath!, { exact: true });
    await expect(path).toBeVisible();
    await expect(queue.getByText(/Cleanup did not finish/)).toHaveCount(0);
    await expect(edit).toHaveCount(1);
    await expect(copy).toHaveCount(1);
    const notice = queue.getByRole("status").filter({ has: page.getByText(card.worktreePath!, { exact: true }) });
    await expectNoSideScroll(page);
    await expect(notice).toMatchAriaSnapshot(approvalAria(`take-over-journal-${width}`));
    if (width === 480) await expectLook(page, notice, ["approvals", "take-over-journal.png"]);
    await copy.click();
    await expect(queue.getByText("Path copied.")).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { __copiedPath?: string }).__copiedPath)).toBe(card.worktreePath);
    await edit.click();
    await expect(queue.getByText(/Could not open the worktree/)).toBeVisible();
    expect(await workerCalls(page, "openWorktree")).toEqual([{ workspaceId: "take-over-workspace", path: card.worktreePath }]);
  });
}

for (const failure of ["stale", "gone", "note-required", "unsupported", "not-owner", "final", "grant-failed", "host-failed", "failed"]) {
  test(`${failure} refusal keeps the card and refreshes`, async ({ page }) => {
    await open(page, "worker:releaseShip", { fail: failure });
    await panel(page).getByRole("button", { name: "I released it" }).click();
    await expect(panel(page).getByRole("alert")).not.toContainText("outcome is unknown");
    await expect(panel(page).getByRole("article")).toHaveCount(1);
    await expect.poll(async () => (await workerCalls(page, "approvals")).filter(({ limit }) => limit !== 1).length).toBeGreaterThan(1);
  });
}

test("Open verifies scope and uses only the returned run id", async ({ page }) => {
  await open(page, "worker:sidebar", { open: "report-refused" });
  const card = APPROVALS_FIXTURES.sidebar.cards.find(({ kind }) => kind === "escalation")!;
  await panel(page).getByRole("article", { name: card.title, exact: true }).getByRole("button", { name: "Open", exact: true }).click();
  await expect(panel(page).getByRole("alert")).toContainText("Could not open the run report");
  expect(await workerCalls(page, "openApprovalLink")).toEqual([{ projectId: "project", cardId: card.id, revision: card.revision, kind: "run" }]);
  expect(await workerCalls(page, "openReport")).toEqual([{ runId: card.run!.id }]);
});

test("an All-projects action and its Undo use only the global selector", async ({ page }) => {
  await open(page, "worker:releaseShip", { open: "alternate-project" });
  await expect(panel(page).getByRole("article")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(panel(page).getByRole("article")).toHaveCount(2);
  const alternate = APPROVALS_FIXTURES.decisionRoute.cards[0];
  const other = panel(page).getByRole("article", { name: alternate.title, exact: true });
  await other.getByRole("button", { name: "Answer no", exact: true }).click();
  await expect(other).toHaveCount(0);
  expect(await workerCalls(page, "answerDecision")).toEqual([{
    allProjects: true, cardId: "alternate-project-card", revision: alternate.revision, answer: "no",
  }]);
  const release = APPROVALS_FIXTURES.releaseShip.cards[0];
  const card = panel(page).getByRole("article", { name: release.title, exact: true });
  await card.getByRole("button", { name: "I released it", exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(await workerCalls(page, "approveCard")).toEqual([{
    allProjects: true, cardId: release.id, revision: release.revision,
  }]);
  await expect(panel(page).getByText("You can undo this until the next block starts.")).toBeVisible();
  const { message } = await page.evaluate(async () => {
    const host = window as unknown as ApprovalHarness;
    const { last } = await host.orca.plugin.request("api.approvals", { allProjects: true }) as { last: { message: string } };
    return last;
  });
  await expect(panel(page).getByText(message)).toHaveCount(1);
  await panel(page).getByRole("button", { name: "Undo", exact: true }).click();
  await expect(card).toHaveCount(1);
  expect(await workerCalls(page, "undoLast")).toEqual([{ allProjects: true, actionId: "action-2" }]);
});

test("focus movement discards an unsent note and a former project's Undo", async ({ page }) => {
  await open(page, "worker:releaseShip", { open: "alternate-project" });
  const card = panel(page).getByRole("article", { name: APPROVALS_FIXTURES.releaseShip.cards[0].title, exact: true });
  await card.getByRole("button", { name: "Send back", exact: true }).click();
  await card.getByRole("textbox", { name: "Send back note" }).fill("Do not send this.");
  await setFocus(page, "other");
  await expect(card).toHaveCount(0);
  await expect(panel(page).getByRole("textbox", { name: "Send back note" })).toHaveCount(0);
  await setFocus(page, "main");
  await expect(card.getByRole("textbox", { name: "Send back note" })).toHaveCount(0);
  expect(await workerCalls(page, "sendBackCard")).toEqual([]);
  await card.getByRole("button", { name: "I released it", exact: true }).click();
  const undo = panel(page).getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  await setFocus(page, "other");
  await expect(undo).toHaveCount(0);
  expect(await workerCalls(page, "undoLast")).toEqual([]);
});

for (const fault of ["badge-error", "badge-incomplete", "badge-wrong-scope"]) {
  test(`${fault} hides the badge on Runs until a complete read`, async ({ page }) => {
    await openSidebar(page, { params: { approvals: "worker:factory" } });
    const badge = page.getByRole("tab", { name: /^Approvals/ });
    await expect(badge).toHaveAccessibleName("Approvals 2");
    const setFault = (value: string) => page.evaluate((value) => {
      const host = window as unknown as ApprovalHarness;
      host.__setApprovalFault("badge", value);
    }, value);
    await setFault(fault);
    await expect(badge).toHaveAccessibleName("Approvals");
    await setFault("");
    await expect(badge).toHaveAccessibleName("Approvals 2");
  });
}

test("a command continuation retains the worker label", async ({ page }) => {
  await open(page, "worker:genericGate", { open: "command" });
  await expect(panel(page).getByText("Continues to the command at Development › Publish")).toBeVisible();
});
