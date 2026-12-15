import { describe, expect, it } from "vitest";
import { createRoleStartCheck } from "../src/worker/role-start-check";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { addTasks, createRun, type Run } from "../src/shared/collab";
import type { CommandHandle } from "../src/worker/commands";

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
  const make = () => createRoleStartCheck({ store, commands, settings, advance: async () => {}, now: () => time });
  return { get run() { return run; }, set run(value: Run) { run = value; }, starts, make, get closes() { return closes; }, set saveError(value: boolean) { saveError = value; }, set time(value: number) { time = value; }, set result(value: typeof result) { result = value; }, set known(value: boolean) { known = value; }, set startError(value: boolean) { startError = value; }, set held(value: boolean) { held = value; }, set onSettings(value: (() => void) | undefined) { onSettings = value; }, set pollError(value: boolean) { pollError = value; } };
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
    const f = fixture(); const check = f.make();
    await check.evaluate(f.run, "tester", location);
    f.result = { exitCode: 1, timedOut: false, durationMs: 1 };
    await check.poll(f.run, location);
    const failed = f.run.startChecks?.tester;
    f.time = 60000;
    f.run = { ...f.run, posts: [{ seq: 1 } as Run["posts"][number]] };
    f.onSettings = () => { f.run = { ...f.run, tasks: f.run.tasks.map((task) => ({ ...task, state: "doing" })) }; };
    await check.evaluate(f.run, "tester", location);
    expect(f.run.startChecks?.tester).toEqual(failed);
  });

  it("addresses unclear fallback to the lead rather than impersonating it", async () => {
    const f = fixture(); f.startError = true;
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

  it("reports an unavailable project root for a new check", async () => {
    const f = fixture();
    await f.make().evaluate(f.run, "tester", { path: location.path });
    expect(f.starts).toHaveLength(0);
    expect(f.run.startChecks?.tester).toMatchObject({ state: "unclear", detail: "Project root unavailable" });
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

  it("distinguishes a launch failure from an unknown command", async () => {
    const f = fixture(); f.startError = true;
    await f.make().evaluate(f.run, "tester", location);
    expect(f.run.startChecks?.tester.state).toBe("unclear");
    expect(f.run.startChecks?.tester.detail).toMatch(/could not start/i);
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
