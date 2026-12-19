import { describe, expect, it } from "vitest";
import { createRoleStartCheck, createStoppedRoleWaitReconciler, isRoleAdmissionWaiting, roleWaitIntervals, roleWaitTiming } from "../src/worker/role-start-check";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { addTasks, createRun, type Run } from "../src/shared/collab";
import { CommandRefused, RoleAdmissionCancelled, type CommandHandle } from "../src/worker/commands";

const location = { path: "/worktree", projectRoot: "/project" };
const handle: CommandHandle = { terminalId: "terminal", token: "marker", line: "test", startedAt: 0, timeoutMinutes: 10 };

function fixture() {
  let time = 0;
  const at = new Date(time).toISOString();
  let run: Run = {
    ...addTasks(createRun({ id: "run", mode: "team", workspaceId: "workspace", leadAgentId: "lead", title: "Test", now: at }),
      [{ title: "Test", role: "tester" }], "lead", at).run,
    roleStart: { tester: { kind: "condition", text: "ready", check: "command", command: "unit" } },
  };
  const starts: unknown[] = [];
  let result: { exitCode: number | null; timedOut: boolean; durationMs: number } | null = null;
  let known = true;
  let startError = false;
  let blocked = false;
  let accepted: CommandHandle | undefined;
  let afterLaunch: (() => void) | undefined;
  let admissionError: Error | undefined;
  let held = false;
  let onSettings: (() => void) | undefined;
  let pollError = false;
  let saveError = false;
  let closes = 0;
  const store = { get: () => run, async mutate(_id: string, change: (run: Run) => Run) {
    const next = change(run);
    if (next === run) return run;
    if (saveError) throw new Error("save failed");
    run = next;
    return run;
  } };
  const settings = async (root: string) => {
    expect(root).toBe("/project");
    onSettings?.();
    const config = defaultFactorySettings();
    if (known) config.commands.push({ id: "unit", name: "Unit", line: "test", timeoutMinutes: 10, scope: null });
    if (held) config.decisions.rolestart = { fallback: "hold" };
    return { ok: true as const, settings: config, path: "/project/.conductor/factory.json", source: "file" as const, revision: "1" };
  };
  const commands = { async start(input: unknown) { starts.push(input); if (startError) throw new Error("terminal unavailable"); return handle; }, async poll() { if (pollError) throw new Error("temporarily unavailable"); return result; }, async close() { closes++; } };
  const make = (admission = true) => createRoleStartCheck({ store, settings, advance: async () => {}, now: () => time,
    commands: { ...commands, roleProject: async () => "project", ...(admission && { async startAdmittedRole(input, entry) {
      if (admissionError) throw admissionError;
      if (entry.state === "fenced") return blocked ? null : accepted ?? null;
      if (!known) throw new CommandRefused("unknown-command", "unit", "removed");
      if (blocked) return null;
      if (!await entry.persistFence()) throw new RoleAdmissionCancelled();
      const output = await commands.start(input);
      accepted = { ...output, context: input.context };
      afterLaunch?.();
      return accepted;
    } }) } });
  return { get run() { return run; }, set run(value: Run) { run = value; }, starts, make, get closes() { return closes; }, set saveError(value: boolean) { saveError = value; }, set time(value: number) { time = value; }, set result(value: typeof result) { result = value; }, set known(value: boolean) { known = value; }, set startError(value: boolean) { startError = value; }, set held(value: boolean) { held = value; }, set onSettings(value: (() => void) | undefined) { onSettings = value; }, set pollError(value: boolean) { pollError = value; }, set blocked(value: boolean) { blocked = value; }, set afterLaunch(value: (() => void) | undefined) { afterLaunch = value; }, set admissionError(value: Error | undefined) { admissionError = value; } };
}

