// The plugin's worker: Orca starts it when the plugin is enabled (it has hooks and a status bar item, so it stays up).
import { chmodSync, realpathSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toJson } from "../shared/json";
import { PLUGIN_MESSAGE_PREFIX } from "../shared/modes";
import { dataDir, otherVersions, socketPath, versionDataDir } from "../shared/paths";
import type { ShimExec, ShimExecResult, ShimRequest } from "../shared/ipc";
import type { Caller } from "./caller";
import type { AppState } from "../shared/views";
import { OrcaAdapter, type OrcaWorker } from "./adapter";
import { createApi } from "./api";
import { CLIENT_BIN, handleClient } from "./client";
import { installClientCommand, removeCurrent, writeCurrent } from "./client-install";
import { handleShim, initCollaboration, lastMessage, noteAgentWorking, onAgentStatus, startSweep } from "./collab";
import { onAgentLaunch, onAgentPrompt, type HookDeps } from "./hooks";
import { listenRetrying, listenWhenFree, privateSocketFolder } from "./listen";
import { adoptEarlierState } from "./migrate";
import { Store } from "./store";
import { teamOfLead } from "./teams";

const pluginRoot = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    return realpathSync(join(here, ".."));
  } catch {
    return join(here, "..");
  }
})();

/** Logs every agent status change to `orca plugin logs`; on while the plugin is young. */
const debugStatus = false;

