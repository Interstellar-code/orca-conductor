import { blockIdSchema, workstreamIdSchema } from "../../../shared/factory-settings";
import { cutText } from "../../../shared/text";
import type { Flow, FlowBlock, FlowLink } from "../../../shared/workstream-flow";

export type PaletteKind = Exclude<FlowBlock["kind"], "start">;
export type Position = { x: number; y: number };
export type CanvasDraft = { flow: Omit<Flow, "blocks" | "links">; nodes: FlowBlock[]; edges: FlowLink[] };
export type Draft = { id: string; flow: Flow; baseDigest: string | null; dirty: boolean; isNew: boolean };

export function newDraft(usedIds: ReadonlySet<string>): Draft {
  return {
    id: freeId("new-workstream", usedIds), baseDigest: null, dirty: false, isNew: true,
    flow: { version: 1, name: "New workstream", color: "#6d8cff", blocks: [
      { id: "in", kind: "start", title: "Intake", sub: "see Settings › Intake", x: 0, y: 0 },
      { id: "done", kind: "end", title: "End", sub: "where items leave", x: 540, y: 0 },
    ], links: [{ id: "e1", from: "in", to: "done", on: "next" }] },
  };
}

export function cloneDraft(draft: Draft, usedIds: ReadonlySet<string>): Draft {
  const name = `${cutText(draft.flow.name, 75).trimEnd()} copy`;
  const flow = { ...structuredClone(draft.flow), name };
  return { id: freeId(`${draft.id.slice(0, 35).replace(/-+$/g, "")}-copy`, usedIds), flow, baseDigest: null, dirty: false, isNew: true };
}

// Keep every id used during the editing session in usedIds, including removed blocks.
export function newBlock(kind: PaletteKind, usedIds: ReadonlySet<string>, position: Position): FlowBlock {
  let n = 1;
  while (usedIds.has(`${kind}-${n}`)) n++;
  const base = { id: `${kind}-${n}`, ...position };
  switch (kind) {
    case "team": return { ...base, kind, title: "New stage", team: "", exit: { by: "checks" }, skills: [] };
    case "decision": return { ...base, kind, title: "Decision", question: "What should happen next?", by: "rules-then-jev" };
    case "gate": return { ...base, kind, title: "Approval", who: "owner", timeoutHours: 24 };
    case "command": return { ...base, kind, title: "Command check", mode: "check", onFail: "stop" };
    case "end": return { ...base, kind, title: "End", sub: "" };
  }
}

export function duplicateBlock(flow: Flow, id: string, usedIds: ReadonlySet<string>, position: Position): Flow {
  const source = flow.blocks.find(block => block.id === id);
  if (!source || source.kind === "start" || flow.blocks.length >= 60) return flow;
  const fresh = newBlock(source.kind, new Set([...usedIds, ...flow.blocks.map(block => block.id)]), position);
  const copy = { ...structuredClone(source), id: fresh.id, ...position };
  return { ...flow, blocks: [...flow.blocks, copy] };
}

export function removeBlock(flow: Flow, id: string): Flow {
  const block = flow.blocks.find(item => item.id === id);
  if (!block || block.kind === "start") return flow;
  return { ...flow, blocks: flow.blocks.filter(item => item.id !== id), links: flow.links.filter(link => link.from !== id && link.to !== id) };
}

const handles: Record<Exclude<FlowBlock["kind"], "command"> | "check" | "run", readonly FlowLink["on"][]> = {
  start: ["next"], team: ["next"], decision: ["yes", "no"], gate: ["approved", "changes"], end: [], check: ["yes", "no"], run: ["next"],
};

export function outgoingBranches(block: FlowBlock): readonly FlowLink["on"][] {
  return handles[block.kind === "command" ? block.mode : block.kind];
}

export function setLink(flow: Flow, from: string, on: FlowLink["on"], to: string | null, workstreamId?: string): Flow {
  const source = flow.blocks.find(block => block.id === from);
  if (!source || !outgoingBranches(source).includes(on)) return flow;
  if (to !== null) {
    if (to.includes("/")) {
      const parts = to.split("/");
      if (parts.length !== 2 || !workstreamIdSchema.safeParse(parts[0]).success || !blockIdSchema.safeParse(parts[1]).success) return flow;
      if (parts[0] === workstreamId) {
        const target = flow.blocks.find(block => block.id === parts[1]);
        if (!target || target.kind === "start" || target.id === from) return flow;
      }
    } else {
      const target = flow.blocks.find(block => block.id === to);
      if (!target || target.kind === "start" || to === from) return flow;
    }
  }
  const index = flow.links.findIndex(link => link.from === from && link.on === on);
  if (to === null) return index < 0 ? flow : { ...flow, links: flow.links.filter((_, i) => i !== index) };
  if (index >= 0) {
    if (flow.links[index].to === to) return flow;
    const links = flow.links.slice();
    links[index] = { ...links[index], to };
    return { ...flow, links };
  }
  if (flow.links.length >= 200) return flow;
  const ids = new Set(flow.links.map(link => link.id));
  let n = 1;
  while (ids.has(`e${n}`)) n++;
  return { ...flow, links: [...flow.links, { id: `e${n}`, from, on, to }] };
}

export function branchLabels(flow: Flow, from: string): { yes: string; no: string } {
  return {
    yes: flow.links.find(link => link.from === from && link.on === "yes")?.label ?? "",
    no: flow.links.find(link => link.from === from && link.on === "no")?.label ?? "",
  };
}

export function slugFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "") || "workstream";
}

export function freeId(id: string, usedIds: ReadonlySet<string>): string {
  if (!usedIds.has(id)) return id;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${id.slice(0, 40 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!usedIds.has(candidate)) return candidate;
  }
}

export function canvasNodes(flow: Flow): CanvasDraft {
  const { blocks, links, ...metadata } = flow;
  return { flow: metadata, nodes: blocks, edges: links };
}

export function fromCanvas(canvas: CanvasDraft): Flow {
  return { ...canvas.flow, blocks: canvas.nodes, links: canvas.edges };
}
