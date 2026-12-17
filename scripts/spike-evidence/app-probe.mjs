#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { connect, createServer } from "node:net";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const exec = promisify(execFile);
const captureExit = `if sh -c "$1"; then status=0; else status=$?; fi
printf '\\n[conductor:cmd:%s] exit %s\\n' "$2" "$status"`;
const quote = (word) => `'${word.replaceAll("'", "'\\''")}'`;
const wrapLine = (line, token) => `sh -c ${quote(captureExit)} conductor-command ${quote(line)} ${quote(token)}`;
const commandText = (line, token) => `${wrapLine(line, token)}\nexec tail -f /dev/null`;
// Submit as one shell input so a long-lived command cannot read the queued tail suffix from its tty.
const inputText = (line, token) => `{\n${commandText(line, token)}\n}`;
const isHandle = (handle) => typeof handle === "string" && /^term_[\w-]+$/.test(handle);
const now = () => performance.now();
const elapsed = (start) => ((now() - start) / 1000).toFixed(3);
const log = (...args) => console.log(...args);
let interrupted = false;
process.on("SIGINT", () => {
  interrupted = true;
});
process.on("SIGTERM", () => {
  interrupted = true;
});

async function cli(args) {
  const { stdout } = await exec(process.env.APP_PROBE_ORCA || process.env.ORCA_CLI_COMMAND || "orca", [
    ...args, "--environment", "local", "--json",
  ], { maxBuffer: 8 * 1024 * 1024, timeout: args[1] === "create" ? 120_000 : 15_000 });
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error(`Orca terminal ${args[1]} returned invalid JSON`);
  }
  if (!data?.result) throw new Error("Orca returned no result");
  return data.result;
}

function* layoutTabs(node) {
  if (node?.type === "group") yield* node.tabs;
  else if (node?.type === "split") {
    yield* layoutTabs(node.first);
    yield* layoutTabs(node.second);
  }
}

async function recoverHandle(t) {
  // Creation can become visible just after a transport failure. Recover only an exact,
  // single-pane tab in the selected worktree, never a foreground title or a port owner.
  for (let attempt = 0; attempt < 4; attempt++) {
    const { visualLayouts, terminals } = await cli([
      "terminal", "list", "--worktree", `path:${t.path}`, "--include-visual-layouts",
    ]);
    if (!Array.isArray(visualLayouts) || !Array.isArray(terminals)) break;
    const tabs = visualLayouts.filter((layout) => layout.worktreePath === t.path)
      .flatMap((layout) => [...layoutTabs(layout.root)]).filter((tab) => tab.title === t.title);
    if (tabs.length > 1 || (tabs.length === 1 && tabs[0].panes?.type !== "terminal")) break;
    const tab = tabs[0];
    if (tab && isHandle(tab.panes.handle) && terminals.some((row) =>
      row.worktreePath === t.path && row.tabId === tab.tabId && row.leafId === tab.panes.leafId &&
      row.handle === tab.panes.handle
    )) return tab.panes.handle;
    if (attempt < 3) await delay(250);
  }
  throw new Error(`Could not verify the idle tab "${t.title}" for cleanup; no app command was sent`);
}

