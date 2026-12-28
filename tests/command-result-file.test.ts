import { execFileSync } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Util from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandRunner, type CommandContext } from "../src/worker/commands";
import { CommandResults } from "../src/worker/command-results";
import { createCommandResultFiles, type CommandResultFiles } from "../src/worker/command-result-file";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { conductorStateRoot, dataDir } from "../src/shared/paths";
import { FlowSchema } from "../src/shared/workstream-flow";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createRun } from "../src/shared/collab";
import type { CommandRunPreview } from "../src/shared/board-views";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const runtimeControl = vi.hoisted(() => ({ beforeSpawn: undefined as (() => void) | undefined,
  failure: undefined as string | undefined, reply: undefined as string | undefined, child: vi.fn() }));
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof ChildProcess>();
  // The hoisted module factory runs before static imports. Preserve the real promisified child process.
  const { promisify } = await vi.importActual<typeof Util>("node:util");
  const spawn = promisify(actual.execFile);
  return { ...actual, execFile: Object.assign((...args: Parameters<typeof actual.execFile>) => actual.execFile(...args), {
    [promisify.custom]: (file: string, args: string[], options: { cwd: string; timeout: number; env: NodeJS.ProcessEnv }) => {
      runtimeControl.child(file, args, options);
      runtimeControl.beforeSpawn?.();
      if (runtimeControl.failure || runtimeControl.reply !== undefined) {
        const response = runtimeControl.failure ? Promise.reject(new Error(runtimeControl.failure))
          : Promise.resolve({ stdout: runtimeControl.reply, stderr: "" });
        return Object.assign(response, { child: {} });
      }
      return spawn(file, args, { ...options, encoding: "utf8" });
    },
  }) };
});

let root: string;
let checkout: string;
let ns: string;
let worktree: string;
let outside: string;
const runId = "RA1B2C3D4";

async function fresh(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return realpath(dir);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-result-file-")));
  checkout = await fresh(join(root, "checkout"));
  ns = await fresh(join(root, "worker's state"));
  worktree = await fresh(join(root, "worktree"));
  outside = join(root, "outside");
  await writeFile(outside, "sentinel");
  await mkdir(join(checkout, ".conductor"), { recursive: true });
  await writeFile(join(checkout, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "verify", name: "Verify", line: `printf '{"ok":true,"summary":"done"}' > "$CONDUCTOR_RESULT_FILE"`, timeoutMinutes: 1, resultFile: true },
    { id: "another", name: "Another", line: "exit 0", timeoutMinutes: 1, resultFile: true },
  ] }));
});

afterEach(async () => {
  runtimeControl.beforeSpawn = runtimeControl.failure = runtimeControl.reply = undefined;
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});

const runtime = { nodeExecutable: process.execPath, supportsEval: true } as const;

async function files(): Promise<CommandResultFiles> {
  const created = await createCommandResultFiles({ dir: ns, runtime,
    checkouts: async () => [checkout], verifyRun: async () => true });
  expect(created).toBeDefined();
  return created!;
}

const manualContext = (invocationId = randomUUID()): CommandContext => ({ projectId: "p1", invocationId,
  commandId: "verify", trigger: "manual", actor: "user", from: "settings", resultPolicy: "configured" });

const automatedContext = (over: Partial<CommandContext> = {}): CommandContext => ({ projectId: "p1",
  invocationId: randomUUID(), commandId: "verify", trigger: "exit", actor: "conductor", runId,
  resultPolicy: "configured", ...over });

describe("capability provenance", () => {
  it("enables file mode only with the worker's own absolute Node runtime", async () => {
    expect(await createCommandResultFiles({ dir: ns, checkouts: async () => [checkout], verifyRun: async () => true })).toBeUndefined();
    const wrong = await createCommandResultFiles({ dir: ns, runtime: { nodeExecutable: "/usr/bin/env", supportsEval: true },
      checkouts: async () => [checkout], verifyRun: async () => true });
    expect(wrong).toBeUndefined();
    const unsupported = await createCommandResultFiles({ dir: ns, runtime: { nodeExecutable: process.execPath, supportsEval: false as unknown as true },
      checkouts: async () => [checkout], verifyRun: async () => true });
    expect(unsupported).toBeUndefined();
    await files();
    expect(runtimeControl.child).toHaveBeenCalledExactlyOnceWith(process.execPath, ["-e", expect.any(String)], expect.objectContaining({
      cwd: ns, env: {}, timeout: 3000, killSignal: "SIGKILL",
    }));
  });

  it.each(["timed out", "runtime unavailable", "invalid probe reply"])("disables file mode on %s", async failure => {
    if (failure === "invalid probe reply") runtimeControl.reply = "wrong nonce";
    else runtimeControl.failure = failure;
    expect(await createCommandResultFiles({ dir: ns, runtime,
      checkouts: async () => [checkout], verifyRun: async () => true })).toBeUndefined();
  });

  it("disables file mode for a symlinked, group-writable or missing namespace", async () => {
    const link = join(root, "ns-link");
    await symlink(ns, link);
    const viaLink = await createCommandResultFiles({ dir: link, runtime, checkouts: async () => [checkout], verifyRun: async () => true });
    expect(viaLink).toBeUndefined();
    await chmod(ns, 0o775);
    const groupWritable = await createCommandResultFiles({ dir: ns, runtime, checkouts: async () => [checkout], verifyRun: async () => true });
    expect(groupWritable).toBeUndefined();
    await chmod(ns, 0o700);
    await rm(ns, { recursive: true, force: true });
    const missing = await createCommandResultFiles({ dir: ns, runtime, checkouts: async () => [checkout], verifyRun: async () => true });
    expect(missing).toBeUndefined();
  });
});

