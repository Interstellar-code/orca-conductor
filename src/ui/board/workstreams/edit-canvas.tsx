import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MarkerType, MiniMap, ReactFlow, type Connection, type OnEdgesChange, type OnNodesChange, type ReactFlowInstance } from "@xyflow/react";
import type { Flow, FlowBlock, FlowLink } from "../../../shared/workstream-flow";
import type { WorkstreamDraft, WorkstreamDraftRequest } from "../../../shared/workstream-draft";
import { validateFlow } from "../../../shared/workstream-validate";
import type { WorkstreamRunningItem } from "../../../shared/views";
import { t } from "../../i18n";
import { call, orca } from "../../orca";
import type { WorkstreamProposal } from "../../../shared/workstream-review";
import { toJson } from "../../../shared/json";
import { ImpactDetails, workstreamRefusal, type WorkstreamApplied, type WorkstreamResult } from "../../workstream-review";
import { useLeaveGuard } from "../leave-guard";
import type { BoardGo } from "../tabs";
import { BlockFields, scopedCommands, type EditContext } from "./inspector-shell";
import { cloneDraft, duplicateBlock, freeId, newBlock, outgoingBranches, removeBlock, setLink, slugFor, type Draft, type PaletteKind } from "./edit-model";
import { buildFlowModel, type FlowModelInput } from "./model";
import { fitViewport, flowExtent } from "./fit-view";
import { countFlowBlocks } from "../../../shared/flow-presets";
import { edgeTypes, liveText, nodeTypes, type WorkstreamEdge, type WorkstreamNode } from "./flow-elements";

