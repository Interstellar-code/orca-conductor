import { expect, test } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { cardStates, checkCard, evidenceCalls, evidenceLook, withMediaHost } from "./evidence-harness";
import { openSidebar } from "./harness";
import { setup } from "./settings-review-setup";
import type { approvalWorker } from "./evidence-worker-fixture";
import type { ApprovalsView } from "../../src/shared/views";

for (const theme of ["dark", "light"] as const) {
  for (const scene of cardStates) test(`${scene} board ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { feature: "approvals", tab: "approvals", scenario: scene, theme });
    const card = page.getByRole("article", { name: /Dark mode:/ });
    await checkCard(card, scene);
    if (scene === "ui-check") {
      const calls = await evidenceCalls(page, "evidenceImage");
      expect(calls).toHaveLength(3);
      for (const id of ["E1", "E2", "E3"]) expect(calls).toContainEqual({ runId: "R8B9E4100", id, size: "thumb" });
    }
    if (scene === "ui-check-open-fails") {
      await card.getByRole("button", { name: /recording/ }).click();
      await expect(card).toContainText("Could not open it on this Mac: No application available.");
    }
    if (scene === "ui-check-unavailable") await expect(card).toContainText("Opening evidence is unavailable on this Mac.");
    await evidenceLook(card, `board-${scene}`, BOARD_WIDTHS, theme);
    if (scene === "ui-check") {
      await card.getByRole("button", { name: "Open run report" }).focus();
      for (const name of ["Send back to the team", "Pass it"]) {
        await page.keyboard.press("Tab");
        await expect(card.getByRole("button", { name, exact: true })).toBeFocused();
      }
    }
    if (scene === "ui-check-load-fails") {
      await card.getByRole("button", { name: "Retry" }).click();
      await expect(card.locator(".ev-thumb img")).toHaveCount(3);
      expect((await evidenceCalls(page, "evidenceImage")).at(-1)).toEqual({ runId: "R8B9E4100", id: "E2", size: "thumb" });
    }
    if (scene === "ui-check-send-back" || scene === "ui-check-refused") {
      await card.getByText(scene.endsWith("refused") ? "Pass it" : "Send back to the team", { exact: true }).click();
      expect(await evidenceCalls(page, "openConductorPanel")).toHaveLength(1);
      expect(await evidenceCalls(page, "sendBackCard")).toEqual([]);
      expect(await evidenceCalls(page, "approveCard")).toEqual([]);
    }
    expect(errors).toEqual([]);
  });

  test(`ui-check-rows Activity ${theme}`, async ({ page }) => {
    await openBoardPage(page, { feature: "activity", tab: "activity", scenario: "ui-check-rows", theme, production: true });
    const rows = page.locator(".activity-list > div").filter({ hasText: "UI check waits for you" });
    for (const label of ["UI check waits for you", "UI check passed by exit code", "UI check sent back to ui", "UI check passed · 9 screenshots", "Screenshots deleted for #52"]) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(page.getByText("#52 · UI check", { exact: true })).toHaveCount(5);
    await evidenceLook(rows, "ui-check-rows", BOARD_WIDTHS, theme);
    await page.getByText("UI check waits for you", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Back to Activity" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Runs", exact: true })).toContainText("Dark mode for the settings page");
  });

  for (const scene of ["archive-evidence", "archive-evidence-keep", "archive-evidence-no-recording", "archive-evidence-warning", "archive-evidence-impact", "archive-evidence-estimate-fails", "archive-evidence-save-fails"] as const) {
    test(`${scene} ${theme}`, async ({ page }) => {
      await openBoardPage(page, { feature: "settings", tab: "settings", scenario: scene, theme });
      const section = page.getByRole("region", { name: "Archive", exact: true });
      await expect(section).toContainText("Now: 12 runs would be removed, about 38 MB.");
      await expect(section.getByRole("group", { name: scene.endsWith("no-recording") ? "Delete screenshots after" : "Delete screenshots and recordings after" })).toBeVisible();
      await expect(section.getByRole("tab", { selected: true })).toHaveText(scene.endsWith("keep") ? "Keep with the run" : scene.endsWith("warning") ? "90 days" : "30 days");
      if (scene.endsWith("warning")) await expect(section).toContainText("Runs are removed first: their screenshots go with them after 30 days.");
      const estimate = "Screenshots of 4 more runs would be deleted, about 210 MB.";
      if (scene.endsWith("keep") || scene.endsWith("estimate-fails")) await expect(section).not.toContainText(estimate);
      else await expect(section).toContainText(estimate);
      if (scene.endsWith("estimate-fails")) await expect(section.getByRole("alert")).toContainText("Could not estimate screenshots: The evidence index could not be read.");
      if (scene.endsWith("save-fails")) {
        await section.getByRole("tab", { name: "90 days" }).click();
        await page.getByText("Review changes", { exact: true }).click();
        await expect(page.locator(".bs-bar")).toContainText("1 change not saved. The settings could not be saved.");
        await expect(section.getByRole("tab", { name: "90 days" })).toHaveAttribute("aria-selected", "true");
      }
      await evidenceLook(scene.endsWith("save-fails") ? page.locator(".bs-panel") : section, scene === "archive-evidence" ? "settings-archive-evidence" : scene, BOARD_WIDTHS, theme);
      if (scene.endsWith("estimate-fails")) {
        await section.getByRole("button", { name: "Retry" }).click();
        await expect(section).toContainText(estimate);
      }
    });
  }
}

for (const scene of ["ui-check", "ui-check-unavailable", "ui-check-open-fails"] as const) test(`${scene} actual file targets`, async ({ page }) => {
  await withMediaHost(page, scene, async host => {
    await openBoardPage(page, { feature: "approvals", tab: "approvals", scenario: scene });
    const image = page.getByRole("button", { name: /Open screenshot: 1/ });
    const recording = page.getByRole("button", { name: /12 s recording/ });
    const input = { runId: "R8B9E4100", id: "E1" };
    if (scene === "ui-check-unavailable") {
      await expect(image).toBeDisabled();
      await expect(recording).toHaveCount(0);
      expect(await host.request("api.evidenceOpen", input)).toMatchObject({ ok: false });
      expect(host.opened).toEqual([]);
      return;
    }
    await image.click();
    await expect(recording).toBeEnabled();
    await recording.click();
    await expect.poll(() => host.opened).toEqual([join(host.folder, "E1.png"), join(host.folder, "E4.webm")]);
    expect(await evidenceCalls(page, "evidenceOpen")).toEqual([input, { ...input, id: "E4" }]);
    if (scene.endsWith("fails")) await expect(page.getByText("Could not open it on this Mac: The Mac could not open this file.")).toBeVisible();
  });
});

async function holdWebEstimate(page: import("@playwright/test").Page, period: "keep" | "30") {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let blocked = false;
  await page.exposeFunction("__archiveEstimate", async (projectId: string, policy: string) => {
    if (projectId === "web" && policy === period) { blocked = true; await pending; }
    if (policy === "keep") return null;
    return projectId === "web" ? { runs: 4, bytes: 210000000 } : { runs: 2, bytes: 7000000 };
  });
  return {
    blocked: () => blocked,
    release,
    async deliver() {
      release();
      await page.waitForFunction(policy => {
        const reply = (window as unknown as { __lastArchiveReply?: { projectId: string; period: string } }).__lastArchiveReply;
        return reply?.projectId === "web" && reply.period === policy;
      }, period);
      // Let the stale promise's continuations and React commit finish before checking the impact.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    },
  };
}

test("archive-evidence persists only after confirmation and ignores an older read", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const held = await holdWebEstimate(page, "keep");
  const env = await setup(page, sidebar);
  try {
    await page.getByRole("navigation", { name: "Settings sections" }).getByText("Archive", { exact: true }).click();
    await expect.poll(held.blocked).toBe(true);
    await page.getByRole("tab", { name: "30 days" }).click();
    await page.getByText("Review changes", { exact: true }).click();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toContainText("Keep with the run");
    await expect(card).toContainText("30 days");
    expect(await evidenceCalls(page, "settingsReview")).toEqual([expect.objectContaining({ patches: [{ path: ["archive", "evidence"], value: "30" }] })]);
    expect(await env.host.settings()).toMatchObject({ source: "defaults" });
    await card.getByText("Confirm save").click();
    await expect(page.locator(".bs-bar")).toContainText("Saved.");
    expect(await env.host.settings()).toMatchObject({ settings: { archive: { evidence: "30" } } });
    const impact = page.getByText(/Screenshots of 4 more runs would be deleted, about 210 MB\./);
    await expect(impact).toBeVisible();
    await held.deliver();
    await expect(impact).toBeVisible();
    await expect(page.getByRole("tab", { selected: true, name: "30 days" })).toBeVisible();
  } finally { held.release(); await env.close(); await sidebar.close(); }
});

test("archive-evidence ignores a late estimate from another project with the same period", async ({ page }) => {
  const held = await holdWebEstimate(page, "30");
  try {
    await openBoardPage(page, { feature: "settings", tab: "settings", scenario: "archive-evidence" });
    await expect.poll(held.blocked).toBe(true);
    await page.evaluate(() => window.__boardFixture.switchProject("docs"));
    const archive = page.getByRole("region", { name: "Archive", exact: true });
    const impact = "Screenshots of 2 more runs would be deleted, about 7 MB.";
    await expect(archive).toContainText(impact);
    expect(await evidenceCalls(page, "archiveRetention")).toContainEqual({ projectId: "docs" });
    await held.deliver();
    await expect(archive).toContainText(impact);
    await expect(archive).not.toContainText("210 MB");
    await expect(archive.getByRole("tab", { selected: true, name: "30 days" })).toBeVisible();
  } finally { held.release(); }
});

for (const sendBack of [false, true]) test(`ui-check worker handoff and ${sendBack ? "send back" : "pass"}`, async ({ page, context }) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "eu-")));
  const sidebar = await context.newPage();
  let host: Awaited<ReturnType<typeof approvalWorker>> | undefined;
  try {
    // Bundle worker JSON imports outside Playwright's loader, one namespace per case.
    const bundle = join(home, "dist/fixture.mjs");
    buildSync({ entryPoints: ["tests/ui/evidence-worker-fixture.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm" });
    const module = await import(pathToFileURL(bundle).href) as { approvalWorker: typeof approvalWorker };
    host = await module.approvalWorker(home);
    // The board names the same fixture project "web" that the sidebar calls "project".
    await page.exposeFunction("__uiCheckWorker", async (name: string, input: { projectId?: string }) => {
      const result = await host!.request("board", name, input.projectId === "web" ? { ...input, projectId: "project" } : input);
      if (name !== "api.approvals") return result;
      const view = result as ApprovalsView;
      return { ...view, scope: { ...view.scope, projectId: "web" }, cards: view.cards.map(card => ({ ...card, project: { ...card.project, id: "web" } })) };
    });
    await sidebar.exposeFunction("__uiCheckWorker", host.request.bind(null, "sidebar"));
    await openBoardPage(page, { feature: "approvals", tab: "approvals", scenario: "ui-check" });
    const action = sendBack ? "Send back to the team" : "Pass it";
    await expect(page.getByText(action, { exact: true })).toBeVisible();
    await page.getByText(action, { exact: true }).click();
    await expect.poll(() => host!.cli()).toContain("plugin open interstellar-code.conductor --panel dashboard");
    const queue = await host.request("board", "api.approvals", { projectId: "project" }) as ApprovalsView;
    const { id: cardId, revision } = queue.cards[0];
    await expect(host.request("board", sendBack ? "api.sendBackCard" : "api.approveCard", {
      projectId: "project", cardId, revision, ...(sendBack && { note: "Not from the board." }),
    })).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE", error: "not-owner" });
    expect((await host.persisted()).tasks[0].uiCheck?.state).toBe("waiting");
    await openSidebar(sidebar, { tab: "Approvals", params: { approvals: "worker:ui-check" } });
    await sidebar.getByText("Open run report", { exact: true }).click();
    const destination = { workspaceId: "worktree", path: `.conductor/runs/${host.runId}.team-run.json` };
    await expect.poll(() => host!.opened).toEqual([destination]);
    await page.getByText("Open run report", { exact: true }).click();
    await expect.poll(() => host!.opened).toEqual([destination, destination]);
    const pending = sidebar.getByRole("article", { name: /Check the toggle/ });
    await pending.getByText(action, { exact: true }).click();
    if (sendBack) {
      await sidebar.getByRole("textbox", { name: /Send back note/ }).fill("Fix the clipped label.");
      await sidebar.getByText("Send back", { exact: true }).click();
    }
    // The task write precedes the final audit write and the sidebar's completed-action refresh.
    await expect(pending).toHaveCount(0);
    await expect.poll(async () => (await host!.persisted()).tasks[0]).toMatchObject(sendBack
      ? { state: "todo", feedback: "Fix the clipped label.", uiReserved: 2 } : { state: "done", uiCheck: { state: "passed" } });
  } finally { await host?.close(); await sidebar.close(); await rm(home, { recursive: true, force: true }); }
});