export default async function activate(orca: OrcaWorker): Promise<void> {
  const adapter = new OrcaAdapter(orca);
  // An update installs the plugin in another folder: the versions Orca keeps beside this one are the ones it replaced.
  const earlier = otherVersions(pluginRoot);
  const adopted = await adoptEarlierState(dataDir(pluginRoot), [pluginRoot, ...earlier].map((root) => versionDataDir(root))).catch((error) => {
    orca.log(`taking in earlier versions' state: ${String(error)}`);
    return [] as string[];
  });
  if (adopted.length) orca.log(`took in the teams of earlier versions from ${adopted.join(", ")}`);
  const store = new Store(dataDir(pluginRoot));
  await store.load();
  initCollaboration(adapter, store, (lead) => teamOfLead(orca, lead), join(pluginRoot, "bin", "agent-team"));
  const problems: string[] = [];
  if (!adapter.cliPath) problems.push("The orca CLI was not found (it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH), so members can't be started or messaged in the background.");

  const settings = async (): Promise<AppState["settings"]> => {
    const read: Record<string, unknown> = (await orca.host.call<{ settings: Record<string, unknown> }>("settings.get", {}).catch(() => ({ settings: {} as Record<string, unknown> }))).settings;
    return { directive: read.nativeDirective !== false, defaultTeam: typeof read.defaultTeam === "string" ? read.defaultTeam : "" };
  };

  // ----- Panels: one request handler per API method; changes are pushed so panels refresh.
  const api = createApi({ adapter, store, settings, problems: () => problems });
  for (const [name, handler] of Object.entries(api)) {
    orca.panels.handle(`api.${name}`, async (input: Record<string, unknown>) => {
      // The answer must be plain JSON too (see shared/json.ts).
      return toJson(await (handler as (input: unknown) => unknown)(input ?? {}));
    });
  }
  let pending: ReturnType<typeof setTimeout> | null = null;
  const changed = new Set<string>();
  store.onChange = (runId) => {
    if (runId) changed.add(runId);
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      const runs = [...changed];
      changed.clear();
      try {
        orca.panels.post("changed", { runs });
      } catch {
        // No panel open.
      }
      void updateStatusBar();
    }, 400);
  };

  // ----- Status bar: what the teams are doing.
  async function updateStatusBar(): Promise<void> {
    const active = store.activeRuns();
    const working = active.reduce((sum, run) => sum + run.members.filter((member) => member.state === "working").length, 0);
    const attention = active.some((run) => run.members.some((member) => member.state === "attention"));
    const briefs = store.leads().filter((lead) => lead.brief && !lead.endedAt).length;
    const text = active.length
      ? `Teams ${active.length} · ${working} working${briefs ? ` · ${briefs} to confirm` : ""}`
      : briefs ? `Teams · ${briefs} to confirm` : "Teams";
    await orca.host.call("statusBar.update", { id: "teams", text, icon: "bot", tone: attention ? "warning" : briefs ? "accent" : working ? "success" : "neutral", tooltip: "Ensemble: open the panel", visible: true }).catch(() => undefined);
  }
  void updateStatusBar();

  // ----- Agent status
  orca.events.on("agent.status.changed", (payload) => {
    // A chat's status carries no terminal id: its pane key names the chat.
    const terminalId = OrcaAdapter.handleOf(payload) ?? undefined;
    if (process.env.AGENT_TEAM_DEBUG || debugStatus) {
      const role = store.lead(terminalId) ? "lead" : store.member(terminalId)?.title ?? "-";
      orca.log(`status ${role} ${terminalId?.slice(5, 13)} ${payload.state} main=${payload.mainAgent?.state ?? "-"}/${payload.mainAgent?.outcome ?? "-"}`);
    }
    adapter.noteStatus({ ...payload, terminalId });
    void onAgentStatus({ ...payload, terminalId }).catch((error) => orca.log(`status: ${String(error)}`));
  });
  orca.events.on("workspace.removed", (payload: { workspaceId: string; path: string }) => {
    void (async () => {
      for (const lead of store.leads()) if (lead.path === payload.path && !lead.endedAt) await store.patchLead(lead.terminalId, { endedAt: new Date().toISOString() });
    })();
  });

  // ----- Hooks
  const hookDeps: HookDeps = {
    orca,
    store,
    pluginRoot,
    socket: socketPath(pluginRoot),
    nodeBin: process.execPath,
    settings: async () => {
      const value = await settings();
      return { directive: value.directive, defaultTeam: value.defaultTeam };
    },
  };
  orca.hooks.on("agent.launch.before", async (event, next) => next(await onAgentLaunch(hookDeps, event).catch((error) => {
    orca.log(`launch hook: ${String(error)}`);
    return event;
  })));
  orca.hooks.on("agent.prompt.before", async (event, next) => {
    const changedPrompt = await onAgentPrompt(hookDeps, event, async (terminalId) => {
      const row = adapter.agents.get(terminalId);
      const context = await adapter.focusedWorkspace().catch(() => null);
      const workspaceId = row?.workspaceId ?? context?.workspaceId ?? null;
      const path = workspaceId?.includes("::") ? workspaceId.slice(workspaceId.indexOf("::") + 2) : null;
      return path ? { workspaceId, path } : null;
    }).catch(() => null);
    return next(changedPrompt ?? event);
  });

  // ----- Commands
  orca.commands.register("ensemble.openLatestReport", async () => {
    const run = store.allRuns().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!run) return "No team run yet.";
    const result = await api.openReport({ runId: run.id });
    return result.ok ? undefined : result.error;
  });
  orca.commands.register("ensemble.installCommand", async () => {
    try {
      const path = installClientCommand(homedir());
      return `Installed ${path}. Other agents and shells can run \`${CLIENT_BIN} help\` to drive teams (with ~/.local/bin on the PATH, or by its full path).`;
    } catch (error) {
      return `Could not install the command: ${String(error)}`;
    }
  });
  orca.commands.register("ensemble.startHere", async () => {
    await orca.host.call("commands.run", { action: "sidebar.right.toggle" }).catch(() => undefined);
    return "Pick a team in the Ensemble panel on the right and start. You can also begin a new agent's first prompt with @team.";
  });

  // ----- The agents' `agent-team` command
  const serve = (request: ShimRequest, caller: Caller | null) => {
    // `orca-ensemble`, from any shell: the panel's actions, for other agents and people.
    if (request.client) return handleClient(request, { api, lastReply: lastMessage, send: (id, text) => adapter.send(id, text), state: (id) => adapter.stateOf(id), workspaces: () => adapter.listWorkspaces() });
    if (request.terminalId) noteAgentWorking(request.terminalId);
    return handleShim(request, caller);
  };
  const log = (message: string) => orca.log(message);
  const ownSocket = socketPath(pluginRoot);
  const server = serveShim(ownSocket, serve, log);
  // Agents an earlier version started name its socket: served here too once that version's worker lets it go.
  const bridges = [...new Set(earlier.map((root) => socketPath(root)))].filter((path) => path !== ownSocket).map((path) => serveShim(path, serve, log, { takeOver: false }));
  try {
    writeCurrent(homedir(), { socket: socketPath(pluginRoot), pluginRoot, node: process.execPath, pid: process.pid });
  } catch {
    // `orca-ensemble` still finds this plugin by its own folder.
  }
  const stopSweep = startSweep();

  // Leads whose terminal is gone end; checked now and then, not on every view.
  const liveness = setInterval(() => {
    void (async () => {
      for (const lead of store.leads().filter((entry) => !entry.endedAt)) {
        const seen = adapter.agents.get(lead.terminalId);
        if (seen && Date.now() - seen.at < 120_000) continue;
        if (!(await adapter.terminalAlive(lead.terminalId))) await store.patchLead(lead.terminalId, { endedAt: new Date().toISOString() });
      }
      await store.prune();
    })().catch(() => undefined);
  }, 120_000);
  liveness.unref?.();

  orca.log(`${PLUGIN_MESSAGE_PREFIX} ready: socket ${socketPath(pluginRoot)}, data ${dataDir(pluginRoot)}, cli ${adapter.cliPath ?? "missing"}`);
  deactivateHandlers.push(() => {
    stopSweep();
    clearInterval(liveness);
    server.close();
    for (const bridge of bridges) bridge.close();
    removeCurrent(homedir(), process.pid);
  });
}

