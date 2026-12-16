import { expect, test, type Page } from "@playwright/test";
import { editDigest, editFixture } from "../../dev/board-workstream-edit-fixtures";
import type { WorkstreamDraft, WorkstreamDraftRequest } from "../../src/shared/workstream-draft";
import type { OrcaAdapter, OrcaWorker } from "../../src/worker/adapter";
import { registerWorkstreamDrafts } from "../../src/worker/workstream-draft";
import { openBoardPage } from "./board-harness";

type DraftHarnessWindow = {
  orca: { plugin: { request(name: string, input: unknown): Promise<unknown> } };
  __editRequests: { name: string; input: unknown }[];
};

const projectId = "web";

function request(page: Page, name: string, input: unknown) {
  return page.evaluate(({ name, input }) =>
    (window as unknown as DraftHarnessWindow).orca.plugin.request(name, input), { name, input });
}

function draftRequest(page: Page, action: WorkstreamDraftRequest): Promise<WorkstreamDraft | null> {
  return request(page, "api.workstreamDraft", action) as Promise<WorkstreamDraft | null>;
}

function readDraft(page: Page) {
  return draftRequest(page, { action: "read", projectId });
}

function committedFlows(page: Page) {
  return request(page, "api.flows", { projectId });
}

async function expectNoMutationRequests(page: Page) {
  const mutations = await page.evaluate(() =>
    (window as unknown as DraftHarnessWindow).__editRequests.filter(({ name }) =>
      ["api.saveWorkstream", "api.deleteWorkstream", "api.workstreamReview"].includes(name)));
  expect(mutations).toEqual([]);
}

test("Board draft fixture retains one exact draft per project across reload", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", scenario: "edit-clean" });
  const committed = await committedFlows(page);
  const initialDraft: WorkstreamDraft = {
    sessionId: "00000000-0000-4000-8000-000000000001", id: "development", baseDigest: "b".repeat(64), originalName: "Development",
    flow: { ...editFixture("edit-clean"), name: "", links: [] },
  };
  const currentDraft = { ...initialDraft, flow: { ...initialDraft.flow, name: "  " } };
  const otherDraft = { ...initialDraft, sessionId: "00000000-0000-4000-8000-000000000002", id: "other", baseDigest: null };
  expect(await readDraft(page)).toBeNull();
  expect(await draftRequest(page, { action: "store", projectId, draft: initialDraft })).toBeNull();
  expect(await draftRequest(page, { action: "store", projectId, draft: currentDraft })).toBeNull();
  await expect(draftRequest(page, { action: "store", projectId, draft: otherDraft })).rejects.toThrow("Another draft is backed up");
  expect(await draftRequest(page, { action: "store", projectId: "api", draft: otherDraft })).toBeNull();
  expect(await draftRequest(page, { action: "discard", projectId, sessionId: otherDraft.sessionId })).toBeNull();

  await page.reload();
  expect(await readDraft(page)).toEqual(currentDraft);
  expect(await draftRequest(page, { action: "read", projectId: "api" })).toEqual(otherDraft);
  expect(await draftRequest(page, { action: "discard", projectId, sessionId: currentDraft.sessionId })).toBeNull();

  await page.reload();
  expect(await readDraft(page)).toBeNull();
  expect(await draftRequest(page, { action: "read", projectId: "api" })).toEqual(otherDraft);
  for (const name of ["api.saveWorkstream", "api.deleteWorkstream"]) {
    await expect(request(page, name, { projectId })).rejects.toThrow("requires sidebar review");
  }
  expect(await committedFlows(page)).toEqual(committed);
  expect(errors).toEqual([]);
});

