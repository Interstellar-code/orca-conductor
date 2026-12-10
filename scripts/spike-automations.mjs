#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, writeFileSync,
} from "node:fs";
import { Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const bin = join(root, "bin", "orca-conductor");
const prefix = "conductor-spike-";
const cron = "*/5 * * * *";
const bash = "/bin/bash";
const observer = "CONDUCTOR_SPIKE_OBSERVE_SOCKET";
const callerMarkers = ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_SESSION_ID"];
const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const command = (args) => args.map((arg) => /^[\w./:=+,-]+$/.test(arg) ? arg : quote(arg)).join(" ");
const info = (label, data) => console.log(`${label}: ${JSON.stringify(data)}`);
const fail = (message) => { throw new Error(message); };
const strings = ["cli", "profile", "worker-home", "worker-path", "worker-tmpdir", "worker-cwd", "session",
  "repo", "workspace", "provider", "bot", "github", "agent-pr", "manual-pr", "conductor-bin", "project", "listener-pid", "precheck-exit", "fixture", "id"];
const modes = ["create", "crud-cleanup", "as-agent", "agent-create", "agent-cleanup", "owner-list",
  "live-start", "live-status", "live-cleanup", "live-precheck", "live-track", "reach"];
const flags = [...modes, "help", "dry-run", "owner-cli", "owner-ui", "pending", "removed"];

const usage = `Usage: node scripts/spike-automations.mjs [mode] [options]
  --dry-run                         Print the complete owner runbook; execute nothing, write nothing.
  default                           Read-only help, trigger-options and list via the worker replay.
  --create                          Disabled worker CRUD fixture; observe owner-default visibility, edit and delete.
  --crud-cleanup --session KEY       Recover the worker CRUD fixture by exact name/ID.
  --as-agent                        Print the caller-marked create, owner visibility and cleanup commands.
  --agent-create --session KEY      Run in a real Orca agent shell; retain the disabled fixture for owner visibility.
  --owner-list                      Run separately in the owner shell; no imposed profile (use --session for exact names).
  --agent-cleanup --session KEY     Back in the same agent shell: test worker list/edit/delete, then confirm creator cleanup.
  --live-start                      Register a distinct live session; install the scheduled fixture and selected event fixtures.
  --live-status --session KEY       Show exact fixture matches and run history; no writes.
  --live-precheck --session KEY --precheck-exit 4|1|2|0
                                    Edit only that session's scheduled fixture; wait for its next natural tick.
  --live-cleanup --session KEY      Confirm deletions through the creator route, or report unresolved names.
  --live-track --session KEY --fixture ROLE [--id ID | --removed]
                                    For manual fixtures: register the attempt before create, save the returned ID,
                                    and use --removed only after confirming deletion in the actual creator UI.
  --reach                           Read-only command for a precheck, agent or bot; does not invoke Orca's CLI.

Immediately before probing, inspect the loaded worker at its actual adapter CLI invocation (debugger or equivalent read-only inspection).
Record provenance (including pinned/learned/fallback profile) and pass the actual cliPath and effective profilePath plus cliCommand's child HOME, PATH, TMPDIR and the worker cwd:
  --cli /abs/orca --profile /abs/profile --worker-home /abs/home --worker-path PATH --worker-tmpdir /abs/tmp --worker-cwd /abs/cwd
An unpinned profile must be the value effective at that invocation. Do not substitute shell values or Conductor's data directory. If anything is unavailable, A is not tested. No credentials in arguments or findings. Raw local output can contain private data and full IDs; redact before sharing.

Creation uses --workspace <selector> (prefer an owner-approved scratch worktree) or --repo <id:...|path:...> (new worktree per run; owner cleans up), --provider claude by default.
Live: --conductor-bin /abs/plugin/bin/orca-conductor (default: this checkout), --listener-pid PID (owner-verified loaded worker), --project <id|path> --pending only after F6. Without it, sessions --json is the stand-in. Optional --bot NAME --github OWNER/REPO, --agent-pr N and --manual-pr N (for scoped CI). A bot with no override still has its default agent; only test a true command-only runner if the loaded host exposes one.
If worker-managed installation fails or is unverified, use a fresh --live-start --owner-cli with the owner shell or --owner-ui to reserve exact names before manual UI setup. Recovery uses the creator route recorded at start. Keep fixtures until observations end. Never run two mutations for the same record concurrently.
Records are private under ~/.orca-conductor-spike/; CRUD, caller comparison and live sessions are separate. Never delete by prefix.`;

function run(file, args, options = {}) {
  console.log(`$ ${command([file, ...args])}`);
  const start = Date.now();
  const result = spawnSync(file, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, ...options });
  info("raw", { exit: result.status, signal: result.signal, durationMs: Date.now() - start, error: result.error?.code });
  if (result.stdout) process.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
  if (result.stderr) process.stderr.write(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
  return result;
}

function envelope(result, invocation, progress = false) {
  let parsed;
  try {
    const text = result.stdout.trim();
    parsed = JSON.parse(progress && !text.startsWith("{") ? text.slice(text.lastIndexOf("\n{") + 1) : text);
  } catch { /* The raw output is still evidence. */ }
  info(invocation, parsed?.ok ? { ok: true } : {
    ok: false, code: parsed?.error?.code, error: parsed?.error?.message ?? result.error?.message ?? (result.stdout?.trim() || "orca CLI failed"),
  });
  return parsed?.ok ? { ok: true, result: parsed.result } : { ok: false, code: parsed?.error?.code };
}

const hasCaller = () => callerMarkers.some((name) => process.env[name]);
function shellEvidence() {
  const env = process.env;
  return {
    cwd: process.cwd(), HOME: env.HOME, PATH: env.PATH, TMPDIR: env.TMPDIR, ORCA_USER_DATA_PATH: env.ORCA_USER_DATA_PATH,
    ORCA_CONDUCTOR_SOCKET: env.ORCA_CONDUCTOR_SOCKET, AGENT_TEAM_SOCKET: env.AGENT_TEAM_SOCKET, AGENT_TEAM_NODE: env.AGENT_TEAM_NODE,
    callerMarkers: callerMarkers.filter((key) => env[key]), uid: process.getuid?.(),
  };
}

function makeCli(v) {
  const context = {
    cli: v.cli, cwd: v["worker-cwd"], HOME: v["worker-home"], PATH: v["worker-path"], TMPDIR: v["worker-tmpdir"], ORCA_USER_DATA_PATH: v.profile,
  };
  for (const [key, value] of Object.entries(context)) {
    if (!value || (key !== "PATH" && !isAbsolute(value))) fail(`Missing or invalid verified worker ${key}; see --help. Refusing live probes; A is not tested.`);
  }
  if (context.PATH !== `${dirname(v.cli)}:/usr/bin:/bin:/usr/sbin:/sbin`) fail("Captured PATH does not match the loaded adapter's POSIX cliCommand contract; A is not tested.");
  const { cli, cwd, ...env } = context;
  return {
    context,
    invoke(route, ...args) {
      const worker = route === "worker";
      const profile = route === "owner-default" ? {} : { ORCA_USER_DATA_PATH: v.profile };
      const child = worker ? { env, cwd } : { env: { ...process.env, ...profile } };
      info(`environment (${route})`, worker ? { cwd, ...env, source: "captured cliCommand invocation; no caller markers" } : {
        ...shellEvidence(), ...profile, source: "invoking shell; profile overridden only for the comparison or selected installation",
      });
      const raw = run(worker ? bash : cli, [...(worker ? [cli] : []), ...args, "--json"], child);
      return envelope(raw, worker ? "runCli envelope" : `${route} envelope`, route === "agent");
    },
  };
}

function discover(cli, bot) {
  for (const args of [["--help"], ["automations", "--help"], ["automations", "create", "--help"],
    ["automations", "edit", "--help"], ["automations", "delete", "--help"],
    ["automations", "trigger-options"], ...(bot ? [["automations", "trigger-options", "--bot", bot]] : []),
    ["github", "--help"], ["automations", "list"]]) cli.invoke("worker", ...args);
}

function row(value) {
  const automation = value?.automation ?? value;
  return typeof automation?.name === "string" && typeof automation?.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(automation.id)
    ? automation : null;
}

function list(cli, route) {
  const answer = cli.invoke(route, "automations", "list");
  const entries = Array.isArray(answer.result) ? answer.result : answer.result?.automations;
  return answer.ok && Array.isArray(entries) && entries.every((entry) => row(entry)) ? entries.map(row) : null;
}

function classify(entries, fixture) {
  if (!entries) return { state: "list unverified" };
  const exact = entries.filter((entry) => entry.name === fixture.name);
  if (exact.length > 1 || (exact[0] && fixture.id && fixture.id !== exact[0].id) ||
      entries.some((entry) => entry.id === fixture.id && entry.name !== fixture.name)) return { state: "ambiguous or conflicting match" };
  return exact[0] ? { state: "exact match", id: exact[0].id } : { state: "not listed" };
}

function reportMatch(route, fixture, match) {
  info(`${route} exact-name visibility (not ownership)`, { name: fixture.name, ...match });
}

function ownerControl(cli, record) {
  if (hasCaller()) fail("Run owner-default visibility in a separate owner shell without Orca caller markers.");
  const entries = list(cli, "owner-default");
  for (const fixture of record?.fixtures ?? []) reportMatch("owner-default", fixture, classify(entries, fixture));
  return entries ? 0 : 1;
}

function syncDirectory(directory) {
  const fd = openSync(directory, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function recordFile(kind, key, create = false) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(key ?? "")) fail("Use a lower-case session key (up to 48 letters, digits or hyphens).");
  const directory = join(realpathSync(homedir()), ".orca-conductor-spike");
  const fromRoot = relative(realpathSync(root), directory);
  if (!fromRoot || (!fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot) && fromRoot !== "..")) fail("The record directory must be outside the checkout.");
  if (create) {
    try { mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
    syncDirectory(dirname(directory));
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) fail(`Not a private owner directory: ${directory}`);
  return join(directory, `${kind}-${key}.json`);
}

function save(file, record, initial = false) {
  const path = initial ? file : `${file}.${randomUUID()}.tmp`;
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  if (!initial) renameSync(path, file);
  syncDirectory(dirname(file));
}

function load(cli, kind, key) {
  const file = recordFile(kind, key);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) fail(`Not a private record: ${file}`);
  const record = JSON.parse(readFileSync(file, "utf8"));
  if (record.key !== key || record.kind !== kind || record.worker.cli !== cli.context.cli ||
      record.worker.ORCA_USER_DATA_PATH !== cli.context.ORCA_USER_DATA_PATH) fail("Record does not match the verified executable and creating profile.");
  if (!/^[a-f0-9]{12}$/.test(record.nonce) || !record.fixtures.every((f) =>
    f.name === fixtureName(kind, key, record.nonce, f.role) && /^[a-z0-9-]+$/.test(f.role) && (!f.id || row(f)))) fail("Record has invalid fixture names or IDs.");
  return { file, record };
}

