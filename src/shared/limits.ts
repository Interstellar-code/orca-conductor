import { stripVTControlCharacters } from "node:util";
import { z } from "zod";

export const LIMIT_AGENTS = ["claude", "codex", "gemini", "opencode", "omp"] as const;
export type LimitAgent = (typeof LIMIT_AGENTS)[number];
export type ResetFormat = "clock" | "relative" | "iso" | "none";
export type LimitScope = "account" | "model";

export const limitMatcherSchema = z.strictObject({
  id: z.string().min(1),
  agent: z.enum(LIMIT_AGENTS),
  source: z.enum(["builtin", "owner"]),
  match: z.union([z.strictObject({ phrase: z.string().trim().min(1) }), z.strictObject({ pattern: z.string().min(1).max(300) })]),
  text: z.string().optional(),
  reset: z.enum(["clock", "relative", "iso", "none"]).optional(),
  scope: z.enum(["account", "model"]).optional(),
  cliVersions: z.string().optional(),
  verified: z.boolean(),
  ref: z.string().trim().min(1),
  sample: z.string().trim().min(1),
});
export type LimitMatcher = z.infer<typeof limitMatcherSchema>;

export interface LimitMatch {
  matcherId: string;
  source: LimitMatcher["source"];
  scope: LimitScope;
  quote: string;
  resetsAt: string | null;
}

export const OUTCOME_FIRST_AGENTS: readonly LimitAgent[] = ["claude", "codex"];
export const UNKNOWN_RESET_MINUTES = 60;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export function outcomeVerdict(agent: string, outcome: unknown): "match" | "log-only" | "ignore" {
  if (OUTCOME_FIRST_AGENTS.some((name) => name === agent)) return outcome === "failure" ? "match" : "log-only";
  return outcome === "success" ? "ignore" : "match";
}

export function limitKey(agent: string, model: string | undefined): string {
  return `${agent}:${model ?? "default"}`;
}

export function limitAccount(agent: string, model: string | null | undefined): string | null {
  if (agent === "claude" || agent === "codex" || agent === "gemini") return agent;
  if (!model || (agent !== "omp" && agent !== "opencode")) return null;
  const slash = model.indexOf("/");
  return slash > 0 ? `${agent}:${model.slice(0, slash)}` : null;
}

export function expiresAt(entry: { lastHitAt: string; resetsAt: string | null }): string {
  return entry.resetsAt ?? new Date(Date.parse(entry.lastHitAt) + UNKNOWN_RESET_MINUTES * MINUTE).toISOString();
}

type OwnerSettings = { agents?: Partial<Record<LimitAgent, { limitPhrases?: readonly string[] }>> };

export function ownerLimitMatchers(settings: OwnerSettings | null | undefined, agent: LimitAgent): LimitMatcher[] {
  const phrases = settings?.agents?.[agent]?.limitPhrases;
  if (!Array.isArray(phrases)) return [];
  return phrases.slice(0, 20).flatMap((value: unknown, index) => {
    if (typeof value !== "string") return [];
    const phrase = value.trim();
    if (phrase.length < 6 || phrase.length > 120) return [];
    return [{ id: `owner:${agent}:${index}`, agent, source: "owner", match: { phrase }, text: phrase,
      verified: false, ref: `factory.json:agents.${agent}.limitPhrases`, sample: phrase }];
  });
}

function normalize(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u2500-\u257f]+/g, " ").replace(/’/g, "'").replace(/\s+/g, " ").trim();
}

const patterns = new Map<string, RegExp | null>();
const reportedPatterns = new Set<string>();

function compilePattern(source: string): RegExp | null {
  if (!source || source.length > 300) return null;
  // S2 patterns need literals, character classes and repeats of normalized whitespace.
  // Every whitespace run is one space; other unbounded repeats and quantified groups
  // are refused before RegExp sees the source.
  const grammar = source.replace(/\\(?:[1-9]|k)|\(\?(?!:)/g, "\0")
    .replace(/\[(?:\\.|[^\]\\])*\]|\\s\+|\\./g, "x").replace(/\(\?:/g, "(");
  if (grammar.includes("\0") || /\)\?|[*+{}]/.test(grammar) || (grammar.match(/[?|]/g)?.length ?? 0) > 1) return null;
  try {
    return new RegExp(source.replace(/’/g, "'"), "i");
  } catch {
    return null;
  }
}