for (const failing of ["api.flows", "api.workstreams"] as const) test(`Workstreams retains the canvas when ${failing} fails on refresh`, async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-clean", production: true });
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  const edit = page.getByRole("button", { name: "Edit flow", exact: true });
  const name = page.getByRole("textbox", { name: "Workstream name" });
  const rail = page.getByRole("complementary", { name: "Running now" });
  await expect(canvas).toBeVisible();
  await expect(rail.getByRole("button", { name: /Planning/ })).toBeVisible();
  if (failing === "api.workstreams") {
    await edit.click();
    await name.fill("Development draft");
  }

  await page.evaluate(failing => {
    const plugin = (window as unknown as DraftHarnessWindow).orca.plugin;
    const original = plugin.request.bind(plugin);
    let fail = true;
    plugin.request = async (method, input) => {
      if (method === failing && fail) {
        fail = false;
        throw new Error("Workstream refresh failed.");
      }
      const result = await original(method, input);
      if (method !== "api.capacity") return result;
      return { ...(result as object), waiting: [{
        itemId: "W000150", label: "#150", title: "Keep the latest queue", workstreamId: "development",
        since: "2026-12-08T16:30:00Z", limit: "workstream", text: "Waiting for a free slot (1 of 1 slots)", kind: "start",
      }] };
    };
  }, failing);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const error = page.getByRole("alert").filter({ hasText: "Workstream refresh failed." });
  await expect(error).toBeVisible();
  await expect(canvas).toBeVisible();
  await expect(rail.getByRole("button", { name: /Planning/ })).toBeVisible();
  if (failing === "api.workstreams") await expect(name).toHaveValue("Development draft");
  else await expect(edit).toBeEnabled();
  await expect(page.getByRole("region", { name: "Waiting to start" })).toContainText("#150 Keep the latest queue");
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(error).toHaveCount(0);
  await expect(canvas).toBeVisible();
  if (failing === "api.workstreams") await expect(name).toHaveValue("Development draft");
  expect(errors).toEqual([]);
});

test("Board restores exact invalid edits after remount and leaves discarded edits gone", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-clean", production: true });
  const committed = await committedFlows(page);
  const edit = page.getByRole("button", { name: "Edit flow", exact: true });
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  const name = page.getByRole("textbox", { name: "Workstream name" });

  await edit.click();
  await page.getByRole("complementary", { name: "Blocks" }).getByRole("button", { name: /Team stage/ }).click();
  await expect(canvas.getByLabel("New stage", { exact: true })).toBeVisible();
  await name.fill("");
  await expect.poll(() => readDraft(page)).toMatchObject({
    id: "development", originalName: "Development", baseDigest: editDigest,
    sessionId: expect.any(String),
    flow: { name: "", blocks: expect.arrayContaining([expect.objectContaining({ title: "New stage", team: "" })]) },
  });
  const persisted = await readDraft(page);
  expect(await committedFlows(page)).toEqual(committed);
  await expectNoMutationRequests(page);

  await page.reload();
  await expect(name).toHaveValue("");
  await expect(canvas.getByLabel("New stage", { exact: true })).toBeVisible();
  expect(await readDraft(page)).toEqual(persisted);
  expect(await committedFlows(page)).toEqual(committed);

  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await page.getByRole("group", { name: "Discard your changes to Development?" })
    .getByRole("button", { name: "Discard", exact: true }).click();
  await expect(edit).toBeVisible();
  await expect.poll(() => readDraft(page)).toBeNull();
  await expectNoMutationRequests(page);

  await page.reload();
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(name).toHaveValue("Development");
  await expect(canvas.getByLabel("New stage", { exact: true })).toHaveCount(0);
  expect(await committedFlows(page)).toEqual(committed);
  await expectNoMutationRequests(page);
  expect(errors).toEqual([]);
});