it.skipIf(process.platform === "win32")("default activation without host runtime proof refuses saved automated file mode without probing or downgrading", async () => {
  const home = await fresh(join(root, "home"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const namespace = dataDir(await realpath(fileURLToPath(new URL("../src", import.meta.url))), process.platform, home);
  const stateRoot = conductorStateRoot(home);
  const at = "2026-03-01T10:00:00.000Z";
  const point = { x: 0, y: 0 };
  const flow = FlowSchema.parse({ version: 1, name: "Verify", color: "#123456",
    blocks: [{ ...point, id: "in", kind: "start", title: "Intake", sub: "" },
      { ...point, id: "test", kind: "command", title: "Verify", mode: "run", command: "verify", onFail: "stop" },
      { ...point, id: "out", kind: "end", title: "Done", sub: "" }],
    links: [{ id: "first", from: "in", to: "test", on: "next" }, { id: "last", from: "test", to: "out", on: "next" }] });
  await mkdir(join(checkout, ".conductor", "workstreams"));
  await writeFile(join(checkout, ".conductor", "workstreams", "verify.flow.json"), JSON.stringify(flow));
  await mkdir(stateRoot, { mode: 0o700 });
  await new Store(namespace).load();
  const retainedAt = new Date().toISOString();
  await writeFile(join(namespace, "retention-state.json"), JSON.stringify({
    lastRunAt: retainedAt, lastOkAt: retainedAt, removed: 0, bytes: 0, error: null,
  }), { mode: 0o600 });
  const items = new WorkItems(namespace, { stateRoot });
  const item = await items.create({ projectId: "p1", title: "Verify changes", kind: "bug", source: "manual" }, at);
  const settings = { ...defaultFactorySettings(), commands: [
    { id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 1, scope: null, resultFile: true },
  ] };
  const entered = step({ settings, flows: { verify: { flow } }, at, itemId: item.id, projectId: "p1" },
    null, { type: "enter", receiptId: "enter-verify", workstream: "verify", block: "test", at });
  if (!entered.state) throw new Error("Missing command flow state.");
  await items.setFlowState(item.id, { ...entered.state, workspacePath: worktree }, entered.status, at, {
    expectedRevision: 0, openVisit: { workstream: "verify", stage: "test" },
  });

  const cli = join(root, "fixture-orca-cli");
  const wouldLaunch = join(root, "unexpected-terminal");
  await writeFile(cli, `if [ "$1 $2" = "terminal create" ]; then touch '${wouldLaunch}'; fi\nprintf '{}\\n'`, { mode: 0o700 });
  const registry = new Map<string, (input: unknown, context: unknown) => unknown>();
  const subscription = () => ({ dispose() {} });
  const host: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async <T,>(method: string) => {
      if (method === "project.list") return { projects: [{ id: "p1", path: checkout, hostId: "local", kind: "folder" }] } as T;
      if (method === "workspace.list") return { workspaces: [{ id: "ws", path: worktree, hostId: "local", projectId: "p1", kind: "worktree" }] } as T;
      return {} as T;
    } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    panels: { post() {}, handle(name, handler) {
      registry.set(name, (input, context) => handler(input, context as Parameters<typeof handler>[1]));
      return { dispose() { registry.delete(name); } };
    } },
    hooks: { on: subscription }, events: { on: subscription }, commands: { register: subscription }, log() {},
  };
  try {
    await activate(host, { cliPath: cli, scheduledIntake: false, stopCleanup: null });
    const readCommands = registry.get("api.commands");
    expect(readCommands).toBeDefined();
    expect(await readCommands!({ projectId: "p1" }, {})).toMatchObject({
      ok: true, live: false, capabilities: { resultFile: false },
      commands: [expect.objectContaining({ id: "verify", resultFile: true, last: expect.objectContaining({ outcome: "error" }) }), expect.anything()],
    });
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: {
      kind: "escalation", reason: "Command result files are unavailable.",
    } } });
    expect((await new EventLog(namespace, { stateRoot }).list({ itemId: item.id })).events.some(event => event.kind === "command"))
      .toBe(false);
    expect(runtimeControl.child.mock.calls.filter(([file, args]) => file === process.execPath && args[0] === "-e")).toEqual([]);
    await expect(readFile(wouldLaunch)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await deactivate();
    vi.unstubAllEnvs();
  }
});

