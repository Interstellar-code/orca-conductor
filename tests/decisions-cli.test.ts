import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import type { ShimRequest, ShimResponse } from "../src/shared/ipc";
import type { DecisionsPage, DecisionsQuery, DecisionView } from "../src/shared/views";
import { handleClient, handleOwnerAction, type ClientDeps } from "../src/worker/client";

const at = "2026-12-19T12:00:00.000Z";
const until = "2026-12-20T12:00:00.000Z";
const blocked = "Undo unavailable: this UI check or a later one already released dependent work or handed off the stage.";
const pending = "Undo pending: waiting for the tester to stop. The check has not reopened.";
const code = "197621";
const decision: DecisionView = { id: "D1", projectId: "project", itemId: "WI-1", itemLabel: "QA fixture", runId: null, taskId: null,
  point: "exit", pointLabel: "Stage exit", question: "Can we proceed?", answer: "pass", answerText: "Pass", score: 0.9, note: null,
  at, outcome: "decided", revision: 1, undo: { state: "available", until, reason: null, message: null, preview: null } };
const rows: DecisionView[] = [decision,
  { ...decision, id: "D2", undo: { state: "final", until, reason: "downstream-released", message: blocked, preview: null } },
  { ...decision, id: "D3", undo: { state: "pending-not-reopened", until, reason: null, message: pending, preview: null } },
];
const counts = { day: "2026-12-19", decided: 3, adviceOnly: 0, sentToYou: 0, noAnswer: 0, undone: 0, undoable: 1 };
const roundTrip = { id: decision.id, at, point: decision.point, itemLabel: decision.itemLabel, question: decision.question,
  answer: decision.answer, score: decision.score, note: decision.note, outcome: decision.outcome, latencyMs: 42 };
let root: string;
let bin: string;
let fakeTty: string;
beforeAll(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "jcli-"));
  bin = join(root, "orca-conductor.cjs");
  fakeTty = join(root, "fake-tty.cjs");
  await Promise.all([
    build({ entryPoints: [fileURLToPath(new URL("../src/cli/orca-conductor.ts", import.meta.url))], bundle: true,
      platform: "node", format: "cjs", outfile: bin, logLevel: "silent" }),
    writeFile(fakeTty, "Object.defineProperty(process.stdin, 'isTTY', { value: true });\n"),
  ]);
});
afterAll(() => root && rm(root, { force: true, recursive: true }));

function client() {
  const decisions = vi.fn<(query: DecisionsQuery) => Promise<DecisionsPage>>(async query => ({ enabled: false, rows, total: rows.length,
    counts, roundTrips: [], nextBefore: null }));
  const api = { decisions, state: async () => ({ projects: [{ id: "project", name: "Project", path: root }] }) } as unknown as ClientDeps["api"];
  const deps: ClientDeps = { api, lastReply: async () => null, send: async () => false, state: () => null,
    workspaces: async () => [{ projectId: "project", path: root }] };
  const request = (command: string, input: unknown): ShimRequest => ({ command, client: true, cwd: root, terminalId: null, workspaceId: null, userDataPath: null, input });
  const list = (args: string[]) => handleClient(request("decisions", { args: ["list", ...args] }), deps);
  return { decisions, request, list };
}

