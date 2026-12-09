import { Fragment, useCallback, useMemo, useState, useEffect, useRef, useSyncExternalStore } from "react";
import type { ReactNode, KeyboardEvent as ReactKeyboardEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, MiniMap, Handle, Position,
  useNodesState, useEdgesState, addEdge, useReactFlow, MarkerType, useNodesInitialized, ConnectionMode,
  type Node, type Edge, type Connection, type NodeProps,
} from "@xyflow/react";

const C = { bg: "#0f1115", card: "#161a20", line: "#2a2f37", text: "#e6e6e6", muted: "#9aa3ad", primary: "#6d8cff", jev: "#c084fc", gate: "#f5a524", skill: "#2dd4bf", ok: "#30a46c", bad: "#e5484d", dev: "#60a5fa", sup: "#f472b6", docs: "#34d399" };

type Live = { items?: number; state?: "working" | "waiting" | "escalated" | "idle" | "needs" };
type TeamData = { kind: "team"; stage: string; team: string; lead: string; skills: string[]; exitBy: "code" | "jev" | "lead" | "cmd"; exitCmd?: string; retry: number; live?: Live };
type DecisionData = { kind: "decision"; title: string; question: string; by: "jev" | "rules" | "lead"; point: string; yes: string; no: string; live?: Live };
type GateData = { kind: "gate"; title: string; who: string; timeout: string; live?: Live };
type EndData = { kind: "start" | "end"; title: string; sub: string; live?: Live };
type CommandData = { kind: "command"; mode: "run" | "check"; title: string; cmd: string; oneOff: string; yes: string; no: string; onFail: "stop" | "warn"; retry: number; live?: Live };
type AnyData = TeamData | DecisionData | GateData | EndData | CommandData;

const TEAMS: Record<string, string> = { "plan-review": "claude/opus-5.5 · high", "plan-build": "claude/opus-5.5 · medium", "qa-live": "claude/sonnet-5.5 · medium", release: "claude/opus-5.5 · medium", "bug-triage": "claude/sonnet-5.5 · medium", "bug-fix": "codex/gpt-5.5-codex · medium", "ui-polish": "claude/sonnet-5.5 · medium", "docs-write": "claude/sonnet-5.5 · low" };
const SKILLS = ["codegraph", "egm-draft", "egm-review", "test-driven-development", "impeccable", "orca-cli", "orchestration", "jev"];

const brain = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 18V5"/></svg>;
const people = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/></svg>;
const hand = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>;

const stateTone: Record<string, string> = { working: C.ok, waiting: C.dev, escalated: C.bad, needs: C.gate, idle: C.muted };
const stateWord: Record<string, string> = { working: "working", waiting: "waiting", escalated: "escalated", needs: "needs you", idle: "idle" };
function LiveChip({ live, show }: { live?: Live; show: boolean }) {
  if (!live || !live.items) return null;
  if (!show) return Editing.current ? <span className="wf-live" style={{ color: C.muted, background: C.muted + "22" }}><i style={{ background: C.muted }} />{plural(live.items, "item")} here</span> : null;
  const t = stateTone[live.state || "idle"];
  return <span className="wf-live" style={{ color: t, background: t + "22" }}><i style={{ background: t }} />{live.items} item{live.items > 1 ? "s" : ""} · {stateWord[live.state || "idle"]}</span>;
}
const ShowLive = { current: true };
const Editing = { current: false };
const StageRef: { current: Record<string, string> } = { current: {} };
/** Stage numbers for team stages along the main path: loop-back links are ignored, the longest forward path sets the order, and stages side by side get a, b. Diamonds, gates and commands carry no number. */
function stageNumbers(nodes: Node<AnyData>[], edges: Edge[]): Record<string, string> {
  const out: Record<string, string[]> = {}; edges.forEach((e) => { (out[e.source] ||= []).push(e.target); });
  const fwd: Record<string, string[]> = {}; const state: Record<string, number> = {};
  const dfs = (id: string) => { state[id] = 1; for (const t of out[id] || []) { if (state[t] === 1) continue; (fwd[id] ||= []).push(t); if (!state[t]) dfs(t); } state[id] = 2; };
  nodes.filter((n) => n.type === "start").forEach((n) => dfs(n.id)); nodes.forEach((n) => { if (!state[n.id]) dfs(n.id); });
  const depth: Record<string, number> = {}; const memo = (id: string): number => { if (id in depth) return depth[id]; depth[id] = 0; let best = 0; for (const [s, ts] of Object.entries(fwd)) if (ts.includes(id)) best = Math.max(best, memo(s) + 1); return (depth[id] = best); };
  nodes.forEach((n) => memo(n.id)); const work = nodes.filter((n) => n.type === "team");
  const by: Record<number, Node<AnyData>[]> = {}; work.forEach((n) => (by[depth[n.id]] ||= []).push(n));
  const res: Record<string, string> = {}; Object.keys(by).map(Number).sort((a, b) => a - b).forEach((dp, k) => { const g = by[dp].sort((a, b) => a.position.y - b.position.y); g.forEach((n, j) => { res[n.id] = String(k + 1) + (g.length > 1 ? "abcdefgh"[j] : ""); }); });
  return res;
}

function TeamNode({ id, data, selected }: NodeProps<Node<TeamData>>) {
  const t = data.live?.state && ShowLive.current ? stateTone[data.live.state] : undefined;
  return <div className={"wf-node wf-team" + (selected ? " sel" : "") + (t ? " wf-glow" : "")} style={t ? ({ borderColor: t, ["--g" as string]: t } as React.CSSProperties) : undefined}>
    <Handle type="target" position={Position.Left} id="in" />
    <Handle type="target" position={Position.Bottom} id="back" className="wf-h-back" />
    <Handle type="target" position={Position.Right} id="in2" style={{ top: "70%" }} />
    <Handle type="target" position={Position.Top} id="top" />
    <Handle type="source" position={Position.Left} id="out2" style={{ top: "70%" }} />
    <div className="wf-head"><span className="wf-icon" style={{ color: C.dev, background: C.dev + "22" }}>{people}</span><b>{data.stage}</b><span className="wf-kind wf-stno">Stage {StageRef.current[id] || "–"}</span></div>
    <div className="wf-mono">{data.team || "Pick a team…"}</div>
    <div className="wf-sub">{data.team ? leadOf(data.team) + " · " + plural(Shared.teams[data.team]?.roles.length || 0, "role") : "No team yet"}</div>
    <div className="wf-tags">{data.skills.map((s) => <span key={s} className="wf-tag">{s}</span>)}</div>
    <div className="wf-foot"><span>{data.exitBy === "cmd" ? "▷ " + (cmdById(data.exitCmd || "")?.name || "command") : data.exitBy === "jev" ? "checks, then Jev" : data.exitBy === "code" ? "checks pass" : "team lead decides"} · {data.retry} reworks max</span><LiveChip live={data.live} show={ShowLive.current} /></div>
    <Handle type="source" position={Position.Right} id="out" />
  </div>;
}
function DiaHandles() {
  return <>
    <Handle type="target" position={Position.Left} id="in" />
    <Handle type="target" position={Position.Top} id="top" />
    <Handle type="target" position={Position.Right} id="in2" />
    <Handle type="source" position={Position.Left} id="out2" />
    <Handle type="source" position={Position.Right} id="yes" style={{ background: C.ok }} />
    <Handle type="source" position={Position.Bottom} id="no" style={{ background: C.gate }} />
  </>;
}
function Diamond({ size, tone, sel, glow, no, yl, nl, children }: { size: number; tone: string; sel?: boolean; glow?: string; no?: string; yl?: string; nl?: string; children: React.ReactNode }) {
  return <div className={"wf-dia" + (glow ? " wf-glow" : "")} style={{ width: size, height: size, ["--g" as string]: glow || tone } as React.CSSProperties}>
    <svg className="wf-dia-bg" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="50,1 99,50 50,99 1,50" fill={"color-mix(in srgb," + tone + " 9%,#161a20)"} stroke={sel ? C.primary : tone} strokeWidth={sel ? 2.4 : 1.3} vectorEffect="non-scaling-stroke" /></svg>
    {no && <span className="wf-dno" style={{ borderColor: tone, color: tone }}>{no}</span>}
    <div className="wf-dia-in">{children}</div>
    {yl ? <span className="wf-blab y" title={"Yes: " + yl}>✓</span> : null}{nl ? <span className="wf-blab n" title={"No: " + nl}>✕</span> : null}
    <DiaHandles />
  </div>;
}
function DecisionNode({ data, selected }: NodeProps<Node<DecisionData>>) {
  const p = useDecisions()[data.point];
  return <Diamond size={176} tone={C.jev} sel={selected} yl={data.yes} nl={data.no}>
    <span className="wf-icon" style={{ color: C.jev, background: C.jev + "26" }}>{brain}</span>
    <b>{data.title}</b>
    <span className="wf-dq">{data.question}</span>
    <span className="wf-sub">{data.by === "jev" ? "Jev" : data.by === "rules" ? "Rules, then Jev" : "Team lead"}{data.by !== "lead" ? (p ? " · " + p.threshold.toFixed(2) : " · no decision point") : ""}</span>
  </Diamond>;
}
function GateNode({ data, selected }: NodeProps<Node<GateData>>) {
  const t = data.live?.state && ShowLive.current ? stateTone[data.live.state] : undefined;
  return <Diamond size={150} tone={C.gate} sel={selected} glow={t}>
    <span className="wf-icon" style={{ color: C.gate, background: C.gate + "22" }}>{hand}</span>
    <b>{data.title}</b>
    <span className="wf-sub">{data.who} · {data.timeout}</span>
    <LiveChip live={data.live} show={ShowLive.current} />
  </Diamond>;
}
function EndNode({ data, selected }: NodeProps<Node<EndData>>) {
  const start = data.kind === "start";
  return <div className={"wf-node wf-pill" + (selected ? " sel" : "")} style={{ borderColor: start ? "#3a414c" : C.ok + "88" }}>
    {!start && <Handle type="target" position={Position.Left} id="in" />}{!start && <Handle type="target" position={Position.Top} id="top" />}
    <b>{data.title}</b><span className="wf-sub">{data.sub}</span>
    {start && <Handle type="source" position={Position.Right} id="out" />}
  </div>;
}
function CommandNode({ data, selected }: NodeProps<Node<CommandData>>) {
  useShared();
  const cc = useDecisions().cmdcheck;
  const c = cmdById(data.cmd);
  const t = data.live?.state && ShowLive.current ? stateTone[data.live.state] : undefined;
  const name = c ? c.name : data.oneOff || "(no command)";
  if (data.mode === "check") return <Diamond size={176} tone={C_CMD} sel={selected} glow={t} yl={data.yes} nl={data.no}>
    <span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "26" }}>{term}</span>
    <b>{data.title}</b>
    <span className="wf-dq wf-mono">{name}</span>
    <span className="wf-sub">{c ? JUDGE[c.judge] : "Exit code"}{c && c.judge !== "exit" && cc ? " · " + cc.threshold.toFixed(2) : ""}</span>
    {ShowLive.current && c?.last ? <ResultChip last={c.last} /> : null}
  </Diamond>;
  return <div className={"wf-node wf-cmd" + (selected ? " sel" : "") + (t ? " wf-glow" : "")} style={t ? ({ borderColor: t, ["--g" as string]: t } as React.CSSProperties) : undefined}>
    <Handle type="target" position={Position.Left} id="in" /><Handle type="target" position={Position.Top} id="top" /><Handle type="target" position={Position.Right} id="in2" style={{ top: "70%" }} />
    <Handle type="source" position={Position.Left} id="out2" style={{ top: "70%" }} />
    <div className="wf-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22" }}>{term}</span><b>{data.title}</b><span className="wf-kind wf-stno">Command</span></div>
    <div className={(c?.kind === "agent" ? "" : "wf-mono ") + "cmd-line"}>{c ? (c.kind === "agent" ? "asks " + (AGL[c.agent] || c.agent) : c.cmd) : data.oneOff || "pick a command"}</div>
    <div className="wf-foot"><span>on failure: {data.onFail === "stop" ? "stop, tell you" : "warn, go on"}</span>{ShowLive.current && c?.last ? <ResultChip last={c.last} /> : <LiveChip live={data.live} show={ShowLive.current} />}</div>
    <Handle type="source" position={Position.Right} id="out" />
  </div>;
}
const nodeTypes = { command: CommandNode, team: TeamNode, decision: DecisionNode, gate: GateNode, start: EndNode, end: EndNode };

const E = (id: string, s: string, t: string, o: Partial<Edge> = {}): Edge => ({ id, source: s, target: t, sourceHandle: "out", targetHandle: "in", markerEnd: { type: MarkerType.ArrowClosed, color: "#7b8491" }, style: { stroke: "#7b8491", strokeWidth: 1.6 }, ...o });
const yes = (id: string, s: string, t: string, label: string, o: Partial<Edge> = {}) => E(id, s, t, { sourceHandle: "yes", label, style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, ...o });
const back = (id: string, s: string, t: string, label: string) => E(id, s, t, { sourceHandle: "no", targetHandle: "back", type: "smoothstep", label, style: { stroke: C.gate, strokeWidth: 1.6, strokeDasharray: "5 4" }, markerEnd: { type: MarkerType.ArrowClosed, color: C.gate } });

type Flow = { nodes: Node<AnyData>[]; edges: Edge[] };
const team = (id: string, x: number, y: number, stage: string, t: string, skills: string[], live?: Live, exitBy: TeamData["exitBy"] = "jev"): Node<AnyData> => ({ id, type: "team", position: { x, y }, data: { kind: "team", stage, team: t, lead: TEAMS[t], skills, exitBy, retry: 2, live } });
const dec = (id: string, x: number, y: number, title: string, question: string, y1: string, n1: string, point: string, by: DecisionData["by"] = "jev"): Node<AnyData> => ({ id, type: "decision", position: { x, y }, data: { kind: "decision", title, question, by, point, yes: y1, no: n1 } });
const gate = (id: string, x: number, y: number, title: string, live?: Live): Node<AnyData> => ({ id, type: "gate", position: { x, y }, data: { kind: "gate", title, who: "You", timeout: "1 day", live } });
const cmdn = (id: string, x: number, y: number, mode: CommandData["mode"], title: string, cmd: string, y1 = "passed", n1 = "failed", live?: Live): Node<AnyData> => ({ id, type: "command", position: { x, y }, data: { kind: "command", mode, title, cmd, oneOff: "", yes: y1, no: n1, onFail: "stop", retry: 2, live } });
const endn = (id: string, kind: "start" | "end", x: number, y: number, title: string, sub: string): Node<AnyData> => ({ id, type: kind, position: { x, y }, data: { kind, title, sub } });

