import { useCallback, useMemo, useState, useEffect, useRef, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, MiniMap, Handle, Position,
  useNodesState, useEdgesState, addEdge, useReactFlow, MarkerType, useNodesInitialized, ConnectionMode,
  type Node, type Edge, type Connection, type NodeProps,
} from "@xyflow/react";

const C = { bg: "#0f1115", card: "#161a20", line: "#2a2f37", text: "#e6e6e6", muted: "#9aa3ad", primary: "#6d8cff", jev: "#c084fc", gate: "#f5a524", skill: "#2dd4bf", ok: "#30a46c", bad: "#e5484d", dev: "#60a5fa", sup: "#f472b6", docs: "#34d399" };

type Live = { items?: number; state?: "working" | "waiting" | "escalated" | "idle" | "needs" };
type TeamData = { kind: "team"; stage: string; team: string; lead: string; skills: string[]; exitBy: "code" | "jev" | "lead" | "cmd"; exitCmd?: string; retry: number; live?: Live };
type DecisionData = { kind: "decision"; title: string; question: string; by: "jev" | "rules" | "lead"; sure: number; yes: string; no: string; live?: Live };
type GateData = { kind: "gate"; title: string; who: string; timeout: string; live?: Live };
type EndData = { kind: "start" | "end"; title: string; sub: string; live?: Live };
type CommandData = { kind: "command"; mode: "run" | "check"; title: string; cmd: string; oneOff: string; yes: string; no: string; sure: number; onFail: "stop" | "warn"; retry: number; live?: Live };
type AnyData = TeamData | DecisionData | GateData | EndData | CommandData;

const TEAMS: Record<string, string> = { "plan-review": "claude/opus-5.5 · high", "plan-build": "claude/opus-5.5 · medium", "qa-live": "claude/sonnet-5.5 · medium", release: "claude/opus-5.5 · medium", "bug-triage": "claude/sonnet-5.5 · medium", "bug-fix": "codex/gpt-5.5-codex · medium", "ui-polish": "claude/sonnet-5.5 · medium", "docs-write": "claude/sonnet-5.5 · low" };
const SKILLS = ["codegraph", "egm-draft", "egm-review", "test-driven-development", "impeccable", "orca-cli", "orchestration", "jev"];

const brain = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 18V5"/></svg>;
const people = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/></svg>;
const hand = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>;

const stateTone: Record<string, string> = { working: C.ok, waiting: C.dev, escalated: C.bad, needs: C.gate, idle: C.muted };
const stateWord: Record<string, string> = { working: "working", waiting: "waiting", escalated: "escalated", needs: "needs you", idle: "idle" };
function LiveChip({ live, show }: { live?: Live; show: boolean }) {
  if (!show || !live || !live.items) return null;
  const t = stateTone[live.state || "idle"];
  return <span className="wf-live" style={{ color: t, background: t + "22" }}><i style={{ background: t }} />{live.items} item{live.items > 1 ? "s" : ""} · {stateWord[live.state || "idle"]}</span>;
}
const ShowLive = { current: true };
const StageRef: { current: Record<string, string> } = { current: {} };
/** Stage numbers along the main path: loop-back links are ignored, the longest forward path sets the number, and blocks side by side get a, b. */
function stageNumbers(nodes: Node<AnyData>[], edges: Edge[]): Record<string, string> {
  const out: Record<string, string[]> = {}; edges.forEach((e) => { (out[e.source] ||= []).push(e.target); });
  const fwd: Record<string, string[]> = {}; const state: Record<string, number> = {};
  const dfs = (id: string) => { state[id] = 1; for (const t of out[id] || []) { if (state[t] === 1) continue; (fwd[id] ||= []).push(t); if (!state[t]) dfs(t); } state[id] = 2; };
  nodes.filter((n) => n.type === "start").forEach((n) => dfs(n.id)); nodes.forEach((n) => { if (!state[n.id]) dfs(n.id); });
  const depth: Record<string, number> = {}; const memo = (id: string): number => { if (id in depth) return depth[id]; depth[id] = 0; let best = 0; for (const [s, ts] of Object.entries(fwd)) if (ts.includes(id)) best = Math.max(best, memo(s) + 1); return (depth[id] = best); };
  const work = nodes.filter((n) => n.type !== "start" && n.type !== "end"); work.forEach((n) => memo(n.id));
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
    <div className="wf-mono">{data.team}</div>
    <div className="wf-sub">{leadOf(data.team)} · {plural(Shared.teams[data.team]?.roles.length || 0, "role")}</div>
    <div className="wf-tags">{data.skills.map((s) => <span key={s} className="wf-tag">{s}</span>)}</div>
    <div className="wf-foot"><span>exit: {data.exitBy === "cmd" ? "▷ " + (cmdById(data.exitCmd || "")?.name || "command") : data.exitBy === "jev" ? "code, then Jev" : data.exitBy === "code" ? "code checks" : "team lead"} · retry {data.retry}</span><LiveChip live={data.live} show={ShowLive.current} /></div>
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
function Diamond({ size, tone, sel, glow, no, children }: { size: number; tone: string; sel?: boolean; glow?: string; no?: string; children: React.ReactNode }) {
  return <div className={"wf-dia" + (glow ? " wf-glow" : "")} style={{ width: size, height: size, ["--g" as string]: glow || tone } as React.CSSProperties}>
    <svg className="wf-dia-bg" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="50,1 99,50 50,99 1,50" fill={"color-mix(in srgb," + tone + " 9%,#161a20)"} stroke={sel ? C.primary : tone} strokeWidth={sel ? 2.4 : 1.3} vectorEffect="non-scaling-stroke" /></svg>
    {no && <span className="wf-dno" style={{ borderColor: tone, color: tone }}>{no}</span>}
    <div className="wf-dia-in">{children}</div>
    <DiaHandles />
  </div>;
}
function DecisionNode({ id, data, selected }: NodeProps<Node<DecisionData>>) {
  return <Diamond size={176} tone={C.jev} sel={selected} no={StageRef.current[id]}>
    <span className="wf-icon" style={{ color: C.jev, background: C.jev + "26" }}>{brain}</span>
    <b>{data.title}</b>
    <span className="wf-dq">{data.question}</span>
    <span className="wf-sub">{data.by === "jev" ? "Jev" : data.by === "rules" ? "Rules, then Jev" : "Team lead"} · {data.sure.toFixed(2)}</span>
  </Diamond>;
}
function GateNode({ id, data, selected }: NodeProps<Node<GateData>>) {
  const t = data.live?.state && ShowLive.current ? stateTone[data.live.state] : undefined;
  return <Diamond size={150} tone={C.gate} sel={selected} glow={t} no={StageRef.current[id]}>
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
function CommandNode({ id, data, selected }: NodeProps<Node<CommandData>>) {
  useShared();
  const c = cmdById(data.cmd);
  const t = data.live?.state && ShowLive.current ? stateTone[data.live.state] : undefined;
  const name = c ? c.name : data.oneOff || "(no command)";
  if (data.mode === "check") return <Diamond size={176} tone={C_CMD} sel={selected} glow={t} no={StageRef.current[id]}>
    <span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "26" }}>{term}</span>
    <b>{data.title}</b>
    <span className="wf-dq wf-mono">{name}</span>
    <span className="wf-sub">{c ? JUDGE[c.judge] : "Exit code"}{c && c.judge !== "exit" ? " · " + data.sure.toFixed(2) : ""}</span>
    {ShowLive.current && c?.last ? <ResultChip last={c.last} /> : null}
  </Diamond>;
  return <div className={"wf-node wf-cmd" + (selected ? " sel" : "") + (t ? " wf-glow" : "")} style={t ? ({ borderColor: t, ["--g" as string]: t } as React.CSSProperties) : undefined}>
    <Handle type="target" position={Position.Left} id="in" /><Handle type="target" position={Position.Top} id="top" /><Handle type="target" position={Position.Right} id="in2" style={{ top: "70%" }} />
    <Handle type="source" position={Position.Left} id="out2" style={{ top: "70%" }} />
    <div className="wf-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22" }}>{term}</span><b>{data.title}</b><span className="wf-kind wf-stno">Run</span></div>
    <div className="wf-mono cmd-line">{c ? (c.kind === "agent" ? "asks " + c.agent : c.cmd) : data.oneOff || "pick a command"}</div>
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
const dec = (id: string, x: number, y: number, title: string, question: string, y1: string, n1: string, sure = 0.9, by: DecisionData["by"] = "jev"): Node<AnyData> => ({ id, type: "decision", position: { x, y }, data: { kind: "decision", title, question, by, sure, yes: y1, no: n1 } });
const gate = (id: string, x: number, y: number, title: string, live?: Live): Node<AnyData> => ({ id, type: "gate", position: { x, y }, data: { kind: "gate", title, who: "You", timeout: "1 day", live } });
const cmdn = (id: string, x: number, y: number, mode: CommandData["mode"], title: string, cmd: string, y1 = "passed", n1 = "failed", live?: Live): Node<AnyData> => ({ id, type: "command", position: { x, y }, data: { kind: "command", mode, title, cmd, oneOff: "", yes: y1, no: n1, sure: 0.85, onFail: "stop", retry: 2, live } });
const endn = (id: string, kind: "start" | "end", x: number, y: number, title: string, sub: string): Node<AnyData> => ({ id, type: kind, position: { x, y }, data: { kind, title, sub } });

