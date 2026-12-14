// A chat Orca runs in a tool process several chats share (antigravity's `agy acp`, Hermes) carries no caller identity,
// only a token Orca's CLI trades for it (issue #13): agent-team asks `orca status` in its shell which chat it is, says
// what to do when Orca can't tell, and the plugin runs these agents in terminals.
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callerFromStatus, sharedCallerProblem, sharedToolCaller, surfaceOf } from "../src/shared/agents";
import { socketPath } from "../src/shared/paths";
import { privateSocketFolder } from "../src/worker/listen";

describe("a chat in a shared tool process", () => {
  it("is known by its provider or token, unless the shell names its caller itself", () => {
    expect(sharedToolCaller({ ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity" })).toEqual({ provider: "antigravity" });
    expect(sharedToolCaller({ ORCA_AGENT_SESSION_TOOL_TOKEN: "tok" })).toEqual({ provider: null });
    expect(sharedToolCaller({ ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity", ORCA_TERMINAL_HANDLE: "term_x" })).toBeNull();
    expect(sharedToolCaller({ ORCA_SHARED_TOOL_PROCESS_PROVIDER: " ", ORCA_AGENT_SESSION_ID: "s1" })).toBeNull();
    expect(sharedToolCaller({})).toBeNull();
  });

  it("is the chat `orca status` resolved, and none it refused or that ended", () => {
    expect(callerFromStatus({ caller: { orcaSessionId: "agy_1", live: true } })).toBe("structured-agent-session-agy_1");
    expect(callerFromStatus({ caller: { live: false, refusal: { code: "x", message: "no" } } })).toBeNull();
    expect(callerFromStatus({ caller: { orcaSessionId: "agy_1", live: false } })).toBeNull();
    expect(callerFromStatus({ app: { running: true } })).toBeNull();
    expect(callerFromStatus(null)).toBeNull();
  });

  it("says what to do when Orca can't tell which chat it is", () => {
    const text = sharedCallerProblem("antigravity", "Orca could not confirm\nwhich chat ran this command");
    expect(text).toContain("ORCA_SHARED_TOOL_PROCESS_PROVIDER=antigravity");
    expect(text).toContain("(Orca could not confirm which chat ran this command)");
    expect(text).toContain("Orca could not tell which chat ran agent-team");
    expect(text).toContain("Start antigravity in a terminal, not a chat");
    expect(text).toContain('"surface": "terminal"');
    expect(sharedCallerProblem(null)).toContain("ORCA_AGENT_SESSION_TOOL_TOKEN");
  });

  it("runs antigravity and hermes in a terminal, even when a team asks for a chat", () => {
    expect(surfaceOf({ agent: "antigravity", surface: "chat" })).toBe("terminal");
    expect(surfaceOf({ agent: " hermes ", surface: "chat" })).toBe("terminal");
    expect(surfaceOf({ agent: "antigravity" })).toBe("terminal");
    expect(surfaceOf({ agent: "claude", surface: "chat" })).toBe("chat");
  });
});

const uid = process.getuid?.();

describe.skipIf(uid === undefined)("agent-team in a shared tool process", () => {
  let base: string;
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "oe-shared-")));
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** The plugin's socket: records each request and answers it. */
  const serve = (path: string, seen: unknown[]): Promise<Server> =>
    new Promise((resolve) => {
      const server = createServer((socket) => {
        socket.setEncoding("utf8");
        let buffer = "";
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          const end = buffer.indexOf("\n");
          if (end >= 0) {
            seen.push(JSON.parse(buffer.slice(0, end)));
            socket.end('{"text":"ok","isError":false}\n');
          }
        });
      });
      server.listen(path, () => resolve(server));
    });

  /** A stand-in for Orca's CLI: writes down its arguments and prints the answer given. */
  const fakeOrca = (answer: string, code: number): string => {
    const file = join(base, "orca");
    writeFileSync(file, `#!${process.execPath}\nrequire("fs").appendFileSync(${JSON.stringify(join(base, "orca.log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.stdout.write(${JSON.stringify(answer)});\nprocess.exit(${code});\n`);
    chmodSync(file, 0o755);
    return file;
  };

  const setup = async () => {
    const root = join(base, "plugin");
    const home = join(base, "home");
    mkdirSync(home);
    const file = join(root, "dist", "agent-team.cjs");
    await build({ entryPoints: [join(__dirname, "..", "src", "cli", "agent-team.ts")], bundle: true, platform: "node", format: "cjs", outfile: file, logLevel: "silent" });
    const sock = socketPath(root, process.platform, home);
    expect(privateSocketFolder(sock, uid, home)).toBeNull();
    const run = (args: string[], env: Record<string, string>) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) =>
        execFile(process.execPath, [file, ...args], { env: { PATH: process.env.PATH ?? "", HOME: home, AGENT_TEAM_SOCKET: sock, ...env } }, (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: String(stdout), err: String(stderr) })),
      );
    return { run, sock };
  };

  it("sends the chat `orca status` resolved as the caller", async () => {
    const { run, sock } = await setup();
    const orca = fakeOrca(JSON.stringify({ id: "local-status", ok: true, result: { app: { running: true }, caller: { orcaSessionId: "agy_42", live: true } } }), 0);
    const seen: unknown[] = [];
    const server = await serve(sock, seen);
    try {
      const result = await run(["status", "{}"], { ORCA_CLI_COMMAND: orca, ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity", ANTIGRAVITY_CONVERSATION_ID: "conv1" });
      expect(result).toMatchObject({ code: 0, out: "ok\n" });
    } finally {
      server.close();
    }
    expect(seen).toEqual([expect.objectContaining({ command: "status", terminalId: "structured-agent-session-agy_42" })]);
    expect(readFileSync(join(base, "orca.log"), "utf8").trim()).toBe(JSON.stringify(["status", "--json"]));
  }, 60_000);

  it("sends nothing and says what to do when Orca can't tell which chat it is", async () => {
    const { run, sock } = await setup();
    const orca = fakeOrca(JSON.stringify({ id: "x", ok: false, error: { code: "session_tool_caller_ended", message: "This command's chat process has ended in Orca" } }), 1);
    const seen: unknown[] = [];
    const server = await serve(sock, seen);
    try {
      const result = await run(["status", "{}"], { ORCA_CLI_COMMAND: orca, ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity" });
      expect(result.code).toBe(1);
      expect(result.err).toContain("ORCA_SHARED_TOOL_PROCESS_PROVIDER=antigravity");
      expect(result.err).toContain("chat process has ended in Orca");
      expect(result.err).toContain('"surface": "terminal"');
    } finally {
      server.close();
    }
    expect(seen).toEqual([]);
  }, 60_000);

  it("answers general help locally even for an ended caller, but keeps topic help and check-team behavior", async () => {
    const { run, sock } = await setup();
    const orca = fakeOrca(JSON.stringify({ id: "x", ok: false, error: { code: "session_tool_caller_ended", message: "ended" } }), 1);
    const seen: unknown[] = [];
    const server = await serve(sock, seen);
    try {
      const env = { ORCA_CLI_COMMAND: orca, ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity" };
      const help = await run(["help"], env);
      expect(help).toMatchObject({ code: 0, out: expect.stringContaining("Lead commands:"), err: "" });
      expect(() => readFileSync(join(base, "orca.log"), "utf8")).toThrow();
      expect(seen).toEqual([]);
      const topic = await run(["help", "brief"], env);
      expect(topic.code).toBe(1);
      expect(topic.err).toContain("Orca could not tell which chat ran agent-team");
      expect(seen).toEqual([]);
      const check = await run(["check-team", "{}"], env);
      expect(check).toMatchObject({ code: 0, out: "ok\n" });
    } finally {
      server.close();
    }
    expect(seen).toEqual([expect.objectContaining({ command: "check-team", terminalId: expect.any(String) })]);
  }, 60_000);

  it("never asks Orca when the shell names its caller itself", async () => {
    const { run, sock } = await setup();
    const orca = fakeOrca("{}", 1);
    const seen: unknown[] = [];
    const server = await serve(sock, seen);
    try {
      const result = await run(["status", "{}"], { ORCA_CLI_COMMAND: orca, ORCA_SHARED_TOOL_PROCESS_PROVIDER: "antigravity", ORCA_TERMINAL_HANDLE: "term_x" });
      expect(result).toMatchObject({ code: 0, out: "ok\n" });
    } finally {
      server.close();
    }
    expect(seen).toEqual([expect.objectContaining({ terminalId: "term_x" })]);
    expect(() => readFileSync(join(base, "orca.log"), "utf8")).toThrow();
  }, 60_000);
});