const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.edit.${key}`, vars);
const draftError = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export async function readWorkstreamDraft(projectId: string): Promise<WorkstreamDraft | null> {
  const request: WorkstreamDraftRequest = { action: "read", projectId };
  return orca().plugin.request<WorkstreamDraft | null>("api.workstreamDraft", request);
}

async function mutateDraft(request: Exclude<WorkstreamDraftRequest, { action: "read" }>): Promise<null> {
  return orca().plugin.request<null>("api.workstreamDraft", toJson(request));
}

const kinds: readonly PaletteKind[] = ["team", "decision", "gate", "command", "end"];
const paletteType = "application/wf";
const branchText = { next: "leadsTo", yes: "yesLeadsTo", no: "noLeadsTo", approved: "approvedLeadsTo", changes: "changesLeadTo" } as const;
const branchTone = { next: "--muted-fg", yes: "--ok", no: "--c-plans", approved: "--ok", changes: "--c-plans", cross: "--muted-fg" } as const;
const sourceHandle = { next: "out", yes: "yes", no: "no", approved: "yes", changes: "no" } as const;
const directions = [
  ["ArrowLeft", "panLeft", "←", -1, 0],
  ["ArrowUp", "panUp", "↑", 0, -1],
  ["ArrowDown", "panDown", "↓", 0, 1],
  ["ArrowRight", "panRight", "→", 1, 0],
] as const;
const minZoom = .3;
const maxZoom = 1.6;
const zoomStep = 1.15;
const miniColors: Record<string, string> = { team: "--wf-info", primary: "--primary", gate: "--c-plans", command: "--wf-command", end: "--ok" };
const viewText = (key: string) => t(`board.workstreams.${key}`);

type ImpactRequest = Parameters<typeof call<"workstreamImpact">>[1];
type ImpactResult = Awaited<ReturnType<typeof call<"workstreamImpact">>>;

function ImpactPreview({ projectId, id, baseDigest, path, flow, kind, reviewAvailable, close, applied }: {
  projectId: string; id: string; baseDigest: string | null; path: string; flow: Flow; kind: "save" | "delete";
  reviewAvailable: boolean;
  close(): void; applied(result: WorkstreamApplied): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const waitingNote = useRef<HTMLParagraphElement>(null);
  const refusal = useRef<HTMLParagraphElement>(null);
  const [result, setResult] = useState<ImpactResult | "failed" | null>(null);
  const [state, setState] = useState<"preview" | "waiting" | "refused">("preview");
  const [error, setError] = useState("");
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

  useLayoutEffect(() => {
    if (state === "waiting") waitingNote.current?.focus();
    if (state === "refused") refusal.current?.focus();
  }, [state]);
  const title = text(kind === "save" ? "previewSave" : "previewDelete");
  const waiting = state === "waiting";
  async function propose() {
    if (!reviewAvailable || !result || result === "failed" || !result.ok || state !== "preview") return;
    const binding = { projectId, id, operationId: crypto.randomUUID(), expect: result.token };
    const command: WorkstreamProposal | null = kind === "save" ? { ...binding, kind, baseDigest, flow }
      : baseDigest === null ? null : { ...binding, kind, baseDigest };
    if (!command) return;
    setError("");
    setState("waiting");
    try {
      const response = await orca().plugin.request<WorkstreamResult>("api.workstreamReview", toJson(command), { timeoutMs: 120_000 });
      if (response.ok) { applied(response); return; }
      if ("impact" in response && response.impact) setResult(response.impact);
      setError(workstreamRefusal(response, path));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    setState("refused");
  }
  return <dialog ref={dialog} className="wf-modal-backdrop" aria-label={title} onClose={close}
    onCancel={event => { if (waiting) event.preventDefault(); }}>
    <div className="wf-modal">
      <h2>{title}</h2>
      {waiting ? <p ref={waitingNote} role="status" tabIndex={-1}>{text("reviewWaiting")}</p>
        : <p>{text(reviewAvailable ? "previewOnly" : "reviewUnavailable")}</p>}
      {error && <p ref={refusal} role="alert" tabIndex={-1}>{error}</p>}
      {result === null ? <p role="status">{text("previewLoading")}</p>
        : result === "failed" ? <p role="alert">{text("previewFailed")}</p>
        : !result.ok ? ("problems" in result && result.problems
          ? <ul role="alert">{result.problems.map(({ text }, i) => <li key={i}>{text}</li>)}</ul>
          : <p role="alert">{"code" in result && result.code === "stale" ? text("previewStale")
            : "message" in result ? result.message : "error" in result ? result.error.message : text("previewFailed")}</p>)
        : <>
          {kind === "delete" && <p>{text("deleteConfirm", { name: flow.name, file: path })}</p>}
          <ImpactDetails impact={result} kind={kind} name={flow.name} />
        </>}
      <div className="row wrap">
        {waiting
          ? <button className="btn sm" type="button" onClick={() => {
            void orca().plugin.request("api.openConductorPanel", {}).catch(() => setError(text("reviewOpenFailed")));
          }}>{text("reviewOpen")}</button>
          : <>
            <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>{t("board.workstreams.close")}</button>
            {reviewAvailable && state === "preview" && result && result !== "failed" && result.ok &&
              <button className="btn sm primary" type="button" onClick={() => void propose()}>{text(kind === "save" ? "requestSave" : "requestDelete")}</button>}
          </>}
      </div>
    </div>
  </dialog>;
}

type WorkstreamCanvasProps = {
  draft: (WorkstreamDraft & { recovered?: boolean; initialProblems?: boolean; initialDirty?: boolean }) | null;
  projectId: string; path: string; flows: Record<string, Flow>; occupied: ReadonlySet<string>; running?: readonly WorkstreamRunningItem[];
  view: FlowModelInput & { id: string }; savedModel: ReturnType<typeof buildFlowModel>; selectedId: string | null;
  onSelect(id: string | null): void; onCross(target: { workstream: string; block: string }): void;
  rail: ReactNode; inspector: ReactNode;
  go: BoardGo; fork(draft: Draft): void; close(): void; applied(result: WorkstreamApplied, warning?: string): void;
};

export function WorkstreamCanvas({ draft, projectId, path: originalPath, flows, occupied, running, view, savedModel, selectedId, onSelect, onCross,
  rail, inspector, go, fork, close, applied }: WorkstreamCanvasProps) {
  const { sessionId, id: originalId = view.id, baseDigest = null, flow: source = view.flow,
    originalName = view.flow.name, recovered, initialProblems = false, initialDirty = false } = draft ?? {};
  const editable = draft !== null;
  const canvasId = useId();
  const [edited, setEdited] = useState<{ sessionId: string; flow: Flow }>();
  const flow = edited && edited.sessionId === sessionId ? edited.flow : source;
  function setFlow(next: Flow | ((current: Flow) => Flow)) {
    if (!sessionId) return;
    setEdited(current => {
      const prior = current?.sessionId === sessionId ? current.flow : source;
      const updated = typeof next === "function" ? next(prior) : next;
      return updated === prior ? current : { sessionId, flow: updated };
    });
  }
  const [selection, select] = useState<{ block: string } | { edge: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"discard" | "remove" | "clone" | null>(null);
  const [preview, setPreview] = useState<"save" | "delete" | null>(null);
  const [context, setContext] = useState<EditContext | null>(null);
  const [contextError, setContextError] = useState(false);
  const [showProblems, setShowProblems] = useState(initialProblems);
  const [backup, setBackup] = useState<"pending" | "saved" | { error: string } | null>(recovered ? "saved" : null);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const requestedBackup = useRef(false);
  const clearRequest = useRef<Promise<void> | null>(null);
  const added = useRef(0);
  const usedIds = useRef(new Set<string>());
  const focusInitialProblem = useRef(initialProblems);
  useLayoutEffect(() => {
    if (!sessionId) return;
    select(selectedId ? { block: selectedId } : null);
    setConfirm(null);
    setNotice("");
    setPreview(null);
    setBackup(recovered ? "saved" : null);
    setClearError("");
    setClearing(false);
    setShowProblems(initialProblems);
    setContext(null);
    setContextError(false);
    focusInitialProblem.current = initialProblems;
    requestedBackup.current = false;
    clearRequest.current = null;
    usedIds.current = new Set(source.blocks.map(block => block.id));
    added.current = 0;
  }, [sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    void call("workstreamEditContext", { projectId }).then(result => {
      if (!active) return;
      if (result.ok) setContext(result);
      else setContextError(true);
    }, () => { if (active) setContextError(true); });
    return () => { active = false; };
  }, [projectId, sessionId]);
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<ReactFlowInstance<WorkstreamNode, WorkstreamEdge> | null>(null);
  const [zoom, setZoom] = useState(1);
  const isNew = editable && baseDigest === null;
  const id = isNew && flow.name !== originalName ? freeId(slugFor(flow.name), occupied) : originalId;
  const path = isNew ? `.conductor/workstreams/${id}.flow.json` : originalPath;
  const dirty = editable && (initialDirty || recovered === true || flow !== source);
  useLayoutEffect(() => {
    if (!sessionId || !dirty || (recovered && flow === source) || clearRequest.current) return;
    let active = true;
    requestedBackup.current = true;
    setBackup("pending");
    void mutateDraft({ action: "store", projectId, draft: { sessionId, id: originalId, baseDigest, originalName, flow } }).then(
      () => { if (active) setBackup("saved"); },
      reason => { if (active) setBackup({ error: draftError(reason) }); },
    );
    return () => { active = false; };
  }, [dirty, recovered, flow, source, projectId, sessionId, originalId, baseDigest, originalName]);

  function clearBackup() {
    if (!clearRequest.current) {
      setClearing(true);
      setClearError("");
      // The worker serializes draft requests per project, including stores still in flight.
      const request = sessionId && (recovered || requestedBackup.current) ? mutateDraft({ action: "discard", projectId, sessionId }) : Promise.resolve();
      clearRequest.current = request.then(() => undefined).catch(reason => {
        clearRequest.current = null;
        setClearing(false);
        throw reason;
      });
    }
    return clearRequest.current;
  }

  async function discard(then: () => void): Promise<void | false> {
    try { await clearBackup(); }
    catch (reason) { setClearError(text("recoveryClearFailed", { message: draftError(reason) })); return false; }
    then();
  }
  const block = editable && selection && "block" in selection ? flow.blocks.find(row => row.id === selection.block) : undefined;
  const items = !isNew && block ? running?.filter(row => row.blockId === block.id) ?? [] : [];
  const destinations = block ? [[id, flow] as const, ...Object.entries(flows).filter(([key]) => key !== id)].map(([key, target]) => ({
    id: key, name: target.name, blocks: target.blocks.filter(row => row.kind !== "start" && !(key === id && row.id === block.id)),
  })) : [];
  const discardPrompt = text("discardConfirm", { name: originalName });
  const full = flow.blocks.length >= 60;
  useLeaveGuard(dirty, discardPrompt, () => discard(close));
  const model = useMemo(() => editable
    ? buildFlowModel({ ...view, flow, id, stages: flow === view.flow ? view.stages : undefined, draftTeams: context?.teams ?? [] })
    : savedModel, [view, savedModel, flow, id, editable, context]);
  const problems = useMemo(() => {
    if (!editable) return [];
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
  }, [editable, flow, context, flows, id]);
  useEffect(() => {
    if (!editable || !context || !focusInitialProblem.current) return;
    focusInitialProblem.current = false;
    const first = problems.find(problem => problem.blockId)?.blockId;
    if (first) focusBlock(first);
  });
  const showWarnings = editable && (!isNew || dirty || showProblems);
  const problemCounts = new Map<string, number>();
  for (const problem of editable ? (showWarnings ? problems : []) : model.problems) {
    if (problem.blockId) problemCounts.set(problem.blockId, (problemCounts.get(problem.blockId) ?? 0) + 1);
  }
  const branches = new Map(flow.blocks.map(row => [row.id, outgoingBranches(row)]));
  const activeBlock = editable ? block?.id : selectedId;
  const nodes: WorkstreamNode[] = model.nodes.map(view => {
    const external = view.target;
    if (external) {
      const target = external.workstream === id ? flow : flows[external.workstream];
      const destination = target?.blocks.find(row => row.id === external.block);
      view = { ...view, title: text(destination ? "crossLink" : "missingCrossLink", { workstream: target?.name ?? external.workstream, block: destination?.title ?? external.block }) };
    }
    const size = { width: view.w, height: view.h };
    const selected = activeBlock === view.id;
    const stage = !editable && view.stage ? t("board.workstreams.stage", { stage: view.stage }) : "";
    const lines = view.kind === "team" ? [
      view.lines[0], view.setup?.runtime, view.setup?.details, ...view.tags, view.lines[1],
      view.reworkLimit !== undefined && t("board.workstreams.reworksMax", { count: view.reworkLimit }),
    ] : view.lines;
    const details = [...lines, view.live && liveText(view.live), view.problem?.text].filter(Boolean).join(" · ");
    return { id: view.id, type: "flowBlock", position: { x: view.x, y: view.y }, style: size, measured: size,
      data: { view, branches: branches.get(view.id) ?? [], editable, problems: problemCounts.get(view.id) ?? 0 },
      ariaLabel: stage ? `${stage} · ${view.title}` : view.title, ariaRole: "button", selected,
      domAttributes: { "aria-describedby": undefined, "aria-description": details || undefined, "aria-pressed": selected },
      draggable: editable && !external, selectable: editable && !external, focusable: !editable || !external };
  });
  const graphNodes = new Map(nodes.map(node => [node.id, node.data.view]));
  const edges: WorkstreamEdge[] = model.edges.map(edge => {
    const from = graphNodes.get(edge.from)!, to = graphNodes.get(edge.to)!;
    const color = `var(${branchTone[edge.tone]})`;
    return { id: edge.id, source: edge.from, target: edge.to, sourceHandle: edge.fromHandle, targetHandle: edge.toHandle,
      type: "flowLink", label: edge.label, ariaLabel: `${from.title} → ${to.title}`,
      data: { layout: edge, from, to, live: edge.animated }, selectable: editable, focusable: editable,
      style: { stroke: color, strokeDasharray: edge.dashed ? "7 5" : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color },
      selected: editable && selection !== null && "edge" in selection && selection.edge === edge.id };
  });

  const counts = countFlowBlocks(flow.blocks);
  const counted = (key: string, count: number) => t(`board.workstreams.${key}`, { count });
  const summary = [counted("dotStage", counts.stages), counted("dotDecision", counts.decisions),
    ...(counts.commands ? [counted("dotCommand", counts.commands)] : []), counted("dotGate", counts.gates)].join(" · ");

  function fit() {
    const viewport = canvas.current?.getBoundingClientRect();
    if (!viewport) return;
    void instance.current?.setViewport(fitViewport(flowExtent(model.nodes, model.edges), { width: viewport.width, height: viewport.height, minZoom, maxZoom: 1 }));
  }
  function center(id: string) {
    const node = instance.current?.getNode(id);
    const viewport = instance.current?.getViewport();
    if (node && viewport) void instance.current?.setCenter(node.position.x + (node.measured?.width ?? 0) / 2,
      node.position.y + (node.measured?.height ?? 0) / 2, { zoom: viewport.zoom });
  }
  useLayoutEffect(() => {
    if (selectedId) center(selectedId);
  }, [selectedId]);

  function pan(dx: number, dy: number) {
    const viewport = instance.current?.getViewport();
    if (!viewport || !canvas.current) return;
    void instance.current?.setViewport({ ...viewport, x: viewport.x - .35 * dx * canvas.current.clientWidth, y: viewport.y - .35 * dy * canvas.current.clientHeight });
  }
  function magnify(step: number) {
    const viewport = instance.current?.getViewport();
    if (viewport) void instance.current?.zoomTo(Math.min(maxZoom, Math.max(minZoom, viewport.zoom * step)));
  }
  const firstLink = isNew && flow.blocks.length === 2 && flow.links.length === 1 && flow.links[0].from === "in" && flow.links[0].to === "done";
  function add(kind: PaletteKind, point?: { x: number; y: number }) {
    const viewport = canvas.current?.getBoundingClientRect();
    if (full || !viewport || !instance.current) return;
    const offset = point ? 0 : Math.min(added.current++, 6) * 34;
    const position = instance.current.screenToFlowPosition(point ?? { x: viewport.left + viewport.width / 2 + offset, y: viewport.top + viewport.height / 2 + offset });
    const next = newBlock(kind, usedIds.current, { x: firstLink && !point ? 190 : Math.round(position.x), y: firstLink && !point ? 0 : Math.round(position.y) });
    usedIds.current.add(next.id);
    setFlow(current => {
      const updated = { ...current, blocks: [...current.blocks, next] };
      if (!firstLink) return updated;
      const inserted = setLink(updated, "in", "next", next.id, id);
      const positive = outgoingBranches(next)[0];
      return positive ? setLink(inserted, next.id, positive, "done", id) : inserted;
    });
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
    center(id);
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
  const changeNodes: OnNodesChange<WorkstreamNode> = changes => {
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
  const changeEdges: OnEdgesChange<WorkstreamEdge> = changes => {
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

  function activate(node: WorkstreamNode) {
    if (editable) { if (!node.data.view.target) choose({ block: node.id }); }
    else if (node.data.view.target) onCross(node.data.view.target);
    else onSelect(node.id);
  }
  const editor = editable && <header className="wf-header wf-edit-header">
      <span className="chip">{text("editing")}</span>
      <span className="wf-swatch" style={{ backgroundColor: flow.color }} />
      <div><input className="input" aria-label={text("name")} maxLength={80} value={flow.name} disabled={clearing}
        onChange={event => setFlow({ ...flow, name: event.target.value })} /><div className="wf-saved muted">{text("file", { file: path })}</div></div>
      <div className="wf-header-actions">
        <span role="status">{text(isNew ? "unsavedNew" : dirty ? "dirty" : "clean")}</span>
        {showWarnings && problems.length > 0 && <button type="button" className="btn sm wf-edit-problem" aria-expanded={showProblems} onClick={() => setShowProblems(value => !value)}>{text("problemCount", { count: problems.length })}</button>}
        <button type="button" className="btn sm" disabled={clearing} onClick={() => {
          if ((dirty || isNew) && problems.length) setShowProblems(true);
          else setPreview(dirty || isNew ? "save" : "delete");
        }}>{text(dirty || isNew ? "previewSave" : "previewDelete")}</button>
        {!isNew && <button type="button" className="btn sm" disabled={clearing} onClick={() => setConfirm("clone")}>{text("clone")}</button>}
        <button type="button" className="btn sm" disabled={clearing} onClick={() => dirty ? setConfirm("discard") : close()}>{text(dirty ? "discard" : "done")}</button>
      </div>
      {(backup === "pending" || (backup && typeof backup === "object")) && <p className="muted wf-edit-draft-note">{text("draftOnly")}</p>}
      {backup === "pending" && <p className="wf-edit-draft-note" role="status">{text("recoveryPending")}</p>}
      {backup && typeof backup === "object" && <p className="wf-edit-draft-note" role="alert">{text("recoveryWriteFailed", { message: backup.error })}</p>}
      {clearError && <p className="wf-edit-draft-note" role="alert">{clearError}</p>}
      {contextError && <p className="wf-edit-draft-note" role="status">{text("contextUnavailable")}</p>}
      {showProblems && <section className="wf-edit-draft-note wf-problems" aria-label={text("problemCount", { count: problems.length })}>
        <p>{problems.length ? text("fixProblems", { name: flow.name }) : text("problemsClear")}</p>
        <ul>{problems.map(({ blockId, code, text: message }, i) => <li key={`${blockId}/${code}/${i}`}>
          {blockId ? <button className="btn sm" type="button" onClick={() => focusBlock(blockId)}>{message}</button> : message}
        </li>)}</ul>
        <button className="btn sm" type="button" onClick={() => setShowProblems(false)}>{text("hideProblems")}</button>
      </section>}
      {confirm === "clone" && <div className="wf-edit-draft-note" role="group" aria-label={text("clone")}>
        <p>{text("cloneConfirm", { name: originalName })}</p>
        <button className="btn sm" type="button" disabled={clearing} onClick={() => setConfirm(null)}>{text("keepEditing")}</button>{" "}
        <button className="btn sm" type="button" disabled={clearing} onClick={() => void discard(() => fork(cloneDraft({ id, flow, baseDigest, dirty, isNew }, occupied)))}>{text("clone")}</button>
      </div>}
      {confirm === "discard" && <div className="wf-edit-draft-note" role="group" aria-label={discardPrompt}>
        <p>{discardPrompt}</p><button className="btn sm" type="button" disabled={clearing} onClick={() => setConfirm(null)}>{text("keepEditing")}</button>{" "}
        <button className="btn sm" type="button" disabled={clearing} onClick={() => void discard(close)}>{text("discard")}</button>
      </div>}
    </header>;
  return <>
    <div className="wf-main" inert={editable && clearing}>
      <div className="wf-rail">
      {editable && <aside aria-label={text("blocks")}>
        <h3 className="wf-cap">{text("blocks")}</h3>
        {kinds.map(kind => <button className="wf-running wf-edit-palette" type="button" key={kind} disabled={full} draggable={!full}
          onDragStart={event => { event.dataTransfer.setData(paletteType, kind); event.dataTransfer.effectAllowed = "copy"; }} onClick={() => add(kind)}>
          <i className={`wf-pal-mark wf-pal-${kind}`} aria-hidden="true" />
          <span><strong>{text(kind)}</strong><small>{kind === "decision" && view.jevSettings ? t("board.jev.hint") : text(`${kind}Hint`)}</small></span>
        </button>)}
        <small className="wf-note wf-pal-help">{text(full ? "full" : "paletteHint")}</small>
        {!rail && <div className="wf-legend">
          <span className="wf-cap">{flow.name}</span>
          <span>{summary}</span>
        </div>}
      </aside>}
      {rail}
      </div>
      <div className="wf-content">
        <div className="wf-canvas-tools" role="group" aria-label={viewText("canvasNavigation")}>
          {directions.map(([key, label, glyph, dx, dy]) => <button key={key} type="button" className="btn sm icon"
            aria-label={viewText(label)} aria-controls={canvasId} onClick={() => pan(dx, dy)}>{glyph}</button>)}
          <button type="button" className="btn sm" onClick={fit}>{text("fit")}</button>
          <button type="button" className="btn sm icon" aria-label={viewText("zoomOut")} aria-controls={canvasId}
            aria-disabled={zoom <= minZoom} onClick={() => magnify(1 / zoomStep)}>−</button>
          <button type="button" className="btn sm icon" aria-label={viewText("zoomIn")} aria-controls={canvasId}
            aria-disabled={zoom >= maxZoom} onClick={() => magnify(zoomStep)}>+</button>
        </div>
        <div className="wf-canvas" ref={canvas} id={canvasId} aria-label={viewText("flowCanvas")} aria-description={viewText("canvasKeys")} role="group" tabIndex={0}
          onPointerDownCapture={event => {
            if (event.button !== 0 || !(event.target instanceof Element) || !event.target.matches(".react-flow__pane")) return;
            if (editable) choose(null); else if (selectedId) onSelect(null);
          }}
          onDragOver={event => { if (editable && !full && event.dataTransfer.types.includes(paletteType)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } }}
          onDrop={event => { if (!editable) return; const kind = kinds.find(value => value === event.dataTransfer.getData(paletteType)); if (kind) { event.preventDefault(); add(kind, { x: event.clientX, y: event.clientY }); } }}
          onKeyDownCapture={event => {
            const target = event.target as Element;
            const nodeId = target.closest(".react-flow__node")?.getAttribute("data-id");
            if ((event.key === "Enter" || event.key === " ") && nodeId && target.matches(".react-flow__node")) {
              const node = instance.current?.getNode(nodeId);
              if (node) { event.preventDefault(); event.stopPropagation(); activate(node); }
              return;
            }
            if (event.target === event.currentTarget && !event.altKey && !event.ctrlKey && !event.metaKey) {
              const direction = directions.find(([key]) => key === event.key);
              if (direction) pan(direction[3], direction[4]);
              else if (event.key === "Home") fit();
              else if (event.key === "+" || event.key === "=") magnify(zoomStep);
              else if (event.key === "-") magnify(1 / zoomStep);
              else return;
              event.preventDefault();
              return;
            }
            const edge = target.closest(".react-flow__edge")?.getAttribute("data-id");
            if (!editable || (event.key !== "Delete" && event.key !== "Backspace")) return;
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
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            onNodesChange={editable ? changeNodes : undefined} onEdgesChange={editable ? changeEdges : undefined}
            onInit={value => { instance.current = value; fit(); if (selectedId) center(selectedId); }}
            onViewportChange={viewport => setZoom(viewport.zoom)}
            onNodeClick={(_, node) => activate(node)} onEdgeClick={editable ? (_, edge) => choose({ edge: edge.id }) : undefined}
            onConnect={editable ? connect : undefined} nodesDraggable={editable} nodesConnectable={editable} edgesFocusable={editable}
            minZoom={minZoom} maxZoom={maxZoom} deleteKeyCode={null} multiSelectionKeyCode={null} selectionKeyCode={null}
            edgesReconnectable={false} elevateNodesOnSelect={false} proOptions={{ hideAttribution: true }}>
            <MiniMap<WorkstreamNode> ariaLabel={viewText("minimap")} nodeColor={node => `var(${miniColors[node.data.view.tone] ?? "--muted-fg"})`} pannable zoomable />
          </ReactFlow>
          {isNew && flow.blocks.length === 2 && <p className="wf-canvas-hint" role="status">{text("emptyHint")}</p>}
        </div>
        {editable && notice && <p className="wf-edit-notice" role="status">{notice}</p>}
        <p className="muted wf-canvas-caption">{viewText("canvasCaption")}</p>
        {editor}
        {editable && block && <aside className="wf-panel wf-edit-panel" aria-label={block.title}>
        <button type="button" className="wf-close btn sm icon ghost" aria-label={t("board.workstreams.close")} onClick={() => choose(null)}>×</button>
        <h3>{block.title}</h3>
        <div className="wf-edit-fields">
          <BlockFields key={block.id} block={block} context={context} id={id} workstreamName={flow.name} jevSettings={view.jevSettings}
            skillWarnings={model.nodes.find(node => node.id === block.id)?.skillWarnings}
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
      {!editable && inspector}
    </div>
    {editable && preview && <ImpactPreview projectId={projectId} id={id} baseDigest={baseDigest} path={path} flow={flow} kind={preview}
      reviewAvailable={context !== null && "reviewAvailable" in context && context.reviewAvailable === true}
      close={() => setPreview(null)} applied={result => {
        void clearBackup().then(() => applied(result), reason => applied(result, text("recoveryClearFailed", { message: draftError(reason) })));
      }} />}
  </>;
}