function reachCommand(v, exit) {
  return command([process.execPath, script, "--reach", "--conductor-bin", v["conductor-bin"] ?? bin,
    ...(v["listener-pid"] ? ["--listener-pid", v["listener-pid"]] : []),
    ...(v.pending ? ["--pending", "--project", v.project] : []),
    ...(exit === undefined ? [] : ["--precheck-exit", exit])]);
}

function prompt(v, event = false) {
  return `Read-only Conductor spike. Run exactly this shell command: ${reachCommand(v)}. Report its command, exit, output and socket observation. ${event ? "Report which trigger started this run and only the relevant non-secret issue/PR fields. " : ""}Do not edit files, post results externally, or run any other command.`;
}

function target(v) {
  if (!!v.repo === !!v.workspace) fail("Creation requires exactly one explicit --repo or --workspace selector.");
  return v.repo ? ["--repo", v.repo, "--setup", "skip"] : ["--workspace", v.workspace];
}

const fixtureName = (kind, key, nonce, role) => `${prefix}${kind}-${key}-${nonce}-${role}`;

function fixtures(kind, key, nonce, v) {
  const fixture = (role, args) => ({ role, name: fixtureName(kind, key, nonce, role), args });
  const schedule = ["--trigger", cron, "--provider", v.provider ?? "claude", ...target(v)];
  if (kind !== "live") return [fixture("scheduled", [...schedule, "--prompt", "Disabled disposable Conductor CRUD fixture. Do not take any action.", "--disabled"])];
  const entries = [fixture("scheduled", [...schedule, "--precheck", reachCommand(v, 4), "--prompt", prompt(v)])];
  if (v.bot && v.github) {
    const event = (role, rule) => entries.push(fixture(role, ["--bot", v.bot, "--on", rule, "--results-to", "none", "--prompt", prompt(v, true)]));
    event("labeled", `github.labeled in=${v.github} label=factory`);
    for (const [role, number] of [["agent", v["agent-pr"]], ["manual", v["manual-pr"]]]) {
      if (number) event(`ci-${role}`, `github.ci_passed subject=${v.github}#${number}`);
    }
    event("merged", `github.pr_merged in=${v.github}`);
  }
  // Reserve the exact name even if the loaded host offers no true command-only bot.
  entries.push(fixture("bot-command", null));
  return entries;
}

