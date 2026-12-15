import { z } from "zod";
import { blockIdSchema, RoutingConditionSchema, workstreamIdSchema } from "./factory-settings";
import { reworkLimitSchema, type QualifiedBlock } from "./item-flow";

export const MAX_FLOW_BYTES = 256 * 1024;

export const DecisionRuleSchema = z.strictObject({
  when: z.array(RoutingConditionSchema).min(1),
  answer: z.enum(["yes", "no"]),
  otherwise: z.enum(["yes", "no", "undecided"]),
});
export type DecisionRule = z.infer<typeof DecisionRuleSchema>;

const block = { id: blockIdSchema, title: z.string().max(80), x: z.int(), y: z.int() };
const blockSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...block, kind: z.literal("start"), sub: z.string() }),
  z.strictObject({
    ...block, kind: z.literal("team"), team: z.string(), skills: z.array(z.string()),
    exit: z.strictObject({ by: z.enum(["checks", "checks-then-jev", "lead", "command", "pr-checks"]), command: z.string().optional() }),
    reworkMax: reworkLimitSchema.optional(), stage: z.string().optional(),
  }),
  z.strictObject({
    ...block, kind: z.literal("decision"), question: z.string(), by: z.enum(["rules-then-jev", "lead"]),
    point: z.string().optional(), rule: DecisionRuleSchema.optional(),
  }),
  z.strictObject({
    ...block, kind: z.literal("gate"), who: z.literal("owner"), timeoutHours: z.int().min(1).max(168).default(24),
    purpose: z.enum(["plan", "release", "review"]).optional(),
  }),
  z.strictObject({
    ...block, kind: z.literal("command"), mode: z.enum(["check", "run"]), command: z.string().optional(),
    oneOff: z.string().max(2000).optional(), onFail: z.enum(["stop", "warn"]).default("stop"),
  }),
  z.strictObject({ ...block, kind: z.literal("end"), sub: z.string() }),
]);

const linkSchema = z.strictObject({
  id: z.string().min(1),
  from: blockIdSchema,
  to: z.union([blockIdSchema, z.templateLiteral([workstreamIdSchema, "/", blockIdSchema])]),
  on: z.enum(["next", "yes", "no", "approved", "changes"]),
  label: z.string().max(40).optional(),
  max: reworkLimitSchema.optional(),
});

export type FlowBlock = z.infer<typeof blockSchema>;
export type FlowLink = z.infer<typeof linkSchema>;
export type FlowBlockKind = FlowBlock["kind"];

export function qualifyFlowTarget(workstream: string, target: string): QualifiedBlock {
  const slash = target.indexOf("/");
  return slash < 0 ? { workstream, block: target } : { workstream: target.slice(0, slash), block: target.slice(slash + 1) };
}

const branchKinds = {
  start: ["next"], team: ["next"], decision: ["yes", "no"], gate: ["approved", "changes"], end: [],
  check: ["yes", "no"], run: ["next"],
} satisfies Record<Exclude<FlowBlockKind, "command"> | "check" | "run", FlowLink["on"][]>;

