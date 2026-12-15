import { expect, test } from "@playwright/test";
import { APPROVALS_FIXTURES } from "../fixtures/approvals-view";
import { openBoardPage } from "./board-harness";
import { expectLook } from "./harness";

test("Approvals describes the empty member-plans state", async ({ page }) => {
  await openBoardPage(page, { production: true });
  await page.evaluate((fixture) => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = ((name: string, input: { projectId: string }) => name === "api.approvals"
      ? Promise.resolve({ ...fixture, scope: { projectId: input.projectId, allProjects: false, reason: null } })
      : request(name, input)) as typeof bridge.request;
  }, APPROVALS_FIXTURES.empty);
  await page.getByRole("navigation", { name: "Factory views" }).getByRole("button", { name: "Approvals" }).click();
  await expect(page.getByRole("heading", { name: "Plans the team lead approves, not you" })).toBeVisible();
  await expect(page.getByText("No active team runs")).toBeVisible();
  await expect(page.getByText("Member plans appear here when a team run is active.")).toBeVisible();
});

test("out-of-scope run approvals show a status instead of waiting for a read", async ({ page }) => {
  await openBoardPage(page, { production: true });
  await page.evaluate(() => {
    const host = window as unknown as {
      __boardFixture: { routeTo(route: { tab: "approvals"; run: string; projectId: string }): void };
    };
    host.__boardFixture.routeTo({ tab: "approvals", run: "foreign-run", projectId: "api" });
  });
  const approvals = page.getByRole("region", { name: "Approvals", exact: true });
  await expect(approvals.getByRole("status")).toHaveText("This run is outside the current project scope.");
  await expect(approvals.locator(".spinner")).toHaveCount(0);
  const requests = await page.evaluate(() => {
    const host = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
    return host.__boardRequests;
  });
  expect(requests).not.toContainEqual(expect.objectContaining({ name: "api.approvals", input: expect.objectContaining({ runId: "foreign-run" }) }));
  await expect(approvals).toMatchAriaSnapshot({ name: "board-approvals-run-outside-scope.aria.yml" });
  await expectLook(page, approvals, "board-approvals-run-outside-scope.png");
});

test("taken-over work is read-only on the board", async ({ page }) => {
  await openBoardPage(page, { production: true });
  await page.evaluate(() => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { routeTo(route: { tab: string }): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name, input) => name === "api.boardTakenOver" ? Promise.resolve({
      scope: { projectId: "web", allProjects: false, reason: null },
      rows: [{ projectId: "web", itemId: "W42", label: "#42", title: "Fix checkout", workstream: "build", block: "review",
        parkedAt: "2026-12-08T16:00:00Z", parkedBy: "taken-over", worktreePath: "/checkout", workspaceId: null,
        seq: 7, canReturn: true, why: null, lands: "block" }],
    }) : request(name, input);
    host.__boardFixture.routeTo({ tab: "approvals" });
  });
  const row = page.getByRole("article", { name: "#42 Fix checkout" });
  await expect(row).toBeVisible();
  await expect(row.getByText(/Return.*sidebar Approvals/)).toBeVisible();
  await expect(row.getByRole("button", { name: /return/i })).toHaveCount(0);
});

test("an approval outside the first page opens only in its selected scope", async ({ page }) => {
  await openBoardPage(page, { production: true });
  const fixture = APPROVALS_FIXTURES.factory;
  const target = fixture.cards[2];
  await page.evaluate(({ fixture, target }) => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { routeTo(route: { tab: string; card: string; projectId?: string }): void; setScope(all: boolean): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name: string, input: Record<string, unknown>) => {
      if (name !== "api.approvals") return request(name, input);
      const inScope = input.allProjects || input.projectId === "web" || input.projectId === "api";
      return Promise.resolve({ ...fixture, scope: { projectId: input.allProjects ? null : input.projectId, allProjects: !!input.allProjects, reason: null },
        cards: input.cardId ? inScope && input.cardId === target.id ? [target] : [] : [fixture.cards[0]] });
    };
    host.__boardFixture.routeTo({ tab: "approvals", card: target.id, projectId: "web" });
  }, { fixture, target });
  const card = page.getByRole("article", { name: target.title });
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await expect(card.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Open in the Conductor panel", exact: true })).toHaveCount(1);
  await page.evaluate((id) => {
    const host = window as unknown as { __boardFixture: { routeTo(route: { tab: string; card: string; projectId: string }): void } };
    host.__boardFixture.routeTo({ tab: "approvals", card: id, projectId: "api" });
  }, target.id);
  await expect(page.getByText("Approval not found in this scope.")).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { setScope(all: boolean): void } };
    host.__boardFixture.setScope(true);
  });
  await expect(card).toBeVisible();
  await expect(card).toBeFocused();
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { routeTo(route: { tab: string; card: string; projectId: string }): void } };
    host.__boardFixture.routeTo({ tab: "approvals", card: "missing", projectId: "api" });
  });
  await expect(page.getByText("Approval not found in this scope.")).toBeVisible();
  await expect(card).toHaveCount(0);
});