function checkCreator(route, caller) {
  if (route === "agent") {
    if (!hasCaller() || !callerMarkers.every((key) => (process.env[key] ?? null) === caller[key])) fail("Use the same real caller-marked Orca shell that created this fixture.");
  } else if ((route === "owner-cli" || route === "owner-ui") && hasCaller()) {
    fail("Use a separate owner shell, not a caller-marked agent shell.");
  }
}

function start(cli, kind, key, route, v) {
  const caller = route === "agent" ? Object.fromEntries(callerMarkers.map((key) => [key, process.env[key] ?? null])) : null;
  checkCreator(route, caller);
  const nonce = randomUUID().slice(-12);
  const record = { kind, key, nonce, route, worker: cli.context, caller, startedAt: new Date().toISOString(), fixtures: fixtures(kind, key, nonce, v),
    reach: { "conductor-bin": v["conductor-bin"], "listener-pid": v["listener-pid"], pending: v.pending, project: v.project } };
  const file = recordFile(kind, key, true);
  save(file, record, true);
  info("private registered record", file);
  const lookup = route === "owner-ui" ? "owner-cli" : route;
  const before = list(cli, lookup);
  if (before && record.fixtures.some((f) => classify(before, f).state !== "not listed")) fail("An exact session name already exists; no fixture was created. Use a fresh session key.");
  // An unlistable profile is evidence about list, not grounds to skip the create experiment.
  for (const fixture of record.fixtures) {
    if (route === "owner-ui" || !fixture.args) {
      fixture.manual = true;
      fixture.attempted = route === "owner-ui" && !!fixture.args;
      save(file, record);
      info("manual owner UI fixture (only if supported and exact name is unused)", { ...fixture, command: fixture.args ? undefined : reachCommand(v) });
      continue;
    }
    fixture.attempted = true;
    save(file, record);
    const created = cli.invoke(route, "automations", "create", "--name", fixture.name, ...fixture.args);
    const result = row(created.result);
    if (result?.name === fixture.name) {
      fixture.id = result.id;
      save(file, record);
      cli.invoke(route, "automations", "show", fixture.id); // Save the host's ownership evidence, if it reports any.
    }
    info("create qualification", { name: fixture.name, route, result: fixture.id ? "verified" : created.ok ? "untested (ID not confirmed)" : "failed" });
  }
  return { record, file };
}

