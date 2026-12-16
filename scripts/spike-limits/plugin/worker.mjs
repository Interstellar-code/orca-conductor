import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const cleanup = "Spike cleanup: run `orca plugin dev unload scripts/spike-limits/plugin`; close the scratch terminals and chats (including both swap members), then remove the scratch workspaces.";
const now = () => new Date().toISOString();
let stop;

// The worker inherits the host profile via ORCA_USER_DATA_PATH, as in OrcaAdapter.runCli.
function readChat(sessionId, signal) {
  if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("Enter a scratch Orca session ID.");
  const marker = ".app/Contents/";
  const app = process.execPath.indexOf(marker);
  const bundled = app < 0 ? null : join(process.execPath.slice(0, app + marker.length), "Resources", "bin", "orca");
  const file = (bundled && existsSync(bundled) ? bundled : null) ?? process.env.ORCA_CLI_COMMAND ?? "orca";
  const handle = sessionId.trim().replace(/^orca_session_id:/, "");
  const args = ["agent", "read", `orca_session_id:${handle}`, "--limit", "100", "--json"];
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, signal }, (error, stdout) => {
      try {
        // Keep the entire CLI envelope, including non-message entries or a CLI error.
        resolve(JSON.parse(stdout));
      } catch {
        reject(error ?? new Error("orca agent read did not return JSON."));
      }
    });
  });
}

async function capture(call) {
  const calledAt = now();
  try {
    return { calledAt, answer: await call() };
  } catch (error) {
    return { calledAt, error: error instanceof Error ? { ...error, name: error.name, message: error.message } : error };
  }
}

export default function activate(orca) {
  const events = [];
  const startedAt = now();
  const registrations = [orca.events.on("agent.status.changed", (payload) => {
    events.push({ receivedAt: now(), payload });
  })];
  const methods = ["terminal.read", "notifications.show", "agents.list", "workspace.readContext"];
  const notify = (params, signal) => capture(() => orca.host.call("notifications.show", params, { signal }));
  const handle = (name, handler) => registrations.push(orca.panels.handle(`api.${name}`, handler));
  handle("readScreen", ({ terminalId }, { signal } = {}) =>
    capture(() => orca.host.call("terminal.read", { terminalId, maxLines: 400 }, { signal })));
  handle("readChat", ({ sessionId }, { signal } = {}) => capture(() => readChat(sessionId, signal)));
  handle("statusLog", ({ offset } = {}) => {
    const from = Number.isSafeInteger(offset) && offset >= 0 ? Math.min(offset, events.length) : Math.max(0, events.length - 100);
    return { startedAt, total: events.length, offset: from, events: events.slice(from, from + 100) };
  });
  handle("notify", async ({ title, body, extra, delayed }, { signal } = {}) => {
    if (delayed) await delay(5000, undefined, { signal });
    return notify({ ...extra, title, ...(body === undefined ? {} : { body }) }, signal);
  });
  handle("notifyBurst", (_input, { signal } = {}) => Promise.all(Array.from({ length: 10 }, () =>
    notify({ title: "Spike · repeat", body: "Identical notification for the burst probe." }, signal))));
  handle("hostMethods", () => ({ api: orca.api, methods: Object.fromEntries(methods.map((method) => [method, orca.host.has(method)])) }));
  stop = () => {
    orca.log(cleanup);
    for (const registration of registrations) registration.dispose();
  };
}

export function deactivate() {
  stop?.();
  stop = undefined;
}