it.skipIf(process.platform === "win32").each(["named", "inline"] as const)("registered automated command without journal proof starts once: %s", async mode => {
  const home = await fresh(join(root, "home"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const namespace = dataDir(await realpath(fileURLToPath(new URL("../src", import.meta.url))), process.platform, home);
  const stateRoot = conductorStateRoot(home);
  const at = "2026-03-01T10:00:00.000Z";
  const point = { x: 0, y: 0 };
  const flow = FlowSchema.parse({ version: 1, name: "Verify", color: "#123456",
    blocks: [{ ...point, id: "in", kind: "start", title: "Intake", sub: "" },
      { ...point, id: "test", kind: "command", title: "Verify", mode: "run", ...(mode === "named" ? { command: "verify" } : { oneOff: "exit 0" }), onFail: "stop" },
      { ...point, id: "out", kind: "end", title: "Done", sub: "" }],
    links: [{ id: "first", from: "in", to: "test", on: "next" }, { id: "last", from: "test", to: "out", on: "next" }] });
  await mkdir(join(checkout, ".conductor", "workstreams"));
  await writeFile(join(checkout, ".conductor", "workstreams", "verify.flow.json"), JSON.stringify(flow));
  await writeFile(join(checkout, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 1, resultFile: false },
  ] }));
  await mkdir(stateRoot, { mode: 0o700 });
  await new Store(namespace).load();
  const retainedAt = new Date().toISOString();
  await writeFile(join(namespace, "retention-state.json"), JSON.stringify({
    lastRunAt: retainedAt, lastOkAt: retainedAt, removed: 0, bytes: 0, error: null,
  }), { mode: 0o600 });
  const items = new WorkItems(namespace, { stateRoot });
  const item = await items.create({ projectId: "p1", title: "Verify changes", kind: "bug", source: "manual" }, at);
  const settings = { ...defaultFactorySettings(), commands: [
    { id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 1, scope: null, resultFile: false },
  ] };
  const entered = step({ settings, flows: { verify: { flow } }, at, itemId: item.id, projectId: "p1" },
    null, { type: "enter", receiptId: "enter-verify", workstream: "verify", block: "test", at });
  if (!entered.state) throw new Error("Missing command flow state.");
  await items.setFlowState(item.id, { ...entered.state, workspacePath: worktree }, entered.status, at, {
    expectedRevision: 0, openVisit: { workstream: "verify", stage: "test" },
  });
  const cli = join(root, "fixture-orca-cli");
  await writeFile(cli, `if [ "$1 $2" = "terminal create" ]; then printf 'T-fixture\\n'; else printf '{}\\n'; fi`, { mode: 0o700 });
  const registry = new Map<string, (input: unknown, context: unknown) => unknown>();
  const subscription = () => ({ dispose() {} });
  const host: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async <T,>(method: string) => {
      if (method === "project.list") return { projects: [{ id: "p1", path: checkout, hostId: "local", kind: "folder" }] } as T;
      if (method === "workspace.list") return { workspaces: [{ id: "ws", path: worktree, hostId: "local", projectId: "p1", kind: "worktree" }] } as T;
      if (method === "workspace.readContext") return { workspaceId: "ws" } as T;
      return {} as T;
    } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    panels: { post() {}, handle(name, handler) {
      registry.set(name, (input, context) => handler(input, context as Parameters<typeof handler>[1]));
      return { dispose() { registry.delete(name); } };
    } },
    hooks: { on: subscription }, events: { on: subscription }, commands: { register: subscription }, log() {},
  };
  const launch = vi.spyOn(OrcaAdapter.prototype, "runInTerminal").mockResolvedValue("T-fixture");
  try {
    await activate(host, { cliPath: cli, scheduledIntake: false, stopCleanup: null });
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    const snapshot = await items.routeSnapshot(item.id);
    expect(snapshot?.launch?.admissionWait).toBeUndefined();
    expect(launch).toHaveBeenCalledTimes(1);
  } finally { launch.mockRestore(); await deactivate(); vi.unstubAllEnvs(); }
});