const FLOWS: Record<string, Flow> = {
  development: {
    nodes: [
      endn("in", "start", 0, 92, "Intake", "features and ideas"),
      team("plan", 170, 40, "Planning", "plan-review", ["egm-draft", "egm-review"], { items: 1, state: "working" }),
      dec("pcheck", 495, 16, "Plan check", "Is the plan complete?", "complete", "gaps", "plancheck"),
      gate("pgate", 765, 30, "Plan approval", { items: 1, state: "needs" }),
      team("build", 1030, 40, "Build", "plan-build", ["codegraph"], { items: 1, state: "working" }),
      cmdn("xcheck", 1345, 16, "check", "Tests pass?", "unit", "passed", "rework"),
      team("qa", 1100, 330, "QA", "qa-live", ["orca-cli"]),
      gate("rgate", 800, 320, "Release gate"),
      { ...team("rel", 470, 330, "Release", "release", [], undefined, "code"), data: { ...(team("rel", 470, 330, "Release", "release", [], undefined, "code").data as TeamData), exitBy: "cmd", exitCmd: "release" } } as Node<AnyData>,
      endn("done", "end", 520, 540, "Shipped", "tag and release"),
    ],
    edges: [
      E("e1", "in", "plan"), E("e2", "plan", "pcheck"), yes("e3", "pcheck", "pgate", "complete"), back("e4", "pcheck", "plan", "gaps · rework"),
      E("e5", "pgate", "build", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved", animated: true }), back("e5b", "pgate", "plan", "changes"), E("e6", "build", "xcheck"), yes("e7", "xcheck", "qa", "passed", { type: "smoothstep", targetHandle: "top" }), E("e8", "xcheck", "build", { sourceHandle: "no", targetHandle: "back", type: "smoothstep", label: "rework", style: { stroke: C.gate, strokeWidth: 1.6, strokeDasharray: "5 4" }, markerEnd: { type: MarkerType.ArrowClosed, color: C.gate } }),
      E("e9", "qa", "rgate", { sourceHandle: "out2", targetHandle: "in2" }), E("e10", "rgate", "rel", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, label: "approved", sourceHandle: "out2", targetHandle: "in2" }), back("e10b", "rgate", "qa", "changes"), E("e11", "rel", "done", { type: "smoothstep", sourceHandle: "out2", targetHandle: "top" }),
    ],
  },
  support: {
    nodes: [
      endn("in", "start", 0, 112, "Intake", "GitHub issues · bug"),
      dec("route", 215, 30, "Route", "Which kind of bug is it?", "code", "UI", "route"),
      team("tri", 450, 40, "Triage", "bug-triage", ["codegraph"], { items: 1, state: "working" }),
      team("fix", 760, 40, "Fix", "bug-fix", ["codegraph"], { items: 1, state: "waiting" }),
      cmdn("xcheck", 1085, 16, "check", "e2e passes?", "e2e", "passed", "rework"),
      team("ui", 450, 330, "UI fix", "ui-polish", ["impeccable"]),
      team("qa", 760, 330, "QA", "qa-live", ["orca-cli"], { items: 1, state: "escalated" }),
      gate("rgate", 1100, 310, "Release gate"),
      endn("done", "end", 1330, 362, "Patch released", "patch release"),
    ],
    edges: [
      E("e1", "in", "route"), yes("e2", "route", "tri", "code"), E("e3", "route", "ui", { sourceHandle: "no", type: "smoothstep", label: "UI", style: { stroke: C.gate, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.gate } }),
      E("e4", "tri", "fix", { animated: true }), E("e5", "ui", "qa"), E("e6", "fix", "xcheck"), yes("e7", "xcheck", "qa", "passed", { type: "smoothstep", targetHandle: "top" }), back("e8", "xcheck", "fix", "rework"),
      E("e9", "qa", "rgate"), E("e10", "rgate", "done", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved" }), back("e10b", "rgate", "qa", "changes"),
    ],
  },
  docs: {
    nodes: [
      endn("in", "start", 0, 92, "Intake", "docs label"),
      team("write", 170, 40, "Write", "docs-write", ["codegraph"]),
      dec("dcheck", 495, 16, "Docs check", "Do the docs match the code?", "matches", "gaps", "docscheck"),
      gate("dgate", 765, 30, "Review"),
      cmdn("links", 1030, 60, "run", "Link check", "links"),
      endn("done", "end", 1330, 92, "Published", "merged"),
    ],
    edges: [
      E("e1", "in", "write"), E("e2", "write", "dcheck"), yes("e3", "dcheck", "dgate", "matches"), back("e4", "dcheck", "write", "gaps · rework"),
      E("e5", "dgate", "links", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved", animated: true }), back("e6", "dgate", "write", "changes"), E("e7", "links", "done"),
    ],
  },
};
const plural = (n: number, w: string) => n + " " + w + (n === 1 ? "" : "s");
type WsDef = { id: string; name: string; tone: string };
const WS: WsDef[] = [{ id: "development", name: "Development", tone: C.dev }, { id: "support", name: "Support", tone: C.sup }, { id: "docs", name: "Docs", tone: C.docs }];

const PALETTE: { kind: AnyData["kind"]; label: string; hint: string; tone: string }[] = [
  { kind: "team", label: "Team stage", hint: "A Conductor team does the work", tone: C.dev },
  { kind: "decision", label: "Decision", hint: "Yes or no: Jev (the decision model) or rules pick", tone: C.jev },
  { kind: "gate", label: "Approval gate", hint: "You approve, or send it back", tone: C.gate },
  { kind: "command", label: "Command", hint: "Run a script, or check it: yes or no", tone: "#fb923c" },
  { kind: "end", label: "End", hint: "Where an item leaves", tone: C.ok },
];
let seq = 100;
function newNode(kind: AnyData["kind"], pos: { x: number; y: number }): Node<AnyData> {
  const id = kind + "-" + seq++;
  if (kind === "team") return { ...team(id, pos.x, pos.y, "New stage", "plan-build", [], undefined), data: { kind: "team", stage: "New stage", team: "", lead: "", skills: [], exitBy: "jev", retry: 2 } as TeamData };
  if (kind === "decision") return dec(id, pos.x, pos.y, "Decision", "What should happen next?", "yes", "no", "");
  if (kind === "gate") return gate(id, pos.x, pos.y, "Approval");
  if (kind === "command") return cmdn(id, pos.x, pos.y, "check", "Command check", "unit");
  return endn(id, "end", pos.x, pos.y, "End", "done");
}


// ----- Teams: one shared store for the Teams tab and the Workstreams canvas
type Surface = "chat" | "terminal";
type Runtime = { agent: string; model: string; eff: string; surface: Surface; skills: string[]; fallback: string };
type RoleT = Runtime & { name: string; folders: string[]; instr: string; start?: any; ui?: { on: boolean; testers: string[] } };
type CandT = Runtime & { name: string; notes: string };
type ModeT = "auto" | "team" | "delegation" | "none";
type TeamT = { display: string; goal: string; mode: ModeT; lang: "orca" | "en"; lead: Runtime; roles: RoleT[]; cands: CandT[] };
const AGENT_MODELS: Record<string, string[]> = { claude: ["opus-5.5", "sonnet-5.5", "haiku-5.5", "fable-5.2"], codex: ["gpt-5.5-codex", "gpt-5.5"], gemini: ["gemini-2.5-pro", "gemini-2.5-flash"], opencode: ["glm-5.3", "kimi-k3"], omp: ["kimi-k3", "glm-5.3"] };
const ALL_MODELS = Object.entries(AGENT_MODELS).flatMap(([a, ms]) => ms.map((m) => a + "/" + m));
const EFFORTS = ["low", "medium", "high", "max", "default"];
const AGL: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" };
const ALLAG = ["claude", "codex", "gemini", "opencode", "omp"];
const CHAT_AGENTS = ["claude", "codex"];
const SKINFO: Record<string, [string, string, string[]]> = {
  codegraph: ["MCP tool", "CodeGraph MCP server and CLI", ALLAG], "egm-draft": ["Plugin skill", "EGM plugin for Claude Code", ["claude"]], "egm-review": ["Plugin skill", "EGM plugin for Claude Code", ["claude"]],
  "test-driven-development": ["Plugin skill", "superpowers plugin for Claude Code", ["claude"]], impeccable: ["Skill", "~/.claude/skills (personal)", ["claude", "opencode", "omp"]], jev: ["Skill", "~/.claude/skills (personal)", ["claude", "opencode", "omp"]],
  archify: ["Skill", "~/.claude/skills (personal)", ["claude", "opencode", "omp"]], "orca-cli": ["Skill", "Orca, bundled", ALLAG], orchestration: ["Skill", "Orca, bundled", ALLAG], "orca-conductor": ["Skill", "orca-skills repo", ALLAG],
};
const canUse = (s: string, agent: string) => !!SKINFO[s] && SKINFO[s][2].includes(agent);
const full = (r: Runtime) => r.agent + "/" + r.model;
const rt = (m: string, eff: string, skills: string[] = [], fallback = ""): Runtime => { const [agent, model] = m.split("/"); return { agent, model, eff, surface: CHAT_AGENTS.includes(agent) ? "chat" : "terminal", skills, fallback }; };
const role = (name: string, m: string, eff: string, skills: string[] = [], folders: string[] = [], instr = "", fallback = ""): RoleT => ({ ...rt(m, eff, skills, fallback), name, folders, instr });
const cand = (name: string, m: string, eff: string, notes: string): CandT => ({ ...rt(m, eff), name, notes });
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const TEAM_SEED: Record<string, TeamT> = {
  "plan-review": { display: "Plan review team", mode: "team", lang: "orca", goal: "Draft a plan in docs/plans/ for the request with egm-draft, then run one EGM review round with egm-review and resolve every finding. Settle open decisions with the user before the plan is marked ready. Never write code; stop before any push or PR.", lead: rt("claude/opus-5.5", "high", ["orchestration"], "claude/sonnet-5.5"), roles: [role("planner", "claude/opus-5.5", "high", ["egm-draft", "codegraph"], ["docs/plans/"], "Write the plan from the request. Check every file and symbol it names with CodeGraph before you cite it.", "claude/sonnet-5.5"), role("reviewer", "claude/fable-5.2", "max", ["egm-review"], ["docs/plans/"], "Review the draft as a skeptic. Record each finding in the plan's .review.jsonl file."), role("egm-check", "claude/sonnet-5.5", "medium", ["egm-review"], ["docs/plans/"], "Check that every finding was resolved or answered before the plan is marked ready.")], cands: [] },
  "plan-build": { display: "Plan build team", mode: "team", lang: "orca", goal: "Implement an accepted plan from docs/plans/ in this repo (the request names the plan file). Lead: read the plan in full; its Decisions and Design sections are settled, do not reopen them. Turn its Steps and Files tables into the brief and board tasks, one task per step or file group. Show the brief to the user and wait for confirmation before kickoff. Members run only their own focused tests; the lead alone runs the checkpoint gates and the fork inventory step. Never use git checkout or git stash to undo work, never push, never touch main.", lead: rt("claude/opus-5.5", "medium", ["orchestration"], "claude/sonnet-5.5"), roles: [role("builder", "codex/gpt-5.5-codex", "medium", ["codegraph"], ["src/worker/", "src/shared/"], "Build the worker and shared steps. Commit small, on the session branch only.", "claude/sonnet-5.5"), role("builder-2", "codex/gpt-5.5-codex", "medium", ["codegraph"], ["src/ui/"], "Build the UI steps; follow the design system in src/ui/styles.css.", "claude/sonnet-5.5"), role("reviewer", "claude/fable-5.2", "max", ["codegraph", "test-driven-development"], [], "Review each finished task against the plan and its tests."), role("tester", "gemini/gemini-2.5-pro", "default", ["orca-cli"], ["tests/"], "Write and run the focused tests for each task.")], cands: [] },
  "qa-live": { display: "Live QA team", mode: "team", lang: "orca", goal: "Check the change live in Orca and in the dev harnesses. Record evidence (screenshots, command output) for every check in the run report.", lead: rt("claude/sonnet-5.5", "medium"), roles: [role("tester", "gemini/gemini-2.5-pro", "default", ["orca-cli"], ["dev/"], "Drive the harnesses and Orca; report what you saw."), role("evidence", "claude/sonnet-5.5", "medium", ["orca-cli"], [], "Collect and label the evidence for each check."), role("reviewer", "claude/opus-5.5", "high", ["codegraph"], [], "Decide pass or fail per check from the evidence.")], cands: [] },
  release: { display: "Release team", mode: "delegation", lang: "orca", goal: "Cut the release: bump the version, update the changelog, build, tag and publish.", lead: rt("claude/opus-5.5", "medium"), roles: [role("releaser", "claude/opus-5.5", "medium", [], [], "Run the release steps in order and stop on any failure.")], cands: [] },
  "bug-triage": { display: "Bug triage team", mode: "team", lang: "orca", goal: "Find the cause and the size of the reported bug. Do not fix it.", lead: rt("claude/sonnet-5.5", "medium"), roles: [role("tracer", "claude/sonnet-5.5", "medium", ["codegraph"], [], "Trace the bug to its cause with CodeGraph and the logs."), role("sizer", "claude/haiku-5.5", "low", [], [], "Estimate the size of the fix.")], cands: [cand("debugger", "claude/opus-5.5", "high", "Add when a trace needs a second look at a crash or a race.")] },
  "bug-fix": { display: "Bug fix team", mode: "team", lang: "orca", goal: "Fix the bug the triage found, with a test that fails before the fix.", lead: rt("codex/gpt-5.5-codex", "medium", ["codegraph"], "claude/sonnet-5.5"), roles: [role("fixer", "codex/gpt-5.5-codex", "medium", ["codegraph"], [], "Write the failing test, then the fix.", "claude/sonnet-5.5"), role("reviewer", "claude/fable-5.2", "max", [], [], "Review the fix and its test."), role("tester", "gemini/gemini-2.5-pro", "default", [], ["tests/"], "Run the suites the fix touches.")], cands: [] },
  "ui-polish": { display: "UI polish team", mode: "team", lang: "orca", goal: "Fix UI bugs and polish against the design canvas.", lead: rt("claude/sonnet-5.5", "medium", ["impeccable"]), roles: [role("designer", "claude/sonnet-5.5", "medium", ["impeccable"], ["src/ui/"], "Compare with the design canvas and list what is off."), role("builder", "codex/gpt-5.5-codex", "medium", [], ["src/ui/"], "Make the changes the designer listed."), role("checker", "claude/haiku-5.5", "low", [], ["dev/"], "Check the result in the harness.")], cands: [] },
  "docs-write": { display: "Docs team", mode: "team", lang: "orca", goal: "Write or update the docs the request names, matched to the code as it is now.", lead: rt("claude/sonnet-5.5", "low"), roles: [role("writer", "claude/sonnet-5.5", "low", ["codegraph"], ["docs/", "README.md"], "Write the docs; check each claim against the code."), role("reviewer", "claude/haiku-5.5", "low", [], ["docs/"], "Check the docs read clearly and match the code.")], cands: [] },
};
/** Presets: one list for the Teams list, the wizard's Start step and Save as preset. file: the file name a copy gets. */
type PresetT = { file: string; where: string; team: TeamT };
const PRESETS: Record<string, PresetT> = {
  bugfix: { file: "bug-fix-strict", where: "Demo preset", team: { display: "Bug Fix team", mode: "team", lang: "orca", goal: "Fix a reported bug with a failing test first.", lead: rt("claude/opus-5.5", "medium"), roles: [{ ...role("fixer", "claude/opus-5.5", "medium", ["test-driven-development"]), mcp: ["codegraph", "github"], mcpMode: "add" } as RoleT, { ...role("reviewer", "claude/fable-5.2", "max"), start: { kind: "after", roles: ["fixer"], result: "done" } } as RoleT, { ...role("tester", "claude/sonnet-5.5", "medium"), mcp: ["playwright"], mcpMode: "only", ui: { on: true, testers: ["orca-browser", "e2e"] }, start: { kind: "cond", text: "The fixer's change is pushed and the new failing test now passes locally.", check: "command", cmd: "", cmdId: "unit" } } as RoleT], cands: [] } },
  bugtrace: { file: "bug-trace", where: "Demo preset", team: { display: "Bug Trace team", mode: "team", lang: "orca", goal: "Trace a bug to its cause; do not fix it.", lead: rt("claude/opus-5.5", "high"), roles: [role("tracer", "claude/opus-5.5", "high"), role("logger", "claude/sonnet-5.5", "medium")], cands: [cand("debugger", "claude/opus-5.5", "high", "Add when a trace needs a second look.")] } },
};
type UseRef = { ws: string; id: string; label: string };
const Shared = { teams: clone(TEAM_SEED), usage: {} as Record<string, string[]>, uses: {} as Record<string, UseRef[]>, focus: null as string | null, v: 0, subs: new Set<() => void>() };
const bump = () => { Shared.v++; Shared.subs.forEach((f) => f()); };
function useShared() { return useSyncExternalStore((f) => { Shared.subs.add(f); return () => { Shared.subs.delete(f); }; }, () => Shared.v); }
const leadOf = (t: string) => { const d = Shared.teams[t]; return d ? full(d.lead) + " · " + d.lead.eff : ""; };
const MODE_LABEL: Record<ModeT, string> = { auto: "Auto", team: "Team", delegation: "Delegation", none: "None" };

{ const u: Record<string, string[]> = {}, r: Record<string, UseRef[]> = {}; for (const w of WS) FLOWS[w.id].nodes.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team") { (u[d.team] ||= []).push(w.name + " › " + d.stage); (r[d.team] ||= []).push({ ws: w.name, id: n.id, label: w.name + " › " + d.stage }); } }); Shared.usage = u; Shared.uses = r; }
const presetDesc = (t: TeamT) => MODE_LABEL[t.mode] + " · " + full(t.lead) + " · " + plural(t.roles.length, "role") + (t.cands.length ? " · " + plural(t.cands.length, "candidate") : "");
// ----- Links between the board (Factory.dc.html) and the React roots. The board listens for "factory:go"; it sends "factory:open" (and leaves window.__factoryNav) for targets that live in a React root.
type GoDetail = { to: string; id?: string; ws?: string; section?: string; from?: string; archived?: boolean; item?: string; title?: string; team?: string; stage?: string; outcome?: string; ended?: string; back?: GoDetail };
/** Where each React root is now, by its "from" label, when that place can be reopened (a team page, an Archive run, an open stage panel, an open command). The roots unmount on a tab change, so a link leaving one carries it as back; the board's Back chip sends it back as factory:open. */
const Here: Record<string, GoDetail | undefined> = {};
function useHere(from: string, place: GoDetail | undefined) {
  const key = JSON.stringify(place || null);
  useEffect(() => { Here[from] = place; return () => { if (Here[from] === place) Here[from] = undefined; }; }, [from, key]);
}
/** Asks the board to go somewhere. False when no board is listening (the test pages): the board sets window.__factoryDecisions on load. */
function factoryGo(detail: GoDetail): boolean {
  if (!detail.back && detail.from && Here[detail.from]) detail = { ...detail, back: Here[detail.from] };
  window.dispatchEvent(new CustomEvent("factory:go", { detail }));
  return !!(window as any).__factoryDecisions;
}
/** Handles a board "factory:open" request, and one left in window.__factoryNav before this root mounted. fn returns true when it handled it. */
function useFactoryOpen(fn: (d: GoDetail) => boolean) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => {
    const w = window as any;
    const take = (d?: GoDetail) => { if (d && ref.current(d) && (w.__factoryNav === d || (w.__factoryNav && w.__factoryNav.to === d.to && w.__factoryNav.id === d.id))) w.__factoryNav = undefined; };
    const t = setTimeout(() => take(w.__factoryNav), 0);
    const on = (e: Event) => take((e as CustomEvent).detail);
    window.addEventListener("factory:open", on);
    return () => { clearTimeout(t); window.removeEventListener("factory:open", on); };
  }, []);
}
function goToTeam(name: string, from = "Workstreams") {
  Shared.focus = name; bump();
  return factoryGo({ to: "team", id: name, from });
}

// ----- Decision points: one source of truth, Settings › Decisions on the board (window.__factoryDecisions). These defaults match it for the test pages.
type DecPoint = { label: string; mode: "off" | "advise" | "decide"; threshold: number; fallback: string };
const DEC_DEFAULTS: Record<string, DecPoint> = {
  plancheck: { label: "Plan check", mode: "decide", threshold: 0.8, fallback: "Sent to you" },
  route: { label: "Inbox routing", mode: "decide", threshold: 0.85, fallback: "You pick in the Inbox" },
  docscheck: { label: "Docs check", mode: "decide", threshold: 0.85, fallback: "Sent to you" },
  exit: { label: "Stage exit", mode: "decide", threshold: 0.9, fallback: "Team lead decides" },
  cmdcheck: { label: "Command check", mode: "decide", threshold: 0.85, fallback: "Sent to you" },
  uicheck: { label: "UI check", mode: "decide", threshold: 0.85, fallback: "Sent to you" },
  rolestart: { label: "Role start", mode: "decide", threshold: 0.85, fallback: "Team lead decides" },
  stuck: { label: "Stuck or out of credits", mode: "decide", threshold: 0.8, fallback: "Escalate to you" },
};
const DecSub = { v: 0, subs: new Set<() => void>() };
window.addEventListener("factory:decisions", () => { DecSub.v++; DecSub.subs.forEach((f) => f()); });
function useDecisions(): Record<string, DecPoint> {
  useSyncExternalStore((f) => { DecSub.subs.add(f); return () => { DecSub.subs.delete(f); }; }, () => DecSub.v);
  return { ...DEC_DEFAULTS, ...((window as any).__factoryDecisions || {}) };
}
const decText = (p: DecPoint) => p.mode === "off" ? "Jev is off here. Instead: " + p.fallback + "."
  : p.mode === "advise" ? "Jev only advises (shown when sure at " + p.threshold.toFixed(2) + " or more). " + p.fallback + "."
  : "Decides when sure at " + p.threshold.toFixed(2) + " or more. Otherwise: " + p.fallback + ".";
/** A decision point shown read-only, with the way to change it. */
function DecRef({ id, from, pre = "" }: { id: string; from: string; pre?: string }) {
  const p = useDecisions()[id];
  const [msg, setMsg] = useState("");
  if (!p) return null;
  return <><div className="st-dec"><span className="st-dec-ic">◆</span><span className="st-dec-main"><b>Decision point: {p.label}</b><small>{pre}{decText(p)}</small></span><button className="st-link" onClick={() => { if (!factoryGo({ to: "settings", section: "decisions", from })) setMsg("Opens Settings › Decisions on the factory board."); }}>Settings › Decisions →</button></div>{msg && <small>{msg}</small>}</>;
}

// ----- Items in flight, per block (the same story as the board: Approvals, Runs, Activity). go: where the row leads.
type LiveItem = { item: string; title: string; meta: string; go: GoDetail };
const LIVE_ITEMS: Record<string, LiveItem[]> = {
  "development:plan": [{ item: "#51", title: "Intake through Orca automations", meta: "working · EGM round 2 · 40 min", go: { to: "run", id: "#51" } }],
  "development:pgate": [{ item: "#53", title: "Start team runs from an approved plan", meta: "needs you · plan at your gate", go: { to: "approvals", id: "#53" } }],
  "development:build": [{ item: "#36", title: "Rebrand Ensemble to Conductor", meta: "working · 4 of 11 tasks", go: { to: "run", id: "#36" } }],
  "support:tri": [{ item: "#43", title: "Dev load fails on .codegraph/daemon.sock", meta: "working · reproducing · 12 min", go: { to: "run", id: "#43" } }],
  "support:fix": [{ item: "#40", title: "Fork inventory fields still talk about rebasing", meta: "waiting · PR #61 checks running", go: { to: "run", id: "#40" } }],
  "support:qa": [{ item: "#46", title: "Reviewer effort not passed to the OMP agent", meta: "escalated · 2 failed rounds", go: { to: "approvals", id: "#46" } }],
};
function TeamSummary({ name, def, usedBy, live, onClose, onMissing }: { name: string; def: TeamT; usedBy: string[]; live?: Live; onClose(): void; onMissing(): void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return <div className="wf-modal-back" onClick={onClose}><div className="wf-modal" role="dialog" aria-modal="true" aria-label={"Team " + name} onClick={(e) => e.stopPropagation()}>
    <div className="wf-m-head"><span className="wf-icon" style={{ color: C.dev, background: C.dev + "22" }}>{people}</span><span><b className="wf-mono">{name}</b><small className="wf-mono">.conductor/teams/{name}.team.json</small></span><button className="wf-x" aria-label="Close" onClick={onClose}>✕</button></div>
    <div className="wf-m-meta">
      <span>Mode</span><span>{MODE_LABEL[def.mode]}</span>
      <span>Lead</span><span className="wf-mono">{full(def.lead)} · {def.lead.eff}</span>
      <span>Used by</span><span>{usedBy.length ? usedBy.join(", ") : "no stage yet"}</span>
      {live?.items ? <><span>Now</span><LiveChip live={live} show /></> : null}
    </div>
    <span className="wf-cap">Roles</span>
    <div className="wf-roles">{[{ ...def.lead, name: "lead" } as Runtime & { name: string }, ...def.roles].map((r, i) => <div key={i} className="wf-role wf-role-ro"><b className="wf-rname">{r.name}</b><span className="wf-mono wf-rmodel">{full(r)}</span><span className="wf-reff">{r.eff}</span><span className="wf-tags">{capOf(r, "skills").mode !== "off" || capOf(r, "mcp").mode !== "off" ? capChips(r) : <small className="wf-none">own setup</small>}</span></div>)}</div>
    {usedBy.length > 1 && <div className="wf-warn">{hand}<span>Shared by {usedBy.length} stages. An edit in Teams changes every stage that uses it.</span></div>}
    <div className="wf-m-foot"><small className="wf-note" style={{ flex: 1 }}>Teams are changed in one place: the Teams tab. Which team this stage uses is set in ✎ Edit flow.</small>
      <button className="wf-btn" onClick={onClose}>Close</button><button className="wf-btn primary" autoFocus onClick={() => { onClose(); if (!goToTeam(name, "Workstreams")) onMissing(); }}>Edit in Teams →</button></div>
  </div></div>;
}

// ----- Teams tab: team list, then the team editor (sections + role side panel)
/** The member being edited in the side panel: d is the draft, o the member as it was. Apply writes d into the team. */
type PanelT = { kind: "lead" | "role" | "cand"; i: number; d: any; o: any } | null;
const MODES: [ModeT, string, string, string[], string][] = [
  ["auto", "Auto", "The lead picks team or delegation mode for each request.", ["Picked per request", "Then kept for the session"], C.jev],
  ["team", "Team", "The lead first works out the request with you. Once you confirm the brief, members share a board, claim files and review each other's work.", ["Brief agreed first", "Shared board"], C.ok],
  ["delegation", "Delegation", "The lead splits each request; members work alone and report only to the lead.", ["Members work alone", "Report to the lead"], C.primary],
  ["none", "None", "No collaboration. The lead works alone and starts no members.", ["No members"], C.muted],
];
const AGENT_TONE: Record<string, string> = { claude: "#d97757", codex: "#e6e6e6", gemini: "#60a5fa", opencode: "#34d399", omp: "#f472b6" };
function Avatar({ agent }: { agent: string }) { const t = AGENT_TONE[agent] || C.muted; return <span className="tm-av" style={{ color: t, background: t + "1f", borderColor: t + "66" }}>{(AGL[agent] || agent).slice(0, 2)}</span>; }
/** Start-condition problems: waits for a role that is gone, waits for nothing, an empty condition, no command, or roles waiting on each other. */
function startProblems(t: TeamT): string[] {
  if (t.mode === "none") return [];
  const out: string[] = [];
  const names = t.roles.map((r) => r.name.trim());
  const waits: Record<string, string[]> = {};
  t.roles.forEach((r) => {
    const s = startOf(r), n = r.name.trim() || "A role";
    if (s.kind === "after") {
      if (!s.roles.length) out.push(n + " waits for another role, but none is picked.");
      s.roles.filter((x) => !names.includes(x)).forEach((x) => out.push(n + " waits for " + x + ", which is not a role in this team."));
      waits[n] = s.roles.filter((x) => names.includes(x));
    } else if (s.kind === "cond") {
      if (!s.text.trim()) out.push(n + " starts when a condition holds, but the condition is empty.");
      if (s.check === "command" && !(s as any).cmdId) out.push(n + "'s start check has no command picked.");
    }
  });
  const seen = new Set<string>(); const loop: string[] = [];
  const walk = (n: string, path: string[]): boolean => { if (path.includes(n)) { loop.push(...path.slice(path.indexOf(n)), n); return true; } if (seen.has(n)) return false; seen.add(n); return (waits[n] || []).some((x) => walk(x, [...path, n])); };
  for (const n of Object.keys(waits)) if (!loop.length) walk(n, []);
  if (loop.length) out.push("These roles wait on each other, so none of them starts: " + loop.join(" → ") + ".");
  return out;
}
function problemsOf(t: TeamT) {
  const p: { sec: string; text: string; err: boolean }[] = [];
  if (!t.display.trim()) p.push({ sec: "overview", text: "The team needs a name.", err: true });
  if (!t.goal.trim()) p.push({ sec: "overview", text: "Add a goal: it is the brief the lead works from.", err: true });
  const names = t.roles.map((r) => r.name.trim());
  t.roles.forEach((r, i) => { if (!r.name.trim()) p.push({ sec: "roles", text: "Role " + (i + 1) + " has no name.", err: true }); else if (names.indexOf(r.name.trim()) !== i) p.push({ sec: "roles", text: "Two roles are called " + r.name + ".", err: true }); });
  startProblems(t).forEach((x) => p.push({ sec: "roles", text: x, err: true }));
  uiMembers(t).filter((m) => !m.r.ui.testers.length).forEach((m) => p.push({ sec: "uitest", text: (m.r.name || "A role") + " has UI testing on but no UI tester.", err: true }));
  if (t.mode === "none" && t.roles.length) p.push({ sec: "collab", text: "None starts no members, so the fixed roles are not used.", err: false });
  return p;
}
const usedText = (n: string) => { const u = Shared.usage[n] || []; return u.length ? (u.length === 1 ? "1 stage" : u.length + " stages") : "unused"; };
/** The stages that use a team, as links to that stage in Workstreams. max: how many before "+N more". */
function UsedBy({ name, max = 0, onMsg }: { name: string; max?: number; onMsg(t: string): void }) {
  useShared();
  const refs = Shared.uses[name] || [];
  const [all, setAll] = useState(false);
  const shown = max && !all ? refs.slice(0, max) : refs;
  return <span className="tm-usedby">{shown.map((r, k) => <Fragment key={r.label + k}>{k ? ", " : ""}<button className="st-link" onClick={() => { if (!factoryGo({ to: "stage", ws: r.ws, id: r.id, from: "Teams" })) onMsg("Opens " + r.label + " in Workstreams on the factory board."); }}>{r.label}</button></Fragment>)}{shown.length < refs.length ? <button className="st-link" onClick={() => setAll(true)}>+{refs.length - shown.length} more</button> : null}</span>;
}

type PlanJob = { st: "planning" | "ready"; name: string; goal: string };
function TeamsApp() {
  useShared();
  const [open, setOpen] = useState<string | null>(() => { const f = Shared.focus; Shared.focus = null; return f && Shared.teams[f] ? f : null; });
  const [modal, setModal] = useState<null | { kind: "plan" }>(null);
  const [wiz, setWiz] = useState<WizInit | null>(null);
  const [job, setJob] = useState<PlanJob | null>(null);
  const [toast, setToast] = useState("");
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  useEffect(() => { const f = () => { if (Shared.focus && Shared.teams[Shared.focus]) { if (!wizRef.current) setOpen(Shared.focus); Shared.focus = null; } }; Shared.subs.add(f); return () => { Shared.subs.delete(f); }; }, []);
  const wizRef = useRef(wiz); wizRef.current = wiz;
  useHere("Teams", !wiz && open ? { to: "team", id: open } : undefined);
  // The board asks for a team's page (goTeam): open it, unless a team is being edited.
  useFactoryOpen((g) => {
    if (g.to !== "team" || !g.id) return false;
    if (!Shared.teams[g.id]) { flash("There is no team file called " + g.id + "."); return true; }
    if (wizRef.current) { flash("Finish or cancel the team you are editing, then open " + g.id + "."); return true; }
    setOpen(g.id); return true;
  });
  useEffect(() => { if (job?.st !== "planning") return; const t = setTimeout(() => setJob((j) => (j ? { ...j, st: "ready" } : j)), 2600); return () => clearTimeout(t); }, [job?.st]);
  const create = (name: string, team: TeamT) => { const was = !!wiz?.edit; Shared.teams = { ...Shared.teams, [name]: team }; bump(); setModal(null); setWiz(null); setOpen(name); flash(was ? "Saved .conductor/teams/" + name + ".team.json · runs already going keep the old team" : "Created .conductor/teams/" + name + ".team.json · unused until a stage picks it"); };
  return <div className="tm-app">
    {wiz ? <TeamWizard key={wiz.src + wiz.name} init={wiz} onCancel={() => setWiz(null)} onCreate={create} /> : open ? <TeamPage key={open} name={open} onBack={() => setOpen(null)} onSwitch={setOpen} flash={flash} onEdit={(k) => setWiz(wizInit("edit:" + open, k))} onDeleted={() => { setOpen(null); flash("Deleted the team file"); }} onCopy={() => setWiz(wizInit("copy:" + open))} />
      : <TeamListView onOpen={setOpen} onNew={(src) => setWiz(wizInit(src))} onPlan={() => setModal({ kind: "plan" })} job={job} onCancelJob={() => { setJob(null); flash("Planning cancelled. No team file was written."); }} onJob={() => { if (job?.st === "ready") { setJob(null); setWiz(wizInit("ai", undefined, job)); } }} />}
    {modal?.kind === "plan" && <PlanTeamModal onClose={() => setModal(null)} onPlan={(name, goal) => { setModal(null); setJob({ st: "planning", name, goal }); }} />}
    {toast && <div className="wf-toast" role="status" aria-live="polite">{toast}</div>}
  </div>;
}

function TeamListView({ onOpen, onNew, onPlan, job, onJob, onCancelJob }: { onOpen(n: string): void; onNew(src: string): void; onPlan(): void; job: PlanJob | null; onJob(): void; onCancelJob(): void }) {
  const names = Object.keys(Shared.teams);
  return <div className="tm-list">
    <header className="tm-head"><span className="wf-icon" style={{ color: C.dev, background: C.dev + "22", width: 32, height: 32 }}>{people}</span><span className="tm-head-t"><b>Teams</b><small>The Conductor teams in <code>.conductor/teams/</code>. Workstream stages pick from these. Open one to see it; Edit takes you through its steps.</small></span><span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => onNew("blank")}>+ New team</button><button className="wf-btn tm-ai" onClick={onPlan}>✦ Plan with AI</button></header>
    {job && <div className={"tm-job " + job.st} role="status">{job.st === "planning" ? <><span className="tm-spin" /><span>Planning <code>{job.name}.team.json</code>… an agent is reading the project and checking which agent CLIs you have.</span><small>about 2 min</small><button className="st-link" onClick={onCancelJob}>Cancel planning</button></> : <><span style={{ color: C.ok }}>✓</span><span><code>{job.name}.team.json</code> is ready. Open it to check it step by step before it is created.</span><button className="st-link" onClick={onJob}>Open it →</button></>}</div>}
    {names.length ? <div className="tm-grid">{names.map((n) => { const t = Shared.teams[n]; const u = Shared.usage[n] || []; return <button key={n} className="tm-card" onClick={() => onOpen(n)}>
      <span className="tm-card-top"><b className="wf-mono">{n}</b><span className={"tm-used" + (u.length ? "" : " un")}>{usedText(n)}</span></span>
      <span className="tm-disp">{t.display}</span>
      <span className="tm-meta">{MODE_LABEL[t.mode]} · <span className="wf-mono">{full(t.lead)}</span> · {t.lead.eff}</span>
      <span className="tm-meta">{plural(t.roles.length, "role")} · {plural(t.cands.length, "candidate")}</span>
      <span className="tm-where" title={u.join(", ")}>{u.length ? u.slice(0, 2).join(", ") + (u.length > 2 ? " +" + (u.length - 2) + " more" : "") : "Not used by any stage"}</span>
    </button>; })}</div> : <div className="tm-empty">No teams in <code>.conductor/teams/</code> yet. Start with + New team or ✦ Plan with AI, or copy a preset below.</div>}
    <span className="wf-cap" style={{ marginTop: 6 }}>Presets <small>· copy one into the project, then change it</small></span>
    <div className="tm-presets">{Object.entries(PRESETS).map(([k, p]) => <div key={k} className="tm-preset"><Avatar agent={p.team.lead.agent} /><span><b>{p.team.display}</b><small>{presetDesc(p.team)} · {p.where}</small></span><span style={{ flex: 1 }} /><button className="wf-btn" aria-label={"Copy " + p.team.display + " to project"} onClick={() => onNew(k)}>Copy to project</button></div>)}</div>
  </div>;
}

const fileErr = (name: string) => !name ? "Pick a file name." : !/^[a-z0-9][a-z0-9-]*$/.test(name) ? "Use lowercase letters, digits and dashes." : Shared.teams[name] ? "A team with this name exists." : "";
const AI_GOAL = "Review UI changes in the panel and run report: check them in the harness, compare with the design canvas, and report what is off.";
function PlanTeamModal({ onClose, onPlan }: { onClose(): void; onPlan(name: string, goal: string): void }) {
  const [goal, setGoal] = useState(AI_GOAL);
  const [name, setName] = useState("ui-review");
  const err = fileErr(name);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, [onClose]);
  return <div className="wf-modal-back" onClick={onClose}><div className="wf-modal tm-modal" role="dialog" aria-modal="true" aria-label="Plan a team with AI" onClick={(e) => e.stopPropagation()}>
    <div className="wf-m-head"><b style={{ fontSize: 15 }}>✦ Plan a team with AI</b><span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close" onClick={onClose}>✕</button></div>
    <small className="wf-note">An agent reads this project, checks which agent CLIs you have, and writes a team file. It shows at the top of the list while it runs.</small>
    <label className="tm-f">Goal (optional)<textarea rows={4} autoFocus value={goal} onChange={(e) => setGoal(e.target.value)} /><small>The planner builds the roles from this. Empty: it plans from the project alone.</small></label>
    <label className="tm-f">File name<input value={name} onChange={(e) => setName(e.target.value.trim())} /><small className={err ? "tm-err" : ""}>{err || "Saved as .conductor/teams/" + name + ".team.json once you create it."}</small></label>
    <label className="tm-f">Planner<select defaultValue="claude/opus-5.5">{ALL_MODELS.map((m) => <option key={m}>{m}</option>)}</select><small>Defaults to the Planner role in Settings › Agents.</small></label>
    <div className="wf-m-foot"><span style={{ flex: 1 }} /><button className="wf-btn" onClick={onClose}>Cancel</button><button className="wf-btn primary" disabled={!!err} onClick={() => onPlan(name, goal.trim())}>✦ Plan</button></div>
  </div></div>;
}