describe("role command checks", () => {
  it("retains the terminal until the observed result is persisted", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 0, timedOut: false, durationMs: 1 };
    f.saveError = true;
    await check.poll(f.run, location);
    expect(f.closes).toBe(0);
    expect(f.run.startChecks?.tester.state).toBe("running");
    f.saveError = false;
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester.state).toBe("pass");
    expect(f.closes).toBe(1);
  });

  it("keeps the failed attempt when an unlaunched retry is cancelled", async () => {
    const f = fixture(); const check = f.make(false);
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    const failed = f.run.startChecks?.tester;
    f.time = 60000;
    f.run = { ...f.run, posts: [{ seq: 1 } as Run["posts"][number]] };
    f.onSettings = () => { f.run = { ...f.run, tasks: f.run.tasks.map((task) => ({ ...task, state: "doing" })) }; };
    await check.evaluate(f.run, "tester", location);
    expect(f.run.startChecks?.tester).toEqual(failed);
    const posts = f.run.posts;
    await f.make(false).poll(f.run, location);
    expect(f.run.startChecks?.tester).toEqual(failed);
    expect(f.run.posts).toEqual(posts);
  });

  it("addresses unclear fallback to the lead rather than impersonating it", async () => {
    const f = fixture(); f.known = false;
    await f.make().evaluate(f.run, "tester", location);
    expect(f.run.posts[0]).toMatchObject({ author: "system", to: ["lead"] });
  });

  it("fails closed when restart interrupts terminal creation", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    const running = f.run.startChecks!.tester!;
    f.run = { ...f.run, startChecks: { tester: { ...running, token: JSON.stringify({ done: [] }) } } };
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "unclear", detail: expect.stringMatching(/outcome unknown.*terminal may still be running/i) });
    expect(f.starts).toHaveLength(1);
  });

  it("recognizes a completed task completed again after reopening", async () => {
    const f = fixture(); const check = f.make();
    f.run = { ...f.run, tasks: [...f.run.tasks, { ...f.run.tasks[0]!, id: "done", state: "done", completionRevision: 1 }] };
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    f.time = 60000;
    f.run = { ...f.run, tasks: f.run.tasks.map((task) => task.id === "done" ? { ...task, completionRevision: 2 } : task) };
    await check.evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(2);
  });
 
  it("does not launch if the role is released while settings are read", async () => {
    const f = fixture();
    f.onSettings = () => { f.run = { ...f.run, startReleased: ["tester"] }; };
    await f.make().evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(0);
  });

  it("does not launch if the run closes while settings are read", async () => {
    const f = fixture();
    f.onSettings = () => { f.run = { ...f.run, status: "closed" }; };
    await f.make().evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(0);
  });

  it("polls persisted handles without a project root", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 0, timedOut: false, durationMs: 1 };
    await check.poll(f.run, { path: location.path });
    expect(f.run.startChecks?.tester.state).toBe("pass");
  });

  it("keeps a new check waiting without a project root", async () => {
    const f = fixture();
    await f.make().evaluate(f.run, "tester", { path: location.path });
    expect(f.starts).toHaveLength(0);
    expect(isRoleAdmissionWaiting(f.run.startChecks!.tester!)).toBe(true);
  });

  it("does not retry after an edit to an already completed task", async () => {
    const f = fixture(); const check = f.make();
    f.run = { ...f.run, tasks: [...f.run.tasks, { ...f.run.tasks[0]!, id: "done", state: "done" }] };
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    f.time = 60000;
    f.run = { ...f.run, tasks: f.run.tasks.map((task) => task.id === "done" ? { ...task, title: "Edited", updatedAt: new Date(60000).toISOString() } : task) };
    await check.poll(f.run, location);
    expect(f.starts).toHaveLength(1);
  });

  it("continues after a transient polling failure and retries on a later pass", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    f.pollError = true;
    await expect(check.poll(f.run, location)).resolves.toBeUndefined();
    expect(f.run.startChecks?.tester.state).toBe("running");
    f.pollError = false;
    f.result = { exitCode: 0, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    expect(f.run.startChecks?.tester.state).toBe("pass");
  });
  it("persists a pass across subsequent evaluations and uses the project command", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    expect(f.starts).toMatchObject([{ ...location, commandId: "unit" }]);
    f.result = { exitCode: 0, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    await check.evaluate(f.run, "tester", location);
    expect(f.run.startChecks?.tester.state).toBe("pass");
    expect(f.starts).toHaveLength(1);
  });

  it("retries an early board change only after cooldown, once under concurrent sweeps", async () => {
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    f.run = { ...f.run, posts: [{ seq: 1 } as Run["posts"][number]] };
    f.time = 59999; await check.poll(f.run, location);
    expect(f.starts).toHaveLength(1);
    f.time = 60000;
    await Promise.all([check.poll(f.run, location), check.evaluate(f.run, "tester", location)]);
    expect(f.starts).toHaveLength(2);
  });

  it("resumes a persisted running handle after restart and falls back on timeout", async () => {
    const f = fixture(); await f.make().evaluate(f.run, "tester", location);
    f.result = { exitCode: null, timedOut: true, durationMs: 600000 };
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester.state).toBe("unclear");
    expect(f.run.startChecks?.tester.detail).toMatch(/timed out/i);
    expect(f.run.posts).toHaveLength(1);
  });

  it("does not execute an unknown command and records a held fallback", async () => {
    const f = fixture(); f.known = false; f.held = true;
    await f.make().evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(0);
    expect(f.run.startChecks?.tester.detail).toMatch(/unknown command/i);
    expect(f.run.posts[0].text).toMatch(/held/i);
    expect(f.run.posts[0].to).toEqual([]);
  });

  it("settles a proven-unsent unknown command without launching or retrying after restart", async () => {
    const f = fixture();
    f.held = true;
    f.admissionError = new CommandRefused("unknown-command", "unit", "removed");
    await f.make().evaluate(f.run, "tester", location);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "unclear", tries: 1, detail: "Unknown command unit" });
    expect(f.run.posts[0].text).toMatch(/held/i);
    f.run = JSON.parse(JSON.stringify(f.run));
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(0);
    expect(f.run.posts).toHaveLength(1);
  });

  it("retains a failed cancellation as WAIT across restart and retries the same invocation", async () => {
    const f = fixture();
    f.known = false;
    f.admissionError = new Error("cancellation persistence failed");
    await f.make().evaluate(f.run, "tester", location);
    const waiting = f.run.startChecks!.tester!;
    expect(isRoleAdmissionWaiting(waiting)).toBe(true);
    f.run = JSON.parse(JSON.stringify(f.run));
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester).toEqual(waiting);
    expect(f.run.posts).toEqual([]);
    f.admissionError = undefined;
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "unclear", detail: "Unknown command unit" });
    expect(JSON.parse(f.run.startChecks!.tester!.token!).admission.invocationId).toBe(JSON.parse(waiting.token!).admission.invocationId);
    expect(f.starts).toHaveLength(0);
  });

  it.each(["lead-ended", "complete"] as const)("reconciles stopped WAIT with exact proof in phase %s", async phase => {
    const f = fixture();
    f.time = 1_000;
    f.blocked = true;
    await f.make().evaluate(f.run, "tester", location);
    const check = f.run.startChecks!.tester!;
    const target = { kind: "role-check" as const, id: `tester:${check.at}:${check.tries}`, name: "Role",
      ...(phase === "complete" && { receipt: "owner-confirmed" as const }) };
    f.run = { ...f.run, projectId: "project", stop: { operationId: "stop", approvedAt: check.at,
      binding: { runId: f.run.id, runCreatedAt: f.run.createdAt, leadId: f.run.leadAgentId, leadCreatedAt: "lead",
        leadSessionId: null, projectId: "project", workspaceId: f.run.workspaceId, worktreePath: "/worktree" }, phase, targets: [target] } };
    const store = { get: () => f.run, async mutate(_id: string, change: (run: Run) => Run, options?: { stopOperationId?: string }) {
      expect(options?.stopOperationId).toBe("stop");
      f.run = change(f.run);
      return f.run;
    } };
    let proof = false;
    const reconcile = createStoppedRoleWaitReconciler(store, async (context, claim, settle) => {
      expect(context.invocationId).toBe(JSON.parse(check.token!).admission.invocationId);
      expect(claim).toMatchObject({ kind: "role", role: "tester", runId: f.run.id, tries: check.tries, at: check.at });
      return proof ? settle() : false;
    }, () => 4_000);
    expect(await reconcile(f.run.id, "tester", "wrong")).toBe(false);
    expect(await reconcile(f.run.id, "tester", "stop")).toBe(false);
    expect(f.run.startChecks?.tester).toEqual(check);
    f.run = JSON.parse(JSON.stringify(f.run));
    proof = true;
    expect(await reconcile(f.run.id, "tester", "stop")).toBe(true);
    expect(f.run.startChecks?.tester?.tries).toBe(0);
    expect(f.run.stop?.phase).toBe(phase);
    expect(f.run.stop?.targets[0].receipt).toBe(phase === "complete" ? "owner-confirmed" : "gone");
    expect(roleWaitTiming(f.run, 0, 10_000).excludedMs).toBe(3_000);
    expect(await reconcile(f.run.id, "tester", "stop")).toBe(false);
    expect(f.starts).toHaveLength(0);
  });

  it("retains a released WAIT after cancellation failure and restores it only after proof on restart", async () => {
    const f = fixture();
    f.time = 1_000;
    f.blocked = true;
    await f.make().evaluate(f.run, "tester", location);
    const waiting = f.run.startChecks!.tester!;
    f.run = { ...f.run, startReleased: ["tester"] };
    f.blocked = false;
    f.admissionError = new Error("cancellation write failed");
    f.time = 4_000;
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester).toEqual(waiting);
    f.run = JSON.parse(JSON.stringify(f.run));
    f.admissionError = undefined;
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester?.tries).toBe(0);
    expect(roleWaitTiming(f.run, 0, 10_000)).toEqual({ waiting: false, excludedMs: 3_000 });
    expect(f.starts).toHaveLength(0);
  });

  it("does not settle a fenced unknown-command refusal after restart", async () => {
    const f = fixture();
    f.startError = true;
    await f.make().evaluate(f.run, "tester", location);
    const fenced = f.run.startChecks!.tester!;
    f.run = JSON.parse(JSON.stringify(f.run));
    f.admissionError = new CommandRefused("unknown-command", "unit", "removed");
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester).toEqual(fenced);
    expect(f.starts).toHaveLength(1);
    expect(f.run.posts).toEqual([]);
  });

  it("retains an uncertain fenced attempt across restart without replay or unclear", async () => {
    const f = fixture(); f.startError = true;
    await f.make().evaluate(f.run, "tester", location);
    f.time = 60_000;
    await f.make().poll(JSON.parse(JSON.stringify(f.run)), location);
    expect(f.starts).toHaveLength(1);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "running", tries: 1 });
    expect(isRoleAdmissionWaiting(f.run.startChecks!.tester!)).toBe(false);
    expect(roleWaitTiming(f.run, 0, 60_000)).toEqual({ waiting: true, excludedMs: 0 });
    expect(f.run.posts).toEqual([]);
  });

  it.each(["released", "removed", "invalidated"] as const)("recovers the exact fenced receipt after restart with role %s and no settings", async change => {
    const f = fixture();
    f.afterLaunch = () => { f.saveError = true; };
    await f.make().evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(1);
    expect(f.run.startChecks?.tester?.state).toBe("running");
    expect(isRoleAdmissionWaiting(f.run.startChecks!.tester!)).toBe(false);
    f.saveError = false;
    f.afterLaunch = undefined;
    f.known = false;
    f.onSettings = () => { throw new Error("Fenced lookup must not read settings"); };
    f.run = JSON.parse(JSON.stringify({ ...f.run, projectId: "project",
      ...(change === "released" ? { startReleased: ["tester"] } : change === "removed" ? { roleStart: {} }
        : { tasks: f.run.tasks.map(task => ({ ...task, state: "doing" })) }) }));
    await f.make().poll(f.run, { path: "" });
    const saved = JSON.parse(f.run.startChecks!.tester!.token!);
    expect(saved.handle.context).toMatchObject({ invocationId: saved.admission.invocationId, projectId: "project",
      runId: f.run.id, commandId: "unit", trigger: "rolestart" });
    expect(f.starts).toHaveLength(1);
    expect(f.run.posts).toEqual([]);
  });

  it("returns clipped unioned role wait intervals across restart, including open waits", () => {
    const f = fixture();
    const check = (at: number, admission: { invocationId: string; commandId: string; until?: number }, history: [number, number][] = []) => ({
      state: "running" as const, tries: 1, at: new Date(at).toISOString(), detail: "wait", boardSeq: 0,
      token: JSON.stringify({ admission, history }),
    });
    f.run = { ...f.run, startChecks: {
      a: check(2_000, { invocationId: "a", commandId: "unit", until: 6_000 }, [[0, 1_000]]),
      b: check(5_000, { invocationId: "b", commandId: "unit", until: 8_000 }),
      c: check(12_000, { invocationId: "c", commandId: "unit" }),
    } };
    const restarted: Run = JSON.parse(JSON.stringify(f.run));
    expect(roleWaitIntervals(restarted, 500, 15_000)).toEqual([[500, 1_000], [2_000, 8_000], [12_000, 15_000]]);
    expect(roleWaitTiming(restarted, 500, 15_000)).toEqual({ waiting: true, excludedMs: 9_500 });
    expect(roleWaitIntervals(restarted, 8_000, 12_000)).toEqual([]);
  });

  it("does not dispatch when the initial WAIT cannot be persisted", async () => {
    const f = fixture();
    const before = JSON.parse(JSON.stringify(f.run));
    f.saveError = true;
    await expect(f.make().evaluate(f.run, "tester", location)).rejects.toThrow("save failed");
    expect(f.run).toEqual(before);
    expect(f.starts).toHaveLength(0);
    f.run = JSON.parse(JSON.stringify(f.run));
    f.saveError = false;
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(1);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "running", tries: 1 });
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(1);
  });

  it("retains the exact durable WAIT when its dispatch fence cannot be persisted", async () => {
    const f = fixture();
    f.time = 1_000;
    f.blocked = true;
    await f.make().evaluate(f.run, "tester", location);
    f.blocked = false;
    const waiting = JSON.parse(JSON.stringify(f.run));
    expect(isRoleAdmissionWaiting(waiting.startChecks.tester)).toBe(true);
    f.saveError = true;
    f.time = 2_000;
    await f.make().poll(f.run, location);
    expect(f.run).toEqual(waiting);
    expect(f.starts).toHaveLength(0);
    f.run = JSON.parse(JSON.stringify(f.run));
    f.saveError = false;
    f.time = 4_000;
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]).toMatchObject({ context: { invocationId: JSON.parse(waiting.startChecks.tester.token).admission.invocationId } });
    expect(roleWaitTiming(f.run, 0, 10_000)).toEqual({ waiting: false, excludedMs: 3_000 });
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(1);
  });

  it("keeps an exact unsent wait across restart without a runner and later admits once", async () => {
    const f = fixture();
    f.time = 1_000;
    f.blocked = true;
    await f.make().evaluate(f.run, "tester", location);
    f.blocked = false;
    const waiting = f.run.startChecks!.tester!;
    f.run = JSON.parse(JSON.stringify(f.run));
    f.time = 2_000;
    await f.make(false).poll(f.run, location);
    expect(f.run.startChecks?.tester).toEqual(waiting);
    expect(f.starts).toHaveLength(0);
    f.time = 4_000;
    await f.make().poll(f.run, location);
    await f.make().poll(f.run, location);
    expect(f.starts).toHaveLength(1);
    expect(f.starts[0]).toMatchObject({ context: { invocationId: JSON.parse(waiting.token!).admission.invocationId } });
    expect(roleWaitTiming(f.run, 0, 10_000)).toEqual({ waiting: false, excludedMs: 3_000 });
  });

  it.each(["release", "invalidate"] as const)("closes cancelled wait once across restart: %s", async (reason) => {
    const f = fixture();
    f.time = 1_000;
    f.blocked = true;
    await f.make().evaluate(f.run, "tester", location);
    f.time = 4_000;
    const waiting = f.run;
    f.run = reason === "release" ? { ...waiting, startReleased: ["tester"] }
      : { ...waiting, tasks: waiting.tasks.map(task => ({ ...task, state: "doing" })) };
    f.blocked = false;
    await f.make().poll(f.run, location);
    f.run = JSON.parse(JSON.stringify(f.run));
    f.time = 5_000;
    await f.make().poll(f.run, location);
    expect(f.run.startChecks?.tester?.tries).toBe(0);
    expect(roleWaitTiming(f.run, 0, 10_000)).toEqual({ waiting: false, excludedMs: 3_000 });
    expect(f.starts).toHaveLength(0);
    expect(f.run.posts).toEqual([]);
    if (reason === "invalidate") {
      f.run = { ...f.run, tasks: waiting.tasks };
      f.blocked = false;
      await f.make().poll(f.run, location);
      expect(f.run.startChecks?.tester?.tries).toBe(1);
      expect(f.starts).toHaveLength(1);
      expect(roleWaitTiming(f.run, 0, 10_000)).toEqual({ waiting: false, excludedMs: 3_000 });
    }
  });

  it("does not run a Jev condition", async () => {
    const f = fixture();
    f.run = { ...f.run, roleStart: { tester: { kind: "condition", text: "ready", check: "jev", command: undefined } } };
    await f.make().evaluate(f.run, "tester", location);
    expect(f.starts).toHaveLength(0);
    expect(f.run.startChecks?.tester).toBeUndefined();
  });

  it("exhausts five failures and never starts a sixth", async () => {
    const f = fixture(); const check = f.make();
    for (let attempt = 0; attempt < 5; attempt++) {
      f.time = attempt * 60000;
      if (attempt) f.run = { ...f.run, posts: [...f.run.posts, { seq: attempt } as Run["posts"][number]] };
      await check.evaluate(f.run, "tester", location);
      f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
      await check.poll(f.run, location);
    }
    f.time = 600000; await check.poll(f.run, location);
    expect(f.run.startChecks?.tester.state).toBe("unclear");
    expect(f.starts).toHaveLength(5);
  });
});