const FLOWS: Record<string, Flow> = {
  development: {
    nodes: [
      endn("in", "start", 0, 92, "Intake", "features and ideas"),
      team("plan", 170, 40, "Planning", "plan-review", ["egm-draft", "egm-review"], { items: 1, state: "working" }),
      dec("pcheck", 495, 16, "Plan check", "Is the plan complete?", "complete", "gaps", 0.8),
      gate("pgate", 765, 30, "Plan approval", { items: 1, state: "needs" }),
      team("build", 1030, 40, "Build", "plan-build", ["codegraph"], { items: 1, state: "working" }),
      cmdn("xcheck", 1065, 297, "check", "Tests pass?", "unit", "rework", "passed"),
      team("qa", 700, 320, "QA", "qa-live", ["orca-cli"], { items: 1, state: "escalated" }),
      gate("rgate", 450, 310, "Release gate"),
      { ...team("rel", 120, 320, "Release", "release", [], undefined, "code"), data: { ...(team("rel", 120, 320, "Release", "release", [], undefined, "code").data as TeamData), exitBy: "cmd", exitCmd: "release" } } as Node<AnyData>,
      endn("done", "end", 0, 520, "Shipped", "tag and release"),
    ],
    edges: [
      E("e1", "in", "plan", { label: "2 items" }), E("e2", "plan", "pcheck"), yes("e3", "pcheck", "pgate", "complete"), back("e4", "pcheck", "plan", "gaps · rework"),
      E("e5", "pgate", "build", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved", animated: true }), back("e5b", "pgate", "plan", "changes"), E("e6", "build", "xcheck", { type: "smoothstep", targetHandle: "top" }), yes("e7", "xcheck", "qa", "passed", { type: "smoothstep", sourceHandle: "no", targetHandle: "in2" }), E("e8", "xcheck", "build", { sourceHandle: "yes", targetHandle: "in2", type: "smoothstep", label: "rework · retry 2", style: { stroke: C.gate, strokeWidth: 1.6, strokeDasharray: "5 4" }, markerEnd: { type: MarkerType.ArrowClosed, color: C.gate } }),
      E("e9", "qa", "rgate", { sourceHandle: "out2", targetHandle: "in2" }), E("e10", "rgate", "rel", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, label: "approved", sourceHandle: "out2", targetHandle: "in2" }), back("e10b", "rgate", "qa", "changes"), E("e11", "rel", "done", { type: "smoothstep", sourceHandle: "out2", targetHandle: "top" }),
    ],
  },
  support: {
    nodes: [
      endn("in", "start", 0, 112, "Intake", "GitHub issues · bug"),
      dec("route", 215, 30, "Route", "Which kind of bug is it?", "code", "UI", 0.85),
      team("tri", 450, 40, "Triage", "bug-triage", ["codegraph"], { items: 1, state: "working" }),
      team("fix", 760, 40, "Fix", "bug-fix", ["codegraph"], { items: 1, state: "waiting" }),
      cmdn("xcheck", 1085, 16, "check", "e2e passes?", "e2e", "passed", "rework", { items: 1, state: "working" }),
      team("ui", 450, 330, "UI fix", "ui-polish", ["impeccable"]),
      team("qa", 760, 330, "QA", "qa-live", ["orca-cli"]),
      gate("rgate", 1100, 310, "Release gate"),
      endn("done", "end", 1330, 362, "Patch released", "patch release"),
    ],
    edges: [
      E("e1", "in", "route", { label: "3 issues" }), yes("e2", "route", "tri", "code"), E("e3", "route", "ui", { sourceHandle: "no", type: "smoothstep", label: "UI", style: { stroke: C.gate, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.gate } }),
      E("e4", "tri", "fix", { animated: true }), E("e5", "ui", "qa"), E("e6", "fix", "xcheck"), yes("e7", "xcheck", "qa", "passed", { type: "smoothstep", targetHandle: "top" }), back("e8", "xcheck", "fix", "rework"),
      E("e9", "qa", "rgate"), E("e10", "rgate", "done", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved" }), back("e10b", "rgate", "qa", "changes"),
    ],
  },
  docs: {
    nodes: [
      endn("in", "start", 0, 92, "Intake", "docs label"),
      team("write", 170, 40, "Write", "docs-write", ["codegraph"], { items: 2, state: "working" }),
      dec("dcheck", 495, 16, "Docs check", "Do the docs match the code?", "matches", "gaps", 0.85),
      gate("dgate", 765, 30, "Review", { items: 1, state: "needs" }),
      cmdn("links", 1030, 60, "run", "Link check", "links"),
      endn("done", "end", 1330, 92, "Published", "merged"),
    ],
    edges: [
      E("e1", "in", "write", { label: "2 items" }), E("e2", "write", "dcheck"), yes("e3", "dcheck", "dgate", "matches"), back("e4", "dcheck", "write", "gaps · rework"),
      E("e5", "dgate", "links", { style: { stroke: C.ok, strokeWidth: 1.6 }, markerEnd: { type: MarkerType.ArrowClosed, color: C.ok }, sourceHandle: "yes", label: "approved", animated: true }), back("e6", "dgate", "write", "changes"), E("e7", "links", "done"),
    ],
  },
};
const plural = (n: number, w: string) => n + " " + w + (n === 1 ? "" : "s");
type WsDef = { id: string; name: string; tone: string };
const WS: WsDef[] = [{ id: "development", name: "Development", tone: C.dev }, { id: "support", name: "Support", tone: C.sup }, { id: "docs", name: "Docs", tone: C.docs }];

const PALETTE: { kind: AnyData["kind"]; label: string; hint: string; tone: string }[] = [
  { kind: "team", label: "Team stage", hint: "An Ensemble team does the work", tone: C.dev },
  { kind: "decision", label: "Decision", hint: "Yes or no: Jev or rules pick", tone: C.jev },
  { kind: "gate", label: "Approval gate", hint: "You approve, or send it back", tone: C.gate },
  { kind: "command", label: "Command", hint: "Run a script, or check it: yes or no", tone: "#fb923c" },
  { kind: "end", label: "End", hint: "Where an item leaves", tone: C.ok },
];
let seq = 100;
function newNode(kind: AnyData["kind"], pos: { x: number; y: number }): Node<AnyData> {
  const id = kind + "-" + seq++;
  if (kind === "team") return team(id, pos.x, pos.y, "New stage", "plan-build", [], undefined);
  if (kind === "decision") return dec(id, pos.x, pos.y, "Decision", "What should happen next?", "yes", "no", 0.85);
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
type TeamT = { display: string; goal: string; mode: ModeT; lang: "orca" | "zh" | "en"; lead: Runtime; roles: RoleT[]; cands: CandT[] };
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
  release: { display: "Release", mode: "delegation", lang: "orca", goal: "Cut the release: bump the version, update the changelog, build, tag and publish.", lead: rt("claude/opus-5.5", "medium"), roles: [role("releaser", "claude/opus-5.5", "medium", [], [], "Run the release steps in order and stop on any failure.")], cands: [] },
  "bug-triage": { display: "Bug triage team", mode: "team", lang: "orca", goal: "Find the cause and the size of the reported bug. Do not fix it.", lead: rt("claude/sonnet-5.5", "medium"), roles: [role("tracer", "claude/sonnet-5.5", "medium", ["codegraph"], [], "Trace the bug to its cause with CodeGraph and the logs."), role("sizer", "claude/haiku-5.5", "low", [], [], "Estimate the size of the fix.")], cands: [cand("debugger", "claude/opus-5.5", "high", "Add when a trace needs a second look at a crash or a race.")] },
  "bug-fix": { display: "Bug fix team", mode: "team", lang: "orca", goal: "Fix the bug the triage found, with a test that fails before the fix.", lead: rt("codex/gpt-5.5-codex", "medium", ["codegraph"], "claude/sonnet-5.5"), roles: [role("fixer", "codex/gpt-5.5-codex", "medium", ["codegraph"], [], "Write the failing test, then the fix.", "claude/sonnet-5.5"), role("reviewer", "claude/fable-5.2", "max", [], [], "Review the fix and its test."), role("tester", "gemini/gemini-2.5-pro", "default", [], ["tests/"], "Run the suites the fix touches.")], cands: [] },
  "ui-polish": { display: "UI polish team", mode: "team", lang: "orca", goal: "Fix UI bugs and polish against the design canvas.", lead: rt("claude/sonnet-5.5", "medium", ["impeccable"]), roles: [role("designer", "claude/sonnet-5.5", "medium", ["impeccable"], ["src/ui/"], "Compare with the design canvas and list what is off."), role("builder", "codex/gpt-5.5-codex", "medium", [], ["src/ui/"], "Make the changes the designer listed."), role("checker", "claude/haiku-5.5", "low", [], ["dev/"], "Check the result in the harness.")], cands: [] },
  "docs-write": { display: "Docs team", mode: "team", lang: "orca", goal: "Write or update the docs the request names, matched to the code as it is now.", lead: rt("claude/sonnet-5.5", "low"), roles: [role("writer", "claude/sonnet-5.5", "low", ["codegraph"], ["docs/", "README.md"], "Write the docs; check each claim against the code."), role("reviewer", "claude/haiku-5.5", "low", [], ["docs/"], "Check the docs read clearly and match the code.")], cands: [] },
};
const PRESETS: Record<string, { label: string; team: TeamT }> = {
  bugfix: { label: "Bug Fix team preset", team: { display: "Bug Fix team", mode: "team", lang: "orca", goal: "Fix a reported bug with a failing test first.", lead: rt("claude/opus-5.5", "medium"), roles: [{ ...role("fixer", "claude/opus-5.5", "medium", ["test-driven-development"]), mcp: ["codegraph", "github"], mcpMode: "add" } as RoleT, { ...role("reviewer", "claude/fable-5.2", "max"), start: { kind: "after", roles: ["fixer"], result: "done" } } as RoleT, { ...role("tester", "claude/sonnet-5.5", "medium"), mcp: ["playwright"], mcpMode: "only", ui: { on: true, testers: ["orca-browser", "e2e"] }, start: { kind: "cond", text: "The fixer's change is pushed and the new failing test now passes locally.", check: "command", cmd: "", cmdId: "unit" } } as RoleT], cands: [] } },
  bugtrace: { label: "Bug Trace team preset", team: { display: "Bug Trace team", mode: "team", lang: "orca", goal: "Trace a bug to its cause; do not fix it.", lead: rt("claude/opus-5.5", "high"), roles: [role("tracer", "claude/opus-5.5", "high"), role("logger", "claude/sonnet-5.5", "medium")], cands: [cand("debugger", "claude/opus-5.5", "high", "Add when a trace needs a second look.")] } },
};
const Shared = { teams: clone(TEAM_SEED), usage: {} as Record<string, string[]>, focus: null as string | null, v: 0, subs: new Set<() => void>() };
const bump = () => { Shared.v++; Shared.subs.forEach((f) => f()); };
function useShared() { return useSyncExternalStore((f) => { Shared.subs.add(f); return () => { Shared.subs.delete(f); }; }, () => Shared.v); }
const leadOf = (t: string) => { const d = Shared.teams[t]; return d ? full(d.lead) + " · " + d.lead.eff : ""; };
const MODE_LABEL: Record<ModeT, string> = { auto: "Auto", team: "Team", delegation: "Delegation", none: "None" };

{ const u: Record<string, string[]> = {}; for (const w of WS) FLOWS[w.id].nodes.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team") (u[d.team] ||= []).push(w.name + " › " + d.stage); }); Shared.usage = u; }
function goToTeam(name: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === "Teams");
  if (!tab) return false;
  Shared.focus = name; bump();
  tab.click();
  return true;
}
function TeamSummary({ name, def, usedBy, live, onClose, onMissing }: { name: string; def: TeamT; usedBy: string[]; live?: Live; onClose(): void; onMissing(): void }) {
  return <div className="wf-modal-back" onClick={onClose}><div className="wf-modal" role="dialog" aria-label="Team summary" onClick={(e) => e.stopPropagation()}>
    <div className="wf-m-head"><span className="wf-icon" style={{ color: C.dev, background: C.dev + "22" }}>{people}</span><span><b className="wf-mono">{name}</b><small className="wf-mono">.agents/teams/{name}.team.json</small></span><button className="wf-x" aria-label="Close" onClick={onClose}>✕</button></div>
    <div className="wf-m-meta">
      <span>Mode</span><span>{MODE_LABEL[def.mode]}</span>
      <span>Lead</span><span className="wf-mono">{full(def.lead)} · {def.lead.eff}</span>
      <span>Used by</span><span>{usedBy.length ? usedBy.join(", ") : "no stage yet"}</span>
      {live?.items ? <><span>Now</span><LiveChip live={live} show /></> : null}
    </div>
    <span className="wf-cap">Roles</span>
    <div className="wf-roles">{[{ ...def.lead, name: "lead" } as Runtime & { name: string }, ...def.roles].map((r, i) => <div key={i} className="wf-role wf-role-ro"><b className="wf-rname">{r.name}</b><span className="wf-mono wf-rmodel">{full(r)}</span><span className="wf-reff">{r.eff}</span><span className="wf-tags">{capOf(r, "skills").mode !== "off" || capOf(r, "mcp").mode !== "off" ? capChips(r) : <small className="wf-none">own setup</small>}</span></div>)}</div>
    {usedBy.length > 1 && <div className="wf-warn">{hand}<span>Shared by {usedBy.length} stages. An edit in Teams changes every stage that uses it.</span></div>}
    <div className="wf-m-foot"><small className="wf-note" style={{ flex: 1 }}>Teams are edited in one place: the Teams tab. Which team this stage uses is set in ✎ Edit flow.</small>
      <button className="wf-btn" onClick={onClose}>Close</button><button className="wf-btn primary" onClick={() => { onClose(); if (!goToTeam(name)) onMissing(); }}>Edit in Teams →</button></div>
  </div></div>;
}

// ----- Teams tab: team list, then the team editor (sections + role side panel)
type PanelT = { kind: "lead" | "role" | "cand"; i: number; d: any } | null;
const MODES: [ModeT, string, string, string[], string][] = [
  ["auto", "Auto", "The orchestrator picks team or delegation mode for each request.", ["Picked per request", "Then kept for the session"], C.jev],
  ["team", "Team", "The orchestrator first works out the requirement with you as the liaison. Once you confirm the brief, members share a board, claim files and review each other's work.", ["Brief agreed first", "Shared board"], C.ok],
  ["delegation", "Delegation", "The orchestrator splits each request; members work alone and report only to it.", ["Members work alone", "Report to the lead"], C.primary],
  ["none", "None", "No collaboration. The orchestrator works alone and starts no members.", ["No members"], C.muted],
];
const AGENT_TONE: Record<string, string> = { claude: "#d97757", codex: "#e6e6e6", gemini: "#60a5fa", opencode: "#34d399", omp: "#f472b6" };
function Avatar({ agent }: { agent: string }) { const t = AGENT_TONE[agent] || C.muted; return <span className="tm-av" style={{ color: t, background: t + "1f", borderColor: t + "66" }}>{(AGL[agent] || agent).slice(0, 2)}</span>; }
function problemsOf(t: TeamT) {
  const p: { sec: string; text: string; err: boolean }[] = [];
  if (!t.display.trim()) p.push({ sec: "overview", text: "The team needs a name.", err: true });
  if (!t.goal.trim()) p.push({ sec: "overview", text: "Add a goal: it is the brief the lead works from.", err: true });
  const names = t.roles.map((r) => r.name.trim());
  t.roles.forEach((r, i) => { if (!r.name.trim()) p.push({ sec: "roles", text: "Role " + (i + 1) + " has no name.", err: true }); else if (names.indexOf(r.name.trim()) !== i) p.push({ sec: "roles", text: "Two roles are called " + r.name + ".", err: true }); });
  uiMembers(t).filter((m) => !m.r.ui.testers.length).forEach((m) => p.push({ sec: "uitest", text: (m.r.name || "A role") + " has UI testing on but no UI tester.", err: true }));
  if (t.mode === "none" && t.roles.length) p.push({ sec: "collab", text: "None starts no members, so the fixed roles are not used.", err: false });
  return p;
}
const usedText = (n: string) => { const u = Shared.usage[n] || []; return u.length ? (u.length === 1 ? "1 stage" : u.length + " stages") : "unused"; };

function TeamsApp() {
  useShared();
  const [open, setOpen] = useState<string | null>(() => { const f = Shared.focus; Shared.focus = null; return f && Shared.teams[f] ? f : null; });
  const [modal, setModal] = useState<null | { kind: "plan" }>(null);
  const [wiz, setWiz] = useState<WizInit | null>(null);
  const [job, setJob] = useState<null | "planning" | "ready">(null);
  const [toast, setToast] = useState("");
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  useEffect(() => { const f = () => { if (Shared.focus && Shared.teams[Shared.focus]) { setOpen(Shared.focus); Shared.focus = null; } }; Shared.subs.add(f); return () => { Shared.subs.delete(f); }; }, []);
  useEffect(() => { if (job !== "planning") return; const t = setTimeout(() => setJob("ready"), 2600); return () => clearTimeout(t); }, [job]);
  const create = (name: string, team: TeamT) => { const was = !!wiz?.edit; Shared.teams = { ...Shared.teams, [name]: team }; bump(); setModal(null); setWiz(null); setOpen(name); flash(was ? "Saved .agents/teams/" + name + ".team.json · runs already going keep the old team" : "Created .agents/teams/" + name + ".team.json · unused until a stage picks it"); };
  return <div className="tm-app">
    {wiz ? <TeamWizard key={wiz.src + wiz.name} init={wiz} onCancel={() => setWiz(null)} onCreate={create} /> : open ? <TeamPage key={open} name={open} onBack={() => setOpen(null)} onSwitch={setOpen} flash={flash} onEdit={(k) => setWiz(wizInit("edit:" + open, k))} onDeleted={() => { setOpen(null); flash("Deleted the team file"); }} onCopy={() => setWiz(wizInit("copy:" + open))} />
      : <TeamListView onOpen={setOpen} onNew={(src) => setWiz(wizInit(src))} onPlan={() => setModal({ kind: "plan" })} job={job} onJob={() => { if (job === "ready") { setJob(null); setWiz(wizInit("ai")); } }} />}
    {modal?.kind === "plan" && <PlanTeamModal onClose={() => setModal(null)} onPlan={() => { setModal(null); setJob("planning"); }} />}
    {toast && <div className="wf-toast">{toast}</div>}
  </div>;
}

function TeamListView({ onOpen, onNew, onPlan, job, onJob }: { onOpen(n: string): void; onNew(src: string): void; onPlan(): void; job: null | "planning" | "ready"; onJob(): void }) {
  const names = Object.keys(Shared.teams);
  return <div className="tm-list">
    <header className="tm-head"><span className="wf-icon" style={{ color: C.dev, background: C.dev + "22", width: 32, height: 32 }}>{people}</span><span className="tm-head-t"><b>Teams</b><small>The Ensemble teams in <code>.agents/teams/</code>. Workstream stages pick from these. Open one to see it; Edit takes you through its steps.</small></span><span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => onNew("blank")}>+ New team</button><button className="wf-btn tm-ai" onClick={onPlan}>✦ Plan with AI</button></header>
    {job && <button className={"tm-job " + job} onClick={onJob}>{job === "planning" ? <><span className="tm-spin" /><span>Planning <code>ui-review.team.json</code>… an agent is reading the project and checking which agent CLIs you have.</span><small>about 2 min</small></> : <><span style={{ color: C.ok }}>✓</span><span><code>ui-review.team.json</code> is ready. Open it to check it step by step before it is created.</span><b>Open it →</b></>}</button>}
    <div className="tm-grid">{names.map((n) => { const t = Shared.teams[n]; const u = Shared.usage[n] || []; return <button key={n} className="tm-card" onClick={() => onOpen(n)}>
      <span className="tm-card-top"><b className="wf-mono">{n}</b><span className={"tm-used" + (u.length ? "" : " un")}>{usedText(n)}</span></span>
      <span className="tm-disp">{t.display}</span>
      <span className="tm-meta">{MODE_LABEL[t.mode]} · <span className="wf-mono">{full(t.lead)}</span> · {t.lead.eff}</span>
      <span className="tm-meta">{plural(t.roles.length, "role")} · {plural(t.cands.length, "candidate")}</span>
      <span className="tm-where">{u.length ? u.join(", ") : "Not used by any stage"}</span>
    </button>; })}</div>
    <span className="wf-cap" style={{ marginTop: 6 }}>Presets <small>· copy one into the project, then change it</small></span>
    <div className="tm-presets">{Object.entries(PRESETS).map(([k, p]) => <div key={k} className="tm-preset"><Avatar agent={p.team.lead.agent} /><span><b>{p.team.display}</b><small>{MODE_LABEL[p.team.mode]} · {full(p.team.lead)} · {plural(p.team.roles.length, "role")}{p.team.cands.length ? " · " + plural(p.team.cands.length, "candidate") : ""}</small></span><span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => onNew(k)}>Copy to project</button></div>)}</div>
  </div>;
}

function PlanTeamModal({ onClose, onPlan }: { onClose(): void; onPlan(): void }) {
  return <div className="wf-modal-back" onClick={onClose}><div className="wf-modal tm-modal" role="dialog" aria-label="Plan a team with AI" onClick={(e) => e.stopPropagation()}>
    <div className="wf-m-head"><b style={{ fontSize: 15 }}>✦ Plan a team with AI</b><span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close" onClick={onClose}>✕</button></div>
    <small className="wf-note">An agent reads this project, checks which agent CLIs you have, and writes a team file. It shows at the top of the list while it runs.</small>
    <label className="tm-f">Goal (optional)<textarea rows={4} defaultValue="Review UI changes in the panel and run report: check them in the harness, compare with the design canvas, and report what is off." /></label>
    <label className="tm-f">File name<input defaultValue="ui-review" /></label>
    <label className="tm-f">Planner<select defaultValue="claude/opus-5.5">{ALL_MODELS.map((m) => <option key={m}>{m}</option>)}</select><small>Defaults to the Planner role in Settings › Agents.</small></label>
    <div className="wf-m-foot"><span style={{ flex: 1 }} /><button className="wf-btn" onClick={onClose}>Cancel</button><button className="wf-btn primary" onClick={onPlan}>✦ Plan</button></div>
  </div></div>;
}