const stepErr = (t: TeamT, nameErr: string) => (k: string): string => k === "start" ? (nameErr || (!t.display.trim() ? "Give the team a name." : "")) : k === "goal" ? (!t.goal.trim() ? "Write the goal: the lead works from it." : "") : k === "roles" ? (t.roles.some((r) => !r.name.trim()) ? "Every role needs a name." : new Set(t.roles.map((r) => r.name.trim())).size !== t.roles.length ? "Two roles have the same name." : startProblems(t)[0] || "") : k === "uitest" ? ((m) => (m ? "Pick a UI tester for " + (m.r.name || "the new role") + "." : ""))(uiMembers(t).find((m) => !m.r.ui.testers.length)) : "";
const STEP_KEYS: Record<string, (t: TeamT) => unknown> = { start: (t) => t.display, goal: (t) => t.goal, collab: (t) => [t.mode, t.lang], lead: (t) => t.lead, roles: (t) => t.roles, cands: (t) => t.cands, uitest: (t) => uiMembers(t).map((m) => [m.r.name, m.r.ui]) };
const stepChanged = (a: TeamT, b: TeamT, k: string) => !!STEP_KEYS[k] && JSON.stringify(STEP_KEYS[k](a)) !== JSON.stringify(STEP_KEYS[k](b));
function TeamBlocks({ t, name, errOf, onEdit, changed }: { t: TeamT; name: string; errOf(k: string): string; onEdit(k: string): void; changed?(k: string): boolean }) {
  const Sum = ({ k, label, children }: { k: string; label: string; children: React.ReactNode }) => <div className="tz-sum"><span className="tz-sum-h"><b>{label}</b>{changed?.(k) ? <span className="tz-chg">changed</span> : null}{errOf(k) ? <span className="tz-bad">{errOf(k)}</span> : null}<button className="tm-back" aria-label={"Edit " + label} onClick={() => onEdit(k)}>Edit</button></span>{children}</div>;
  return <>
    <Sum k="start" label="Name"><span><b>{t.display || "(no name)"}</b> · <code>.conductor/teams/{name}.team.json</code></span></Sum>
    <Sum k="goal" label="Goal"><span className="tz-goal">{t.goal || "(empty)"}</span></Sum>
    <Sum k="collab" label="Collaboration"><span>{MODE_LABEL[t.mode]} · agent language: {t.lang === "orca" ? "same as Orca" : "English"}</span></Sum>
    <Sum k="lead" label="Lead"><span className="tz-line"><Avatar agent={t.lead.agent} /><span className="wf-mono">{full(t.lead)} · {t.lead.eff}</span><span className="tm-surf">{t.lead.surface === "chat" ? "Chat" : "Terminal"}</span>{t.lead.fallback ? <span className="tm-fb">↺ {t.lead.fallback}</span> : null}{capChips(t.lead)}</span>{(t.lead as any).instr ? <span className="tm-hint">“{(t.lead as any).instr}”</span> : null}</Sum>
    {t.mode !== "none" && <Sum k="roles" label={"Fixed roles · " + t.roles.length}>{t.roles.length ? t.roles.map((r, i) => <span key={i} className="tz-line"><Avatar agent={r.agent} /><b>{r.name}</b> <span className="wf-mono">{full(r)} · {r.eff}</span>{r.fallback ? <span className="tm-fb">↺ {r.fallback}</span> : null}{capChips(r)}{r.folders.map((f) => <span key={f} className="tm-folder">{f}</span>)}{startLabel(startOf(r)) && <span className="tm-start">▶ {startLabel(startOf(r))}</span>}</span>) : <span className="tm-hint">None: the lead works alone.</span>}</Sum>}
    {t.mode !== "none" && <Sum k="cands" label={"Candidates · " + t.cands.length}>{t.cands.length ? t.cands.map((r, i) => <span key={i} className="tz-line"><Avatar agent={r.agent} /><b>{r.name}</b> <span className="wf-mono">{full(r)}</span> <span className="tm-hint">{r.notes}</span></span>) : <span className="tm-hint">None.</span>}</Sum>}
    {uiMembers(t).length ? <Sum k="uitest" label={"UI testing · " + uiMembers(t).length}>{uiMembers(t).map((m) => <span key={m.kind + m.i} className="tz-line"><Avatar agent={m.r.agent} /><b>{m.r.name}</b>{m.kind === "cand" ? <span className="tm-hint">candidate</span> : null}{m.r.ui.testers.length ? (m.r.ui.testers as string[]).map((id) => { const x = uiTool(id); return x ? <UiChip key={id} t={x} agent={m.r.agent} /> : null; }) : <span className="tz-bad">no UI tester yet</span>}</span>)}<span className="tm-hint">Tests {UiApp.url}. Screenshots go to the run report and the approval card.</span></Sum> : null}
  </>;
}
/** A team's page: read-only. Every change goes through the wizard in edit mode. */
function TeamPage({ name, onBack, onSwitch, onEdit, onCopy, onDeleted, flash }: { name: string; onBack(): void; onSwitch(n: string): void; onEdit(step: string): void; onCopy(): void; onDeleted(): void; flash(t: string): void }) {
  const t = Shared.teams[name];
  const u = Shared.usage[name] || [];
  const errOf = stepErr(t, "");
  const probs = problemsOf(t); const errs = probs.filter((p) => p.err); const warns = probs.filter((p) => !p.err);
  const [del, setDel] = useState(false);
  const [pre, setPre] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [msg, setMsg] = useState("");
  const preKey = "mine-" + slug(pre || "");
  const preErr = pre === null ? "" : !pre.trim() ? "Give the preset a name." : Object.entries(PRESETS).some(([k, p]) => k === preKey || p.team.display.toLowerCase() === pre.trim().toLowerCase()) ? "A preset with this name exists." : "";
  const savePreset = () => { if (pre === null || preErr) return; PRESETS[preKey] = { file: slug(pre) || name, where: "Saved by you", team: { ...clone(t), display: pre.trim() } }; bump(); setPre(null); flash("Saved preset “" + pre.trim() + "” · it shows under Presets in every project"); };
  return <div className="tm-ed">
    <header className="tm-bar">
      <button className="tm-back" onClick={onBack}>← Teams</button><span className="tm-crumb">›</span>
      <select className="tm-pick" value={name} onChange={(e) => onSwitch(e.target.value)} aria-label="Switch team">{Object.keys(Shared.teams).map((n) => <option key={n} value={n}>{Shared.teams[n].display} · {n}</option>)}</select>
      <span className={"tm-used" + (u.length ? "" : " un")}>{usedText(name)}</span>
      <span style={{ flex: 1 }} />
      <span className={"tm-valid" + (errs.length ? " bad" : warns.length ? " warn" : "")}>{errs.length ? plural(errs.length, "problem") : "✓ Valid" + (warns.length ? " · " + plural(warns.length, "warning") : "")}</span>
      <button className="wf-btn" onClick={() => onEdit("start")}>✎ Edit team</button>
      <button className="wf-btn" aria-expanded={pre !== null} onClick={() => setPre(pre === null ? t.display : null)}>☆ Save as preset</button>
      <button className="wf-btn primary" disabled={!!errs.length} onClick={() => setStarted(true)}>▷ Start a session</button>
    </header>
    {pre !== null && <div className="tm-leave tm-preset-save"><label className="tm-f"><span>Preset name</span><input autoFocus value={pre} onChange={(e) => setPre(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") savePreset(); if (e.key === "Escape") setPre(null); }} /></label>
      <small className={preErr ? "tm-err" : ""}>{preErr || "This demo saves the preset only in the canvas. In Orca, Conductor presets appear under Presets in every project."}</small>
      <span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setPre(null)}>Cancel</button><button className="wf-btn primary" disabled={!!preErr} onClick={savePreset}>Save preset</button></div>}
    <div className="tm-main"><div className="tm-body tz-body">
      <section className="tm-sec"><h3>{t.display}</h3><p>Read-only. Edit opens the steps; saving there writes <code>.conductor/teams/{name}.team.json</code>.</p>
        {started && <div className="tm-started" role="status"><span>▷ Session started with <b className="wf-mono">{name}</b>. The lead opens and asks for the request. It shows in Runs as a one-off run.</span><button className="st-link" onClick={() => { if (!factoryGo({ to: "runs", from: "Teams" })) setMsg("Opens Runs on the factory board."); }}>Open session →</button></div>}
        <div className="tm-kv"><span>Used by</span><span>{u.length ? <UsedBy name={name} onMsg={setMsg} /> : "No stage yet. Pick it for a stage in Workstreams: ✎ Edit flow, then select a team block."}</span></div>
        {msg && <small className="wf-note" role="status">{msg}</small>}
        {probs.map((p, k) => <div key={k} className={"tm-prob" + (p.err ? "" : " warn")}>{p.text}</div>)}
        {errs.length ? <small className="wf-note">Start a session is off until {errs.length === 1 ? "this problem is" : "these problems are"} fixed. Edit the team to fix {errs.length === 1 ? "it" : "them"}.</small> : null}
        <TeamBlocks t={t} name={name} errOf={errOf} onEdit={onEdit} />
        <span className="tm-row-actions"><button className="wf-btn" onClick={onCopy}>Copy as new team</button>{!del && <button className="wf-del" disabled={!!u.length} aria-describedby={u.length ? "tm-del-why" : undefined} onClick={() => setDel(true)}>Delete team</button>}{del && <span className="tm-confirm">Delete .conductor/teams/{name}.team.json?<button className="wf-btn" onClick={() => setDel(false)}>Keep it</button><button className="wf-del" onClick={() => { const n = { ...Shared.teams }; delete n[name]; Shared.teams = n; bump(); onDeleted(); }}>Delete</button></span>}</span>
        {u.length ? <small className="wf-note" id="tm-del-why">Delete is off: a stage uses this team. Pick another team for <UsedBy name={name} onMsg={setMsg} /> first.</small> : null}
        <small className="wf-note">The factory reads this file again when a stage starts, so runs already going keep the old team.</small>
      </section>
    </div></div>
  </div>;
}
const WSTEPS: [string, string][] = [["start", "Start"], ["goal", "Goal"], ["collab", "Collaboration"], ["lead", "Lead"], ["roles", "Fixed roles"], ["cands", "Candidates"], ["uitest", "UI testing"], ["review", "Review"]];
type WizInit = { name: string; src: string; team: TeamT; at?: string; edit?: boolean };
function wizInit(src: string, at?: string, ai?: { name: string; goal: string }): WizInit {
  if (src.startsWith("edit:")) { const n = src.slice(5); return { name: n, src, team: clone(Shared.teams[n]), at: at || "start", edit: true }; }
  if (src.startsWith("copy:")) { const from = src.slice(5); const t = clone(Shared.teams[from]); return { name: from + "-copy", src, team: { ...t, display: t.display + " copy" } }; }
  if (src === "ai") return { name: ai?.name || "ui-review", src, at: "review", team: { display: "UI review team", mode: "team", lang: "orca", goal: ai?.goal || AI_GOAL, lead: rt("claude/sonnet-5.5", "medium", ["impeccable"]), roles: [{ ...role("checker", "claude/sonnet-5.5", "medium", ["impeccable", "orca-cli"], ["dev/"], "Open each changed view in the harness and compare it with the canvas."), ui: { on: true, testers: ["orca-browser", "playwright-skill"] } }, role("reporter", "claude/haiku-5.5", "low", [], [], "Write up what is off, with screenshots.")], cands: [] } };
  if (PRESETS[src]) return { name: PRESETS[src].file, src, team: clone(PRESETS[src].team) };
  return { name: "", src: "blank", team: { display: "", goal: "", mode: "auto", lang: "orca", lead: rt("claude/opus-5.5", "medium", [], "claude/sonnet-5.5"), roles: [], cands: [] } };
}
const panelOf = (kind: "lead" | "role" | "cand", i: number, r: any): PanelT => ({ kind, i, d: clone(r), o: clone(r) });
/** Writes a panel's draft into the team. A renamed role keeps the roles that wait for it pointing at it. */
function applyPanel(t: TeamT, p: NonNullable<PanelT>): TeamT {
  if (p.kind === "lead") return { ...t, lead: p.d };
  const key = p.kind === "role" ? "roles" : "cands";
  let nt = { ...t, [key]: (t as any)[key].map((x: any, k: number) => (k === p.i ? p.d : x)) } as TeamT;
  const was = (p.o.name || "").trim(), now = (p.d.name || "").trim();
  if (p.kind === "role" && was && now && was !== now) nt = { ...nt, roles: nt.roles.map((r) => { const s = startOf(r); return s.kind === "after" && s.roles.includes(was) ? { ...r, start: { ...s, roles: s.roles.map((x) => (x === was ? now : x)) } } : r; }) };
  return nt;
}
function TeamWizard({ init, onCancel, onCreate }: { init: WizInit; onCancel(): void; onCreate(name: string, t: TeamT): void }) {
  useShared();
  const edit = !!init.edit;
  const [leave, setLeave] = useState(false);
  const [name, setName] = useState(init.name);
  const [from, setFrom] = useState(init.src);
  const [base, setBase] = useState<TeamT>(init.team);
  const [swap, setSwap] = useState<string | null>(null);
  const [t, setT] = useState<TeamT>(init.team);
  const [step, setStep] = useState(init.at || "start");
  const [seen, setSeen] = useState<Set<string>>(() => new Set(init.at ? WSTEPS.map(([k]) => k) : ["start"]));
  const [panel, setPanel] = useState<PanelT>(() => (init.at === "lead" ? panelOf("lead", 0, init.team.lead) : null));
  const [ask, setAsk] = useState<null | { go: (nt: TeamT) => void }>(null);
  const [wmsg, setWmsg] = useState("");
  const [hi, setHi] = useState("");
  const flashW = (x: string) => { setWmsg(x); setTimeout(() => setWmsg(""), 3600); };
  const steps = WSTEPS.filter(([k]) => !(k === "roles" && t.mode === "none") && !(k === "cands" && t.mode === "none") && !(k === "uitest" && !uiMembers(t).length));
  const idx0 = steps.findIndex(([k]) => k === step);
  const idx = idx0 < 0 ? steps.length - 1 : idx0;
  useEffect(() => { if (idx0 < 0) setStep("review"); }, [idx0]);
  // The UI testing step comes and goes with the roles' UI testing switch: say so, and mark the step for a moment.
  const hasUi = uiMembers(t).length > 0;
  const hadUi = useRef(hasUi);
  useEffect(() => {
    if (hadUi.current === hasUi) return; hadUi.current = hasUi;
    if (hasUi) { flashW("UI testing is on, so the step UI testing was added. Pick the testers there."); setHi("uitest"); const x = setTimeout(() => setHi(""), 2600); return () => clearTimeout(x); }
    flashW("No role has UI testing on now, so the UI testing step is gone.");
  }, [hasUi]);
  const nameErr = edit ? "" : fileErr(name);
  const errOf = stepErr(t, nameErr);
  const changed = (k: string) => edit && stepChanged(t, init.team, k);
  const dirty = edit && JSON.stringify(t) !== JSON.stringify(init.team);
  const panelDirty = !!panel && JSON.stringify(panel.d) !== JSON.stringify(panel.o);
  const unsaved = edit ? dirty : init.src === "ai" || from !== init.src || JSON.stringify(t) !== JSON.stringify(init.team);
  const pname = (p: NonNullable<PanelT>) => (p.kind === "lead" ? "the lead" : p.d.name || p.o.name || "this member");
  /** Runs fn now, or first asks to apply or discard the open panel's changes. fn gets the team as it ends up. */
  const guard = (fn: (nt: TeamT) => void) => { if (panelDirty) setAsk({ go: fn }); else fn(t); };
  const cancel = () => { if (unsaved || panelDirty) setLeave(true); else onCancel(); };
  const err = errOf(step);
  const goTo = (k: string, tt: TeamT = t) => { setStep(k); setSeen((s) => new Set([...s, k])); setPanel(k === "lead" ? panelOf("lead", 0, tt.lead) : null); };
  const next = () => guard((nt) => { if (stepErr(nt, nameErr)(step)) return; if (idx < steps.length - 1) goTo(steps[idx + 1][0], nt); });
  const back = () => guard((nt) => { if (idx > 0) goTo(steps[idx - 1][0], nt); });
  const doPick = (k: string) => { setFrom(k); setSwap(null); const w = wizInit(k); const nt = { ...w.team, display: k === "blank" ? t.display : w.team.display }; setT(nt); setBase(nt); if (k !== "blank") setName(w.name); };
  const pickFrom = (k: string) => { if (k === from) return; const bare = (x: TeamT) => JSON.stringify({ ...x, display: "" }); if (bare(t) !== bare(base)) setSwap(k); else doPick(k); };
  const uniq = (b: string, taken: string[]) => { let n = b, k = 2; while (taken.includes(n)) n = b + "-" + k++; return n; };
  const addMember = (kind: "role" | "cand") => guard((nt) => { const m: any = kind === "role" ? role(uniq("member", nt.roles.map((r) => r.name)), "claude/sonnet-5.5", "medium") : cand(uniq("helper", nt.cands.map((c) => c.name)), "claude/sonnet-5.5", "medium", ""); const list = [...(kind === "role" ? nt.roles : nt.cands), m]; setT({ ...nt, [kind === "role" ? "roles" : "cands"]: list }); setPanel(panelOf(kind, list.length - 1, m)); });
  const applyM = () => { if (!panel) return; setT(applyPanel(t, panel)); setPanel(null); };
  const removeM = () => {
    if (!panel || panel.kind === "lead") return;
    const key = panel.kind === "role" ? "roles" : "cands";
    let nt = { ...t, [key]: (t as any)[key].filter((_: any, k: number) => k !== panel.i) } as TeamT;
    const gone = (panel.o.name || "").trim(); const freed: string[] = [];
    if (panel.kind === "role" && gone) nt = { ...nt, roles: nt.roles.map((r) => { const s = startOf(r); if (s.kind !== "after" || !s.roles.includes(gone)) return r; freed.push(r.name); return { ...r, start: { ...s, roles: s.roles.filter((x) => x !== gone) } }; }) };
    setT(nt); setPanel(null);
    flashW("Removed " + (gone || "the member") + "." + (freed.length ? " " + freed.join(" and ") + (freed.length > 1 ? " no longer wait" : " no longer waits") + " for it; check " + (freed.length > 1 ? "their" : "its") + " start." : ""));
  };
  const dupM = () => { if (!panel || panel.kind === "lead") return; const nt = applyPanel(t, panel); const key = panel.kind === "role" ? "roles" : "cands"; const list = [...(nt as any)[key]]; const c = { ...clone(panel.d), name: uniq(panel.d.name, list.map((x: any) => x.name)) }; list.splice(panel.i + 1, 0, c); setT({ ...nt, [key]: list }); setPanel(panelOf(panel.kind, panel.i + 1, c)); };
  const allErr = steps.map(([k]) => errOf(k)).find(Boolean);
  const save = () => guard((nt) => onCreate(name, nt));
  const mRow = (r: any, kind: "lead" | "role" | "cand", i: number) => <button key={kind + i} className={"tm-row" + (panel && panel.kind === kind && panel.i === i ? " on" : "")} aria-label={"Edit " + (kind === "lead" ? "the lead" : (r.name || "member " + (i + 1)))} onClick={() => guard((nt) => setPanel(panelOf(kind, i, kind === "lead" ? nt.lead : (kind === "role" ? nt.roles : nt.cands)[i])))}><Avatar agent={r.agent} /><span className="tm-row-main"><span className="tm-row-top"><b>{kind === "lead" ? "lead" : r.name || "(no name)"}</b><span className="wf-mono tm-rm">{full(r)}</span><span className="tm-eff">{r.eff}</span>{r.fallback && <span className="tm-fb">↺ {r.fallback}</span>}{kind === "role" && startLabel(startOf(r)) && <span className="tm-start">▶ {startLabel(startOf(r))}</span>}</span><span className="tm-row-sub">{capChips(r)}{(r.folders || []).map((f: string) => <span key={f} className="tm-folder">{f}</span>)}{r.instr ? <span className="tm-hint">“{r.instr.slice(0, 60)}{r.instr.length > 60 ? "…" : ""}”</span> : null}{r.notes ? <span className="tm-hint">when: {r.notes.slice(0, 60)}</span> : null}</span></span><span className="tm-chev">›</span></button>;
  const cards: [string, string, string][] = [["blank", "Blank team", "A lead and nothing else. You add the rest step by step."], ...Object.entries(PRESETS).map(([k, p]) => [k, p.team.display, "Preset · " + presetDesc(p.team)] as [string, string, string])];
  const cardName = (k: string) => (k.startsWith("copy:") ? "Copy of " + k.slice(5) : cards.find((c) => c[0] === k)?.[1] || k);
  const saveFix = allErr ? "Fix: " + allErr : "";
  const usedRefs = edit ? Shared.uses[name] || [] : [];
  return <div className="tm-ed">
    <header className="tm-bar"><button className="tm-back" onClick={cancel}>{edit ? "← " + init.team.display : "← Teams"}</button><span className="tm-crumb">›</span><b>{edit ? "Edit team" : init.src === "ai" ? "Check the planned team" : "New team"}</b>{name && <code>.conductor/teams/{name}.team.json</code>}{(edit ? dirty : unsaved) && <span className="tz-chg">{edit ? "unsaved changes" : "not created yet"}</span>}<span style={{ flex: 1 }} /><button className="wf-btn" onClick={cancel}>Cancel</button></header>
    {leave && <div className="tm-leave" role="alert">{edit ? "Discard your changes to " + name + "?" : init.src === "ai" ? "Discard the planned team " + name + "? It is not created yet." : "Discard this new team? It is not created yet."}<span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setLeave(false)}>Keep editing</button><button className="wf-btn" onClick={onCancel}>Discard</button>{edit && <>{saveFix && <span className="tz-bad">{saveFix}</span>}<button className="wf-btn primary" disabled={!!allErr} onClick={() => onCreate(name, panel ? applyPanel(t, panel) : t)}>Save changes</button></>}</div>}
    {ask && panel && <div className="tm-leave" role="alert">You changed {pname(panel)} in the side panel. Apply the changes first?<span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setAsk(null)}>Keep editing</button><button className="wf-btn" onClick={() => { const go = ask.go; setAsk(null); setPanel(null); go(t); }}>Discard them</button><button className="wf-btn primary" onClick={() => { const go = ask.go; const nt = applyPanel(t, panel); setAsk(null); setT(nt); setPanel(null); go(nt); }}>Apply</button></div>}
    {swap && <div className="tm-leave" role="alert">Start from {cardName(swap)}? It replaces what you set up so far.<span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setSwap(null)}>Keep mine</button><button className="wf-btn primary" onClick={() => doPick(swap)}>Replace</button></div>}
    <ol className="tz-steps">{steps.map(([k, l], i) => { const done = seen.has(k) && !errOf(k) && k !== step; const bad = seen.has(k) && k !== step && !!errOf(k); return <li key={k}><button className={"tz-step" + (k === step ? " on" : "") + (done ? " done" : "") + (bad ? " bad" : "") + (hi === k ? " hi" : "")} aria-current={k === step ? "step" : undefined} disabled={!seen.has(k) && i > idx} onClick={() => { if (k !== step) guard((nt) => goTo(k, nt)); }}><span className="tz-num">{bad ? "!" : done ? "✓" : i + 1}</span>{k === "start" && edit ? "Name" : l}{k === "cands" ? <small> optional</small> : null}{hi === k ? <small className="tz-newstep"> added</small> : null}{changed(k) ? <span className="tz-dot" title="Changed" /> : null}</button></li>; })}</ol>
    <div className="tm-main">
      <div className="tm-body tz-body">
        {step === "start" && <section className="tm-sec"><h3>{edit ? "Name" : "Start"}</h3><p>{edit ? "The team's display name. The file name stays the same." : "Name the team and pick where it starts from. You can change everything in the next steps."}</p>
          <div className="tz-two"><label className="tm-f">Team name<input value={t.display} placeholder="Docs review team" onChange={(e) => { const d = e.target.value; setT({ ...t, display: d }); if (from === "blank" && (!name || name === slug(t.display))) setName(slug(d)); }} /></label>
          <label className="tm-f">File name<input value={name} readOnly={edit} onChange={(e) => setName(e.target.value.trim())} /><small className={nameErr ? "tm-err" : ""}>{nameErr || (edit ? "The file name stays; use Copy as new team for another file." : "Saved as .conductor/teams/" + name + ".team.json")}</small></label></div>
          {!edit && <div className="tm-f">Start from<div className="tz-from">{cards.map(([k, l, d]) => <button key={k} className={"tz-card" + (from === k ? " on" : "")} aria-pressed={from === k} onClick={() => pickFrom(k)}><b>{l}</b><small>{d}</small></button>)}{init.src.startsWith("copy:") && <button className={"tz-card" + (from === init.src ? " on" : "")} aria-pressed={from === init.src} onClick={() => pickFrom(init.src)}><b>Copy of {init.src.slice(5)}</b><small>Everything from that team; the original stays as it is.</small></button>}</div><small>Presets are the same list as under Presets on the Teams page.</small></div>}
        </section>}
        {step === "goal" && <section className="tm-sec"><h3>Goal</h3><p>The brief the lead works from on every request: what the team is for, what is settled, and where it must stop.</p>
          <AiText kind="goal" className="tm-goal" rows={9} value={t.goal} placeholder="For example: Write or update the docs the request names, matched to the code as it is now. Never change code." onChange={(v) => setT({ ...t, goal: v })} label="Goal" extra={<small className="wf-note">{t.goal.trim().split(/\s+/).filter(Boolean).length} words</small>} /></section>}
        {step === "collab" && <section className="tm-sec"><h3>Collaboration</h3><p>How the lead runs a request. A session can pick another mode when it starts.</p>
          <div className="tm-modes">{MODES.map(([k, l, desc, tags, tone]) => <button key={k} className={"tm-mode" + (t.mode === k ? " on" : "")} aria-pressed={t.mode === k} onClick={() => setT({ ...t, mode: k })}><span className="tm-mode-top"><span className="tm-mode-ic" style={{ color: tone, background: tone + "22" }}>{people}</span><b>{l}</b><span className="tm-radio">{t.mode === k ? "●" : ""}</span></span><span className="tm-mode-d">{desc}</span><span className="tm-mode-tags">{tags.map((x) => <span key={x}>{x}</span>)}</span></button>)}</div>
          {t.mode === "none" && <div className="tm-prob warn">None starts no members, so the Fixed roles and Candidates steps are skipped.</div>}
          <div className="tm-lang"><span><b>Agent language</b><small>The language of the agents' instructions, replies, briefs and board posts.</small></span><Seg label="Agent language" value={t.lang} options={[["orca", "Same as Orca"], ["en", "English"]]} onChange={(v) => setT({ ...t, lang: v })} /></div></section>}
        {step === "lead" && <section className="tm-sec tz-narrow"><h3>The lead</h3><p>The lead is the agent you talk to. It works out the request, hands out the work and brings the results together.</p>
          {mRow(t.lead, "lead", 0)}
          <small className="wf-note">Its settings open in the side panel. Apply keeps them, the same as for a role.</small></section>}
        {step === "roles" && <section className="tm-sec"><div className="tm-sec-h"><span><h3>Fixed roles <span className="tm-ncount">{t.roles.length}</span></h3><p>Members with a set job and set folders. The lead starts them when a request needs them. Tap a role to edit it.</p></span><button className="wf-btn" onClick={() => addMember("role")}>+ Add role</button></div>
          {t.roles.length ? t.roles.map((r, i) => mRow(r, "role", i)) : <div className="tm-empty">No roles yet. Add one, or go on: the lead then works alone.</div>}</section>}
        {step === "cands" && <section className="tm-sec"><div className="tm-sec-h"><span><h3>Candidates <span className="tm-ncount">{t.cands.length}</span></h3><p>Optional. Members the lead may add when the work needs them, with notes on when.</p></span><button className="wf-btn" onClick={() => addMember("cand")}>+ Add candidate</button></div>
          {t.cands.length ? t.cands.map((r, i) => mRow(r, "cand", i)) : <div className="tm-empty">None. Skip this step if the fixed roles cover the work.</div>}</section>}
        {step === "uitest" && <section className="tm-sec"><h3>UI testing <span className="tm-ncount">{uiMembers(t).length}</span></h3><p>This step shows because {uiMembers(t).length === 1 ? "one role has" : uiMembers(t).length + " roles have"} UI testing on. Pick how each one opens and drives the app: an Orca built-in, an agent skill, an MCP server or a command.</p>
          <div className="ui-appline"><span>◉</span><span><b>App under test</b><small><code>{UiApp.url}</code> · started with {cmdById(UiApp.start)?.name || "no command yet"} · screenshots {UiApp.shots === "steps" ? "every step" : UiApp.shots === "fail" ? "on failures" : "at the end"}. The same for every team; change it in Settings › UI testing.</small></span><button className="st-link" onClick={() => { if (!goToSettings("uitest", "Teams")) flashW("Opens Settings › UI testing on the factory board."); }}>Settings › UI testing →</button></div>
          {uiMembers(t).map((m) => <div key={m.kind + m.i} className="ui-card"><div className="ui-card-h"><Avatar agent={m.r.agent} /><b>{m.r.name || "(no name)"}</b><span className="wf-mono tm-rm">{full(m.r)}</span>{m.kind === "cand" ? <span className="tm-pill">candidate</span> : null}<span style={{ flex: 1 }} /><button className="tm-back" onClick={() => setT({ ...t, [m.kind === "role" ? "roles" : "cands"]: (m.kind === "role" ? t.roles : t.cands).map((x: any, k: number) => (k === m.i ? { ...x, ui: { ...x.ui, on: false } } : x)) } as TeamT)}>Turn UI testing off</button></div>
            <UiPicker v={m.r} set={(p: any) => setT((o) => ({ ...o, [m.kind === "role" ? "roles" : "cands"]: ((m.kind === "role" ? o.roles : o.cands) as any[]).map((x, k) => (k === m.i ? { ...x, ...p } : x)) } as TeamT))} /></div>)}
        </section>}
        {step === "review" && <section className="tm-sec"><h3>Review</h3><p>{edit ? "Check your changes, then save. Blocks marked changed differ from the saved file." : "Check the team, then create it. It shows as unused until a workstream stage picks it."}</p>
          {edit && <div className="tm-kv"><span>Used by</span><span>{usedRefs.length ? <><UsedBy name={name} onMsg={flashW} /><small className="wf-note"> · saving changes the next run of {usedRefs.length === 1 ? "this stage" : "each of these stages"}</small></> : "No stage yet."}</span></div>}
          <TeamBlocks t={t} name={name} errOf={errOf} onEdit={(k) => guard((nt) => goTo(k, nt))} changed={changed} />
        </section>}
      </div>
      {panel && <RolePanel key={panel.kind + panel.i} panel={panel} set={(p: any) => setPanel((o) => (o ? { ...o, d: { ...o.d, ...p } } : o))} others={t.roles.filter((_, k) => !(panel.kind === "role" && k === panel.i)).map((r) => r.name)} dirty={panelDirty} onClose={() => guard(() => setPanel(null))} onDiscard={() => setPanel(null)} onApply={applyM} onDup={dupM} onRemove={removeM} />}
    </div>
    <footer className="tz-foot">{err && <span className="tz-bad">{err}</span>}<span style={{ flex: 1 }} /><span className="tz-of">Step {idx + 1} of {steps.length}</span>
      <button className="wf-btn" disabled={idx === 0} onClick={back}>← Back</button>
      {step === "cands" && !t.cands.length && <button className="wf-btn" onClick={next}>Skip</button>}
      {edit ? <>{step !== "review" && <button className="wf-btn" disabled={!!err} onClick={next}>Next →</button>}{usedRefs.length ? <small className="tz-of">Used by <UsedBy name={name} max={2} onMsg={flashW} /></small> : null}{saveFix && saveFix !== "Fix: " + err ? <span className="tz-bad">{saveFix}</span> : !dirty && !panelDirty ? <span className="tz-of">No changes yet</span> : null}<button className="wf-btn primary" disabled={(!dirty && !panelDirty) || !!allErr} onClick={save}>Save changes</button></> : step === "review" ? <>{saveFix && saveFix !== "Fix: " + err ? <span className="tz-bad">{saveFix}</span> : null}<button className="wf-btn primary" disabled={!!allErr} onClick={() => guard((nt) => onCreate(name, nt))}>Create team</button></> : <button className="wf-btn primary" disabled={!!err} onClick={next}>Next →</button>}</footer>
    {wmsg && <div className="wf-toast" role="status" aria-live="polite">{wmsg}</div>}
  </div>;
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-team$/, "");


