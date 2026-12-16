import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { conductorStateRoot, validateFactoryPaths, validateStateFile } from "../shared/paths";
import { skillNameKey, type AgentSkillsScan, type SkillEntry, type SkillReadErrorKind, type SkillsScan } from "../shared/skills";
import { KNOWN_AGENTS } from "../shared/team";
import type { OrcaAdapter } from "./adapter";

// Until S2 C3 verifies additional mappings, only explicit agent providers prove availability.
const providerAgents = { claude: "claude", codex: "codex", "agent-skills": null } as const;
const MCP_SCAN_ENABLED = true;
const mcpAgents = ["claude", "codex", "opencode", "copilot", "pi", "amp", "grok", "cursor", "droid", "antigravity"] as const;
const scanAgentIds = [...new Set([...KNOWN_AGENTS, ...mcpAgents])];
const MAX_AGE_MS = 30 * 60_000;

const name = z.string().trim().min(1);
const installedSkills = z.object({ skills: z.array(z.object({
  name,
  providers: z.array(z.enum(Object.keys(providerAgents) as (keyof typeof providerAgents)[])).min(1),
  sourceKind: z.enum(["home", "plugin", "bundled"]),
  sourceLabel: name,
})) });
// Orca lists its registrations only. Never copy configuration fields from a server.
const installedMcp = z.object({ servers: z.array(z.object({ name, agentsOff: z.array(z.string()) })) });

const diagnosticText: Record<SkillReadErrorKind, string> = {
  failed: "The Orca CLI call failed.",
  timeout: "The Orca CLI call timed out.",
  unreadable: "The Orca CLI returned unreadable output.",
};
const skillError = z.object({ kind: z.enum(["failed", "timeout", "unreadable"]) })
  .transform(({ kind }) => ({ kind, text: diagnosticText[kind] }));
const persistedScan = z.object({
  scannedAt: z.iso.datetime(),
  cli: z.enum(["ok", "missing"]),
  agents: z.record(z.string(), z.object({
    skills: z.enum(["ok", "unreadable", "unsupported"]),
    mcp: z.enum(["ok", "unreadable", "unsupported", "off"]),
    skillsError: skillError.optional(),
    mcpError: skillError.optional(),
  })),
  entries: z.array(z.object({
    name,
    kind: z.enum(["skill", "plugin-skill", "mcp"]),
    source: name,
    agents: z.array(z.enum(scanAgentIds)),
  })),
  sharedSkillNames: z.array(name),
});

type ReadStatus = "ok" | "unsupported" | SkillReadErrorKind;

function scanAgents(skills: ReadStatus, mcp: ReadStatus | "off"): SkillsScan["agents"] {
  return Object.fromEntries(scanAgentIds.map((agent) => {
    const status: AgentSkillsScan = { skills: "unsupported", mcp: mcp === "off" ? "off" : "unsupported" };
    if (Object.hasOwn(providerAgents, agent) && skills !== "unsupported") {
      status.skills = skills === "ok" ? "ok" : "unreadable";
      if (skills !== "ok") status.skillsError = { kind: skills, text: diagnosticText[skills] };
    }
    if (mcp !== "off" && mcp !== "unsupported" && mcpAgents.some((id) => id === agent)) {
      status.mcp = mcp === "ok" ? "ok" : "unreadable";
      if (mcp !== "ok") status.mcpError = { kind: mcp, text: diagnosticText[mcp] };
    }
    return [agent, status];
  }));
}

type Inventory<T> = { ok: true; data: T } | { ok: false; kind: SkillReadErrorKind; cliMissing: boolean };
async function readInventory<T>(read: () => Promise<unknown>, schema: z.ZodType<T>): Promise<Inventory<T>> {
  try {
    const parsed = schema.safeParse(await read());
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, kind: "unreadable", cliMissing: false };
  } catch (error) {
    const failure = error as { code?: string; cliFailure?: string } | null;
    const diagnostic = failure?.cliFailure;
    return { ok: false, kind: diagnostic === "timeout" || diagnostic === "unreadable" ? diagnostic : "failed", cliMissing: failure?.code === "ENOENT" };
  }
}

function readCache(file: string, mcpEnabled: boolean): SkillsScan | null {
  try {
    if (!validateFactoryPaths(undefined, dirname(file)) || !validateStateFile(file)) return null;
    const parsed = persistedScan.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return null;
    const scan = parsed.data;
    if (!mcpEnabled) {
      scan.entries = scan.entries.filter(({ kind }) => kind !== "mcp");
      for (const agent of Object.values(scan.agents)) {
        agent.mcp = "off";
        delete agent.mcpError;
      }
    }
    return { ...scan, scanning: false };
  } catch {
    return null;
  }
}

