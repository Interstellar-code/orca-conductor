// Orca's hooks: every agent Orca starts gets the `agent-team` command on its PATH; a launch the plugin started gets its
// real prompt and, for Claude, its standing instructions as an appended system prompt; and a new agent whose first
// prompt starts with `@team` becomes a team's lead, which is how a native "new session" turns into a team session.
import { posix, win32 } from "node:path";
import { cliModelArgs, FULL_ACCESS_ARGS, withFullAccess } from "../shared/agents";
import { isTeamMode, PLUGIN_MESSAGE_PREFIX, type TeamMode } from "../shared/modes";
import * as P from "../shared/prompt";
import { baseName, ENV, isWslPath } from "../shared/paths";
import { blankTeam, teamTitle, type Team } from "../shared/team";
import type { OrcaWorker } from "./adapter";
import type { LeadSession, Store, TeamSource } from "./store";
import { verifyStageBinding } from "./stage-runner";
import { AmbiguousPresetError, PresetStoreError, resolveNamedTeam, TeamDirectoryReadError } from "./teams";
import { isOrcaMail, ownerWords } from "./transcripts";

/** A word of a shell command: its value, and the text it was written as when it comes from the command as given. */
export interface ShellWord {
  value: string;
  source?: string;
}

/**
 * Splits a POSIX shell command into words (quotes and backslashes as a shell reads them), keeping each word's source
 * text: a launch command can be a compound one (Orca starts omp as `printenv … && test -f "$ORCA_OMP_FRESH_CONFIG" && omp
 * --config "$ORCA_OMP_FRESH_CONFIG" …`), whose operators, redirections and expansions must reach the shell as written.
 */
export function shellTokens(command: string): ShellWord[] {
  const words: ShellWord[] = [];
  let current = "";
  let start = -1;
  let quote: "'" | '"' | null = null;
  const end = (at: number) => {
    if (start >= 0) words.push({ value: current, source: command.slice(start, at) });
    current = "";
    start = -1;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && index + 1 < command.length && '"\\$`\n'.includes(command[index + 1]!)) current += command[++index];
      else current += char;
    } else if (/\s/.test(char)) {
      end(index);
    } else {
      if (start < 0) start = index;
      if (char === "'" || char === '"') quote = char;
      else if (char === "\\" && index + 1 < command.length) current += command[++index];
      else current += char;
    }
  }
  end(command.length);
  return words;
}

/** Splits a POSIX shell command into words (quotes and backslashes as a shell reads them). */
export function shellWords(command: string): string[] {
  return shellTokens(command).map((word) => word.value);
}

/** Quotes a word for a POSIX shell, as Orca does. */
export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export const LAUNCH_MARKER = /^\[conductor:(L[0-9A-F]{8})\]\n?/;
/** `@team [name] [mode]` on the first line of a new agent's first prompt. */
export const TEAM_DIRECTIVE = /^@team(?:[ \t]+([^\n]*))?(?:\n|$)/i;

export function parseDirective(prompt: string): { name: string; mode: TeamMode | null; request: string } | null {
  const match = prompt.match(TEAM_DIRECTIVE);
  if (!match) return null;
  const words = (match[1] ?? "").trim().split(/\s+/).filter(Boolean);
  const mode = words.length && isTeamMode(words.at(-1)!.toLowerCase()) ? (words.pop()!.toLowerCase() as TeamMode) : null;
  return { name: words.join(" "), mode, request: prompt.slice(match[0].length).trim() };
}

export interface HookDeps {
  orca: OrcaWorker;
  store: Store;
  pluginRoot: string;
  socket: string;
  nodeBin: string;
  settings(): Promise<{ directive: boolean; defaultTeam: string }>;
  notifyTeamProblem?(title: string, message: string): Promise<void>;
  /** The platform the worker and its agents run on; the worker's own unless a test sets it. */
  platform?: NodeJS.Platform;
}

