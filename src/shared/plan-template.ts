import { boards } from "../../docs/designs/project/canvas.json";
import { MAX_ROUNDS, pathsOverlap, type NewTask, type PendingBrief } from "./collab";

export const MAX_PLAN_BYTES = 256 * 1024;
const MAX_TASKS = 30;
const MAX_DETAIL = 8000;
const TEMPLATE = "conductor-plan v1";
const HEADERS = ["Template", "Status", "Review", "Mode", "Rounds", "Plan approval", "Team"] as const;
const SECTIONS = ["Goal", "Requirements", "Decisions", "Design", "Constraints", "Risks", "Open Questions", "Acceptance", "Gates", "Not in scope"] as const;
const SECTION_NAMES: ReadonlySet<string> = new Set([...SECTIONS, "Tasks", "Phases"]);
const CANVAS_BOARDS = Object.keys(boards);
const REVIEW_FILES = ["src/shared/ipc.ts", "src/shared/collab.ts", "src/shared/team.ts", "src/worker/store.ts"];

type ErrorCode =
  | "PLAN_SIZE" | "TITLE" | "HEADER_KEY" | "HEADER_VALUE" | "HEADER_DUPLICATE" | "HEADER_REQUIRED"
  | "SECTION_REQUIRED" | "SECTION_DUPLICATE" | "PLAN_FORM" | "LIST_ITEM" | "REQUIRED_VALUE"
  | "GOAL_ID" | "GATE_PROOF" | "GOAL_UNKNOWN" | "GOAL_UNPROVED" | "TAG_TARGET"
  | "RISK_FORMAT" | "RISK_LEVEL" | "RISK_TARGET" | "QUESTION_FORMAT" | "QUESTION_TARGET" | "PHASE_BLOCKED"
  | "PHASE_SELECTION" | "PHASE_NUMBER" | "TASK_NUMBER" | "TASK_LIMIT" | "FIELD_KEY" | "FIELD_DUPLICATE"
  | "FIELD_REQUIRED" | "ROLE_UNKNOWN" | "AFTER_REF" | "ENTRY_REF" | "FILES" | "FILES_OVERLAP" | "DONE_WHEN"
  | "SCREENS" | "DETAIL_SIZE";

export interface PlanError {
  code: ErrorCode;
  line: number;
  message: string;
}

type Report = (code: ErrorCode, line: number, message: string) => void;
type Line = { line: number; text: string };
type Block = Line & { body: Line[] };
type ParsedPlan = { title: Line; headers: Map<string, Line>; sections: Map<string, Block>; errors: PlanError[] };
type Task = { n: number; line: number; title: string; role: string | null; roleLine: number; after: number[]; files: string[]; filesLine: number; done: string; screens: Line | undefined; detail: string };
type Phase = { n: number; team: string; entry: number[]; tasks: Task[] };
type Tagged = { text: string; targets: number[] };
type Risk = { kind: "task" | "phase"; target: number; text: string; level: number };
type Review = "required" | "optional";
type PlanSelection = {
  brief: PendingBrief["brief"];
  tasks: NewTask[];
  selected: Phase;
  phases: number | null;
  rounds: number;
  planApproval: boolean;
  status: string;
  review: Review;
};

// Keep line numbers from the source even when comments and fenced examples are skipped.
function markdownLines(text: string): Line[] {
  const lines: Line[] = [];
  let comment = false;
  let fence = "";
  for (const [index, raw] of text.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      continue;
    }
    if (!comment && marker) {
      fence = marker[1];
      continue;
    }
    let source = raw;
    let visible = "";
    while (source) {
      const token = comment ? "-->" : "<!--";
      const at = source.indexOf(token);
      if (at < 0) {
        if (!comment) visible += source;
        break;
      }
      if (!comment) visible += source.slice(0, at);
      comment = !comment;
      source = source.slice(at + token.length);
    }
    if (visible.trim() || (!comment && raw.trim() === "")) lines.push({ line: index + 1, text: visible.trimEnd() });
  }
  return lines;
}

const unquote = (text: string) => text.trim().replace(/^(`+)([^`]*?)\1$/, "$2").trim();
const placeholder = (text: string) => /^(?:TBD|TODO|<[^<>]+>|\[[^\[\]]+\])?$/i.test(unquote(text));
const positive = (text: string) => /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text));