export function detectLimit(
  input: { agent: string; lines: readonly string[]; now: Date },
  matchers: readonly LimitMatcher[],
  log?: (message: string) => void,
): LimitMatch | null {
  const own = matchers.filter((matcher) => matcher.agent === input.agent);
  own.sort((left, right) => Number(left.source === "builtin") - Number(right.source === "builtin"));
  const compiled = own.flatMap((matcher) => {
    if ("phrase" in matcher.match) {
      const phrase = normalize(matcher.match.phrase).toLowerCase();
      return phrase ? [{ matcher, index: (line: string) => line.toLowerCase().indexOf(phrase) }] : [];
    }
    const { pattern } = matcher.match;
    if (!patterns.has(pattern)) patterns.set(pattern, compilePattern(pattern));
    const regex = patterns.get(pattern);
    if (regex) return [{ matcher, index: (line: string) => line.search(regex) }];
    if (log && !reportedPatterns.has(pattern)) {
      reportedPatterns.add(pattern);
      log(`limits: invalid matcher ${matcher.id}`);
    }
    return [];
  });
  for (let i = input.lines.length - 1; i >= 0; i--) {
    const original = input.lines[i];
    const line = normalize(original);
    if (/^(?:>|\$ )/.test(line)) continue;
    for (const { matcher, index } of compiled) {
      const at = index(line);
      if (at < 0) continue;
      const matched = line.slice(at);
      const modelNamed = matcher.id === "codex-usage-limit" && /\busage limit for\s+[\w.-]+/i.test(matched);
      return { matcherId: matcher.id, source: matcher.source, quote: original.trim().slice(0, 200),
        scope: matcher.source === "owner" || modelNamed ? "model" : matcher.scope ?? "model",
        resetsAt: parseReset(matched, matcher.reset ?? "none", input.now) };
    }
  }
  return null;
}

const WEEKDAYS = /^(Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)$/i;
const MONTHS = /^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/i;
const DATED = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /\b(\d{1,2}):([0-5]\d)(?:\s*(am|pm))?\b/i;
const RESET_CUE = /\b(?:resets?(?: at| on| in)?|try again (?:at|on|in)|available again (?:at|on|in))\s+/i;
const ZONES: Readonly<Record<string, number>> = {
  EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7,
  CET: 1, CEST: 2, EET: 2, EEST: 3, JST: 9, KST: 9, AEST: 10, AEDT: 11, AWST: 8, NZST: 12, NZDT: 13,
};

// A wall time encoded on a UTC calendar. For an IANA zone the offset depends on the date.
function zoneOffset(zone: string): ((time: number) => number) | null {
  const fixed = /^(?:UTC|GMT)(?:([+−-])(\d{1,2})(?::([0-5]\d))?)?$/i.exec(zone);
  if (fixed && Number(fixed[2] ?? 0) <= 23) {
    const minutes = (fixed[1] && fixed[1] !== "+" ? -1 : 1) * (Number(fixed[2] ?? 0) * 60 + Number(fixed[3] ?? 0));
    return () => minutes * MINUTE;
  }
  const hours = ZONES[zone.toUpperCase()];
  if (typeof hours === "number") return () => hours * 60 * MINUTE;
  if (zone && !/^(?:\([\w+/-]+\)|\[[\w+/-]+\])$/.test(zone)) return null;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone ? zone.slice(1, -1) : undefined, timeZoneName: "longOffset" });
    return (time) => {
      const name = formatter.formatToParts(time).find((part) => part.type === "timeZoneName")?.value;
      if (name === "GMT") return 0;
      const parts = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(name ?? "");
      return parts ? (parts[1] === "+" ? 1 : -1) * (Number(parts[2]) * 60 * MINUTE + Number(parts[3]) * MINUTE + Number(parts[4] ?? 0) * 1000) : NaN;
    };
  } catch {
    return null;
  }
}

function calendarTime(year: number, month: number, day: number): number {
  const value = new Date(Date.UTC(year, month, day));
  return value.getUTCMonth() === month && value.getUTCDate() === day ? value.getTime() : NaN;
}