/** A workspace id from a hook (`<projectId>::<path>`) as its parts. */
function workspaceParts(workspaceId: string | null): { projectId: string | null; path: string | null } {
  if (!workspaceId) return { projectId: null, path: null };
  const at = workspaceId.indexOf("::");
  return at < 0 ? { projectId: null, path: null } : { projectId: workspaceId.slice(0, at), path: workspaceId.slice(at + 2) };
}

/** The lead session a native `@team` start makes, or why it can't. */
export async function nativeLead(deps: HookDeps, input: { terminalId: string; workspaceId: string | null; path: string; agent: string; directive: { name: string; mode: TeamMode | null } }): Promise<{ session: LeadSession; note: string } | null> {
  const settings = await deps.settings();
  let found: { team: Team; source: TeamSource } | null;
  try {
    found = await resolveNamedTeam(deps.orca, input.path, input.directive.name, settings.defaultTeam);
  } catch (error) {
    if (error instanceof AmbiguousPresetError) await deps.notifyTeamProblem?.("Conductor: ambiguous preset", error.message);
    else if (error instanceof PresetStoreError) await deps.notifyTeamProblem?.("Conductor: unreadable preset store", error.message);
    else if (error instanceof TeamDirectoryReadError) await deps.notifyTeamProblem?.("Conductor: team not started", error.message);
    else throw error;
    return null;
  }
  let team: Team;
  let source: TeamSource;
  let note = "";
  if (found) {
    team = found.team;
    source = found.source;
  } else {
    // No team file or preset fits: a team of one candidate, the agent the user started.
    team = { ...blankTeam(input.directive.name || "ad hoc"), lead: { agent: input.agent, model: undefined, effort: undefined }, candidates: [{ name: input.agent, agent: input.agent, model: undefined, effort: undefined, notes: "" }] };
    source = { kind: "inline" };
    note = input.directive.name ? `No team or preset named "${input.directive.name}" was found; the lead works with one candidate, ${input.agent}.` : "No team was chosen (this project has no single team file and no default team); the lead works with one candidate.";
  }
  const override = input.directive.mode && input.directive.mode !== team.mode ? input.directive.mode : null;
  const parts = workspaceParts(input.workspaceId);
  const session: LeadSession = {
    terminalId: input.terminalId,
    workspaceId: input.workspaceId,
    path: input.path,
    projectId: parts.projectId,
    projectName: baseName(input.path),
    source,
    team,
    mode: override,
    locked: null,
    roles: [],
    brief: null,
    agentSessionId: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
  return { session, note };
}

/**
 * A launch environment with `bin` first on its PATH, under one path key: Orca keeps a hook's only path key over the
 * agent's own. On Windows `Path` and `PATH` are one variable, so the first spelling an earlier hook set is extended and
 * any other dropped.
 */
function withBinOnPath(env: Record<string, string>, bin: string, os: NodeJS.Platform): Record<string, string> {
  if (os !== "win32") return { ...env, PATH: `${bin}:${env.PATH ?? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}` };
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === "PATH");
  const key = keys[0] ?? "PATH";
  const rest = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== "PATH"));
  return { ...rest, [key]: `${bin};${env[key] ?? process.env.PATH ?? ""}` };
}

/** Agents already told to have no full-access flag; one log line each, not one per member. */
const warnedNoFullAccess = new Set<string>();

const sourceText = (session: LeadSession) => (session.source.kind === "file" ? session.source.file : session.source.kind === "preset" ? `the preset "${teamTitle(session.team)}"` : "the team chosen at start");