export const DraftFlowSchema = z.strictObject({
  version: z.literal(1), name: z.string().max(80), color: z.string().regex(/^#[0-9a-f]{6}$/i),
  blocks: z.array(blockSchema).max(60), links: z.array(linkSchema).max(200),
});

export const FlowSchema = DraftFlowSchema.superRefine(({ name, blocks, links }, ctx) => {
  const report = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const required = (path: (string | number)[]) =>
    ctx.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true, path });
  if (!name.length) required(["name"]);
  const byId = new Map<string, FlowBlock>();
  let starts = 0;
  let hasEnd = false;
  blocks.forEach((current, index) => {
    if (!current.title.length) required(["blocks", index, "title"]);
    if (byId.has(current.id)) report(["blocks", index, "id"], "Block ids must be unique.");
    byId.set(current.id, current);
    if (current.kind === "start") starts += 1;
    if (current.kind === "end") hasEnd = true;
    if (current.kind === "command" && current.command !== undefined && current.oneOff !== undefined) {
      report(["blocks", index], "Pick either a named command or an inline command, not both.");
    }
  });
  if (starts !== 1) report(["blocks"], "A flow needs exactly one Start block.");
  if (!hasEnd) report(["blocks"], "A flow needs at least one End block.");
  const seenLinks = new Set<string>();
  const seenBranches = new Set<string>();
  links.forEach((link, index) => {
    const source = byId.get(link.from);
    const branch = `${link.from}/${link.on}`;
    if (seenLinks.has(link.id)) report(["links", index, "id"], "Link ids must be unique.");
    if (seenBranches.has(branch)) report(["links", index, "on"], "A source can have only one link per branch.");
    seenLinks.add(link.id);
    seenBranches.add(branch);
    if (!source) {
      report(["links", index, "from"], "Link source does not exist.");
    } else {
      const allowed: readonly FlowLink["on"][] = branchKinds[source.kind === "command" ? source.mode : source.kind];
      if (!allowed.includes(link.on)) report(["links", index, "on"], "This branch is not available on the source block.");
    }
    if (!link.to.includes("/")) {
      const target = byId.get(link.to);
      if (!target || target.kind === "start") report(["links", index, "to"], "Link target must be an existing non-Start block.");
    }
    if (link.max !== undefined && link.on !== "no" && link.on !== "changes") {
      report(["links", index, "max"], "Only no and changes links can have a rework limit.");
    }
  });
});

export type Flow = z.infer<typeof FlowSchema>;
export type FlowParseResult = { ok: true; flow: Flow } | { ok: false; code: "invalid_json" | "invalid_flow"; path: string; message: string };

export function parseFlow(text: string): FlowParseResult {
  if (text.length > MAX_FLOW_BYTES || (text.length * 3 > MAX_FLOW_BYTES && new TextEncoder().encode(text).length > MAX_FLOW_BYTES)) {
    return { ok: false, code: "invalid_flow", path: "", message: "Flow exceeds 256 KB." };
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { ok: false, code: "invalid_json", path: "", message: "Flow is not valid JSON." };
  }
  const parsed = FlowSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, code: "invalid_flow", path: issue.path.join("."), message: issue.message };
  }
  const flow = parsed.data;
  const numbers = stageNumbers(flow);
  for (const current of flow.blocks) if (current.kind === "team") current.stage = numbers[current.id];
  return { ok: true, flow };
}

function suffix(index: number): string {
  let result = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(97 + (n - 1) % 26) + result;
  }
  return result;
}

export function stageNumbers({ blocks, links }: Pick<Flow, "blocks" | "links">): Record<string, string> {
  const local = new Set(blocks.map(({ id }) => id));
  const outgoing = new Map<string, string[]>();
  for (const { from, to } of links) {
    if (!local.has(to)) continue;
    const targets = outgoing.get(from);
    if (targets) targets.push(to);
    else outgoing.set(from, [to]);
  }
  const depth = new Map<string, number>();
  const active = new Set<string>();
  const postorder: string[] = [];
  function visit(id: string): void {
    if (depth.has(id)) return;
    depth.set(id, 0);
    active.add(id);
    const targets = outgoing.get(id);
    if (targets) {
      let kept = 0;
      for (const target of targets) {
        if (active.has(target)) continue;
        targets[kept++] = target;
        visit(target);
      }
      targets.length = kept;
    }
    active.delete(id);
    postorder.push(id);
  }
  for (const { kind, id } of blocks) if (kind === "start") visit(id);
  for (const { id } of blocks) visit(id);
  for (let i = postorder.length - 1; i >= 0; i--) {
    const id = postorder[i];
    const next = depth.get(id)! + 1;
    for (const target of outgoing.get(id) ?? []) if (next > depth.get(target)!) depth.set(target, next);
  }
  const groups = new Map<number, FlowBlock[]>();
  for (const current of blocks) {
    if (current.kind !== "team") continue;
    const value = depth.get(current.id)!;
    const group = groups.get(value);
    if (group) group.push(current);
    else groups.set(value, [current]);
  }
  const numbers: Record<string, string> = {};
  [...groups.keys()].sort((a, b) => a - b).forEach((value, band) => {
    const group = groups.get(value)!;
    group.sort((a, b) => a.y - b.y || a.id.localeCompare(b.id));
    group.forEach(({ id }, index) => { numbers[id] = `${band + 1}${group.length === 1 ? "" : suffix(index)}`; });
  });
  return numbers;
}
