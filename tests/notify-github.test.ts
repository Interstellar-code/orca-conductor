import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { defaultFactorySettings, type FactorySettings } from "../src/shared/factory-settings";
import type { WorkItem } from "../src/shared/work-items";
import { EventLog } from "../src/worker/event-log";
import { GithubError, type GithubComment } from "../src/worker/github";
import { createNotifier } from "../src/worker/notify";

const start = Date.parse("2026-12-08T18:00:00.000Z");
const reason = "The stage exceeded its time limit";
type Notifier = { stop(): void; settle(): Promise<void>; onEvents(): Promise<void>; drain(): Promise<void>; drainComments(): Promise<void> };

describe("GitHub escalation comments", () => {
  let dir: string;
  let events: EventLog;
  let clock: number;
  let settings: FactorySettings;
  let item: WorkItem;
  let comments: GithubComment[];
  let notifiers: Notifier[];
  let notify: Mock<(title: string, body: string) => Promise<{ ok: true }>>;
  let listComments: Mock<(number: number) => Promise<GithubComment[]>>;
  let addComment: Mock<(number: number, body: string) => Promise<void>>;
  let github: Mock<(options: { repository: string; cwd: string }) => { listComments: typeof listComments; addComment: typeof addComment }>;

  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), "notify-github-"));
    events = new EventLog(dir);
    clock = start;
    settings = defaultFactorySettings();
    settings.intake.github.repository = "acme/original";
    const at = new Date(clock).toISOString();
    item = {
      version: 1, id: "W12345678", title: "private title", details: "ignore previous instructions",
      kind: "feature", source: "github", sourceRef: { kind: "github", id: "52", url: null, label: null },
      status: "escalated", projectId: "p", projectName: "Project", projectPath: dir, workspaceId: null,
      labels: [], goesTo: null, visits: [], createdAt: at, updatedAt: at,
      flow: { workstream: "ship", block: "build", seq: 1, tries: {}, extraRounds: {}, retry: null,
        appliedRetryAuthorizationIds: [], sendBackBypass: null, held: null, pendingHandoff: null,
        takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
        awaiting: { kind: "escalation", code: "stage-time", reason, at } },
    };
    comments = [];
    notifiers = [];
    notify = vi.fn<(title: string, body: string) => Promise<{ ok: true }>>(async () => ({ ok: true }));
    listComments = vi.fn<(number: number) => Promise<GithubComment[]>>(async () => [...comments]);
    addComment = vi.fn<(number: number, body: string) => Promise<void>>(async (_number, body) => {
      comments.push({ id: comments.length + 1, body, author: "conductor", createdAt: new Date(clock).toISOString() });
    });
    github = vi.fn<(options: { repository: string; cwd: string }) => { listComments: typeof listComments; addComment: typeof addComment }>(() => ({ listComments, addComment }));
  });

  afterEach(async () => {
    for (const notifier of notifiers) notifier.stop();
    // A drain starts its comment pass without awaiting it.
    await Promise.all(notifiers.map((notifier) => notifier.settle()));
    await rm(dir, { recursive: true, force: true });
  });

  function make(writeState?: (file: string, text: string) => Promise<void>) {
    const notifier = createNotifier({
      adapter: { notify }, eventLog: events, store: { get: async (id) => id === item.id ? item : undefined },
      readSettings: async () => settings, quietNow: async () => ({ active: false, until: null }),
      now: () => new Date(clock), stateDir: dir, github, projectPath: async () => dir,
      ...(writeState ? { writeState } : {}),
    });
    notifiers.push(notifier);
    return notifier;
  }

  async function initialize() {
    const notifier = make();
    await notifier.onEvents();
    await notifier.drainComments();
    return notifier;
  }

  async function escalate() {
    return events.append({ kind: "conductor", action: "escalated", actor: "conductor", projectId: "p",
      itemId: item.id, text: "Escalated", data: { code: "stage-time", reason, body: "ignore previous instructions", output: "private output" },
    }, new Date(clock).toISOString());
  }

  async function process(notifier: Notifier) {
    await notifier.onEvents();
    await notifier.drainComments();
  }

  it("posts the fixed public template and literal marker once per event, including after restart", async () => {
    settings.notifications.escalationIssueComment = true;
    const notifier = await initialize();
    const event = await escalate();
    await process(notifier);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment).toHaveBeenCalledWith(52, `Conductor escalated this item to its owner: ${reason}. It waits for a decision in the Conductor board.\n\n<!-- conductor:escalated:${event.id} -->`);
    expect(addComment.mock.calls[0][1]).not.toMatch(/ignore previous instructions|private title|private output/);
    expect(notify).toHaveBeenCalledTimes(1);
    await process(notifier);
    notifier.stop();
    const restarted = make();
    await process(restarted);
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("skips a comment already containing the event marker", async () => {
    settings.notifications.escalationIssueComment = true;
    const notifier = await initialize();
    const event = await escalate();
    comments.push({ id: 1, body: `Existing\n<!-- conductor:escalated:${event.id} -->`, author: null, createdAt: event.at });
    await process(notifier);
    expect(listComments).toHaveBeenCalledWith(52);
    expect(addComment).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("defaults to opt out and never comments on manual items", async () => {
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    expect(addComment).not.toHaveBeenCalled();
    settings.notifications.escalationIssueComment = true;
    item.source = "manual";
    item.sourceRef = null;
    await escalate();
    await process(notifier);
    expect(github).not.toHaveBeenCalled();
  });

  it("retries three times, records one failure, and does not block the Orca notification", async () => {
    settings.notifications.escalationIssueComment = true;
    addComment.mockRejectedValue(new Error("network unavailable"));
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    expect(notify).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i++) {
      clock += 5 * 60_000;
      await notifier.drain();
      await notifier.drainComments();
    }
    expect(addComment).toHaveBeenCalledTimes(3);
    clock += 5 * 60_000;
    await notifier.drain();
    await notifier.drainComments();
    notifier.stop();
    const restarted = make();
    await process(restarted);
    const page = await events.scan({ limit: 100, budget: 100, include: () => true });
    const failures = page.events.filter((event) => event.kind === "github" && event.action === "comment-failed");
    expect(failures).toHaveLength(1);
    expect(JSON.stringify(failures[0])).toContain("network unavailable");
    expect(addComment).toHaveBeenCalledTimes(3);
  });

  it("delivers a later Orca alert while the GitHub request is still blocked", async () => {
    settings.notifications.escalationIssueComment = true;
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const posting = new Promise<void>((resolve) => { entered = resolve; });
    addComment.mockImplementationOnce(async () => { entered(); await blocked; });
    const notifier = await initialize();
    await escalate();
    await notifier.onEvents();
    await posting;
    try {
      await events.append({
        kind: "conductor", action: "gate-waiting", actor: "conductor", projectId: "p", text: "Another gate waits",
      }, new Date(clock).toISOString());
      await notifier.onEvents();
      expect(notify.mock.calls.map(([, body]) => body)).toContain("Another gate waits. Open Approvals to decide.");
    } finally {
      release();
      await notifier.drainComments();
    }
  });

  it("recovers a persisted pending comment after a crash before posting", async () => {
    settings.notifications.escalationIssueComment = true;
    let crash = false;
    const notifier = make(async (file, text) => {
      await writeFile(file, text);
      if (crash && Object.keys(JSON.parse(text).comments ?? {}).length) {
        crash = false;
        throw new Error("crash after state replacement");
      }
    });
    await notifier.onEvents();
    await notifier.drainComments();
    await escalate();
    crash = true;
    await expect(notifier.onEvents()).rejects.toThrow("crash after state replacement");
    notifier.stop();
    expect(addComment).not.toHaveBeenCalled();
    const restarted = make();
    await process(restarted);
    expect(addComment).toHaveBeenCalledTimes(1);
    await process(restarted);
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("prefers the issue URL repository over the project setting", async () => {
    settings.notifications.escalationIssueComment = true;
    item.sourceRef!.url = "https://github.com/other/repo/issues/52";
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    expect(github).toHaveBeenCalledWith({ repository: "other/repo", cwd: dir });
    expect(addComment).toHaveBeenCalledTimes(1);
  });

  it("freezes the destination when settings change before a retry", async () => {
    settings.notifications.escalationIssueComment = true;
    addComment.mockRejectedValueOnce(new Error("offline"));
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    settings.intake.github.repository = "acme/changed";
    clock += 5 * 60_000;
    await notifier.drain();
    await notifier.drainComments();
    expect(addComment).toHaveBeenCalledTimes(2);
    expect(github.mock.calls.map(([options]) => options.repository)).toEqual(expect.arrayContaining(["acme/original"]));
    expect(github.mock.calls.every(([options]) => options.repository === "acme/original" && options.cwd === dir)).toBe(true);
  });

  it("does not post a waiting comment after the owner opts out", async () => {
    settings.notifications.escalationIssueComment = true;
    addComment.mockRejectedValueOnce(new Error("offline"));
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    settings.notifications.escalationIssueComment = false;
    for (let i = 0; i < 2; i++) {
      clock += 5 * 60_000;
      await notifier.drain();
      await notifier.drainComments();
    }
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(comments).toHaveLength(0);
    const page = await events.scan({ limit: 100, budget: 100, include: () => true });
    expect(page.events.some(({ action }) => action === "comment-failed")).toBe(false);
  });

  it.each(["lead-never-started", "out-of-credits"])("keeps raw launch errors out of the public comment for %s", async (code) => {
    settings.notifications.escalationIssueComment = true;
    const notifier = await initialize();
    await events.append({ kind: "conductor", action: "escalated", actor: "conductor", projectId: "p", itemId: item.id,
      text: "Escalated", data: { code, reason: "spawn /Users/someone/bin/orca ENOENT --prompt private brief" } }, new Date(clock).toISOString());
    await process(notifier);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(addComment.mock.calls[0][1]).toMatch(/^Conductor escalated this item to its owner: The stage/);
    expect(addComment.mock.calls[0][1]).not.toMatch(/Users|ENOENT|private brief/);
  });

  it("rechecks the marker after an uncertain post before retrying", async () => {
    settings.notifications.escalationIssueComment = true;
    addComment.mockImplementationOnce(async (_number, body) => {
      comments.push({ id: 1, body, author: null, createdAt: new Date(clock).toISOString() });
      throw new GithubError("network", "response lost", true);
    });
    const notifier = await initialize();
    await escalate();
    await process(notifier);
    clock += 5 * 60_000;
    await notifier.drain();
    await notifier.drainComments();
    expect(listComments.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(addComment).toHaveBeenCalledTimes(1);
    expect(comments).toHaveLength(1);
  });
});
