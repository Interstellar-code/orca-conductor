#!/usr/bin/env node
// Starts the plugin from a folder that holds only its installed files, to prove nothing else is needed:
//   node scripts/check-install.mjs <folder>
// Runs the built worker against a fake Orca and prints help from both launchers, in a throwaway home folder. Nothing
// here may reach the user's running Conductor, so child processes get a short list of environment variables only.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const self = fileURLToPath(import.meta.url);
const CHILD = "--in-throwaway-home";
/** Everything a child process may inherit. Never AGENT_TEAM_* or ORCA_*: the launchers try the sockets named there first. */
const ALLOWED = ["PATH", "LANG", "LC_ALL", "SYSTEMROOT", "COMSPEC", "PATHEXT"];

export function childEnv(env, home) {
  const kept = Object.entries(env).filter(([name, value]) => value !== undefined && ALLOWED.includes(name.toUpperCase()));
  return { ...Object.fromEntries(kept), HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home };
}

function assertThrowaway(home) {
  if (realpathSync(home) === realpathSync(userInfo().homedir)) throw new Error("The start check must not run in the real home folder.");
}

export async function checkInstall(folder, env = process.env) {
  const root = realpathSync(resolve(folder));
  // Short on purpose: a long home makes the worker put its socket in a shared /tmp folder instead.
  const home = realpathSync(mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "oci-")));
  try {
    assertThrowaway(home);
    const options = { cwd: home, env: childEnv(env, home), timeout: 60_000 };
    const { stdout } = await run(process.execPath, [self, CHILD, root, home], options);
    // A worker that never settles, or exits early, also ends with exit code 0.
    if (!/^Conductor \S+ starts: /m.test(stdout)) throw new Error("The worker did not finish starting.");
    for (const name of ["agent-team", "orca-conductor"]) {
      const help = await run("sh", [join(root, "bin", name), "help"], options);
      if (!help.stdout.includes(name)) throw new Error(`bin/${name} help printed no usage.`);
    }
    return stdout.trim();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Runs in the child process. */
async function startWorker(root, home) {
  assertThrowaway(homedir());
  if (realpathSync(homedir()) !== home) throw new Error("The start check did not get its throwaway home folder.");
  const manifest = JSON.parse(readFileSync(join(root, "orca-plugin.json"), "utf8"));
  const seen = { commands: [], hooks: [], handlers: [] };
  const record = (list) => (name) => {
    list.push(name);
    return { dispose() {} };
  };
  const replies = { "project.list": { projects: [] }, "workspace.list": { workspaces: [] }, "settings.get": { settings: {} } };
  const orca = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async (method) => replies[method] ?? null },
    commands: { register: record(seen.commands) },
    events: { on: () => ({ dispose() {} }) },
    hooks: { on: record(seen.hooks) },
    panels: { handle: record(seen.handlers), post() {} },
    storage: { get: async () => null, set: async () => {} },
    settings: { get: async () => null },
    log() {},
  };
  const worker = await import(pathToFileURL(join(root, manifest.main)).href);
  await worker.default(orca, { cliPath: join(home, "no-orca"), scheduledIntake: false });
  const missing = [
    ...manifest.contributes.commands.map((item) => item.id).filter((id) => !seen.commands.includes(id)),
    ...manifest.contributes.hooks.map((item) => item.event).filter((event) => !seen.hooks.includes(event)),
  ];
  if (missing.length) throw new Error(`The worker did not register: ${missing.join(", ")}`);
  if (!seen.handlers.length) throw new Error("The worker registered no panel handlers.");
  if (!existsSync(join(home, ".orca-conductor", "current.json"))) throw new Error("The worker did not publish its socket.");
  await worker.deactivate?.();
  console.log(`Conductor ${manifest.version} starts: ${seen.handlers.length} panel handlers, ${seen.commands.length} commands, ${seen.hooks.length} hooks.`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const [first, root, home] = process.argv.slice(2);
  const job = first === CHILD ? startWorker(root, home) : first ? checkInstall(first).then((line) => console.log(line)) : Promise.reject(new Error("Usage: node scripts/check-install.mjs <folder>"));
  job.then(() => process.exit(0), (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