function enhanceMock(kind: string, text: string, n = 0): string {
  if (n % 2 === 1) return enhanceAlt(kind, text);
  const s = text.trim().replace(/\s+/g, " ");
  const first = /[.!?]$/.test(s) ? s : s + ".";
  const bug = /bug|fix|regress|crash/i.test(s), doc = /doc|readme|guide/i.test(s), ui = /\bui\b|design|panel|screen/i.test(s);
  if (kind === "goal") return [first, "", "Scope: only what the request names. Ask before changing anything else, adding a dependency or touching CI.",
    "Done when: " + (bug ? "a test fails before the fix and passes after it, the full suite passes, and the cause is written up in the run report." : doc ? "every changed page matches the code as it is now, and each claim points to its source file." : ui ? "each change is checked in the harness against the design canvas, with a screenshot per change." : "every change has evidence (test output or screenshots) and the lead has posted a summary of what changed."),
    "Stop and ask if: the request is unclear, two roles need the same file, or a check cannot be made to pass."].join("\n");
  if (kind === "lead") return [first, "", "Before dispatch: restate the request in one line and name the role that owns each part.", "While running: keep members inside their folders and answer their board questions within one turn.", "Before done: check that every report has evidence; send anything without it back to its member."].join("\n");
  if (kind === "role") return [first, "", "Work only in your folders. Post a short plan on the board before you edit.", "Report back with what changed, the files, and the evidence (test output or screenshots).", "If blocked, post the blocker to the lead and stop."].join("\n");
  if (kind === "cond") return ["Start only when all of these hold:", "1. " + s.replace(/[.]$/, "") + ".", "2. No other role holds a claim on the same files.", "3. The lead has not marked the run as blocked.", "If unsure, leave it to the lead."].join("\n");
  return ["Add this member when: " + s.charAt(0).toLowerCase() + s.slice(1).replace(/[.]$/, "") + ".", "Do not add it for work a fixed role already covers.", "Give it one task at a time and remove it when that task is done."].join("\n");
}
/** The "Try again" wording: the same request, put another way. */
function enhanceAlt(kind: string, text: string): string {
  const s = text.trim().replace(/\s+/g, " ").replace(/[.]$/, "");
  if (kind === "goal") return ["Goal: " + s + ".", "", "In scope: only what the request names. Anything else needs the user's yes first.", "Finished when: the work has evidence (test output or screenshots) and the lead has written what changed.", "Stop and ask when: the request is unclear or a check keeps failing."].join("\n");
  if (kind === "lead") return [s + ".", "", "1. Restate the request and name an owner for each part before anyone starts.", "2. Keep members inside their folders; answer board questions quickly.", "3. Accept a report only with evidence."].join("\n");
  if (kind === "role") return [s + ".", "", "1. Post a short plan on the board, then work only in your folders.", "2. Report what changed, which files, and the evidence.", "3. When blocked, tell the lead and stop."].join("\n");
  if (kind === "cond") return ["Start when " + s.charAt(0).toLowerCase() + s.slice(1) + ",", "and no other role holds the same files,", "and the run is not marked blocked.", "When this cannot be told, the lead decides."].join("\n");
  return ["Bring this member in only when " + s.charAt(0).toLowerCase() + s.slice(1) + ".", "Not for work a fixed role already does.", "One task at a time; remove it once that task is done."].join("\n");
}
/** A textarea with an "Enhance with AI" action once it has text; the suggestion is shown for review, never applied silently. */
function AiText({ kind, value, onChange, rows, className, placeholder, label, extra }: { kind: "goal" | "lead" | "role" | "cand" | "cond"; value: string; onChange(v: string): void; rows: number; className?: string; placeholder?: string; label: string; extra?: React.ReactNode }) {
  const [st, setSt] = useState<"idle" | "busy" | "sugg">("idle");
  const [sug, setSug] = useState("");
  const [prev, setPrev] = useState<string | null>(null);
  const tries = useRef(0);
  const run = () => { setSt("busy"); setTimeout(() => { setSug(enhanceMock(kind, value, tries.current++)); setSt("sugg"); }, 900); };
  return <div className="ai-wrap">
    <textarea className={className} rows={rows} value={value} placeholder={placeholder} aria-label={label} onChange={(e) => { onChange(e.target.value); if (prev !== null) setPrev(null); }} />
    <div className="ai-bar">{extra}<span style={{ flex: 1 }} />
      {prev !== null && st === "idle" && <button className="ai-undo" onClick={() => { onChange(prev); setPrev(null); }}>↶ Undo enhance</button>}
      {value.trim() && st !== "sugg" && <button className="ai-btn" disabled={st === "busy"} onClick={run}>{st === "busy" ? <><span className="ai-spin" />Enhancing…</> : <>✦ Enhance with AI</>}</button>}<span className="wf-sr" role="status" aria-live="polite">{st === "busy" ? "Enhancing" : st === "sugg" ? "Suggestion ready below" : ""}</span></div>
    {st === "sugg" && <div className="ai-sug" role="region" aria-label="Suggested text"><div className="ai-sug-h"><b>✦ Suggested {kind === "goal" ? "goal" : kind === "cand" ? "description" : "instructions"}</b><small>Written by the planner model (Settings › Agents). Review it before you use it.</small></div>
      <div className="ai-sug-cols"><div><span className="wf-cap">Yours</span><p>{value}</p></div><div><span className="wf-cap">Suggested</span><p>{sug}</p></div></div>
      <div className="ai-sug-f"><button className="wf-btn primary" onClick={() => { setPrev(value); onChange(sug); setSt("idle"); }}>Use this</button><button className="wf-btn" onClick={run}>Try again</button><span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setSt("idle")}>Keep mine</button></div></div>}
  </div>;
}

type StartT = { kind: "lead" } | { kind: "after"; roles: string[]; result: "done" | "passed" } | { kind: "cond"; text: string; check: "model" | "command"; cmd: string };
const startOf = (r: any): StartT => r.start || { kind: "lead" };
function startLabel(s: StartT): string {
  if (s.kind === "after") return "after " + (s.roles.length ? s.roles.join(" + ") : "(pick a role)") + (s.result === "passed" ? " passes" : " is done");
  if (s.kind === "cond") return "if: " + (s.text.length > 48 ? s.text.slice(0, 48) + "…" : s.text || "(no condition yet)");
  return "";
}
function StartField({ v, set, others }: { v: any; set(p: any): void; others: string[] }) {
  const s = startOf(v);
  const pick = (k: StartT["kind"]) => set({ start: k === "lead" ? { kind: "lead" } : k === "after" ? { kind: "after", roles: others.slice(0, 1), result: "done" } : { kind: "cond", text: "", check: "model", cmd: "" } });
  return <div className="tm-f"><span>Starts when</span>
    <div className="tm-chips"><button className={"tm-chip" + (s.kind === "lead" ? " on" : "")} aria-pressed={s.kind === "lead"} onClick={() => pick("lead")}>The lead needs it</button><button className={"tm-chip" + (s.kind === "after" ? " on" : "")} aria-pressed={s.kind === "after"} disabled={!others.length} onClick={() => pick("after")}>After another role</button><button className={"tm-chip" + (s.kind === "cond" ? " on" : "")} aria-pressed={s.kind === "cond"} onClick={() => pick("cond")}>A condition holds</button></div>
    {!others.length && <small>After another role needs a second role in the team. Add one in Fixed roles first.</small>}
    {s.kind === "lead" && <small>No prerequisite: the lead starts this role whenever a request needs it, as today.</small>}
    {s.kind === "after" && <div className="st-box">
      <div className="wf-tags">{others.map((o) => { const on = s.roles.includes(o); return <button key={o} className={"tm-chip" + (on ? " on" : "")} aria-pressed={on} onClick={() => set({ start: { ...s, roles: on ? s.roles.filter((x) => x !== o) : [...s.roles, o] } })}>{on ? "✓ " : ""}{o}</button>; })}{s.roles.filter((x) => !others.includes(x)).map((x) => <button key={"gone" + x} className="tm-chip gone" aria-label={"Stop waiting for " + x + ", which is not a role in this team"} onClick={() => set({ start: { ...s, roles: s.roles.filter((y) => y !== x) } })}>{x}: not a role ✕</button>)}</div>
      <div className="st-row"><span>and its result is</span><Seg label="Result to wait for" value={s.result} options={[["done", "Done"], ["passed", "Passed"]]} onChange={(x: any) => set({ start: { ...s, result: x } })} /></div>
      <small>{s.roles.length ? "Waits until " + s.roles.join(" and ") + (s.result === "passed" ? " reports done and its check passed (a failing result goes back to the lead)." : " reports done on the board.") : "Pick at least one role to wait for."} Plain board state: no model call.</small></div>}
    {s.kind === "cond" && <div className="st-box">
      <AiText kind="cond" rows={3} value={s.text} placeholder="For example: the fixer has pushed a change that touches src/ui/, and the unit tests pass." onChange={(x) => set({ start: { ...s, text: x } })} label="Start condition" />
      <div className="st-row"><span>Checked by</span><Seg label="Checked by" value={s.check} options={[["model", "Jev"], ["command", "Command, then Jev"]]} onChange={(x: any) => set({ start: { ...s, check: x } })} /></div>
      {s.check === "command" && <div className="tm-f st-cmd">Command (passes means the condition holds)<CmdPick value={(s as any).cmdId || ""} from="Teams" onChange={(v) => set({ start: { ...s, cmdId: v } })} /><small>Commands come from Settings › Commands. To use a new one, add it there first.</small></div>}
      <DecRef id="rolestart" from="Teams" pre={(s.check === "command" ? "The command runs first; only an unclear result goes to Jev (the small model that answers yes or no with how sure it is)" : "Asked of Jev, the small model that answers yes or no with how sure it is") + ". It reads the run's board and the member reports. "} /></div>}
  </div>;
}

const ALL_AG = Object.keys(AGENT_MODELS);
/** Orca's MCP list (orca mcp list --json): which agents Orca writes each server for, and hosts that lack it. */
const MCPINFO: Record<string, [string, string[], string[]]> = {
  codegraph: ["Code graph of the repo · stdio", ALL_AG, []], github: ["GitHub issues and PRs · HTTP, signed in", ALL_AG, []], linear: ["Linear issues · HTTP, signed in", ["claude", "codex", "opencode"], []],
  sentry: ["Sentry errors · HTTP", ["claude", "codex"], ["Ubuntu server"]], playwright: ["Browser automation · stdio", ALL_AG, ["Ubuntu server"]], context7: ["Library docs · HTTP", ALL_AG, []], "chrome-devtools": ["Chrome DevTools: console, network, clicks · stdio", ["claude", "codex", "gemini"], []],
};
type CapMode = "off" | "add" | "only";
const capOf = (r: any, cap: "skills" | "mcp"): { mode: CapMode; list: string[] } => { const list: string[] = r[cap] || []; return { mode: r[cap + "Mode"] || (list.length ? "add" : "off"), list }; };
const capOk = (cap: "skills" | "mcp", s: string, agent: string) => cap === "skills" ? canUse(s, agent) : !!MCPINFO[s] && MCPINFO[s][1].includes(agent);
function capChips(r: any) {
  const sk = capOf(r, "skills"), mc = capOf(r, "mcp");
  return <>{sk.mode !== "off" && sk.list.map((s) => <span key={"s" + s} className={"wf-tag" + (canUse(s, r.agent) ? "" : " bad")}>{s}</span>)}{sk.mode === "only" && sk.list.length ? <span className="cap-only" title="Skills: only these">only</span> : null}
    {mc.mode !== "off" && mc.list.map((s) => <span key={"m" + s} className={"cap-mcp" + (capOk("mcp", s, r.agent) ? "" : " bad")} title="MCP server">⧉ {s}</span>)}{mc.mode === "only" && mc.list.length ? <span className="cap-only" title="MCP servers: only these">only</span> : null}
    {r.ui?.on ? (r.ui.testers as string[]).map((id) => { const t = uiTool(id); return t ? <UiChip key={"u" + id} t={t} agent={r.agent} /> : null; }) : null}</>;
}
function CapField({ cap, v, set }: { cap: "skills" | "mcp"; v: any; set(p: any): void }) {
  const [pick, setPick] = useState(false);
  const { mode, list } = capOf(v, cap);
  const max = cap === "skills" ? 3 : 4;
  const cat = cap === "skills" ? Object.keys(SKINFO) : Object.keys(MCPINFO);
  const found = cat.filter((s) => capOk(cap, s, v.agent)).length;
  const what = cap === "skills" ? "skill" : "MCP server";
  const setMode = (m: CapMode) => set({ [cap + "Mode"]: m });
  const enforced = cap === "mcp" ? v.agent === "claude" : v.agent === "claude";
  const how = cap === "mcp" ? "starts it with --strict-mcp-config and only these servers, so its own global and repo servers stay off" : "turns its other skills off for this member at launch";
  const fromUi = v.ui?.on ? ((v.ui.testers || []) as string[]).map(uiTool).filter((x) => x && x.kind === (cap === "skills" ? "skill" : "mcp")) as UiTool[] : [];
  return <div className="tm-f cap">
    <span className="cap-h"><span>{cap === "skills" ? "Skills" : "MCP servers"}</span><span style={{ flex: 1 }} />
      <button role="switch" aria-checked={mode !== "off"} aria-label={"Assign " + what + "s"} className={"cap-sw" + (mode !== "off" ? " on" : "")} onClick={() => setMode(mode === "off" ? "add" : "off")}><span /></button><small>{mode === "off" ? "Own setup" : "Assigned"}</small></span>
    {mode === "off" ? <small>Off: {AGL[v.agent]} loads every {what} it already has ({found} found by Orca{cap === "mcp" ? ", plus its global and repo servers" : ""}). This switch adds nothing and holds nothing back. UI testers bring their own tools on top.</small> : <>
      <Seg label={(cap === "skills" ? "Skills" : "MCP servers") + " mode"} value={mode as "add" | "only"} options={[["add", "Add to its own"], ["only", "Only these"]]} onChange={(m) => setMode(m)} />
      <div className="wf-tags">{list.map((s) => <span key={s} className={(cap === "skills" ? "wf-tag" : "cap-mcp") + (capOk(cap, s, v.agent) ? "" : " bad")} title={cap === "skills" ? SKINFO[s]?.[1] : MCPINFO[s]?.[0]}>{cap === "mcp" ? "⧉ " : ""}{s}<button aria-label={"Remove " + what + " " + s} onClick={() => set({ [cap]: list.filter((x) => x !== s) })}>✕</button></span>)}{list.length < max && <button className={"wf-add" + (pick ? " on" : "")} onClick={() => setPick(!pick)}>+ {cap === "skills" ? "skill" : "server"}</button>}</div>
      {pick && <div className="wf-tags tm-skpick">{cat.filter((s) => !list.includes(s)).map((s) => { const ok = capOk(cap, s, v.agent); const miss = cap === "mcp" ? MCPINFO[s][2] : []; return <button key={s} className={"wf-opt" + (ok ? "" : " off")} disabled={!ok} title={ok ? (cap === "skills" ? SKINFO[s][0] + " · " + SKINFO[s][1] : MCPINFO[s][0]) + (miss.length ? " · missing on " + miss.join(", ") : "") : "Not available for " + AGL[v.agent]} onClick={() => { set({ [cap]: [...list, s] }); setPick(false); }}>{s}{miss.length ? " ⚠" : ""}</button>; })}</div>}
      <small>Up to {max}, from what Orca {cap === "skills" ? "found" : "lists (orca mcp list)"} for {AGL[v.agent]}. {mode === "add" ? "The member keeps everything it has and is told to use these." : enforced ? AGL[v.agent] + " " + how + ". Smaller starting context." : "Told to use only these, but " + AGL[v.agent] + " has no launch setting to hold the others back: not enforced."}</small>
      {cap === "mcp" && list.some((s) => MCPINFO[s]?.[2].length) && <small className="cap-warn">⚠ {list.filter((s) => MCPINFO[s]?.[2].length).join(", ")} is missing on the Ubuntu server. A member started there runs without it.</small>}
      {cap === "mcp" && <small>The team file keeps server names only; commands, URLs and sign-ins stay in Orca.</small>}
    </>}
    {fromUi.length ? <div className="cap-fromui"><small>Added by UI testing, whatever this switch says{mode === "only" ? " (also with Only these)" : ""}:</small><div className="wf-tags">{fromUi.map((x) => <UiChip key={x.id} t={x} agent={v.agent} />)}</div></div> : null}
  </div>;
}
function PanelFields({ kind, v, set, others = [] }: { kind: "lead" | "role" | "cand"; v: any; set(p: any): void; others?: string[] }) {
  const [folder, setFolder] = useState("");
  const [agentNote, setAgentNote] = useState("");
  const panel = { kind };
  /** A new agent: reset the model, drop skills it cannot use, and say what else needs a look. */
  const changeAgent = (a: string) => {
    const dropped = (v.skills || []).filter((s: string) => !canUse(s, a));
    const badMcp = (v.mcp || []).filter((s: string) => !capOk("mcp", s, a));
    const badUi = v.ui?.on ? ((v.ui.testers || []) as string[]).map(uiTool).filter((x) => x && !x.agents.includes(a)).map((x) => tName(x as UiTool)) : [];
    const note = ["Model reset to " + AGENT_MODELS[a][0] + " (was " + v.model + ")."];
    if (dropped.length) note.push("Removed skills " + AGL[a] + " cannot use: " + dropped.join(", ") + ".");
    if (badMcp.length) note.push("Not available for " + AGL[a] + ", shown in red: MCP " + badMcp.join(", ") + ".");
    if (badUi.length) note.push("UI testers to change: " + badUi.join(", ") + ".");
    setAgentNote(note.join(" "));
    set({ agent: a, model: AGENT_MODELS[a][0], surface: CHAT_AGENTS.includes(a) ? v.surface : "terminal", skills: (v.skills || []).filter((s: string) => canUse(s, a)) });
  };
  return <>      {panel.kind !== "lead" && <label className="tm-f">Name<input value={v.name} onChange={(e) => set({ name: e.target.value })} />{panel.kind === "cand" && <small>Empty uses the model's handle.</small>}</label>}
      <div className="tm-three"><label className="tm-f">Agent<select value={v.agent} onChange={(e) => changeAgent(e.target.value)}>{Object.keys(AGENT_MODELS).map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <label className="tm-f">Model<select value={v.model} onChange={(e) => set({ model: e.target.value })}>{AGENT_MODELS[v.agent].map((m) => <option key={m}>{m}</option>)}</select></label>
        <label className="tm-f">Effort<select value={v.eff} onChange={(e) => set({ eff: e.target.value })}>{EFFORTS.map((m) => <option key={m}>{m}</option>)}</select></label></div>
      {agentNote && <small className="cap-warn" role="status">{agentNote}</small>}
      <div className="tm-f">Opens as<div className="tm-chips"><button className={"tm-chip" + (v.surface === "chat" ? " on" : "")} aria-pressed={v.surface === "chat"} disabled={!CHAT_AGENTS.includes(v.agent)} onClick={() => set({ surface: "chat" })}>Chat (GUI)</button><button className={"tm-chip" + (v.surface === "terminal" ? " on" : "")} aria-pressed={v.surface === "terminal"} onClick={() => set({ surface: "terminal" })}>Terminal (CLI)</button></div>{!CHAT_AGENTS.includes(v.agent) && <small>{AGL[v.agent]} opens in a terminal only.</small>}</div>
      <label className="tm-f">Fallback model<select value={v.fallback} onChange={(e) => set({ fallback: e.target.value })}><option value="">None: wait for credit</option>{ALL_MODELS.filter((m) => m !== v.agent + "/" + v.model).map((m) => <option key={m}>{m}</option>)}</select><small>Used when {v.agent}/{v.model} is out of credit or rate-limited; the member restarts on it.</small></label>
      <CapField cap="skills" v={v} set={set} />
      <CapField cap="mcp" v={v} set={set} />
      {panel.kind !== "lead" && <UiField v={v} set={set} />}
      {panel.kind === "role" && <div className="tm-f">Folders<div className="wf-tags">{v.folders.map((f: string) => <span key={f} className="tm-folder">{f}<button aria-label={"Remove folder " + f} onClick={() => set({ folders: v.folders.filter((x: string) => x !== f) })}>✕</button></span>)}<input className="tm-fin" aria-label="Add a folder" value={folder} placeholder="src/ui/ then Enter" onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && folder.trim()) { set({ folders: [...v.folders, folder.trim()] }); setFolder(""); } }} /></div><small>Where this role may change files. Empty: the whole repository.</small></div>}
      {panel.kind === "lead" && <div className="tm-f"><span>Custom instructions</span><AiText kind="lead" rows={5} value={v.instr || ""} placeholder="How this lead should run requests, on top of the team goal. For example: always ask for a plan before dispatch; never merge." onChange={(x) => set({ instr: x })} label="Lead custom instructions" /><small>Added to the lead's standing instructions, after the team goal. Like a role's instructions, but for the lead.</small></div>}
      {panel.kind === "role" && <StartField v={v} set={set} others={others.filter((o) => o && o !== v.name)} />}
      {panel.kind === "role" && <div className="tm-f">Instructions<AiText kind="role" rows={4} value={v.instr} placeholder="What this role does, on top of the team goal." onChange={(x) => set({ instr: x })} label="Role instructions" /></div>}
      {panel.kind === "cand" && <div className="tm-f">When to add it<AiText kind="cand" rows={4} value={v.notes} placeholder="When should the lead add this member?" onChange={(x) => set({ notes: x })} label="When to add it" /></div>}
</>;
}
function RolePanel({ panel, set, others = [], dirty, onClose, onDiscard, onApply, onDup, onRemove }: { panel: NonNullable<PanelT>; set(p: any): void; others?: string[]; dirty: boolean; onClose(): void; onDiscard(): void; onApply(): void; onDup(): void; onRemove(): void }) {
  const v = panel.d;
  const kindL = panel.kind === "lead" ? "Lead" : panel.kind === "role" ? "Fixed role" : "Candidate";
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.(".wf-modal")) { e.stopPropagation(); close.current(); } }; window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true); }, []);
  return <aside className="tm-panel" role="dialog" aria-label={kindL + " details"} tabIndex={-1} ref={ref}>
    <div className="wf-m-head"><Avatar agent={v.agent} /><span><span className="wf-cap">{kindL}</span><b>{panel.kind === "lead" ? "lead" : v.name || "(no name)"}</b></span>{dirty && <span className="tz-chg">not applied</span>}<span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close" onClick={onClose}>✕</button></div>
    <div className="tm-pbody"><PanelFields kind={panel.kind} v={v} set={set} others={others} /></div>
    <div className="wf-m-foot">{panel.kind !== "lead" && <><button className="wf-btn" onClick={onDup}>Duplicate</button><button className="wf-del" onClick={onRemove}>Remove</button></>}<span style={{ flex: 1 }} /><button className="wf-btn" disabled={!dirty} onClick={onDiscard}>Discard</button><button className="wf-btn primary" disabled={!dirty} onClick={onApply}>Apply</button></div>
  </aside>;
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange(v: T): void; label?: string }) {
  return <div className="wf-seg" role="group" aria-label={label}>{options.map(([v, l]) => <button key={v} className={v === value ? "on" : ""} aria-pressed={v === value} onClick={() => onChange(v)}>{l}</button>)}</div>;
}
function Stepper({ value, step, min, max, fmt, onChange, label }: { value: number; step: number; min: number; max: number; fmt(v: number): string; onChange(v: number): void; label?: string }) {
  return <span className="wf-step"><button aria-label={label ? "Lower " + label : "Less"} disabled={value <= min} onClick={() => onChange(Math.max(min, +(value - step).toFixed(2)))}>−</button><b aria-live="polite">{fmt(value)}</b><button aria-label={label ? "Raise " + label : "More"} disabled={value >= max} onClick={() => onChange(Math.min(max, +(value + step).toFixed(2)))}>+</button></span>;
}