test("a stale Board can leave without clearing another frame's exact checkpoint", async ({ page }) => {
  const other = await page.context().newPage();
  const storage = new Map<string, { draft: WorkstreamDraft | null }>();
  let refuseClear = false;
  let requestDraft!: Parameters<OrcaWorker["panels"]["handle"]>[1];
  registerWorkstreamDrafts({ orca: {
    host: { call: async () => ({ projects: [{ id: projectId, path: "/fixtures/web", hostId: "local" }] }) },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: { draft: WorkstreamDraft | null }) => {
        if (refuseClear && value.draft === null) throw new Error("Draft storage unavailable");
        storage.set(key, value);
      },
    },
    panels: {
      handle(_name: string, handler: typeof requestDraft) {
        requestDraft = handler;
        return { dispose() {} };
      },
    },
  } } as unknown as OrcaAdapter, (panel) => !!panel && typeof panel === "object" && "surface" in panel && panel.surface === "editor"
    && "contributionId" in panel && panel.contributionId === "factory-board");
  const scenario = { tab: "workstreams", scenario: "edit-clean", production: true } as const;
  const checkpoint = () => storage.values().next().value?.draft;
  const bind = (frame: Page, id: string) => frame.exposeFunction("__requestWorkstreamDraft", (input: unknown) => {
    const panel = { id, surface: "editor", contributionId: "factory-board" };
    return requestDraft(input, { panel: panel as unknown as string });
  });
  const name = (frame: Page) => frame.getByRole("textbox", { name: "Workstream name" });
  const edit = (frame: Page) => frame.getByRole("button", { name: "Edit flow", exact: true });
  const discard = async (frame: Page) => {
    await frame.getByRole("button", { name: "Discard", exact: true }).click();
    await frame.getByRole("group", { name: "Discard your changes to Development?" })
      .getByRole("button", { name: "Discard", exact: true }).click();
  };
  await bind(page, "initial-board");
  const errors = await openBoardPage(page, scenario);
  const committed = await committedFlows(page);
  await edit(page).click();
  await page.getByRole("complementary", { name: "Blocks" }).getByRole("button", { name: /Team stage/ }).click();
  await name(page).fill("");
  await expect.poll(checkpoint).toMatchObject({
    id: "development", baseDigest: editDigest, originalName: "Development",
    flow: { name: "", blocks: expect.arrayContaining([expect.objectContaining({ title: "New stage", team: "" })]) },
  });
  const original = checkpoint()!;
  await page.reload();
  await expect(name(page)).toHaveValue("");

  await bind(other, "reopened-board");
  const otherErrors = await openBoardPage(other, scenario);
  await expect(name(other)).toHaveValue("");
  await expect(other.getByRole("group", { name: "Workstream flow" }).getByLabel("New stage", { exact: true })).toBeVisible();
  expect(await readDraft(other)).toEqual(original);
  await name(other).fill("Newer edits");
  const newer = { ...original, flow: { ...original.flow, name: "Newer edits" } };
  await expect.poll(checkpoint).toEqual(newer);

  await name(page).fill("Stale edits");
  await expect(page.getByRole("alert").filter({ hasText: /Could not back up.*another Board tab/ })).toBeVisible();
  async function leaveDraft(frame: Page) {
    await frame.getByRole("button", { name: "Inbox", exact: true }).click();
    await frame.getByRole("dialog", { name: "Discard your changes to Development?" })
      .getByRole("button", { name: "Discard", exact: true }).click();
  }
  await leaveDraft(page);
  await expect(page.getByRole("region", { name: "Inbox", exact: true })).toBeVisible();
  expect(checkpoint()).toEqual(newer);
  await expect(name(other)).toHaveValue("Newer edits");

  refuseClear = true;
  await leaveDraft(other);
  await expect(other.getByRole("alert").filter({ hasText: /Could not clear.*Draft storage unavailable/ })).toBeVisible();
  await expect(name(other)).toHaveValue("Newer edits");
  expect(checkpoint()).toEqual(newer);
  refuseClear = false;
  await discard(other);
  await expect(edit(other)).toBeVisible();
  expect(checkpoint()).toBeNull();
  await page.getByRole("button", { name: "Workstreams", exact: true }).click();
  await expect(edit(page)).toBeVisible();
  expect(await readDraft(page)).toBeNull();
  expect(await committedFlows(page)).toEqual(committed);
  await expectNoMutationRequests(other);
  expect([...errors, ...otherErrors]).toEqual([]);
});

