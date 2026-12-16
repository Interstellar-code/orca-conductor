import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { OrcaAdapter } from "../../src/worker/adapter";
import { createBoardApi } from "../../src/worker/board-api";
import { openSidebar, setFocus } from "./harness";

const BOARD = ".conductor/runs/factory.factory-board.json";
const roots: string[] = [];
test.afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

/** Real panel button -> the worker's real openBoard -> a stand-in Orca that remembers which workspace it shows. */
async function connectWorker(page: Page, { refuse = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "conductor-open-factory-"));
  roots.push(root);
  const orca = { shown: "feature", tabs: [] as { workspaceId: string; path: string }[] };
  const adapter = {
    orca: { host: { call: async (method: string, input: { workspaceId: string }) => {
      if (method === "project.list") return { projects: [{ id: "project", name: "web", path: root, hostId: "local" }] };
      if (method !== "workspace.open") throw new Error(`Unexpected host call: ${method}`);
      if (refuse) throw new Error("Workspace refused");
      orca.shown = input.workspaceId;
      return { opened: true };
    } } },
    focusedWorkspace: async () => ({ workspaceId: "feature" }),
    listWorkspaces: async () => [
      { id: "main", projectId: "project", path: root, hostId: "local" },
      { id: "feature", projectId: "project", path: join(root, "feature"), hostId: "local" },
    ],
    openFile: async (workspaceId: string, path: string) => { orca.tabs.push({ workspaceId, path }); },
  } as unknown as OrcaAdapter;
  const api = createBoardApi({ adapter, changed: () => undefined });
  await page.exposeFunction("__openBoardWorker", (input: Parameters<typeof api.openBoard>[0]) => api.openBoard(input));
  return { orca, api };
}

for (const [label, tab] of [["Open factory", null], ["Open Teams", "teams"], ["Open Archive", "archive"]] as const) {
  test(`${label} from a worktree shows the workspace that holds the board`, async ({ page }) => {
    const { orca, api } = await connectWorker(page);
    await openSidebar(page, { tab: "Overview", scenario: "runs-none" });
    await setFocus(page, "feature");
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect.poll(() => orca.tabs).toEqual([{ workspaceId: "main", path: BOARD }]);
    expect(orca.shown, "the workspace you see after the click").toBe("main");
    expect(await api.boardRoute({ projectId: "project" })).toEqual(tab && { tab });
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

test("Settings › Agents from an agent-off approval opens the main workspace board", async ({ page }) => {
  const { orca, api } = await connectWorker(page);
  await openSidebar(page, { tab: "Approvals", scenario: "runs-none", params: { overview: "board", approvals: "worker:agent-off" } });
  await setFocus(page, "feature");
  const button = page.getByRole("button", { name: "Settings › Agents", exact: true });
  await expect(button).toBeEnabled();
  await button.click();
  await expect.poll(() => orca.tabs).toEqual([{ workspaceId: "main", path: BOARD }]);
  expect(orca.shown).toBe("main");
  expect(await api.boardRoute({ projectId: "project" })).toEqual({ tab: "settings", section: "agents" });
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Open factory says why when Orca cannot show the workspace", async ({ page }) => {
  const { orca } = await connectWorker(page, { refuse: true });
  await openSidebar(page, { tab: "Overview", scenario: "runs-none" });
  await setFocus(page, "feature");
  await page.getByRole("button", { name: "Open factory", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Workspace refused");
  expect(orca).toEqual({ shown: "feature", tabs: [] });
});
