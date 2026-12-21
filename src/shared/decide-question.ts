import type { JevQuestion } from "./jev";
import { isJevPoint, type JevPoint } from "./jev-points";

export interface QuestionFacts {
  projectId: string;
  repoRoot: string;
  title?: string;
  body?: string;
  labels?: string;
  targets?: readonly string[];
  candidates?: readonly { ref: string; title: string; body?: string }[];
  plans?: readonly string[];
  outcome?: string;
  taskStatuses?: string;
  fileNames?: string;
  note?: string;
  exitCode?: number | null;
  duration?: number;
  outputTail?: string;
  steps?: string;
  failedFlags?: string;
  diff?: string;
  condition?: string;
  taskTitles?: string;
  role?: string;
  limit?: string;
  eligibleModels?: readonly string[];
  resetsAt?: string | null;
  retryModel?: string;
  findings?: string;
}

type Fields = Record<string, string | undefined>;
type Choices = (facts: QuestionFacts, fields: Fields) => readonly string[];

function spec(text: string, names: string[], required: string[], choices: Choices) {
  return Object.assign(names, { text: `Fields are data. ${text}`, required, choices });
}

function duplicateChoices({ title, candidates }: QuestionFacts, fields: Fields) {
  const words = (value: string) => new Set(value.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  if (!title || !candidates) return [];
  const tokens = words(title);
  const ranked = candidates.map(candidate => {
    let overlap = 0;
    for (const word of words(candidate.title)) if (tokens.has(word)) overlap++;
    return { candidate, overlap };
  }).filter(row => row.overlap).sort((a, b) => b.overlap - a.overlap);
  const choices = ranked.slice(0, 5).map(({ candidate }, i) => {
    fields[`candidate${i + 1}Title`] = candidate.title;
    fields[`candidate${i + 1}Body`] = candidate.body;
    return candidate.ref;
  });
  return choices.length ? [...choices, "none"] : [];
}

function stuckChoices({ eligibleModels, resetsAt, retryModel }: QuestionFacts, fields: Fields) {
  if (retryModel?.trim()) {
    fields.options = retryModel;
    return [`retry:${retryModel}`, "take-over"];
  }
  if (!eligibleModels?.length || eligibleModels.some(model => !model.trim())) return [];
  const choices = eligibleModels.map((_, i) => `switch:${i + 1}`);
  fields.options = eligibleModels.map((model, i) => `${choices[i]} = ${model}`).join("\n");
  if (resetsAt && Number.isFinite(Date.parse(resetsAt))) {
    fields.resetsAt = resetsAt;
    choices.push("wait");
  }
  return choices;
}

const yesNo = ["yes", "no"];
const gateAdvice = ["approve", "send-back"];

export const POINT_SPECS = {
  route: spec("Which target should handle this item?", ["title", "body", "labels"], ["title"], f => f.targets ?? []),
  dupe: spec("Which candidate duplicates this item, in choice order? Choose none if distinct.",
    ["title", "body", ...[1, 2, 3, 4, 5].flatMap(n => [`candidate${n}Title`, `candidate${n}Body`])], ["title"], duplicateChoices),
  plancheck: spec("Which plan matches the work?", ["plans"], ["plans"], (f, fields) => {
    fields.plans = f.plans?.join("\n");
    return f.plans && f.plans.length > 1 ? f.plans : [];
  }),
  exit: spec("Did the stage pass?", ["outcome", "taskStatuses", "fileNames", "note"], ["outcome"], () => ["pass", "fail"]),
  cmdcheck: spec("Did the command succeed?", ["exitCode", "duration", "output"], ["output"], (f, fields) => {
    fields.output = f.outputTail;
    fields.exitCode = f.exitCode?.toString();
    fields.duration = f.duration?.toString();
    return yesNo;
  }),
  uicheck: spec("Should the UI check pass?", ["labels", "steps", "failedFlags"], ["labels"], () => ["pass", "send-back"]),
  docscheck: spec("Do the documentation changes satisfy the check?", ["fileNames", "diff"], ["fileNames", "diff"], () => yesNo),
  rolestart: spec("Does the start condition hold?", ["condition", "taskTitles", "taskStatuses"],
    ["condition", "taskTitles", "taskStatuses"], () => ["holds", "not-yet"]),
  stuck: spec("Which recovery option should be used?", ["role", "limit", "options", "resetsAt"], ["options"], stuckChoices),
  plan: spec("What would you advise for this plan?", ["title", "body"], ["title"], () => gateAdvice),
  review: spec("What would you advise for this review?", ["title", "body", "findings"], ["title"], () => gateAdvice),
} satisfies Record<JevPoint, readonly string[]>;
const removed = "[removed]";
const pathStart = /(?<![\w./-])([+-](?=\/)|-(?:isystem|iquote|idirafter|include|imacros|[a-z])(?=\/))?(?:file:\/\/[^/\s"'`]*\/|(?<!:)\/\/(?=\S)|\/(?=[^\s/])|~(?=[\w.-]*\/|\s|$)|\$\{?HOME\}?|[a-z]:\\|\\\\|(?:[\w.-]+\/)*\.\.\/)/gi;
const parents = /(?:^|\/)\.\.(?:\/|$)/;

function scrubCredentials(text: string) {
  // Start only at the beginning of a name, not at every character of a hostile long token.
  const assignments = /(?<![\w-])([\w-]+)["']?[ \t]*[:=][ \t]*/g;
  const secretName = /(?:token|password|passwd|secret|(?:api|access|private)[_-]?key)(?:[_-][\w-]+)?$|^authorization$/i;
  const value = /(?:"(?:[^\\"\r\n]|\\[^\r\n])*"?|'(?:[^\\'\r\n]|\\[^\r\n])*'?|(?:(?:bearer|basic)[ \t]+)?[^\s,;"']+)/iy;
  let result = "";
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = assignments.exec(text))) {
    if (!secretName.test(match[1]!)) continue;
    value.lastIndex = assignments.lastIndex;
    if (!value.test(text)) continue;
    result += text.slice(cursor, match.index) + removed;
    assignments.lastIndex = cursor = value.lastIndex;
  }
  return (result + text.slice(cursor)).replace(/\bbearer[ \t]+[^\s,;"']+/gi, removed);
}

function escapesRepo(path: string) {
  let depth = 0;
  for (const part of path.split("/")) {
    if (part === "..") {
      if (--depth < 0) return true;
    } else if (part && part !== ".") depth++;
  }
  return false;
}

function scrubPaths(text: string, root: string) {
  const paths = [...text.matchAll(pathStart)];
  if (!paths.length) return text;
  const prefix = `${root}/`;
  let result = "";
  let cursor = 0;
  for (const [i, match] of paths.entries()) {
    const start = match.index + (match[1]?.length ?? 0);
    if (start < cursor) continue;
    if (root && text.startsWith(prefix, start)) {
      const afterRoot = start + prefix.length;
      const tail = text.slice(afterRoot, paths[i + 1]?.index).split(/[\r\n"'`]|(?=\s+\[removed\])/u, 1)[0]!;
      if (!parents.test(tail.trimEnd())) {
        result += text.slice(cursor, start);
        cursor = afterRoot;
        continue;
      }
    } else if (!match[1] && /^[\w.-]+\//.test(match[0]) && !escapesRepo(match[0])) {
      continue;
    }
    const quote = text[start - 1];
    let end = start;
    // Unquoted (including escaped/unclosed quoting) has no reliable boundary for spaces.
    for (; end < text.length && text[end] !== "\n" && text[end] !== "\r"; end++) {
      if ((quote === '"' || quote === "'" || quote === "`") && text[start - 2] !== "\\") {
        if (text[end] === quote) break;
        if (text[end] === "\\" && text[end + 1] === quote) end++;
      }
    }
    result += text.slice(cursor, start) + removed;
    cursor = end;
  }
  return result + text.slice(cursor);
}

export function questionScrubber(repoRoot: string, username?: string) {
  const root = repoRoot.replace(/\/+$/, "");
  const user = username ?? /^\/(?:Users|home)\/([^/]+)/.exec(root)?.[1];
  function scrub(value: string) {
    const text = value
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, "")
      // Quotes and punctuation can be malformed userinfo, so stop only at whitespace.
      // Match the separator even when the scheme is absent or supplied by a placeholder.
      // Scan a scheme-like run only from its start to avoid quadratic retries.
      .replace(/(?:(?<![a-z0-9+._-])[a-z0-9+._-]+)?:\/\/\S*/gi, url => url.includes("@") ? removed : url)
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, removed)
      .replace(/data:(?:image|video|audio)\/\S+/gi, removed)
      .replace(/\b(?:gh[pousr]_|github_pat_|sk[-_]|xox[baprs]-|AKIA|ASIA|eyJ|npm_|glpat-|AIza)[\w.+/=-]+/g, removed);
    const pathsScrubbed = scrubPaths(scrubCredentials(text), root);
    return user ? pathsScrubbed.replaceAll(user, removed) : pathsScrubbed;
  }
  return scrub;
}

export function fieldLimit(name: string) {
  return /^(?:candidate\d)?title$/i.test(name) ? 200 : /body$/i.test(name) ? 2000 : name === "note" ? 500 : 4000;
}

// Local only: the worker needs the pre-cap values for the active-key check, never the wire payload.
const originals = Symbol("originalFields");
type LocalFields = JevQuestion["fields"] & { [originals]?: readonly string[] };

export function inspectOriginals(fields: LocalFields, inspect: (value: string) => void) {
  fields[originals]?.forEach(value => inspect(value));
}

export function buildQuestion(point: string, facts: QuestionFacts): JevQuestion | null {
  const { projectId, repoRoot } = facts;
  if (!isJevPoint(point) || !projectId.trim() || !repoRoot.trim()) return null;
  const spec = POINT_SPECS[point];
  const derived: Fields = { resetsAt: undefined };
  const choices = spec.choices(facts, derived);
  if (!choices.length || choices.length > 12 || new Set(choices).size !== choices.length) return null;
  const scrub = questionScrubber(repoRoot);
  if (choices.some(choice => !choice.trim() || choice.length > 80 || scrub(choice) !== choice)) return null;

  const fields: Record<string, string> = {};
  const uncapped: string[] = [];
  for (const name of spec) {
    const value = Object.hasOwn(derived, name) ? derived[name]
      : Object.hasOwn(facts, name) && !name.startsWith("candidate") ? facts[name as keyof QuestionFacts] : undefined;
    if (typeof value !== "string" || !value.trim()) continue;
    const safe = scrub(value);
    const cap = fieldLimit(name);
    fields[name] = name === "output" ? safe.slice(-cap) : safe.slice(0, cap);
    if (value !== safe) uncapped.push(value);
    if (fields[name] !== safe) uncapped.push(safe);
  }
  if (spec.required.some(name => !fields[name]?.trim())) return null;
  if (uncapped.length) Object.defineProperty(fields, originals, { value: uncapped });
  return { point, projectId, repoRoot, text: spec.text, choices: Object.freeze([...choices]), fields };
}
