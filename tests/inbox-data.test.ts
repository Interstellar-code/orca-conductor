import { describe, expect, it, vi } from "vitest";
import type { FactorySettingsView, IntakeApi } from "../src/shared/views";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { INBOX_BACKOFF_MS, INBOX_LOCK_RETRY_MS, INBOX_PASSIVE_MS, inboxRetryMs } from "../src/ui/panel/inbox-data";
import { createInboxActions, productionInboxActions, type InboxWriteApi } from "../src/shared/inbox-actions";

const project = { projectId: "alpha/one" };
const target = { repository: "acme/app", label: "factory" };
const draft = { title: "  Export report  ", details: "Markdown", kind: "chore" as const, goesTo: null, openIssue: true };
const status: Awaited<ReturnType<IntakeApi["intakeStatus"]>> = {
  manual: { enabled: true }, github: { enabled: true, readiness: "ready", error: null }, paused: false,
  pausedReason: null, sweepMinutes: 5, lastSweepAt: null, nextSweepAt: null, sweepResult: null, sweepReason: null,
};
const request = { id: "I00000001", title: "Export report", kind: "chore" as const, goesTo: null, issue: null, createdAt: "2026-12-10T09:00:00Z" };
const key = "conductor.inbox.v1/alpha%2Fone/";

it("reads the queue again within seconds after a busy lock, and backs off for other failures", () => {
  expect(inboxRetryMs("The Conductor state lock /state/work.lock is held by another worker (pid 42).", null)).toBe(INBOX_LOCK_RETRY_MS);
  expect(inboxRetryMs("The worker did not answer", null)).toBe(INBOX_BACKOFF_MS);
  expect(inboxRetryMs(null, "GitHub is unavailable")).toBe(INBOX_BACKOFF_MS);
  expect(inboxRetryMs(null, null)).toBe(INBOX_PASSIVE_MS);
});

function setup() {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
  const factorySettings = vi.fn(async (): Promise<FactorySettingsView> => {
    const settings = defaultFactorySettings();
    Object.assign(settings.intake.github, target, { enabled: true });
    return { ok: true, projectId: project.projectId, root: "/tmp/project", path: "/tmp/project/.conductor/factory.json",
      source: "file", revision: "1", settings, memberLimitStrategy: "lead-reassign", paused: false, pausedSince: null, hold: null, decisions: [] };
  });
  const api = {
    factorySettings, intakeStatus: vi.fn(async () => status),
    intakeAdd: vi.fn<InboxWriteApi["intakeAdd"]>().mockResolvedValue({ ok: true, request }),
    intakeResume: vi.fn<InboxWriteApi["intakeResume"]>().mockResolvedValue({ ok: true, request }),
    intakeAddOutcome: vi.fn<InboxWriteApi["intakeAddOutcome"]>().mockResolvedValue({ state: "not-seen" }),
    intakeSend: vi.fn<InboxWriteApi["intakeSend"]>(),
    intakeSendOutcome: vi.fn<InboxWriteApi["intakeSendOutcome"]>().mockResolvedValue({ state: "not-seen" }),
    intakeSweep: vi.fn<InboxWriteApi["intakeSweep"]>(),
  } satisfies InboxWriteApi;
  return { api, data, storage, create: () => createInboxActions(api, storage) };
}