async function socket(name: string, call: (request: ShimRequest) => Promise<ShimResponse | null> | ShimResponse | null) {
  const path = join(root, `${name}.sock`);
  const server = createServer(conn => {
    conn.setEncoding("utf8");
    let buffer = "";
    conn.on("data", chunk => {
      buffer += chunk;
      if (!buffer.endsWith("\n")) return;
      void Promise.resolve(call(JSON.parse(buffer) as ShimRequest)).then(reply => {
        if (reply == null) conn.end();
        else conn.end(`${JSON.stringify(reply)}\n`);
      }, error => conn.destroy(error));
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return path;
}

function invoke(args: string[], options: { tty?: boolean; alternate?: string } = {}) {
  const { tty, alternate } = options;
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [...(tty ? ["--require", fakeTty] : []), bin, ...args], { cwd: root,
      env: { HOME: root, USERPROFILE: root, ...(alternate && { ORCA_CONDUCTOR_SOCKET: alternate }) }, signal: AbortSignal.timeout(3_000) });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("close", code => resolve({ code, stdout, stderr }));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdin.end(tty ? `${code}\n` : undefined);
  });
}

it("lists stored history with Jev off and prints the worker reason instead of a blocked or pending deadline", async () => {
  const f = client();
  const result = await f.list(["--outcome", "decided", "--limit", "3"]);
  expect(f.decisions).toHaveBeenCalledExactlyOnceWith({ scope: { projectId: "project" }, outcome: "decided", limit: 3 });
  expect(result).toMatchObject({ isError: false, data: { enabled: false, total: 3, rows } });
  expect(result.text.split("\n")).toEqual([
    `D1  exit  QA fixture  Pass 0.9  decided  undo until ${until}`,
    expect.stringMatching(/^D2 .*Undo unavailable:/), expect.stringMatching(/^D3 .*Undo pending:/),
  ]);
  expect(result.text).toContain(blocked);
  expect(result.text).toContain(pending);
  expect(result.text.match(/undo until /g)).toHaveLength(1);
  expect(await f.list(["--outcome", "bad"])).toMatchObject({ isError: true });
  expect(await f.list(["--limit", "101"])).toMatchObject({ isError: true });
  expect(f.decisions).toHaveBeenCalledOnce();
});

it("passes all-project scope and distinguishes empty history from a filter with no matching rows", async () => {
  const f = client();
  f.decisions.mockResolvedValueOnce({ enabled: false, rows: [], total: 0, counts, roundTrips: [roundTrip], nextBefore: null });
  const noMatch = await f.list(["--all", "--outcome", "advice"]);
  expect(noMatch).toMatchObject({ isError: false, data: { enabled: false, total: 0 } });
  expect(noMatch.text).not.toContain("Jev has made no decisions");
  expect(f.decisions).toHaveBeenCalledWith({ scope: { allProjects: true }, outcome: "advice" });
  f.decisions.mockResolvedValueOnce({ enabled: false, rows: [], total: 0, counts: { ...counts, decided: 0, undoable: 0 }, roundTrips: [], nextBefore: null });
  expect(await f.list(["--all"])).toMatchObject({ isError: false, text: expect.stringContaining("Jev has made no decisions") });
});

it("warns when partial list coverage would otherwise look like an empty history", async () => {
  const f = client();
  f.decisions.mockResolvedValue({ enabled: false, rows: [], total: 0, counts: { ...counts, decided: 0, undoable: 0 },
    roundTrips: [], nextBefore: null, unreadableProjects: ["other-project"] });
  const list = await f.list(["--all"]);
  expect(list).toMatchObject({ isError: false, data: { unreadableProjects: ["other-project"] } });
  expect(list.text).toMatch(/unreadable/i);
  expect(list.text).toContain("other-project");
  expect(list.text).not.toContain("Jev has made no decisions");
  const path = await socket("partial", () => f.list(["--all"]));
  const json = await invoke(["--socket", path, "decisions", "list", "--all", "--json"]);
  expect(json.code).toBe(0);
  expect(JSON.parse(json.stdout)).toMatchObject({ total: 0, rows: [], unreadableProjects: ["other-project"] });
});

it("ships offline help, refuses a non-TTY without calling the worker, and prints exact list JSON", async () => {
  const calls = vi.fn(async () => client().list(["--all"]));
  const path = await socket("readonly", calls);
  const help = await invoke(["help"]);
  expect(help).toMatchObject({ code: 0, stdout: expect.stringContaining("decisions list") });
  expect(help.stdout).toContain("decisions undo");
  const denied = await invoke(["--socket", path, "decisions", "undo", "D1"]);
  expect(denied).toMatchObject({ code: 1, stderr: expect.stringContaining("interactive owner terminal") });
  expect(calls).not.toHaveBeenCalled();
  const result = await invoke(["--socket", path, "decisions", "list", "--all", "--json"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ enabled: false, rows, total: 3 });
});

it.each([
  ["success", false], ["pending", true], ["pending", false], ["blocked", true], ["blocked", false], ["dropped", true], ["unknown", true],
] as const)("uses the named owner challenge through a fake TTY: %s (json=%s)", async (outcome, json) => {
  const requestDecisionUndo = vi.fn(async (id: string) => id === "D1" ? { ok: true as const, action: "undoJevDecision" as const,
    requestId: "00000000-0000-4000-8000-000000000001", target: id, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    : { ok: false as const, code: "APPROVAL_SCOPE_MISMATCH" as const, error: "Decision not found." });
  const redeem = vi.fn(async () => outcome === "success" ? { ok: true as const, kind: "ok", message: "Decision undone." }
    : outcome === "pending" ? { pending: true as const, kind: "pending-not-reopened" as const, message: pending }
    : { ok: false as const, code: "APPROVAL_SCOPE_MISMATCH" as const, error: blocked,
      kind: "final", message: blocked, reason: "downstream-released" });
  const unexpected = () => Promise.reject(new Error("Unexpected owner action dispatch"));
  const dispatch = vi.fn(async (request: ShimRequest) => {
    if (outcome === "dropped" && request.command === "owner-action-redeem") return null;
    return await handleOwnerAction(request, { requestDecisionUndo, request: unexpected, redeem, refuseDirect: unexpected });
  });
  const path = await socket("primary", async request => (await dispatch(request)) ?? null);
  const fallback = vi.fn(() => ({ isError: true, text: "Unexpected fallback" }));
  const alternate = await socket("fallback", fallback);
  const id = outcome === "unknown" ? "missing" : "D1";
  const result = await invoke(["--socket", path, "decisions", "undo", id, ...(json ? ["--json"] : [])], { tty: true, alternate });
  expect(requestDecisionUndo).toHaveBeenCalledExactlyOnceWith(id);
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ command: "owner-action-request", input: { verb: "decisions", args: ["undo", id] } });
  expect(fallback).not.toHaveBeenCalled();
  if (outcome === "unknown") {
    expect(dispatch).toHaveBeenCalledOnce();
    expect(redeem).not.toHaveBeenCalled();
    expect(`${result.stderr}${result.stdout}`).toContain("Decision not found.");
  } else {
    const requests = dispatch.mock.calls.map(([request]) => request);
    expect(requests.map(request => request.command)).toEqual(["owner-action-request", "owner-action-redeem"]);
    expect(requests[1].input).toEqual({ requestId: "00000000-0000-4000-8000-000000000001", code });
    if (outcome === "dropped") expect(result).toMatchObject({ code: 3, stderr: expect.stringContaining("outcome is unknown") });
    else if (outcome === "success") expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining("Decision undone.") });
    else if (outcome === "pending") {
      expect(result.code).toBe(0);
      if (json) expect(JSON.parse(result.stdout)).toEqual({ pending: true, kind: "pending-not-reopened", message: pending });
      else expect(result.stdout).toContain(pending);
      expect(result.stdout).not.toContain("Decision undone.");
    } else {
      expect(result.code).toBe(1);
      if (json) expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, kind: "final", message: blocked });
      else expect(`${result.stderr}${result.stdout}`).toContain(blocked);
    }
  }
  expect(`${result.stderr}${result.stdout}`).not.toContain(code);
});
