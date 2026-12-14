import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../i18n";
import { Icon } from "../../kit";
import { edgePath, type EdgeLayout, type EdgeTone } from "./edge-layout";
import type { FlowNode } from "./model";

type Box = { x: number; y: number; width: number; height: number };
interface Model {
  nodes: FlowNode[];
  edges: (EdgeLayout & { id: string; from: string; to: string; tone: EdgeTone; animated: boolean; label: string })[];
  bounds: Box;
}
const NODE_ICON: Partial<Record<FlowNode["kind"], string>> = { team: "users", decision: "branch", gate: "lock", command: "terminal", external: "external" };

function WorkstreamNode({ node, selected, activate }: { node: FlowNode; selected: boolean; activate(): void }) {
  const { x, y, w, h, kind, title, stage, lines, tags, live, problem } = node;
  const diamond = kind === "decision" || kind === "gate" || (kind === "command" && node.mode === "check");
  const pill = kind === "start" || kind === "end" || kind === "external";
  const icon = NODE_ICON[kind];
  const stageLabel = stage && t("board.workstreams.stage", { stage });
  const liveLabel = live && `${t("board.workstreams.items", { count: live.items })} · ${t(`board.workstreams.${live.state === "needs" ? "needsYou" : live.state}`)}`;
  const livePill = liveLabel && <span className="wf-live-label"><i aria-hidden /><span>{liveLabel}</span></span>;
  const details = [...lines, ...tags, liveLabel, problem?.text].filter(Boolean).join(" · ");
  return <g className={`wf-node wf-node-${node.tone}${live ? ` wf-live wf-live-${live.state}` : ""}${selected ? " wf-selected" : ""}`}
    role="button" tabIndex={0} aria-label={stageLabel ? `${stageLabel} · ${title}` : title} aria-description={details || undefined} aria-pressed={selected}
    onClick={activate} onKeyDown={(event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
    }}>
    <title>{details ? `${title} · ${details}` : title}</title>
    {diamond
      ? <polygon className="wf-node-shape" points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} />
      : <rect className="wf-node-shape" x={x} y={y} width={w} height={h} rx={pill ? 24 : 10} />}
    <foreignObject x={diamond ? x + w * .16 : x} y={y} width={diamond ? w * .68 : w} height={h} pointerEvents="none">
      <div className={`wf-node-body${diamond ? " wf-node-diamond" : pill ? " wf-node-pill" : " wf-node-card"}`}>
        <div className="wf-node-head">
          {icon && <span className="wf-node-icon"><Icon name={icon} /></span>}
          <strong className="wf-node-title">{title}</strong>
          {stageLabel && <span className="wf-node-stage">{stageLabel}</span>}
        </div>
        {kind === "team" ? <>
          <span className="wf-node-detail wf-node-mono">{lines[0]}</span>
          {tags.length > 0 && <div className="wf-node-tags">{tags.map((tag, i) => <span className="wf-node-tag" key={i}>{tag}</span>)}</div>}
          <div className="wf-node-foot"><span className="wf-node-detail">{lines[1]}</span>{livePill}</div>
        </> : <>
          {lines.map((line, i) => <span className={`wf-node-detail${kind === "command" && i === 0 ? " wf-node-mono" : ""}`} key={i}>{line}</span>)}
          {livePill}
        </>}
      </div>
    </foreignObject>
  </g>;
}

export function FlowCanvas({ model, fitKey, selectedId, onSelect, onCross }: {
  model: Model; fitKey: number; selectedId: string | null; onSelect(id: string | null): void;
  onCross(target: { workstream: string; block: string }): void;
}) {
  const canvas = useRef<SVGSVGElement>(null);
  const arrowId = useId();
  const [box, setBox] = useState<Box>({ x: model.bounds.x, y: model.bounds.y, width: model.bounds.width + 140, height: model.bounds.height + 140 });
  const drag = useRef<{ x: number; y: number; box: Box } | null>(null);
  const selected = useRef(selectedId);
  selected.current = selectedId;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const fit = () => {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) return;
      const b = model.bounds;
      const zoom = Math.max(.8, Math.min(1, (width - 72) / Math.max(1, b.width), (height - 72) / Math.max(1, b.height)));
      const w = width / zoom, h = height / zoom;
      setBox({ x: b.width * zoom + 24 > width ? b.x - 12 / zoom : b.x - (w - b.width) / 2, y: b.height * zoom + 24 > height ? b.y - 12 / zoom : b.y - (h - b.height) / 2, width: w, height: h });
    };
    fit();
    const observer = new ResizeObserver(() => { if (!selected.current) fit(); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [model.bounds.x, model.bounds.y, model.bounds.width, model.bounds.height, fitKey]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY > 0 ? 1.15 : 1 / 1.15;
      setBox((b) => ({ x: b.x - b.width * (factor - 1) / 2, y: b.y - b.height * (factor - 1) / 2, width: Math.max(200, Math.min(10000, b.width * factor)), height: Math.max(120, Math.min(6000, b.height * factor)) }));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const node = model.nodes.find((item) => item.id === selectedId);
    if (node) setBox((current) => ({ ...current, x: node.x + node.w / 2 - current.width / 2, y: node.y + node.h / 2 - current.height / 2 }));
  }, [selectedId]);
  const nodes = new Map(model.nodes.map((node) => [node.id, node]));
  return <div className="wf-canvas-wrap">
    <svg ref={canvas} className="wf-canvas" viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="group" aria-label="Workstream flow"
      onPointerDown={(event) => { if (event.target !== event.currentTarget) return; drag.current = { x: event.clientX, y: event.clientY, box }; event.currentTarget.setPointerCapture(event.pointerId); onSelect(null); }}
      onPointerMove={(event) => { if (!drag.current) return; const rect = event.currentTarget.getBoundingClientRect(); const d = drag.current; setBox({ ...d.box, x: d.box.x - (event.clientX - d.x) * d.box.width / rect.width, y: d.box.y - (event.clientY - d.y) * d.box.height / rect.height }); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <defs><marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" /></marker></defs>
      {model.edges.map((edge) => {
        const from = nodes.get(edge.from), to = nodes.get(edge.to);
        if (!from || !to) return null;
        const { d, label } = edgePath(edge, from, to);
        return <g key={edge.id} className={`wf-edge wf-edge-${edge.tone}${edge.animated ? " wf-edge-live" : ""}`}>
          <path d={d} strokeDasharray={edge.dashed ? "7 5" : undefined} markerEnd={`url(#${arrowId})`} />
          {edge.animated && <path className="wf-edge-motion" d={d} />}
          {edge.label && <text x={label.x} y={label.y}>{edge.label}</text>}
        </g>;
      })}
      {model.nodes.map((node) => <WorkstreamNode key={node.id} node={node} selected={selectedId === node.id}
        activate={() => node.target ? onCross(node.target) : onSelect(node.id)} />)}
    </svg>
    <svg className="wf-minimap" viewBox={`${model.bounds.x - 20} ${model.bounds.y - 20} ${Math.max(1, model.bounds.width + 40)} ${Math.max(1, model.bounds.height + 40)}`} aria-hidden="true">{model.nodes.map((node) => <rect key={node.id} className={`wf-mini-${node.kind === "decision" ? "primary" : node.kind}`} x={node.x} y={node.y} width={node.w} height={node.h} />)}<rect className="wf-mini-view" x={box.x} y={box.y} width={box.width} height={box.height} /></svg>
  </div>;
}