async function processes() {
  const { stdout } = await exec("ps", ["-ww", "-axo", "pid=,ppid=,stat=,lstart=,command="]);
  return stdout.trim().split("\n").map((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line);
    return m && { pid: +m[1], ppid: +m[2], state: m[3], started: m[4], command: m[5] };
  }).filter(Boolean);
}
async function listeners(port) {
  let stdout;
  try {
    ({ stdout } = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]));
  } catch (error) {
    if (error.code === 1 && !error.stdout) return [];
    throw error;
  }
  let pid, command;
  const found = [];
  for (const line of stdout.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    if (line[0] === "c") command = line.slice(1);
    if (line[0] === "n" && /:\d+$/.test(line)) {
      const p = Number(line.match(/:(\d+)$/)[1]);
      if (!port || p === port) found.push({ pid, command, port: p, address: line.slice(1) });
    }
  }
  return found;
}
async function cwd(pid) {
  try {
    const { stdout } = await exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
    return stdout.split("\n").find((line) => line.startsWith("n"))?.slice(1) ?? "unknown";
  } catch {
    return "unknown";
  }
}
async function bindable(host, port) {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once(
      "error",
      (error) =>
        error.code === "EADDRINUSE"
          ? resolve(false)
          : error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT"
          ? resolve(true)
          : reject(error),
    );
    server.listen({ host, port, exclusive: true, ipv6Only: host === "::1" }, () => server.close(() => resolve(true)));
  });
}
async function free(port) {
  if ((await listeners(port)).length) return false;
  return await bindable("127.0.0.1", port) && await bindable("::1", port);
}
function connected(url) {
  return new Promise((resolve) => {
    const socket = connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}
function request(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 500 }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    req.once("timeout", () => req.destroy());
    req.once("error", () => resolve(null));
  });
}
function parseArgs(args) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (["--yes", "--dry-run", "--self-test", "--until-exit"].includes(key)) opts[key.slice(2)] = true;
    else if (
      ["--worktree", "--start", "--url", "--wait", "--second"].includes(key) && args[i + 1] &&
      !args[i + 1].startsWith("--")
    ) opts[key.slice(2)] = args[++i];
    else throw new Error(`Unknown or incomplete argument: ${key}`);
  }
  return opts;
}
function validate(opts) {
  if (!opts.worktree || !opts.start || !opts.url) throw new Error("--worktree, --start and --url are required");
  if (opts.second && opts["until-exit"]) throw new Error("--second and --until-exit cannot be combined");
  const url = new URL(opts.url);
  if (
    url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username ||
    url.password
  ) throw new Error("URL must be HTTP on loopback");
  const wait = Number(opts.wait ?? 60);
  if (!Number.isFinite(wait) || wait <= 0) throw new Error("--wait must be positive");
  return { url, wait };
}

