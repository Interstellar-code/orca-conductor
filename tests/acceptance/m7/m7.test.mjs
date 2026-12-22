import { expect, test, vi } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const read = file => readFileSync(file, "utf8");
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "m7-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function script(t, name) {
  const dir = scratch(t);
  const file = `scripts/${name}.mjs`;
  expect(existsSync(file), file).toBe(true);
  mkdirSync(join(dir, "scripts"));
  copyFileSync(file, join(dir, file));
  function run(status, ...args) {
    const result = spawnSync(process.execPath, [file, ...args], { cwd: dir, encoding: "utf8", timeout: 5000,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(status);
    expect(output).not.toContain("private-value");
    return output;
  }
  return { dir, run, put: (path, data) => writeFileSync(join(dir, path), data) };
}

for (const factory of [false, true]) test(`T1 ${factory ? "factory" : "ordinary"} session through API and CLI`, async t => {
  const { createApi } = await import("../../../src/worker/api");
  const { handleClient } = await import("../../../src/worker/client");
  const dir = scratch(t);
  const at = "2026-12-01T00:00:00Z";
  const lead = { terminalId: "term_abc123", workspaceId: "w", projectId: "p", path: dir, createdAt: at, endedAt: null,
    source: { kind: "inline" }, team: { version: 1, name: "Web", mode: "team", lead: { agent: "claude" }, roles: [], candidates: [] },
    roles: [], locked: "team", mode: null, ...(factory && { factory: { itemId: "item", projectId: "p" } }),
    brief: { at, roles: [], rounds: 1, tasks: [], seq: 0, planApproval: false, brief: { title: "Toggle", goal: "Dark", requirements: [], acceptance: [], constraints: [], outOfScope: [] } } };
  if (!factory && process.env.M7_NEGATIVE_CONTROL === "confirmed") lead.brief.confirmedBy = "cli";
  const api = createApi({ store: { dir, lead: () => lead, leadRun: () => null, allRuns: () => [], members: () => [] },
    adapter: { orca: {}, stateOf: () => "done" }, stateRoot: dir });
  const view = await api.session({ terminalId: lead.terminalId });
  let now = 0;
  const run = (command, ...args) => handleClient({ command, client: true, cwd: dir, input: { args } }, {
    api: { session: api.session, state: async () => ({ leads: [view], projects: [] }) }, state: () => "done",
    lastReply: async () => "Recorded", now: () => now, sleep: async ms => { now += ms; },
  });
  const status = await run("status", lead.terminalId);
  const wait = await run("wait", lead.terminalId, "--timeout", "10");
  expect(wait.data?.outcome).toBe(factory ? "timeout" : "brief");
  const sessions = await run("sessions");
  if (factory) expect(sessions.text).not.toMatch(/confirm/i);
  expect(sessions.text).toContain(factory ? "a factory brief is recorded; the factory starts the team itself: Toggle" : "brief waits for confirmation: Toggle");
  for (const result of [status, wait]) {
    expect(result.text).toContain(factory ? "(started by the factory)" : "Brief (waiting for confirmation");
    if (factory) expect(result.text).not.toMatch(/confirm/i);
  }
});

test("T2 failed mail retains its code and reason in the host log", async () => {
  const { OrcaAdapter } = await import("../../../src/worker/adapter");
  const log = vi.fn();
  const adapter = new OrcaAdapter({ log });
  adapter.chatHome = () => "/repo";
  adapter.sender = async () => "term_sender";
  adapter.runCli = async () => { throw Object.assign(new Error("unreachable"), { code: "runtime_error" }); };
  expect(await adapter.mail("chat:session-1", "hello")).toBe(false);
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[conductor\] mail to .*failed .*runtime_error.*unreachable/));
});