function reconcile(cli, file, fixture, route) {
  const match = classify(list(cli, route), fixture);
  reportMatch(route, fixture, match);
  return match;
}

function rememberMatch(file, record, fixture, match) {
  if (match.id && !fixture.id) {
    fixture.id = match.id;
    save(file, record);
  }
}

function findFixtureId(cli, { file, record }, fixture) {
  const match = reconcile(cli, file, fixture, record.route);
  if (match.state.startsWith("ambiguous")) return null;
  rememberMatch(file, record, fixture, match);
  return fixture.id;
}

function trackManual({ file, record }, v) {
  if (hasCaller()) fail("Track owner UI evidence from the owner shell.");
  const fixture = record.fixtures.find((f) => f.role === v.fixture && f.manual);
  if (!fixture || fixture.cleaned) fail("Choose an open, registered manual fixture with --fixture ROLE.");
  if (v.id && (!row({ name: fixture.name, id: v.id }) || (fixture.id && v.id !== fixture.id))) fail("Invalid or conflicting manual fixture ID.");
  if (v.removed && (v.id || !fixture.attempted)) fail("Record the manual attempt before reporting a creator-confirmed removal.");
  fixture.attempted = true;
  if (v.id) fixture.id = v.id;
  if (v.removed) fixture.cleaned = true;
  info("owner-reported UI evidence", { name: fixture.name, id: fixture.id, removed: !!v.removed });
  save(file, record);
  return 0;
}

