import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { addTasks, createRun, upsertMember } from "../src/shared/collab";
import { conductorStateRoot, dataDir } from "../src/shared/paths";
import { TeamSchema } from "../src/shared/team";
import type { ApprovalsView } from "../src/shared/views";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import * as appUnderTest from "../src/worker/app-under-test";
import { handleShim, noteAgentWorking, onAgentStatus } from "../src/worker/collab";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { Store } from "../src/worker/store";

it("keeps a managed UI check and its evidence through restart, retry, and project handover", async () => {
  // Keep the worker socket in this unique home even on macOS, where $TMPDIR is long.
  const home = await realpath(await mkdtemp(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "e-flow-")));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = "2026-12-19T10:00:00.000Z";
  vi.setSystemTime(new Date(now));
  const root = join(home, "project");
  const projectId = "web";
  const address = "http://localhost:3000";
  const dir = dataDir(await realpath("src"), process.platform, home);
  const stateRoot = conductorStateRoot(home);
  const first = { id: "R00000001", ws: "w1", path: join(home, "work-a"), lead: "lead-a", qa: "qa-a" };
  const second = { id: "R00000002", ws: "w2", path: join(home, "work-b"), lead: "lead-b", qa: "qa-b" };
  const team = TeamSchema.parse({ version: 2, name: "Web", mode: "team", lead: { agent: "omp" }, lazyStart: true, shareTabs: false, roles: [
    { name: "qa", agent: "omp", ui: { on: true, testers: ["orca-browser"] } }, { name: "dev", agent: "omp" },
  ] });
  const terminalPaths = new Map<string, string>();
  const appOperations: string[][] = [];
  const handlers = new Map<string, Parameters<OrcaWorker["panels"]["handle"]>[1]>();
  const host: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => false, call: async <T,>(method: string) => (method === "project.list"
      ? { projects: [{ id: projectId, name: "Web", path: root, hostId: "local" }] } : {}) as T },
    commands: { register: () => ({ dispose() {} }) }, events: { on: () => ({ dispose() {} }) }, hooks: { on: () => ({ dispose() {} }) },
    panels: { post() {}, handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null }, log: vi.fn(),
  };
  const adapter = OrcaAdapter.prototype;
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([first, second].map(run => ({ id: run.ws, kind: "worktree", name: run.ws,
    projectId, path: run.path, branch: run.ws, hostId: "local" })));
  vi.spyOn(adapter, "focusedWorkspace").mockResolvedValue({ workspaceId: first.ws, displayName: "Web", branch: first.ws, terminals: [] });
  vi.spyOn(adapter, "skillsInstalled").mockResolvedValue({ skills: [] });
  vi.spyOn(adapter, "mcpServers").mockResolvedValue({ servers: [] });
  vi.spyOn(adapter, "rawCli").mockRejectedValue(new Error("unknown command 'orchestration'"));
  vi.spyOn(adapter, "terminalAlive").mockResolvedValue(true);
  vi.spyOn(adapter, "probeState").mockResolvedValue("done");
  vi.spyOn(adapter, "isIdle").mockReturnValue(true);
  vi.spyOn(adapter, "send").mockResolvedValue(true);
  const launch = vi.spyOn(adapter, "launch").mockResolvedValue({ terminalId: "dev-a", surface: "terminal", note: null });
  vi.spyOn(adapter, "runInTerminal").mockImplementation(async (path, line) => {
    const token = /'([\da-f-]{36})'$/.exec(line)?.[1];
    if (!token || !line.includes("serve-test-app") || terminalPaths.size) throw new Error("Unexpected managed app launch");
    terminalPaths.set(token, path);
    appOperations.push(["start", path]);
    return token;
  });
  vi.spyOn(adapter, "terminalStatus").mockImplementation(async handle => {
    const worktreePath = terminalPaths.get(handle);
    return worktreePath ? { handle, worktreePath, incarnationId: handle, verdict: "live" } : null;
  });
  vi.spyOn(adapter, "readTerminal").mockImplementation(async handle => terminalPaths.has(handle) ? [`[conductor:cmd:${handle}] started`] : []);
  vi.spyOn(adapter, "closeTerminal").mockImplementation(async handle => {
    const path = terminalPaths.get(handle);
    if (!path) throw new Error("Not the managed app");
    terminalPaths.delete(handle);
    appOperations.push(["stop", path]);
  });
  const probe = vi.spyOn(appUnderTest, "probeApp").mockImplementation(async url => url === address && terminalPaths.size > 0);
  const every = globalThis.setInterval;
  let tick: (() => Promise<void>) | undefined;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: (...args: unknown[]) => unknown, delay: number, ...args: unknown[]) => {
    if (delay === 30_000) {
      tick = async () => { await fn(...args); };
      return { unref() {} } as ReturnType<typeof every>;
    }
    return every(fn, delay, ...args);
  }) as typeof setInterval);

  const panel = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } } as unknown as Parameters<Parameters<OrcaWorker["panels"]["handle"]>[1]>[1];
  const call = (action: string, input: unknown) => handlers.get(`api.${action}`)!(input, panel);
  const cards = async () => (await call("approvals", { projectId }) as ApprovalsView).cards;
  const request = (run: typeof first, terminalId: string, command: string, input: unknown) =>
    handleShim({ command, input, terminalId, workspaceId: run.ws, cwd: run.path, userDataPath: null });
  const onFirst = (command: string, input: unknown) => request(first, first.qa, command, input);
  const load = async () => { const store = new Store(dir); await store.load(); return store; };
  const task = async (id: string, index = 0) => (await load()).get(id)?.tasks[index];
  const claim = async (feedback?: string) => {
    const response = await onFirst("task", { action: "claim", id: "T1" });
    expect(response.isError, response.text).toBe(false);
    if (feedback) expect(response.text).toContain(feedback);
    const binding = /UI attempt binding: (\S+)/.exec(response.text)?.[1];
    expect(binding, response.text).toBeTruthy();
    return binding!;
  };
  const add = (attempt: string, label: string, step: number, failed = false) =>
    onFirst("evidence", { action: "add", file: join(first.path, "shot.png"), label, step, failed, attempt });
  const done = (attempt: string) => onFirst("task", { action: "done", id: "T1", result: "Verified the page", attempt });
  const getCard = async () => {
    const found = (await cards()).filter(card => card.kind === "ui-check");
    expect(found).toHaveLength(1);
    return found[0];
  };
  const events = new EventLog(dir, { stateRoot });

  try {
    await mkdir(stateRoot, { mode: 0o700 });
    await mkdir(join(root, ".conductor"), { recursive: true });
    await writeFile(join(root, ".conductor/factory.json"), JSON.stringify({ version: 1,
      commands: [{ id: "serve", name: "Serve", line: "serve-test-app", timeoutMinutes: 1 }],
      uitest: { app: { address, start: "serve", waitSeconds: 60 }, evidence: { onApproval: true } },
    }));
    const persisted = await load();
    for (const run of [first, second]) {
      await mkdir(run.path);
      await persisted.setLead({ terminalId: run.lead, projectId, projectName: "Web", workspaceId: run.ws, path: run.path,
        team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: now, endedAt: null });
      await persisted.setMember({ terminalId: run.qa, leadTerminalId: run.lead, role: "qa", agent: "omp", title: "qa", createdAt: now,
        launchedFor: { runId: run.id, runCreatedAt: now, leadCreatedAt: now, launchId: run.qa }, uiLaunch: true });
      const brief = { title: "Test the page", goal: "Verify the UI", requirements: [], acceptance: [], constraints: [], outOfScope: [], userConfirmation: "Run the check" };
      const active = createRun({ id: run.id, leadAgentId: run.lead, workspaceId: run.ws, mode: "team", title: brief.title, rounds: 1, brief, now });
      const staffed = upsertMember({ ...active, projectId }, { role: "qa", agentId: run.qa, title: "qa", task: "Test the page" }, now);
      await persisted.create(addTasks(staffed, [{ title: "Test the page", role: "qa" },
        ...(run === first ? [{ title: "Use the checked page", role: "dev", after: ["T1"] }] : [])], "lead", now).run);
    }
    const shot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    await writeFile(join(first.path, "shot.png"), shot);
    const boot = () => activate(host, { cliPath: "/fake/orca", scheduledIntake: false });
    await boot();
    const one = await claim();
    expect((await onFirst("evidence", { action: "status" })).text).toBe("App ready.");
    expect((await request(second, second.qa, "evidence", { action: "status" })).text).toContain(first.id);
    const claimSecond = () => request(second, second.qa, "task", { action: "claim", id: "T1" });
    expect((await claimSecond()).isError).toBe(true);
    expect(await task(second.id)).toMatchObject({ state: "todo", owner: null });
    expect(appOperations).toEqual([["start", first.path]]);

    for (const [i, label] of ["Page loaded", "Menu opened", "Menu failed"].entries()) {
      expect(await add(one, label, i + 1, i === 2)).toMatchObject({ isError: false, text: `Evidence added: E${i + 1}` });
    }
    expect(await readFile(join(dir, "evidence", first.id, "E3.png"))).toEqual(shot);
    expect(await done(one)).toMatchObject({ isError: false, text: "T1 is done and waits for a UI check. End your turn." });
    expect(await task(first.id)).toMatchObject({ state: "done", uiCheck: { state: "waiting", check: 1 } });
    // A change that lands while a recovery pass runs waits for the next pass, one second later.
    await vi.waitFor(async () => expect(await getCard()).toMatchObject({ evidence: { total: 3, failedStep: 3, items: [
      { label: "Page loaded", check: 1 }, { label: "Menu opened", check: 1 }, { label: "Menu failed", check: 1, failed: true },
    ] } }), { timeout: 2500 });
    const before = await getCard();
    expect(await task(first.id, 1)).toMatchObject({ state: "todo", owner: null });
    expect(launch).not.toHaveBeenCalled();
    expect((await request(first, first.lead, "close", {})).isError).toBe(true);

    await deactivate();
    vi.setSystemTime(new Date(Date.parse(now) + 120_000));
    probe.mockClear();
    await boot();
    expect(probe).toHaveBeenCalledWith(address);
    const restored = await getCard();
    expect(restored).toMatchObject({ id: before.id, revision: before.revision, evidence: before.evidence });
    expect((await claimSecond()).isError).toBe(true);
    expect(appOperations).toEqual([["start", first.path]]);

    const note = "Fix the menu before retrying.";
    expect(await call("sendBackCard", { projectId, cardId: restored.id, revision: restored.revision, note })).toMatchObject({ ok: true });
    expect(await task(first.id)).toMatchObject({ state: "todo", feedback: note });
    expect(await cards()).toEqual([]);
    expect(launch).not.toHaveBeenCalled();
    expect((await claimSecond()).isError).toBe(true);
    const two = await claim(note);
    expect(two).not.toBe(one);
    expect(await add(two, "Menu passes on retry", 1)).toMatchObject({ isError: false, text: "Evidence added: E4" });
    expect((await done(two)).isError).toBe(false);
    await vi.waitFor(getCard, { timeout: 2500 });
    const retry = await getCard();
    expect(retry.id).not.toBe(restored.id);
    expect(retry.evidence).toMatchObject({ total: 1, failedStep: null, items: [{ check: 2, label: "Menu passes on retry" }] });
    expect(await call("approveCard", { projectId, cardId: retry.id, revision: retry.revision })).toMatchObject({ ok: true });
    expect(await task(first.id)).toMatchObject({ state: "done", uiCheck: { state: "passed", check: 2 } });
    expect(launch).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ path: first.path, prompt: expect.stringContaining("Use the checked page") }));
    expect(appOperations).toEqual([["start", first.path]]);
    expect((await claimSecond()).isError).toBe(true);

    expect((await request(first, "dev-a", "task", { action: "claim", id: "T2" })).isError).toBe(false);
    expect((await request(first, "dev-a", "task", { action: "done", id: "T2", result: "Used the checked page" })).isError).toBe(false);
    for (const id of [first.qa, "dev-a"]) noteAgentWorking(id);
    vi.setSystemTime(new Date(Date.parse(now) + 140_000));
    for (const terminalId of [first.qa, "dev-a"]) await onAgentStatus({ terminalId, state: "done" });
    const close = await request(first, first.lead, "close", {});
    expect(close.isError, close.text).toBe(false);
    // App handover is fenced until UI-check recovery durably drains the audit outbox.
    await vi.waitFor(async () => expect((await load()).get(first.id)?.uiLedger?.outbox).toEqual([]), { timeout: 2500 });
    expect(tick).toBeDefined();
    await tick!();
    expect(appOperations).toEqual([["start", first.path], ["stop", first.path], ["start", second.path]]);
    expect((await claimSecond()).isError).toBe(false);

    const history = (await events.list({ runId: first.id })).events;
    expect(history.filter(event => event.action === "evidence-added")).toHaveLength(4);
    expect(history.filter(event => event.action === "ui-check-waiting").map(event => event.data?.check).sort()).toEqual([1, 2]);
    const resolutions = history.filter(event => event.action === "ui-check-sent-back" || event.action === "ui-check-passed");
    expect(resolutions).toHaveLength(2);
    expect(resolutions).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "ui-check-sent-back", actor: "user", data: expect.objectContaining({ taskId: "T1", check: 1, screenshotCount: 3, note }) }),
      expect.objectContaining({ action: "ui-check-passed", actor: "user", data: expect.objectContaining({ taskId: "T1", check: 2, screenshotCount: 1 }) }),
    ]));
    expect(history.filter(event => event.action === "app-started" || event.action === "app-stopped").map(event => event.action).sort())
      .toEqual(["app-started", "app-stopped"]);
  } finally {
    await deactivate();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(home, { force: true, recursive: true });
  }
});