test("T2 failed staffing and advance retain the cause", async t => {
  const { initCollaboration, advance } = await import("../../../src/worker/collab");
  const log = vi.fn();
  const run = { id: "R7", status: "active", mode: "team", leadAgentId: "lead", members: [] };
  const store = { dir: scratch(t), lead: () => ({ endedAt: null }),
    get: vi.fn().mockReturnValueOnce(run).mockImplementation(() => { throw new Error("staff read failed"); }),
    mutate: async () => { throw new Error("disk full"); } };
  initCollaboration({ orca: { log } }, store, async () => null);
  await advance(run.id);
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[conductor\] staffing R7 failed.*staff read failed/));
  expect(log.mock.calls.flat()).toContainEqual(expect.stringMatching(/^\[conductor\] advancing R7 failed.*disk full/));
});

test("T2 worker code makes no direct console calls", () => {
  const files = readdirSync("src/worker", { recursive: true }).filter(f => /\.tsx?$/.test(f));
  expect(files.filter(f => /console\s*\.\s*(log|warn|error)\s*\(/.test(read(join("src/worker", f))))).toEqual([]);
});

test("T3 check:dist is available and the comparator distinguishes byte changes and asymmetric trees", async t => {
  expect(JSON.parse(read("package.json")).scripts["check:dist"] ?? "").toContain("check-dist.mjs");
  const { dir, put } = script(t, "check-dist");
  const { compare } = await import(/* @vite-ignore */ join(dir, "scripts/check-dist.mjs"));
  expect(compare).toBeTypeOf("function");
  const diff = () => compare(join(dir, "expected"), join(dir, "dist"));
  mkdirSync(join(dir, "expected/.frames"), { recursive: true });
  mkdirSync(join(dir, "dist"));
  put("expected/.frames/transient", "ignore");
  put("expected/app", Buffer.from([255]));
  put("dist/app", Buffer.from([255]));
  expect(await diff()).toEqual([]);
  put("expected/lost", "a"); put("dist/extra", "b"); put("dist/app", Buffer.from([254]));
  const output = await diff();
  expect(output).toHaveLength(3);
  for (const file of ["lost", "extra", "app"]) expect(output.some(line => line.includes(file))).toBe(true);
  expect(readFileSync(join(dir, "dist/app"))).toEqual(Buffer.from([254]));
  expect(readdirSync(join(dir, "dist")).sort()).toEqual(["app", "extra"]);
});

test("T4 snapshots are read-only and compare content, additions, removals and index keys", t => {
  const { dir, run, put } = script(t, "upgrade-check");
  mkdirSync(join(dir, "state/work.lock"), { recursive: true });
  put("state/work.lock/ignore", "x"); put("state/skip.tmp", "x"); put("state/skip.lock", "x");
  put("state/index.json", '{"keep":"private-value"}'); put("state/item", "private-value");
  const missing = spawnSync(process.execPath, ["scripts/upgrade-check.mjs", "snapshot", "absent", "invalid.json"], { cwd: dir, timeout: 5000 });
  expect(missing.status).toBeGreaterThan(0);
  expect(existsSync(join(dir, "invalid.json"))).toBe(false);
  const snap = file => run(0, "snapshot", "state", file);
  const compare = status => { snap("after.json"); return run(status, "compare", "before.json", "after.json"); };
  snap("before.json");
  const before = read(join(dir, "before.json"));
  expect(before).toContain(createHash("sha256").update("private-value").digest("hex"));
  expect(before).not.toMatch(/private-value|skip\.|work\.lock/);
  compare(0);
  put("state/index.json", '{"keep":2,"new":1}'); put("state/added", "new");
  expect(compare(0)).toContain("added");
  put("state/item", "private-valuf"); expect(compare(1)).toContain("item");
  rmSync(join(dir, "state/item")); expect(compare(1)).toContain("item");
  put("state/item", "private-value"); put("state/index.json", '{"new":1}');
  expect(compare(1)).toContain("index.json");
  const refused = spawnSync(process.execPath, ["scripts/upgrade-check.mjs", "snapshot", "state", "state/item"], { cwd: dir });
  expect(refused.status).toBeGreaterThan(0);
  expect(read(join(dir, "state/item"))).toBe("private-value");
});

test("T5 links resolve duplicate headings and images but ignore fences and URLs", t => {
  const { dir, run, put } = script(t, "check-links");
  mkdirSync(join(dir, "docs/releases"), { recursive: true });
  put("AGENTS.md", "# Hello!\n# Hello!"); put("CHANGELOG.md", ""); put("pic.png", "x");
  put("README.md", "[ok](AGENTS.md#hello-1) ![](pic.png) [web](https://example.invalid)\n```\n[code](no.md)\n```\n");
  put("docs/releases/a.md", "[root](../../README.md)"); run(0);
  put("docs/releases/a.md", "[bad](../../AGENTS.md#hello-2)\n![](lost.png)\n[no](missing.md)");
  const output = run(1);
  for (const [i, link] of ["../../AGENTS.md#hello-2", "lost.png", "missing.md"].entries()) expect(output).toContain(`docs/releases/a.md:${i + 1} ${link}`);
});

test("T6 repo commands bootstrap, Docs matches its preset and owner settings stay unset", async () => {
  const cfg = JSON.parse(read(".conductor/factory.json"));
  expect(cfg.intake).toEqual({ github: { repository: "Interstellar-code/orca-conductor" } });
  const prefix = "(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && ";
  const commands = Object.fromEntries(cfg.commands.map(c => [c.id, c]));
  for (const [id, line] of Object.entries({ unit: "npm test", e2e: "npm run test:ui", release: "(npm run typecheck && npm run build)", demo: "npm run demo" })) expect(commands[id]?.line).toBe(prefix + line);
  expect(commands.links).toMatchObject({ name: "Link check", line: "node scripts/check-links.mjs", timeoutMinutes: 5 });
  expect(commands.demo).toMatchObject({ name: "Demo app", timeoutMinutes: 120 });
  expect(cfg.capacity).toEqual({ itemsInFlight: 4, perWorkstream: { development: 2, support: 1, docs: 1 } });
  expect(cfg.quietHours).toEqual({ enabled: true, from: "22:00", to: "07:00" });
  expect(cfg.uitest?.app).toEqual({ address: "http://127.0.0.1:47831/", start: "demo", waitSeconds: 300 });
  for (const field of ["jev", "fallbacks", "uitest.testers"]) expect(cfg).not.toHaveProperty(field);
  const { FLOW_PRESETS } = await import("../../../src/shared/flow-presets");
  const docs = ".conductor/workstreams/docs.flow.json";
  expect(existsSync(docs)).toBe(true);
  expect(read(docs)).toBe(JSON.stringify(FLOW_PRESETS.find(p => p.id === "docs").flow, null, 2) + "\n");
});

test("T7 both new Overview states ship Mac reference pictures", () => {
  const suite = read("tests/ui/board-overview-fixtures.pw.ts");
  for (const id of ["needs-you", "many-teams", "teams-error", "events-error", "tip-dismissed"]) expect(suite.includes(id), id).toBe(true);
  const pictures = readdirSync("tests/ui/__snapshots__", { recursive: true }).filter(f => f.endsWith("-darwin.png"));
  for (const scenario of ["needs-you", "many-teams"]) expect(pictures.some(p => p.includes(scenario)), scenario).toBe(true);
});

test("T8 operators can find all checks and the draft names current limitations", () => {
  for (const path of ["README.md", "AGENTS.md"]) for (const cmd of ["check:dist", "upgrade-check", "check-links"]) expect(read(path).includes(cmd), `${path}: ${cmd}`).toBe(true);
  const notes = read("docs/releases/1.0.0.md");
  for (const term of ["draft", "capacity", "quiet hours", "Jev", "Run now", "Run command", "Reveal in Finder", "full-size", "fallbacks", "notifications", "UI testing", "not yet checked live", "v2"]) expect(notes.toLowerCase().includes(term.toLowerCase()), term).toBe(true);
  expect(/(?:issue\s+|#)76\b/i.test(notes)).toBe(true);
  expect(/upgrad\w*[\s\S]{0,150}from\s+[*`]*0\.15\.1\b/i.test(notes)).toBe(true);
  expect(notes).not.toMatch(/up to 0\.12\.0|not a shipped screen/i);
});