// ----- Commands: the factory's own list (Settings › Commands). Command blocks, role start conditions and stage exit checks pick from it.
type CmdT = { id: string; name: string; kind: "terminal" | "agent"; cmd: string; agent: string; prompt: string; scope: string; judge: "exit" | "exit+model" | "model"; timeout: number; resultFile: boolean; onFail: "stop" | "warn"; last?: { ok: boolean | null; text: string; at: string } };
const cmdSeed = (id: string, name: string, cmd: string, scope: string, judge: CmdT["judge"], timeout: number, o: Partial<CmdT> = {}): CmdT => ({ id, name, kind: "terminal", cmd, agent: "claude", prompt: "", scope, judge, timeout, resultFile: false, onFail: "stop", ...o });
const Cmds = { list: [
  cmdSeed("unit", "unit tests", "npm test -- --changed", "Factory", "exit", 10, { last: { ok: true, text: "passed · exit 0 · 1m 12s", at: "4 min ago" } }),
  cmdSeed("build", "build and typecheck", "npm run build && npm run typecheck", "Development", "exit", 10, { last: { ok: true, text: "passed · exit 0 · 48s", at: "6 min ago" } }),
  cmdSeed("e2e", "e2e suite", "node scripts/e2e.mjs --ci --report .conductor/runs/$RUN/result.json", "Factory", "exit+model", 30, { resultFile: true, last: { ok: false, text: "failed · exit 1 · 3 of 41 specs", at: "19 min ago" } }),
  cmdSeed("links", "link check", "npx lychee docs/ --no-progress", "Docs", "model", 5, { onFail: "warn", last: { ok: null, text: "timed out · Jev: pass · 0.88", at: "Dec 6" } }),
  cmdSeed("release", "release script", "./scripts/release.sh --notes CHANGELOG.md", "Development", "exit", 20, { resultFile: true }),
  cmdSeed("devsrv", "dev server", "npm run dev", "Factory", "exit", 2),
  cmdSeed("secrev", "security review", "", "Factory", "model", 15, { kind: "agent", prompt: "Review the diff on this branch for security problems: injection, secrets in code, unsafe shell calls, missing auth checks. Answer PASS or FAIL, then list each problem with file and line." }),
] as CmdT[] };
const C_CMD = "#fb923c";
const cmdById = (id: string) => Cmds.list.find((c) => c.id === id);
const runsAs = (c: CmdT) => c.cmd.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join("; ") + "; exit $?";
/** The board's Runs "Run command" menu reads this list (Settings › Commands), kept up to date on every change. */
const publishCmds = () => { (window as any).__factoryCommands = Cmds.list.map((c) => ({ id: c.id, name: c.name, kind: c.kind, scope: c.scope, cmd: c.cmd, line: c.kind === "agent" ? "asks " + (AGL[c.agent] || c.agent) + " to check" : c.cmd })); };
publishCmds(); Shared.subs.add(publishCmds);
const JUDGE: Record<CmdT["judge"], string> = { exit: "Exit code", "exit+model": "Exit code, then Jev", model: "Jev reads the output" };
const term = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></svg>;
function goToCommands(from: string, id?: string) { return factoryGo({ to: "settings", section: "commands", id, from }); }
function ResultChip({ last }: { last?: CmdT["last"] }) {
  if (!last) return <span className="cmd-res none">not run yet</span>;
  return <span className={"cmd-res " + (last.ok === true ? "ok" : last.ok === false ? "bad" : "mid")} title={last.at}>{last.ok === true ? "✓" : last.ok === false ? "✕" : "?"} {last.text}</span>;
}
/** A picker of the factory's commands, with a way to the list. scope: the workstream it is used in (Factory-wide commands always show); kinds: which kinds fit here. */
function CmdPick({ value, oneOff, onChange, onOneOff, scope, kinds, from }: { value: string; oneOff?: string; onChange(id: string): void; onOneOff?(t: string): void; scope?: string; kinds?: CmdT["kind"][]; from: string }) {
  useShared();
  const c = cmdById(value);
  const [msg, setMsg] = useState("");
  const toList = (id?: string) => { if (!goToCommands(from, id)) setMsg("Opens Settings › Commands on the factory board."); };
  const fits = Cmds.list.filter((x) => x.id === value || ((!scope || x.scope === "Factory" || x.scope === scope) && (!kinds || kinds.includes(x.kind))));
  return <div className="cmd-pick">
    <select value={value || (onOneOff ? "__oneoff" : "")} onChange={(e) => { const v = e.target.value; if (v === "__new") { toList(); return; } onChange(v === "__oneoff" ? "" : v); }} aria-label="Command">
      {!onOneOff && !value && <option value="">Pick a command…</option>}
      {fits.map((x) => <option key={x.id} value={x.id}>{x.name}{x.kind === "agent" ? " · asks an agent" : ""} · {x.scope}</option>)}
      {onOneOff && <option value="__oneoff">One-off command (typed here)</option>}
      <option value="__new">+ New command in Settings…</option>
    </select>
    {c ? <small className={(c.kind === "agent" ? "" : "wf-mono ") + "cmd-line"}>{c.kind === "agent" ? "Asks " + (AGL[c.agent] || c.agent) + ": " + c.prompt.slice(0, 70) + "…" : c.cmd}</small> : onOneOff ? <input className="wf-mono" aria-label="One-off command" value={oneOff || ""} placeholder="./scripts/check.sh" onChange={(e) => onOneOff(e.target.value)} /> : null}
    {c && <small>{JUDGE[c.judge]} · timeout {c.timeout} min{c.resultFile ? " · reads its result file" : ""} · <button className="st-link" onClick={() => toList(c.id)}>Manage in Settings →</button></small>}
    {msg && <small>{msg}</small>}
  </div>;
}
const EXIT_HELP: Record<TeamData["exitBy"], string> = { code: "The team's own tests and checks must pass. No model call.", jev: "Checks first; when they cannot tell, Jev decides.", cmd: "A command from Settings › Commands decides by its result.", lead: "The team lead (the run's lead agent) says when the work is done." };
type LinkKind = "yes" | "no" | "next";
function Inspector({ node, update, remove, dup, close, ro, edit, openTeam, wsName, items, openItem, others, linkOf, link, openIntake }: { node: Node<AnyData>; update(d: Partial<AnyData>): void; remove(): void; dup(): void; close(): void; ro: boolean; edit(): void; openTeam(): void; wsName: string; items: LiveItem[]; openItem(it: LiveItem): void; others: { id: string; name: string }[]; linkOf(k: LinkKind): string; link(k: LinkKind, target: string): void; openIntake(): void }) {
  const d = node.data;
  const dec = useDecisions();
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".wf-modal")) close(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [close]);
  const branches: [LinkKind, string][] = d.kind === "decision" || (d.kind === "command" && d.mode === "check") ? [["yes", "Yes (" + (d.yes || "yes") + ") leads to"], ["no", "No (" + (d.no || "no") + ") leads to"]]
    : d.kind === "gate" ? [["yes", "Approved leads to"], ["no", "Changes go back to"]] : d.kind === "end" ? [] : [["next", "Leads to"]];
  return <aside className="wf-insp" aria-label={"Block: " + (d.kind === "team" ? d.stage : d.title)}>
    <div className="wf-insp-head"><span className="wf-cap">{d.kind === "team" ? "Team stage" + (StageRef.current[node.id] ? " " + StageRef.current[node.id] : "") : d.kind === "decision" ? "Decision" : d.kind === "gate" ? "Approval gate" : d.kind === "command" ? "Command" : d.kind === "start" ? "Intake" : "End"}</span><button className="wf-x" aria-label="Close the block panel" onClick={close}>✕</button></div>
    {d.kind === "team" && d.team ? <button className="wf-btn" onClick={openTeam}>See this team…</button> : null}
    <fieldset className="wf-fs" disabled={ro}>
    {d.kind === "team" && <>
      <label>Stage name<input value={d.stage} onChange={(e) => update({ stage: e.target.value })} /></label>
      <label>Team<select value={d.team} onChange={(e) => update({ team: e.target.value })}>{!d.team && <option value="">Pick a team…</option>}{Object.keys(Shared.teams).map((t) => <option key={t}>{t}</option>)}</select><small>{d.team ? leadOf(d.team) : "No team yet. Pick one, or make one in the Teams tab."}</small></label>
      <div className="wf-field"><span>Stage skills <small>· added to every role in this stage, even a role set to "Only these"</small></span><div className="wf-tags">{d.skills.map((s) => <span key={s} className="wf-tag">{s}<button aria-label={"Remove skill " + s} onClick={() => update({ skills: d.skills.filter((x) => x !== s) })}>✕</button></span>)}<button className="wf-add" aria-expanded={picking} onClick={() => setPicking(!picking)}>+ skill</button></div>
        {picking && <div className="wf-tags wf-pick">{SKILLS.filter((s) => !d.skills.includes(s)).map((s) => <button key={s} onClick={() => { update({ skills: [...d.skills, s] }); setPicking(false); }}>{s}</button>)}</div>}</div>
      <div className="wf-field"><span>Done when</span><Seg label="Done when" value={d.exitBy} options={[["code", "Checks pass"], ["jev", "Checks, then Jev"], ["cmd", "Command"], ["lead", "Team lead"]]} onChange={(v) => update({ exitBy: v, ...(v === "cmd" && !d.exitCmd ? { exitCmd: "unit" } : {}) })} /><small>{EXIT_HELP[d.exitBy]}</small></div>
      {d.exitBy === "cmd" && <div className="wf-field"><span>Done when this passes</span><CmdPick value={d.exitCmd || ""} scope={wsName} from="Workstreams" onChange={(v) => update({ exitCmd: v })} /></div>}
      <div className="wf-row"><span>Rework limit<small>Rounds sent back before it comes to you</small></span><Stepper label="rework limit" value={d.retry} step={1} min={0} max={5} fmt={(v) => String(v)} onChange={(v) => update({ retry: v })} /></div>
    </>}
    {d.kind === "decision" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <label>Question<input value={d.question} onChange={(e) => update({ question: e.target.value })} /><small>What the Conductor asks each time an item arrives</small></label>
      <div className="wf-field"><span>Decided by</span><Seg label="Decided by" value={d.by} options={[["jev", "Jev"], ["rules", "Rules, then Jev"], ["lead", "Team lead"]]} onChange={(v) => update({ by: v })} /></div>
      {d.by !== "lead" && <label>Decision point<select value={d.point} onChange={(e) => update({ point: e.target.value })}>{!d.point && <option value="">Pick a decision point…</option>}{Object.entries(dec).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}</select><small>Its threshold and fallback are set once, in Settings › Decisions.</small></label>}
      <div className="wf-two"><label>Yes branch<input value={d.yes} onChange={(e) => update({ yes: e.target.value })} /></label><label>No branch<input value={d.no} onChange={(e) => update({ no: e.target.value })} /></label></div>
    </>}
    {d.kind === "command" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <div className="wf-field"><span>What it does</span><Seg label="What it does" value={d.mode} options={[["run", "Run it, then go on"], ["check", "Check: yes or no"]]} onChange={(v) => update({ mode: v })} /></div>
      <div className="wf-field"><span>Command</span><CmdPick value={d.cmd} scope={wsName} from="Workstreams" onChange={(v) => update({ cmd: v, oneOff: "" })} /></div>
      {(() => { const c = cmdById(d.cmd); return c && c.kind === "terminal" ? <small className="wf-note">Runs in the item's worktree as <code>{runsAs(c)}</code>; the terminal's exit code is the result.</small> : c ? <small className="wf-note">An agent answers the prompt; Jev reads the answer.</small> : null; })()}
      {d.mode === "check" ? <>
        <div className="wf-two"><label>Yes branch<input value={d.yes} onChange={(e) => update({ yes: e.target.value })} /></label><label>No branch<input value={d.no} onChange={(e) => update({ no: e.target.value })} /></label></div>
        <div className="wf-row"><span>Rework limit<small>Times a "no" can send it back before it comes to you</small></span><Stepper label="rework limit" value={d.retry} step={1} min={0} max={5} fmt={(v) => String(v)} onChange={(v) => update({ retry: v })} /></div>
      </> : <div className="wf-field"><span>If it fails</span><Seg label="If it fails" value={d.onFail} options={[["stop", "Stop and tell me"], ["warn", "Warn and go on"]]} onChange={(v) => update({ onFail: v })} /></div>}
      {cmdById(d.cmd) && <div className="wf-items"><span className="wf-cap">Last run</span><ResultChip last={cmdById(d.cmd)!.last} /></div>}
    </>}
    {d.kind === "gate" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <div className="wf-field"><span>Approved by</span><b className="wf-val">You</b><small>A gate always stops for you. Approve sends the item on; Changes sends it back.</small></div>
      <label>Remind you after<select value={d.timeout} onChange={(e) => update({ timeout: e.target.value })}><option>4 h</option><option>1 day</option><option>3 days</option></select><small>If you have not answered by then, the factory notifies you again (Settings › Notifications).</small></label>
    </>}
    {d.kind === "end" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <label>Detail<input value={d.sub} onChange={(e) => update({ sub: e.target.value })} /></label>
    </>}
    {!ro && branches.length ? <div className="wf-field"><span className="wf-cap">Links</span>{branches.map(([k, l]) => <label key={k} className="wf-link">{l}<select value={linkOf(k)} onChange={(e) => link(k, e.target.value)}><option value="">(not linked)</option>{others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>)}<small>Or drag from a dot on the block to another block.</small></div> : null}
    </fieldset>
    {d.kind === "team" && d.exitBy === "jev" && <DecRef id="exit" from="Workstreams" />}
    {d.kind === "decision" && d.by !== "lead" && d.point && <DecRef id={d.point} from="Workstreams" />}
    {d.kind === "command" && d.mode === "check" && (cmdById(d.cmd)?.judge || "exit") !== "exit" && <DecRef id="cmdcheck" from="Workstreams" pre="An unclear result goes to Jev. " />}
    {d.kind === "start" && <div className="wf-field"><span>Where items come from</span><b className="wf-val">{d.sub}</b><button className="st-link" onClick={openIntake}>Set in Settings › Intake →</button></div>}
    {items.length ? <div className="wf-items"><span className="wf-cap">Items here now</span>{items.map((it) => <button key={it.item} className="wf-item wf-item-link" onClick={() => openItem(it)}><span>{it.item} {it.title}</span><small>{it.meta} · {it.go.to === "approvals" ? "open in Approvals →" : "open run →"}</small></button>)}</div> : null}
    <span style={{ flex: 1 }} />
    {asking ? <div className="wf-ask" role="alertdialog" aria-label="Remove block"><span>Remove {d.kind === "team" ? d.stage : d.title}?{items.length ? " It holds " + plural(items.length, "item") + " (" + items.map((x) => x.item).join(", ") + "); they go back to the Inbox." : ""} Its links go too.</span><span className="wf-ask-b"><button className="wf-btn" onClick={() => setAsking(false)}>Keep it</button><button className="wf-del" onClick={() => { setAsking(false); remove(); }}>Remove</button></span></div>
      : ro ? <button className="wf-btn" onClick={edit}>✎ Edit flow to change this</button>
      : d.kind !== "start" && <div className="wf-acts"><button className="wf-btn" onClick={dup}>Duplicate</button><button className="wf-del" onClick={() => setAsking(true)}>Remove block</button></div>}
  </aside>;
}

/** Problems that stop a save: blocks nothing leads to or that lead nowhere, a diamond without both branches, no path to an End, a missing team or command. */
function flowProblems(nodes: Node<AnyData>[], edges: Edge[]): { id?: string; text: string }[] {
  const out: { id?: string; text: string }[] = [];
  const from = (id: string) => edges.filter((e) => e.source === id);
  for (const n of nodes) {
    const d = n.data as AnyData; const name = d.kind === "team" ? d.stage : d.title;
    if (d.kind !== "start" && !edges.some((e) => e.target === n.id)) out.push({ id: n.id, text: name + ": nothing leads here" });
    if (d.kind !== "end" && !from(n.id).length) out.push({ id: n.id, text: name + ": it leads nowhere" });
    if (d.kind === "team" && !Shared.teams[d.team]) out.push({ id: n.id, text: name + ": pick a team" });
    if (d.kind === "decision" && d.by !== "lead" && !d.point) out.push({ id: n.id, text: name + ": pick a decision point" });
    if (d.kind === "command" && !cmdById(d.cmd) && !d.oneOff.trim()) out.push({ id: n.id, text: name + ": pick a command" });
    if (d.kind === "decision" || (d.kind === "command" && d.mode === "check")) { const hs = from(n.id).map((e) => e.sourceHandle); if (!hs.includes("yes") || !hs.includes("no")) out.push({ id: n.id, text: name + ": needs a yes and a no branch" }); }
  }
  const seen = new Set<string>(); const q = nodes.filter((n) => n.type === "start").map((n) => n.id);
  while (q.length) { const id = q.shift()!; if (seen.has(id)) continue; seen.add(id); from(id).forEach((e) => q.push(e.target)); }
  if (!nodes.some((n) => n.type === "end" && seen.has(n.id))) out.push({ text: "No path from Intake to an End block" });
  return out;
}
/** Flows as the canvas has them now (edits included), for "Used by" in Settings › Commands. */
const FlowStore: { flows: Record<string, Flow>; names: Record<string, string>; sig: string } = { flows: FLOWS, names: Object.fromEntries(WS.map((w) => [w.id, w.name])), sig: "" };
const edgeStyle = (sourceHandle?: string | null, targetHandle?: string | null): Partial<Edge> => { const tone = sourceHandle === "yes" ? C.ok : sourceHandle === "no" ? C.gate : "#7b8491"; return { type: targetHandle === "back" || sourceHandle === "no" ? "smoothstep" : undefined, markerEnd: { type: MarkerType.ArrowClosed, color: tone }, style: { stroke: tone, strokeWidth: 1.6, ...(sourceHandle === "no" ? { strokeDasharray: "5 4" } : {}) } }; };

