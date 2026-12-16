import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { conductorStateRoot, validateFactoryPaths, validateStateFile } from "../shared/paths";
import { skillNameKey, type AgentSkillsScan, type SkillEntry, type SkillReadErrorKind, type SkillsScan } from "../shared/skills";
import { KNOWN_AGENTS } from "../shared/team";
import type { OrcaAdapter } from "./adapter";
import { writeAtomic } from "./atomic-write";

// Until S2 C3 verifies additional mappings, only explicit agent providers prove availability.
const providerAgents = { claude: "claude", codex: "codex", "agent-skills": null } as const;
const MCP_SCAN_ENABLED = false;
const MAX_AGE_MS = 30 * 60_000;

const name = z.string().trim().min(1);
const installedSkills = z.object({ skills: z.array(z.object({
  name,
  providers: z.array(z.enum(Object.keys(providerAgents) as (keyof typeof providerAgents)[])).min(1),
  sourceKind: z.enum(["home", "plugin", "bundled"]),
  sourceLabel: name,
})) });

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
    agents: z.array(z.enum(KNOWN_AGENTS)),
  })),
  sharedSkillNames: z.array(name),
});

function skillAgents(result: "ok" | "unsupported" | SkillReadErrorKind): SkillsScan["agents"] {
  const status: AgentSkillsScan = result === "ok" || result === "unsupported"
    ? { skills: result, mcp: "off" }
    : { skills: "unreadable", skillsError: { kind: result, text: diagnosticText[result] }, mcp: "off" };
  return Object.fromEntries(KNOWN_AGENTS.map((agent) => [
    agent, Object.hasOwn(providerAgents, agent) ? status : { skills: "unsupported", mcp: "off" },
  ]));
}

function readCache(file: string): SkillsScan | null {
  try {
    if (!validateFactoryPaths(undefined, dirname(file)) || !validateStateFile(file)) return null;
    const parsed = persistedScan.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return null;
    const scan = parsed.data;
    if (!MCP_SCAN_ENABLED) {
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

type ScanOptions = {
  adapter: Pick<OrcaAdapter, "skillsInstalled" | "mcpServers" | "cliPath">;
  now?: () => number;
  file?: string;
};

export function createSkillsScan({ adapter, now = Date.now, file }: ScanOptions) {
  const cachePath = () => file ?? join(conductorStateRoot(), "skills-scan.json");
  let current: SkillsScan = {
    scannedAt: null, scanning: false, cli: adapter.cliPath ? "ok" : "missing", agents: skillAgents("unsupported"), entries: [], sharedSkillNames: [],
  };
  try {
    current = readCache(cachePath()) ?? current;
  } catch {
    // An unavailable state directory does not prevent an in-memory scan.
  }
  if (!adapter.cliPath) current = { ...current, cli: "missing" };
  let inFlight: Promise<SkillsScan> | null = null;

  function fail(previous: SkillsScan, error: SkillReadErrorKind, cli: SkillsScan["cli"]): SkillsScan {
    return { ...previous, scannedAt: previous.scannedAt ?? new Date(now()).toISOString(), cli, agents: skillAgents(error), scanning: false };
  }

  async function collect(previous: SkillsScan): Promise<SkillsScan> {
    let listing: unknown;
    try {
      listing = await adapter.skillsInstalled();
    } catch (error) {
      const failure = error as { code?: string; cliFailure?: string } | null;
      const missing = !adapter.cliPath || failure?.code === "ENOENT";
      const diagnostic = failure?.cliFailure;
      return fail(previous, diagnostic === "timeout" || diagnostic === "unreadable" ? diagnostic : "failed", missing ? "missing" : "ok");
    }
    const parsed = installedSkills.safeParse(listing);
    if (!parsed.success) return fail(previous, "unreadable", "ok");
    return { ...projectSkills(parsed.data.skills), scannedAt: new Date(now()).toISOString(), scanning: false, cli: "ok", agents: skillAgents("ok") };
  }

  function fresh(maxAgeMs: number): boolean {
    return current.scannedAt !== null && now() - Date.parse(current.scannedAt) <= maxAgeMs;
  }

  function scan({ force = true }: { force?: boolean } = {}): Promise<SkillsScan> {
    if (inFlight) return inFlight;
    if (!force && fresh(MAX_AGE_MS)) return Promise.resolve(current);
    const previous = current;
    current = { ...current, scanning: true };
    inFlight = collect(previous).then(async (result) => {
      try {
        const path = cachePath();
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        validateFactoryPaths(undefined, dirname(path));
        validateStateFile(path);
        await writeAtomic(path, JSON.stringify(result));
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

  return { snapshot: () => current, scan, ensureFresh };
}