/** Rewrites an agent launch; returns the changed event, or null to leave it as it is. */
export async function onAgentLaunch(deps: HookDeps, event: { agent: string; workspaceId: string | null; terminalId?: string; command: string; env: Record<string, string> }): Promise<typeof event> {
  const os = deps.platform ?? process.platform;
  // A launch in WSL stays exactly as it is, as Orca's plugin guide asks: the desktop's paths and pipe mean nothing there.
  if (os === "win32" && isWslPath(workspaceParts(event.workspaceId).path)) return event;
  const bin = (os === "win32" ? win32 : posix).join(deps.pluginRoot, "bin");
  const env = { ...withBinOnPath(event.env, bin, os), [ENV.socket]: deps.socket, [ENV.bin]: bin, [ENV.node]: deps.nodeBin };
  let tokens: ShellWord[];
  try {
    tokens = shellTokens(event.command);
  } catch {
    return { ...event, env };
  }
  const words = tokens.map((token) => token.value);
  const promptIndex = words.findIndex((word, index) => index > 0 && (LAUNCH_MARKER.test(word) || TEAM_DIRECTIVE.test(word)));
  if (promptIndex < 0 || !event.terminalId) return { ...event, env };
  const word = words[promptIndex]!;
  let prompt = word;
  let systemPrompt = "";
  const marker = word.match(LAUNCH_MARKER);
  let cliArgs: string[] = [];
  let member = false;
  if (marker) {
    const pending = deps.store.launch(marker[1]!);
    const launch = pending?.factory ? pending : deps.store.takeLaunch(marker[1]!);
    if (pending?.factory) {
      if (!pending.lead || pending.kind !== "lead" || !await verifyStageBinding(deps.store.dir, pending.lead)
        || pending.lead.team.lead.agent !== event.agent || (event.workspaceId && pending.lead.workspaceId !== event.workspaceId)) {
        throw new Error("The worker-held factory launch binding could not be verified.");
      }
      const { terminalId } = event;
      const session = { ...pending.lead, terminalId, agentSessionId: null, createdAt: new Date().toISOString(), endedAt: null };
      await deps.store.updateIndex((index) => {
        if (!index.launches[pending.id]) throw new Error("The worker-held factory launch binding was already used.");
        index.leads[terminalId] = session;
        delete index.launches[pending.id];
      });
    }
    prompt = word.replace(LAUNCH_MARKER, "");
    // Orca passes most agents their model; for one whose CLI flags are known (pi), the model goes on its command line
    // here when a launch couldn't take it there.
    cliArgs = cliModelArgs(event.agent, launch?.model, launch?.effort) ?? [];
    member = launch?.kind === "member";
    if (launch) {
      systemPrompt = launch.systemPrompt;
      if (launch.kind === "member" && launch.member) {
        const { launchedFor, leadTerminalId } = launch.member;
        await deps.store.bindMemberLaunch({ terminalId: event.terminalId, ...launch.member, createdAt: new Date().toISOString() });
        if (launchedFor) {
          const run = deps.store.get(launchedFor.runId);
          if (run?.status !== "active" || run.stop || run.createdAt !== launchedFor.runCreatedAt
            || deps.store.lead(leadTerminalId)?.createdAt !== launchedFor.leadCreatedAt) {
            prompt = "This collaboration run is no longer active. Do not start any work.";
            systemPrompt = "";
            member = false;
          }
        }
      }
      // Preserve a preloaded brief's confirmation cutoff; it was set when the plan was imported.
      if (!launch.factory && launch.kind === "lead" && launch.lead) await deps.store.setLead({ terminalId: event.terminalId, ...launch.lead,
        workspaceId: launch.lead.workspaceId ?? event.workspaceId ?? null, agentSessionId: null, createdAt: new Date().toISOString(), endedAt: null });
      if (launch.kind === "planner" && launch.planner) await deps.store.setPlanner({ terminalId: event.terminalId, ...launch.planner, status: "planning", errors: [], startedAt: new Date().toISOString(), endedAt: null });
    }
  } else {
    const settings = await deps.settings();
    const directive = settings.directive ? parseDirective(word) : null;
    const parts = workspaceParts(event.workspaceId);
    if (directive && parts.path) {
      const made = await nativeLead(deps, { terminalId: event.terminalId, workspaceId: event.workspaceId, path: parts.path, agent: event.agent, directive });
      if (!made) return { ...event, env };
      await deps.store.setLead(made.session);
      prompt = P.leadStartPrompt(made.session.team, sourceText(made.session), directive.request) + (made.note ? `\n\n${PLUGIN_MESSAGE_PREFIX} ${made.note}` : "");
      systemPrompt = P.orchestratorPrompt(made.session.team, sourceText(made.session));
    }
  }
  // Orca can end the options with `--` before the prompt (Claude's agent view: `claude --plugin-dir <dir> -- <prompt>`).
  // Every flag goes before it: after it, Claude reads the flags as its prompt and starts without them.
  const dashes = words.indexOf("--", 1);
  const optionsEnd = dashes > 0 && dashes < promptIndex ? dashes : promptIndex;
  // Words the plugin adds or changes are quoted; every other word keeps the text it was written as.
  const added = (...values: string[]): ShellWord[] => values.map((value) => ({ value }));
  let next = [...tokens];
  next[promptIndex] = { value: prompt };
  next.splice(optionsEnd, 0, ...added(...cliArgs));
  let at = optionsEnd + cliArgs.length;
  // Before full access, which can take out Orca's Auto flags ahead of this spot and so move the `--`.
  if (systemPrompt && event.agent === "claude" && !next.some((token) => token.value === "--append-system-prompt")) {
    next.splice(optionsEnd, 0, ...added("--append-system-prompt", systemPrompt));
    at += 2;
  }
  // A member works for the lead unattended: it runs with full access, so delegated work never waits on a prompt.
  if (member) {
    // Without a known full-access flag the member runs on Orca's own permission mode and may stop on a prompt: say so
    // once per agent rather than leaving it silent.
    if (!FULL_ACCESS_ARGS[event.agent] && !warnedNoFullAccess.has(event.agent)) {
      warnedNoFullAccess.add(event.agent);
      deps.orca.log(`${PLUGIN_MESSAGE_PREFIX} ${event.agent} has no known full-access flag: its members may wait on a permission prompt.`);
    }
    next = withFullAccess(event.agent, next, at, { text: (token) => token.value, make: (value) => ({ value }) }).words;
  }
  return { ...event, env, command: next.map((token, index) => token.source ?? (index === 0 && /^[A-Za-z0-9._/-]+$/.test(token.value) ? token.value : shellQuote(token.value))).join(" ") };
}

