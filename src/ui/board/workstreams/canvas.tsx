import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { t } from "../../i18n";
import { Icon } from "../../kit";
import { edgePath, type EdgeLayout, type EdgeTone } from "./edge-layout";
import type { FlowNode } from "./model";

type Box = { x: number; y: number; width: number; height: number };
type Camera = Box & { zoom: number }; // Width and height are viewport pixels; x and y are flow coordinates.
interface Model {
  nodes: FlowNode[];
  edges: (EdgeLayout & { id: string; from: string; to: string; tone: EdgeTone; animated: boolean; label: string })[];
  bounds: Box;
}
const NODE_ICON: Partial<Record<FlowNode["kind"], string>> = { team: "users", decision: "branch", gate: "lock", command: "terminal", external: "external" };
const DIRECTIONS = [
  ["ArrowLeft", "panLeft", "←", -1, 0],
  ["ArrowUp", "panUp", "↑", 0, -1],
  ["ArrowDown", "panDown", "↓", 0, 1],
  ["ArrowRight", "panRight", "→", 1, 0],
] as const;
const ZOOM_STEP = 1.15;
const MIN_ZOOM = .3;
const MAX_ZOOM = 1.6;

function fitCamera(bounds: Box, width: number, height: number): Camera {
  const zoom = Math.max(.8, Math.min(1, (width - 72) / Math.max(1, bounds.width), (height - 72) / Math.max(1, bounds.height)));
  return {
    zoom, width, height,
    x: bounds.x - (bounds.width * zoom + 24 > width ? 12 : (width - bounds.width * zoom) / 2) / zoom,
    y: bounds.y - (bounds.height * zoom + 24 > height ? 12 : (height - bounds.height * zoom) / 2) / zoom,
  };
}

function zoomCamera(camera: Camera, factor: number): Camera {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.zoom * factor));
  if (zoom === camera.zoom) return camera;
  const offset = (1 / camera.zoom - 1 / zoom) / 2;
  return { ...camera, zoom, x: camera.x + camera.width * offset, y: camera.y + camera.height * offset };
}

function WorkstreamNode({ node, selected, activate, reveal }: { node: FlowNode; selected: boolean; activate(): void; reveal(): void }) {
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
    onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) reveal(); }}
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
  const canvasId = useId();
  const [camera, setCamera] = useState<Camera>({ ...model.bounds, width: model.bounds.width + 140, height: model.bounds.height + 140, zoom: 1 });
  const drag = useRef<{ id: number; x: number; y: number; origin: Camera } | null>(null);
  const selected = useRef(selectedId);
  selected.current = selectedId;
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    if (width && height) setCamera(fitCamera(model.bounds, width, height));
  }, [model.bounds.x, model.bounds.y, model.bounds.width, model.bounds.height, fitKey]);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (!width || !height) return;
      const keepCenter = selected.current !== null && !drag.current;
      setCamera((c) => {
        if (width === c.width && height === c.height) return c;
        // Keep the selected block centered, but preserve the origin during a drag.
        if (!keepCenter) return { ...c, width, height };
        return { ...c, width, height, x: c.x + (c.width - width) / (2 * c.zoom), y: c.y + (c.height - height) / (2 * c.zoom) };
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      setCamera((c) => zoomCamera(c, event.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  useLayoutEffect(() => {
    const node = model.nodes.find((item) => item.id === selectedId);
    if (node) setCamera((c) => ({ ...c, x: node.x + node.w / 2 - c.width / (2 * c.zoom), y: node.y + node.h / 2 - c.height / (2 * c.zoom) }));
  }, [selectedId]);

  function pan(dx: number, dy: number) {
    setCamera((c) => ({ ...c, x: c.x + .35 * dx * c.width / c.zoom, y: c.y + .35 * dy * c.height / c.zoom }));
  }

  function navigate(event: KeyboardEvent<SVGSVGElement>) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = DIRECTIONS.find(([key]) => key === event.key);
    if (direction) pan(direction[3], direction[4]);
    else if (event.key === "Home") setCamera((c) => fitCamera(model.bounds, c.width, c.height));
    else if (event.key === "+" || event.key === "=") setCamera((c) => zoomCamera(c, ZOOM_STEP));
    else if (event.key === "-") setCamera((c) => zoomCamera(c, 1 / ZOOM_STEP));
    else return;
    event.preventDefault();
  }

  function reveal(node: FlowNode) {
    setCamera((c) => {
      const padding = 12 / c.zoom;
      const x = Math.min(Math.max(c.x, node.x + node.w + padding - c.width / c.zoom), node.x - padding);
      const y = Math.min(Math.max(c.y, node.y + node.h + padding - c.height / c.zoom), node.y - padding);
      return x === c.x && y === c.y ? c : { ...c, x, y };
    });
  }

  const nodes = new Map(model.nodes.map((node) => [node.id, node]));
  const { x, y, zoom } = camera;
  const width = camera.width / zoom, height = camera.height / zoom;
  return <div className="wf-canvas-wrap">
    <div className="wf-canvas-tools" role="group" aria-label={t("board.workstreams.canvasNavigation")}>
      {DIRECTIONS.map(([key, label, glyph, dx, dy]) => {
        const name = t(`board.workstreams.${label}`);
        return <button key={key} type="button" className="btn sm icon" aria-label={name} title={name} aria-controls={canvasId} onClick={() => pan(dx, dy)}>{glyph}</button>;
      })}
      <button type="button" className="btn sm icon" aria-label={t("board.workstreams.zoomOut")} title={t("board.workstreams.zoomOut")}
        aria-controls={canvasId} aria-disabled={zoom <= MIN_ZOOM} onClick={() => setCamera((c) => zoomCamera(c, 1 / ZOOM_STEP))}>−</button>
      <button type="button" className="btn sm icon" aria-label={t("board.workstreams.zoomIn")} title={t("board.workstreams.zoomIn")}
        aria-controls={canvasId} aria-disabled={zoom >= MAX_ZOOM} onClick={() => setCamera((c) => zoomCamera(c, ZOOM_STEP))}>+</button>
    </div>
    <svg ref={canvas} id={canvasId} className="wf-canvas" viewBox={`${x} ${y} ${width} ${height}`} role="group" tabIndex={0}
      aria-label={t("board.workstreams.flowCanvas")} aria-description={t("board.workstreams.canvasKeys")} onKeyDown={navigate}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget || !event.isPrimary || event.button !== 0) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: camera };
        event.currentTarget.setPointerCapture(event.pointerId);
        onSelect(null);
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const { clientX, clientY } = event;
        setCamera((c) => ({ ...c, x: d.origin.x - (clientX - d.x) / d.origin.zoom, y: d.origin.y - (clientY - d.y) / d.origin.zoom }));
      }}
      onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) drag.current = null; }}>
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
        activate={() => node.target ? onCross(node.target) : onSelect(node.id)} reveal={() => reveal(node)} />)}
    </svg>
    <svg className="wf-minimap" viewBox={`${model.bounds.x - 20} ${model.bounds.y - 20} ${Math.max(1, model.bounds.width + 40)} ${Math.max(1, model.bounds.height + 40)}`} aria-hidden="true">{model.nodes.map((node) => <rect key={node.id} className={`wf-mini-${node.kind === "decision" ? "primary" : node.kind}`} x={node.x} y={node.y} width={node.w} height={node.h} />)}<rect className="wf-mini-view" x={x} y={y} width={width} height={height} /></svg>
  </div>;
}