function projectSkills(skills: z.infer<typeof installedSkills>["skills"]): Pick<SkillsScan, "entries" | "sharedSkillNames"> {
  const entries = new Map<string, SkillEntry>();
  const sharedSkillNames = new Set<string>();
  for (const row of skills) {
    const key = skillNameKey(row.name);
    let entry = entries.get(key);
    if (!entry) {
      entry = { name: row.name, kind: row.sourceKind === "plugin" ? "plugin-skill" : "skill", source: row.sourceLabel, agents: [] };
      entries.set(key, entry);
    }
    for (const provider of row.providers) {
      if (provider === "agent-skills") sharedSkillNames.add(key);
      const agent = providerAgents[provider];
      if (agent && !entry.agents.includes(agent)) entry.agents.push(agent);
    }
  }
  return { entries: [...entries.values()], sharedSkillNames: [...sharedSkillNames] };
}

function saveCache(path: string, scan: SkillsScan): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  validateFactoryPaths(undefined, dir);
  validateStateFile(path);
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(scan));
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* Preserve the original write or rename failure. */ }
    throw error;
  }
}

type ScanOptions = {
  adapter: Pick<OrcaAdapter, "skillsInstalled" | "mcpServers" | "cliPath">;
  now?: () => number;
  file?: string;
  mcpEnabled?: boolean;
};

export function createSkillsScan({ adapter, now = Date.now, file, mcpEnabled = MCP_SCAN_ENABLED }: ScanOptions) {
  const cachePath = () => file ?? join(conductorStateRoot(), "skills-scan.json");
  let current: SkillsScan = {
    scannedAt: null, scanning: false, cli: adapter.cliPath ? "ok" : "missing",
    agents: scanAgents("unsupported", mcpEnabled ? "unsupported" : "off"), entries: [], sharedSkillNames: [],
  };
  try {
    current = readCache(cachePath(), mcpEnabled) ?? current;
  } catch {
    // An unavailable state directory does not prevent an in-memory scan.
  }
  if (!adapter.cliPath) current = { ...current, cli: "missing" };
  let inFlight: Promise<SkillsScan> | null = null;
  let stopped = false;
  const stoppedError = new Error("The skills scan was stopped.");

  async function collect(previous: SkillsScan): Promise<SkillsScan> {
    const [skills, mcp] = await Promise.all([
      readInventory(() => adapter.skillsInstalled(), installedSkills),
      mcpEnabled ? readInventory(() => adapter.mcpServers(), installedMcp) : null,
    ]);
    const result = skills.ok ? projectSkills(skills.data.skills) : {
      entries: previous.entries.filter(({ kind }) => kind !== "mcp"),
      sharedSkillNames: previous.sharedSkillNames,
    };
    if (mcp?.ok) {
      for (const { name, agentsOff } of mcp.data.servers) {
        result.entries.push({ name, kind: "mcp", source: "Orca", agents: mcpAgents.filter((agent) => !agentsOff.includes(agent)) });
      }
    } else if (mcp) {
      for (const entry of previous.entries) if (entry.kind === "mcp") result.entries.push(entry);
    }
    const missing = !adapter.cliPath || (!skills.ok && !mcp?.ok && (skills.cliMissing || mcp?.cliMissing));
    return {
      ...result,
      scannedAt: (skills.ok && (!mcp || mcp.ok) ? null : previous.scannedAt) ?? new Date(now()).toISOString(),
      scanning: false,
      cli: missing ? "missing" : "ok",
      agents: scanAgents(skills.ok ? "ok" : skills.kind, mcp ? (mcp.ok ? "ok" : mcp.kind) : "off"),
    };
  }

  function fresh(maxAgeMs: number): boolean {
    return current.scannedAt !== null && now() - Date.parse(current.scannedAt) <= maxAgeMs;
  }

  function scan({ force = true }: { force?: boolean } = {}): Promise<SkillsScan> {
    if (stopped) return Promise.reject(stoppedError);
    if (inFlight) return inFlight;
    if (!force && fresh(MAX_AGE_MS)) return Promise.resolve(current);
    const previous = current;
    current = { ...current, scanning: true };
    inFlight = collect(previous).then((result) => {
      if (stopped) throw stoppedError;
      try {
        // Shutdown is synchronous: do not yield between checking stopped and committing the cache.
        saveCache(cachePath(), result);
      } catch {
        throw new Error("Could not save the skills scan cache.");
      } finally {
        current = result;
      }
      return result;
    }).finally(() => {
      if (current.scanning) current = previous;
      inFlight = null;
    });
    return inFlight;
  }

  async function ensureFresh(maxAgeMs: number, budgetMs: number): Promise<SkillsScan> {
    if (fresh(maxAgeMs)) return current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        scan().catch(() => current),
        new Promise<SkillsScan>((resolve) => { timer = setTimeout(() => resolve(current), budgetMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { snapshot: () => current, scan, ensureFresh, stop: () => { stopped = true; } };
}