/** Whether a prompt is the owner's own message: not the plugin's, not Orca mail and not a slash command of the agent. */
function ownerTyped(prompt: string): boolean {
  const words = ownerWords(prompt).trim();
  return words !== "" && !isOrcaMail(prompt) && !/^(?:\/|\[(?:conductor|ensemble|agent-team)\b)/.test(words);
}

/** A prompt to an agent that starts with `@team` (a native launch whose prompt came after start). */
export async function onAgentPrompt(deps: HookDeps, event: { agent: string | null; terminalId: string; prompt: string; inputKind: string }, lookup: (terminalId: string) => Promise<{ workspaceId: string | null; path: string } | null>): Promise<typeof event | null> {
  const lead = deps.store.lead(event.terminalId);
  // The owner answered in the lead's own terminal or chat.
  if (lead?.ownerQuestion && ownerTyped(event.prompt)) await deps.store.clearOwnerQuestion(lead.terminalId, lead.ownerQuestion.id);
  if (lead || deps.store.member(event.terminalId)) return null;
  const settings = await deps.settings();
  const directive = settings.directive ? parseDirective(event.prompt) : null;
  if (!directive) return null;
  const place = await lookup(event.terminalId);
  // An agent in WSL has no `agent-team` (its launch was left alone), so it can't lead a team.
  if (!place || ((deps.platform ?? process.platform) === "win32" && isWslPath(place.path))) return null;
  const made = await nativeLead(deps, { terminalId: event.terminalId, workspaceId: place.workspaceId, path: place.path, agent: event.agent ?? "claude", directive });
  if (!made) return null;
  await deps.store.setLead(made.session);
  // No system prompt here: the lead reads its standing instructions from `agent-team status`.
  return { ...event, prompt: P.leadStartPrompt(made.session.team, sourceText(made.session), directive.request) + (made.note ? `\n\n${PLUGIN_MESSAGE_PREFIX} ${made.note}` : "") };
}