function workerUntested(fixture, reason) {
  for (const operation of ["list", "edit", "delete"]) info(`worker ${operation} qualification`, { name: fixture.name, result: "untested", reason });
}

function deleteAndObserve(cli, file, record, fixture, route, before) {
  const deleted = cli.invoke(route, "automations", "delete", fixture.id);
  const observedBefore = before.id === fixture.id;
  if (deleted.ok && observedBefore && !fixture.deleteAccepted) {
    fixture.deleteAccepted = true;
    save(file, record);
  }
  // The creator's list anchors the comparison even when the worker cannot list this ID.
  const after = reconcile(cli, file, fixture, record.route);
  info(`${route} delete qualification`, {
    name: fixture.name,
    result: !deleted.ok ? "failed" : observedBefore && after.state === "not listed" ? "verified" : "unverified",
    creator: record.route, before: before.state, after: after.state,
  });
  return after;
}

function cleanupFixture(cli, file, record, fixture, creator, crud) {
  if (fixture.cleaned) return true;
  if (fixture.manual) {
    const match = reconcile(cli, file, fixture, "owner-cli");
    // A CLI visibility check cannot confirm deletion through the UI creator.
    rememberMatch(file, record, fixture, match);
    return !fixture.attempted && !fixture.id && match.state === "not listed";
  }
  if (!fixture.attempted) return true;
  const match = reconcile(cli, file, fixture, creator);
  if (!match.state.startsWith("ambiguous")) rememberMatch(file, record, fixture, match);
  if (match.state.startsWith("ambiguous") || !fixture.id) {
    if (crud) workerUntested(fixture, "no unambiguous fixture ID");
    return false;
  }
  if (match.state === "not listed" && fixture.deleteAccepted) {
    fixture.cleaned = true;
    save(file, record);
    return true;
  }
  if (crud) {
    // Worker operations are independent of whether the owner-default profile lists the fixture.
    const workerMatch = creator === "worker" ? match : reconcile(cli, file, fixture, "worker");
    info("worker list qualification", { name: fixture.name, result: workerMatch.id === fixture.id ? "verified" : "failed" });
    if (workerMatch.state.startsWith("ambiguous")) {
      for (const op of ["edit", "delete"]) info(`worker ${op} qualification`, { name: fixture.name, result: "untested", reason: "conflicting fixture ID" });
      return false;
    }
    const prompt = `Edited disabled Conductor CRUD fixture ${randomUUID()}. Do not take any action.`;
    const edited = cli.invoke("worker", "automations", "edit", fixture.id, "--prompt", prompt);
    const saved = row(cli.invoke("worker", "automations", "show", fixture.id).result);
    const reason = saved?.id !== fixture.id || saved.name !== fixture.name ? "show did not return the exact fixture"
      : typeof saved.prompt !== "string" ? "show did not expose the edited prompt"
      : saved.prompt !== prompt ? "saved prompt differs from the requested value" : undefined;
    info("worker edit qualification", {
      name: fixture.name, field: "prompt", result: !edited.ok ? "failed" : reason ? "unverified" : "verified", reason,
    });
  }
  const deletingRoute = crud ? "worker" : creator;
  let after = deleteAndObserve(cli, file, record, fixture, deletingRoute, match);
  if (deletingRoute !== creator && after.state !== "not listed" && !after.state.startsWith("ambiguous")) {
    after = deleteAndObserve(cli, file, record, fixture, creator, after);
  }
  if (after.state !== "not listed" || !fixture.deleteAccepted) return false;
  fixture.cleaned = true;
  save(file, record);
  return true;
}

function createStatus(record) {
  return record.fixtures.some((f) => f.attempted && !f.manual && !f.id) ? 1 : 0;
}

function cleanup(cli, { file, record }, crud) {
  checkCreator(record.route, record.caller);
  const unresolved = [];
  for (const fixture of record.fixtures) {
    if (!cleanupFixture(cli, file, record, fixture, record.route, crud)) unresolved.push(fixture.name);
  }
  info("unconfirmed deletions / leftover exact names", unresolved);
  if (unresolved.length) console.log("Use the recorded creator and profile. For manually installed UI fixtures, remove only the exact fixture and record --live-track --fixture ROLE --removed. Document anything still unconfirmed. Never delete by prefix.");
  return unresolved.length ? 1 : 0;
}