const FIT_MIN = 0.8;
function Canvas() {
  const H = new URLSearchParams(location.hash.slice(1));
  const [wsList, setWsList] = useState<WsDef[]>(WS);
  const [ws, setWs] = useState(H.get("ws") || "development");
  const [store, setStore] = useState<Record<string, Flow>>(() => JSON.parse(JSON.stringify(FLOWS)));
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<AnyData>>(store[ws].nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(store[ws].edges);
  const [sel, setSel] = useState<string | null>(H.get("sel"));
  const [mode, setMode] = useState<"view" | "edit">(H.get("mode") === "edit" ? "edit" : "view");
  const [live, setLive] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [toast, setToast] = useState("");
  const [teamOpen, setTeamOpen] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [saved, setSaved] = useState<Record<string, string>>({ development: "2 h ago", support: "yesterday", docs: "Dec 5" });
  const [ask, setAsk] = useState<null | { text: string; ok: string; run(): void }>(null);
  const [probs, setProbs] = useState(false);
  const [added, setAdded] = useState(0);
  useShared();
  const rf = useReactFlow();
  const editing = mode === "edit";
  ShowLive.current = live && !editing;
  Editing.current = editing;
  StageRef.current = useMemo(() => stageNumbers(nodes, edges), [nodes, edges]);
  const wrap = useRef<HTMLDivElement>(null);
  const inited = useNodesInitialized();
  /** Fits the whole flow in view, centred, at up to 100% but never below 80% (so canvas text stays readable). A flow too big even at 80% starts at its left (or top) edge; pan or use the minimap for the rest. */
  const fit = useCallback(() => {
    const el = wrap.current?.querySelector(".react-flow") as HTMLElement | null; const ns = rf.getNodes();
    if (!el || !ns.length) { rf.fitView({ padding: "36px" as any, maxZoom: 1, minZoom: FIT_MIN }); return; }
    const b = rf.getNodesBounds(ns); const w = el.clientWidth, h = el.clientHeight;
    const z = Math.max(FIT_MIN, Math.min(1, (w - 72) / b.width, (h - 72) / b.height));
    rf.setViewport({ x: b.width * z + 24 > w ? 12 - b.x * z : (w - b.width * z) / 2 - b.x * z, y: b.height * z + 24 > h ? 12 - b.y * z : (h - b.height * z) / 2 - b.y * z, zoom: z });
  }, [rf]);
  useEffect(() => { if (inited) fit(); }, [inited, ws, fit]);
  useEffect(() => { const el = wrap.current; if (!el) return; let t = 0; const ro = new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(fit, 120); }); ro.observe(el); return () => ro.disconnect(); }, [fit]);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const cur = wsList.find((w) => w.id === ws)!;
  const fileOf = (name: string) => ".conductor/workstreams/" + (slug(name) || "workstream") + ".flow.json";

  const load = (id: string, from: Record<string, Flow>) => { setWs(id); setNodes(from[id].nodes); setEdges(from[id].edges); setSel(null); setProbs(false); setTimeout(fit, 80); };
  const switchWs = (id: string) => { if (!editing && id !== ws) load(id, store); };
  const startEdit = () => { setMode("edit"); setDirty(false); setTeamOpen(null); };
  const confirmIf = (cond: boolean, text: string, ok: string, run: () => void) => { if (cond) setAsk({ text, ok, run: () => { setAsk(null); run(); } }); else run(); };
  const dropDraft = (next: Record<string, Flow>) => { const rest = { ...next }; delete rest[ws]; setStore(rest); setDrafts((l) => l.filter((x) => x !== ws)); setWsList((l) => l.filter((w) => w.id !== ws)); load("development", rest); };
  const discardNow = () => { setMode("view"); setSel(null); setDirty(false); setProbs(false); if (drafts.includes(ws)) { dropDraft(store); flash("Discarded the new workstream"); } else { setNodes(store[ws].nodes); setEdges(store[ws].edges); } };
  const discard = () => confirmIf(dirty || drafts.includes(ws), drafts.includes(ws) ? "Discard " + cur.name + "? It was never saved, so it goes away." : "Discard your changes to " + cur.name + "?", "Discard", discardNow);
  const save = () => {
    if (!dirty && !drafts.includes(ws)) { setMode("view"); setSel(null); return; }
    if (flowProblems(nodes, edges).length) { setProbs(true); return; }
    setStore((s) => ({ ...s, [ws]: { nodes, edges } })); setDrafts((l) => l.filter((x) => x !== ws)); setSaved((s) => ({ ...s, [ws]: "just now" }));
    flash("Saved " + fileOf(cur.name) + " · " + nodes.length + " blocks, " + edges.length + " links"); setDirty(false); setProbs(false); setMode("view"); setSel(null);
  };
  const fresh = (name: string, tone: string, flow: Flow) => { const id = "ws-" + seq++; const next = { ...store, [id]: flow }; setStore(next); setDrafts((l) => [...l, id]); setWsList((l) => [...l, { id, name, tone }]); load(id, next); setMode("edit"); setDirty(true); };
  const cloneNow = () => { const copy: Flow = JSON.parse(JSON.stringify({ nodes, edges })); copy.nodes.forEach((n) => { delete (n.data as AnyData).live; }); fresh(cur.name + " copy", cur.tone, copy); flash("Cloned " + cur.name + " · rename it, change it, then save"); };
  const clone = () => confirmIf(dirty && !drafts.includes(ws), "The copy takes your unsaved changes; " + cur.name + " itself stays as last saved. Clone?", "Clone", () => { if (!drafts.includes(ws)) { setNodes(store[ws].nodes); setEdges(store[ws].edges); } cloneNow(); });
  const newWs = () => fresh("New workstream", C.primary, { nodes: [endn("in", "start", 0, 92, "Intake", "pick a source"), endn("done", "end", 520, 92, "Done", "where items leave")], edges: [] });
  const rename = (name: string) => { setWsList((l) => l.map((w) => (w.id === ws ? { ...w, name } : w))); setDirty(true); };
  const heldHere = (store[ws]?.nodes || []).reduce((a, n) => a + ((n.data as AnyData).live?.items || 0), 0);
  const delWs = () => { if (heldHere) { flash(cur.name + " holds " + plural(heldHere, "item") + ". It can be deleted once they leave."); return; } confirmIf(true, "Delete " + cur.name + " and " + fileOf(cur.name) + "? Stages that point here lose it.", "Delete", () => { if (drafts.includes(ws)) { dropDraft(store); } else { const rest = { ...store }; delete rest[ws]; const left = wsList.filter((w) => w.id !== ws); setStore(rest); setWsList(left); load(left[0].id, rest); } setMode("view"); setDirty(false); flash("Deleted " + cur.name); }); };

  const onConnect = useCallback((c: Connection) => { setDirty(true); setEdges((es) => addEdge({ ...c, ...edgeStyle(c.sourceHandle, c.targetHandle) }, es)); }, [setEdges]);
  const add = (kind: AnyData["kind"], at?: { x: number; y: number }) => { const r = wrap.current?.getBoundingClientRect(); const off = (added % 6) * 34; const c = at || rf.screenToFlowPosition({ x: (r ? r.left + r.width / 2 - 90 : 400) + off, y: (r ? r.top + r.height / 2 - 60 : 300) + off }); const n = newNode(kind, c); setAdded((x) => x + 1); setNodes((ns) => [...ns, n]); setSel(n.id); setDirty(true); };
  const onDrop = (e: React.DragEvent) => { e.preventDefault(); if (!editing) return; const kind = e.dataTransfer.getData("application/wf") as AnyData["kind"]; if (kind) add(kind, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })); };
  const selNode = nodes.find((n) => n.id === sel) || null;
  const update = (d: Partial<AnyData>) => { setDirty(true); setNodes((ns) => ns.map((n) => (n.id === sel ? { ...n, data: { ...n.data, ...d } as AnyData } : n))); };
  const remove = () => { setDirty(true); setNodes((ns) => ns.filter((n) => n.id !== sel)); setEdges((es) => es.filter((e) => e.source !== sel && e.target !== sel)); setSel(null); };
  const dup = () => { if (!selNode) return; const n: Node<AnyData> = { ...JSON.parse(JSON.stringify(selNode)), id: selNode.type + "-" + seq++, position: { x: selNode.position.x + 40, y: selNode.position.y + 40 }, selected: false }; delete (n.data as AnyData).live; setNodes((ns) => [...ns, n]); setSel(n.id); setDirty(true); };
  // Links from the selected block, for "Leads to" in the panel (a keyboard way to link blocks).
  const linkMatch = (k: LinkKind) => (e: Edge) => e.source === sel && (k === "no" ? e.sourceHandle === "no" : k === "yes" && selNode?.type !== "gate" ? e.sourceHandle === "yes" : e.sourceHandle !== "no");
  const linkOf = (k: LinkKind) => edges.find(linkMatch(k))?.target || "";
  const link = (k: LinkKind, target: string) => { if (!sel) return; const old = edges.find(linkMatch(k)); setDirty(true); setEdges((es) => { const rest = es.filter((e) => !linkMatch(k)(e)); if (!target) return rest; const sh = old?.sourceHandle || (k === "next" ? "out" : k); const th = k === "no" && nodes.find((x) => x.id === target)?.type === "team" ? "back" : "in"; return addEdge({ source: sel, target, sourceHandle: sh, targetHandle: th, ...edgeStyle(sh, th) }, rest); }); };
  const busy = new Set(nodes.filter((n) => (n.data as AnyData).live?.items).map((n) => n.id));
  const byId = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n])), [nodes]);
  // Branch names come from the block, so renaming a branch renames its link.
  const branchLabel = (e: Edge) => { const d = byId[e.source]?.data as AnyData | undefined; if (d && (d.kind === "decision" || (d.kind === "command" && d.mode === "check"))) { if (e.sourceHandle === "yes") return d.yes; if (e.sourceHandle === "no") return d.no + (d.kind === "command" ? " · up to " + plural(d.retry, "round") : ""); } return e.label; };
  const shownEdges = useMemo(() => edges.map((e) => ({ ...e, label: branchLabel(e), animated: !editing && live && (busy.has(e.target) || !!e.animated), labelStyle: { fill: C.text, fontSize: 11, fontWeight: 650 }, labelBgStyle: { fill: C.bg }, labelBgPadding: [4, 2] as [number, number] })), [edges, live, editing, nodes]);
  const active = nodes.filter((n) => busy.has(n.id));
  useEffect(() => {
    const u: Record<string, string[]> = {}, r: Record<string, UseRef[]> = {}; for (const w of wsList) { const ns = w.id === ws ? nodes : store[w.id]?.nodes || []; ns.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team" && d.team) { (u[d.team] ||= []).push(w.name + " › " + (w.id === ws && StageRef.current[n.id] ? "Stage " + StageRef.current[n.id] + " " : "") + d.stage); (r[d.team] ||= []).push({ ws: w.name, id: n.id, label: w.name + " › " + d.stage }); } }); }
    FlowStore.flows = { ...store, [ws]: { nodes, edges } }; FlowStore.names = Object.fromEntries(wsList.map((w) => [w.id, w.name]));
    const sig = JSON.stringify(Object.entries(FlowStore.flows).map(([k, f]) => [FlowStore.names[k], f.nodes.map((n) => { const d = n.data as any; return [d.title || d.stage, d.cmd, d.exitBy === "cmd" ? d.exitCmd : ""]; })]));
    if (JSON.stringify(u) !== JSON.stringify(Shared.usage) || JSON.stringify(r) !== JSON.stringify(Shared.uses) || sig !== FlowStore.sig) { Shared.usage = u; Shared.uses = r; FlowStore.sig = sig; bump(); }
  }, [nodes, store, wsList, ws]);
  const usedBy = (t: string) => { const out: string[] = []; for (const w of wsList) { const ns = w.id === ws ? nodes : store[w.id]?.nodes || []; ns.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team" && d.team === t) out.push(w.name + " › " + d.stage); }); } return out; };
  const openTeamOf = (id: string) => { const n = nodes.find((x) => x.id === id); const d = n?.data as AnyData | undefined; if (d?.kind === "team" && d.team) setTeamOpen(id); };
  const teamNode = teamOpen ? (nodes.find((n) => n.id === teamOpen)?.data as TeamData | undefined) : undefined;
  const nameOf = (d: AnyData) => (d.kind === "team" ? d.stage : d.title);
  const focus = (id: string) => { setSel(id); rf.fitView({ nodes: [{ id }], padding: 1.2, maxZoom: 1, duration: 300 }); };
  // The block panel lies over the canvas: pan a clicked block out from under it, keeping the zoom.
  const reveal = (id: string) => { const n = rf.getNode(id); const el = wrap.current; if (!n || !el) return; const vp = rf.getViewport(); const right = (n.position.x + (n.measured?.width || 200)) * vp.zoom + vp.x; const room = el.clientWidth - 330; if (right > room) rf.setViewport({ ...vp, x: vp.x - (right - room) }, { duration: 250 }); };
  useHere("Workstreams", editing ? undefined : sel ? { to: "stage", ws: cur.name, id: sel } : { to: "workstreams", ws: cur.name });
  const itemsOf = (id: string) => (!editing && !live ? [] : LIVE_ITEMS[ws + ":" + id] || []);
  const openItem = (it: LiveItem) => { if (!factoryGo({ ...it.go, from: "Workstreams" })) flash("Opens " + it.item + (it.go.to === "approvals" ? " in Approvals" : "'s run") + " on the factory board."); };
  // The board asks for a stage (goStage) or a workstream.
  useFactoryOpen((g) => {
    if (g.to !== "stage" && g.to !== "workstreams") return false;
    const w = wsList.find((x) => x.name === g.ws || x.id === g.ws) || cur;
    if (editing) { flash("Save or discard your edits to " + cur.name + " first."); return true; }
    const ns = w.id === ws ? nodes : store[w.id]?.nodes || [];
    const target = g.id ? ns.find((n) => n.id === g.id || nameOf(n.data as AnyData).toLowerCase() === g.id!.toLowerCase()) : undefined;
    if (w.id !== ws) load(w.id, store);
    setTeamOpen(null);
    if (target) setTimeout(() => focus(target.id), w.id !== ws ? 250 : 0);
    return true;
  });
  const probList = probs ? flowProblems(nodes, edges) : [];
  const others = nodes.filter((n) => n.id !== sel && n.type !== "start").map((n) => ({ id: n.id, name: (StageRef.current[n.id] ? "Stage " + StageRef.current[n.id] + " · " : "") + nameOf(n.data as AnyData) }));

  return <div className={"wf-app wf-" + mode}>
    <header className="wf-top">
      {editing ? <div className="wf-editing"><span className="wf-chip">✎ Editing</span><i style={{ background: cur.tone }} /><input className="wf-name" value={cur.name} onChange={(e) => rename(e.target.value)} aria-label="Workstream name" /></div>
        : <div className="wf-ws" role="group" aria-label="Workstream">{wsList.map((w) => <button key={w.id} className={w.id === ws ? "on" : ""} aria-pressed={w.id === ws} onClick={() => switchWs(w.id)}><i style={{ background: w.tone }} />{w.name}</button>)}<button className="wf-new" onClick={newWs}>+ New workstream</button></div>}
      <span style={{ flex: 1 }} />
      {editing ? <>
        <span className="wf-dirty">{drafts.includes(ws) ? "● New, not saved yet" : dirty ? "● Unsaved changes" : "No changes yet"}</span>
        <button className="wf-btn" onClick={fit}>Fit</button>
        <button className="wf-btn" onClick={clone}>Clone</button>
        <button className="wf-btn wf-btn-del" onClick={delWs}>Delete</button>
        <button className="wf-btn" onClick={discard}>Discard</button>
        <button className="wf-btn primary" onClick={save}>{dirty || drafts.includes(ws) ? "Save workstream" : "Done"}</button>
      </> : <>
        <span className="wf-saved">Saved <code>{fileOf(cur.name)}</code> · {saved[ws] || "just now"}</span>
        <label className="wf-toggle"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Show runs</label>
        <button className="wf-btn" onClick={fit}>Fit</button>
        <button className="wf-btn primary" onClick={startEdit}>✎ Edit flow</button>
      </>}
    </header>
    {ask && <div className="wf-ask wf-ask-bar" role="alertdialog" aria-label={ask.ok}><span>{ask.text}</span><span className="wf-ask-b"><button className="wf-btn" autoFocus onClick={() => setAsk(null)}>Cancel</button><button className="wf-del" onClick={ask.run}>{ask.ok}</button></span></div>}
    {probs && <div className="wf-probs" role="alert"><b>{probList.length ? "Fix these before saving " + cur.name : "No problems left. Save again."}</b>{probList.map((p, i) => <button key={i} className="wf-prob" disabled={!p.id} onClick={() => p.id && focus(p.id)}>{p.text}</button>)}<button className="wf-x" aria-label="Hide the problem list" onClick={() => setProbs(false)}>✕</button></div>}
    <div className="wf-body">
      {editing ? <nav className="wf-pal" aria-label="Blocks">
        <span className="wf-cap">Blocks</span>
        {PALETTE.map((p) => <button key={p.kind} draggable onDragStart={(e) => e.dataTransfer.setData("application/wf", p.kind)} onClick={() => add(p.kind)} className="wf-pal-item"><i className={p.kind === "decision" || p.kind === "gate" ? "dia" : p.kind === "command" ? "cmdi" : ""} style={{ background: p.tone }} /><span><b>{p.label}</b><small>{p.hint}</small></span></button>)}
        <small className="wf-note">Drag a block onto the canvas, or tap to add it. Link blocks by dragging from a dot, or with "Leads to" in the block's panel. A diamond's green dot (✓) is yes and its amber dot (✕) is no; a no branch can point back to an earlier stage. Select a link and press Delete to remove it.</small>
        <span style={{ flex: 1 }} />
        <div className="wf-legend"><span className="wf-cap">{cur.name}</span><span>{plural(nodes.filter((n) => n.type === "team").length, "stage")} · {plural(nodes.filter((n) => n.type === "decision").length, "decision")}{nodes.some((n) => n.type === "command") ? " · " + plural(nodes.filter((n) => n.type === "command").length, "command") : ""} · {plural(nodes.filter((n) => n.type === "gate").length, "gate")}</span></div>
      </nav> : <nav className="wf-pal" aria-label="Running now">
        <span className="wf-cap">Running now</span>
        {active.length && live ? active.map((n) => { const d = n.data as AnyData; const t = stateTone[d.live!.state || "idle"]; return <button key={n.id} className={"wf-run" + (sel === n.id ? " on" : "")} aria-pressed={sel === n.id} onClick={() => focus(n.id)}><i style={{ background: t, boxShadow: "0 0 8px " + t }} /><span><b>{StageRef.current[n.id] ? <span className="wf-stchip">Stage {StageRef.current[n.id]}</span> : null} {nameOf(d)}</b><small>{plural(d.live!.items || 0, "item")} · {stateWord[d.live!.state || "idle"]}</small></span></button>; })
          : <small className="wf-note">{live ? "Nothing running in " + cur.name + "." : "Run state is hidden."}</small>}
        <span className="wf-cap" style={{ marginTop: 10 }}>Glow</span>
        {(["working", "waiting", "needs", "escalated"] as const).map((s) => <span key={s} className="wf-key"><i style={{ background: stateTone[s] }} />{stateWord[s]}</span>)}
        <span style={{ flex: 1 }} />
        <div className="wf-legend"><span className="wf-cap">{cur.name} now</span><span>{plural(nodes.filter((n) => n.type === "team").length, "stage")} · {plural(nodes.filter((n) => n.type === "decision").length, "decision")}{nodes.some((n) => n.type === "command") ? " · " + plural(nodes.filter((n) => n.type === "command").length, "command") : ""} · {plural(nodes.filter((n) => n.type === "gate").length, "gate")}</span><span>{plural(nodes.reduce((a, n) => a + ((n.data as AnyData).live?.items || 0), 0), "item")} in flight</span></div>
      </nav>}
      <div className="wf-canvas" ref={wrap} onDragOver={(e) => { if (editing) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }} onDrop={onDrop}>
        <ReactFlow colorMode="dark" nodes={nodes} edges={shownEdges} nodeTypes={nodeTypes} connectionMode={ConnectionMode.Loose}
          nodesDraggable={editing} nodesConnectable={editing} edgesFocusable={editing} edgesReconnectable={editing}
          onNodesChange={(c) => { if (editing && [...c].some((x) => (x.type === "position" && x.dragging) || x.type === "remove")) setDirty(true); onNodesChange(c); }}
          onEdgesChange={(c) => { if (editing && [...c].some((x) => x.type === "remove")) setDirty(true); onEdgesChange(c as any); }} onConnect={onConnect}
          onBeforeDelete={async ({ nodes: ns }) => { if (ns.length) { flash("Use Remove block in the block's panel to remove a block."); return false; } return true; }}
          onNodeClick={(_, n) => { setTeamOpen(null); setSel(n.id); reveal(n.id); }} onNodeDoubleClick={(_, n) => { if (n.type === "team") openTeamOf(n.id); }} onPaneClick={() => setSel(null)} defaultViewport={{ x: 24, y: 40, zoom: 1 }} panOnScroll minZoom={0.3} maxZoom={1.6} proOptions={{ hideAttribution: true }} deleteKeyCode={editing ? ["Delete", "Backspace"] : null}>
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color={editing ? "#3a414c" : "#22272f"} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(n) => (n.type === "decision" ? C.jev : n.type === "gate" ? C.gate : n.type === "command" ? "#fb923c" : n.type === "team" ? C.dev : C.muted)} maskColor="rgba(15,17,21,0.7)" style={{ background: C.card, width: 150, height: 96 }} />
        </ReactFlow>
        {toast && <div className="wf-toast" role="status" aria-live="polite">{toast}</div>}
      </div>
      {selNode && <Inspector key={selNode.id + mode} node={selNode} ro={!editing} edit={startEdit} update={update} remove={remove} dup={dup} close={() => setSel(null)} openTeam={() => selNode && openTeamOf(selNode.id)} wsName={cur.name} items={itemsOf(selNode.id)} openItem={openItem} others={others} linkOf={linkOf} link={link} openIntake={() => { if (!factoryGo({ to: "settings", section: "intake", from: "Workstreams" })) flash("Opens Settings › Intake on the factory board."); }} />}
      {teamNode && <TeamSummary key={teamOpen!} name={teamNode.team} def={Shared.teams[teamNode.team]} usedBy={usedBy(teamNode.team)} live={teamNode.live} onClose={() => setTeamOpen(null)} onMissing={() => flash("Open the Teams tab to change " + teamNode.team)} />}
    </div>
  </div>;
}


const SCOPES = ["Factory", "Development", "Support", "Docs"];
function cmdUses(id: string): string[] {
  const out: string[] = [];
  for (const [ws, f] of Object.entries(FlowStore.flows)) for (const n of f.nodes) { const d = n.data as any; if ((d.kind === "command" && d.cmd === id) || (d.kind === "team" && d.exitBy === "cmd" && d.exitCmd === id)) out.push((FlowStore.names[ws] || ws) + " › " + (d.title || d.stage)); }
  for (const [tn, t] of Object.entries(Shared.teams)) for (const r of t.roles) { const s: any = (r as any).start; if (s?.kind === "cond" && s.check === "command" && s.cmdId === id) out.push(tn + " › " + r.name + " starts"); }
  if (UiT.list.some((t) => t.kind === "command" && t.id === id)) out.push("UI testing › UI tester");
  if (UiApp.start === id) out.push("UI testing › Start it with");
  return out;
}
/** Settings › Commands: the factory's own list. Mounted into <div data-commands-root> on the board. */
function CommandsApp() {
  useShared();
  const [open, setOpen] = useState<string | null>(null);
  const [d, setD] = useState<CmdT | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [ask, setAsk] = useState<null | (() => void)>(null);
  const [running, setRunning] = useState(false);
  const [toast, setToast] = useState("");
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const base = open && !isNew ? cmdById(open) : undefined;
  const dirty = !!d && (isNew || JSON.stringify(base) !== JSON.stringify(d));
  const guard = (next: () => void) => { if (dirty) setAsk(() => next); else next(); };
  const pickNow = (c: CmdT) => { setAsk(null); setIsNew(false); setOpen(c.id); setD(JSON.parse(JSON.stringify(c))); };
  const pick = (c: CmdT) => { if (c.id !== open) guard(() => pickNow(c)); };
  const add = () => guard(() => { const c = cmdSeed("cmd-" + Date.now().toString(36), "", "", "Factory", "exit", 10); setAsk(null); setIsNew(true); setOpen(c.id); setD(c); });
  const closeEd = () => guard(() => { setAsk(null); setOpen(null); setD(null); setIsNew(false); });
  const save = () => { if (!d) return; Cmds.list = isNew ? [...Cmds.list, d] : Cmds.list.map((x) => (x.id === d.id ? d : x)); setIsNew(false); bump(); flash("Saved " + d.name + " in .conductor/factory.json"); };
  const del = () => { if (!d) return; Cmds.list = Cmds.list.filter((x) => x.id !== d.id); bump(); setOpen(null); setD(null); flash("Removed " + d.name); };
  const run = () => { if (!d) return; const id = d.id; setRunning(true); setTimeout(() => { const last = d.kind === "agent" ? { ok: true, text: "Jev: pass · 0.92", at: "just now" } : { ok: true, text: "passed · exit 0 · 9s", at: "just now" }; Cmds.list = Cmds.list.map((x) => (x.id === id ? { ...x, last } : x)); setD((o) => (o && o.id === id ? { ...o, last } : o)); setRunning(false); bump(); }, 1400); };
  useHere("Commands", open && !isNew ? { to: "settings", section: "commands", id: open } : undefined);
  useFactoryOpen((g) => { if (g.to !== "settings" || g.section !== "commands") return false; const c = g.id ? cmdById(g.id) : undefined; if (c) pickNow(c); return true; });
  const set = (p: Partial<CmdT>) => setD((o) => (o ? { ...o, ...p } : o));
  const flat = d && d.kind === "terminal" ? runsAs(d) : "";
  const len = d ? (d.kind === "terminal" ? d.cmd.length : d.prompt.length) : 0;
  const max = d?.kind === "terminal" ? 4000 : 256000;
  const uses = d && !isNew ? cmdUses(d.id) : [];
  const empty = !!d && !(d.kind === "terminal" ? d.cmd : d.prompt).trim();
  const why = !d ? "" : !d.name.trim() ? "Give it a name to save it." : empty ? (d.kind === "terminal" ? "Type the command to save it." : "Write the prompt to save it.") : len > max ? "Too long to save." : "";
  return <div className="cmd-app">
    <header className="cmd-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22", width: 30, height: 30 }}>{term}</span><span className="tm-head-t"><b>Commands</b><small>Scripts and checks the factory runs: as a command block in a workstream, as a role's start condition, as a stage's exit check, or to start the app for UI testing. Each one runs in a real Orca terminal in the item's worktree; the exit code is the result.</small></span><span style={{ flex: 1 }} /><button className="wf-btn" onClick={add}>+ New command</button></header>
    <div className="cmd-orca"><span>{term}</span><small>Import from Orca quick commands: not available yet. Orca does not let plugins list or run them.</small></div>
    <div className="cmd-main">
      <div className="cmd-list" role="list">{Cmds.list.map((c) => { const u = cmdUses(c.id); return <button key={c.id} role="listitem" aria-current={open === c.id ? "true" : undefined} className={"cmd-row" + (open === c.id ? " on" : "")} onClick={() => pick(c)}>
        <span className="cmd-row-top"><b>{c.name}</b><span className="cmd-kind">{c.kind === "agent" ? "✦ Ask an agent" : "▷ Terminal"}</span><span className="tm-pill">{c.scope}</span><span style={{ flex: 1 }} /><ResultChip last={c.last} /></span>
        <span className={(c.kind === "agent" ? "cmd-prompt " : "wf-mono ") + "cmd-line"}>{c.kind === "agent" ? (AGL[c.agent] || c.agent) + ": " + c.prompt.slice(0, 90) + "…" : c.cmd}</span>
        <span className="cmd-row-sub">{JUDGE[c.judge]} · {c.timeout} min{c.resultFile ? " · result file" : ""} · {u.length ? "used by " + u.length : "not used yet"}</span>
      </button>; })}{isNew && d ? <button role="listitem" className="cmd-row on" aria-current="true"><span className="cmd-row-top"><b>{d.name || "New command"}</b><span className="cmd-kind">not saved yet</span></span></button> : null}</div>
      {d && <aside className="cmd-ed" aria-label="Command">
        <div className="wf-m-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22" }}>{term}</span><span><span className="wf-cap">{isNew ? "New command" : "Command"}</span><b>{d.name || "(no name)"}</b></span><span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close the command" onClick={closeEd}>✕</button></div>
        {ask && <div className="wf-ask" role="alertdialog" aria-label="Unsaved changes"><span>{isNew ? "This new command is not saved." : "Unsaved changes to " + (base?.name || d.name) + "."} Leave it?</span><span className="wf-ask-b"><button className="wf-btn" autoFocus onClick={() => setAsk(null)}>Keep editing</button><button className="wf-del" onClick={() => { const f = ask; setAsk(null); setIsNew(false); f(); }}>Discard</button></span></div>}
        <div className="cmd-ed-body">
        <label className="tm-f">Name<input value={d.name} placeholder="release check" onChange={(e) => set({ name: e.target.value })} /></label>
        <div className="tm-f">Kind<Seg label="Kind" value={d.kind} options={[["terminal", "Terminal command"], ["agent", "Ask an agent"]]} onChange={(v) => set({ kind: v, judge: v === "agent" ? "model" : d.judge })} /></div>
        {d.kind === "terminal" ? <label className="tm-f">Command<textarea className="wf-mono" rows={3} value={d.cmd} placeholder="./scripts/release-check.sh" onChange={(e) => set({ cmd: e.target.value })} />
          <small className={len > max ? "tm-err" : ""}>{len} / {max} characters · keep long logic in a script file in the repo and call it here</small>
          {/\n/.test(d.cmd.trim()) && <small className="cap-warn">⚠ Several lines: Orca joins them with "; ". Heredocs and multi-line if or for blocks break; move them into a script file.</small>}
          {d.cmd.trim() && <small>Runs as <code>{flat}</code> in a new terminal in the item's worktree, on the host that runs it (your login shell).</small>}</label>
          : <><label className="tm-f">Agent<select value={d.agent} onChange={(e) => set({ agent: e.target.value })}>{Object.keys(AGENT_MODELS).map((x) => <option key={x} value={x}>{AGL[x]}</option>)}</select></label>
          <label className="tm-f">Prompt<textarea rows={6} value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} /><small>{len} characters · up to 256 KB. Ask for a clear PASS or FAIL so Jev can read the answer.</small></label></>}
        <div className="tz-two"><label className="tm-f">Scope<select value={d.scope} onChange={(e) => set({ scope: e.target.value })}>{SCOPES.map((x) => <option key={x}>{x}</option>)}</select><small>{d.scope === "Factory" ? "Every workstream can use it." : "Only " + d.scope + " offers it."}</small></label>
          <div className="tm-f">Timeout<Stepper label="timeout" value={d.timeout} step={5} min={1} max={120} fmt={(v) => v + " min"} onChange={(v) => set({ timeout: v })} /><small>Past this the run stops and counts as unclear.</small></div></div>
        <div className="tm-f">Pass or fail by<Seg label="Pass or fail by" value={d.judge} options={(d.kind === "agent" ? [["model", "Jev reads the answer"]] : [["exit", "Exit code"], ["exit+model", "Exit code, then Jev"], ["model", "Jev reads the output"]]) as [CmdT["judge"], string][]} onChange={(v) => set({ judge: v })} />
          <small>{d.judge === "exit" ? "0 passes, anything else fails. No model call." : d.judge === "exit+model" ? "The exit code decides when it is clear; a timeout or flaky result goes to Jev with the output." : "Jev reads the output and answers pass or fail with how sure it is."}</small></div>
        {d.judge !== "exit" && <DecRef id="cmdcheck" from="Commands" />}
        {d.kind === "terminal" && <div className="tm-f"><span className="cap-h"><span>Script writes a result file</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={d.resultFile} aria-label="Script writes a result file" className={"cap-sw" + (d.resultFile ? " on" : "")} onClick={() => set({ resultFile: !d.resultFile })}><span /></button></span>
          <small>{d.resultFile ? "The factory reads .conductor/runs/<run>/result.json ({ \"ok\": true, \"summary\": \"…\" }) instead of the terminal's exit code. Safer for long scripts: it still works if the terminal closes." : "Off: the terminal's exit code is the result."}</small></div>}
        <div className="tm-f">Last run{running ? <span className="cmd-res mid">running…</span> : <span className="cmd-last"><ResultChip last={d.last} />{d.last ? <small>{d.last.at}</small> : null}</span>}</div>
        <div className="tm-f">Used by{uses.length ? <div className="wf-tags">{uses.map((u) => <span key={u} className="tm-pill">{u}</span>)}</div> : <small>Nothing yet. Pick it in a command block, a stage's exit check, a role's start condition or Settings › UI testing.</small>}</div>
        </div>
        <div className="tm-pfoot"><button className="wf-btn" disabled={dirty || running || empty} onClick={run}>▷ Run now</button>{isNew ? <button className="wf-btn" onClick={closeEd}>Cancel</button> : <button className="wf-del" disabled={!!uses.length} onClick={del}>Remove</button>}<span style={{ flex: 1 }} /><button className="wf-btn primary" disabled={!!why || !dirty} onClick={save}>Save</button></div>
        <small className="cmd-why">{why || (uses.length && !isNew ? "In use in " + plural(uses.length, "place") + ", so it cannot be removed. Change those first. " : "") + (dirty && !why ? "Save to run it." : "")}</small>
      </aside>}
    </div>
    {toast && <div className="wf-toast" role="status" aria-live="polite">{toast}</div>}
  </div>;
}

