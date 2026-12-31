// What an agent last said, and what the user typed: from Claude's session transcript when there is one, from the
// conversation Orca keeps for a chat, else from the agent's terminal screen.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../shared/collab";
import { LAUNCH_PROMPT_END } from "../shared/prompt";

/** Claude's project folder for a working directory: every non-alphanumeric character becomes "-". */
function claudeProjectDirs(cwd: string): string[] {
  const base = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const variants = new Set([cwd, cwd.replace(/^\/private\//, "/"), cwd.startsWith("/tmp/") ? `/private${cwd}` : cwd]);
  return [...variants].map((dir) => join(base, "projects", dir.replace(/[^A-Za-z0-9]/g, "-")));
}

interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
  at: number;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part === "object" && (part as { type?: string }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "")).join("\n").trim();
}

/**
 * The user and assistant text messages of a Claude session, oldest first; null when the transcript is not found. With
 * `queued`, also what a person typed while the agent worked: Claude may keep that only as a queued prompt, and user
 * entries it marks as coming from anyone else are left out.
 */
export async function claudeTranscript(cwd: string, sessionId: string | null | undefined, queued = false): Promise<TranscriptMessage[] | null> {
  if (!sessionId) return null;
  for (const dir of claudeProjectDirs(cwd)) {
    let raw: string;
    try {
      raw = await readFile(join(dir, `${sessionId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    const messages: TranscriptMessage[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { type?: string; message?: { role?: string; content?: unknown }; timestamp?: string; isMeta?: boolean; origin?: { kind?: string } | null;
          attachment?: { type?: string; commandMode?: string; prompt?: unknown; isMeta?: boolean; origin?: { kind?: string } | null } };
        if (queued && entry.type === "attachment") {
          const { attachment } = entry;
          const text = attachment?.type === "queued_command" && attachment.commandMode === "prompt" && attachment.origin?.kind === "human" && !attachment.isMeta ? textOf(attachment.prompt) : "";
          if (text) messages.push({ role: "user", text, at: entry.timestamp ? Date.parse(entry.timestamp) : 0 });
          continue;
        }
        if (queued && entry.type === "user" && entry.origin?.kind && entry.origin.kind !== "human") continue;
        if ((entry.type !== "user" && entry.type !== "assistant") || entry.isMeta) continue;
        const text = textOf(entry.message?.content);
        if (!text) continue;
        messages.push({ role: entry.type, text, at: entry.timestamp ? Date.parse(entry.timestamp) : 0 });
      } catch {
        // A partial last line while Claude writes.
      }
    }
    return messages;
  }
  return null;
}

/** Where a Claude session's turn stands: ended (its last assistant message ended the turn) and what it said last. */
export async function claudeTurn(cwd: string, sessionId: string | null | undefined): Promise<{ found: boolean; ended: boolean; endedAt: number; text: string }> {
  if (!sessionId) return { found: false, ended: false, endedAt: 0, text: "" };
  for (const dir of claudeProjectDirs(cwd)) {
    let raw: string;
    try {
      raw = await readFile(join(dir, `${sessionId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    let last: { at: number; stop: string | null } | null = null;
    let text = "";
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as { type?: string; message?: { content?: unknown; stop_reason?: string | null }; timestamp?: string; isMeta?: boolean };
        if (entry.type === "user" && !entry.isMeta && textOf(entry.message?.content)) text = "";
        if (entry.type !== "assistant") continue;
        last = { at: entry.timestamp ? Date.parse(entry.timestamp) : 0, stop: entry.message?.stop_reason ?? null };
        const said = textOf(entry.message?.content);
        if (said) text = said;
      } catch {
        // A partial last line while Claude writes.
      }
    }
    return { found: true, ended: last?.stop === "end_turn", endedAt: last?.at ?? 0, text };
  }
  return { found: false, ended: false, endedAt: 0, text: "" };
}

const CHROME = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║]*$/;

/** The text of an agent's last reply on its terminal screen: what follows the last ⏺ marker, without the TUI chrome. */
export function lastReplyFromScreen(lines: readonly string[]): string {
  const cleaned = lines.filter((line) => !CHROME.test(line));
  let start = -1;
  for (let index = cleaned.length - 1; index >= 0; index -= 1) {
    if (/^\s*[⏺●•]\s/.test(cleaned[index]!)) {
      start = index;
      // Keep going up while earlier lines belong to the same reply block.
      while (start > 0 && /^\s*[⏺●•]\s/.test(cleaned[start - 1]!)) start -= 1;
      break;
    }
  }
  const tail = start >= 0 ? cleaned.slice(start) : cleaned.slice(-40);
  const end = tail.findIndex((line, index) => index > 0 && /^\s*(❯|›|>)\s/.test(line));
  return (end > 0 ? tail.slice(0, end) : tail)
    .filter((line) => !/^\s*(✻|⏵⏵|\? for shortcuts|esc to interrupt)/.test(line))
    .map((line) => line.replace(/^\s*[⏺●•]\s?/, ""))
    .join("\n")
    .trim();
}

const PROMPT_LINE = /^\s*(?:❯|›)\s/;
const squeeze = (text: string) => text.toLowerCase().replace(/\s+/g, "");

/**
 * What the user typed after the lead showed the brief, for a terminal agent whose replies carry no ⏺ ● • marker (OMP,
 * other TUIs). The launch prompt holds the whole brief as typed input over several paragraphs: it is found by its
 * closing words and skipped. After it, the brief counts as shown at the LAST place agent output (not a typed prompt
 * line) holds the start of its goal; only owner typing below that place counts. Whitespace is ignored so terminal
 * wrapping doesn't hide the goal. Nothing when the required launch prompt, the goal or any agent output isn't found.
 * A caller with a separately verified screen anchor can omit the launch prompt requirement.
 */
export function typedAfterBriefShown(lines: readonly string[], goal: string, requireLaunch = true): ChatMessage[] {
  const needle = squeeze(goal).slice(0, 40);
  if (needle.length < 8) return [];
  const marker = squeeze(LAUNCH_PROMPT_END);
  let all = "";
  const ends: number[] = [];
  lines.forEach((line, index) => {
    if (!CHROME.test(line)) all += squeeze(line);
    ends[index] = all.length;
  });
  const at = requireLaunch ? all.lastIndexOf(marker) : -1;
  if (requireLaunch && at < 0) return [];
  const launchEnd = requireLaunch ? ends.findIndex((end) => end >= at + marker.length) : -1;
  if (requireLaunch && launchEnd < 0) return [];
  // Agent output after the anchor: not a typed prompt line, nor the lines wrapped under one.
  let output = "";
  const spans: { end: number; line: number }[] = [];
  let inPrompt = false;
  for (let index = launchEnd + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (PROMPT_LINE.test(line)) inPrompt = true;
    else if (inPrompt && /^\s{2,}\S/.test(line) && !/^\s*[⏺●•✻]/.test(line)) continue;
    else inPrompt = false;
    if (inPrompt || CHROME.test(line)) continue;
    output += squeeze(line);
    spans.push({ end: output.length, line: index });
  }
  const found = output.lastIndexOf(needle);
  if (found < 0) return [];
  const shown = spans.find((span) => span.end >= found + needle.length);
  return shown ? typedAfter(lines.slice(shown.line + 1), []) : [];
}

/** What the user typed on the screen below the line `after`: each prompt line (❯ / ›) with its wrapped continuation. */
export function typedAfter(lines: readonly string[], before: readonly string[]): ChatMessage[] {
  // The screen scrolled: find where the snapshot taken at brief time ends, by its last non-empty lines.
  const anchor = before.filter((line) => line.trim() && !CHROME.test(line)).slice(-3);
  let from = 0;
  if (anchor.length) {
    for (let index = lines.length - anchor.length; index >= 0; index -= 1) {
      if (anchor.every((line, offset) => lines[index + offset] === line)) {
        from = index + anchor.length;
        break;
      }
    }
  }
  const messages: ChatMessage[] = [];
  let current: string[] | null = null;
  for (const line of lines.slice(from)) {
    const prompt = line.match(/^\s*(?:❯|›)\s+(.*)$/);
    if (prompt) {
      if (current?.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
      current = [prompt[1]!];
    } else if (current && /^\s{2,}\S/.test(line) && !/^\s*[⏺●•✻]/.test(line)) {
      current.push(line.trim());
    } else if (current) {
      if (current.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
      current = null;
    }
  }
  if (current?.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
  return messages;
}

// ----- Any agent's conversation, as Orca keeps it

/** A message of an agent's conversation, as `orca agent read` gives it. */
export interface ConversationMessage {
  role: "user" | "assistant";
  text: string;
}

/** Runs `orca <args> --json` and resolves with its result: the adapter's `runCli`. */
export type OrcaCli = (args: string[], timeoutMs?: number) => Promise<unknown>;

/**
 * The user and assistant messages of an agent's conversation as Orca keeps it (`orca agent read`): a chat's history,
 * whatever its agent, or a terminal agent's own transcript. Oldest first, from the newest 100 entries; null when Orca
 * can't read it.
 */
export async function orcaConversation(cli: OrcaCli, orcaSessionId: string): Promise<ConversationMessage[] | null> {
  let result: unknown;
  try {
    result = await cli(["agent", "read", `orca_session_id:${orcaSessionId}`, "--limit", "100"], 15_000);
  } catch {
    return null;
  }
  const entries = (result as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return null;
  return entries.flatMap((entry): ConversationMessage[] => {
    const { kind, role, text } = (entry && typeof entry === "object" ? entry : {}) as { kind?: unknown; role?: unknown; text?: unknown };
    if (kind !== "message" || (role !== "user" && role !== "assistant") || typeof text !== "string" || !text.trim()) return [];
    return [{ role, text }];
  });
}

/**
 * Whether a message is Orca mail, not the user's typing: mail delivered to a chat is read back as role "user", and its
 * text starts with a box-drawing header line ("──── From: <sender> (...) ────"). A member can send mail, so mail is never
 * the user's confirmation. Checked before and after the owner notes come off, since Orca may put one (when it was sent)
 * in front of delivered mail.
 */
export function isOrcaMail(text: string): boolean {
  const header = /^─{2,}\s*From:[^\n]*─{2,}\s*(?:\n|$)/;
  return header.test(text.trim()) || header.test(ownerWords(text).trim());
}

/**
 * Whether a user message is the owner talking to the agent: not the plugin's, not Orca mail or the notice Orca types
 * into a terminal about it, not a task Orca dispatched, not a slash command, and not
 * a note the agent's own program writes as the user (tags, an interruption, the summary after compacting).
 */
export function isOwnerMessage(text: string): boolean {
  // Claude wraps what a person pastes in a tag; what is inside is judged like typed text.
  const words = ownerWords(text).trim().replace(/^<pasted_content\b[^>]*>\s*/, "");
  return words !== "" && !isOrcaMail(text) && !isOrcaMail(words) && !/^(?:\/|<|\[(?:conductor|ensemble|agent-team)\b|\[Request interrupted|\[SYSTEM NOTIFICATION|This session is being continued from|You have \d+ orchestration messages?\b|Please carry out this task from my Orca coordinator|=== TASK ===)/.test(words);
}

/** Notes Orca puts in front of the owner's own words in the same message: a bot chat's Needs-you items, when it was sent. */
const OWNER_NOTE = /^\[Orca: (?:your items in Needs you\b|sent \d)/;

/**
 * The owner's own words in a message: without the notes Orca put in front of them (`[Orca: …]`, which can span lines).
 * Only notes that precede the owner's words are taken off; a message Orca relays from anyone else keeps its header. A
 * note whose brackets don't close leaves the message as it is.
 */
export function ownerWords(text: string): string {
  let rest = text.trimStart();
  while (OWNER_NOTE.test(rest)) {
    let depth = 0;
    let end = -1;
    for (let index = 0; index < rest.length && end < 0; index += 1) {
      if (rest[index] === "[") depth += 1;
      else if (rest[index] === "]" && --depth === 0) end = index;
    }
    if (end < 0) return text;
    rest = rest.slice(end + 1).trimStart();
  }
  return rest;
}

/**
 * The user's messages after `before` (their last messages when the brief was recorded), with Orca's notes taken off.
 * None when the conversation no longer shows where `before` ends; all of them when the user had said nothing then.
 */
export function userMessagesAfter(conversation: readonly ConversationMessage[], before: readonly string[]): ChatMessage[] {
  const said = conversation.filter((message) => message.role === "user").map((message) => message.text);
  // The anchor is the last three messages of the snapshot. If the user repeats them word for word after the brief, the
  // search from the end matches the later copy, so only what follows that copy counts: that can only refuse, never confirm.
  const anchor = before.slice(-3);
  let from = anchor.length ? -1 : 0;
  for (let index = said.length - anchor.length; anchor.length && index >= 0; index -= 1) {
    if (anchor.every((text, offset) => said[index + offset] === text)) {
      from = index + anchor.length;
      break;
    }
  }
  // Orca reads the newest entries only: the start of the snapshot may have scrolled out, its end still at the top.
  for (let shown = anchor.length - 1; from < 0 && shown > 0; shown -= 1) {
    if (anchor.slice(-shown).every((text, offset) => said[offset] === text)) from = shown;
  }
  if (from < 0) return [];
  // Mail is dropped after the anchor is found (the snapshot kept it, so the anchor has to match it).
  return said.slice(from).filter((text) => !isOrcaMail(text)).map((text, index) => ({ role: "user", text: ownerWords(text), seq: index + 1 }));
}