export function parsePlan(text: string): ParsedPlan {
  const errors: PlanError[] = [];
  const headers = new Map<string, Line>();
  const sections = new Map<string, Block>();
  if (new TextEncoder().encode(text).length > MAX_PLAN_BYTES) {
    errors.push({ code: "PLAN_SIZE", line: 1, message: `Plan exceeds ${MAX_PLAN_BYTES} bytes.` });
    return { title: { line: 1, text: "" }, headers, sections, errors };
  }
  const lines = markdownLines(text);
  const first = lines.findIndex((line) => line.text.trim());
  const heading = lines[first];
  const title = { line: heading?.line ?? 1, text: /^#\s+(\S.*)$/.exec(heading?.text ?? "")?.[1] ?? "" };
  const report: Report = (code, line, message) => errors.push({ code, line, message });
  if (placeholder(title.text)) report("TITLE", title.line, "Provide a title in the H1 heading.");
  let section: Block | undefined;
  let inHeader = true;
  for (const row of lines.slice(first + 1)) {
    const h2 = /^##\s+(\S.*)$/.exec(row.text);
    if (h2) {
      inHeader = false;
      section = undefined;
      const name = h2[1];
      if (!SECTION_NAMES.has(name)) continue;
      if (sections.has(name)) report("SECTION_DUPLICATE", row.line, `Duplicate section: ${name}.`);
      else {
        section = { ...row, body: [] };
        sections.set(name, section);
      }
    } else if (section) section.body.push(row);
    else if (inHeader && row.text.trim()) {
      const field = /^([^:]+):\s*(.*)$/.exec(row.text);
      const key = field?.[1].trim();
      if (!key || !HEADERS.some((name) => name === key)) report("HEADER_KEY", row.line, `Unknown header: ${key ?? row.text}.`);
      else if (headers.has(key)) report("HEADER_DUPLICATE", row.line, `Duplicate header: ${key}.`);
      else headers.set(key, { line: row.line, text: unquote(field![2]) });
    }
  }
  return { title, headers, sections, errors };
}

function numbered(section: Block | undefined, report: Report): Block[] {
  if (!section) return [];
  const items: Block[] = [];
  let item: Block | undefined;
  for (const row of section.body) {
    if (!row.text.trim()) continue;
    const match = /^ {0,3}[1-9]\d*\.\s*(.*)$/.exec(row.text);
    if (match) {
      item = { ...row, text: match[1], body: [] };
      items.push(item);
    } else if (item && /^\s/.test(row.text)) item.body.push(row);
    else report("LIST_ITEM", row.line, "Expected a numbered list item or its indented continuation.");
  }
  if (!items.length) report("REQUIRED_VALUE", section.line, "Provide at least one numbered list item.");
  return items;
}

const joined = (block: Block) => [block.text, ...block.body.map(({ text }) => text.trim())].join("\n").trim();

function refs(text: string, prefix = ""): number[] | null {
  const numbers = text.split(",").map((part) => part.trim());
  if (!numbers.every((part) => part.startsWith(prefix) && positive(part.slice(prefix.length)))) return null;
  const ids = numbers.map((part) => Number(part.slice(prefix.length)));
  return new Set(ids).size === ids.length ? ids : null;
}

function fields(block: Block, required: readonly string[], optional: readonly string[], report: Report): Map<string, Line> {
  const values = new Map<string, Line>();
  let active: Line | undefined;
  for (const row of block.body) {
    if (!row.text.trim()) continue;
    const field = /^[-*+]\s+([^:]+):\s*(.*)$/.exec(row.text);
    if (field) {
      const name = field[1];
      active = undefined;
      if (!required.includes(name) && !optional.includes(name)) report("FIELD_KEY", row.line, `Unknown field: ${name}.`);
      else if (values.has(name)) report("FIELD_DUPLICATE", row.line, `Duplicate field: ${name}.`);
      else {
        active = { line: row.line, text: field[2] };
        values.set(name, active);
      }
    } else if (active && /^\s/.test(row.text)) active.text += `\n${row.text.trim()}`;
    else report("FIELD_KEY", row.line, "Expected a field bullet or its indented continuation.");
  }
  for (const name of required) {
    const value = values.get(name);
    if (!value) report("FIELD_REQUIRED", block.line, `Missing ${name}.`);
    else if (placeholder(value.text)) report("REQUIRED_VALUE", value.line, `Provide ${name}.`);
  }
  return values;
}

function splitHeadings(lines: Line[], depth: number): { intro: Line[]; blocks: Block[] } {
  const intro: Line[] = [];
  const blocks: Block[] = [];
  const marker = `${"#".repeat(depth)} `;
  let block: Block | undefined;
  for (const row of lines) {
    if (row.text.startsWith(marker)) {
      block = { ...row, text: row.text.slice(marker.length).trim(), body: [] };
      blocks.push(block);
    } else (block?.body ?? intro).push(row);
  }
  return { intro, blocks };
}

function readTasks(rows: Line[], depth: number, phaseLine: number, labels: Map<number, number>, phase: number, report: Report): Task[] {
  const { intro, blocks } = splitHeadings(rows, depth);
  const unexpected = intro.find((row) => row.text.trim());
  if (unexpected) report("TASK_NUMBER", unexpected.line, "Expected a numbered task heading.");
  if (!blocks.length) report("FIELD_REQUIRED", phaseLine, "Provide at least one task for this phase.");
  if (blocks.length > MAX_TASKS) report("TASK_LIMIT", blocks[MAX_TASKS].line, `A phase permits at most ${MAX_TASKS} tasks.`);
  const tasks: Task[] = [];
  for (const block of blocks) {
    const match = /^([1-9]\d*)\.\s+(.+)$/.exec(block.text);
    const expected = labels.size + 1;
    if (!match || Number(match[1]) !== expected) {
      report("TASK_NUMBER", block.line, `Expected task ${expected} in global order.`);
      continue;
    }
    const title = match[2];
    if (placeholder(title)) report("REQUIRED_VALUE", block.line, `Provide a title for task ${expected}.`);
    labels.set(expected, phase);
    const values = fields(block, ["Role", "After", "Files", "Done when"], ["Screens", "Detail"], report);
    const roleRow = values.get("Role");
    const rawRole = unquote(roleRow?.text ?? "");
    const role = rawRole === "anyone" ? null : rawRole;
    if (/^(?:lead|owner)$/i.test(rawRole)) report("ROLE_UNKNOWN", roleRow!.line, `${rawRole} is a gate, not a task role.`);
    const afterRow = values.get("After");
    const afterText = unquote(afterRow?.text ?? "none");
    const after = afterText === "none" ? [] : refs(afterText);
    if (!after || after.some((n) => n >= expected || labels.get(n) !== phase)) {
      report("AFTER_REF", afterRow?.line ?? block.line, "After must name distinct earlier tasks in this phase, or none.");
    }
    const filesRow = values.get("Files");
    const fileText = unquote(filesRow?.text ?? "");
    const noFiles = fileText === "none";
    const files = noFiles || !fileText ? [] : fileText.split(",").map(unquote);
    if ((noFiles && !/review|verif/i.test(`${rawRole} ${title}`)) || files.some((path) => placeholder(path) || path === "none" || /^(?:[/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:$|[/\\])|\0/i.test(path))) {
      report("FILES", filesRow?.line ?? block.line, "Files must name repository-relative paths, or none for a review task.");
    }
    // Keep review policy, overlap checks and board claims on the same repository-relative spelling.
    const canonicalFiles = files.map((path) => path.split(/[/\\]+/).filter((part) => part && part !== ".").join("/") || ".");
    const done = values.get("Done when");
    if (done && !placeholder(done.text) && /^(?:done|complete|works|verified|passes)[.!]?$/i.test(done.text.trim())) {
      report("DONE_WHEN", done.line, "Done when must identify a command or an observable check.");
    }
    tasks.push({ n: expected, line: block.line, title, role, roleLine: roleRow?.line ?? block.line, after: after ?? [],
      files: canonicalFiles, filesLine: filesRow?.line ?? block.line, done: done?.text.trim() ?? "", screens: values.get("Screens"), detail: values.get("Detail")?.text.trim() ?? "" });
  }
  return tasks;
}

function tagged(text: string, line: number, tasks: ReadonlyMap<number, number>, report: Report): Tagged {
  const marker = /\(\s*applies to\b/i.exec(text);
  if (!marker) return { text, targets: [] };
  const match = /^\(applies to:\s*([^()]*)\)$/.exec(text.slice(marker.index));
  const targets = match ? refs(match[1]) : null;
  if (!targets || targets.some((n) => !tasks.has(n))) report("TAG_TARGET", line, "The applies-to tag must end the item and name distinct existing tasks.");
  return { text: text.slice(0, marker.index).trimEnd(), targets: targets ?? [] };
}

export function validatePlan(plan: ParsedPlan, options: { phase?: number; roles?: readonly string[]; canvasBoards?: readonly string[] } = {}): { errors: PlanError[]; selection: PlanSelection | null } {
  const errors = [...plan.errors];
  const invalid = () => ({ errors: errors.sort((a, b) => a.line - b.line), selection: null });
  if (errors.some(({ code }) => code === "PLAN_SIZE")) return invalid();
  const report: Report = (code, line, message) => errors.push({ code, line, message });
  const { headers, sections, title } = plan;
  const tasksSection = sections.get("Tasks");
  const phasesSection = sections.get("Phases");
  if (Boolean(tasksSection) === Boolean(phasesSection)) report("PLAN_FORM", phasesSection?.line ?? title.line, "Provide exactly one Tasks or Phases section.");
  const header = (name: typeof HEADERS[number], valid: (text: string) => boolean) => {
    const entry = headers.get(name);
    if (!entry) report("HEADER_REQUIRED", title.line, `Missing ${name} header.`);
    else if (placeholder(entry.text)) report("REQUIRED_VALUE", entry.line, `Provide a value for ${name}.`);
    else if (!valid(entry.text)) report("HEADER_VALUE", entry.line, `Invalid ${name}: ${entry.text}.`);
    return entry?.text ?? "";
  };
  header("Template", (value) => value === TEMPLATE);
  const status = header("Status", (value) => /^(?:draft|approved(?: \([^()]+\))?)$/.test(value));
  // Plans written before the single plan review say "egm-required"; read it as "required", never write it.
  const review = header("Review", (value) => value === "required" || value === "egm-required" || value === "optional");
  header("Mode", (value) => value === "team");
  const rounds = Number(header("Rounds", (value) => positive(value) && Number(value) <= MAX_ROUNDS));
  const planApproval = header("Plan approval", (value) => value === "yes" || value === "no") === "yes";
  const teamHeader = phasesSection ? "" : header("Team", () => true);
  if (phasesSection && headers.has("Team")) report("HEADER_VALUE", headers.get("Team")!.line, "Use Team in each phase, not in the header.");
  for (const name of SECTIONS) if (!sections.has(name)) report("SECTION_REQUIRED", title.line, `Missing ${name} section.`);

  const labels = new Map<number, number>();
  const phases: Phase[] = [];
  if (phasesSection) {
    const { intro, blocks } = splitHeadings(phasesSection.body, 3);
    const unexpected = intro.find((row) => row.text.trim());
    if (unexpected || !blocks.length) report("PHASE_NUMBER", unexpected?.line ?? phasesSection.line, "Expected Phase 1 heading.");
    for (const [index, block] of blocks.entries()) {
      const n = index + 1;
      const match = /^Phase ([1-9]\d*):\s+(.+)$/.exec(block.text);
      if (!match || Number(match[1]) !== n) report("PHASE_NUMBER", block.line, `Expected Phase ${n} heading.`);
      else if (placeholder(match[2])) report("REQUIRED_VALUE", block.line, `Provide a title for Phase ${n}.`);
      const firstTask = block.body.findIndex((row) => row.text.startsWith("#### "));
      const values = fields({ ...block, body: firstTask < 0 ? block.body : block.body.slice(0, firstTask) }, ["Team", "Entry", "Exit"], [], report);
      const rawEntry = unquote(values.get("Entry")?.text ?? "none");
      const entry = rawEntry === "none" ? [] : refs(rawEntry);
      if (!entry || entry.some((task) => !labels.has(task))) report("ENTRY_REF", values.get("Entry")?.line ?? block.line, "Entry must name distinct earlier-phase tasks, or none.");
      const tasks = readTasks(firstTask < 0 ? [] : block.body.slice(firstTask), 4, block.line, labels, n, report);
      phases.push({ n, team: unquote(values.get("Team")?.text ?? ""), entry: entry ?? [], tasks });
    }
  } else if (tasksSection) {
    phases.push({ n: 1, team: teamHeader, entry: [], tasks: readTasks(tasksSection.body, 3, tasksSection.line, labels, 1, report) });
  }
  const selected = phases[(options.phase ?? 1) - 1];
  if (phasesSection && (options.phase === undefined || !selected)) report("PHASE_SELECTION", phasesSection.line, "Select an existing phase number for a plan with Phases.");
  if (tasksSection && !phasesSection && options.phase !== undefined) report("PHASE_SELECTION", tasksSection.line, "Do not select a phase for a plan with Tasks.");

  const goals = new Map<number, Line>();
  const goalSection = sections.get("Goal");
  for (const row of goalSection?.body ?? []) {
    if (!row.text.trim()) continue;
    const match = /^G([1-9]\d*):\s*(.*)$/.exec(row.text.trim());
    const expected = goals.size + 1;
    if (!match || Number(match[1]) !== expected) report("GOAL_ID", row.line, `Expected G${expected}: followed by a checkable goal.`);
    else {
      if (placeholder(match[2])) report("REQUIRED_VALUE", row.line, `Describe the outcome for G${expected}.`);
      goals.set(expected, { ...row, text: `G${expected}: ${match[2]}` });
    }
  }
  if (goalSection && !goals.size) report("REQUIRED_VALUE", goalSection.line, "Provide at least one goal.");

  const list = (name: string) => numbered(sections.get(name), report).map((item) => {
    const text = joined(item);
    if (placeholder(text)) report("REQUIRED_VALUE", item.line, `Provide a ${name} item.`);
    return text;
  });
  const requirements = list("Requirements");
  const constraints = list("Constraints");
  const acceptance = list("Acceptance");
  const outOfScope = list("Not in scope");
  const decisions = numbered(sections.get("Decisions"), report).map((item) => {
    const line = [item, ...item.body].find((row) => /\(\s*applies to\b/i.test(row.text))?.line ?? item.line;
    const decision = tagged(joined(item), line, labels, report);
    if (placeholder(decision.text)) report("REQUIRED_VALUE", item.line, "Provide a decision.");
    return decision;
  });
  const design: Tagged[] = [];
  const designSection = sections.get("Design");
  if (designSection) {
    const { intro, blocks } = splitHeadings(designSection.body, 3);
    if (!blocks.length && placeholder(intro.map(({ text }) => text).join("\n").trim())) report("REQUIRED_VALUE", designSection.line, "Provide a design.");
    for (const block of blocks) {
      const heading = tagged(block.text, block.line, labels, report);
      if (placeholder(heading.text)) report("REQUIRED_VALUE", block.line, "Provide a design heading.");
      if (heading.targets.length) design.push({ ...heading, text: [heading.text, ...block.body.map(({ text }) => text)].join("\n").trim() });
    }
  }

  const proven = new Set<number>();
  const gates = numbered(sections.get("Gates"), report).map((item) => {
    const text = joined(item);
    const proof = /^(.*?)\s+\(proves:\s*([^()]*)\)$/s.exec(text);
    const proofLine = item.body.at(-1)?.line ?? item.line;
    const ids = proof && (proof[1].match(/`/g)?.length ?? 0) % 2 === 0 ? refs(proof[2], "G") : null;
    if (!ids) report("GATE_PROOF", proofLine, "End the gate with (proves: G1, …) outside backticks, without repeats.");
    else {
      if (placeholder(proof![1].trim())) report("REQUIRED_VALUE", item.line, "Provide evidence for the gate.");
      for (const id of ids) {
        if (goals.has(id)) proven.add(id);
        else report("GOAL_UNKNOWN", proofLine, `This gate refers to unknown goal G${id}.`);
      }
    }
    return text;
  });
  for (const [id, row] of goals) if (!proven.has(id)) report("GOAL_UNPROVED", row.line, `No gate proves G${id}.`);

  const riskIds = new Set<string>();
  const risks: Risk[] = [];
  const scopedRows = (name: string) => {
    const section = sections.get(name);
    const rows = section?.body.filter((row) => row.text.trim()) ?? [];
    if (section && !rows.length) report("REQUIRED_VALUE", section.line, `Provide ${name}, or none.`);
    return rows.length === 1 && rows[0].text.trim() === "none" ? [] : rows;
  };
  for (const row of scopedRows("Risks")) {
    const match = /^K([1-9]\d*) — (.+?) — level (\S+) — guard: (.+?) — (\S+) (\S+)$/.exec(row.text.trim());
    if (!match || !positive(match[1]) || riskIds.has(match[1]) || placeholder(match[2]) || placeholder(match[4])) {
      report("RISK_FORMAT", row.line, "Use a unique K number, risk, level, guard and task or phase target.");
      continue;
    }
    const [, id, risk, levelText, guard, kind, targetText] = match;
    riskIds.add(id);
    const level = Number(levelText);
    const target = Number(targetText);
    if (!/^[1-5]$/.test(levelText)) report("RISK_LEVEL", row.line, "Risk level must be 1–5.");
    if ((kind !== "task" && kind !== "phase") || !positive(targetText) || !(kind === "task" ? labels.has(target) : target <= phases.length)) {
      report("RISK_TARGET", row.line, "A risk must target an existing task or phase.");
    } else risks.push({ kind, target, level, text: `K${id} — ${risk} — level ${level} — guard: ${guard}` });
  }

  const questionIds = new Set<string>();
  for (const row of scopedRows("Open Questions")) {
    const match = /^Q([1-9]\d*) — (.+?) — blocks: (.+?) — pick: (.+)$/.exec(row.text.trim());
    if (!match || !positive(match[1]) || questionIds.has(match[1]) || placeholder(match[2]) || placeholder(match[4])) {
      report("QUESTION_FORMAT", row.line, "Use a unique Q number, question, blocked tasks (or none) and recommended answer.");
      continue;
    }
    const [, id, question, blocks] = match;
    questionIds.add(id);
    const targets = blocks === "none" ? [] : refs(blocks);
    if (!targets || targets.some((n) => !labels.has(n))) report("QUESTION_TARGET", row.line, "A question must name distinct existing tasks, or none.");
    else if (selected) {
      const blocked = targets.filter((n) => labels.get(n) === selected.n);
      if (blocked.length) report("PHASE_BLOCKED", row.line, `Q${id} blocks tasks ${blocked.join(", ")}: ${question}`);
    }
  }

  const knownRoles = options.roles && new Set(options.roles);
  const canvasBoards = options.canvasBoards ?? CANVAS_BOARDS;
  const tasks: NewTask[] = [];
  const first = selected?.tasks[0]?.n ?? 1;
  let reviewRequired = review === "required" || review === "egm-required" || Boolean(phasesSection && phases.length > 1);
  for (const phase of phases) {
    const ancestors = new Map<number, Set<number>>();
    for (const [i, task] of phase.tasks.entries()) {
      if (phase === selected && knownRoles && task.role && !placeholder(task.role) && !knownRoles.has(task.role) && !/^(?:lead|owner)$/i.test(task.role)) {
        report("ROLE_UNKNOWN", task.roleLine, `Unknown fixed role: ${task.role}.`);
      }
      if (task.files.some((file) => REVIEW_FILES.includes(file) || file.toLowerCase().includes("approval"))) reviewRequired = true;
      const ui = task.role === "builder-ui" || task.role === "ui-verifier" || task.files.some((file) => /^(?:src\/ui|docs\/designs)(?:\/|$)/.test(file));
      if (ui) {
        const screens = task.screens?.text.trim() ?? "";
        const words = screens.split(/[\s`(),;]+/);
        if (placeholder(screens) || !canvasBoards.some((name) => words.some((word) => word === name || word === `docs/designs/project/${name}`)) || !/\b(?:states?|empty|loaded|loading|populated|zero|legacy|feedback|error|narrow|long text)\b/i.test(screens)) {
          report("SCREENS", task.screens?.line ?? task.line, "Screens must name changed states and a board from docs/designs/project/canvas.json.");
        }
      }
      const waits = new Set(task.after);
      for (const dependency of task.after) for (const ancestor of ancestors.get(dependency) ?? []) waits.add(ancestor);
      ancestors.set(task.n, waits);
      for (const prior of phase.tasks.slice(0, i)) {
        if ((task.role !== null && task.role === prior.role) || waits.has(prior.n)) continue;
        const overlap = task.files.find((file) => prior.files.some((old) => pathsOverlap(file, old)));
        if (overlap !== undefined) report("FILES_OVERLAP", task.filesLine, `Tasks ${prior.n} and ${task.n} overlap at ${overlap} without a shared role or After path.`);
      }
      const parts = [`Plan task ${task.n}.`, `Done when: ${task.done}`];
      if (task.screens) parts.push(`Screens: ${task.screens.text.trim()}`);
      if (task.detail) parts.push(task.detail);
      for (const decision of decisions) if (decision.targets.includes(task.n)) parts.push(`Decision: ${decision.text}`);
      for (const block of design) if (block.targets.includes(task.n)) parts.push(block.text);
      for (const risk of risks) {
        if (risk.target !== (risk.kind === "task" ? task.n : phase.n)) continue;
        parts.push(risk.level === 5
          ? `${risk.text}\nLevel 5: The lead must stop before dispatch and ask the owner for risk-specific approval. The assignee must stop before acting unless the owner explicitly approved this risk. Kickoff confirmation alone is not approval.`
          : risk.text);
      }
      const detail = parts.join("\n\n");
      if (detail.length > MAX_DETAIL) report("DETAIL_SIZE", task.line, `Projected task ${task.n} detail exceeds ${MAX_DETAIL} characters.`);
      if (phase === selected) tasks.push({ title: task.title, detail, role: task.role, after: task.after.map((n) => n - first + 1), files: task.files });
    }
  }
  if (errors.length || !selected) return invalid();
  return {
    errors,
    selection: {
      brief: {
        title: title.text,
        goal: Array.from(goals.values(), ({ text }) => text).join("\n"),
        requirements,
        constraints: [...constraints, ...decisions.map(({ text }) => `Decision: ${text}`)],
        acceptance: [...acceptance, ...gates.map((gate) => `Gate: ${gate}`)],
        outOfScope,
      },
      tasks, selected, phases: phasesSection ? phases.length : null, rounds, planApproval, status,
      review: reviewRequired ? "required" : "optional",
    },
  };
}

export function projectPlan(selection: PlanSelection) {
  const { brief, tasks, selected, phases, rounds, planApproval, review, status } = selection;
  const roles = [...new Set(tasks.flatMap(({ role }) => role ? [role] : []))];
  return { brief, roles, rounds, planApproval, tasks, team: selected.team, phase: phases === null ? null : selected.n,
    phases, labels: selected.tasks.map(({ n }) => n), entry: selected.entry, review, status };
}

export const TEMPLATE_V1 = `# <Title>
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/<name>.team.json

## Goal
G1: <Checkable outcome for the user>

## Requirements
1. <What must be true when done>

## Decisions
1. <Settled choice> (applies to: 1)

## Design
### <Approach> (applies to: 1)
<Explain the approach or link to a longer design.>

## Constraints
1. <Limits the team must respect>

## Risks
none
<!-- K1 — <what can go wrong> — level 5 — guard: <guard> — task 1 -->
<!-- Use task N or phase K. Level 5 requires explicit risk approval before dispatch and before acting. -->

## Open Questions
none
<!-- Q1 — <question> — blocks: 1 — pick: <recommended answer> -->
<!-- Use blocks: none for an advisory question. -->

## Tasks
### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Repository-relative paths, or none for review>
- Done when: <Command or observable check>
<!-- - Screens: <UI states to capture and design canvas board to match> -->
<!-- - Detail: <Context the member needs> -->

<!-- For multiple phases, remove the header Team and replace Tasks with Phases:
## Phases
### Phase 1: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: none
- Exit: <Checkable evidence>
#### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
### Phase 2: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: 1
- Exit: <Checkable evidence>
#### 2. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
-->

## Acceptance
1. <Check, with the command or evidence that proves it>

## Gates
1. <Owner or lead gate and its evidence> (proves: G1)

## Not in scope
1. <What this plan does not do>

## Writer rules

1. A task is one member's work in one turn or a few: if it needs two roles, split it.
2. Every task names a role, or says "anyone" on purpose.
3. Two tasks that change the same file either wait for each other or go to the same role.
4. Every acceptance item says how it is checked.
5. At most 30 tasks (the \`brief\` tool's limit); a bigger plan is split into phases, each its own run.
6. A task that builds or changes a screen has a Screens line: the states to capture and the design canvas board to match. The UI build team's ui-verifier checks against it, and its lead asks the owner for one before kickoff if it is missing.
`;