// ----- UI testing: tools that open and drive a UI. Settings › UI testing keeps the list; a role's UI testing switch picks from it.
type UiKind = "orca" | "skill" | "mcp" | "command";
type UiTool = { id: string; name: string; kind: UiKind; ref: string; what: string; best: string; agents: string[]; missing: string[]; note?: string; on: boolean };
const UIK: Record<UiKind, [string, string, string]> = { orca: ["Orca built-in", "◉", "#6d8cff"], skill: ["Agent skill", "✦", "#2dd4bf"], mcp: ["MCP server", "⧉", "#7dd3fc"], command: ["Command", "▷", "#fb923c"] };
const UIKINDS: UiKind[] = ["orca", "skill", "mcp", "command"];
const UiT = { list: [
  { id: "orca-browser", name: "Orca browser", kind: "orca", ref: "Comes with Orca · orca-cli skill", what: "Opens the app in Orca's own browser for the item's worktree: go to pages, click, fill forms, read the page, take screenshots.", best: "Web apps", agents: ALLAG, missing: [], note: "Nothing to install. The default for web apps.", on: true },
  { id: "orca-computer", name: "Orca computer use", kind: "orca", ref: "Comes with Orca · computer-use skill", what: "Drives a real app window through its accessibility tree: clicks, typing, menus, dialogs, screenshots. Runs in the background where macOS allows.", best: "Desktop apps, Chrome or Safari windows", agents: ALLAG, missing: ["Ubuntu server"], note: "Needs Accessibility and Screen Recording permission on the Mac. The Ubuntu server has no screen.", on: true },
  { id: "playwright-skill", name: "playwright-skill", kind: "skill", ref: "~/.claude/skills (personal)", what: "The agent writes and runs short Playwright scripts against the app, then reports with screenshots.", best: "Web apps, scripted flows", agents: ["claude", "opencode", "omp"], missing: [], on: true },
  { id: "agent-desktop", name: "agent-desktop", kind: "skill", ref: "~/.claude/skills (personal)", what: "Operates desktop apps through native accessibility trees with the agent-desktop CLI.", best: "Desktop apps", agents: ["claude"], missing: ["Ubuntu server"], on: false },
  { id: "playwright", name: "playwright", kind: "mcp", ref: "orca mcp list", what: "Browser automation the agent calls step by step: open, click, type, snapshot the page.", best: "Web apps, exploring", agents: ALLAG, missing: ["Ubuntu server"], on: true },
  { id: "chrome-devtools", name: "chrome-devtools", kind: "mcp", ref: "orca mcp list", what: "Drives Chrome and reads its console, network and performance panels.", best: "Web apps, debugging", agents: ["claude", "codex", "gemini"], missing: [], on: false },
  { id: "e2e", name: "e2e suite", kind: "command", ref: "Settings › Commands", what: "Runs the repo's end-to-end tests. The exit code says pass or fail; no model needed.", best: "Repeatable pass or fail", agents: ALLAG, missing: [], on: true },
] as UiTool[] };
const UiApp = { url: "http://localhost:5173", start: "devsrv", wait: 60, shots: "steps" as "steps" | "fail" | "end", record: true, approvals: true, oneAtATime: true };
const uiTool = (id: string) => UiT.list.find((t) => t.id === id);
/** A command tester keeps only the command's id; its name comes from Settings › Commands. */
const tName = (t: UiTool) => (t.kind === "command" ? cmdById(t.id)?.name || t.name : t.name);
/** Agent skills that drive a UI: the only ones "Mark a skill" offers. */
const UI_SKILLS = ["webapp-testing", "playwright-skill", "agent-desktop"];
function uiUses(id: string): string[] {
  const out: string[] = [];
  for (const [tn, t] of Object.entries(Shared.teams)) for (const r of [...t.roles, ...t.cands] as any[]) if (r.ui?.on && r.ui.testers.includes(id)) out.push(tn + " › " + r.name);
  return out;
}
function goToSettings(section: string, from = "Teams") { return factoryGo({ to: "settings", section, from }); }
function UiChip({ t, agent, onRemove }: { t: UiTool; agent?: string; onRemove?(): void }) {
  const ok = !agent || t.agents.includes(agent);
  const col = UIK[t.kind][2];
  return <span className={"ui-chip" + (ok ? "" : " bad")} style={ok ? { color: col, borderColor: col + "55", background: col + "14" } : undefined} title={UIK[t.kind][0] + " · " + t.what + (ok ? "" : " · not available for " + (AGL[agent || ""] || agent))}>{UIK[t.kind][1]} {tName(t)}{ok ? null : <small> · not for {AGL[agent || ""] || agent}</small>}{onRemove && <button aria-label={"Remove UI tester " + tName(t)} onClick={onRemove}>✕</button>}</span>;
}
/** The UI testing switch on a role or candidate. On adds the wizard's UI testing step, where its UI testers are picked. */
function UiField({ v, set }: { v: any; set(p: any): void }) {
  useShared();
  const ui = v.ui || { on: false, testers: [] };
  // Suggest UI testing only for a tester-like role that also works where a UI is: the harness, the UI folders, or a browser.
  const suggest = /(^|[^a-z])(qa|tester|checker|e2e|ui)([^a-z]|$)/i.test(v.name || "") && /dev\/|src\/ui|harness|browser|screen|\bui\b/i.test([...(v.folders || []), v.instr || ""].join(" "));
  const chosen = (ui.testers as string[]).map(uiTool).filter(Boolean) as UiTool[];
  return <div className="tm-f cap">
    <span className="cap-h"><span>UI testing</span><span style={{ flex: 1 }} />
      <button role="switch" aria-checked={ui.on} aria-label="UI testing" className={"cap-sw" + (ui.on ? " on" : "")} onClick={() => set({ ui: { on: !ui.on, testers: ui.testers || [] } })}><span /></button><small>{ui.on ? "On" : "Off"}</small></span>
    {!ui.on ? <small>{suggest ? <span className="ui-sugg">Suggested for {v.name}: its folders or instructions point at the app's UI. Turn on if it opens and drives the app.</span> : "Off: this role does not open or drive a UI."}</small>
      : <>{chosen.length ? <div className="wf-tags">{chosen.map((t) => <UiChip key={t.id} t={t} agent={v.agent} />)}</div> : null}
        <small className="ui-next">→ You pick {chosen.length ? "or change " : ""}its UI testers in the next step, <b>UI testing</b>: Orca built-ins, agent skills, MCP servers or commands.</small></>}
  </div>;
}
/** The UI tester picker for one role, on the wizard's UI testing step. */
function UiPicker({ v, set }: { v: any; set(p: any): void }) {
  useShared();
  const [pick, setPick] = useState(!(v.ui?.testers || []).length);
  const ui = v.ui || { on: true, testers: [] };
  const setUi = (p: any) => set({ ui: { ...ui, ...p } });
  const chosen = (ui.testers as string[]).map(uiTool).filter(Boolean) as UiTool[];
  const away = chosen.filter((t) => t.missing.length);
  return <div className="ui-picker">
      <div className="wf-tags">{chosen.map((t) => <UiChip key={t.id} t={t} agent={v.agent} onRemove={() => setUi({ testers: ui.testers.filter((x: string) => x !== t.id) })} />)}{ui.testers.length < 3 && <button className={"wf-add" + (pick ? " on" : "")} onClick={() => setPick(!pick)}>+ UI tester</button>}</div>
      {pick && <div className="ui-pick">{UIKINDS.map((k) => { const ts = UiT.list.filter((t) => t.on && t.kind === k && !ui.testers.includes(t.id)); if (!ts.length) return null; return <div key={k} className="ui-pick-g"><span className="ui-pick-h" style={{ color: UIK[k][2] }}>{UIK[k][1]} {UIK[k][0]}</span>{ts.map((t) => { const ok = t.agents.includes(v.agent); return <button key={t.id} className={"ui-opt" + (ok ? "" : " off")} disabled={!ok} title={ok ? t.what : "Not available for " + AGL[v.agent]} onClick={() => { setUi({ testers: [...ui.testers, t.id] }); setPick(false); }}><b>{tName(t)}{t.id === "orca-browser" ? " · recommended" : ""}</b><small>{ok ? t.best : "not for " + AGL[v.agent]}{t.missing.length ? " · ⚠ not on " + t.missing.join(", ") : ""}</small></button>; })}</div>; })}<small>Up to 3. Only the UI testers offered in Settings › UI testing show here. A common pair: one to explore (Orca browser, a skill or an MCP server) and a command to confirm.</small></div>}
      {away.length ? <small className="cap-warn">⚠ {away.map(tName).join(", ")} {away.length > 1 ? "are" : "is"} not available on the Ubuntu server, so the lead starts this role on the Mac.</small> : null}
      {chosen.some((t) => t.id === "orca-computer") && <small>Orca computer use needs Accessibility and Screen Recording permission for Orca on the Mac (System Settings › Privacy and Security).</small>}
      {chosen.some((t) => t.kind === "skill" || t.kind === "mcp") && <small>Skills and MCP servers picked here are added on top of the role's Skills and MCP servers, also when those switches are off or set to Only these. The role panel lists them as a separate group.</small>}
      <DecRef id="uicheck" from="Teams" pre={(chosen.some((t) => t.kind === "command") ? "The command's exit code decides first. Otherwise " : "") + "Jev reads the tester's report and screenshots and answers pass or fail. "} />
  </div>;
}
const uiMembers = (t: TeamT) => t.mode === "none" ? [] : ([...t.roles.map((r, i) => ({ r: r as any, kind: "role" as const, i })), ...t.cands.map((r, i) => ({ r: r as any, kind: "cand" as const, i }))]).filter((m) => m.r.ui?.on);
/** Settings › UI testing. Mounted into <div data-uitest-root> on the board. */
function UiTestApp() {
  useShared();
  const [adding, setAdding] = useState<UiKind | null>(null);
  const [, force] = useState(0);
  const upd = (f: () => void) => { f(); bump(); force((x) => x + 1); };
  const [msg, setMsg] = useState("");
  useFactoryOpen((g) => g.to === "settings" && g.section === "uitest");
  const toDecisions = () => { if (!factoryGo({ to: "settings", section: "decisions", from: "UI testing" })) setMsg("Opens Settings › Decisions on the factory board."); };
  const uic = useDecisions().uicheck;
  const listed = (s: string) => UiT.list.some((t) => t.id === s);
  const sources: Record<UiKind, string[]> = {
    orca: [],
    skill: UI_SKILLS.filter((s) => !listed(s)),
    mcp: Object.keys(MCPINFO).filter((s) => !listed(s) && /browser|chrome|playwright|click/i.test(s + " " + MCPINFO[s][0])),
    command: Cmds.list.filter((c) => c.kind === "terminal" && c.id !== UiApp.start && !listed(c.id)).map((c) => c.id),
  };
  const addFrom = (k: UiKind, id: string) => upd(() => {
    const c = k === "command" ? cmdById(id) : undefined;
    UiT.list = [...UiT.list, { id, name: c ? c.name : id, kind: k, ref: k === "skill" ? (SKINFO[id]?.[1] || "~/.claude/skills (personal)") : k === "mcp" ? "orca mcp list" : "Settings › Commands", what: k === "skill" ? "Agent skill you marked as a UI tester." : k === "mcp" ? (MCPINFO[id]?.[0] || "MCP server") + ", marked as a UI tester." : (c?.cmd || "") + " · the exit code is the result.", best: "Marked by you", agents: k === "skill" ? (SKINFO[id]?.[2] || ["claude"]) : k === "mcp" ? (MCPINFO[id]?.[1] || ALLAG) : ALLAG, missing: k === "mcp" ? (MCPINFO[id]?.[2] || []) : [], on: true }];
    setAdding(null);
  });
  return <div className="cmd-app ui-app">
    <header className="cmd-head"><span className="wf-icon" style={{ color: "#6d8cff", background: "#6d8cff22", width: 30, height: 30 }}>◉</span><span className="tm-head-t"><b>UI testing</b><small>Tools that open the app and drive its UI, of four kinds: Orca built-ins, agent skills, MCP servers and commands. A role with its UI testing switch on picks from the ones offered here.</small></span></header>
    <div className="ui-scroll">
    <section className="ui-box"><h4>App under test</h4>
      <div className="tz-two"><label className="tm-f">Address<input className="wf-mono" value={UiApp.url} onChange={(e) => upd(() => { UiApp.url = e.target.value; })} /><small>The page UI testers open first.</small></label>
        <div className="tm-f">Start it with<CmdPick value={UiApp.start} kinds={["terminal"]} from="UI testing" onChange={(id) => upd(() => { UiApp.start = id; })} /><small>Runs in the item's worktree before the first UI test. Ready when the address answers, within {UiApp.wait} s.</small></div></div>
      <small className="wf-note">Desktop apps: leave the address empty and name the app in the role's instructions; Orca computer use or agent-desktop finds its window.</small>
    </section>
    <section className="ui-box"><h4>UI testers <span className="tm-ncount">{UiT.list.filter((t) => t.on).length} offered</span></h4>
      {UIKINDS.map((k) => <div key={k} className="ui-grp">
        <div className="ui-grp-h"><span style={{ color: UIK[k][2] }}>{UIK[k][1]}</span><b>{UIK[k][0]}</b><small>{k === "orca" ? "Come with Orca; always listed." : k === "skill" ? "From Settings › Skills: skills that teach the agent to drive a UI." : k === "mcp" ? "From orca mcp list: servers the agent calls step by step." : "From Settings › Commands: fixed test suites, pass or fail by exit code."}</small><span style={{ flex: 1 }} />{k !== "orca" && <button className={"wf-add" + (adding === k ? " on" : "")} aria-expanded={adding === k} onClick={() => setAdding(adding === k ? null : k)}>+ Mark {k === "skill" ? "a skill" : k === "mcp" ? "a server" : "a command"}</button>}</div>
        {adding === k && <div className="wf-tags tm-skpick">{sources[k].length ? sources[k].map((s) => <button key={s} className="wf-opt" onClick={() => addFrom(k, s)}>{k === "command" ? cmdById(s)?.name : s}</button>) : <small>Nothing else to mark.</small>}<small>{k === "skill" ? "Only skills that drive a UI are listed." : k === "mcp" ? "Only servers that drive a browser are listed." : "Only terminal commands are listed."}</small></div>}
        {UiT.list.filter((t) => t.kind === k).map((t) => { const u = uiUses(t.id); return <div key={t.id} className={"ui-row" + (t.on ? "" : " off")}>
          <span className="ui-row-main"><span className="ui-row-top"><b>{tName(t)}</b><span className="tm-pill">{t.best}</span>{t.missing.length ? <span className="ui-miss">not on {t.missing.join(", ")}</span> : null}</span>
            <small>{t.what}</small>
            <small className="ui-meta">{t.ref} · {t.agents.length === ALLAG.length ? "every agent" : t.agents.map((x) => AGL[x]).join(", ")} · {u.length ? "used by " + u.join(", ") : "not used yet"}{t.note ? " · " + t.note : ""}</small></span>
          <span className="ui-row-sw"><button role="switch" aria-checked={t.on} aria-label={"Offer " + tName(t) + " to roles"} className={"cap-sw" + (t.on ? " on" : "")} disabled={!!u.length && t.on} onClick={() => upd(() => { UiT.list = UiT.list.map((x) => (x.id === t.id ? { ...x, on: !x.on } : x)); })}><span /></button><small>{t.on ? (u.length ? "Offered · in use" : "Offered") : "Hidden"}</small>
            {t.kind !== "orca" && (u.length ? null : <button className="ui-rm" aria-label={"Remove UI tester " + tName(t)} onClick={() => upd(() => { UiT.list = UiT.list.filter((x) => x.id !== t.id); })}>Remove</button>)}</span>
        </div>; })}
      </div>)}
    </section>
    <section className="ui-box"><h4>Evidence</h4>
      <div className="tm-f">Screenshots<Seg value={UiApp.shots} options={[["steps", "Every step"], ["fail", "Failures only"], ["end", "End of each test"]]} onChange={(x) => upd(() => { UiApp.shots = x; })} /><small>Saved with the run report under .conductor/runs/&lt;run&gt;/ui/.</small></div>
      <div className="cap-h"><span>Short screen recording when a UI test fails</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.record} aria-label="Recording on failure" className={"cap-sw" + (UiApp.record ? " on" : "")} onClick={() => upd(() => { UiApp.record = !UiApp.record; })}><span /></button></div>
      <div className="cap-h"><span>Show screenshots on the approval card</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.approvals} aria-label="Screenshots on approvals" className={"cap-sw" + (UiApp.approvals ? " on" : "")} onClick={() => upd(() => { UiApp.approvals = !UiApp.approvals; })}><span /></button></div>
      <small className="wf-note">Jev reads the same screenshots for the UI check. {uic ? decText(uic) + " " : ""}<button className="st-link" onClick={toDecisions}>Settings › Decisions →</button></small>
      {msg && <small>{msg}</small>}
    </section>
    <section className="ui-box"><h4>Sharing the app</h4>
      <div className="cap-h"><span>One UI tester per app window at a time</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.oneAtATime} aria-label="One UI tester at a time" className={"cap-sw" + (UiApp.oneAtATime ? " on" : "")} onClick={() => upd(() => { UiApp.oneAtATime = !UiApp.oneAtATime; })}><span /></button></div>
      <small>{UiApp.oneAtATime ? "Two roles never click in the same window: the second waits for the first. The Orca browser gives each worktree its own tab, so roles in different worktrees still run side by side." : "Off: roles may drive the same window at once, and their clicks can collide."}</small>
    </section>
    </div>
  </div>;
}
// Seeded teams: their tester and QA roles start with UI testing on.
for (const [tn, t] of Object.entries(Shared.teams)) for (const r of t.roles as any[]) if (["qa-live:tester", "ui-polish:checker"].includes(tn + ":" + r.name) && !r.ui) r.ui = { on: true, testers: ["orca-browser", "e2e"] };

