import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Controls, Handle, MarkerType, Position, ReactFlow, useUpdateNodeInternals, type Connection, type Edge, type Node, type NodeProps, type OnEdgesChange, type OnNodesChange, type ReactFlowInstance } from "@xyflow/react";
import type { Flow, FlowBlock, FlowLink } from "../../../shared/workstream-flow";
import { validateFlow } from "../../../shared/workstream-validate";
import type { WorkstreamRunningItem } from "../../../shared/views";
import { t } from "../../i18n";
import { call } from "../../orca";
import { useLeaveGuard } from "../leave-guard";
import type { BoardGo } from "../tabs";
import { BlockFields, scopedCommands, type EditContext } from "./inspector-shell";
import { cloneDraft, duplicateBlock, freeId, newBlock, outgoingBranches, removeBlock, setLink, slugFor, type Draft, type PaletteKind } from "./edit-model";
import { buildFlowModel, type FlowNode } from "./model";

const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.edit.${key}`, vars);
const kinds: readonly PaletteKind[] = ["team", "decision", "gate", "command", "end"];
const paletteType = "application/wf";
const branchText = { next: "leadsTo", yes: "yesLeadsTo", no: "noLeadsTo", approved: "approvedLeadsTo", changes: "changesLeadTo" } as const;
const branchTone = { next: "--muted-fg", yes: "--ok", no: "--c-plans", approved: "--ok", changes: "--c-plans", cross: "--muted-fg" } as const;
const sourceHandle = { next: "out", yes: "yes", no: "no", approved: "yes", changes: "no" } as const;
type EditorNode = Node<{ view: FlowNode; branches: readonly FlowLink["on"][]; problems: number }, "flowBlock">;

function EditNode({ id, data: { view, branches, problems }, selected }: NodeProps<EditorNode>) {
  const { kind, mode, stage, title, lines, target } = view;
  const diamond = kind === "decision" || kind === "gate" || (kind === "command" && mode === "check");
  const pill = kind === "start" || kind === "end" || kind === "external";
  const positive = branches.find(branch => branch === "yes" || branch === "approved");
  const negative = branches.find(branch => branch === "no" || branch === "changes");
  const updateInternals = useUpdateNodeInternals();
  useLayoutEffect(() => { updateInternals(id); }, [id, mode, updateInternals]);
  return <div className={`wf-edit-node wf-node-${view.tone}${diamond ? " wf-edit-diamond" : pill ? " wf-edit-pill" : ""}${selected ? " wf-edit-selected" : ""}`}>
    <div className="wf-edit-node-shape" />
    <div className="wf-node-body">
      <div className="wf-node-head"><strong className="wf-node-title" title={title}>{title}</strong>{stage && <span className="wf-stchip">{t("board.workstreams.stage", { stage })}</span>}</div>
      {lines.map((line, i) => line && <span className="wf-node-detail" key={i} title={line}>{line}</span>)}
      {problems > 0 && <span className="wf-edit-problem" title={text("problemCount", { count: problems })}>⚠ {problems}</span>}
    </div>
    <Handle type="target" position={Position.Left} id="in" isConnectable={!target} />
    {!target && <>
      <Handle type="target" position={Position.Top} id="top" className="wf-edit-secondary-handle" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="back" className="wf-edit-secondary-handle" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="in2" className="wf-edit-secondary-handle" isConnectable={false} />
    </>}
    {branches.includes("next") && <Handle type="source" position={Position.Right} id="out" aria-label={text("leadsTo")} />}
    {positive && <Handle type="source" position={Position.Right} id="yes" className="wf-edit-yes" aria-label={text(branchText[positive])} />}
    {negative && <Handle type="source" position={Position.Bottom} id="no" className="wf-edit-no" aria-label={text(branchText[negative])} />}
    {branches.length > 0 && <Handle type="source" position={Position.Left} id="out2" className="wf-edit-secondary-handle" isConnectable={false} />}
  </div>;
}
const nodeTypes = { flowBlock: EditNode };

function blockTitle(flow: Flow | undefined, id: string): string {
  return flow?.blocks.find(block => block.id === id)?.title ?? id;
}

type ImpactRequest = Parameters<typeof call<"workstreamImpact">>[1];
type ImpactResult = Awaited<ReturnType<typeof call<"workstreamImpact">>>;

function ImpactPreview({ projectId, id, baseDigest, path, flow, kind, close }: {
  projectId: string; id: string; baseDigest: string | null; path: string; flow: Flow; kind: "save" | "delete"; close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<ImpactResult | "failed" | null>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let active = true;
    const input: ImpactRequest = { projectId, baseDigest, op: kind === "save" ? { kind, id, flow } : { kind, id } };
    void call("workstreamImpact", input).then(
      value => { if (active) setResult(value); },
      () => { if (active) setResult("failed"); },
    );
    return () => { active = false; };
  }, [projectId, id, baseDigest, flow, kind]);

  const title = text(kind === "save" ? "previewSave" : "previewDelete");
  const count = result && result !== "failed" && result.ok ? result.items.filter(row => row.effect === "returns-to-inbox").length : 0;
  return <dialog ref={dialog} className="wf-modal-backdrop" aria-label={title} onClose={close}>
    <div className="wf-modal">
      <h2>{title}</h2>
      <p>{text("previewOnly")}</p>
      {result === null ? <p role="status">{text("previewLoading")}</p>
        : result === "failed" ? <p role="alert">{text("previewFailed")}</p>
        : !result.ok ? ("problems" in result && result.problems
          ? <ul role="alert">{result.problems.map(({ text }, i) => <li key={i}>{text}</li>)}</ul>
          : <p role="alert">{"code" in result && result.code === "stale" ? text("previewStale")
            : "message" in result ? result.message : "error" in result ? result.error.message : text("previewFailed")}</p>)
        : <>
          {kind === "delete" && <p>{text("deleteConfirm", { name: flow.name, file: path })}</p>}
          {count > 0 && <p>{text(kind === "save" ? "saveImpact" : "previewDeleteCount", { name: flow.name, count })}</p>}
          {!result.items.length && <p>{text("previewNoItems")}</p>}
          {result.items.length > 0 && <ul>{result.items.map(row => <li key={row.itemId}>
            {row.blockTitle ? text("wasIn", { label: row.label, title: row.title, block: row.blockTitle }) : `${row.label} ${row.title}`}
            {" · "}{text(row.effect === "returns-to-inbox" ? row.takenOver ? "takenOverReturns" : "returnsToInbox"
              : row.effect === "goes-to-resets" ? "goesToResets" : row.effect === "taken-over" ? "takenOver" : "editedBlock")}
          </li>)}</ul>}
          {count > 0 && <p>{text("previewKeepRuns")}</p>}
          {result.rules.length > 0 && <p>{text("deleteRules", { rules: result.rules.map(rule => rule.ruleId).join(", ") })}</p>}
          {result.crossLinks.map(row => <p key={`${row.workstream}/${row.linkId}`}>{text("deleteCrossLink", { workstream: row.workstreamName, block: row.blockTitle })}</p>)}
          {kind === "delete" && <p>{text("deleteKeepCopy")}</p>}
        </>}
      <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>{t("board.workstreams.close")}</button>
    </div>
  </dialog>;
}

export type DraftCanvasProps = {
  id: string; projectId: string; baseDigest: string | null; path: string; source: Flow; flows: Record<string, Flow>;
  occupied: ReadonlySet<string>; running?: readonly WorkstreamRunningItem[]; initialProblems?: boolean;
  go: BoardGo; fork(draft: Draft): void; close(): void;
};

export function DraftCanvas({ id: originalId, projectId, baseDigest, path: originalPath, source, flows, occupied, running, initialProblems = false, go, fork, close }: DraftCanvasProps) {
  const [flow, setFlow] = useState(source);
  const [selection, select] = useState<{ block: string } | { edge: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"discard" | "remove" | "clone" | null>(null);
  const [preview, setPreview] = useState<"save" | "delete" | null>(null);
  const [context, setContext] = useState<EditContext | null>(null);
  const [contextError, setContextError] = useState(false);
  const [showProblems, setShowProblems] = useState(initialProblems);
  useEffect(() => {
    let active = true;
    void call("workstreamEditContext", { projectId }).then(result => {
      if (!active) return;
      if (result.ok) setContext(result);
      else setContextError(true);
    }, () => { if (active) setContextError(true); });
    return () => { active = false; };
  }, [projectId]);
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<ReactFlowInstance<EditorNode, Edge> | null>(null);
  const added = useRef(0);
  const usedIds = useRef(new Set(source.blocks.map(block => block.id)));
  const isNew = baseDigest === null;
  const id = isNew && flow.name !== source.name ? freeId(slugFor(flow.name), occupied) : originalId;
  const path = isNew ? `.conductor/workstreams/${id}.flow.json` : originalPath;
  const dirty = isNew || flow !== source;
  const block = selection && "block" in selection ? flow.blocks.find(row => row.id === selection.block) : undefined;
  const items = !isNew && block ? running?.filter(row => row.blockId === block.id) ?? [] : [];
  const destinations = block ? [[id, flow] as const, ...Object.entries(flows).filter(([key]) => key !== id)].map(([key, target]) => ({
    id: key, name: target.name, blocks: target.blocks.filter(row => row.kind !== "start" && !(key === id && row.id === block.id)),
  })) : [];
  const discardPrompt = text("discardConfirm", { name: source.name });
  const full = flow.blocks.length >= 60;
  useLeaveGuard(dirty, discardPrompt, close);
  const model = useMemo(() => buildFlowModel({ flow, id, flows }), [flow, id, flows]);
  const problems = useMemo(() => {
    const commands = context ? scopedCommands(context, id) : [];
    const rows = validateFlow(flow, context ? {
      workstreamId: id, flows, gates: context.gates,
      hasTeam: name => context.teams.some(team => team.name === name),
      resolveCommand: command => commands.find(row => row.id === command),
      decisionPoints: new Set(context.decisionPoints.map(point => point.id)),
    } : undefined);
    if (!flow.name.trim()) rows.push({ blockId: null, code: "NAME_REQUIRED", text: text("nameRequired") });
    else if (Object.entries(flows).some(([key, other]) => key !== id && other.name.trim().toLowerCase() === flow.name.trim().toLowerCase())) {
      rows.push({ blockId: null, code: "DUPLICATE_NAME", text: text("nameTaken") });
    }
    for (const row of flow.blocks) {
      if (!row.title.trim()) rows.push({ blockId: row.id, code: "TITLE_REQUIRED", text: text("blockNameRequired", { id: row.id }) });
    }
    return rows;
  }, [flow, context, flows, id]);
  const focusInitialProblem = useRef(initialProblems);
  useEffect(() => {
    if (!context || !focusInitialProblem.current) return;
    focusInitialProblem.current = false;
    const first = problems.find(problem => problem.blockId)?.blockId;
    if (first) focusBlock(first);
  });
  const problemCounts = new Map<string, number>();
  for (const problem of problems) {
    if (problem.blockId) problemCounts.set(problem.blockId, (problemCounts.get(problem.blockId) ?? 0) + 1);
  }
  const branches = new Map(flow.blocks.map(row => [row.id, outgoingBranches(row)]));
  const nodes: EditorNode[] = model.nodes.map(view => {
    const external = view.target;
    if (external) {
      const target = external.workstream === id ? flow : flows[external.workstream];
      const destination = target?.blocks.find(row => row.id === external.block);
      view = { ...view, title: text(destination ? "crossLink" : "missingCrossLink", { workstream: target?.name ?? external.workstream, block: destination?.title ?? external.block }) };
    }
    const size = { width: view.w, height: view.h };
    // These are fixed-size nodes. Retain the measured handles across draft
    // projections so React Flow doesn't unmount focused edges to remeasure.
    return { id: view.id, type: "flowBlock", position: { x: view.x, y: view.y }, style: size, measured: size,
      data: { view, branches: branches.get(view.id) ?? [], problems: problemCounts.get(view.id) ?? 0 }, ariaLabel: view.title,
      selected: selection !== null && "block" in selection && selection.block === view.id,
      draggable: !external, selectable: !external, focusable: !external };
  });
  const links = new Map(flow.links.map(link => [link.id, link]));
  const edges: Edge[] = model.edges.map(edge => {
    const link = links.get(edge.id)!;
    const color = `var(${branchTone[edge.tone]})`;
    return { id: edge.id, source: edge.from, target: edge.to,
      sourceHandle: edge.fromHandle === "out2" ? "out2" : sourceHandle[link.on], targetHandle: edge.toHandle,
      type: edge.type, label: edge.label, ariaLabel: `${blockTitle(flow, link.from)} → ${nodes.find(node => node.id === edge.to)?.data.view.title ?? link.to}`,
      style: { stroke: color, strokeDasharray: edge.dashed ? "6 4" : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color },
      selected: selection !== null && "edge" in selection && selection.edge === edge.id };
  });

  function fit() {
    const viewport = canvas.current?.getBoundingClientRect();
    if (!viewport) return;
    const { x, y, width, height } = model.bounds;
    const zoom = Math.max(.8, Math.min(1, (viewport.width - 24) / Math.max(1, width), (viewport.height - 24) / Math.max(1, height)));
    void instance.current?.setViewport({ x: 12 - x * zoom, y: Math.max(12, (viewport.height - height * zoom) / 2) - y * zoom, zoom });
  }
  function add(kind: PaletteKind, point?: { x: number; y: number }) {
    const viewport = canvas.current?.getBoundingClientRect();
    if (full || !viewport || !instance.current) return;
    const offset = point ? 0 : Math.min(added.current++, 6) * 34;
    const position = instance.current.screenToFlowPosition(point ?? { x: viewport.left + viewport.width / 2 + offset, y: viewport.top + viewport.height / 2 + offset });
    const next = newBlock(kind, usedIds.current, { x: Math.round(position.x), y: Math.round(position.y) });
    usedIds.current.add(next.id);
    setFlow(current => ({ ...current, blocks: [...current.blocks, next] }));
    select({ block: next.id });
    setConfirm(null);
  }
  function changeBlock(value: FlowBlock) {
    setFlow(current => {
      const prior = current.blocks.find(row => row.id === value.id);
      if (!prior) return current;
      let links = current.links;
      if (prior.kind === "command" && value.kind === "command" && prior.mode !== value.mode) {
        const keep = prior.mode === "check" ? "yes" : "next";
        const replace = value.mode === "check" ? "yes" : "next";
        links = links.flatMap(link => {
          if (link.from !== value.id) return [link];
          if (link.on !== keep) return [];
          const { id, from, to } = link;
          return [{ id, from, to, on: replace }];
        });
      }
      return { ...current, links, blocks: current.blocks.map(row => row.id === value.id ? value : row) };
    });
  }
  function focusBlock(id: string) {
    choose({ block: id });
    const node = instance.current?.getNode(id);
    const view = instance.current?.getViewport();
    if (node && view) void instance.current?.setCenter(node.position.x + (node.measured?.width ?? 0) / 2,
      node.position.y + (node.measured?.height ?? 0) / 2, { zoom: view.zoom });
    canvas.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)?.focus({ preventScroll: true });
  }
  function setBranch(from: string, branch: FlowLink["on"], target: string | null) {
    setNotice("");
    setFlow(current => setLink(current, from, branch, target, id));
  }
  function connect({ source, sourceHandle: port, target }: Connection) {
    if (source === target) { setNotice(text("selfLink")); return; }
    if (flow.blocks.find(row => row.id === target)?.kind === "start") { setNotice(text("startTarget")); return; }
    const on = branches.get(source)?.find(branch => sourceHandle[branch] === port);
    if (on) setBranch(source, on, target);
  }
  function choose(next: typeof selection) {
    setNotice("");
    setConfirm(null);
    select(next);
  }
  const changeNodes: OnNodesChange<EditorNode> = changes => {
    const positions = changes.getByType("position");
    if (positions.some(change => change.position)) setFlow(current => {
      const blocks = current.blocks.map(row => {
        const point = positions.findLast(change => change.id === row.id && change.position)?.position;
        if (!point) return row;
        const x = Math.round(point.x), y = Math.round(point.y);
        return row.x === x && row.y === y ? row : { ...row, x, y };
      });
      return blocks.some((row, i) => row !== current.blocks[i]) ? { ...current, blocks } : current;
    });
    const picked = changes.getByType("select").find(change => change.selected);
    if (picked) choose({ block: picked.id });
  };
  const changeEdges: OnEdgesChange<Edge> = changes => {
    const picked = changes.getByType("select").find(change => change.selected);
    if (picked) choose({ edge: picked.id });
  };
  function duplicate() {
    if (!block) return;
    const next = duplicateBlock(flow, block.id, usedIds.current, { x: block.x + 34, y: block.y + 34 });
    if (next === flow) return;
    const copied = next.blocks[next.blocks.length - 1];
    usedIds.current.add(copied.id);
    setFlow(next);
    choose({ block: copied.id });
  }

  return <>
    <header className="wf-header wf-edit-header">
      <span className="chip">{text("editing")}</span>
      <span className="wf-swatch" style={{ backgroundColor: flow.color }} />
      <div><input className="input" aria-label={text("name")} maxLength={80} value={flow.name}
        onChange={event => setFlow({ ...flow, name: event.target.value })} /><div className="wf-saved muted">{text("file", { file: path })}</div></div>
      <div className="wf-header-actions">
        <span role="status">{text(isNew ? "unsavedNew" : dirty ? "dirty" : "clean")}</span>
        <button type="button" className="btn sm" onClick={fit}>{text("fit")}</button>
        {problems.length > 0 && <button type="button" className="btn sm wf-edit-problem" aria-expanded={showProblems} onClick={() => setShowProblems(value => !value)}>{text("problemCount", { count: problems.length })}</button>}
        <button type="button" className="btn sm" onClick={() => {
          if (dirty && problems.length) setShowProblems(true);
          else setPreview(dirty ? "save" : "delete");
        }}>{text(dirty ? "previewSave" : "previewDelete")}</button>
        {!isNew && <button type="button" className="btn sm" onClick={() => setConfirm("clone")}>{text("clone")}</button>}
        <button type="button" className="btn sm" onClick={() => dirty ? setConfirm("discard") : close()}>{text(dirty ? "discard" : "done")}</button>
      </div>
      <p className="muted wf-edit-draft-note">{text("draftOnly")}</p>
      {contextError && <p className="wf-edit-draft-note" role="status">{text("contextUnavailable")}</p>}
      {showProblems && <section className="wf-edit-draft-note wf-problems" aria-label={text("problemCount", { count: problems.length })}>
        <p>{problems.length ? text("fixProblems", { name: flow.name }) : text("problemsClear")}</p>
        <ul>{problems.map(({ blockId, code, text: message }, i) => <li key={`${blockId}/${code}/${i}`}>
          {blockId ? <button className="btn sm" type="button" onClick={() => focusBlock(blockId)}>{message}</button> : message}
        </li>)}</ul>
        <button className="btn sm" type="button" onClick={() => setShowProblems(false)}>{text("hideProblems")}</button>
      </section>}
      {confirm === "clone" && <div className="wf-edit-draft-note" role="group" aria-label={text("clone")}>
        <p>{text("cloneConfirm", { name: source.name })}</p>
        <button className="btn sm" type="button" onClick={() => setConfirm(null)}>{text("keepEditing")}</button>{" "}
        <button className="btn sm" type="button" onClick={() => fork(cloneDraft({ id, flow, baseDigest, dirty, isNew }, occupied))}>{text("clone")}</button>
      </div>}
      {confirm === "discard" && <div className="wf-edit-draft-note" role="group" aria-label={discardPrompt}>
        <p>{discardPrompt}</p><button className="btn sm" type="button" onClick={() => setConfirm(null)}>{text("keepEditing")}</button>{" "}
        <button className="btn sm" type="button" onClick={close}>{text("discard")}</button>
      </div>}
    </header>
    <div className="wf-main wf-edit-main">
      <aside className="wf-rail" aria-label={text("blocks")}>
        <h3 className="wf-cap">{text("blocks")}</h3>
        {kinds.map(kind => <button className="wf-running wf-edit-palette" type="button" key={kind} disabled={full} draggable={!full}
          onDragStart={event => { event.dataTransfer.setData(paletteType, kind); event.dataTransfer.effectAllowed = "copy"; }} onClick={() => add(kind)}>
          <strong>{text(kind)}</strong><small>{text(`${kind}Hint`)}</small>
        </button>)}
        <small className="wf-note">{text(full ? "full" : "paletteHint")}</small>
      </aside>
      <div className="wf-content">
        <div className="wf-edit-canvas" ref={canvas} aria-label={text("draftCanvas")} role="group"
          onDragOver={event => { if (!full && event.dataTransfer.types.includes(paletteType)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
          onDrop={event => { const kind = kinds.find(value => value === event.dataTransfer.getData(paletteType)); if (kind) { event.preventDefault(); add(kind, { x: event.clientX, y: event.clientY }); } }}
          onKeyDownCapture={event => {
            const target = event.target as Element;
            const edge = target.closest(".react-flow__edge")?.getAttribute("data-id");
            if (event.key !== "Delete" && event.key !== "Backspace") return;
            if (edge && selection && "edge" in selection && selection.edge === edge) {
              event.preventDefault();
              event.stopPropagation();
              setFlow(current => ({ ...current, links: current.links.filter(link => link.id !== edge) }));
              choose(null);
            } else if (block && target.closest(".react-flow__node")) {
              event.preventDefault();
              event.stopPropagation();
              setNotice(text("keyboardRemoveBlock"));
            }
          }}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={changeNodes} onEdgesChange={changeEdges}
            onInit={value => { instance.current = value; fit(); }} onNodeClick={(_, node) => { if (!node.data.view.target) choose({ block: node.id }); }}
            onEdgeClick={(_, edge) => choose({ edge: edge.id })} onPaneClick={() => choose(null)} onConnect={connect}
            minZoom={.3} maxZoom={1.6} deleteKeyCode={null} multiSelectionKeyCode={null} selectionKeyCode={null}
            edgesReconnectable={false} elevateNodesOnSelect={false} proOptions={{ hideAttribution: true }}>
            <Controls showFitView={false} showInteractive={false} />
          </ReactFlow>
        </div>
        {notice && <p className="wf-edit-notice" role="status">{notice}</p>}
      </div>
      {block && <aside className="wf-panel wf-edit-panel" aria-label={block.title}>
        <button type="button" className="wf-close btn sm icon ghost" aria-label={t("board.workstreams.close")} onClick={() => choose(null)}>×</button>
        <h3>{block.title}</h3>
        <div className="wf-edit-fields">
          <BlockFields key={block.id} block={block} context={context} id={id} workstreamName={flow.name}
            links={flow.links.filter(link => link.from === block.id)} change={changeBlock} go={go}
            changeLink={value => setFlow(current => ({ ...current, links: current.links.map(link => link.id === value.id ? value : link) }))} />
        </div>
        {outgoingBranches(block).map(branch => {
          const to = flow.links.find(link => link.from === block.id && link.on === branch)?.to ?? "";
          const [key, remote] = to.split("/");
          const known = destinations.some(entry => entry.id === (remote ? key : id) && entry.blocks.some(row => row.id === (remote ?? key)));
          return <label key={branch}>{text(branchText[branch])}
            <select className="select" value={to} onChange={event => setBranch(block.id, branch, event.target.value || null)}>
              <option value="">{text("unlinked")}</option>
              {destinations.map(entry => <optgroup key={entry.id} label={entry.name}>
                {entry.blocks.map(target => {
                  const qualified = `${entry.id}/${target.id}`;
                  return <option key={target.id} value={entry.id === id && qualified !== to ? target.id : qualified}>{target.title}</option>;
                })}
              </optgroup>)}
              {to && !known && <option value={to} disabled>{text("missingCrossLink", { workstream: flows[key]?.name ?? key, block: remote ?? key })}</option>}
            </select>
          </label>;
        })}
        {items.length > 0 && <><h4>{text("itemsHere")}</h4><ul>{items.map(item => <li key={item.itemId}>{item.label} {item.title}</li>)}</ul></>}
        {block.kind !== "start" && <>
          <button type="button" className="btn sm" disabled={full} onClick={duplicate}>{text("duplicate")}</button>{" "}
          <button type="button" className="btn sm" onClick={() => setConfirm("remove")}>{text("removeBlock")}</button>
          {confirm === "remove" && <div role="group" aria-label={text("removeBlock")}>
            <p>{items.length ? text("removeConfirmItems", { title: block.title, count: items.length, items: items.map(item => item.label).join(", ") }) : text("removeConfirm", { title: block.title })}</p>
            <button type="button" className="btn sm" onClick={() => setConfirm(null)}>{text("keepEditing")}</button>{" "}
            <button type="button" className="btn sm" onClick={() => { setFlow(removeBlock(flow, block.id)); choose(null); }}>{text("removeBlock")}</button>
          </div>}
        </>}
      </aside>}
    </div>
    {preview && <ImpactPreview projectId={projectId} id={id} baseDigest={baseDigest} path={path} flow={flow} kind={preview} close={() => setPreview(null)} />}
  </>;
}
