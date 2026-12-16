import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { validateSettingsPatches, type SettingsPathEntry } from "../src/shared/board-settings";
import type { SettingsReview } from "../src/shared/settings-review";
import type { OrcaWorker } from "../src/worker/adapter";
import { readFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { registerSettingsReview, settingsReviewChanges } from "../src/worker/settings-review";

const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } };
const sidebar = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
type Context = Parameters<Handler>[1];
const schema = z.object({ models: z.record(z.string(), z.array(z.string())).default({}) });
const registry: SettingsPathEntry[] = [{ path: ["models", () => true], section: "models", label: (path) => path[1]!, valueText: (value) => Array.isArray(value) && value.length ? value.join(", ") : "None" }];
let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; vi.useRealTimers(); });

it("reviews and saves extension paths, ordered lists and removal through the protocol", async () => {
  let saved = { models: { "old/model.v1": ["old"], "other/model.v1": ["remove"] } } as z.infer<typeof schema>;
  const command = { projectId: "p", revision: "1", patches: [
    { path: ["models", "old/model.v1"], value: ["first", "second"] },
    { path: ["models", "other/model.v1"], remove: true as const },
  ] };
  const handlers = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  const review = registerSettingsReview({ handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; }, post },
    (panel) => panel === board.panel,
    async (proposal) => ({ command: proposal, projectId: "p", projectName: "project", root: "/project", file: "factory.json", changes: settingsReviewChanges(saved, proposal, registry, schema) }),
    async () => true, async (snapshot, recheck) => {
      await recheck();
      const result = validateSettingsPatches(saved, snapshot.command.patches, registry, schema);
      if (!result.ok) throw new Error("invalid");
      saved = result.settings;
      return { ok: true };
    });
  stop = review.stop;
  const call = (name: string, input: unknown, context: typeof board) => handlers.get(name)!(input, context as unknown as Context);
  const proposed = Promise.resolve(call("api.settingsReview", command, board));
  void proposed.catch(() => {});
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
  expect(await call("api.settingsReview", {}, sidebar)).toBe(true);
  const card = post.mock.calls.findLast(([name]) => name === "settings-review")![1] as SettingsReview;
  expect(card.changes).toEqual([
    { section: "models", label: "old/model.v1", oldValue: "old", newValue: "first, second" },
    { section: "models", label: "other/model.v1", oldValue: "remove", newValue: "None" },
  ]);
  await expect(call("api.answerSettingsReview", { projectId: "p", token: card.token, approve: true }, board)).rejects.toThrow();
  await call("api.answerSettingsReview", { projectId: "p", token: card.token, approve: true }, sidebar);
  await expect(proposed).resolves.toEqual({ ok: true });
  expect(saved).toEqual({ models: { "old/model.v1": ["first", "second"] } });
  await expect(call("api.answerSettingsReview", { projectId: "p", token: card.token, approve: true }, sidebar)).rejects.toThrow();
});

it("checks the revision and review scope while holding the settings transaction", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-review-"));
  try {
    const before = await readFactorySettings(root);
    if (!before.ok) throw new Error(before.error.message);
    const first = await updateFactorySettings(root, (current) => ({ ...current, archive: { ...current.archive, keepAtLeast: 500 } }), { expectedRevision: before.revision });
    expect(first.ok).toBe(true);
    const stale = await updateFactorySettings(root, (current) => ({ ...current, archive: { ...current.archive, keepAtLeast: 600 } }), { expectedRevision: before.revision });
    expect(stale).toMatchObject({ ok: false, error: { code: "stale_revision" } });
    const bytes = await readFile(join(root, ".conductor", "factory.json"), "utf8");
    await expect(updateFactorySettings(root, (current) => ({ ...current, archive: { ...current.archive, keepAtLeast: 600 } }), {
      expectedRevision: first.ok ? first.revision : "", recheck: async () => { throw new Error("scope changed"); },
    })).rejects.toThrow("scope changed");
    expect(await readFile(join(root, ".conductor", "factory.json"), "utf8")).toBe(bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});