it.skipIf(process.platform === "win32").each(["report", "runs"] as const)("registered worker command path: %s", async mode => {
  const home = await fresh(join(root, "home"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const namespace = dataDir(await realpath(fileURLToPath(new URL("../src", import.meta.url))), process.platform, home);
  const stateRoot = conductorStateRoot(home);
  const at = "2026-03-01T10:00:00.000Z";
  const point = { x: 0, y: 0 };
  const flow = FlowSchema.parse({ version: 1, name: "Verify", color: "#123456",
    blocks: [{ ...point, id: "in", kind: "start", title: "Intake", sub: "" },
      { ...point, id: "test", kind: "command", title: "Verify", mode: "run", command: "verify", onFail: "stop" },
      { ...point, id: "out", kind: "end", title: "Done", sub: "" }],
    links: [{ id: "first", from: "in", to: "test", on: "next" }, { id: "last", from: "test", to: "out", on: "next" }] });
  await mkdir(join(checkout, ".conductor", "workstreams"));
  await writeFile(join(checkout, ".conductor", "workstreams", "verify.flow.json"), JSON.stringify(flow));
  await mkdir(stateRoot, { mode: 0o700 });
  const store = new Store(namespace);
  await store.load();
  await store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", mode: "team", title: "Run", now: at }), projectId: "p1" });
  const retainedAt = new Date().toISOString();
  await writeFile(join(namespace, "retention-state.json"), JSON.stringify({
    lastRunAt: retainedAt, lastOkAt: retainedAt, removed: 0, bytes: 0, error: null,
  }), { mode: 0o600 });
  await new WorkItems(namespace, { stateRoot }).create({ projectId: "p1", title: "Verify changes", kind: "bug", source: "manual" }, at);
  const cli = join(root, "fixture-orca-cli");
  const registry = new Map<string, (input: unknown, context: unknown) => unknown>();
  const subscription = () => ({ dispose() {} });
  const host: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async <T,>(method: string) => {
      if (method === "project.list") return { projects: [{ id: "p1", path: checkout, hostId: "local", kind: "folder" }] } as T;
      if (method === "workspace.list") return { workspaces: [{ id: "ws", path: worktree, hostId: "local", projectId: "p1", kind: "worktree" }] } as T;
      if (method === "workspace.readContext") return { workspaceId: "ws" } as T;
      return {} as T;
    } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    panels: { post() {}, handle(name, handler) {
      registry.set(name, (input, context) => handler(input, context as Parameters<typeof handler>[1]));
      return { dispose() { registry.delete(name); } };
    } },
    hooks: { on: subscription }, events: { on: subscription }, commands: { register: subscription }, log() {},
  };
  try {
    const launch = vi.spyOn(OrcaAdapter.prototype, "runInTerminal").mockResolvedValue("T-fixture");
      const trust = vi.spyOn(OrcaAdapter.prototype, "trustedCommandOwner").mockReturnValue(false);
      try {
        await activate(host, { cliPath: cli, scheduledIntake: false, stopCleanup: null,
          commandJournalProof: async () => true, runCommandProof: { trusted: () => true, generation: () => 1,
            discovery: { available: () => true, find: async () => null, launch: (_identity, path, line, title) => launch(path, line, title),
              terminate: async () => {}, terminated: async () => false } } });
        const source = { panel: { id: "editor", surface: "editor", contributionId: mode === "report" ? "run" : "factory-board" } };
        const sidebar = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
        const call = (name: string, value: unknown, caller: unknown) => registry.get(`api.${name}`)!(value, caller);
        const menu = await call("runCommandMenu", { runId }, source) as { menu: { revision: string } };
        const proposal = { runId, commandId: "verify", expectedRevision: menu.menu.revision, operationId: randomUUID() };
        expect(await call("proposeRunCommand", proposal, source)).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
        expect(await call("pendingCommandRun", {}, sidebar)).toBeNull();
        trust.mockReturnValue(true);
        expect(await call("proposeRunCommand", { ...proposal, from: mode }, source)).toMatchObject({ ok: false });
        expect(await call("proposeRunCommand", proposal, source)).toMatchObject({ ok: true });
        const preview = await call("pendingCommandRun", {}, sidebar) as CommandRunPreview;
        expect(preview).toMatchObject({ cwd: worktree, requestId: proposal.operationId });
        const answer = { projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true };
        expect(await call("commandRunNow", answer, source)).toMatchObject({ ok: false });
        expect(launch).not.toHaveBeenCalled();
        expect(await call("commandRunNow", answer, sidebar)).toMatchObject({ ok: true });
        expect(launch).toHaveBeenCalledOnce();
        expect(await call("runCommandStatus", { runId }, source)).toMatchObject({ ok: true, status: { from: mode, state: "running" } });
        expect((await new EventLog(namespace, { stateRoot }).list({ runId })).events).toContainEqual(expect.objectContaining({
          kind: "command", action: "started", data: expect.objectContaining({ from: mode, invocationId: proposal.operationId }),
        }));
    } finally { trust.mockRestore(); launch.mockRestore(); }
  } finally {
    await deactivate();
    vi.unstubAllEnvs();
  }
});

describe("manual paths", () => {
  it("resolves a fresh private path outside every checkout and never inside the checkout", async () => {
    const filesApi = await files();
    const invocationId = randomUUID();
    const path = await filesApi.manualPath(invocationId);
    expect(path.startsWith(`${ns}/command-${invocationId}/`)).toBe(true);
    expect(path.endsWith("/result.json")).toBe(true);
    expect(checkout.startsWith(path)).toBe(false);
    expect(path.startsWith(checkout)).toBe(false);
    await expect(filesApi.manualPath("not-a-uuid")).rejects.toThrow("could not be verified");
    const inventory = await createCommandResultFiles({ dir: ns, runtime,
      checkouts: async () => [], verifyRun: async () => true });
    expect(inventory).toBeDefined();
    await expect(inventory!.manualPath(invocationId)).rejects.toThrow("could not be verified");
  });

  it("refuses a namespace inside a listed checkout or a replaced namespace identity", async () => {
    const inside = await createCommandResultFiles({ dir: join(checkout, "ns"), runtime,
      checkouts: async () => [checkout, join(checkout, "ns")], verifyRun: async () => true });
    expect(inside).toBeUndefined();
    const filesApi = await files();
    const invocationId = randomUUID();
    await filesApi.manualPath(invocationId);
    await rm(ns, { recursive: true, force: true });
    await mkdir(ns, { mode: 0o700 });
    await expect(filesApi.manualPath(invocationId)).rejects.toThrow("could not be verified");
  });

  it("prepares only with the exact preview and a cwd strictly outside the namespace", async () => {
    const filesApi = await files();
    const context = manualContext();
    const preview = await filesApi.manualPath(context.invocationId);
    const locator = await filesApi.prepare(context, checkout, preview, async () => {});
    expect(locator.segments).toEqual([`command-${context.invocationId}`]);
    await expect(filesApi.prepare(manualContext(), checkout, preview, async () => {})).rejects.toThrow("could not be verified");
    await expect(filesApi.prepare(manualContext(), checkout, null, async () => {})).rejects.toThrow("could not be verified");
    const inner = join(ns, "inner");
    await mkdir(inner, { mode: 0o700 });
    const freshId = randomUUID();
    const innerPreview = await filesApi.manualPath(freshId);
    await expect(filesApi.prepare(manualContext(freshId), inner, innerPreview, async () => {})).rejects.toThrow("could not be verified");
    const link = join(root, "cwd-link");
    await symlink(checkout, link);
    await expect(filesApi.prepare(manualContext(), link, preview, async () => {})).rejects.toThrow("could not be verified");
  });

  it("refuses a manual context that is not a settings user launch", async () => {
    const filesApi = await files();
    const badContexts: CommandContext[] = [
      { ...manualContext(), actor: "conductor" },
      { ...manualContext(), runId },
      { ...manualContext(), from: "runs" },
    ];
    for (const context of badContexts) {
      await expect(filesApi.prepare(context, checkout, null, async () => {})).rejects.toThrow("could not be verified");
    }
  });
});

describe("automated paths", () => {
  it("requires a conductor run identity, a verifiable run and a configured policy", async () => {
    const filesApi = await files();
    const cases: Partial<CommandContext>[] = [
      { trigger: "uitest" }, { actor: "user" }, { runId: undefined }, { runId: "lowercase" },
      { resultPolicy: "exit-only" },
    ];
    for (const over of cases) {
      const context = automatedContext(over);
      await expect(filesApi.prepare(context, worktree, undefined, async () => {})).rejects.toThrow("could not be verified");
    }
    const unverified = await createCommandResultFiles({ dir: ns, runtime,
      checkouts: async () => [checkout], verifyRun: async () => false });
    await expect(unverified!.prepare(automatedContext(), worktree, undefined, async () => {}))
      .rejects.toThrow("could not be verified");
  });

  it("prepares the fixed run path, discards a stale leaf, and never cleans through a symlink", async () => {
    const filesApi = await files();
    const context = automatedContext();
    const locator = await filesApi.prepare(context, worktree, undefined, async () => {});
    expect(locator.segments).toEqual([".conductor", "runs", runId]);
    const leaf = join(worktree, ...locator.segments, "result.json");
    await writeFile(leaf, JSON.stringify({ ok: false }));
    const next = await filesApi.prepare(automatedContext(), worktree, undefined, async () => {});
    await expect(stat(leaf)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(filesApi.verify(context, next)).resolves.toBeUndefined();
    expect(await filesApi.read(context, next)).toEqual({ fileVerdict: "unclear" });

    await symlink(outside, leaf);
    await expect(filesApi.prepare(automatedContext(), worktree, undefined, async () => {})).rejects.toThrow("could not be verified");
    expect(await readFile(leaf, "utf8")).toBe("sentinel");
    expect(await readFile(outside, "utf8")).toBe("sentinel");

    const linked = join(root, "linked-runs");
    await mkdir(join(linked, runId), { recursive: true, mode: 0o700 });
    await writeFile(join(linked, runId, "result.json"), "outside run data");
    await rm(join(worktree, ".conductor", "runs"), { recursive: true, force: true });
    await symlink(linked, join(worktree, ".conductor", "runs"));
    await expect(filesApi.prepare(automatedContext(), worktree, undefined, async () => {})).rejects.toThrow("could not be verified");
    expect(await readFile(join(linked, runId, "result.json"), "utf8")).toBe("outside run data");
  });

  it.each(["after target resolution", "after the worker pins cwd"])("refuses a swapped cwd %s without touching the outside sentinel", async phase => {
    const fileAccess = await files();
    const replacement = await fresh(join(root, "replacement"));
    const context = automatedContext();
    const inside = join(".conductor", "runs", runId);
    await mkdir(join(replacement, inside), { recursive: true, mode: 0o700 });
    await writeFile(join(replacement, inside, "result.json"), "outside run data");
    const moved = join(root, "worktree-original");
    function swap() {
      renameSync(worktree, moved);
      renameSync(replacement, worktree);
    }
    await expect(fileAccess.prepare(context, worktree, undefined, async () => {
      if (phase === "after target resolution") swap();
      else runtimeControl.beforeSpawn = swap;
    })).rejects.toThrow("could not be verified");
    expect(await readFile(join(worktree, inside, "result.json"), "utf8")).toBe("outside run data");
  });

  it("rejects a tampered locator or a swapped base directory before any read", async () => {
    const filesApi = await files();
    const context = automatedContext();
    const locator = await filesApi.prepare(context, worktree, undefined, async () => {});
    await expect(filesApi.read(context, { ...locator, segments: [".."] })).resolves.toEqual({ fileVerdict: "unclear" });
    await writeFile(join(worktree, ...locator.segments, "result.json"), JSON.stringify({ ok: true }));
    const base = join(root, "replaced");
    await rm(base, { recursive: true, force: true });
    await mkdir(base, { recursive: true, mode: 0o700 });
    await rename(worktree, join(root, "worktree-old"));
    await rename(base, worktree);
    await expect(filesApi.verify(context, locator)).rejects.toThrow("could not be verified");
    const recreated = await files();
    expect(await recreated.read(context, locator)).toEqual({ fileVerdict: "unclear" });
    expect(await readFile(join(root, "worktree-old", ...locator.segments, "result.json"), "utf8")).toBe('{"ok":true}');
  });
});

describe("verdicts", () => {
  async function readOf(payload: string | null, leaf = "result.json") {
    const filesApi = await files();
    const context = automatedContext();
    const locator = await filesApi.prepare(context, worktree, undefined, async () => {});
    if (payload !== null) await writeFile(join(worktree, ".conductor", "runs", context.runId!, leaf), payload);
    return filesApi.read(context, locator);
  }

  it("lets the file override a zero exit in configured mode only", async () => {
    expect(await readOf(JSON.stringify({ ok: true, summary: "works" }))).toMatchObject({ fileVerdict: "pass", summary: "works" });
    expect(await readOf(JSON.stringify({ ok: false }))).toMatchObject({ fileVerdict: "fail" });
  });

  it("reads missing, malformed, oversized, unsafe or stale content as unclear, never pass", async () => {
    expect(await readOf(null)).toEqual({ fileVerdict: "unclear" });
    expect(await readOf("{ not json")).toEqual({ fileVerdict: "unclear" });
    expect(await readOf(JSON.stringify({ ok: true, extra: 1 }))).toEqual({ fileVerdict: "unclear" });
    expect(await readOf(JSON.stringify({ ok: true }) + " ".repeat(65_537))).toEqual({ fileVerdict: "unclear" });
    const filesApi = await files();
    const context = automatedContext();
    const locator = await filesApi.prepare(context, worktree, undefined, async () => {});
    const dir = join(worktree, ...locator.segments);
    await symlink(outside, join(dir, "result.json"));
    expect(await filesApi.read(context, locator)).toEqual({ fileVerdict: "unclear" });
    expect(await readFile(outside, "utf8")).toBe("sentinel");
    await rm(join(dir, "result.json"));
    await writeFile(join(dir, "leaf"), JSON.stringify({ ok: true }));
    await link(join(dir, "leaf"), join(dir, "result.json"));
    expect(await filesApi.read(context, locator)).toEqual({ fileVerdict: "unclear" });
    await expect(filesApi.prepare(automatedContext(), worktree, undefined, async () => {})).rejects.toThrow("could not be verified");
    expect(await readFile(join(dir, "leaf"), "utf8")).toBe('{"ok":true}');
    await rm(join(dir, "result.json"));
    execFileSync("/usr/bin/mkfifo", [join(dir, "result.json")]);
    expect(await filesApi.read(context, locator)).toEqual({ fileVerdict: "unclear" });
    await expect(filesApi.prepare(automatedContext(), worktree, undefined, async () => {})).rejects.toThrow("could not be verified");
    expect((await stat(join(dir, "result.json"))).isFIFO()).toBe(true);
  });

  it("bounds the summary to plain text of 2000 characters", async () => {
    const payload = JSON.stringify({ ok: false, summary: `${"a".repeat(1500)}\u0000\u001b${"b".repeat(1500)}` });
    const result = await readOf(payload);
    expect(result.fileVerdict).toBe("fail");
    expect(result.summary).toHaveLength(2000);
    expect(result.summary).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(result.summary!.startsWith("a".repeat(1500))).toBe(true);
  });
});

describe("runner integration", () => {
  let stateDir: string;
  let results: CommandResults;
  let adapter: ReturnType<typeof setupAdapter>;
  let runner: CommandRunner;
  let now: number;

  function setupAdapter() {
    return {
      runInTerminal: vi.fn(async (_path: string, _line: string, _title: string) => "terminal-1"),
      readTerminal: vi.fn(async (_terminal: string): Promise<string[]> => []),
      terminalAlive: vi.fn(async (_terminal: string) => true),
      closeTerminal: vi.fn(async (_terminal: string) => {}),
    };
  }

  function harness(filesApi: CommandResultFiles | undefined) {
    results = new CommandResults(stateDir, () => now, root, filesApi);
    adapter = setupAdapter();
    runner = new CommandRunner(adapter, () => now, results);
  }

  beforeEach(async () => {
    now = 1_000;
    stateDir = await fresh(join(root, "state"));
  });

  it("refuses a saved file-mode command before launching when the capability is unavailable", async () => {
    harness(undefined);
    await expect(runner.start({ path: checkout, projectRoot: checkout, commandId: "verify" }))
      .rejects.toMatchObject({ code: "file-unavailable" });
    await expect(runner.start({ path: checkout, projectRoot: checkout, commandId: "verify", context: automatedContext() }))
      .rejects.toMatchObject({ code: "file-unavailable" });
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("runs a manual launch with quotes and spaces, records the pinned verdict and closes the terminal", async () => {
    const filesApi = await files();
    harness(filesApi);
    const context = manualContext();
    await results.reserve(context);
    const preview = await filesApi.manualPath(context.invocationId);
    const handle = await runner.start({ path: checkout, projectRoot: checkout, commandId: "verify", checked: {
      id: "verify", name: "Verify", line: `printf '{"ok":true,"summary":"done"}' > "$CONDUCTOR_RESULT_FILE"`,
      timeoutMinutes: 1, scope: null, resultFile: true }, context, resultPath: preview });
    expect(handle.resultLocator).toBeDefined();
    const [cwd, wrapped, title] = adapter.runInTerminal.mock.calls[0]!;
    expect(cwd).toBe(checkout);
    expect(title).toBe("Verify");
    expect(wrapped).toContain(`export CONDUCTOR_RESULT_FILE="$3"`);
    expect(wrapped).toContain(preview.replaceAll("'", "'\\''"));
    const output = execFileSync("sh", ["-c", wrapped], { cwd, encoding: "utf8" });
    expect(await readFile(preview, "utf8")).toContain("done");
    adapter.readTerminal.mockResolvedValue(output.split("\n"));
    await results.revise(context.invocationId, entry => { entry.handle = handle; });
    now += 450;
    expect(await runner.poll(handle)).toMatchObject({ exitCode: 0, timedOut: false, durationMs: 450, fileVerdict: "pass", summary: "done" });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
    const last = await results.lastResult("p1", "verify");
    expect(last).toMatchObject({ ok: true, outcome: "passed", trigger: "manual", actor: "user", from: "settings", exitCode: 0 });
  });

  it("keeps a completed file failure open under keepTerminal and closes only on pass", async () => {
    const filesApi = await files();
    harness(filesApi);
    const context = manualContext();
    await results.reserve(context);
    const line = `printf '{"ok":false}' > "$CONDUCTOR_RESULT_FILE"`;
    const handle = await runner.start({ path: checkout, projectRoot: checkout, commandId: "verify", checked: {
      id: "verify", name: "Verify", line, timeoutMinutes: 1, scope: null, resultFile: true },
      context, resultPath: await filesApi.manualPath(context.invocationId), keepTerminal: "on-fail" });
    const [, wrapped] = adapter.runInTerminal.mock.calls[0]!;
    const output = execFileSync("sh", ["-c", wrapped], { cwd: checkout, encoding: "utf8" });
    adapter.readTerminal.mockResolvedValue(output.split("\n"));
    await results.revise(context.invocationId, entry => { entry.handle = handle; });
    expect(await runner.poll(handle)).toMatchObject({ exitCode: 0, fileVerdict: "fail" });
    expect(adapter.closeTerminal).not.toHaveBeenCalled();
  });

  it("leaves the verdict unclear when the reservation no longer owns the result target", async () => {
    const filesApi = await files();
    harness(filesApi);
    const context = manualContext();
    await results.reserve(context);
    const handle = await runner.start({ path: checkout, projectRoot: checkout, commandId: "verify", checked: {
      id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 1, scope: null, resultFile: true },
      context, resultPath: await filesApi.manualPath(context.invocationId) });
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
    expect(await runner.poll(handle)).toMatchObject({ exitCode: 0, timedOut: false, durationMs: 0, fileVerdict: "unclear" });
    expect(await results.lastResult("p1", "verify")).toMatchObject({ outcome: "unclear", ok: false });
  });

  it("serializes the fixed path but permits overlapping distinct run directories", async () => {
    const fileAccess = await files();
    harness(fileAccess);
    const first = automatedContext();
    const next = automatedContext({ runId: "RAABBCCDD", commandId: "another" });
    const otherRunner = new CommandRunner(adapter, () => now, new CommandResults(stateDir, () => now, root, fileAccess));
    const [one, two] = await Promise.all([
      runner.start({ path: worktree, projectRoot: checkout, commandId: "verify", context: first }),
      otherRunner.start({ path: worktree, projectRoot: checkout, commandId: "another", context: next }),
    ]);
    const onePath = join(worktree, ...one.resultLocator!.segments, "result.json");
    const twoPath = join(worktree, ...two.resultLocator!.segments, "result.json");
    await writeFile(onePath, '{"ok":false}');
    await expect(runner.start({ path: worktree, projectRoot: checkout, commandId: "verify", context: automatedContext() }))
      .rejects.toMatchObject({ code: "already-running" });
    expect(await readFile(onePath, "utf8")).toBe('{"ok":false}');
    await writeFile(twoPath, '{"ok":true}');
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${one.token}] exit 0`, `[conductor:cmd:${two.token}] exit 1`]);
    expect(await runner.poll(one, false)).toMatchObject({ exitCode: 0, fileVerdict: "fail" });
    expect(await otherRunner.poll(two, false)).toMatchObject({ exitCode: 1, fileVerdict: "pass" });
    expect(adapter.runInTerminal).toHaveBeenCalledTimes(2);
  });

  it("never touches the result path for an exit-only context and closes a timed-out file command", async () => {
    const filesApi = await files();
    harness(filesApi);
    const exitOnly = automatedContext({ resultPolicy: "exit-only" });
    const handle = await runner.start({ path: worktree, projectRoot: checkout, commandId: "verify", context: exitOnly });
    expect(handle.resultLocator).toBeUndefined();
    const [, wrapped] = adapter.runInTerminal.mock.calls[0]!;
    expect(wrapped).toContain("unset CONDUCTOR_RESULT_FILE");
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
    expect(await runner.poll(handle)).toMatchObject({ exitCode: 0, timedOut: false, durationMs: 0 });
    await results.release(exitOnly.invocationId);

    const configured = automatedContext({ runId: "RA1B2C3E4" });
    const timed = await runner.start({ path: worktree, projectRoot: checkout, commandId: "verify", context: configured });
    await results.revise(configured.invocationId, entry => { entry.handle = timed; });
    now += 60_000;
    expect(await runner.poll(timed)).toMatchObject({ exitCode: null, timedOut: true, durationMs: 60_000 });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"], ["terminal-1"]]);
    expect(await results.lastResult("p1", "verify")).toMatchObject({ outcome: "timed-out" });
  });
});