// ----- Archive: ended runs, kept long term. Mounted into <div data-archive-root> (Archive tab) and <div data-archset-root> (Settings › Archive).
type Outcome = "done" | "partial" | "failed" | "cancelled";
type ArMember = { role: string; rt: string; state: "done" | "failed" | "retired"; result: string; cost: number; fb?: string };
type ArTask = { id: string; title: string; owner: string; state: "done" | "dropped" | "open"; result: string; rework?: number };
type ArDec = { kind: "gate" | "jev" | "cmd" | "ui"; text: string; who: string; res: "pass" | "fail" | "approved" | "sent back" | "unsure" | "escalated" | "cancelled"; sure?: number; shots?: string[] };
type ArRun = { id: string; item: string; itemTitle: string; ws: string; stage: string; team: string; lead: string; mode: "Team" | "Delegation"; start: string; end: string; day: string; mins: number; rounds: string; outcome: Outcome; cost: number; tok: number; pr?: string; prState?: "open" | "merged"; close: string; summary: string; acc: [string, boolean | null, string][]; members: ArMember[]; tasks: ArTask[]; decs: ArDec[]; files: [string, number, number][]; events: [string, string][]; ago?: number };
const OUT: Record<Outcome, [string, string]> = { done: ["Done", "#30a46c"], partial: ["Partly done", "#f5a524"], failed: ["Failed", "#e5484d"], cancelled: ["Cancelled", "#9aa3ad"] };
const WSC: Record<string, string> = { Development: "#60a5fa", Support: "#f472b6", Docs: "#34d399", "No workstream": "#9aa3ad" };
const m = (role: string, rt: string, result: string, cost: number, state: ArMember["state"] = "done", fb?: string): ArMember => ({ role, rt, state, result, cost, fb });
const tk = (id: string, title: string, owner: string, state: ArTask["state"], result: string, rework?: number): ArTask => ({ id, title, owner, state, result, rework });
const ARUNS: ArRun[] = [
  { id: "R8C2A4F1", item: "#52", itemTitle: "Dark mode for the settings page", ws: "No workstream", stage: "Round 1", team: "one-off team", lead: "claude/opus-5.5", mode: "Team", start: "10:05", end: "12:50", day: "Dec 7", mins: 165, rounds: "2 of 2", outcome: "cancelled", cost: 3.05, tok: 368,
    close: "Stopped by you after the second UI check: dark users still saw a white flash on reload. Round 2, live in Runs, adds task T4 for it.", summary: "A one-off run with a team picked for it, outside any workstream. api added the theme setting and ui moved the colors to CSS variables. The tester's UI check found a white flash on hard reload; Jev was unsure (0.62), so it came to you. You sent it back at 12:10. The second try still flashed at 12:41, so you stopped the run at 12:50.",
    acc: [["Switching the theme recolors the app without a reload", true, "UI check · 9 screenshots"], ["The choice survives a reload and a new login", true, "unit tests · preferences"], ["No flash of the light theme on load", false, "UI check twice: white flash on reload"], ["Text contrast meets WCAG AA in both themes", null, "Not checked: the run was stopped"]],
    members: [m("lead", "claude/opus-5.5", "Wrote the brief and the board; sent both UI checks to you.", 0.55), m("api", "codex/gpt-5.5-codex", "Theme setting in the preferences API (T1).", 1.40), m("ui", "claude/haiku-5.5", "Toggle (T2) and CSS variables (T3); two tries at the reload flash (T4).", 0.62), m("tester", "gemini/gemini-2.5-pro", "Two UI checks in the Orca browser.", 0.48)],
    tasks: [tk("T1", "Theme setting in the preferences API", "api", "done", "6 unit tests pass"), tk("T2", "Toggle in Settings › Appearance", "ui", "done", "Segmented control"), tk("T3", "Move colors to CSS variables", "ui", "done", "38 files"), tk("T4", "No white flash on reload", "ui", "dropped", "Run stopped; round 2 has it as T4", 1)],
    decs: [{ kind: "cmd", text: "build and typecheck", who: "exit code", res: "pass" }, { kind: "ui", text: "UI check · try 1", who: "Jev", res: "unsure", sure: 0.62, shots: ["Settings opens", "Dark theme on", "White flash on reload"] }, { kind: "gate", text: "UI check sent back to ui", who: "you", res: "sent back" }, { kind: "ui", text: "UI check · try 2", who: "Jev", res: "unsure", sure: 0.58, shots: ["Settings opens", "Dark theme on", "Flash still there"] }, { kind: "gate", text: "Run stopped", who: "you", res: "cancelled" }],
    files: [["src/api/preferences.ts", 22, 3], ["src/ui/settings/Appearance.tsx", 61, 4], ["src/ui/theme.css", 120, 88], ["src/boot.ts", 9, 2]],
    events: [["10:05", "Run started with a one-off team, outside any workstream"], ["10:09", "You confirmed the brief"], ["10:12", "api claimed T1; ui claimed T2 and T3"], ["11:38", "T1, T2 and T3 done"], ["11:52", "UI check: Jev unsure (0.62), sent to you"], ["12:10", "You sent it back to ui: white flash on reload"], ["12:41", "UI check again: flash still there (0.58), sent to you"], ["12:50", "You stopped the run"]] },
  { id: "R8B9E410", item: "#36", itemTitle: "Rebrand Ensemble to Conductor", ws: "Development", stage: "Planning", team: "plan-review", lead: "claude/opus-5.5", mode: "Team", start: "09:02", end: "10:48", day: "Dec 7", mins: 106, rounds: "1 of 2", outcome: "done", cost: 2.70, tok: 352,
    close: "Plan accepted by EGM review after 5 rounds; you approved it at the plan gate.", summary: "The planner drafted an 11-task plan for the rename. EGM review raised 9 findings, all settled by round 5. The plan check passed and you approved the plan gate. Build is live in Runs.",
    acc: [["A plan with tasks, tests and a way back", true, "docs/plans/rebrand-conductor.md"], ["Every renamed file and command listed", true, "11 tasks"]],
    members: [m("lead", "claude/opus-5.5", "Ran the EGM rounds and took the plan to the gate.", 0.40), m("planner", "claude/opus-5.5", "Wrote docs/plans/rebrand-conductor.md.", 1.30), m("reviewer", "claude/fable-5.2", "EGM review: 9 findings over 5 rounds.", 0.80), m("egm-check", "claude/sonnet-5.5", "Checked that every finding was settled.", 0.20)],
    tasks: [tk("T1", "Draft the plan", "planner", "done", "11 tasks"), tk("T2", "EGM review loop", "reviewer", "done", "5 rounds, 9 findings"), tk("T3", "Check every finding", "egm-check", "done", "All settled")],
    decs: [{ kind: "jev", text: "Plan check: is the plan complete?", who: "Jev", res: "pass", sure: 0.86 }, { kind: "gate", text: "Plan gate", who: "you", res: "approved" }],
    files: [["docs/plans/rebrand-conductor.md", 212, 0], ["docs/plans/rebrand-conductor.review.jsonl", 9, 0]],
    events: [["09:02", "Stage Planning started with team plan-review"], ["09:40", "First draft ready; EGM round 1"], ["10:30", "EGM review settled after round 5"], ["10:33", "Plan check passed (Jev 0.86)"], ["10:46", "You approved the plan gate"], ["10:48", "Run closed by the team lead"]] },
  { id: "R8A4C9D1", item: "#46", itemTitle: "Reviewer effort not passed to the OMP agent", ws: "Support", stage: "Fix", team: "bug-fix", lead: "codex/gpt-5.5-codex", mode: "Team", start: "16:10", end: "16:58", day: "Dec 6", mins: 48, rounds: "1 of 2", outcome: "done", cost: 1.95, tok: 226, pr: "#50", prState: "open",
    close: "PR #50 is open: a failing test first, then the change to the argument builder. Unit tests pass; QA is next.", summary: "The fixer wrote a failing test for the OMP launch arguments, then changed the argument builder. The tester ran the unit tests. The item went on to QA, where it is now escalated to you (see Runs).",
    acc: [["The reviewer's effort reaches the OMP launch", true, "unit test launch.omp"], ["No change for other agents", true, "unit tests · 212 passed"]],
    members: [m("lead", "codex/gpt-5.5-codex", "Split the work and opened PR #50.", 0.20), m("fixer", "codex/gpt-5.5-codex", "Failing test, then the change in the argument builder.", 1.10), m("reviewer", "claude/fable-5.2", "Approved.", 0.45), m("tester", "gemini/gemini-2.5-pro", "Unit tests passed.", 0.20)],
    tasks: [tk("T1", "Failing test for OMP effort", "fixer", "done", "tests/launch.test.ts"), tk("T2", "Pass effort to OMP", "fixer", "done", "src/shared/agents.ts")], decs: [{ kind: "cmd", text: "unit tests", who: "exit code", res: "pass" }, { kind: "jev", text: "Stage exit: PR open, checks pass", who: "Jev", res: "pass", sure: 0.94 }],
    files: [["src/shared/agents.ts", 6, 1], ["tests/launch.test.ts", 24, 0]], events: [["16:10", "Stage Fix started with team bug-fix"], ["16:22", "Failing test pushed"], ["16:51", "PR #50 opened"], ["16:58", "Run closed by the team lead"]] },
  { id: "R8A3B771", item: "#46", itemTitle: "Reviewer effort not passed to the OMP agent", ws: "Support", stage: "Triage", team: "bug-triage", lead: "claude/sonnet-5.5", mode: "Team", start: "15:40", end: "16:05", day: "Dec 6", mins: 25, rounds: "1 of 2", outcome: "done", cost: 0.47, tok: 64,
    close: "Cause found in the launch argument builder; a small fix, so it goes to Fix.", summary: "The tracer followed the effort setting from the team file to the OMP launch and found it dropped for terminal launches. The sizer rated the fix small.",
    acc: [["Cause and size found", true, "src/shared/agents.ts:127"]], members: [m("lead", "claude/sonnet-5.5", "Took the routed item and closed the run.", 0.10), m("tracer", "claude/sonnet-5.5", "Traced effort to the launch builder.", 0.32), m("sizer", "claude/haiku-5.5", "Rated the fix small: one function.", 0.05)],
    tasks: [tk("T1", "Trace the effort setting", "tracer", "done", "Dropped for terminal launches"), tk("T2", "Size the fix", "sizer", "done", "Small")], decs: [{ kind: "jev", text: "Inbox routing: Support › Triage", who: "Jev", res: "pass", sure: 0.92 }], files: [], events: [["15:38", "#46 labeled factory"], ["15:39", "Jev routed it to Support › Triage (0.92)"], ["15:40", "Stage Triage started with team bug-triage"], ["16:05", "Run closed by the team lead"]] },
  { id: "R89A0E12", item: "#38", itemTitle: "Docs: quick commands guide", ws: "Docs", stage: "Write", team: "docs-write", lead: "claude/sonnet-5.5", mode: "Team", start: "12:30", end: "13:40", day: "Dec 6", mins: 70, rounds: "1 of 2", outcome: "partial", cost: 0.74, tok: 104, pr: "#49", prState: "merged",
    close: "Guide published with PR #49; the screenshots task was dropped (no running Orca on the server).", summary: "The writer wrote docs/commands.md and the reviewer checked it against the code. You approved the Review gate and the link check passed. Screenshots were dropped and noted in the PR.",
    acc: [["A guide for quick commands", true, "docs/commands.md"], ["Screenshots of the settings", false, "Dropped"]], members: [m("lead", "claude/sonnet-5.5", "Split the guide into tasks and opened PR #49.", 0.10), m("writer", "claude/sonnet-5.5", "Wrote the guide.", 0.56), m("reviewer", "claude/haiku-5.5", "Two wording fixes; matches the code.", 0.08)],
    tasks: [tk("T1", "Write the guide", "writer", "done", "docs/commands.md"), tk("T2", "Screenshots", "writer", "dropped", "No running Orca on the server"), tk("T3", "Review the guide", "reviewer", "done", "Two wording fixes")], decs: [{ kind: "jev", text: "Docs check: do the docs match the code?", who: "Jev", res: "pass", sure: 0.88 }, { kind: "gate", text: "Review gate", who: "you", res: "approved" }, { kind: "cmd", text: "Link check: timed out", who: "Jev reads the output", res: "pass", sure: 0.88 }],
    files: [["docs/commands.md", 96, 0]], events: [["12:30", "Stage Write started with team docs-write"], ["13:05", "PR #49 opened"], ["13:08", "Docs check passed (Jev 0.88)"], ["13:30", "You approved the Review gate"], ["13:38", "Link check timed out; Jev read it as a pass (0.88)"], ["13:40", "PR #49 merged; published"]] },
  { id: "R89F0C3E", item: "#35", itemTitle: "Export the run report as PDF", ws: "Development", stage: "Planning", team: "plan-review", lead: "claude/opus-5.5", mode: "Team", start: "10:00", end: "10:25", day: "Dec 5", mins: 25, rounds: "1 of 2", outcome: "cancelled", cost: 0.38, tok: 44,
    close: "Cancelled by you: the browser's print to PDF covers it.", summary: "You cancelled the run before EGM review started, and closed #35.", acc: [["A plan with tasks and tests", null, "Not reached"]], members: [m("lead", "claude/opus-5.5", "Stopped the run.", 0.08, "retired"), m("planner", "claude/opus-5.5", "Draft stopped.", 0.30, "retired")],
    tasks: [tk("T1", "Draft the plan", "planner", "dropped", "Cancelled")], decs: [{ kind: "gate", text: "Run cancelled", who: "you", res: "cancelled" }], files: [], events: [["10:00", "Stage Planning started with team plan-review"], ["10:25", "You cancelled the run"]] },
  { id: "R89C2A55", item: "#41", itemTitle: "Retry flaky e2e specs once", ws: "Support", stage: "Fix", team: "bug-fix", lead: "codex/gpt-5.5-codex", mode: "Team", start: "18:30", end: "19:42", day: "Dec 4", mins: 72, rounds: "2 of 2", outcome: "failed", cost: 3.20, tok: 377,
    close: "Stopped after 2 rounds: a retry would hide a real race in reload.spec.", summary: "Both rounds added a retry, and the reviewer rejected both because the spec fails for a real reason (a race on reload). Jev escalated it to you, and you closed #41: the race needs its own fix.",
    acc: [["Flaky specs pass on retry", false, "Rejected: hides a real race"], ["No real failure is hidden", false, "reload.spec race"]],
    members: [m("lead", "codex/gpt-5.5-codex", "Ran both rounds and escalated.", 0.25), m("fixer", "codex/gpt-5.5-codex", "Added a retry; rejected twice.", 1.60), m("reviewer", "claude/fable-5.2", "Rejected: the failure is real.", 1.10), m("tester", "gemini/gemini-2.5-pro", "e2e failed 2 of 5 times.", 0.25, "failed")],
    tasks: [tk("T1", "Retry once on failure", "fixer", "dropped", "Rejected twice", 2), tk("T2", "Confirm specs pass", "tester", "open", "Not reached")], decs: [{ kind: "cmd", text: "e2e suite", who: "exit code", res: "fail" }, { kind: "jev", text: "Stuck: escalate to you", who: "Jev", res: "escalated", sure: 0.88 }],
    files: [["playwright.config.ts", 2, 1]], events: [["18:30", "Stage Fix started with team bug-fix"], ["19:05", "Round 1 rejected by the reviewer"], ["19:38", "Round 2 rejected"], ["19:42", "Escalated to you; run closed"]] },
  { id: "R87E5B20", item: "#29", itemTitle: "Copy a team from a preset", ws: "Development", stage: "Build", team: "plan-build", lead: "claude/opus-5.5", mode: "Team", start: "13:10", end: "15:02", day: "Nov 20", mins: 112, rounds: "1 of 2", outcome: "done", cost: 2.10, tok: 241, pr: "#30", prState: "merged",
    close: "PR #30 merged: the wizard can start from any preset.", summary: "The builder added a preset step to the wizard and the tester checked it in the harness. The UI check passed and you approved the Review gate.",
    acc: [["Pick a preset as the start of a new team", true, "UI check · 3 screenshots"], ["The copy keeps roles and models", true, "unit tests · wizard"]],
    members: [m("lead", "claude/opus-5.5", "Split the work and opened PR #30.", 0.30), m("builder", "codex/gpt-5.5-codex", "Preset step in the wizard.", 1.20), m("tester", "gemini/gemini-2.5-pro", "UI check in the harness.", 0.60)],
    tasks: [tk("T1", "Preset step in the wizard", "builder", "done", "src/ui/team/wizard.tsx"), tk("T2", "UI check", "tester", "done", "3 screenshots")],
    decs: [{ kind: "cmd", text: "build and typecheck", who: "exit code", res: "pass" }, { kind: "ui", text: "UI check", who: "Jev", res: "pass", sure: 0.91, shots: ["Wizard opens", "Preset picked", "Roles copied"] }, { kind: "gate", text: "Review gate", who: "you", res: "approved" }],
    files: [["src/ui/team/wizard.tsx", 84, 12], ["tests/wizard.test.ts", 40, 0]],
    events: [["13:10", "Stage Build started with team plan-build"], ["14:20", "PR #30 opened"], ["14:41", "UI check passed (Jev 0.91)"], ["14:58", "You approved the Review gate"], ["15:02", "PR #30 merged; run closed by the team lead"]] },
  { id: "R85B1D07", item: "#31", itemTitle: "Show the cost per member in the run report", ws: "Development", stage: "QA", team: "qa-live", lead: "claude/sonnet-5.5", mode: "Team", start: "11:15", end: "12:05", day: "Oct 29", mins: 50, rounds: "1 of 2", outcome: "done", cost: 0.92, tok: 118, pr: "#32", prState: "merged",
    close: "QA passed; PR #32 merged.", summary: "The tester ran the e2e suite and a UI check of the run report. Both passed, so the team lead closed the stage.",
    acc: [["Each member's cost shows in the report", true, "UI check · 2 screenshots"], ["The costs add up to the run total", true, "e2e suite"]],
    members: [m("lead", "claude/sonnet-5.5", "Ran QA and closed the stage.", 0.12), m("tester", "gemini/gemini-2.5-pro", "e2e suite and UI check.", 0.80)],
    tasks: [tk("T1", "e2e suite", "tester", "done", "All passed"), tk("T2", "UI check of the run report", "tester", "done", "2 screenshots")],
    decs: [{ kind: "cmd", text: "e2e suite", who: "exit code", res: "pass" }, { kind: "ui", text: "UI check", who: "Jev", res: "pass", sure: 0.93, shots: ["Report opens", "Cost per member"] }, { kind: "jev", text: "Stage exit: checks pass", who: "Jev", res: "pass", sure: 0.95 }],
    files: [], events: [["11:15", "Stage QA started with team qa-live"], ["11:52", "UI check passed (Jev 0.93)"], ["12:05", "PR #32 merged; run closed by the team lead"]] },
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Today in the sample story: Dec 8. */
const AR_TODAY = new Date(2026, 11, 8);
const arDate = (day: string) => { const [mo, d] = day.split(" "); return new Date(2026, MONTHS.indexOf(mo), +d); };
const arDay = (d: Date) => MONTHS[d.getMonth()] + " " + d.getDate();
const toMin = (t: string) => { const [h, mi] = t.split(":"); return +h * 60 + +mi; };
/** One rule for the outcome: a finished run is "Partly done" when any task did not finish or any line of the brief was not met. */
const outcomeOf = (r: ArRun): Outcome => r.outcome !== "done" && r.outcome !== "partial" ? r.outcome : r.tasks.some((t) => t.state !== "done") || r.acc.some((a) => a[1] !== true) ? "partial" : "done";
ARUNS.forEach((r) => { r.outcome = outcomeOf(r); r.ago = Math.round((AR_TODAY.getTime() - arDate(r.day).getTime()) / 864e5); });
const arKey = (r: ArRun) => -(r.ago || 0) * 1440 + toMin(r.end);
/** Runs loaded at first; "Load older" adds the rest. */
const AR_FIRST = ARUNS.filter((r) => (r.ago || 0) <= 7).length;
/** Where each item is now, when it has moved on from its archived runs: [sentence, run to open]. */
const ITEM_NOW: Record<string, [string, string]> = { "#52": ["#52 is live again: round 2 is in Runs.", "R8D3B5E2"], "#36": ["#36 has moved on to Development › Build.", "#36"], "#46": ["#46 has moved on to Support › QA, where it waits for you.", "#46"] };
const arMoney = (n: number) => "$" + n.toFixed(2);
const arDur = (n: number) => n >= 60 ? Math.floor(n / 60) + " h" + (n % 60 ? " " + (n % 60) + " min" : "") : n + " min";
const ArSet = { keep: "180", min: 200, rec: "30", where: ".conductor/archive/" };
/** The day a run's screenshots were deleted by Settings › Archive, or "" while they are kept. */
const evGoneOn = (r: ArRun) => ArSet.rec === "keep" || (r.ago || 0) <= +ArSet.rec ? "" : arDay(new Date(arDate(r.day).getTime() + +ArSet.rec * 864e5));
function OutChip({ o }: { o: Outcome }) { const [l, c] = OUT[o]; return <span className="ar-out" style={{ color: c, background: c + "1f" }}><i style={{ background: c }} />{l}</span>; }
const RANGES: [string, string][] = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["All", "Any time"]];
const SORTS: [string, string][] = [["new", "Newest first"], ["old", "Oldest first"], ["cost", "Highest cost first"]];
function ArchiveApp() {
  const [q, setQ] = useState("");
  const [ws, setWs] = useState("All");
  const [outs, setOuts] = useState<Outcome[]>([]);
  const [team, setTeam] = useState("All");
  const [range, setRange] = useState("30");
  const [sort, setSort] = useState("new");
  const [more, setMore] = useState(false);
  const [group, setGroup] = useState(false);
  const [sel, setSel] = useState(ARUNS[0].id);
  const [tab, setTab] = useState("members");
  const [toast, setToast] = useState("");
  const [exp, setExp] = useState(false);
  const [ask, setAsk] = useState<"" | "reopen" | "follow">("");
  const [reopened, setReopened] = useState<string[]>([]);
  const expRef = useRef<HTMLSpanElement>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const loaded = more ? ARUNS : ARUNS.slice(0, AR_FIRST);
  const ql = q.trim().toLowerCase();
  const list = loaded.filter((r) => (ws === "All" || r.ws === ws) && (team === "All" || r.team === team) && (range === "All" || (r.ago || 0) <= +range) && (!outs.length || outs.includes(r.outcome)) && (!ql || [r.itemTitle, r.item, r.id, r.team, r.ws, r.stage, r.close, r.summary, ...r.members.map((x) => x.result), ...r.events.map((e) => e[1])].join(" ").toLowerCase().includes(ql)))
    .sort((a, b) => sort === "cost" ? b.cost - a.cost : sort === "old" ? arKey(a) - arKey(b) : arKey(b) - arKey(a));
  const r = list.find((x) => x.id === sel) || list[0];
  const pick = (id: string) => { setSel(id); setAsk(""); setExp(false); };
  /** Selects a run, clearing the filters first when they hide it. */
  const showRun = (id: string) => {
    const x = ARUNS.find((y) => y.id === id); if (!x) return false;
    if (!list.some((y) => y.id === id)) { setQ(""); setWs("All"); setOuts([]); setTeam("All"); setRange("All"); if (ARUNS.indexOf(x) >= AR_FIRST) setMore(true); }
    pick(id); return true;
  };
  useFactoryOpen((d) => (d.to === "archive" || d.to === "run") && !!d.id && showRun(d.id));
  useHere("Archive", r ? { to: "archive", id: r.id } : undefined);
  useEffect(() => {
    if (!exp && !ask) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setExp(false); setAsk(""); } };
    const down = (e: MouseEvent) => { if (exp && expRef.current && !expRef.current.contains(e.target as Element)) setExp(false); };
    document.addEventListener("keydown", key); document.addEventListener("mousedown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [exp, ask]);
  const teams = [...new Set(loaded.map((x) => x.team))].sort();
  const items = [...new Set(list.map((x) => x.item))];
  const row = (x: ArRun, inGroup = false) => <button key={x.id} className={"ar-row" + (r && x.id === r.id ? " on" : "") + (inGroup ? " in" : "")} aria-current={r && x.id === r.id ? "true" : undefined} onClick={() => pick(x.id)}>
    <span className="ar-row-top"><OutChip o={x.outcome} />{!inGroup && <b className="ar-title">{x.itemTitle}</b>}{inGroup && <b className="ar-title">{x.stage}</b>}<span style={{ flex: 1 }} /><span className="ar-when">{x.day} · {x.end}</span></span>
    <span className="ar-row-sub">{!inGroup && <><span className="ar-item">{x.item}</span><span style={{ color: WSC[x.ws] }}>{x.ws} › {x.stage}</span></>}<span className="wf-mono">{x.team}</span><span>{arDur(x.mins)}</span><span>tasks {x.tasks.filter((t) => t.state === "done").length}/{x.tasks.length}</span><span>review rounds {x.rounds}</span><span>{arMoney(x.cost)}</span>{x.pr && <span className="ar-pr">PR {x.pr}</span>}</span>
  </button>;
  const resTone: Record<string, string> = { pass: "#30a46c", approved: "#30a46c", fail: "#e5484d", "sent back": "#f5a524", unsure: "#f5a524", escalated: "#f5a524", cancelled: "#9aa3ad" };
  const decIc: Record<string, string> = { gate: "✋", jev: "◆", cmd: "▷", ui: "◉" };
  const go = (d: GoDetail, msg: string) => { if (!factoryGo({ ...d, from: "Archive" })) flash(msg); };
  const rangeWord = range === "All" ? "" : " in the last " + range + " days";
  const empty = <div className="tm-empty">No ended run matches{rangeWord}. Clear the search or a filter{range === "All" ? "" : ", or pick a longer range"}.{!more && " Older runs are not loaded yet."}</div>;
  let detail: ReactNode = <article className="ar-det" aria-label="Run details"><div className="ar-det-body">{empty}</div></article>;
  if (r) {
    const journey = loaded.filter((x) => x.item === r.item).sort((a, b) => arKey(a) - arKey(b));
    const now = ITEM_NOW[r.item];
    const isReopened = reopened.includes(r.item);
    const reopenWhy = now ? now[0] : isReopened ? r.item + " is back in the Inbox." : r.outcome === "done" ? r.item + " is done, so there is nothing to reopen." : "";
    const gone = evGoneOn(r);
    const hasShots = r.decs.some((d) => d.shots);
    const evWhy = !hasShots ? "This run has no screenshots." : gone ? "Deleted on " + gone + ": Settings › Archive deletes screenshots after " + ArSet.rec + " days." : "";
    const TABS: [string, string, number][] = [["members", "Members", r.members.length], ["tasks", "Tasks", r.tasks.length], ["decs", "Decisions and checks", r.decs.length], ["changes", "Changes", r.files.length], ["timeline", "Timeline", r.events.length]];
    const tabKey = (e: ReactKeyboardEvent) => {
      const i = TABS.findIndex((t) => t[0] === tab); let j = -1;
      if (e.key === "ArrowRight") j = (i + 1) % TABS.length; else if (e.key === "ArrowLeft") j = (i + TABS.length - 1) % TABS.length; else if (e.key === "Home") j = 0; else if (e.key === "End") j = TABS.length - 1;
      if (j < 0) return; e.preventDefault(); setTab(TABS[j][0]); tabRefs.current[TABS[j][0]]?.focus();
    };
    const inTeams = r.team in TEAMS;
    const hasStage = r.ws in WSC && r.ws !== "No workstream";
    detail = <article className="ar-det" aria-label="Run details">
      <div className="ar-det-h">
        <span className="ar-det-top"><OutChip o={r.outcome} /><span className="ar-item">{r.item}</span>{hasStage ? <button className="st-link" style={{ color: WSC[r.ws] }} onClick={() => go({ to: "stage", ws: r.ws, id: r.stage }, "Opens " + r.ws + " › " + r.stage + " in Workstreams on the factory board.")}>{r.ws} › {r.stage}</button> : <span style={{ color: WSC[r.ws] }}>{r.ws} › {r.stage}</span>}<span style={{ flex: 1 }} /><span className="wf-mono ar-id">{r.id}</span></span>
        <h3>{r.itemTitle}</h3>
        <span className="ar-meta"><span>team {inTeams ? <button className="st-link wf-mono" onClick={() => { if (!goToTeam(r.team, "Archive")) flash("Opens " + r.team + " in Teams on the factory board."); }}>{r.team}</button> : <span className="wf-mono">{r.team}</span>}</span><span>team lead <span className="wf-mono">{r.lead}</span></span><span>{r.mode} mode</span></span>
        <span className="ar-meta"><span>{r.day} {r.start} → {r.end} · {arDur(r.mins)}</span><span>review rounds {r.rounds}</span><span>{arMoney(r.cost)} · {r.tok}K tokens</span>{r.pr && <span className="ar-pr">PR {r.pr} {r.prState === "merged" ? "merged" : "open"}</span>}</span>
        <span className="ar-acts">
          <button className="wf-btn" onClick={() => go({ to: "run", id: r.id, archived: true, item: r.item, title: r.itemTitle, team: r.team, ws: r.ws, stage: r.stage, outcome: OUT[r.outcome][0], ended: r.day + " " + r.end }, "Opens the full report for " + r.id + " on the factory board.")}>Open full report</button>
          <button className="wf-btn" disabled={!!now} aria-describedby={now ? "ar-why" : undefined} onClick={() => setAsk(ask === "follow" ? "" : "follow")}>▷ Follow-up run</button>
          <button className="wf-btn" disabled={!!reopenWhy} aria-describedby={reopenWhy ? "ar-why" : undefined} onClick={() => setAsk(ask === "reopen" ? "" : "reopen")}>Reopen item</button>
          <span className="ar-exp" ref={expRef}><button className="wf-btn" aria-haspopup="menu" aria-expanded={exp} onClick={() => setExp(!exp)}>Export ▾</button>{exp && <span className="ar-menu" role="menu">{["Markdown summary", "JSON (whole run)"].map((x) => <button key={x} role="menuitem" onClick={() => { setExp(false); flash("Exported " + r.id + " as " + x + "."); }}>{x}</button>)}<button role="menuitem" disabled={!!evWhy} onClick={() => { setExp(false); flash("Exported the screenshots of " + r.id + " as a zip."); }}>Evidence (zip of screenshots){evWhy && <small>{evWhy}</small>}</button></span>}</span>
        </span>
        {reopenWhy || now ? <small id="ar-why" className="ar-why">{now ? "Follow-up run and Reopen item are off. " + now[0] : "Reopen item is off: " + reopenWhy} {now && <button className="st-link" onClick={() => go({ to: "run", id: now[1] }, "Opens the live run of " + r.item + " in Runs on the factory board.")}>Open its live run →</button>}</small> : null}
        {ask === "reopen" && <div className="ar-confirm" role="alertdialog" aria-label={"Reopen " + r.item}><span>Reopen {r.item} at {r.ws} › {r.stage}? It goes back to the Inbox with this run's notes, and {r.stage} starts again when you send it on.</span><span className="ar-confirm-b"><button className="wf-btn primary" autoFocus onClick={() => { setAsk(""); setReopened([...reopened, r.item]); go({ to: "inbox", id: r.item }, r.item + " is back in the Inbox, at " + r.stage + "."); }}>Reopen at {r.stage}</button><button className="wf-btn" onClick={() => setAsk("")}>Cancel</button></span></div>}
        {ask === "follow" && <div className="ar-confirm" role="alertdialog" aria-label={"Follow-up run of " + r.id}><span>Start a new {r.stage} run with team {r.team} and the same brief, as a follow-up to {r.id}? It shows in Runs.</span><span className="ar-confirm-b"><button className="wf-btn primary" autoFocus onClick={() => { setAsk(""); go({ to: "runs" }, "Follow-up run of " + r.team + " started. It shows in Runs."); }}>Start follow-up run</button><button className="wf-btn" onClick={() => setAsk("")}>Cancel</button></span></div>}
      </div>
      <div className="ar-det-body">
        <section className="ar-sec"><h4>What happened</h4><blockquote className="ar-close">“{r.close}”<small>closing note by the team lead</small></blockquote><p className="ar-sum">{r.summary}<small> · summary written when the run closed</small></p></section>
        {journey.length > 1 && <section className="ar-sec"><h4>Journey of {r.item}</h4><div className="ar-jour">{journey.map((x, k) => <span key={x.id} className="ar-jstep">{k > 0 && <span className="ar-arrow">→</span>}<button className={"ar-jbtn" + (x.id === r.id ? " on" : "")} aria-current={x.id === r.id ? "true" : undefined} onClick={() => showRun(x.id)} style={{ borderColor: x.id === r.id ? OUT[x.outcome][1] : undefined }}><i style={{ background: OUT[x.outcome][1] }} />{x.stage}<small>{x.day}</small></button></span>)}{now && <span className="ar-jstep"><span className="ar-arrow">→</span><span className="ar-jnext">Now: {now[0].replace(r.item + " ", "")}</span></span>}</div></section>}
        <section className="ar-sec"><h4>Brief against result</h4>{r.acc.map(([t, ok, ev], k) => <div key={k} className="ar-acc"><span className={"ar-tick " + (ok === true ? "ok" : ok === false ? "bad" : "mid")} role="img" aria-label={ok === true ? "Met" : ok === false ? "Not met" : "Not checked"}>{ok === true ? "✓" : ok === false ? "✕" : "?"}</span><span className="ar-acc-t">{t}</span><small>{ev}</small></div>)}</section>
        <nav className="ar-tabs" role="tablist" aria-label="Run details" onKeyDown={tabKey}>{TABS.map(([k, l, n]) => <button key={k} id={"ar-tab-" + k} ref={(el) => { tabRefs.current[k] = el; }} role="tab" aria-selected={tab === k} aria-controls="ar-panel" tabIndex={tab === k ? 0 : -1} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}<span>{n}</span></button>)}</nav>
        <div id="ar-panel" role="tabpanel" aria-labelledby={"ar-tab-" + tab}>
          {tab === "members" && <div className="ar-tbl">{r.members.map((x) => <div key={x.role} className="ar-mrow"><Avatar agent={x.rt.split("/")[0]} /><span className="ar-mmain"><span className="ar-mtop"><b>{x.role}</b><span className="wf-mono">{x.rt}</span><span className={"ar-st " + x.state}>{x.state}</span><span style={{ flex: 1 }} /><span>{arMoney(x.cost)}</span></span><small>{x.result}</small>{x.fb && <small className="cap-warn">{x.fb}</small>}</span></div>)}</div>}
          {tab === "tasks" && <div className="ar-tbl">{r.tasks.map((t) => <div key={t.id} className="ar-trow"><span className="wf-mono ar-tid">{t.id}</span><span className="ar-mmain"><span className="ar-mtop"><b>{t.title}</b><span style={{ flex: 1 }} /><span className={"ar-st " + t.state}>{t.state}</span></span><small>{t.owner} · {t.result}{t.rework ? " · sent back " + t.rework + "×" : ""}</small></span></div>)}</div>}
          {tab === "decs" && <div className="ar-tbl">{r.decs.map((d, k) => <div key={k} className="ar-drow"><span className="ar-dic" aria-hidden="true">{decIc[d.kind]}</span><span className="ar-mmain"><span className="ar-mtop"><b>{d.text}</b><span style={{ flex: 1 }} /><span className="ar-res" style={{ color: resTone[d.res], background: resTone[d.res] + "1f" }}>{d.res}{d.sure ? " · " + d.sure.toFixed(2) : ""}</span></span><small>by {d.who}</small>{d.shots && (gone ? <span className="ar-shots"><span className="ar-shot gone"><span>Evidence deleted on {gone}</span><small>{plural(d.shots.length, "screenshot")}, removed by Settings › Archive</small></span></span> : <span className="ar-shots">{d.shots.map((s, j) => <span key={j} className={"ar-shot" + (/cut off|flash/i.test(s) ? " bad" : "")}><span role="img" aria-label={"Screenshot " + (j + 1) + ": " + s} /><small>{j + 1} · {s}</small></span>)}</span>)}</span></div>)}</div>}
          {tab === "changes" && <div className="ar-tbl">{r.pr ? <div className="ar-prline"><span className="ar-pr">PR {r.pr}</span><small>{r.prState === "merged" ? "merged · branch deleted" : "open"}</small></div> : <small className="ar-none">No pull request.</small>}{r.files.map(([f, a, d]) => <div key={f} className="ar-frow"><span className="wf-mono">{f}</span><span style={{ flex: 1 }} /><span className="ar-add">+{a}</span><span className="ar-del">−{d}</span></div>)}{!r.files.length && <small className="ar-none">No files changed.</small>}</div>}
          {tab === "timeline" && <ol className="ar-tl">{r.events.map(([t, e], k) => <li key={k}><span className="wf-mono">{t}</span><span>{e}</span></li>)}<li className="ar-tl-more"><span /><span>Full event log, task board, team board and file claims: Open full report.</span></li></ol>}
        </div>
      </div>
    </article>;
  }
  return <div className="ar-app">
    <header className="ar-head">
      <span className="ar-h"><b>Archive</b><small>Ended runs, kept {ArSet.keep === "forever" ? "forever" : "for " + ArSet.keep + " days"}. A run moves here one day after it ends; until then it is in Runs. <button className="st-link" onClick={() => { if (!goToSettings("archive", "Archive")) flash("Opens Settings › Archive on the factory board."); }}>Retention →</button></small></span>
      <span style={{ flex: 1 }} />
      <input className="ar-search" value={q} placeholder="Search item, title, team, stage, notes…" onChange={(e) => setQ(e.target.value)} aria-label="Search the archive by item, title, team, stage or notes" />
    </header>
    <div className="ar-filters">
      <Seg value={ws} label="Workstream" options={[["All", "All"], ["Development", "Development"], ["Support", "Support"], ["Docs", "Docs"], ["No workstream", "No workstream"]]} onChange={setWs} />
      <span className="ar-outs" role="group" aria-label="Outcome">{(Object.keys(OUT) as Outcome[]).map((o) => <button key={o} aria-pressed={outs.includes(o)} className={"ar-ochip" + (outs.includes(o) ? " on" : "")} style={outs.includes(o) ? { borderColor: OUT[o][1], color: OUT[o][1] } : undefined} onClick={() => setOuts(outs.includes(o) ? outs.filter((x) => x !== o) : [...outs, o])}>{OUT[o][0]}</button>)}</span>
      <select className="ar-range" value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team"><option value="All">All teams</option>{teams.map((x) => <option key={x} value={x}>{x}</option>)}</select>
      <select className="ar-range" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Ended within">{RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select className="ar-range" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <span style={{ flex: 1 }} />
      <span className="cap-h"><small>Group by work item</small><button role="switch" aria-checked={group} aria-label="Group by work item" className={"cap-sw" + (group ? " on" : "")} onClick={() => setGroup(!group)}><span /></button></span>
    </div>
    <small className="ar-hint">Partly done: a task did not finish or a line of the brief was not met.</small>
    <div className="ar-main">
      <div className="ar-side">
        <div className="ar-list" role="list">{!list.length ? empty : group ? items.map((it) => { const rs = list.filter((x) => x.item === it); const f = rs[0]; return <div key={it} className="ar-grp"><div className="ar-grp-h"><span className="ar-item">{it}</span><b>{f.itemTitle}</b><span style={{ flex: 1 }} /><small>{rs.length} run{rs.length > 1 ? "s" : ""} · {arMoney(rs.reduce((a, x) => a + x.cost, 0))}</small></div>{rs.map((x) => row(x, true))}</div>; }) : list.map((x) => row(x))}</div>
        <div className="ar-count"><small>Showing {list.length} of {ArStore.runs} ended runs · {arMoney(list.reduce((a, x) => a + x.cost, 0))}</small>{!more && <button className="st-link" onClick={() => setMore(true)}>Load older runs</button>}</div>
      </div>
      {detail}
    </div>
    {toast && <div className="wf-toast" role="status" aria-live="polite">{toast}</div>}
  </div>;
}
/** Settings › Archive: how long ended runs are kept. */
/** Sample store behind the impact line: ended runs spread over the last 240 days. */
const ArStore = { runs: 236, days: 240, runMb: 1.4, evMb: 44 };
function archiveImpact() {
  const older = (d: number) => Math.round(ArStore.runs * Math.max(0, ArStore.days - d) / ArStore.days);
  const keep = ArSet.keep === "forever" ? Infinity : +ArSet.keep;
  const past = keep === Infinity ? 0 : older(keep);
  const gone = Math.max(0, Math.min(past, ArStore.runs - ArSet.min));
  const evDays = ArSet.rec === "keep" ? Infinity : +ArSet.rec;
  const evGone = evDays === Infinity ? 0 : Math.max(0, older(evDays) - gone);
  const gb = (gone * (ArStore.runMb + ArStore.evMb) + evGone * ArStore.evMb) / 1024;
  return { past, gone, evGone, gb, keep, evDays };
}
function ArchiveSettings() {
  useFactoryOpen((g) => g.to === "settings" && g.section === "archive");
  const [, force] = useState(0);
  const upd = (f: () => void) => { f(); force((x) => x + 1); };
  const im = archiveImpact();
  return <div className="cmd-app ui-app"><header className="cmd-head"><span className="wf-icon" style={{ color: "#a78bfa", background: "#a78bfa22", width: 30, height: 30 }}>▤</span><span className="tm-head-t"><b>Archive</b><small>How long ended runs stay in the Archive tab. An ended run stays in Runs for one day, then moves here.</small></span></header>
    <div className="ui-scroll"><section className="ui-box"><h4>Keep ended runs</h4><Seg value={ArSet.keep} options={[["30", "30 days"], ["90", "90 days"], ["180", "180 days"], ["forever", "Forever"]]} onChange={(v) => upd(() => { ArSet.keep = v; })} />
      <div className="tm-f">Always keep at least<Stepper value={ArSet.min} step={50} min={50} max={2000} fmt={(v) => v + " runs"} onChange={(v) => upd(() => { ArSet.min = v; })} /><small>The newest runs stay even when they are older than the limit.</small></div>
      <small>Runs linked to an open item or a pinned run are never removed.</small>
      <div className="ar-impact" role="status">{im.gone || im.evGone ? <>Now: <b>{plural(im.gone, "run")}</b> and the evidence of <b>{plural(im.evGone, "more run")}</b> would be removed, about <b>{im.gb.toFixed(1)} GB</b>. Changes apply at the next nightly clean-up.</> : <>Now: nothing would be removed. {ArStore.runs} ended runs are kept.</>}</div>
      {im.past > im.gone ? <small className="cap-warn">⚠ "At least {ArSet.min} runs" wins: {plural(im.past - im.gone, "run")} older than {ArSet.keep} days stay.</small> : null}</section>
    <section className="ui-box"><h4>Evidence</h4><div className="tm-f">Delete screenshots and recordings after<Seg value={ArSet.rec} options={[["30", "30 days"], ["90", "90 days"], ["keep", "Keep with the run"]]} onChange={(v) => upd(() => { ArSet.rec = v; })} /><small>They are the bulk of the space; the run itself is small.</small></div>
      {im.evDays !== Infinity && im.keep !== Infinity && im.evDays > im.keep ? <small className="cap-warn">⚠ Runs go after {ArSet.keep} days, so their evidence goes with them before {ArSet.rec} days.</small> : null}</section>
    <section className="ui-box"><h4>Where it is kept</h4><small>Run files stay under <code>~/.orca-conductor/</code> on the host that ran them. A Markdown summary of each ended run also goes to <code>{ArSet.where}</code> in the repo, so it can be committed and searched.</small></section></div></div>;
}
// Mounts into any <div data-wf-root> on the page (the Factory board's Workstreams tab), and again if the board re-renders it.
type Host = HTMLElement & { __wf?: ReturnType<typeof createRoot>; __wfReady?: boolean };
const mount = (el: Host) => {
  if (el.__wf && el.__wfReady && el.childElementCount === 0) { el.__wf.unmount(); el.__wf = undefined; }
  if (el.__wf) return;
  el.classList.add("wf-host");
  el.__wf = createRoot(el);
  el.__wf.render(el.hasAttribute("data-archive-root") ? <ArchiveApp /> : el.hasAttribute("data-archset-root") ? <ArchiveSettings /> : el.hasAttribute("data-uitest-root") ? <UiTestApp /> : el.hasAttribute("data-commands-root") ? <CommandsApp /> : el.hasAttribute("data-teams-root") ? <TeamsApp /> : <ReactFlowProvider><Canvas /></ReactFlowProvider>);
  setTimeout(() => { el.__wfReady = true; }, 800);
};
const scan = () => document.querySelectorAll<Host>("[data-wf-root], [data-teams-root], [data-commands-root], [data-uitest-root], [data-archive-root], [data-archset-root], #root").forEach(mount);
let queued = 0;
new MutationObserver(() => { if (!queued) queued = window.setTimeout(() => { queued = 0; scan(); }, 50); }).observe(document.documentElement, { childList: true, subtree: true });
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan); else scan();