function liveStatus(cli, record) {
  checkCreator(record.route, record.caller);
  const route = record.route === "owner-ui" ? "owner-cli" : record.route;
  const entries = list(cli, route);
  for (const fixture of record.fixtures) {
    const match = classify(entries, fixture);
    reportMatch(route, fixture, match);
    if (match.id) {
      cli.invoke(route, "automations", "show", match.id);
      cli.invoke(route, "automations", "runs", "--id", match.id);
    }
  }
  return entries ? 0 : 1;
}

// Imported into the actual CLI Node process, not a parallel socket guess. Observe only successful Unix connects.
function observeSocket() {
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const path = typeof first === "string" ? first : first?.path;
    if (path?.startsWith("/")) this.once("connect", () => {
      let stat;
      try { stat = lstatSync(path); } catch { /* Endpoint may have gone away after connect. */ }
      process.stderr.write(`spike connected endpoint: ${JSON.stringify({ path, socket: stat?.isSocket(), uid: stat?.uid, dev: stat?.dev, inode: stat?.ino, pid: process.pid })}\n`);
    });
    return connect.apply(this, args);
  };
}

function reach(v) {
  const executable = v["conductor-bin"] ?? bin;
  info("reach shell", { ...shellEvidence(), executable, resolved: realpathSync(executable), probeNode: process.execPath });
  run("/bin/sh", ["-c", "command -v node"], { cwd: process.cwd() });
  if (v["listener-pid"]) run("/usr/sbin/lsof", ["-nP", "-a", "-p", v["listener-pid"], "-U", "-Fn"]);
  const env = { ...process.env, [observer]: "1", NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(script).href}`].filter(Boolean).join(" ") };
  const requests = v.pending ? [["factory", "pending", "--project", v.project, "--json"], ["intake", "pending", "--project", v.project, "--json"]] : [["sessions", "--json"]];
  let exit = 0;
  for (const args of [["help"], ...requests]) {
    const result = run(executable, args, { env });
    const connected = result.stderr?.split("\n").some((line) => line.startsWith("spike connected endpoint: "));
    let response;
    try { response = JSON.parse(result.stdout || result.stderr); } catch { /* Help uses text output. */ }
    const outcome = result.status === 0 ? "response" : result.status === 1 && response?.ok === false && connected ? "worker command error"
      : result.status === 3 && connected ? "socket dropped"
      : result.status === 2 && String(response?.error ?? result.stderr).includes("Conductor plugin is not running") ? "socket unreachable"
      : "launcher/probe failure";
    info("reach result", { command: args, outcome, endpointObserved: !!connected });
    if (result.status !== 0) exit ||= result.status ?? 1;
  }
  console.log("Correlate each connected path/UID/device/inode with the intended loaded worker's listener and timestamp. No connection trace or no independent listener match means unverified; even [] is only a response.");
  if (v["precheck-exit"] !== undefined) {
    info("forced precheck outcome (not the reach result)", Number(v["precheck-exit"]));
    return Number(v["precheck-exit"]);
  }
  return exit;
}

function printAgent(v, key) {
  const worker = ["cli", "profile", "worker-home", "worker-path", "worker-tmpdir", "worker-cwd"].flatMap((name) => [`--${name}`, v[name] ?? `<verified-${name}>`]);
  const invoke = (mode, extra = []) => command([process.execPath, script, `--${mode}`, "--session", key, ...worker, ...extra]);
  target(v); // Validate one selector; print script options, not Orca's own flags.
  const selection = v.repo ? ["--repo", v.repo] : ["--workspace", v.workspace];
  if (v.provider) selection.push("--provider", v.provider);
  console.log(`Actual caller-marked Orca agent shell (never invent marker values):\n${invoke("agent-create", selection)}\nSeparate owner shell, default selection without any profile override (visibility only):\n${invoke("owner-list")}\nReturn to the same agent shell for independent worker list, edit and delete by ID, and creator cleanup:\n${invoke("agent-cleanup")}`);
}

function dryRun(v) {
  const example = { ...v, workspace: v.workspace ?? (v.repo ? undefined : "id:<owner-scratch-workspace>"),
    bot: v.bot ?? "<owner-spike-bot>", github: v.github ?? "owner/repo", "agent-pr": v["agent-pr"] ?? "<agent-pr>", "manual-pr": v["manual-pr"] ?? "<manual-pr>" };
  const key = v.session ?? "example-only";
  console.log("DRY RUN — instructions only; no commands or records. This does not prove live capability.\n" + usage);
  const replay = (args) => console.log(command([bash, v.cli ?? "<verified-cli>", ...args, "--json"]));
  console.log("A/H: replay captured HOME/PATH/TMPDIR/profile and cwd; retain raw exit/stdout/stderr/duration separately from runCli's parsed ok envelope:");
  discover({ invoke: (_, ...args) => replay(args) }, example.bot);
  for (const kind of ["crud-worker", "crud-agent", "live"]) {
    console.log(`Register ~/.orca-conductor-spike/${kind}-${key}.json before create; save returned IDs durably.`);
    for (const { name, args } of fixtures(kind, key, "000000000000", example)) {
      if (!args) console.log(`${name}: reserve for an owner-observed command-only bot if supported (no default agent). Command: ${reachCommand(example)}`);
      else if (kind === "crud-agent") {
        console.log(command(["/usr/bin/env", `ORCA_USER_DATA_PATH=${v.profile ?? "<verified-profile>"}`, v.cli ?? "<verified-cli>", "automations", "create", "--name", name, ...args, "--json"]));
      } else replay(["automations", "create", "--name", name, ...args]);
    }
  }
  for (const args of [["list"], ["show", "<recorded-id>"], ["edit", "<recorded-id>", "--prompt", "Edited disabled fixture"], ["delete", "<recorded-id>"], ["runs", "--id", "<recorded-id>"]]) replay(["automations", ...args]);
  printAgent(example, key);
  console.log("B–E: verify project/repo/worktree/runner/cadence in the UI. Wait for a natural tick after each precheck edit (Run now bypasses prechecks).");
  for (const code of [4, 1, 2, 0]) console.log(`Precheck exit ${code}: ${reachCommand(example, code)}`);
  console.log(`Agent prompt: ${prompt(example)}\nBot command (if command-only execution exists): ${reachCommand(example)}`);
  console.log("If no command-only runner is exposed, test the cheapest supported bot agent/model/effort with the same read-only prompt; record actual settings.");
  const conductor = example["conductor-bin"] ?? bin;
  for (const args of [["help"], ["sessions", "--json"], ["factory", "pending", "--project", "<id|path>", "--json"], ["intake", "pending", "--project", "<id|path>", "--json"]]) console.log(command([conductor, ...args]));
  console.log("Record skipped_precheck vs error, actual endpoint and listener evidence for every recurring response. Keep stand-in reach separate from any F6 sweep.");
  console.log("F/G: owner-approved scratch issue, factory label, separate agent/manual PRs into a disposable non-main CI-enabled base. Observe label, CI completion and ci_passed, then merge and pr_merged for both; exclude already-green immediate notifications from recurring trigger proof. Record timing and event payload. Clean up scratch resources after observing. No qualifying CI means not tested.");
  console.log("I: record the actual panel api.state request/response; try that exact read-only handler through each selected outside route. Failed control makes negative attempts inconclusive. Record authenticated owner signal/provenance separately; reachability is never owner proof. F7.5 mutation/code-display routes not built/not tested.");
  console.log(`Recovery: --crud-cleanup, --agent-cleanup, --live-status and --live-cleanup --session ${key} use the recorded creating context/profile. Reconcile only exact registered names, refuse ambiguous matches, never delete by prefix, and report unconfirmed deletions. Observe C–G before live cleanup.`);
}

function main() {
  const { values: v } = parseArgs({ options: Object.fromEntries([...strings.map((name) => [name, { type: "string" }]), ...flags.map((name) => [name, { type: "boolean" }])]) });
  if (v.help) { console.log(usage); return 0; }
  if (v["dry-run"]) { dryRun(v); return 0; }
  const active = modes.filter((mode) => v[mode]);
  if (active.length > 1) fail("Choose one mode; see --help.");
  const mode = active[0];
  if (v["conductor-bin"] && !isAbsolute(v["conductor-bin"])) fail("Use an absolute --conductor-bin.");
  if (v["listener-pid"] && !/^[1-9][0-9]*$/.test(v["listener-pid"])) fail("Use the verified listener's numeric PID.");
  if (v.pending && !v.project) fail("--pending requires --project.");
  if ((mode === "live-precheck" || v["precheck-exit"] !== undefined) && !["4", "1", "2", "0"].includes(v["precheck-exit"])) fail("Precheck exit must be 4, 1, 2 or 0.");
  if (mode === "reach") return reach(v);
  const cli = makeCli(v);
  if (!mode) { discover(cli, v.bot); return 0; }
  const key = v.session ?? randomUUID();
  if (mode === "as-agent") { printAgent(v, key); return 0; }
  if (mode === "owner-list") {
    if (!v.session) return ownerControl(cli);
    // Records are read only to select visibility rows; they never override the owner shell's profile.
    const options = ["crud-worker", "crud-agent", "live"].filter((kind) => lstatSync(recordFile(kind, key), { throwIfNoEntry: false }));
    if (!options.length) fail("No recorded session for owner visibility.");
    return ownerControl(cli, { fixtures: options.flatMap((kind) => load(cli, kind, key).record.fixtures) });
  }
  if (mode === "create") {
    if (hasCaller()) fail("Run worker CRUD from the owner shell; use --as-agent for the marked comparison.");
    const session = start(cli, "crud-worker", key, "worker", v);
    let ownerStatus;
    let cleanupStatus;
    try { ownerStatus = ownerControl(cli, session.record); } finally { cleanupStatus = cleanup(cli, session, true); }
    return cleanupStatus || ownerStatus || createStatus(session.record);
  }
  if (mode === "agent-create") {
    const { record } = start(cli, "crud-agent", key, "agent", v);
    console.log(`Fixture retained (session ${key}); run --owner-list separately, then --agent-cleanup from the same caller shell.`);
    return createStatus(record);
  }
  if (mode === "live-start") {
    if (v["owner-cli"] && v["owner-ui"]) fail("Choose one owner fallback.");
    if (v.github && !/^[\w.-]+\/[\w.-]+$/.test(v.github)) fail("Use OWNER/REPO for --github.");
    if (!!v.github !== !!v.bot || [v["agent-pr"], v["manual-pr"]].some((n) => n && (!v.github || !/^[1-9][0-9]*$/.test(n))) || (v["agent-pr"] && v["agent-pr"] === v["manual-pr"])) fail("Use --github with --bot and distinct positive control PR numbers, if supplied.");
    const { record } = start(cli, "live", key, v["owner-ui"] ? "owner-ui" : v["owner-cli"] ? "owner-cli" : "worker", v);
    console.log(`Live record ${key} retained; inspect observations before --live-cleanup. Test command-only bot only if supported. Check installations separately, including owner-default visibility and the listener.`);
    return createStatus(record);
  }
  if (!v.session) fail("Recovery and observation require the registered --session key.");
  const kind = mode === "agent-cleanup" ? "crud-agent" : mode === "crud-cleanup" ? "crud-worker" : "live";
  const session = load(cli, kind, key);
  if (mode === "live-track") return trackManual(session, v);
  const { record } = session;
  if (mode === "live-status") return liveStatus(cli, record);
  if (mode === "live-precheck") {
    checkCreator(record.route, record.caller);
    const fixture = record.fixtures.find((f) => f.role === "scheduled");
    const precheck = reachCommand(record.reach, v["precheck-exit"]);
    if (record.route === "owner-ui") { info("edit precheck in owner UI (exact name only)", { name: fixture.name, precheck }); return 0; }
    const id = findFixtureId(cli, session, fixture);
    if (!id || fixture.cleaned) fail("No confirmed scheduled fixture to edit.");
    return cli.invoke(record.route, "automations", "edit", id, "--precheck", precheck).ok ? 0 : 1;
  }
  return cleanup(cli, session, kind !== "live");
}

if (process.env[observer] === "1" && process.argv[1] !== script) {
  observeSocket();
} else {
  try { process.exitCode = main(); }
  catch (error) { console.error(`spike-automations: ${error.message}`); process.exitCode = 1; }
}
