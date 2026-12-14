import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import type { FlowNode } from "./model";

interface Model {
  nodes: FlowNode[];
  edges: { id: string; from: string; to: string; fromHandle: string; toHandle: string; tone: string; dashed: boolean; animated: boolean; label: string }[];
  bounds: { x: number; y: number; width: number; height: number };
}
type Box = { x: number; y: number; width: number; height: number };

export function FlowCanvas({ model, selectedId, onSelect, onCross }: {
  model: Model; selectedId: string | null; onSelect(id: string | null): void;
  onCross(target: { workstream: string; block: string }): void;
}) {
  const fit = (): Box => ({ x: model.bounds.x - 70, y: model.bounds.y - 70, width: Math.max(500, model.bounds.width + 140), height: Math.max(300, model.bounds.height + 140) });
  const [box, setBox] = useState<Box>(fit);
  const drag = useRef<{ x: number; y: number; box: Box } | null>(null);
  useEffect(() => { setBox(fit()); }, [model.bounds.x, model.bounds.y, model.bounds.width, model.bounds.height]);
  useEffect(() => {
    const node = model.nodes.find((item) => item.id === selectedId);
    if (node) setBox((current) => ({ ...current, x: node.x + node.w / 2 - current.width / 2, y: node.y + node.h / 2 - current.height / 2 }));
  }, [selectedId]);
  const nodes = new Map(model.nodes.map((node) => [node.id, node]));
  const word = (state: string) => t(`board.workstreams.${state === "needs" ? "needsYou" : state}`);
  return <div className="wf-canvas-wrap">
    <div className="wf-canvas-tools"><button className="btn sm" type="button" onClick={() => setBox(fit())}>Fit</button></div>
    <svg className="wf-canvas" viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`} role="group" aria-label="Workstream flow"
      onWheel={(event) => { event.preventDefault(); const factor = event.deltaY > 0 ? 1.15 : 1 / 1.15; setBox((b) => ({ x: b.x - b.width * (factor - 1) / 2, y: b.y - b.height * (factor - 1) / 2, width: Math.max(200, Math.min(10000, b.width * factor)), height: Math.max(120, Math.min(6000, b.height * factor)) })); }}
      onPointerDown={(event) => { if (event.target !== event.currentTarget) return; drag.current = { x: event.clientX, y: event.clientY, box }; event.currentTarget.setPointerCapture(event.pointerId); onSelect(null); }}
      onPointerMove={(event) => { if (!drag.current) return; const rect = event.currentTarget.getBoundingClientRect(); const d = drag.current; setBox({ ...d.box, x: d.box.x - (event.clientX - d.x) * d.box.width / rect.width, y: d.box.y - (event.clientY - d.y) * d.box.height / rect.height }); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <defs><marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" /></marker></defs>
      {model.edges.map((edge) => { const from = nodes.get(edge.from), to = nodes.get(edge.to); if (!from || !to) return null;
        const x1 = edge.fromHandle === "out2" || edge.fromHandle === "no" ? from.x : from.x + from.w;
        const y1 = from.y + (edge.fromHandle === "no" ? from.h * .7 : from.h / 2);
        const x2 = edge.toHandle === "top" ? to.x + to.w / 2 : to.x;
        const y2 = edge.toHandle === "top" ? to.y : to.y + (edge.toHandle === "back" ? to.h * .75 : to.h / 2);
        const mid = (x1 + x2) / 2;
        return <g key={edge.id} className={`wf-edge wf-edge-${edge.tone}${edge.animated ? " wf-edge-live" : ""}`}><path d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} strokeDasharray={edge.dashed ? "7 5" : undefined} markerEnd="url(#wf-arrow)" />{edge.label && <text x={mid} y={(y1 + y2) / 2 - 5}>{edge.label}</text>}</g>;
      })}
      {model.nodes.map((node) => <g key={node.id} className={`wf-node wf-node-${node.tone}${node.live ? ` wf-live wf-live-${node.live.state}` : ""}${selectedId === node.id ? " wf-selected" : ""}`} role="button" tabIndex={0} aria-label={[node.stage && t("board.workstreams.stage", { stage: node.stage }), node.title].filter(Boolean).join(" · ")} aria-pressed={selectedId === node.id}
        onClick={() => node.target ? onCross(node.target) : onSelect(node.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); node.target ? onCross(node.target) : onSelect(node.id); } }}>
        <rect x={node.x} y={node.y} width={node.w} height={node.h} rx={node.kind === "external" ? 20 : 10} />
        <text x={node.x + 12} y={node.y + 24} className="wf-node-title">{node.title.length > 27 ? `${node.title.slice(0, 26)}…` : node.title}</text>
        {node.stage && <text x={node.x + 12} y={node.y + 44}>{t("board.workstreams.stage", { stage: node.stage })}</text>}
        {node.lines.slice(0, 2).map((line, i) => <text key={i} x={node.x + 12} y={node.y + (node.stage ? 64 : 44) + i * 19}>{line.length > 28 ? `${line.slice(0, 27)}…` : line}</text>)}
        {node.live && <text className="wf-live-label" x={node.x + 12} y={node.y + node.h - 10}>{t("board.workstreams.items", { count: node.live.items })} · {word(node.live.state)}</text>}
      </g>)}
    </svg>
    <svg className="wf-minimap" viewBox={`${model.bounds.x - 20} ${model.bounds.y - 20} ${Math.max(1, model.bounds.width + 40)} ${Math.max(1, model.bounds.height + 40)}`} aria-hidden="true">{model.nodes.map((node) => <rect key={node.id} className={`wf-mini-${node.tone}`} x={node.x} y={node.y} width={node.w} height={node.h} />)}<rect className="wf-mini-view" x={box.x} y={box.y} width={box.width} height={box.height} /></svg>
  </div>;
}
