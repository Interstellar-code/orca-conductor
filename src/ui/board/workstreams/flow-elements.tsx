import { useLayoutEffect } from "react";
import { BaseEdge, Handle, Position, useUpdateNodeInternals, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import type { FlowLink } from "../../../shared/workstream-flow";
import { t } from "../../i18n";
import { Icon } from "../../kit";
import { edgePath, type EdgeLayout } from "./edge-layout";
import type { FlowNode } from "./model";

const icons: Partial<Record<FlowNode["kind"], string>> = { team: "users", decision: "branch", gate: "lock", command: "terminal", external: "external" };
export type WorkstreamNode = Node<{ view: FlowNode; branches: readonly FlowLink["on"][]; editable: boolean; problems: number }, "flowBlock">;
export type WorkstreamEdge = Edge<{ layout: EdgeLayout; from: FlowNode; to: FlowNode; live: boolean }>;

function FlowBlock({ id, data: { view, branches, editable, problems }, selected }: NodeProps<WorkstreamNode>) {
  const { w, h, kind, mode, stage, title, lines, tags, skillWarnings, live, tone, target } = view;
  const diamond = kind === "decision" || kind === "gate" || (kind === "command" && mode === "check");
  const pill = kind === "start" || kind === "end" || kind === "external";
  const icon = icons[kind];
  const branch = branches.find(value => value === "yes" || value === "approved");
  const negative = branches.find(value => value === "no" || value === "changes");
  const updateInternals = useUpdateNodeInternals();
  useLayoutEffect(() => { updateInternals(id); }, [id, mode, updateInternals]);
  const livePill = live && <span className="wf-live-label"><i aria-hidden /><span>{liveText(live)}</span></span>;
  const handles = editable ? "" : "wf-hidden-handle";
  return <div className={`wf-node wf-node-${tone}${live ? ` wf-live wf-live-${live.state}` : ""}${selected ? " wf-selected" : ""}`}>
    <svg className="wf-node-outline" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {diamond ? <polygon className="wf-node-shape" points={`${w / 2},1 ${w - 1},${h / 2} ${w / 2},${h - 1} 1,${h / 2}`} />
        : <rect className="wf-node-shape" x="1" y="1" width={w - 2} height={h - 2} rx={pill ? 24 : 10} />}
    </svg>
    <div className={`wf-node-body${diamond ? " wf-node-diamond" : pill ? " wf-node-pill" : " wf-node-card"}`}>
      <div className="wf-node-head">
        {icon && <span className="wf-node-icon"><Icon name={icon} /></span>}
        <strong className="wf-node-title" title={title}>{title}</strong>
        {stage && <span className="wf-node-stage">{t("board.workstreams.stage", { stage })}</span>}
      </div>
      {kind === "team" ? <>
        <span className="wf-node-detail wf-node-mono">{lines[0]}</span>
        {tags.length > 0 && <div className="wf-node-tags">{tags.map((tag, i) => {
          const warning = skillWarnings?.find(item => item.name === tag);
          const tone = warning ? warning.allMissing ? " wf-node-tag-missing" : " wf-node-tag-partial" : "";
          return <span className={`wf-node-tag${tone}`} key={i}
            title={warning && t(warning.allMissing ? "skills.stageNotInstalled" : "skills.stagePartlyInstalled")}>{tag}</span>;
        })}</div>}
        <div className="wf-node-foot"><span className="wf-node-detail">{lines[1]}</span>{livePill}</div>
      </> : <>
        {lines.map((line, i) => line && <span className={`wf-node-detail${kind === "command" && i === 0 ? " wf-node-mono" : ""}`} key={i}>{line}</span>)}
        {livePill}
      </>}
      {problems > 0 && <span className="wf-node-problem" title={t("board.workstreams.edit.problemCount", { count: problems })}>⚠ {problems}</span>}
    </div>
    <Handle type="target" position={Position.Left} id="in" className={handles} isConnectable={editable && !target} />
    {!target && <>
      <Handle type="target" position={Position.Top} id="top" className="wf-hidden-handle" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="back" className="wf-hidden-handle" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="in2" className="wf-hidden-handle" isConnectable={false} />
    </>}
    <Handle type="source" position={Position.Right} id="out" className={branches.includes("next") ? handles : "wf-hidden-handle"} isConnectable={editable && branches.includes("next")} />
    {branch && <Handle type="source" position={Position.Right} id="yes" className={`wf-edit-yes ${handles}`} isConnectable={editable} />}
    {negative && <Handle type="source" position={Position.Bottom} id="no" className={`wf-edit-no ${handles}`} isConnectable={editable} />}
    {branches.length > 0 && <Handle type="source" position={Position.Left} id="out2" className="wf-hidden-handle" isConnectable={false} />}
  </div>;
}

function FlowLink({ id, data, label, style, markerEnd }: EdgeProps<WorkstreamEdge>) {
  if (!data) return null;
  const { d, label: point } = edgePath(data.layout, data.from, data.to);
  return <>
    <BaseEdge id={id} path={d} style={style} markerEnd={markerEnd} />
    {data.live && <path className="wf-edge-motion" d={d} />}
    {label && <text className="wf-edge-label" x={point.x} y={point.y}>{label}</text>}
  </>;
}

export function liveText(live: NonNullable<FlowNode["live"]>) {
  return `${t("board.workstreams.items", { count: live.items })} · ${t(`board.workstreams.${live.state === "needs" ? "needsYou" : live.state}`)}`;
}

export const nodeTypes = { flowBlock: FlowBlock };
export const edgeTypes = { flowLink: FlowLink };