const stepErr = (t: TeamT, nameErr: string) => (k: string): string => k === "start" ? (nameErr || (!t.display.trim() ? "Give the team a name." : "")) : k === "goal" ? (!t.goal.trim() ? "Write the goal: the lead works from it." : "") : k === "roles" ? (t.roles.some((r) => !r.name.trim()) ? "Every role needs a name." : new Set(t.roles.map((r) => r.name.trim())).size !== t.roles.length ? "Two roles have the same name." : "") : k === "uitest" ? ((m) => (m ? "Pick a UI tester for " + (m.r.name || "the new role") + "." : ""))(uiMembers(t).find((m) => !m.r.ui.testers.length)) : "";
const STEP_KEYS: Record<string, (t: TeamT) => unknown> = { start: (t) => t.display, goal: (t) => t.goal, collab: (t) => [t.mode, t.lang], lead: (t) => t.lead, roles: (t) => t.roles, cands: (t) => t.cands, uitest: (t) => uiMembers(t).map((m) => [m.r.name, m.r.ui]) };
const stepChanged = (a: TeamT, b: TeamT, k: string) => !!STEP_KEYS[k] && JSON.stringify(STEP_KEYS[k](a)) !== JSON.stringify(STEP_KEYS[k](b));
function TeamBlocks({ t, name, errOf, onEdit, changed }: { t: TeamT; name: string; errOf(k: string): string; onEdit(k: string): void; changed?(k: string): boolean }) {
  const Sum = ({ k, label, children }: { k: string; label: string; children: React.ReactNode }) => <div className="tz-sum"><span className="tz-sum-h"><b>{label}</b>{changed?.(k) ? <span className="tz-chg">changed</span> : null}{errOf(k) ? <span className="tz-bad">{errOf(k)}</span> : null}<button className="tm-back" onClick={() => onEdit(k)}>Edit</button></span>{children}</div>;
  return <>
    <Sum k="start" label="Name"><span><b>{t.display || "(no name)"}</b> · <code>.agents/teams/{name}.team.json</code></span></Sum>
    <Sum k="goal" label="Goal"><span className="tz-goal">{t.goal || "(empty)"}</span></Sum>
    <Sum k="collab" label="Collaboration"><span>{MODE_LABEL[t.mode]} · agent language {t.lang === "orca" ? "Orca's" : t.lang === "zh" ? "中文" : "English"}</span></Sum>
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
  const probs = problemsOf(t); const errs = probs.filter((p) => p.err);
  const [del, setDel] = useState(false);
  return <div className="tm-ed">
    <header className="tm-bar">
      <button className="tm-back" onClick={onBack}>← Teams</button><span className="tm-crumb">›</span>
      <select className="tm-pick" value={name} onChange={(e) => onSwitch(e.target.value)} aria-label="Switch team">{Object.keys(Shared.teams).map((n) => <option key={n} value={n}>{Shared.teams[n].display} · {n}</option>)}</select>
      <span className={"tm-used" + (u.length ? "" : " un")}>{usedText(name)}</span>
      <span style={{ flex: 1 }} />
      <span className={"tm-valid" + (errs.length ? " bad" : "")} title={probs.map((p) => p.text).join("\n")}>{errs.length ? plural(errs.length, "problem") : "✓ Valid"}</span>
      <button className="wf-btn" onClick={() => onEdit("start")}>✎ Edit team</button>
      <button className="wf-btn" onClick={() => flash("Saved as preset “" + t.display + "” · it shows under Presets in every project")}>☆ Save as preset</button>
      <button className="wf-btn primary" disabled={!!errs.length} onClick={() => flash("Starting an Ensemble session with " + name + ": the lead opens and asks for the request")}>▷ Start a session</button>
    </header>
    <div className="tm-main"><div className="tm-body tz-body">
      <section className="tm-sec"><h3>{t.display}</h3><p>Read-only. Edit on any block opens the team's steps at that step; Save changes writes <code>.agents/teams/{name}.team.json</code>.</p>
        <div className="tm-kv"><span>Used by</span><span>{u.length ? u.join(", ") : "No stage yet. Pick it for a stage in Workstreams: ✎ Edit flow, then select a team block."}</span></div>
        {probs.map((p, k) => <div key={k} className={"tm-prob" + (p.err ? "" : " warn")}>{p.text}</div>)}
        <TeamBlocks t={t} name={name} errOf={errOf} onEdit={onEdit} />
        <span className="tm-row-actions"><button className="wf-btn" onClick={onCopy}>Copy as new team</button>{!u.length && !del && <button className="wf-del" onClick={() => setDel(true)}>Delete team</button>}{del && <span className="tm-confirm">Delete .agents/teams/{name}.team.json?<button className="wf-btn" onClick={() => setDel(false)}>Keep it</button><button className="wf-del" onClick={() => { const n = { ...Shared.teams }; delete n[name]; Shared.teams = n; bump(); onDeleted(); }}>Delete</button></span>}{u.length ? <small className="wf-note">A team a stage uses cannot be deleted. Pick another team for {u.join(", ")} first.</small> : null}</span>
        <small className="wf-note">The factory reads this file again when a stage starts, so runs already going keep the old team.</small>
      </section>
    </div></div>
  </div>;
}
const WSTEPS: [string, string][] = [["start", "Start"], ["goal", "Goal"], ["collab", "Collaboration"], ["lead", "Lead"], ["roles", "Fixed roles"], ["cands", "Candidates"], ["uitest", "UI testing"], ["review", "Review"]];
type WizInit = { name: string; src: string; team: TeamT; at?: string; edit?: boolean };
function wizInit(src: string, at?: string): WizInit {
  if (src.startsWith("edit:")) { const n = src.slice(5); return { name: n, src, team: clone(Shared.teams[n]), at: at || "start", edit: true }; }
  if (src.startsWith("copy:")) { const from = src.slice(5); const t = clone(Shared.teams[from]); return { name: from + "-copy", src, team: { ...t, display: t.display + " copy" } }; }
  if (src === "ai") return { name: "ui-review", src, at: "review", team: { display: "UI review team", mode: "team", lang: "orca", goal: "Review UI changes in the panel and run report: check them in the harness, compare with the design canvas, and report what is off.", lead: rt("claude/sonnet-5.5", "medium", ["impeccable"]), roles: [{ ...role("checker", "claude/sonnet-5.5", "medium", ["impeccable", "orca-cli"], ["dev/"], "Open each changed view in the harness and compare it with the canvas."), ui: { on: true, testers: ["orca-browser", "playwright-skill"] } }, role("reporter", "claude/haiku-5.5", "low", [], [], "Write up what is off, with screenshots.")], cands: [] } };
  if (PRESETS[src]) return { name: src === "bugfix" ? "bug-fix-strict" : "bug-trace", src, team: clone(PRESETS[src].team) };
  return { name: "", src: "blank", team: { display: "", goal: "", mode: "auto", lang: "orca", lead: rt("claude/opus-5.5", "medium", [], "claude/sonnet-5.5"), roles: [], cands: [] } };
}
function TeamWizard({ init, onCancel, onCreate }: { init: WizInit; onCancel(): void; onCreate(name: string, t: TeamT): void }) {
  const edit = !!init.edit;
  const [leave, setLeave] = useState(false);
  const [name, setName] = useState(init.name);
  const [from, setFrom] = useState(init.src);
  const [t, setT] = useState<TeamT>(init.team);
  const [step, setStep] = useState(init.at || "start");
  const [seen, setSeen] = useState<Set<string>>(() => new Set(init.at ? WSTEPS.map(([k]) => k) : ["start"]));
  const [panel, setPanel] = useState<PanelT>(null);
  const [wmsg, setWmsg] = useState("");
  const flashW = (x: string) => { setWmsg(x); setTimeout(() => setWmsg(""), 3200); };
  const steps = WSTEPS.filter(([k]) => !(k === "roles" && t.mode === "none") && !(k === "cands" && t.mode === "none") && !(k === "uitest" && !uiMembers(t).length));
  const idx0 = steps.findIndex(([k]) => k === step);
  const idx = idx0 < 0 ? steps.length - 1 : idx0;
  useEffect(() => { if (idx0 < 0) setStep("review"); }, [idx0]);
  const nameErr = edit ? "" : !name ? "Pick a file name." : !/^[a-z0-9][a-z0-9-]*$/.test(name) ? "Use lowercase letters, digits and dashes." : Shared.teams[name] ? "A team with this name exists." : "";
  const errOf = stepErr(t, nameErr);
  const changed = (k: string) => edit && stepChanged(t, init.team, k);
  const dirty = edit && JSON.stringify(t) !== JSON.stringify(init.team);
  const cancel = () => { if (dirty) setLeave(true); else onCancel(); };
  const err = errOf(step);
  const goTo = (k: string) => { setStep(k); setSeen((s) => new Set([...s, k])); setPanel(null); };
  const next = () => { if (err) return; if (idx < steps.length - 1) goTo(steps[idx + 1][0]); };
  const back = () => { if (idx > 0) goTo(steps[idx - 1][0]); };
  const pickFrom = (k: string) => { setFrom(k); const w = wizInit(k); setT((o) => ({ ...w.team, display: k === "blank" ? o.display : w.team.display })); if (k !== "blank") setName(w.name); };
  const uniq = (base: string, taken: string[]) => { let n = base, k = 2; while (taken.includes(n)) n = base + "-" + k++; return n; };
  const listOf = (kind: "role" | "cand") => (kind === "role" ? t.roles : t.cands) as any[];
  const addMember = (kind: "role" | "cand") => { const m: any = kind === "role" ? role(uniq("member", t.roles.map((r) => r.name)), "claude/sonnet-5.5", "medium") : cand(uniq("helper", t.cands.map((c) => c.name)), "claude/sonnet-5.5", "medium", ""); const list = [...listOf(kind), m]; setT({ ...t, [kind === "role" ? "roles" : "cands"]: list }); setPanel({ kind, i: list.length - 1, d: clone(m) }); };
  const applyM = (v: any) => { if (!panel) return; const key = panel.kind === "role" ? "roles" : "cands"; setT({ ...t, [key]: (t as any)[key].map((x: any, k: number) => (k === panel.i ? v : x)) }); setPanel(null); };
  const removeM = () => { if (!panel) return; const key = panel.kind === "role" ? "roles" : "cands"; setT({ ...t, [key]: (t as any)[key].filter((_: any, k: number) => k !== panel.i) }); setPanel(null); };
  const dupM = () => { if (!panel || panel.kind === "lead") return; const key = panel.kind === "role" ? "roles" : "cands"; const list = [...(t as any)[key]]; const c = { ...clone(panel.d), name: uniq(panel.d.name, list.map((x: any) => x.name)) }; list.splice(panel.i + 1, 0, c); setT({ ...t, [key]: list }); setPanel({ kind: panel.kind, i: panel.i + 1, d: clone(c) }); };
  const allErr = steps.map(([k]) => errOf(k)).find(Boolean);
  const mRow = (r: any, kind: "role" | "cand", i: number) => <button key={i} className={"tm-row" + (panel && panel.kind === kind && panel.i === i ? " on" : "")} onClick={() => setPanel({ kind, i, d: clone(r) })}><Avatar agent={r.agent} /><span className="tm-row-main"><span className="tm-row-top"><b>{r.name || "(no name)"}</b><span className="wf-mono tm-rm">{full(r)}</span><span className="tm-eff">{r.eff}</span>{r.fallback && <span className="tm-fb">↺ {r.fallback}</span>}{kind === "role" && startLabel(startOf(r)) && <span className="tm-start">▶ {startLabel(startOf(r))}</span>}</span><span className="tm-row-sub">{capChips(r)}{(r.folders || []).map((f: string) => <span key={f} className="tm-folder">{f}</span>)}{r.instr ? <span className="tm-hint">“{r.instr.slice(0, 60)}{r.instr.length > 60 ? "…" : ""}”</span> : null}{r.notes ? <span className="tm-hint">when: {r.notes.slice(0, 60)}</span> : null}</span></span><span className="tm-chev">›</span></button>;
  return <div className="tm-ed">
    <header className="tm-bar"><button className="tm-back" onClick={cancel}>{edit ? "← " + t.display : "← Teams"}</button><span className="tm-crumb">›</span><b>{edit ? "Edit team" : init.src === "ai" ? "Check the planned team" : "New team"}</b>{name && <code>.agents/teams/{name}.team.json</code>}{dirty && <span className="tz-chg">unsaved changes</span>}<span style={{ flex: 1 }} /><button className="wf-btn" onClick={cancel}>Cancel</button>{edit && <button className="wf-btn primary" disabled={!dirty || !!allErr} title={allErr || ""} onClick={() => onCreate(name, t)}>Save changes</button>}</header>
    {leave && <div className="tm-leave">Discard your changes to {name}?<span style={{ flex: 1 }} /><button className="wf-btn" onClick={() => setLeave(false)}>Keep editing</button><button className="wf-btn" onClick={onCancel}>Discard</button>{!allErr && <button className="wf-btn primary" onClick={() => onCreate(name, t)}>Save changes</button>}</div>}
    <ol className="tz-steps">{steps.map(([k, l], i) => { const done = seen.has(k) && !errOf(k) && k !== step; const bad = seen.has(k) && k !== step && !!errOf(k); return <li key={k}><button className={"tz-step" + (k === step ? " on" : "") + (done ? " done" : "") + (bad ? " bad" : "")} disabled={!seen.has(k) && i > idx} onClick={() => goTo(k)}><span className="tz-num">{bad ? "!" : done ? "✓" : i + 1}</span>{k === "start" && edit ? "Name" : l}{k === "cands" ? <small> optional</small> : null}{changed(k) ? <span className="tz-dot" title="Changed" /> : null}</button></li>; })}</ol>
    <div className="tm-main">
      <div className="tm-body tz-body">
        {step === "start" && <section className="tm-sec"><h3>{edit ? "Name" : "Start"}</h3><p>{edit ? "The team's display name. The file name stays the same." : "Name the team and pick where it starts from. You can change everything in the next steps."}</p>
          <div className="tz-two"><label className="tm-f">Team name<input value={t.display} placeholder="Docs review team" onChange={(e) => { const d = e.target.value; setT({ ...t, display: d }); if (from === "blank" && (!name || name === slug(t.display))) setName(slug(d)); }} /></label>
          <label className="tm-f">File name<input value={name} readOnly={edit} onChange={(e) => setName(e.target.value.trim())} /><small className={nameErr ? "tm-err" : ""}>{nameErr || (edit ? "The file name stays; use Copy as new team for another file." : "Saved as .agents/teams/" + name + ".team.json")}</small></label></div>
          {!edit && <div className="tm-f">Start from<div className="tz-from">{[["blank", "Blank team", "A lead and nothing else. You add the rest step by step."], ["bugfix", "Bug Fix team preset", "Team · claude/opus-5.5 · 3 roles"], ["bugtrace", "Bug Trace team preset", "Team · claude/opus-5.5 · 2 roles · 1 candidate"]].map(([k, l, d]) => <button key={k} className={"tz-card" + (from === k ? " on" : "")} onClick={() => pickFrom(k)}><b>{l}</b><small>{d}</small></button>)}{from.startsWith("copy:") && <button className="tz-card on"><b>Copy of {from.slice(5)}</b><small>Everything from that team; the original stays as it is.</small></button>}</div></div>}
        </section>}
        {step === "goal" && <section className="tm-sec"><h3>Goal</h3><p>The brief the lead works from on every request: what the team is for, what is settled, and where it must stop.</p>
          <AiText kind="goal" className="tm-goal" rows={9} value={t.goal} placeholder="For example: Write or update the docs the request names, matched to the code as it is now. Never change code." onChange={(v) => setT({ ...t, goal: v })} label="Goal" extra={<small className="wf-note">{t.goal.trim().split(/\s+/).filter(Boolean).length} words</small>} /></section>}
        {step === "collab" && <section className="tm-sec"><h3>Collaboration</h3><p>How the lead runs a request. A session can pick another mode when it starts.</p>
          <div className="tm-modes">{MODES.map(([k, l, desc, tags, tone]) => <button key={k} className={"tm-mode" + (t.mode === k ? " on" : "")} onClick={() => setT({ ...t, mode: k })}><span className="tm-mode-top"><span className="tm-mode-ic" style={{ color: tone, background: tone + "22" }}>{people}</span><b>{l}</b><span className="tm-radio">{t.mode === k ? "●" : ""}</span></span><span className="tm-mode-d">{desc}</span><span className="tm-mode-tags">{tags.map((x) => <span key={x}>{x}</span>)}</span></button>)}</div>
          {t.mode === "none" && <div className="tm-prob warn">None starts no members, so the Fixed roles and Candidates steps are skipped.</div>}
          <div className="tm-lang"><span><b>Agent language</b><small>The language of the agents' instructions, replies, briefs and board posts.</small></span><Seg value={t.lang} options={[["orca", "Orca's"], ["zh", "中文"], ["en", "English"]]} onChange={(v) => setT({ ...t, lang: v })} /></div></section>}
        {step === "lead" && <section className="tm-sec tz-narrow"><h3>The lead</h3><p>The orchestrator: the agent you talk to. It works out the request, hands out the work and brings the results together.</p>
          <div className="tz-box"><PanelFields kind="lead" v={t.lead} set={(p: any) => setT((o) => ({ ...o, lead: { ...o.lead, ...p } }))} /></div></section>}
        {step === "roles" && <section className="tm-sec"><div className="tm-sec-h"><span><h3>Fixed roles <span className="tm-ncount">{t.roles.length}</span></h3><p>Members with a set job and set folders. The lead starts them when a request needs them. Tap a role to edit it.</p></span><button className="wf-btn" onClick={() => addMember("role")}>+ Add role</button></div>
          {t.roles.length ? t.roles.map((r, i) => mRow(r, "role", i)) : <div className="tm-empty">No roles yet. Add one, or go on: the lead then works alone.</div>}</section>}
        {step === "cands" && <section className="tm-sec"><div className="tm-sec-h"><span><h3>Candidates <span className="tm-ncount">{t.cands.length}</span></h3><p>Optional. Members the lead may add when the work needs them, with notes on when.</p></span><button className="wf-btn" onClick={() => addMember("cand")}>+ Add candidate</button></div>
          {t.cands.length ? t.cands.map((r, i) => mRow(r, "cand", i)) : <div className="tm-empty">None. Skip this step if the fixed roles cover the work.</div>}</section>}
        {step === "uitest" && <section className="tm-sec"><h3>UI testing <span className="tm-ncount">{uiMembers(t).length}</span></h3><p>This step shows because {uiMembers(t).length === 1 ? "one role has" : uiMembers(t).length + " roles have"} UI testing on. Pick how each one opens and drives the app: an Orca built-in, an agent skill, an MCP server or a command.</p>
          <div className="ui-appline"><span>◉</span><span><b>App under test</b><small><code>{UiApp.url}</code> · started with {cmdById(UiApp.start)?.name || <code>{UiApp.startOne}</code>} · screenshots {UiApp.shots === "steps" ? "every step" : UiApp.shots === "fail" ? "on failures" : "at the end"}. The same for every team; change it in Settings › UI testing.</small></span><button className="st-link" onClick={() => { if (!goToSettings("UI testing")) flashW("Opens Settings › UI testing on the factory board."); }}>Settings › UI testing →</button></div>
          {uiMembers(t).map((m) => <div key={m.kind + m.i} className="ui-card"><div className="ui-card-h"><Avatar agent={m.r.agent} /><b>{m.r.name || "(no name)"}</b><span className="wf-mono tm-rm">{full(m.r)}</span>{m.kind === "cand" ? <span className="tm-pill">candidate</span> : null}<span style={{ flex: 1 }} /><button className="tm-back" onClick={() => setT({ ...t, [m.kind === "role" ? "roles" : "cands"]: (m.kind === "role" ? t.roles : t.cands).map((x: any, k: number) => (k === m.i ? { ...x, ui: { ...x.ui, on: false } } : x)) } as TeamT)}>Turn UI testing off</button></div>
            <UiPicker v={m.r} set={(p: any) => setT((o) => ({ ...o, [m.kind === "role" ? "roles" : "cands"]: ((m.kind === "role" ? o.roles : o.cands) as any[]).map((x, k) => (k === m.i ? { ...x, ...p } : x)) } as TeamT))} /></div>)}
          {wmsg && <small>{wmsg}</small>}
        </section>}
        {step === "review" && <section className="tm-sec"><h3>Review</h3><p>{edit ? "Check your changes, then save. Blocks marked changed differ from the saved file." : "Check the team, then create it. It shows as unused until a workstream stage picks it."}</p>
          <TeamBlocks t={t} name={name} errOf={errOf} onEdit={goTo} changed={changed} />
        </section>}
      </div>
      {panel && <RolePanel key={panel.kind + panel.i} panel={panel} others={t.roles.map((r) => r.name)} onCancel={() => setPanel(null)} onApply={applyM} onDup={dupM} onRemove={removeM} />}
    </div>
    <footer className="tz-foot">{err && <span className="tz-bad">{err}</span>}<span style={{ flex: 1 }} /><span className="tz-of">Step {idx + 1} of {steps.length}</span>
      <button className="wf-btn" disabled={idx === 0} onClick={back}>← Back</button>
      {step === "cands" && !t.cands.length && <button className="wf-btn" onClick={next}>Skip</button>}
      {edit ? <>{step !== "review" && <button className="wf-btn" disabled={!!err} onClick={next}>Next →</button>}<button className="wf-btn primary" disabled={!dirty || !!allErr} title={allErr || (!dirty ? "No changes yet" : "")} onClick={() => onCreate(name, t)}>Save changes</button></> : step === "review" ? <button className="wf-btn primary" disabled={!!allErr} title={allErr || ""} onClick={() => onCreate(name, t)}>Create team</button> : <button className="wf-btn primary" disabled={!!err} onClick={next}>Next →</button>}</footer>
  </div>;
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-team$/, "");


function enhanceMock(kind: string, text: string): string {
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
/** A textarea with an "Enhance with AI" action once it has text; the suggestion is shown for review, never applied silently. */
function AiText({ kind, value, onChange, rows, className, placeholder, label, extra }: { kind: "goal" | "lead" | "role" | "cand" | "cond"; value: string; onChange(v: string): void; rows: number; className?: string; placeholder?: string; label: string; extra?: React.ReactNode }) {
  const [st, setSt] = useState<"idle" | "busy" | "sugg">("idle");
  const [sug, setSug] = useState("");
  const [prev, setPrev] = useState<string | null>(null);
  const run = () => { setSt("busy"); setTimeout(() => { setSug(enhanceMock(kind, value)); setSt("sugg"); }, 900); };
  return <div className="ai-wrap">
    <textarea className={className} rows={rows} value={value} placeholder={placeholder} aria-label={label} onChange={(e) => { onChange(e.target.value); if (prev !== null) setPrev(null); }} />
    <div className="ai-bar">{extra}<span style={{ flex: 1 }} />
      {prev !== null && st === "idle" && <button className="ai-undo" onClick={() => { onChange(prev); setPrev(null); }}>↶ Undo enhance</button>}
      {value.trim() && st !== "sugg" && <button className="ai-btn" disabled={st === "busy"} onClick={run}>{st === "busy" ? <><span className="ai-spin" />Enhancing…</> : <>✨ Enhance with AI</>}</button>}</div>
    {st === "sugg" && <div className="ai-sug" role="region" aria-label="Suggested text"><div className="ai-sug-h"><b>✨ Suggested {kind === "goal" ? "goal" : kind === "cand" ? "description" : "instructions"}</b><small>Uses the Plan with AI model. Review it before you use it.</small></div>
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
function goToDecisions() {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === "Settings");
  if (!tab) return false;
  tab.click();
  setTimeout(() => { const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent?.trim().startsWith("Decisions")); b?.click(); }, 60);
  return true;
}
function StartField({ v, set, others }: { v: any; set(p: any): void; others: string[] }) {
  const s = startOf(v);
  const pick = (k: StartT["kind"]) => set({ start: k === "lead" ? { kind: "lead" } : k === "after" ? { kind: "after", roles: others.slice(0, 1), result: "done" } : { kind: "cond", text: "", check: "model", cmd: "" } });
  const [msg, setMsg] = useState("");
  return <div className="tm-f"><span>Starts when<span className="tm-new">new</span></span>
    <div className="tm-chips"><button className={"tm-chip" + (s.kind === "lead" ? " on" : "")} onClick={() => pick("lead")}>The lead needs it</button><button className={"tm-chip" + (s.kind === "after" ? " on" : "")} disabled={!others.length} onClick={() => pick("after")}>After another role</button><button className={"tm-chip" + (s.kind === "cond" ? " on" : "")} onClick={() => pick("cond")}>A condition holds</button></div>
    {s.kind === "lead" && <small>No prerequisite: the lead starts this role whenever a request needs it, as today.</small>}
    {s.kind === "after" && <div className="st-box">
      <div className="wf-tags">{others.map((o) => { const on = s.roles.includes(o); return <button key={o} className={"tm-chip" + (on ? " on" : "")} onClick={() => set({ start: { ...s, roles: on ? s.roles.filter((x) => x !== o) : [...s.roles, o] } })}>{on ? "✓ " : ""}{o}</button>; })}</div>
      <div className="st-row"><span>and its result is</span><Seg value={s.result} options={[["done", "Done"], ["passed", "Passed"]]} onChange={(x: any) => set({ start: { ...s, result: x } })} /></div>
      <small>{s.roles.length ? "Waits until " + s.roles.join(" and ") + (s.result === "passed" ? " reports done and its check passed (a failing result goes back to the lead)." : " reports done on the board.") : "Pick at least one role to wait for."} Plain board state: no model call.</small></div>}
    {s.kind === "cond" && <div className="st-box">
      <AiText kind="cond" rows={3} value={s.text} placeholder="For example: the fixer has pushed a change that touches src/ui/, and the unit tests pass." onChange={(x) => set({ start: { ...s, text: x } })} label="Start condition" />
      <div className="st-row"><span>Checked by</span><Seg value={s.check} options={[["model", "Decision model"], ["command", "Command, then decision model"]]} onChange={(x: any) => set({ start: { ...s, check: x } })} /></div>
      {s.check === "command" && <div className="tm-f st-cmd">Command (passes means the condition holds)<CmdPick value={(s as any).cmdId || ""} oneOff={s.cmd} onChange={(v) => set({ start: { ...s, cmdId: v } })} onOneOff={(t) => set({ start: { ...s, cmd: t } })} /></div>}
      <div className="st-dec"><span className="st-dec-ic">◆</span><span className="st-dec-main"><b>Decision point: Role start</b><small>{s.check === "command" ? "The command runs first; only an unclear result goes to " : "Asked of "}Jev, with the run's board and the member reports. Decides when sure at 0.85 or more; below that, the lead decides.</small></span><button className="st-link" onClick={() => { if (!goToDecisions()) setMsg("Opens Settings › Decisions on the factory board."); }}>Settings › Decisions →</button></div>
      {msg && <small>{msg}</small>}</div>}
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
  const how = cap === "mcp" ? "starts it with --strict-mcp-config and only these servers, so its own global and repo servers stay off" : "turns its other skills off for this member at launch (to confirm in Claude Code)";
  return <div className="tm-f cap">
    <span className="cap-h"><span>{cap === "skills" ? "Skills" : "MCP servers"}{cap === "mcp" && <span className="tm-new">new</span>}</span><span style={{ flex: 1 }} />
      <button role="switch" aria-checked={mode !== "off"} aria-label={"Assign " + what + "s"} className={"cap-sw" + (mode !== "off" ? " on" : "")} onClick={() => setMode(mode === "off" ? "add" : "off")}><span /></button><small>{mode === "off" ? "Own setup" : "Assigned"}</small></span>
    {mode === "off" ? <small>Off: {AGL[v.agent]} loads every {what} it already has ({found} found by Orca{cap === "mcp" ? ", plus its global and repo servers" : ""}). Nothing is added or held back.</small> : <>
      <Seg value={mode as "add" | "only"} options={[["add", "Add to its own"], ["only", "Only these"]]} onChange={(m) => setMode(m)} />
      <div className="wf-tags">{list.map((s) => <span key={s} className={(cap === "skills" ? "wf-tag" : "cap-mcp") + (capOk(cap, s, v.agent) ? "" : " bad")} title={cap === "skills" ? SKINFO[s]?.[1] : MCPINFO[s]?.[0]}>{cap === "mcp" ? "⧉ " : ""}{s}<button onClick={() => set({ [cap]: list.filter((x) => x !== s) })}>✕</button></span>)}{list.length < max && <button className={"wf-add" + (pick ? " on" : "")} onClick={() => setPick(!pick)}>+ {cap === "skills" ? "skill" : "server"}</button>}</div>
      {pick && <div className="wf-tags tm-skpick">{cat.filter((s) => !list.includes(s)).map((s) => { const ok = capOk(cap, s, v.agent); const miss = cap === "mcp" ? MCPINFO[s][2] : []; return <button key={s} className={"wf-opt" + (ok ? "" : " off")} disabled={!ok} title={ok ? (cap === "skills" ? SKINFO[s][0] + " · " + SKINFO[s][1] : MCPINFO[s][0]) + (miss.length ? " · missing on " + miss.join(", ") : "") : "Not available for " + AGL[v.agent]} onClick={() => { set({ [cap]: [...list, s] }); setPick(false); }}>{s}{miss.length ? " ⚠" : ""}</button>; })}</div>}
      <small>Up to {max}, from what Orca {cap === "skills" ? "found" : "lists (orca mcp list)"} for {AGL[v.agent]}. {mode === "add" ? "The member keeps everything it has and is told to use these." : enforced ? AGL[v.agent] + " " + how + ". Smaller starting context." : "Told to use only these, but " + AGL[v.agent] + " has no launch setting to hold the others back: not enforced."}</small>
      {cap === "mcp" && list.some((s) => MCPINFO[s]?.[2].length) && <small className="cap-warn">⚠ {list.filter((s) => MCPINFO[s]?.[2].length).join(", ")} is missing on the Ubuntu server. A member started there runs without it.</small>}
      {cap === "mcp" && <small>The team file keeps server names only; commands, URLs and sign-ins stay in Orca.</small>}
    </>}
  </div>;
}
function PanelFields({ kind, v, set, others = [] }: { kind: "lead" | "role" | "cand"; v: any; set(p: any): void; others?: string[] }) {
  const [pick, setPick] = useState(false);
  const [folder, setFolder] = useState("");
  const panel = { kind };
  return <>      {panel.kind !== "lead" && <label className="tm-f">Name<input value={v.name} onChange={(e) => set({ name: e.target.value })} />{panel.kind === "cand" && <small>Empty uses the model's handle.</small>}</label>}
      <div className="tm-three"><label className="tm-f">Agent<select value={v.agent} onChange={(e) => { const a = e.target.value; set({ agent: a, model: AGENT_MODELS[a][0], surface: CHAT_AGENTS.includes(a) ? v.surface : "terminal", skills: v.skills.filter((s: string) => canUse(s, a)) }); }}>{Object.keys(AGENT_MODELS).map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <label className="tm-f">Model<select value={v.model} onChange={(e) => set({ model: e.target.value })}>{AGENT_MODELS[v.agent].map((m) => <option key={m}>{m}</option>)}</select></label>
        <label className="tm-f">Effort<select value={v.eff} onChange={(e) => set({ eff: e.target.value })}>{EFFORTS.map((m) => <option key={m}>{m}</option>)}</select></label></div>
      <div className="tm-f">Opens as<div className="tm-chips"><button className={"tm-chip" + (v.surface === "chat" ? " on" : "")} disabled={!CHAT_AGENTS.includes(v.agent)} onClick={() => set({ surface: "chat" })}>Chat (GUI)</button><button className={"tm-chip" + (v.surface === "terminal" ? " on" : "")} onClick={() => set({ surface: "terminal" })}>Terminal (CLI)</button></div>{!CHAT_AGENTS.includes(v.agent) && <small>{AGL[v.agent]} opens in a terminal only.</small>}</div>
      <label className="tm-f">Fallback model<select value={v.fallback} onChange={(e) => set({ fallback: e.target.value })}><option value="">None: wait for credit</option>{ALL_MODELS.filter((m) => m !== v.agent + "/" + v.model).map((m) => <option key={m}>{m}</option>)}</select><small>Used when {v.agent}/{v.model} is out of credit or rate-limited; the member restarts on it.</small></label>
      <CapField cap="skills" v={v} set={set} />
      <CapField cap="mcp" v={v} set={set} />
      {panel.kind !== "lead" && <UiField v={v} set={set} />}
      {panel.kind === "role" && <div className="tm-f">Folders<div className="wf-tags">{v.folders.map((f: string) => <span key={f} className="tm-folder">{f}<button onClick={() => set({ folders: v.folders.filter((x: string) => x !== f) })}>✕</button></span>)}<input className="tm-fin" value={folder} placeholder="src/ui/ then Enter" onChange={(e) => setFolder(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && folder.trim()) { set({ folders: [...v.folders, folder.trim()] }); setFolder(""); } }} /></div><small>Where this role may change files. Empty: the whole repository.</small></div>}
      {panel.kind === "lead" && <div className="tm-f"><span>Custom instructions<span className="tm-new">new</span></span><AiText kind="lead" rows={5} value={v.instr || ""} placeholder="How this lead should run requests, on top of the team goal. For example: always ask for a plan before dispatch; never merge." onChange={(x) => set({ instr: x })} label="Lead custom instructions" /><small>Added to the lead's standing instructions, after the team goal. Like a role's instructions, but for the orchestrator.</small></div>}
      {panel.kind === "role" && <StartField v={v} set={set} others={others.filter((o) => o && o !== v.name)} />}
      {panel.kind === "role" && <div className="tm-f">Instructions<AiText kind="role" rows={4} value={v.instr} placeholder="What this role does, on top of the team goal." onChange={(x) => set({ instr: x })} label="Role instructions" /></div>}
      {panel.kind === "cand" && <div className="tm-f">When to add it<AiText kind="cand" rows={4} value={v.notes} placeholder="When should the lead add this member?" onChange={(x) => set({ notes: x })} label="When to add it" /></div>}
</>;
}
function RolePanel({ panel, others = [], onCancel, onApply, onDup, onRemove }: { panel: NonNullable<PanelT>; others?: string[]; onCancel(): void; onApply(v: any): void; onDup(): void; onRemove(): void }) {
  const [v, setV] = useState<any>(panel.d);
  const set = (p: any) => setV((o: any) => ({ ...o, ...p }));
  const kindL = panel.kind === "lead" ? "Lead" : panel.kind === "role" ? "Fixed role" : "Candidate";
  const changed = JSON.stringify(v) !== JSON.stringify(panel.d);
  return <aside className="tm-panel" role="dialog" aria-label={kindL + " details"}>
    <div className="wf-m-head"><Avatar agent={v.agent} /><span><span className="wf-cap">{kindL}</span><b>{panel.kind === "lead" ? "lead" : v.name || "(no name)"}</b></span><span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close" onClick={onCancel}>✕</button></div>
    <div className="tm-pbody"><PanelFields kind={panel.kind} v={v} set={set} others={others} /></div>
    <div className="wf-m-foot">{panel.kind !== "lead" && <><button className="wf-btn" onClick={onDup}>Duplicate</button><button className="wf-del" onClick={onRemove}>Remove</button></>}<span style={{ flex: 1 }} /><button className="wf-btn" onClick={onCancel}>Cancel</button><button className="wf-btn primary" disabled={!changed} onClick={() => onApply(v)}>Apply</button></div>
  </aside>;
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange(v: T): void }) {
  return <div className="wf-seg">{options.map(([v, l]) => <button key={v} className={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}</div>;
}
function Stepper({ value, step, min, max, fmt, onChange }: { value: number; step: number; min: number; max: number; fmt(v: number): string; onChange(v: number): void }) {
  return <span className="wf-step"><button onClick={() => onChange(Math.max(min, +(value - step).toFixed(2)))}>−</button><b>{fmt(value)}</b><button onClick={() => onChange(Math.min(max, +(value + step).toFixed(2)))}>+</button></span>;
}


// ----- Commands: the factory's own list (Settings › Commands). Command blocks, role start conditions and stage exit checks pick from it.
type CmdT = { id: string; name: string; kind: "terminal" | "agent"; cmd: string; agent: string; prompt: string; scope: string; judge: "exit" | "exit+model" | "model"; timeout: number; resultFile: boolean; onFail: "stop" | "warn"; last?: { ok: boolean | null; text: string; at: string } };
const cmdSeed = (id: string, name: string, cmd: string, scope: string, judge: CmdT["judge"], timeout: number, o: Partial<CmdT> = {}): CmdT => ({ id, name, kind: "terminal", cmd, agent: "claude", prompt: "", scope, judge, timeout, resultFile: false, onFail: "stop", ...o });
const Cmds = { list: [
  cmdSeed("unit", "unit tests", "npm test -- --changed", "Factory", "exit", 10, { last: { ok: true, text: "passed · exit 0 · 1m 12s", at: "4 min ago" } }),
  cmdSeed("build", "build and typecheck", "npm run build && npm run typecheck", "Development", "exit", 10, { last: { ok: true, text: "passed · exit 0 · 48s", at: "6 min ago" } }),
  cmdSeed("e2e", "e2e suite", "node scripts/e2e.mjs --ci --report .agents/runs/$RUN/result.json", "Factory", "exit+model", 30, { resultFile: true, last: { ok: false, text: "failed · exit 1 · 3 of 41 specs", at: "9 min ago" } }),
  cmdSeed("links", "link check", "npx lychee docs/ --no-progress", "Docs", "model", 5, { onFail: "warn", last: { ok: null, text: "timed out · Jev: pass · 0.88", at: "20 min ago" } }),
  cmdSeed("release", "release script", "./scripts/release.sh --notes CHANGELOG.md", "Development", "exit", 20, { resultFile: true }),
  cmdSeed("secrev", "security review", "", "Factory", "model", 15, { kind: "agent", prompt: "Review the diff on this branch for security problems: injection, secrets in code, unsafe shell calls, missing auth checks. Answer PASS or FAIL, then list each problem with file and line." }),
] as CmdT[] };
const C_CMD = "#fb923c";
const cmdById = (id: string) => Cmds.list.find((c) => c.id === id);
const runsAs = (c: CmdT) => c.cmd.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join("; ") + "; exit $?";
const JUDGE: Record<CmdT["judge"], string> = { exit: "Exit code", "exit+model": "Exit code, then Jev", model: "Jev reads the output" };
const term = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></svg>;
function goToCommands() {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === "Settings");
  if (!tab) return false;
  tab.click();
  setTimeout(() => { const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent?.trim() === "Commands"); b?.click(); }, 60);
  return true;
}
function ResultChip({ last }: { last?: CmdT["last"] }) {
  if (!last) return <span className="cmd-res none">not run yet</span>;
  return <span className={"cmd-res " + (last.ok === true ? "ok" : last.ok === false ? "bad" : "mid")} title={last.at}>{last.ok === true ? "✓" : last.ok === false ? "✕" : "?"} {last.text}</span>;
}
/** A picker of the factory's commands, with a one-off option and a way to the list. */
function CmdPick({ value, oneOff, onChange, onOneOff }: { value: string; oneOff?: string; onChange(id: string): void; onOneOff?(t: string): void }) {
  useShared();
  const c = cmdById(value);
  return <div className="cmd-pick">
    <select value={value || (onOneOff ? "__oneoff" : "")} onChange={(e) => { const v = e.target.value; if (v === "__new") { if (!goToCommands()) alert("Opens Settings › Commands on the factory board."); return; } onChange(v === "__oneoff" ? "" : v); }} aria-label="Command">
      {!onOneOff && !value && <option value="">Pick a command…</option>}
      {Cmds.list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.kind === "agent" ? " · agent" : ""} · {x.scope}</option>)}
      {onOneOff && <option value="__oneoff">One-off command (typed here)</option>}
      <option value="__new">+ New command in Settings…</option>
    </select>
    {c ? <small className="wf-mono cmd-line">{c.kind === "agent" ? "Asks " + (AGL[c.agent] || c.agent) + ": " + c.prompt.slice(0, 70) + "…" : c.cmd}</small> : onOneOff ? <input className="wf-mono" value={oneOff || ""} placeholder="./scripts/check.sh" onChange={(e) => onOneOff(e.target.value)} /> : null}
    {c && <small>{JUDGE[c.judge]} · timeout {c.timeout} min{c.resultFile ? " · reads its result file" : ""} · <button className="st-link" onClick={() => { if (!goToCommands()) alert("Opens Settings › Commands on the factory board."); }}>Manage in Settings →</button></small>}
  </div>;
}
function Inspector({ node, update, remove, dup, close, ro, edit, openTeam }: { node: Node<AnyData>; update(d: Partial<AnyData>): void; remove(): void; dup(): void; close(): void; ro: boolean; edit(): void; openTeam(): void }) {
  const d = node.data;
  const [picking, setPicking] = useState(false);
  return <aside className="wf-insp">
    <div className="wf-insp-head"><span className="wf-cap">{d.kind === "team" ? "Team stage" : d.kind === "decision" ? "Decision" : d.kind === "gate" ? "Approval" : d.kind === "command" ? "Command" : d.kind === "start" ? "Intake" : "End"}</span><button className="wf-x" onClick={close}>✕</button></div>
    <fieldset className="wf-fs" disabled={ro}>
    {d.kind === "team" && <>
      <label>Stage name<input value={d.stage} onChange={(e) => update({ stage: e.target.value })} /></label>
      <label>Team<select value={d.team} onChange={(e) => update({ team: e.target.value })}>{Object.keys(Shared.teams).map((t) => <option key={t}>{t}</option>)}</select><small>{leadOf(d.team)}</small></label>
      <button className="wf-btn" onClick={openTeam}>See this team…</button>
      <div className="wf-field"><span>Stage skills <small>· on top of each role's own</small></span><div className="wf-tags">{d.skills.map((s) => <span key={s} className="wf-tag">{s}<button onClick={() => update({ skills: d.skills.filter((x) => x !== s) })}>✕</button></span>)}<button className="wf-add" onClick={() => setPicking(!picking)}>+ skill</button></div>
        {picking && <div className="wf-tags wf-pick">{SKILLS.filter((s) => !d.skills.includes(s)).map((s) => <button key={s} onClick={() => { update({ skills: [...d.skills, s] }); setPicking(false); }}>{s}</button>)}</div>}</div>
      <div className="wf-field"><span>Exit check by</span><Seg value={d.exitBy} options={[["code", "Code checks"], ["jev", "Code, then Jev"], ["cmd", "Command"], ["lead", "Team lead"]]} onChange={(v) => update({ exitBy: v, ...(v === "cmd" && !d.exitCmd ? { exitCmd: "unit" } : {}) })} /></div>
      {d.exitBy === "cmd" && <div className="wf-field"><span>Done when this passes</span><CmdPick value={d.exitCmd || ""} onChange={(v) => update({ exitCmd: v })} /></div>}
      <div className="wf-row"><span>Retry cap<small>Rounds before it escalates</small></span><Stepper value={d.retry} step={1} min={0} max={5} fmt={(v) => String(v)} onChange={(v) => update({ retry: v })} /></div>
    </>}
    {d.kind === "decision" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <label>Question<input value={d.question} onChange={(e) => update({ question: e.target.value })} /><small>What the Conductor asks each time an item arrives</small></label>
      <div className="wf-field"><span>Decided by</span><Seg value={d.by} options={[["jev", "Jev"], ["rules", "Rules, then Jev"], ["lead", "Team lead"]]} onChange={(v) => update({ by: v })} /></div>
      <div className="wf-row"><span>Sure at<small>Below this, the item waits for you</small></span><Stepper value={d.sure} step={0.05} min={0.5} max={0.99} fmt={(v) => v.toFixed(2)} onChange={(v) => update({ sure: v })} /></div>
      <div className="wf-two"><label>Right branch<input value={d.yes} onChange={(e) => update({ yes: e.target.value })} /></label><label>Bottom branch<input value={d.no} onChange={(e) => update({ no: e.target.value })} /></label></div>
      <small className="wf-note">Drag from the green or amber dot to the block each answer leads to. A branch can point back to an earlier stage.</small>
    </>}
    {d.kind === "command" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <div className="wf-field"><span>What it does</span><Seg value={d.mode} options={[["run", "Run it, then go on"], ["check", "Check: yes or no"]]} onChange={(v) => update({ mode: v })} /></div>
      <div className="wf-field"><span>Command</span><CmdPick value={d.cmd} oneOff={d.oneOff} onChange={(v) => update({ cmd: v })} onOneOff={(t) => update({ oneOff: t })} /></div>
      {(() => { const c = cmdById(d.cmd); return c && c.kind === "terminal" ? <small className="wf-note">Runs in the item's worktree as <code>{runsAs(c)}</code>; the terminal's exit code is the result.</small> : c ? <small className="wf-note">An agent answers the prompt; Jev reads the answer.</small> : null; })()}
      {d.mode === "check" ? <>
        {(cmdById(d.cmd)?.judge || "exit") !== "exit" && <div className="wf-row"><span>Sure at<small>An unclear result below this goes to you</small></span><Stepper value={d.sure} step={0.05} min={0.5} max={0.99} fmt={(v) => v.toFixed(2)} onChange={(v) => update({ sure: v })} /></div>}
        <div className="wf-two"><label>Right branch<input value={d.yes} onChange={(e) => update({ yes: e.target.value })} /></label><label>Bottom branch<input value={d.no} onChange={(e) => update({ no: e.target.value })} /></label></div>
        <div className="wf-row"><span>Loop cap<small>Times a "no" can send it back before it comes to you</small></span><Stepper value={d.retry} step={1} min={0} max={5} fmt={(v) => String(v)} onChange={(v) => update({ retry: v })} /></div>
        <small className="wf-note">Drag from the green dot (yes) and the amber dot (no). A "no" can point back to an earlier stage; the output goes with it as the reason.</small>
      </> : <div className="wf-field"><span>If it fails</span><Seg value={d.onFail} options={[["stop", "Stop and tell me"], ["warn", "Warn and go on"]]} onChange={(v) => update({ onFail: v })} /></div>}
      {cmdById(d.cmd) && <div className="wf-items"><span className="wf-cap">Last run</span><ResultChip last={cmdById(d.cmd)!.last} /></div>}
    </>}
    {d.kind === "gate" && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <label>Who approves<select value={d.who} onChange={(e) => update({ who: e.target.value })}><option>You</option><option>Team lead</option></select></label>
      <label>Escalate after<select value={d.timeout} onChange={(e) => update({ timeout: e.target.value })}><option>4 h</option><option>1 day</option><option>3 days</option></select></label>
    </>}
    {(d.kind === "start" || d.kind === "end") && <>
      <label>Name<input value={d.title} onChange={(e) => update({ title: e.target.value })} /></label>
      <label>Detail<input value={d.sub} onChange={(e) => update({ sub: e.target.value })} /></label>
    </>}
    {d.live?.items ? <div className="wf-items"><span className="wf-cap">Items here now</span><div className="wf-item">{d.kind === "gate" ? "Start team runs from an approved plan" : d.live.state === "escalated" ? "#46 Reviewer effort not passed to the OMP agent" : "Rebrand Ensemble to Conductor"}<small>{stateWord[d.live.state || "idle"]}</small></div></div> : null}
    </fieldset>
    <span style={{ flex: 1 }} />
    {ro ? <button className="wf-btn" onClick={edit}>✎ Edit flow to change this</button>
      : d.kind !== "start" && <div className="wf-acts"><button className="wf-btn" onClick={dup}>Duplicate</button><button className="wf-del" onClick={remove}>Remove block</button></div>}
  </aside>;
}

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
  useShared();
  const rf = useReactFlow();
  const editing = mode === "edit";
  ShowLive.current = live && !editing;
  StageRef.current = useMemo(() => stageNumbers(nodes, edges), [nodes, edges]);
  const wrap = useRef<HTMLDivElement>(null);
  const inited = useNodesInitialized();
  const fit = useCallback(() => rf.fitView({ padding: "36px" as any, maxZoom: 1 }), [rf]);
  useEffect(() => { if (inited) fit(); }, [inited, ws, fit]);
  useEffect(() => { const el = wrap.current; if (!el) return; let t = 0; const ro = new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(fit, 120); }); ro.observe(el); return () => ro.disconnect(); }, [fit]);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const cur = wsList.find((w) => w.id === ws)!;

  const load = (id: string, from: Record<string, Flow>) => { setWs(id); setNodes(from[id].nodes); setEdges(from[id].edges); setSel(null); setTimeout(fit, 80); };
  const switchWs = (id: string) => { if (!editing && id !== ws) load(id, store); };
  const startEdit = () => { setMode("edit"); setDirty(false); };
  const discard = () => { setNodes(store[ws].nodes); setEdges(store[ws].edges); setDirty(false); setMode("view"); setSel(null); };
  const save = () => { if (dirty) { setStore((s) => ({ ...s, [ws]: { nodes, edges } })); flash("Saved to .agents/workstreams/" + ws + ".flow.json · " + nodes.length + " blocks, " + edges.length + " links"); } setDirty(false); setMode("view"); setSel(null); };
  const fresh = (name: string, tone: string, flow: Flow) => { const id = "ws-" + seq++; const next = { ...store, [id]: flow }; setStore(next); setWsList((l) => [...l, { id, name, tone }]); load(id, next); setMode("edit"); setDirty(true); };
  const clone = () => { const copy: Flow = JSON.parse(JSON.stringify({ nodes, edges })); copy.nodes.forEach((n) => { delete (n.data as AnyData).live; }); fresh(cur.name + " copy", cur.tone, copy); flash("Cloned " + cur.name + " · rename it, change it, then save"); };
  const newWs = () => fresh("New workstream", C.primary, { nodes: [endn("in", "start", 0, 92, "Intake", "pick a source"), endn("done", "end", 520, 92, "Done", "where items leave")], edges: [] });
  const rename = (name: string) => { setWsList((l) => l.map((w) => (w.id === ws ? { ...w, name } : w))); setDirty(true); };

  const onConnect = useCallback((c: Connection) => { setDirty(true); const tone = c.sourceHandle === "yes" ? C.ok : c.sourceHandle === "no" ? C.gate : "#7b8491"; setEdges((es) => addEdge({ ...c, type: c.targetHandle === "back" || c.sourceHandle === "no" ? "smoothstep" : undefined, markerEnd: { type: MarkerType.ArrowClosed, color: tone }, style: { stroke: tone, strokeWidth: 1.6, ...(c.sourceHandle === "no" ? { strokeDasharray: "5 4" } : {}) } }, es)); }, [setEdges]);
  const add = (kind: AnyData["kind"], at?: { x: number; y: number }) => { const r = wrap.current?.getBoundingClientRect(); const c = at || rf.screenToFlowPosition({ x: r ? r.left + r.width / 2 - 90 : 400, y: r ? r.top + r.height / 2 - 60 : 300 }); const n = newNode(kind, c); setNodes((ns) => [...ns, n]); setSel(n.id); setDirty(true); };
  const onDrop = (e: React.DragEvent) => { e.preventDefault(); if (!editing) return; const kind = e.dataTransfer.getData("application/wf") as AnyData["kind"]; if (kind) add(kind, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })); };
  const selNode = nodes.find((n) => n.id === sel) || null;
  const update = (d: Partial<AnyData>) => { setDirty(true); setNodes((ns) => ns.map((n) => (n.id === sel ? { ...n, data: { ...n.data, ...d } as AnyData } : n))); };
  const remove = () => { setDirty(true); setNodes((ns) => ns.filter((n) => n.id !== sel)); setEdges((es) => es.filter((e) => e.source !== sel && e.target !== sel)); setSel(null); };
  const dup = () => { if (!selNode) return; const n: Node<AnyData> = { ...JSON.parse(JSON.stringify(selNode)), id: selNode.type + "-" + seq++, position: { x: selNode.position.x + 40, y: selNode.position.y + 40 }, selected: false }; delete (n.data as AnyData).live; setNodes((ns) => [...ns, n]); setSel(n.id); setDirty(true); };
  const busy = new Set(nodes.filter((n) => (n.data as AnyData).live?.items).map((n) => n.id));
  const shownEdges = useMemo(() => edges.map((e) => ({ ...e, animated: !editing && live && (busy.has(e.target) || !!e.animated), labelStyle: { fill: C.text, fontSize: 11, fontWeight: 650 }, labelBgStyle: { fill: C.bg }, labelBgPadding: [4, 2] as [number, number] })), [edges, live, editing, nodes]);
  const active = nodes.filter((n) => busy.has(n.id));
  useEffect(() => { const u: Record<string, string[]> = {}; for (const w of wsList) { const ns = w.id === ws ? nodes : store[w.id]?.nodes || []; ns.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team") (u[d.team] ||= []).push(w.name + " › " + (w.id === ws ? "Stage " + (StageRef.current[n.id] || "?") + " " : "") + d.stage); }); } if (JSON.stringify(u) !== JSON.stringify(Shared.usage)) { Shared.usage = u; bump(); } }, [nodes, store, wsList, ws]);
  const usedBy = (t: string) => { const out: string[] = []; for (const w of wsList) { const ns = w.id === ws ? nodes : store[w.id]?.nodes || []; ns.forEach((n) => { const d = n.data as AnyData; if (d.kind === "team" && d.team === t) out.push(w.name + " › " + d.stage); }); } return out; };
  const openTeamOf = (id: string) => { const n = nodes.find((x) => x.id === id); const d = n?.data as AnyData | undefined; if (d?.kind === "team") setTeamOpen(id); };
  const teamNode = teamOpen ? (nodes.find((n) => n.id === teamOpen)?.data as TeamData | undefined) : undefined;
  const nameOf = (d: AnyData) => (d.kind === "team" ? d.stage : d.title);
  const focus = (id: string) => { setSel(id); rf.fitView({ nodes: [{ id }], padding: 1.2, maxZoom: 1, duration: 300 }); };

  return <div className={"wf-app wf-" + mode}>
    <header className="wf-top">
      {editing ? <div className="wf-editing"><span className="wf-chip">✎ Editing</span><i style={{ background: cur.tone }} /><input className="wf-name" value={cur.name} onChange={(e) => rename(e.target.value)} aria-label="Workstream name" /></div>
        : <div className="wf-ws">{wsList.map((w) => <button key={w.id} className={w.id === ws ? "on" : ""} onClick={() => switchWs(w.id)}><i style={{ background: w.tone }} />{w.name}</button>)}<button className="wf-new" onClick={newWs}>+ New workstream</button></div>}
      <span style={{ flex: 1 }} />
      {editing ? <>
        <span className="wf-dirty">{dirty ? "● Unsaved changes" : "No changes yet"}</span>
        <button className="wf-btn" onClick={fit}>Fit</button>
        <button className="wf-btn" onClick={clone}>Clone</button>
        <button className="wf-btn" onClick={discard}>Discard</button>
        <button className="wf-btn primary" onClick={save}>{dirty ? "Save workstream" : "Done"}</button>
      </> : <>
        <label className="wf-toggle"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Show runs</label>
        <button className="wf-btn" onClick={fit}>Fit</button>
        <button className="wf-btn primary" onClick={startEdit}>✎ Edit flow</button>
      </>}
    </header>
    <div className="wf-body">
      {editing ? <nav className="wf-pal">
        <span className="wf-cap">Blocks</span>
        {PALETTE.map((p) => <button key={p.kind} draggable onDragStart={(e) => e.dataTransfer.setData("application/wf", p.kind)} onClick={() => add(p.kind)} className="wf-pal-item"><i className={p.kind === "decision" || p.kind === "gate" ? "dia" : p.kind === "command" ? "cmdi" : ""} style={{ background: p.tone }} /><span><b>{p.label}</b><small>{p.hint}</small></span></button>)}
        <small className="wf-note">Drag a block onto the canvas, or tap to add it. Drag from a dot to link blocks. A diamond's green dot is yes and its amber dot is no; a no branch can point back to an earlier stage. Select a link and press Delete to remove it.</small>
        <span style={{ flex: 1 }} />
        <div className="wf-legend"><span className="wf-cap">{cur.name}</span><span>{plural(nodes.filter((n) => n.type === "team").length, "stage")} · {plural(nodes.filter((n) => n.type === "decision").length, "decision")}{nodes.some((n) => n.type === "command") ? " · " + plural(nodes.filter((n) => n.type === "command").length, "command") : ""} · {plural(nodes.filter((n) => n.type === "gate").length, "gate")}</span></div>
      </nav> : <nav className="wf-pal">
        <span className="wf-cap">Running now</span>
        {active.length && live ? active.map((n) => { const d = n.data as AnyData; const t = stateTone[d.live!.state || "idle"]; return <button key={n.id} className={"wf-run" + (sel === n.id ? " on" : "")} onClick={() => focus(n.id)}><i style={{ background: t, boxShadow: "0 0 8px " + t }} /><span><b><span className="wf-stchip">Stage {StageRef.current[n.id]}</span> {nameOf(d)}</b><small>{plural(d.live!.items || 0, "item")} · {stateWord[d.live!.state || "idle"]}</small></span></button>; })
          : <small className="wf-note">{live ? "Nothing running in " + cur.name + "." : "Run state is hidden."}</small>}
        <span className="wf-cap" style={{ marginTop: 10 }}>Glow</span>
        {(["working", "waiting", "needs", "escalated"] as const).map((s) => <span key={s} className="wf-key"><i style={{ background: stateTone[s] }} />{stateWord[s]}</span>)}
        <span style={{ flex: 1 }} />
        <div className="wf-legend"><span className="wf-cap">{cur.name} now</span><span>{plural(nodes.filter((n) => n.type === "team").length, "stage")} · {plural(nodes.filter((n) => n.type === "decision").length, "decision")}{nodes.some((n) => n.type === "command") ? " · " + plural(nodes.filter((n) => n.type === "command").length, "command") : ""} · {plural(nodes.filter((n) => n.type === "gate").length, "gate")}</span><span>{plural(nodes.reduce((a, n) => a + ((n.data as AnyData).live?.items || 0), 0), "item")} in flight</span></div>
      </nav>}
      <div className="wf-canvas" ref={wrap} onDragOver={(e) => { if (editing) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }} onDrop={onDrop}>
        <ReactFlow colorMode="dark" nodes={nodes} edges={shownEdges} nodeTypes={nodeTypes} connectionMode={ConnectionMode.Loose}
          nodesDraggable={editing} nodesConnectable={editing} edgesFocusable={editing} edgesReconnectable={editing}
          onNodesChange={(c: any) => { if (editing && (c.changeTypes?.position || c.changeTypes?.remove)) setDirty(true); onNodesChange(c); }}
          onEdgesChange={(c: any) => { if (editing && c.changeTypes?.remove) setDirty(true); onEdgesChange(c); }} onConnect={onConnect}
          onNodeClick={(_, n) => { if (!editing && n.type === "team") { setSel(null); setTeamOpen(n.id); } else setSel(n.id); }} onNodeDoubleClick={(_, n) => { if (n.type === "team") setTeamOpen(n.id); }} onPaneClick={() => setSel(null)} defaultViewport={{ x: 24, y: 40, zoom: 0.82 }} minZoom={0.3} maxZoom={1.6} proOptions={{ hideAttribution: true }} deleteKeyCode={editing ? ["Delete", "Backspace"] : null}>
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color={editing ? "#3a414c" : "#22272f"} />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable nodeColor={(n) => (n.type === "decision" ? C.jev : n.type === "gate" ? C.gate : n.type === "command" ? "#fb923c" : n.type === "team" ? C.dev : C.muted)} maskColor="rgba(15,17,21,0.7)" style={{ background: C.card, width: 150, height: 96 }} />
        </ReactFlow>
        {toast && <div className="wf-toast">{toast}</div>}
      </div>
      {selNode && <Inspector key={selNode.id + mode} node={selNode} ro={!editing} edit={startEdit} update={update} remove={remove} dup={dup} close={() => setSel(null)} openTeam={() => selNode && openTeamOf(selNode.id)} />}
      {teamNode && <TeamSummary key={teamOpen!} name={teamNode.team} def={Shared.teams[teamNode.team]} usedBy={usedBy(teamNode.team)} live={teamNode.live} onClose={() => setTeamOpen(null)} onMissing={() => flash("Open the Teams tab to edit " + teamNode.team)} />}
    </div>
  </div>;
}


const SCOPES = ["Factory", "Development", "Support", "Docs"];
function cmdUses(id: string): string[] {
  const out: string[] = [];
  for (const [ws, f] of Object.entries(FLOWS)) for (const n of f.nodes) { const d = n.data as any; if ((d.kind === "command" && d.cmd === id) || (d.kind === "team" && d.exitBy === "cmd" && d.exitCmd === id)) out.push((WS.find((w) => w.id === ws)?.name || ws) + " › " + (d.title || d.stage)); }
  for (const [tn, t] of Object.entries(Shared.teams)) for (const r of t.roles) { const s: any = (r as any).start; if (s?.kind === "cond" && s.check === "command" && s.cmdId === id) out.push(tn + " › " + r.name + " starts"); }
  return out;
}
/** Settings › Commands: the factory's own list. Mounted into <div data-commands-root> on the board. */
function CommandsApp() {
  useShared();
  const [open, setOpen] = useState<string | null>(null);
  const [d, setD] = useState<CmdT | null>(null);
  const [toast, setToast] = useState("");
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const pick = (c: CmdT) => { setOpen(c.id); setD(JSON.parse(JSON.stringify(c))); };
  const add = () => { const c = cmdSeed("cmd-" + Date.now().toString(36), "new command", "", "Factory", "exit", 10); Cmds.list = [...Cmds.list, c]; bump(); pick(c); };
  const save = () => { if (!d) return; Cmds.list = Cmds.list.map((x) => (x.id === d.id ? d : x)); bump(); flash("Saved " + d.name + " in .agents/factory.json"); };
  const del = () => { if (!d) return; Cmds.list = Cmds.list.filter((x) => x.id !== d.id); bump(); setOpen(null); setD(null); flash("Removed " + d.name); };
  const set = (p: Partial<CmdT>) => setD((o) => (o ? { ...o, ...p } : o));
  const flat = d && d.kind === "terminal" ? runsAs(d) : "";
  const len = d ? (d.kind === "terminal" ? d.cmd.length : d.prompt.length) : 0;
  const max = d?.kind === "terminal" ? 4000 : 256000;
  const uses = d ? cmdUses(d.id) : [];
  return <div className="cmd-app">
    <header className="cmd-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22", width: 30, height: 30 }}>{term}</span><span className="tm-head-t"><b>Commands</b><small>Scripts and checks the factory runs: as a command block in a workstream, as a role's start condition, or as a stage's exit check. Each one runs in a real Orca terminal in the item's worktree; the exit code is the result.</small></span><span style={{ flex: 1 }} /><button className="wf-btn" onClick={add}>+ New command</button></header>
    <div className="cmd-orca"><span>{term}</span><span><b>Import from Orca quick commands</b><small>Not available yet: Orca does not let plugins list or run quick commands. Once Orca adds those two calls, your quick commands show here too, kept in sync.</small></span><button className="wf-btn" disabled>Import…</button></div>
    <div className="cmd-main">
      <div className="cmd-list" role="list">{Cmds.list.map((c) => { const u = cmdUses(c.id); return <button key={c.id} role="listitem" className={"cmd-row" + (open === c.id ? " on" : "")} onClick={() => pick(c)}>
        <span className="cmd-row-top"><b>{c.name}</b><span className="cmd-kind">{c.kind === "agent" ? "Ask an agent" : "Terminal"}</span><span className="tm-pill">{c.scope}</span><span style={{ flex: 1 }} /><ResultChip last={c.last} /></span>
        <span className="wf-mono cmd-line">{c.kind === "agent" ? (AGL[c.agent] || c.agent) + ": " + c.prompt.slice(0, 90) + "…" : c.cmd}</span>
        <span className="cmd-row-sub">{JUDGE[c.judge]} · {c.timeout} min{c.resultFile ? " · result file" : ""} · {u.length ? "used by " + u.length : "not used yet"}</span>
      </button>; })}</div>
      {d && <aside className="cmd-ed" aria-label="Command">
        <div className="wf-m-head"><span className="wf-icon" style={{ color: C_CMD, background: C_CMD + "22" }}>{term}</span><span><span className="wf-cap">Command</span><b>{d.name || "(no name)"}</b></span><span style={{ flex: 1 }} /><button className="wf-x" aria-label="Close" onClick={() => { setOpen(null); setD(null); }}>✕</button></div>
        <div className="cmd-ed-body">
        <label className="tm-f">Name<input value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <div className="tm-f">Kind<Seg value={d.kind} options={[["terminal", "Terminal command"], ["agent", "Ask an agent"]]} onChange={(v) => set({ kind: v, judge: v === "agent" ? "model" : d.judge })} /></div>
        {d.kind === "terminal" ? <label className="tm-f">Command<textarea className="wf-mono" rows={3} value={d.cmd} placeholder="./scripts/release-check.sh" onChange={(e) => set({ cmd: e.target.value })} />
          <small className={len > max ? "tm-err" : ""}>{len} / {max} characters · keep long logic in a script file in the repo and call it here</small>
          {/\n/.test(d.cmd.trim()) && <small className="cap-warn">⚠ Several lines: Orca joins them with "; ". Heredocs and multi-line if or for blocks break; move them into a script file.</small>}
          {d.cmd.trim() && <small>Runs as <code>{flat}</code> in a new terminal in the item's worktree, on the host that runs it (your login shell).</small>}</label>
          : <><label className="tm-f">Agent<select value={d.agent} onChange={(e) => set({ agent: e.target.value })}>{Object.keys(AGENT_MODELS).map((x) => <option key={x} value={x}>{AGL[x]}</option>)}</select></label>
          <label className="tm-f">Prompt<textarea rows={6} value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} /><small>{len} characters · up to 256 KB. Ask for a clear PASS or FAIL so Jev can read the answer.</small></label></>}
        <div className="tz-two"><label className="tm-f">Scope<select value={d.scope} onChange={(e) => set({ scope: e.target.value })}>{SCOPES.map((x) => <option key={x}>{x}</option>)}</select><small>{d.scope === "Factory" ? "Every workstream can use it." : "Only " + d.scope + " offers it."}</small></label>
          <div className="tm-f">Timeout<Stepper value={d.timeout} step={5} min={1} max={120} fmt={(v) => v + " min"} onChange={(v) => set({ timeout: v })} /><small>Past this the run stops and counts as unclear.</small></div></div>
        <div className="tm-f">Pass or fail by<Seg value={d.judge} options={(d.kind === "agent" ? [["model", "Jev reads the answer"]] : [["exit", "Exit code"], ["exit+model", "Exit code, then Jev"], ["model", "Jev reads the output"]]) as [CmdT["judge"], string][]} onChange={(v) => set({ judge: v })} />
          <small>{d.judge === "exit" ? "0 passes, anything else fails. No model call." : d.judge === "exit+model" ? "The exit code decides when it is clear; a timeout or flaky result goes to Jev with the output (decision point: Command check)." : "Jev reads the output and answers pass or fail with how sure it is (decision point: Command check)."}</small></div>
        {d.kind === "terminal" && <div className="tm-f"><span className="cap-h"><span>Script writes a result file</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={d.resultFile} aria-label="Script writes a result file" className={"cap-sw" + (d.resultFile ? " on" : "")} onClick={() => set({ resultFile: !d.resultFile })}><span /></button></span>
          <small>{d.resultFile ? "The factory reads .agents/runs/<run>/result.json ({ \"ok\": true, \"summary\": \"…\" }) instead of the terminal's exit code. Safer for long scripts: it still works if the terminal closes." : "Off: the terminal's exit code is the result."}</small></div>}
        <div className="tm-f">Used by{uses.length ? <div className="wf-tags">{uses.map((u) => <span key={u} className="tm-pill">{u}</span>)}</div> : <small>Nothing yet. Pick it in a command block, a stage's exit check or a role's start condition.</small>}</div>
        </div>
        <div className="tm-pfoot"><button className="wf-btn" onClick={() => flash("Running " + d.name + " in a new terminal in this checkout…")}>▷ Run now</button><button className="wf-del" disabled={!!uses.length} title={uses.length ? "In use" : ""} onClick={del}>Remove</button><span style={{ flex: 1 }} /><button className="wf-btn primary" disabled={len > max || !d.name.trim()} onClick={save}>Save</button></div>
      </aside>}
    </div>
    {toast && <div className="wf-toast">{toast}</div>}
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
const UiApp = { url: "http://localhost:5173", start: "", startOne: "npm run dev", wait: 60, shots: "steps" as "steps" | "fail" | "end", record: true, approvals: true, oneAtATime: true };
const uiTool = (id: string) => UiT.list.find((t) => t.id === id);
function uiUses(id: string): string[] {
  const out: string[] = [];
  for (const [tn, t] of Object.entries(Shared.teams)) for (const r of [...t.roles, ...t.cands] as any[]) if (r.ui?.on && r.ui.testers.includes(id)) out.push(tn + " › " + r.name);
  return out;
}
function goToSettings(section: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === "Settings");
  if (!tab) return false;
  tab.click();
  setTimeout(() => { const b = [...document.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent?.trim() === section); b?.click(); }, 60);
  return true;
}
function UiChip({ t, agent, onRemove }: { t: UiTool; agent?: string; onRemove?(): void }) {
  const ok = !agent || t.agents.includes(agent);
  const col = UIK[t.kind][2];
  return <span className={"ui-chip" + (ok ? "" : " bad")} style={ok ? { color: col, borderColor: col + "55", background: col + "14" } : undefined} title={UIK[t.kind][0] + " · " + t.what + (ok ? "" : " · not available for " + (AGL[agent || ""] || agent))}>{UIK[t.kind][1]} {t.name}{onRemove && <button aria-label={"Remove " + t.name} onClick={onRemove}>✕</button>}</span>;
}
/** The UI testing switch on a role or candidate. On adds the wizard's UI testing step, where its UI testers are picked. */
function UiField({ v, set }: { v: any; set(p: any): void }) {
  useShared();
  const ui = v.ui || { on: false, testers: [] };
  const suggest = /qa|test|check|e2e|\bui\b/i.test(v.name || "");
  const chosen = (ui.testers as string[]).map(uiTool).filter(Boolean) as UiTool[];
  return <div className="tm-f cap">
    <span className="cap-h"><span>UI testing<span className="tm-new">new</span></span><span style={{ flex: 1 }} />
      <button role="switch" aria-checked={ui.on} aria-label="UI testing" className={"cap-sw" + (ui.on ? " on" : "")} onClick={() => set({ ui: { on: !ui.on, testers: ui.testers || [] } })}><span /></button><small>{ui.on ? "On" : "Off"}</small></span>
    {!ui.on ? <small>{suggest ? <span className="ui-sugg">Suggested for {v.name}: turn on if this role opens and drives the app's UI.</span> : "Off: this role does not open or drive a UI."}</small>
      : <>{chosen.length ? <div className="wf-tags">{chosen.map((t) => <UiChip key={t.id} t={t} agent={v.agent} />)}</div> : null}
        <small className="ui-next">→ You pick {chosen.length ? "or change " : ""}its UI testers in the next step, <b>UI testing</b>: Orca built-ins, agent skills, MCP servers or commands.</small></>}
  </div>;
}
/** The UI tester picker for one role, on the wizard's UI testing step. */
function UiPicker({ v, set }: { v: any; set(p: any): void }) {
  useShared();
  const [pick, setPick] = useState(!(v.ui?.testers || []).length);
  const [msg, setMsg] = useState("");
  const ui = v.ui || { on: true, testers: [] };
  const setUi = (p: any) => set({ ui: { ...ui, ...p } });
  const chosen = (ui.testers as string[]).map(uiTool).filter(Boolean) as UiTool[];
  const away = chosen.filter((t) => t.missing.length);
  const link = (sec: string) => { if (!goToSettings(sec)) setMsg("Opens Settings › " + sec + " on the factory board."); };
  return <div className="ui-picker">
      <div className="wf-tags">{chosen.map((t) => <UiChip key={t.id} t={t} agent={v.agent} onRemove={() => setUi({ testers: ui.testers.filter((x: string) => x !== t.id) })} />)}{ui.testers.length < 3 && <button className={"wf-add" + (pick ? " on" : "")} onClick={() => setPick(!pick)}>+ UI tester</button>}</div>
      {pick && <div className="ui-pick">{UIKINDS.map((k) => { const ts = UiT.list.filter((t) => t.on && t.kind === k && !ui.testers.includes(t.id)); if (!ts.length) return null; return <div key={k} className="ui-pick-g"><span className="ui-pick-h" style={{ color: UIK[k][2] }}>{UIK[k][1]} {UIK[k][0]}</span>{ts.map((t) => { const ok = t.agents.includes(v.agent); return <button key={t.id} className={"ui-opt" + (ok ? "" : " off")} disabled={!ok} title={ok ? t.what : "Not available for " + AGL[v.agent]} onClick={() => { setUi({ testers: [...ui.testers, t.id] }); setPick(false); }}><b>{t.name}{t.id === "orca-browser" ? " · recommended" : ""}</b><small>{ok ? t.best : "not for " + AGL[v.agent]}{t.missing.length ? " · ⚠ not on " + t.missing.join(", ") : ""}</small></button>; })}</div>; })}<small>Up to 3. Only the UI testers offered in Settings › UI testing show here. A common pair: one to explore (Orca browser, a skill or an MCP server) and a command to confirm.</small></div>}
      {away.length ? <small className="cap-warn">⚠ {away.map((t) => t.name).join(", ")} {away.length > 1 ? "are" : "is"} not available on the Ubuntu server, so the lead starts this role on the Mac.</small> : null}
      {chosen.some((t) => t.id === "orca-computer") && <small>Orca computer use needs Accessibility and Screen Recording permission for Orca on the Mac (System Settings › Privacy and Security).</small>}
      {chosen.some((t) => t.kind === "skill" || t.kind === "mcp") && <small>Skills and MCP servers picked here are added to the role's own, even with its Skills or MCP switch off.</small>}
      <div className="st-dec"><span className="st-dec-ic">◆</span><span className="st-dec-main"><b>Decision point: UI check</b><small>{chosen.some((t) => t.kind === "command") ? "The command's exit code decides first. Otherwise " : ""}Jev reads the tester's report and screenshots and answers pass or fail. Decides when sure at 0.85 or more; below that, you decide on the approval card.</small></span><button className="st-link" onClick={() => link("Decisions")}>Settings › Decisions →</button></div>
      {msg && <small>{msg}</small>}
  </div>;
}
const uiMembers = (t: TeamT) => t.mode === "none" ? [] : ([...t.roles.map((r, i) => ({ r: r as any, kind: "role" as const, i })), ...t.cands.map((r, i) => ({ r: r as any, kind: "cand" as const, i }))]).filter((m) => m.r.ui?.on);
/** Settings › UI testing. Mounted into <div data-uitest-root> on the board. */
function UiTestApp() {
  useShared();
  const [adding, setAdding] = useState<UiKind | null>(null);
  const [toast, setToast] = useState("");
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const [, force] = useState(0);
  const upd = (f: () => void) => { f(); bump(); force((x) => x + 1); };
  const sources: Record<UiKind, string[]> = {
    orca: [],
    skill: [...Object.keys(SKINFO), "webapp-testing"].filter((s) => !UiT.list.some((t) => t.id === s)),
    mcp: Object.keys(MCPINFO).filter((s) => !UiT.list.some((t) => t.id === s)),
    command: Cmds.list.map((c) => c.id).filter((s) => !UiT.list.some((t) => t.id === s)),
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
        <div className="tm-f">Start it with<CmdPick value={UiApp.start} oneOff={UiApp.startOne} onChange={(id) => upd(() => { UiApp.start = id; })} onOneOff={(t) => upd(() => { UiApp.startOne = t; })} /><small>Runs in the item's worktree before the first UI test. Ready when the address answers, within {UiApp.wait} s.</small></div></div>
      <small className="wf-note">Desktop apps: leave the address empty and name the app in the role's instructions; Orca computer use or agent-desktop finds its window.</small>
    </section>
    <section className="ui-box"><h4>UI testers <span className="tm-ncount">{UiT.list.filter((t) => t.on).length} offered</span></h4>
      {UIKINDS.map((k) => <div key={k} className="ui-grp">
        <div className="ui-grp-h"><span style={{ color: UIK[k][2] }}>{UIK[k][1]}</span><b>{UIK[k][0]}</b><small>{k === "orca" ? "Come with Orca; always listed." : k === "skill" ? "From Settings › Skills: skills that teach the agent to drive a UI." : k === "mcp" ? "From orca mcp list: servers the agent calls step by step." : "From Settings › Commands: fixed test suites, pass or fail by exit code."}</small><span style={{ flex: 1 }} />{k !== "orca" && <button className={"wf-add" + (adding === k ? " on" : "")} onClick={() => setAdding(adding === k ? null : k)}>+ Mark {k === "skill" ? "a skill" : k === "mcp" ? "a server" : "a command"}</button>}</div>
        {adding === k && <div className="wf-tags tm-skpick">{sources[k].length ? sources[k].map((s) => <button key={s} className="wf-opt" onClick={() => addFrom(k, s)}>{k === "command" ? cmdById(s)?.name : s}</button>) : <small>Nothing else to mark.</small>}</div>}
        {UiT.list.filter((t) => t.kind === k).map((t) => { const u = uiUses(t.id); return <div key={t.id} className={"ui-row" + (t.on ? "" : " off")}>
          <span className="ui-row-main"><span className="ui-row-top"><b>{t.name}</b><span className="tm-pill">{t.best}</span>{t.missing.length ? <span className="ui-miss">not on {t.missing.join(", ")}</span> : null}</span>
            <small>{t.what}</small>
            <small className="ui-meta">{t.ref} · {t.agents.length === ALLAG.length ? "every agent" : t.agents.map((x) => AGL[x]).join(", ")} · {u.length ? "used by " + u.join(", ") : "not used yet"}{t.note ? " · " + t.note : ""}</small></span>
          <span className="ui-row-sw"><button role="switch" aria-checked={t.on} aria-label={"Offer " + t.name + " to roles"} className={"cap-sw" + (t.on ? " on" : "")} disabled={!!u.length && t.on} title={u.length && t.on ? "In use by " + u.join(", ") : ""} onClick={() => upd(() => { UiT.list = UiT.list.map((x) => (x.id === t.id ? { ...x, on: !x.on } : x)); })}><span /></button><small>{t.on ? "Offered" : "Hidden"}</small></span>
        </div>; })}
      </div>)}
    </section>
    <section className="ui-box"><h4>Evidence</h4>
      <div className="tm-f">Screenshots<Seg value={UiApp.shots} options={[["steps", "Every step"], ["fail", "Failures only"], ["end", "End of each test"]]} onChange={(x) => upd(() => { UiApp.shots = x; })} /><small>Saved with the run report under .agents/runs/&lt;run&gt;/ui/.</small></div>
      <div className="cap-h"><span>Short screen recording when a UI test fails</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.record} aria-label="Recording on failure" className={"cap-sw" + (UiApp.record ? " on" : "")} onClick={() => upd(() => { UiApp.record = !UiApp.record; })}><span /></button></div>
      <div className="cap-h"><span>Show screenshots on the approval card</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.approvals} aria-label="Screenshots on approvals" className={"cap-sw" + (UiApp.approvals ? " on" : "")} onClick={() => upd(() => { UiApp.approvals = !UiApp.approvals; })}><span /></button></div>
      <small className="wf-note">Jev reads the same screenshots for the UI check decision (Settings › Decisions).</small>
    </section>
    <section className="ui-box"><h4>Sharing the app</h4>
      <div className="cap-h"><span>One UI tester per app window at a time</span><span style={{ flex: 1 }} /><button role="switch" aria-checked={UiApp.oneAtATime} aria-label="One UI tester at a time" className={"cap-sw" + (UiApp.oneAtATime ? " on" : "")} onClick={() => upd(() => { UiApp.oneAtATime = !UiApp.oneAtATime; })}><span /></button></div>
      <small>{UiApp.oneAtATime ? "Two roles never click in the same window: the second waits for the first. The Orca browser gives each worktree its own tab, so roles in different worktrees still run side by side." : "Off: roles may drive the same window at once, and their clicks can collide."}</small>
    </section>
    </div>
    {toast && <div className="wf-toast">{toast}</div>}
  </div>;
}
// Seeded teams: their tester and QA roles start with UI testing on.
for (const t of Object.values(Shared.teams)) for (const r of t.roles as any[]) if (/tester|qa/i.test(r.name) && !r.ui) r.ui = { on: true, testers: ["orca-browser", "e2e"] };

// ----- Archive: ended runs, kept long term. Mounted into <div data-archive-root> (Archive tab) and <div data-archset-root> (Settings › Archive).
type Outcome = "done" | "partial" | "failed" | "cancelled";
type ArMember = { role: string; rt: string; state: "done" | "failed" | "retired"; result: string; cost: number; fb?: string };
type ArTask = { id: string; title: string; owner: string; state: "done" | "dropped" | "open"; result: string; rework?: number };
type ArDec = { kind: "gate" | "jev" | "cmd" | "ui"; text: string; who: string; res: "pass" | "fail" | "approved" | "sent back" | "unsure"; sure?: number; shots?: string[] };
type ArRun = { id: string; item: string; itemTitle: string; ws: string; stage: string; team: string; lead: string; mode: "Team" | "Delegation"; start: string; end: string; day: string; mins: number; rounds: string; outcome: Outcome; cost: number; tok: number; pr?: string; close: string; summary: string; acc: [string, boolean | null, string][]; members: ArMember[]; tasks: ArTask[]; decs: ArDec[]; files: [string, number, number][]; events: [string, string][] };
const OUT: Record<Outcome, [string, string]> = { done: ["Done", "#30a46c"], partial: ["Done, some dropped", "#f5a524"], failed: ["Failed", "#e5484d"], cancelled: ["Cancelled", "#7b8490"] };
const WSC: Record<string, string> = { Development: "#60a5fa", Support: "#f472b6", Docs: "#34d399" };
const m = (role: string, rt: string, result: string, cost: number, state: ArMember["state"] = "done", fb?: string): ArMember => ({ role, rt, state, result, cost, fb });
const tk = (id: string, title: string, owner: string, state: ArTask["state"], result: string, rework?: number): ArTask => ({ id, title, owner, state, result, rework });
const ARUNS: ArRun[] = [
  { id: "R8C21F0A", item: "#212", itemTitle: "Dark mode for the settings page", ws: "Development", stage: "QA", team: "qa-live", lead: "claude/opus-5.5", mode: "Team", start: "14:02", end: "15:10", day: "Dec 7", mins: 68, rounds: "2 of 2", outcome: "done", cost: 3.42, tok: 412, pr: "#219",
    close: "QA passed on the second round: the toggle label fix landed, e2e is green and the screenshots match the canvas.", summary: "The tester walked Settings › Appearance in the Orca browser and ran the e2e suite. Round 1 found the toggle label cut off at 1280 px; the team sent it back to Build, which fixed it in 12 minutes. Round 2 passed every acceptance check. You passed the UI check on the approval card.",
    acc: [["Switching the theme recolors the app without a reload", true, "e2e theme.spec · 6 screenshots"], ["The choice survives a reload and a new login", true, "e2e persist.spec"], ["No flash of the light theme on load", true, "recording, 12 s"], ["Text contrast meets WCAG AA in both themes", null, "Not checked: no contrast tool on the tester"]],
    members: [m("tester", "claude/sonnet-5.5", "Walked 9 screens in the Orca browser; one cut-off label in round 1, none in round 2.", 1.12), m("evidence", "claude/haiku-5.5", "Saved 14 screenshots and one recording to the run report.", 0.21, "done", "↺ moved from haiku-5.5 to sonnet-5.5 at 14:40 (usage limit)"), m("reviewer", "claude/opus-5.5", "Checked the evidence against the brief; flagged the contrast check as not done.", 1.31)],
    tasks: [tk("T1", "Run the e2e suite", "tester", "done", "41 of 41 passed (round 2)"), tk("T2", "Walk Settings › Appearance in light, dark and system", "tester", "done", "Label cut off at 1280 px in round 1; fixed", 1), tk("T3", "Record evidence for every check", "evidence", "done", "14 screenshots, 1 recording"), tk("T4", "Check contrast in both themes", "tester", "dropped", "No contrast tool available; left to the reviewer")],
    decs: [{ kind: "cmd", text: "e2e suite · round 1", who: "exit code", res: "pass" }, { kind: "ui", text: "UI check · round 1", who: "Jev", res: "unsure", sure: 0.71, shots: ["Settings opens", "Dark theme on", "Label cut off"] }, { kind: "gate", text: "UI check sent back to Build", who: "you", res: "sent back" }, { kind: "ui", text: "UI check · round 2", who: "Jev", res: "pass", sure: 0.93, shots: ["Settings opens", "Dark theme on", "Label fits"] }, { kind: "jev", text: "Stage exit: QA met its exit condition", who: "Jev", res: "pass", sure: 0.91 }],
    files: [["src/ui/settings/Appearance.tsx", 4, 2], ["tests/e2e/theme.spec.ts", 18, 0]],
    events: [["14:02", "Stage QA started with team qa-live"], ["14:05", "tester claimed T1, T2"], ["14:21", "e2e suite passed · 41 of 41"], ["14:30", "UI check: Jev unsure (0.71), sent to you"], ["14:34", "You sent it back to Build"], ["14:40", "evidence moved to sonnet-5.5 (haiku usage limit)"], ["14:52", "Build pushed the label fix"], ["15:06", "UI check passed (0.93)"], ["15:10", "Run closed by the lead"]] },
  { id: "R8C1D7B2", item: "#212", itemTitle: "Dark mode for the settings page", ws: "Development", stage: "Build", team: "plan-build", lead: "claude/opus-5.5", mode: "Team", start: "11:20", end: "13:55", day: "Dec 7", mins: 155, rounds: "1 of 2", outcome: "done", cost: 6.80, tok: 934, pr: "#219",
    close: "All 4 tasks done; PR #219 is open with checks green.", summary: "Two builders split API and UI work under file claims; the reviewer asked for one change to the preferences migration. Checks passed on the first push after review.",
    acc: [["A theme setting stored with the user's preferences", true, "T1 · migration reviewed"], ["A toggle in Settings › Appearance", true, "T2 · PR #219"], ["Every screen reads colors from CSS variables", true, "T3 · 38 files"], ["System follows prefers-color-scheme live", true, "T4 · unit test"]],
    members: [m("builder", "codex/gpt-5.5-codex", "API setting and migration (T1), system theme listener (T4).", 2.40), m("builder-2", "codex/gpt-5.5-codex", "Settings toggle (T2) and CSS variables across screens (T3).", 2.95), m("reviewer", "claude/fable-5.2", "One change asked on T1 (nulls read as light); approved after.", 1.45)],
    tasks: [tk("T1", "Theme setting in the preferences API", "builder", "done", "Merged into PR #219", 1), tk("T2", "Toggle in Settings › Appearance", "builder-2", "done", "Segmented control, optimistic update"), tk("T3", "Move colors to CSS variables", "builder-2", "done", "38 files"), tk("T4", "System theme follows the OS live", "builder", "done", "matchMedia listener + test")],
    decs: [{ kind: "cmd", text: "build and typecheck", who: "exit code", res: "pass" }, { kind: "jev", text: "Review verdict on T1 (advice)", who: "Jev", res: "sent back", sure: 0.82 }, { kind: "jev", text: "Stage exit: PR open, checks and review pass", who: "Jev", res: "pass", sure: 0.95 }],
    files: [["src/api/preferences.ts", 22, 3], ["src/db/migrations/0042_theme.sql", 9, 0], ["src/ui/settings/Appearance.tsx", 61, 4], ["src/ui/theme.css", 120, 88], ["… 35 more files", 214, 190]],
    events: [["11:20", "Stage Build started with team plan-build"], ["11:24", "builder claimed src/api/, builder-2 claimed src/ui/"], ["12:40", "reviewer sent T1 back: nulls must read as light"], ["13:10", "T1 fixed and approved"], ["13:50", "PR #219 opened · checks green"], ["13:55", "Run closed by the lead"]] },
  { id: "R8B9E410", item: "#212", itemTitle: "Dark mode for the settings page", ws: "Development", stage: "Planning", team: "plan-review", lead: "claude/opus-5.5", mode: "Team", start: "09:02", end: "10:48", day: "Dec 7", mins: 106, rounds: "1 of 1", outcome: "done", cost: 2.10, tok: 288,
    close: "Plan accepted by EGM review after 5 rounds; you approved it at the plan gate.", summary: "The planner drafted a 4-task plan; EGM review raised 9 findings, all settled by round 5. You approved the plan gate.",
    acc: [["A plan with tasks, tests and a way back", true, "docs/plans/dark-mode.md"]], members: [m("planner", "claude/opus-5.5", "Wrote docs/plans/dark-mode.md.", 1.30), m("reviewer", "claude/fable-5.2", "EGM review: 9 findings, all settled.", 0.80)],
    tasks: [tk("T1", "Draft the plan", "planner", "done", "4 tasks"), tk("T2", "EGM review loop", "reviewer", "done", "5 rounds")], decs: [{ kind: "gate", text: "Plan gate", who: "you", res: "approved" }], files: [["docs/plans/dark-mode.md", 140, 0]],
    events: [["09:02", "Stage Planning started"], ["10:30", "EGM review settled"], ["10:46", "You approved the plan gate"], ["10:48", "Run closed"]] },
  { id: "R8A4C9D1", item: "#46", itemTitle: "Reviewer effort not passed to the OMP agent", ws: "Support", stage: "Fix", team: "bug-fix", lead: "codex/gpt-5.5-codex", mode: "Team", start: "16:10", end: "16:58", day: "Dec 6", mins: 48, rounds: "1 of 2", outcome: "done", cost: 1.75, tok: 205, pr: "#47",
    close: "Fixed: the launch now passes --effort for OMP; a failing test came first and now passes.", summary: "The fixer wrote a failing test for the OMP launch arguments, then fixed the argument builder. The tester confirmed with the unit tests command.",
    acc: [["The reviewer's effort reaches the OMP launch", true, "unit test launch.omp"], ["No change for other agents", true, "unit tests · 212 passed"]],
    members: [m("fixer", "claude/opus-5.5", "Failing test, then the fix in the argument builder.", 1.10), m("reviewer", "claude/fable-5.2", "Approved.", 0.45), m("tester", "claude/sonnet-5.5", "unit tests passed.", 0.20)],
    tasks: [tk("T1", "Failing test for OMP effort", "fixer", "done", "tests/launch.test.ts"), tk("T2", "Pass effort to OMP", "fixer", "done", "src/shared/agents.ts")], decs: [{ kind: "cmd", text: "unit tests", who: "exit code", res: "pass" }, { kind: "jev", text: "Stage exit: PR open, checks pass", who: "Jev", res: "pass", sure: 0.94 }],
    files: [["src/shared/agents.ts", 6, 1], ["tests/launch.test.ts", 24, 0]], events: [["16:10", "Stage Fix started"], ["16:22", "Failing test pushed"], ["16:51", "PR #47 opened"], ["16:58", "Run closed"]] },
  { id: "R8A3B771", item: "#46", itemTitle: "Reviewer effort not passed to the OMP agent", ws: "Support", stage: "Triage", team: "bug-triage", lead: "claude/sonnet-5.5", mode: "Delegation", start: "15:40", end: "16:05", day: "Dec 6", mins: 25, rounds: "1 of 1", outcome: "done", cost: 0.42, tok: 61,
    close: "Cause found in the launch argument builder; small fix, goes to Fix.", summary: "The tracer followed the effort setting from the team file to the OMP launch and found it dropped for terminal launches.",
    acc: [["Cause and size found", true, "src/shared/agents.ts:127"]], members: [m("tracer", "claude/sonnet-5.5", "Traced effort to the launch builder.", 0.42)],
    tasks: [tk("D1", "Trace the effort setting", "tracer", "done", "Dropped for terminal launches")], decs: [{ kind: "jev", text: "Inbox routing: Support › Triage", who: "Jev", res: "pass", sure: 0.92 }], files: [], events: [["15:40", "Item routed to Support"], ["16:05", "Run closed"]] },
  { id: "R89F0C3E", item: "#205", itemTitle: "Export the run report as PDF", ws: "Development", stage: "Planning", team: "plan-review", lead: "claude/opus-5.5", mode: "Team", start: "10:00", end: "10:25", day: "Dec 5", mins: 25, rounds: "1 of 1", outcome: "cancelled", cost: 0.38, tok: 44,
    close: "Cancelled by you: the browser's print to PDF covers it.", summary: "You cancelled the run at the plan gate before review started.", acc: [["A plan with tasks and tests", null, "Not reached"]], members: [m("planner", "claude/opus-5.5", "Draft stopped.", 0.38, "retired")],
    tasks: [tk("T1", "Draft the plan", "planner", "dropped", "Cancelled")], decs: [{ kind: "gate", text: "Plan gate", who: "you", res: "sent back" }], files: [], events: [["10:00", "Stage Planning started"], ["10:25", "You cancelled the run"]] },
  { id: "R89C2A55", item: "#190", itemTitle: "Retry flaky e2e specs once", ws: "Support", stage: "Fix", team: "bug-fix", lead: "codex/gpt-5.5-codex", mode: "Team", start: "18:30", end: "19:42", day: "Dec 4", mins: 72, rounds: "2 of 2", outcome: "failed", cost: 2.95, tok: 377,
    close: "Stopped after 2 rounds: retries hide a real race in theme.spec; needs a decision.", summary: "Both rounds added a retry, and the reviewer rejected both because the spec fails for a real reason (a race on reload). Escalated to you; the item went back to Triage.",
    acc: [["Flaky specs pass on retry", false, "Rejected: hides a real race"], ["No real failure is hidden", false, "theme.spec race"]],
    members: [m("fixer", "codex/gpt-5.5-codex", "Added retry; rejected twice.", 1.60), m("reviewer", "claude/fable-5.2", "Rejected: the failure is real.", 1.10), m("tester", "claude/sonnet-5.5", "e2e failed 2 of 5 times.", 0.25, "failed")],
    tasks: [tk("T1", "Retry once on failure", "fixer", "dropped", "Rejected twice", 2), tk("T2", "Confirm specs pass", "tester", "open", "Not reached")], decs: [{ kind: "cmd", text: "e2e suite", who: "exit code", res: "fail" }, { kind: "jev", text: "Stuck: escalate to you", who: "Jev", res: "fail", sure: 0.88 }],
    files: [["playwright.config.ts", 2, 1]], events: [["18:30", "Stage Fix started"], ["19:05", "Round 1 rejected"], ["19:38", "Round 2 rejected"], ["19:42", "Escalated; run closed"]] },
  { id: "R89A0E12", item: "#201", itemTitle: "Docs: quick commands guide", ws: "Docs", stage: "Draft", team: "docs-write", lead: "claude/sonnet-5.5", mode: "Delegation", start: "13:00", end: "13:40", day: "Dec 4", mins: 40, rounds: "1 of 1", outcome: "partial", cost: 0.66, tok: 98, pr: "#203",
    close: "Guide drafted; the screenshots task was dropped (no running Orca on the server).", summary: "The writer drafted docs/commands.md; the link check passed with one warning. Screenshots were dropped and noted in the PR.",
    acc: [["A guide for quick commands", true, "docs/commands.md"], ["Screenshots of the settings", false, "Dropped"]], members: [m("writer", "claude/sonnet-5.5", "Drafted the guide.", 0.66)],
    tasks: [tk("D1", "Draft the guide", "writer", "done", "docs/commands.md"), tk("D2", "Screenshots", "writer", "dropped", "No Orca on the server")], decs: [{ kind: "cmd", text: "link check", who: "Jev reads the output", res: "pass", sure: 0.88 }],
    files: [["docs/commands.md", 96, 0]], events: [["13:00", "Stage Draft started"], ["13:40", "Run closed"]] },
];
const arMoney = (n: number) => "$" + n.toFixed(2);
const arDur = (n: number) => n >= 60 ? Math.floor(n / 60) + " h " + (n % 60 ? (n % 60) + " min" : "") : n + " min";
const ArSet = { keep: "180", min: 200, rec: "30", where: ".agents/archive/" };
function OutChip({ o }: { o: Outcome }) { const [l, c] = OUT[o]; return <span className="ar-out" style={{ color: c, background: c + "1f" }}><i style={{ background: c }} />{l}</span>; }
function ArchiveApp() {
  const [q, setQ] = useState("");
  const [ws, setWs] = useState("All");
  const [outs, setOuts] = useState<Outcome[]>([]);
  const [range, setRange] = useState("30 d");
  const [group, setGroup] = useState(false);
  const [sel, setSel] = useState(ARUNS[0].id);
  const [tab, setTab] = useState("members");
  const [toast, setToast] = useState("");
  const [exp, setExp] = useState(false);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 3200); };
  const ql = q.trim().toLowerCase();
  const list = ARUNS.filter((r) => (ws === "All" || r.ws === ws) && (!outs.length || outs.includes(r.outcome)) && (!ql || [r.itemTitle, r.item, r.team, r.stage, r.close, r.summary, ...r.members.map((x) => x.result)].join(" ").toLowerCase().includes(ql)));
  const r = ARUNS.find((x) => x.id === sel) || ARUNS[0];
  const journey = ARUNS.filter((x) => x.item === r.item).reverse();
  const items = [...new Set(list.map((x) => x.item))];
  const row = (x: ArRun, inGroup = false) => <button key={x.id} className={"ar-row" + (x.id === sel ? " on" : "") + (inGroup ? " in" : "")} onClick={() => setSel(x.id)}>
    <span className="ar-row-top"><OutChip o={x.outcome} />{!inGroup && <b className="ar-title">{x.itemTitle}</b>}{inGroup && <b className="ar-title">{x.stage}</b>}<span style={{ flex: 1 }} /><span className="ar-when">{x.day} · {x.end}</span></span>
    <span className="ar-row-sub">{!inGroup && <><span className="ar-item">{x.item}</span><span style={{ color: WSC[x.ws] }}>{x.ws} › {x.stage}</span></>}<span className="wf-mono">{x.team}</span><span>{arDur(x.mins)}</span><span>tasks {x.tasks.filter((t) => t.state === "done").length}/{x.tasks.length}</span><span>round {x.rounds}</span><span>{arMoney(x.cost)}</span>{x.pr && <span className="ar-pr">PR {x.pr}</span>}</span>
  </button>;
  const TABS: [string, string, number][] = [["members", "Members", r.members.length], ["tasks", "Tasks", r.tasks.length], ["decs", "Decisions and checks", r.decs.length], ["changes", "Changes", r.files.length], ["timeline", "Timeline", r.events.length]];
  const resTone: Record<string, string> = { pass: "#30a46c", approved: "#30a46c", fail: "#e5484d", "sent back": "#f5a524", unsure: "#f5a524" };
  const decIc: Record<string, string> = { gate: "✋", jev: "◆", cmd: "▷", ui: "◉" };
  return <div className="ar-app">
    <header className="ar-head">
      <span className="ar-h"><b>Archive</b><small>Ended runs, kept {ArSet.keep === "forever" ? "forever" : "for " + ArSet.keep + " days"}. Live and recent runs are in Runs. <button className="st-link" onClick={() => { if (!goToSettings("Archive")) flash("Opens Settings › Archive on the factory board."); }}>Retention →</button></small></span>
      <span style={{ flex: 1 }} />
      <input className="ar-search" value={q} placeholder="Search titles, briefs, results…" onChange={(e) => setQ(e.target.value)} aria-label="Search the archive" />
    </header>
    <div className="ar-filters">
      <Seg value={ws} options={[["All", "All"], ["Development", "Development"], ["Support", "Support"], ["Docs", "Docs"]]} onChange={setWs} />
      <span className="ar-outs">{(Object.keys(OUT) as Outcome[]).map((o) => <button key={o} className={"ar-ochip" + (outs.includes(o) ? " on" : "")} style={outs.includes(o) ? { borderColor: OUT[o][1], color: OUT[o][1] } : undefined} onClick={() => setOuts(outs.includes(o) ? outs.filter((x) => x !== o) : [...outs, o])}>{OUT[o][0]}</button>)}</span>
      <select className="ar-range" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Ended within">{["7 d", "30 d", "90 d", "All"].map((x) => <option key={x} value={x}>{x === "All" ? "Any time" : "Last " + x.replace(" d", " days")}</option>)}</select>
      <span style={{ flex: 1 }} />
      <span className="cap-h"><small>Group by work item</small><button role="switch" aria-checked={group} aria-label="Group by work item" className={"cap-sw" + (group ? " on" : "")} onClick={() => setGroup(!group)}><span /></button></span>
      <small className="ar-count">{list.length} of {ARUNS.length} runs · {arMoney(list.reduce((a, x) => a + x.cost, 0))}</small>
    </div>
    <div className="ar-main">
      <div className="ar-list" role="list">{!list.length ? <div className="tm-empty">No ended run matches. Clear the search or a filter.</div> : group ? items.map((it) => { const rs = list.filter((x) => x.item === it); const f = rs[0]; return <div key={it} className="ar-grp"><div className="ar-grp-h"><span className="ar-item">{it}</span><b>{f.itemTitle}</b><span style={{ flex: 1 }} /><small>{rs.length} run{rs.length > 1 ? "s" : ""} · {arMoney(rs.reduce((a, x) => a + x.cost, 0))}</small></div>{rs.map((x) => row(x, true))}</div>; }) : list.map((x) => row(x))}</div>
      <article className="ar-det" aria-label="Run details">
        <div className="ar-det-h">
          <span className="ar-det-top"><OutChip o={r.outcome} /><span className="ar-item">{r.item}</span><span style={{ color: WSC[r.ws] }}>{r.ws} › {r.stage}</span><span style={{ flex: 1 }} /><span className="wf-mono ar-id">{r.id}</span></span>
          <h3>{r.itemTitle}</h3>
          <span className="ar-meta"><span className="wf-mono">{r.team}</span><span>lead <span className="wf-mono">{r.lead}</span></span><span>{r.mode} mode</span><span>{r.day} {r.start} → {r.end} · {arDur(r.mins)}</span><span>round {r.rounds}</span><span>{arMoney(r.cost)} · {r.tok}K tokens</span>{r.pr && <span className="ar-pr">PR {r.pr}</span>}</span>
          <span className="ar-acts"><button className="wf-btn" onClick={() => flash("Opens the run report for " + r.id + " in Orca")}>Open full report</button><button className="wf-btn" onClick={() => flash("New run of " + r.team + " with the same brief, as a follow-up to " + r.id)}>▷ Follow-up run</button><button className="wf-btn" onClick={() => flash(r.item + " goes back to the Inbox, at stage " + r.stage)}>Reopen item</button><span className="ar-exp"><button className="wf-btn" onClick={() => setExp(!exp)}>Export ▾</button>{exp && <span className="ar-menu">{["Markdown summary", "JSON (whole run)", "Evidence (zip of screenshots)"].map((x) => <button key={x} onClick={() => { setExp(false); flash("Exported " + r.id + " as " + x); }}>{x}</button>)}</span>}</span></span>
        </div>
        <div className="ar-det-body">
          <section className="ar-sec"><h4>What happened</h4><blockquote className="ar-close">“{r.close}”<small>closing note by the lead</small></blockquote><p className="ar-sum">{r.summary}<small> · summary written when the run closed</small></p></section>
          {journey.length > 1 && <section className="ar-sec"><h4>Journey of {r.item}</h4><div className="ar-jour">{journey.map((x, k) => <span key={x.id} className="ar-jstep">{k > 0 && <span className="ar-arrow">→</span>}<button className={"ar-jbtn" + (x.id === r.id ? " on" : "")} onClick={() => setSel(x.id)} style={{ borderColor: x.id === r.id ? OUT[x.outcome][1] : undefined }}><i style={{ background: OUT[x.outcome][1] }} />{x.stage}<small>{x.day}</small></button></span>)}{r.ws === "Development" && journey.length < 4 && <span className="ar-jstep"><span className="ar-arrow">→</span><span className="ar-jnext">Release · not run yet</span></span>}</div></section>}
          <section className="ar-sec"><h4>Brief against result</h4>{r.acc.map(([t, ok, ev], k) => <div key={k} className="ar-acc"><span className={"ar-tick " + (ok === true ? "ok" : ok === false ? "bad" : "mid")}>{ok === true ? "✓" : ok === false ? "✕" : "?"}</span><span className="ar-acc-t">{t}</span><small>{ev}</small></div>)}</section>
          <nav className="ar-tabs" role="tablist">{TABS.map(([k, l, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}<span>{n}</span></button>)}</nav>
          {tab === "members" && <div className="ar-tbl">{r.members.map((x) => <div key={x.role} className="ar-mrow"><Avatar agent={x.rt.split("/")[0]} /><span className="ar-mmain"><span className="ar-mtop"><b>{x.role}</b><span className="wf-mono">{x.rt}</span><span className={"ar-st " + x.state}>{x.state}</span><span style={{ flex: 1 }} /><span>{arMoney(x.cost)}</span></span><small>{x.result}</small>{x.fb && <small className="cap-warn">{x.fb}</small>}</span></div>)}</div>}
          {tab === "tasks" && <div className="ar-tbl">{r.tasks.map((t) => <div key={t.id} className="ar-trow"><span className="wf-mono ar-tid">{t.id}</span><span className="ar-mmain"><span className="ar-mtop"><b>{t.title}</b><span style={{ flex: 1 }} /><span className={"ar-st " + t.state}>{t.state}</span></span><small>{t.owner} · {t.result}{t.rework ? " · sent back " + t.rework + "×" : ""}</small></span></div>)}</div>}
          {tab === "decs" && <div className="ar-tbl">{r.decs.map((d, k) => <div key={k} className="ar-drow"><span className="ar-dic">{decIc[d.kind]}</span><span className="ar-mmain"><span className="ar-mtop"><b>{d.text}</b><span style={{ flex: 1 }} /><span className="ar-res" style={{ color: resTone[d.res], background: resTone[d.res] + "1f" }}>{d.res}{d.sure ? " · " + d.sure.toFixed(2) : ""}</span></span><small>by {d.who}</small>{d.shots && <span className="ar-shots">{d.shots.map((s, j) => <span key={j} className={"ar-shot" + (/cut off/.test(s) ? " bad" : "")}><span /><small>{j + 1} · {s}</small></span>)}</span>}</span></div>)}</div>}
          {tab === "changes" && <div className="ar-tbl">{r.pr ? <div className="ar-prline"><span className="ar-pr">PR {r.pr}</span><small>{r.outcome === "done" ? "merged · branch deleted" : "open"}</small></div> : <small className="ar-none">No pull request.</small>}{r.files.map(([f, a, d]) => <div key={f} className="ar-frow"><span className="wf-mono">{f}</span><span style={{ flex: 1 }} /><span className="ar-add">+{a}</span><span className="ar-del">−{d}</span></div>)}{!r.files.length && <small className="ar-none">No files changed.</small>}</div>}
          {tab === "timeline" && <ol className="ar-tl">{r.events.map(([t, e], k) => <li key={k}><span className="wf-mono">{t}</span><span>{e}</span></li>)}<li className="ar-tl-more"><span /><span>Full event log, task board, team board and file claims: Open full report.</span></li></ol>}
        </div>
      </article>
    </div>
    {toast && <div className="wf-toast">{toast}</div>}
  </div>;
}
/** Settings › Archive: how long ended runs are kept. */
function ArchiveSettings() {
  const [, force] = useState(0);
  const upd = (f: () => void) => { f(); force((x) => x + 1); };
  return <div className="cmd-app ui-app"><header className="cmd-head"><span className="wf-icon" style={{ color: "#a78bfa", background: "#a78bfa22", width: 30, height: 30 }}>▤</span><span className="tm-head-t"><b>Archive</b><small>How long ended runs stay in the Archive tab. Today the plugin keeps only the newest 80 closed runs and deletes older ones without telling you; this replaces that.</small></span></header>
    <div className="ui-scroll"><section className="ui-box"><h4>Keep ended runs</h4><Seg value={ArSet.keep} options={[["30", "30 days"], ["90", "90 days"], ["180", "180 days"], ["forever", "Forever"]]} onChange={(v) => upd(() => { ArSet.keep = v; })} />
      <div className="tm-f">Always keep at least<Stepper value={ArSet.min} step={50} min={50} max={2000} fmt={(v) => v + " runs"} onChange={(v) => upd(() => { ArSet.min = v; })} /><small>The newest runs stay even when they are older than the limit.</small></div>
      <small>Runs linked to an open item or a pinned run are never removed.</small></section>
    <section className="ui-box"><h4>Evidence</h4><div className="tm-f">Delete screenshots and recordings after<Seg value={ArSet.rec} options={[["30", "30 days"], ["90", "90 days"], ["keep", "Keep with the run"]]} onChange={(v) => upd(() => { ArSet.rec = v; })} /><small>They are the bulk of the space; the run itself is small.</small></div></section>
    <section className="ui-box"><h4>Where it is kept</h4><small>Run files stay in ~/.orca-ensemble/ on the host that ran them. A Markdown summary of each ended run also goes to <code>{ArSet.where}</code> in the repo, so it can be committed and searched.</small></section></div></div>;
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