test("Board warns about a damaged backup but allows editing and leaving", async ({ page }) => {
  const damaged = { frame: "old-board", draft: { invalid: true } };
  let saved: unknown = damaged;
  let requestDraft!: Parameters<OrcaWorker["panels"]["handle"]>[1];
  registerWorkstreamDrafts({ orca: {
    host: { call: async () => ({ projects: [{ id: projectId, path: "/fixtures/web", hostId: "local" }] }) },
    storage: { get: async () => saved, set: async (_key: string, value: unknown) => { saved = value; } },
    panels: {
      handle(_name: string, handler: typeof requestDraft) {
        requestDraft = handler;
        return { dispose() {} };
      },
    },
  } } as unknown as OrcaAdapter, () => true);
  const panel = { id: "board", surface: "editor", contributionId: "factory-board" };
  await page.exposeFunction("__requestWorkstreamDraft", (input: unknown) => requestDraft(input, { panel: panel as unknown as string }));
  const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-clean", production: true });
  const workstreams = page.getByRole("region", { name: "Workstreams", exact: true });
  await expect(workstreams.getByRole("alert")).toContainText("The draft backup could not be recovered.");
  expect(saved).toEqual(damaged);
  await workstreams.getByRole("button", { name: "Edit flow" }).click();
  await workstreams.getByRole("textbox", { name: "Workstream name" }).fill("Replacement draft");
  await expect.poll(() => saved).toMatchObject({ draft: { flow: { name: "Replacement draft" } } });
  await page.getByRole("button", { name: "Inbox", exact: true }).click();
  await page.getByRole("dialog", { name: "Discard your changes to Development?" })
    .getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("region", { name: "Inbox", exact: true })).toBeVisible();
  expect(await readDraft(page)).toBeNull();
  expect(errors).toEqual([]);
});

test("Board backs up a new workstream after its name changes", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-new", production: true });
  const committed = await committedFlows(page);
  const name = page.getByRole("textbox", { name: "Workstream name" });
  await page.getByRole("button", { name: "New workstream" }).click();
  expect(await readDraft(page)).toBeNull();

  await name.fill("Customer Support");
  await expect.poll(() => readDraft(page)).toMatchObject({
    sessionId: expect.any(String), baseDigest: null, flow: { name: "Customer Support" },
  });
  const updated = await readDraft(page);

  await page.reload();
  await expect(name).toHaveValue("Customer Support");
  await expect(page.getByText("File: .conductor/workstreams/customer-support.flow.json")).toBeVisible();
  expect(await readDraft(page)).toEqual(updated);
  expect(await committedFlows(page)).toEqual(committed);
  await expectNoMutationRequests(page);
  expect(errors).toEqual([]);
});

test("Board keeps the original digest when resuming a draft against a changed saved flow", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "workstreams", scenario: "edit-rename", production: true });
  const committed = await committedFlows(page);
  const draft: WorkstreamDraft = {
    sessionId: "00000000-0000-4000-8000-000000000003", id: "development", baseDigest: "b".repeat(64),
    originalName: "Development", flow: { ...editFixture("edit-rename"), name: "Recovered Development" },
  };
  await draftRequest(page, { action: "store", projectId, draft });

  await page.reload();
  const name = page.getByRole("textbox", { name: "Workstream name" });
  await expect(name).toHaveValue(draft.flow.name);
  await name.fill("Recovered and edited");
  const updatedFlow = { ...draft.flow, name: "Recovered and edited" };
  await expect.poll(() => readDraft(page)).toEqual({ ...draft, flow: updatedFlow });

  await page.getByRole("button", { name: "Preview save impact" }).click();
  const preview = page.getByRole("dialog", { name: "Preview save impact" });
  await expect(preview.getByRole("alert")).toBeVisible();
  await expect(preview.getByRole("button", { name: "Request save" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as DraftHarnessWindow).__editRequests
    .filter(({ name }) => name === "api.workstreamImpact"))).toEqual([{
    name: "api.workstreamImpact",
    input: { projectId, baseDigest: draft.baseDigest, op: { kind: "save", id: draft.id, flow: updatedFlow } },
  }]);
  expect(await committedFlows(page)).toEqual(committed);
  await expectNoMutationRequests(page);
  expect(errors).toEqual([]);
});