function clockTime(text: string, now: number): number {
  const cue = RESET_CUE.exec(text);
  const body = cue ? text.slice(cue.index + cue[0].length) : text;
  const time = CLOCK.exec(body);
  if (!time) return NaN;
  const [, hours, minutes, ampm] = time;
  let hour = Number(hours);
  if (ampm ? hour < 1 || hour > 12 : hour > 23) return NaN;
  if (ampm) hour = hour % 12 + (ampm.toLowerCase() === "pm" ? 12 : 0);
  const suffix = body.slice(time.index + time[0].length).trimStart();
  const zone = /^(?:\([^)]+\)|\[[^\]]+\]|[^\s,.;!?)\]}]+)/.exec(suffix)?.[0] ?? "";
  if (/^[[(]/.test(suffix) && !zone) return NaN;
  const offset = zoneOffset(zone);
  if (!offset) return NaN;
  const today = new Date(now + offset(now));
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const prefix = body.slice(0, time.index).trim().replace(/,?\s*(?: at)?$/i, "");
  const weekday = WEEKDAYS.exec(prefix);
  const dated = DATED.exec(prefix);
  const month = MONTHS.exec(prefix);
  let date = midnight;
  let next = DAY;
  if (weekday) {
    const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(weekday[1].slice(0, 3).toLowerCase());
    date += ((day - today.getUTCDay() + 7) % 7) * DAY;
    next = 7 * DAY;
  } else if (dated || month) {
    const year = dated ? Number(dated[1]) : Number(month![3] ?? today.getUTCFullYear());
    const monthIndex = dated ? Number(dated[2]) - 1 : "jan feb mar apr may jun jul aug sep oct nov dec".indexOf(month![1].slice(0, 3).toLowerCase()) / 4;
    const day = Number(dated?.[3] ?? month![2]);
    date = calendarTime(year, monthIndex, day);
    if (!dated && !month![3] && date < midnight) date = calendarTime(year + 1, monthIndex, day);
    next = 0;
  } else if (prefix) {
    return NaN;
  }
  for (const day of next ? [date, date + next] : [date]) {
    const wall = day + (hour * 60 + Number(minutes)) * MINUTE;
    // Test both offsets around a DST change; gaps have no valid instant, folds have two.
    const candidates = [wall - offset(wall - DAY), wall - offset(wall + DAY)];
    const valid = candidates.filter((instant) => instant + offset(instant) === wall);
    if (valid.length === 0) return NaN;
    const future = valid.filter((instant) => instant >= now);
    if (future.length) return Math.min(...future);
  }
  return NaN;
}

const DURATION = /(\d+(?:\.\d+)?)\s*(days?|hours?|minutes?|seconds?|[dhms])(?![a-z])/iy;
const DURATION_SCALE: Readonly<Record<string, number>> = { d: DAY, h: 60 * MINUTE, m: MINUTE, s: 1000 };

function durationMillis(text: string): number {
  const cue = RESET_CUE.exec(text);
  const body = (cue ? text.slice(cue.index + cue[0].length) : text).replace(/^in\s+/i, "");
  let offset = 0;
  let total = 0;
  while (offset < body.length) {
    DURATION.lastIndex = offset;
    const part = DURATION.exec(body);
    if (!part) return offset === 0 || !/^[\s.,;!?)]*$/.test(body.slice(offset)) ? NaN : total;
    total += Number(part[1]) * DURATION_SCALE[part[2][0].toLowerCase()];
    offset = DURATION.lastIndex;
    offset += /^\s+(?:and\s+)?/i.exec(body.slice(offset))?.[0].length ?? 0;
  }
  return total || NaN;
}

export function parseReset(text: string, format: ResetFormat, now: Date): string | null {
  if (format === "none") return null;
  text = text.trim();
  const ms = now.getTime();
  let instant: number;
  if (format === "clock") instant = clockTime(text, ms);
  else if (format === "relative") instant = ms + durationMillis(text);
  else {
    const stamp = /\b(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})(?![\w:])/i.exec(text);
    const date = stamp && DATED.exec(stamp[1]);
    instant = date && Number.isFinite(calendarTime(Number(date[1]), Number(date[2]) - 1, Number(date[3]))) ? Date.parse(stamp![0]) : NaN;
  }
  return Number.isFinite(instant) && instant >= ms && instant - ms <= 30 * DAY ? new Date(instant).toISOString() : null;
}