class Probe {
  constructor(opts, url, wait) {
    this.opts = opts;
    this.url = url;
    this.wait = wait;
    this.terminals = [];
  }
  async observe(t) {
    const all = await processes();
    const owned = new Set(all.filter((p) => p.command.includes(t.token) && p.pid !== process.pid).map((p) => p.pid));
    for (const p of all) if (t.owned.get(p.pid) === p.started) owned.add(p.pid);
    let changed = true;
    while (changed) {
      changed = false;
      for (const p of all) {
        if (owned.has(p.ppid) && !owned.has(p.pid)) {
          owned.add(p.pid);
          changed = true;
        }
      }
    }
    for (const p of all) if (owned.has(p.pid)) t.owned.set(p.pid, p.started);
    return all;
  }
  async assertPortFree() {
    if (!await free(Number(this.url.port || 80)) || await connected(this.url)) {
      throw new Error("busy: address or port already in use");
    }
  }
  async start(path, compare = false) {
    const token = `probe_${randomBytes(12).toString("hex")}`;
    const t = {
      path: await realpath(path),
      token,
      title: `Evidence probe ${token}`,
      owned: new Map(),
      marker: null,
      tail: [],
    };
    if (interrupted) throw new Error("Interrupted");
    this.terminals.push(t);
    const { terminal } = await cli([
      "terminal", "create", "--worktree", `path:${t.path}`, "--title", t.title,
    ]);
    if (!isHandle(terminal?.handle) || terminal.title !== t.title || terminal.isReattach) {
      throw new Error("Orca did not return a new terminal handle");
    }
    t.handle = terminal.handle;
    if (!compare) await this.assertPortFree();
    if (interrupted) throw new Error("Interrupted");
    t.start = now();
    const { send } = await cli([
      "terminal", "send", "--terminal", t.handle, "--text", inputText(this.opts.start, t.token), "--enter",
    ]);
    if (send?.accepted !== true || send.handle !== t.handle) throw new Error("Orca did not confirm input acceptance");
    await this.observe(t);
    return t;
  }
  async read(t) {
    const result = await cli(["terminal", "read", "--terminal", t.handle, "--limit", "200"]);
    if (!Array.isArray(result.terminal?.tail)) throw new Error("Orca terminal read returned no tail");
    t.tail = result.terminal.tail;
    const match = new RegExp(`^\\[conductor:cmd:${t.token}\\] exit ([0-9]{1,3})\\r?$`, "m").exec(
      t.tail.join("\n"),
    );
    if (match && +match[1] <= 255) t.marker = +match[1];
    return result.terminal.status;
  }
  async poll(t, untilExit = false) {
    let connectTime, answerTime;
    const deadline = now() + this.wait * 1000;
    while (now() < deadline) {
      if (interrupted) throw new Error("Interrupted");
      await this.observe(t);
      const hadMarker = t.marker !== null;
      const status = await this.read(t);
      if (!hadMarker && t.marker !== null) {
        log(`${t.path}: exit marker ${t.marker}; terminal status ${status}`);
        if (untilExit || t.marker !== 0) {
          log("tail:", t.tail.join("\n"));
          return false;
        }
      }
      if (!untilExit) {
        if (connectTime === undefined && await connected(this.url)) {
          connectTime = elapsed(t.start);
          log(`${t.path}: connect ${connectTime}s`);
        }
        const status = await request(this.url);
        if (status !== null && answerTime === undefined) {
          answerTime = elapsed(t.start);
          log(`${t.path}: HTTP ${status} ${answerTime}s`);
        }
        if (status >= 200 && status < 300) {
          log(`${t.path}: HTTP 2xx ${status} ${elapsed(t.start)}s`);
          return true;
        }
      }
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${untilExit ? "exit marker" : "HTTP 2xx"}`);
  }
  async report() {
    for (const t of this.terminals) {
      if (t.handle && !t.closed) {
        await this.observe(t);
        await this.read(t);
        if (t.marker !== null) log(`${t.path}: exit marker ${t.marker}`);
      }
    }
    const owned = new Set(this.terminals.flatMap((t) => [...t.owned.keys()]));
    for (const item of await listeners()) {
      if (owned.has(item.pid) || item.port === Number(this.url.port || 80)) {
        log(`listener ${item.address} pid ${item.pid} cwd ${await cwd(item.pid)}`);
      }
    }
  }
  async stop(t) {
    if (t.closed) return;
    // If create failed, recovery is for cleanup only. Never dispatch into a recovered tab.
    t.handle ??= await recoverHandle(t);
    const errors = [];
    try {
      await this.observe(t);
    } catch (error) {
      errors.push(`ownership observation: ${error.message}`);
    }
    try {
      await cli(["terminal", "close", "--terminal", t.handle]);
      t.closed = true;
    } catch (error) {
      errors.push(`terminal close: ${error.message}`);
    }
    await delay(200);
    const survivors = async () =>
      (await processes()).filter((p) => t.owned.get(p.pid) === p.started && !p.state.startsWith("Z"));
    const signalOwned = async (signal) => {
      for (const candidate of await survivors()) {
        // Recheck identity immediately before signalling; never signal an unobserved listener.
        const current = (await processes()).find((p) => p.pid === candidate.pid);
        if (!current || current.started !== candidate.started || current.state.startsWith("Z")) continue;
        try {
          process.kill(current.pid, signal);
        } catch (error) {
          if (error.code !== "ESRCH") errors.push(`${signal} ${current.pid}: ${error.message}`);
        }
      }
    };
    try {
      const afterClose = await survivors();
      log(`${t.path}: survivors after close: ${afterClose.map((p) => `${p.pid} ${p.command}`).join("; ") || "none"}`);
      await signalOwned("SIGTERM");
      await delay(500);
      await signalOwned("SIGKILL");
      await delay(200);
      const remaining = await survivors();
      if (remaining.length) errors.push(`owned processes still alive: ${remaining.map((p) => p.pid).join(", ")}`);
    } catch (error) {
      errors.push(`process cleanup: ${error.message}`);
    }
    try {
      log(`port ${this.url.port || 80} free: ${await free(Number(this.url.port || 80))}`);
    } catch (error) {
      errors.push(`port inspection: ${error.message}`);
    }
    if (errors.length) throw new Error(`Incomplete cleanup for ${t.path}: ${errors.join("; ")}`);
  }
  async cleanup() {
    const errors = [];
    for (const t of [...this.terminals].reverse()) {
      try {
        await this.stop(t);
      } catch (error) {
        errors.push(error.message);
      }
    }
    if (errors.length) throw new Error(`Cleanup failed: ${errors.join("; ")}`);
  }
  async run() {
    await this.assertPortFree();
    if (interrupted) throw new Error("Interrupted");
    try {
      const first = await this.start(this.opts.worktree);
      const ready = await this.poll(first, this.opts["until-exit"]);
      if (this.opts.second) {
        if (!ready) throw new Error("First app did not become ready; second was not started");
        const second = await this.start(this.opts.second, true);
        // Sample the whole comparison window: a second app may fail late or choose another port.
        const deadline = now() + this.wait * 1000;
        const seen = new Set();
        const markersReported = new Set();
        while (now() < deadline) {
          if (interrupted) throw new Error("Interrupted");
          await this.observe(first);
          await this.observe(second);
          await this.read(first);
          await this.read(second);
          for (const t of [first, second]) {
            if (t.marker !== null && !markersReported.has(t)) {
              log(`${t.path}: exit marker ${t.marker}`);
              markersReported.add(t);
            }
          }
          const port = Number(this.url.port || 80);
          const owned = new Set([...first.owned.keys(), ...second.owned.keys()]);
          const current = await listeners();
          for (const item of current) {
            if (!owned.has(item.pid) && item.port !== port) continue;
            const key = `${item.pid}:${item.address}`;
            if (!seen.has(key)) {
              seen.add(key);
              log(`listener ${item.address} pid ${item.pid} cwd ${await cwd(item.pid)}`);
            }
          }
          const status = await request(this.url);
          if (status !== null) {
            const owners = current.filter((item) => item.port === port);
            const description = await Promise.all(owners.map(async (item) => `${item.pid} cwd ${await cwd(item.pid)}`));
            const key = `answer:${status}:${description.join(";")}`;
            if (!seen.has(key)) {
              seen.add(key);
              log(
                `second probe HTTP ${status}; target-port listeners: ${
                  description.join("; ") || "unknown"
                } (listener ownership is not proof of response routing)`,
              );
            }
          }
          await delay(250);
        }
        await this.stop(second);
        await this.stop(first);
        if (!await free(Number(this.url.port || 80))) throw new Error("busy: port remained bound after stopping first");
        const again = await this.start(this.opts.second);
        await this.poll(again, this.opts["until-exit"]);
        await this.report();
      } else await this.report();
    } finally {
      await this.cleanup();
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts["self-test"]) return selfTest();
  const { url, wait } = validate(opts);
  if (opts["dry-run"]) {
    log(
      `Would create terminal in ${opts.worktree}${
        opts.second ? ` and ${opts.second}` : ""
       }, then send the command only after receiving its handle. ${
         opts["until-exit"] ? "Wait for the exit marker" : `Poll ${url.href}`
       } for ${wait}s, then close; command:\n${inputText(opts.start, "DRY_RUN")}`,
    );
    return;
  }
  if (!opts.yes) throw new Error("Real runs require --yes");
  await new Probe(opts, url, wait).run();
}

const fakeHandle = /^term_[0-9a-f]{16}$/;

// The fake Orca is a separate process, so the self-test exercises JSON CLI boundaries and signals.
async function fakeOrca() {
  const args = process.argv.slice(3), dir = process.env.APP_PROBE_FAKE_DIR;
  const arg = (name) => args[args.indexOf(name) + 1];
  const action = args[1];
  const reply = (result) => console.log(JSON.stringify({ result }));
  if (action === "create") {
    assert.ok(!args.includes("--command"), "create must not carry the live command");
    const handle = `term_${randomBytes(8).toString("hex")}`;
    const recorder = spawn(process.execPath, [
      fileURLToPath(import.meta.url), "--fake-recorder", handle, arg("--worktree").slice(5), arg("--title"),
    ], { detached: true, stdio: "ignore", env: process.env });
    recorder.unref();
    for (let i = 0; i < 200; i++) {
      try {
        await readFile(join(dir, handle));
        break;
      } catch (error) {
        if (error.code !== "ENOENT" || i === 199) throw error;
        await delay(10);
      }
    }
    if (process.env.APP_PROBE_FAKE_CREATE_DELAY) await delay(Number(process.env.APP_PROBE_FAKE_CREATE_DELAY));
    if (process.env.APP_PROBE_FAKE_LOST_CREATE) console.log("incomplete create reply");
    else reply({ terminal: { handle, title: arg("--title") } });
  } else if (action === "list") {
    assert.ok(args.includes("--include-visual-layouts"));
    const worktreePath = arg("--worktree").slice(5);
    const names = await readdir(dir);
    const terminals = [];
    const tabs = [];
    for (const handle of names.filter((name) => fakeHandle.test(name) && !names.includes(`${name}.closed`))) {
      const row = JSON.parse(await readFile(join(dir, handle), "utf8"));
      if (row.path !== worktreePath) continue;
      const pane = { type: "terminal", handle, tabId: `tab-${handle}`, leafId: `leaf-${handle}` };
      // The shell's own title must not be used by recovery.
      terminals.push({ ...pane, title: "Evidence probe", worktreePath });
      tabs.push({ tabId: pane.tabId, title: row.title, panes: pane });
    }
    reply({ terminals, visualLayouts: [{ worktreePath, root: { type: "group", tabs } }] });
  } else {
    const handle = arg("--terminal"), file = join(dir, handle);
    const data = JSON.parse(await readFile(file, "utf8"));
    if (action === "send") {
      assert.ok(args.includes("--enter"), "submit the grouped input");
      await writeFile(`${file}.command.tmp`, arg("--text"));
      renameSync(`${file}.command.tmp`, `${file}.command`);
      reply({ send: { accepted: true, handle } });
    } else if (action === "close") {
      try {
        process.kill(-data.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      await writeFile(`${file}.closed`, "");
      reply({});
    } else {
      if (process.env.APP_PROBE_FAKE_FAIL_READ) throw new Error("injected read failure");
      reply({ terminal: { status: "running", tail: data.output.split("\n") } });
    }
  }
}

async function fakeRecorder() {
  const [, , , handle, path, title] = process.argv;
  const file = join(process.env.APP_PROBE_FAKE_DIR, handle);
  const waitForInput = `while ! test -f "$1"; do sleep 0.03; done; exec sh "$1"`;
  const child = spawn("sh", ["-c", waitForInput, "fake-orca", `${file}.command`], {
    cwd: path, detached: true, stdio: ["ignore", "pipe", "pipe"],
  });
  const started = (await processes()).find((p) => p.pid === child.pid)?.started;
  if (!started) throw new Error("Cannot identify fake terminal process");
  let output = "";
  const record = () => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify({ pid: child.pid, started, output, path, title }));
      renameSync(`${file}.tmp`, file);
    } catch {}
  };
  record();
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  const timer = setInterval(record, 30);
  child.on("close", () => {
    clearInterval(timer);
    record();
  });
}
async function selfTest() {
  // All servers and terminal processes used here are local and synthetic.
  const root = await realpath(await mkdtemp(join(tmpdir(), "app-probe-")));
  let server;
  let active;
  const interruptTest = () => {
    if (active) active.kill("SIGINT");
  };
  process.on("SIGINT", interruptTest);
  process.on("SIGTERM", interruptTest);
  try {
    const fake = join(root, "orca");
    await writeFile(
      fake,
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fileURLToPath(import.meta.url))} --fake-orca "$@"\n`,
      { mode: 0o755 },
    );
    const env = { ...process.env, APP_PROBE_ORCA: fake, APP_PROBE_FAKE_DIR: root };
    const invoke = async (args, extraEnv = {}) => {
      const pending = exec(process.execPath, [fileURLToPath(import.meta.url), ...args], {
        env: { ...env, ...extraEnv },
        timeout: 30000,
      });
      active = pending.child;
      try {
        const result = await pending;
        if (interrupted) throw new Error("Interrupted");
        return result;
      } finally {
        active = undefined;
      }
    };
    server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port, url = `http://127.0.0.1:${port}`;
    const base = ["--worktree", root, "--start", "echo up; exit 3", "--url", url, "--wait", "3", "--yes"];
    await assert.rejects(invoke(base), /busy/);
    await new Promise((resolve) => server.close(resolve));
    const result = await invoke([...base, "--until-exit"]);
    assert.match(result.stdout, /exit marker 3/);
    assert.match(result.stdout, /tail:\s+up\r?\n/);
    const dry = await invoke(["--dry-run", "--worktree", root, "--start", "echo 'hi'", "--url", url]);
    assert.ok(dry.stdout.includes(commandText("echo 'hi'", "DRY_RUN")));
    const { transform } = await import("esbuild");
    const source = await readFile(new URL("../../src/shared/command-block.ts", import.meta.url), "utf8");
    const compiled = await transform(source, { loader: "ts", format: "esm" });
    const { wrapLine: productionWrap } = await import(
      `data:text/javascript;base64,${Buffer.from(compiled.code).toString("base64")}`
    );
    assert.equal(inputText("echo 'hi'", "TOKEN"), `{\n${productionWrap("echo 'hi'", "TOKEN")}\nexec tail -f /dev/null\n}`);
    await assert.rejects(invoke(base.filter((arg) => arg !== "--yes")), /require --yes/);

    const one = join(root, "one"), two = join(root, "two");
    await mkdir(one);
    await mkdir(two);
    const script = join(root, "server.cjs");
    await writeFile(
      script,
      `const http = require("node:http"); let requests = 0; http.createServer((req, res) => { res.statusCode = requests++ === 0 ? 503 : 200; res.end("ok"); }).listen(${port}, "127.0.0.1");`,
    );
    const args = [
      "--worktree",
      one,
      "--start",
      `${quote(process.execPath)} ${quote(script)}`,
      "--url",
      url,
      "--wait",
      "6",
      "--yes",
    ];
    const pair = await invoke([...args, "--second", two]);
    const times = [...pair.stdout.matchAll(/: (connect|HTTP 503|HTTP 2xx 200) ([\d.]+)s/g)].slice(0, 3);
    assert.deepEqual(times.map((match) => match[1]), ["connect", "HTTP 503", "HTTP 2xx 200"]);
    const [connectedAt, unavailableAt, readyAt] = times.map((match) => Number(match[2]));
    assert.ok(connectedAt <= unavailableAt && unavailableAt < readyAt, "measure connect, first answer and first 2xx separately");
    const competingAnswer = pair.stdout.split("\n").find((line) => line.startsWith("second probe HTTP 200"));
    assert.ok(competingAnswer?.includes(`cwd ${one}`), "first worktree owns the answer while both attempts run");
    assert.ok(pair.stdout.includes(`${two}: exit marker 1`));
    const freed = pair.stdout.indexOf("free: true");
    assert.ok(freed > 0 && pair.stdout.indexOf(`cwd ${two}`) > freed, "second worktree answers only after the port was freed");

    const { stdout: foreignCreate } = await exec(fake, [
      "terminal", "create", "--worktree", `path:${one}`, "--title", "Evidence probe",
    ], { env });
    const foreign = JSON.parse(foreignCreate).result.terminal.handle;
    const beforeCreate = new Set(await readdir(root));
    await assert.rejects(invoke(args, { APP_PROBE_FAKE_LOST_CREATE: "1" }), /terminal create returned invalid JSON/);
    const afterCreate = await readdir(root);
    const recovered = afterCreate.filter((name) => fakeHandle.test(name) && !beforeCreate.has(name));
    assert.equal(recovered.length, 1, "do not retry terminal creation");
    assert.ok(afterCreate.includes(`${recovered[0]}.closed`), "close the exact recovered terminal");
    assert.ok(!afterCreate.includes(`${recovered[0]}.command`), "never dispatch without the create receipt");
    assert.ok(!afterCreate.includes(`${foreign}.closed`), "leave the unrelated terminal in the same worktree alone");
    const probeProcess = JSON.parse(await readFile(join(root, recovered[0]), "utf8"));
    const foreignProcess = JSON.parse(await readFile(join(root, foreign), "utf8"));
    const alive = await processes();
    const sameProcess = (saved) => alive.some((p) => p.pid === saved.pid && p.started === saved.started && !p.state.startsWith("Z"));
    assert.ok(!sameProcess(probeProcess) && sameProcess(foreignProcess), "only the probe's process was stopped");
    assert.equal(await free(port), true);
    await exec(fake, ["terminal", "close", "--terminal", foreign], { env });

    await assert.rejects(invoke(args, { APP_PROBE_FAKE_FAIL_READ: "1" }));
    assert.equal(await free(port), true, "thrown read error must close the terminal");

    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
      env: { ...env, APP_PROBE_FAKE_CREATE_DELAY: "1000" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    active = child;
    child.stdout.resume();
    child.stderr.resume();
    const ended = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    await delay(400);
    child.kill("SIGINT");
    const interruptedResult = await ended;
    active = undefined;
    if (interrupted) throw new Error("Interrupted");
    assert.equal(interruptedResult.code, 130);
    assert.equal(await free(port), true, "SIGINT during create must close the terminal");
    log("self-test passed");
  } finally {
    process.off("SIGINT", interruptTest);
    process.off("SIGTERM", interruptTest);
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    const all = await processes();
    for (const name of await readdir(root)) {
      if (!fakeHandle.test(name)) continue;
      const data = JSON.parse(await readFile(join(root, name), "utf8"));
      const owner = all.find((p) => p.pid === data.pid && p.started === data.started && !p.state.startsWith("Z"));
      if (owner) {
        try {
          process.kill(-owner.pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    }
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--fake-orca") {
  fakeOrca().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else if (process.argv[2] === "--fake-recorder") {
  fakeRecorder().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = interrupted ? 130 : 1;
  });
}
