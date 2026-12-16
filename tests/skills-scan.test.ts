import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { skillStatus, stageSkillProblems } from "../src/shared/skills";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createSkillsScan } from "../src/worker/skills-scan";

vi.mock("node:child_process", { spy: true });

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};

const firstTime = Date.parse("2026-12-16T12:00:00.000Z");
const ageLimit = 30 * 60_000;
const token = "fixture-only-secret";
const url = "https://invalid.example/private";
const command = "private-command --do-not-print";
const inventory = {
  skills: [
    { id: "/private/skill-id", name: "review", description: token, providers: ["claude", "agent-skills"], sourceKind: "plugin", sourceLabel: "Tools" },
    { id: "second-id", name: "Review", description: url, providers: ["codex", "agent-skills"], sourceKind: "home", sourceLabel: "Codex" },
    { id: "third-id", name: "shared-only", description: command, providers: ["agent-skills"], sourceKind: "home", sourceLabel: "Shared" },
  ],
};
const malformedMcp = { servers: [{ name: "one-tool", agentsOff: null, command, url, env: { TOKEN: token } }] };
let root: string;
let file: string;
let clock: number;

beforeEach(async () => {
  clock = firstTime;
  root = await mkdtemp(join(tmpdir(), "conductor-skills-"));
  file = join(root, "skills-scan.json");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function setup() {
  const adapter = new OrcaAdapter(worker, "/fake/orca");
  const cli = vi.spyOn(adapter, "runCli").mockResolvedValue(inventory);
  return { adapter, cli, cache: createSkillsScan({ adapter, now: () => clock, file }) };
}

it("merges duplicate providers, saves only inventory labels, and restores the cache without a CLI call", async () => {
  const { adapter, cli, cache } = setup();
  expect(cache.snapshot()).toMatchObject({ scannedAt: null, scanning: false });
  const scan = await cache.scan();
  expect(cli).toHaveBeenCalledExactlyOnceWith(["skills", "installed"], 20_000);
  expect(scan.scannedAt).toBe(new Date(firstTime).toISOString());
  expect(scan.entries).toEqual([
    { name: "review", kind: "plugin-skill", source: "Tools", agents: ["claude", "codex"] },
    { name: "shared-only", kind: "skill", source: "Shared", agents: [] },
  ]);
  expect(skillStatus(scan, "claude", "review")).toBe("found");
  expect(skillStatus(scan, "claude", "shared-only")).toBe("unknown");
  for (const agent of ["gemini", "opencode", "omp"]) {
    expect(scan.agents[agent]).toEqual({ skills: "unsupported", mcp: "off" });
    expect(skillStatus(scan, agent, "review")).toBe("unknown");
  }
  const serialized = await readFile(file, "utf8");
  for (const privateField of [token, url, command, "/private/skill-id"]) expect(serialized).not.toContain(privateField);
  expect(JSON.parse(serialized)).toEqual(cache.snapshot());
  const restarted = createSkillsScan({ adapter, now: () => clock, file });
  expect(restarted.snapshot()).toEqual(scan);
  expect(await restarted.ensureFresh(ageLimit, 15_000)).toEqual(scan);
  expect(cli).toHaveBeenCalledTimes(1);
});

it.each([
  ["failed", "The Orca CLI call failed.", new Error(command)],
  ["timeout", "The Orca CLI call timed out.", Object.assign(new Error(command), { cliFailure: "timeout" })],
  ["unreadable", "The Orca CLI returned unreadable output.", Object.assign(new Error(token), { cliFailure: "unreadable" })],
] as const)("reports a fixed %s diagnostic and retains the last good rows and time", async (kind, text, error) => {
  const { adapter, cli, cache } = setup();
  const good = await cache.scan();
  clock += ageLimit + 1;
  cli.mockRejectedValue(error);
  const bad = await cache.ensureFresh(ageLimit, 15_000);
  expect(bad).toMatchObject({ cli: "ok", scannedAt: good.scannedAt, agents: { claude: { skills: "unreadable", skillsError: { kind, text } } } });
  expect(bad.entries).toEqual(good.entries);
  expect(skillStatus(bad, "claude", "review")).toBe("unknown");
  const raw = await readFile(file, "utf8");
  expect(raw).not.toContain(command);
  expect(raw).not.toContain(token);
  expect(createSkillsScan({ adapter, now: () => clock, file }).snapshot()).toEqual(bad);
});

it.each([
  { error: null, stdout: `broken output ${token}`, cli: "ok", kind: "unreadable" },
  { error: Object.assign(new Error(command), { killed: true, signal: "SIGTERM", code: null }), stdout: "", cli: "ok", kind: "timeout" },
  { error: Object.assign(new Error(command), { code: 1 }), stdout: token, cli: "ok", kind: "failed" },
  { error: Object.assign(new Error(command), { code: "ENOENT" }), stdout: "", cli: "missing", kind: "failed" },
])("classifies transport output as $cli/$kind without exposing subprocess output", async ({ error, stdout, cli, kind }) => {
  const adapter = new OrcaAdapter(worker, "/fake/orca");
  const subprocess = vi.mocked(execFile).mockImplementationOnce((...args) => {
    const callback = args.at(-1) as (error: ExecFileException | null, stdout: string, stderr: string) => void;
    callback(error as ExecFileException | null, stdout, command);
    return {} as ChildProcess;
  });
  const result = await createSkillsScan({ adapter, now: () => clock, file }).scan();
  expect(subprocess.mock.lastCall?.[1]).toEqual(expect.arrayContaining(["skills", "installed", "--json"]));
  expect(subprocess.mock.lastCall?.[2]).toMatchObject({ timeout: 20_000 });
  expect(result).toMatchObject({ cli, agents: { claude: { skills: "unreadable", skillsError: { kind } } } });
  for (const privateField of [token, command]) {
    expect(JSON.stringify(result)).not.toContain(privateField);
    expect(await readFile(file, "utf8")).not.toContain(privateField);
  }
});

it("distinguishes a missing CLI from unreadable output and does not treat either as an empty inventory", async () => {
  const { adapter, cli, cache } = setup();
  const path = vi.spyOn(adapter, "cliPath", "get").mockReturnValue(null);
  cli.mockRejectedValueOnce(new Error(command));
  const missing = await cache.scan();
  expect(missing.cli).toBe("missing");
  expect(skillStatus(missing, "claude", "review")).toBe("unknown");
  path.mockRestore();

  cli.mockResolvedValueOnce({ skills: [{ name: token, providers: "claude" }] });
  const malformed = await cache.scan();
  expect(malformed).toMatchObject({ cli: "ok", agents: { claude: { skills: "unreadable", skillsError: { kind: "unreadable" } } } });
  expect(skillStatus(malformed, "claude", "review")).toBe("unknown");
  expect(JSON.stringify(malformed)).not.toContain(token);
  expect(await readFile(file, "utf8")).not.toContain(token);

  cli.mockResolvedValueOnce({ skills: [] });
  const empty = await cache.scan();
  expect(empty).toMatchObject({ cli: "ok", entries: [] });
  expect(skillStatus(empty, "claude", "review")).toBe("missing");
});

it.each([[], ["new-provider"]].map((providers) => ({ providers })))("does not trust absence when a skill reports providers $providers", async ({ providers }) => {
  const { cli, cache } = setup();
  const good = await cache.scan();
  cli.mockResolvedValueOnce({ skills: [{ ...inventory.skills[0], providers }] });
  const result = await cache.scan();
  expect(result.entries).toEqual(good.entries);
  expect(result.agents.claude).toMatchObject({ skills: "unreadable", skillsError: { kind: "unreadable" } });
  expect(stageSkillProblems(result, { title: "Build", skills: ["other-skill"] }, {
    name: "Builders", lead: { agent: "claude", effort: undefined, model: undefined }, roles: [],
  })).toEqual({ stop: null, warnings: ["could not check Claude"] });
});

it("uses one in-flight promise and lets a stage use the old rows after its 15-second budget", async () => {
  const { cli, cache } = setup();
  const original = await cache.scan();
  clock += ageLimit + 1;
  vi.useFakeTimers();
  let finish!: (listing: typeof inventory) => void;
  cli.mockReturnValueOnce(new Promise<typeof inventory>((resolve) => { finish = resolve; }));
  const withinBudget = cache.ensureFresh(ageLimit, 15_000);
  const first = cache.scan({ force: true });
  expect(cache.scan({ force: true })).toBe(first);
  expect(cli).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await withinBudget).toEqual({ ...original, scanning: true });
  finish({ skills: [] });
  expect(await first).toMatchObject({ scannedAt: new Date(clock).toISOString(), scanning: false, entries: [] });
});

it("does not run MCP while off or leak obsolete MCP rows into the snapshot or rewritten cache", async () => {
  const { adapter, cli, cache } = setup();
  cli.mockImplementation(async <T,>(args: string[]) => (args[0] === "mcp" ? malformedMcp : inventory) as T);
  const good = await cache.scan();
  await writeFile(file, JSON.stringify({
    ...good, entries: [...good.entries, { ...malformedMcp.servers[0], kind: "mcp", source: "Orca", agents: ["claude"] }],
  }));
  const restarted = createSkillsScan({ adapter, now: () => clock, file });
  expect(restarted.snapshot()).toEqual(good);
  await restarted.scan();
  expect(cli.mock.calls).toEqual([[["skills", "installed"], 20_000], [["skills", "installed"], 20_000]]);
  const raw = await readFile(file, "utf8");
  for (const privateField of [token, url, command, "one-tool"]) expect(raw).not.toContain(privateField);
});

it("does not follow a linked cache and rejects a rescan whose cache cannot be saved", async () => {
  const target = join(root, "unchanged.txt");
  await writeFile(target, token);
  await symlink(target, file);
  const { cache } = setup();
  expect(cache.snapshot().scannedAt).toBeNull();
  await expect(cache.scan()).rejects.toThrow("Could not save the skills scan cache.");
  expect(cache.snapshot()).toMatchObject({ scanning: false, scannedAt: new Date(firstTime).toISOString() });
  expect(await readFile(target, "utf8")).toBe(token);
});
