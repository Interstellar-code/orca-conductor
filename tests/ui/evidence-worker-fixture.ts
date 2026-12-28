import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { addTasks, createRun } from "../../src/shared/collab";
import { dataDir } from "../../src/shared/paths";
import { TeamSchema } from "../../src/shared/team";
import type { OrcaWorker } from "../../src/worker/adapter";
import activate, { deactivate } from "../../src/worker/main";
import { Store } from "../../src/worker/store";

/** A genuine worker in its own home, with a recording CLI and workspace. */
export async function approvalWorker(home: string) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  const close = async () => {
    await deactivate();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
  try {
    await mkdir(join(home, ".orca-conductor"), { mode: 0o700 });
    const dir = dataDir(home, process.platform, home);
    const store = new Store(dir);
    await store.load();
    const runId = "R8B9E4100", projectId = "project", workspaceId = "worktree", now = new Date().toISOString();
    const team = TeamSchema.parse({ version: 2, name: "Testing", mode: "team", lead: { agent: "omp" }, roles: [
      { name: "qa", agent: "omp", ui: { on: true, testers: ["orca-browser"] } },
    ] });
    await store.setLead({ terminalId: "lead", projectId, projectName: "web", workspaceId, path: home,
      team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: now, endedAt: null });
    const run = addTasks(createRun({ id: runId, title: "Appearance", workspaceId, leadAgentId: "lead", mode: "team", now }),
      [{ title: "Check the toggle", role: "qa" }], "lead", now).run;
    await store.create({ ...run, projectId, tasks: run.tasks.map(task => ({ ...task, state: "done", uiHighWater: 1,
      uiCheck: { state: "waiting", check: 1, since: now, evidenceCount: 0, role: "qa", effective: "send-to-owner", resolutionGeneration: 0, undoneResolution: null } })) });
    const cliPath = join(home, "orca");
    await writeFile(cliPath, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$HOME/cli.log"\nprintf '%s\\n' '{"ok":true,"result":{}}'\n`, { mode: 0o700 });
    const register = () => ({ dispose() {} });
    type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
    const handlers = new Map<string, Handler>();
    const opened: unknown[] = [];
    await activate({ api: { major: 1, minor: 9 }, host: { has: () => true, async call<T>(method: string, input: unknown) {
      if (method === "editor.open") opened.push(input);
      return (method === "project.list" ? { projects: [{ id: projectId, name: "web", path: home, hostId: "local" }] }
        : method === "workspace.list" ? { workspaces: [{ id: workspaceId, path: home, projectId, hostId: "local" }] }
        : method === "workspace.readContext" ? { workspaceId, terminals: [{ id: "lead" }] }
        : method === "settings.get" ? { settings: {} } : null) as T;
    } }, commands: { register }, hooks: { on: register }, events: { on: register },
    panels: { handle(name, handler) { handlers.set(name, handler); return register(); }, post() {} }, storage: { get: async () => null, set: async () => {} },
    settings: { get: async () => null }, log() {} }, { cliPath, scheduledIntake: false });
    const board = { id: "board", surface: "editor", contributionId: "factory-board" };
    const sidebar = { id: "sidebar", surface: "panel", contributionId: "dashboard" };
    return { close, opened, runId,
      cli: () => readFile(join(home, "cli.log"), "utf8"),
      async persisted() { const saved = new Store(dir); await saved.load(); return saved.get(runId)!; },
      request(surface: "board" | "sidebar", name: string, input: unknown) {
        const handler = handlers.get(name);
        if (!handler) throw new Error(`Unknown worker request: ${name}`);
        return handler(input, { panel: surface === "board" ? board : sidebar } as unknown as Parameters<Handler>[1]);
      },
    };
  } catch (error) { await close(); throw error; }
}