describe("Inbox write boundary", () => {
  it("denies production operations before journal or API access", async () => {
    await expect(productionInboxActions.add(project, draft, target)).rejects.toThrow("Live Inbox actions");
    await expect(productionInboxActions.send(project, target, [1])).rejects.toThrow("Live Inbox actions");
    await expect(productionInboxActions.resume(project, request.id)).rejects.toThrow("Live Inbox actions");
    await expect(productionInboxActions.sweep(project)).rejects.toThrow("Live Inbox actions");
    expect(await productionInboxActions.checkAdd(project)).toBeNull();
    expect(await productionInboxActions.checkSend(project)).toBeNull();
  });

  it("validates immutable Add fields and journal read-back before dispatch", async () => {
    const { api, data, storage, create } = setup();
    await expect(create().add(project, { ...draft, title: "  " }, target)).rejects.toThrow();
    expect(data.size).toBe(0);
    storage.setItem = () => {};
    await expect(create().add(project, draft, target)).rejects.toThrow("recovery storage");
    expect(api.intakeAdd).not.toHaveBeenCalled();
  });

  it("does not replace a corrupt or wrongly scoped record", async () => {
    const { api, data, create } = setup();
    data.set(`${key}add`, JSON.stringify({ version: 1, kind: "add", selector: { projectId: "other" },
      attemptId: crypto.randomUUID(), fields: { ...draft, title: "Export report" }, target }));
    await expect(create().add(project, draft, target)).rejects.toThrow("recovery storage");
    expect(api.intakeAdd).not.toHaveBeenCalled();
    expect(data.size).toBe(1);
  });

  it("preserves a lost Add through not-seen, then resumes the original project and request", async () => {
    const { api, data, create } = setup();
    api.intakeAdd.mockRejectedValueOnce(new Error("reply lost"));
    expect(await create().add(project, draft, target)).toMatchObject({ state: "not-seen" });
    const sent = api.intakeAdd.mock.calls[0][0];
    expect(sent).toMatchObject({ ...project, title: "Export report", openIssue: true });
    const journal = data.get(`${key}add`);
    const reloaded = create();
    await expect(reloaded.add(project, { ...draft, title: "Changed" }, target)).rejects.toThrow();
    expect(api.intakeAdd).toHaveBeenCalledTimes(1);
    expect(data.get(`${key}add`)).toBe(journal);
    api.intakeAddOutcome.mockResolvedValue({ state: "incomplete", requestId: request.id, code: "network", message: "Needs recovery" });
    await reloaded.checkAdd(project);
    expect(api.intakeAddOutcome).toHaveBeenLastCalledWith({ ...project, attemptId: sent.attemptId });
    await expect(reloaded.resume(project, "I00000002")).rejects.toThrow();
    expect(await reloaded.resume(project, request.id)).toMatchObject({ state: "committed" });
    expect(api.intakeResume).toHaveBeenCalledExactlyOnceWith({ ...project, requestId: request.id }, target);
    expect(data.has(`${key}add`)).toBe(false);
  });

  it("releases the recovery journal after a project-scoped CLI abandonment without submitting another Add", async () => {
    const { api, data, create } = setup();
    api.intakeAdd.mockResolvedValueOnce({ ok: false, requestId: request.id, code: "network", message: "Needs recovery" });
    await create().add(project, draft, target);
    const abandoned = { state: "abandoned", requestId: request.id, code: "network", message: "Needs recovery" } as const;
    api.intakeAddOutcome.mockResolvedValue(abandoned);
    const reopened = create();
    expect(await reopened.checkAdd(project)).toMatchObject(abandoned);
    expect(data.has(`${key}add`)).toBe(false);
    await expect(reopened.resume(project, request.id)).rejects.toThrow("Check the original request");
    expect(api.intakeResume).not.toHaveBeenCalled();
    expect(api.intakeAdd).toHaveBeenCalledTimes(1);
  });

  it("blocks target drift on Add, Send and journal-backed Resume without downgrading", async () => {
    const { api, data, create } = setup();
    const current = await api.factorySettings();
    if (!current.ok) throw new Error("fixture settings unavailable");
    api.intakeAdd.mockResolvedValueOnce({ ok: false, requestId: request.id, code: "network", message: "Needs recovery" });
    const actions = create();
    await actions.add(project, draft, target);
    current.settings.intake.github.label = "changed";
    api.factorySettings.mockResolvedValue(current);
    await expect(actions.resume(project, request.id)).rejects.toThrow("target changed");
    await expect(actions.send(project, target, [1])).rejects.toThrow("target changed");
    await expect(actions.add({ projectId: "other" }, draft, target)).rejects.toThrow("target changed");
    expect(api.intakeAdd).toHaveBeenCalledTimes(1);
    expect(api.intakeResume).not.toHaveBeenCalled();
    expect(api.intakeSend).not.toHaveBeenCalled();
    expect(data.size).toBe(1);
  });

  it("uses durable Send outcomes instead of trusting flattened errors", async () => {
    const { api, create } = setup();
    api.intakeSend.mockResolvedValueOnce({ labelled: 0, results: [{ number: 1, result: "error", error: "network" }] });
    api.intakeSendOutcome.mockResolvedValue({ state: "incomplete", results: [{ number: 1, result: "uncertain" }] });
    const actions = create();
    const report = await actions.send(project, target, Array.from({ length: 51 }, (_, n) => n + 1));
    expect(report.unresolved).toContain(1);
    expect(report.unsent).toEqual([51]);
    expect(api.intakeSend).toHaveBeenCalledTimes(1);
    await expect(actions.acknowledgeSend(project)).rejects.toThrow();
    await expect(actions.send(project, target, [51])).rejects.toThrow();
  });

  it("stops after losing the middle chunk, restoring groups only until acknowledgement", async () => {
    const { api, data, create } = setup();
    const labelled = (numbers: number[]) => numbers.map((number) => ({ number, result: "labelled" as const }));
    const first = Array.from({ length: 50 }, (_, n) => n + 1);
    const middle = first.map((n) => n + 50);
    const confirmedMiddle = [...labelled(middle.slice(1)), { number: 51, result: "error" as const, error: "network" }];
    api.intakeSend.mockResolvedValueOnce({ labelled: 50, results: labelled(first) }).mockRejectedValueOnce(new Error("lost middle"));
    api.intakeSendOutcome.mockResolvedValueOnce({ state: "not-seen" });
    const report = await create().send(project, target, [...first, ...middle, 101]);
    expect(report).toMatchObject({ unresolved: middle, unsent: [101] });
    const chunks = api.intakeSend.mock.calls.map(([input]) => input);
    expect(chunks.map(({ numbers }) => numbers)).toEqual([first, middle]);
    expect(chunks[0].sendId).not.toBe(chunks[1].sendId);
    api.intakeSendOutcome.mockImplementation(async ({ sendId }) => ({ state: "committed", results: sendId === chunks[0].sendId ? labelled(first) : confirmedMiddle }));
    const reloaded = create();
    expect(await reloaded.checkSend(project)).toMatchObject({ unresolved: [], unsent: [101], failed: [51] });
    expect(api.intakeSendOutcome).toHaveBeenCalledWith({ ...project, sendId: chunks[1].sendId });
    await expect(reloaded.send(project, target, [101])).rejects.toThrow();
    expect(await reloaded.acknowledgeSend(project)).toMatchObject({ unsent: [101], failed: [51] });
    expect(data.size).toBe(0);
    expect(await create().checkSend(project)).toBeNull();
    expect(api.intakeSend).toHaveBeenCalledTimes(2);
  });
});

it("shows a failed dispatch-intent write as unsent immediately and after reload", async () => {
  const { api, storage, create } = setup();
  const set = storage.setItem;
  storage.setItem = (key, value) => {
    if (JSON.parse(value).chunks[0].dispatchIntent) throw new Error("disk full");
    set(key, value);
  };
  expect(await create().send(project, target, [7, 9])).toMatchObject({ unsent: [7, 9], unresolved: [] });
  expect(await create().checkSend(project)).toMatchObject({ unsent: [7, 9], unresolved: [] });
  expect(api.intakeSend).not.toHaveBeenCalled();
  expect(api.intakeSendOutcome).not.toHaveBeenCalled();
});