const deactivateHandlers: Array<() => void> = [];

export function deactivate(): void {
  for (const handler of deactivateHandlers.splice(0)) handler();
}

/**
 * Serves `agent-team` on a Unix socket (a named pipe on Windows). Protocol 1: one JSON request line in, one JSON
 * response out. Protocol 2 (the request says `protocol: 2`): while the request is handled, the worker may send `exec`
 * lines, which the command runs as `orca <args> --json` in its own shell and answers with `exec-result` lines; the reply
 * line ends the connection.
 */
function serveShim(path: string, handle: (request: ShimRequest, caller: Caller | null) => Promise<{ text: string; isError: boolean; data?: unknown }>, log: (message: string) => void, options: { takeOver?: boolean } = {}): Server {
  const takeOver = options.takeOver ?? true;
  // Only in a folder of this user's alone: no one else can make the socket first, or reach it.
  const problem = privateSocketFolder(path);
  if (problem) {
    log(`agent-team socket: not served at ${path}: ${problem}`);
    return createServer();
  }
  // A pipe can't be removed (trying connects to whoever holds it), and goes away with its last holder. An earlier
  // version's socket is taken only once it is let go (see listenWhenFree).
  if (takeOver && process.platform !== "win32") {
    try {
      unlinkSync(path);
    } catch {
      // No stale socket.
    }
  }
  const server = createServer((socket) => {
    let buffer = "";
    let request: ShimRequest | null = null;
    let next = 1;
    let closed = false;
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
    const settleAll = (error: Error) => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      pending.clear();
    };
    socket.setEncoding("utf8");
    socket.on("close", () => {
      closed = true;
      settleAll(new Error("The agent-team command went away."));
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        if (request) {
          // An answer to one of our exec lines.
          let answer: ShimExecResult;
          try {
            answer = JSON.parse(line) as ShimExecResult;
          } catch {
            continue;
          }
          const entry = answer?.kind === "exec-result" ? pending.get(answer.id) : undefined;
          if (!entry) continue;
          pending.delete(answer.id);
          clearTimeout(entry.timer);
          if (answer.ok) entry.resolve(answer.result);
          else entry.reject(Object.assign(new Error(answer.error || "orca CLI failed"), { code: answer.code }));
          continue;
        }
        try {
          request = JSON.parse(line) as ShimRequest;
        } catch {
          socket.end(JSON.stringify({ text: "Malformed request.", isError: true }) + "\n");
          return;
        }
        const live = request;
        const twoWay = (live.protocol ?? 1) >= 2 && !!live.terminalId;
        const caller: Caller | null = twoWay
          ? {
              handle: live.terminalId!,
              exec: <T,>(args: string[], timeoutMs = 120_000) =>
                new Promise<T>((resolve, reject) => {
                  if (closed) return reject(new Error("The agent-team command went away."));
                  const id = next++;
                  const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`orca ${args.slice(0, 2).join(" ")} timed out in the agent's shell`));
                  }, timeoutMs + 5_000);
                  pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
                  const message: ShimExec = { kind: "exec", id, args, timeoutMs };
                  socket.write(JSON.stringify(message) + "\n");
                }),
            }
          : null;
        const finish = (response: { text: string; isError: boolean; data?: unknown }) => {
          settleAll(new Error("The request finished."));
          if (!closed) socket.end(JSON.stringify(twoWay ? { kind: "reply", ...response } : response) + "\n");
        };
        void handle(live, caller).then(finish, (error) => finish({ text: String(error), isError: true }));
      }
    });
    socket.on("error", () => undefined);
  });
  // Only this user may talk to the plugin: `orca-ensemble` can start agents. (A Windows pipe has no mode to set.)
  if (process.platform !== "win32") {
    server.on("listening", () => {
      try {
        chmodSync(path, 0o600);
      } catch {
        // The folder's own permissions still apply.
      }
    });
  }
  if (takeOver) listenRetrying(server, path, log);
  else listenWhenFree(server, path, log);
  return server;
}
