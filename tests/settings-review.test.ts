import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { validateSettingsPatches, type SettingsPathEntry } from "../src/shared/board-settings";
import type { PatchProposal, SettingsReview } from "../src/shared/settings-review";
import type { OrcaWorker } from "../src/worker/adapter";
import { readFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { createJev } from "../src/worker/jev";
import { registerSettingsReview, reviewFactorySettings, settingsReviewChanges } from "../src/worker/settings-review";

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

it.runIf(process.platform === "darwin")("reviews Jev against the tested model and applies only after sidebar approval", async () => {
  const root = await mkdtemp(join(tmpdir(), "settings-jev-"));
  const read = async () => {
    const current = await readFactorySettings(root);
    if (!current.ok) throw new Error(current.error.message);
    return current;
  };
  const ok = { ok: true, value: undefined } as const;
  const key = "test-key-not-real";
  let present = true;
  let now = 0;
  let failTest = false;
  let duringCheck: (() => void) | undefined;
  let enabledAtRemoval: boolean | undefined;
  const jev = createJev({
    root, now: () => now, projects: () => ["p"], settings: async () => (await read()).settings,
    keychain: {
      set: async () => ok, get: async () => ({ ok: true, value: key }),
      remove: async () => {
        enabledAtRemoval = (await read()).settings.jev?.enabled;
        return ok;
      },
      has: async () => {
        duringCheck?.();
        return present ? ok : { ok: false, reason: "not-found" };
      },
    },
    fetch: async url => String(url).endsWith("/models")
      ? Response.json({ models: [{ name: "jev-latest" }, { name: "jev-preview" }] })
      : failTest ? Response.json({}, { status: 503 })
      : Response.json({ model: "jev-latest", answers: { choice: { type: "choice", choice: "blue", probabilities: { blue: 0.9 } } } }),
  });
  const handlers = new Map<string, Handler>();
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  const review = registerSettingsReview({
    handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; }, post,
  }, panel => panel === board.panel, async command => ({
    command, projectId: "p", projectName: "project", root, file: "factory.json",
    changes: await reviewFactorySettings((await read()).settings, command, jev.withModelSelection),
  }), async () => true, ({ command }, recheck) => updateFactorySettings(root, current => {
    const result = validateSettingsPatches(current, command.patches);
    return result.ok ? result.settings : "invalid_settings";
  }, { expectedRevision: command.revision, recheck, withJevModelSelection: jev.withModelSelection }));
  const call = (name: string, input: unknown, context: typeof board) => handlers.get(name)!(input, context as unknown as Context);
  const propose = async (...patches: PatchProposal["patches"]) =>
    call("api.settingsReview", { projectId: "p", revision: (await read()).revision, patches }, board);
  const pending = async (...patches: PatchProposal["patches"]) => {
    post.mockClear();
    const result = propose(...patches);
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
    expect(await call("api.settingsReview", {}, sidebar)).toBe(true);
    const card = post.mock.calls.findLast(([name]) => name === "settings-review")![1] as SettingsReview;
    return { changes: card.changes, async approve() {
      const answer = await call("api.answerSettingsReview", { projectId: "p", token: card.token, approve: true }, sidebar);
      expect(await result).toEqual(answer);
      return answer;
    } };
  };
  const scope = () => ({ projectId: "p", operationId: randomUUID() });
  const model = { path: ["jev", "model"], value: "jev-latest" };
  const enable = { path: ["jev", "enabled"], value: true };
  const disable = { ...enable, value: false };
  const unavailable = { ok: false, error: { code: "jev_model_unavailable" } };
  try {
    await expect(propose(enable)).rejects.toThrow("invalid");
    expect(await propose(model, enable)).toMatchObject(unavailable);
    expect(await jev.setKey({ ...scope(), key })).toMatchObject({ result: { kind: "saved" } });
    expect(await jev.refreshModels(scope())).toMatchObject({ result: { kind: "models" } });
    expect(await propose({ ...model, value: "unknown" })).toMatchObject(unavailable);
    expect(await (await pending(model)).approve()).toMatchObject({ ok: true });
    expect(await propose(enable)).toMatchObject(unavailable);
    expect(await jev.test({ ...scope(), model: model.value })).toMatchObject({ result: { kind: "answer" } });
    present = false;
    expect(await propose(enable)).toMatchObject(unavailable);
    present = true;
    const change = await pending(enable, { path: ["decisions", "route", "mode"], value: "decide" },
      { path: ["decisions", "stuck", "threshold"], value: 0.8 });
    expect(change.changes).toMatchObject([
      { label: "Use Jev for decisions", oldValue: "Off", newValue: "On" },
      { label: "Inbox routing · Mode", newValue: "Decide when sure" },
      { label: "Stuck or out of credits · Sure at", oldValue: "0.85", newValue: "0.80" },
    ]);
    expect((await read()).settings.jev).toEqual({ model: model.value });
    expect(await change.approve()).toMatchObject({ ok: true });
    expect((await read()).settings.decisions).toEqual({ route: { mode: "decide" }, stuck: { threshold: 0.8 } });
    expect(await jev.live("p")).toBe(true);
    const preview = { ...model, value: "jev-preview" };
    expect(await propose(preview)).toMatchObject(unavailable);
    expect(await (await pending({ ...model, value: "rules" })).approve()).toMatchObject({ ok: true });
    expect(await jev.live("p")).toBe(false);
    expect(await propose(preview)).toMatchObject(unavailable);
    expect(await (await pending(preview, disable)).approve()).toMatchObject({ ok: true });
    expect(await (await pending(model)).approve()).toMatchObject({ ok: true });
    const retested = await pending(enable);
    failTest = true;
    expect(await jev.test({ ...scope(), model: model.value })).toMatchObject({ result: { kind: "none" } });
    expect(await retested.approve()).toMatchObject(unavailable);
    failTest = false;
    expect(await jev.test({ ...scope(), model: model.value })).toMatchObject({ result: { kind: "answer" } });
    const expired = await pending(enable);
    now += 86_400_000;
    expect(await expired.approve()).toMatchObject(unavailable);
    expect(await propose(enable)).toMatchObject(unavailable);
    expect(await jev.refreshModels(scope())).toMatchObject({ result: { kind: "models" } });
    const disconnected = await pending(enable);
    expect(await jev.disconnect(scope())).toMatchObject({ result: { kind: "disconnected" } });
    expect(await disconnected.approve()).toMatchObject(unavailable);
    expect(await propose(enable)).toMatchObject(unavailable);
    expect((await read()).settings.jev).toEqual({ enabled: false, model: model.value });

    await jev.setKey({ ...scope(), key });
    await jev.refreshModels(scope());
    expect(await jev.test({ ...scope(), model: model.value })).toMatchObject({ result: { kind: "answer" } });
    const concurrent = await pending(enable);
    let removal: Promise<unknown> | undefined;
    duringCheck = () => { removal = jev.disconnect(scope()); };
    expect(await concurrent.approve()).toMatchObject({ ok: true });
    expect(await removal).toMatchObject({ result: { kind: "disconnected" } });
    expect(enabledAtRemoval).toBe(true);
    expect(await jev.live("p")).toBe(false);
  } finally {
    review.stop();
    await jev.stop();
    await rm(root, { recursive: true, force: true });
  }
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
